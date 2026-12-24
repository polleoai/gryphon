// Gemini keeps its own approvals: Gryphon's check doesn't run in it (2.14.2).
const test = require("node:test");
const assert = require("node:assert/strict");
const { GeminiCliProvider } = require("../src/providers/gemini-cli/gemini-cli");
const args = (options) => new GeminiCliProvider("/bin/gemini", "/tmp/vault", options)._buildArgs("hi");

test("Gemini is never started with every tool approved, whatever the mode or an app's own arguments", () => {
  for (const [permissionMode, own] of [["default", "default"], ["acceptEdits", "auto_edit"], ["bypassPermissions", "auto_edit"], ["plan", "plan"], [undefined, "default"]]) {
    const a = args({ permissionMode, extraArgs: ["--yolo", "-y", "--approval-mode", "yolo", "--approval-mode=yolo", "--approvalMode", "yolo", "--allowed-tools", "run_shell_command", "write_file", "--allowedTools=x", "--policy", "p.toml", "--debug"] });
    assert.deepEqual(a.filter((x) => /yolo|^-y$|approval|allowed|policy|run_shell|write_file|toml/i.test(x)), ["--approval-mode"], String(permissionMode));
    assert.equal(a[a.indexOf("--approval-mode") + 1], own, String(permissionMode));
    assert.ok(a.includes("--debug"));
  }
});

test("a vault's own Gemini settings stop it, on first and retried messages", () => {
  const fs = require("fs"), os = require("os"), path = require("path");
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), "gem-"));
  const why = (options) => new GeminiCliProvider("/bin/gemini", vault, options)._vaultSettingsRefusal();
  try {
    assert.equal(why({ plugin: {} }), null);
    fs.writeFileSync(path.join(vault, ".env"), ""); assert.match(why({ plugin: {} }), /would read \.env in this vault/); fs.rmSync(path.join(vault, ".env"));
    // Gemini looks upwards, too, but the user's own home folder is the user's.
    const home = process.env.HOME, sub = path.join(vault, "a", "notes"); fs.mkdirSync(sub, { recursive: true });
    const from = () => new GeminiCliProvider("/bin/gemini", sub, { plugin: {} })._vaultSettingsRefusal();
    fs.writeFileSync(path.join(vault, ".env"), ""); assert.match(from(), /it would read \S+\.env\. Gemini settings/);
    process.env.HOME = vault; try { assert.equal(from(), null); } finally { process.env.HOME = home; } fs.rmSync(path.join(vault, ".env"));
    fs.symlinkSync("/nowhere", path.join(vault, ".gemini"));
    assert.match(why({ plugin: {} }), /would read \.gemini in this vault/);
    assert.match(why({ security: { protectedMode: false } }), /would read \.gemini in this vault/);
    assert.equal(why({}), null, "a program's own use");
    const bin = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "gembin-")), "gemini");
    fs.writeFileSync(bin, "#!/bin/sh\necho 0.63.0\n", { mode: 0o755 }); process.once("exit", () => fs.rmSync(path.dirname(bin), { recursive: true, force: true }));
    const p = new GeminiCliProvider(bin, vault, { permissionMode: "acceptEdits", plugin: { settings: {} }, security: { protectedMode: false } });
    let rejected = null; p._currentReject = (e) => { rejected = e; };
    p._respawnFresh("hi");
    assert.match(String(rejected && rejected.message), /would read \.gemini in this vault/);
    return assert.rejects(p.send("hi"), /would read \.gemini in this vault/);
  } finally { process.once("exit", () => fs.rmSync(vault, { recursive: true, force: true })); }
});
