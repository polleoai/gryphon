"use strict";
/**
 * Glob tool — recursive file matching against a glob pattern.
 *
 * Matches Claude Code's Glob behavior: returns file paths sorted by
 * modification time (newest first), capped at 250 entries by default.
 * Supports `**`, `*`, `?`, and `{a,b,c}` brace expansion.
 *
 * Implementation uses a minimal glob→regex translator (no extra deps).
 * For complex patterns we'd want picomatch, but the common cases
 * (`**\/*.md`, `src/**\/*.js`, `*.{ts,tsx}`) are well covered here.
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
exports.SCHEMA = void 0;
exports.execute = execute;
exports._globToRegex = _globToRegex;
exports._expandBraces = _expandBraces;
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
const gryphon_protect_1 = require("@polleoai/gryphon-protect");
const SCHEMA = {
    name: "Glob",
    description: "Fast file pattern matching that works with any codebase size. " +
        "Supports glob patterns like '**/*.js' or 'src/**/*.ts'. " +
        "Returns matching file paths sorted by modification time (newest first).",
    input_schema: {
        type: "object",
        properties: {
            pattern: {
                type: "string",
                description: "The glob pattern to match files against (e.g. '**/*.md').",
            },
            path: {
                type: "string",
                description: "The directory to search in. Defaults to the vault root.",
            },
        },
        required: ["pattern"],
    },
};
exports.SCHEMA = SCHEMA;
const DEFAULT_LIMIT = 250;
const MAX_DESCEND_ENTRIES = 50000; // safety cap on directory walk
async function execute(input, ctx) {
    const pattern = input.pattern;
    if (!pattern)
        return _error("Missing required parameter: pattern");
    let searchRoot;
    try {
        searchRoot = input.path
            ? (0, gryphon_protect_1.resolveVaultPath)(input.path, ctx.vaultRoot)
            : ctx.vaultRoot;
    }
    catch (e) {
        if (e instanceof gryphon_protect_1.PathOutsideVaultError) {
            return _error(`Search path is outside the vault: ${input.path}`);
        }
        return _error(String(e.message || e));
    }
    const own = (0, gryphon_protect_1.ownFolder)(ctx);
    if (own.holds(searchRoot))
        return _error(gryphon_protect_1.OWN_FOLDER_REFUSAL);
    let regex;
    try {
        regex = _globToRegex(pattern);
    }
    catch (e) {
        return _error(`Invalid glob pattern: ${e.message}`);
    }
    const matches = [];
    let walkedCount = 0;
    function walk(dir) {
        if (walkedCount >= MAX_DESCEND_ENTRIES)
            return;
        let entries;
        try {
            entries = fs.readdirSync(dir, { withFileTypes: true });
        }
        catch {
            return; // unreadable dir — skip
        }
        for (const entry of entries) {
            walkedCount++;
            if (walkedCount >= MAX_DESCEND_ENTRIES)
                return;
            // Skip common noise directories that explode walk time
            if (entry.isDirectory() && _isIgnoredDir(entry.name))
                continue;
            const full = path.join(dir, entry.name);
            if (entry.isDirectory() && own.leavesOut(full, true))
                continue;
            const rel = path.relative(ctx.vaultRoot, full);
            if (entry.isFile() && regex.test(rel)) {
                matches.push(full);
            }
            else if (entry.isDirectory()) {
                walk(full);
            }
        }
    }
    walk(searchRoot);
    // Sort by mtime desc
    const withMtime = matches.map((p) => {
        let mtime = 0;
        try {
            mtime = fs.statSync(p).mtimeMs;
        }
        catch { /* vanished/unreadable — sort as oldest */ }
        return { path: p, mtime };
    });
    withMtime.sort((a, b) => b.mtime - a.mtime);
    const limited = withMtime.slice(0, DEFAULT_LIMIT);
    const text = limited.length === 0
        ? "(no files matched)"
        : limited.map((m) => m.path).join("\n") +
            (withMtime.length > DEFAULT_LIMIT
                ? `\n\n[showing first ${DEFAULT_LIMIT} of ${withMtime.length} matches; refine pattern to narrow]`
                : "");
    return _ok(text);
}
// `.obsidian` is Obsidian's default config-folder name; held as a const (not an
// inline literal) because this is a directory skip-list entry, not Vault path
// navigation, and this tool runs headless where Vault#configDir is unavailable.
const CONFIG_DIR = `.obsidian`;
const IGNORED_DIRS = new Set([
    ".git", CONFIG_DIR, "node_modules", ".venv", "venv",
    "__pycache__", ".pytest_cache", "dist", "build", ".next",
    ".kb-trash",
]);
function _isIgnoredDir(name) {
    return IGNORED_DIRS.has(name) || name.startsWith(".cache");
}
/**
 * Convert a glob pattern to a RegExp.
 * Handles: **, *, ?, character classes [abc], braces {a,b,c}.
 *
 * Anchored to full-string match.
 */
function _globToRegex(glob) {
    // First expand braces: foo.{js,ts} → (foo.js|foo.ts)
    const expanded = _expandBraces(glob);
    if (expanded.length > 1) {
        const sub = expanded.map(_singleGlobToRegexBody).join("|");
        return new RegExp("^(?:" + sub + ")$");
    }
    return new RegExp("^" + _singleGlobToRegexBody(expanded[0]) + "$");
}
function _expandBraces(glob) {
    const m = glob.match(/^(.*?)\{([^{}]+)\}(.*)$/);
    if (!m)
        return [glob];
    const [, before, inner, after] = m;
    const options = inner.split(",");
    const out = [];
    for (const opt of options) {
        out.push(...(_expandBraces(before + opt + after)));
    }
    return out;
}
function _singleGlobToRegexBody(glob) {
    let out = "";
    let i = 0;
    while (i < glob.length) {
        const c = glob[i];
        if (c === "*") {
            if (glob[i + 1] === "*") {
                // ** matches across path separators (zero or more chars)
                out += ".*";
                i += 2;
                // Eat trailing slash so `**/foo` matches `foo` too
                if (glob[i] === "/")
                    i++;
            }
            else {
                // * matches anything except path separator
                out += "[^/]*";
                i++;
            }
        }
        else if (c === "?") {
            out += "[^/]";
            i++;
        }
        else if (c === "[") {
            // pass through character class
            const end = glob.indexOf("]", i + 1);
            if (end < 0) {
                out += "\\[";
                i++;
            }
            else {
                out += glob.substring(i, end + 1);
                i = end + 1;
            }
        }
        else if (/[.+()|^$\\]/.test(c)) {
            out += "\\" + c;
            i++;
        }
        else {
            out += c;
            i++;
        }
    }
    return out;
}
function _ok(text) {
    return { content: [{ type: "text", text }], isError: false };
}
function _error(text) {
    return { content: [{ type: "text", text: `Error: ${text}` }], isError: true };
}
