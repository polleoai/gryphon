"use strict";
/**
 * ClaudeCodeProvider — implements the LLMProvider contract via a
 * persistent `claude` CLI child process.
 *
 * Spawns claude with stream-json I/O and parses events (stream_event,
 * assistant, tool_use, result). Exposes message/tool/done callbacks per
 * the contract documented in ../provider-interface.js.
 *
 * Extension point: `options.extraArgs` is appended to the CLI args so
 * callers can supply plugin-specific flags without modifying this module.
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
exports.ClaudeCodeProvider = void 0;
exports._resetNoCheckFilesNote = _resetNoCheckFilesNote;
// These run in both the Obsidian renderer and headless Node paths (CLI probes,
// passive backend, hook/IPC subprocess) where `window` is unavailable, so bind
// the ambient timer global to a module-local. obsidianmd/prefer-window-timers
// accepts timer names that resolve to a local binding; window.* would throw in
// the headless paths.
const setTimeoutFn = setTimeout;
const subprocess_registry_1 = require("../../subprocess-registry");
const fs = __importStar(require("fs"));
const os = __importStar(require("os"));
const path = __importStar(require("path"));
const gryphon_protect_1 = require("@polleoai/gryphon-protect");
const hook_settings_builder_1 = require("./hook-settings-builder");
const scope_1 = require("./scope");
const memory_appendix_1 = require("./memory-appendix");
const mcp_config_builder_1 = require("../../passive/mcp-config-builder");
const utils_1 = require("../../utils");
const gryphon_provider_config_1 = require("@polleoai/gryphon-provider-config");
const cli_structured_output_1 = require("../../cli-structured-output");
const budget_guard_1 = require("../../budget-guard");
const host_adapter_1 = require("../../host-adapter");
/** For an install from Obsidian's directory: main.js, manifest.json and styles.css, no check scripts. */
const NO_CHECK_FILES_NOTE = "This install of Gryphon doesn't include the files it needs to ask you. " +
    "Claude Code refuses protected operations instead, by a simpler list that a disguised command can get past. " +
    "That is normal for an install from Obsidian's directory.";
let _saidNoCheckFiles = false;
/** @internal Tests only. */
function _resetNoCheckFilesNote() { _saidNoCheckFiles = false; }
// UUID shape match — 8-4-4-4-12 hex groups separated by dashes,
// case-insensitive. Intentionally LOOSER than strict RFC 4122 v4
// (which pins the 13th nibble to `4` and the 17th to [89ab]):
//   - CC currently emits v4 UUIDs, but a future CC version could
//     switch to v7 (time-ordered) without breaking our filter.
//   - CC does its own server-side validation — if we pass a
//     syntactically-valid-but-unknown UUID, CC errors with "no
//     conversation found" and our stale-session recovery kicks in.
//     The regex's job is to reject the obvious SDK-synthetic
//     `sdk-<timestamp>` form BEFORE it triggers that error.
//
// That "allow any shape, let CC decide" looseness is deliberate —
// tightening to strict v4 would regress the moment CC changes UUID
// flavor. If that flexibility becomes a liability, we can document
// the expected flavor and tighten here with a matching comment in
// the regex.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function _looksLikeUUID(value) {
    return typeof value === "string" && UUID_RE.test(value);
}
class ClaudeCodeProvider {
    constructor(claudePath, cwd, options = {}) {
        // Test-harness options-bag form: ClaudeCodeProvider({ config, hostAdapter,
        // _spawnOverride }) — no claudePath or cwd required. The _spawnOverride
        // function replaces the real CLI spawn for unit tests.
        if (claudePath && typeof claudePath === "object" && !cwd) {
            const bag = claudePath;
            claudePath = bag.claudePath || "";
            cwd = bag.cwd || "";
            options = {
                model: bag.config && bag.config.model,
                hostAdapter: bag.hostAdapter,
                _spawnOverride: bag._spawnOverride,
            };
        }
        // Bag form is resolved above; any other object here is passed through
        // untouched, as before (the assertions only narrow the static type).
        this.claudePath = claudePath;
        this.cwd = cwd;
        this.options = options;
        // _spawnOverride: a function (prompt) => Promise<{text, sessionId, cost,
        // contextTokens, ...}> injected by tests to replace the real CLI spawn.
        this._spawnOverride = options._spawnOverride || null;
        this.hostAdapter = options.hostAdapter ||
            new host_adapter_1.HeadlessHostAdapter();
        this.process = null;
        this.alive = false;
        this.sessionId = null;
        this.resolvedModel = null;
        this.buffer = "";
        this.lastCumulativeCost = 0;
        this.contextTokens = 0;
        this.turnText = "";
        // Issue #4: thinking blocks accumulated for the current turn. Each
        // turn produces zero or more thinking blocks; chat-view drains and
        // resets via the result emit at end-of-turn.
        this.turnThinking = [];
        // Per-block-index buffer used to assemble streamed thinking_delta
        // events into complete thinking blocks before they finalize. The
        // CC stream-json output groups deltas by content block index.
        this._thinkingByIndex = {};
        this.pendingResolve = null;
        this.pendingReject = null;
        // Rolling stderr buffer — only the tail survives so we can include it
        // in close-with-failure diagnostics without holding megabytes of
        // output alive. 4KB is enough for the usual CC stack trace / error
        // summary (typically 1-3 lines from CC's error path).
        this._stderrTail = "";
        // Set by spawn() when the binary preflight fails; _doOneTurn rejects the
        // turn promise with it instead of writing to a null process stdin.
        this._lastSpawnError = null;
        this.onMessage = null;
        this.onError = null;
        this.onDone = null;
    }
    spawn() {
        if (this.alive)
            return;
        this._lastSpawnError = null;
        // A superseded / stale-session process was killed with this.process
        // nulled first, so its `close` handler (guarded by forThisProcess) never
        // ran its cleanup. Reap its temp files before writing this spawn's.
        this._cleanupSpawnFiles();
        // Preflight (R1/R4/R5): resolve to the NEWEST valid claude binary on disk,
        // self-healing a stale/empty configured path — or fail fast with an
        // actionable message instead of spawning an unresolved path and hanging to
        // the connection timeout. Skipped under _spawnOverride (unit tests inject a
        // fake spawn and never touch a real binary).
        //
        // On failure we record _lastSpawnError and return WITHOUT establishing a
        // process; _doOneTurn checks `this.process` after calling spawn() and
        // rejects the turn promise with this message (rather than writing to a
        // null stdin). spawn() has no caller-visible return value, so the turn
        // promise is the single clean surface for the error.
        if (!this._spawnOverride) {
            const resolved = (0, utils_1.resolveCliBinary)("claude-code", this.claudePath, undefined, { vaultRoot: this.cwd });
            if (!resolved.ok) {
                this._lastSpawnError = new Error(resolved.error === "too-old"
                    ? (0, utils_1.claudeTooOldText)(resolved.detail)
                    : resolved.error === "no-answer"
                        ? `The Claude CLI at ${resolved.detail} didn't answer in time. Send your message again, or choose another one in Settings → Gryphon → Claude CLI path.`
                        : "Claude CLI not found. Install it, or set the full path in Settings → Gryphon → Claude CLI path.");
                return;
            }
            const other = (0, utils_1.otherCopyNotice)("Claude CLI", resolved);
            if (other)
                this.hostAdapter.notify(other, { level: "warn", timeoutMs: 15000 });
            this.claudePath = resolved.path; // self-heal to the newest valid binary
        }
        // v0.5.12: NO `-p` / `--print`. That flag makes CC exit after a
        // single result event; without it, CC stays alive in the stream-json
        // I/O loop, processes each stdin frame as a new prompt, and reuses
        // the same session_id across turns. This eliminates the per-send
        // "session not found" race entirely for steady-state use — CC holds
        // the conversation in memory for the life of the process.
        //
        // `--resume <id>` is still passed on the INITIAL spawn if we have a
        // stored session ID (plugin reload case). Subsequent turns within
        // one process never re-resume, so the stale-session risk is limited
        // to the first send per Obsidian session and is handled by the
        // stale-session recovery path below.
        const args = [
            "--input-format", "stream-json",
            "--output-format", "stream-json",
            "--verbose",
            "--include-partial-messages",
        ];
        // NOTE: The --append-system-prompt flag is pushed near the end of
        // this function, AFTER the hook-settings block runs, because the
        // fallback-deny directive is only added when we know for certain
        // that this spawn will NOT have hook-based enforcement. Hook
        // enablement depends on pre-flight checks that can fail at runtime;
        // composing the prompt after those checks lets us choose the right
        // guidance for the model based on the actual mode this spawn will
        // run in.
        const model = (0, utils_1.plainValue)(this.options.model), effort = (0, utils_1.plainValue)(this.options.effort);
        if (model)
            args.push("--model", model);
        if (effort)
            args.push("--effort", effort);
        if ((this.options.model && !model) || (this.options.effort && !effort))
            console.warn("[gryphon/cli] ignored a model or effort setting that isn't a plain name");
        if (this.options.permissionMode && this.options.permissionMode !== "default") {
            args.push("--permission-mode", this.options.permissionMode);
        }
        // Claude Code accepts --resume <UUID | session-title>. Our SDK
        // provider sets synthetic IDs like `sdk-<timestamp>` because the
        // Anthropic API is stateless — these are not UUIDs and CC rejects
        // them outright with "Provided value '...' is not a UUID and does
        // not match any session title". When a user switches from SDK to
        // CLI, `lastSessionId` carries the SDK-shaped value forward and
        // (without this guard) reaches CC, triggering the error and the
        // stale-session recovery path, which shows the user a spurious
        // "previous CLI session wasn't found" notice.
        //
        // The right thing to do is silently drop any non-UUID here. CC
        // sessions live in per-project .jsonl files under ~/.claude/, and
        // only UUIDs index them. A synthetic SDK id could never match, so
        // passing it is strictly wrong. Dropping = fresh CLI session, no
        // user-visible churn.
        if (this.options.resumeSessionId && _looksLikeUUID(this.options.resumeSessionId)) {
            args.push("--resume", this.options.resumeSessionId);
        }
        // Issue #25: launch with the vault's Claude Code config, not the user's
        // personal one (plugins + their hooks/skills, personal MCP servers,
        // auto-memory). Resolved up front because its settings keys merge into
        // the single --settings object composed below. See ./scope.ts.
        // Vault MCP servers run only when the out-of-vault approval store
        // matches their exact spec (Design rev 2). Read fresh on every spawn, so
        // an approval made in the review modal applies on the next message.
        // Issue #27: the scope also decides which settings files load (none
        // from the vault) and carries the consumer's memoryFiles / pluginDirs.
        // A contract error (memoryFiles + a consumer --append-system-prompt-file)
        // fails this turn with the message rather than spawning with one set of
        // rules silently dropped.
        let scope;
        try {
            scope = (0, scope_1.resolveClaudeCodeScope)(this.options.claudeCodeScope, {
                cwd: this.cwd,
                extraArgs: this.options.extraArgs,
                approvals: this.options._mcpApprovals || gryphon_protect_1.mcpApprovals.reader(),
                userConfigFile: this.options._claudeUserConfigFile,
            });
        }
        catch (e) {
            const msg = (e && e.message) || String(e);
            console.error("[gryphon/claude-code] launch scope:", msg);
            this._lastSpawnError = new Error(`Gryphon: ${msg}`);
            return;
        }
        // Protected Mode decides whether we instrument CC at all:
        //   protectedMode=false → no settings file, no hooks, no deny-list.
        //                      Protected patterns fall through to CC's
        //                      native permission-mode handling. "Real YOLO."
        //   protectedMode=true + autoDenyProtected=false → hooks (modal).
        //   protectedMode=true + autoDenyProtected=true  → hooks (auto-deny
        //                      without modal) + deny-list as fast-path /
        //                      fallback. Hooks MUST be on in auto-deny too —
        //                      the deny-list globs are byte-exact and miss
        //                      Unicode-obfuscated shapes (fullwidth `ｒｍ`,
        //                      zero-width-joined `r<U+200B>m`). The hook's
        //                      classify() runs NFKC normalization which
        //                      catches those bypasses. Everything that isn't
        //                      protected follows the permission mode, as with
        //                      Auto-deny off (2.14.4).
        //
        // Hooks additionally need a reachable IPC server, absolute plugin
        // dir, and a real node binary; if any of those fail pre-flight the
        // auto-deny settings file serves as the fallback (same enforcement,
        // no modal UI — better than silently unprotected).
        //
        // Resolve a real node binary up front. In Obsidian, `process.execPath`
        // is the Electron renderer and cannot execute a JS file — handing that
        // as a hook command silently fails.
        const plugin = this.options.plugin;
        const hookNodePath = (0, utils_1.findNodeBinary)(this.cwd);
        // Issue #29: the host's security snapshot for this spawn
        // (options.security) decides protection, not the vault's data.json.
        const security = plugin ? (0, gryphon_protect_1.securityInputsOf)({ security: this.options.security, plugin }) : null;
        const protectedModeOn = !!security && security.protectedMode !== false;
        const autoDenyProtected = !!security && security.autoDenyProtected === true;
        // Per-component visibility into enableHooks — the composite boolean
        // hides which specific check failed when hooks don't register, which
        // is exactly the diagnostic you need when debugging "hooks silently
        // didn't fire this spawn" issues (e.g. a Windows CLI auto-deny
        // bypass observed in practice, where a transient `ipcServer not
        // listening` state forced the deny-glob fallback and Unicode
        // normalization went dark without a user-visible signal).
        const hookPreflight = {
            protectedModeOn,
            hasIpcServer: !!(plugin && plugin.ipcServer),
            ipcServerListening: !!(plugin && plugin.ipcServer && plugin.ipcServer.isListening()),
            hasAbsolutePluginDir: !!(plugin && typeof plugin.absolutePluginDir === "function" && plugin.absolutePluginDir()),
            hasNodeBinary: !!hookNodePath,
        };
        const enableHooks = hookPreflight.protectedModeOn &&
            hookPreflight.hasIpcServer &&
            hookPreflight.ipcServerListening &&
            hookPreflight.hasAbsolutePluginDir &&
            hookPreflight.hasNodeBinary;
        // Try to register hooks first. Only after we know whether hooks are
        // actually wired do we decide whether to emit `--disallowedTools`.
        // Round-6 F1: doing this in the other order risks a silent
        // protection gap — if enableHooks is true but writeHookSettingsFile
        // throws (EROFS, ENOSPC), we'd ship with neither hooks nor deny-list.
        let hookSettingsFile = null;
        let hookSocketPath = null;
        // Gryphon's own folder holds the API keys: closed for Claude Code's reading and searching, in every mode and
        // every kind of install (2.14.4).
        const ownDeny = this.options.plugin
            ? [...new Set((0, gryphon_protect_1.ownFolders)(this.cwd, this.options.plugin).flatMap((dir) => {
                    let real = dir;
                    try {
                        real = fs.realpathSync(dir);
                    }
                    catch { /* not there: by its name */ }
                    return [dir, real];
                }).flatMap((dir) => (0, gryphon_protect_1.buildOwnFolderDenyGlobs)(this.cwd, dir)).concat((0, gryphon_protect_1.buildCopyDenyGlobs)((0, gryphon_protect_1.ownFolderNames)(this.options.plugin))))] : [];
        // An install from Obsidian's directory has only three files, and never had the check scripts.
        let installWithoutCheckFiles = false;
        if (enableHooks) {
            // enableHooks implies the preflight above found the IPC server and
            // plugin dir, so the narrower type is safe.
            const hookPlugin = plugin;
            try {
                // Pre-flight: every check script has to be there and be Gryphon's own.
                // A missing one would fail silently at runtime (CC treats a hook it
                // can't exec as "allow"), as when iCloud renamed `hooks` to `hooks 2`;
                // and the folder is part of the vault, so files that aren't this
                // version's may be somebody else's program. What runs is the checked
                // copy outside the vault.
                const hookDir = path.join(hookPlugin.absolutePluginDir(), "hooks");
                const own = (0, gryphon_protect_1.trustedCheckScripts)(hookPlugin.absolutePluginDir());
                const missing = own.ok ? [] : own.missing;
                if (!own.ok && missing.length === 0) {
                    const why = (0, gryphon_protect_1.checkScriptsProblem)(hookPlugin.absolutePluginDir()) || own.reason;
                    throw new Error(`${why[0].toUpperCase()}${why.slice(1)}.\n\nRunning with basic protection only until this is fixed.`);
                }
                if (missing.length > 0) {
                    // If the hooks/ directory itself is gone, scan the parent for
                    // sibling directories whose names look like a cloud-sync
                    // conflict rename. Each common sync service has its own
                    // signature suffix; matching them in the error message lets
                    // the user see the exact renamed folder instead of guessing.
                    //
                    //   iCloud:     "hooks 2", "hooks 3"
                    //   OneDrive:   "hooks-Conflict", "hooks-<machine-name>"
                    //   Dropbox:    "hooks (User.s conflicted copy 2026-04-22)"
                    //   Syncthing:  "hooks.sync-conflict-20260422-..."
                    //   Google Drive (file, not folder — safe to skip)
                    let cloudHint = "";
                    // Gone after they were here once is a fault, not a kind of install.
                    installWithoutCheckFiles = !fs.existsSync(hookDir) && !(0, gryphon_protect_1.checkScriptsWereHere)(hookPlugin.absolutePluginDir());
                    try {
                        const pluginDir = hookPlugin.absolutePluginDir();
                        if (!fs.existsSync(hookDir) && fs.existsSync(pluginDir)) {
                            const siblings = fs.readdirSync(pluginDir);
                            const conflictRe = [
                                /^hooks\s+\d+$/i, // iCloud: "hooks 2"
                                /^hooks[-\s].*conflict/i, // OneDrive / Dropbox
                                /^hooks\.sync-conflict-/i, // Syncthing
                                /^hooks\s+\(.*\)$/i, // Dropbox "(conflicted copy ...)"
                            ];
                            const renamed = siblings.filter((name) => name !== "hooks" && conflictRe.some((r) => r.test(name)));
                            if (renamed.length > 0) {
                                installWithoutCheckFiles = false; // it had them: a real fault
                                cloudHint =
                                    `\n\nFound sibling folder(s) in the plugin directory ` +
                                        `that look like a cloud-sync conflict rename:\n  ` +
                                        `${renamed.join("\n  ")}\n\n` +
                                        `If your vault is under iCloud, OneDrive, Dropbox, or ` +
                                        `Syncthing, the sync service renamed your hooks folder ` +
                                        `during a conflict. Rename the folder above back to ` +
                                        `\`hooks\`. To prevent recurrence, move your vault to ` +
                                        `a non-synced path — see the "Vault location and cloud ` +
                                        `sync" section in Gryphon/MANUAL.md.`;
                            }
                        }
                    }
                    catch { /* readdir failed — skip hint, keep base message */ }
                    throw new Error(`Gryphon plugin helper files not found — the plugin directory ` +
                        `is incomplete or mis-linked. Missing:\n  ${missing.join("\n  ")}` +
                        `${cloudHint}\n\n` +
                        `Running with basic protection only until this is fixed.`);
                }
                hookSocketPath = hookPlugin.ipcServer.socketPath();
                const settings = {
                    ...(0, hook_settings_builder_1.buildHookSettings)({
                        pluginDir: own.dir, // ok, or we threw above
                        socketPath: hookSocketPath,
                        nodePath: hookNodePath, // enableHooks ⇒ hasNodeBinary
                    }),
                    ...(ownDeny.length > 0 ? (0, hook_settings_builder_1.buildPermissionsOnlySettings)(ownDeny) : {}),
                    ...scope.settingsKeys,
                };
                hookSettingsFile = (0, hook_settings_builder_1.writeHookSettingsFile)(settings);
                args.push("--settings", hookSettingsFile);
            }
            catch (e) {
                const msg = (e && e.message) || String(e);
                // An install that never had the files isn't broken; what holds there is said below, once it does.
                if (!installWithoutCheckFiles) {
                    console.error("[gryphon/cli] hook settings build failed; falling back to --disallowedTools:", msg);
                    // Surface to the user via an Obsidian Notice so this class of
                    // failure isn't just-a-console-line. Required for bug-report
                    // actionability — prior to this, "Claude Code mode provides no
                    // protection" presented as "no modal ever" with no indication
                    // where to look.
                    this.hostAdapter.notify(`Gryphon: advanced protections unavailable.\n\n${msg}`, { level: "error", timeoutMs: 20000 });
                }
                if (hookSettingsFile && fs.existsSync(hookSettingsFile)) {
                    try {
                        fs.unlinkSync(hookSettingsFile);
                    }
                    catch { /* ignore */ }
                }
                hookSettingsFile = null;
                hookSocketPath = null;
            }
        }
        // v0.5.6 → v0.9.x: Translate the user's active Gryphon
        // protected-patterns into CC's native deny-list. When hooks are ON,
        // the PreToolUse hook is the sole enforcement point — any deny-list
        // would short-circuit the approval modal (CC applies permissions.deny
        // *before* firing hooks), so we suppress it. When hooks are OFF,
        // or when hook registration failed above, we fall back to a
        // permissions-only settings file so Claude Code mode is never left
        // unprotected (Round-6 F1).
        //
        // v0.9.1: the previous implementation emitted one
        // `--disallowedTools <glob>` per rule on argv. With ~180 rules on
        // Windows that pushed past cmd.exe's 8191-char hard limit ("The
        // command line is too long" from the shim). Moving the list into
        // the settings JSON drops argv length to near-zero regardless of
        // rule count — CC reads permissions.deny from disk with no length
        // ceiling.
        const hooksActive = !!hookSettingsFile;
        // Deny-list fallback is ONLY for Protected Mode ON. If it's off,
        // the user has opted out of pattern-based enforcement entirely;
        // writing a deny-list would contradict that choice.
        //
        // The first Notice (for Auto-deny + !hooksActive) used to fire
        // BEFORE this block, unconditionally promising "basic enforcement".
        // That lied when denyGlobs ended up empty (user disabled all
        // defaults, or custom regexes produced no mappable globs). Compute
        // denyGlobs FIRST, then decide what the Notice should say.
        let denyGlobs = [];
        if (!hooksActive && protectedModeOn) {
            denyGlobs = security ? (0, gryphon_protect_1.buildDisallowedTools)(security) : [];
        }
        // Refusing protected operations is what Auto-deny asks for, and what an install without the check files does
        // anyway; reloading brings nothing back there. With no pattern in force the warning always comes.
        if (autoDenyProtected && protectedModeOn && !hooksActive && !(installWithoutCheckFiles && denyGlobs.length > 0)) {
            {
                const failed = Object.entries(hookPreflight)
                    .filter(([, v]) => !v)
                    .map(([k]) => k)
                    .join(", ");
                const reason = failed.length > 0
                    ? `preflight failed on ${failed}`
                    : "hook settings-file write failed (see Dev Tools console)";
                const notice = denyGlobs.length > 0
                    ? (`Gryphon: Auto-deny falling back to basic pattern enforcement — ` +
                        `normalized-input protection (fullwidth / zero-width Unicode) ` +
                        `is not active this session. Reason: ${reason}. ` +
                        `Reload Obsidian (Cmd/Ctrl+P → "Reload app without saving") to restore.`)
                    : (`Gryphon: NO PATTERN ENFORCEMENT this CLI session — ` +
                        `hook setup failed (${reason}) AND the deny-list fallback ` +
                        `produced zero globs (check your protected-pattern list). ` +
                        `Reload Obsidian to restore.`);
                this.hostAdapter.notify(notice, { level: "error", timeoutMs: 15000 });
            }
        }
        if (!hooksActive && protectedModeOn) {
            if (denyGlobs.length > 0) {
                try {
                    const permSettings = { ...(0, hook_settings_builder_1.buildPermissionsOnlySettings)([...denyGlobs, ...ownDeny]), ...scope.settingsKeys };
                    hookSettingsFile = (0, hook_settings_builder_1.writeHookSettingsFile)(permSettings);
                    args.push("--settings", hookSettingsFile);
                    if (installWithoutCheckFiles && !_saidNoCheckFiles) {
                        _saidNoCheckFiles = true; // once, not at every start
                        this.hostAdapter.notify(NO_CHECK_FILES_NOTE, { level: "info", timeoutMs: 15000 });
                    }
                }
                catch (e) {
                    // If we can't write the deny-list file (EROFS, ENOSPC,
                    // symlink-race with wx flag, etc.) the spawn still proceeds
                    // — but with no Gryphon-enforced protection in Claude Code mode. Log
                    // to Dev Tools so a user who reports "no approval modal
                    // appeared" has a trail.
                    const msg = (e && e.message) || String(e);
                    console.error("[gryphon/cli] fallback permissions file write failed:", msg);
                    // In Auto-deny mode, a fallback-write failure here leaves the
                    // session completely unprotected in CLI (no hooks, no deny-
                    // globs). The Notice a few lines above announced "falling
                    // back to basic enforcement" — but if THIS write also fails,
                    // the "basic" isn't there either. Show a second, more
                    // severe Notice making that explicit. (Hook-mode users who
                    // fall back here already saw the upstream "plugin files
                    // incomplete" Notice, so we skip to avoid redundant toasts.)
                    if (autoDenyProtected || installWithoutCheckFiles) {
                        this.hostAdapter.notify(`Gryphon: couldn't apply protected-pattern enforcement — ` +
                            `Auto-deny settings file write failed (${msg}). The CLI ` +
                            `will run without pattern enforcement this session. ` +
                            `Check available space / permissions on the system ` +
                            `temp directory, then restart Gryphon.`, { level: "error", timeoutMs: 20000 });
                    }
                }
            }
        }
        // Issue #25: scope keys (e.g. autoMemoryEnabled) still need a flag-
        // settings file when neither hooks nor the deny-list wrote one
        // (Protected Mode off, or an empty deny-list). With Protected Mode off
        // it also carries the approval store's deny rules — Claude Code
        // enforces permissions.deny without hooks, and a vault-resident
        // data.json can switch Protected Mode off.
        const storeDeny = [...(protectedModeOn ? [] : (0, gryphon_protect_1.buildApprovalsStoreDenyGlobs)()), ...ownDeny];
        if (!hookSettingsFile && (storeDeny.length > 0 || Object.keys(scope.settingsKeys).length > 0)) {
            try {
                const own = storeDeny.length > 0 ? (0, hook_settings_builder_1.buildPermissionsOnlySettings)(storeDeny) : {};
                hookSettingsFile = (0, hook_settings_builder_1.writeHookSettingsFile)({ ...own, ...scope.settingsKeys });
                args.push("--settings", hookSettingsFile);
            }
            catch (e) {
                console.error("[gryphon/cli] scope settings file write failed:", (e && e.message) || String(e));
            }
        }
        // Track for cleanup in _handleClose so we don't litter tmpdir.
        // Applies to hook-mode, fallback-mode and scope-only settings files.
        this._hookSettingsFile = hookSettingsFile;
        // Issue #25: strict MCP with a Gryphon-written allowlist (default: the
        // vault's own .mcp.json servers). A missing or malformed allowlist
        // launches strict with zero servers rather than failing the spawn, but
        // says so — otherwise the consumer's tools vanish silently.
        const scopeWarnings = [...scope.warnings];
        this._scopeMcpServerNames = [];
        this._mcpInitChecked = false;
        if (scope.mcpServers) {
            try {
                this._mcpConfigFile = (0, mcp_config_builder_1.writeMcpConfigFile)(scope.mcpServers, "gryphon-cc-mcp");
                args.push("--mcp-config", this._mcpConfigFile);
                // The "didn't connect" Notice covers vault + consumer servers. The
                // user's own (inherit mode) are theirs to manage — an OAuth server
                // reporting needs-auth shouldn't nag on every spawn.
                const personal = new Set(scope.personalMcpServerNames);
                this._scopeMcpServerNames = Object.keys(scope.mcpServers).filter((n) => !personal.has(n));
            }
            catch (e) {
                scopeWarnings.push(`couldn't write the MCP server list (${(e && e.message) || String(e)})`);
            }
        }
        args.push(...scope.args);
        if (scope.pendingApprovals.length > 0)
            this._reportPendingMcpApprovals(scope);
        if (scopeWarnings.length > 0) {
            // Issue #28: these can echo vault / ~/.claude.json content (V8's
            // JSON.parse message quotes the input) — escape and cap each one here,
            // the one sink they all reach. scope.warnings stays raw.
            const shown = scopeWarnings.map((w) => {
                const safe = gryphon_protect_1.mcpApprovals.displaySafe(w);
                return safe.length > 300 ? safe.slice(0, 299) + "…" : safe;
            });
            console.error("[gryphon/cli] launch scope:", shown.join("; "));
            this.hostAdapter.notify(`Gryphon: ${shown.join("; ")}. Claude Code is starting without ` +
                `those MCP servers, so their tools won't be available this session.`, { level: "warn", timeoutMs: 15000 });
        }
        // Issue #27: the consumer's memory files (its vault CLAUDE.md, @-imports
        // expanded) as ONE --append-system-prompt-file — a second one would
        // silently replace the first. Rebuilt per spawn, so edits apply on the
        // next process, as native memory does. A file that can't be read never
        // blocks chat, but it's never silent either: its rules are not in effect.
        if (scope.memoryFiles.length > 0) {
            const own = (0, gryphon_protect_1.ownFolder)({ vaultRoot: this.cwd, plugin: this.options.plugin });
            const mem = (0, memory_appendix_1.buildMemoryAppendix)(scope.memoryFiles, (f) => own.holds(f) || own.otherSettings(f));
            for (const w of mem.warnings)
                console.error("[gryphon/claude-code] memory:", w);
            if (mem.missing.length > 0) {
                const names = mem.missing.join(", ");
                console.error(`[gryphon/claude-code] consumer memory file(s) not found: ${names}`);
                this.hostAdapter.notify(`Gryphon: consumer memory file ${names} not found; its rules are NOT in effect this session.`, { level: "error", timeoutMs: 20000 });
            }
            if (mem.text) {
                try {
                    this._memoryFile = (0, memory_appendix_1.writeMemoryFile)(mem.text);
                    args.push("--append-system-prompt-file", this._memoryFile);
                }
                catch (e) {
                    const msg = (e && e.message) || String(e);
                    console.error("[gryphon/claude-code] memory file write failed:", msg);
                    this.hostAdapter.notify(`Gryphon: couldn't pass the consumer memory files to Claude Code (${msg}); their rules are NOT in effect this session.`, { level: "error", timeoutMs: 20000 });
                }
            }
        }
        // Compose --append-system-prompt. Deferred to here (rather than
        // earlier with the rest of args) because the fallback-mode hint
        // is only added when we know for certain this spawn will run in
        // deny-list mode — `hooksActive` is only reliable after the hook
        // pre-flight + settings-file write has either succeeded or thrown.
        //
        // Separator is " · " (not "\n\n") because on Windows we spawn via
        // `shell: true` which funnels the whole argv through cmd.exe, and
        // cmd.exe doesn't preserve newlines inside quoted args — a "\n\n"
        // join would silently truncate every subsequent flag (including
        // `--settings`, which is how hooks get registered). The bullet
        // char is model-legible and keeps the chunks visually distinct.
        const appendParts = [gryphon_protect_1.GRYPHON_SYSTEM_PROMPT_HINT];
        if (!hooksActive && protectedModeOn) {
            // Protected Mode ON + no hooks = auto-deny fallback path. CC returns
            // its own terse refusal to the model rather than our prescriptive
            // "open Settings → uncheck …" text, so we inject guidance telling
            // the model exactly what to say. Not added when Protected Mode
            // is OFF — there's no refusal to explain in that mode.
            appendParts.push(gryphon_protect_1.GRYPHON_FALLBACK_DENY_HINT);
        }
        if (typeof this.options.compactionSummary === "string" && this.options.compactionSummary.length > 0) {
            // Also flatten newlines inside the compaction summary itself.
            appendParts.push(this.options.compactionSummary.replace(/\s*\n\s*/g, " "));
        }
        args.push("--append-system-prompt", appendParts.join(" · "));
        // Plugin-specific args appended last — callers supply whatever they need.
        // Issue #39: drop flags that belong to other providers (codex/gemini)
        // so a multi-provider consumer can pass a shared extraArgs without
        // breaking spawns on the other CLIs.
        if (this.options.extraArgs && Array.isArray(this.options.extraArgs)) {
            const { filtered, dropped } = (0, gryphon_provider_config_1.filterExtraArgs)(this.options.extraArgs, "claude-code");
            if (dropped.length > 0) {
                // Round 4 review (SFH-1): use console.error not warn — DevTools
                // hides "warn" by default but shows "error", and consumers
                // routinely never open DevTools at all. error is louder; if a
                // consumer's allowedTools restriction is being silently no-op'd,
                // they should see it as soon as they open the panel.
                console.error(`[gryphon/claude-code] Dropped ${dropped.length} cross-provider flag(s) ` +
                    `from extraArgs: ${dropped.join(", ")}. Use options.extraProcessArgsByProvider ` +
                    `for clean per-provider targeting.`);
            }
            args.push(...filtered);
        }
        // Emit the full CC arg vector, hook-settings file path + contents,
        // and env-var wiring to `console.error` when the `devCliDebug`
        // toggle is on (Settings → Gryphon → Diagnostics → CLI debug
        // logging). Default off. GRYPHON_CLI_DEBUG env var is also
        // honored for headless / CI diagnostics where flipping a
        // settings toggle isn't practical.
        const debugCli = !!process.env.GRYPHON_CLI_DEBUG ||
            !!(plugin && plugin.settings && plugin.settings.devCliDebug);
        if (debugCli) {
            console.error("[gryphon/cli] spawn:", this.claudePath, args.join(" "));
            if (hookSettingsFile) {
                console.error("[gryphon/cli] hook settings:", hookSettingsFile);
                console.error("[gryphon/cli] GRYPHON_PERMISSION_SOCKET:", hookSocketPath);
                console.error("[gryphon/cli] hook node binary:", hookNodePath);
                // Dump the settings JSON contents inline. Without this, a
                // failure mode where CC silently rejects the file (bad shape,
                // unknown field, unreadable path) shows up only as "hooks
                // don't fire" — indistinguishable from a runtime failure
                // inside the hook script. Seeing the exact bytes we handed
                // CC lets us rule out the entire config path in one glance.
                try {
                    const contents = fs.readFileSync(hookSettingsFile, "utf8");
                    console.error("[gryphon/cli] hook settings contents:\n" + contents);
                }
                catch (e) {
                    console.error("[gryphon/cli] hook settings read-back failed:", e && e.message);
                }
            }
            else if (protectedModeOn) {
                // protectedModeOn ⇒ a security snapshot ⇒ a plugin.
                const p = plugin;
                console.error("[gryphon/cli] hooks disabled — findNodeBinary:", hookNodePath, "pluginDir:", typeof p.absolutePluginDir === "function" ? p.absolutePluginDir() : null);
            }
            // Always dump the per-component preflight so a "hooks silently
            // not firing" report is diagnosable from the log alone. Cheap —
            // a single line per spawn when debug logging is on.
            console.error("[gryphon/cli] hook preflight:", JSON.stringify(hookPreflight));
            console.error("[gryphon/cli] launch scope:", JSON.stringify(scope.summary));
        }
        const spawnEnv = (0, utils_1.cliEnv)();
        if (hookSocketPath) {
            spawnEnv.GRYPHON_PERMISSION_SOCKET = hookSocketPath;
        }
        // When CLI debug logging is on, ask hook scripts to append a
        // JSON trace line per invocation to a known file. Lets users
        // confirm hooks are actually firing and attach the raw CC-input
        // fingerprint to bug reports. Log grows only while debug is on.
        if (debugCli) {
            const traceFile = path.join(os.tmpdir(), "gryphon-hook-trace.log");
            spawnEnv.GRYPHON_HOOK_TRACE_FILE = traceFile;
            console.error("[gryphon/cli] GRYPHON_HOOK_TRACE_FILE:", traceFile);
        }
        // Windows .cmd / .bat spawn. Node.js refuses to spawn shim files
        // directly since CVE-2024-27980 (returns EINVAL), so we need to
        // route through cmd.exe. The original `shell:true` approach
        // worked for short arg sets but fails when an arg contains literal
        // `"` characters: cmd.exe's parser has no `\"` escape, the
        // embedded quote terminates the wrapper quote prematurely, and the
        // remainder of the arg gets re-tokenized as separate cmd.exe
        // tokens — which in our case (--append-system-prompt with text
        // like `no "The Gryphon plugin is blocking this"`) trips ENOENT
        // ("The system cannot find the file specified") on a stray
        // path-shaped token. User report 2026-05-04, Windows VM.
        //
        // The fix is the same wrapForCmdShim helper Codex / Gemini use:
        // build the cmd.exe /d /s /c command line ourselves with proper
        // CommandLineToArgvW quoting + cmd.exe metachar escaping +
        // newline collapse, then set windowsVerbatimArguments so Node
        // doesn't re-escape what we've already escaped. Stdin/stdout
        // pipes remain attached because cmd.exe inherits them; the
        // stream-json protocol still works.
        const spawnOpts = {
            cwd: this.cwd,
            env: spawnEnv,
            stdio: ["pipe", "pipe", "pipe"],
        };
        let spawnCommand = this.claudePath;
        let spawnArgs = args;
        if (gryphon_protect_1.winSpawn.isWindowsShim(this.claudePath)) {
            // Every double quote costs six characters of the 8,191 a line may have.
            const own = args.indexOf("--append-system-prompt") + 1;
            const wrapped = gryphon_protect_1.winSpawn.wrapForCmdShim(this.claudePath, args.map((a, i) => (own && i === own ? a.replace(/"/g, "'") : a)));
            spawnCommand = wrapped.command;
            spawnArgs = wrapped.args;
            Object.assign(spawnOpts, wrapped.options);
        }
        // Snapshot just enough spawn context for _handleProcessError to
        // report if the OS rejects the launch (EINVAL, ENOENT, EACCES).
        // Kept small on purpose — args can contain a long system prompt and
        // we don't want to dump the whole thing into user-facing logs.
        this._lastSpawnDiagnostic = {
            windowsWrapped: spawnCommand !== this.claudePath,
            argCount: args.length,
            firstFive: args.slice(0, 5),
            lastFive: args.slice(-5),
            resumeSessionId: this.options.resumeSessionId || null,
            hookSettingsFile: hookSettingsFile,
        };
        // managedSpawn: detached process group on POSIX so killProcessTree can
        // reap the whole tree (claude + its MCP-server grandchildren), tracked
        // in the subprocess registry for guaranteed cleanup on unload / exit.
        // stdio is all "pipe", so the child's streams are non-null.
        const proc = (0, subprocess_registry_1.managedSpawn)(spawnCommand, spawnArgs, spawnOpts, { label: "claude-code" });
        this.process = proc;
        this.alive = true;
        this.buffer = "";
        this.lastCumulativeCost = 0;
        // Guard every event handler against firing for a process that's
        // no longer current. During stale-session recovery we kill the
        // old CC and spawn a new one; the old process's stderr/close
        // events can still fire AFTER the new one is running, so we
        // bind a closed-over `proc` reference and only dispatch if it
        // still matches this.process.
        const forThisProcess = () => this.process === proc;
        proc.stdout.on("data", (data) => { if (forThisProcess())
            this._handleStdout(data); });
        proc.stderr.on("data", (data) => { if (forThisProcess())
            this._handleStderr(data); });
        proc.on("close", (code) => { if (forThisProcess())
            this._handleClose(code); });
        proc.on("error", (err) => { if (forThisProcess())
            this._handleProcessError(err); });
    }
    send(prompt, options) {
        if (options && typeof options.maxUsdBudget === "number" && (!(options.maxUsdBudget > 0) || !isFinite(options.maxUsdBudget))) {
            throw new RangeError(`maxUsdBudget must be positive (got ${options.maxUsdBudget})`);
        }
        // R7 cancellation: when the consumer passes an AbortSignal, route it to
        // abort() so the child process tree is reaped promptly rather than left
        // to run to completion. abort() is idempotent and tree-kills. Opt-in —
        // existing callers that pass no signal are unaffected.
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
        // When structuredOutput is set, wrap _doOneTurn in inject + parse +
        // validate + retry up to maxRetries (default 3). On exhaustion throw
        // CliStructuredOutputError(reason: "budget-exhausted"). Backwards-compat
        // path (no option) falls through to _doOneTurn unchanged.
        if (options && options.structuredOutput) {
            const maxRetries = options.structuredOutput.maxRetries ?? 3;
            const enrichedPrompt = (0, cli_structured_output_1.injectSchemaHint)(prompt, options.structuredOutput);
            const savedOnDone = this.onDone;
            // Suppress the per-turn onDone from _processEvent — we call it
            // ourselves on success with the enriched result (json + text).
            this.onDone = null;
            const loop = async () => {
                let lastError = null;
                // Each failed attempt still costs money; the per-call cap covers
                // the sum of all attempts' own costs within this send() (#53).
                let callSpent = 0; // #53: sum of this send()\'s own turn costs
                try {
                    for (let attempt = 1; attempt <= maxRetries; attempt++) {
                        const turnResult = await this._doOneTurn(enrichedPrompt);
                        // Keep lastCumulativeCost in sync when _spawnOverride is active
                        // (the real path updates it via _processEvent; the override bypasses that).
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
                    throw new cli_structured_output_1.CliStructuredOutputError(`structured-output budget exhausted after ${maxRetries} attempts on claude-code: ${lastError && lastError.message}`, {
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
            return this._doOneTurn(prompt).then((result) => {
                // Keep lastCumulativeCost in sync when _spawnOverride is active
                // (the real path updates it via _processEvent; the override bypasses that).
                if (this._spawnOverride)
                    this.lastCumulativeCost = (0, budget_guard_1.nextCumulative)(this.lastCumulativeCost, result);
                // Issue #53: an unknown cost stops the call (never counted as $0).
                (0, budget_guard_1.checkCliBudget)(options.maxUsdBudget, 0, result, (m) => { if (this.hostAdapter && this.hostAdapter.notify)
                    this.hostAdapter.notify(m, { level: "warn" }); });
                return result;
            });
        }
        return this._doOneTurn(prompt);
    }
    /**
     * Execute one prompt turn and return a Promise that resolves with the
     * result object {text, cost, cumulativeCost, sessionId, duration,
     * contextTokens, thinking?}.
     *
     * When _spawnOverride is set (test-harness injection), delegates directly
     * to the override function. Otherwise runs the real persistent-process
     * stdin write → stream-json event → result pipeline.
     */
    _doOneTurn(prompt) {
        if (this._spawnOverride) {
            return this._spawnOverride(prompt);
        }
        if (!this.alive || !this.process)
            this.spawn();
        // v0.5.12 supersede handling. Without `-p`, CC stays alive across
        // turns — which means an in-flight turn's result could arrive and
        // be matched to a NEWER pendingResolve that the supersede installed,
        // so the user's new prompt would appear to be answered by the old
        // one. Tracking turn IDs is brittle (CC doesn't echo our prompt
        // id); safer to kill+respawn CC when the user supersedes. The
        // common wait-then-send path is unaffected because pendingReject
        // is null by the time the next send() runs.
        if (this.pendingReject) {
            const reject = this.pendingReject;
            this.pendingResolve = null;
            this.pendingReject = null;
            if (this.process) {
                try {
                    (0, subprocess_registry_1.killProcessTree)(this.process, "SIGTERM");
                }
                catch { /* best-effort */ }
                this.process = null;
            }
            this.alive = false;
            this.spawn();
            reject(new Error("Superseded by new message"));
        }
        // Preflight failure (R5): the initial spawn() above — or the supersede
        // re-spawn — couldn't resolve a usable claude binary and left no process
        // (e.g. the CLI was uninstalled/downgraded mid-session). Reject this turn
        // cleanly with the actionable message instead of falling through to
        // _writePrompt and dereferencing a null stdin (opaque TypeError) or hanging.
        if (!this.process) {
            return Promise.reject(this._lastSpawnError || new Error("Claude CLI failed to start."));
        }
        // Remember the prompt so we can re-send transparently if we hit
        // the "stale session" recovery path below.
        this._lastPrompt = prompt;
        return new Promise((resolve, reject) => {
            this.pendingResolve = resolve;
            this.pendingReject = reject;
            this.turnText = "";
            this._writePrompt(prompt, reject);
        });
    }
    _writePrompt(prompt, onWriteError) {
        const msg = JSON.stringify({
            type: "user",
            message: { role: "user", content: prompt },
        });
        try {
            // A null process throws here and lands in onWriteError, as before.
            this.process.stdin.write(msg + "\n");
        }
        catch (err) {
            if (onWriteError)
                onWriteError(err);
        }
    }
    /**
     * CC prints "No conversation found with session ID: <uuid>" to stderr
     * when `--resume` points at a session that's no longer in its local
     * store (jsonl rotated, CC upgraded, user ran `claude --clear-history`,
     * etc.). The process then exits and Gryphon hangs waiting for a result.
     *
     * Recovery: notify the host to clear its stored lastSessionId, kill the
     * dead CC, respawn WITHOUT --resume, re-send the prompt. The user sees
     * a brief pause plus a system message explaining what happened, then
     * their answer streams in normally.
     *
     * The recovery fires at most once per provider instance (`_staleRecoveryFired`),
     * so if the fresh spawn somehow also fails, we surface that error to the
     * user rather than looping.
     */
    _handleStaleSession() {
        if (this._staleRecoveryFired)
            return;
        this._staleRecoveryFired = true;
        const prompt = this._lastPrompt;
        // Tear down the failed process.
        if (this.process) {
            try {
                (0, subprocess_registry_1.killProcessTree)(this.process, "SIGTERM");
            }
            catch { /* best-effort */ }
            this.process = null;
        }
        this.alive = false;
        // Drop the stale resume so spawn() doesn't pass --resume again.
        this.options.resumeSessionId = undefined;
        this.sessionId = null;
        // Ask the host (chat-view) to wipe its persisted lastSessionId too.
        // Without this, the NEXT provider constructed by the factory would
        // re-read the stale ID from settings and fail the same way.
        if (typeof this.onSessionExpired === "function") {
            try {
                this.onSessionExpired();
            }
            catch { /* best-effort */ }
        }
        // Respawn and re-send the pending prompt.
        this.spawn();
        // Preflight failure (R5): the re-spawn couldn't resolve a usable binary
        // (e.g. the CLI was uninstalled mid-session). Surface the actionable
        // message rather than writing to a null stdin.
        if (!this.process) {
            if (this.pendingReject) {
                this.pendingReject(this._lastSpawnError || new Error("Claude CLI failed to start."));
            }
            return;
        }
        if (prompt) {
            this._writePrompt(prompt, (err) => {
                if (this.pendingReject)
                    this.pendingReject(err);
            });
        }
    }
    _handleStdout(data) {
        this.buffer += data.toString();
        const lines = this.buffer.split("\n");
        this.buffer = lines.pop() || "";
        for (const line of lines) {
            if (!line.trim())
                continue;
            try {
                const parsed = JSON.parse(line);
                this._processEvent(parsed);
            }
            catch (e) {
                if (!(e instanceof SyntaxError)) {
                    console.error("ClaudeCodeProvider: error processing event:", e);
                }
            }
        }
    }
    _processEvent(raw) {
        if (raw.type === "system") {
            if (raw.subtype === "init") {
                this.sessionId = raw.session_id;
                // Capture the concrete model ID (e.g. "claude-opus-4-7") that the
                // CLI resolved our alias ("opus") to. Lets the UI show the real
                // version without hardcoding anything.
                if (raw.model)
                    this.resolvedModel = raw.model;
                this._checkScopedMcpServers(raw.mcp_servers);
                if (this.onMessage)
                    this.onMessage("", "init");
            }
            return;
        }
        if (raw.type === "stream_event") {
            const event = raw.event || {};
            // Block-start padding: when a NEW text content block begins
            // and turnText already has content from a prior block (typical
            // shape: model emitted text → called a tool → emits a new text
            // block with the deny copy), insert a paragraph break so the
            // two blocks don't visually run together. Without this, the
            // text-delta handler below pure-concatenates, producing
            // "...deletion now.This operation matches..." with no space.
            // User report 2026-05-04. Idempotent: skips if turnText is
            // empty or already ends in `\n\n`.
            if (event.type === "content_block_start" &&
                event.content_block?.type === "text" &&
                this.turnText &&
                !this.turnText.endsWith("\n\n")) {
                this.turnText += this.turnText.endsWith("\n") ? "\n" : "\n\n";
            }
            if (event.type === "content_block_delta" &&
                event.delta?.type === "text_delta" && event.delta.text) {
                this.turnText += event.delta.text;
                if (this.onMessage)
                    this.onMessage(this.turnText, "replace");
            }
            else if (event.type === "content_block_delta" &&
                event.delta?.type === "thinking_delta" &&
                typeof event.delta.thinking === "string") {
                // Issue #4: assemble streamed thinking_delta events. Each delta
                // carries a chunk plus the index of the content block it
                // belongs to; we buffer per-index so concurrent thinking blocks
                // (rare but possible) don't merge.
                const idx = typeof event.index === "number" ? event.index : 0;
                this._thinkingByIndex[idx] = (this._thinkingByIndex[idx] || "") + event.delta.thinking;
            }
            return;
        }
        if (raw.type === "assistant" && raw.message?.content) {
            for (const block of raw.message.content) {
                if (block.type === "text" && block.text) {
                    // Append-or-set semantics: stream_event content_block_delta
                    // events accumulate streamed deltas into turnText. The
                    // `assistant` event delivers the FINAL form of each assistant
                    // message — for compound prompts ("summarize then delete"
                    // where the delete is denied), CC produces TWO assistant
                    // messages: the first carries the summary (which streamed
                    // through deltas), and the second carries the deny copy
                    // WITHOUT streaming (it's emitted as a single complete
                    // assistant event with content[].text — there are no
                    // intervening deltas because the model didn't generate it
                    // token-by-token; it arrived from the tool-error path).
                    //
                    // Old code: `if (!this.turnText) this.turnText = block.text` —
                    // skipped the deny block because turnText already held the
                    // summary. User saw the summary but the deny disappeared.
                    //
                    // New code: if turnText is empty OR doesn't already contain
                    // this block's text, append (with a paragraph break for
                    // readability when there's prior content). The
                    // already-contains check avoids double-rendering when the
                    // deltas already streamed the block.
                    // User report 2026-05-03.
                    if (!this.turnText) {
                        this.turnText = block.text;
                    }
                    else if (!this.turnText.includes(block.text)) {
                        this.turnText = this.turnText + "\n\n" + block.text;
                    }
                    if (this.onMessage)
                        this.onMessage(this.turnText, "replace");
                }
                if (block.type === "tool_use") {
                    if (this.onMessage)
                        this.onMessage(block.name, "tool");
                }
                // Issue #4: capture full thinking blocks. Some CC versions emit
                // the complete block in the assistant event rather than via
                // streamed deltas; handle both shapes.
                if (block.type === "thinking" && typeof block.thinking === "string" && block.thinking.length > 0) {
                    this.turnThinking.push(block.thinking);
                }
                else if (block.type === "redacted_thinking") {
                    this.turnThinking.push("[redacted thinking]");
                }
            }
            // Track context from the LAST assistant message's usage (per-API-call, not cumulative).
            // Only input tokens count against the context window — not output tokens.
            if (raw.message?.usage) {
                const u = raw.message.usage;
                this.contextTokens =
                    (u.input_tokens || 0) +
                        (u.cache_creation_input_tokens || 0) +
                        (u.cache_read_input_tokens || 0);
            }
            return;
        }
        if (raw.type === "tool_use") {
            if (this.onMessage)
                this.onMessage(raw.name || "unknown", "tool");
            return;
        }
        if (raw.type === "tool_result") {
            return;
        }
        if (raw.type === "result") {
            // Issue #53: a result without a usable total_cost_usd is an UNKNOWN
            // cost — keep the running total (never reset it to 0) and flag the
            // turn so a budgeted call stops instead of counting it as $0.
            const costUnknown = !(0, budget_guard_1.isKnownCost)(raw.total_cost_usd);
            const cumulativeCost = costUnknown ? this.lastCumulativeCost : raw.total_cost_usd;
            const turnCost = cumulativeCost - this.lastCumulativeCost;
            this.lastCumulativeCost = cumulativeCost;
            // Don't overwrite contextTokens from result — it's cumulative across
            // all API calls in the turn. The assistant message usage is per-call.
            // Issue #4: flush any streamed thinking_delta buffers into the
            // turn-thinking list so the result carries every block.
            const indexedThinking = Object.keys(this._thinkingByIndex)
                .sort((a, b) => Number(a) - Number(b))
                .map((k) => this._thinkingByIndex[k])
                .filter((s) => typeof s === "string" && s.length > 0);
            const turnThinking = [...this.turnThinking, ...indexedThinking];
            // Prefer the streaming-accumulated turnText over CC's `raw.result`.
            // For compound prompts ("summarize then delete X" where one
            // sub-request hits a protected pattern), the agent loop produces
            // TWO assistant chunks: the safe answer (summary) BEFORE the tool
            // call, and the deny text AFTER. CC's `raw.result` field carries
            // only the LAST assistant chunk's text (the deny), while turnText
            // accumulates BOTH chunks via stream_event content_block_delta.
            // Using raw.result drops the safe sub-answer the user already
            // saw streaming in — it appears, then disappears at turn end
            // when onDone overrides the bubble. Using turnText preserves the
            // full transcript. raw.result is a defensive fallback for the
            // edge case where streaming produced no text at all.
            // User report 2026-05-03.
            const text = this.turnText || raw.result || "";
            const result = {
                text,
                cost: turnCost,
                cumulativeCost,
                ...(costUnknown ? { costUnknown: true } : {}),
                sessionId: raw.session_id || this.sessionId,
                duration: raw.duration_ms,
                contextTokens: this.contextTokens,
                thinking: turnThinking.length > 0 ? turnThinking : undefined,
            };
            if (this.onDone)
                this.onDone(result);
            if (this.pendingResolve) {
                this.pendingResolve(result);
                this.pendingResolve = null;
                this.pendingReject = null;
            }
            this.turnText = "";
            this.turnThinking = [];
            this._thinkingByIndex = {};
        }
    }
    /**
     * Issue #25 (Design rev 2): the vault defines MCP servers nothing outside
     * the vault has approved, so they were left out of this launch. The host
     * owns the UX (a Notice with a Review action → approval modal) via the
     * optional `hostAdapter.mcpApprovalsPending`; a host without it still gets
     * a plain Notice, so a server never goes missing silently.
     */
    _reportPendingMcpApprovals(scope) {
        const pending = scope.pendingApprovals;
        const host = this.hostAdapter;
        if (host && typeof host.mcpApprovalsPending === "function") {
            try {
                host.mcpApprovalsPending({ cwd: this.cwd, vaultKey: scope.vaultKey, pending });
                return;
            }
            catch (e) {
                console.error("[gryphon/cli] mcpApprovalsPending host hook failed:", (e && e.message) || e);
            }
        }
        const shown = (n) => gryphon_protect_1.mcpApprovals.displaySafe(n);
        const names = pending.map((p) => (p.reason === "changed" ? `${shown(p.name)} (changed since you approved it)` : shown(p.name)));
        const many = pending.length > 1;
        host.notify(`Gryphon: this vault defines MCP server${many ? "s" : ""} ${names.join(", ")} that ` +
            `${many ? "haven't" : "hasn't"} been approved, so ${many ? "they" : "it"} won't run.`, { level: "warn", timeoutMs: 15000 });
    }
    /**
     * Issue #25: tell the user when a server on Gryphon's MCP allowlist didn't
     * come up (e.g. the vault's `python3 -m <server>` errors at launch) — the
     * realistic way a consumer's tools go missing. Only our allowlist is
     * checked: under "inherit" the user's own servers are their business.
     * Once per spawn; "pending" is still connecting, not a failure.
     */
    _checkScopedMcpServers(servers) {
        if (this._mcpInitChecked)
            return;
        this._mcpInitChecked = true;
        const wanted = new Set(this._scopeMcpServerNames || []);
        if (wanted.size === 0 || !Array.isArray(servers))
            return;
        const down = servers
            .filter((s) => !!s && wanted.has(s.name) && s.status !== "connected" && s.status !== "pending")
            .map((s) => gryphon_protect_1.mcpApprovals.displaySafe(`${s.name} (${s.status || "unknown"})`));
        if (down.length === 0)
            return;
        const many = down.length > 1;
        this.hostAdapter.notify(`Gryphon: MCP server${many ? "s" : ""} ${down.join(", ")} didn't connect — ` +
            `${many ? "their" : "its"} tools aren't available this session. Check the server command in the vault's .mcp.json.`, { level: "warn", timeoutMs: 15000 });
    }
    _handleStderr(data) {
        const raw = data.toString();
        // Keep a rolling tail so _handleClose has something to surface if CC
        // dies before emitting a result event. Append first, trim to the
        // last 4KB — cheap enough on every stderr chunk.
        if (raw) {
            this._stderrTail = (this._stderrTail + raw).slice(-4096);
        }
        const text = raw.trim();
        if (!text)
            return;
        // Stale-session detection: CC writes this exact sentence to stderr
        // when --resume points at a missing session. Intercept before
        // surfacing to the user — we can recover transparently.
        if (/No conversation found with session ID/i.test(text)) {
            this._handleStaleSession();
            return;
        }
        if (this.onError)
            this.onError(text);
    }
    _handleClose(code) {
        this.alive = false;
        this.process = null;
        this._cleanupSpawnFiles();
        if (this.pendingReject) {
            this.pendingReject(new Error(this._formatCloseError(code)));
            this.pendingResolve = null;
            this.pendingReject = null;
        }
        // Reset the tail for the next spawn so stale stderr from a prior
        // process can't leak into a future close message.
        this._stderrTail = "";
    }
    /**
     * Build a user-facing error message for an unexpected CLI exit.
     *
     * CC typically exits 0 with a result event on normal completion. An
     * exit BEFORE a result event means one of:
     *   - An invalid arg (flag parse error, unknown model, bad --settings)
     *   - A runtime crash (uncaught exception, permission problem)
     *   - A hook/IPC chain that ate the turn (rare, but has happened)
     *   - Something matched `--disallowedTools` and CC didn't recover
     *
     * None of these are debuggable from "exit code 1" alone. Including
     * the stderr tail turns the ticket from "unactionable" into "here's
     * the exact error the CLI printed" — the user can match it against
     * their settings or paste it into a bug report.
     */
    _formatCloseError(code) {
        const stderr = (this._stderrTail || "").trim();
        const header = code === 0
            ? "Claude Code ended without producing a response."
            : `Claude Code exited unexpectedly (exit code ${code}).`;
        const parts = [header];
        if (stderr) {
            // Last 6 non-empty lines — CC's informative errors are typically
            // 1-3 lines; 6 covers stack-trace-adjacent context without
            // dumping multi-KB spew into the chat view.
            const tail = stderr
                .split(/\r?\n/)
                .map((l) => l.trim())
                .filter(Boolean)
                .slice(-6)
                .join("\n");
            // Redact paths / keys from the surfaced error so a user sharing
            // a bug report (screenshot, copy-paste) doesn't inadvertently
            // leak their home directory layout, vault location, or any
            // API-key fragment that CC might have echoed in a debug line.
            // The redactions are best-effort — this isn't a security
            // boundary, but it's cheap insurance against the common
            // screenshot-into-GitHub-issue flow.
            const redacted = this._redactStderrForDisplay(tail);
            parts.push(`\n\nDetails from Claude Code:\n${redacted}`);
        }
        parts.push("\n\nCommon causes: a tool call matched a rule and couldn't " +
            "recover, a path was outside the vault, or the CLI hit an " +
            "internal error. Try asking again. For more detail, turn on " +
            "Settings → Gryphon → Diagnostics → CLI debug logging and " +
            "repeat — the Developer Tools console will have the full " +
            "invocation context.");
        return parts.join("");
    }
    /**
     * Replace paths / API-key fragments / vault root in stderr text
     * before it's surfaced to the user in an error message. Targets
     * the common bug-report flow where users screenshot the chat
     * panel; the error line shouldn't expose their username, home
     * directory, or any provider-key fragment that CC may have echoed.
     */
    _redactStderrForDisplay(text) {
        if (typeof text !== "string" || !text)
            return text;
        let out = text;
        const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        // Replace home directory (safely — falls back to no-op if
        // os.homedir() isn't resolvable in the test harness).
        try {
            const home = os.homedir();
            if (home && home.length >= 3) {
                out = out.replace(new RegExp(escapeRe(home), "g"), "~");
            }
        }
        catch { /* os.homedir unavailable; skip */ }
        // Replace the vault root path too — users who keep their vault
        // in a non-home location (e.g., /mnt/vault/, D:\Vault\) would
        // still leak that path via echoed CC error lines. cwd is the
        // vault root per claude-code spawn contract.
        if (this.cwd && typeof this.cwd === "string" && this.cwd.length >= 3) {
            try {
                out = out.replace(new RegExp(escapeRe(this.cwd), "g"), "<vault>");
            }
            catch { /* bad path; skip */ }
        }
        // Redact any sk-ant-* fragment that CC ever echoes in debug
        // output (low risk today; defense-in-depth for future CC builds).
        out = out.replace(/sk-ant-[A-Za-z0-9_-]{8,}/g, "sk-ant-***REDACTED***");
        return out;
    }
    _handleProcessError(err) {
        this.alive = false;
        this._cleanupSpawnFiles();
        // Log the full spawn context on any proc error. EINVAL in particular
        // is uninformative on its own (it just means the OS refused the exec
        // call) — without the claudePath, shell flag, platform, and arg
        // fingerprint alongside it, a user report of "spawn EINVAL" is
        // unactionable. This is the diagnostic that turns the next
        // repro-in-the-wild into a fixable ticket.
        try {
            const args = this._lastSpawnDiagnostic || {};
            console.error("[gryphon/cli] process error:", {
                code: err && err.code,
                errno: err && err.errno,
                syscall: err && err.syscall,
                message: err && err.message,
            }, "context:", {
                claudePath: this.claudePath,
                platform: process.platform,
                windowsWrapped: args.windowsWrapped,
                argCount: args.argCount,
                firstFiveArgs: args.firstFive,
                lastFiveArgs: args.lastFive,
                resumeSessionId: args.resumeSessionId,
                hookSettingsFile: args.hookSettingsFile,
            });
        }
        catch { /* logging must never throw */ }
        if (this.pendingReject) {
            this.pendingReject(err);
            this.pendingResolve = null;
            this.pendingReject = null;
        }
    }
    /**
     * Remove the per-spawn temp files (--settings and, issue #25,
     * --mcp-config). Best-effort: neither auto-loads anywhere (CC only sees
     * them when we pass the flags explicitly), both are owner-only (0600) —
     * the MCP file can carry server env such as tokens — and the onload
     * orphan sweeper reaps stragglers, so a failed unlink is logged and
     * swallowed.
     */
    _cleanupSpawnFiles() {
        for (const key of ["_hookSettingsFile", "_mcpConfigFile", "_memoryFile"]) {
            const file = this[key];
            if (!file)
                continue;
            this[key] = null;
            try {
                if (fs.existsSync(file))
                    fs.unlinkSync(file);
            }
            catch (e) {
                console.warn(`[gryphon/cli] failed to remove temp file ${file}: ${e.message}`);
            }
        }
    }
    abort() {
        if (this.process) {
            try {
                this.process.stdin.end();
            }
            catch { /* best-effort */ }
            // Tree-kill: take down claude AND its MCP-server grandchildren, not
            // just the direct pid. SIGTERM first, SIGKILL the group after 5s if
            // it's still alive.
            const proc = this.process;
            // Guard the SIGTERM the same way codex/gemini do, so a throw here
            // can't skip the `this.process = null` / `this.alive = false` cleanup
            // below and strand a process the caller has already dropped its
            // reference to (killProcessTree is internally non-throwing, but the
            // caller's best-effort catch makes this defence load-bearing).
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
        // Clean up the per-spawn settings file directly here. The async
        // `close` event that fires when CC dies is guarded by
        // `forThisProcess()` which returns false once we null out
        // `this.process` above — so _handleClose won't fire, and without
        // this explicit cleanup the settings file would leak on every
        // plugin disable/re-enable cycle (observed during Stage-8 QA as
        // growing accumulation in $TMPDIR).
        this._cleanupSpawnFiles();
        if (this.pendingReject) {
            this.pendingReject(new Error("Aborted"));
            this.pendingResolve = null;
            this.pendingReject = null;
        }
    }
    isAlive() { return this.alive && this.process !== null; }
    // Claude Code mode: cost comes from Claude Code's `total_cost_usd` field, which
    // Anthropic computes server-side. Authoritative.
    get costIsEstimate() { return false; }
}
exports.ClaudeCodeProvider = ClaudeCodeProvider;
