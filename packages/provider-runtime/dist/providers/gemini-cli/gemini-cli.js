"use strict";
/**
 * GeminiCliProvider — implements the LLMProvider contract via the
 * Google Gemini CLI (`@google/gemini-cli`). Each `send()` spawns a
 * fresh `gemini -p ... -o stream-json` process, parses its JSONL
 * event stream to EOF, and resolves with the final result.
 *
 * One-shot per turn (like CodexProvider, unlike claude-code's
 * persistent stdin loop). Resume threads the conversation via
 * `--resume <session_id>` from the previous turn.
 *
 * Auth: Gemini CLI requires either GEMINI_API_KEY in env or a
 * settings.json. We pass `settings.googleApiKey` (the same key the
 * google-api SDK provider already uses) into the spawn env as
 * GEMINI_API_KEY. If the key is empty the spawn will exit non-zero
 * with the CLI's own error message, surfaced to chat-view.
 *
 * Sandbox / approval: Gemini CLI has its own approval-mode system
 * (default | auto_edit | yolo | plan). Gryphon's permissionMode is
 * mapped to the closest CLI mode rather than wiring Gryphon-side
 * enforcement — see security trade-off documented in CodexProvider.
 *
 * Event stream (JSONL on stdout):
 *   { type: "init",        timestamp, session_id, model }
 *   { type: "message",     timestamp, role, content, delta? }
 *   { type: "tool_use",    timestamp, tool_name, tool_id, parameters }
 *   { type: "tool_result", timestamp, tool_id, status, output, error? }
 *   { type: "error",       timestamp, severity, message }
 *   { type: "result",      timestamp, status, stats: { input_tokens, output_tokens, total_tokens, cached, duration_ms, ... } }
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
exports._UNSUPPORTED_CLIENT_MESSAGE = exports.DEFAULT_MODEL = exports.SESSION_PREFIX = exports.GeminiCliProvider = void 0;
exports._mapPermissionToApproval = _mapPermissionToApproval;
exports._wrapSession = _wrapSession;
exports._unwrapSession = _unwrapSession;
exports._scrubInternalLeaks = _scrubInternalLeaks;
// These run in both the Obsidian renderer and headless Node paths (CLI probes,
// passive backend, hook/IPC subprocess) where `window` is unavailable, so bind
// the ambient timer global to a module-local. obsidianmd/prefer-window-timers
// accepts timer names that resolve to a local binding; window.* would throw in
// the headless paths.
const setTimeoutFn = setTimeout;
const path = __importStar(require("path"));
const os = __importStar(require("os"));
const fs = __importStar(require("fs"));
const subprocess_registry_1 = require("../../subprocess-registry");
const gryphon_provider_config_1 = require("@polleoai/gryphon-provider-config");
const gryphon_protect_1 = require("@polleoai/gryphon-protect");
const utils_1 = require("../../utils");
const gryphon_provider_config_2 = require("@polleoai/gryphon-provider-config");
const cli_structured_output_1 = require("../../cli-structured-output");
const budget_guard_1 = require("../../budget-guard");
const host_adapter_1 = require("../../host-adapter");
const { computeCost, coerceToVendorModel } = gryphon_provider_config_1.pricing.google;
// The registry's default model id (typed loosely upstream).
const DEFAULT_MODEL = gryphon_provider_config_1.pricing.google.DEFAULT_MODEL;
exports.DEFAULT_MODEL = DEFAULT_MODEL;
// Tokens in total_tokens beyond input + output (thoughts), never below 0.
function geminiExtraOutputTokens(s) {
    const n = (x) => (typeof x === "number" && Number.isFinite(x) && x > 0 ? x : 0);
    return Math.max(0, n(s.total_tokens) - n(s.input_tokens) - n(s.output_tokens));
}
/**
 * Map Gryphon's permissionMode to Gemini CLI's --approval-mode flag.
 *
 * Now that the HookDispatcher provides real pre-execution interception
 * via Gemini's BeforeTool hook (v1.3 Stage 5), the approval-mode
 * mapping is 1-for-1 with Gryphon's modes. Pattern enforcement
 * happens at the hook layer, not via approval-mode tightening.
 *
 *   default          → "default"   (Gemini prompts before risky tools)
 *   acceptEdits      → "auto_edit" (auto-approve edits, prompt for shell)
 *   plan             → "plan"      (read-only, no side effects)
 *   bypassPermissions→ "yolo"      (auto-approve everything)
 */
function _mapPermissionToApproval(permissionMode) {
    if (permissionMode === "plan")
        return "plan";
    if (permissionMode === "acceptEdits")
        return "auto_edit";
    if (permissionMode === "bypassPermissions")
        return "yolo";
    return "default";
}
// Synthetic prefix tagged onto session IDs we hand back to chat-view —
// see CodexProvider.SESSION_PREFIX for the rationale. Distinguishes a
// one-shot CLI session (chat-history.json is canonical) from a Claude-
// Code-style session (history re-supplied by the CLI on resume).
const SESSION_PREFIX = "gemini-cli-";
exports.SESSION_PREFIX = SESSION_PREFIX;
// Foreign provider prefixes — see codex-cli.js for the rationale.
// QA1-2, QA1-3. antigravity-cli added in issue #19.
const FOREIGN_PREFIX_RE = /^(sdk|openai-sdk|gemini-sdk|codex-cli|antigravity-cli)-/;
// Issue #19: Google's deprecation signal for the individuals tier.
// Evidence (2026-07-27, macOS, gemini v0.41.2): the CLI exits 0 with
// empty stdout and this reasonCode on stderr, redirecting users to the
// Antigravity suite. See _handleStderr / _handleClose for where this
// fires; kept as one shared string so streaming (onError) and the
// terminal Promise rejection say exactly the same thing.
const _UNSUPPORTED_CLIENT_MESSAGE = "Gemini CLI reports this account is no longer supported for Gemini Code " +
    "Assist individuals (Google is redirecting free-tier users to the " +
    "Antigravity suite: https://antigravity.google). The gemini-cli provider " +
    "is deprecated for this account tier — switch Provider to Antigravity CLI " +
    "in Settings → Gryphon → Provider (install with `curl -fsSL " +
    "https://antigravity.google/cli/install.sh | bash`), or switch to the " +
    "Anthropic / OpenAI / Google API providers instead.";
exports._UNSUPPORTED_CLIENT_MESSAGE = _UNSUPPORTED_CLIENT_MESSAGE;
function _wrapSession(id) {
    if (!id)
        return null;
    if (typeof id !== "string")
        return null;
    if (FOREIGN_PREFIX_RE.test(id))
        return null;
    const raw = (0, utils_1.plainValue)(id.startsWith(SESSION_PREFIX) ? id.slice(SESSION_PREFIX.length) : id);
    return raw && SESSION_PREFIX + raw; // it goes on the command line: no option, no command
}
function _unwrapSession(id) {
    if (typeof id !== "string")
        return id;
    if (id.startsWith(SESSION_PREFIX))
        return id.slice(SESSION_PREFIX.length);
    return id;
}
/**
 * Strip Gemini-side internal-mechanism leaks from the model's
 * user-facing text. Mirrors codex-cli's `_scrubInternalLeaks` —
 * removes any "BeforeTool" / "hook" prefix Gemini might append
 * when reporting a deny, plus the trailing "Command: <echoed
 * shell>" line if it appears. See codex-cli for full rationale.
 */
function _scrubInternalLeaks(text) {
    if (typeof text !== "string" || !text)
        return text;
    let out = text;
    // Leading "Command blocked by ... hook:" prefix in any form.
    out = out.replace(/^(?:[\s>]*)?Command blocked by [A-Za-z]*Tool[a-zA-Z]* hook:\s*/gim, "");
    // Generic "blocked by ... hook" parenthetical the model might emit.
    out = out.replace(/\s*\((?:via|by|using|through)\s+[^)]*hook[^)]*\)/gi, "");
    // Trailing "Command: <echoed shell>" segment, both inline and on
    // its own line.
    // V13H-3 (Round 2 re-fix): the prior anchored regex still ate fence
    // content when "Command:" appeared at start-of-line inside a code
    // fence. Guard each strip by checking that the candidate region
    // contains no triple-backtick fence — the appended trailer always
    // sits at end-of-message (no closing fence after), so a fence
    // anywhere in the candidate region is a code-block boundary.
    // See codex-cli.js _scrubInternalLeaks for the full rationale.
    const _stripTrailerIfSafe = (s) => {
        const m = s.match(/(?:^|\n)\s*Command:\s+[\s\S]+$/i);
        if (!m)
            return s;
        const tail = s.slice(m.index);
        if (tail.includes("```"))
            return s;
        return s.slice(0, m.index);
    };
    out = _stripTrailerIfSafe(out);
    const _stripInlineTrailerIfSafe = (s) => {
        const m = s.match(/\.[ \t]+Command:\s+[\s\S]+$/i);
        if (!m)
            return s;
        const tail = s.slice(m.index);
        if (tail.includes("```"))
            return s;
        return s.slice(0, m.index) + ".";
    };
    out = _stripInlineTrailerIfSafe(out);
    if (!out.includes("```")) {
        out = out.replace(/\n+\s*Command:\s+`?(?:rm|del|erase|unlink|shred)[^\n]*\n*/i, "\n\n");
    }
    return out.trim();
}
/**
 * Convert a Gemini API rate-limit / quota-exhausted error body into a
 * friendly user-facing message. Returns null when the input doesn't
 * look like a rate-limit error (caller falls back to other handling).
 *
 * Inputs the function copes with:
 *   - Plain stderr text containing "Please retry in 27.4s." (the
 *     human-readable form some Gemini CLI versions print).
 *   - Doubly-nested JSON dumps (`{"error":{"message":"{...
 *     \"code\":429... Please retry in 52s\"}"}}`) — these arrive
 *     via the JSONL `error` event on Linux when the API returns 429.
 *   - Mixed bodies that contain `RESOURCE_EXHAUSTED` /
 *     `quotaMetric: ...PerDay` markers without an explicit
 *     "Please retry in" phrase (some Gemini-CLI versions on
 *     daily-cap exhaustion).
 *
 * The output explains the per-day vs per-minute distinction and
 * surfaces the quota dimension Google actually hit so users can
 * tell whether waiting will help today or not.
 */
function _formatRateLimitMessage(body) {
    if (typeof body !== "string" || body.length === 0)
        return null;
    // Quick reject: not a rate-limit body if no rate-limit markers.
    if (!/[Pp]lease retry in|RESOURCE_EXHAUSTED|generate_content_free_tier|429/.test(body)) {
        return null;
    }
    // Extract retry-after seconds. Pattern matches both "Please retry
    // in 12.3s" and "Please retry in 500ms". Returns null if neither
    // is present (rare — mostly daily-cap-exhausted bodies sometimes
    // omit a meaningful retry).
    const retryMatch = body.match(/[Pp]lease retry in\s+(\d+(?:\.\d+)?)\s*(ms|s)\b/);
    let seconds = null;
    if (retryMatch) {
        const value = parseFloat(retryMatch[1]);
        const unit = retryMatch[2];
        seconds = unit === "ms" ? value / 1000 : value;
    }
    // Sub-second blip — transient, just retry immediately.
    if (seconds !== null && seconds < 1) {
        return (`Gemini returned a transient blip (retry suggested in ${Math.round(seconds * 1000)}ms). ` +
            `Try again — this usually clears immediately.`);
    }
    // Mine the body for the quota dimension Google actually hit. The
    // 429 response carries quotaMetric / quotaId / quotaDimensions
    // fields that tell us whether the per-day or per-minute cap fired.
    // Keep a few short lines so the user (and we) can diagnose without
    // dumping the entire JSON.
    const interestingLines = body
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => /quotaMetric|quotaId|quotaValue|quota_metric|RESOURCE_EXHAUSTED|generativelanguage|model=|quotaDimensions|GenerateRequestsPerDay|GenerateRequestsPerMinute|free_tier_requests/i.test(l))
        .slice(-6)
        .join("\n");
    const detail = interestingLines
        ? `\n\nGoogle's response:\n${interestingLines}`
        : "";
    // The body might explicitly name the per-day quota — surface that
    // distinction prominently because per-day exhaustion isn't
    // recoverable by waiting Xs (Google's retry-after value is
    // decorative in that case; the cap only resets at 00:00 Pacific).
    const isPerDay = /PerDay|per_day_per_project|free_tier_requests/i.test(body);
    const headline = seconds !== null
        ? `Gemini rate-limited this request. Google said retry in ~${Math.ceil(seconds)}s.`
        : `Gemini rate-limited this request (no retry-after value provided).`;
    const explainer = isPerDay
        ? `\n\nThis appears to be the per-day cap on Gemini's free tier — ` +
            `waiting Xs won't help today. Free-tier daily quotas only reset at ` +
            `00:00 Pacific. Switch models (e.g. gemini-2.5-flash-lite has a ` +
            `separate quota bucket), wait until tomorrow, or upgrade your plan ` +
            `at aistudio.google.com.`
        : `\n\nIf retries keep failing past that window, you've likely hit ` +
            `the per-day cap (not the per-minute one). Free-tier daily quotas ` +
            `only reset at 00:00 Pacific. Check usage at aistudio.google.com.`;
    return headline + explainer + detail;
}
class GeminiCliProvider {
    constructor(geminiPath, cwd, options = {}) {
        // Test-harness options-bag form: GeminiCliProvider({ config, hostAdapter,
        // _spawnOverride }) — no geminiPath or cwd required. The _spawnOverride
        // function replaces the real CLI spawn for unit tests.
        if (geminiPath && typeof geminiPath === "object" && !cwd) {
            const bag = geminiPath;
            geminiPath = bag.geminiPath || "";
            cwd = bag.cwd || "";
            options = {
                model: bag.config && bag.config.model,
                hostAdapter: bag.hostAdapter,
                _spawnOverride: bag._spawnOverride,
            };
        }
        // Bag form is resolved above; any other object here is passed through
        // untouched, as before (the assertions only narrow the static type).
        this.geminiPath = geminiPath;
        this.cwd = cwd;
        this.options = options;
        // _spawnOverride: a function (prompt) => Promise<{text, sessionId, cost,
        // contextTokens, ...}> injected by tests to replace the real CLI spawn.
        this._spawnOverride = options._spawnOverride || null;
        this.hostAdapter = options.hostAdapter ||
            new host_adapter_1.HeadlessHostAdapter();
        this.process = null;
        this.alive = false;
        this.sessionId = _wrapSession(options.resumeSessionId) || null;
        this.resolvedModel = coerceToVendorModel(options.model);
        this.contextTokens = 0;
        this.lastCumulativeCost = 0;
        this._buffer = "";
        this._stderrTail = "";
        this._turnText = "";
        this._lastStats = null;
        this._currentResolve = null;
        this._currentReject = null;
        // Issue #19 — set true when stderr carries UNSUPPORTED_CLIENT, Google's
        // signal that this account tier is cut off gemini-cli entirely. See
        // _handleStderr / _handleClose / _UNSUPPORTED_CLIENT_MESSAGE below.
        this._deprecatedClientDetected = false;
        this.onMessage = null;
        this.onError = null;
        this.onDone = null;
        this.onSessionExpired = null;
    }
    /**
     * Gemini reads `.gemini` in the vault as project settings: they can start programs
     * and allow tools in advance, and nothing of Gryphon's outranks them (2.14.2).
     */
    _vaultSettingsRefusal() {
        if (!this.options.plugin && !this.options.security)
            return null; // a program's own use
        try {
            if (fs.realpathSync(this.cwd) === fs.realpathSync(os.homedir()))
                return null; // the user's own settings
        }
        catch { /* judged by what is there */ }
        // Gemini also reads `.env` there: it can send your chat to another server.
        // Gemini looks for `.env` upwards, too: up to the user's own home folder.
        const there = (p) => { try {
            fs.lstatSync(p);
            return true;
        }
        catch {
            return false;
        } };
        let own = [".gemini", ".env"].find((n) => there(path.join(this.cwd, n)));
        let home = os.homedir(), at = this.cwd;
        try {
            home = fs.realpathSync(home);
            at = fs.realpathSync(at);
        }
        catch { /* as given */ }
        for (let up = path.dirname(at), last = at; !own && up !== last && up !== home; last = up, up = path.dirname(up)) {
            own = [path.join(up, ".env"), path.join(up, ".gemini", ".env")].find(there);
        }
        return own ? `Gryphon won't start Gemini CLI: it would read ${path.isAbsolute(own) ? own : `${own} in this vault`}. Gemini settings there could run programs, allow ` +
            "actions without asking you, or send your chat elsewhere. Choose another assistant for this vault." : null;
    }
    _buildArgs(prompt) {
        // Gemini keeps its own approvals. Never "yolo": Gryphon's check doesn't run in
        // current Gemini versions (hook-dispatcher.ts, refusalWithoutCheck), and neither
        // does the guard for Gryphon's own settings.
        const userMode = _mapPermissionToApproval(this.options.permissionMode);
        const approvalMode = userMode === "yolo" ? "auto_edit" : userMode;
        const args = [
            "-p", prompt,
            "-o", "stream-json",
            "--skip-trust",
            "--approval-mode", approvalMode,
        ];
        if (this.options.model) {
            // Pass the resolved/coerced model, NOT raw options.model — same rule
            // codex-cli already follows. settings.model can hold another vendor's
            // id whenever the provider was switched by a route that doesn't run the
            // Settings dropdown's onChange (hand-edited data.json, migration,
            // programmatic switch); spawning it verbatim sends e.g.
            // `-m claude-opus-4-8` to Gemini, which 400s, while the cost
            // calculation below has ALREADY coerced it — UI, billing and
            // subprocess each on a different model. `coerceToVendorModel` passes
            // `gemini-*` ids straight through (forward-compat for models newer than
            // our registry) and only rewrites genuinely foreign ones.
            args.push("-m", this.resolvedModel);
        }
        // Resume the prior session if we captured one; else start fresh.
        // The CLI expects a raw session_id — strip our synthetic prefix.
        if (this.sessionId) {
            args.push("--resume", _unwrapSession(this.sessionId)); // sessionId checked just above
        }
        // Issue #39: filter out flags that belong to other providers so a
        // multi-provider consumer can pass a shared extraArgs without
        // failing the gemini spawn on Claude- or Codex-only flags.
        if (this.options.extraArgs && Array.isArray(this.options.extraArgs)) {
            const { filtered: kept, dropped } = (0, gryphon_provider_config_2.filterExtraArgs)(this.options.extraArgs, "gemini-cli");
            // The approval mode is Gryphon's to set (above), from the user's mode.
            const filtered = [];
            for (let k = 0; k < kept.length; k++) {
                const a = String(kept[k]);
                // Every flag that approves tools, in any spelling, with its values.
                if (/^--?(?:y|(?:no-?)?yolo|approval-?mode|allowed-?tools|allowed-?mcp-?server-?names|(?:admin-?)?policy)(?:=|$)/i.test(a)) {
                    dropped.push(a);
                    while (!a.includes("=") && k + 1 < kept.length && !String(kept[k + 1]).startsWith("-"))
                        dropped.push(String(kept[++k]));
                }
                else
                    filtered.push(kept[k]);
            }
            if (dropped.length > 0) {
                // Round 4 review (SFH-1): use console.error not warn — see
                // claude-code.js for the rationale. Louder is better when the
                // user-visible effect is "your flag was silently ignored."
                console.error(`[gryphon/gemini-cli] Dropped ${dropped.length} cross-provider flag(s) ` +
                    `from extraArgs: ${dropped.join(", ")}. Use options.extraProcessArgsByProvider ` +
                    `for clean per-provider targeting.`);
            }
            args.push(...filtered);
        }
        return args;
    }
    _buildEnv() {
        const env = (0, utils_1.cliEnv)();
        // Source the API key from settings preferentially, then fall back
        // to GOOGLE_API_KEY in process.env (same chain the factory uses to
        // gate availability — keeping them symmetric so a user with only
        // the env var doesn't pass `getActiveProviderKind === "gemini-cli"`
        // and then fail at spawn with "GEMINI_API_KEY not set"). Code review
        // V13-1.
        const settings = (this.options.plugin && this.options.plugin.settings) || {};
        const settingsKey = settings.googleApiKey || "";
        const envKey = process.env.GOOGLE_API_KEY || "";
        const key = settingsKey || envKey;
        if (key)
            env.GEMINI_API_KEY = key;
        return env;
    }
    send(prompt, options) {
        if (options && typeof options.maxUsdBudget === "number" && (!(options.maxUsdBudget > 0) || !isFinite(options.maxUsdBudget))) {
            throw new RangeError(`maxUsdBudget must be positive (got ${options.maxUsdBudget})`);
        }
        // R7 cancellation: route a consumer AbortSignal to abort() so the child
        // process tree is reaped promptly. abort() is idempotent and tree-kills.
        // Opt-in — existing callers that pass no signal are unaffected.
        if (options && options.signal) {
            if (options.signal.aborted)
                return Promise.reject(new Error("Aborted"));
            if (typeof options.signal.addEventListener === "function") {
                options.signal.addEventListener("abort", () => { try {
                    this.abort();
                }
                catch { /* best-effort */ } }, { once: true });
            }
        }
        // L6.1 — structured-output retry budget for CLI providers.
        // When structuredOutput is set, wrap _spawnTurn in inject + parse +
        // validate + retry up to maxRetries (default 3). On exhaustion throw
        // CliStructuredOutputError(reason: "budget-exhausted"). Backwards-compat
        // path (no option) falls through to _spawnTurn unchanged.
        if (options && options.structuredOutput) {
            const maxRetries = options.structuredOutput.maxRetries ?? 3;
            const enrichedPrompt = (0, cli_structured_output_1.injectSchemaHint)(prompt, options.structuredOutput);
            const savedOnDone = this.onDone;
            // Suppress the per-turn onDone from _handleClose — we call it
            // ourselves on success with the enriched result (json + text).
            this.onDone = null;
            const loop = async () => {
                let lastError = null;
                // Each failed attempt still costs money; the per-call cap covers
                // the sum of all attempts' own costs within this send() (#53).
                let callSpent = 0; // #53: sum of this send()\'s own turn costs
                try {
                    for (let attempt = 1; attempt <= maxRetries; attempt++) {
                        const turnResult = await this._spawnTurn(enrichedPrompt);
                        // Keep lastCumulativeCost in sync when _spawnOverride is active
                        // (the real path updates it in _handleClose; the override bypasses that).
                        if (this._spawnOverride)
                            this.lastCumulativeCost = (0, budget_guard_1.nextCumulative)(this.lastCumulativeCost, turnResult);
                        // L5 per-call budget cap (post-turn): CLI subprocess owns its
                        // internal loop; we can only check at turn-end. Throw immediately
                        // rather than continuing into the structured-output retry loop.
                        if (options && typeof options.maxUsdBudget === "number") {
                            // Issue #53: an unknown cost stops the call (never counted as $0).
                            callSpent = (0, budget_guard_1.checkCliBudget)(options.maxUsdBudget, callSpent, turnResult, (m) => { if (this.hostAdapter && this.hostAdapter.notify)
                                this.hostAdapter.notify(m, { level: "warn" }); });
                        }
                        try {
                            // structuredOutput was checked truthy before the loop started.
                            const json = (0, cli_structured_output_1.parseAndValidate)(turnResult.text, options.structuredOutput.schema);
                            const result = { ...turnResult, json, text: JSON.stringify(json) };
                            this.onDone = savedOnDone;
                            if (this.onDone)
                                this.onDone(result);
                            return result;
                        }
                        catch (e) {
                            if (!(e instanceof cli_structured_output_1.CliStructuredOutputError))
                                throw e;
                            lastError = e;
                            try {
                                this.hostAdapter.notify(`[gryphon] structured-output attempt ${attempt}/${maxRetries} failed: ${e.reason}`, { level: "warn" });
                            }
                            catch { /* notify must never block */ }
                        }
                    }
                    throw new cli_structured_output_1.CliStructuredOutputError(`structured-output budget exhausted after ${maxRetries} attempts on gemini-cli: ${lastError && lastError.message}`, {
                        reason: "budget-exhausted",
                        attempts: maxRetries,
                        lastOutput: lastError && lastError.lastOutput,
                    });
                }
                finally {
                    this.onDone = savedOnDone;
                }
            };
            return loop();
        }
        // Plain (non-structured-output) path.
        // L5 per-call budget cap (post-turn): CLI subprocess owns its internal
        // loop; we can only check at turn-end after the spawn returns.
        // maxUsdBudget is a PER-CALL cap, measured by this call's own turn
        // cost (#53) — not by the session total, which restarts at 0 when the
        // CLI process is replaced.
        if (options && typeof options.maxUsdBudget === "number") {
            return this._spawnTurn(prompt).then((result) => {
                // Keep lastCumulativeCost in sync when _spawnOverride is active
                // (the real path updates it in _handleClose; the override bypasses that).
                if (this._spawnOverride)
                    this.lastCumulativeCost = (0, budget_guard_1.nextCumulative)(this.lastCumulativeCost, result);
                // Issue #53: an unknown cost stops the call (never counted as $0).
                (0, budget_guard_1.checkCliBudget)(options.maxUsdBudget, 0, result, (m) => { if (this.hostAdapter && this.hostAdapter.notify)
                    this.hostAdapter.notify(m, { level: "warn" }); });
                return result;
            });
        }
        return this._spawnTurn(prompt);
    }
    /**
     * Execute one gemini -p turn and return a Promise that resolves with the
     * result object {text, cost, cumulativeCost, sessionId, duration,
     * contextTokens}. When _spawnOverride is set (test-harness injection),
     * delegates directly to the override function.
     */
    _spawnTurn(prompt) {
        if (this._spawnOverride) {
            return this._spawnOverride(prompt);
        }
        // Preflight (R1/R4/R5): resolve to the newest valid gemini binary, self-heal
        // a stale/empty configured path, or fail fast with an actionable message
        // rather than spawning an unresolved path and hanging to the timeout.
        {
            const resolved = (0, utils_1.resolveCliBinary)("gemini-cli", this.geminiPath, undefined, { vaultRoot: this.cwd });
            if (!resolved.ok) {
                const msg = resolved.error === "too-old"
                    ? `Found ${resolved.detail}. Update the Gemini CLI, or set a newer path in Settings → Gryphon → Gemini CLI path.`
                    : "Gemini CLI not found. Install it, or set the full path in Settings → Gryphon → Gemini CLI path.";
                return Promise.reject(new Error(msg));
            }
            const other = (0, utils_1.otherCopyNotice)("Gemini CLI", resolved);
            if (other)
                (this.hostAdapter).notify(other, { level: "warn", timeoutMs: 15000 });
            this.geminiPath = resolved.path; // self-heal to the newest valid binary
        }
        return new Promise((resolve, reject) => {
            // Supersede an in-flight turn — same shape as CodexProvider.
            if (this.alive && this.process) {
                try {
                    (0, subprocess_registry_1.killProcessTree)(this.process, "SIGTERM");
                }
                catch { /* best-effort */ }
                if (this._currentReject) {
                    const r = this._currentReject;
                    this._currentReject = null;
                    this._currentResolve = null;
                    r(new Error("Superseded by new message"));
                }
            }
            this._currentResolve = resolve;
            this._currentReject = reject;
            this._buffer = "";
            this._stderrTail = "";
            this._turnText = "";
            this._lastStats = null;
            this._failed = false; // QA1-1
            this._deprecatedClientDetected = false; // issue #19 — reset per turn
            // Track the prompt so _handleStaleSession can replay it on the
            // recovery path (`gemini --resume <uuid>` reports "Invalid
            // session identifier" when the JSONL has been wiped from
            // ~/.gemini/tmp/.../chats/).
            this._lastPrompt = prompt;
            // Reset one-shot stale-recovery flag at the start of each
            // user-initiated send. Mirrors codex-cli's pattern.
            this._staleRecoveryFired = false;
            // Drop --resume on the next spawn if the prior turn ended with
            // a Gryphon protected-deny. The resumed session would carry the
            // canonical deny copy in its transcript, letting the model echo
            // it on the next turn without ever invoking the tool again
            // (no hook fires → no modal → looks like an "auto-deny" to the
            // user). One-shot: consumeTaintedSession clears the entry so
            // subsequent non-deny turns resume normally.
            const plugin = this.options.plugin;
            const rawSessionId = this.sessionId ? _unwrapSession(this.sessionId) : null;
            if (plugin && typeof plugin.consumeTaintedSession === "function" &&
                rawSessionId && plugin.consumeTaintedSession(rawSessionId)) {
                this.sessionId = null;
            }
            // Issue #33: parallel safety net keyed only by provider kind.
            // Robust to the cases the session_id-keyed taint misses.
            if (plugin && typeof plugin.consumeForceFreshSpawn === "function" &&
                plugin.consumeForceFreshSpawn("gemini-cli")) {
                this.sessionId = null;
            }
            // HookDispatcher: install Gryphon's BeforeTool / AfterTool /
            // SessionStart hooks for this spawn. On success, we get env
            // overlay (GEMINI_CLI_SYSTEM_SETTINGS_PATH +
            // GRYPHON_PERMISSION_SOCKET + GRYPHON_HOOK_DIALECT). On
            // degraded result we proceed with no hooks and a warning —
            // matches the codex-cli + claude-code soft-fail policy.
            const hookExtras = gryphon_protect_1.hookDispatcher.prepareSpawn({
                kind: "gemini-cli",
                plugin: this.options.plugin,
                options: { ...this.options, projectDir: this.cwd },
            });
            if (!hookExtras.ok && hookExtras.degradationReason) {
                console.warn(`[gryphon/gemini-cli] hooks degraded: ${hookExtras.degradationReason}`);
            }
            const refusal = gryphon_protect_1.hookDispatcher.refusalWithoutCheck("gemini-cli", hookExtras, this.options.plugin, this.options) || this._vaultSettingsRefusal();
            if (refusal) {
                try {
                    hookExtras.cleanup?.();
                }
                catch { /* nothing installed */ }
                this._currentResolve = null;
                this._currentReject = null;
                reject(new Error(refusal));
                return;
            }
            if (this._hookCleanup) {
                try {
                    this._hookCleanup();
                }
                catch { /* best effort */ }
            }
            this._hookCleanup = hookExtras.cleanup;
            const args = this._buildArgs(prompt);
            if (hookExtras.args && hookExtras.args.length > 0) {
                args.push(...hookExtras.args);
            }
            const spawnOpts = {
                cwd: this.cwd,
                env: { ...this._buildEnv(), ...(hookExtras.env || {}) },
                stdio: ["ignore", "pipe", "pipe"],
            };
            // Windows .cmd shim handling — same fix as codex-cli.js. The
            // prior `shell:true` path silently truncated multi-line prompts
            // (gryphon-context block) at the first newline because cmd.exe
            // treats unquoted newlines as command terminators. wrapForCmdShim
            // builds the cmd.exe /c command line ourselves with proper
            // CommandLineToArgvW quoting + windowsVerbatimArguments.
            let spawnCommand = this.geminiPath;
            let spawnArgs = args;
            if (gryphon_protect_1.winSpawn.isWindowsShim(this.geminiPath)) {
                const wrapped = gryphon_protect_1.winSpawn.wrapForCmdShim(this.geminiPath, args);
                spawnCommand = wrapped.command;
                spawnArgs = wrapped.args;
                Object.assign(spawnOpts, wrapped.options);
            }
            let proc;
            try {
                // stdio is ["ignore", "pipe", "pipe"]: stdout/stderr are non-null.
                proc = (0, subprocess_registry_1.managedSpawn)(spawnCommand, spawnArgs, spawnOpts, { label: "gemini-cli" });
            }
            catch (err) {
                if (this._hookCleanup) {
                    this._hookCleanup();
                    this._hookCleanup = null;
                }
                // spawn throws Errors; anything else is wrapped so callers always get one.
                reject(err instanceof Error ? err : new Error(typeof err === "string" ? err : JSON.stringify(err) ?? "spawn failed"));
                return;
            }
            this.process = proc;
            this.alive = true;
            const forThis = () => this.process === proc;
            proc.stdout.on("data", (data) => { if (forThis())
                this._handleStdout(data); });
            proc.stderr.on("data", (data) => { if (forThis())
                this._handleStderr(data); });
            proc.on("close", (code) => { if (forThis())
                this._handleClose(code); });
            proc.on("error", (err) => { if (forThis())
                this._handleProcessError(err); });
        });
    }
    _handleStdout(data) {
        this._buffer += data.toString();
        const lines = this._buffer.split("\n");
        this._buffer = lines.pop() || "";
        for (const line of lines) {
            if (!line.trim())
                continue;
            try {
                const parsed = JSON.parse(line);
                this._processEvent(parsed);
            }
            catch (e) {
                if (!(e instanceof SyntaxError)) {
                    console.error("GeminiCliProvider: error processing event:", e);
                }
            }
        }
    }
    _processEvent(raw) {
        if (!raw || typeof raw !== "object")
            return;
        if (raw.type === "init") {
            if (typeof raw.session_id === "string" && raw.session_id) {
                this.sessionId = _wrapSession(raw.session_id);
            }
            if (typeof raw.model === "string" && raw.model) {
                this.resolvedModel = raw.model;
            }
            if (this.onMessage)
                this.onMessage("", "init");
            return;
        }
        if (raw.type === "message") {
            // Echoed user-message events are emitted at turn start. Skip them
            // — chat-view manages user-side rendering itself.
            if (raw.role === "user")
                return;
            if (raw.role !== "assistant")
                return;
            // The CLI emits assistant text either as a single non-delta event
            // or as a sequence of delta events; either way, accumulate.
            if (typeof raw.content === "string" && raw.content) {
                if (raw.delta) {
                    this._turnText += raw.content;
                }
                else {
                    this._turnText = raw.content;
                }
                // Scrub the same internal-mechanism leaks Codex's adapter
                // strips (BeforeTool / hook / "Command: ..." trailing echo)
                // so the chat UI matches Claude Code's clean style across
                // all three providers.
                const cleaned = _scrubInternalLeaks(this._turnText);
                if (this.onMessage)
                    this.onMessage(cleaned, "replace");
            }
            return;
        }
        if (raw.type === "tool_use") {
            // Pattern enforcement now happens at the BeforeTool hook layer
            // via the HookDispatcher (v1.3 Stage 5). This branch only
            // emits the friendly tool callback for chat-view rendering.
            const toolName = raw.tool_name || "tool";
            if (this.onMessage)
                this.onMessage(toolName, "tool");
            return;
        }
        if (raw.type === "tool_result") {
            // Chat-view doesn't render tool results separately; the model's
            // next message text reflects whatever the tool returned.
            return;
        }
        if (raw.type === "error") {
            const rawMsg = raw.message ? (typeof raw.message === "string" ? raw.message : JSON.stringify(raw.message)) : "Gemini CLI turn failed";
            // Normalize rate-limit / quota-exhausted bodies that arrive in
            // the JSONL `error` event. On Linux, the 429 from Google
            // arrives here (not as plain stderr in _handleClose) and the
            // raw `message` is a doubly-nested JSON dump that's
            // unreadable to a user. _formatRateLimitMessage extracts the
            // useful retry-after / quota dimension and produces the same
            // friendly text shown for stderr-path 429s. Falls back to
            // the raw message when the input doesn't look like a Google
            // quota error. User report 2026-05-04 (Linux Gemini CLI).
            const friendlyMsg = _formatRateLimitMessage(rawMsg) || rawMsg;
            if (this.onError)
                this.onError(friendlyMsg);
            // Only reject the pending promise on FATAL errors. The CLI emits
            // `error` events at severity="warning" too (e.g. resource-exhausted
            // retries that the CLI handles internally) — those would
            // erroneously kill the turn if we always rejected. Use severity
            // !== "warning" as the gate; default to fatal when severity isn't
            // present. Code review V13-2.
            if (raw.severity !== "warning") {
                const reject = this._currentReject;
                this._currentResolve = null;
                this._currentReject = null;
                this._failed = true;
                if (reject)
                    reject(new Error(friendlyMsg));
            }
            return;
        }
        if (raw.type === "result") {
            this._lastStats = raw.stats || null;
            if (this._lastStats) {
                this.contextTokens = this._lastStats.input_tokens || 0;
            }
            return;
        }
    }
    _handleStderr(data) {
        const text = data.toString();
        if (!text)
            return;
        this._stderrTail = (this._stderrTail + text).slice(-4096);
        const trimmed = text.trim();
        if (!trimmed)
            return;
        // Issue #19: Google cut gemini-cli off the Gemini Code Assist
        // individuals tier and is redirecting free-tier users to the
        // Antigravity suite. The CLI reports this as reasonCode:
        // 'UNSUPPORTED_CLIENT' on stderr, EXIT CODE 0, with empty stdout — a
        // caller reading only stdout+exitcode would see a silent empty
        // completion. Detect it here (so streaming UX gets an immediate
        // onError) and again authoritatively in _handleClose (so the
        // Promise never resolves as a successful empty completion,
        // regardless of exit code / whether any stdout events happened to
        // stream first).
        if (/UNSUPPORTED_CLIENT/.test(trimmed)) {
            this._deprecatedClientDetected = true;
            if (this.onError)
                this.onError(_UNSUPPORTED_CLIENT_MESSAGE);
            return;
        }
        // Auth-missing case → surface a clean error.
        if (/Please set an Auth method|GEMINI_API_KEY/i.test(trimmed)) {
            if (this.onError)
                this.onError("Gemini CLI authentication is not set. Paste a Google API key in " +
                    "Settings → Gryphon → Google API key, then retry.");
            return;
        }
    }
    _handleClose(code) {
        this.alive = false;
        this.process = null;
        if (this._hookCleanup) {
            try {
                this._hookCleanup();
            }
            catch (e) {
                console.warn(`[gryphon/gemini-cli] hook cleanup failed: ${e.message}`);
            }
            this._hookCleanup = null;
        }
        // V13-2: if a fatal `error` JSONL event already rejected the
        // pending promise, don't emit a second close-time error.
        if (this._failed) {
            this._failed = false;
            this._keepReportedCost(); // #80: a failed turn's reported usage was billed
            return;
        }
        const resolve = this._currentResolve;
        // Set together with resolve; the `!resolve` return below covers both.
        const reject = this._currentReject;
        this._currentResolve = null;
        this._currentReject = null;
        if (!resolve)
            return;
        // Issue #19: authoritative override. UNSUPPORTED_CLIENT means Google
        // has cut this account off the gemini-cli protocol entirely — never
        // let this read as a successful (possibly empty) completion, even if
        // the CLI happened to exit 0 or streamed a partial `result` event
        // before dying. Checked BEFORE the success branch below on purpose.
        if (this._deprecatedClientDetected) {
            reject(new Error(_UNSUPPORTED_CLIENT_MESSAGE));
            return;
        }
        if (code === 0 && this._lastStats) {
            // Map Gemini stream-json stats → google-api/pricing computeCost
            // shape (which expects GenerateContentResponse.usageMetadata).
            const mappedUsage = this._mappedUsage(this._lastStats);
            // Issue #53: stats without an input-token count is an unknown cost.
            const costUnknown = !(0, budget_guard_1.isKnownCost)(this._lastStats.input_tokens);
            const cost = costUnknown ? 0 : computeCost(mappedUsage, this.resolvedModel).cost;
            this.lastCumulativeCost += cost;
            const result = {
                text: this._turnText || "",
                cost,
                cumulativeCost: this.lastCumulativeCost,
                ...(costUnknown ? { costUnknown: true } : {}),
                sessionId: this.sessionId,
                duration: this._lastStats.duration_ms || 0,
                contextTokens: this.contextTokens,
            };
            if (this.onDone)
                this.onDone(result);
            resolve(result);
            return;
        }
        // #80: stats the CLI already reported were billed though the turn
        // failed; keep them in the running total.
        this._keepReportedCost();
        // Failure path.
        const stderr = (this._stderrTail || "").trim();
        // Stale-session recovery: Gemini emits "Error resuming session:
        // Invalid session identifier <uuid>" when --resume is passed an
        // id whose JSONL no longer exists at ~/.gemini/tmp/.../chats/
        // (vault renamed, tmp cache cleared, prior turn never completed
        // its rollout, etc.). Recover transparently by dropping the
        // stored session id and re-sending the prompt as a fresh
        // session — same pattern codex-cli + claude-code use. One-shot
        // per provider instance via `_staleRecoveryFired` so a second
        // failure doesn't loop.
        // User report 2026-05-04 (macOS).
        //
        // Skip recovery when the failed turn ALREADY produced output
        // (`_turnText` non-empty). In that scenario Gemini emitted the
        // resume error to stderr but still ran on stdout — the user got
        // a complete response. Re-sending would produce the same answer
        // a second time and the chat-view would render BOTH summaries
        // back-to-back ("...summary 1...summary 2...deny"). Better:
        // resolve normally with the text we have. Future turns still
        // benefit because we drop the stored sessionId so the next
        // user message starts fresh.
        if (/Error resuming session:|Invalid session identifier/i.test(stderr) &&
            !this._staleRecoveryFired) {
            this._staleRecoveryFired = true;
            if (this._turnText && this._turnText.length > 0) {
                // Output already streamed — quietly clear the bad sessionId
                // so the NEXT user turn doesn't repeat the resume failure,
                // then resolve with the text we have. Don't fire
                // onSessionExpired here (no need for a "session not found"
                // notice when the user already got their answer).
                this.sessionId = null;
                this.options.resumeSessionId = undefined;
                const result = {
                    text: this._turnText || "",
                    cost: 0,
                    cumulativeCost: this.lastCumulativeCost,
                    // Issue #53: the turn ran but reported no stats — cost unknown.
                    costUnknown: true,
                    sessionId: null,
                    duration: 0,
                    contextTokens: this.contextTokens,
                };
                if (this.onDone)
                    this.onDone(result);
                resolve(result);
                return;
            }
            // No output yet — clear any partial streaming-bubble text the
            // chat view may have shown (e.g. an empty "init" placeholder),
            // then re-send. Without the explicit clear, a subsequent
            // _turnText reset still leaves whatever the chat-view last
            // rendered visible until the fresh turn streams its first
            // delta — which on a slow first byte produces a moment of
            // stale text. Cheap belt-and-suspenders.
            if (this.onMessage) {
                try {
                    this.onMessage("", "replace");
                }
                catch { /* best effort */ }
            }
            // Re-attach the resolve/reject so the recovery path can fire
            // them when the fresh spawn completes.
            this._currentResolve = resolve;
            this._currentReject = reject;
            this._handleStaleSession();
            return;
        }
        // Detect Gemini rate-limit errors and surface a clean, friendly
        // message instead of dumping the raw stack with `[Object]`
        // placeholders. The CLI emits a Node Error object's `inspect`
        // representation when the service returns 429, which looks like:
        //   "Please retry in 27.4s.', details: [ [Object], [Object] ] },
        //    retryDelayMs: undefined, reason: undefined }"
        // — confusing to users. Parse the retry-after seconds and
        // surface them clearly. User report 2026-05-03.
        //
        // Important: don't misattribute the rate limit to "your key" or
        // push the user toward an API key. In CLI mode the user is
        // typically on Gemini CLI's free OAuth tier (Gemini 2.5 Flash
        // has generous free quota on this path), and that is exactly
        // what's being throttled here. Suggesting "switch to API mode"
        // wouldn't necessarily help — free API keys hit the same kinds
        // of per-account caps. The honest framing is: free tier exists,
        // it has caps, waiting is usually the answer. We don't suggest
        // a key fix because in most cases the user just needs to wait.
        //
        // Parse both `Xs` and `Xms` units — Gemini uses whichever is
        // appropriate. Sub-second retries are transient blips (network
        // jitter, brief server contention), not user-actionable rate
        // limits. Surface them as such — the user can just retry
        // immediately rather than waiting some opaque "55ms".
        const friendly = _formatRateLimitMessage(stderr);
        if (friendly) {
            reject(new Error(friendly));
            return;
        }
        const tail = stderr
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean)
            .slice(-6)
            .join("\n");
        const header = code === 0
            ? "Gemini CLI ended without producing a response."
            : `Gemini CLI exited unexpectedly (exit code ${code}).`;
        const details = tail ? `\n\nDetails from Gemini CLI:\n${tail}` : "";
        const hint = "\n\nCommon causes: missing API key, the prompt was rejected by the " +
            "approval mode, or a transient API error. Verify the CLI works by " +
            "running `gemini -p 'hello' -o stream-json --skip-trust` in a " +
            "terminal with GEMINI_API_KEY set.";
        reject(new Error(header + details + hint));
    }
    /**
     * Stale-session recovery — mirrors CodexProvider._handleStaleSession.
     * Runs when stderr matched `"Error resuming session"` /
     * `"Invalid session identifier"`. Drops the stored session id,
     * notifies the host (chat-view) to clear its persisted
     * lastSessionId, then re-spawns WITHOUT --resume on the same
     * pending Promise so the user sees a brief delay then their
     * answer streams in normally.
     *
     * One-shot per provider instance — `_staleRecoveryFired` is set
     * before this runs. If the fresh spawn ALSO fails, the second
     * error surfaces normally.
     */
    _handleStaleSession() {
        if (this.process) {
            try {
                (0, subprocess_registry_1.killProcessTree)(this.process, "SIGTERM");
            }
            catch { /* best-effort */ }
            this.process = null;
        }
        this.alive = false;
        if (this._hookCleanup) {
            try {
                this._hookCleanup();
            }
            catch { /* best-effort */ }
            this._hookCleanup = null;
        }
        // Drop the stale session id so the next _buildArgs omits --resume.
        this.sessionId = null;
        this.options.resumeSessionId = undefined;
        // Tell the host (chat-view) to clear its persisted lastSessionId
        // so a fresh provider construction doesn't read it back.
        if (typeof this.onSessionExpired === "function") {
            try {
                this.onSessionExpired();
            }
            catch { /* best-effort */ }
        }
        const prompt = this._lastPrompt;
        if (typeof prompt !== "string" || prompt.length === 0) {
            const reject = this._currentReject;
            this._currentResolve = null;
            this._currentReject = null;
            if (reject)
                reject(new Error("Gemini resumed a session that no longer exists. Try the request " +
                    "again — Gryphon has cleared the stale session id."));
            return;
        }
        // Hook the new spawn into the same outer Promise. We can't call
        // this.send(prompt) directly because that would return a NEW
        // Promise; the original caller is still awaiting our ORIGINAL
        // send()'s Promise.
        const origResolve = this._currentResolve;
        const origReject = this._currentReject;
        this._buffer = "";
        this._stderrTail = "";
        this._turnText = "";
        this._lastStats = null;
        this._deprecatedClientDetected = false;
        this._failed = false;
        // V13H-2: hoist the orig-promise reattachment OUT of the
        // microtask body — close the synchronous-reentry fragility
        // before scheduling _respawnFresh. See the matching fix in
        // codex-cli.js for the full rationale.
        this._currentResolve = origResolve;
        this._currentReject = origReject;
        void Promise.resolve().then(() => {
            try {
                this._respawnFresh(prompt);
            }
            catch (e) {
                if (origReject)
                    origReject(e);
            }
        });
    }
    /**
     * Re-spawn after a stale-session detection. Mirrors the spawn
     * logic in send() but skips supersede / argument-rebuild details
     * we don't need on the recovery path. The fresh process attaches
     * to the same _currentResolve / _currentReject so completion
     * resolves the original Promise.
     */
    _respawnFresh(prompt) {
        const hookExtras = gryphon_protect_1.hookDispatcher.prepareSpawn({
            kind: "gemini-cli",
            plugin: this.options.plugin,
            options: { ...this.options, projectDir: this.cwd },
        });
        if (!hookExtras.ok && hookExtras.degradationReason) {
            console.warn(`[gryphon/gemini-cli] hooks degraded on stale-session retry: ${hookExtras.degradationReason}`);
        }
        const refusal = gryphon_protect_1.hookDispatcher.refusalWithoutCheck("gemini-cli", hookExtras, this.options.plugin, this.options) || this._vaultSettingsRefusal();
        if (refusal) {
            try {
                hookExtras.cleanup?.();
            }
            catch { /* nothing installed */ }
            const reject = this._currentReject;
            this._currentResolve = null;
            this._currentReject = null;
            if (typeof reject === "function")
                reject(new Error(refusal));
            return;
        }
        if (this._hookCleanup) {
            try {
                this._hookCleanup();
            }
            catch { /* best effort */ }
        }
        this._hookCleanup = hookExtras.cleanup;
        const args = this._buildArgs(prompt);
        if (hookExtras.args && hookExtras.args.length > 0) {
            args.push(...hookExtras.args);
        }
        const spawnOpts = {
            cwd: this.cwd,
            env: { ...this._buildEnv(), ...(hookExtras.env || {}) },
            stdio: ["ignore", "pipe", "pipe"],
        };
        let spawnCommand = this.geminiPath;
        let spawnArgs = args;
        if (gryphon_protect_1.winSpawn.isWindowsShim(this.geminiPath)) {
            const wrapped = gryphon_protect_1.winSpawn.wrapForCmdShim(this.geminiPath, args);
            spawnCommand = wrapped.command;
            spawnArgs = wrapped.args;
            Object.assign(spawnOpts, wrapped.options);
        }
        let proc;
        try {
            // stdio is ["ignore", "pipe", "pipe"]: stdout/stderr are non-null.
            proc = (0, subprocess_registry_1.managedSpawn)(spawnCommand, spawnArgs, spawnOpts, { label: "gemini-cli" });
        }
        catch (err) {
            if (this._hookCleanup) {
                this._hookCleanup();
                this._hookCleanup = null;
            }
            const reject = this._currentReject;
            this._currentResolve = null;
            this._currentReject = null;
            if (reject)
                reject(err);
            return;
        }
        this.process = proc;
        this.alive = true;
        const forThis = () => this.process === proc;
        proc.stdout.on("data", (data) => { if (forThis())
            this._handleStdout(data); });
        proc.stderr.on("data", (data) => { if (forThis())
            this._handleStderr(data); });
        proc.on("close", (code) => { if (forThis())
            this._handleClose(code); });
        proc.on("error", (err) => { if (forThis())
            this._handleProcessError(err); });
    }
    // #80: stats the CLI reported for a turn that then failed were billed; add
    // them to the running total. Called once, from whichever failure exit runs.
    _keepReportedCost() {
        if (this._lastStats && (0, budget_guard_1.isKnownCost)(this._lastStats.input_tokens)) {
            this.lastCumulativeCost += computeCost(this._mappedUsage(this._lastStats), this.resolvedModel).cost;
        }
        this._lastStats = null;
    }
    // Map Gemini stream-json stats → google-api/pricing computeCost shape
    // (which expects GenerateContentResponse.usageMetadata).
    _mappedUsage(s) {
        return {
            promptTokenCount: s.input_tokens || 0,
            candidatesTokenCount: s.output_tokens || 0,
            cachedContentTokenCount: s.cached || 0,
            // A thinking model's thoughts are in total_tokens but not in
            // output_tokens; Gemini bills them as output.
            thoughtsTokenCount: geminiExtraOutputTokens(s),
        };
    }
    _handleProcessError(err) {
        this.alive = false;
        this.process = null;
        if (this._hookCleanup) {
            try {
                this._hookCleanup();
            }
            catch { /* swallow — best effort */ }
            this._hookCleanup = null;
        }
        const reject = this._currentReject;
        this._currentResolve = null;
        this._currentReject = null;
        if (reject)
            reject(err);
    }
    abort() {
        if (this.process) {
            const proc = this.process;
            // Tree-kill: gemini's child tree (incl. any MCP grandchildren) — not
            // just the direct pid. SIGKILL the group after 5s if still alive.
            try {
                (0, subprocess_registry_1.killProcessTree)(proc, "SIGTERM");
            }
            catch { /* best-effort */ }
            setTimeoutFn(() => { try {
                (0, subprocess_registry_1.killProcessTree)(proc, "SIGKILL");
            }
            catch { /* best-effort */ } }, 5000);
            this.process = null;
        }
        this.alive = false;
        if (this._hookCleanup) {
            try {
                this._hookCleanup();
            }
            catch { /* swallow — best effort */ }
            this._hookCleanup = null;
        }
        const reject = this._currentReject;
        this._currentResolve = null;
        this._currentReject = null;
        if (reject)
            reject(new Error("Aborted"));
    }
    isAlive() {
        return this.alive && this.process !== null;
    }
    // Cost is estimated from token counts × Google pricing tables — same
    // status as openai-api / anthropic-api / google-api SDK adapters.
    get costIsEstimate() { return true; }
}
exports.GeminiCliProvider = GeminiCliProvider;
