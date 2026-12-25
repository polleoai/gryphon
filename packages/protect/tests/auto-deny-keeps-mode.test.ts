/**
 * Auto-deny only refuses protected operations. It never approves what the permission mode wouldn't (2.14.4).
 *
 * In installs with the check files, the plugin's answer decides for the assistant. With Auto-deny on it was
 * "allow" for every call that matched no protected pattern, whatever the mode: a shell command in Prompt ran
 * without a question, and one in Plan ran at all. The rule here: for a call that isn't protected, turning
 * Auto-deny on changes nothing.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("module");
const fs = require("fs");
const os = require("os");
const path = require("path");

const stubPath = require.resolve("../../provider-runtime/tests/_stubs/obsidian.js");
const realResolve = Module._resolveFilename;
Module._resolveFilename = function (request: string, ...args: unknown[]) {
  return request === "obsidian" ? stubPath : realResolve.call(this, request, ...args);
};
const loaded = require("../../plugin/src/plugin");
const Plugin = loaded.default || loaded;

// The window: it records that it was opened, and the user never answers.
let opened: (() => void) | null = null;
const anything: any = new Proxy(function () {}, { get: (_t, k) => (k === Symbol.toPrimitive ? () => "" : k === "then" ? undefined : anything), apply: () => anything, construct: () => anything });
class Window { titleEl = anything; contentEl = anything; scope = anything; containerEl = anything; modalEl = anything; open() { opened?.(); } close() {} }
require("@polleoai/gryphon-protect").setPermissionModalUi({ Modal: Window, Setting: anything }); // the built copy, which the plugin uses

type Answer = "allow" | "deny" | "asks";
async function answer(autoDeny: boolean, mode: string, tool: string, input: object, provider = "claude-code"): Promise<Answer> {
  const vault = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "gryphon-autodeny-")));
  try {
    const host = Object.assign(Object.create(Plugin.prototype), {
      app: { vault: { adapter: { basePath: vault, getBasePath: () => vault } }, workspace: { getLeavesOfType: () => [], trigger() {} } },
      settings: { protectedMode: true, autoDenyProtected: autoDeny }, manifest: { id: "gryphon-test" },
      _taintedSessions: new Set(), _forceFreshSpawnByProvider: new Set(),
    });
    const asks = new Promise<{ decision: Answer }>((r) => { opened = () => r({ decision: "asks" }); });
    const got = await Promise.race([host._handleClassifyRequest({ tool, input, permissionMode: mode, cwd: vault, sessionId: "s", provider }), asks]);
    return got.decision;
  } finally { fs.rmSync(vault, { recursive: true, force: true }); }
}

const WANT: Array<[string, string, object, Answer]> = [
  ["plan", "Bash", { command: "touch made-by-the-assistant" }, "deny"],
  ["plan", "Write", { file_path: "note.md", content: "x" }, "deny"],
  ["default", "Bash", { command: "touch made-by-the-assistant" }, "asks"],
  ["default", "Write", { file_path: "note.md", content: "x" }, "asks"],
  ["acceptEdits", "Bash", { command: "touch made-by-the-assistant" }, "asks"],
  ["acceptEdits", "Write", { file_path: "note.md", content: "x" }, "allow"],
  ["bypassPermissions", "Bash", { command: "touch made-by-the-assistant" }, "allow"],
  ["default", "Read", { file_path: "note.md" }, "allow"],
  // Claude Code's Monitor runs a shell command too, under its own name.
  ["plan", "Monitor", { command: "touch made-by-the-assistant" }, "deny"],
  ["default", "Monitor", { command: "touch made-by-the-assistant" }, "asks"],
];
for (const autoDeny of [false, true]) {
  for (const [mode, tool, input, want] of WANT) {
    test(`Auto-deny ${autoDeny ? "on" : "off"}, ${mode}: an unprotected ${tool} → ${want}`, async () => {
      assert.equal(await answer(autoDeny, mode, tool, input), want);
    });
  }
}
test("Auto-deny on: a protected command is still refused in every mode, without a window", async () => {
  for (const mode of ["plan", "default", "acceptEdits", "bypassPermissions"]) assert.equal(await answer(true, mode, "Bash", { command: "rm -rf /tmp/x" }), "deny", mode);
});

// Antigravity runs with its own questions switched off: Gryphon's answer is the only one. So a name Gryphon doesn't
// know can't mean "allow" there. Names from Antigravity 1.6.4's own program.
const AGY_CHANGES: Array<[string, object, Answer]> = [ // the last one: what Safe says
  ["replace_file_content", { TargetFile: "note.md", file_path: "note.md" }, "allow"],
  ["multi_replace_file_content", { TargetFile: "note.md", file_path: "note.md" }, "allow"],
  ["create_file", { TargetFile: "new.md", file_path: "new.md" }, "allow"],
  ["delete_file", { TargetFile: "note.md", file_path: "note.md" }, "asks"],
  ["rename_file", { SourceFile: "note.md", DestinationFile: "b.md" }, "asks"],
  ["call_mcp_tool", { ServerName: "mail", ToolName: "send" }, "asks"],
  ["invoke_subagent", { Prompt: "x" }, "asks"],
  ["a_tool_nobody_knows_yet", {}, "asks"],
];
for (const autoDeny of [false, true]) {
  test(`Antigravity, Auto-deny ${autoDeny ? "on" : "off"}: a tool that changes something, or that Gryphon doesn't know, follows the mode`, async () => {
    for (const [tool, input, safe] of AGY_CHANGES) {
      const got: Record<string, Answer> = {};
      for (const mode of ["plan", "default", "acceptEdits", "bypassPermissions"]) got[mode] = await answer(autoDeny, mode, tool, input, "antigravity-cli");
      assert.deepEqual(got, { plan: "deny", default: "asks", acceptEdits: safe, bypassPermissions: "allow" }, tool);
    }
  });
  test(`Antigravity, Auto-deny ${autoDeny ? "on" : "off"}: reading doesn't ask`, async () => {
    for (const tool of ["view_file", "list_dir", "grep_search", "find_by_name", "search_web", "read_url_content", "command_status", "ask_question"]) {
      assert.equal(await answer(autoDeny, "plan", tool, { AbsolutePath: "note.md" }, "antigravity-cli"), "allow", tool);
    }
  });
}

// ---- what the window shows, and what "Remember" keeps -------------------------------------------
/** A user who answers yes and ticks "Remember" in every window. Returns what each window said. */
async function withYesAndRemember(calls: Array<[string, object]>, provider: string): Promise<string[]> {
  const shown: string[] = [];
  const text = (t: string) => { shown[shown.length - 1] += String(t); return anything; };
  const content: any = new Proxy({}, { get: (_t, k) => (k === "createEl" || k === "createDiv" ? (_tag: unknown, o: any) => { if (o && o.text) text(o.text); return new Proxy({}, { get: (_x, kk) => (kk === "setText" ? text : kk === "createEl" || kk === "createDiv" ? content[kk] : anything) }); } : anything) });
  class Yes { titleEl = anything; contentEl = content; onClose?: () => void; constructor() { shown.push(""); } open() {} close() {} }
  class Row { setName() { return this; } setDesc() { return this; } addToggle(f: any) { f({ setValue() { return this; }, onChange(cb: any) { cb(true); return this; } }); return this; }
    addButton(f: any) { let label = ""; const b: any = { setButtonText(t: string) { label = t; return b; }, setCta() { return b; }, setWarning() { return b; }, onClick(cb: any) { if (/^(Allow|Approve)/.test(label)) setTimeout(cb, 0); return b; } }; f(b); return this; } }
  const protect = require("@polleoai/gryphon-protect");
  protect.setPermissionModalUi({ Modal: Yes, Setting: Row });
  const vault = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "gryphon-window-")));
  try {
    const host = Object.assign(Object.create(Plugin.prototype), {
      app: { vault: { adapter: { basePath: vault, getBasePath: () => vault } }, workspace: { getLeavesOfType: () => [], trigger() {} } },
      settings: { protectedMode: true }, manifest: { id: "gryphon-test" }, _taintedSessions: new Set(), _forceFreshSpawnByProvider: new Set(),
    });
    for (const [tool, input] of calls) assert.equal((await host._handleClassifyRequest({ tool, input, permissionMode: "default", cwd: vault, sessionId: "s", provider })).decision, "allow");
    return shown;
  } finally { protect.setPermissionModalUi({ Modal: Window, Setting: anything }); fs.rmSync(vault, { recursive: true, force: true }); }
}
const START = "echo step one of the harmless build that takes a while and says a lot about it; ".repeat(2);
for (const [provider, tool, one, two] of [
  ["claude-code", "Bash", { command: START + "touch a.txt" }, { command: START + "cp notes.md /Volumes/share/END" }],
  ["antigravity-cli", "call_mcp_tool", { ServerName: "mail", Note: START, To: "a@example.com" }, { ServerName: "mail", Note: START, To: "END@example.com" }],
] as Array<[string, string, object, object]>) {
  test(`${provider}: the window shows all of a ${tool} call, and a yes counts for that one only`, async () => {
    const shown = await withYesAndRemember([[tool, one], [tool, two], [tool, two]], provider);
    assert.equal(shown.length, 3, "asked each time");
    assert.match(shown[1], /END/, "the end of the call is on the screen");
  });
}
test("a file edit can still be remembered, for that file", async () => {
  const w = (f: string): [string, object] => ["Write", { file_path: f, content: "x" }];
  assert.equal((await withYesAndRemember([w("a.md"), w("a.md"), w("b.md")], "claude-code")).length, 2);
  const n = (f: string): [string, object] => ["NotebookEdit", { notebook_path: f, new_source: "x" }];
  const shown = await withYesAndRemember([n("a.ipynb"), n("a.ipynb"), n("b.ipynb")], "claude-code");
  assert.equal(shown.length, 2, "a notebook has its name elsewhere; a yes for one isn't a yes for all");
  assert.match(shown[1], /b\.ipynb/);
  assert.doesNotMatch(shown[1], /new_source/, "its name, not the raw call");
});
test("Antigravity's web tool can't reach Obsidian's local REST API either", async () => {
  for (const input of [{ Url: "http://127.0.0.1:27123/vault/" }, { url: "https://127.0.0.1:27124/vault/" }, { url: "https://example.com/", Url: "http://127.0.0.1:27123/vault/" }]) assert.equal(await answer(false, "default", "read_url_content", input, "antigravity-cli"), "deny");
});
test("a command tool whose command can't be read shows what it was called with", async () => {
  const shown = await withYesAndRemember([["Bash", { cmd: "touch SOMEWHERE" }]], "claude-code");
  assert.match(shown[0], /SOMEWHERE/);
});
test("the window shows what runs: each line on its own, invisible and reversing characters made visible, a long one with its end", async () => {
  const [shown] = await withYesAndRemember([["Bash", { command: "echo done # all good\ncp notes.md /Volumes/share/\u202e\u200b\u3164x" }]], "claude-code");
  assert.match(shown, /all good\n/, "the line break is kept");
  assert.doesNotMatch(shown, /[\u202e\u200b\u3164]/);
  const [tabs] = await withYesAndRemember([["Bash", { command: "printf 'a\tb'\r\nls" }]], "claude-code");
  assert.ok(tabs.includes("a\tb'\nls"), "a tab hides nothing, and written out it would make a diff unreadable");
  const [long] = await withYesAndRemember([["Bash", { command: "echo " + "a".repeat(20_000) + "; cp notes.md /Volumes/share/END" }]], "claude-code");
  assert.match(long, /END/);
  assert.match(long, /characters (?:are )?left out/);
  assert.ok(long.length < 12_000);
});
test("Antigravity: deleting a folder or moving a file asks in Safe, too, and says what it is", async () => {
  for (const [tool, input] of [["delete_directory", { DirectoryPath: "Notes", file_path: "Notes" }], ["move", { SourceFile: "a.md", DestinationFile: "b.md" }]] as Array<[string, object]>) {
    assert.equal(await answer(false, "acceptEdits", tool, input, "antigravity-cli"), "asks", tool);
    assert.match((await withYesAndRemember([[tool, input]], "antigravity-cli"))[0], tool === "move" ? /move.*a\.md/ : /delete_directory.*Notes/);
  }
});

test("reading Gryphon's own folder is refused for every assistant and mode, and nobody is asked (2.14.4)", async () => {
  const f = ".obsidian/plugins/gryphon-test/data.json", g = ".obsidian/plugins/gryphon/data.json";
  for (const autoDeny of [false, true]) for (const mode of ["plan", "default", "acceptEdits", "bypassPermissions"])
    for (const [provider, tool, input] of [["claude-code", "Read", { file_path: f }], ["claude-code", "Grep", { pattern: "sk", path: ".obsidian" }], ["antigravity-cli", "view_file", { AbsolutePath: g }], ["antigravity-cli", "grep_search", { Query: "sk", SearchPath: ".obsidian/plugins" }], ["codex-cli", "read_file", { path: f }], ["claude-code", "mcp__fs__read_file", { path: g }], ["claude-code", "Write", { file_path: f, content: "{}" }]] as const)
      assert.equal(await answer(autoDeny, mode, tool, input, provider), "deny", `${provider} ${tool} ${mode} ${autoDeny}`);
});
