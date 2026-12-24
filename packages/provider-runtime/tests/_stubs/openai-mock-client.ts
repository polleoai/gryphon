/**
 * Mock OpenAI client for unit tests.
 *
 * Mimics the surface area Gryphon's OpenAIProvider + tool-loop exercise:
 *   client.responses.stream({...}) → MockStream
 * Scripts stay written as ChatCompletion objects; MockStream turns them into what the
 * Responses API sends. tests/openai-responses.test.ts runs OpenAI's real library instead.
 *
 * MockStream is a tiny EventEmitter-like object that supports the events
 * Gryphon listens on (`response.output_text.delta`, `response.completed`, `error`) and
 * the awaited methods (`finalResponse()`, `abort()`). Each test scripts the responses
 * via `client.queueResponse({ chunks, completion })`.
 *
 * Per-stream script:
 *   chunks: array of strings (text deltas — emitted as `content` events)
 *   completion: the ChatCompletion object the stream resolves with
 *               (caller-specified so tests can validate finish_reason,
 *               tool_calls, usage, etc.)
 *
 * The mock fires text events synchronously inside `finalResponse()`
 * BEFORE resolving, so the test sees the full event ordering before it
 * assertions runs.
 */

class MockStream {
  constructor(script) {
    this.script = script;
    this.listeners = {};
    this._aborted = false;
  }

  on(event, fn) {
    if (!this.listeners[event]) this.listeners[event] = [];
    this.listeners[event].push(fn);
    return this;
  }

  emit(event, ...args) {
    const fns = this.listeners[event] || [];
    for (const fn of fns) fn(...args);
  }

  abort() {
    this._aborted = true;
  }

  async finalResponse() {
    // Emit text deltas in order. The real OpenAI stream emits (delta, snapshot);
    // we cumulate snapshots deterministically for tests.
    let snapshot = "";
    for (const delta of this.script.chunks || []) {
      if (this._aborted) {
        const err = new Error("Stream aborted");
        err.name = "APIUserAbortError";
        throw err;
      }
      snapshot += delta;
      this.emit("response.output_text.delta", { output_index: 0, content_index: 0, delta, snapshot });
    }

    if (this.script.error) {
      this.emit("error", this.script.error);
      throw this.script.error;
    }

    const response = asResponse(this.script.completion);
    this.emit(`response.${response.status}`, { response });
    return response;
  }
}

/** A ChatCompletion script as the Responses API would send it. */
function asResponse(c) {
  const choice = (c && c.choices && c.choices[0]) || {}, m = choice.message || {}, u = c && c.usage, output = [];
  if (m.content) output.push({ type: "message", id: "msg_mock", role: "assistant", content: [{ type: "output_text", text: m.content, annotations: [] }] });
  for (const t of m.tool_calls || []) if (t.type === "function") output.push({ type: "function_call", id: "fc_mock", call_id: t.id, name: t.function.name, arguments: t.function.arguments });
  const cut = choice.finish_reason === "length" || choice.finish_reason === "content_filter";
  return {
    id: (c && c.id) || "resp_mock", status: cut ? "incomplete" : "completed", error: null, output,
    incomplete_details: cut ? { reason: choice.finish_reason === "length" ? "max_output_tokens" : "content_filter" } : null,
    ...(u ? { usage: { input_tokens: u.prompt_tokens, output_tokens: u.completion_tokens, total_tokens: u.total_tokens, input_tokens_details: { cached_tokens: (u.prompt_tokens_details || {}).cached_tokens || 0 }, output_tokens_details: { reasoning_tokens: (u.completion_tokens_details || {}).reasoning_tokens || 0 } } } : {}),
  };
}

class MockClient {
  constructor() {
    this._scripts = [];
    this._calls = [];
    this.responses = {
        stream: (params) => {
          this._calls.push(params);
          if (this._scripts.length === 0) {
            throw new Error("MockClient: no queued response — call queueResponse first");
          }
          const script = this._scripts.shift();
          return new MockStream(script);
        },
    };
  }

  queueResponse(script) {
    this._scripts.push(script);
  }

  // Test inspection
  get callCount() { return this._calls.length; }
  get calls() { return this._calls; }
}

module.exports = { MockClient, MockStream };
