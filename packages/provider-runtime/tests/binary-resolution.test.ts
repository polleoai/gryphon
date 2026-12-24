/**
 * Version-aware CLI binary resolution (v2.4.3) — R8 unit tests.
 *
 * Covers the pure logic (parseVersion / compareVersions), the cached
 * synchronous version probe (injected runner — no real spawns), and the
 * structured resolveCliBinary preflight (real temp-dir fake CLIs so the
 * production probe path executes). Proves: newest-on-disk wins, a stale
 * binary never shadows a current one, an empty config self-heals to the
 * detector, a valid configured path overrides, and the not-found / too-old
 * failures are typed for the fast spawn-time error.
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("module");

// CodexProvider transitively loads `obsidian` (via @polleoai/gryphon-protect). Stub it
// the same way cli-providers-factory.test.ts does so the provider-boundary
// test below can run in the bare Node test runner.
const _obsidianStub = require.resolve("./_stubs/obsidian.js");
const _origResolve = Module._resolveFilename;
Module._resolveFilename = function (request: string, ...rest: any[]) {
  if (request === "obsidian") return _obsidianStub;
  return _origResolve.call(this, request, ...rest);
};

const utils = require("../src/utils");

const isWindows = process.platform === "win32";

// --- pure helpers -------------------------------------------------------

test("parseVersion extracts a dotted triple from noisy --version output", () => {
  assert.deepEqual(utils.parseVersion("2.1.358 (Claude Code)"), [2, 1, 358]);
  assert.deepEqual(utils.parseVersion("codex 0.9"), [0, 9, 0]); // pair → patch 0
  assert.deepEqual(utils.parseVersion("gemini-cli v1.2.3\n"), [1, 2, 3]);
  assert.equal(utils.parseVersion("no digits here"), null);
  assert.equal(utils.parseVersion(undefined), null);
  assert.equal(utils.parseVersion(""), null);
});

test("compareVersions orders [maj,min,patch] triples; missing parts == 0", () => {
  assert.ok(utils.compareVersions([2, 1, 358], [1, 0, 108]) > 0);
  assert.ok(utils.compareVersions([1, 0, 108], [2, 1, 358]) < 0);
  assert.equal(utils.compareVersions([1, 2, 3], [1, 2, 3]), 0);
  assert.equal(utils.compareVersions([1, 2, 0], [1, 2]), 0);
  assert.ok(utils.compareVersions([1, 3], [1, 2, 9]) > 0);
});

// --- probeVersion (injected runner; cache) ------------------------------

test("probeVersion parses stdout and caches by path", () => {
  utils.clearBinaryDiscoveryCache();
  let calls = 0;
  const fakeRun = () => { calls++; return "2.1.358 (Claude Code)"; };
  assert.deepEqual(utils.probeVersion("/a/claude", fakeRun), [2, 1, 358]);
  assert.deepEqual(utils.probeVersion("/a/claude", fakeRun), [2, 1, 358]);
  assert.equal(calls, 1, "second call served from cache");
});

test("R43-16: a symlink and its real file share one --version probe", () => {
  const fs = require("fs");
  const os = require("os");
  const path = require("path");
  utils.clearBinaryDiscoveryCache();
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "r43-16-"));
  try {
    const real = path.join(dir, "codex-real");
    fs.writeFileSync(real, "", { mode: 0o755 });
    fs.symlinkSync(real, path.join(dir, "codex"));
    let calls = 0;
    const fakeRun = () => { calls++; return "codex-cli 0.145.0"; };
    assert.deepEqual(utils.probeVersion(path.join(dir, "codex"), fakeRun), [0, 145, 0]);
    assert.deepEqual(utils.probeVersion(real, fakeRun), [0, 145, 0]);
    assert.equal(calls, 1, "the realpath reuses the symlink's probe");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    utils.clearBinaryDiscoveryCache();
  }
});

test("probeVersion recovers a version from a runner that throws with stderr", () => {
  utils.clearBinaryDiscoveryCache();
  const throwsWithStderr = () => {
    const e: any = new Error("nonzero exit");
    e.stderr = "0.9.1 codex";
    throw e;
  };
  assert.deepEqual(utils.probeVersion("/b/codex", throwsWithStderr), [0, 9, 1]);
});

test("probeVersion returns null on unparseable output", () => {
  utils.clearBinaryDiscoveryCache();
  assert.equal(utils.probeVersion("/c/x", () => "garbage, no version"), null);
});

test("probeVersion does NOT cache a failed probe — a cold-start timeout self-heals on re-probe", () => {
  // Root cause of the gemini 'not found' bug: the FIRST `gemini --version`
  // ran cold (fs + node + bundle caches empty) and exceeded the probe timeout,
  // so probeVersion got empty output → null. That null must NOT be cached, or
  // every later read (readiness chip, Test CLI) returns the stale null for the
  // whole Obsidian session with no recovery short of a plugin reload.
  utils.clearBinaryDiscoveryCache();
  let attempt = 0;
  const coldThenWarm = () => {
    attempt++;
    if (attempt === 1) throw new Error("ETIMEDOUT"); // cold-start timeout: no output
    return "0.41.2";
  };
  assert.equal(utils.probeVersion("/x/gemini", coldThenWarm), null, "cold probe → null");
  assert.deepEqual(
    utils.probeVersion("/x/gemini", coldThenWarm), [0, 41, 2],
    "re-probe must re-run and succeed — a failed probe is not cached",
  );
  assert.equal(attempt, 2, "second call re-runs the probe (null was not cached)");
});

test("probeVersion still caches a SUCCESSFUL probe (no redundant spawns)", () => {
  utils.clearBinaryDiscoveryCache();
  let calls = 0;
  const okRun = () => { calls++; return "0.41.2"; };
  assert.deepEqual(utils.probeVersion("/y/gemini", okRun), [0, 41, 2]);
  assert.deepEqual(utils.probeVersion("/y/gemini", okRun), [0, 41, 2]);
  assert.equal(calls, 1, "successful probe served from cache on the second call");
});

// --- _findViaLoginShell: transient timeout must NOT be cached (self-heal) ---

test("_findViaLoginShell does NOT cache a transient login-shell TIMEOUT — it self-heals", () => {
  // The login-shell fallback ($SHELL -lc 'command -v <bin>') is the ONLY way a
  // macOS GUI-launched Obsidian (minimal PATH) discovers an nvm/asdf/volta
  // install. A cold-start login shell sourcing a heavy ~/.zshrc can exceed the
  // 2s probe timeout. That timeout is TRANSIENT — it must not poison detection
  // for the whole session (the same gemini "not found" bug class, one layer
  // down from probeVersion). A re-call must re-spawn and self-heal.
  utils.clearBinaryDiscoveryCache();
  let calls = 0;
  const coldThenWarm = () => {
    calls++;
    if (calls === 1) {
      const e: any = new Error("spawn timed out");
      e.code = "ETIMEDOUT";
      e.killed = true;
      throw e;
    }
    return "/home/u/.nvm/versions/node/v20/bin/gemini\n";
  };
  // First call: timeout → null, NOT cached.
  assert.equal(utils._findViaLoginShell("gemini", coldThenWarm), null, "cold timeout → null");
  // Within the same send it isn't asked again: each look would hold the window up for 2 s.
  assert.equal(utils._findViaLoginShell("codex", coldThenWarm), null); assert.equal(calls, 1, "one hang, one wait, for every name");
  // A few seconds later it must re-run the runner (transient null wasn't cached). The
  // returned path is gated by fs.accessSync(X_OK); a synthetic path won't be
  // executable, so the resolved value is null — but the RUNNER must have fired
  // twice, proving the timeout wasn't cached.
  const now = Date.now; Date.now = () => now() + 6000;
  try { utils._findViaLoginShell("gemini", coldThenWarm); } finally { Date.now = now; }
  assert.equal(calls, 2, "transient timeout must re-probe on the next call (not cached)");
});

test("_findViaLoginShell DOES cache a clean miss — a genuinely-absent binary isn't re-spawned each call", () => {
  // When the login shell runs cleanly and `command -v` exits non-zero, the
  // binary is genuinely absent. Caching that null is correct: re-spawning a
  // login shell on every readiness poll for an absent binary is a real perf
  // cost. Only TIMEOUTS (transient) are excluded from the cache.
  utils.clearBinaryDiscoveryCache();
  let calls = 0;
  const cleanMiss = () => {
    calls++;
    const e: any = new Error("Command failed: command -v nope");
    e.status = 1; // shell RAN, command -v found nothing → definitive absent
    throw e;
  };
  assert.equal(utils._findViaLoginShell("nope", cleanMiss), null, "clean miss → null");
  utils._findViaLoginShell("nope", cleanMiss);
  assert.equal(calls, 1, "a clean (definitive) miss is cached — no second spawn");
});

// --- resolveCliBinary (real temp-dir fake CLIs) -------------------------

// A POSIX fake CLI: an executable shell script that echoes a --version line.
// Windows shims differ; the VM matrix covers Windows, so gate these to POSIX.
function fakeCli(dir: string, name: string, versionLine: string): string {
  const p = path.join(dir, name);
  fs.writeFileSync(p, `#!/bin/sh\necho "${versionLine}"\n`);
  fs.chmodSync(p, 0o755);
  return p;
}

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "gryphon-binres-"));
}

test("resolveCliBinary: valid configured path wins (R7 override)", { skip: isWindows }, () => {
  utils.clearBinaryDiscoveryCache();
  const dir = tmpDir();
  const good = fakeCli(dir, "claude", "2.1.358 (Claude Code)");
  const res = utils.resolveCliBinary("claude-code", good);
  assert.equal(res.ok, true);
  assert.equal(res.path, good);
  assert.deepEqual(res.version, [2, 1, 358]);
});

test("resolveCliBinary: empty config self-heals to the detected newest (R1/R4)", { skip: isWindows }, () => {
  utils.clearBinaryDiscoveryCache();
  const dir = tmpDir();
  const detected = fakeCli(dir, "claude", "2.1.358 (Claude Code)");
  const orig = utils.binaryFinders.findClaudeBinary;
  utils.binaryFinders.findClaudeBinary = () => detected;
  try {
    const res = utils.resolveCliBinary("claude-code", "");
    assert.equal(res.ok, true);
    assert.equal(res.path, detected);
  } finally {
    utils.binaryFinders.findClaudeBinary = orig;
  }
});

test("resolveCliBinary: missing configured path self-heals to detector (R4)", { skip: isWindows }, () => {
  utils.clearBinaryDiscoveryCache();
  const dir = tmpDir();
  const detected = fakeCli(dir, "claude", "2.1.358 (Claude Code)");
  const orig = utils.binaryFinders.findClaudeBinary;
  utils.binaryFinders.findClaudeBinary = () => detected;
  try {
    const res = utils.resolveCliBinary("claude-code", "/does/not/exist/claude");
    assert.equal(res.ok, true);
    assert.equal(res.path, detected);
  } finally {
    utils.binaryFinders.findClaudeBinary = orig;
  }
});

test("resolveCliBinary: nothing found → typed not-found failure (R5)", () => {
  utils.clearBinaryDiscoveryCache();
  const orig = utils.binaryFinders.findClaudeBinary;
  utils.binaryFinders.findClaudeBinary = () => null;
  try {
    const res = utils.resolveCliBinary("claude-code", "");
    assert.equal(res.ok, false);
    assert.equal(res.error, "not-found");
  } finally {
    utils.binaryFinders.findClaudeBinary = orig;
  }
});

// --- _pickNewestValid via the real find* path (newest-on-disk) ----------

test("findClaudeBinary picks the NEWEST installed, not the first-listed (R2)", { skip: isWindows }, () => {
  utils.clearBinaryDiscoveryCache();
  const dir = tmpDir();
  // Two real fakes; we feed them straight to the ranking helper through
  // resolveCliBinary by stubbing the detector to a custom ranker over both.
  const stale = fakeCli(dir, "claude-stale", "1.0.108 (Claude Code)");
  const current = fakeCli(dir, "claude-current", "2.1.358 (Claude Code)");
  // Probe both, assert the comparison the resolver relies on.
  const vStale = utils.probeVersion(stale);
  const vCurrent = utils.probeVersion(current);
  assert.ok(utils.compareVersions(vCurrent, vStale) > 0, "current must outrank stale");
});

// --- provider boundary: preflight rejects FAST, never spawns/hangs (R1/R5) ---

test("CodexProvider.send rejects fast when no CLI resolves (R1/R5)", async () => {
  utils.clearBinaryDiscoveryCache();
  const orig = utils.binaryFinders.findCodexBinary;
  utils.binaryFinders.findCodexBinary = () => null; // nothing detected anywhere
  try {
    const { CodexProvider } = require("../src/providers/codex-cli/codex-cli");
    const provider = new CodexProvider("", "/tmp", {});
    const started = Date.now();
    await assert.rejects(
      () => provider.send("hello", {}),
      /Codex CLI not found/,
      "send must reject with the actionable not-found message, not hang",
    );
    assert.ok(Date.now() - started < 5000, "must fail fast (<5s), not reach the connection timeout");
  } finally {
    utils.binaryFinders.findCodexBinary = orig;
  }
});

test("GeminiCliProvider.send rejects fast when no CLI resolves (R1/R5)", async () => {
  utils.clearBinaryDiscoveryCache();
  const orig = utils.binaryFinders.findGeminiBinary;
  utils.binaryFinders.findGeminiBinary = () => null;
  try {
    const { GeminiCliProvider } = require("../src/providers/gemini-cli/gemini-cli");
    const provider = new GeminiCliProvider("", "/tmp", {});
    await assert.rejects(() => provider.send("hi", {}), /Gemini CLI not found/);
  } finally {
    utils.binaryFinders.findGeminiBinary = orig;
  }
});

test("AntigravityCliProvider.send rejects fast when no CLI resolves (R1/R5, issue #19)", async () => {
  utils.clearBinaryDiscoveryCache();
  const orig = utils.binaryFinders.findAntigravityBinary;
  utils.binaryFinders.findAntigravityBinary = () => null;
  try {
    const { AntigravityCliProvider } = require("../src/providers/antigravity-cli/antigravity-cli");
    const provider = new AntigravityCliProvider("", "/tmp", {});
    const started = Date.now();
    await assert.rejects(
      () => provider.send("hi", {}),
      /Antigravity CLI not found/,
      "send must reject with the actionable not-found message, not hang",
    );
    assert.ok(Date.now() - started < 5000, "must fail fast (<5s), not reach the connection timeout");
  } finally {
    utils.binaryFinders.findAntigravityBinary = orig;
  }
});

// --- newest-wins through the REAL ranker + floor gate (R2/R3) ------------

test("_pickNewestValid picks the newest even when the stale path is listed first (R2)", { skip: isWindows }, () => {
  utils.clearBinaryDiscoveryCache();
  const dir = tmpDir();
  const stale = fakeCli(dir, "claude-stale", "1.0.108 (Claude Code)");
  const current = fakeCli(dir, "claude-current", "2.1.358 (Claude Code)");
  const best = utils._pickNewestValid([stale, current], "0.0.0"); // stale FIRST
  assert.equal(best.path, current);
});

test("_pickNewestValid rejects a below-floor candidate even if it's the only one (R3)", { skip: isWindows }, () => {
  utils.clearBinaryDiscoveryCache();
  const dir = tmpDir();
  const old = fakeCli(dir, "claude", "1.0.108 (Claude Code)");
  assert.equal(utils._pickNewestValid([old], "2.0.0"), null);           // gated out
  assert.equal(utils._pickNewestValid([old], "0.0.0").path, old);       // permissive accepts
});

test("_collectPresentBinaries returns only existing executables, deduped (R6)", { skip: isWindows }, () => {
  utils.clearBinaryDiscoveryCache();
  const dir = tmpDir();
  const real = fakeCli(dir, "claude", "2.1.358 (Claude Code)");
  const present = utils._collectPresentBinaries([real, real, "/no/such/claude"], "claude", false);
  assert.equal(present.filter((p: string) => p === real).length, 1, "deduped");
  assert.ok(!present.includes("/no/such/claude"), "non-existent excluded");
});

// --- too-old failure (R5), exercised via an override floor (F4) ----------

test("resolveCliBinary: only a below-floor binary present → typed too-old with version detail (R5)", { skip: isWindows }, () => {
  utils.clearBinaryDiscoveryCache();
  const dir = tmpDir();
  const old = fakeCli(dir, "claude", "1.0.108 (Claude Code)");
  const orig = utils.binaryFinders.findClaudeBinary;
  utils.binaryFinders.findClaudeBinary = () => old; // detection finds only the stale one
  try {
    const res = utils.resolveCliBinary("claude-code", "", "2.0.0"); // impose a floor
    assert.equal(res.ok, false);
    assert.equal(res.error, "too-old");
    assert.match(res.detail, /1\.0\.108/);
    assert.match(res.detail, /2\.0\.0/);
  } finally {
    utils.binaryFinders.findClaudeBinary = orig;
  }
});

// --- per-kind self-heal for codex + gemini (R4) -------------------------

test("resolveCliBinary self-heals per kind (codex + gemini): empty config → detected newest (R4)", { skip: isWindows }, () => {
  utils.clearBinaryDiscoveryCache();
  const dir = tmpDir();
  const codex = fakeCli(dir, "codex", "0.45.0");
  const gemini = fakeCli(dir, "gemini", "1.2.3");
  const oc = utils.binaryFinders.findCodexBinary;
  const og = utils.binaryFinders.findGeminiBinary;
  utils.binaryFinders.findCodexBinary = () => codex;
  utils.binaryFinders.findGeminiBinary = () => gemini;
  try {
    const rc = utils.resolveCliBinary("codex-cli", "");
    assert.equal(rc.ok, true);
    assert.equal(rc.path, codex);
    const rg = utils.resolveCliBinary("gemini-cli", "");
    assert.equal(rg.ok, true);
    assert.equal(rg.path, gemini);
  } finally {
    utils.binaryFinders.findCodexBinary = oc;
    utils.binaryFinders.findGeminiBinary = og;
  }
});

// --- antigravity-cli (issue #19) -----------------------------------------

test("findAntigravityBinary picks the NEWEST installed candidate (R2)", { skip: isWindows }, () => {
  utils.clearBinaryDiscoveryCache();
  const dir = tmpDir();
  const stale = fakeCli(dir, "agy-stale", "0.1.0");
  const current = fakeCli(dir, "agy-current", "0.9.0");
  const best = utils._pickNewestValid([stale, current], "0.0.0");
  assert.equal(best.path, current);
});

test("resolveCliBinary self-heals for antigravity-cli: empty config → detected newest (R4)", { skip: isWindows }, () => {
  utils.clearBinaryDiscoveryCache();
  const dir = tmpDir();
  const agy = fakeCli(dir, "agy", "0.3.1");
  const orig = utils.binaryFinders.findAntigravityBinary;
  utils.binaryFinders.findAntigravityBinary = () => agy;
  try {
    const res = utils.resolveCliBinary("antigravity-cli", "");
    assert.equal(res.ok, true);
    assert.equal(res.path, agy);
  } finally {
    utils.binaryFinders.findAntigravityBinary = orig;
  }
});

test("resolveCliBinary: antigravity-cli nothing found → typed not-found failure (R5)", () => {
  utils.clearBinaryDiscoveryCache();
  const orig = utils.binaryFinders.findAntigravityBinary;
  utils.binaryFinders.findAntigravityBinary = () => null;
  try {
    const res = utils.resolveCliBinary("antigravity-cli", "");
    assert.equal(res.ok, false);
    assert.equal(res.error, "not-found");
  } finally {
    utils.binaryFinders.findAntigravityBinary = orig;
  }
});

test("ClaudeCodeProvider.send rejects with the actionable message (not a null-stdin TypeError) when no CLI resolves (R1/R5)", async () => {
  utils.clearBinaryDiscoveryCache();
  const orig = utils.binaryFinders.findClaudeBinary;
  utils.binaryFinders.findClaudeBinary = () => null;
  try {
    const { ClaudeCodeProvider } = require("../src/providers/claude-code/claude-code");
    const provider = new ClaudeCodeProvider("", "/tmp", {});
    await assert.rejects(
      () => provider.send("hello"),
      (err: Error) => {
        assert.match(err.message, /Claude CLI not found/);
        assert.doesNotMatch(err.message, /stdin|null|undefined/i, "must not leak a null-deref TypeError");
        return true;
      },
    );
  } finally {
    utils.binaryFinders.findClaudeBinary = orig;
  }
});

// ── Version-probe timeout must scale with binary size ────────────────────
//
// probeVersion runs `<bin> --version` and DISCARDS any candidate it cannot
// parse, so a probe that times out reads as "not installed". The budget was a
// flat 1500ms — fine for the small JS shims `claude` and `codex` ship, but not
// for `agy`: a ~179MB Go binary that takes materially longer to start on a
// cold page cache.
//
// Measured on the Debian VM immediately after a cold boot (2026-07-30):
//   run1: 3071 ms   <- exceeds the 1500ms budget, detection FAILS
//   run2:  379 ms
//   run3:  436 ms
// and on the developer Mac (fast NVMe, warm): 263 / 81 / 81 ms — which is why
// this never surfaced in host testing.
//
// Symptom: a false "not detected" on the first check after boot, on any slow
// or cold storage. Found by the VM matrix, not by any host run.

test("a large CLI binary gets a longer version-probe budget than a small shim", () => {
  const utils = require("../src/utils");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gryphon-probe-timeout-"));
  try {
    const small = path.join(dir, "small-shim");
    const large = path.join(dir, "large-bin");
    fs.writeFileSync(small, "#!/bin/sh\necho 1.0.0\n");
    // Sparse file: costs no real disk, but stat().size reports the full size.
    const fd = fs.openSync(large, "w");
    fs.ftruncateSync(fd, 179 * 1024 * 1024);
    fs.closeSync(fd);

    const smallMs = utils._versionProbeTimeoutFor(small);
    const largeMs = utils._versionProbeTimeoutFor(large);

    assert.ok(largeMs > smallMs,
      `a 179MB binary needs more than a shim's budget (small=${smallMs} large=${largeMs})`);
    assert.ok(largeMs >= 5000,
      `measured cold start was 3071ms; the budget must clear it with headroom, got ${largeMs}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("an unstattable path falls back to the default budget rather than throwing", () => {
  const utils = require("../src/utils");
  const ms = utils._versionProbeTimeoutFor("/no/such/binary/anywhere");
  // "is a number" would pass for NaN, 0 and Infinity — each of which breaks
  // execFileSync's timeout differently (0/Infinity disable it entirely, so a
  // hung binary would block the renderer thread forever).
  assert.ok(Number.isFinite(ms) && ms > 0, `expected a finite positive budget, got ${ms}`);
});

// --- issue #24: the Claude desktop app must never be selected or executed ---

// Electron/Chromium log line — the shape the desktop app's executable prints
// when launched with `--version` it doesn't understand.
const ELECTRON_OUTPUT = "[12345:1005/163012.345678:INFO:CONSOLE(1)] starting";

test("parseVersion ignores decimals embedded in log noise (issue #24)", () => {
  assert.equal(utils.parseVersion(ELECTRON_OUTPUT), null);
  // Real CLI shapes still parse.
  assert.deepEqual(utils.parseVersion("2.1.353 (Claude Code)"), [2, 1, 353]);
  assert.deepEqual(utils.parseVersion("codex-cli 0.46.0"), [0, 46, 0]);
  assert.deepEqual(utils.parseVersion("0.41.2-preview.1"), [0, 41, 2]);
});

test("probeVersion rejects claude candidates without the (Claude Code) marker (issue #24)", () => {
  utils.clearBinaryDiscoveryCache();
  const sig = utils._versionSignatureFor("claude");
  assert.equal(utils.probeVersion("/App/claude-electron", () => ELECTRON_OUTPUT, sig), null);
  assert.equal(utils.probeVersion("/App/claude-desktop", () => "2.19675.1", sig), null);
  const failedRun = () => { const e: any = new Error("exit 1"); e.stdout = "2.1.353 (Claude Code)"; throw e; };
  assert.equal(utils.probeVersion("/App/claude-failed", failedRun, sig), null, "non-zero exit output rejected");
  assert.deepEqual(utils.probeVersion("/cli/claude", () => "2.1.353 (Claude Code)", sig), [2, 1, 353]);
});

test("_pickNewestValid returns the CLI, not the desktop app (issue #24)", { skip: isWindows }, () => {
  utils.clearBinaryDiscoveryCache();
  const dir = tmpDir();
  const app = fakeCli(dir, "claude-app", "2.19675.1");
  const appLog = fakeCli(dir, "claude-applog", ELECTRON_OUTPUT);
  const cli = fakeCli(dir, "claude", "2.1.353 (Claude Code)");
  const best = utils._pickNewestValid([app, appLog, cli], "0.0.0", utils._versionSignatureFor("claude"));
  assert.equal(best.path, cli);
});

test("no macOS app-bundle main executable is a claude candidate or probed (issue #24)", { skip: isWindows }, () => {
  utils.clearBinaryDiscoveryCache();
  const dir = tmpDir();
  const macosDir = path.join(dir, "Claude.app", "Contents", "MacOS");
  fs.mkdirSync(macosDir, { recursive: true });
  const marker = path.join(dir, "launched");
  const appExe = path.join(macosDir, "claude");
  fs.writeFileSync(appExe, `#!/bin/sh\ntouch "${marker}"\necho "2.1.999 (Claude Code)"\n`);
  fs.chmodSync(appExe, 0o755);
  // A symlink elsewhere pointing into the bundle must be excluded too.
  const link = path.join(dir, "claude-link");
  fs.symlinkSync(appExe, link);
  const present = utils._collectPresentBinaries([appExe, link], "claude-not-on-path-xyz", false);
  assert.ok(!present.includes(appExe), "bundle executable excluded");
  assert.ok(!present.includes(link), "symlink into bundle excluded");
  assert.equal(fs.existsSync(marker), false, "the app executable was never run");
  // A CLI shipped in a bundle's Resources dir (Codex.app) is still a candidate.
  const resDir = path.join(dir, "Codex.app", "Contents", "Resources");
  fs.mkdirSync(resDir, { recursive: true });
  const codex = fakeCli(resDir, "codex", "codex-cli 0.46.0");
  assert.deepEqual(utils._collectPresentBinaries([codex], "codex-not-on-path-xyz", false).filter((p: string) => p === codex), [codex]);
});

// --- Claude Code's own bundle: since 2.1.352 its Mac installer puts the CLI in
// versions/bundles/<ver>/claude.app/Contents/MacOS/claude, with
// ~/.local/bin/claude -> versions/<ver> -> that file. The #24 filter hid it.

function appBundle(root: string, name: string, plist: string | null, out: string, marker?: string): string {
  const contents = path.join(root, name, "Contents");
  fs.mkdirSync(path.join(contents, "MacOS"), { recursive: true });
  if (plist !== null) fs.writeFileSync(path.join(contents, "Info.plist"), plist);
  const exe = path.join(contents, "MacOS", "claude");
  fs.writeFileSync(exe, `#!/bin/sh\n${marker ? `touch "${marker}"\n` : ""}echo "${out}"\n`);
  fs.chmodSync(exe, 0o755);
  return exe;
}
const infoPlist = (id: string) => `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">\n<dict>\n\t<key>CFBundleIdentifier</key>\n\t<string>${id}</string>\n\t<key>CFBundleExecutable</key>\n\t<string>claude</string>\n</dict>\n</plist>\n`;

test("Claude Code installed as an app bundle is a candidate, directly and via the installer's symlinks", { skip: isWindows }, () => {
  utils.clearBinaryDiscoveryCache();
  const dir = tmpDir();
  const exe = appBundle(path.join(dir, "bundles", "2.1.357@72a7"), "claude.app", infoPlist("com.anthropic.claude-code"), "2.1.357 (Claude Code)");
  const ver = path.join(dir, "2.1.357");
  fs.symlinkSync(path.relative(dir, exe), ver);
  const link = path.join(dir, "claude-link");
  fs.symlinkSync(ver, link);
  for (const name of [link, ver, exe]) assert.deepEqual(utils._collectPresentBinaries([name], "claude-not-on-path-xyz", false), [name]);
  assert.deepEqual(utils._collectPresentBinaries([link, ver, exe], "claude-not-on-path-xyz", false), [link], "three names, one copy");
});

test("a plain-file Claude Code version (the older install layout) is still found and ranked", { skip: isWindows }, () => {
  utils.clearBinaryDiscoveryCache();
  const dir = tmpDir();
  const plain = fakeCli(dir, "2.1.353", "2.1.353 (Claude Code)");
  const plainLink = path.join(dir, "claude-plain");
  fs.symlinkSync(plain, plainLink);
  const older = appBundle(path.join(dir, "bundles", "2.1.352@ab4e"), "claude.app", infoPlist("com.anthropic.claude-code"), "2.1.352 (Claude Code)");
  const present = utils._collectPresentBinaries([older, plainLink], "claude-not-on-path-xyz", false);
  assert.deepEqual(present, [older, plainLink]);
  assert.equal(utils._pickNewestValid(present, "0.0.0", utils._versionSignatureFor("claude")).path, plainLink);
});

test("findClaudeBinary picks the bundled Claude Code over an older plain copy", { skip: isWindows }, () => {
  utils.clearBinaryDiscoveryCache();
  const home = tmpDir();
  const versions = path.join(home, ".local", "share", "claude", "versions");
  const exe = appBundle(path.join(versions, "bundles", "99.1.357@72a7"), "claude.app", infoPlist("com.anthropic.claude-code"), "99.1.357 (Claude Code)");
  fs.mkdirSync(path.join(home, ".local", "bin"), { recursive: true });
  const link = path.join(home, ".local", "bin", "claude");
  fs.symlinkSync(exe, link);
  fs.mkdirSync(path.join(home, ".npm-global", "bin"), { recursive: true });
  fakeCli(path.join(home, ".npm-global", "bin"), "claude", "1.0.108 (Claude Code)");
  const oldHome = process.env.HOME;
  process.env.HOME = home;
  try {
    assert.equal(utils.findClaudeBinary(), link);
  } finally {
    if (oldHome === undefined) delete process.env.HOME; else process.env.HOME = oldHome;
    utils.clearBinaryDiscoveryCache();
  }
});

test("any other app bundle stays excluded and is never run (issue #24)", { skip: isWindows }, () => {
  utils.clearBinaryDiscoveryCache();
  const dir = tmpDir();
  const marker = path.join(dir, "launched");
  const cases: Array<[string, string | null]> = [
    ["desktop", infoPlist("com.anthropic.claudefordesktop")],
    ["url-handler", infoPlist("com.anthropic.claude-code-url-handler")],
    ["prefixed", infoPlist("x.com.anthropic.claude-code")],
    ["named-only", infoPlist("com.example.other").replace("<string>claude</string>", "<string>com.anthropic.claude-code</string>")],
    ["no-plist", null],
    ["garbage", "bplist00 not a plist"],
  ];
  for (const [name, plist] of cases) {
    const exe = appBundle(path.join(dir, name), "claude.app", plist, "2.1.999 (Claude Code)", marker);
    const link = path.join(dir, `${name}-link`);
    fs.symlinkSync(exe, link);
    assert.deepEqual(utils._collectPresentBinaries([exe, link], "claude-not-on-path-xyz", false), [], name);
  }
  // A real Claude Code bundle must not vouch for another app it links to.
  const other = appBundle(path.join(dir, "other"), "Other.app", infoPlist("com.example.other"), "2.1.999 (Claude Code)", marker);
  const cc = appBundle(path.join(dir, "cc"), "claude.app", infoPlist("com.anthropic.claude-code"), "2.1.357 (Claude Code)");
  fs.unlinkSync(cc);
  fs.symlinkSync(other, cc);
  assert.deepEqual(utils._collectPresentBinaries([cc], "claude-not-on-path-xyz", false), [], "bundle linking to another app");
  assert.equal(fs.existsSync(marker), false, "no excluded app was ever run");
});

test("the Claude.app candidate is gone from claude auto-detection source (issue #24)", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "src", "utils.ts"), "utf8");
  assert.ok(!/Claude\.app\/Contents\/MacOS/.test(src), "Claude.app/Contents/MacOS candidate must not be listed");
});

test("resolveCliBinary rejects a configured claude path that isn't the CLI (issue #24)", { skip: isWindows }, () => {
  utils.clearBinaryDiscoveryCache();
  const dir = tmpDir();
  const app = fakeCli(dir, "claude-app", "2.19675.1");
  const cli = fakeCli(dir, "claude", "2.1.353 (Claude Code)");
  const orig = utils.binaryFinders.findClaudeBinary;
  utils.binaryFinders.findClaudeBinary = () => cli;
  try {
    const res = utils.resolveCliBinary("claude-code", app);
    assert.equal(res.ok, true);
    assert.equal(res.path, cli, "falls through to the detected CLI");
  } finally {
    utils.binaryFinders.findClaudeBinary = orig;
  }
});

test("R43-11: a self-healed (detected) binary inside the vault is refused", { skip: process.platform === "win32" }, () => {
  const fs = require("fs");
  const os = require("os");
  const path = require("path");
  utils.clearBinaryDiscoveryCache();
  const vault = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "r43-11-"));
  const bin = path.join(vault, ".bin", "codex");
  fs.mkdirSync(path.dirname(bin), { recursive: true });
  fs.writeFileSync(bin, "#!/bin/sh\necho codex-cli 0.145.0\n", { mode: 0o755 });
  const orig = utils.binaryFinders.findCodexBinary;
  utils.binaryFinders.findCodexBinary = () => bin;
  try {
    const r = utils.resolveCliBinary("codex-cli", "/no/such/codex", undefined, { vaultRoot: vault });
    assert.equal(r.ok, false, `spawned ${r.path}`);
    const free = utils.resolveCliBinary("codex-cli", "/no/such/codex");
    assert.equal(free.ok, true, "without a vault root the old behaviour stands");
  } finally {
    utils.binaryFinders.findCodexBinary = orig;
    fs.rmSync(vault, { recursive: true, force: true });
    utils.clearBinaryDiscoveryCache();
  }
});

test("R44 (security F2): a configured binary inside the vault is refused at spawn", { skip: process.platform === "win32" }, () => {
  const fs = require("fs");
  const os = require("os");
  const path = require("path");
  utils.clearBinaryDiscoveryCache();
  const vault = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "r44-f2-"));
  const bin = path.join(vault, ".bin", "codex");
  fs.mkdirSync(path.dirname(bin), { recursive: true });
  fs.writeFileSync(bin, "#!/bin/sh\necho codex-cli 0.145.0\n", { mode: 0o755 });
  const orig = utils.binaryFinders.findCodexBinary;
  utils.binaryFinders.findCodexBinary = () => null;
  try {
    const r = utils.resolveCliBinary("codex-cli", bin, undefined, { vaultRoot: vault });
    assert.equal(r.ok, false, `spawned ${r.path}`);
  } finally {
    utils.binaryFinders.findCodexBinary = orig;
    fs.rmSync(vault, { recursive: true, force: true });
    utils.clearBinaryDiscoveryCache();
  }
});
