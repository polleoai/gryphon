/**
 * An install from Obsidian's directory has no check scripts and never had any (2.14.4). It used to be told, at
 * every start of Claude Code, that its files were "not found … until this is fixed". It gets one sentence that
 * says what is so; a folder that is really damaged still gets the warning.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { EventEmitter } = require("events");
const Module = require("module");
process.env.XDG_CONFIG_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "g-nofiles-cfg-")); process.env.APPDATA = process.env.XDG_CONFIG_HOME; // never this computer's own Gryphon settings
const stub = require.resolve("./_stubs/obsidian.js");
const real = Module._resolveFilename;
Module._resolveFilename = function (r: string, ...a: unknown[]) { return r === "obsidian" ? stub : real.call(this, r, ...a); };
const cp = require("child_process");
const started: any[] = [];
const spawnWas = cp.spawn;
cp.spawn = () => { const p: any = new EventEmitter(); p.stdin = { write() {}, end() {}, on() {} }; p.stdout = new EventEmitter(); p.stderr = new EventEmitter(); p.kill = () => true; p.pid = 0; started.push(p); return p; };
const mod = require("../src/providers/claude-code/claude-code");
test.after(() => { for (const p of started) p.emit("close", 0); cp.spawn = spawnWas; });

type Notice = { text: string; level?: string };
function start(prepare: (dir: string) => void, settings: Record<string, unknown> = {}): Notice[] {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "g-nofiles-"));
  for (const f of ["main.js", "manifest.json", "styles.css"]) fs.writeFileSync(path.join(dir, f), "");
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), "g-nofiles-vault-"));
  prepare(dir);
  const notices: Notice[] = [];
  const quiet = console.error; console.error = () => {};
  try {
    new mod.ClaudeCodeProvider("/fake/claude", vault, {
      plugin: { settings: { protectedMode: true, ...settings }, absolutePluginDir: () => dir, ipcServer: { isListening: () => true, socketPath: () => path.join(os.tmpdir(), "g-nofiles.sock") } },
      hostAdapter: { notify: (text: string, o?: { level?: string }) => notices.push({ text, level: o && o.level }) },
      _spawnOverride: () => Promise.resolve({}), _mcpApprovals: { lookup: () => null }, _claudeUserConfigFile: path.join(os.tmpdir(), "g-nofiles-none.json"),
    }).spawn();
  } finally { console.error = quiet; }
  return notices;
}

test("an install that never had the files is told once what that means, not that something is broken", () => {
  mod._resetNoCheckFilesNote?.();
  const first = start(() => {}), second = start(() => {});
  assert.equal(first.length, 1, JSON.stringify(first));
  assert.match(first[0].text, /doesn't include the files it needs to ask you.*refuses protected operations instead, by a simpler list.*normal for an install from Obsidian's directory/);
  assert.equal(first[0].level, "info");
  assert.doesNotMatch(first[0].text, /not found|fixed|unavailable/);
  assert.deepEqual(second, [], "said once");
});
test("the note claims a refusal only when the list of what to refuse was handed over", () => {
  const osTmp = process.env.TMPDIR;
  try {
    mod._resetNoCheckFilesNote?.();
    const n = start(() => { process.env.TMPDIR = "/nonexistent-gryphon"; });
    assert.ok(!n.some((x) => /refuses protected operations instead/.test(x.text)), JSON.stringify(n));
    assert.ok(n.some((x) => x.level === "error" && /couldn't apply protected-pattern enforcement/.test(x.text)), JSON.stringify(n));
  } finally { if (osTmp === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = osTmp; }
});
test("with Auto-deny on nothing tells that install to reload: a reload brings no files", () => {
  mod._resetNoCheckFilesNote?.();
  assert.deepEqual(start(() => {}, { autoDenyProtected: true }).filter((n) => /[Rr]eload/.test(n.text)), []);
});
test("a folder that is really damaged still gets the warning, every time", () => {
  for (const [what, prepare] of [
    ["some files are gone", (d: string) => { fs.mkdirSync(path.join(d, "hooks")); fs.writeFileSync(path.join(d, "hooks", "pretool.js"), ""); }],
    ["a sync service renamed the folder", (d: string) => { fs.mkdirSync(path.join(d, "hooks 2")); }],
  ] as Array<[string, (d: string) => void]>) {
    for (const _ of [1, 2]) {
      const n = start(prepare);
      assert.ok(n.some((x) => x.level === "error" && /advanced protections unavailable/.test(x.text)), `${what}: ${JSON.stringify(n)}`);
    }
  }
});

test("a hooks folder that was here once and is gone is a fault; another install without one isn't", () => {
  const protect = require("@polleoai/gryphon-protect");
  assert.ok(protect.mcpApprovals.approvalsDir().startsWith(process.env.XDG_CONFIG_HOME!));
  const repo = path.resolve(__dirname, "..", "..", "..", "hooks"); // the built scripts
  mod._resetNoCheckFilesNote?.();
  const gone = start((dir) => {
    fs.cpSync(repo, path.join(dir, "hooks"), { recursive: true });
    assert.equal(protect.trustedCheckScripts(dir).ok, true, "they were here, and this version's");
    fs.rmSync(path.join(dir, "hooks"), { recursive: true });
  });
  assert.ok(gone.some((x) => x.level === "error" && /advanced protections unavailable/.test(x.text)), JSON.stringify(gone));
  assert.deepEqual(start(() => {}).map((x) => x.level), ["info"], "another vault's install");
});
