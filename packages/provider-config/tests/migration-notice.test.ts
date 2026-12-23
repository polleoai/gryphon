/**
 * #47: a retired-model migration that moves users to a pricier model, a
 * smaller context window, or a model the registry can't compare (the old id
 * has no price left) MUST show a one-time Notice. Owner rulings 2026-11-20:
 * "A" (the cheaper Anthropic moves stay silent) and "1." (flag every entry
 * the rule covers, starting with the 13 that shipped silently).
 *
 * "Smaller" is checked where both models record contextTokens (Anthropic
 * today); price is checked on the base tier's input and output rates.
 */

const { test } = require("node:test");
const assert = require("node:assert/strict");

const r = require("../src/registry");

type Rates = { input: number; output: number };
const entry = (id: string) => r.MODELS.find((m: { id: string }) => m.id === id);

// Why a migration needs a Notice, or null when it may stay silent.
function noticeReason(from: string, to: string): string | null {
  const a = entry(from), b = entry(to);
  if (!a || !b) return "uncomparable";
  if (b.pricing.input > a.pricing.input || b.pricing.output > a.pricing.output) return "pricier";
  if (a.contextTokens != null && b.contextTokens != null && b.contextTokens < a.contextTokens) return "smaller";
  return null;
}

const migrations = Object.entries(r.RETIRED_MODEL_MIGRATION) as Array<[string, string]>;
const flagged = (from: string) => Object.prototype.hasOwnProperty.call(r.RETIRED_MODEL_NOTICE, from);

test("#47 every pricier, smaller or uncomparable migration is flagged for a Notice", () => {
  const missing = migrations
    .map(([from, to]) => ({ from, to, why: noticeReason(from, to) }))
    .filter((m) => m.why && !flagged(m.from))
    .map((m) => `${m.from} -> ${m.to} (${m.why})`);
  assert.deepEqual(missing, [], "add these to RETIRED_MODEL_NOTICE");
});

test("#47 only migrations the rule covers are flagged (the cheaper Anthropic moves stay silent)", () => {
  for (const from of Object.keys(r.RETIRED_MODEL_NOTICE)) {
    assert.ok(Object.prototype.hasOwnProperty.call(r.RETIRED_MODEL_MIGRATION, from), `${from} is not a migration`);
    assert.ok(noticeReason(from, r.RETIRED_MODEL_MIGRATION[from]), `${from} needs no Notice`);
  }
  for (const id of ["claude-haiku-4-5", "claude-fable-5-1", "claude-opus-4-8", "claude-sonnet-4-6"]) {
    assert.equal(flagged(id), false, id);
  }
});

test("#47 today's flagged set is the 13 that shipped silently", () => {
  assert.deepEqual(Object.keys(r.RETIRED_MODEL_NOTICE).sort(), [
    "gemini-2.5-flash", "gemini-2.5-flash-lite", "gemini-2.5-pro", "gemini-3-flash-preview",
    "gemini-3.1-flash-lite", "gpt-4.1", "gpt-4.1-nano", "gpt-5", "gpt-5-mini", "gpt-5.4-mini",
    "o3", "o3-mini", "o4-mini",
  ]);
});

test("#47 a removed id's Notice records the price it had; a listed id's doesn't", () => {
  for (const [from, n] of Object.entries(r.RETIRED_MODEL_NOTICE) as Array<[string, { was?: Rates }]>) {
    if (entry(from)) {
      assert.equal(n.was, undefined, `${from} is listed: its price comes from MODELS`);
    } else {
      assert.ok(n.was && n.was.input > 0 && n.was.output > 0, `${from} needs was: { input, output }`);
    }
  }
});

test("#47 retirementNoticeFor gives the successor, its label and old/new prices", () => {
  assert.deepEqual(r.retirementNoticeFor("gemini-2.5-flash"), {
    to: "gemini-3.7-flash", toLabel: "Gemini 3.7 Flash",
    was: { input: 0.30, output: 2.50 }, now: { input: 1.50, output: 7.50 },
    wasContext: null, nowContext: null,
  });
  // Removed ids use the price they had when removed (registry before 6f37336).
  assert.deepEqual(r.retirementNoticeFor("o3")?.was, { input: 2.00, output: 8.00 });
  assert.equal(r.retirementNoticeFor("o3")?.to, "gpt-6.1-sol");
  for (const id of ["claude-haiku-4-5", "claude-fable-5-1", "gpt-4o", "claude-future-9", ""]) {
    assert.equal(r.retirementNoticeFor(id), null, id);
  }
});
