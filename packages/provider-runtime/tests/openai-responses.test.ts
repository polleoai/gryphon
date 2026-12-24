import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
const Module = require("module");
const _stub = require.resolve("./_stubs/obsidian.js");
const _orig = Module._resolveFilename;
Module._resolveFilename = function (request: string, ...rest: any[]) { return request === "obsidian" ? _stub : _orig.call(this, request, ...rest); };
const { OpenAIProvider, testApiKey } = require("../src/providers/openai-api/openai-api");

// OpenAI's own library against a server that does what OpenAI documents (read 2026-12-23):
// from GPT-5.4 on, Chat Completions refuses function tools unless reasoning is off, and
// GPT-6.1 Sol, Gryphon's default, can't switch it off. "Tool calling requires the Responses API."
type Step = { text?: string; call?: { name: string; args: unknown }; status?: string; error?: string; refusal?: string; other?: string; event?: string; raw?: any[]; cut?: boolean; first?: string; code?: string };
async function openai(steps: Step[], run: (seen: any[]) => Promise<void>) {
  const seen: any[] = [];
  const server = http.createServer((q, r) => {
    let b = ""; q.on("data", (d) => { b += d; }).on("end", () => {
      const body = JSON.parse(b || "{}"); seen.push({ url: q.url, body });
      if (q.url!.endsWith("/chat/completions") && body.tools) { r.writeHead(400, { "content-type": "application/json" }); r.end(JSON.stringify({ error: { message: "Tool calling requires the Responses API.", type: "invalid_request_error" } })); return; }
      if (q.url!.endsWith("/models")) { r.writeHead(200, { "content-type": "application/json" }); r.end(JSON.stringify({ object: "list", data: [] })); return; }
      if (!q.url!.endsWith("/responses")) { r.writeHead(404, { "content-type": "application/json" }); r.end("{}"); return; }
      const s = steps.shift() || { text: "ok" }; const n = seen.length; let seq = 0;
      r.writeHead(200, { "content-type": "text/event-stream" }); const ev = (o: any) => r.write(`event: ${o.type}\ndata: ${JSON.stringify({ sequence_number: seq++, ...o })}\n\n`);
      const base = { id: `resp_${n}`, object: "response", model: body.model, output: [], status: "in_progress", error: null, incomplete_details: null };
      if (s.first) { ev({ type: "error", code: "server_error", message: s.first, param: null }); r.end(); return; }
      ev({ type: "response.created", response: base }); const secret = (body.include || []).includes("reasoning.encrypted_content") ? { encrypted_content: `secret-${n}` } : {}; // only when asked for
      const output: any[] = [{ type: "reasoning", id: `rs_${n}`, summary: [], ...secret }];
      ev({ type: "response.output_item.added", output_index: 0, item: output[0] });
      if (s.raw) for (const o of s.raw) {
        const i = output.length; if (o.type !== "message") { const item = o.type === "reasoning" ? { ...o, id: `rs_${n}_${i}`, summary: [], ...secret } : { ...o, id: `fc_${n}_${i}`, call_id: `call_${n}_${i}`, arguments: JSON.stringify(o.args) }; ev({ type: "response.output_item.added", output_index: i, item }); output.push(item); continue; }
        const item = { type: "message", id: `msg_${n}_${i}`, role: "assistant", ...(o.phase ? { phase: o.phase } : {}), status: "completed", content: [{ type: "output_text", text: o.text, annotations: [] }] };
        ev({ type: "response.output_item.added", output_index: i, item: { ...item, content: [] } }); ev({ type: "response.content_part.added", output_index: i, content_index: 0, part: { type: "output_text", text: "", annotations: [] } });
        for (const d of o.text.match(/.{1,4}/gs)) ev({ type: "response.output_text.delta", output_index: i, content_index: 0, delta: d }); output.push(item);
      }
      if (s.text || s.refusal) {
        const part = s.refusal ? { type: "refusal", refusal: s.refusal } : { type: "output_text", text: s.text, annotations: [] }; const i = output.length;
        ev({ type: "response.output_item.added", output_index: i, item: { type: "message", id: `msg_${n}`, role: "assistant", status: "in_progress", content: [] } });
        ev({ type: "response.content_part.added", output_index: i, content_index: 0, part: s.refusal ? { ...part, refusal: "" } : { ...part, text: "" } });
        if (s.text) for (const d of s.text.match(/.{1,4}/gs)!) ev({ type: "response.output_text.delta", output_index: i, content_index: 0, delta: d });
        output.push({ type: "message", id: `msg_${n}`, role: "assistant", status: "completed", content: [part] });
      }
      if (s.call) { const item = { type: "function_call", id: `fc_${n}`, call_id: `call_${n}`, name: s.call.name, arguments: JSON.stringify(s.call.args), status: "completed" }; ev({ type: "response.output_item.added", output_index: output.length, item: { ...item, arguments: "" } }); output.push(item); }
      if (s.other) { const item = { type: s.other, id: `x_${n}`, call_id: `x_${n}`, status: "completed" }; ev({ type: "response.output_item.added", output_index: output.length, item }); output.push(item); }
      if (s.event) { ev({ type: "error", code: "server_error", message: s.event, param: null }); r.end(); return; }
      if (s.cut) { r.end(); return; } // the connection ends, politely, with nothing said about it
      const status = s.status || "completed";
      ev({ type: `response.${status}`, response: { ...base, status, output, error: s.error ? { code: s.code || "server_error", message: s.error } : null, incomplete_details: status === "incomplete" ? { reason: "max_output_tokens" } : null, usage: { input_tokens: 1000, input_tokens_details: { cached_tokens: 400 }, output_tokens: 50, output_tokens_details: { reasoning_tokens: 30 }, total_tokens: 1050 } } });
      r.end();
    });
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const before = process.env.OPENAI_BASE_URL; process.env.OPENAI_BASE_URL = `http://127.0.0.1:${(server.address() as any).port}/v1`;
  try { await run(seen); } finally { if (before === undefined) delete process.env.OPENAI_BASE_URL; else process.env.OPENAI_BASE_URL = before; server.closeAllConnections(); await new Promise((ok) => server.close(ok)); }
}
const vault = () => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "gryphon-oai-"))); fs.writeFileSync(path.join(d, "note.md"), "The word is PLUM.\n"); return d; };
const chat = (dir: string, opts: any = {}) => new OpenAIProvider("sk-stand-in", dir, { permissionMode: "plan", ...opts });

test("a chat with Gryphon's default OpenAI model can call its tools and finish", async () => {
  const dir = vault();
  await openai([{ text: "Looking.", call: { name: "Read", args: { file_path: "note.md" } } }, { text: "PLUM" }], async (seen) => {
    const p = chat(dir); const shown: string[] = [], tools: string[] = [];
    p.onMessage = (t: string, k: string) => { if (k === "tool") tools.push(t); if (k === "replace") shown.push(t); };
    const r = await p.send("Which word does note.md name?");
    assert.match(r.text, /PLUM$/); assert.deepEqual(tools, ["Read"]);
    assert.ok(shown.includes("Look"), "text appears while it is written"); assert.equal(shown.at(-1), "Looking.\n\nPLUM");
    assert.deepEqual(seen.map((s) => s.url), ["/v1/responses", "/v1/responses"]);
    const [first, second] = seen.map((s) => s.body);
    assert.equal(first.store, false, "OpenAI keeps responses for 30 days unless told not to; Chat Completions didn't");
    assert.equal(first.instructions, undefined); assert.equal(first.input[0].role, "developer"); assert.equal(first.input[1].content, "Which word does note.md name?");
    assert.ok(first.tools.length > 3 && first.tools.every((t: any) => t.type === "function" && t.name && t.parameters && t.strict === false), "tools as before, not strict");
    for (const k of ["temperature", "top_p", "messages", "stream_options"]) assert.equal(k in first, false, k);
    const kinds = second.input.map((i: any) => i.type || i.role);
    assert.deepEqual(kinds, ["developer", "user", "reasoning", "message", "function_call", "function_call_output"]);
    assert.equal(second.input[2].encrypted_content, "secret-1", "the model gets its own reasoning back");
    assert.equal(second.input[4].call_id, second.input[5].call_id); assert.match(second.input[5].output, /PLUM/);
    assert.ok(!second.input.some((i: any) => i.type !== "reasoning" && "id" in i), "nothing refers to what OpenAI didn't store");
    // $2.00 / $10.00, cached $0.10 per million: twice 600 fresh, 400 cached, 50 out.
    assert.ok(Math.abs(r.cost - 2 * (600 * 2 + 400 * 0.1 + 50 * 10) / 1e6) < 1e-12, String(r.cost)); assert.equal(r.contextTokens, 1000);
  });
});

test("the next message carries the earlier turns, tools included", async () => {
  const dir = vault();
  await openai([{ call: { name: "Read", args: { file_path: "note.md" } } }, { text: "PLUM" }, { text: "Four." }], async (seen) => {
    const p = chat(dir); await p.send("one"); await p.send("How many letters?");
    assert.deepEqual(seen[2].body.input.map((i: any) => i.type || i.role), ["developer", "user", "reasoning", "function_call", "function_call_output", "reasoning", "message", "user"]);
  });
});

test("structured answers use the newer interface's own field", async () => {
  await openai([{ text: '{"a":1}' }], async (seen) => {
    const schema = { type: "object", properties: { a: { type: "number" } }, required: ["a"], additionalProperties: false };
    const r = await chat(vault()).send("x", { structuredOutput: { name: "s", schema } });
    assert.deepEqual(r.json, { a: 1 }); assert.deepEqual(seen[0].body.text, { format: { type: "json_schema", name: "s", schema, strict: true } }); assert.equal("response_format" in seen[0].body, false);
  });
});

test("an answer that fails, is cut off or refused is never taken for a finished one", async () => {
  await openai([{ text: "half", status: "failed", error: "The server had an error" }], async () => { await assert.rejects(chat(vault()).send("x"), /The server had an error/); });
  await openai([{ text: "half", status: "incomplete" }], async (seen) => { const r = await chat(vault()).send("x"); assert.equal(r.text, "half"); assert.ok(r.cost > 0); assert.equal(seen.length, 1); });
  // A tool call that was cut off is not run.
  await openai([{ call: { name: "Read", args: { file_path: "note.md" } }, status: "incomplete" }], async (seen) => { const p = chat(vault()); const tools: string[] = []; p.onMessage = (t: string, k: string) => { if (k === "tool") tools.push(t); }; await p.send("x"); assert.deepEqual(tools, []); assert.equal(seen.length, 1); });
  await openai([{ text: "half", event: "The stream broke" }], async () => { const p = chat(vault()); let told = ""; p.onError = (t: string) => { told = t; }; await assert.rejects(p.send("x"), /The stream broke/); assert.match(told, /The stream broke/); });
  // Something Gryphon never offered is not run, and doesn't come back in the next request.
  await openai([{ text: "ok", other: "code_interpreter_call" }, { text: "fine" }], async (seen) => { const p = chat(vault()); assert.equal((await p.send("x")).text, "ok"); await p.send("y"); assert.ok(!JSON.stringify(seen[1].body.input).includes("code_interpreter")); });
  await openai([{ refusal: "I can't help with that." }], async () => { assert.equal((await chat(vault()).send("x")).text, "I can't help with that."); });
});

const kindsOf = (body: any) => body.input.map((i: any) => i.type || i.role);
const read = { type: "function_call", name: "Read", args: { file_path: "note.md" } };
test("an answer whose connection ends early is an error, not a short answer", async () => {
  await openai([{ text: "half a sen", cut: true }, { text: "whole" }], async (seen) => {
    const p = chat(vault()); await assert.rejects(p.send("x"), /ended before the answer was complete/); assert.equal((await p.send("y")).text, "whole"); assert.deepEqual(kindsOf(seen[1].body), ["developer", "user"], "it isn't part of the chat");
  });
});
test("after a cut-off answer the chat can go on: no reasoning or call is left with nothing behind it", async () => {
  await openai([{ raw: [{ type: "message", text: "Part one." }, { type: "reasoning" }, read], status: "incomplete" }, { status: "incomplete" }, { text: "ok" }], async (seen) => {
    const p = chat(vault()); assert.equal((await p.send("a")).text, "Part one."); await p.send("b"); assert.deepEqual(kindsOf(seen[1].body), ["developer", "user", "reasoning", "message", "user"]);
    await p.send("c"); assert.deepEqual(kindsOf(seen[2].body), ["developer", "user", "reasoning", "message", "user", "user"], "an answer of reasoning alone isn't sent back");
  });
});
test("two messages in one answer stay two, keep their phase, and a structured answer is the final one", async () => {
  const two = [{ type: "message", phase: "commentary", text: "I'll check that." }, { type: "message", phase: "final_answer", text: '{"a":1}' }];
  await openai([{ raw: two }, { raw: two }, { text: "ok" }], async (seen) => {
    const schema = { type: "object", properties: { a: { type: "number" } }, required: ["a"], additionalProperties: false };
    assert.deepEqual((await chat(vault()).send("x", { structuredOutput: { name: "s", schema } })).json, { a: 1 });
    const p = chat(vault()), shown: string[] = []; p.onMessage = (t: string, k: string) => { if (k === "replace") shown.push(t); }; const want = 'I\'ll check that.\n\n{"a":1}';
    assert.equal((await p.send("x")).text, want); assert.equal(shown.at(-1), want); assert.ok(shown.every((t, i) => i === 0 || t.length >= shown[i - 1].length), "text never disappears while it is written");
    await p.send("y"); assert.deepEqual(seen[2].body.input.filter((i: any) => i.type === "message").map((i: any) => i.phase), ["commentary", "final_answer"]);
    assert.ok(!JSON.stringify(p.history).includes("secret-"), "reasoning isn't in anything that copies or saves the chat");
  });
});
test("an error says what OpenAI said, wherever in the stream it comes, and a limit is known as one", async () => {
  const { classifyProviderFailure } = require("../src/failover");
  await openai([{ first: "Overloaded, try later" }], async () => { await assert.rejects(chat(vault()).send("x"), /OpenAI reported an error before it began to answer/); });
  await openai([{ status: "failed", error: "Too much today.", code: "rate_limit_exceeded" }], async () => { await assert.rejects(chat(vault()).send("x"), (e: any) => { assert.match(e.message, /Too much today/); assert.equal(e.status, 429); assert.equal(e.code, "rate_limit_exceeded"); assert.equal(classifyProviderFailure(e).reason, classifyProviderFailure({ status: 429, message: "Rate limit" }).reason); return true; }); });
});
test("a chat restored without the model's own items still pairs calls and results", async () => {
  await openai([{ text: "ok" }], async (seen) => {
    const p = chat(vault(), { initialHistory: [{ role: "user", content: "a" }, { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "Read", arguments: "{}" } }] }, { role: "tool", tool_call_id: "c1", content: "x" }, { role: "assistant", content: "done" }] }); if (!p.history.length) p.history.push(...p.options.initialHistory);
    await p.send("b"); assert.deepEqual(kindsOf(seen[0].body), ["developer", "user", "function_call", "function_call_output", "assistant", "user"]); assert.equal(seen[0].body.input[2].call_id, "c1");
  });
});
test("models that don't reason aren't asked for reasoning; pictures an app hands over get through", async () => {
  await openai([{ text: "ok" }, { text: "ok" }], async (seen) => {
    await chat(vault(), { model: "gpt-4.1-mini" }).send("x"); assert.equal("include" in seen[0].body, false);
    const p = chat(vault()); p.history.push({ role: "user", content: [{ type: "text", text: "what is this" }, { type: "image_url", image_url: { url: "data:image/png;base64,AA" } }] }, { role: "assistant", content: "a dot" }); await p.send("sure?");
    assert.deepEqual(seen[1].body.input[1].content, [{ type: "input_text", text: "what is this" }, { type: "input_image", image_url: "data:image/png;base64,AA", detail: "auto" }]);
  });
});
test("Stop during a tool, or before the first request, sends nothing more", async () => {
  await openai([{ call: { name: "Read", args: { file_path: "note.md" } } }, { text: "never" }], async (seen) => { const p = chat(vault()); p.onMessage = (_t: string, k: string) => { if (k === "tool") p.abort(); }; await assert.rejects(p.send("x")); assert.equal(seen.length, 1); });
  await openai([{ text: "never" }], async (seen) => { const p = chat(vault()); const s = p.send("x"); p.abort(); await assert.rejects(s); assert.equal(seen.length, 0); });
});
test("Test key: limited rights are not a bad key", async () => {
  const server = http.createServer((_q, r) => { r.writeHead(403, { "content-type": "application/json" }); r.end('{"error":{"message":"no"}}'); }); await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok)); const b = process.env.OPENAI_BASE_URL; process.env.OPENAI_BASE_URL = `http://127.0.0.1:${(server.address() as any).port}/v1`;
  try { const r = await testApiKey("sk-x"); assert.equal(r.ok, true); assert.match(r.message, /limited/); } finally { if (b === undefined) delete process.env.OPENAI_BASE_URL; else process.env.OPENAI_BASE_URL = b; server.closeAllConnections(); server.close(); }
});
test("Stop ends the request", async () => {
  await openai([{ text: "a long answer that is stopped" }], async () => {
    const p = chat(vault()); p.onMessage = (_t: string, k: string) => { if (k === "replace") p.abort(); };
    await assert.rejects(p.send("x"));
  });
});

test("Test key asks for no model, so a retired model can't make a good key look bad", async () => {
  await openai([], async (seen) => { const r = await testApiKey("sk-stand-in"); assert.equal(r.ok, true, r.message); assert.deepEqual(seen.map((s) => s.url), ["/v1/models"]); });
});
