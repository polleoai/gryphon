/**
 * #59: cache reads pay each model's own cached rate.
 *
 * - Anthropic: a model with a registry `cached_input` rate pays it for cache
 *   reads (Sonnet 5.5 $0.10, Opus 5.5 $0.20, Fable 5.2 $0.20, Haiku 5.5
 *   $0.01 — Anthropic pricing page, read 2026-11-19); a model without one
 *   keeps 0.1x input. Cache writes stay 1.25x (Gryphon sets no 1-hour TTL).
 * - OpenAI / Google: the usage's cached tokens are part of the prompt count
 *   and pay `cached_input`; the rest pays `input`.
 */

const { test } = require("node:test");
const assert = require("node:assert/strict");

const anthropic = require("../src/pricing/anthropic");
const openai = require("../src/pricing/openai");
const google = require("../src/pricing/google");

const M = 1_000_000;
const near = (got: number, want: number) =>
  assert.ok(Math.abs(got - want) < 1e-9, `expected ${want}, got ${got}`);

test("#59 Anthropic 5.x models pay their own cache-read rate", () => {
  for (const [id, input, read] of [
    ["claude-sonnet-5-5", 2.00, 0.10],
    ["claude-opus-5-5", 4.00, 0.20],
    ["claude-fable-5-2", 8.00, 0.20],
    ["claude-haiku-5-5", 0.10, 0.01],
  ] as const) {
    const u = { input_tokens: 10_000, cache_read_input_tokens: 50_000, cache_creation_input_tokens: 4_000, output_tokens: 0 };
    near(anthropic.computeCost(u, id), (10_000 + 4_000 * 1.25) / M * input + 50_000 / M * read);
  }
});

test("#59 Anthropic models without a cached rate keep 0.1x input for reads", () => {
  near(anthropic.computeCost({ input_tokens: 0, cache_read_input_tokens: M, output_tokens: 0 }, "claude-sonnet-4-6"), 0.30);
});

test("#59 Anthropic unknown id's cache reads err high: 0.1x the default input", () => {
  near(anthropic.computeCost({ input_tokens: 0, cache_read_input_tokens: M, output_tokens: 0 }, "claude-future-9-9"), 0.20);
});

test("#59 OpenAI cached tokens pay cached_input, the rest of the prompt pays input", () => {
  const r = openai.computeCost(
    { prompt_tokens: M, completion_tokens: 0, prompt_tokens_details: { cached_tokens: 500_000 } }, "gpt-4o");
  near(r.cost, 500_000 / M * 2.50 + 500_000 / M * 1.25);
  near(r.breakdown.input, r.cost);
  assert.equal(r.breakdown.cachedTokens, 500_000);
});

test("#59 OpenAI long-context requests pay the long tier's cached rate", () => {
  const r = openai.computeCost(
    { prompt_tokens: 300_000, completion_tokens: 0, prompt_tokens_details: { cached_tokens: 100_000 } }, "gpt-6.1-sol");
  near(r.cost, 200_000 / M * 4.00 + 100_000 / M * 0.20);
});

test("#59 Google cached tokens pay cached_input, the rest of the prompt pays input", () => {
  const r = google.computeCost({ promptTokenCount: 100_000, candidatesTokenCount: 0, cachedContentTokenCount: 40_000 }, "gemini-2.5-pro");
  near(r.cost, 60_000 / M * 1.25 + 40_000 / M * 0.125);
  assert.equal(r.breakdown.cachedTokens, 40_000);
  // Over 200K the long tier's cached rate applies.
  near(google.computeCost({ promptTokenCount: 300_000, candidatesTokenCount: 0, cachedContentTokenCount: 100_000 }, "gemini-2.5-pro").cost,
    200_000 / M * 2.50 + 100_000 / M * 0.25);
});

test("#59 a cached count above the prompt count is capped at the prompt (never negative cost)", () => {
  const o = openai.computeCost({ prompt_tokens: 1_000, completion_tokens: 0, prompt_tokens_details: { cached_tokens: 5_000 } }, "gpt-4o");
  near(o.cost, 1_000 / M * 1.25);
  const g = google.computeCost({ promptTokenCount: 1_000, candidatesTokenCount: 0, cachedContentTokenCount: 5_000 }, "gemini-2.5-pro");
  near(g.cost, 1_000 / M * 0.125);
});

