/**
 * #47 (2.14.0 QA): the one-time Notice for a pricier / smaller / uncomparable
 * model migration runs through the real loadSettings: shown once, then the
 * saved settings carry the successor and the next load is silent. Saved
 * settings shapes from older releases go through the full load. A failed save
 * leaves the old id on disk, so the migration and its Notice run again on the
 * next load (pinned: that is the documented trade-off, not a silent loss).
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
process.on("exit", () => { Module._resolveFilename = originalResolve; });

const { Notice } = require("obsidian");
const GryphonPlugin = require("../src/plugin");

// loadSettings defers the Notice with window.setTimeout; run it at once.
const hadWindow = typeof globalThis.window !== "undefined";
if (!hadWindow) globalThis.window = {};
globalThis.window.setTimeout = (fn) => { fn(); return 0; };

// A plugin whose data.json is `disk`; saveData writes back unless `failSave`.
function pluginOn(disk, failSave = false) {
  const plugin = Object.create(GryphonPlugin.prototype);
  plugin.loadData = async () => (disk.data === null ? null : JSON.parse(JSON.stringify(disk.data)));
  plugin.saveData = async (d) => { if (failSave) throw new Error("EROFS"); disk.data = JSON.parse(JSON.stringify(d)); };
  plugin._dropStalePerReloadSessionIds = () => {};
  plugin._stripStaleAntigravityHooks = () => {};
  return plugin;
}
async function load(disk, failSave) {
  const before = Notice.shown.length;
  const plugin = pluginOn(disk, failSave);
  const warn = console.warn; console.warn = () => {};
  try { await plugin.loadSettings(); } finally { console.warn = warn; }
  return { plugin, notices: Notice.shown.slice(before).map((n) => String(n.message)) };
}

test("#47 a pricier migration shows its Notice once; the next load is silent", async () => {
  const disk = { data: { model: "gemini-2.5-flash" } };
  const first = await load(disk);
  assert.equal(first.notices.length, 1, "one Notice on the first load");
  assert.ok(first.notices[0].includes("gemini-2.5-flash") && first.notices[0].includes("costs more"), first.notices[0]);
  assert.equal(disk.data.model, "gemini-3.7-flash", "the successor is saved");
  const second = await load(disk);
  assert.equal(second.notices.length, 0, "no Notice on the next load");
  assert.equal(second.plugin.settings.model, "gemini-3.7-flash");
});

test("#47 a failed save shows the Notice again on the next load (the migration reruns)", async () => {
  const disk = { data: { model: "gemini-2.5-flash" } };
  assert.equal((await load(disk, true)).notices.length, 1);
  assert.equal(disk.data.model, "gemini-2.5-flash", "nothing was written");
  assert.equal((await load(disk, true)).notices.length, 1);
});

test("#47 a v1.x settings file (alias model, retired fallback on Codex) loads with one Notice for the pricier fallback", async () => {
  const disk = { data: { model: "sonnet", fallbackModel: "o4-mini", provider: "codex-cli" } };
  const r = await load(disk);
  assert.equal(r.plugin.settings.model, "claude-sonnet-5-5");
  assert.equal(r.plugin.settings.fallbackModel, "gpt-5.6-terra");
  assert.equal(r.notices.length, 1);
  assert.ok(r.notices[0].includes("o4-mini") && r.notices[0].includes("fallback model"), r.notices[0]);
  assert.ok(!r.notices[0].includes("sonnet"), "an alias rewrite is not a retirement Notice");
  assert.equal((await load(disk)).notices.length, 0);
});

test("#47 a settings file 2.13.x already migrated loads silently and isn't rewritten", async () => {
  const disk = { data: { model: "gpt-6.1-sol", fallbackModel: "claude-haiku-5-5", provider: "openai" } };
  const before = JSON.stringify(disk.data);
  const r = await load(disk);
  assert.equal(r.notices.length, 0);
  assert.equal(JSON.stringify(disk.data), before);
});

test("#47 the cheaper Claude moves load silently (owner ruling A)", async () => {
  const disk = { data: { model: "claude-haiku-4-5", fallbackModel: "claude-fable-5-1" } };
  const r = await load(disk);
  assert.equal(r.notices.length, 0);
  assert.equal(disk.data.model, "claude-haiku-5-5");
  assert.equal(disk.data.fallbackModel, "claude-fable-5-2");
});

test("#47 no settings file at all loads silently", async () => {
  assert.equal((await load({ data: null })).notices.length, 0);
});

// The settings files in this fixture were written by the published 2.14.4 code itself.
const SAVED = require("./fixtures/settings-saved-by-2.14.4.json");
const LUNA = "gpt-5.6-luna", TERRA = "gpt-5.6-terra";

test("Codex: settings saved by 2.14.4 move to Luna, with one short notice, and stay there", async () => {
  // chosen on the settings page; o4-/5.4-mini moved to Terra; gpt-5.5 moved to 6.1 Sol; the page never opened. All of them ran on Terra.
  for (const [name, before] of [["chosen", TERRA], ["old", TERRA], ["sol", "gpt-6.1-sol"], ["never", "claude-sonnet-5-5"]]) {
    const disk = { data: SAVED[name] };
    assert.equal(disk.data.model, before, `${name}: the fixture is what it says`);
    const first = await load(disk);
    assert.equal(first.plugin.settings.model, LUNA, name);
    assert.equal(disk.data.model, LUNA, `${name}: saved`);
    assert.equal(first.notices.length, 1, `${name}: ${first.notices.join(" / ")}`);
    assert.ok(/Codex now uses GPT-5\.6 Luna/.test(first.notices[0]) && /GPT-5\.6 Terra/.test(first.notices[0]), first.notices[0]);
    assert.ok(first.notices[0].length < 220, "short");
    // Every other setting is as it was.
    assert.deepEqual({ ...disk.data, model: 0 }, { ...SAVED[name], model: 0 }, name);
    const second = await load(disk);
    assert.equal(second.plugin.settings.model, LUNA, `${name}: not moved on to gpt-6-luna, which Codex refuses`);
    assert.equal(second.notices.length, 0, `${name}: told once`);
  }
});

test("Codex as the fallback: its saved model moves, the main model doesn't", async () => {
  const disk = { data: SAVED.fallback };
  assert.equal(disk.data.fallbackModel, TERRA);
  const first = await load(disk);
  assert.equal(first.plugin.settings.fallbackModel, LUNA);
  assert.equal(first.plugin.settings.model, SAVED.fallback.model);
  assert.equal(first.notices.length, 1);
  assert.equal((await load(disk)).notices.length, 0);
});

test("Codex, never updated since GPT-5.4 mini: ends at Luna, not at Terra, with one notice that names Luna", async () => {
  for (const data of [{ providerPreference: "codex-cli", model: "gpt-5.4-mini" }, { fallbackProviderPreference: "codex-cli", fallbackModel: "gpt-5.4-mini" },
    { providerPreference: "codex-cli", model: TERRA, fallbackProviderPreference: "codex-cli", fallbackModel: TERRA }]) {
    const disk = { data: { ...data } };
    const r = await load(disk);
    if (data.model) assert.equal(disk.data.model, LUNA);
    if (data.fallbackModel) assert.equal(disk.data.fallbackModel, LUNA);
    assert.equal(r.notices.length, 1);
    assert.equal(r.notices[0].split("\n").length, 1, r.notices[0]);
    assert.ok(/Luna/.test(r.notices[0]) && !/now uses GPT-5\.6 Terra/.test(r.notices[0]), r.notices[0]);
  }
});

test("OpenAI with an API key keeps Terra, and GPT-5.4 mini still becomes Terra there", async () => {
  const disk = { data: SAVED.api };
  const r = await load(disk);
  assert.equal(r.plugin.settings.model, TERRA);
  assert.deepEqual(disk.data, SAVED.api, "nothing was written");
  assert.equal(r.notices.length, 0);
  const mini = { data: { providerPreference: "openai-api", model: "gpt-5.4-mini" } };
  await load(mini);
  assert.equal(mini.data.model, TERRA);
});

test("a chosen Codex without a saved model is left alone", async () => {
  const r = await load({ data: { providerPreference: "codex-cli", model: "" } });
  assert.equal(r.plugin.settings.model, "");
  assert.equal(r.notices.length, 0);
});
