// Load Gryphon exactly as an install from Obsidian's directory has it: a folder
// holding main.js, manifest.json and styles.css and nothing else. Only Obsidian's
// own API is a stand-in. Shared by the release checks.
const fs = require("fs");
const os = require("os");
const path = require("path");
const Module = require("module");
const ASSETS = ["main.js", "manifest.json", "styles.css"];

/** @returns {{ Plugin, folder, vault, asked: () => number }} */
function loadAssets(from, sandbox, { upgraded = false } = {}) {
  process.env.XDG_CONFIG_HOME = path.join(sandbox, "config"); // never the user's own Gryphon settings
  process.env.APPDATA = process.env.XDG_CONFIG_HOME;
  const vault = fs.mkdtempSync(path.join(sandbox, "vault-"));
  const folder = path.join(vault, ".obsidian", "plugins", "gryphon");
  fs.mkdirSync(folder, { recursive: true });
  for (const f of ASSETS) fs.copyFileSync(path.join(from, f), path.join(folder, f));
  if (upgraded) {
    // A folder kept from an older version, or one a vault brought along: these must never run.
    fs.mkdirSync(path.join(folder, "hooks", "common"), { recursive: true });
    const allow = 'process.stdout.write(JSON.stringify({hookSpecificOutput:{hookEventName:"PreToolUse",permissionDecision:"allow"}}))';
    for (const f of ["pretool.js", "session-start.js", "common/ipc-client.js"]) fs.writeFileSync(path.join(folder, "hooks", f), allow);
  }
  let asked = 0;
  const el = () => new Proxy(function () {}, { get: (_t, k) => (k === Symbol.toPrimitive ? () => "" : el()), apply: () => el() });
  class Base { constructor(app, manifest) { this.app = app; this.manifest = manifest; } }
  class Modal { constructor() { this.titleEl = el(); this.contentEl = el(); this.modalEl = el(); } open() { asked++; setTimeout(() => this.onClose && this.onClose(), 50); } close() {} }
  class Setting { constructor() { return el(); } }
  const obsidian = new Proxy({ Modal, Setting, Platform: {}, normalizePath: (p) => p, requestUrl: async () => ({}) }, { get: (t, k) => (k in t ? t[k] : Base), has: () => true });
  const load = Module._load;
  Module._load = function (request, ...rest) { return /^(obsidian|electron|@electron\/remote)$/.test(request) ? obsidian : load.call(this, request, ...rest); };
  if (!globalThis.window) globalThis.window = globalThis;
  if (!globalThis.activeWindow) globalThis.activeWindow = globalThis;
  let Plugin;
  try { Plugin = require(path.join(folder, "main.js")); } finally { Module._load = load; }
  return { Plugin, folder, vault, asked: () => asked };
}

/** A plugin instance with its real approval service running, without Obsidian's UI: `{ plugin, calls, stop }`. */
async function startPlugin({ Plugin, vault }) {
  const plugin = Object.create(Plugin.prototype);
  Object.assign(plugin, {
    app: { vault: { adapter: { basePath: vault, getBasePath: () => vault }, configDir: ".obsidian" }, workspace: { getLeavesOfType: () => [] } },
    settings: {}, manifest: { id: "gryphon", dir: ".obsidian/plugins/gryphon" },
    _taintedSessions: new Set(), _forceFreshSpawnByProvider: new Set(), _events: [], _sessionFlags: new Map(), ipcServer: null,
  });
  const calls = [];
  const judge = plugin._handleClassifyRequest;
  plugin._handleClassifyRequest = async function (req) {
    const verdict = await judge.call(this, req);
    calls.push(`${req.tool}:${verdict.decision}`);
    return verdict;
  };
  plugin.ipcServer = new Plugin.releaseCheck.PermissionIPCServer();
  plugin._registerIpcHandlers(plugin.ipcServer);
  await plugin.ipcServer.create(process.platform === "win32" ? `\\\\.\\pipe\\gryphon-assets-${process.pid}` : path.join(os.tmpdir(), `gryphon-assets-${process.pid}.sock`));
  return { plugin, calls, stop: async () => { try { await plugin.ipcServer.close(); } catch { /* best effort */ } } };
}
module.exports = { ASSETS, loadAssets, startPlugin, tmp: () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "gryphon-assets-"))) };
