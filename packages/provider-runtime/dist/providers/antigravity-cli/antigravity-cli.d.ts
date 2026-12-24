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
import type { ChildProcessByStdio } from "child_process";
import type { Readable } from "stream";
import type { Result, SendOptions, StreamMessageType } from "../../types";
declare const DEFAULT_MODEL: string;
/** Where notices go (Obsidian Notice, console, or a test stub). */
interface HostAdapterLike {
    notify(message: string, opts?: {
        level?: string;
        timeoutMs?: number;
    }): void;
}
/** The slice of the host plugin this provider reads (also handed to the hook dispatcher). */
type AgyHostPlugin = {
    consumeTaintedSession?: (sessionId: string) => boolean;
    consumeForceFreshSpawn?: (kind: string) => boolean;
    [key: string]: unknown;
};
/** Test-harness replacement for the real CLI turn. */
type SpawnOverride = (prompt: string) => Promise<Result>;
interface AgyOptions {
    model?: string | null;
    effort?: string;
    resumeSessionId?: string;
    extraArgs?: string[];
    antigravityTimeoutMs?: number;
    plugin?: AgyHostPlugin | null;
    security?: unknown;
    hostAdapter?: HostAdapterLike;
    _spawnOverride?: SpawnOverride | null;
    [key: string]: unknown;
}
/** Test-harness options-bag constructor form. */
interface AgyBag {
    antigravityPath?: string;
    cwd?: string;
    config?: {
        model?: string;
    } | null;
    hostAdapter?: HostAdapterLike;
    _spawnOverride?: SpawnOverride;
}
/** What the hook dispatcher hands back for one spawn. */
interface HookExtras {
    ok: boolean;
    mode?: string;
    degradationReason?: string;
    env?: Record<string, string | undefined>;
    args?: string[];
    cleanup?: (() => void) | null;
}
/** `agy -p` spawns with stdio ["ignore", "pipe", "pipe"]. */
type AgyProc = ChildProcessByStdio<null, Readable, Readable>;
interface AgyUsage {
    input_tokens?: number;
    output_tokens?: number;
    thinking_tokens?: number;
    cache_read_tokens?: number;
    total_tokens?: number;
}
/** A `step_update` payload (only the fields read here). */
interface AgyStepUpdate {
    conversation_id?: unknown;
    step_type?: string;
    state?: string;
    tool_name?: string;
    text_delta?: unknown;
    usage?: AgyUsage | null;
}
/** The terminal `result` payload (only the fields read here). */
interface AgyResult {
    conversation_id?: unknown;
    status?: string;
    error?: unknown;
    usage?: AgyUsage | null;
    response?: unknown;
    duration_seconds?: unknown;
}
/** One `--output-format stream-json` stdout event. */
interface AgyEvent {
    event?: string;
    conversation_id?: unknown;
    step_update?: AgyStepUpdate | null;
    result?: AgyResult | null;
}
declare const DEFAULT_HARD_TIMEOUT_MS = 60000;
declare const SESSION_PREFIX = "antigravity-cli-";
declare function _wrapSession(id: unknown): string | null;
declare function _unwrapSession(id: string | null): string | null;
/**
 * Strip Antigravity-side internal-mechanism leaks from the model's
 * user-facing text. Mirrors gemini-cli's `_scrubInternalLeaks` /
 * codex-cli's copy. Load-bearing now that this provider has a real hook
 * adapter: a PreToolUse deny surfaces Gryphon's reason to the model, and
 * without this scrub the model echoes the mechanism vocabulary back to the
 * user (see `feedback_public_release_wording`).
 */
declare function _scrubInternalLeaks(text: string): string;
declare class AntigravityCliProvider {
    antigravityPath: string;
    cwd: string;
    options: AgyOptions;
    _spawnOverride: SpawnOverride | null;
    hostAdapter: HostAdapterLike;
    process: AgyProc | null;
    alive: boolean;
    sessionId: string | null;
    resolvedModel: string;
    contextTokens: number;
    lastCumulativeCost: number;
    _buffer: string;
    _stderrTail: string;
    _turnText: string;
    _lastResult: AgyResult | null;
    _currentResolve: ((result: Result) => void) | null;
    _currentReject: ((reason?: unknown) => void) | null;
    _watchdog: ReturnType<typeof setTimeout> | null;
    onMessage: ((text: string, type: StreamMessageType) => void) | null;
    onError: ((text: string) => void) | null;
    onDone: ((result: Result) => void) | null;
    onSessionExpired: (() => void) | null;
    _failed?: boolean;
    _lastPrompt?: string;
    _staleRecoveryFired?: boolean;
    _hookCleanup?: (() => void) | null;
    constructor(antigravityPath: string | AgyBag, cwd?: string, options?: AgyOptions);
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
    _modelForSpawn(): string | null;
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
    _checkCanRun(): boolean;
    /** Whether the host's code, not the user, decided Protected Mode: then "turn it on" is no help. */
    _hostSetsProtection(): boolean;
    /**
     * `agy` runs hooks, MCP servers and plugins named in the vault, or in a folder above
     * it, without asking (seen live with 1.6.3), beside Gryphon's own check. Its folders
     * may hold what is known to be text for the model; anything else refuses, so a file
     * nobody here has heard of does, too. The user's own settings in their home are theirs.
     */
    _vaultSettingsRefusal(): string | null;
    _autoApproveDecision(hookExtras: HookExtras): {
        autoApprove: boolean;
        refuse: boolean;
        message: string;
    };
    /**
     * @param autoApprove pass `--dangerously-skip-permissions`. Defaults to
     *   true for callers that predate the guardrail coupling; the spawn path
     *   passes it explicitly. See `_autoApproveDecision`.
     */
    _buildArgs(prompt: string, autoApprove?: boolean): string[];
    _buildEnv(): NodeJS.ProcessEnv;
    send(prompt: string, options?: SendOptions): Promise<Result>;
    /**
     * Execute one `agy -p` turn and return a Promise that resolves with the
     * result object {text, cost, cumulativeCost, sessionId, duration,
     * contextTokens}. When _spawnOverride is set (test-harness injection),
     * delegates directly to the override function.
     */
    _spawnTurn(prompt: string): Promise<Result>;
    _clearWatchdog(): void;
    _handleStdout(data: Buffer | string): void;
    _processEvent(raw: AgyEvent | null): void;
    _handleStderr(data: Buffer | string): void;
    _handleClose(code: number | null): void;
    _keepReportedCost(): void;
    _mappedUsage(u: AgyUsage): {
        promptTokenCount: number;
        candidatesTokenCount: number;
        thoughtsTokenCount: number;
        cachedContentTokenCount: number;
    };
    _handleProcessError(err: Error): void;
    abort(): void;
    isAlive(): boolean;
    get costIsEstimate(): boolean;
}
export { AntigravityCliProvider, _wrapSession, _unwrapSession, _scrubInternalLeaks, SESSION_PREFIX, DEFAULT_MODEL, DEFAULT_HARD_TIMEOUT_MS, };
