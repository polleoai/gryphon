"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.keepItems = keepItems;
exports.streamModel = streamModel;
/** OpenAI can also send an error as an event of the stream, which isn't an Error. */
function asError(e) {
    if (e instanceof Error)
        return e;
    const { message, code } = (e || {});
    const err = new Error(typeof message === "string" && message ? message : "OpenAI couldn't finish the answer.");
    if (typeof code === "string") {
        err.code = code;
        // What the same trouble is called when it comes before the stream; failover goes by it.
        if (code === "rate_limit_exceeded" || code === "insufficient_quota")
            err.status = 429;
    }
    return err;
}
const textOf = (content) => typeof content === "string" ? content
    : Array.isArray(content) ? content.map((p) => (p && typeof p.text === "string" ? p.text : "")).join("") : "";
/** What an app hands over may hold pictures; the plugin itself sends text. */
function userContent(content) {
    if (!Array.isArray(content) || content.every((p) => p?.type === "text"))
        return textOf(content);
    return content.map((p) => {
        if (p.type === "text")
            return { type: "input_text", text: p.text || "" };
        if (p.type === "image_url" && p.image_url)
            return { type: "input_image", image_url: p.image_url.url, detail: p.image_url.detail || "auto" };
        throw new Error(`Gryphon can't send a "${p.type}" part to OpenAI.`);
    });
}
function toInput(messages) {
    const input = [];
    for (const m of messages) {
        if (m.role === "system" || m.role === "developer")
            input.push({ role: "developer", content: textOf(m.content) });
        else if (m.role === "user")
            input.push({ role: "user", content: userContent(m.content) });
        else if (m.role === "tool")
            input.push({ type: "function_call_output", call_id: m.tool_call_id, output: textOf(m.content) });
        else if (m.role === "assistant") {
            const kept = m._items;
            if (kept) {
                input.push(...kept);
                continue;
            }
            const text = textOf(m.content);
            if (text)
                input.push({ role: "assistant", content: text });
            for (const c of m.tool_calls || [])
                if (c.type === "function")
                    input.push({ type: "function_call", call_id: c.id, name: c.function.name, arguments: c.function.arguments });
        }
    }
    return input;
}
function toRequest(params) {
    const request = {
        model: params.model,
        input: toInput(params.messages),
        // OpenAI keeps responses for 30 days unless told not to. The reasoning then
        // travels with the chat, encrypted, instead of staying with OpenAI.
        store: false,
        // The GPT-4 models don't reason and may refuse to be asked for it.
        ...(/^gpt-4/.test(params.model) ? {} : { include: ["reasoning.encrypted_content"] }),
    };
    const tools = [];
    for (const t of params.tools || []) {
        // Strict is the default here and wasn't before; Gryphon's tools have optional parameters.
        if (t.type === "function")
            tools.push({ type: "function", name: t.function.name, description: t.function.description, parameters: t.function.parameters || null, strict: false });
    }
    if (tools.length)
        request.tools = tools;
    const f = params.response_format;
    if (f && f.type === "json_schema")
        request.text = { format: { type: "json_schema", name: f.json_schema.name, schema: f.json_schema.schema || {}, strict: f.json_schema.strict } };
    return request;
}
function toCompletion(r, structured) {
    const complete = r.status === "completed";
    const calls = [], items = [], said = [];
    let final = "";
    for (const o of r.output || []) {
        if (o.type === "message") {
            const one = o.content.map((c) => (c.type === "output_text" ? c.text : c.refusal)).join("");
            if (!one)
                continue;
            said.push(one);
            final = one; // the last one: a comment on the way can come before it
            // OpenAI asks for `phase` back: without it a comment reads as the final answer.
            const phase = o.phase;
            items.push({ role: "assistant", type: "message", content: one, ...(phase ? { phase } : {}) });
        }
        else if (o.type === "function_call") {
            if (!complete)
                continue; // cut off: its arguments may be half of what was meant
            calls.push({ id: o.call_id, type: "function", function: { name: o.name, arguments: o.arguments } });
            items.push({ type: "function_call", call_id: o.call_id, name: o.name, arguments: o.arguments });
        }
        else if (o.type === "reasoning" && o.encrypted_content) {
            items.push({ type: "reasoning", id: o.id, summary: o.summary, encrypted_content: o.encrypted_content });
        }
    }
    // Reasoning with nothing behind it is refused when it is sent back.
    while (items.length && items[items.length - 1].type === "reasoning")
        items.pop();
    const text = structured ? final : said.join("\n\n");
    const message = { role: "assistant", content: text || null, refusal: null, ...(calls.length ? { tool_calls: calls } : {}) };
    if (items.length)
        Object.defineProperty(message, "_items", { value: items });
    const u = r.usage;
    return {
        id: r.id, object: "chat.completion", created: r.created_at, model: r.model,
        choices: [{ index: 0, logprobs: null, message, finish_reason: !complete ? (r.incomplete_details?.reason === "content_filter" ? "content_filter" : "length") : calls.length ? "tool_calls" : "stop" }],
        // No usage stays no usage: a budgeted call must see that its cost is unknown.
        ...(u ? { usage: { prompt_tokens: u.input_tokens, completion_tokens: u.output_tokens, total_tokens: u.total_tokens, prompt_tokens_details: { cached_tokens: u.input_tokens_details?.cached_tokens || 0 }, completion_tokens_details: { reasoning_tokens: u.output_tokens_details?.reasoning_tokens || 0 } } } : {}),
    };
}
/** The model's items for a history entry, hidden from anything that copies or saves it. */
function keepItems(from, to) {
    const items = from._items;
    if (items)
        Object.defineProperty(to, "_items", { value: items });
}
function streamModel(client, params) {
    const stream = client.responses.stream(toRequest(params));
    // The library's own final response misses what a failed or cut-off one says.
    let last = null;
    for (const e of ["response.completed", "response.incomplete", "response.failed"])
        stream.on(e, (ev) => { last = ev.response; });
    return {
        on(event, fn) {
            if (event === "content") {
                let before = "", now = "", at = "";
                stream.on("response.output_text.delta", (e) => {
                    const part = `${e.output_index}/${e.content_index}`;
                    if (part !== at) {
                        if (now)
                            before += `${now}\n\n`;
                        at = part;
                    }
                    now = e.snapshot;
                    fn(e.delta, before + now);
                });
            }
            else if (event === "error")
                stream.on("error", (e) => fn(asError(e)));
            return this;
        },
        abort() { stream.abort(); },
        async finalChatCompletion() {
            try {
                await stream.finalResponse();
            }
            catch (e) {
                // An error before the first word: the library drops what OpenAI said and complains about itself.
                if (/snapshot hasn't been set/.test(String(e?.message)))
                    throw new Error("OpenAI reported an error before it began to answer. Send your message again.");
                throw asError(e);
            }
            // No completed, incomplete or failed: the connection just ended, and this is half an answer.
            const end = last;
            if (!end)
                throw new Error("The connection to OpenAI ended before the answer was complete. Send your message again.");
            if (end.status === "failed" || end.error)
                throw asError(end.error);
            return toCompletion(end, !!params.response_format);
        },
    };
}
