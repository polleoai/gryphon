/**
 * #80: what a send spent before it threw is added to the provider's running
 * total, so a later call under the same cap can't overspend by that amount.
 *
 * An API send prices each request as it completes. If the send then throws
 * (its own spending cap, a stream error, an abort), the requests already made
 * were billed. They must reach cumulativeCost, counted once, also when the
 * throw comes after the turn was priced (a structured answer that failed).
 * The CLIs' failure paths (non-zero exit, an ERROR result) keep usage they
 * already reported the same way.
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

const { AnthropicAPIProvider } = require("../src/providers/anthropic-api/anthropic-api");
const { OpenAIProvider } = require("../src/providers/openai-api/openai-api");
const { GoogleProvider } = require("../src/providers/google-api/google-api");
const { CodexProvider } = require("../src/providers/codex-cli/codex-cli");
const { GeminiCliProvider } = require("../src/providers/gemini-cli/gemini-cli");
const { AntigravityCliProvider } = require("../src/providers/antigravity-cli/antigravity-cli");
const { MockClient: OpenAIMock } = require("./_stubs/openai-mock-client");
const { MockClient: GeminiMock, textChunk, usageChunk } = require("./_stubs/gemini-mock-client");

const M = 1_000_000;
const near = (a, b, what) => assert.ok(Math.abs(a - b) < 1e-12, `${what}: ${a}, want ${b}`);
const PRIOR = 0.5; // what earlier sends on this provider had spent

// ---- Anthropic API (claude-haiku-5-5: $0.10 / $0.50) ------------------------

function anthropicClient(steps) {
  const queue = steps.slice();
  return { messages: {
    countTokens: async () => { throw new Error("not stubbed"); },
    stream: () => {
      const s = queue.shift();
      return { on() { return this; }, async finalMessage() { if (s instanceof Error) throw s; return s; } };
    },
  } };
}
const A_TOOL = { content: [{ type: "tool_use", id: "t1", name: "Glob", input: { pattern: "*.none" } }], stop_reason: "tool_use", usage: { input_tokens: 10_000, output_tokens: 1_000 } };
const A_COST = 10_000 / M * 0.10 + 1_000 / M * 0.50;

test("Anthropic: a stream error on request 2 keeps request 1's cost in the running total", async () => {
  const p = new AnthropicAPIProvider("k", "/cwd", { model: "claude-haiku-5-5", client: anthropicClient([A_TOOL, new Error("stream dropped")]), permissionMode: "bypassPermissions" });
  p.cumulativeCost = PRIOR;
  await assert.rejects(p.send("q"), /stream dropped/);
  near(p.cumulativeCost, PRIOR + A_COST, "cumulativeCost");
});

test("Anthropic: a spending cap hit keeps the capped request's cost in the running total", async () => {
  const p = new AnthropicAPIProvider("k", "/cwd", { model: "claude-haiku-5-5", client: anthropicClient([A_TOOL, A_TOOL]), permissionMode: "bypassPermissions" });
  p.cumulativeCost = PRIOR;
  await assert.rejects(p.send("q", { maxUsdBudget: PRIOR + A_COST / 2 }), (e) => e.name === "BudgetExceededError");
  near(p.cumulativeCost, PRIOR + A_COST, "cumulativeCost");
});

test("Anthropic: a structured answer that failed after the turn was priced is counted once", async () => {
  const text = { content: [{ type: "text", text: "no" }], stop_reason: "end_turn", usage: { input_tokens: 10_000, output_tokens: 1_000 } };
  const p = new AnthropicAPIProvider("k", "/cwd", { model: "claude-haiku-5-5", client: anthropicClient([text, text]), permissionMode: "bypassPermissions" });
  p.cumulativeCost = PRIOR;
  await assert.rejects(p.send("q", { structuredOutput: { name: "Answer", schema: { type: "object", properties: { a: { type: "string" } } } } }),
    (e) => e.code === "STRUCTURED_OUTPUT_COERCION_FAILED");
  near(p.cumulativeCost, PRIOR + 2 * A_COST, "cumulativeCost");
});

// ---- OpenAI API (gpt-5.4: $2.50 / $15.00) -----------------------------------

const O_TOOL = { chunks: [], completion: { id: "m", choices: [{ index: 0, message: { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "Glob", arguments: JSON.stringify({ pattern: "*.none" }) } }] }, finish_reason: "tool_calls" }], usage: { prompt_tokens: 10_000, completion_tokens: 1_000 } } };
const O_COST = 10_000 / M * 2.50 + 1_000 / M * 15.00;

test("OpenAI: a stream error on request 2 keeps request 1's cost in the running total", async () => {
  const client = new OpenAIMock();
  client.queueResponse(O_TOOL);
  client.queueResponse({ chunks: [], error: new Error("stream dropped") });
  const p = new OpenAIProvider("sk", "/cwd", { client, model: "gpt-5.4" });
  p.cumulativeCost = PRIOR;
  await assert.rejects(p.send("q"), /stream dropped/);
  near(p.cumulativeCost, PRIOR + O_COST, "cumulativeCost");
});

test("OpenAI: a spending cap hit keeps the capped request's cost in the running total", async () => {
  const client = new OpenAIMock();
  client.queueResponse(O_TOOL); client.queueResponse(O_TOOL);
  const p = new OpenAIProvider("sk", "/cwd", { client, model: "gpt-5.4" });
  p.cumulativeCost = PRIOR;
  await assert.rejects(p.send("q", { maxUsdBudget: PRIOR + O_COST / 2 }), (e) => e.name === "BudgetExceededError");
  near(p.cumulativeCost, PRIOR + O_COST, "cumulativeCost");
});

// ---- Google API (gemini-3.8-flash: $1.50 / $7.50) ---------------------------

const G_TOOL = { chunks: [
  { candidates: [{ content: { parts: [{ functionCall: { name: "Glob", args: { pattern: "*.none" } } }] }, finishReason: "STOP" }] },
  usageChunk({ promptTokenCount: 10_000, candidatesTokenCount: 1_000 }),
] };
const G_COST = 10_000 / M * 1.50 + 1_000 / M * 7.50;

test("Google: a stream error on request 2 keeps request 1's cost in the running total", async () => {
  const client = new GeminiMock();
  client.queueResponse(G_TOOL);
  client.queueResponse({ chunks: [textChunk("par")], error: new Error("stream dropped") });
  const p = new GoogleProvider("AIza", "/cwd", { client, model: "gemini-3.8-flash" });
  p.cumulativeCost = PRIOR;
  await assert.rejects(p.send("q"), /stream dropped/);
  near(p.cumulativeCost, PRIOR + G_COST, "cumulativeCost");
});

test("Google: a spending cap hit keeps the capped request's cost in the running total", async () => {
  const client = new GeminiMock();
  client.queueResponse(G_TOOL); client.queueResponse(G_TOOL);
  const p = new GoogleProvider("AIza", "/cwd", { client, model: "gemini-3.8-flash" });
  p.cumulativeCost = PRIOR;
  await assert.rejects(p.send("q", { maxUsdBudget: PRIOR + G_COST / 2 }), (e) => e.name === "BudgetExceededError");
  near(p.cumulativeCost, PRIOR + G_COST, "cumulativeCost");
});

// ---- More throw paths: counted once, seen by the next capped send ------------

test("OpenAI: a structured answer that failed to parse after the turn was priced is counted once", async () => {
  const client = new OpenAIMock();
  client.queueResponse({ chunks: ["not json"], completion: { id: "m", choices: [{ index: 0, message: { role: "assistant", content: "not json" }, finish_reason: "stop" }], usage: { prompt_tokens: 10_000, completion_tokens: 1_000 } } });
  const p = new OpenAIProvider("sk", "/cwd", { client, model: "gpt-5.4" });
  p.cumulativeCost = PRIOR;
  await assert.rejects(p.send("q", { structuredOutput: { name: "Answer", schema: { type: "object", properties: { a: { type: "string" } }, required: ["a"], additionalProperties: false } } }),
    (e) => e.code === "STRUCTURED_OUTPUT_PARSE_FAILED");
  near(p.cumulativeCost, PRIOR + O_COST, "cumulativeCost");
});

test("Google: a structured answer that failed to parse after the turn was priced is counted once", async () => {
  const client = new GeminiMock();
  client.queueResponse({ chunks: [textChunk("not json", "STOP"), usageChunk({ promptTokenCount: 10_000, candidatesTokenCount: 1_000 })] });
  const p = new GoogleProvider("AIza", "/cwd", { client, model: "gemini-3.8-flash" });
  p.cumulativeCost = PRIOR;
  await assert.rejects(p.send("q", { structuredOutput: { name: "Answer", schema: { type: "object", properties: { a: { type: "string" } } } } }),
    (e) => e.code === "STRUCTURED_OUTPUT_PARSE_FAILED");
  near(p.cumulativeCost, PRIOR + G_COST, "cumulativeCost");
});

test("Google: a request whose cost can't be read stops the capped call; the request before it is kept", async () => {
  const client = new GeminiMock();
  client.queueResponse(G_TOOL);
  client.queueResponse({ chunks: [textChunk("done", "STOP")] }); // no usageMetadata: unknown cost
  const p = new GoogleProvider("AIza", "/cwd", { client, model: "gemini-3.8-flash" });
  p.cumulativeCost = PRIOR;
  await assert.rejects(p.send("q", { maxUsdBudget: 100 }), (e) => e.name === "BudgetExceededError" && e.costUnknown === true);
  near(p.cumulativeCost, PRIOR + G_COST, "cumulativeCost");
});

test("Anthropic: the next capped send sees what a failed send spent", async () => {
  const end = { content: [{ type: "text", text: "done" }], stop_reason: "end_turn", usage: { input_tokens: 10_000, output_tokens: 1_000 } };
  const p = new AnthropicAPIProvider("k", "/cwd", { model: "claude-haiku-5-5", client: anthropicClient([A_TOOL, new Error("stream dropped"), end]), permissionMode: "bypassPermissions" });
  p.cumulativeCost = PRIOR;
  await assert.rejects(p.send("q"), /stream dropped/);
  // Cap: PRIOR + 1.5 requests. The failed send spent 1, this one spends 1 more.
  await assert.rejects(p.send("q2", { maxUsdBudget: PRIOR + 1.5 * A_COST }), (e) => e.name === "BudgetExceededError");
  near(p.cumulativeCost, PRIOR + 2 * A_COST, "cumulativeCost");
});

// ---- CLIs: failure paths, driven through the CLI's own stdout events --------

const bare = (Cls) => new Cls({ config: {}, hostAdapter: { notify: () => {} } });
// Starts a pending turn, feeds stdout lines, then closes the process.
function runTurn(p, model, lines, code) {
  Object.assign(p, { resolvedModel: model, lastCumulativeCost: PRIOR, alive: true, process: { kill: () => {} } });
  let got = null, rejected = null;
  p._currentResolve = (r) => { got = r; };
  p._currentReject = (e) => { rejected = e; };
  p._handleStdout(Buffer.from(lines.map((l) => JSON.stringify(l)).join("\n") + "\n"));
  p._handleClose(code);
  assert.equal(got, null, "the turn must fail");
  assert.ok(rejected, "the turn rejected");
  return p;
}

test("Codex: usage reported before a fatal error event is kept", () => {
  const p = runTurn(bare(CodexProvider), "gpt-5.4", [
    { type: "turn.completed", usage: { input_tokens: 10_000, cached_input_tokens: 0, output_tokens: 1_000, reasoning_output_tokens: 0 } },
    { type: "error", message: "quota exceeded" },
  ], 1);
  near(p.lastCumulativeCost, PRIOR + O_COST, "lastCumulativeCost");
});

test("Codex: a non-zero exit after the turn's usage keeps its cost", () => {
  const p = runTurn(bare(CodexProvider), "gpt-5.4", [
    { type: "turn.completed", usage: { input_tokens: 10_000, cached_input_tokens: 0, output_tokens: 1_000, reasoning_output_tokens: 0 } },
  ], 1);
  near(p.lastCumulativeCost, PRIOR + O_COST, "lastCumulativeCost");
});

test("Gemini CLI: stats that arrive after a fatal error event are kept", () => {
  const p = runTurn(bare(GeminiCliProvider), "gemini-3.8-flash", [
    { type: "error", message: "model crashed" },
    { type: "result", status: "error", stats: { input_tokens: 10_000, output_tokens: 1_000, total_tokens: 11_000 } },
  ], 1);
  near(p.lastCumulativeCost, PRIOR + G_COST, "lastCumulativeCost");
});

test("Gemini CLI: a non-zero exit after the stats keeps their cost", () => {
  const p = runTurn(bare(GeminiCliProvider), "gemini-3.8-flash", [
    { type: "result", status: "success", stats: { input_tokens: 10_000, output_tokens: 1_000, total_tokens: 11_000 } },
  ], 1);
  near(p.lastCumulativeCost, PRIOR + G_COST, "lastCumulativeCost");
});

test("Antigravity: an ERROR result with usage keeps its cost", () => {
  const usage = { input_tokens: 10_000, output_tokens: 1_000, thinking_tokens: 0, cache_read_tokens: 0, total_tokens: 11_000 };
  const p = runTurn(bare(AntigravityCliProvider), "gemini-3.8-flash", [
    { event: "result", result: { conversation_id: "c", status: "ERROR", response: "", error: "quota", usage } },
  ], 1);
  near(p.lastCumulativeCost, PRIOR + G_COST, "lastCumulativeCost");
});

test("CLIs: a failure with no usage reported adds nothing", () => {
  near(runTurn(bare(CodexProvider), "gpt-5.4", [{ type: "error", message: "quota exceeded" }], 1).lastCumulativeCost, PRIOR, "codex");
  near(runTurn(bare(GeminiCliProvider), "gemini-3.8-flash", [{ type: "error", message: "model crashed" }], 1).lastCumulativeCost, PRIOR, "gemini-cli");
  near(runTurn(bare(AntigravityCliProvider), "gemini-3.8-flash", [{ event: "result", result: { conversation_id: "c", status: "ERROR", response: "", error: "quota" } }], 1).lastCumulativeCost, PRIOR, "agy");
});
