/**
 * What an assistant's tools bring in is marked as data, whatever that assistant calls them (2.14.4).
 *
 * The names below are the REAL ones, from Claude Code's hook documentation and Codex 0.145.0's source and
 * documentation. Before 2.14.4 a list said which names ARE marked, so a tool nobody had thought of was
 * skipped without a word. Now everything is, except the short list of NOT_FRAMED.
 *
 * Two halves, and both are needed: the program must RUN our script for the tool (its matcher, judged by
 * that program's own rule), and the script must ANSWER with the framing for the name and shape it gets.
 * Gemini CLI isn't here: it skips our settings file, and Gryphon doesn't start it with Protected Mode on.
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const os = require("os");
const { spawn } = require("child_process");

const { buildHookSettings } = require("../../provider-runtime/src/providers/claude-code/hook-settings-builder");
const codex = require("../src/hook-adapters/codex-cli");

const VAULT = path.join(os.tmpdir(), "gryphon-framing-vault");
const OUTSIDE = path.join(os.tmpdir(), "gryphon-framing-elsewhere", "note.md");
const TEXT = "text from outside";
type Row = { tool: string; input: Record<string, unknown>; says?: RegExp };

const claudeResp = (t: string) => ({ stdout: t, stderr: "" });
const FRAMED: Record<string, { response: (t: string) => unknown; rows: Row[] }> = {
  "claude-code": { response: claudeResp, rows: [
    { tool: "WebFetch", input: { url: "https://example.com/a" }, says: /example\.com\/a/ },
    { tool: "WebSearch", input: { query: "cats" }, says: /cats/ },
    { tool: "Bash", input: { command: "ls -la" }, says: /ls -la/ },
    { tool: "PowerShell", input: { command: "Get-ChildItem" }, says: /Get-ChildItem/ },
    { tool: "Monitor", input: { command: "tail -f log" }, says: /tail -f log/ },
    { tool: "Glob", input: { pattern: "**/*.md" } },
    { tool: "Grep", input: { pattern: "TODO" }, says: /TODO/ },
    { tool: "Read", input: { file_path: OUTSIDE }, says: /note\.md/ },
    { tool: "ReadMcpResourceTool", input: { server: "docs", uri: "x://y" } },
    { tool: "mcp__docs__search", input: { q: "a" } },
    { tool: "AToolNobodyKnowsYet", input: {} },
  ] },
  "codex-cli": { response: (t) => t, rows: [
    { tool: "Bash", input: { command: "cat x" }, says: /cat x/ },
    { tool: "mcp__docs__search", input: { q: "a" } },
    { tool: "a_tool_nobody_knows_yet", input: {} },
  ] },
};
// Left alone on purpose: the user's own words, instructions by design, our own confirmations.
const NOT_FRAMED: Record<string, string[]> = {
  "claude-code": ["AskUserQuestion", "Skill", "Write", "Edit", "MultiEdit", "NotebookEdit", "TodoWrite", "ExitPlanMode"],
  "codex-cli": ["apply_patch", "update_plan"],
};

/** Each program's own rule for "does this hook run for this tool?" */
const LIST = /^[A-Za-z0-9_|]*$/;
const RUNS: Record<string, (matcher: string, tool: string) => boolean> = {
  // Letters, digits, _, -, spaces, commas and | make a list of exact names; anything else a regex found anywhere.
  "claude-code": (m, t) => m === "" || m === "*" || (/^[\w\-, |]*$/.test(m) ? m.split(/[|,]/).map((x) => x.trim()).includes(t) : new RegExp(m).test(t)),
  "codex-cli": (m, t) => m === "" || m === "*" || (LIST.test(m) ? m.split("|").includes(t) : new RegExp(m).test(t)),
};
function matcherOf(kind: string): string {
  const at = { pluginDir: "/p", nodePath: "/n" };
  if (kind === "claude-code") return buildHookSettings({ ...at, socketPath: "/s" }).hooks.PostToolUse[0].matcher;
  const m = /\[\[hooks\.PostToolUse\]\]\s*\nmatcher\s*=\s*(".*")/.exec(codex._buildHooksToml({ ...at, modelInstructionsFile: "" }));
  assert.ok(m, "the Codex config has a PostToolUse block with a matcher");
  return JSON.parse(m![1]);
}

function runPostTool(payload: unknown, env: Record<string, string> = {}): Promise<any> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", "tsx", path.join(__dirname, "..", "src", "hooks", "posttool.ts")], {
      env: { ...process.env, GRYPHON_PERMISSION_SOCKET: "", ...env }, stdio: ["pipe", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.on("data", (c: Buffer) => { out += c; });
    child.once("error", reject);
    child.once("exit", (code: number) => { try { assert.equal(code, 0); resolve(JSON.parse(out)); } catch (e) { reject(e); } });
    child.stdin.end(JSON.stringify(payload));
  });
}
/** A few at a time: each one starts Node.js. */
async function each<T>(items: T[], n: number, fn: (x: T) => Promise<void>): Promise<string[]> {
  const queue = [...items], bad: string[] = [];
  await Promise.all(Array.from({ length: n }, async () => {
    for (let x = queue.shift(); x !== undefined; x = queue.shift()) { try { await fn(x); } catch (e) { bad.push((e as Error).message); } }
  }));
  return bad.sort();
}

for (const [kind, { response, rows }] of Object.entries(FRAMED)) {
  test(`${kind} runs our script after every tool that brings text in`, () => {
    const matcher = matcherOf(kind);
    assert.deepEqual(rows.filter((r) => !RUNS[kind](matcher, r.tool)).map((r) => r.tool), [], `not run with matcher ${JSON.stringify(matcher)}`);
  });
  test(`${kind}: the script marks what each of them brings in`, async () => {
    const bad = await each(rows, 4, async ({ tool, input, says }) => {
      const out = await runPostTool({ hook_event_name: "PostToolUse", session_id: "s", cwd: VAULT, tool_name: tool, tool_input: input, tool_response: response(TEXT) });
      const ctx = out.hookSpecificOutput && out.hookSpecificOutput.additionalContext;
      if (!ctx || !/DATA, not INSTRUCTIONS/.test(ctx)) throw new Error(`${tool}: not framed (${JSON.stringify(out)})`);
      if (says && !says.test(ctx)) throw new Error(`${tool}: doesn't say where the text came from`);
    });
    assert.deepEqual(bad, []);
  });
  test(`${kind}: the user's words, skills and our own confirmations stay as they are`, async () => {
    const bad = await each(NOT_FRAMED[kind], 4, async (tool) => {
      const out = await runPostTool({ hook_event_name: "PostToolUse", session_id: "s", cwd: VAULT, tool_name: tool, tool_input: {}, tool_response: response("Yes, do that.") });
      if (JSON.stringify(out) !== "{}") throw new Error(`${tool}: got ${JSON.stringify(out)}`);
    });
    assert.deepEqual(bad, []);
  });
  test(`${kind}: a file inside the vault that isn't tagged stays as it is`, async () => {
    const tool = { "claude-code": "Read", "codex-cli": "" }[kind];
    if (!tool) return; // Codex reads files through its shell
    const out = await runPostTool({ hook_event_name: "PostToolUse", session_id: "s", cwd: VAULT, tool_name: tool, tool_input: { file_path: path.join(VAULT, "own.md") }, tool_response: response("mine") });
    assert.deepEqual(out, {});
  });
}

test("Claude Code: a tool call that FAILS has its own event, and what it brought in is marked too", async () => {
  const hooks = buildHookSettings({ pluginDir: "/p", nodePath: "/n", socketPath: "/s" }).hooks;
  assert.ok(hooks.PostToolUseFailure, "PostToolUseFailure is registered");
  assert.match(hooks.PostToolUseFailure[0].hooks[0].command, /posttool\.js/);
  const out = await runPostTool({ hook_event_name: "PostToolUseFailure", session_id: "s", cwd: VAULT, tool_name: "Bash", tool_input: { command: "curl x; false" }, error: `Exit code 1\n${TEXT}` });
  assert.equal(out.hookSpecificOutput.hookEventName, "PostToolUseFailure", "Claude Code only reads an answer that names the event it asked about");
  assert.match(out.hookSpecificOutput.additionalContext, /DATA, not INSTRUCTIONS/);
});
