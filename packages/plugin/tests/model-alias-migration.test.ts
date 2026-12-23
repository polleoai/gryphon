/**
 * v1.7.0 settings migration: persisted `settings.model` values that
 * used the old generic aliases (`haiku`/`sonnet`/`opus`/`opus[1m]`) must
 * be rewritten to concrete model IDs at load time. The CLI used to
 * resolve `sonnet` → "latest Sonnet" server-side, but on boxes whose
 * installed CLI predates Sonnet 4.6 the alias still resolves to
 * Sonnet 4.5 (200K context) — silently downgrading long-context users.
 *
 * Two invariants under test:
 *   1. Every alias in the migration table maps to a value that exists
 *      in the canonical MODELS dropdown (no orphan migrations).
 *   2. `_migrateSettings` rewrites the alias when present and leaves
 *      already-concrete IDs untouched (idempotent).
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("module");

const stubPath = require.resolve("./_stubs/obsidian.js");
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...args) {
  if (request === "obsidian") return stubPath;
  return originalResolve.call(this, request, ...args);
};

const { MODELS, MODEL_ALIAS_MIGRATION } = require("../src/constants");
const GryphonPlugin = require("../src/plugin");

test("every alias in MODEL_ALIAS_MIGRATION maps to a value present in MODELS", () => {
  const modelValues = new Set(MODELS.map((m) => m.value));
  for (const [alias, concreteId] of Object.entries(MODEL_ALIAS_MIGRATION)) {
    assert.ok(
      modelValues.has(concreteId),
      `alias ${alias} migrates to ${concreteId}, which is not in MODELS`,
    );
  }
});

test("migration covers exactly the v1.6.2 alias set (no more, no less)", () => {
  // If new aliases are added later, this test forces the author to
  // update both the table and this expectation — preventing silent
  // additions that might shadow new concrete IDs.
  const expectedAliases = ["haiku", "sonnet", "opus", "opus[1m]"];
  assert.deepEqual(
    Object.keys(MODEL_ALIAS_MIGRATION).sort(),
    expectedAliases.sort(),
  );
});

test("_migrateSettings rewrites old alias to concrete ID", () => {
  const stub = { settings: { model: "sonnet" } };
  GryphonPlugin.prototype._migrateSettings.call(stub, {});
  assert.equal(stub.settings.model, "claude-sonnet-5-5");
});

test("_migrateSettings rewrites opus[1m] to claude-opus-5-5 (preserves intent)", () => {
  const stub = { settings: { model: "opus[1m]" } };
  GryphonPlugin.prototype._migrateSettings.call(stub, {});
  assert.equal(stub.settings.model, "claude-opus-5-5");
});

test("_migrateSettings is idempotent on already-concrete model IDs", () => {
  for (const concreteId of MODELS.map((m) => m.value)) {
    const stub = { settings: { model: concreteId } };
    GryphonPlugin.prototype._migrateSettings.call(stub, {});
    assert.equal(stub.settings.model, concreteId,
      `migration must leave concrete ID ${concreteId} unchanged`);
  }
});

test("_migrateSettings tolerates missing model field", () => {
  const stub = { settings: {} };
  GryphonPlugin.prototype._migrateSettings.call(stub, {});
  // Undefined → undefined; the migration only rewrites string values.
  assert.equal(stub.settings.model, undefined);
});

test("_migrateSettings ignores non-string model values", () => {
  const stub = { settings: { model: 42 } };
  GryphonPlugin.prototype._migrateSettings.call(stub, {});
  assert.equal(stub.settings.model, 42);
});

// ---------- retired-model migration ----------

const migrateRetired = (settings) =>
  GryphonPlugin.prototype._migrateRetiredModels.call({ settings });

test("_migrateRetiredModels rewrites a hidden model to its successor", () => {
  const settings = { model: "claude-opus-4-8", fallbackModel: "" };
  const changes = migrateRetired(settings);
  assert.equal(settings.model, "claude-opus-5-5");
  assert.deepEqual(changes, [{ key: "model", from: "claude-opus-4-8", to: "claude-opus-5-5" }]);
});

test("_migrateRetiredModels covers fallbackModel too", () => {
  const settings = { model: "claude-sonnet-5-5", fallbackModel: "gemini-2.5-flash" };
  migrateRetired(settings);
  assert.equal(settings.model, "claude-sonnet-5-5", "current id untouched");
  assert.equal(settings.fallbackModel, "gemini-3.7-flash");
});

test("_migrateRetiredModels rewrites removed (vendor-shutdown) ids", () => {
  const settings = { model: "o4-mini", fallbackModel: "gpt-5" };
  migrateRetired(settings);
  assert.equal(settings.model, "gpt-5.6-terra");
  assert.equal(settings.fallbackModel, "gpt-6.1-sol");
});

test("_migrateRetiredModels is idempotent", () => {
  const settings = { model: "claude-sonnet-4-6", fallbackModel: "" };
  migrateRetired(settings);
  assert.deepEqual(migrateRetired(settings), [], "second load changes nothing");
});

test("_migrateRetiredModels moves Fable 5.1 and Haiku 4.5 to 5.2 / 5.5, in model and fallbackModel, once", () => {
  // 2026-11: both left the dropdown when their successors shipped.
  for (const [from, to] of [
    ["claude-fable-5-1", "claude-fable-5-2"],
    ["claude-haiku-4-5", "claude-haiku-5-5"],
  ]) {
    const settings = { model: from, fallbackModel: from };
    assert.deepEqual(migrateRetired(settings), [
      { key: "model", from, to },
      { key: "fallbackModel", from, to },
    ]);
    assert.equal(settings.model, to);
    assert.equal(settings.fallbackModel, to);
    assert.ok(MODELS.some((m) => m.value === to), `${to} must be selectable`);
    assert.deepEqual(migrateRetired(settings), [], `second load changes nothing for ${from}`);
    assert.equal(settings.model, to);
    assert.equal(settings.fallbackModel, to);
  }
});

test("_migrateRetiredModels leaves unknown and empty ids alone (forward-compat)", () => {
  const settings = { model: "claude-future-9-9", fallbackModel: "" };
  assert.deepEqual(migrateRetired(settings), []);
  assert.equal(settings.model, "claude-future-9-9");
});

test("legacy alias then retirement lands on a current id in one load", () => {
  // `sonnet` → alias table → claude-sonnet-5-5 (current), so no retirement
  // hop is needed; the two tables must never chain into a hidden id.
  const stub = { settings: { model: "sonnet", fallbackModel: "" } };
  GryphonPlugin.prototype._migrateSettings.call(stub, {});
  GryphonPlugin.prototype._migrateRetiredModels.call(stub);
  assert.ok(MODELS.some((m) => m.value === stub.settings.model), stub.settings.model);
});

test("loadSettings survives a failed save of the retired-model migration", async () => {
  // Read-only vault / sync lock: the plugin must still load, with the
  // migrated value in memory.
  const plugin = Object.create(GryphonPlugin.prototype);
  plugin.loadData = async () => ({ model: "claude-opus-4-8" });
  let saveAttempts = 0;
  plugin.saveData = async () => { saveAttempts++; throw new Error("EROFS"); };
  plugin._dropStalePerReloadSessionIds = () => {};
  plugin._stripStaleAntigravityHooks = () => {};
  const origWarn = console.warn;
  console.warn = () => {};
  try { await plugin.loadSettings(); } finally { console.warn = origWarn; }
  assert.equal(saveAttempts, 1);
  assert.equal(plugin.settings.model, "claude-opus-5-5");
});

test("loadSettings does not save when nothing was retired", async () => {
  const plugin = Object.create(GryphonPlugin.prototype);
  plugin.loadData = async () => ({ model: "claude-sonnet-5-5" });
  let saved = false;
  plugin.saveData = async () => { saved = true; };
  plugin._dropStalePerReloadSessionIds = () => {};
  plugin._stripStaleAntigravityHooks = () => {};
  await plugin.loadSettings();
  assert.equal(saved, false);
});

// ---------- #47: one-time Notice for pricier / uncomparable migrations ----------

const describeRetirement = (changes) =>
  GryphonPlugin.prototype._describeModelRetirement.call(GryphonPlugin.prototype, changes);

test("#47 a pricier migration's Notice names both models and both prices", () => {
  const msg = describeRetirement([{ key: "model", from: "gemini-2.5-flash", to: "gemini-3.7-flash" }]);
  assert.ok(msg, "a Notice is shown");
  for (const part of ["gemini-2.5-flash", "Gemini 3.7 Flash", "costs more", "$0.30 / $2.50", "$1.50 / $7.50"]) {
    assert.ok(msg.includes(part), `missing "${part}" in: ${msg}`);
  }
});

test("#47 a removed id's Notice uses the price it had", () => {
  const msg = describeRetirement([{ key: "fallbackModel", from: "o3", to: "gpt-6.1-sol" }]);
  assert.ok(msg && msg.includes("fallback model") && msg.includes("$2.00 / $8.00") && msg.includes("$2.00 / $10.00"), String(msg));
});

test("#47 the cheaper Anthropic moves stay silent", () => {
  assert.equal(describeRetirement([
    { key: "model", from: "claude-haiku-4-5", to: "claude-haiku-5-5" },
    { key: "fallbackModel", from: "claude-fable-5-1", to: "claude-fable-5-2" },
  ]), null);
  assert.equal(describeRetirement([]), null);
});

const fmt = (c, n) => GryphonPlugin.prototype._formatRetirementNotice.call({}, c, n);

test("#47 the Notice says \"costs more\" only when the new price is higher", () => {
  const cheaper = fmt({ key: "model", from: "old-x" },
    { toLabel: "New X", was: { input: 5, output: 25 }, now: { input: 2, output: 10 }, wasContext: null, nowContext: null });
  assert.ok(!cheaper.includes("costs more") && cheaper.includes("$5.00 / $25.00 -> $2.00 / $10.00"), cheaper);
  const pricier = fmt({ key: "model", from: "old-x" },
    { toLabel: "New X", was: { input: 2, output: 10 }, now: { input: 2, output: 12 }, wasContext: null, nowContext: null });
  assert.ok(pricier.includes("costs more"), pricier);
});

test("#47 a smaller context window is named in the Notice", () => {
  const msg = fmt({ key: "model", from: "old-x" },
    { toLabel: "New X", was: { input: 2, output: 10 }, now: { input: 1, output: 5 }, wasContext: 1_000_000, nowContext: 200_000 });
  assert.ok(msg.includes("context window is smaller: 1,000,000 -> 200,000 tokens") && !msg.includes("costs more"), msg);
});

test("#47 a silent and a flagged change together announce only the flagged one", () => {
  const msg = describeRetirement([
    { key: "model", from: "claude-opus-4-8", to: "claude-opus-5-5" },
    { key: "fallbackModel", from: "gpt-5.4-mini", to: "gpt-5.6-terra" },
  ]);
  assert.ok(msg && msg.includes("gpt-5.4-mini") && !msg.includes("claude-opus-4-8"), String(msg));
});
