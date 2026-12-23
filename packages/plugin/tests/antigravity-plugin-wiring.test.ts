/**
 * Issue #19 — plugin-shell wiring for the antigravity-cli provider.
 *
 * The provider itself (spawn, event parsing, binary resolution) lives in
 * provider-runtime and is covered by its own suites. This file pins the
 * *shell* half: unless every one of these holds, the provider exists but no
 * user can reach it — it isn't in the Provider dropdown, has no path field to
 * point at a non-standard `agy`, and falls through to Anthropic's model list
 * instead of Gemini's.
 *
 * The gap this file closes was real: v2.8.0's runtime shipped the provider
 * with zero plugin-package references to it.
 */

const { test } = require("node:test");
const assert = require("node:assert/strict");
const Module = require("module");

const stubPath = require.resolve("./_stubs/obsidian.ts");
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...args) {
  if (request === "obsidian") return stubPath;
  return originalResolve.call(this, request, ...args);
};

const { _el, _allSettings } = require("./_stubs/obsidian.ts");
const { PROVIDER_PREFS, FALLBACK_PROVIDER_PREFS, DEFAULT_SETTINGS } = require("../src/constants");

const noopCtx = { rerenderSelf() {}, rerenderAll() {} };
const names = (panel) => _allSettings(panel).map((s) => s.name);

// ── Selectable at all ────────────────────────────────────────────────────

test("antigravity-cli is an option in the Provider dropdown", () => {
  const entry = PROVIDER_PREFS.find((p) => p.value === "antigravity-cli");
  assert.ok(entry, "PROVIDER_PREFS must contain antigravity-cli — without it the provider is unreachable");
  assert.ok(entry.label && entry.label.length > 0, "entry needs a dropdown label");
  assert.ok(entry.desc && entry.desc.length > 0, "entry needs a description");
});

test("antigravity-cli is offered as a failover target", () => {
  assert.ok(
    FALLBACK_PROVIDER_PREFS.some((p) => p.value === "antigravity-cli"),
    "FALLBACK_PROVIDER_PREFS derives from PROVIDER_PREFS, so this follows — pinned so a future split can't silently drop it",
  );
});

test("DEFAULT_SETTINGS carries an antigravityPath key", () => {
  assert.equal(
    DEFAULT_SETTINGS.antigravityPath, "",
    "factory.ts reads settings.antigravityPath; an absent default means the manual override can never persist",
  );
});

// ── Credential / path row ────────────────────────────────────────────────

test("_credentialFieldsFor maps antigravity-cli to its path field only", () => {
  const { _credentialFieldsFor } = require("../src/settings-view");
  assert.deepEqual(
    _credentialFieldsFor("antigravity-cli"), ["antigravityPath"],
    "agy owns its own auth (like codex-cli) — no Google API key row",
  );
});

test("antigravity-cli renders the Antigravity CLI path row, not a Google key row", () => {
  const host = { settings: { providerPreference: "antigravity-cli" }, saveSettings: async () => {} };
  const panel = _el();
  const { renderSetupPanel } = require("../src/settings-view");
  renderSetupPanel(host, panel, noopCtx);
  const n = names(panel);
  assert.ok(n.includes("Antigravity CLI path"));
  assert.ok(!n.includes("Google API key"), "auth is CLI-owned; a key field here would mislead");
  assert.ok(!n.includes("Anthropic API key"));
});

test("Antigravity CLI path row is on par with the other CLI rows (status pill + Re-detect)", () => {
  const host = { settings: { providerPreference: "antigravity-cli" }, saveSettings: async () => {} };
  const panel = _el();
  const { renderSetupPanel } = require("../src/settings-view");
  renderSetupPanel(host, panel, noopCtx);
  const row = _allSettings(panel).find((s) => s.name === "Antigravity CLI path");
  assert.ok(row, "row present");
  assert.ok(
    row.nameEl.__created.some((c) => c.cls === "gryphon-cli-status-pill"),
    "renders the detection status pill",
  );
  assert.ok(
    row.controls.filter((c) => c.type === "button").some((b) => b.buttonText === "Re-detect"),
    "has a Re-detect button",
  );
});

test("the collapsed all-credentials group (auto) includes the Antigravity path row", () => {
  const host = { settings: { providerPreference: "auto" }, saveSettings: async () => {} };
  const panel = _el();
  const { renderSetupPanel } = require("../src/settings-view");
  renderSetupPanel(host, panel, noopCtx);
  assert.ok(names(panel).includes("Antigravity CLI path"));
});

// ── Model list: antigravity is Gemini-backed ─────────────────────────────

test("antigravity-cli uses the Gemini model dropdown, not Anthropic's", () => {
  const { _resetModelForProvider } = require("../src/settings-view");
  const { getAntigravityCliModelDropdownOptions } = require("@polleoai/gryphon-provider-runtime").pricing.google;
  const geminiIds = getAntigravityCliModelDropdownOptions().map((o) => o.id);
  // A stale cross-vendor id must be corrected to a Gemini id, not left as a
  // Claude one — otherwise the toolbar shows "claude-sonnet-5" while `agy`
  // is actually being spawned with a Gemini model.
  const resolved = _resetModelForProvider({
    settings: { providerPreference: "antigravity-cli", model: "claude-sonnet-5" },
  });
  assert.ok(
    geminiIds.includes(resolved),
    `antigravity-cli should resolve to a Gemini model, got ${resolved}`,
  );
});

test("_fallbackModelOptions offers only agy-catalog Gemini models for antigravity-cli", () => {
  const { _fallbackModelOptions } = require("../src/settings-view");
  const ids = _fallbackModelOptions("antigravity-cli").map((o) => o.id);
  // agy 1.5.25 (2026-12-07) lists only Gemini 4 Hydrogen.
  assert.deepEqual(ids, ["gemini-4-hydrogen"]);
  // agy rejects these outright — offering them was a dead option.
  assert.ok(!ids.includes("gemini-3.5-flash-lite"));
  assert.ok(!ids.includes("gemini-3.1-pro-preview"));
});

test("model menu, toolbar and provider-switch reset agree on agy's subset", () => {
  const { _modelOptionsForKind, modelButtonText } = require("../src/chat-view");
  const { _resetModelForProvider } = require("../src/settings-view");
  assert.deepEqual(
    _modelOptionsForKind("antigravity-cli").map((o) => o.value),
    ["gemini-4-hydrogen"],
  );
  // Persisted ids agy rejects, incl. the earlier Antigravity defaults
  // gemini-3.7-flash (dropped by agy 1.5.9) and gemini-3.8-flash (dropped by
  // agy 1.5.25, saved by every 2.13/2.14.0 user): the runtime coerces each to
  // gemini-4-hydrogen, so the toolbar must say so and a provider switch must
  // pick it.
  for (const model of ["gemini-3.8-flash", "gemini-3.7-flash", "gemini-3.5-flash-lite"]) {
    const settings = { providerPreference: "antigravity-cli", model };
    assert.match(modelButtonText(settings), /Gemini 4 Hydrogen/, model);
    assert.equal(_resetModelForProvider({ settings }), "gemini-4-hydrogen", model);
  }
});

test("toolbar Model button is brand-labelled Gemini for antigravity-cli", () => {
  const { modelButtonTitle } = require("../src/chat-view");
  assert.equal(modelButtonTitle({ providerPreference: "antigravity-cli" }), "Model (Gemini)");
});

// ── Known-kind registries ────────────────────────────────────────────────

test("antigravity-cli is a recognised provider kind in the chat-view label map", () => {
  const { _providerLabelFor } = require("../src/chat-view");
  assert.equal(
    _providerLabelFor("antigravity-cli"), "Antigravity CLI",
    "unknown kinds fall through to the raw string — the friendly label proves it's registered",
  );
});

test("extraProcessArgsByProvider accepts antigravity-cli as a valid key", () => {
  const src = require("node:fs").readFileSync(
    require.resolve("../src/chat-view.ts"), "utf8",
  );
  assert.match(
    src, /KNOWN_PROVIDER_KINDS[\s\S]{0,240}"antigravity-cli"/,
    "a per-provider extraArgs bucket keyed antigravity-cli must not be rejected as a typo",
  );
});

// 2.14.1 fallback (c): gemini-4-hydrogen is left out of the Google API menu
// until its API id is probed. A saved Hydrogen (e.g. carried over from
// Antigravity) still runs as Hydrogen on the Google API, so the toolbar must
// name it, as it does every model hidden from the menu, not claim the default.
test("Google API: a saved Gemini 4 Hydrogen, out of the API menu, is named in the toolbar", () => {
  const { modelButtonText } = require("../src/chat-view");
  const text = modelButtonText({ providerPreference: "google-api", googleApiKey: "AIza-test", model: "gemini-4-hydrogen" });
  assert.match(text, /gemini-4-hydrogen/);
  assert.doesNotMatch(text, /3\.7 Flash/);
});

// 2.14.1 QA L4: Hydrogen is out of every Google API and Gemini CLI list, not only the
// Default-model row: the toolbar menu and the Fallback-model picker too.
test("Google API and Gemini CLI: Hydrogen is in no model list, the toolbar names a saved one", () => {
  const { _modelOptionsForKind, modelButtonText } = require("../src/chat-view");
  const { _fallbackModelOptions } = require("../src/settings-view");
  for (const kind of ["google-api", "gemini-cli"]) {
    const menu = _modelOptionsForKind(kind).map((o) => o.value);
    const fallback = _fallbackModelOptions(kind).map((o) => o.id);
    assert.ok(!menu.includes("gemini-4-hydrogen"), `${kind} model menu: ${menu}`);
    assert.ok(!fallback.includes("gemini-4-hydrogen"), `${kind} fallback picker: ${fallback}`);
    assert.ok(menu.includes("gemini-3.8-flash"), `${kind} keeps 3.8 Flash: ${menu}`);
  }
  const text = modelButtonText({ providerPreference: "gemini-cli", model: "gemini-4-hydrogen" });
  assert.match(text, /gemini-4-hydrogen/);
});

// 2.14.1 QA L3, a decision pinned: a user who picks Hydrogen on Antigravity and then switches
// the provider to the Google API or Gemini CLI lands on the Google default (3.7 Flash, same
// price), not their earlier 3.8 Flash, until Hydrogen's API id is probed and it joins that menu.
test("switching from Antigravity's Hydrogen to the Google API or Gemini CLI resets to the Google default", () => {
  const { _resetModelForProvider } = require("../src/settings-view");
  for (const settings of [
    { providerPreference: "google-api", googleApiKey: "AIza-test", model: "gemini-4-hydrogen" },
    { providerPreference: "gemini-cli", model: "gemini-4-hydrogen" },
  ]) {
    assert.equal(_resetModelForProvider({ settings }), "gemini-3.7-flash", settings.providerPreference);
  }
});
