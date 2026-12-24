"use strict";
/**
 * AntigravityCliProvider — implements the LLMProvider contract via the
 * Google Antigravity CLI (`agy`). Each `send()` spawns a fresh
 * `agy -p ... --output-format stream-json --dangerously-skip-permissions`
 * process, parses its JSONL event stream to EOF, and resolves with the
 * final result.
 *
 * Why this provider exists (issue #19): Google cut the `gemini` CLI off
 * the Gemini Code Assist individuals tier (2026-06-18 for Pro/Ultra,
 * 2026-07-27 evidence shows the same shutdown reaching individuals) and
 * is redirecting free-tier users to the Antigravity suite, which ships
 * its own CLI. GeminiCliProvider now detects the resulting
 * `UNSUPPORTED_CLIENT` failure and points users here.
 *
 * One-shot per turn (like CodexProvider/GeminiCliProvider, unlike
 * claude-code's persistent stdin loop).
 *
 * CORRECTION (2026-07-28): the original issue #19 implementation was
 * written without access to a real `agy` binary and assumed its flags
 * and event stream mirrored gemini-cli's. That assumption was WRONG,
 * verified live against a real, authenticated `agy` v1.1.8 install:
 *   - `--yes` and `--no-color` do not exist (`agy --help` lists neither);
 *     passing them exits 2 with usage text on stderr, so every single
 *     call under the old code failed outright.
 *   - `-o` is not a valid short form of `--output-format` (only `-p`,
 *     `-i`, `-c` have short aliases); `-m` is likewise not a valid short
 *     form of `--model`.
 *   - `--resume <id>` does not exist; the real resume flag is
 *     `--conversation <id>`.
 *   - The event stream shape is entirely different from gemini-cli's —
 *     see below. This provider now parses the REAL shape.
 * The wrong flags and wrong event shape are fixed below; behavior,
 * error handling, and the outward send()/cost/session contract are
 * otherwise unchanged.
 *
 * Auth: unlike gemini-cli (API-key-in-env), Antigravity docs describe
 * silent keyring auth on local machines or an OAuth flow for remote/SSH
 * sessions, handled entirely by the CLI itself (mirrors codex-cli's
 * `codex login` model) — Gryphon never touches credentials here. Live
 * testing only exercised an ALREADY-authenticated CLI; the exact
 * unauthenticated-invocation behavior (e.g. whether it prints an OAuth
 * URL and hangs, or fails fast) remains UNVERIFIED against a real run —
 * `_handleStderr`'s auth-missing regex below is still a best-effort
 * guess, not a confirmed error string.
 *
 * Sandbox / approval: no documented per-call approval-mode flag exists
 * for `agy` (unlike gemini's `--approval-mode`), so this provider always
 * passes `--dangerously-skip-permissions` (verified real flag name,
 * confirmed via `init.permission_mode: "always-proceed"` on a live
 * response vs `"request-review"` without it) to auto-approve — the
 * alternative is a headless hang waiting on interactive confirmation.
 * Gryphon's PreToolUse hook IS the enforcement layer here (adapter:
 * `packages/protect/src/hook-adapters/antigravity-cli.ts`). Verified live
 * against agy v1.1.8: a hook `deny` hard-blocks the tool even with
 * `--dangerously-skip-permissions` set, which is what makes auto-approve
 * safe to pass. Note that agy treats a CRASHED hook as allow, so the
 * adapter bakes the hook env into the command rather than relying on spawn
 * inheritance — see its header.
 *
 * Known sharp edges (issue #19, carried into this implementation):
 *   - Headless reliability is not yet solid upstream. A community
 *     wrapper, agy-headless (https://gist.github.com/allahsan/
 *     a9a9e9c8a49aecede67ce974e64ef3cf), works around stdin hangs and
 *     silent stdout/stderr by reading results out of `agy`'s
 *     conversation SQLite store. Upstream antigravity-cli#7
 *     (https://github.com/google-antigravity/antigravity-cli/issues/7)
 *     tracks emitting per-conversation IDs for headless callers.
 *     `--conversation <id>` resume IS confirmed to work against the real
 *     CLI (verified live: a second `-p` call with `--conversation
 *     <conversation_id>` from a prior turn's `result` event continued
 *     the same conversation, with step_index continuing from where the
 *     prior turn left off) — this is no longer speculative.
 *   - Effort: agy 1.5.9 (self-updated 2026-11-16) names effort in the model
 *     id (`gemini-3.8-flash-low|medium|high`; agy 1.5.25:
 *     `gemini-4-hydrogen-low|medium|high|xhigh`) and REJECTS `--effort` for
 *     those models ("--effort is not supported for model ..."); earlier agy
 *     required `--effort` with bare Gemini ids, and always rejected it for
 *     Claude ids. `_buildArgs` therefore never sends `--effort`: a registry
 *     model goes out as agy's suffixed id for `options.effort`
 *     (pricing.google.antigravityCliSpawnModel), and an id in agy's own
 *     vocabulary passes through untouched. scripts/cli-catalog-check.ts
 *     checks every id sent against `agy models` at release.
 *   - Free-tier quota limits are not published.
 *   - A hard client-side timeout (`_watchdog` below) guards against the
 *     documented stdin-hang failure mode — this provider does NOT rely
 *     solely on the host's outer connection timeout, because that surfaces
 *     a generic "no response" message rather than this provider's
 *     specific, actionable one.
 *
 * Event stream (JSONL on stdout, VERIFIED live against `agy` v1.1.8,
 * authenticated, `--output-format stream-json`). Nothing below is
 * inferred or ported from gemini-cli — every shape was observed from a
 * real invocation:
 *
 *   { event: "init", conversation_id, init: { cwd, tools: [...],
 *     permission_mode: "request-review"|"always-proceed" } }
 *     — first line of every turn. No `model` field is present (unlike
 *     gemini-cli's init event), so this provider cannot learn the
 *     resolved model from the stream; `resolvedModel` stays whatever
 *     `coerceToAntigravityCliModel(options.model)` produced at construction.
 *
 *   { event: "step_update", step_update: { conversation_id, step_index,
 *     state: "ACTIVE"|"DONE", step_type, text_delta?, tool_name?,
 *     tool_info?, duration_seconds?, usage? } }
 *     — the bulk of the stream. `step_type` observed values:
 *       - "user_input"     — echo of the prompt; no text, ignored.
 *       - "unknown"        — a fast (~0.5ms) internal bookkeeping step
 *                            with no payload; ignored.
 *       - "agent_response" — carries the assistant's visible text via
 *                            `text_delta`, split across an ACTIVE event
 *                            (partial delta, e.g. "OK") and a DONE event
 *                            for the SAME step_index (the trailing delta,
 *                            e.g. "\n", plus `usage`). Deltas are
 *                            INCREMENTAL — concatenating every
 *                            `text_delta` seen (in arrival order) across
 *                            ALL agent_response step_updates in a turn
 *                            reconstructs the exact final text (confirmed
 *                            byte-for-byte against the terminal `result`
 *                            event's `response` field in every probe run,
 *                            including a multi-step tool-use turn).
 *       - "tool"           — a tool invocation. ACTIVE carries
 *                            `tool_name` + `tool_info.parameters`; DONE
 *                            (same step_index) adds `tool_info.output`.
 *                            No `text_delta`.
 *       - "checkpoint"     — periodic internal step with `usage` but no
 *                            text; ignored.
 *       - "system_message" / "finish" — observed on multi-turn/
 *                            structured-output runs, no payload beyond
 *                            state; ignored.
 *
 *   { event: "result", result: { conversation_id, status: "SUCCESS"|
 *     "ERROR", response, error?, duration_seconds, num_turns, usage:
 *     { input_tokens, output_tokens, thinking_tokens, cache_read_tokens,
 *     total_tokens }, structured_output?, json_schema? } }
 *     — always the LAST stdout line. On "SUCCESS", `response` is the
 *     complete final text (authoritative — used to override the
 *     step_update-accumulated text as a belt-and-suspenders check).
 *     On "ERROR" (verified live via an invalid --model probe), `response`
 *     is empty and `error` carries a human-readable message; the process
 *     also exits non-zero (observed: exit 1). Unlike gemini-cli's
 *     `error` event, there is no separate mid-stream error event and no
 *     severity/warning concept — the terminal `result.status` is the
 *     only fatal/non-fatal signal this CLI emits.
 *
 * `usage` field names differ from gemini-cli's `stats`: `cached` becomes
 * `cache_read_tokens`, and `thinking_tokens` is a new field gemini-cli's
 * `stats` shape doesn't have. Thinking is billed at the output rate and is
 * NOT inside `output_tokens` (agy prints total = input + output + thinking),
 * so it is priced as computeCost's thoughtsTokenCount, together with any
 * other tokens `total_tokens` holds beyond input + output.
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
exports.DEFAULT_HARD_TIMEOUT_MS = exports.DEFAULT_MODEL = exports.SESSION_PREFIX = exports.AntigravityCliProvider = void 0;
exports._wrapSession = _wrapSession;
exports._unwrapSession = _unwrapSession;
exports._scrubInternalLeaks = _scrubInternalLeaks;
// These run in both the Obsidian renderer and headless Node paths (CLI probes,
// passive backend, hook/IPC subprocess) where `window` is unavailable, so bind
// the ambient timer global to a module-local. obsidianmd/prefer-window-timers
// accepts timer names that resolve to a local binding; window.* would throw in
// the headless paths.
const setTimeoutFn = setTimeout;
const clearTimeoutFn = clearTimeout;
const fs = __importStar(require("fs"));
const os = __importStar(require("os"));
const path = __importStar(require("path"));
const subprocess_registry_1 = require("../../subprocess-registry");
const gryphon_provider_config_1 = require("@polleoai/gryphon-provider-config");
const gryphon_protect_1 = require("@polleoai/gryphon-protect");
const launcher_refusal_text_1 = require("../../launcher-refusal-text");
const utils_1 = require("../../utils");
const gryphon_protect_2 = require("@polleoai/gryphon-protect");
const gryphon_provider_config_2 = require("@polleoai/gryphon-provider-config");
const cli_structured_output_1 = require("../../cli-structured-output");
const budget_guard_1 = require("../../budget-guard");
const host_adapter_1 = require("../../host-adapter");
const { computeCost, coerceToAntigravityCliModel, antigravityCliSpawnModel } = gryphon_provider_config_1.pricing.google;
// The registry's default model id (typed loosely upstream).
const DEFAULT_MODEL = gryphon_provider_config_1.pricing.google.DEFAULT_MODEL;
exports.DEFAULT_MODEL = DEFAULT_MODEL;
// Tokens billed at the output rate besides output_tokens: thinking, or more if
// total_tokens counts more than input + output + thinking. Never below 0.
function agyExtraOutputTokens(u) {
    const n = (x) => (typeof x === "number" && Number.isFinite(x) && x > 0 ? x : 0);
    return Math.max(n(u.thinking_tokens), n(u.total_tokens) - n(u.input_tokens) - n(u.output_tokens));
}
// Default hard client-side timeout for a single `agy` turn. Antigravity's
// documented sharp edge is a headless stdin hang with silent stdout/stderr
// (issue #19 "Known sharp edges") — without an internal watchdog, that
// hang would only surface via the HOST's outer connection timeout (often
// 90-180s) with a generic "no response" message that gives the user no
// actionable signal. 60s is generous for a trivial completion while still
// firing well before a typical host connection timeout, so the user sees
// THIS provider's specific, actionable message first. Overridable per-spawn
// via `options.antigravityTimeoutMs` (e.g. for a longer-running agentic turn).
const DEFAULT_HARD_TIMEOUT_MS = 60000;
exports.DEFAULT_HARD_TIMEOUT_MS = DEFAULT_HARD_TIMEOUT_MS;
// Synthetic prefix tagged onto session IDs we hand back to chat-view — see
// CodexProvider.SESSION_PREFIX for the rationale. Distinguishes a one-shot
// CLI session (chat-history.json is canonical) from a Claude-Code-style
// session (history re-supplied by the CLI on resume).
const SESSION_PREFIX = "antigravity-cli-";
exports.SESSION_PREFIX = SESSION_PREFIX;
// Foreign provider prefixes — see codex-cli.ts for the rationale.
const FOREIGN_PREFIX_RE = /^(sdk|openai-sdk|gemini-sdk|codex-cli|gemini-cli)-/;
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
/**
 * Model ids that unambiguously belong to another vendor. Kept deliberately
 * narrow: `agy` has its own model vocabulary we have only partly observed
 * (`gemini-3.6-flash-high` and `auto` seen live, neither in our registry), so
 * anything not provably foreign is forwarded untouched rather than rewritten.
 */
const FOREIGN_MODEL_RE = /^(claude[-.]|gpt[-.]|o[1-9][-.]?|anthropic[/.]|openai[/.])/i;
function _unwrapSession(id) {
    if (typeof id !== "string")
        return id;
    if (id.startsWith(SESSION_PREFIX))
        return id.slice(SESSION_PREFIX.length);
    return id;
}
/**
 * Strip Antigravity-side internal-mechanism leaks from the model's
 * user-facing text. Mirrors gemini-cli's `_scrubInternalLeaks` /
 * codex-cli's copy. Load-bearing now that this provider has a real hook
 * adapter: a PreToolUse deny surfaces Gryphon's reason to the model, and
 * without this scrub the model echoes the mechanism vocabulary back to the
 * user (see `feedback_public_release_wording`).
 */
function _scrubInternalLeaks(text) {
    if (typeof text !== "string" || !text)
        return text;
    let out = text;
    out = out.replace(/^(?:[\s>]*)?Command blocked by [A-Za-z]*Tool[a-zA-Z]* hook:\s*/gim, "");
    out = out.replace(/\s*\((?:via|by|using|through)\s+[^)]*hook[^)]*\)/gi, "");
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
/** R44 D1: a user-facing cause; the raw reason is logged by the dispatcher. */
function _plainAgyCause(reason) {
    const r = String(reason || "");
    const refusal = (0, launcher_refusal_text_1.launcherRefusalText)(r);
    if (refusal)
        return refusal.cause;
    if (/ipc server/i.test(r))
        return "Gryphon's approval service isn't running";
    if (/aren't Gryphon's own/i.test(r))
        return "the check files in Gryphon's plugin folder aren't this version's; delete its `hooks` folder if you don't know where it comes from";
    if (/plugin dir|hook scripts/i.test(r))
        return "this install of Gryphon is missing it";
    if (/store-guard script/i.test(r))
        return "Gryphon couldn't write to its settings folder";
    if (/node binary/i.test(r))
        return "Node.js wasn't found on this computer";
    if (/hooks\.json|couldn't install|returned null|threw/i.test(r))
        return "Gryphon couldn't add its check to Antigravity's hook settings";
    return "Gryphon couldn't set its check up";
}
/** QA P2-1/P2-2: the fix that matches the cause. */
function _agyFix(reason, repairable = true) {
    if (!repairable)
        return "Choose another assistant.";
    const r = String(reason || "");
    const refusal = (0, launcher_refusal_text_1.launcherRefusalText)(r);
    if (refusal)
        return refusal.fix;
    if (/ipc server/i.test(r))
        return "Restart Obsidian so Gryphon's approval service starts again.";
    if (/plugin dir|hook scripts/i.test(r))
        return "Choose another assistant.";
    if (/node binary/i.test(r))
        return "Install Node.js (or add it to your PATH), then restart Obsidian.";
    if (/store-guard script/i.test(r))
        return "Make Gryphon's settings folder writable, then start a new chat.";
    return "Check that Antigravity's hook settings file (~/.gemini/config/hooks.json) is valid and writable, then start a new chat.";
}
class AntigravityCliProvider {
    constructor(antigravityPath, cwd, options = {}) {
        // Test-harness options-bag form: AntigravityCliProvider({ config, hostAdapter,
        // _spawnOverride }) — no antigravityPath or cwd required. The _spawnOverride
        // function replaces the real CLI spawn for unit tests.
        if (antigravityPath && typeof antigravityPath === "object" && !cwd) {
            const bag = antigravityPath;
            antigravityPath = bag.antigravityPath || "";
            cwd = bag.cwd || "";
            options = {
                model: bag.config && bag.config.model,
                hostAdapter: bag.hostAdapter,
                _spawnOverride: bag._spawnOverride,
            };
        }
        // Bag form is resolved above; any other object here is passed through
        // untouched, as before (the assertions only narrow the static type).
        this.antigravityPath = antigravityPath;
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
        // Antigravity is the Gemini-based Antigravity suite (per issue #19),
        // so it reuses the google pricing table — but NOT the plain Gemini
        // coercion: registry ids agy rejects (gemini-3.5-flash-lite,
        // gemini-3.1-pro-preview) coerce to the agy default.
        this.resolvedModel = coerceToAntigravityCliModel(options.model);
        this.contextTokens = 0;
        this.lastCumulativeCost = 0;
        this._buffer = "";
        this._stderrTail = "";
        this._turnText = "";
        this._lastResult = null;
        this._currentResolve = null;
        this._currentReject = null;
        this._watchdog = null;
        this.onMessage = null;
        this.onError = null;
        this.onDone = null;
        this.onSessionExpired = null;
    }
    /**
     * The model id to actually spawn with.
     *
     * `settings.model` can hold another vendor's id: the Settings dropdown
     * auto-corrects on change, but any route that doesn't run that handler (a
     * hand-edited data.json, a migration, a programmatic switch) leaves it
     * stale. Spawning it verbatim made `agy` fail on an id that the cost
     * calculation had ALREADY coerced via `resolvedModel` — the UI, the billing
     * and the subprocess each believed a different model was in use.
     *
     * Only provably-foreign ids are rewritten; `agy`'s own vocabulary passes
     * through so a new Antigravity model works without a Gryphon update.
     *
     * Surfaced by the end-to-end test `07-antigravity-reachable`, which selected the
     * provider without going through the dropdown and left a Claude id behind.
     * NOTE: `gemini-cli.ts:317` has the identical raw-spawn shape — logged as a
     * follow-up, not changed here (its hook-spawn spec is skipped in the VM
     * image, so it has no E2E cover for a behaviour change).
     */
    _modelForSpawn() {
        const raw = this.options.model;
        if (!raw)
            return null;
        // Registry ids go through the agy coercion (resolvedModel), then become
        // agy's effort-suffixed id; anything else is agy's own vocabulary and is
        // forwarded untouched.
        if (FOREIGN_MODEL_RE.test(String(raw)) || gryphon_provider_config_1.registry.isKnownModel(String(raw))) {
            return antigravityCliSpawnModel(this.resolvedModel, this.options.effort);
        }
        return raw;
    }
    /**
     * Decide whether this spawn may auto-approve, and whether a failure to
     * install the guardrail should stop it outright.
     *
     * Three cases, which are genuinely different and must not be collapsed:
     *
     *  - NO PLUGIN CONTEXT (headless probes, unit tests). There is no IPC
     *    server to gate against and no user session at risk. Spawn, but never
     *    with auto-approve — a probe does not need it and must not have it.
     *
     *  - PROTECTED MODE OFF. The user deliberately turned the guardrail off.
     *    Gryphon's two axes are independent by design: permission modes are
     *    convenience, protected-path rules are the guardrail, and disabling
     *    the latter is a supported choice. Refusing here would override the
     *    user's own decision, so auto-approve stands. Since #30 the spawn
     *    still carries the store-guard hook (`hookExtras.ok`, mode
     *    "store-guard-only"); if that couldn't install, the chat view's
     *    turn-end check still undoes changes to Gryphon's own settings.
     *
     *  - PROTECTED MODE ON, GUARDRAIL FAILED TO INSTALL. The user asked to be
     *    protected and we could not deliver it. This is the case that shipped
     *    twice — 2.9.0 with no adapter, 2.9.1/2.9.2 on Windows where the hook
     *    installed but its command could not execute — and both times it was a
     *    console.warn nobody reads while auto-approve stayed on. Refuse, so
     *    the next occurrence is visible instead of silent.
     */
    /** Whether this install and this host could run Gryphon's check at all; if not, no repair is worth naming. */
    _checkCanRun() {
        const plugin = this.options?.plugin;
        return !!plugin && plugin.ipcServer !== undefined && !gryphon_protect_1.hookDispatcher.checkFilesMissing(plugin);
    }
    /** Whether the host's code, not the user, decided Protected Mode: then "turn it on" is no help. */
    _hostSetsProtection() {
        const o = this.options?.securityOverrides;
        const source = this.options?.security?.source;
        return (!!o && o.protectedMode !== undefined) || (!!source && source.protectedMode === "override");
    }
    /**
     * `agy` runs hooks, MCP servers and plugins named in the vault, or in a folder above
     * it, without asking (seen live with 1.6.3), beside Gryphon's own check. Its folders
     * may hold what is known to be text for the model; anything else refuses, so a file
     * nobody here has heard of does, too. The user's own settings in their home are theirs.
     */
    _vaultSettingsRefusal() {
        if (!this.options?.plugin && !this.options?.security)
            return null; // a program's own use
        const text = (name) => /^(skills|rules|workflows|\.ds_store|[^.].*\.md)$/i.test(name);
        let home = os.homedir(), at = this.cwd;
        try {
            home = fs.realpathSync(home);
            at = fs.realpathSync(at);
        }
        catch { /* as given */ }
        for (let dir = at, last = ""; dir !== last && dir !== home; last = dir, dir = path.dirname(dir)) {
            for (const own of [".agents", ".agent", "_agents", "_agent"]) {
                const folder = path.join(dir, own);
                let what;
                try {
                    fs.lstatSync(folder);
                }
                catch {
                    continue;
                }
                try {
                    what = fs.readdirSync(folder).sort().find((n) => !text(n));
                }
                catch {
                    what = "";
                } // can't be read: not known to be text
                if (what === undefined)
                    continue;
                return `Gryphon won't start Antigravity: it could run what is in ${dir === at ? `${path.join(own, what)} in this vault` : path.join(folder, what)}. Hooks, servers and plugins ` +
                    "there start programs without asking you. Remove it if you don't know it, or choose another assistant for this vault.";
            }
        }
        return null;
    }
    _autoApproveDecision(hookExtras) {
        const plugin = this.options?.plugin;
        // A program that passes neither a host nor security values never asked for
        // Gryphon's protection. One that passes either did.
        if (!plugin && !this.options?.security) {
            return { autoApprove: false, refuse: false, message: "" };
        }
        // R43-7: a store-guard FALLBACK (Protected Mode on, full checks down)
        // only stops writes to Gryphon's own settings — not enough to run agy
        // with every tool auto-approved under Protected Mode.
        // Only the full check, by name, may stand in for agy's own approvals: it is
        // the only one that sees every call. (Through 2.14.1 the settings guard that
        // runs with Protected Mode off counted too, so agy acted unasked, in Plan as well.)
        if (hookExtras?.ok && hookExtras.mode === "full") {
            return { autoApprove: true, refuse: false, message: "" };
        }
        // Issue #29: the spawn's security snapshot, never the vault's data.json.
        const protectedOff = (0, gryphon_protect_2.securityInputsOf)({ security: this.options?.security, plugin }).protectedMode === false;
        if (protectedOff) {
            // Nobody can ask here, and agy doesn't hold back by itself: started
            // without a terminal and with its own approvals on, 1.6.3 still ran a
            // command that writes a file (seen live). So only YOLO, the user's choice
            // not to be asked.
            if (this.options?.permissionMode !== "bypassPermissions") {
                return { autoApprove: false, refuse: true, message: "Gryphon won't start Antigravity here: Protected Mode is off, so nobody can ask you before it changes files or runs " +
                        "commands. " + (this._hostSetsProtection() || !this._checkCanRun() ? "Pick" : "Turn Protected Mode on, or pick") + " YOLO if you accept that nothing asks, dangerous commands included." };
            }
            // Protected Mode off still keeps the store guard. Run without it only
            // when Node.js is missing (nothing could restore it); a guard that
            // failed for any other reason — e.g. a hooks.json corrupted by the
            // assistant itself — must not leave agy auto-approving unguarded.
            if (!hookExtras?.degradationReason || hookExtras.degradationReason === "no node binary found") {
                return { autoApprove: true, refuse: false, message: "" };
            }
            return {
                autoApprove: false,
                refuse: true,
                message: "Gryphon won't start Antigravity without the check that protects Gryphon's own security settings " +
                    `(${_plainAgyCause(hookExtras.degradationReason)}). ${_agyFix(hookExtras.degradationReason)}`,
            };
        }
        // QA P2-1: plain words — Antigravity can't ask before each action, so
        // Gryphon's check is the only thing protecting your files.
        return {
            autoApprove: false,
            refuse: true,
            message: "Gryphon won't start Antigravity without its safety check: Antigravity can't ask you before " +
                "each action, so this check is what protects your files in Protected Mode " +
                `(${_plainAgyCause(hookExtras?.degradationReason)}). ${_agyFix(hookExtras?.degradationReason, this._checkCanRun())}` +
                // Review: a launcher problem in the user folder or Node.js path also
                // stops the check that runs with Protected Mode off — don't send the
                // user from one refusal to another. A vault-path problem doesn't
                // (that check doesn't live in the vault), so it keeps the option.
                (this._hostSetsProtection() || (0, launcher_refusal_text_1.launcherRefusalText)(hookExtras?.degradationReason) && !/short name: vault\)/.test(String(hookExtras?.degradationReason))
                    ? ""
                    : " Or turn off Protected Mode in Settings and pick YOLO, if you accept that nothing asks."),
        };
    }
    /**
     * @param autoApprove pass `--dangerously-skip-permissions`. Defaults to
     *   true for callers that predate the guardrail coupling; the spawn path
     *   passes it explicitly. See `_autoApproveDecision`.
     */
    _buildArgs(prompt, autoApprove = true) {
        // No documented per-call approval-mode flag exists for `agy` (unlike
        // gemini's `--approval-mode`). `--dangerously-skip-permissions`
        // (verified real flag name — `agy --help` has no `--yes`/`--no-color`
        // at all) auto-approves so a headless spawn never blocks waiting on
        // an interactive confirmation prompt. `--output-format stream-json`
        // is the verified long-form flag (`-o` is not a valid short alias —
        // only `-p`/`-i`/`-c` have short forms per `agy --help`).
        //
        // The flag is CONDITIONAL: it is the whole reason a PreToolUse hook is
        // load-bearing here, so it must never be emitted into a spawn that has
        // no working guardrail behind it.
        const args = [
            "-p", prompt,
            "--output-format", "stream-json",
        ];
        if (autoApprove)
            args.push("--dangerously-skip-permissions");
        const spawnModel = this._modelForSpawn();
        if (spawnModel) {
            // `-m` is not a valid short form (verified: errors "flags provided
            // but not defined: -m") — the real flag is `--model`. Effort is part
            // of the model id; `--effort` is never sent (header "Known sharp
            // edges": agy 1.5.9 rejects it).
            args.push("--model", spawnModel);
        }
        // Resume the prior conversation if we captured one; else start fresh.
        // `--conversation <id>` is the verified real resume flag (`--resume`
        // does not exist on this CLI) — confirmed live: a second `-p` call
        // with `--conversation <id>` continued the same conversation with
        // step_index picking up where the prior turn left off.
        if (this.sessionId) {
            args.push("--conversation", _unwrapSession(this.sessionId)); // sessionId checked just above
        }
        // Issue #39-style cross-provider flag filtering — same contract the
        // other three CLI providers use, so a multi-provider consumer can pass
        // a shared extraArgs without failing this spawn on another CLI's flags.
        if (this.options.extraArgs && Array.isArray(this.options.extraArgs)) {
            const { filtered: kept, dropped } = (0, gryphon_provider_config_2.filterExtraArgs)(this.options.extraArgs, "antigravity-cli");
            // Only _autoApproveDecision may switch agy's own approvals off.
            const own = (a) => /^--dangerously-skip-permissions\b/.test(String(a));
            const filtered = kept.filter((a) => !own(a));
            dropped.push(...kept.filter(own));
            if (dropped.length > 0) {
                console.error(`[gryphon/antigravity-cli] Dropped ${dropped.length} cross-provider flag(s) ` +
                    `from extraArgs: ${dropped.join(", ")}. Use options.extraProcessArgsByProvider ` +
                    `for clean per-provider targeting.`);
            }
            args.push(...filtered);
        }
        return args;
    }
    _buildEnv() {
        // No API key to forward — Antigravity docs describe silent keyring
        // auth (local) or an OAuth flow (remote/SSH), both owned by the CLI
        // itself. Mirrors codex-cli's `_buildEnv` (PATH only).
        return (0, utils_1.cliEnv)();
    }
    send(prompt, options) {
        if (options && typeof options.maxUsdBudget === "number" && (!(options.maxUsdBudget > 0) || !isFinite(options.maxUsdBudget))) {
            throw new RangeError(`maxUsdBudget must be positive (got ${options.maxUsdBudget})`);
        }
        // R7 cancellation: route a consumer AbortSignal to abort() so the child
        // process tree is reaped promptly. abort() is idempotent and tree-kills.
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
        // L6.1 — structured-output retry budget for CLI providers. Identical
        // shape to GeminiCliProvider/CodexProvider.
        if (options && options.structuredOutput) {
            const maxRetries = options.structuredOutput.maxRetries ?? 3;
            const enrichedPrompt = (0, cli_structured_output_1.injectSchemaHint)(prompt, options.structuredOutput);
            const savedOnDone = this.onDone;
            this.onDone = null;
            const loop = async () => {
                let lastError = null;
                let callSpent = 0; // #53: sum of this send()\'s own turn costs
                try {
                    for (let attempt = 1; attempt <= maxRetries; attempt++) {
                        const turnResult = await this._spawnTurn(enrichedPrompt);
                        if (this._spawnOverride)
                            this.lastCumulativeCost = (0, budget_guard_1.nextCumulative)(this.lastCumulativeCost, turnResult);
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
                    throw new cli_structured_output_1.CliStructuredOutputError(`structured-output budget exhausted after ${maxRetries} attempts on antigravity-cli: ${lastError && lastError.message}`, {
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
        if (options && typeof options.maxUsdBudget === "number") {
            return this._spawnTurn(prompt).then((result) => {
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
     * Execute one `agy -p` turn and return a Promise that resolves with the
     * result object {text, cost, cumulativeCost, sessionId, duration,
     * contextTokens}. When _spawnOverride is set (test-harness injection),
     * delegates directly to the override function.
     */
    _spawnTurn(prompt) {
        if (this._spawnOverride) {
            return this._spawnOverride(prompt);
        }
        // Preflight (R1/R4/R5): resolve to the newest valid agy binary,
        // self-heal a stale/empty configured path, or fail fast with an
        // actionable message rather than spawning an unresolved path and
        // hanging to the connection timeout.
        {
            const resolved = (0, utils_1.resolveCliBinary)("antigravity-cli", this.antigravityPath, undefined, { vaultRoot: this.cwd });
            if (!resolved.ok) {
                const msg = resolved.error === "too-old"
                    ? `Found ${resolved.detail}. Update the Antigravity CLI, or set a newer path in Settings → Gryphon → Antigravity CLI path.`
                    : "Antigravity CLI not found. Install it with `curl -fsSL https://antigravity.google/cli/install.sh | bash`, or set the full path in Settings → Gryphon → Antigravity CLI path.";
                return Promise.reject(new Error(msg));
            }
            const other = (0, utils_1.otherCopyNotice)("Antigravity CLI", resolved);
            if (other)
                (this.hostAdapter).notify(other, { level: "warn", timeoutMs: 15000 });
            this.antigravityPath = resolved.path; // self-heal to the newest valid binary
        }
        return new Promise((resolve, reject) => {
            // Supersede an in-flight turn — same shape as CodexProvider/GeminiCliProvider.
            if (this.alive && this.process) {
                // The old process's close handler is skipped by its forThis() guard,
                // so nothing below it ever runs for the superseded turn. Both of
                // these are overwritten a few lines down, so releasing them here is
                // the only chance:
                //   - the watchdog would otherwise keep a live 60s timer whose
                //     callback no-ops (forThis() false), holding the loop open;
                //   - _hookCleanup would otherwise leave Gryphon's key sitting in the
                //     user's shared ~/.gemini/config/hooks.json after every
                //     superseded turn, gating their own `agy` until the next
                //     plugin-load self-heal.
                this._clearWatchdog();
                try {
                    (0, subprocess_registry_1.killProcessTree)(this.process, "SIGTERM");
                }
                catch { /* best-effort */ }
                if (this._hookCleanup) {
                    try {
                        this._hookCleanup();
                    }
                    catch (e) {
                        console.warn(`[gryphon/antigravity-cli] hook cleanup on supersede failed: ${e.message}`);
                    }
                    this._hookCleanup = null;
                }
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
            this._lastResult = null;
            this._failed = false;
            this._lastPrompt = prompt;
            this._staleRecoveryFired = false;
            const plugin = this.options.plugin;
            const rawSessionId = this.sessionId ? _unwrapSession(this.sessionId) : null;
            if (plugin && typeof plugin.consumeTaintedSession === "function" &&
                rawSessionId && plugin.consumeTaintedSession(rawSessionId)) {
                this.sessionId = null;
            }
            if (plugin && typeof plugin.consumeForceFreshSpawn === "function" &&
                plugin.consumeForceFreshSpawn("antigravity-cli")) {
                this.sessionId = null;
            }
            // HookDispatcher: the "antigravity-cli" adapter installs Gryphon's
            // PreToolUse gate into the global hooks.json and removes it on close.
            const hookExtras = gryphon_protect_1.hookDispatcher.prepareSpawn({
                kind: "antigravity-cli",
                plugin: this.options.plugin,
                options: { ...this.options, projectDir: this.cwd },
            });
            this._hookCleanup = hookExtras.cleanup;
            const vaultRuns = this._vaultSettingsRefusal();
            const autoApprove = vaultRuns ? { autoApprove: false, refuse: true, message: vaultRuns } : this._autoApproveDecision(hookExtras);
            if (autoApprove.refuse) {
                try {
                    hookExtras.cleanup?.();
                }
                catch { /* nothing installed */ }
                this._hookCleanup = undefined;
                // Clear the in-flight turn handles before rejecting. They were set
                // above on the assumption a spawn would follow; leaving them set makes
                // the NEXT send() take the supersede branch against an
                // already-settled promise and kill a process that was never started.
                this._currentResolve = null;
                this._currentReject = null;
                // Inside the Promise executor, so this rejects the turn rather than
                // escaping as an unhandled throw.
                throw new Error(autoApprove.message);
            }
            const args = this._buildArgs(prompt, autoApprove.autoApprove);
            if (hookExtras.args && hookExtras.args.length > 0) {
                args.push(...hookExtras.args);
            }
            // The real folder, also in PWD: through a link `agy` would look above the link, not above the folder judged here.
            let cwd = this.cwd;
            try {
                cwd = fs.realpathSync(cwd);
            }
            catch { /* the start says what is wrong */ }
            const spawnOpts = {
                cwd,
                env: { ...this._buildEnv(), ...(hookExtras.env || {}), PWD: cwd },
                // stdin "ignore" closes stdin from the child's perspective (same
                // as redirecting from /dev/null) — required per issue #19: `agy`
                // otherwise blocks waiting on input in headless mode.
                stdio: ["ignore", "pipe", "pipe"],
            };
            let spawnCommand = this.antigravityPath;
            let spawnArgs = args;
            if (gryphon_protect_1.winSpawn.isWindowsShim(this.antigravityPath)) {
                const wrapped = gryphon_protect_1.winSpawn.wrapForCmdShim(this.antigravityPath, args);
                spawnCommand = wrapped.command;
                spawnArgs = wrapped.args;
                Object.assign(spawnOpts, wrapped.options);
            }
            let proc;
            try {
                // stdio is ["ignore", "pipe", "pipe"]: stdout/stderr are non-null.
                proc = (0, subprocess_registry_1.managedSpawn)(spawnCommand, spawnArgs, spawnOpts, { label: "antigravity-cli" });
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
            // Hard client-side timeout (issue #19 — "no silent hang to the
            // connection timeout"). Antigravity's documented sharp edge is a
            // headless stdin hang with silent stdout/stderr; without this, the
            // failure would only ever surface via the HOST's outer connection
            // timeout with a generic message. Cleared on close/error/abort.
            const timeoutMs = (typeof this.options.antigravityTimeoutMs === "number" && this.options.antigravityTimeoutMs > 0)
                ? this.options.antigravityTimeoutMs
                : DEFAULT_HARD_TIMEOUT_MS;
            this._watchdog = setTimeoutFn(() => {
                if (!forThis() || !this.alive)
                    return;
                const err = new Error(`Antigravity CLI did not respond within ${Math.round(timeoutMs / 1000)}s. ` +
                    "Headless reliability for agy is not yet fully solid upstream " +
                    "(tracked: https://github.com/google-antigravity/antigravity-cli/issues/7). " +
                    "Try again, or switch Provider in Settings → Gryphon.");
                try {
                    (0, subprocess_registry_1.killProcessTree)(proc, "SIGTERM");
                }
                catch { /* best-effort */ }
                setTimeoutFn(() => { try {
                    (0, subprocess_registry_1.killProcessTree)(proc, "SIGKILL");
                }
                catch { /* best-effort */ } }, 5000);
                this.process = null;
                this.alive = false;
                if (this._hookCleanup) {
                    try {
                        this._hookCleanup();
                    }
                    catch { /* best-effort */ }
                    this._hookCleanup = null;
                }
                const rej = this._currentReject;
                this._currentResolve = null;
                this._currentReject = null;
                this._failed = true; // suppress a duplicate close-time reject
                if (rej)
                    rej(err);
            }, timeoutMs);
        });
    }
    _clearWatchdog() {
        if (this._watchdog) {
            try {
                clearTimeoutFn(this._watchdog);
            }
            catch { /* best-effort */ }
            this._watchdog = null;
        }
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
                    console.error("AntigravityCliProvider: error processing event:", e);
                }
            }
        }
    }
    _processEvent(raw) {
        if (!raw || typeof raw !== "object")
            return;
        // Real wire shape (verified live against agy v1.1.8 — see header):
        // every line has a top-level `event` name with a same-named nested
        // payload object, NOT gemini-cli's flat `type` discriminator.
        if (raw.event === "init") {
            // raw.init carries { cwd, tools, permission_mode } — none of it is
            // consumed here. No `model` field is ever present on the real init
            // payload — do NOT try to read one (the old code's `raw.model` read
            // here was gemini-cli-shaped and never matched anything real).
            if (typeof raw.conversation_id === "string" && raw.conversation_id) {
                this.sessionId = _wrapSession(raw.conversation_id);
            }
            if (this.onMessage)
                this.onMessage("", "init");
            return;
        }
        if (raw.event === "step_update") {
            const su = raw.step_update;
            if (!su || typeof su !== "object")
                return;
            // A conversation_id can also arrive here (every event carries one)
            // — keep sessionId in sync even if the init line was somehow missed.
            if (typeof su.conversation_id === "string" && su.conversation_id && !this.sessionId) {
                this.sessionId = _wrapSession(su.conversation_id);
            }
            if (su.step_type === "tool") {
                // Only emit once per tool invocation (on ACTIVE) — the DONE event
                // for the same step_index repeats tool_name with an added
                // tool_info.output, which chat-view doesn't render separately
                // (mirrors the old tool_result no-op below).
                if (su.state === "ACTIVE") {
                    const toolName = su.tool_name || "tool";
                    if (this.onMessage)
                        this.onMessage(toolName, "tool");
                }
                return;
            }
            if (su.step_type === "agent_response") {
                // text_delta is INCREMENTAL, split across an ACTIVE event (partial
                // text) and a DONE event for the SAME step_index (the trailing
                // delta, e.g. a closing "\n") — accumulate every fragment seen, in
                // order, across the whole turn. Verified byte-for-byte against the
                // terminal result.response in every live probe, including a
                // multi-step tool-use turn.
                if (typeof su.text_delta === "string" && su.text_delta) {
                    this._turnText += su.text_delta;
                    const cleaned = _scrubInternalLeaks(this._turnText);
                    if (this.onMessage)
                        this.onMessage(cleaned, "replace");
                }
                if (su.usage) {
                    this.contextTokens = su.usage.input_tokens || 0;
                }
                return;
            }
            // "user_input" (prompt echo), "unknown" (fast internal bookkeeping
            // step), "checkpoint" (periodic internal step), "system_message",
            // "finish" — none of these carry user-visible text or require
            // action; ignored by design, not by omission.
            return;
        }
        if (raw.event === "result") {
            const result = raw.result;
            if (!result || typeof result !== "object")
                return;
            this._lastResult = result;
            if (typeof result.conversation_id === "string" && result.conversation_id) {
                this.sessionId = _wrapSession(result.conversation_id);
            }
            if (result.status !== "SUCCESS") {
                // Unlike gemini-cli's separate mid-stream `error` event with a
                // severity/warning distinction, this CLI's only fatal signal is
                // a non-"SUCCESS" terminal result — verified live via an invalid
                // --model probe (status: "ERROR", non-zero exit). Reject
                // immediately (same responsiveness as the old fatal-error path)
                // so _handleClose doesn't double-fire.
                const rawMsg = typeof result.error === "string" && result.error
                    ? result.error
                    : `Antigravity CLI turn failed (status: ${result.status || "unknown"})`;
                if (this.onError)
                    this.onError(rawMsg);
                const reject = this._currentReject;
                this._currentResolve = null;
                this._currentReject = null;
                this._failed = true;
                if (reject)
                    reject(new Error(rawMsg));
                return;
            }
            if (result.usage) {
                this.contextTokens = result.usage.input_tokens || 0;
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
        // Best-effort auth-missing detection. No confirmed error string is
        // available for `agy` (Antigravity docs describe silent keyring auth
        // or an OAuth flow, both opaque to us) — this regex is a defensive
        // guess at common phrasing, not a verified match. Falls through to
        // the generic failure-path message in _handleClose either way, so a
        // miss here is not silent.
        if (/not (?:authenticated|logged in)|authentication (?:required|failed)|please (?:run|sign in)|run [`'"]?agy (?:login|auth)/i.test(trimmed)) {
            if (this.onError)
                this.onError("Antigravity CLI reports it isn't authenticated. Run `agy` once in a " +
                    "terminal to complete sign-in (silent keyring auth locally, or an OAuth " +
                    "flow over SSH), then retry.");
            return;
        }
    }
    _handleClose(code) {
        this._clearWatchdog();
        this.alive = false;
        this.process = null;
        if (this._hookCleanup) {
            try {
                this._hookCleanup();
            }
            catch (e) {
                console.warn(`[gryphon/antigravity-cli] hook cleanup failed: ${e.message}`);
            }
            this._hookCleanup = null;
        }
        // If a fatal `error` JSONL event (or the watchdog) already rejected
        // the pending promise, don't emit a second close-time error.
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
        const lastResult = this._lastResult;
        if (code === 0 && lastResult && lastResult.status === "SUCCESS") {
            // Real usage field names differ from gemini-cli's `stats` shape —
            // verified: `cached` → `cache_read_tokens`; thinking is priced as
            // thoughts at the output rate (see header note).
            const usage = lastResult.usage || {};
            const mappedUsage = this._mappedUsage(usage);
            // Issue #53: a result without usage (or without an input-token
            // count) is an unknown cost, never $0.
            const costUnknown = !(0, budget_guard_1.isKnownCost)(lastResult.usage && lastResult.usage.input_tokens);
            const cost = costUnknown ? 0 : computeCost(mappedUsage, this.resolvedModel).cost;
            this.lastCumulativeCost += cost;
            this.contextTokens = usage.input_tokens || 0;
            // result.response is the authoritative full text (verified
            // byte-for-byte equal to the step_update-accumulated _turnText in
            // every live probe) — prefer it, falling back to the accumulated
            // text only if the result event somehow omitted it.
            const text = typeof lastResult.response === "string" ? lastResult.response : (this._turnText || "");
            const result = {
                text,
                cost,
                cumulativeCost: this.lastCumulativeCost,
                ...(costUnknown ? { costUnknown: true } : {}),
                sessionId: this.sessionId,
                duration: typeof lastResult.duration_seconds === "number"
                    ? Math.round(lastResult.duration_seconds * 1000)
                    : 0,
                contextTokens: this.contextTokens,
            };
            if (this.onDone)
                this.onDone(result);
            resolve(result);
            return;
        }
        // #80: an ERROR result's usage was billed though the turn failed; keep
        // it in the running total.
        this._keepReportedCost();
        // Failure path. code===0 with no successful lastResult (empty/partial
        // stdout, or a "result" event that never arrived) is treated as a
        // failure, never a silent empty-text success — issue #19 "never exit
        // 0 with empty stdout."
        const stderr = (this._stderrTail || "").trim();
        const resultErrorMsg = lastResult && lastResult.status !== "SUCCESS" && typeof lastResult.error === "string"
            ? lastResult.error
            : null;
        const tail = stderr
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean)
            .slice(-6)
            .join("\n");
        const header = code === 0
            ? "Antigravity CLI ended without producing a response."
            : `Antigravity CLI exited unexpectedly (exit code ${code}).`;
        const details = resultErrorMsg
            ? `\n\nDetails from Antigravity CLI:\n${resultErrorMsg}`
            : (tail ? `\n\nDetails from Antigravity CLI:\n${tail}` : "");
        const hint = "\n\nCommon causes: not signed in (run `agy` once in a terminal to " +
            "authenticate), an unpublished free-tier quota limit, or a transient " +
            "server error. Verify the CLI works by running " +
            "`agy -p 'hello' --output-format stream-json --dangerously-skip-permissions` " +
            "in a terminal.";
        reject(new Error(header + details + hint));
    }
    // #80: an ERROR (or otherwise failed) result's usage was billed; add it to
    // the running total. Called once, from whichever failure exit runs.
    _keepReportedCost() {
        const r = this._lastResult;
        if (r && r.usage && (0, budget_guard_1.isKnownCost)(r.usage.input_tokens)) {
            this.lastCumulativeCost += computeCost(this._mappedUsage(r.usage), this.resolvedModel).cost;
        }
        this._lastResult = null;
    }
    // agy's `usage` in the shape google computeCost reads.
    _mappedUsage(u) {
        return {
            promptTokenCount: u.input_tokens || 0,
            candidatesTokenCount: u.output_tokens || 0,
            thoughtsTokenCount: agyExtraOutputTokens(u),
            // #59: google pricing now bills cached tokens at the cheaper cached
            // rate, as a share OF promptTokenCount. agy's live output has not
            // shown whether cache_read_tokens sits inside input_tokens; if it
            // doesn't, the discount would under-report. Until that is verified
            // live, agy's cached tokens pay the full input rate (over-report).
            cachedContentTokenCount: 0,
        };
    }
    _handleProcessError(err) {
        this._clearWatchdog();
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
        this._clearWatchdog();
        if (this.process) {
            const proc = this.process;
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
    // Cost is estimated from token counts × Google pricing tables (same
    // status as gemini-cli — Antigravity is the Gemini-based suite).
    get costIsEstimate() { return true; }
}
exports.AntigravityCliProvider = AntigravityCliProvider;
