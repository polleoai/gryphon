/**
 * Issue #46: a turn's cost is the sum of each API request's cost.
 *
 * Prompt-size tiers apply per request, so pricing the turn's SUMMED usage is
 * wrong: two 60K-token Haiku 5.5 requests are each under 100K and pay the
 * short rate, though their sum (120K) is over it. Same for OpenAI (>272K)
 * and Google (>200K). Checked in all three API providers.
 */

const { test } = require("node:test");
const assert = require("node:assert/strict");
const Module = require("module");

const stubPath = require.resolve("./_stubs/obsidian.js");
const origResolve = Module._resolveFilename;
Module._resolveFilename = function (req, ...args) {
  if (req === "obsidian") return stubPath;
  return origResolve.call(this, req, ...args);
};

const { AnthropicAPIProvider } = require("../src/providers/anthropic-api/anthropic-api");
const { OpenAIProvider } = require("../src/providers/openai-api/openai-api");
const { GoogleProvider } = require("../src/providers/google-api/google-api");
const { MockClient: OpenAIMock } = require("./_stubs/openai-mock-client");
const { MockClient: GeminiMock, textChunk, usageChunk } = require("./_stubs/gemini-mock-client");

const M = 1_000_000;
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-12, `cost ${a}, want ${b}`);

test("#46 Anthropic: two 60K Haiku 5.5 requests pay the short rate each", async () => {
  const queue = [
    { content: [{ type: "tool_use", id: "t1", name: "Glob", input: { pattern: "*.none" } }], stop_reason: "tool_use", usage: { input_tokens: 60_000, output_tokens: 100 } },
    { content: [{ type: "text", text: "done" }], stop_reason: "end_turn", usage: { input_tokens: 60_000, output_tokens: 100 } },
  ];
  const client = { messages: {
    countTokens: async () => { throw new Error("not stubbed"); },
    stream: () => { const m = queue.shift(); return { on() { return this; }, async finalMessage() { return m; } }; },
  } };
  const p = new AnthropicAPIProvider("k", "/cwd", { model: "claude-haiku-5-5", client, permissionMode: "bypassPermissions" });
  const r = await p.send("q");
  near(r.cost, 2 * (60_000 / M * 0.10 + 100 / M * 0.50));
});

function oai(text, finish, tool_calls, prompt) {
  return { chunks: text ? [text] : [], completion: { id: "m", choices: [{ index: 0, message: { role: "assistant", content: text || null, tool_calls }, finish_reason: finish }], usage: { prompt_tokens: prompt, completion_tokens: 100 } } };
}

test("#46 OpenAI: two 150K gpt-6.1-sol requests pay the short rate each", async () => {
  const client = new OpenAIMock();
  client.queueResponse(oai(null, "tool_calls", [{ id: "c1", type: "function", function: { name: "Glob", arguments: JSON.stringify({ pattern: "*.none" }) } }], 150_000));
  client.queueResponse(oai("done", "stop", undefined, 150_000));
  const p = new OpenAIProvider("sk", "/cwd", { client, model: "gpt-6.1-sol" });
  const r = await p.send("q");
  near(r.cost, 2 * (150_000 / M * 2.00 + 100 / M * 10.00));
});

test("#46 Google: two 120K gemini-3.1-pro-preview requests pay the short rate each", async () => {
  const client = new GeminiMock();
  client.queueResponse({ chunks: [
    { candidates: [{ content: { parts: [{ functionCall: { name: "Glob", args: { pattern: "*.none" } } }] }, finishReason: "STOP" }] },
    usageChunk({ promptTokenCount: 120_000, candidatesTokenCount: 100 }),
  ] });
  client.queueResponse({ chunks: [textChunk("done", "STOP"), usageChunk({ promptTokenCount: 120_000, candidatesTokenCount: 100 })] });
  const p = new GoogleProvider("AIza", "/cwd", { client, model: "gemini-3.1-pro-preview" });
  const r = await p.send("q");
  near(r.cost, 2 * (120_000 / M * 2.00 + 100 / M * 12.00));
});

// Over the threshold on the provider path: a turn whose first request is
// over the tier and second under it pays each request its own rate (the
// tier is neither missed nor carried to the next request).
test("#46 Anthropic: a 150K Haiku 5.5 request pays the long-context tier, the next 60K one the short rate", async () => {
  const queue = [
    { content: [{ type: "tool_use", id: "t1", name: "Glob", input: { pattern: "*.none" } }], stop_reason: "tool_use", usage: { input_tokens: 150_000, output_tokens: 100 } },
    { content: [{ type: "text", text: "done" }], stop_reason: "end_turn", usage: { input_tokens: 60_000, output_tokens: 100 } },
  ];
  const client = { messages: {
    countTokens: async () => { throw new Error("not stubbed"); },
    stream: () => { const m = queue.shift(); return { on() { return this; }, async finalMessage() { return m; } }; },
  } };
  const p = new AnthropicAPIProvider("k", "/cwd", { model: "claude-haiku-5-5", client, permissionMode: "bypassPermissions" });
  const r = await p.send("q");
  near(r.cost, (150_000 / M * 0.50 + 100 / M * 2.50) + (60_000 / M * 0.10 + 100 / M * 0.50));
});

test("#46 OpenAI: a 300K gpt-6.1-sol request pays the long-context tier, the next 150K one the short rate", async () => {
  const client = new OpenAIMock();
  client.queueResponse(oai(null, "tool_calls", [{ id: "c1", type: "function", function: { name: "Glob", arguments: JSON.stringify({ pattern: "*.none" }) } }], 300_000));
  client.queueResponse(oai("done", "stop", undefined, 150_000));
  const p = new OpenAIProvider("sk", "/cwd", { client, model: "gpt-6.1-sol" });
  const r = await p.send("q");
  near(r.cost, (300_000 / M * 4.00 + 100 / M * 15.00) + (150_000 / M * 2.00 + 100 / M * 10.00));
});

test("#46 Google: a 250K gemini-3.1-pro-preview request pays the long-context tier, the next 120K one the short rate", async () => {
  const client = new GeminiMock();
  client.queueResponse({ chunks: [
    { candidates: [{ content: { parts: [{ functionCall: { name: "Glob", args: { pattern: "*.none" } } }] }, finishReason: "STOP" }] },
    usageChunk({ promptTokenCount: 250_000, candidatesTokenCount: 100 }),
  ] });
  client.queueResponse({ chunks: [textChunk("done", "STOP"), usageChunk({ promptTokenCount: 120_000, candidatesTokenCount: 100 })] });
  const p = new GoogleProvider("AIza", "/cwd", { client, model: "gemini-3.1-pro-preview" });
  const r = await p.send("q");
  near(r.cost, (250_000 / M * 4.00 + 100 / M * 18.00) + (120_000 / M * 2.00 + 100 / M * 12.00));
});

process.on("exit", () => { Module._resolveFilename = origResolve; });

// Guards the #48 / #46 merge: the structured-output coercion answer leaves
// the loop through its own early return. That return must carry
// requestUsages too, or send() prices the turn's SUMMED usage and two
// sub-threshold requests pay the long-context rate.
test("#46 Anthropic: a structured turn over two requests (text, nudge, coercion answer) is priced per request", async () => {
  const queue = [
    { content: [{ type: "text", text: "Which one?" }], stop_reason: "end_turn", usage: { input_tokens: 60_000, output_tokens: 100 } },
    { content: [{ type: "tool_use", id: "c1", name: "Answer", input: { a: "x" } }], stop_reason: "tool_use", usage: { input_tokens: 60_000, output_tokens: 100 } },
  ];
  const client = { messages: {
    countTokens: async () => { throw new Error("not stubbed"); },
    stream: () => { const m = queue.shift(); return { on() { return this; }, async finalMessage() { return m; } }; },
  } };
  const p = new AnthropicAPIProvider("k", "/cwd", { model: "claude-haiku-5-5", client });
  const r = await p.send("q", { structuredOutput: { name: "Answer", schema: { type: "object", properties: { a: { type: "string" } }, required: ["a"] } } });
  assert.deepEqual(r.json, { a: "x" });
  near(r.cost, 2 * (60_000 / M * 0.10 + 100 / M * 0.50));
});
