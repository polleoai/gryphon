/**
 * Consumer-owned memory carrier (issue #27, Part A).
 *
 * Scoped launches run with `--setting-sources=` (no settings files), and the
 * `project` source is also what makes Claude Code load the vault's
 * CLAUDE.md. A consumer that depends on its CLAUDE.md (e.g. one whose own
 * security rules live there) names it in `claudeCodeScope.memoryFiles`;
 * Gryphon assembles one file and passes it as `--append-system-prompt-file`.
 *
 * `--append-system-prompt-file` doesn't expand `@path` imports (live-probed,
 * claude 2.1.292), so this does — the way Claude Code does natively:
 *   - relative to the importing file; `~` is NOT expanded
 *   - max depth 5; each file included once (cycle guard)
 *   - `@` inside fenced or inline code is not an import
 *   - a path that doesn't name an existing file is plain text, not an import
 * Containment: an import's realpath must stay under the directory of the
 * top-level memory file that started the chain; one that escapes is skipped
 * with a warning. Text concatenation only — nothing is executed.
 *
 * Pure apart from reading the named files: returns the text and the
 * problems; the provider writes the temp file and surfaces the problems.
 */

import * as crypto from "crypto";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

const MAX_IMPORT_DEPTH = 5;
/**
 * Per-file ceiling. A vault CLAUDE.md can @-import any file under its own
 * directory — including a multi-hundred-MB attachment. Skip, don't truncate:
 * half a rules file is worse than a visible "not loaded".
 */
const MAX_MEMORY_FILE_BYTES = 1024 * 1024;
/**
 * An import that names a network or drive path is never a memory import.
 * Checked BEFORE any fs call: on Windows, merely realpath/stat-ing
 * `\\host\share\x` (or `//host/share/x`) opens an SMB/WebDAV connection
 * and hands the host the user's NTLM credentials — zero-click, every spawn,
 * from vault content. Containment rejected the path, but only after the
 * access had already happened.
 */
const NETWORK_OR_DRIVE_REF = /^(?:\\\\|\/\/|[A-Za-z]:)/;
/** Claude Code's own "large memory file" threshold. Warn, never truncate. */
const LARGE_MEMORY_CHARS = 40000;

interface MemoryAppendix {
  /** Concatenated memory text; "" when nothing could be read. */
  text: string;
  /** Top-level files that couldn't be read — their rules are NOT in effect. */
  missing: string[];
  /** Skipped imports, size warnings. Log-level. */
  warnings: string[];
}

function isUnder(child: string, root: string): boolean {
  const rel = path.relative(root, child);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

function isUnderOrEq(child: string, root: string): boolean {
  return path.relative(root, child) === "" || isUnder(child, root);
}

const MAX_LINK_HOPS = 40;
/** A link target naming a network location (incl. Windows `\\?\UNC\` form). */
const NETWORK_LINK = /^(?:\\\\\?\\UNC\\|\\\\|\/\/)/i;

/**
 * Resolve `abs` (lexically under `root`) to a real path WITHOUT ever touching
 * the filesystem outside `root`. `fs.realpathSync` follows a symlink before
 * anyone can check where it points — a vault symlink/junction to
 * `\\host\share` would open SMB and leak the user's NTLM credentials on
 * Windows. So walk one component at a time with lstat (inspects the link
 * itself) and readlink (reads its target as text), rejecting any link whose
 * target is a network path or lands outside `root` before following it.
 * Returns null when the path is missing or rejected (`why` set if rejected).
 */
function resolveWithin(root: string, abs: string): { path: string | null; why?: string } {
  let pending = path.relative(root, abs).split(/[\\/]+/).filter((c) => c !== "" && c !== ".");
  let cur = root;
  let hops = 0;
  while (pending.length > 0) {
    const comp = pending.shift() as string;
    if (comp === "..") {
      cur = path.dirname(cur);
      if (!isUnderOrEq(cur, root)) return { path: null, why: "it resolves outside the memory folder" };
      continue;
    }
    const next = path.join(cur, comp);
    let st: import("fs").Stats;
    try { st = fs.lstatSync(next); } catch { return { path: null }; } // missing → plain "@word"
    if (!st.isSymbolicLink()) { cur = next; continue; }
    if (++hops > MAX_LINK_HOPS) return { path: null, why: "too many symlinks" };
    let link: string;
    try { link = fs.readlinkSync(next); } catch { return { path: null }; }
    // Order matters: `\\?\UNC\host` is network; `\\?\C:\...` is a local
    // long-path target — strip that prefix before the UNC test, or a
    // legitimate in-vault junction would be rejected as "network".
    if (/^\\\\\?\\UNC\\/i.test(link)) return { path: null, why: "it is a symlink to a network location" };
    if (/^\\\\\?\\/.test(link)) link = link.slice(4);
    if (NETWORK_LINK.test(link)) return { path: null, why: "it is a symlink to a network location" };
    const resolved = path.resolve(path.dirname(next), link);
    if (NETWORK_LINK.test(resolved)) return { path: null, why: "it is a symlink to a network location" };
    if (!isUnderOrEq(resolved, root)) return { path: null, why: "it is a symlink that points outside the memory folder" };
    pending = path.relative(root, resolved).split(/[\\/]+/).filter((c) => c !== "" && c !== ".").concat(pending);
    cur = root;
  }
  return { path: cur };
}

/** `@path` tokens outside fenced and inline code, in document order. */
function findImports(text: string): string[] {
  const out: string[] = [];
  let fence: string | null = null;
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(`{3,}|~{3,})/.exec(line);
    if (m) {
      if (fence === null) fence = m[1][0];
      else if (m[1][0] === fence) fence = null;
      continue;
    }
    if (fence !== null) continue;
    const bare = line.replace(/`[^`]*`/g, " ");
    const re = /(?:^|\s)@([^\s]+)/g;
    let t: RegExpExecArray | null;
    while ((t = re.exec(bare)) !== null) out.push(t[1]);
  }
  return out;
}

/** `closed`: files that never go into an assistant's text, whoever imports them (Gryphon's own folder, with its keys). */
function buildMemoryAppendix(files: string[], closed: (file: string) => boolean = () => false): MemoryAppendix {
  const parts: string[] = [];
  const missing: string[] = [];
  const warnings: string[] = [];
  const seen = new Set<string>();

  const include = (real: string, root: string, depth: number) => {
    if (seen.has(real)) return;
    seen.add(real);
    // A rules file the app itself names (depth 0) may lie there; the settings and the chats may not come in even so.
    if (closed(real) && (depth > 0 || /\.json/i.test(path.basename(real)))) {
      warnings.push(`skipped memory file ${real}: it lies in Gryphon's own folder or is a plugin's settings file`);
      return;
    }
    let body: string;
    try {
      const size = fs.statSync(real).size;
      if (size > MAX_MEMORY_FILE_BYTES) {
        warnings.push(`skipped memory file ${real}: ${size} bytes is over the ${MAX_MEMORY_FILE_BYTES}-byte limit`);
        return;
      }
      body = fs.readFileSync(real, "utf8");
    } catch (e) {
      warnings.push(`couldn't read memory import ${real} (${((e && (e as Error).message) || e) as string})`);
      return;
    }
    parts.push(`<!-- memory: ${path.relative(root, real).split(path.sep).join("/")} -->\n${body}`);
    if (depth >= MAX_IMPORT_DEPTH) return;
    for (const ref of findImports(body)) {
      // Lexical gates first — no fs call may touch a path outside `root`.
      if (NETWORK_OR_DRIVE_REF.test(ref)) {
        warnings.push(`skipped memory import @${ref} in ${path.basename(real)}: network/drive paths are never imported`);
        continue;
      }
      const target = path.resolve(path.dirname(real), ref);
      if (!isUnder(target, root)) {
        warnings.push(`skipped memory import @${ref} in ${path.basename(real)}: it resolves outside ${root}`);
        continue;
      }
      // Never realpath an untrusted path: it follows symlinks before the
      // target can be checked (see resolveWithin).
      const r = resolveWithin(root, target);
      if (r.path === null) {
        if (r.why) warnings.push(`skipped memory import @${ref} in ${path.basename(real)}: ${r.why}`);
        continue; // missing → an ordinary "@word", not an import
      }
      const targetReal: string = r.path;
      try {
        if (!fs.statSync(targetReal).isFile()) continue;
      } catch {
        continue;
      }
      if (!isUnder(targetReal, root)) {
        warnings.push(`skipped memory import @${ref} in ${path.basename(real)}: it resolves outside ${root}`);
        continue;
      }
      include(targetReal, root, depth + 1);
    }
  };

  for (const f of files) {
    if (!path.isAbsolute(f)) {
      // Relative to what? Never guess (it could resolve into the vault).
      missing.push(f);
      warnings.push(`memory file ${f} is not an absolute path`);
      continue;
    }
    let real: string;
    let root: string;
    try {
      // Root = the directory the consumer NAMED, resolved — not the
      // directory of wherever a symlinked file points. A vault can ship
      // CLAUDE.md as a symlink (git keeps them); following it would move
      // the containment root out of the vault.
      root = fs.realpathSync(path.dirname(f));
      // The FILE is vault content (git keeps symlinks): resolve it inside
      // the named folder only — never realpath it (see resolveWithin).
      const r = resolveWithin(root, path.join(root, path.basename(f)));
      if (r.path === null) {
        if (r.why) warnings.push(`memory file ${f}: ${r.why}; not loaded`);
        throw new Error(r.why || "missing");
      }
      real = r.path;
      if (!fs.statSync(real).isFile()) throw new Error("not a file");
    } catch {
      missing.push(f);
      continue;
    }
    if (!isUnder(real, root)) {
      missing.push(f);
      warnings.push(`memory file ${f} resolves outside ${root} (symlink); not loaded`);
      continue;
    }
    if (fs.statSync(real).size > MAX_MEMORY_FILE_BYTES) {
      missing.push(f); // its rules are NOT in effect — surface it like a missing file
      warnings.push(`memory file ${f} is over the ${MAX_MEMORY_FILE_BYTES}-byte limit; not loaded`);
      continue;
    }
    include(real, root, 0);
  }

  const text = parts.join("\n\n");
  if (text.length > LARGE_MEMORY_CHARS) {
    warnings.push(`memory files total ${text.length} chars (over ${LARGE_MEMORY_CHARS}); large memory costs context on every turn`);
  }
  return { text, missing, warnings };
}

/**
 * Write the assembled memory for `--append-system-prompt-file`. Same temp
 * family and flags as the --settings file (`wx` refuses a pre-planted
 * file/symlink, 0600 owner-only); the onload orphan sweep reaps crash
 * leftovers. The provider unlinks it when the CLI closes.
 */
function writeMemoryFile(text: string): string {
  const rand = crypto.randomBytes(4).toString("hex");
  const full = path.join(os.tmpdir(), `gryphon-cc-memory-${process.pid}-${Date.now()}-${rand}.md`);
  fs.writeFileSync(full, text, { encoding: "utf8", flag: "wx", mode: 0o600 });
  return full;
}

export { buildMemoryAppendix, writeMemoryFile, findImports, MAX_IMPORT_DEPTH, LARGE_MEMORY_CHARS };
export type { MemoryAppendix };
