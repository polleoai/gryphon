/**
 * Thinking tokens are paid for on every Gemini path: the Google API provider
 * (usageMetadata.thoughtsTokenCount), Antigravity (usage.thinking_tokens) and
 * the Gemini CLI (stats.total_tokens beyond input + output). All three priced
 * output as candidates / output_tokens only, so a thinking-heavy turn
 * under-reported, and a spending cap let it through (2.14.0 release review).
 * Model: gemini-3.8-flash, $1.50 input / $7.50 output per million tokens.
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

const { GoogleProvider } = require("../src/providers/google-api/google-api");
const { AntigravityCliProvider } = require("../src/providers/antigravity-cli/antigravity-cli");
const { GeminiCliProvider } = require("../src/providers/gemini-cli/gemini-cli");
const { MockClient, textChunk, usageChunk } = require("./_stubs/gemini-mock-client");
const { BudgetExceededError } = require("../src/budget-error");

const M = 1_000_000;
const IN = 1.50, OUT = 7.50;
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-12, `cost ${a}, want ${b}`);

// ---- Google API ----------------------------------------------------------

test("Google API: a turn's cost includes each request's thoughts", async () => {
  const client = new MockClient();
  client.queueResponse({ chunks: [
    { candidates: [{ content: { parts: [{ functionCall: { name: "Glob", args: { pattern: "*.none" } } }] }, finishReason: "STOP" }] },
    usageChunk({ promptTokenCount: 1_000, candidatesTokenCount: 50, thoughtsTokenCount: 4_000 }),
  ] });
  client.queueResponse({ chunks: [textChunk("done", "STOP"), usageChunk({ promptTokenCount: 2_000, candidatesTokenCount: 100, thoughtsTokenCount: 6_000 })] });
  const p = new GoogleProvider("AIza", "/cwd", { client, model: "gemini-3.8-flash" });
  const r = await p.send("q");
  near(r.cost, (1_000 + 2_000) / M * IN + (50 + 4_000 + 100 + 6_000) / M * OUT);
});

test("Google API: a spending cap stops a call whose cost is mostly thinking", async () => {
  // 1,000 prompt tokens and 10 answer tokens, $0.0016; 200K thoughts, $1.50.
  const client = new MockClient();
  client.queueResponse({ chunks: [textChunk("ok", "STOP"), usageChunk({ promptTokenCount: 1_000, candidatesTokenCount: 10, thoughtsTokenCount: 200_000 })] });
  const p = new GoogleProvider("AIza", "/cwd", { client, model: "gemini-3.8-flash" });
  await assert.rejects(p.send("q", { maxUsdBudget: 1.00 }), (e) => {
    assert.ok(e instanceof BudgetExceededError || e.name === "BudgetExceededError", `got ${e && e.name}: ${e && e.message}`);
    assert.ok(e.spent >= 1.00, `spent ${e.spent}`);
    return true;
  });
});

// ---- CLIs (their own result parsers) ----------------------------------------

function closeWith(p, prime) {
  Object.assign(p, { _turnText: "x", ...prime });
  let got = null, rejected = null;
  p._currentResolve = (r) => { got = r; };
  p._currentReject = (e) => { rejected = e; };
  p._handleClose(0);
  assert.equal(rejected, null, `unexpected reject: ${rejected && rejected.message}`);
  assert.ok(got, "result resolved");
  return got;
}
const bare = (Cls) => new Cls({ config: {}, hostAdapter: { notify: () => {} } });

test("Antigravity: thinking_tokens are billed at the output rate", () => {
  // As agy prints it (total = input + output + thinking).
  const usage = { input_tokens: 10_000, output_tokens: 200, thinking_tokens: 5_000, cache_read_tokens: 0, total_tokens: 15_200 };
  const r = closeWith(bare(AntigravityCliProvider), { resolvedModel: "gemini-3.8-flash", _lastResult: { status: "SUCCESS", response: "x", usage } });
  near(r.cost, 10_000 / M * IN + 5_200 / M * OUT);
});

test("Antigravity: thinking_tokens are billed when total_tokens is absent", () => {
  const usage = { input_tokens: 10_000, output_tokens: 200, thinking_tokens: 5_000, cache_read_tokens: 0 };
  const r = closeWith(bare(AntigravityCliProvider), { resolvedModel: "gemini-3.8-flash", _lastResult: { status: "SUCCESS", response: "x", usage } });
  near(r.cost, 10_000 / M * IN + 5_200 / M * OUT);
});

test("Antigravity: tokens in total_tokens beyond input + output + thinking are billed at the output rate", () => {
  const usage = { input_tokens: 10_000, output_tokens: 200, total_tokens: 13_200 };
  const r = closeWith(bare(AntigravityCliProvider), { resolvedModel: "gemini-3.8-flash", _lastResult: { status: "SUCCESS", response: "x", usage } });
  near(r.cost, 10_000 / M * IN + 3_200 / M * OUT);
});

test("Antigravity: cached tokens inside input_tokens are not billed twice", () => {
  const usage = { input_tokens: 1_000, output_tokens: 100, thinking_tokens: 0, cache_read_tokens: 1_000, total_tokens: 1_100 };
  const r = closeWith(bare(AntigravityCliProvider), { resolvedModel: "gemini-3.8-flash", _lastResult: { status: "SUCCESS", response: "x", usage } });
  near(r.cost, 1_000 / M * IN + 100 / M * OUT);
});

test("Gemini CLI: tokens in total_tokens beyond input + output (thoughts) are billed at the output rate", () => {
  const stats = { input_tokens: 1_000, output_tokens: 500, cached: 200, total_tokens: 4_500 };
  const r = closeWith(bare(GeminiCliProvider), { resolvedModel: "gemini-3.8-flash", _lastStats: stats });
  near(r.cost, 800 / M * IN + 200 / M * 0.15 + 3_500 / M * OUT);
});

test("Gemini CLI: total_tokens equal to input + output adds nothing", () => {
  const stats = { input_tokens: 1_000, output_tokens: 500, cached: 200, total_tokens: 1_500 };
  const r = closeWith(bare(GeminiCliProvider), { resolvedModel: "gemini-3.8-flash", _lastStats: stats });
  near(r.cost, 800 / M * IN + 200 / M * 0.15 + 500 / M * OUT);
});
