/**
 * Stage 3 (#18) Google/Gemini pricing + cost-calculation tests.
 *
 * Mirrors the OpenAI pricing test file so any cross-provider regressions
 * (e.g. dropdown integrity, _default fallback shape) surface symmetrically.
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

const {
  MODEL_PRICES,
  MODEL_ALIAS,
  DEFAULT_MODEL,
  resolveModel,
  priceFor,
  computeCost,
  getModelDropdownOptions,
} = require("../src/pricing/google");

// ---------- alias resolution ----------

test("resolveModel returns DEFAULT_MODEL (gemini-3.7-flash) for null/undefined/empty", () => {
  assert.equal(resolveModel(null), DEFAULT_MODEL);
  assert.equal(resolveModel(undefined), DEFAULT_MODEL);
  assert.equal(resolveModel(""), DEFAULT_MODEL);
  assert.equal(DEFAULT_MODEL, "gemini-3.7-flash");
});

test("resolveModel maps Anthropic-style aliases (haiku/sonnet/opus) to Gemini counterparts", () => {
  assert.equal(resolveModel("haiku"), "gemini-3.5-flash-lite");
  assert.equal(resolveModel("sonnet"), "gemini-3.7-flash");
  assert.equal(resolveModel("opus"), "gemini-3.1-pro-preview");
  assert.equal(resolveModel("opus[1m]"), "gemini-3.1-pro-preview");
});

test("resolveModel passes Gemini native ids through unchanged", () => {
  for (const id of [
    "gemini-2.5-pro", "gemini-2.5-flash", "gemini-2.5-flash-lite",
    "gemini-3.1-pro-preview", "gemini-3-flash-preview",
  ]) {
    assert.equal(resolveModel(id), id);
  }
});

test("resolveModel passes unknown ids through (priceFor handles fallback)", () => {
  assert.equal(resolveModel("gemini-99-imaginary"), "gemini-99-imaginary");
});

// ---------- price lookup + fallback ----------

test("priceFor returns the model's price for known models", () => {
  assert.deepEqual(priceFor("gemini-2.5-pro"), { input: 1.25, output: 10.00, cached_input: 0.125 });
  assert.deepEqual(priceFor("gemini-2.5-flash"), { input: 0.30, output: 2.50, cached_input: 0.03 });
});

test("priceFor returns _default for unknown models", () => {
  assert.deepEqual(priceFor("gemini-mystery"), MODEL_PRICES._default);
});

test("MODEL_PRICES has _default fallback row with all three fields", () => {
  assert.ok(MODEL_PRICES._default);
  assert.equal(typeof MODEL_PRICES._default.input, "number");
  assert.equal(typeof MODEL_PRICES._default.output, "number");
  assert.equal(typeof MODEL_PRICES._default.cached_input, "number");
});

test("every MODEL_PRICES entry has all three numeric, non-negative fields", () => {
  for (const [id, p] of Object.entries(MODEL_PRICES)) {
    assert.equal(typeof p.input, "number", `${id}: input`);
    assert.equal(typeof p.output, "number", `${id}: output`);
    assert.equal(typeof p.cached_input, "number", `${id}: cached_input`);
    assert.ok(p.input >= 0 && p.output >= 0 && p.cached_input >= 0, `${id}: must be non-negative`);
  }
});

// ---------- cost math ----------

test("computeCost returns 0 for null/undefined usage", () => {
  assert.equal(computeCost(null, "gemini-2.5-flash").cost, 0);
  assert.equal(computeCost(undefined, "gemini-2.5-flash").cost, 0);
});

// #46: gemini-2.5-pro has a "prompts > 200k tokens" tier. A prompt of exactly
// 200K is not over it and pays the short rate; over it, the long-context rate.
test("computeCost: gemini-2.5-pro, 200K input (at the threshold) + 1M output = $10.25", () => {
  const usage = { promptTokenCount: 200_000, candidatesTokenCount: 1_000_000 };
  const { cost } = computeCost(usage, "gemini-2.5-pro");
  // 200K × 1.25 + 1M × 10.00 = 0.25 + 10.00 = 10.25
  assert.equal(cost.toFixed(2), "10.25");
});

test("computeCost: gemini-2.5-pro over 200K, 1M input + 1M output = $17.50 (long-context tier)", () => {
  const usage = { promptTokenCount: 1_000_000, candidatesTokenCount: 1_000_000 };
  const { cost } = computeCost(usage, "gemini-2.5-pro");
  // 1M × 2.50 + 1M × 15.00 = 17.50
  assert.equal(cost.toFixed(2), "17.50");
});

test("computeCost: gemini-2.5-flash, 100K input + 50K output", () => {
  const usage = { promptTokenCount: 100_000, candidatesTokenCount: 50_000 };
  const { cost } = computeCost(usage, "gemini-2.5-flash");
  // 100K × 0.30/M + 50K × 2.50/M = 0.030 + 0.125 = 0.155
  assert.equal(cost.toFixed(4), "0.1550");
});

test("computeCost: cached tokens pay cached_input (#59; was full rate before)", () => {
  const noCache = computeCost(
    { promptTokenCount: 1_000_000, candidatesTokenCount: 0 },
    "gemini-2.5-pro",
  );
  const withCache = computeCost(
    {
      promptTokenCount: 1_000_000,
      candidatesTokenCount: 0,
      cachedContentTokenCount: 500_000,
    },
    "gemini-2.5-pro",
  );
  // gemini-2.5-pro, 1M prompt (over 200K: long tier): 500K uncached x $2.50
  // + 500K cached x $0.25.
  assert.ok(Math.abs(withCache.cost - (1.25 + 0.125)) < 1e-9, `got ${withCache.cost}`);
  assert.ok(withCache.cost < noCache.cost);
  assert.equal(withCache.breakdown.cachedTokens, 500_000);
  assert.equal(noCache.breakdown.cachedTokens, 0);
});

test("computeCost: breakdown reports input + output costs separately", () => {
  const { cost, breakdown } = computeCost(
    { promptTokenCount: 200_000, candidatesTokenCount: 1_000_000 },
    "gemini-2.5-pro",
  );
  assert.equal(breakdown.input, 0.25);
  assert.equal(breakdown.output, 10.00);
  assert.equal(cost, breakdown.input + breakdown.output);
});

test("computeCost: breakdown over 200K reports both halves at the long-context rate", () => {
  const { cost, breakdown } = computeCost(
    { promptTokenCount: 1_000_000, candidatesTokenCount: 1_000_000 },
    "gemini-2.5-pro",
  );
  assert.equal(breakdown.input, 2.5);
  assert.equal(breakdown.output, 15.00);
  assert.equal(cost, breakdown.input + breakdown.output);
});

test("computeCost: unknown model falls back to _default pricing (mirrors gemini-3.7-flash)", () => {
  const { cost: known } = computeCost(
    { promptTokenCount: 1_000_000, candidatesTokenCount: 0 },
    "gemini-3.7-flash",
  );
  const { cost: unknown } = computeCost(
    { promptTokenCount: 1_000_000, candidatesTokenCount: 0 },
    "gemini-mystery",
  );
  assert.equal(known, unknown);
});

test("computeCost: missing prompt/candidates token counts treated as 0", () => {
  assert.equal(computeCost({}, "gemini-2.5-pro").cost, 0);
  assert.equal(
    computeCost({ promptTokenCount: 200_000 }, "gemini-2.5-pro").cost,
    0.25,
  );
  assert.equal(
    computeCost({ promptTokenCount: 1_000_000 }, "gemini-2.5-pro").cost,
    2.5,  // over 200K: the long-context rate
  );
  assert.equal(
    computeCost({ candidatesTokenCount: 1_000_000 }, "gemini-2.5-pro").cost,
    10.00,
  );
});

// ---------- model dropdown ----------

test("getModelDropdownOptions returns array of {id, label}", () => {
  const opts = getModelDropdownOptions();
  assert.ok(Array.isArray(opts));
  assert.ok(opts.length >= 3);
  for (const o of opts) {
    assert.equal(typeof o.id, "string");
    assert.equal(typeof o.label, "string");
    assert.ok(o.id.length > 0 && o.label.length > 0);
  }
});

test("every dropdown option has a corresponding price row", () => {
  for (const { id } of getModelDropdownOptions()) {
    assert.ok(MODEL_PRICES[id], `dropdown id "${id}" must exist in MODEL_PRICES`);
  }
});

process.on("exit", () => {
  Module._resolveFilename = origResolve;
});
