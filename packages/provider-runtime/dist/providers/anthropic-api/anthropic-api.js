"use strict";
/**
 * AnthropicAPIProvider — implements the LLMProvider contract via the
 * official @anthropic-ai/sdk client.
 *
 * Phase 2: pure chat (no tool use). The provider maintains the message
 * history client-side (the API is stateless) and streams responses
 * through the contract's onMessage/onError/onDone callbacks. Tool support
 * lands in Phase 3 (read-only) and Phase 4 (read-write).
 *
 * Authentication: caller passes apiKey at construction. Source priority
 * (settings field → ANTHROPIC_API_KEY env) is the factory's job, not ours.
 *
 * Cost calculation: SDK reports token usage; we multiply by a per-model
 * price table to estimate per-turn cost. The price table lives in the
 * canonical registry at `packages/provider-config/src/registry.js` — update
 * that file when Anthropic's pricing changes, and run
 * `scripts/probe-model.sh anthropic <id>` for any newly-added model id.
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
exports.resolveModel = exports.AnthropicAPIProvider = void 0;
exports.testApiKey = testApiKey;
const tool_loop_1 = require("./tool-loop");
const tool_registry_1 = require("./tools/tool-registry");
const gryphon_provider_config_1 = require("@polleoai/gryphon-provider-config");
const host_adapter_1 = require("../../host-adapter");
let _sdk = null;
async function loadSdk() {
    return (_sdk ??= await Promise.resolve().then(() => __importStar(require("@anthropic-ai/sdk"))));
}
// Pricing + alias resolution lives in @polleoai/gryphon-provider-config (v2.2).
// We import the helpers and re-export the names this module's consumers
// rely on (notably `resolveModel`, which the factory imports).
const { resolveModel, computeCost, } = gryphon_provider_config_1.pricing.anthropic;
exports.resolveModel = resolveModel;
class AnthropicAPIProvider {
    constructor(apiKey, cwd, options = {}) {
        if (!apiKey) {
            throw new Error("AnthropicAPIProvider: apiKey is required");
        }
        this.apiKey = apiKey;
        this.cwd = cwd; // unused in Phase 2 — relevant once tools land
        this.options = options;
        this.hostAdapter = options.hostAdapter ||
            new host_adapter_1.HeadlessHostAdapter();
        // Test seam: callers may inject a client. Otherwise the real SDK client
        // is built on first use by `_ensureClient()` (the SDK loads lazily).
        this.client = options.client || null;
        // Seed from persisted history if the caller (chat-view after reload)
        // supplies it. Defensive copy — provider mutates history in place and
        // shouldn't leak those mutations back to the caller's array.
        this.history = Array.isArray(options.initialHistory)
            ? options.initialHistory.map((m) => ({ role: m.role, content: m.content }))
            : [];
        this.sessionId = `sdk-${Date.now()}`; // synthetic — SDK is stateless
        this.resolvedModel = resolveModel(options.model);
        this.contextTokens = 0;
        this.cumulativeCost = 0;
        this.startTime = Date.now();
        this.activeStream = null;
        this.pending = false;
        // `destroyed` is the SDK's equivalent of "subprocess exited." Unlike
        // Claude Code mode where the subprocess staying open is what keeps the session
        // alive between turns, SDK history lives on this instance — so the
        // instance itself is the session. isAlive() must stay true across
        // completed turns so chat-view reuses this provider instead of
        // spawning a fresh one with empty history. Explicit teardown via
        // abort() flips destroyed=true and forces a new instance next turn.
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
        const Anthropic = (await loadSdk()).default;
        // A concurrent first call may have built one while we awaited.
        if (this.client)
            return this.client;
        // dangerouslyAllowBrowser: required because Obsidian's renderer process
        // exposes the `window` global, which the SDK treats as "browser-like"
        // and refuses by default. The SDK's threat model (API key leaking via
        // XSS or devtools shipped to end users) doesn't apply to Obsidian
        // plugins — the key lives in plugin data.json on the user's own disk
        // and is never sent anywhere except Anthropic's API.
        //
        // maxRetries: the SDK automatically retries on 408/409/429/>=500 with
        // exponential backoff (respecting Retry-After headers). Default is 2;
        // we raise to 3 so transient rate-limits during a long agentic turn
        // don't surface to the user as hard errors. A full tool-use loop can
        // issue ~10-25 API calls and rate-limits hit more often than single-
        // shot chats, so the extra retry buys real reliability.
        this.client = new Anthropic({
            apiKey: this.apiKey,
            dangerouslyAllowBrowser: true,
            maxRetries: 3,
        });
        return this.client;
    }
    /**
     * Build the request body for `messages.countTokens` — authoritative
     * pre-send count of input tokens for the NEXT turn if it were sent
     * with `prospectiveInput` as the user message.
     *
     * Split out from `countTokensForNext` so unit tests can verify the
     * request shape (system prompt, tool list, message order) without
     * needing an Anthropic client. The Stage A heuristic estimator is the
     * fallback when this network call isn't available — the SDK number
     * here is authoritative when present.
     *
     * The empty-prospective-input case is special-cased: the API rejects
     * an empty user message, so we pass a single space (1-token cost) just
     * to keep the request well-formed. The chat-view caller treats the
     * difference as noise.
     *
     * @param {string} prospectiveInput  — text the user has typed but not sent
     * @returns {object} — `{ model, system, tools, messages }`
     */
    _buildCountTokensRequest(prospectiveInput) {
        const text = (typeof prospectiveInput === "string" && prospectiveInput.length > 0)
            ? prospectiveInput
            : " ";
        const messages = [
            ...this.history,
            { role: "user", content: text },
        ];
        const tools = (0, tool_registry_1.getToolSchemas)({ allowWrite: true, allowWeb: true, allowBash: true });
        const body = {
            model: this.resolvedModel,
            system: tool_loop_1.GRYPHON_SDK_SYSTEM_PROMPT,
            messages,
        };
        if (tools.length > 0)
            body.tools = tools;
        return body;
    }
    /**
     * Authoritative pre-send token count for SDK mode (F1).
     *
     * Calls Anthropic's `messages.countTokens` endpoint with the same
     * arguments `send()` would use, plus a prospective user message. Cheap
     * — no generation, no streaming, one network roundtrip — but still
     * worth caching against repeated typing on the same prefix.
     *
     * Returns `null` on any failure (network, auth, rate-limit, SDK
     * version that doesn't support countTokens). The chat-view falls back
     * to the heuristic estimator on null.
     *
     * @param {string} prospectiveInput
     * @returns {Promise<number|null>}  input_tokens, or null on failure
     */
    async countTokensForNext(prospectiveInput) {
        // Cache key — keyed on history length (cheap proxy for content
        // identity) and the prospective input itself. Two consecutive calls
        // with the same prefix while the user pauses typing return cached;
        // changing the input even by a single char busts the cache.
        const cacheKey = `${this.history.length}|${prospectiveInput || ""}`;
        if (this._countTokensCache && this._countTokensCache.key === cacheKey) {
            return this._countTokensCache.value;
        }
        try {
            const body = this._buildCountTokensRequest(prospectiveInput);
            const client = await this._ensureClient();
            const result = await client.messages.countTokens(body);
            const tokens = (result && typeof result.input_tokens === "number")
                ? result.input_tokens : null;
            this._countTokensCache = { key: cacheKey, value: tokens };
            return tokens;
        }
        catch {
            // Caller's fallback path uses the heuristic estimator. Don't
            // surface the error — countTokens failing shouldn't block typing.
            this._countTokensCache = { key: cacheKey, value: null };
            return null;
        }
    }
    // Anthropic API mode: cost is computed locally from token usage × pricing
    // imported from @polleoai/gryphon-provider-config.pricing.anthropic (derived from
    // the canonical registry). Prices may drift between Gryphon releases, and
    // cache discounts are estimated (we assume 5-min ephemeral cache: 1.25×
    // write, 0.10× read). UI labels SDK costs as "(est.)" so users know to
    // check console.anthropic.com for authoritative billing.
    get costIsEstimate() { return true; }
    abort() {
        if (this.activeStream) {
            try {
                this.activeStream.abort();
            }
            catch { /* stream already settled */ }
            this.activeStream = null;
        }
        this.pending = false;
        // Abort tears down the session. A new turn on the same provider
        // after abort() would still "work" (history preserved), but the
        // chat-view's convention is that abort = teardown, so mark destroyed
        // to force a fresh provider next turn. This also matches CLI's
        // abort() which kills the subprocess irrecoverably.
        this.destroyed = true;
    }
    async send(prompt, options = {}) {
        if (options && typeof options.maxUsdBudget === "number" && (!(options.maxUsdBudget > 0) || !isFinite(options.maxUsdBudget))) {
            throw new RangeError(`maxUsdBudget must be positive (got ${options.maxUsdBudget})`);
        }
        if (this.pending) {
            // Caller started a new turn before previous resolved — abort old.
            this.abort();
        }
        this.pending = true;
        // SDK analog of the CLI tainted-session fix: if the LAST turn ended
        // with a Gryphon protected deny, the model echoes the canonical
        // deny copy on the next turn without re-attempting the tool. Reset
        // history before the new user prompt so each retry shows the modal.
        // See openai-api.js for the full rationale. Chat-view UI bubbles
        // are unaffected; only the model's working memory is wiped.
        if (this._needsHistoryReset) {
            this.history.length = 0;
            this._needsHistoryReset = false;
        }
        // Snapshot the history length so we can roll back on error to the
        // state before this turn started — including any tool_use loop turns
        // the failure left half-applied.
        const historyCheckpoint = this.history.length;
        this.history.push({ role: "user", content: prompt });
        // Signal "init" so chat-view transitions from "Connecting" to "Thinking"
        if (this.onMessage)
            this.onMessage("", "init");
        const turnStart = Date.now();
        const ctx = {
            vaultRoot: this.cwd,
            permissionMode: this.options.permissionMode || "default",
            plugin: this.options.plugin || null,
            // Issue #29: the host's security snapshot for this send.
            security: this.options.security || null,
            hostAdapter: this.hostAdapter,
        };
        // L5 per-call budget cap: thread maxUsdBudget and the per-call cost
        // helper into ctx so the tool-loop can check it mid-loop after each
        // model response. priorCumulativeCost is what has been spent before
        // this send() call so the loop can compute a per-call running total.
        ctx.maxUsdBudget = options && typeof options.maxUsdBudget === "number" ? options.maxUsdBudget : null;
        ctx.priorCumulativeCost = this.cumulativeCost;
        ctx.computeIterationCost = (usage) => computeCost(usage, this.resolvedModel);
        // L6 structured output: tool-use coercion. Declare a single tool whose
        // input_schema is the caller's schema and steer the model to call it; its
        // input is the JSON result. tool_choice is "auto": forcing the tool
        // ("tool"/"any") returns a 400 on Fable 5.1/5.2, Opus 5.5 and Sonnet 5.5.
        // A reply that skips the tool is re-asked once (tool-loop); a second
        // text reply raises STRUCTURED_OUTPUT_COERCION_FAILED below. The coercion tool is NOT dispatched to Gryphon's tool registry;
        // it is purely an output channel.
        if (options && options.structuredOutput) {
            ctx.coercionTool = {
                name: options.structuredOutput.name,
                description: "Return the structured response. Always call this tool with your answer; never reply in plain text.",
                input_schema: options.structuredOutput.schema,
            };
            ctx.toolChoice = { type: "auto" };
        }
        // #80: set once this turn's cost is in cumulativeCost.
        let turnPriced = false;
        try {
            const client = await this._ensureClient();
            const { turnText, finalMessage, totalUsage, peakUsage, requestUsages, thinkingBlocks } = await (0, tool_loop_1.runToolLoop)({
                client,
                model: this.resolvedModel,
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
            // Post-turn taint check. Anthropic's tool_result blocks live
            // inside user-role messages as content array entries (not as
            // a separate role like OpenAI's "tool"). Walk the new slice
            // and look for the canonical Gryphon deny marker in any
            // tool_result block.
            const _GRYPHON_DENY_MARKER = "matches one of your protected patterns in Gryphon";
            const turnSlice = this.history.slice(historyCheckpoint);
            const hadProtectedDeny = turnSlice.some((m) => {
                if (!m || m.role !== "user" || !Array.isArray(m.content))
                    return false;
                return m.content.some((blk) => {
                    if (!blk || blk.type !== "tool_result")
                        return false;
                    const c = blk.content;
                    if (typeof c === "string")
                        return c.includes(_GRYPHON_DENY_MARKER);
                    if (Array.isArray(c)) {
                        return c.some((sub) => {
                            const subText = sub && sub.text;
                            return typeof subText === "string" && subText.includes(_GRYPHON_DENY_MARKER);
                        });
                    }
                    return false;
                });
            });
            if (hadProtectedDeny) {
                this._needsHistoryReset = true;
            }
            // #46: sum each request's cost (price tiers are per request).
            const turnCost = Array.isArray(requestUsages) && requestUsages.length > 0
                ? requestUsages.reduce((sum, u) => sum + computeCost(u, this.resolvedModel), 0)
                : computeCost(totalUsage, this.resolvedModel);
            this.cumulativeCost += turnCost;
            turnPriced = true;
            // Issue #31: contextTokens is the peak window occupancy (last
            // iteration's input snapshot), NOT the cumulative sum across
            // tool-use iterations. The sum overcounts the same growing history
            // by ~3–5× on a 5-iteration agentic turn and trips auto-compact
            // long before the real window is full. Cost stays cumulative —
            // every API call bills for the full input it sent.
            const peak = peakUsage || totalUsage;
            this.contextTokens =
                (peak.input_tokens || 0) +
                    (peak.cache_creation_input_tokens || 0) +
                    (peak.cache_read_input_tokens || 0);
            // Prefer streaming-accumulated text (turnText). If the API ever
            // returns a response that produced no text deltas in-flight but
            // still carries text-like content in its block list — e.g. future
            // block types we don't yet unpack in the streaming handler —
            // _extractText sweeps every block that has a `.text` field so the
            // UI shows something rather than a blank "(No response)".
            const extracted = this._extractText(finalMessage && finalMessage.content);
            const result = {
                text: turnText || extracted,
                cost: turnCost,
                cumulativeCost: this.cumulativeCost,
                sessionId: this.sessionId,
                duration: Date.now() - turnStart,
                contextTokens: this.contextTokens,
                thinking: Array.isArray(thinkingBlocks) && thinkingBlocks.length > 0
                    ? thinkingBlocks : undefined,
            };
            // L6 structured output: extract coercion tool_use block's input.
            // When ctx.coercionTool is set, the loop skips dispatch on the
            // matching tool_use block (it is purely an output channel). The
            // block's `input` is already-parsed JSON — assign it to result.json
            // and serialize result.text for consumer consistency.
            if (ctx.coercionTool && finalMessage && Array.isArray(finalMessage.content)) {
                const coercionName = ctx.coercionTool.name;
                const coercionBlock = finalMessage.content.find((b) => !!b && b.type === "tool_use" && b.name === coercionName);
                // #49: a tool_use cut off at max_tokens holds partial input; it is
                // not an answer.
                if (coercionBlock && finalMessage.stop_reason !== "max_tokens") {
                    result.json = coercionBlock.input;
                    result.text = JSON.stringify(coercionBlock.input);
                    this._settleStructuredTurn(finalMessage.content, coercionName, ctx.coercionNudgeIndex, historyCheckpoint);
                }
                else {
                    // The model returned without invoking the coercion tool — surface a
                    // clear error so callers get an actionable code rather than
                    // result.json === undefined.
                    const err = new Error(`structuredOutput: Anthropic returned stop_reason "${finalMessage.stop_reason}" ` +
                        `without invoking the "${coercionName}" tool — coercion failed.`);
                    err.code = "STRUCTURED_OUTPUT_COERCION_FAILED";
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
                    const c = computeCost(u, this.resolvedModel);
                    if (Number.isFinite(c) && c > 0)
                        this.cumulativeCost += c;
                }
            }
            // Roll back history to the pre-turn snapshot — drops the user
            // message we pushed plus any partial assistant/tool_result turns
            // the loop produced before failing. A retry of send() should
            // start from the same state as before this call.
            this.history.length = historyCheckpoint;
            if (this.onError)
                this.onError(this._formatError(err));
            throw err;
        }
    }
    /**
     * #49: leave a valid history after a structured turn. Its last assistant
     * message holds the coercion tool_use, which nothing answers; a later
     * send() would get a 400. Answer every tool_use in it with a tool_result,
     * and drop the loop's synthetic nudge plus the text answer it followed.
     */
    _settleStructuredTurn(content, coercionName, nudgeIndex, checkpoint) {
        if (typeof nudgeIndex === "number" && nudgeIndex > checkpoint && nudgeIndex < this.history.length
            && this.history[nudgeIndex].role === "user") {
            const before = this.history[nudgeIndex - 1];
            const from = before && before.role === "assistant" && nudgeIndex - 1 > checkpoint ? nudgeIndex - 1 : nudgeIndex;
            this.history.splice(from, nudgeIndex - from + 1);
        }
        const isToolUse = (b) => typeof b === "object" && b !== null && b.type === "tool_use";
        const uses = Array.isArray(content) ? content.filter(isToolUse) : [];
        if (uses.length === 0)
            return;
        this.history.push({
            role: "user",
            content: uses.map((b) => ({
                type: "tool_result",
                tool_use_id: b.id,
                content: b.name === coercionName ? "Recorded." : "Not run.",
            })),
        });
    }
    _extractText(content) {
        if (!Array.isArray(content))
            return "";
        // Primary: pick known `text` blocks. Secondary: any block that
        // carries a `.text` string — covers forward-compatible block shapes
        // (thinking/redacted_thinking, future block types) so the UI doesn't
        // render "(No response)" when the API actually returned content we
        // just don't recognize by discriminator.
        const parts = [];
        for (const b of content) {
            if (!b)
                continue;
            if (b.type === "text" && typeof b.text === "string")
                parts.push(b.text);
            else if (b.type !== "tool_use" && typeof b.text === "string")
                parts.push(b.text);
        }
        return parts.join("");
    }
    _formatError(err) {
        // No SDK loaded → no SDK error can exist; skip the class checks.
        const Anthropic = _sdk && _sdk.default;
        if (Anthropic && err instanceof Anthropic.APIError) {
            if (err instanceof Anthropic.AuthenticationError) {
                return "Invalid API key. Check Settings → Gryphon → Anthropic API key.";
            }
            if (err instanceof Anthropic.RateLimitError) {
                // If we're seeing this error, the SDK already exhausted its
                // auto-retries. Tell the user something actionable rather than
                // "try again in a moment" (which the SDK already did).
                const retryAfter = err.headers && err.headers.get && err.headers.get("retry-after");
                const hint = retryAfter
                    ? `Retry-After header says ${retryAfter} seconds.`
                    : "Check your Anthropic usage dashboard for current rate limits.";
                return `Rate limited by Anthropic after 3 automatic retries. ${hint}`;
            }
            if (err instanceof Anthropic.BadRequestError) {
                return `Bad request: ${err.message}`;
            }
            return `Anthropic API error (${err.status || "?"}): ${err.message}`;
        }
        return String(err?.message || err);
    }
}
exports.AnthropicAPIProvider = AnthropicAPIProvider;
/**
 * Validate an API key by making a trivial /messages call. Used by the
 * "Test key" button in settings. Returns { ok, message }.
 */
async function testApiKey(apiKey) {
    if (!apiKey)
        return { ok: false, message: "No API key provided" };
    let Anthropic = null;
    try {
        Anthropic = (await loadSdk()).default;
        const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true });
        await client.messages.create({
            model: "claude-haiku-5-5",
            max_tokens: 4,
            messages: [{ role: "user", content: "hi" }],
        });
        return { ok: true, message: "Key works" };
    }
    catch (err) {
        if (Anthropic && err instanceof Anthropic.AuthenticationError) {
            return { ok: false, message: "Invalid API key" };
        }
        if (Anthropic && err instanceof Anthropic.APIError) {
            return { ok: false, message: `API error (${err.status || "?"}): ${err.message}` };
        }
        return { ok: false, message: String(err?.message || err) };
    }
}
