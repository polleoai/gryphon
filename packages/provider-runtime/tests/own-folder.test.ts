/**
 * No tool of a key chat opens Gryphon's own folder in the vault: data.json there holds the API keys (2.14.4).
 * Until then Read and Grep gave them to the assistant without a question, and WebFetch could carry them away.
 * The REAL tools run here, on a vault with made-up keys; the names of the file are written in every way we know.
 */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const Module = require("module");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const stubPath = require.resolve("./_stubs/obsidian.js");
const origResolve = Module._resolveFilename;
Module._resolveFilename = function (req: string, ...args: unknown[]) { return req === "obsidian" ? stubPath : origResolve.call(this, req, ...args); };

const { executeTool } = require("../src/providers/anthropic-api/tools/tool-registry");
const gryphon = require("@polleoai/gryphon-protect"); // the built copy, which the tools use

let windows: string[] = [], press = false;
const el = (): any => new Proxy(function () {}, { get: (_t, k) => (k === Symbol.toPrimitive ? () => "" : k === "then" ? undefined : k === "createEl" || k === "createDiv" ? (_: unknown, o: any) => { if (o && o.text) windows.push(o.text); return el(); } : el()), apply: () => el(), construct: () => el() });
class Setting { addToggle() { return this; } addButton(f: (b: any) => unknown) { const b: any = { setCta: () => b, setButtonText: (t: string) => { b.t = t; return b; }, onClick: (g: () => void) => { if (press ? /Approve|Allow/.test(b.t) : b.t === "Deny") setTimeout(g, 0); return b; } }; f(b); return this; } setName() { return this; } setDesc() { return this; } }
gryphon.setPermissionModalUi({ Modal: class { titleEl = el(); contentEl = el(); scope = el(); containerEl = el(); modalEl = el(); open() {} close() {} }, Setting });

const KEY = "sk-made-up-7431";
type Vault = { root: string; own: string; run(tool: string, input: object, mode?: string, security?: object): Promise<string> };
async function vault(f: (v: Vault) => Promise<void>, opts: { config?: string; id?: string } = {}) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "gryphon-own-folder-"))), root = path.join(base, "Vault");
  const config = opts.config || ".obsidian", id = opts.id || "gryphon", own = path.join(root, config, "plugins", id);
  fs.mkdirSync(path.join(own, "deeper"), { recursive: true }); fs.mkdirSync(path.join(root, "notes"));
  fs.mkdirSync(path.join(root, config, "plugins", "other"));
  fs.writeFileSync(path.join(own, "data.json"), JSON.stringify({ anthropicApiKey: KEY }, null, 2));
  fs.writeFileSync(path.join(own, "chat-history.json"), JSON.stringify([{ text: KEY }]));
  fs.writeFileSync(path.join(own, "deeper", "x.json"), KEY);
  fs.writeFileSync(path.join(root, config, "plugins", "other", "data.json"), `{"token":"other-${KEY}"}`);
  fs.writeFileSync(path.join(root, config, "app.json"), '{"plain":"APP-SETTING"}');
  fs.writeFileSync(path.join(root, "notes", "a.md"), "ordinary sk- note");
  const app = { vault: { configDir: config, adapter: { basePath: root } }, workspace: { getLeavesOfType: () => [] } };
  const plugin = { app, manifest: { id }, settings: {}, absolutePluginDir: () => own };
  windows = []; press = false;
  try {
    await f({ root, own, run: async (tool, input, mode = "default", security = {}) => {
      const r = await executeTool(tool, input, { vaultRoot: root, permissionMode: mode, plugin, security: { protectedMode: true, protectedPathsEnabled: true, protectedCommandsEnabled: true, permissionMode: mode, ...security } });
      return typeof r.content === "string" ? r.content : r.content.map((b: any) => b.text).join("");
    } });
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
}
const insensitive = (dir: string) => fs.existsSync(dir.toUpperCase());

test("Read gives no key, however the file is named, in any mode, with Protected Mode off, too", () => vault(async ({ root, own, run }) => {
  const rel = ".obsidian/plugins/gryphon/data.json";
  const names = [rel, `./${rel}`, `notes/../${rel}`, path.join(own, "data.json"), `${root}/notes/../${rel}`, ".obsidian//plugins/./gryphon/data.json", `${rel}/`, ".obsidian/plugins/gryphon/chat-history.json", ".obsidian/plugins/gryphon/deeper/x.json"];
  if (insensitive(own)) names.push(rel.toUpperCase(), ".Obsidian/Plugins/Gryphon/Data.json", path.join(own, "data.json").toUpperCase());
  fs.symlinkSync(path.join(own, "data.json"), path.join(root, "notes", "link.md")); names.push("notes/link.md");
  fs.symlinkSync(own, path.join(root, "notes", "folder")); names.push("notes/folder/data.json");
  fs.linkSync(path.join(own, "data.json"), path.join(root, "notes", "hard.md")); names.push("notes/hard.md");
  for (const name of names) for (const [mode, security] of [["default", {}], ["plan", {}], ["bypassPermissions", { protectedMode: false, protectedPathsEnabled: false }]] as const) {
    const said = await run("Read", { file_path: name }, mode, security);
    assert.doesNotMatch(said, /made-up/, `${name}, ${mode}`); if (!name.endsWith("json/")) assert.match(said, /own folder|outside the vault/, name);
  }
  assert.deepEqual(windows, [], "nobody is asked: it is refused");
  assert.match(await run("Read", { file_path: "notes/a.md" }), /ordinary/); assert.match(await run("Read", { file_path: ".obsidian/app.json" }), /APP-SETTING/);
}));

test("Grep gives no key: in the folder, above it, through a pattern, or by a second name", () => vault(async ({ root, own, run }) => {
  fs.linkSync(path.join(own, "data.json"), path.join(root, "notes", "hard.md"));
  for (const where of [undefined, ".", ".obsidian", ".obsidian/plugins", ".obsidian/plugins/gryphon", ".obsidian/plugins/gryphon/data.json", own, "notes", "notes/hard.md", ".obsidian/plugins/other/data.json"])
    for (const extra of [{}, { glob: "**/data.json" }, { "-i": true }])
      for (const output_mode of ["content", "count", "files_with_matches"]) {
        const said = await run("Grep", { pattern: "sk-", output_mode, ...(where ? { path: where } : {}), ...extra });
        assert.doesNotMatch(said, /made-up|gryphon\/data|hard\.md:|other\/data/, `${where} ${output_mode} ${JSON.stringify(extra)}`);
      }
  assert.match(await run("Grep", { pattern: "sk-", output_mode: "content", path: "notes/a.md" }), /ordinary/);
  assert.match(await run("Grep", { pattern: "APP", output_mode: "content", path: ".obsidian" }), /APP-SETTING/);
}));

test("Glob doesn't list the folder", () => vault(async ({ run }) => {
  for (const input of [{ pattern: "**/*.json" }, { pattern: "**/*.json", path: ".obsidian" }, { pattern: "**/*", path: ".obsidian/plugins/gryphon" }]) assert.doesNotMatch(await run("Glob", input), /gryphon.data|chat-history/);
  assert.match(await run("Glob", { pattern: "**/*.json", path: ".obsidian" }), /app\.json/);
}));

test("Edit and Write refuse it before they look inside, so they can't be used to guess a key; Safe and YOLO, too", () => vault(async ({ own, run }) => {
  const f = ".obsidian/plugins/gryphon/data.json", before = fs.readFileSync(path.join(own, "data.json"), "utf8"); press = true;
  for (const mode of ["default", "acceptEdits", "bypassPermissions"]) {
    const right = await run("Edit", { file_path: f, old_string: KEY, new_string: "x" }, mode), wrong = await run("Edit", { file_path: f, old_string: "sk-wrong", new_string: "x" }, mode), many = await run("Edit", { file_path: f, old_string: "a", new_string: "x" }, mode);
    assert.equal(right, wrong); assert.equal(right, many); assert.match(right, /own folder/);
    assert.match(await run("Write", { file_path: f, content: "{}" }, mode), /own folder/);
    assert.match(await run("Write", { file_path: ".obsidian/plugins/gryphon/new.json", content: "{}" }, mode), /own folder/);
  }
  assert.equal(fs.readFileSync(path.join(own, "data.json"), "utf8"), before); assert.deepEqual(windows, []);
}));

test("the same where Obsidian's folder or the plugin has another name", () => vault(async ({ run }) => {
  const f = ".settings/plugins/host-app/data.json";
  assert.match(await run("Read", { file_path: f }), /own folder/); assert.match(await run("Write", { file_path: f, content: "{}" }, "acceptEdits"), /own folder/);
  assert.doesNotMatch(await run("Grep", { pattern: "sk-", output_mode: "content", path: ".settings" }), /made-up/);
}, { config: ".settings", id: "host-app" }));

test("another plugin's settings file: Read asks, and says what it opens; only a yes shows it", () => vault(async ({ run }) => {
  const f = ".obsidian/plugins/other/data.json";
  assert.doesNotMatch(await run("Read", { file_path: f }), /made-up/); assert.ok(windows.some((w) => w.includes(f)), windows.join("|"));
  assert.doesNotMatch(await run("Read", { file_path: f }, "default", { autoDenyProtected: true }), /made-up/);
  windows = []; press = true; assert.match(await run("Read", { file_path: f }, "bypassPermissions"), /made-up/); assert.ok(windows.length, "asked in YOLO, too");
}));

test("another plugin's settings: Edit asks before it says whether a text is in there", () => vault(async ({ run }) => {
  const f = ".obsidian/plugins/other/data.json";
  assert.equal(await run("Edit", { file_path: f, old_string: "other-", new_string: "x" }, "acceptEdits"), await run("Edit", { file_path: f, old_string: "wrong", new_string: "x" }, "acceptEdits"));
}));

test("a command that reads it still asks, and the window shows the whole command", () => vault(async ({ run }) => {
  const command = "cat .obsidian/plugins/gryphon/data.json";
  for (const mode of ["default", "acceptEdits"]) { windows = []; assert.doesNotMatch(await run("Bash", { command }, mode), /made-up/); assert.ok(windows.some((w) => w.includes(command)), mode); }
}));
