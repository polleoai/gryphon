/**
 * Gryphon's own folder is recognised by the file itself, so the names each system has for one file don't matter.
 * Every system has forms of its own, so this file also runs on the Linux and the Windows VM (specs/12-own-folder-unit.spec.js).
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const { ownFolder, plainWindowsName } = require("../src/own-folder");

const WIN = process.platform === "win32";
type Case = { root: string; dir: string; file: string; own: ReturnType<typeof ownFolder> };
function vault(f: (c: Case) => void, opts: { folder?: string; dir?: string } = {}) {
  const root = path.join(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "gryphon-names-"))), "My Vault"), folder = opts.folder || "gryphon";
  const dir = path.join(root, ".obsidian", "plugins", folder), file = path.join(dir, "data.json");
  for (const d of [dir, path.join(root, ".obsidian", "plugins", "other-plugin"), path.join(root, "notes")]) fs.mkdirSync(d, { recursive: true });
  for (const n of [file, path.join(root, ".obsidian", "plugins", "other-plugin", "data.json"), path.join(root, "notes", "a.md"), path.join(root, ".obsidian", "app.json")]) fs.writeFileSync(n, "{}");
  try { f({ root, dir, file, own: ownFolder({ vaultRoot: root, plugin: { manifest: { id: "gryphon", dir: opts.dir }, app: { vault: { configDir: ".obsidian", adapter: { basePath: root } } } } }) }); }
  finally { fs.rmSync(path.dirname(root), { recursive: true, force: true }); }
}

test("every system: the file, its folder, what isn't there yet, a hard link; and ordinary files aren't it", () => vault(({ root, dir, file, own }) => {
  fs.linkSync(file, path.join(root, "notes", "hard.md"));
  for (const p of [file, dir, dir + path.sep, path.join(dir, "new", "x.json"), path.join(root, "notes", "..", ".obsidian", "plugins", "gryphon", "data.json"), path.join(root, "notes", "hard.md"), path.join(path.dirname(dir), "GRYPHON"), ...(process.platform === "linux" ? [`/proc/self/root${file}`] : [])]) assert.equal(own.holds(p), true, p);
  for (const p of [root, path.join(root, "notes", "a.md"), path.join(root, ".obsidian", "app.json"), path.join(root, ".obsidian", "plugins"), path.join(root, ".obsidian", "plugins", "gryphon-notes")]) assert.equal(own.holds(p), false, p);
  for (const p of [path.join(root, ".obsidian"), path.join(root, ".obsidian", "plugins")]) assert.equal(own.above(p), true, p);
  for (const p of [root, path.dirname(root), path.join(root, "notes")]) assert.equal(own.above(p), false, p);
  const other = path.join(root, ".obsidian", "plugins", "other-plugin"); assert.equal(own.otherSettings(path.join(other, "data.json")), true); assert.equal(own.otherFolder(other), true); assert.equal(own.otherSettings(file), false);
}));
test("a vault whose path is given with a slash at its end", () => vault(({ root, dir }) => {
  const own = ownFolder({ vaultRoot: root + path.sep });
  assert.equal(own.holds(dir), true); assert.equal(own.above(path.join(root, ".obsidian")), true); assert.equal(own.above(root), false);
}));
test("the plugin's folder can have any name: Obsidian says which one it loaded", () => {
  vault(({ file, own }) => assert.equal(own.holds(file), true), { folder: "gryphon-2.14.4", dir: ".obsidian/plugins/gryphon-2.14.4" });
});
test("a folder that is a link: by both names", () => vault(({ root, own }) => {
  fs.symlinkSync(path.join(root, ".obsidian"), path.join(root, "notes", "settings"), "junction");
  assert.equal(own.holds(path.join(root, "notes", "settings", "plugins", "gryphon", "data.json")), true); assert.equal(own.above(path.join(root, "notes", "settings")), true);
}));
test("Windows: other forms of the same name", { skip: !WIN && "Windows only: runs on the Windows VM (spec 12-own-folder-unit)" }, () => vault(({ root, dir, file, own }) => {
  const drive = root.slice(0, 1), rest = file.slice(2);
  // This computer over its own network name: where Windows doesn't let this account in, no program opens the file that way.
  const network = [`\\\\localhost\\${drive}$${rest}`, `\\\\127.0.0.1\\${drive}$${rest}`, `\\\\?\\UNC\\localhost\\${drive}$${rest}`], opens = network.filter((p) => fs.existsSync(p));
  console.log(`[own-folder-names] network names that open: ${opens.length} of ${network.length}`);
  const forms = [...opens, `\\\\?\\${file}`, `\\\\.\\${file}`, `${file}::$DATA`, `${file}:x`, `${file}.`, `${file} `, `${file}. .`,
    path.join(path.dirname(dir), "gryphon.") + "\\data.json", path.join(path.dirname(dir), "gryphon ") + "\\data.json", `${root}\\.obsidian.\\plugins \\gryphon...\\data.json`, `${dir}::$INDEX_ALLOCATION\\data.json`, file.replace(/\\/g, "/"), file.toUpperCase(), file.toLowerCase()];
  const short = execFileSync("cmd.exe", ["/d", "/c", `for %I in ("${file}") do @echo %~sI`], { encoding: "utf8", windowsVerbatimArguments: true, timeout: 10000 }).trim();
  console.log(`[own-folder-names] short name: ${short === file ? "this drive has none" : short}`);
  for (const p of [...forms, short]) assert.equal(own.holds(p), true, p);
  assert.equal(own.holds(`${root}\\notes.\\a.md`), false);
  for (const p of [`${root}\\.obsidian.`, `${root}\\.obsidian \\plugins..`]) assert.equal(own.above(p), true, p);
}));
test("the name as Windows takes it", () => {
  assert.equal(plainWindowsName("C:\\V\\.obsidian\\plugins\\gryphon.\\data.json::$DATA"), "C:\\V\\.obsidian\\plugins\\gryphon\\data.json");
  assert.equal(plainWindowsName("..\\a. .\\.\\b"), "..\\a\\.\\b"); assert.equal(plainWindowsName("\\\\?\\C:\\a"), "\\\\?\\C:\\a");
});
test("Windows: a path that starts at the drive's own folder (`C:notes\\a.md`)", { skip: !WIN && "Windows only: runs on the Windows VM (spec 12-own-folder-unit)" }, () => vault(({ root, file, own }) => {
  const { _resolveArgPaths } = require("../src/mcp-approvals"), drive = root.slice(0, 2);
  for (const v of [`${drive}.obsidian\\plugins\\gryphon\\data.json`, `${drive}notes\\..\\.obsidian\\plugins\\gryphon\\data.json`, `${drive.toLowerCase()}.obsidian/plugins/gryphon/data.json`]) assert.ok(_resolveArgPaths(v, [root]).some((p: string) => own.holds(p)), v);
  assert.ok(_resolveArgPaths(`${drive}..\\${path.basename(root)}\\.obsidian\\plugins\\gryphon\\data.json`, [root]).some((p: string) => own.holds(p))); assert.ok(own.holds(file));
}));
