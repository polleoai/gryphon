const { test } = require("node:test");
const assert = require("node:assert/strict");
const registry = require("../src/registry");

test("registry exports allModels(), modelsByVendor(), priceFor()", () => {
  assert.equal(typeof registry.allModels, "function");
  assert.equal(typeof registry.modelsByVendor, "function");
  assert.equal(typeof registry.priceFor, "function");
});

test("modelsByVendor('anthropic') returns Anthropic-only entries", () => {
  const anthropicModels = registry.modelsByVendor("anthropic");
  assert.ok(anthropicModels.length >= 3, "should have at least 3 Anthropic models");
  for (const m of anthropicModels) {
    assert.equal(m.vendor, "anthropic", `${m.id} should be vendor=anthropic`);
    assert.ok(m.id.startsWith("claude-"), `${m.id} should start with claude-`);
  }
});

test("priceFor('claude-sonnet-4-6', 'anthropic') returns the pricing object", () => {
  const p = registry.priceFor("claude-sonnet-4-6", "anthropic");
  assert.equal(p.input, 3.00);
  assert.equal(p.output, 15.00);
});

test("priceFor unknown id falls back to vendor default", () => {
  const p = registry.priceFor("claude-future-9-9", "anthropic");
  assert.equal(p.input, 2.00, "Anthropic _default uses the default (Sonnet 5.5) pricing");
});

test("aliasFor('opus', 'anthropic') returns claude-opus-5-5", () => {
  assert.equal(registry.aliasFor("opus", "anthropic"), "claude-opus-5-5");
});

test("aliasFor('opus', 'openai') returns gpt-6.1-sol (cost-ceiling: not gpt-6-astra)", () => {
  assert.equal(registry.aliasFor("opus", "openai"), "gpt-6.1-sol");
});

test("aliasFor('opus', 'google') returns gemini-3.1-pro-preview", () => {
  assert.equal(registry.aliasFor("opus", "google"), "gemini-3.1-pro-preview");
});

test("defaultModelFor returns the marked default per vendor", () => {
  assert.equal(registry.defaultModelFor("anthropic"), "claude-sonnet-5-5");
  assert.equal(registry.defaultModelFor("openai"), "gpt-6.1-sol");
  assert.equal(registry.defaultModelFor("google"), "gemini-3.7-flash");
});

test("dropdownFor('anthropic') returns ordered {id,label,desc} entries", () => {
  const opts = registry.dropdownFor("anthropic");
  assert.ok(opts.length >= 3);
  for (const o of opts) {
    assert.equal(typeof o.id, "string");
    assert.equal(typeof o.label, "string");
    assert.equal(typeof o.desc, "string");
  }
});

test("isKnownModel correctly identifies registry entries", () => {
  assert.equal(registry.isKnownModel("claude-sonnet-4-6"), true);
  assert.equal(registry.isKnownModel("gpt-5.5"), true);
  assert.equal(registry.isKnownModel("gemini-2.5-flash"), true);
  assert.equal(registry.isKnownModel("nonexistent-model"), false);
});

test("contextTokensFor returns 1M for Sonnet 4.6 (Anthropic)", () => {
  assert.equal(registry.contextTokensFor("claude-sonnet-4-6"), 1_000_000);
});

test("coldStartMsFor returns 90s for Sonnet 4.6", () => {
  assert.equal(registry.coldStartMsFor("claude-sonnet-4-6"), 90_000);
});

test("legacyAliasMigrationFor('anthropic') returns the old-alias map", () => {
  const m = registry.legacyAliasMigrationFor("anthropic");
  assert.equal(m["haiku"], "claude-haiku-5-5");
  assert.equal(m["sonnet"], "claude-sonnet-5-5");
  assert.equal(m["opus"], "claude-opus-5-5");
  assert.equal(m["opus[1m]"], "claude-opus-5-5");
});

test("codexCliSupported subset of OpenAI models", () => {
  const set = registry.codexCliSupportedModels();
  // Codex 0.145's catalog with a ChatGPT sign-in (`codex debug models`, 2026-12-29) lists only this one.
  assert.deepEqual([...set].sort(), ["gpt-5.6-luna"]);
  assert.equal(set.has("gpt-5.6-terra"), false, "gpt-5.6-terra: refused by OpenAI's server for ChatGPT sign-ins since late 12-2026");
  assert.equal(set.has("gpt-5.5"), false, "gpt-5.5 left Codex's catalog");
  assert.equal(set.has("gpt-5"), false, "gpt-5 NOT in Codex CLI ChatGPT-auth whitelist");
  assert.equal(set.has("gpt-4o"), false);
});

test("priceFor with unknown vendor throws (Fix 2 — replaces old warn-once behavior)", () => {
  // priceFor now throws immediately on unknown vendor rather than silently
  // falling back to OpenAI pricing (which would 4× underbill Anthropic calls
  // on a vendor typo). This is the Fix 2 behavior update — the old warn-once
  // test is replaced by the new throws test below.
  assert.throws(
    () => registry.priceFor("nonexistent-id", "test-vendor-unknown-throw"),
    /unknown vendor "test-vendor-unknown-throw"/,
  );
});

test("defaultModelFor with unknown vendor warns once via console.warn", () => {
  const captured = [];
  const orig = console.warn;
  console.warn = (...a) => captured.push(a.join(" "));
  try {
    registry.defaultModelFor("test-vendor-fix3-A");
    registry.defaultModelFor("test-vendor-fix3-A");
    const matching = captured.filter((s) => s.includes("test-vendor-fix3-A"));
    assert.equal(matching.length, 1);
  } finally {
    console.warn = orig;
  }
});

test("aliasFor identity passthrough for concrete vendor id", () => {
  // Documented behavior: passing a concrete id that belongs to the vendor
  // returns the id unchanged.
  assert.equal(registry.aliasFor("claude-sonnet-4-6", "anthropic"), "claude-sonnet-4-6");
  assert.equal(registry.aliasFor("gpt-5.5", "openai"), "gpt-5.5");
  // Cross-vendor mismatch still returns null.
  assert.equal(registry.aliasFor("gpt-5.5", "anthropic"), null);
});

// Fix 1: MODELS array immutability
test("MODELS array is frozen and allModels() returns a copy", () => {
  const ms = registry.allModels();
  // The returned array is a copy — mutating it doesn't affect the next call
  const ms2 = registry.allModels();
  assert.notEqual(ms, ms2, "allModels should return distinct array instances");
  // And modifying the copy does not corrupt the registry
  ms.push({ id: "evil", vendor: "evil" });
  const ms3 = registry.allModels();
  assert.equal(ms3.find((m) => m.id === "evil"), undefined, "push on returned array must not corrupt registry");
});

test("Individual MODEL entries are frozen (Fix 1)", () => {
  const m = registry.allModels()[0];
  assert.ok(Object.isFrozen(m), "model entry should be frozen");
  const originalId = m.id;
  // In sloppy mode the assignment is silently ignored on a frozen object;
  // in strict mode it throws. Either way the value must not change.
  try { m.id = "tampered"; } catch (_) { /* strict mode — expected */ }
  assert.equal(m.id, originalId, "frozen entry: id must not be writable");
});

// Fix 2: priceFor throws on unknown vendor
test("priceFor throws on unknown vendor (Fix 2)", () => {
  assert.throws(
    () => registry.priceFor("some-id", "antrhopic"),
    /unknown vendor "antrhopic"/,
  );
});

// Fix 10: isDefault uniqueness per vendor
test("each vendor has at most one isDefault: true entry (Fix 10)", () => {
  for (const vendor of ["anthropic", "openai", "google"]) {
    const defaults = registry.modelsByVendor(vendor).filter((m) => m.isDefault);
    assert.ok(
      defaults.length <= 1,
      `${vendor} has ${defaults.length} models with isDefault=true: ${defaults.map((m) => m.id).join(", ")} — should be 0 or 1`,
    );
  }
});

// Fix 11: contextTokensFor / coldStartMsFor with 0 values
test("contextTokensFor returns value when present, null when absent (Fix 11)", () => {
  // A model we know has a value
  assert.equal(registry.contextTokensFor("claude-sonnet-4-6"), 1_000_000);
  // An unknown id returns null
  assert.equal(registry.contextTokensFor("nonexistent-id"), null);
});

test("coldStartMsFor returns value when present, null when absent (Fix 11)", () => {
  assert.equal(registry.coldStartMsFor("claude-sonnet-4-6"), 90_000);
  assert.equal(registry.coldStartMsFor("nonexistent-id"), null);
});

// ---------- retired-model migration (2026-10 lineup refresh) ----------

const _dropdownIds = () => new Set(
  ["anthropic", "openai", "google"].flatMap((v) => registry.dropdownFor(v).map((o) => o.id)),
);

test("every retirement successor is a current dropdown model", () => {
  // A successor that is itself hidden would leave the user on a model the
  // toolbar cannot label — the exact mismatch the migration exists to stop.
  const shown = _dropdownIds();
  for (const [from, to] of Object.entries(registry.RETIRED_MODEL_MIGRATION)) {
    assert.ok(shown.has(to), `${from} → ${to}, but ${to} is not in any dropdown`);
  }
});

test("no retired id is still offered in a dropdown", () => {
  const shown = _dropdownIds();
  for (const from of Object.keys(registry.RETIRED_MODEL_MIGRATION)) {
    assert.ok(!shown.has(from), `${from} is retired but still in a dropdown`);
  }
});

test("every hidden registry model has a retirement successor", () => {
  // Hidden = in the registry (priced) but in no menu at all. Without a
  // successor, a user pinned to it would run it under the default's label.
  // An `apiMenu: false` entry (Gemini 4 Hydrogen, 2.14.1) is shown on its
  // subset CLI's menu, and the toolbar names it by its own id on the API
  // paths, so it isn't hidden here (2.14.1-c gate, 12-14).
  const shown = new Set(
    ["anthropic", "openai", "google"].flatMap((v) => registry.dropdownFor(v, { includeApiHidden: true }).map((o) => o.id)),
  );
  for (const m of registry.allModels()) {
    if (shown.has(m.id)) continue;
    assert.ok(registry.retiredModelSuccessor(m.id), `hidden ${m.id} has no successor`);
  }
});

test("retirement successors stay within the same vendor", () => {
  for (const [from, to] of Object.entries(registry.RETIRED_MODEL_MIGRATION)) {
    const toEntry = registry.allModels().find((m) => m.id === to);
    const fromEntry = registry.allModels().find((m) => m.id === from);
    // Removed ids have no entry — check by prefix family instead.
    const family = (id) => (id.startsWith("claude-") ? "anthropic"
      : id.startsWith("gemini-") ? "google" : "openai");
    assert.equal(toEntry.vendor, fromEntry ? fromEntry.vendor : family(from), `${from} → ${to} crosses vendors`);
  }
});

test("vendor-shutdown ids are removed from the registry but still migrated", () => {
  for (const id of ["o3", "o3-mini", "o4-mini", "gpt-5", "gpt-5-mini", "gpt-4.1-nano"]) {
    assert.equal(registry.isKnownModel(id), false, `${id} should be removed`);
    assert.ok(registry.retiredModelSuccessor(id), `${id} needs a successor`);
  }
});

test("retiredModelSuccessor leaves current and unknown ids alone", () => {
  assert.equal(registry.retiredModelSuccessor("claude-sonnet-5-5"), null);
  assert.equal(registry.retiredModelSuccessor("gpt-future-9"), null, "forward-compat: unknown ids pass");
  assert.equal(registry.retiredModelSuccessor("constructor"), null, "no prototype-key leakage");
});

test("Codex ChatGPT-auth set keeps only ids verified on every probed client", () => {
  const set = registry.codexCliSupportedModels();
  assert.ok(set.has("gpt-5.6-luna"), "Codex default must be supported");
  // gpt-6-luna worked on codex 0.160.1 but was rejected on 0.145.0, and
  // Gryphon cannot see the client version — it must not be offered.
  assert.equal(set.has("gpt-6-luna"), false);
  assert.equal(set.has("gpt-6.1-sol"), false);
  assert.equal(set.has("gpt-6-astra"), false);
});

test("antigravity-cli set is exactly the ids agy's catalog accepts", () => {
  const set = registry.antigravityCliSupportedModels();
  // agy 1.5.25 (self-updated 2026-12-07): only Gemini 4 Hydrogen.
  // scripts/cli-catalog-check.ts checks the ids actually sent against the live
  // `agy models`.
  assert.deepEqual([...set].sort(), ["gemini-4-hydrogen"]);
});

test("Gemini 4 Hydrogen is priced at Google's list rate and offered on Antigravity only", () => {
  // aistudio.google.com/docs/pricing (Standard, paid tier, read 2026-12-08):
  // $1.50 input, $7.50 output (incl. thinking), $0.075 caching (implicit only).
  assert.deepEqual({ ...registry.priceFor("gemini-4-hydrogen", "google") }, { input: 1.50, output: 7.50, cached_input: 0.075 });
  // The Google API id was never probed (2.14.1 review M1, fallback (c)): the
  // Google API menu leaves it out until a live probe passes; the Antigravity
  // menu, which agy's catalog backs, keeps it.
  const api = new Map(registry.dropdownFor("google").map((o) => [o.id, o]));
  assert.ok(!api.has("gemini-4-hydrogen"));
  assert.ok(api.has("gemini-3.8-flash"), "the Google API path keeps Gemini 3.8 Flash");
  const all = new Map(registry.dropdownFor("google", { includeApiHidden: true }).map((o) => [o.id, o]));
  assert.equal(all.get("gemini-4-hydrogen")?.label, "Gemini 4 Hydrogen");
});

// ── 2026-11 lineup: Claude Fable 5.2 + Claude Haiku 5.5 ──────────────────
test("Fable 5.2 and Haiku 5.5 are offered, priced and sized", () => {
  const opts = new Map(registry.dropdownFor("anthropic").map((o) => [o.id, o]));
  assert.equal(opts.get("claude-fable-5-2")?.label, "Fable 5.2");
  assert.equal(opts.get("claude-haiku-5-5")?.label, "Haiku 5.5");
  assert.deepEqual({ ...registry.priceFor("claude-fable-5-2", "anthropic") }, { input: 8.00, output: 40.00, cached_input: 0.20 });
  assert.deepEqual({ ...registry.priceFor("claude-haiku-5-5", "anthropic") }, { input: 0.10, output: 0.50, cached_input: 0.01 });
  assert.equal(registry.contextTokensFor("claude-fable-5-2"), 1_000_000);
  assert.equal(registry.contextTokensFor("claude-haiku-5-5"), 1_000_000);
});

test("the haiku alias resolves to Haiku 5.5 on Anthropic", () => {
  assert.equal(registry.aliasFor("haiku", "anthropic"), "claude-haiku-5-5");
});

test("Fable 5.1 and Haiku 4.5 leave the dropdown and migrate to their successors", () => {
  const shown = _dropdownIds();
  const successors = {
    "claude-fable-5-1": "claude-fable-5-2",
    "claude-haiku-4-5": "claude-haiku-5-5",
    // Fable 5 went to 5.1 before; it now goes straight to 5.2, not via a hidden model.
    "claude-fable-5": "claude-fable-5-2",
  };
  for (const [id, next] of Object.entries(successors)) {
    assert.ok(!shown.has(id), `${id} should not be selectable`);
    assert.equal(registry.retiredModelSuccessor(id), next);
    // Still priced, so cost estimates for past turns on it stay correct.
    assert.ok(registry.isKnownModel(id), `${id} should keep its pricing entry`);
  }
});

test("the Anthropic default is unchanged by the 2026-11 lineup", () => {
  assert.equal(registry.defaultModelFor("anthropic"), "claude-sonnet-5-5");
  assert.equal(registry.aliasFor("opus", "anthropic"), "claude-opus-5-5");
});

test("Mythos 5.2 is not listed: the probe failed on this account (2026-11-15)", () => {
  assert.equal(registry.isKnownModel("claude-mythos-5-2"), false);
});
