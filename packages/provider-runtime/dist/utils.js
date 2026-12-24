"use strict";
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
exports.binaryFinders = void 0;
exports.findClaudeBinary = findClaudeBinary;
exports.findCodexBinary = findCodexBinary;
exports.findGeminiBinary = findGeminiBinary;
exports.findAntigravityBinary = findAntigravityBinary;
exports.findNodeBinary = findNodeBinary;
exports.buildEnhancedPath = buildEnhancedPath;
exports.cliEnv = cliEnv;
exports.plainValue = plainValue;
exports.detectFlatpakSandbox = detectFlatpakSandbox;
exports.clearBinaryDiscoveryCache = clearBinaryDiscoveryCache;
exports.displayPath = displayPath;
exports.parseVersion = parseVersion;
exports.compareVersions = compareVersions;
exports.probeVersion = probeVersion;
exports.knownVersion = knownVersion;
exports.unusableBinaries = unusableBinaries;
exports.claudeTooOldText = claudeTooOldText;
exports.otherCopyNotice = otherCopyNotice;
exports._forgetSilence = _forgetSilence;
exports._versionProbeTimeoutFor = _versionProbeTimeoutFor;
exports.resolveCliBinary = resolveCliBinary;
exports._pickNewestValid = _pickNewestValid;
exports._collectPresentBinaries = _collectPresentBinaries;
exports._versionSignatureFor = _versionSignatureFor;
exports._findViaLoginShell = _findViaLoginShell;
const path = __importStar(require("path"));
const fs = __importStar(require("fs"));
const os = __importStar(require("os"));
const child_process_1 = require("child_process");
// Module-level caches. `undefined` means "not yet probed"; a string or
// null means "probed, got this result". Explicit-undefined sentinel lets
// null be a valid cached answer (= known not found).
let _claudeBinaryCache;
let _nodeBinaryCache;
let _codexBinaryCache;
let _geminiBinaryCache;
let _antigravityBinaryCache;
let _flatpakCache;
// The file (real path, date and size) → parsed [major,minor,patch]. One --version start
// per program; an update in place, or a link that leads elsewhere, asks again.
let _versionCache = {};
// Programs that didn't answer `--version` in time, by real path, and when. They aren't
// asked again for a few seconds: one send looks several times, and each look blocks.
let _unanswered = {};
// The file behind each remembered path, as it was then.
let _keptAs = {};
// Copies that were found but are below the minimum version.
const _outdated = new Set();
// When a version was found too low. It is asked again after a few seconds: `claude update`
// may change the program behind a file that stays the same (a wrapper, npm's claude.cmd).
let _tooLowAt = {};
function _noteTooLow(p) { _outdated.add(p); _tooLowAt[_versionKey(p)] ??= Date.now(); }
const _QUIET_MS = 4000;
// Nor is a login shell that hung, for whichever name comes next.
let _shellHungAt = 0;
const _SHELL_QUIET_MS = 5000;
// binName → login-shell `command -v` result (path or null). The login-shell
// fallback spawns `$SHELL -lc ...`, so cache it per name: now that find*Binary
// no longer caches a null detection (so a cold-start miss self-heals), the
// cheap candidate-list + --version probe re-run each call, but this expensive
// shell spawn must NOT. Cleared by clearBinaryDiscoveryCache (Re-detect).
let _loginShellCache = {};
function clearBinaryDiscoveryCache() {
    _claudeBinaryCache = undefined;
    _nodeBinaryCache = undefined;
    _codexBinaryCache = undefined;
    _geminiBinaryCache = undefined;
    _antigravityBinaryCache = undefined;
    _flatpakCache = undefined;
    _versionCache = {};
    _forgetSilence();
    _outdated.clear();
    _tooLowAt = {};
    _keptAs = {};
    _loginShellCache = {};
}
/** Ask silent programs and a silent login shell again. */
function _forgetSilence() {
    _unanswered = {};
    _shellHungAt = 0;
}
// Minimum CLI versions. "0.0.0" accepts any and asks for none.
//
// Claude Code, 2.1.326: the oldest version we tested (2026-12-24: 2.1.326, 2.1.353 and 2.1.358 started
// nothing from a prepared vault in 13 git traps, see tests/cli-lookup.test.ts). Older ones can run a program
// named in a folder's git settings when a chat starts there ("GitSpawn", Manifold Security; 2.1.265's
// changelog names one more case), and we don't know which one was the last to do so.
const MIN_CLAUDE_VERSION = "2.1.326";
const MIN_CODEX_VERSION = "0.0.0";
const MIN_GEMINI_VERSION = "0.0.0";
const MIN_ANTIGRAVITY_VERSION = "0.0.0";
// Parse the first dotted numeric version (2- or 3-part) out of arbitrary
// CLI `--version` output. Returns [major, minor, patch] or null.
//   "2.1.181 (Claude Code)" → [2,1,181] ; "codex 0.9" → [0,9,0]
// The version must be a whole token (start/space/"v"/"(" before it; end,
// space, ")", "," or a prerelease/build suffix after it). A bare decimal
// buried in log noise — e.g. the Chromium timestamp in
// "[12345:1005/163012.345678:INFO…]" an Electron app prints — is NOT a
// version; accepting it once ranked the Claude desktop app above the CLI
// (issue #24).
function parseVersion(raw) {
    if (typeof raw !== "string")
        return null;
    const m = raw.match(/(?:^|[\s(v])(\d+)\.(\d+)(?:\.(\d+))?(?=$|[\s),+-])/m);
    if (!m)
        return null;
    return [Number(m[1]), Number(m[2]), Number(m[3] || 0)];
}
// Compare two [major,minor,patch] arrays; missing parts count as 0.
// Negative if a < b, positive if a > b, 0 if equal.
function compareVersions(a, b) {
    for (let i = 0; i < 3; i++) {
        const d = (a[i] || 0) - (b[i] || 0);
        if (d !== 0)
            return d;
    }
    return 0;
}
// Run `<binPath> --version` and return its raw stdout. Windows .cmd/.bat
// shims need a shell. Factored out so probeVersion can be unit-tested with
// an injected runner (no real spawns).
//
// How long that may take. It is a blocking call on Obsidian's window, so the limit is a
// freeze the user feels, not a judgement about the program: one that takes longer counts
// as "didn't answer" (_unanswered), never as "not installed". Only several copies of one
// CLI, and Claude Code's, are asked at all. Large single files get more: a 179 MB `agy`
// took 3071 ms right after boot, 263 ms warm.
const _VERSION_PROBE_TIMEOUT_MS = 1500;
const _VERSION_PROBE_TIMEOUT_LARGE_MS = 5000;
const _LARGE_BINARY_BYTES = 50 * 1024 * 1024;
function _versionProbeTimeoutFor(binPath) {
    try {
        if (fs.statSync(binPath).size >= _LARGE_BINARY_BYTES) {
            return _VERSION_PROBE_TIMEOUT_LARGE_MS;
        }
    }
    catch {
        // Unstattable (gone, permission denied) — the probe is about to fail for
        // its own reasons; the default budget is the right answer.
    }
    return _VERSION_PROBE_TIMEOUT_MS;
}
function _runVersion(binPath) {
    const isWinShim = process.platform === "win32" && /\.(cmd|bat)$/i.test(binPath);
    // Windows .cmd/.bat shims must run through a shell. Under shell:true Node
    // builds an UNQUOTED command line ("<path> --version"), so a path with
    // spaces (e.g. C:\Program Files\nodejs\claude.cmd — a default candidate)
    // would fail; quote the path so cmd parses it as one token.
    const file = isWinShim ? `"${binPath}"` : binPath;
    return (0, child_process_1.execFileSync)(file, ["--version"], {
        timeout: _versionProbeTimeoutFor(binPath),
        killSignal: "SIGKILL", // a program may ignore a polite stop, and this call blocks the window until it ends
        stdio: ["ignore", "pipe", "pipe"],
        encoding: "utf8",
        env: cliEnv(),
        shell: isWinShim,
    });
}
function _isSilent(p) {
    let real = p;
    try {
        real = fs.realpathSync(p);
    }
    catch {
        return false;
    } // gone isn't silent
    return Object.prototype.hasOwnProperty.call(_unanswered, real);
}
function _isOutdated(p, min) {
    const v = knownVersion(p);
    return !!v && compareVersions(v, parseVersion(min) || [0, 0, 0]) < 0;
}
/**
 * Installed programs of this name that aren't used, and why: one didn't answer in time,
 * one is below the minimum version. None inside the vault.
 */
function unusableBinaries(binName, vaultRoot) {
    const kind = Object.keys(_LABEL_BY_KIND).find((k) => _LABEL_BY_KIND[k] === binName) || "";
    const mine = (p) => path.basename(p).replace(/\.\w+$/, "") === binName && !(vaultRoot && _insideVault(p, vaultRoot));
    return [
        ...Object.values(_unanswered).map((u) => u.path).filter((p) => mine(p) && _isSilent(p)).map((p) => ({ path: p, why: "no-answer" })),
        ...[..._outdated].filter((p) => mine(p) && _isOutdated(p, _MIN_BY_KIND[kind] || "0.0.0")).map((p) => ({ path: p, why: "too-old" })),
    ];
}
/** A version somebody asked for earlier; never runs anything. */
function knownVersion(binPath) {
    const k = _versionKey(binPath);
    return Object.prototype.hasOwnProperty.call(_versionCache, k) ? _versionCache[k] : null;
}
function _versionKey(binPath) {
    try {
        const real = fs.realpathSync(binPath), st = fs.statSync(real);
        return `${real}\u0000${st.mtimeMs}\u0000${st.size}`;
    }
    catch {
        return binPath;
    }
}
// Per-CLI signature a `--version` line must carry to count as that CLI.
// Only `claude` has one today: the Claude desktop app shares the name (and,
// on case-insensitive APFS, the path) and prints its own dotted version
// (`2.19675.1`), which would otherwise outrank the CLI (issue #24). The CLI
// has printed "<ver> (Claude Code)" since its first release.
const _VERSION_SIGNATURES = {
    claude: /\(Claude Code\)/,
};
function _versionSignatureFor(binName) {
    return _VERSION_SIGNATURES[binName];
}
// Probe a binary's version synchronously and cache by absolute path. Returns
// [maj,min,patch] or null (missing / non-responding / garbage output). `run`
// is injectable for tests; production uses the real execFileSync wrapper.
// With a `signature`, the output must match it and the run must succeed —
// output scraped from a failed run is never trusted as a signed CLI's.
function probeVersion(binPath, run = _runVersion, signature) {
    // R43-16: cache by the real file too — detection probes the symlink
    // (/opt/homebrew/bin/codex) and the path resolver probes its realpath;
    // without this every CLI ran `--version` twice (~1 s extra freeze).
    let realKey = binPath;
    try {
        realKey = fs.realpathSync(binPath);
    }
    catch { /* keep binPath */ }
    const known = knownVersion(binPath);
    const key = _versionKey(binPath), low = _tooLowAt[key];
    if (known && !(low !== undefined && Date.now() - low >= _QUIET_MS))
        return known;
    let parsed = null;
    const quiet = _unanswered[realKey];
    if (quiet && Date.now() - quiet.at < _QUIET_MS)
        return null;
    delete _unanswered[realKey];
    try {
        const out = run(binPath);
        // It says what it is but not which version: older than any we ask for.
        // Other lines may hold other numbers.
        const line = signature ? out.split(/\r?\n/).find((l) => signature.test(l)) : out;
        parsed = line === undefined ? null : parseVersion(line) || (signature ? [0, 0, 0] : null);
    }
    catch (e) {
        if (e?.code === "ETIMEDOUT")
            _unanswered[realKey] = { path: binPath, at: Date.now() };
        if (signature)
            return null;
        // execFileSync throws on nonzero exit / timeout but attaches the captured
        // streams; some CLIs print `--version` to stderr.
        const err = e;
        const tail = (err && err.stdout && err.stdout.toString()) ||
            (err && err.stderr && err.stderr.toString()) ||
            "";
        parsed = parseVersion(tail);
    }
    // Cache ONLY a successful parse. A null here means a transient miss — a
    // cold-start `--version` that exceeded the probe timeout, or momentary
    // garbage — and must NOT be cached, or one cold first probe poisons
    // detection for the whole session (the gemini "not found" bug). Leaving it
    // uncached lets the next probe re-run and self-heal once warm.
    if (parsed) {
        _versionCache[key] = parsed;
        delete _tooLowAt[key];
    }
    return parsed;
}
// From a list of existing executable paths, return the newest whose
// `--version` parses and is >= floor, as { path, version }, or null.
function _pickNewestValid(present, minVersion, signature) {
    const floor = parseVersion(minVersion) || [0, 0, 0];
    let best = null;
    for (const p of present) {
        const v = probeVersion(p, _runVersion, signature);
        if (!v)
            continue; // unparseable / dead → discard
        if (compareVersions(v, floor) < 0) {
            _noteTooLow(p);
            continue;
        } // below floor → reject
        if (!best || compareVersions(v, best.version) > 0)
            best = { path: p, version: v };
    }
    return best;
}
/**
 * Which of the copies on this computer to use. How fast a program starts must not
 * decide whether it is installed (a virus scanner made Gemini's first start take
 * 1.9 s, over the limit), so a single copy isn't asked anything. The version only
 * ranks several copies: the newest that answers. If none does, one that was only slow
 * goes before one that failed, and `sure` is false: a guess isn't remembered.
 * Claude Code is always asked, because the desktop app shares its name (issue #24).
 */
function _pickInstalled(present, minVersion, signature) {
    const mustAnswer = !!signature || compareVersions(parseVersion(minVersion) || [0, 0, 0], [0, 0, 0]) > 0;
    if (!mustAnswer && present.length <= 1)
        return present.length ? { path: present[0], sure: true } : null;
    const best = _pickNewestValid(present, minVersion, signature);
    if (best)
        return { path: best.path, sure: true };
    if (mustAnswer || !present.length)
        return null;
    return { path: present.find(_isSilent) || present[0], sure: false };
}
/** One finder's memory: only a copy that is sure, and never one inside this vault. */
function _remembered(kept, vaultRoot, look, keep) {
    // Only while it is the file it was: removed, replaced or updated, it is looked at again.
    const same = !!kept && _keptAs[kept] === _versionKey(kept);
    if (kept && same && !(vaultRoot && _insideVault(kept, vaultRoot)))
        return kept;
    const found = look();
    // A miss isn't remembered (it may be installed a minute later); nor is a copy that
    // was only chosen because this vault's own was left out.
    if (found && found.sure && !same) {
        keep(found.path);
        _keptAs[found.path] = _versionKey(found.path);
    }
    return found ? found.path : null;
}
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
function _findClaudeBinaryCached(vaultRoot) {
    return _remembered(_claudeBinaryCache, vaultRoot, () => _findClaudeBinaryUncached(vaultRoot), (p) => { _claudeBinaryCache = p; });
}
// Collect ALL existing executable candidates for a CLI: the explicit
// location list, then the PATH scan (platform-correct extensions), then the
// login-shell hit (unless Windows / Flatpak, same guards as before). Order
// preserved, deduped. This is the input set to version-aware ranking — it
// replaces the previous "return the first executable" short-circuit (R6).
function _collectPresentBinaries(candidates, binName, isWindows, vaultRoot) {
    const present = [];
    const seen = new Set();
    const add = (c) => {
        if (!c || seen.has(c))
            return;
        if (_isAppBundleMainExecutable(c))
            return;
        try {
            fs.accessSync(c, fs.constants.X_OK);
            seen.add(c);
            const real = fs.realpathSync(c);
            if (real !== c && seen.has(real))
                return; // another name for one we have
            // Left out here, before anything asks for a version: that already runs it.
            if (vaultRoot && _insideVault(c, vaultRoot))
                return;
            seen.add(real);
            present.push(c);
        }
        catch { /* best-effort probe */ }
    };
    for (const c of candidates)
        add(c);
    // On Windows npm puts `gemini.cmd` and a shell script `gemini` side by side: one install, one copy.
    const exts = isWindows ? [".cmd", ".exe", ".bat"] : [""];
    for (const dir of (process.env.PATH || "").split(path.delimiter)) {
        if (!dir)
            continue;
        const c = exts.map((ext) => path.join(dir, binName + ext)).find((p) => fs.existsSync(p));
        if (c)
            add(c);
    }
    // Login-shell fallback catches nvm / asdf / rbenv / custom prefixes the
    // Obsidian process PATH misses. Skip in Flatpak (sandbox shell can't see
    // host PATH) and on Windows (cmd/PowerShell don't source rc files; system
    // PATH is already visible to Node).
    if (!(isWindows || detectFlatpakSandbox().isFlatpak))
        add(_findViaLoginShell(binName));
    return present;
}
// A macOS app bundle's `Contents/MacOS/` holds the app's own launcher, not a
// CLI: running `<it> --version` opens the app (issue #24 — the Claude desktop
// app came to the foreground on every detection). Such paths are never
// candidates, including via a symlink. CLIs shipped inside a bundle live
// elsewhere (Codex.app/Contents/Resources/codex) and are unaffected.
//
// One exception: since 2.1.352 Claude Code's own Mac installer ships the CLI as
// a bundle's main executable (~/.local/bin/claude links to it). That bundle is
// told apart by its identifier, read from Info.plist without running anything;
// a bundle with any other, missing or unreadable identifier stays excluded.
function _isAppBundleMainExecutable(p) {
    const paths = [p];
    try {
        paths.push(fs.realpathSync(p));
    }
    catch { /* missing: judged by its name alone */ }
    return paths.some((x) => {
        const m = /^(.*\.app)\/Contents\/MacOS\//i.exec(x);
        return m !== null && !_isClaudeCodeBundle(m[1]);
    });
}
function _isClaudeCodeBundle(bundle) {
    try {
        const plist = fs.readFileSync(path.join(bundle, "Contents", "Info.plist"), "utf8");
        const id = /<key>CFBundleIdentifier<\/key>\s*<string>([^<]*)<\/string>/.exec(plist);
        return id !== null && id[1] === "com.anthropic.claude-code";
    }
    catch {
        return false;
    }
}
function _findClaudeBinaryUncached(vaultRoot) {
    const home = os.homedir();
    const isWindows = process.platform === "win32";
    const candidates = [
        // User-level installs (inside $HOME — Flatpak-accessible via the
        // --filesystem=home grant documented in our install guide):
        path.join(home, ".local", "bin", "claude"),
        path.join(home, ".claude", "local", "claude"),
        path.join(home, ".npm-global", "bin", "claude"),
        path.join(home, "node_modules", ".bin", "claude"),
        path.join(home, ".volta", "bin", "claude"),
        path.join(home, ".bun", "bin", "claude"),
        // System-level installs (reachable when Obsidian is not sandboxed;
        // unreachable from Flatpak without a --filesystem=/usr grant):
        "/usr/local/bin/claude",
        "/usr/bin/claude", // apt / dpkg / sudo npm -g
        "/opt/homebrew/bin/claude", // macOS Apple-silicon Homebrew
        "/usr/local/opt/claude/bin/claude", // macOS Intel Homebrew variant
        "/snap/bin/claude", // Snap package
        "/var/lib/flatpak/exports/bin/claude", // Flatpak-installed CLI
        // Deliberately no candidate inside the Claude desktop app bundle: on
        // case-insensitive APFS it resolves to the app's own executable, not the
        // CLI (issue #24).
        // Windows common install locations:
        path.join(process.env.APPDATA || "", "npm", "claude.cmd"),
        path.join(process.env.APPDATA || "", "npm", "claude.exe"),
        path.join(process.env.LOCALAPPDATA || "", "Programs", "claude", "claude.exe"),
        "C:\\Program Files\\nodejs\\claude.cmd",
        "C:\\Program Files\\nodejs\\claude.exe",
    ];
    // Version-aware: probe every present candidate's --version and return the
    // NEWEST that satisfies the floor — not the first merely-executable one.
    // A stale binary that exists (or sorts earlier) no longer shadows a current
    // install elsewhere on the system (R2/R3).
    return _pickInstalled(_collectPresentBinaries(candidates, "claude", isWindows, vaultRoot), MIN_CLAUDE_VERSION, _versionSignatureFor("claude"));
}
/**
 * Locate a real `node` binary for hook scripts to run under. In Obsidian,
 * `process.execPath` is the Electron renderer binary, which cannot execute
 * a plain JS file from argv — handing that to the CLI's hook `command`
 * silently fails. We probe common Node install locations, fall back to
 * PATH, and finally try the user's login shell.
 */
function _findNodeBinaryCached(vaultRoot) {
    // Never one inside the vault: this program runs Gryphon's own checks.
    return _remembered(_nodeBinaryCache, vaultRoot, () => { const p = _findNodeBinaryUncached(vaultRoot); return p ? { path: p, sure: true } : null; }, (p) => { _nodeBinaryCache = p; });
}
/**
 * Volta, asdf, mise and others put a stand-in where `node` would be. It reads files of
 * the folder it is started in, the vault when a check runs, and they can choose the
 * program. So it is asked once for the real one, in the user's home: not the vault, and
 * no folder that others can write to.
 */
function _isVersionManagersNode(p) {
    const by = (x) => /[\\/]\.?(volta|asdf|mise|nodenv|shims)[\\/]/i.test(x);
    try {
        const real = fs.realpathSync(p);
        return by(p) || by(real) || !/^node(js)?(\.exe)?$/i.test(path.basename(real));
    }
    catch {
        return by(p);
    }
}
function _nodeBehind(p) {
    const out = (0, child_process_1.execFileSync)(p, ["-p", "process.execPath"], { cwd: os.homedir(), env: { ...process.env, PATH: buildEnhancedPath() }, encoding: "utf8", timeout: 3000, killSignal: "SIGKILL", stdio: ["ignore", "pipe", "ignore"] }).trim();
    if (!path.isAbsolute(out))
        throw new Error("no answer");
    return out;
}
function _findNodeBinaryUncached(vaultRoot) {
    // Throws when `given` can't be used: the caller goes on to the next.
    const usable = (given) => {
        fs.accessSync(given, fs.constants.X_OK);
        if (vaultRoot && _insideVault(given, vaultRoot))
            throw new Error("inside the vault"); // before it is asked anything
        const p = _isVersionManagersNode(given) ? _nodeBehind(given) : given;
        if (p === given)
            return p;
        fs.accessSync(p, fs.constants.X_OK);
        if (vaultRoot && _insideVault(p, vaultRoot))
            throw new Error("it leads into the vault");
        return p;
    };
    const home = os.homedir();
    const isWindows = process.platform === "win32";
    const candidates = [
        "/opt/homebrew/bin/node",
        "/usr/local/bin/node",
        path.join(home, ".local", "bin", "node"),
        path.join(home, ".nvm", "versions", "node"), // nvm root (probed below)
        path.join(home, ".npm-global", "bin", "node"),
        path.join(home, ".volta", "bin", "node"),
        "/usr/bin/node",
        "/snap/bin/node",
        // Windows locations:
        "C:\\Program Files\\nodejs\\node.exe",
        path.join(process.env.LOCALAPPDATA || "", "fnm_multishells"), // fnm (probed below)
        path.join(process.env.APPDATA || "", "nvm"), // nvm-windows (probed below)
    ];
    for (const c of candidates) {
        if (!c)
            continue;
        try {
            const stat = fs.statSync(c);
            if (stat.isFile()) {
                try {
                    return usable(c);
                }
                catch { /* best-effort probe */ }
            }
            else if (stat.isDirectory()) {
                // nvm-style version manager: pick highest version dir that has
                // bin/node (POSIX) or node.exe (Windows).
                const entries = fs.readdirSync(c).sort().reverse();
                for (const v of entries) {
                    const sub = path.join(c, v);
                    const cand = isWindows
                        ? path.join(sub, "node.exe")
                        : path.join(sub, "bin", "node");
                    try {
                        return usable(cand);
                    }
                    catch { /* best-effort probe */ }
                }
            }
        }
        catch { /* best-effort probe */ }
    }
    const exts = isWindows ? [".exe", ".cmd", ""] : [""];
    for (const dir of (process.env.PATH || "").split(path.delimiter)) {
        if (!dir)
            continue;
        for (const ext of exts) {
            const c = path.join(dir, "node" + ext);
            try {
                return usable(c);
            }
            catch { /* best-effort probe */ }
        }
    }
    if (isWindows || detectFlatpakSandbox().isFlatpak)
        return null;
    const viaShell = _findViaLoginShell("node");
    try {
        return viaShell && usable(viaShell);
    }
    catch {
        return null;
    }
}
/**
 * Ask the user's login shell to locate a binary by name. Spawns
 * `$SHELL -lc 'command -v <bin>'` with a short timeout. Returns the
 * absolute path if found and executable, else null.
 *
 * The `-l` flag means "login shell", which sources the user's rc files
 * (~/.zshrc, ~/.bashrc, ~/.profile) — this is the bit Obsidian's own
 * process.env.PATH misses when Obsidian is launched from a desktop
 * entry or dock rather than a shell session. `command -v` is POSIX so
 * works across bash/zsh/dash; it prints the resolved path on success.
 */
// Default runner: a real login-shell `command -v` spawn. Injectable (param on
// _findViaLoginShell) so tests can simulate a cold-start timeout vs a clean
// miss without forking a shell.
function _defaultLoginShellRunner(shell, args) {
    return (0, child_process_1.execFileSync)(shell, args, {
        timeout: 2000,
        killSignal: "SIGKILL",
        stdio: ["ignore", "pipe", "ignore"],
        encoding: "utf8",
    });
}
function _findViaLoginShell(binName, runner = _defaultLoginShellRunner) {
    if (Object.prototype.hasOwnProperty.call(_loginShellCache, binName)) {
        return _loginShellCache[binName];
    }
    if (Date.now() - _shellHungAt < _SHELL_QUIET_MS)
        return null;
    const { path, definitive } = _findViaLoginShellUncached(binName, runner);
    // Cache ONLY a DEFINITIVE result. A transient failure (the login-shell spawn
    // timed out or errored on a cold start) is NOT cached, so the next call
    // re-probes and self-heals — mirroring find*Binary's truthy-only rule and
    // closing the gemini "not found" bug class one layer down. A clean miss
    // (shell ran, `command -v` found nothing) IS cached: re-spawning a login
    // shell on every readiness poll for a genuinely-absent binary is a real cost.
    if (definitive)
        _loginShellCache[binName] = path;
    return path;
}
function _findViaLoginShellUncached(binName, runner) {
    const shell = process.env.SHELL || "/bin/bash";
    // Can't even reach the shell → transient (don't cache; it may appear later).
    try {
        fs.accessSync(shell, fs.constants.X_OK);
    }
    catch {
        return { path: null, definitive: false };
    }
    let out;
    try {
        out = runner(shell, ["-lc", `command -v ${binName}`]);
    }
    catch (e) {
        // Distinguish a clean "not found" from a transient failure. A non-zero
        // EXIT (e.status is a number) means the shell ran and `command -v` reported
        // the binary absent → DEFINITIVE (cacheable). A timeout / kill / spawn
        // error has no numeric exit status → TRANSIENT (cold start) → do NOT cache.
        const err = e;
        if (err && err.code === "ETIMEDOUT")
            _shellHungAt = Date.now();
        const cleanExit = err && typeof err.status === "number" && !err.killed && err.code !== "ETIMEDOUT";
        return { path: null, definitive: !!cleanExit };
    }
    // `command -v` may print the alias form ("alias x='...'") if the binary is a
    // shell alias. Look for the first line that's an absolute path pointing at an
    // executable file.
    for (const line of (out || "").split("\n")) {
        const trimmed = line.trim();
        if (trimmed.startsWith("/")) {
            try {
                fs.accessSync(trimmed, fs.constants.X_OK);
                return { path: trimmed, definitive: true };
            }
            catch { /* not executable — keep looking */ }
        }
    }
    // Shell ran cleanly but printed no usable path → binary genuinely absent.
    return { path: null, definitive: true };
}
/**
 * Locate the OpenAI Codex CLI. Same search pattern as findClaudeBinary,
 * with one extra macOS-specific candidate: the Codex.app bundle ships
 * the binary at /Applications/Codex.app/Contents/Resources/codex, which
 * isn't on PATH unless the user explicitly symlinks it.
 *
 * Returns absolute path or null. Cached.
 */
function _findCodexBinaryCached(vaultRoot) {
    return _remembered(_codexBinaryCache, vaultRoot, () => _findCodexBinaryUncached(vaultRoot), (p) => { _codexBinaryCache = p; });
}
function _findCodexBinaryUncached(vaultRoot) {
    const home = os.homedir();
    const isWindows = process.platform === "win32";
    const candidates = [
        // User-level installs (npm-global, volta, bun, etc.)
        path.join(home, ".local", "bin", "codex"),
        path.join(home, ".npm-global", "bin", "codex"),
        path.join(home, ".volta", "bin", "codex"),
        path.join(home, ".bun", "bin", "codex"),
        path.join(home, "node_modules", ".bin", "codex"),
        // macOS app bundle — primary install path on Mac. Codex.app
        // ships the CLI at this location and the user often hasn't
        // symlinked it onto PATH.
        "/Applications/Codex.app/Contents/Resources/codex",
        // System-level installs:
        "/opt/homebrew/bin/codex",
        "/usr/local/bin/codex",
        "/usr/bin/codex",
        "/snap/bin/codex",
        // Windows common install locations:
        path.join(process.env.APPDATA || "", "npm", "codex.cmd"),
        path.join(process.env.APPDATA || "", "npm", "codex.exe"),
        path.join(process.env.LOCALAPPDATA || "", "Programs", "codex", "codex.exe"),
        "C:\\Program Files\\nodejs\\codex.cmd",
        "C:\\Program Files\\nodejs\\codex.exe",
    ];
    // Version-aware: newest valid install wins (R2/R3) — identical algorithm
    // to findClaudeBinary; codex has the same stale-binary exposure.
    return _pickInstalled(_collectPresentBinaries(candidates, "codex", isWindows, vaultRoot), MIN_CODEX_VERSION);
}
/**
 * Locate the Google Gemini CLI. Search pattern matches findClaudeBinary.
 * Returns absolute path or null. Cached.
 */
function _findGeminiBinaryCached(vaultRoot) {
    return _remembered(_geminiBinaryCache, vaultRoot, () => _findGeminiBinaryUncached(vaultRoot), (p) => { _geminiBinaryCache = p; });
}
function _findGeminiBinaryUncached(vaultRoot) {
    const home = os.homedir();
    const isWindows = process.platform === "win32";
    const candidates = [
        path.join(home, ".local", "bin", "gemini"),
        path.join(home, ".npm-global", "bin", "gemini"),
        path.join(home, ".volta", "bin", "gemini"),
        path.join(home, ".bun", "bin", "gemini"),
        path.join(home, "node_modules", ".bin", "gemini"),
        "/opt/homebrew/bin/gemini",
        "/usr/local/bin/gemini",
        "/usr/bin/gemini",
        "/snap/bin/gemini",
        path.join(process.env.APPDATA || "", "npm", "gemini.cmd"),
        path.join(process.env.APPDATA || "", "npm", "gemini.exe"),
        "C:\\Program Files\\nodejs\\gemini.cmd",
        "C:\\Program Files\\nodejs\\gemini.exe",
    ];
    // Version-aware: newest valid install wins (R2/R3) — identical algorithm
    // to findClaudeBinary; gemini has the same stale-binary exposure.
    return _pickInstalled(_collectPresentBinaries(candidates, "gemini", isWindows, vaultRoot), MIN_GEMINI_VERSION);
}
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
function _findAntigravityBinaryCached(vaultRoot) {
    return _remembered(_antigravityBinaryCache, vaultRoot, () => _findAntigravityBinaryUncached(vaultRoot), (p) => { _antigravityBinaryCache = p; });
}
function _findAntigravityBinaryUncached(vaultRoot) {
    const home = os.homedir();
    const isWindows = process.platform === "win32";
    const candidates = [
        // Canonical installer target (curl | bash default).
        path.join(home, ".local", "bin", "agy"),
        // Speculative fallbacks in case a future package manager (brew tap,
        // apt, a custom --dir install) lands it elsewhere — same defensive
        // breadth as the other three find*Binary functions. No npm/volta/bun
        // paths: Antigravity is not an npm package.
        "/opt/homebrew/bin/agy",
        "/usr/local/bin/agy",
        "/usr/bin/agy",
        "/snap/bin/agy",
        // Windows: installer registers to %LOCALAPPDATA%\agy\bin\agy.exe.
        path.join(process.env.LOCALAPPDATA || "", "agy", "bin", "agy.exe"),
        "C:\\Program Files\\agy\\agy.exe",
    ];
    // Version-aware: newest valid install wins (R2/R3) — identical algorithm
    // to findClaudeBinary; antigravity has the same stale-binary exposure.
    return _pickInstalled(_collectPresentBinaries(candidates, "agy", isWindows, vaultRoot), MIN_ANTIGRAVITY_VERSION);
}
function buildEnhancedPath() {
    const home = os.homedir();
    const own = process.platform === "win32" ? [] : [
        path.join(home, ".local", "bin"), "/opt/homebrew/bin",
        "/usr/local/bin", path.join(home, ".npm-global", "bin"),
        "/usr/bin", "/bin", "/usr/sbin", "/sbin",
    ];
    // Assistants start in the vault: an empty or relative entry would look for programs there.
    return [...own, ...(process.env.PATH || "").split(path.delimiter)].filter((d) => path.isAbsolute(d)).join(path.delimiter);
}
/**
 * A model, an effort or a chat id as it goes on an assistant's command line. They come
 * from the vault's settings file: only a plain value passes, never an option.
 */
function plainValue(v) {
    return typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9._:/@[\]-]*$/.test(v) ? v : null;
}
/**
 * The environment of every assistant start. The second value tells Windows not to
 * look for programs in the current folder first, which is the vault: npm's own
 * start files call plain `node`.
 */
function cliEnv(extra = {}) {
    return { ...process.env, PATH: buildEnhancedPath(), NoDefaultCurrentDirectoryInExePath: "1", ...extra };
}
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
function detectFlatpakSandbox() {
    if (_flatpakCache !== undefined)
        return _flatpakCache;
    if (process.env.FLATPAK_ID) {
        _flatpakCache = { isFlatpak: true, appId: process.env.FLATPAK_ID };
        return _flatpakCache;
    }
    try {
        if (fs.existsSync("/.flatpak-info")) {
            _flatpakCache = { isFlatpak: true, appId: "(unknown)" };
            return _flatpakCache;
        }
    }
    catch { /* best-effort probe */ }
    _flatpakCache = { isFlatpak: false, appId: null };
    return _flatpakCache;
}
function displayPath(p) {
    if (typeof p !== "string" || !p)
        return p;
    const home = os.homedir();
    if (!home)
        return p;
    const sep = path.sep;
    if (p === home)
        return "~";
    if (p.startsWith(home + sep))
        return "~" + p.slice(home.length);
    return p;
}
const _MIN_BY_KIND = {
    "claude-code": MIN_CLAUDE_VERSION,
    "codex-cli": MIN_CODEX_VERSION,
    "gemini-cli": MIN_GEMINI_VERSION,
    "antigravity-cli": MIN_ANTIGRAVITY_VERSION,
};
const _LABEL_BY_KIND = {
    "claude-code": "claude",
    "codex-cli": "codex",
    "gemini-cli": "gemini",
    "antigravity-cli": "agy",
};
/**
 * The binary finders every caller goes through: this module's own resolution
 * (_detectFor) and other modules, via the exported wrappers below. It is the
 * one replaceable seam — a test substitutes a finder here, because ESM exports
 * are read-only bindings and can't be patched in place.
 */
const binaryFinders = {
    findClaudeBinary: _findClaudeBinaryCached,
    findCodexBinary: _findCodexBinaryCached,
    findGeminiBinary: _findGeminiBinaryCached,
    findAntigravityBinary: _findAntigravityBinaryCached,
    findNodeBinary: _findNodeBinaryCached,
};
exports.binaryFinders = binaryFinders;
function findClaudeBinary(vaultRoot) { return binaryFinders.findClaudeBinary(vaultRoot); }
function findCodexBinary(vaultRoot) { return binaryFinders.findCodexBinary(vaultRoot); }
function findGeminiBinary(vaultRoot) { return binaryFinders.findGeminiBinary(vaultRoot); }
function findAntigravityBinary(vaultRoot) { return binaryFinders.findAntigravityBinary(vaultRoot); }
function findNodeBinary(vaultRoot) { return binaryFinders.findNodeBinary(vaultRoot); }
function _detectFor(kind, vaultRoot) {
    if (kind === "claude-code")
        return binaryFinders.findClaudeBinary(vaultRoot);
    if (kind === "codex-cli")
        return binaryFinders.findCodexBinary(vaultRoot);
    if (kind === "gemini-cli")
        return binaryFinders.findGeminiBinary(vaultRoot);
    if (kind === "antigravity-cli")
        return binaryFinders.findAntigravityBinary(vaultRoot);
    return null;
}
/**
 * Resolve a usable CLI binary for a provider kind — the spawn-preflight verb
 * (R1/R4/R5/R7). Order:
 *   1. An explicit, valid, version-OK configured path wins (R7 override).
 *   2. Otherwise self-heal to the newest detected install (R4) — find*Binary
 *      already ranks by version (R2/R3).
 *   3. If nothing valid, return a typed failure the caller turns into a fast,
 *      actionable message (R5): "too-old" when a present binary is below the
 *      floor, else "not-found".
 *
 * Pure resolution: never spawns the model, only `--version` probes (cached).
 */
/**
 * R43-11: a self-healed (detected) binary is spawned without having gone
 * through the machine-store resolver, so it gets the resolver's vault rule
 * here: refused when it — or its realpath — lies inside the vault (by path
 * and by file identity, so another name for the vault doesn't pass).
 */
function _fileIdOf(p) {
    try {
        const st = fs.statSync(p, { bigint: true });
        return st.ino === BigInt(0) ? null : `${st.dev}:${st.ino}`;
    }
    catch {
        return null;
    }
}
function _insideVault(p, vaultRoot) {
    const norm = (x) => x.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
    const roots = [path.resolve(vaultRoot)];
    try {
        roots.push(fs.realpathSync(vaultRoot));
    }
    catch { /* gone */ }
    const cands = [p];
    try {
        cands.push(fs.realpathSync(p));
    }
    catch { /* missing */ }
    for (const c of cands) {
        for (const r of roots) {
            const a = norm(c), b = norm(r);
            if (a === b || a.startsWith(b + "/"))
                return true;
        }
    }
    const ids = new Set(roots.map(_fileIdOf).filter(Boolean));
    if (!ids.size)
        return false;
    for (const c of cands) {
        let cur = c;
        for (let i = 0; i < 128; i++) {
            const id = _fileIdOf(cur);
            if (id && ids.has(id))
                return true;
            const parent = path.dirname(cur);
            if (parent === cur)
                break;
            cur = parent;
        }
    }
    return false;
}
function _sameFile(a, b) {
    if (a === b)
        return true;
    try {
        return fs.realpathSync(a) === fs.realpathSync(b);
    }
    catch {
        return false;
    }
}
/** What to tell the user when another copy runs than the one that was set. */
function otherCopyNotice(label, resolved) {
    const own = resolved.instead_of;
    return own ? `The ${label} at ${own} ${resolved.instead_why || "can't be used"}. Gryphon is using ${resolved.path} instead.` : null;
}
function _whyNot(own, min) {
    return !fs.existsSync(own) ? "doesn't exist any more" : _isSilent(own) ? "didn't answer in time" : _isOutdated(own, min) ? "is too old" : "isn't the right program";
}
/** What the chat says when only a Claude Code below the minimum version is there. */
function claudeTooOldText(detail) {
    return `Found ${detail}. Older versions may run programs from a folder you open, so Gryphon doesn't start them. Run \`claude update\`, then send your message again.`;
}
function resolveCliBinary(kind, configuredPath, minVersionOverride, opts = {}) {
    // minVersionOverride lets a caller (or a test) impose a stricter floor than
    // the permissive per-kind default; the default keeps the too-old gate dormant.
    const min = minVersionOverride || _MIN_BY_KIND[kind] || "0.0.0";
    const floor = parseVersion(min) || [0, 0, 0];
    const label = _LABEL_BY_KIND[kind] || kind;
    const signature = _versionSignatureFor(label);
    const probe = (p) => probeVersion(p, _runVersion, signature);
    // R7: an explicit, valid, version-OK configured path wins outright —
    // never one inside the vault (R44 security F2: same rule as a detected
    // binary, for any caller that passes a raw configured path).
    if (typeof configuredPath === "string" && configuredPath && opts.vaultRoot && _insideVault(configuredPath, opts.vaultRoot)) {
        console.warn(`[gryphon] refused a configured ${label} binary inside the vault: ${configuredPath}`);
        configuredPath = undefined;
    }
    const mustAnswer = !!signature || compareVersions(floor, [0, 0, 0]) > 0;
    const own = typeof configuredPath === "string" && configuredPath ? configuredPath : null;
    let belowFloor = null, silent = null;
    const usable = (p) => {
        const v = probe(p);
        if (!v) {
            if (_isSilent(p))
                silent = silent || p;
        }
        else if (compareVersions(v, floor) < 0) {
            belowFloor = belowFloor || v;
            _noteTooLow(p);
        }
        else
            return v;
        return null;
    };
    if (own) {
        let executable = false;
        // The desktop app shares Claude Code's name; starting it opens a window (#24).
        try {
            fs.accessSync(own, fs.constants.X_OK);
            executable = !_isAppBundleMainExecutable(own);
        }
        catch { /* missing: detection takes over (R4) */ }
        if (executable) {
            // The user's choice: used as it is. A slow start is no reason to take another copy.
            if (!mustAnswer)
                return { ok: true, path: own, version: knownVersion(own) };
            const v = usable(own);
            if (v)
                return { ok: true, path: own, version: v };
        }
    }
    const detected = _detectFor(kind, opts.vaultRoot);
    if (detected && opts.vaultRoot && _insideVault(detected, opts.vaultRoot)) {
        console.warn(`[gryphon] refused a detected ${label} binary inside the vault: ${detected}`);
    }
    else if (detected) {
        // find*Binary ranks by the default floor, so a stricter one is checked here.
        const v = mustAnswer ? usable(detected) : knownVersion(detected);
        if (v || !mustAnswer)
            return { ok: true, path: detected, version: v, ...(own && !_sameFile(own, detected) ? { instead_of: own, instead_why: _whyNot(own, min) } : {}) };
    }
    // Detection drops a copy that is too old; name it, "not installed" would be wrong.
    const others = signature ? unusableBinaries(label, opts.vaultRoot) : [];
    const old = others.find((u) => u.why === "too-old");
    if (!belowFloor && !silent && old)
        belowFloor = knownVersion(old.path);
    if (belowFloor) {
        const v = (belowFloor).join(".");
        return { ok: false, error: "too-old", detail: `${label} ${v === "0.0.0" ? "without a version number" : `v${v}`} (Gryphon needs v${min} or newer)` };
    }
    // Detection drops a copy that didn't answer; name it, "not installed" would be wrong.
    if (!silent)
        silent = others.find((u) => u.why === "no-answer")?.path || null;
    if (silent)
        return { ok: false, error: "no-answer", detail: silent };
    return { ok: false, error: "not-found", detail: label };
}
