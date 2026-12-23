/**
 * Gemini bills a thinking model's "thoughts" at the output rate, and tokens of
 * tool-execution results fed back to the model (toolUsePromptTokenCount) at
 * the input rate. usageMetadata reports both apart from promptTokenCount /
 * candidatesTokenCount, and computeCost read neither: a thinking-heavy
 * Gemini 3.x call cost many times its estimate, and a spending cap missed it
 * (found by the 2.14.0 release review). Rates: registry gemini-3.8-flash
 * $1.50 / $7.50; gemini-3.1-pro-preview $2.00 / $12.00, over 200K prompt
 * tokens $4.00 / $18.00.
 */

const { test } = require("node:test");
const assert = require("node:assert/strict");

const google = require("../src/pricing/google");

const M = 1_000_000;
const near = (got: number, want: number) =>
  assert.ok(Math.abs(got - want) < 1e-12, `expected ${want}, got ${got}`);

test("thoughts are billed at the output rate", () => {
  const { cost } = google.computeCost({ promptTokenCount: 1_000, candidatesTokenCount: 100, thoughtsTokenCount: 9_000 }, "gemini-3.8-flash");
  near(cost, 1_000 / M * 1.50 + (100 + 9_000) / M * 7.50);
});

test("a reply that is all thinking still costs its thoughts", () => {
  const { cost } = google.computeCost({ promptTokenCount: 10, thoughtsTokenCount: M }, "gemini-3.8-flash");
  near(cost, 10 / M * 1.50 + 7.50);
});

test("tool-use prompt tokens are billed at the input rate", () => {
  const { cost } = google.computeCost({ promptTokenCount: 1_000, candidatesTokenCount: 0, toolUsePromptTokenCount: 4_000 }, "gemini-3.8-flash");
  near(cost, 5_000 / M * 1.50);
});

test("tool-use prompt tokens count toward the long-prompt tier", () => {
  // 150K prompt + 60K tool-use input = 210K > 200K: the whole request pays the tier.
  const { cost } = google.computeCost({ promptTokenCount: 150_000, candidatesTokenCount: 100, thoughtsTokenCount: 900, toolUsePromptTokenCount: 60_000 }, "gemini-3.1-pro-preview");
  near(cost, 210_000 / M * 4.00 + 1_000 / M * 18.00);
});

test("thoughts don't move a request into the long-prompt tier", () => {
  const { cost } = google.computeCost({ promptTokenCount: 150_000, candidatesTokenCount: 0, thoughtsTokenCount: 100_000 }, "gemini-3.1-pro-preview");
  near(cost, 150_000 / M * 2.00 + 100_000 / M * 12.00);
});

test("cached tokens are capped at the prompt count, not prompt + tool-use", () => {
  // A malformed block claiming more cached tokens than the prompt holds:
  // only promptTokenCount can be cached, so tool-use tokens pay full input.
  const { cost } = google.computeCost({ promptTokenCount: 1_000, cachedContentTokenCount: 5_000, toolUsePromptTokenCount: 4_000 }, "gemini-3.8-flash");
  near(cost, 1_000 / M * 0.15 + 4_000 / M * 1.50);
});

test("a bad thoughts or tool-use count reads as 0, never negative or NaN", () => {
  for (const bad of [-5, NaN, "12", null, Infinity]) {
    const { cost } = google.computeCost({ promptTokenCount: 1_000, candidatesTokenCount: 100, thoughtsTokenCount: bad, toolUsePromptTokenCount: bad }, "gemini-3.8-flash");
    near(cost, 1_000 / M * 1.50 + 100 / M * 7.50);
  }
});
