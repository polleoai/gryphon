/**
 * Shared utilities for the Gryphon plugin.
 *
 *   findClaudeBinary     — Locate the `claude` CLI the user already installed
 *   findNodeBinary       — Locate a real `node` binary for hook scripts to run
 *   buildEnhancedPath    — PATH env with common binary locations prepended
 *   detectFlatpakSandbox — Detect if Obsidian is running inside Flatpak
 *
 * The discovery helpers are cache-aware so callers can hit them repeatedly
 * without paying shell-spawn costs. `clearBinaryDiscoveryCache()` is the
 * escape hatch for a "re-detect" button or a settings-reload flow.
 */
declare function clearBinaryDiscoveryCache(): void;
/** Ask silent programs and a silent login shell again. */
declare function _forgetSilence(): void;
declare function parseVersion(raw: unknown): number[] | null;
declare function compareVersions(a: number[], b: number[]): number;
declare function _versionProbeTimeoutFor(binPath: string): number;
/**
 * Installed programs of this name that aren't used, and why: one didn't answer in time,
 * one is below the minimum version. None inside the vault.
 */
declare function unusableBinaries(binName: string, vaultRoot?: string | null): Array<{
    path: string;
    why: "no-answer" | "too-old";
}>;
/** A version somebody asked for earlier; never runs anything. */
declare function knownVersion(binPath: string): number[] | null;
declare function _versionSignatureFor(binName: string): RegExp | undefined;
declare function probeVersion(binPath: string, run?: (p: string) => string, signature?: RegExp): number[] | null;
declare function _pickNewestValid(present: string[], minVersion: string, signature?: RegExp): {
    path: string;
    version: number[];
} | null;
/**
 * Locate the `claude` CLI the user has already installed. Returns an
 * absolute path, or null if nothing found.
 *
 * Search order:
 *   1. Common user-level install locations (inside $HOME — accessible
 *      to both unsandboxed AND Flatpak-sandboxed Obsidian)
 *   2. Common system-level locations (only reachable without a sandbox)
 *   3. Obsidian's own process.env.PATH — typically minimal when Obsidian
 *      is launched from a desktop entry rather than a shell
 *   4. The user's login-shell PATH — catches nvm/asdf/rbenv/volta
 *      installations and custom prefixes that never reach Electron's env
 *
 * Cached after the first call. Use `clearBinaryDiscoveryCache()` to
 * force a fresh probe (e.g. from a "re-detect" settings button).
 */
declare function _findClaudeBinaryCached(vaultRoot?: string | null): string | null;
declare function _collectPresentBinaries(candidates: (string | undefined)[], binName: string, isWindows: boolean, vaultRoot?: string | null): string[];
/**
 * Locate a real `node` binary for hook scripts to run under. In Obsidian,
 * `process.execPath` is the Electron renderer binary, which cannot execute
 * a plain JS file from argv — handing that to the CLI's hook `command`
 * silently fails. We probe common Node install locations, fall back to
 * PATH, and finally try the user's login shell.
 */
declare function _findNodeBinaryCached(vaultRoot?: string | null): string | null;
declare function _findViaLoginShell(binName: string, runner?: (shell: string, args: string[]) => string): string | null;
/**
 * Locate the OpenAI Codex CLI. Same search pattern as findClaudeBinary,
 * with one extra macOS-specific candidate: the Codex.app bundle ships
 * the binary at /Applications/Codex.app/Contents/Resources/codex, which
 * isn't on PATH unless the user explicitly symlinks it.
 *
 * Returns absolute path or null. Cached.
 */
declare function _findCodexBinaryCached(vaultRoot?: string | null): string | null;
/**
 * Locate the Google Gemini CLI. Search pattern matches findClaudeBinary.
 * Returns absolute path or null. Cached.
 */
declare function _findGeminiBinaryCached(vaultRoot?: string | null): string | null;
/**
 * Locate the Google Antigravity CLI (`agy`). Unlike claude/codex/gemini,
 * Antigravity ships as a single Go binary installed via
 * `curl -fsSL https://antigravity.google/cli/install.sh | bash` — there is
 * no Node/npm involved, so none of the npm-global/volta/bun candidate
 * prefixes the other three finders use apply here.
 *
 * The installer's default target (verified against
 * antigravity.google/cli/install.sh and antigravity.google/docs/cli/install,
 * 2026-07-27) is `$HOME/.local/bin/agy` on macOS/Linux and
 * `%LOCALAPPDATA%\agy\bin\agy.exe` on Windows. Both support a `--dir`
 * override the user may have used at install time; the login-shell PATH
 * fallback inside `_collectPresentBinaries` still catches that case, same
 * as it does for the other three CLIs.
 *
 * Returns absolute path or null. Cached.
 */
declare function _findAntigravityBinaryCached(vaultRoot?: string | null): string | null;
declare function buildEnhancedPath(): string;
/**
 * A model, an effort or a chat id as it goes on an assistant's command line. They come
 * from the vault's settings file: only a plain value passes, never an option.
 */
declare function plainValue(v: unknown): string | null;
/**
 * The environment of every assistant start. The second value tells Windows not to
 * look for programs in the current folder first, which is the vault: npm's own
 * start files call plain `node`.
 */
declare function cliEnv(extra?: Record<string, string | undefined>): NodeJS.ProcessEnv;
/**
 * Detect whether Obsidian (and therefore Gryphon) is running inside a
 * Flatpak sandbox. Two independent signals — the env var is the
 * standard Flatpak contract, the info file is a fallback for contexts
 * where the env isn't preserved. Returns `{ isFlatpak, appId }`.
 *
 * Used to tailor CLI-mode diagnostic messages: inside a sandbox,
 * `claude` installed at /usr/bin is invisible to the plugin, and the
 * "not found" error should say why rather than be generic.
 */
declare function detectFlatpakSandbox(): {
    isFlatpak: boolean;
    appId: string | null;
};
/**
 * Collapse the user's home-directory prefix in a filesystem path to `~`
 * so the OS username isn't exposed in UI strings, detection pills,
 * welcome cards, or screenshots. Unchanged if the path is outside
 * home or if `home` is unknown.
 *
 * Example:
 *   displayPath("/Users/alice/.npm-global/bin/claude")
 *     → "~/.npm-global/bin/claude"
 *
 * Screenshot exposure is the concrete risk this guards against —
 * the welcome card and Settings CLI-path pill both render detection
 * results that could otherwise leak the OS username into README
 * screenshots and demo recordings.
 */
declare function displayPath(p: string): string;
declare function displayPath(p: unknown): unknown;
type ResolveResult = {
    ok: true;
    path: string;
    version: number[] | null;
    instead_of?: string;
    instead_why?: string;
} | {
    ok: false;
    error: "not-found" | "too-old" | "no-answer";
    detail: string;
};
/**
 * The binary finders every caller goes through: this module's own resolution
 * (_detectFor) and other modules, via the exported wrappers below. It is the
 * one replaceable seam — a test substitutes a finder here, because ESM exports
 * are read-only bindings and can't be patched in place.
 */
declare const binaryFinders: {
    findClaudeBinary: typeof _findClaudeBinaryCached;
    findCodexBinary: typeof _findCodexBinaryCached;
    findGeminiBinary: typeof _findGeminiBinaryCached;
    findAntigravityBinary: typeof _findAntigravityBinaryCached;
    findNodeBinary: typeof _findNodeBinaryCached;
};
declare function findClaudeBinary(vaultRoot?: string | null): string | null;
declare function findCodexBinary(vaultRoot?: string | null): string | null;
declare function findGeminiBinary(vaultRoot?: string | null): string | null;
declare function findAntigravityBinary(vaultRoot?: string | null): string | null;
declare function findNodeBinary(vaultRoot?: string | null): string | null;
/** What to tell the user when another copy runs than the one that was set. */
declare function otherCopyNotice(label: string, resolved: {
    path: string;
    instead_of?: string;
    instead_why?: string;
}): string | null;
/** What the chat says when only a Claude Code below the minimum version is there. */
declare function claudeTooOldText(detail: string): string;
declare function resolveCliBinary(kind: string, configuredPath?: string, minVersionOverride?: string, opts?: {
    vaultRoot?: string | null;
}): ResolveResult;
export { binaryFinders, findClaudeBinary, findCodexBinary, findGeminiBinary, findAntigravityBinary, findNodeBinary, buildEnhancedPath, cliEnv, plainValue, detectFlatpakSandbox, clearBinaryDiscoveryCache, displayPath, parseVersion, compareVersions, probeVersion, knownVersion, unusableBinaries, claudeTooOldText, otherCopyNotice, _forgetSilence, _versionProbeTimeoutFor, resolveCliBinary, _pickNewestValid, _collectPresentBinaries, _versionSignatureFor, _findViaLoginShell, };
