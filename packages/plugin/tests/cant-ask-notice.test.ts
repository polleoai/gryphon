// With Protected Mode off nobody can ask on behalf of three assistants. The chat
// says once what they can do then, and only when it is true (2.14.2).
const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("module");
const stubPath = require.resolve("./_stubs/obsidian.ts");
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...args) {
  if (request === "obsidian") return stubPath;
  return originalResolve.call(this, request, ...args);
};
const { GryphonChatView } = require("../src/chat-view");

const said = (calls, securityOverrides = null) => {
  const view = { securityOverrides, messages: [] as Array<{ role: string; text: string }>, addSystemMessage(text) { this.messages.push({ role: "system", text }); } };
  for (const [kind, protectedMode, permissionMode] of calls) GryphonChatView.prototype._sayIfItCantAsk.call(view, kind, { protectedMode, permissionMode });
  return view.messages.map((m) => m.text);
};

test("the chat says once per assistant that it won't ask, and stays quiet when it will", () => {
  for (const kind of ["codex-cli", "gemini-cli"]) {
    for (const mode of ["default", "acceptEdits"]) {
      const texts = said([[kind, false, mode], [kind, false, mode]]);
      assert.equal(texts.length, 1, `${kind}, ${mode}`);
      assert.match(texts[0], kind === "codex-cli" ? /^Codex can't ask you here, so in Prompt and Safe it can only read, but anywhere on this computer\. / : /^Gemini can't ask you here, so it can't run commands\. In Safe and YOLO it edits files without asking\.$/);
    }
    assert.deepEqual(said([[kind, false, "plan"]]), []);
    // In this version Codex can't ask per mode even with Gryphon's check running.
    for (const pm of [true, undefined]) assert.equal(said([[kind, pm, "default"]]).length, kind === "codex-cli" ? 1 : 0, `${kind}, ${pm}`);
  }
  assert.deepEqual(said([["codex-cli", false, "bypassPermissions"]]), []);
  assert.equal(said([["gemini-cli", false, "bypassPermissions"]]).length, 1, "it has no real YOLO here");
  assert.deepEqual(said([["claude-code", false, "default"], ["anthropic-api", false, "default"], ["antigravity-cli", false, "default"]]), []);
  assert.equal(said([["codex-cli", false, "default"], ["gemini-cli", false, "default"]]).length, 2);
  assert.doesNotMatch(said([["codex-cli", false, "default"]])[0], /Turn Protected Mode on/, "it wouldn't help here");
});

test("the mode menu says what the assistant can really do, in the host's words when it has any", () => {
  const runtime = require("@polleoai/gryphon-provider-runtime");
  const real = runtime.getActiveProviderKind;
  const view = (kind, describePermissionMode = null) => ({ plugin: { settings: { providerPreference: kind }, absolutePluginDir: () => folder }, describePermissionMode, _cliPathScope: () => ({}) });
  let folder = require("path").resolve(__dirname, "..", "..", "..");
  const say = (kind, mode, protectedMode, own = null) => {
    try { Object.defineProperty(runtime, "getActiveProviderKind", { configurable: true, writable: true, value: () => kind }); } catch { /* read-only: the preference decides */ }
    try { return GryphonChatView.prototype._permDescription.call(view(kind, own), mode, "as before", { protectedMode }); }
    finally { try { Object.defineProperty(runtime, "getActiveProviderKind", { configurable: true, writable: true, value: real }); } catch { /* same */ } }
  };
  assert.match(say("codex-cli", "default", true), /^Read only, but anywhere on this computer/);
  assert.equal(say("claude-code", "default", true), "as before");
  assert.match(say("codex-cli", "default", true, (m, k) => `${m} for ${k}`), /^default for /, "the host's words win");
  assert.equal(say("claude-code", "default", true, () => null), "as before");
  assert.match(say("anthropic-api", "bypassPermissions", false), /nothing asks/);
  for (const mode of ["default", "acceptEdits", "bypassPermissions", "plan"]) assert.match(say("gemini-cli", mode, true), /won't start with Protected Mode on/);
  assert.equal(say("antigravity-cli", "default", true), "as before");
  const whole = folder; folder = "/nonexistent"; // an install from Obsidian's directory
  for (const mode of ["default", "acceptEdits", "bypassPermissions"]) { assert.match(say("codex-cli", mode, true), /won't start.*Use Plan/); assert.match(say("antigravity-cli", mode, true), /won't start/); }
  assert.equal(say("codex-cli", "plan", true), "as before");
  assert.match(say("claude-code", "default", true), /can't ask/); assert.match(say("claude-code", "acceptEdits", true), /refuse other commands/); assert.match(say("claude-code", "bypassPermissions", true), /refuse protected files/);
  assert.equal(say("anthropic-api", "default", true), "as before");
  assert.match(say("codex-cli", "default", false), /^Read only/);
  folder = whole;
  assert.match(say("gemini-cli", "bypassPermissions", false), /edits, no commands/);
  for (const mode of ["default", "acceptEdits"]) {
    assert.match(say("codex-cli", mode, false), /^Read only, but anywhere on this computer/);
    assert.match(say("gemini-cli", mode, false), mode === "default" ? /No tools that need approval/ : /edits, no commands/);
    assert.match(say("claude-code", mode, false), mode === "default" ? /Read only/ : /refuse other commands/);
    assert.equal(say("anthropic-api", mode, false), "as before");
    assert.match(say("antigravity-cli", mode, false), /won't start/);
  }
});
