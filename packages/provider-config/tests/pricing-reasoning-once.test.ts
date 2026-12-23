/**
 * Sweep for unpriced tokens (2.14.0, #53 class): reasoning tokens that a
 * provider reports INSIDE the output count are priced once, at the output
 * rate, never added on top and never dropped.
 * - OpenAI chat.completions: completion_tokens includes
 *   completion_tokens_details.reasoning_tokens.
 * - Anthropic: extended thinking is inside output_tokens (no separate field).
 * gpt-5.4: $2.50 / $15.00; claude-haiku-5-5: $0.10 / $0.50.
 */

const { test } = require("node:test");
const assert = require("node:assert/strict");

const openai = require("../src/pricing/openai");
const anthropic = require("../src/pricing/anthropic");

const M = 1_000_000;
const near = (got: number, want: number) =>
  assert.ok(Math.abs(got - want) < 1e-12, `expected ${want}, got ${got}`);

test("OpenAI: reasoning tokens inside completion_tokens are priced once", () => {
  const { cost } = openai.computeCost({ prompt_tokens: 1_000, completion_tokens: 5_000, completion_tokens_details: { reasoning_tokens: 4_500 } }, "gpt-5.4");
  near(cost, 1_000 / M * 2.50 + 5_000 / M * 15.00);
});

test("Anthropic: thinking inside output_tokens is priced once", () => {
  near(anthropic.computeCost({ input_tokens: 1_000, output_tokens: 5_000 }, "claude-haiku-5-5"), 1_000 / M * 0.10 + 5_000 / M * 0.50);
});
