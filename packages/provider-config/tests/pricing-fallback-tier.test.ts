/**
 * Issue #46 follow-up: an unknown model id is priced as the vendor's default
 * model (VENDOR_FALLBACK_PRICING "tracks each vendor's default model"), so it
 * must also pay that model's long-context tier. Found by the 46 Tier A gate
 * (11-19): an unknown OpenAI id over 272K tokens paid gpt-6.1-sol's short
 * rate while gpt-6.1-sol itself paid the tier, under-reporting by half.
 */

const { test } = require("node:test");
const assert = require("node:assert/strict");
const anthropic = require("../src/pricing/anthropic");
const openai = require("../src/pricing/openai");
const google = require("../src/pricing/google");
const registry = require("../src/registry");

const near = (a, b, why) => assert.ok(Math.abs(a - b) < 1e-12, `${why}: ${a} != ${b}`);
// Prompt sizes on both sides of every vendor's threshold (100K / 200K / 272K).
const SIZES = [50_000, 150_000, 250_000, 1_000_000];

const VIEWS = {
  anthropic: (model, p) => anthropic.computeCost({ input_tokens: p, output_tokens: 10_000 }, model),
  openai: (model, p) => openai.computeCost({ prompt_tokens: p, completion_tokens: 10_000 }, model).cost,
  google: (model, p) => google.computeCost({ promptTokenCount: p, candidatesTokenCount: 10_000 }, model).cost,
};

for (const [vendor, cost] of Object.entries(VIEWS)) {
  test(`#46 ${vendor}: an unknown id costs what the vendor default does, at every prompt size`, () => {
    const def = registry.defaultModelFor(vendor);
    for (const p of SIZES) near(cost(`${vendor}-mystery-model`, p), cost(def, p), `${vendor} ${p} tokens vs ${def}`);
  });
}

test("#46 openai: an unknown id over 272K pays gpt-6.1-sol's long-context tier", () => {
  const r = openai.computeCost({ prompt_tokens: 1_000_000, completion_tokens: 0 }, "gpt-mystery");
  near(r.cost, 4.00, "1M input at the >272K rate");
});
