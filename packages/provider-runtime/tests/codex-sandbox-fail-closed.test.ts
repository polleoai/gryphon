/**
 * Issue #55 — when Codex's requested sandbox can't run (Linux < 5.13, no
 * landlock), Gryphon must REFUSE to start Codex, never fall back to
 * `--sandbox danger-full-access`. Bypass permissions (an explicit
 * full-access opt-in) is unchanged.
 */

const { test } = require("node:test");
const assert = require("node:assert/strict");
const Module = require("module");

const stubPath = require.resolve("./_stubs/obsidian.js");
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...args) {
  if (request === "obsidian") return stubPath;
  return originalResolve.call(this, request, ...args);
};

const path = require("node:path");
const protect = require("@polleoai/gryphon-protect");
const {
  CodexProvider,
  _mapPermissionToSandbox,
  _setLandlockSupportForTests,
  _stripSandboxOverrides,
  CodexSandboxUnavailableError,
} = require("../src/providers/codex-cli/codex-cli");

// A fake codex that answers --version (0.145.0), so binary resolution
// succeeds on hosts without Codex; it exits 97 if anything spawns it.
const FAKE_CODEX = path.join(__dirname, "_fixtures", "fake-codex-version.js");

function withNoLandlock(fn) {
  _setLandlockSupportForTests(false);
  try { return fn(); } finally { _setLandlockSupportForTests(null); }
}
async function withNoLandlockAsync(fn) {
  _setLandlockSupportForTests(false);
  try { return await fn(); } finally { _setLandlockSupportForTests(null); }
}

for (const mode of ["plan", "default", "acceptEdits", undefined]) {
  test(`no landlock: permissionMode ${mode} refuses instead of escalating`, () => {
    withNoLandlock(() => {
      assert.throws(() => _mapPermissionToSandbox(mode), (e) => {
        assert.ok(e instanceof CodexSandboxUnavailableError, `got ${e && e.name}`);
        assert.match(e.message, /sandbox/i);
        assert.match(e.message, /5\.13/);
        assert.match(e.message, /YOLO/, "names the mode the way Gryphon's UI does");
        return true;
      });
    });
  });
}

test("no landlock: bypassPermissions (explicit full access) is unchanged", () => {
  withNoLandlock(() => {
    assert.equal(_mapPermissionToSandbox("bypassPermissions"), "danger-full-access");
  });
});

test("no landlock: _buildArgs for a fresh plan-mode session never contains danger-full-access", () => {
  withNoLandlock(() => {
    const p = new CodexProvider("/bin/false", "/tmp", { permissionMode: "plan" });
    let args = null;
    try { args = p._buildArgs("hi"); } catch (e) { assert.ok(e instanceof CodexSandboxUnavailableError); }
    assert.ok(args === null || !args.includes("danger-full-access"), `args: ${args}`);
  });
});

test("no landlock: send() rejects with the clear sandbox error and never spawns", async () => {
  await withNoLandlockAsync(async () => {
    const p = new CodexProvider(FAKE_CODEX, "/tmp", { permissionMode: "plan" });
    await assert.rejects(p.send("hi"), (e) => {
      assert.ok(e instanceof CodexSandboxUnavailableError, `got ${e && e.name}: ${e && e.message}`);
      return true;
    });
    assert.ok(!p.process, "no Codex process was started");
  });
});

test("landlock available: modes map as before", () => {
  _setLandlockSupportForTests(true);
  try {
    assert.equal(_mapPermissionToSandbox("plan"), "read-only");
    assert.equal(_mapPermissionToSandbox("default"), "workspace-write");
    assert.equal(_mapPermissionToSandbox("bypassPermissions"), "danger-full-access");
  } finally { _setLandlockSupportForTests(null); }
});

// ---- review of 2735051: resume, retry path, extraArgs ----

const SID = "codex-cli-019dec5c-15da-7370-ad10-46731b3a7820";

test("no landlock: a RESUMED plan-mode turn refuses too", () => {
  withNoLandlock(() => {
    const p = new CodexProvider("/bin/false", "/tmp", { permissionMode: "plan" });
    p.sessionId = SID;
    assert.throws(() => p._buildArgs("hi"), CodexSandboxUnavailableError);
  });
});

for (const [mode, sandbox] of [["plan", "read-only"], ["default", "workspace-write"], ["bypassPermissions", "danger-full-access"]]) {
  test(`resume sets the CURRENT mode's sandbox explicitly (${mode} -> ${sandbox})`, () => {
    _setLandlockSupportForTests(true);
    try {
      const p = new CodexProvider("/bin/false", "/tmp", { permissionMode: mode });
      p.sessionId = SID;
      const args = p._buildArgs("hi");
      assert.equal(args[1], "resume");
      const i = args.indexOf("-c");
      assert.ok(i > 0, `args: ${args}`);
      assert.equal(args[i + 1], `sandbox_mode="${sandbox}"`);
      assert.ok(!args.includes("--sandbox"), "resume must not get --sandbox (Codex rejects it)");
      const sep = args.indexOf("--");
      assert.ok(sep < 0 || i < sep, "config flag comes before the prompt separator");
    } finally { _setLandlockSupportForTests(null); }
  });
}

test("no landlock: the stale-session retry refuses and undoes its hooks", async () => {
  await withNoLandlockAsync(async () => {
    const p = new CodexProvider(FAKE_CODEX, "/tmp", { permissionMode: "plan" });
    let cleaned = 0, rejected = null;
    p._currentResolve = () => { throw new Error("must not resolve"); };
    p._currentReject = (e) => { rejected = e; };
    const origPrepare = protect.hookDispatcher.prepareSpawn;
    protect.hookDispatcher.prepareSpawn = () => ({ ok: true, env: {}, args: [], cleanup: () => { cleaned++; } });
    try {
      p._respawnFresh("hi");
    } finally { protect.hookDispatcher.prepareSpawn = origPrepare; }
    assert.ok(rejected instanceof CodexSandboxUnavailableError, `got ${rejected && rejected.name}: ${rejected && rejected.message}`);
    assert.ok(!p.process, "nothing spawned");
    assert.equal(p._currentReject, null);
    assert.equal(p._hookCleanup, null, "hook slot cleared");
    assert.equal(cleaned, 1, "the retry's hooks were undone");
  });
});

test("extraArgs can't widen the sandbox outside YOLO", () => {
  const evil = ["--sandbox", "danger-full-access", "-s=danger-full-access", "--dangerously-bypass-approvals-and-sandbox",
    "--yolo", "--full-auto", "--add-dir", "/", "-c", "sandbox_mode=danger-full-access",
    "--config=sandbox_permissions=[\"disk-full-write-access\"]", "-csandbox_mode=danger-full-access",
    "-c", "model=\"o3\"", "--disable", "x"];
  for (const mode of ["plan", "default", "acceptEdits", undefined]) {
    const { filtered, dropped } = _stripSandboxOverrides(evil, mode);
    assert.deepEqual(filtered, ["-c", "model=\"o3\"", "--disable", "x"], `mode ${mode}: ${filtered}`);
    assert.ok(dropped.length > 0);
  }
  assert.deepEqual(_stripSandboxOverrides(evil, "bypassPermissions").filtered, evil, "YOLO keeps the consumer's sandbox flags");
});

test("extraArgs can't switch off Gryphon's hooks or the untrusted vault config, in ANY mode (YOLO too)", () => {
  const evil = ["--ignore-user-config", "--dangerously-bypass-hook-trust", "--disable", "hooks", "--disable=hooks",
    "-c", 'projects."/vault".trust_level="trusted"', "--config", "features.hooks=false", "-cfeatures.hooks=false",
    "-c", '"projects".x=1', "--disable", "codex_hooks", "--disable=codex_hooks", "-c", "features.codex_hooks=false",
    "--disable", "x", "-c", 'model="o3"'];
  for (const mode of ["plan", "default", "acceptEdits", "bypassPermissions", undefined]) {
    const { filtered } = _stripSandboxOverrides(evil, mode);
    assert.deepEqual(filtered, ["--disable", "x", "-c", 'model="o3"'], `mode ${mode}: ${filtered}`);
  }
});

test("extraArgs sandbox flags never reach a plan-mode turn's args", () => {
  _setLandlockSupportForTests(true);
  try {
    const p = new CodexProvider("/bin/false", "/tmp", { permissionMode: "plan",
      extraArgs: ["--dangerously-bypass-approvals-and-sandbox", "-c", "sandbox_mode=danger-full-access"] });
    const args = p._buildArgs("hi");
    assert.ok(!args.includes("--dangerously-bypass-approvals-and-sandbox"), `args: ${args}`);
    assert.ok(!args.some((a) => /danger-full-access/.test(a)), `args: ${args}`);
    assert.equal(args[args.indexOf("--sandbox") + 1], "read-only");
  } finally { _setLandlockSupportForTests(null); }
});
