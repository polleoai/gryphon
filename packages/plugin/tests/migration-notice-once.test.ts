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
