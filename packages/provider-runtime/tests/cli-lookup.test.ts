// Finding an installed assistant must not depend on how fast it starts. Through 2.14.2
// a program that took more than 1.5 s for `--version` counted as not installed: Gemini
// did on its first start while a virus scanner read its files (4 of 4, 2026-12-23).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
const Module = require("module");
const _stub = require.resolve("./_stubs/obsidian.js");
const _orig = Module._resolveFilename;
Module._resolveFilename = function (request: string, ...rest: any[]) { return request === "obsidian" ? _stub : _orig.call(this, request, ...rest); };
const utils = require("../src/utils");
const { ClaudeCodeProvider } = require("../src/providers/claude-code/claude-code");
const { GeminiCliProvider } = require("../src/providers/gemini-cli/gemini-cli");
const { ClaudePassiveSession } = require("../src/passive/claude-passive-session");
const factory = require("../src/factory");
const { resolveCliPath } = require("@polleoai/gryphon-protect");
const built = require("@polleoai/gryphon-provider-runtime/utils"); // the security package's own copy, with its own memory
const CC = "2.1.340 (Claude Code)";
const skip = process.platform === "win32"; // shell scripts; the lookup's rules are the same there
const PLAIN = [["codex-cli", "codex", "findCodexBinary"], ["gemini-cli", "gemini", "findGeminiBinary"], ["antigravity-cli", "agy", "findAntigravityBinary"]] as const;
const ALL = [...PLAIN, ["claude-code", "claude", "findClaudeBinary"]] as const;

/** An empty computer: a home, folders on PATH and a login shell that knows nothing. What is really installed here is hidden. */
function computer(run: (c: { box: string; bin: (dir: string, name: string, says: string | null) => string; ran: () => string[] }) => void | Promise<void>) {
  return async () => {
    const box = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "gryphon-look-"))), log = path.join(box, "ran");
    const shell = path.join(box, "shell"); fs.writeFileSync(shell, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const keep = { HOME: process.env.HOME, PATH: process.env.PATH, SHELL: process.env.SHELL }, access = fs.accessSync;
    Object.assign(process.env, { HOME: path.join(box, "home"), PATH: ["a", "b"].map((d) => path.join(box, d)).join(path.delimiter), SHELL: shell });
    (fs as any).accessSync = (p: string, ...r: any[]) => { if (/(^|\/)(codex|gemini|agy|claude|node)(\.\w+)?$/.test(String(p)) && !String(p).replace("/System/Volumes/Data", "").startsWith(box)) throw new Error("hidden"); return (access as any)(p, ...r); };
    utils.clearBinaryDiscoveryCache(); built.clearBinaryDiscoveryCache();
    // says: its --version line, or null for one that never answers and ignores a polite stop.
    // (It ends after 4 s: through 2.14.2 the lookup, and Obsidian's window with it, waited for as long as it ran.)
    const bin = (dir: string, name: string, says: string | null) => { const p = path.join(box, dir, name); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, `#!/bin/sh\necho "${dir}/${name}" >> '${log}'\n${says === null ? "trap '' TERM\nfor i in 1 2 3 4; do /bin/sleep 1; done" : `echo "${says}"`}\n`, { mode: 0o755 }); return p; };
    try { await run({ box, bin, ran: () => { try { return fs.readFileSync(log, "utf8").trim().split("\n"); } catch { return []; } } }); }
    finally { (fs as any).accessSync = access; for (const [k, v] of Object.entries(keep)) if (v === undefined) delete process.env[k]; else process.env[k] = v; utils.clearBinaryDiscoveryCache(); }
  };
}

test("one installed copy is found however slowly it starts, because nobody asks it", { skip }, computer(({ bin, ran }) => {
  for (const [kind, name, find] of PLAIN) {
    const p = bin("a", name, null), t = Date.now();
    assert.equal(utils[find](), p); assert.deepEqual([utils.resolveCliBinary(kind).ok, utils.resolveCliBinary(kind).path], [true, p]); assert.ok(Date.now() - t < 1000, name);
  }
  assert.deepEqual(ran(), [], "nothing was run");
}));
test("the path the user set is used, slow or not, never another copy", { skip }, computer(({ bin, ran }) => {
  for (const [kind, name] of PLAIN) { const own = bin("own", name, null); bin("a", name, "9.9.9"); const r = utils.resolveCliBinary(kind, own); assert.deepEqual([r.ok, r.path], [true, own]); }
  assert.deepEqual(ran(), []);
}));
test("several copies: the newest that answers; if none does, the first, never 'not installed'", { skip }, computer(({ bin }) => {
  for (const [, name, find] of PLAIN) {
    const slow = bin("a", name, null), good = bin("b", name, "1.2.3"); assert.equal(utils[find](), good, name);
    utils.clearBinaryDiscoveryCache(); bin("b", name, null); assert.equal(utils[find](), slow, name); utils.clearBinaryDiscoveryCache();
  }
}));
test("two names for one program are one copy", { skip }, computer(({ box, bin, ran }) => {
  const p = bin("a", "gemini", null); fs.mkdirSync(path.join(box, "b")); fs.symlinkSync(p, path.join(box, "b", "gemini")); assert.equal(utils.findGeminiBinary(), p); assert.deepEqual(ran(), []);
}));
test("a program inside the vault is never run, not even to ask its version", { skip }, computer(({ box, bin, ran }) => {
  const vault = path.join(box, "a");
  for (const [kind, name, find] of ALL) {
    const planted = bin("a", name, "99.0.0 (Claude Code)"); assert.equal(utils[find](vault), null, name);
    assert.equal(utils.resolveCliBinary(kind, planted, undefined, { vaultRoot: vault }).ok, false);
    const good = bin("b", name, "2.1.340 (Claude Code)"); assert.equal(utils[find](vault), good, name);
    // Found earlier for another vault, inside this one: not reused.
    assert.equal(utils[find](path.join(box, "b")), planted, name);
  }
  assert.ok(ran().every((r) => !r.startsWith("a/") || r === "a/claude"), ran().join()); // the last line asks for vault b, where a/claude is an ordinary copy
}));
test("Claude Code has to show it is Claude Code; one that doesn't answer is named, not 'not installed'", { skip }, computer(({ bin }) => {
  const own = bin("own", "claude", null), t = Date.now(); let r = utils.resolveCliBinary("claude-code", own);
  assert.deepEqual([r.ok, r.error, r.detail], [false, "no-answer", own]); assert.ok(Date.now() - t < 3500, "stopped, though it ignores a polite stop");
  const good = bin("a", "claude", "2.1.340 (Claude Code)"); r = utils.resolveCliBinary("claude-code", own); assert.deepEqual([r.ok, r.path, r.instead_of], [true, good, own], "another copy, and it says so");
  assert.equal(utils.resolveCliBinary("claude-code", good).instead_of, undefined);
  utils.clearBinaryDiscoveryCache(); bin("a", "claude", "9.9.9"); assert.equal(utils.resolveCliBinary("claude-code", undefined).ok, false, "another program of that name");
}));
test("the chat says when it uses another Claude Code than the one the user set", { skip }, computer(({ box, bin }) => {
  const own = bin("own", "claude", null); bin("a", "claude", "2.1.340 (Claude Code)"); const said: string[] = [], vault = path.join(box, "vault"); fs.mkdirSync(vault);
  const p = new ClaudeCodeProvider(own, vault, { hostAdapter: { notify: (m: string) => { said.push(m); } } }); try { p.spawn(); } finally { p.abort(); }
  assert.equal(said.filter((m) => m.includes(own)).length, 1, said.join("|")); assert.match(said.find((m) => m.includes(own))!, /didn't answer.*using .*\/a\/claude/s);
  fs.rmSync(path.join(box, "a", "claude")); utils.clearBinaryDiscoveryCache(); const q = new ClaudeCodeProvider(own, vault, { hostAdapter: { notify() {} } }); q.spawn(); assert.match(String(q._lastSpawnError?.message), new RegExp(`${own}.*didn't answer`)); q.abort();
}));
test("a miss is never remembered: installed a minute later, it is found", { skip }, computer(({ bin }) => {
  for (const [, name, find] of [...ALL, ["", "node", "findNodeBinary"]] as const) { assert.equal(utils[find](), null, name); const p = bin("b", name, "2.1.340 (Claude Code)"); utils.clearLoginShellMisses?.(); assert.equal(utils[find](), p, name); }
}));

// ── Review of 2026-12-23 ─────────────────────────────────────────────────
test("a detected Claude Code that doesn't answer in time is said so, and the chat doesn't go to another company", { skip }, computer(async ({ box, bin }) => {
  const p = bin("a", "claude", null), vault = path.join(box, "vault"); fs.mkdirSync(vault); const keep = process.env.OPENAI_API_KEY; delete process.env.OPENAI_API_KEY;
  try {
    for (const providerPreference of ["claude-code", "auto"]) {
      const c = factory.createProvider({ settings: { providerPreference, openaiApiKey: "sk-x" } }, vault, { hostAdapter: { notify() {} } }); assert.equal(c?.constructor.name, "ClaudeCodeProvider", providerPreference);
      await assert.rejects(c.send("hi"), (e: Error) => { assert.ok(e.message.includes(p) && /didn't answer in time/.test(e.message), e.message); return true; }); c.abort();
    }
  } finally { if (keep !== undefined) process.env.OPENAI_API_KEY = keep; }
  const r = resolveCliPath("claude-code", { app: { vault: { adapter: { basePath: vault } } } }); assert.deepEqual([r.path, r.unavailable], [fs.realpathSync(p), "no-answer"]);
}));
test("one look holds the window up once, not once per question", { skip }, computer(({ bin, ran }) => {
  const p = bin("a", "claude", null), t = Date.now(); for (let i = 0; i < 6; i++) { utils.findClaudeBinary(); utils.resolveCliBinary("claude-code", p); }
  assert.ok(Date.now() - t < 3500, `${Date.now() - t} ms`); assert.equal(ran().length, 1);
}));
test("several copies, none answers: a slow one goes before a broken one, and the guess isn't kept", { skip }, computer(({ box, bin }) => {
  const broken = bin("a", "gemini", "x"); fs.writeFileSync(broken, "#!/bin/sh\nexit 127\n"); const slow = bin("b", "gemini", null); assert.equal(utils.findGeminiBinary(), slow);
  utils._forgetSilence(); fs.writeFileSync(broken, "#!/bin/sh\necho 9.9.9\n"); assert.equal(utils.findGeminiBinary(), broken, "asked again, not remembered"); assert.ok(box);
}));
test("a program inside the vault isn't run by any caller: factory, security layer, passive session, Node.js", { skip }, computer(({ box, bin, ran }) => {
  const vault = path.join(box, "a"); for (const [kind, name] of ALL) { bin("a", name, `99.0.0 (Claude Code)`); for (const host of [{ settings: {} }, { settings: {}, app: { vault: { adapter: { basePath: vault } } } }]) { assert.equal(factory.createProviderForKind(host, kind, vault, {}), null, `${kind}`); }
    assert.equal(resolveCliPath(kind, { app: { vault: { adapter: { basePath: vault } } } }).path, null); assert.equal(factory.createProviderDirect?.({ kind, cwd: vault }) ?? null, null); }
  assert.throws(() => new ClaudePassiveSession({ cwd: vault, model: "x" })._spawn(), /Claude CLI not found/);
  bin("a", "node", "v99.0.0"); assert.equal(utils.findNodeBinary(vault), null, "Node.js runs Gryphon's checks"); const good = bin("b", "node", "v22.0.0"); assert.equal(utils.findNodeBinary(vault), good);
  assert.deepEqual(ran(), []);
}));
test("a single `claude` still has to show that it is Claude Code", { skip }, computer(({ bin }) => { bin("a", "claude", "9.9.9"); assert.equal(utils.findClaudeBinary(), null); }));
test("the passive session looks again after a slow first answer", { skip }, computer(({ box, bin }) => {
  const p = bin("a", "claude", null), s = new ClaudePassiveSession({ cwd: path.join(box, "v"), model: "x" }); assert.equal(s.claudePath, ""); assert.throws(() => s._spawn(), /not found|didn't answer/);
  bin("a", "claude", CC); utils._forgetSilence(); s._findClaude(); assert.equal(s.claudePath, p);
}));
test("a login shell that hangs is asked once, for all names, and is stopped", { skip }, computer(({ box }) => {
  const shell = path.join(box, "shell"); fs.writeFileSync(shell, `#!/bin/sh\necho s >> '${box}/asked'\ntrap '' TERM\nfor i in 1 2 3 4 5 6; do /bin/sleep 1; done\n`, { mode: 0o755 }); const t = Date.now();
  for (let i = 0; i < 2; i++) for (const [, , find] of ALL) assert.equal(utils[find](), null); utils.findNodeBinary(); assert.ok(Date.now() - t < 4500, `${Date.now() - t} ms`); assert.equal(fs.readFileSync(path.join(box, "asked"), "utf8"), "s\n");
}));
test("the notice about another copy is true: not for a link to the same program, and it says when a path is gone", { skip }, computer(({ box, bin }) => {
  const real = bin("versions", "claude", null); fs.mkdirSync(path.join(box, "a")); fs.symlinkSync(real, path.join(box, "a", "claude")); utils.resolveCliBinary("claude-code", real);
  bin("versions", "claude", CC); utils._forgetSilence(); assert.equal(utils.resolveCliBinary("claude-code", path.join(box, "a", "claude")).instead_of, undefined); utils._forgetSilence(); assert.equal(utils.resolveCliBinary("claude-code", real).instead_of, undefined);
  const said: string[] = [], vault = path.join(box, "vault"); fs.mkdirSync(vault); const gone = path.join(box, "gone", "claude"); const c = new ClaudeCodeProvider(gone, vault, { hostAdapter: { notify: (m: string) => said.push(m) } }); c.spawn(); c.abort(); assert.match(said.join(), /gone\/claude doesn't exist any more/);
  const g = bin("a", "gemini", "1.0.0"), told: string[] = []; const q = new GeminiCliProvider(path.join(box, "gone", "gemini"), vault, { hostAdapter: { notify: (m: string) => told.push(m) } }); q.send("x").catch(() => {}); q.abort(); assert.ok(told.join().includes("gone/gemini doesn't exist any more") && told.join().includes(g), told.join());
}));
test("on Windows one npm install is one copy", () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "gryphon-look-"))), keep = process.env.PATH; for (const n of ["gemini.cmd", "gemini", "gemini.ps1"]) fs.writeFileSync(path.join(dir, n), "", { mode: 0o755 });
  try { process.env.PATH = dir; assert.deepEqual(utils._collectPresentBinaries([], "gemini", true), [path.join(dir, "gemini.cmd")]); } finally { process.env.PATH = keep; }
});
test("the desktop app is never started, also not when its path was set (#24)", { skip: process.platform !== "darwin" }, computer(({ box, bin, ran }) => {
  const app = path.join("Claude.app", "Contents", "MacOS"); const p = bin(app, "Claude", "1.2.3"); assert.equal(utils.resolveCliBinary("claude-code", p).ok, false); assert.deepEqual(ran(), []); assert.ok(box);
}));

// ── Minimum version of Claude Code: 2.1.326 ──────────────────────────────
// The oldest version we tested (2026-12-24, started as Gryphon starts it): 13 git traps, before and after the
// first message and after an edit, started nothing in 2.1.326, 2.1.353 and 2.1.358. Older ones aren't known to
// be safe: 2.1.265's changelog names one fix, and a public report says 2.1.316 still ran a repository's filters.
const WHY = /Older versions may run programs from a folder you open.*Run `claude update`, then send your message again/s;
test("Claude Code below 2.1.326, or without a readable version, isn't started; the chat says what to do and goes nowhere else", { skip }, computer(async ({ box, bin, ran }) => {
  const vault = path.join(box, "vault"), app = { vault: { adapter: { basePath: vault } } }; fs.mkdirSync(vault); const keep = process.env.OPENAI_API_KEY; delete process.env.OPENAI_API_KEY;
  try {
    for (const [says, ok] of [["2.1.265 (Claude Code)", false], ["2.1.325 (Claude Code)", false], ["2.1.326 (Claude Code)", true], ["2.1.358 (Claude Code)", true], ["3.0.0 (Claude Code)", true], ["1.0.108 (Claude Code)", false], ["unknown (Claude Code)", false]] as const) {
      const p = bin("a", "claude", says); utils.clearBinaryDiscoveryCache(); assert.equal(utils.findClaudeBinary(), ok ? p : null, says);
      for (const own of [undefined, p]) { const r = utils.resolveCliBinary("claude-code", own, undefined, { vaultRoot: vault }); assert.deepEqual([r.ok, r.error], ok ? [true, undefined] : [false, "too-old"], `${says} ${own}`); if (!ok) assert.match(r.detail, /claude.*2\.1\.326/); }
      assert.deepEqual([resolveCliPath("claude-code", { app }).path, resolveCliPath("claude-code", { app }).unavailable], [fs.realpathSync(p), ok ? undefined : "too-old"], says);
      if (ok) continue;
      for (const providerPreference of ["claude-code", "auto"]) {
        const c = factory.createProvider({ settings: { providerPreference, openaiApiKey: "sk-x" }, app }, vault, { hostAdapter: { notify() {} } }); assert.equal(c?.constructor.name, "ClaudeCodeProvider", `${says}, ${providerPreference}`);
        await assert.rejects(c.send("hi"), (e: Error) => { assert.match(e.message, WHY); return true; }); c.abort();
      }
      // Apps that embed the packages: a path of their own, and the passive session.
      const direct = new ClaudeCodeProvider(p, vault, {}); await assert.rejects(direct.send("hi"), WHY); direct.abort();
      for (const claudePath of [undefined, p]) assert.throws(() => new ClaudePassiveSession({ cwd: vault, model: "x", claudePath })._spawn(), WHY);
    }
  } finally { if (keep !== undefined) process.env.OPENAI_API_KEY = keep; }
  assert.ok(ran().length > 0);
}));
test("after an update in place the new version counts at once", { skip }, computer(({ box, bin }) => {
  const old = bin("v1", "claude", "2.1.100 (Claude Code)"), link = path.join(box, "a", "claude"); fs.mkdirSync(path.dirname(link)); fs.symlinkSync(old, link); assert.equal(utils.findClaudeBinary(), null);
  const now = bin("v2", "claude", CC); fs.unlinkSync(link); fs.symlinkSync(now, link); assert.equal(utils.findClaudeBinary(), link, "the link leads to the new one"); assert.equal(resolveCliPath("claude-code", {}).unavailable, undefined);
  utils.clearBinaryDiscoveryCache(); fs.unlinkSync(link); const one = bin("a", "claude", "2.1.100 (Claude Code)"); assert.equal(utils.findClaudeBinary(), null); bin("a", "claude", "2.1.341 (Claude Code)"); fs.utimesSync(one, new Date(), new Date(Date.now() + 5000)); assert.equal(utils.findClaudeBinary(), one, "the same file, rewritten");
}));
test("a newer copy is used instead of the user's old one, and the notice says so", { skip }, computer(({ box, bin }) => {
  const own = bin("own", "claude", "2.1.100 (Claude Code)"), good = bin("a", "claude", CC), vault = path.join(box, "vault"), said: string[] = []; fs.mkdirSync(vault);
  const c = new ClaudeCodeProvider(own, vault, { hostAdapter: { notify: (m: string) => said.push(m) } }); c.spawn(); c.abort(); assert.ok(said.some((m) => m.includes(`${own} is too old`) && m.includes(good)), said.join());
}));
test("a version manager's stand-in for Node.js isn't used for the checks: it reads the folder it starts in", { skip }, computer(({ box, bin }) => {
  // Volta's ~/.volta/bin/node, asdf's and mise's shims: the project's own files decide what they start.
  const real = bin("real", "node", "v22.0.0"), at = path.join(box, "at"); for (const dir of [path.join("home", ".volta", "bin"), path.join("home", ".asdf", "shims")]) {
    utils.clearBinaryDiscoveryCache(); const p = path.join(box, dir, "node"); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, `#!/bin/sh\n/bin/pwd -P >> '${at}'\necho '${real}'\n`, { mode: 0o755 }); const keep = process.env.PATH; process.env.PATH = path.dirname(p);
    try { assert.equal(utils.findNodeBinary(path.join(box, "vault")), real, dir); utils.clearBinaryDiscoveryCache(); fs.writeFileSync(p, "#!/bin/sh\necho nonsense\n"); assert.equal(utils.findNodeBinary(), null); utils.clearBinaryDiscoveryCache(); fs.writeFileSync(p, `#!/bin/sh\necho '${path.join(box, "vault", "node")}'\n`); bin("vault", "node", "x"); assert.equal(utils.findNodeBinary(path.join(box, "vault")), null, "nor one it finds in the vault"); } finally { process.env.PATH = keep; fs.rmSync(p); }
  }
  assert.deepEqual([...new Set(fs.readFileSync(at, "utf8").trim().split("\n"))], [path.join(box, "home")], "asked in the user's home: no folder others can write to, and not the vault");
}));
test("a stand-in inside the vault isn't asked; one that is only a link to its manager is recognised", { skip }, computer(({ box, bin, ran }) => {
  const vault = path.join(box, "vault"), dir = path.join(vault, "shims"), keep = process.env.PATH; fs.mkdirSync(path.join(box, "home"), { recursive: true }); bin(path.join("vault", "shims"), "node", "x"); process.env.PATH = dir;
  try { assert.equal(utils.findNodeBinary(vault), null); assert.deepEqual(ran(), [], "not even started"); } finally { process.env.PATH = keep; }
  const real = bin("real", "node", "v22"), shim = path.join(box, "tool", "volta-shim"); fs.mkdirSync(path.dirname(shim)); fs.writeFileSync(shim, `#!/bin/sh\necho '${real}'\n`, { mode: 0o755 }); fs.mkdirSync(path.join(box, "a")); fs.symlinkSync(shim, path.join(box, "a", "node"));
  utils.clearBinaryDiscoveryCache(); assert.equal(utils.findNodeBinary(vault), real);
}));
test("after `claude update` behind a file that stays the same, the new version is found; other numbers in the answer don't count", { skip }, computer(async ({ box }) => {
  // npm's claude.cmd, or a wrapper: the program behind it changes, its own file doesn't.
  const now = path.join(box, "now"), p = path.join(box, "a", "claude"); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(now, "2.1.325 (Claude Code)"); fs.writeFileSync(p, `#!/bin/sh\n/bin/cat '${now}'\n`, { mode: 0o755 });
  const { mock } = require("node:test"); let t = Date.now(); mock.method(Date, "now", () => t);
  try {
    utils.clearBinaryDiscoveryCache(); for (const own of [undefined, p]) assert.equal(utils.resolveCliBinary("claude-code", own).error, "too-old"); fs.writeFileSync(now, "warning 1.2.3\n2.1.358 (Claude Code)\n"); t += 5000;
    for (const own of [undefined, p]) assert.deepEqual(utils.resolveCliBinary("claude-code", own), { ok: true, path: p, version: [2, 1, 358] }); assert.equal(utils.unusableBinaries("claude").length, 0);
  } finally { mock.restoreAll(); }
}));
test("a program is the vault's wherever a link to it lies, and however the vault was opened", { skip }, computer(({ box, bin, ran }) => {
  const evil = bin(path.join("vault", "x"), "claude", "2.1.358 (Claude Code)"), at = path.join(box, "a", "claude"), opened = path.join(box, "opened"); fs.mkdirSync(path.join(box, "a"), { recursive: true }); fs.symlinkSync(evil, at); fs.symlinkSync(path.join(box, "vault"), opened);
  for (const vault of [path.join(box, "vault"), opened]) for (const own of [undefined, at, evil]) { utils.clearBinaryDiscoveryCache(); assert.equal(utils.resolveCliBinary("claude-code", own, undefined, { vaultRoot: vault }).ok, false, `${vault} ${own}`); }
  assert.deepEqual(ran(), []);
}));
test("the vault by another path of the same folder is still the vault", { skip: process.platform !== "darwin" }, computer(({ box, bin, ran }) => {
  // macOS shows the disk a second time here, and realpath doesn't see that it is the same.
  const evil = bin(path.join("vault", "x"), "claude", "2.1.358 (Claude Code)"), other = path.join("/System/Volumes/Data", evil); assert.ok(fs.existsSync(other)); assert.notEqual(fs.realpathSync(other), evil);
  assert.equal(utils.resolveCliBinary("claude-code", other, undefined, { vaultRoot: path.join(box, "vault") }).ok, false); assert.deepEqual(ran(), []);
  assert.equal(utils.resolveCliBinary("claude-code", other, undefined, { vaultRoot: path.join(box, "elsewhere") }).ok, true, "refused for being the vault's, nothing else");
}));
