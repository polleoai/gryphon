"use strict";
// TypeScript module marker — keeps global scope isolated from other .ts files.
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
exports.isWindowsShim = isWindowsShim;
exports.wrapForCmdShim = wrapForCmdShim;
exports._quoteArg = _quoteArg;
/**
 * Windows-safe spawn helper for `.cmd` / `.bat` shims.
 *
 * Why this exists
 * ---------------
 * The Codex / Gemini / Claude CLIs are typically installed via npm on
 * Windows, which puts a `.cmd` shim on PATH (`codex.cmd`, `gemini.cmd`,
 * etc.). To run such a shim, Node's `child_process.spawn` needs help —
 * `.cmd` files are not executables, they're scripts that `cmd.exe`
 * runs.
 *
 * The traditional approach is `spawn(cmdPath, args, { shell: true })`,
 * which makes Node concatenate argv0 + args into a single string and
 * pass it to `cmd.exe /d /s /c "<string>"`. Two things go wrong:
 *
 *   1. Newlines in any argument terminate the cmd.exe command line. A
 *      multi-line prompt (e.g. our [gryphon-context] block has 5+
 *      lines) gets truncated at the first newline. The model only
 *      sees "[gryphon-context]" — exactly the symptom Windows users
 *      reported on 2026-05-04: Codex says "I don't have any context
 *      attached to that tag."
 *
 *   2. Node's auto-quoting under `shell:true` is naive — it doesn't
 *      escape cmd.exe metacharacters (`& | < > ^ ( ) %`). A prompt
 *      containing `> file.txt` would attempt I/O redirection.
 *
 * Fix
 * ---
 * Build the cmd.exe command line ourselves and use Node's
 * `windowsVerbatimArguments: true` flag to bypass automatic re-escaping.
 * Then quote every argument so that it is only text for cmd.exe, both
 * times it reads it (see _quoteArg).
 *
 * This is the canonical approach used by `cross-spawn` and similar
 * cross-platform-spawn libraries. Node 20+ requires either `shell:true`
 * OR `windowsVerbatimArguments:true` to spawn `.cmd`/`.bat` files
 * (CVE-2024-27980); we use the latter.
 *
 * Public API
 * ----------
 * `isWindowsShim(commandPath)` — returns true on win32 if the path
 * ends in `.cmd` or `.bat`.
 *
 * `wrapForCmdShim(commandPath, args)` — returns
 * `{ command, args, options }` ready to pass to `child_process.spawn`.
 * The caller still merges its own spawn options (cwd, env, stdio).
 */
const path = __importStar(require("path"));
const safe_read_1 = require("./safe-read");
/**
 * Detect a Windows .cmd / .bat shim. Callers gate the wrap on this so
 * the non-Windows / non-shim path stays untouched.
 */
function isWindowsShim(commandPath) {
    if (!commandPath || typeof commandPath !== "string")
        return false;
    if (process.platform !== "win32")
        return false;
    return /\.(cmd|bat)$/i.test(commandPath);
}
/**
 * Quote one argument for a `.cmd` file.
 *
 * cmd.exe reads it twice: on its own line, and again where npm's file puts `%*` into
 * a new one. A `^` protects a character only once, so with one of them an `&` in a
 * note's name or in a setting of the vault started a command (through 2.14.2).
 *
 * So text goes between plain quotes, where everything but `%` is just text however
 * often it is read. A quote in the text steps out of them and in again: `"\\^^^""`. Of
 * the three `^` one is left after the first reading and none after the second, so
 * cmd.exe never loses track of the quotes, and the program gets `\\"`, which Node.js and
 * claude.exe read the same (they differ on `""`, and claude.exe would take the text
 * after it as options). That is right for exactly two readings: see _whoGets.
 *
 * `%NAME%` is filled in even inside quotes. `%%cd:~,%` is a `%` and an empty piece of
 * the current folder's name, which breaks every such name.
 */
function _quoteArg(arg) {
    // Backslashes count only before a quote, the closing one included.
    return _percent(`"${arg.split('"').map((part) => part.replace(/(\\+)$/, "$1$1")).join('"\\^^^""')}"`);
}
const _percent = (s) => s.replace(/%/g, "%%cd:~,%");
function _readStartFile(file) {
    const r = (0, safe_read_1.readRegularFile)(file, { follow: true });
    return r.raw;
}
/**
 * Who gets the line from a start file. "program": Node.js or the package's own program,
 * as npm and pnpm write it; the only case where a quote inside an argument is safe.
 * "file": another start file, which reads the line again (Yarn 1, Scoop). "unknown":
 * anything else, such as Volta, which builds a new line for cmd.exe itself.
 */
function _whoGets(text) {
    const passes = (text || "").split(/\r?\n/).filter((l) => l.includes("%*"));
    if (!passes.length)
        return "unknown";
    const NODE = /^(?:.*& )?\s*@?(?:"%_prog%"|"%~dp0\\node\.exe"|node)\s+"[^"]+\.[cm]?js"\s*%\*\s*$/i;
    const OWN = /^\s*@?"%(?:~dp0|dp0%)\\[^"&|]*\\node_modules\\[^"]+\.(?:exe|js)"\s*%\*\s*$|^\s*@?"%(?:~dp0|dp0%)\\?node_modules\\[^"]+\.(?:exe|js)"\s*%\*\s*$/i;
    if (passes.every((l) => NODE.test(l) || OWN.test(l)))
        return "program";
    return passes.every((l) => /^\s*@?"[^"]+\.(?:cmd|bat)"\s*%\*\s*$/i.test(l)) ? "file" : "unknown";
}
/**
 * Collapse all newlines in an argument to single spaces. cmd.exe's
 * `/c` parser treats unquoted newlines as command terminators and
 * even quoted newlines are unreliable (they survive in some shells
 * but not others, version-dependent). Rather than try to outsmart
 * cmd.exe, we lossy-fold multi-line argv args to a single line
 * before they reach the command line.
 *
 * For Gryphon's [gryphon-context] block this is fine: the block is
 * a sequence of `key: value` lines plus opening/closing tags. With
 * newlines collapsed to spaces, an LLM still parses the structure
 * unambiguously: tags are sentinels, `key:` colons separate fields,
 * value strings are JSON-quoted so spaces inside values are clear.
 *
 * This degrades the prefix from "pretty multi-line" to "single-line
 * compact" on Windows only. The macOS/Linux POSIX spawn path keeps
 * the original multi-line form.
 */
function _collapseNewlines(arg) {
    if (typeof arg !== "string")
        return String(arg);
    // Match \r\n (Windows), \n (Unix), and \r (legacy Mac) — collapse
    // each run of whitespace that contains a newline to a single
    // space. Standalone spaces/tabs without newlines are preserved.
    return arg.replace(/[ \t]*(?:\r\n|\r|\n)[ \t]*/g, " ");
}
/**
 * Wrap a `.cmd`/`.bat` invocation so spawn() can run it without
 * shell:true argv munging. Returns `{ command, args, options }` —
 * caller spreads `options` into its own spawn opts:
 *
 *   const wrapped = wrapForCmdShim(this.codexPath, args);
 *   spawn(wrapped.command, wrapped.args, { ...spawnOpts, ...wrapped.options });
 *
 * The function:
 *   1. Collapses newlines in each arg to spaces (cmd.exe truncates
 *      multi-line command lines at the first newline regardless of
 *      quoting).
 *   2. Quotes each arg so that cmd.exe sees only text, both times it
 *      reads the line, and the program gets it unchanged.
 *   3. Wraps the whole command line in an outer pair of quotes (the
 *      `/d /s /c` double-wrap trick) so a quoted argv0 path with
 *      spaces survives.
 *   4. Sets windowsVerbatimArguments so Node doesn't re-escape the
 *      command line we just carefully constructed.
 */
function wrapForCmdShim(commandPath, args, read = _readStartFile) {
    // Step 1: collapse newlines BEFORE quoting so the whole pipeline
    // works on a guaranteed single-line input.
    let safeArgs = args.map(_collapseNewlines);
    const special = (a) => /["&|<>^%]/.test(a);
    const to = safeArgs.some(special) ? _whoGets(read(commandPath)) : "program";
    // Such a program puts quotes only around what has a space or a tab in it.
    // And a path can't take the look-alike below: it could name another folder.
    const bare = to === "program" ? undefined : safeArgs.find((a) => (to === "unknown" && special(a.replace(/"/g, "")) && !/[ \t]/.test(a)) || (a.includes("%") && /^([a-z]:[\\/]|\\\\)/i.test(a)));
    if (bare !== undefined) {
        throw new Error(`"${bare}" can't be passed on safely: ${commandPath} isn't a start file Gryphon knows. ` +
            "Install the assistant with npm or its own installer, or use a name without the characters & | < > ^ %.");
    }
    // Read more than twice, no quote inside an argument is safe. `'` means the same to a
    // model, and to Codex in its -c settings.
    // Another cmd.exe may fill in %NAME% again, and a value can hold a quote: a look-alike instead.
    if (to !== "program")
        safeArgs = safeArgs.map((a) => a.replace(/"/g, "'").replace(/%/g, "\uFF05"));
    // Step 2 & 3: wrap argv0 (codex.cmd path) in quotes so a path
    // with spaces (C:\Program Files\...) tokenizes correctly. No path on
    // Windows holds a quote.
    const quotedCmd = _percent(`"${commandPath}"`);
    const quotedArgs = safeArgs.map(_quoteArg).join(" ");
    // /e:ON and /v:OFF: the line means the same whatever the computer's settings.
    // Outer wrap: `cmd.exe /d /s /c "<line>"` — /s + outer quotes is
    // the canonical pattern from cmd.exe /? documentation that keeps
    // both an argv0-with-spaces and the quoted args parsed correctly.
    const cmdLine = `"${quotedCmd} ${quotedArgs}"`;
    return {
        // Never plain "cmd.exe": Windows would look for it in the start folder, the vault, first.
        command: path.win32.join(process.env.SystemRoot || "C:\\Windows", "System32", "cmd.exe"),
        args: ["/e:ON", "/v:OFF", "/d", "/s", "/c", cmdLine],
        options: {
            windowsVerbatimArguments: true,
        },
    };
}
