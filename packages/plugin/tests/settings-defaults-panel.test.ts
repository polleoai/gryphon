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
const { renderDefaultsPanel } = require("../src/settings-view");

const noopCtx = { rerenderSelf() {}, rerenderAll() {} };
const names = (p) => _allSettings(p).map((s) => s.name);

test("renders Default model, effort, permissions, open-in-main-tab", () => {
  const host = { settings: { providerPreference: "anthropic-api", model: "claude-sonnet-4-6" },
                 saveSettings: async () => {} };
  const panel = _el();
  renderDefaultsPanel(host, panel, noopCtx);
  const n = names(panel);
  for (const f of ["Default model", "Default effort", "Default permissions", "Open in main tab"]) {
    assert.ok(n.includes(f), `missing ${f}`);
  }
});

test("does NOT render provider credential or tuning rows", () => {
  const host = { settings: { providerPreference: "anthropic-api", model: "claude-sonnet-4-6" },
                 saveSettings: async () => {} };
  const panel = _el();
  renderDefaultsPanel(host, panel, noopCtx);
  const n = names(panel);
  assert.ok(!n.includes("Anthropic API key"));
  assert.ok(!n.includes("Connection timeout (seconds)"));
});

// 2.14.1 (gryphon-20): agy 1.5.25 serves only Gemini 4 Hydrogen. On
// Antigravity the Default model row must offer only what agy accepts and move
// a saved id agy rejects (gemini-3.8-flash, saved by every 2.13/2.14.0 user)
// to the Antigravity default, as the toolbar and the spawn already do.
const modelRow = (p) => _allSettings(p).find((s) => s.name === "Default model").controls[0];

test("Antigravity: Default model offers only agy's models and moves a saved 3.8 Flash to Hydrogen", () => {
  let saved = 0;
  const host = { settings: { providerPreference: "antigravity-cli", model: "gemini-3.8-flash", effort: "medium" },
                 saveSettings: async () => { saved++; } };
  const panel = _el();
  renderDefaultsPanel(host, panel, noopCtx);
  const row = modelRow(panel);
  assert.deepEqual(row.options.map((o) => o.id), ["gemini-4-hydrogen"]);
  assert.equal(row.value, "gemini-4-hydrogen");
  assert.equal(host.settings.model, "gemini-4-hydrogen", "persisted, so every surface agrees");
  assert.equal(saved, 1);
});

test("Antigravity: an id outside agy's list falls back to the Antigravity default, not Google's", () => {
  // gemini-4-hydrogen-xhigh is agy vocabulary: it coerces to itself, isn't in
  // the row, so the row's fallback decides. Google's default (3.7 Flash) is
  // one agy rejects.
  const host = { settings: { providerPreference: "antigravity-cli", model: "gemini-4-hydrogen-xhigh", effort: "medium" },
                 saveSettings: async () => {} };
  const panel = _el();
  renderDefaultsPanel(host, panel, noopCtx);
  assert.equal(host.settings.model, "gemini-4-hydrogen");
  assert.equal(modelRow(panel).value, "gemini-4-hydrogen");
});

test("Google API: Default model keeps the Google API list and a saved 3.8 Flash", () => {
  let saved = 0;
  const host = { settings: { providerPreference: "google-api", googleApiKey: "AIza-test", model: "gemini-3.8-flash", effort: "medium" },
                 saveSettings: async () => { saved++; } };
  const panel = _el();
  renderDefaultsPanel(host, panel, noopCtx);
  const ids = modelRow(panel).options.map((o) => o.id);
  assert.ok(ids.includes("gemini-3.8-flash") && ids.includes("gemini-3.7-flash"));
  // Not on the Google API until a live probe of the id passes (review M1, (c)).
  assert.ok(!ids.includes("gemini-4-hydrogen"));
  assert.equal(host.settings.model, "gemini-3.8-flash");
  assert.equal(saved, 0);
});
