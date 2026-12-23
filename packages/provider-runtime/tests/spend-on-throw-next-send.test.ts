/**
 * #80 (2.14.0 QA): after a send that failed partway, the NEXT capped send on
 * the same provider sees what the failed one spent, on OpenAI and Google
 * (Anthropic is in spend-on-throw.test.ts). Cap = prior + 1.5 requests: the
 * failed send spent 1 request, the next spends 1 more, so the cap stops it.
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
process.on("exit", () => { Module._resolveFilename = origResolve; });

const { OpenAIProvider } = require("../src/providers/openai-api/openai-api");
const { GoogleProvider } = require("../src/providers/google-api/google-api");
const { MockClient: OpenAIMock } = require("./_stubs/openai-mock-client");
const { MockClient: GeminiMock, textChunk, usageChunk } = require("./_stubs/gemini-mock-client");

const M = 1_000_000;
const PRIOR = 0.5;
const near = (a, b, what) => assert.ok(Math.abs(a - b) < 1e-12, `${what}: ${a}, want ${b}`);

test("OpenAI: the next capped send sees what a failed send spent", async () => {
  const COST = 10_000 / M * 2.50 + 1_000 / M * 15.00; // gpt-5.4
  const tool = { chunks: [], completion: { id: "m", choices: [{ index: 0, message: { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "Glob", arguments: JSON.stringify({ pattern: "*.none" }) } }] }, finish_reason: "tool_calls" }], usage: { prompt_tokens: 10_000, completion_tokens: 1_000 } } };
  const done = { chunks: ["done"], completion: { id: "m", choices: [{ index: 0, message: { role: "assistant", content: "done" }, finish_reason: "stop" }], usage: { prompt_tokens: 10_000, completion_tokens: 1_000 } } };
  const client = new OpenAIMock();
  client.queueResponse(tool);
  client.queueResponse({ chunks: [], error: new Error("stream dropped") });
  client.queueResponse(done);
  const p = new OpenAIProvider("sk", "/cwd", { client, model: "gpt-5.4" });
  p.cumulativeCost = PRIOR;
  await assert.rejects(p.send("q"), /stream dropped/);
  await assert.rejects(p.send("q2", { maxUsdBudget: PRIOR + 1.5 * COST }), (e) => e.name === "BudgetExceededError");
  near(p.cumulativeCost, PRIOR + 2 * COST, "cumulativeCost");
});

test("Google: the next capped send sees what a failed send spent", async () => {
  const COST = 10_000 / M * 1.50 + 1_000 / M * 7.50; // gemini-3.8-flash
  const client = new GeminiMock();
  client.queueResponse({ chunks: [
    { candidates: [{ content: { parts: [{ functionCall: { name: "Glob", args: { pattern: "*.none" } } }] }, finishReason: "STOP" }] },
    usageChunk({ promptTokenCount: 10_000, candidatesTokenCount: 1_000 }),
  ] });
  client.queueResponse({ chunks: [textChunk("par")], error: new Error("stream dropped") });
  client.queueResponse({ chunks: [textChunk("done", "STOP"), usageChunk({ promptTokenCount: 10_000, candidatesTokenCount: 1_000 })] });
  const p = new GoogleProvider("AIza", "/cwd", { client, model: "gemini-3.8-flash" });
  p.cumulativeCost = PRIOR;
  await assert.rejects(p.send("q"), /stream dropped/);
  await assert.rejects(p.send("q2", { maxUsdBudget: PRIOR + 1.5 * COST }), (e) => e.name === "BudgetExceededError");
  near(p.cumulativeCost, PRIOR + 2 * COST, "cumulativeCost");
});
