/**
 * #48 (2.14.0 QA): the dispatch refusal matches tool names exactly. Near
 * misses of a real tool's name (case, whitespace, an MCP-style prefix, a
 * zero-width character) are refused, never mapped onto the real tool. A
 * structured turn's coercion tool named like a real tool is the answer
 * channel only: the real tool never runs.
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

// ---------- Anthropic: near-miss names ----------

for (const name of ["read", "READ", " Read", "Read ", "mcp__gryphon__Read", "Read\u200b", "Read\n"]) {
  test(`#48 Anthropic: ${JSON.stringify(name)} is refused, Read never runs`, async () => {
    const vault = vaultWithMarker();
    const client = new AnthropicMock();
    client.queue.push({ content: [{ type: "tool_use", id: "t1", name, input: { file_path: "note.md" } }], usage: USAGE, stop_reason: "tool_use" });
    client.queue.push({ content: [{ type: "tool_use", id: "t2", name: "Answer", input: { a: "x" } }], usage: USAGE, stop_reason: "tool_use" });
    const tools = [];
    await runToolLoop({
      client, model: "claude-sonnet-5-5", history: [{ role: "user", content: "q" }],
      ctx: { vaultRoot: vault, permissionMode: "bypassPermissions", coercionTool: COERCION },
      callbacks: { onTool: (n) => tools.push(n) },
    });
    assert.deepEqual(tools, []);
    const tr = client.requests[1].messages.at(-1).content.find((b) => b.type === "tool_result" && b.tool_use_id === "t1");
    assert.ok(tr && tr.is_error === true, "refused with an error result");
    assert.ok(!textOf(tr.content).includes(MARKER), "Read must not have run");
  });
}

test("#48 Anthropic: a coercion tool named like a real tool returns the answer; the real tool never runs", async () => {
  const vault = vaultWithMarker();
  const client = new AnthropicMock();
  client.queue.push({ content: [{ type: "tool_use", id: "t1", name: "Read", input: { file_path: "note.md" } }], usage: USAGE, stop_reason: "tool_use" });
  const tools = [];
  const out = await runToolLoop({
    client, model: "claude-sonnet-5-5", history: [{ role: "user", content: "q" }],
    ctx: { vaultRoot: vault, permissionMode: "bypassPermissions", coercionTool: { ...COERCION, name: "Read" } },
    callbacks: { onTool: (n) => tools.push(n) },
  });
  assert.deepEqual(tools, [], "the real Read never runs");
  assert.equal(client.requests.length, 1, "no second request: the answer ends the turn");
  assert.deepEqual(out.finalMessage.content[0].input, { file_path: "note.md" });
});

// ---------- OpenAI / Google: names outside the offered set ----------

test("#48 OpenAI: a near-miss name is refused, the real tool never runs", async () => {
  const vault = vaultWithMarker();
  const client = new OpenAIMock();
  client.queueResponse({ chunks: [], completion: { id: "m", choices: [{ index: 0, message: { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "mcp__gryphon__Read", arguments: JSON.stringify({ file_path: "note.md" }) } }] }, finish_reason: "tool_calls" }], usage: { prompt_tokens: 1, completion_tokens: 1 } } });
  client.queueResponse({ chunks: ["done"], completion: { id: "m", choices: [{ index: 0, message: { role: "assistant", content: "done" }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } } });
  const history = [{ role: "user", content: "q" }];
  const tools = [];
  await runOpenAIToolLoop({ client, model: "gpt-6.1-sol", systemPrompt: "s", history, ctx: { vaultRoot: vault, permissionMode: "bypassPermissions" }, callbacks: { onTool: (n) => tools.push(n) } });
  assert.deepEqual(tools, []);
  const msg = history.find((m) => m.role === "tool");
  assert.match(msg.content, /not available/i);
  assert.ok(!msg.content.includes(MARKER), "Read must not have run");
});

test("#48 Google: a near-miss name is refused, the real tool never runs", async () => {
  const vault = vaultWithMarker();
  const client = new GeminiMock();
  client.queueResponse({ chunks: [{ candidates: [{ content: { role: "model", parts: [{ functionCall: { name: "read", args: { file_path: "note.md" }, id: "g1" } }] }, finishReason: "STOP" }] }] });
  client.queueResponse({ chunks: [textChunk("done", "STOP")] });
  const history = [{ role: "user", parts: [{ text: "q" }] }];
  const tools = [];
  await runGeminiToolLoop({ client, model: "gemini-3.8-flash", systemPrompt: "s", history, ctx: { vaultRoot: vault, permissionMode: "bypassPermissions" }, callbacks: { onTool: (n) => tools.push(n) } });
  assert.deepEqual(tools, []);
  const turn = history.find((c) => c.role === "user" && c.parts[0] && c.parts[0].functionResponse);
  const fr = turn.parts[0].functionResponse.response;
  assert.strictEqual(fr.success, false);
  assert.ok(!JSON.stringify(fr).includes(MARKER), "Read must not have run");
});

process.on("exit", () => { Module._resolveFilename = origResolve; });
