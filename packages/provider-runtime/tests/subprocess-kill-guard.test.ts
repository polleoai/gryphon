/**
 * The tree-kill helpers never signal a pid that can't be one of our children.
 *
 *   process.kill(-0, sig) / process.kill(0, sig)   → the CALLER's own process group
 *   process.kill(-1, sig)                          → every process the user may signal
 *   process.kill(1, sig)                           → init / launchd
 *
 * A child Gryphon spawned always has an integer pid above 1, so anything else is skipped:
 * killProcessTree (and so killAll / killAllSubprocesses), the exit-time sync reap, and
 * registration itself. A source scan keeps every process.kill call in the runtime guarded.
 *
 * process.kill is stubbed in every behavioural test, so a missing guard fails an assertion
 * instead of signalling anything. Group signals are POSIX; on Windows the helper would run
 * taskkill, so the behavioural tests are POSIX-only (the source scan runs everywhere).
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { EventEmitter } = require("events");
const registry = require("../src/subprocess-registry");

const POSIX = process.platform !== "win32";
const BAD_PIDS = [0, 1, -1, -4242, 1.5, Number.NaN, "7"];

function withKillSpy(fn: (calls: Array<[unknown, unknown]>) => void): void {
  const real = process.kill;
  const calls: Array<[unknown, unknown]> = [];
  (process as any).kill = (pid: unknown, sig?: unknown) => { calls.push([pid, sig]); return true; };
  try { fn(calls); } finally { (process as any).kill = real; }
}
function fakeChild(pid: unknown) {
  const c: any = new EventEmitter();
  c.pid = pid; c.exitCode = null; c.signalCode = null;
  c.killed = [];
  c.kill = (sig?: unknown) => { c.killed.push(sig); return true; };
  return c;
}

for (const pid of BAD_PIDS) {
  test(`killProcessTree with pid ${String(pid)} (${typeof pid}) signals nothing`, { skip: !POSIX }, () => {
    withKillSpy((calls) => {
      const c = fakeChild(pid);
      registry.killProcessTree(c, "SIGTERM");
      registry.killProcessTree(c, "SIGKILL");
      assert.deepEqual(calls, [], `process.kill called with ${JSON.stringify(calls)}`);
      assert.deepEqual(c.killed, [], "child.kill not called either");
    });
  });
}

function withBadEntries(fn: () => void): void {
  const keys = [-990001, -990002];
  registry._registry.set(keys[0], { child: fakeChild(0), label: "fake0", pgid: null, startedAt: Date.now() });
  registry._registry.set(keys[1], { child: fakeChild(1), label: "fake1", pgid: null, startedAt: Date.now() });
  try { fn(); } finally { for (const k of keys) registry._registry.delete(k); }
}
const badCalls = (calls: Array<[unknown, unknown]>) =>
  calls.filter(([p]) => typeof p !== "number" || !Number.isInteger(p) || Math.abs(p as number) <= 1);

test("killAll (killAllSubprocesses) skips pid 0 and pid 1 entries", { skip: !POSIX }, () => {
  withBadEntries(() => withKillSpy((calls) => {
    registry.killAll("SIGTERM");
    assert.deepEqual(badCalls(calls), [], `process.kill called with ${JSON.stringify(calls)}`);
  }));
});
test("the exit-time sync reap is exported for tests", () => {
  assert.equal(typeof registry._killAllSync, "function");
});
test("the exit-time sync reap skips pid 0 and pid 1 entries", { skip: !POSIX || typeof registry._killAllSync !== "function" }, () => {
  withBadEntries(() => withKillSpy((calls) => {
    registry._killAllSync();
    assert.deepEqual(badCalls(calls), [], `process.kill called with ${JSON.stringify(calls)}`);
  }));
});

test("a spawn reporting pid 0 or 1 is never registered", { skip: !POSIX }, () => {
  const cp = require("child_process");
  const realSpawn = cp.spawn;
  const before = registry.liveCount();
  try {
    for (const pid of [0, 1]) {
      cp.spawn = () => fakeChild(pid);
      try { registry.managedSpawn("fake", [], {}); } catch { /* a refusal is fine too */ }
      assert.equal(registry.liveCount(), before, `pid ${pid} registered`);
    }
  } finally {
    cp.spawn = realSpawn;
    // Without the guard the fake pid 0/1 entry would stay registered, and the exit-time reap
    // would then signal it for real when this runner exits: remove it whatever happened.
    for (const pid of [0, 1]) registry._registry.delete(pid);
  }
});

test("killProcessTree reads the pid once (a getter can't pass the check and then return 0)", { skip: !POSIX }, () => {
  withKillSpy((calls) => {
    let reads = 0;
    const c: any = fakeChild(undefined);
    Object.defineProperty(c, "pid", { get: () => (++reads === 1 ? 424242 : 0) });
    registry.killProcessTree(c, "SIGTERM");
    assert.deepEqual(badCalls(calls), [], `process.kill called with ${JSON.stringify(calls)}`);
  });
});

test("Windows: no taskkill for a pid of 0, 1 or a non-integer", { skip: POSIX ? "Windows only: runs in Tier B on the Windows VM (spec 10-kill-guard-unit)" : false }, () => {
  const cp = require("child_process");
  const real = { spawn: cp.spawn, spawnSync: cp.spawnSync };
  const runs: unknown[][] = [];
  cp.spawn = (...a: unknown[]) => { runs.push(a); return fakeChild(undefined); };
  cp.spawnSync = (...a: unknown[]) => { runs.push(a); return { status: 0 }; };
  try {
    const taskkills = () => runs.filter((a) => String(a[0]).toLowerCase().includes("taskkill"));
    for (const pid of BAD_PIDS) registry.killProcessTree(fakeChild(pid), "SIGTERM");
    withBadEntries(() => { registry.killAll("SIGTERM"); if (typeof registry._killAllSync === "function") registry._killAllSync(); });
    assert.deepEqual(taskkills(), []);
    // The stubs must be the ones the registry calls, or "no taskkill" above holds whatever the
    // guard does (2.14.0 security review L1). A valid pid reaches taskkill through each of them.
    registry.killProcessTree(fakeChild(424242), "SIGTERM");
    const key = -990003;
    registry._registry.set(key, { child: fakeChild(424243), label: "good", pgid: null, startedAt: Date.now() });
    try { registry._killAllSync(); } finally { registry._registry.delete(key); }
    const own = require("path").win32.join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe"); // Windows' own, by its full path (2.14.3)
    assert.deepEqual(taskkills().map((a) => [a[0], a[1]]), [
      [own, ["/pid", "424242", "/T", "/F"]],
      [own, ["/pid", "424243", "/T", "/F"]],
    ], "a valid pid reaches taskkill through the stubbed spawn and spawnSync");
  } finally { cp.spawn = real.spawn; cp.spawnSync = real.spawnSync; }
});

test("a real child pid (an integer above 1) is still signalled as a group", { skip: !POSIX }, () => {
  withKillSpy((calls) => {
    registry.killProcessTree(fakeChild(424242), "SIGTERM");
    assert.deepEqual(calls, [[-424242, "SIGTERM"]]);
  });
});

// ---- source scan: every process.kill in the shipped packages is an allowed call site ------------
// The only calls allowed (any other is an offender, wherever it is):
//   anywhere                          process.kill(process.pid, …)  re-raising a signal on ourselves
//   protect tmpfile-sweeper           process.kill(pid, 0)          the liveness probe (behind pid <= 0)
//   runtime subprocess-registry       killProcessTree: process.kill(-pid, …)  once, after _isChildPid
//                                     _killAllSync:    process.kill(-pid, …) and process.kill(pid, …), after _isChildPid
const ALLOWED: Record<string, Record<string, string[]>> = {
  "provider-runtime/src/subprocess-registry.ts": { killProcessTree: ["-pid"], _killAllSync: ["-pid", "pid"] },
  "protect/src/tmpfile-sweeper.ts": { _isPidAlive: ["pid"] },
};
const OTHER_SPELLINGS = /process\s*(?:\?\.)?\s*\[\s*["'`]kill["'`]\s*\]|\bkill\s*[,}][^;]*=\s*process\b|process\s*(?:\?\.)?\s*\.?\s*kill\s*\.\s*(?:call|apply|bind)\b|process\?\.kill\b|Reflect\.apply\(\s*process\.kill\b/;
function srcFiles(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== "node_modules" && e.name !== "dist") out.push(...srcFiles(p)); }
    else if (/\.(?:ts|js|cjs|mjs)$/.test(e.name) && !/\.d\.ts$/.test(e.name)) out.push(p);
  }
  return out;
}
/** The named function whose body holds `at` (a top-level `function name(` … matching `}`), or null. */
function enclosingFunction(text: string, at: number): { name: string; body: string } | null {
  const re = /\nfunction\s+([A-Za-z_$][\w$]*)\s*\(/g;
  let best: { name: string; start: number } | null = null;
  for (const mm of text.matchAll(re)) { if ((mm.index as number) < at) best = { name: mm[1], start: mm.index as number }; }
  if (!best) return null;
  const open = text.indexOf("{", text.indexOf(")", best.start));
  let depth = 0;
  for (let k = open; k < text.length; k++) {
    if (text[k] === "{") depth++;
    else if (text[k] === "}" && --depth === 0) return k > at ? { name: best.name, body: text.slice(open, k + 1) } : null;
  }
  return null;
}
function scanOffenders(): string[] {
  const pkgs = path.resolve(__dirname, "..", "..");
  const offenders: string[] = [];
  const seen: Record<string, Record<string, string[]>> = {};
  for (const pkg of fs.readdirSync(pkgs)) {
    const src = path.join(pkgs, pkg, "src");
    if (!fs.existsSync(src)) continue;
    for (const f of srcFiles(src)) {
      const text = fs.readFileSync(f, "utf8");
      const rel = path.relative(pkgs, f).split(path.sep).join("/");
      const lines = text.split("\n");
      const isComment = (at: number) => /^\s*(\*|\/\/|\/\*)/.test(lines[text.slice(0, at).split("\n").length - 1]);
      for (const mm of text.matchAll(new RegExp(OTHER_SPELLINGS, "g"))) {
        if (!isComment(mm.index as number)) offenders.push(`${rel}:${text.slice(0, mm.index as number).split("\n").length}: another spelling of process.kill`);
      }
      for (const mm of text.matchAll(/process\s*\.\s*kill\s*\(\s*([^,)]*)/g)) {
        const at = mm.index as number;
        if (isComment(at)) continue;
        const arg = mm[1].trim();
        const line = text.slice(0, at).split("\n").length;
        if (arg === "process.pid") continue;
        const fn = enclosingFunction(text, at);
        const allowed = fn && ALLOWED[rel] && ALLOWED[rel][fn.name];
        const guarded = !!fn && (rel.endsWith("tmpfile-sweeper.ts")
          ? /pid <= 0\) return false/.test(fn.body) && /process\.kill\(pid, 0\)/.test(text.slice(at, at + 24))
          : /_isChildPid\(/.test(fn.body.slice(0, fn.body.indexOf(mm[0]))));
        if (!allowed || !guarded) { offenders.push(`${rel}:${line}: process.kill(${arg} in ${fn ? fn.name : "(no named function)"}`); continue; }
        ((seen[rel] ||= {})[fn!.name] ||= []).push(arg);
      }
    }
  }
  // Each allowed site holds exactly the calls listed: an extra unguarded call inside an allowed
  // function (after its guard, in a nested callback) still shows up as a count mismatch.
  for (const [rel, fns] of Object.entries(ALLOWED)) for (const [name, args] of Object.entries(fns)) {
    const got = (seen[rel] && seen[rel][name]) || [];
    if (JSON.stringify(got) !== JSON.stringify(args)) offenders.push(`${rel}: ${name} holds process.kill(${got.join(", ")}), expected (${args.join(", ")})`);
  }
  return offenders;
}
// On a VM the file runs bundled (scripts/vm-tests/build-kill-guard-bundle.js) without packages/*/src:
// the scans run in Tier A on the Pro.
const BUNDLED = process.env.GRYPHON_KILLGUARD_BUNDLED === "1";
test("source scan: every process.kill in packages/*/src is an allowed, guarded call site", { skip: BUNDLED && "bundled on a VM: the scan runs in Tier A" }, () => {
  const offenders = scanOffenders();
  assert.deepEqual(offenders, [], offenders.join("\n"));
});
test("source scan: _isChildPid itself requires an integer above 1", { skip: BUNDLED && "bundled on a VM: the scan runs in Tier A" }, () => {
  const text = fs.readFileSync(path.resolve(__dirname, "..", "src", "subprocess-registry.ts"), "utf8");
  const def = text.match(/function _isChildPid\([^)]*\)[^{]*\{([^}]*)\}/);
  assert.ok(def, "_isChildPid is defined");
  assert.match(def![1], /Number\.isInteger\(pid\)/);
  assert.match(def![1], /> 1\b/);
});

test("2.14.3: on Windows programs are stopped with Windows' own taskkill, never one of that name in the vault", { skip: process.env.GRYPHON_KILLGUARD_BUNDLED ? "needs the source files; on the Windows VM the test 'Windows: no taskkill …' checks the full path itself" : false }, () => {
  // Read as Windows, in a process of its own: which file would be started?
  const code = `Object.defineProperty(process, "platform", { value: "win32" }); process.env.SystemRoot = "C:\\\\Windows"; const cp = require("child_process"), seen = []; cp.spawn = cp.spawnSync = (f) => { seen.push(f); return { on() {}, once() {}, unref() {}, status: 0 }; };
    const r = require(${JSON.stringify(require.resolve("../src/subprocess-registry"))}); r.killProcessTree({ pid: 4242, kill() {}, once() {}, on() {} }); console.log(JSON.stringify(seen));`;
  const out = require("child_process").execFileSync(process.execPath, ["--import", "tsx", "--input-type=commonjs", "-e", code], { cwd: require("path").join(__dirname, ".."), encoding: "utf8", timeout: 20000 });
  const seen = JSON.parse(out.trim().split("\n").pop()); require("node:assert/strict").ok(seen.length > 0); require("node:assert/strict").ok(seen.every((f: string) => f === "C:\\Windows\\System32\\taskkill.exe"), out);
});
