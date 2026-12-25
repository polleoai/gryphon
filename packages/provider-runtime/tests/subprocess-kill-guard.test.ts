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
const BAD_PIDS = [0, 1, -1, -4242, 1.5, Number.NaN, Number.POSITIVE_INFINITY, "7", null, undefined];
// Above any system's largest process number, so nothing real could be hit even without the spy.
const GOOD = 1073741824;

function withKillSpy(fn: (calls: Array<[unknown, unknown]>) => void, opts: { groupGone?: boolean } = {}): void {
  const real = process.kill;
  const calls: Array<[unknown, unknown]> = [];
  (process as any).kill = (pid: unknown, sig?: unknown) => {
    calls.push([pid, sig]);
    if (opts.groupGone && typeof pid === "number" && pid < 0) throw Object.assign(new Error("kill ESRCH"), { code: "ESRCH" });
    return true;
  };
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

/** Registers these children under keys no process can have, and always removes them again. */
function withEntries(children: any[], fn: () => void): void {
  const keys = children.map((_, i) => -990001 - i);
  children.forEach((child, i) => registry._registry.set(keys[i], { child, label: `fake${i}`, pgid: null, startedAt: Date.now() }));
  try { fn(); } finally { for (const k of keys) registry._registry.delete(k); }
}
function withBadEntries(fn: () => void): void { withEntries([fakeChild(0), fakeChild(1)], fn); }

// The good child in the middle shows that the sweep ran: "nothing was signalled" alone would also hold if it hadn't.
test("killAll (killAllSubprocesses) skips pid 0 and pid 1 entries and still stops the real one between them", { skip: !POSIX }, () => {
  withEntries([fakeChild(0), fakeChild(GOOD), fakeChild(1)], () => withKillSpy((calls) => {
    registry.killAll("SIGTERM");
    assert.deepEqual(calls, [[-GOOD, "SIGTERM"]]);
  }));
});
test("the exit-time sync reap is exported for tests", () => {
  assert.equal(typeof registry._killAllSync, "function");
});
test("the exit-time sync reap skips pid 0 and pid 1 entries", { skip: !POSIX || typeof registry._killAllSync !== "function" }, () => {
  withEntries([fakeChild(0), fakeChild(GOOD), fakeChild(1)], () => withKillSpy((calls) => {
    registry._killAllSync();
    assert.deepEqual(calls, [[-GOOD, "SIGKILL"]]);
  }));
});

// A child that has ended keeps its pid in Node.js, and the system may have given that number to another program.
const ENDED: Array<[string, { exitCode?: number; signalCode?: string }]> = [
  ["exited with 0", { exitCode: 0 }], ["exited with 1", { exitCode: 1 }], ["ended by a signal", { signalCode: "SIGTERM" }],
];
for (const [how, state] of ENDED) {
  test(`killProcessTree signals nothing for a child that ${how}`, { skip: !POSIX }, () => withKillSpy((calls) => {
    const c = Object.assign(fakeChild(GOOD), state);
    registry.killProcessTree(c, "SIGKILL");
    assert.deepEqual(calls, []);
    assert.deepEqual(c.killed, [], "child.kill not called either");
  }));
  test(`the exit-time sync reap signals nothing for a child that ${how}, and still stops the next one`, { skip: !POSIX }, () => {
    withEntries([Object.assign(fakeChild(GOOD), state), fakeChild(GOOD + 1)], () => withKillSpy((calls) => {
      registry._killAllSync();
      assert.deepEqual(calls, [[-(GOOD + 1), "SIGKILL"]]);
    }));
  });
}

test("killProcessTree: when the group is gone, the child itself gets the signal, once", { skip: !POSIX }, () => {
  withKillSpy((calls) => {
    const c = fakeChild(GOOD);
    registry.killProcessTree(c, "SIGTERM");
    assert.deepEqual(calls, [[-GOOD, "SIGTERM"]]);
    assert.deepEqual(c.killed, ["SIGTERM"]);
  }, { groupGone: true });
});
test("the exit-time sync reap: when the group is gone, exactly the child's own pid follows", { skip: !POSIX }, () => {
  withEntries([fakeChild(GOOD)], () => withKillSpy((calls) => {
    registry._killAllSync();
    assert.deepEqual(calls, [[-GOOD, "SIGKILL"], [GOOD, "SIGKILL"]]);
  }, { groupGone: true }));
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
    Object.defineProperty(c, "pid", { get: () => (++reads === 1 ? GOOD : 0) });
    registry.killProcessTree(c, "SIGTERM");
    assert.deepEqual(calls, [[-GOOD, "SIGTERM"]], "the pid that was checked is the one that is signalled");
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
    registry.killProcessTree(fakeChild(GOOD), "SIGTERM");
    const key = -990003;
    registry._registry.set(key, { child: fakeChild(GOOD + 1), label: "good", pgid: null, startedAt: Date.now() });
    try { registry._killAllSync(); } finally { registry._registry.delete(key); }
    const own = require("path").win32.join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe"); // Windows' own, by its full path (2.14.3)
    assert.deepEqual(taskkills().map((a) => [a[0], a[1]]), [
      [own, ["/pid", String(GOOD), "/T", "/F"]],
      [own, ["/pid", String(GOOD + 1), "/T", "/F"]],
    ], "a valid pid reaches taskkill through the stubbed spawn and spawnSync");
  } finally { cp.spawn = real.spawn; cp.spawnSync = real.spawnSync; }
});

test("a real child pid (an integer above 1) is still signalled as a group", { skip: !POSIX }, () => {
  withKillSpy((calls) => {
    registry.killProcessTree(fakeChild(GOOD), "SIGTERM");
    assert.deepEqual(calls, [[-GOOD, "SIGTERM"]]);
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

// Read as Windows, in a process of its own: what would be started, and with which arguments? The stand-ins
// record every way to stop a program; none of them reaches the system.
test("on Windows programs are stopped with Windows' own taskkill, by exactly their number, and only while they run", { skip: BUNDLED && "needs the source files; on the Windows VM the test 'Windows: no taskkill …' checks this itself" }, () => {
  const code = `Object.defineProperty(process, "platform", { value: "win32" }); process.env.SystemRoot = "C:\\\\Windows";
    const cp = require("child_process"), seen = [];
    process.kill = (...a) => { seen.push(["process.kill", ...a]); return true; };
    cp.spawn = (f, a) => { seen.push(["spawn", f, a]); return { on() {}, once() {}, unref() {} }; };
    cp.spawnSync = (f, a) => { seen.push(["spawnSync", f, a]); return { status: 0 }; };
    const r = require(${JSON.stringify(require.resolve("../src/subprocess-registry"))});
    const child = (pid, state) => ({ pid, exitCode: null, signalCode: null, kill() { seen.push(["child.kill", pid]); }, once() {}, on() {}, ...state });
    const G = ${GOOD}, set = [child(0), child(G), child(1), child(G + 1, { exitCode: 0 }), child(G + 2, { signalCode: "SIGTERM" }), child(G + 3)];
    const out = {};
    for (const c of set) r.killProcessTree(c); out.tree = seen.splice(0);
    set.forEach((c, i) => r._registry.set(-1 - i, { child: c, label: "fake", pgid: null, startedAt: 0 }));
    r._killAllSync(); out.sweep = seen.splice(0);
    r._registry.clear(); console.log(JSON.stringify(out));`;
  const out = require("child_process").execFileSync(process.execPath, ["--import", "tsx", "--input-type=commonjs", "-e", code], { cwd: path.join(__dirname, ".."), encoding: "utf8", timeout: 20000 });
  const got = JSON.parse(out.trim().split("\n").pop()!);
  const own = "C:\\Windows\\System32\\taskkill.exe", args = (pid: number) => ["/pid", String(pid), "/T", "/F"];
  assert.deepEqual(got.tree, [["spawn", own, args(GOOD)], ["child.kill", GOOD], ["spawn", own, args(GOOD + 3)], ["child.kill", GOOD + 3]]);
  assert.deepEqual(got.sweep, [["spawnSync", own, args(GOOD)], ["spawnSync", own, args(GOOD + 3)]]);
});

// A program that stops other programs can be started instead of calling process.kill: only the registry may name one.
// (win-spawn.ts and the settings may talk ABOUT such commands; the scan looks for them as the program that is started.)
const STOPPERS = /\b(?:spawn|spawnSync|exec|execSync|execFile|execFileSync|managedSpawn)\s*\(\s*(?:["'`](?:[^"'`\n]*[\\/ ])?(?:taskkill|kill|pkill|killall|Stop-Process|skill)(?:\.exe)?\b|_?TASKKILL\b)/gi;
test("source scan: no file but the registry starts a program that stops programs", { skip: BUNDLED && "bundled on a VM: the scan runs in Tier A" }, () => {
  const pkgs = path.resolve(__dirname, "..", "..");
  const found: string[] = [];
  for (const pkg of fs.readdirSync(pkgs)) {
    const src = path.join(pkgs, pkg, "src");
    if (!fs.existsSync(src)) continue;
    for (const f of srcFiles(src)) {
      const code = fs.readFileSync(f, "utf8").split("\n").filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).join("\n"); // without comments
      const n = [...code.matchAll(STOPPERS)].length;
      if (n) found.push(`${path.relative(pkgs, f).split(path.sep).join("/")}: ${n}`);
    }
  }
  assert.deepEqual(found, ["provider-runtime/src/subprocess-registry.ts: 2"]); // spawn in killProcessTree, spawnSync in _killAllSync
  // The pattern itself: what it must see, and what it must leave alone.
  for (const bad of ['spawn("taskkill", ["/pid"])', 'execSync(`kill -9 ${pid}`)', "execFile('/usr/bin/pkill', [])", 'spawnSync("C:\\\\Windows\\\\System32\\\\taskkill.exe")']) assert.ok(bad.match(STOPPERS), bad);
  for (const fine of ['spawn("killer-app")', 'spawn(cmd, ["kill"])', 'exec("echo skillful")']) assert.ok(!fine.match(STOPPERS), fine);
});
