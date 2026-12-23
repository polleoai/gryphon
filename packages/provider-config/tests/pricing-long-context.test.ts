/**
 * Issue #46: prompt-size pricing tiers.
 *
 * A request whose prompt is over a model's threshold pays the long-context
 * rates for the WHOLE request (input, cache and output). Rates and
 * thresholds, read 2026-11-19 from the vendors' pricing pages:
 *   Anthropic  platform.claude.com/docs/en/about-claude/pricing
 *              Haiku 5.5: up to 100,000 → $0.10/$0.50; over → $0.50/$2.50.
 *              The prompt counts cache reads and writes too.
 *   OpenAI     developers.openai.com/api/docs/pricing
 *              ">272K input tokens" long context on gpt-6-astra, gpt-6.1-sol,
 *              gpt-6-luna, gpt-5.6-terra, gpt-5.6-luna, gpt-5.5, gpt-5.4.
 *   Google     aistudio.google.com/docs/pricing
 *              "prompts > 200k tokens" on gemini-3.1-pro-preview, gemini-2.5-pro.
 * OpenAI and Google don't say whether the higher rate covers the whole
 * request; charging all of it keeps the estimate from ever under-reporting.
 */

const { test } = require("node:test");
const assert = require("node:assert/strict");
const anthropic = require("../src/pricing/anthropic");
const openai = require("../src/pricing/openai");
const google = require("../src/pricing/google");
const registry = require("../src/registry");

const M = 1_000_000;
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-12, `${a} != ${b}`);

test("#46 Anthropic Haiku 5.5: up to 100K prompt pays the short rate", () => {
  near(anthropic.computeCost({ input_tokens: 50_000, output_tokens: 1_000 }, "claude-haiku-5-5"),
    50_000 / M * 0.10 + 1_000 / M * 0.50);
  near(anthropic.computeCost({ input_tokens: 100_000, output_tokens: 1_000 }, "claude-haiku-5-5"),
    100_000 / M * 0.10 + 1_000 / M * 0.50);
});

test("#46 Anthropic Haiku 5.5: over 100K pays $0.50/$2.50 on the whole request", () => {
  near(anthropic.computeCost({ input_tokens: 150_000, output_tokens: 2_000 }, "claude-haiku-5-5"),
    150_000 / M * 0.50 + 2_000 / M * 2.50);
});

test("#46 Anthropic Haiku 5.5: cache reads and writes count toward the threshold and pay the long rate", () => {
  const u = { input_tokens: 60_000, cache_read_input_tokens: 30_000, cache_creation_input_tokens: 20_000, output_tokens: 100 };
  near(anthropic.computeCost(u, "claude-haiku-5-5"),
    (60_000 + 20_000 * 1.25 + 30_000 * 0.1) / M * 0.50 + 100 / M * 2.50);
});

test("#46 Anthropic: models without a tier stay flat over 100K", () => {
  near(anthropic.computeCost({ input_tokens: 500_000, output_tokens: 0 }, "claude-sonnet-5-5"), 500_000 / M * 2.00);
});

test("#46 OpenAI: >272K input pays the long-context rate; 272K exactly doesn't", () => {
  near(openai.computeCost({ prompt_tokens: 272_000, completion_tokens: 0 }, "gpt-6.1-sol").cost, 272_000 / M * 2.00);
  near(openai.computeCost({ prompt_tokens: 300_000, completion_tokens: 1_000 }, "gpt-6.1-sol").cost,
    300_000 / M * 4.00 + 1_000 / M * 15.00);
  near(openai.computeCost({ prompt_tokens: 300_000, completion_tokens: 1_000 }, "gpt-4o").cost,
    300_000 / M * 2.50 + 1_000 / M * 10.00);
});

test("#46 Google: >200K prompt pays the long rate on 3.1 Pro and 2.5 Pro only", () => {
  near(google.computeCost({ promptTokenCount: 250_000, candidatesTokenCount: 1_000 }, "gemini-3.1-pro-preview").cost,
    250_000 / M * 4.00 + 1_000 / M * 18.00);
  near(google.computeCost({ promptTokenCount: 200_000, candidatesTokenCount: 0 }, "gemini-3.1-pro-preview").cost,
    200_000 / M * 2.00);
  near(google.computeCost({ promptTokenCount: 250_000, candidatesTokenCount: 0 }, "gemini-2.5-pro").cost, 250_000 / M * 2.50);
  near(google.computeCost({ promptTokenCount: 250_000, candidatesTokenCount: 0 }, "gemini-2.5-flash").cost, 250_000 / M * 0.30);
});

test("#46 registry: the tiered models and their long rates are the ones the pricing pages list", () => {
  const want = {
    anthropic: { "claude-haiku-5-5": [100_000, 0.50, 2.50] },
    openai: {
      "gpt-6-astra": [272_000, 20.00, 75.00], "gpt-6.1-sol": [272_000, 4.00, 15.00],
      "gpt-6-luna": [272_000, 0.20, 0.75], "gpt-5.6-terra": [272_000, 4.00, 18.00],
      "gpt-5.6-luna": [272_000, 0.40, 1.80], "gpt-5.5": [272_000, 10.00, 45.00],
      "gpt-5.4": [272_000, 5.00, 22.50],
    },
    google: { "gemini-3.1-pro-preview": [200_000, 4.00, 18.00], "gemini-2.5-pro": [200_000, 2.50, 15.00] },
  };
  for (const [vendor, models] of Object.entries(want)) {
    const tiered = registry.modelsByVendor(vendor).filter((m) => m.longContext).map((m) => m.id).sort();
    assert.deepEqual(tiered, Object.keys(models).sort(), `${vendor} tiered set`);
    for (const [id, [above, input, output]] of Object.entries(models)) {
      const lc = registry.modelsByVendor(vendor).find((m) => m.id === id).longContext;
      assert.deepEqual([lc.above, lc.pricing.input, lc.pricing.output], [above, input, output], id);
    }
  }
});
