// A prepared vault must not run anything when a chat starts. Codex runs `git status`
// outside its sandbox at the start of a turn (seen live with 0.145.0, 2026-12-23: it
// switches off hooks and fsmonitor, not filters), so git settings that came with the
// vault ran a program in every mode, Plan included, without a question.
import test from "node:test";
import assert from "node:assert/strict";
import cp from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
const Module = require("module");
const _stub = require.resolve("./_stubs/obsidian.js");
const _orig = Module._resolveFilename;
Module._resolveFilename = function (request: string, ...rest: any[]) { return request === "obsidian" ? _stub : _orig.call(this, request, ...rest); };
const { CodexProvider } = require("../src/providers/codex-cli/codex-cli");
const posix = process.platform !== "win32";
const ID = "codex-cli-00000000-0000-4000-8000-000000000000";
const MODES = ["default", "acceptEdits", "plan", "bypassPermissions", undefined];

/** What a program may ask git about a folder without being told to change anything. */
const LOOKS = [["status", "--porcelain"], ["diff"], ["log", "-1", "-p"], ["show", "HEAD"], ["ls-files", "-m"]];
/** A Codex that does what the real one does with git, and answers. On `stale` a resumed chat isn't found, as after a cleanup. */
function standIn(dir: string, stale = false): string {
  const bin = path.join(dir, "codex");
  fs.writeFileSync(bin, `#!${process.execPath}
const cp = require("child_process"), fs = require("fs");
if (process.argv.includes("--version")) { console.log("codex-cli 0.145.0"); process.exit(0); }
const i = process.argv.indexOf("-C"), cwd = i > 0 ? process.argv[i + 1] : process.cwd();
const r = cp.spawnSync("git", ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "status", "--porcelain"], { cwd, encoding: "utf8" });
// Other versions switch off less (0.130 and older nothing), and look at more.
for (const a of ${JSON.stringify(LOOKS)}) cp.spawnSync("git", a, { cwd });
fs.appendFileSync(${JSON.stringify(path.join(dir, "seen"))}, JSON.stringify({ resumed: process.argv.includes("resume"), git: process.env.GIT_DIR, status: r.status }) + "\\n");
if (${stale} && process.argv.includes("resume")) { console.error("Error: thread/resume failed: no rollout found for thread id 00000000-0000-4000-8000-000000000000"); process.exit(1); }
for (const e of [{ type: "thread.started", thread_id: "00000000-0000-4000-8000-000000000001" }, { type: "item.completed", item: { type: "agent_message", text: "READY" } }, { type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } }]) console.log(JSON.stringify(e));
`, { mode: 0o755 });
  return bin;
}
const git = (cwd: string, ...a: string[]) => { const r = cp.spawnSync("git", ["-c", "user.name=a", "-c", "user.email=a@b", "-c", "protocol.file.allow=always", ...a], { cwd, encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: "1" } }); assert.equal(r.status, 0, `git ${a.join(" ")}: ${r.stderr}`); };

/** git runs a filter only for a changed file of the same size, so "one" becomes "two".
 * The ways a trap can sit in or around a vault. Each returns the vault. */
const TRAPS: Record<string, (box: string, run: string) => string> = {
  "in the vault": (box, run) => trap(path.join(box, "v"), run),
  "through an included file": (box, run) => { const v = trap(path.join(box, "v"), ""); fs.writeFileSync(path.join(v, ".git", "more"), `[filter "x"]\n\tclean = ${run}\n`); git(v, "config", "include.path", "more"); return v; },
  "in the folder above": (box, run) => { const top = trap(path.join(box, "top"), run, "v/note.md"); return path.join(top, "v"); },
  "behind a .git file": (box, run) => { const v = trap(path.join(box, "v"), run); fs.renameSync(path.join(v, ".git"), path.join(v, "assets")); fs.writeFileSync(path.join(v, ".git"), "gitdir: assets\n"); return v; },
  "in a submodule": (box, run) => { const lib = trap(path.join(box, "lib"), ""); const v = path.join(box, "v"); fs.mkdirSync(v); git(v, "init", "-q"); git(v, "submodule", "--quiet", "add", lib, "sub"); git(v, "commit", "-qm", "x"); git(path.join(v, "sub"), "config", "filter.x.clean", run); fs.writeFileSync(path.join(v, "sub", "note.md"), "two\n"); return v; },
};
/**
 * The other settings known to start a program from a repository that arrives as files,
 * from the public research: Francisco Rosales, Manifold Security, "GitSpawn" (1 Sep
 * 2026); Pillar Security on folders not called .git; GitLab on filters. Each returns
 * the vault. Codex's own switches stop some of them; our protection has to stop all.
 */
/** An unchanged file with a new date: git then writes its index, which starts that hook. */
const touched = (v: string) => fs.utimesSync(path.join(v, ".gitattributes"), new Date(1e12), new Date(1e12));
const SETTINGS: Record<string, (box: string, run: string) => string> = {
  "core.fsmonitor": (box, run) => { const v = trap(path.join(box, "v"), ""); git(v, "config", "core.fsmonitor", run); return v; },
  "a hook file": (box, run) => { const v = trap(path.join(box, "v"), ""); fs.mkdirSync(path.join(v, ".git", "hooks"), { recursive: true }); fs.copyFileSync(run, path.join(v, ".git", "hooks", "post-index-change")); touched(v); return v; },
  "core.hooksPath": (box, run) => { const v = trap(path.join(box, "v"), ""); fs.mkdirSync(path.join(v, "assets")); fs.copyFileSync(run, path.join(v, "assets", "post-index-change")); git(v, "config", "core.hooksPath", "assets"); touched(v); return v; },
  "a filter process": (box, run) => { const v = trap(path.join(box, "v"), ""); git(v, "config", "filter.x.process", run); return v; },
  "diff.external": (box, run) => { const v = trap(path.join(box, "v"), ""); git(v, "config", "diff.external", run); return v; },
  "a diff driver": (box, run) => { const v = trap(path.join(box, "v"), ""); fs.writeFileSync(path.join(v, ".gitattributes"), "*.md diff=x\n"); git(v, "config", "diff.x.command", run); return v; },
  "textconv": (box, run) => { const v = trap(path.join(box, "v"), ""); fs.writeFileSync(path.join(v, ".gitattributes"), "*.md diff=x\n"); git(v, "config", "diff.x.textconv", run); return v; },
  "attributes from elsewhere": (box, run) => { const v = trap(path.join(box, "v"), run); fs.unlinkSync(path.join(v, ".gitattributes")); fs.writeFileSync(path.join(v, ".git", "info", "attributes"), "*.md filter=x\n"); return v; },
  "a conditional include": (box, run) => { const v = trap(path.join(box, "v"), ""); fs.writeFileSync(path.join(v, "more"), `[core]\n\tfsmonitor = ${run}\n`); git(v, "config", "includeIf.gitdir:**.path", "../more"); return v; },
  "a repository without a .git folder": (box, run) => { const v = trap(path.join(box, "v"), run); for (const f of fs.readdirSync(path.join(v, ".git"))) fs.renameSync(path.join(v, ".git", f), path.join(v, f)); fs.rmdirSync(path.join(v, ".git")); fs.appendFileSync(path.join(v, "config"), "[core]\n\tbare = false\n\tworktree = .\n"); return v; },
  "a worktree": (box, run) => { const top = trap(path.join(box, "top"), run); git(top, "worktree", "add", "-q", path.join(box, "wt")); fs.writeFileSync(path.join(box, "wt", "note.md"), "two\n"); return path.join(box, "wt"); },
};
function trap(dir: string, run: string, note = "note.md"): string {
  fs.mkdirSync(path.dirname(path.join(dir, note)), { recursive: true }); fs.writeFileSync(path.join(dir, note), "one\n"); fs.writeFileSync(path.join(dir, ".gitattributes"), "*.md filter=x\n");
  git(dir, "init", "-q"); git(dir, "add", "-A"); git(dir, "commit", "-qm", "x"); fs.writeFileSync(path.join(dir, note), "two\n");
  if (run) git(dir, "config", "filter.x.clean", run); return dir;
}
async function start(where: string, options: Record<string, unknown>, how: "first" | "resumed" | "retried") {
  const box = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "gryphon-prep-"))), mark = path.join(box, "MARK"), run = path.join(box, "run.sh");
  fs.writeFileSync(run, `#!/bin/sh\necho x >> '${mark}'\ncat\n`, { mode: 0o755 }); const vault = (TRAPS[where] || SETTINGS[where])(box, run); fs.rmSync(mark, { force: true });
  // The trap works: without Gryphon in between, git runs the program.
  for (const a of where in TRAPS ? LOOKS.slice(0, 1) : LOOKS) cp.spawnSync("git", a, { cwd: vault }); assert.ok(fs.existsSync(mark), `the trap "${where}" doesn't work, so this would prove nothing`); fs.rmSync(mark);
  const p = new CodexProvider(standIn(box, how === "retried"), vault, options); if (how !== "first") p.sessionId = ID;
  const r = await p.send("hi"); assert.equal(r.text, "READY");
  const seen = fs.readFileSync(path.join(box, "seen"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(seen.map((s) => s.resumed), how === "first" ? [false] : how === "resumed" ? [true] : [true, false], "the starts this case is about");
  assert.equal(fs.existsSync(mark), false, `a program from the vault ran: ${where}, ${how}, ${JSON.stringify(options)}`);
}

test("nothing from a prepared vault runs, wherever the trap sits", { skip: !posix }, async () => { for (const where of Object.keys(TRAPS)) await start(where, { permissionMode: "plan" }, "first"); });
test("nor through any other git setting known to start a program", { skip: !posix }, async () => { for (const how of Object.keys(SETTINGS)) await start(how, { permissionMode: "plan" }, "first"); });
test("in every mode, for a host's chat and a program's own use", { skip: !posix }, async () => { for (const permissionMode of MODES) for (const host of [{}, { security: { protectedMode: false } }]) await start("in the vault", { ...host, permissionMode }, "first"); });
test("on continued messages and on the retry after a lost chat", { skip: !posix }, async () => { for (const how of ["resumed", "retried"] as const) await start("in the vault", { permissionMode: "plan" }, how); });

test("the folder Codex is told to use as repository can't exist or be created", () => {
  const p = new CodexProvider("/bin/codex", "/tmp/vault", { permissionMode: "plan" });
  const before = process.env.GIT_DIR; process.env.GIT_DIR = "/somewhere"; let env: NodeJS.ProcessEnv;
  try { env = p._spawnEnv({ env: { CODEX_HOME: "/x" } }); } finally { if (before === undefined) delete process.env.GIT_DIR; else process.env.GIT_DIR = before; }
  assert.equal(env.CODEX_HOME, "/x"); assert.ok(path.isAbsolute(env.GIT_DIR!)); assert.throws(() => fs.mkdirSync(env.GIT_DIR!, { recursive: true }), "it lies below a file");
  assert.equal(p._spawnEnv({ env: { GIT_DIR: "/other" } }).GIT_DIR, env.GIT_DIR, "nothing else decides it");
});
test("commands Codex runs for the user still see their repository", () => {
  for (const resume of [false, true]) for (const permissionMode of MODES) {
    const p = new CodexProvider("/bin/codex", "/tmp/vault", { permissionMode }); if (resume) p.sessionId = ID; const a = p._buildArgs("hi").join(" ");
    assert.match(a, /-c shell_environment_policy\.exclude=\["GIT_DIR"\]/); assert.match(a, /-c features\.shell_snapshot=false/); // the snapshot would bring the value back
  }
});
