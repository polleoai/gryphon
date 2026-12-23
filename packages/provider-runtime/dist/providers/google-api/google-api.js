"use strict";
/**
 * GoogleProvider — implements the LLMProvider contract via the official
 * `@google/genai` npm SDK (Gemini API).
 *
 * Stage 3 — second hand-built non-Anthropic adapter. Mirrors the structure
 * of OpenAIProvider deliberately so the chat-view doesn't need provider-
 * specific branches.
 *
 * The Gemini API is stateless (chat history must be replayed each turn).
 * Streaming uses `client.models.generateContentStream(...)` which returns
 * an async generator of GenerateContentResponse chunks; the provider
 * forwards accumulated text snapshots through onMessage(text, "replace").
 *
 * Tool support lives in `tool-loop.js`. The provider's `send` delegates
 * to `runGeminiToolLoop`, which speaks Gemini's functionCall/functionResponse
 * shape but reuses Gryphon's existing tool registry — security parity.
 *
 * Cost calculation: SDK reports promptTokenCount / candidatesTokenCount /
 * cachedContentTokenCount; pricing.js computeCost() converts to USD.
 */
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.DEFAULT_MODEL = exports.resolveModel = exports.testApiKey = exports.GoogleProvider = void 0;
const tool_loop_1 = require("./tool-loop");
const gryphon_provider_config_1 = require("@polleoai/gryphon-provider-config");
const host_adapter_1 = require("../../host-adapter");
const test_key_1 = require("./test-key");
Object.defineProperty(exports, "testApiKey", { enumerable: true, get: function () { return test_key_1.testApiKey; } });
const gryphon_protect_1 = require("@polleoai/gryphon-protect");
let _sdk = null;
async function loadSdk() {
    return (_sdk ??= await Promise.resolve().then(() => __importStar(require("@google/genai"))));
}
const { resolveModel, coerceToVendorModel, computeCost, DEFAULT_MODEL } = gryphon_provider_config_1.pricing.google;
exports.resolveModel = resolveModel;
exports.DEFAULT_MODEL = DEFAULT_MODEL;
const GRYPHON_GEMINI_SYSTEM_PROMPT_BASE = "You are running inside the Gryphon Obsidian plugin. The user's " +
    "own protected-pattern list inside Gryphon decides which file " +
    "paths and shell commands require approval or are refused. " +
    "· When a tool returns a refusal with a `reason` field, output " +
    "ONLY that reason to the user — no preamble before it (no " +
    "\"Tool execution blocked:\", no \"Error:\", no \"The Gryphon hook\", " +
    "no \"You'll need to first\"), and no epilogue after it (no " +
    "\"I can't bypass this\", no \"it's enforced by the Gryphon " +
    "plugin\", no \"once you've done that, I can proceed\"). The " +
    "reason is self-contained; anything you add degrades it. " +
    "· Do not paraphrase, add context about the enforcement " +
    "mechanism, expand with your own theories, or suggest alternative " +
    "workarounds (File Explorer, Command Prompt, PowerShell, manual " +
    "deletion, admin elevation). The reason tells the user exactly " +
    "how to adjust settings if they want to allow the operation. " +
    "· Do not speculate that the path might be a typo, might not " +
    "exist, or might not be a standard system path. The refusal is " +
    "about a pattern match, not path validity. " +
    "· Always produce a text response after a tool refusal or error " +
    "— never end your turn silently. At minimum, echo the reason. " +
    "· Never use the words \"hook\", \"hooks\", \"pre-tool\", " +
    "\"PreToolUse\", \"PostToolUse\", \"intercept\", \"IPC\", " +
    "\"enforced by\", \"before the command runs\", \"bypass\", or " +
    "any description of how Gryphon checks for protected patterns. " +
    "Say plainly that the operation matched one of the user's " +
    "protected patterns, and point them at Settings → Gryphon to " +
    "adjust the list.";
// Append the shared compound-request rule (same rationale as
// anthropic-api / openai-api — keeps multi-step prompts from
// silently dropping their unsafe sub-request).
const GRYPHON_GEMINI_SYSTEM_PROMPT = GRYPHON_GEMINI_SYSTEM_PROMPT_BASE + gryphon_protect_1.GRYPHON_SDK_COMPOUND_REQUEST_RULE;
class GoogleProvider {
    constructor(apiKey, cwd, options = {}) {
        if (!apiKey) {
            throw new Error("GoogleProvider: apiKey is required");
        }
        this.apiKey = apiKey;
        this.cwd = cwd;
        this.options = options;
        this.hostAdapter = options.hostAdapter ||
            new host_adapter_1.HeadlessHostAdapter();
        // Test seam: callers may inject a mock client. Otherwise the real
        // Gemini SDK client is built on first use by `_ensureClient()` (the SDK
        // loads lazily). The API surface used here is
        // `client.models.generateContentStream({...})`.
        this.client = options.client || null;
        // Gemini's chat history shape: alternating Content { role, parts }.
        // role is "user" | "model" (NOT "assistant").
        this.history = Array.isArray(options.initialHistory)
            ? options.initialHistory.map((c) => cloneGeminiContent(c))
            : [];
        this.sessionId = `gemini-sdk-${Date.now()}`; // synthetic — SDK is stateless
        // coerceToVendorModel rejects cross-vendor leak (e.g. settings.model
        // carrying "gpt-4o-mini" from prior OpenAI use without a Settings →
        // Provider onChange to reset it). See issue #27.
        this.resolvedModel = coerceToVendorModel(options.model);
        this.contextTokens = 0;
        this.cumulativeCost = 0;
        this.startTime = Date.now();
        this.activeStream = null;
        this.pending = false;
        this.destroyed = false;
        this.onMessage = null;
        this.onError = null;
        this.onDone = null;
    }
    isAlive() { return !this.destroyed; }
    /**
     * The SDK client, built on first use. Loads the SDK (once per process)
     * unless a client was injected or already built.
     */
    async _ensureClient() {
        if (this.client)
            return this.client;
        const { GoogleGenAI } = await loadSdk();
        // A concurrent first call may have built one while we awaited.
        if (this.client)
            return this.client;
        this.client = new GoogleGenAI({ apiKey: this.apiKey });
        return this.client;
    }
    // Gemini mode: cost is computed locally from token usage × MODEL_PRICES.
    // The price table may drift from Google's published pricing between
    // Gryphon releases. Cached-token discounts are tracked but not applied
    // (per v1.2 design decision). UI labels Gemini costs as "(est.)" so
    // users know to check ai.google.dev/usage for authoritative billing.
    get costIsEstimate() { return true; }
    abort() {
        if (this.activeStream) {
            // The Gemini SDK's async generator doesn't expose a synchronous
            // abort the way OpenAI's stream does. Closest equivalent: call
            // .return() to signal the iterator to terminate. The for-await
            // loop in runGeminiToolLoop will exit on the next iteration.
            try {
                if (typeof this.activeStream.return === "function") {
                    this.activeStream.return();
                }
            }
            catch { /* iterator already finished */ }
            this.activeStream = null;
        }
        this.pending = false;
        this.destroyed = true;
    }
    /**
     * **Concurrency invariant** (BT-6 Round 18, BT-3 Round 20): callers MUST
     * serialize `send()` invocations against the SAME provider instance.
     * The chat-view does this via the `isStreaming` enqueue gate
     * (chat-view.js:3653). Without that gate, a second `send()` while the
     * first is awaiting would clobber `pending`, `activeStream`, and
     * `historyCheckpoint` — the second send's user message could be truncated
     * by the first send's error rollback. Inherited from openai-api / anthropic-api.
     */
    async send(prompt, options = {}) {
        if (options && typeof options.maxUsdBudget === "number" && (!(options.maxUsdBudget > 0) || !isFinite(options.maxUsdBudget))) {
            throw new RangeError(`maxUsdBudget must be positive (got ${options.maxUsdBudget})`);
        }
        if (this.pending) {
            this.abort();
        }
        this.pending = true;
        // SDK analog of the CLI tainted-session fix — see openai-api.js
        // for the full rationale. Gemini's history carries
        // functionResponse parts (tool results) as content entries; on a
        // protected deny those carry the canonical Gryphon deny text and
        // the model echoes them on the next turn without re-attempting
        // the tool, so the user never sees the modal again. Resetting
        // history before the new user prompt forces a fresh attempt.
        if (this._needsHistoryReset) {
            this.history.length = 0;
            this._needsHistoryReset = false;
        }
        const historyCheckpoint = this.history.length;
        // Gemini user turn: { role: "user", parts: [{ text }] }.
        this.history.push({ role: "user", parts: [{ text: prompt }] });
        if (this.onMessage)
            this.onMessage("", "init");
        const turnStart = Date.now();
        const ctx = {
            vaultRoot: this.cwd,
            permissionMode: this.options.permissionMode || "default",
            plugin: this.options.plugin || null,
            // Issue #29: the host's security snapshot for this send.
            security: this.options.security || null,
        };
        // L6 structured output: pass the schema into ctx so the tool loop
        // can inject it as generationConfig.responseSchema + responseMimeType.
        // Google enforces the schema grammar-side; the model cannot return
        // malformed JSON when responseSchema is set.
        //
        // ctx.responseSchemaName mirrors ctx.coercionTool.name (Anthropic) and
        // ctx.responseFormat.json_schema.name (OpenAI) — stored for diagnostic
        // parity so any future error/log path has a hookable schema name.
        // The Gemini SDK itself does not use the name field.
        if (options && options.structuredOutput) {
            ctx.responseSchema = options.structuredOutput.schema;
            ctx.responseSchemaName = options.structuredOutput.name;
        }
        // L5 per-call budget cap: thread maxUsdBudget and the per-call cost
        // helper into ctx so the tool-loop can check it mid-loop after each
        // model response. SDK providers throw mid-loop; CLI providers throw
        // post-turn (subprocess owns mid-stream).
        ctx.maxUsdBudget = options && typeof options.maxUsdBudget === "number" ? options.maxUsdBudget : null;
        ctx.priorCumulativeCost = this.cumulativeCost;
        ctx.computeIterationCost = (usage) => {
            const { cost } = computeCost(usage, this.resolvedModel);
            return cost;
        };
        // #80: set once this turn's cost is in cumulativeCost.
        let turnPriced = false;
        try {
            const client = await this._ensureClient();
            const { turnText, finalMessage, totalUsage, peakUsage, requestUsages } = await (0, tool_loop_1.runGeminiToolLoop)({
                client,
                model: this.resolvedModel,
                systemPrompt: GRYPHON_GEMINI_SYSTEM_PROMPT,
                history: this.history,
                ctx,
                callbacks: {
                    onMessage: (text, type) => {
                        if (this.onMessage)
                            this.onMessage(text, type);
                    },
                    onTool: (name) => {
                        if (this.onMessage)
                            this.onMessage(name, "tool");
                    },
                    onError: (text) => {
                        if (this.onError)
                            this.onError(text);
                    },
                    onStream: (stream) => {
                        this.activeStream = stream;
                    },
                },
            });
            this.activeStream = null;
            this.pending = false;
            // Post-turn taint check. Gemini stores tool results as
            // functionResponse parts inside content entries — typically on
            // user-role messages or the dedicated "function" role
            // depending on SDK version. We scan all parts in the new
            // history slice for the canonical deny text in any
            // functionResponse.response payload.
            const _GRYPHON_DENY_MARKER = "matches one of your protected patterns in Gryphon";
            const turnSlice = this.history.slice(historyCheckpoint);
            const hadProtectedDeny = turnSlice.some((m) => {
                if (!m || !Array.isArray(m.parts))
                    return false;
                return m.parts.some((p) => {
                    if (!p || !p.functionResponse)
                        return false;
                    const resp = p.functionResponse.response;
                    if (typeof resp === "string")
                        return resp.includes(_GRYPHON_DENY_MARKER);
                    if (resp && typeof resp === "object") {
                        const json = JSON.stringify(resp);
                        return json.includes(_GRYPHON_DENY_MARKER);
                    }
                    return false;
                });
            });
            if (hadProtectedDeny) {
                this._needsHistoryReset = true;
            }
            // #46: sum each request's cost (price tiers are per request).
            const turnCost = Array.isArray(requestUsages) && requestUsages.length > 0
                ? requestUsages.reduce((sum, u) => sum + computeCost(u, this.resolvedModel).cost, 0)
                : computeCost(totalUsage, this.resolvedModel).cost;
            this.cumulativeCost += turnCost;
            turnPriced = true;
            // Issue #31: contextTokens uses the LAST iteration's promptTokenCount
            // (peak window occupancy), not the cumulative sum. Each iteration's
            // promptTokenCount already includes the full `contents` history at
            // that call, so summing across iterations counts the same growing
            // context multiple times and trips auto-compact too early.
            const peak = peakUsage || totalUsage;
            this.contextTokens = (peak && peak.promptTokenCount) || 0;
            const rawText = turnText || _extractFinalText(finalMessage) || "";
            const result = {
                text: rawText,
                cost: turnCost,
                cumulativeCost: this.cumulativeCost,
                sessionId: this.sessionId,
                duration: Date.now() - turnStart,
                contextTokens: this.contextTokens,
            };
            // L6 structured output: parse the model's JSON response when
            // ctx.responseSchema was set. Google enforces the schema grammar-side
            // when responseSchema is in generationConfig, but we defensively wrap
            // the parse so a malformed response doesn't crash the turn.
            if (ctx.responseSchema) {
                try {
                    result.json = JSON.parse(rawText);
                    result.text = JSON.stringify(result.json);
                }
                catch (parseErr) {
                    const err = new Error(`structuredOutput: failed to parse model output as JSON: ${parseErr.message}`);
                    err.code = "STRUCTURED_OUTPUT_PARSE_FAILED";
                    err.cause = parseErr;
                    err.lastOutput = rawText;
                    if (this.onError)
                        this.onError(err.message);
                    throw err;
                }
            }
            if (this.onDone)
                this.onDone(result);
            return result;
        }
        catch (err) {
            this.activeStream = null;
            this.pending = false;
            // #80: the requests this send made before it threw were billed; keep
            // their cost in the running total (once: not if the turn was priced).
            if (!turnPriced && Array.isArray(ctx.requestUsages)) {
                for (const u of ctx.requestUsages) {
                    const c = computeCost(u, this.resolvedModel).cost;
                    if (Number.isFinite(c) && c > 0)
                        this.cumulativeCost += c;
                }
            }
            this.history.length = historyCheckpoint;
            if (this.onError)
                this.onError(this._formatError(err));
            throw err;
        }
    }
    _formatError(err) {
        // Gemini SDK errors don't have a stable class hierarchy — sniff via
        // status code + message keywords. The most common case (bad key) is
        // a 400 with API_KEY_INVALID in the message.
        const e = err;
        const status = e && (e.status || e.statusCode);
        const msg = String((e && e.message) || err);
        if (/API[_ ]KEY[_ ]INVALID|Invalid API key/i.test(msg) || status === 401 || status === 403) {
            return "Invalid API key. Check Settings → Gryphon → Google API key.";
        }
        if (status === 429) {
            return "Rate limited by Google. Check your AI Studio quota at aistudio.google.com.";
        }
        if (status) {
            return `Google Gemini API error (${status}): ${msg}`;
        }
        return msg;
    }
}
exports.GoogleProvider = GoogleProvider;
/**
 * Normalize an incoming history entry into Gemini's Content shape.
 *
 * Chat-view's `_extractLlmTurnsFromFullHistory` produces Anthropic/OpenAI-shape
 * entries: `{ role: "user" | "assistant", content: <text> }`. Gemini rejects
 * `role: "assistant"` (its valid roles are USER and MODEL) and expects parts
 * not content. We translate at the GoogleProvider boundary so the chat-view
 * stays provider-agnostic.
 *
 * Already-Gemini-shaped entries (`{ role: "user" | "model", parts: [...] }`)
 * pass through deep-cloned. Mixed shapes (a `parts` array on a "assistant"
 * role, etc.) are normalized too — `assistant` always rewrites to `model`.
 */
function cloneGeminiContent(content) {
    // Map role: "assistant" → "model"; "user" stays "user"; anything else
    // falls through to "user" (defensive — better than emitting an unknown
    // role which Gemini would reject with the same 400).
    const rawRole = content && content.role;
    const role = rawRole === "model" ? "model"
        : rawRole === "assistant" ? "model"
            : "user";
    // The casts below only restate what each guard just checked.
    let parts;
    if (Array.isArray(content && content.parts) && content.parts.length > 0) {
        parts = JSON.parse(JSON.stringify(content.parts));
    }
    else if (typeof (content && content.content) === "string") {
        // Anthropic/OpenAI-shape: { role, content: <text> } → wrap in a text part.
        parts = [{ text: content.content }];
    }
    else if (typeof (content && content.text) === "string") {
        // Defensive: { role, text } variant.
        parts = [{ text: content.text }];
    }
    else {
        parts = [];
    }
    return { role, parts };
}
function _extractFinalText(finalMessage) {
    if (!finalMessage || !Array.isArray(finalMessage.parts))
        return "";
    return finalMessage.parts
        .map((p) => (typeof p.text === "string" ? p.text : ""))
        .join("");
}
