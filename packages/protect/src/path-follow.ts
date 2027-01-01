/**
 * Every place a path may lead to. On paper `link/../x` is `x`; on the disk it is the neighbour of what `link` points to.
 * Some programs go by the paper, some by the disk, so both are checked. The way over the disk is followed here part by
 * part, without asking the system for the whole path: so its length doesn't matter, and `/proc` is seen on the way.
 */
import * as path from "path";
import { fileURLToPath } from "url";
import * as disk from "./near-disk";
import { MAX_AS_WRITTEN, openablePath } from "./path-length";

/** Stands for a path whose end can't be known here: it leads through another process's folder, or in circles. */
const UNCLEAR = "/proc/self/cwd";
const MAX_LINKS = 1000;
const MAX_STEPS = 3_000_000;
const MAX_MS = 2000; // for all paths of one check together
const MAX_LENGTH = 2_000_000; // taking a longer one apart takes seconds by itself

/** What one check has seen of the disk: folder → where its link points, or null. */
interface Seen { links: Map<string, string | null>; steps: number; until: number; linked: boolean }
const newSeen = (): Seen => ({ links: new Map(), steps: 0, until: Date.now() + MAX_MS, linked: false });

function _linkAt(p: string, seen: Seen): string | null {
  if (p.length > MAX_AS_WRITTEN) return null;
  let to = seen.links.get(p);
  if (to === undefined) {
    try { to = disk.lstatSync(p).isSymbolicLink() ? disk.readlinkSync(p) : null; } catch { to = null; }
    seen.links.set(p, to);
  }
  return to;
}
const _parts = (p: string) => p.split(path.sep === "\\" ? /[\\/]/ : "/");
/** `dir` and `name` as one path. On Windows a root can end in either slash: `/` and `\\` together would name another computer. */
const _joined = (dir: string, name: string) => (/[\\/]$/.test(dir) && (path.sep === "\\" || dir.endsWith("/")) ? dir + name : dir + path.sep + name);
const _hasUp = (p: string) => /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(p);

/** The absolute path `p` with its links and its `..` followed in turn, or null when that can't be known here. */
function followed(p: string, seen: Seen = newSeen()): string | null {
  seen.linked = false;
  if (p.length > MAX_LENGTH || Date.now() > seen.until) return null;
  let root = path.parse(p).root, links = 0;
  let at: string[] = [], ways: string[] = [root]; // the names so far, and the path up to each; past the longest a system takes it stays as it is
  const todo = _parts(p.slice(root.length)).reverse();
  while (todo.length) {
    if (++seen.steps > MAX_STEPS || (seen.steps % 1000 === 0 && Date.now() > seen.until)) return null;
    const part = todo.pop() as string;
    if (part === "" || part === ".") continue;
    if (part === "..") { if (at.length) { at.pop(); ways.pop(); } continue; }
    const up = ways[ways.length - 1], way = up.length > MAX_AS_WRITTEN ? up : _joined(up, part);
    if (root === "/" && at.length === 2 && at[0] === "proc" && /^(?:cwd|root|fd|task)$/.test(part)) return null;
    const to = _linkAt(way, seen);
    if (to === null) { at.push(part); ways.push(way); continue; }
    if (++links > MAX_LINKS) return null;
    seen.linked = true;
    if (path.isAbsolute(to)) {
      const top = path.parse(to).root;
      if (top.length > 1 || root === "/") root = top; // Windows: `\\x` starts at the drive it stands on
      at = []; ways = [root];
      todo.push(..._parts(to.slice(top.length)).reverse());
    } else todo.push(..._parts(to).reverse());
  }
  return at.length ? _joined(root, at.join(path.sep)) : root;
}

/**
 * For the absolute path `p`: the path as it is written (a long one in its short form) and the way over the disk, where
 * the system can't tell it: with `..`, and through a link to something that isn't there yet (a write makes it there). Of a path too long for any system the beginning: some programs stop at a sign in the middle of it.
 */
function placesOf(p: string, seen: Seen = newSeen()): string[] {
  if (p.length > MAX_LENGTH) return [p.slice(0, MAX_AS_WRITTEN), UNCLEAR];
  const short = openablePath(p), way = followed(p, seen);
  const out = [short ?? path.resolve(p).slice(0, MAX_AS_WRITTEN)];
  if (way === null) out.push(UNCLEAR);
  else if (_hasUp(p) || (seen.linked && !disk.existsSync(p))) out.push(short === null ? way.slice(0, MAX_AS_WRITTEN) : way);
  // Over the network name of a computer that may be this one: the same place on this drive, with its links and its `..`.
  const here = disk.perhapsHere(p);
  if (here !== null) out.push(...placesOf(here, seen));
  return [...new Set(out)];
}

/**
 * The `file:` address in a text, or null. As a program reads it that knows addresses: signs that aren't seen before and
 * behind it don't count, and tabs and line breaks inside it are dropped (`fi<tab>le:` is `file:`).
 */
function fileAddress(text: string): string | null {
  let from = 0, to = text.length;
  while (from < to && text.charCodeAt(from) <= 32) from++;
  if (!/^f$/i.test(text.charAt(from))) return null;
  while (to > from && text.charCodeAt(to - 1) <= 32) to--;
  const plain = text.slice(from, to).replace(/[\t\r\n]+/g, "");
  return /^file:/i.test(plain) ? plain : null;
}

/**
 * The path in a `file:` address as it is written: reading it as an address takes the `..` out. Some programs end it at a
 * `#` or `?`, some only take `file://` away and keep the rest, so it's both.
 */
function pathsInAddress(address: string): string[] {
  const whole = address.replace(/^file:(?:[\\/]{2}[^\\/]*(?=[\\/]))?/i, "");
  const all = address.replace(/^file:[\\/]{0,2}/i, ""); // `file://~/x`, `file://notes/x`: what stands where the computer's name belongs
  return [...new Set([whole, whole.replace(/[?#].*$/s, ""), all, all.replace(/[?#].*$/s, "")])].flatMap((p) => {
    try { return [...new Set([decodeURIComponent(p), p])]; } catch { return [p]; }
  }).map((p) => (process.platform === "win32" ? p.replace(/^[\\/](?=[A-Za-z]:)/, "") : p.replace(/\\/g, "/")));
}

/** Whether an argument names another computer or a device by its text, as a path or as an address. */
function namesAway(value: string): boolean {
  const written = [value, value.trim()], address = fileAddress(value);
  if (address !== null) {
    written.push(...pathsInAddress(address));
    try { written.push(fileURLToPath(address)); } catch { /* as written */ }
  }
  return written.some((v) => path.isAbsolute(v) && disk.isAway(v));
}

/** Whether a `file:` address names a file on this computer for certain. */
function readableAddress(address: string): boolean { try { return !!fileURLToPath(address); } catch { return false; } }

export { fileAddress, readableAddress, namesAway, _joined as joinedPath, followed, placesOf, pathsInAddress, newSeen, UNCLEAR };
export type { Seen };
