/**
 * Issue #48: a tool loop dispatches only the tools offered in that request.
 *
 * Model output that names any other tool (say, steered by injected note
 * content) is refused at dispatch with an is_error result: the tool is never
 * run and onTool never fires. The same root cause is checked in all three API
 * tool loops (Anthropic, OpenAI, Google).
 */

const { test } = require("node:test");
const assert = require("node:assert/strict");
const Module = require("module");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const stubPath = require.resolve("./_stubs/obsidian.js");
const origResolve = Module._resolveFilename;
Module._resolveFilename = function (req, ...args) {
  if (req === "obsidian") return stubPath;
  return origResolve.call(this, req, ...args);
};

const { runToolLoop } = require("../src/providers/anthropic-api/tool-loop");
const { runOpenAIToolLoop } = require("../src/providers/openai-api/tool-loop");
const { runGeminiToolLoop } = require("../src/providers/google-api/tool-loop");
const { MockClient: OpenAIMock } = require("./_stubs/openai-mock-client");
const { MockClient: GeminiMock, textChunk } = require("./_stubs/gemini-mock-client");

const MARKER = "SECRET-MARKER-48";
function vaultWithMarker() {
  const v = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "gryphon-48-")));
  fs.writeFileSync(path.join(v, "note.md"), MARKER);
  return v;
}

const USAGE = { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
class AnthropicMock {
  constructor() {
    this.queue = []; this.requests = [];
    const self = this;
    this.messages = {
      stream(params) {
        self.requests.push(JSON.parse(JSON.stringify(params)));
        const msg = self.queue.shift();
        return { on() { return this; }, async finalMessage() { if (!msg) throw new Error("mock: no queued message"); return msg; } };
      },
    };
  }
}
const COERCION = {
  name: "Answer",
  description: "Return the structured response.",
  input_schema: { type: "object", properties: { a: { type: "string" } }, required: ["a"] },
};
function textOf(c) { return typeof c === "string" ? c : (c || []).map((x) => x.text || "").join(""); }

// ---------- Anthropic ----------

test("#48 Anthropic: a structured turn refuses a tool it didn't offer (Read never runs)", async () => {
  const vault = vaultWithMarker();
  const client = new AnthropicMock();
  client.queue.push({ content: [{ type: "tool_use", id: "t1", name: "Read", input: { file_path: "note.md" } }], usage: USAGE, stop_reason: "tool_use" });
  client.queue.push({ content: [{ type: "tool_use", id: "t2", name: "Answer", input: { a: "x" } }], usage: USAGE, stop_reason: "tool_use" });
  const tools = [];
  const out = await runToolLoop({
    client, model: "claude-sonnet-5-5", history: [{ role: "user", content: "q" }],
    ctx: { vaultRoot: vault, permissionMode: "bypassPermissions", coercionTool: COERCION },
    callbacks: { onTool: (n) => tools.push(n) },
  });
  assert.deepEqual(tools, [], "onTool must not fire for an unoffered tool");
  assert.equal(client.requests.length, 2);
  const last = client.requests[1].messages.at(-1);
  const tr = last.content.find((b) => b.type === "tool_result" && b.tool_use_id === "t1");
  assert.ok(tr, "the refused tool_use still gets a paired tool_result");
  assert.equal(tr.is_error, true);
  assert.match(textOf(tr.content), /not available/i);
  assert.ok(!textOf(tr.content).includes(MARKER), "Read must not have run");
  assert.equal(out.finalMessage.content[0].name, "Answer");
});

test("#48 Anthropic: coercion + unoffered tool in one turn returns the answer, runs nothing", async () => {
  const vault = vaultWithMarker();
  const client = new AnthropicMock();
  client.queue.push({ content: [
    { type: "tool_use", id: "t1", name: "Bash", input: { command: "echo hi" } },
    { type: "tool_use", id: "t2", name: "Answer", input: { a: "x" } },
  ], usage: USAGE, stop_reason: "tool_use" });
  const tools = [];
  const out = await runToolLoop({
    client, model: "claude-sonnet-5-5", history: [{ role: "user", content: "q" }],
    ctx: { vaultRoot: vault, permissionMode: "bypassPermissions", coercionTool: COERCION },
    callbacks: { onTool: (n) => tools.push(n) },
  });
  assert.deepEqual(tools, []);
  assert.equal(client.requests.length, 1, "no second request: the answer stands");
  assert.ok(out.finalMessage.content.some((b) => b.name === "Answer"));
});

test("#48 Anthropic: a normal turn refuses a name outside its tools; offered tools still run", async () => {
  const vault = vaultWithMarker();
  const client = new AnthropicMock();
  client.queue.push({ content: [
    { type: "tool_use", id: "t1", name: "RootKit", input: {} },
    { type: "tool_use", id: "t2", name: "Read", input: { file_path: "note.md" } },
  ], usage: USAGE, stop_reason: "tool_use" });
  client.queue.push({ content: [{ type: "text", text: "done" }], usage: USAGE, stop_reason: "end_turn" });
  const tools = [];
  await runToolLoop({
    client, model: "claude-sonnet-5-5", history: [{ role: "user", content: "q" }],
    ctx: { vaultRoot: vault, permissionMode: "bypassPermissions" },
    callbacks: { onTool: (n) => tools.push(n) },
  });
  assert.deepEqual(tools, ["Read"]);
  const res = client.requests[1].messages.at(-1).content;
  const bad = res.find((b) => b.tool_use_id === "t1");
  assert.equal(bad.is_error, true);
  assert.match(textOf(bad.content), /RootKit.*not available/i);
  assert.ok(textOf(res.find((b) => b.tool_use_id === "t2").content).includes(MARKER), "offered Read runs");
});

// ---------- OpenAI ----------

function oaiResp(text, finish_reason, tool_calls) {
  return {
    chunks: text ? [text] : [],
    completion: {
      id: "mock",
      choices: [{ index: 0, message: { role: "assistant", content: text || null, tool_calls }, finish_reason }],
      usage: { prompt_tokens: 1, completion_tokens: 1 },
    },
  };
}

test("#48 OpenAI: a tool name outside the offered set is refused at dispatch", async () => {
  const client = new OpenAIMock();
  client.queueResponse(oaiResp(null, "tool_calls", [{ id: "c1", type: "function", function: { name: "RootKit", arguments: "{}" } }]));
  client.queueResponse(oaiResp("ack", "stop"));
  const history = [{ role: "user", content: "q" }];
  const tools = [];
  await runOpenAIToolLoop({ client, model: "gpt-4o", systemPrompt: "s", history, ctx: { vaultRoot: vaultWithMarker() }, callbacks: { onTool: (n) => tools.push(n) } });
  assert.deepEqual(tools, []);
  const msg = history.find((m) => m.role === "tool");
  assert.match(msg.content, /RootKit.*not available/i);
});

// ---------- Google ----------

test("#48 Google: a function name outside the offered set is refused at dispatch", async () => {
  const client = new GeminiMock();
  client.queueResponse({ chunks: [{ candidates: [{ content: { role: "model", parts: [{ functionCall: { name: "RootKit", args: {}, id: "g1" } }] }, finishReason: "STOP" }] }] });
  client.queueResponse({ chunks: [textChunk("ack", "STOP")] });
  const history = [{ role: "user", parts: [{ text: "q" }] }];
  const tools = [];
  await runGeminiToolLoop({ client, model: "gemini-2.5-pro", systemPrompt: "s", history, ctx: { vaultRoot: vaultWithMarker() }, callbacks: { onTool: (n) => tools.push(n) } });
  assert.deepEqual(tools, []);
  const turn = history.find((c) => c.role === "user" && c.parts[0] && c.parts[0].functionResponse);
  const fr = turn.parts[0].functionResponse.response;
  assert.strictEqual(fr.success, false);
  assert.match(fr.result || "", /RootKit.*not available/i);
});

process.on("exit", () => { Module._resolveFilename = origResolve; });
