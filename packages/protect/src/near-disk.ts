/**
 * The disk, asked only about places on this computer. On Windows a path can name another computer (`\\name\share\x`,
 * `//name/share/x`, `\\?\UNC\…`) or a device (`\\.\…`), and only asking whether such a file exists contacts that computer
 * with the user's sign-in. The checks run before the user is asked anything, so here such a path counts as "not there",
 * and the call that names it is asked about by its text (attack-detector.ts). A vault or a home folder that lies on a
 * network drive is in use anyway: its own share counts as near. On Linux and macOS nothing of this applies. (2.14.8)
 */
import * as fs from "fs";
import * as path from "path";

const _isWindows = () => process.platform === "win32";
/** The shares the user works on: `\\name\share\`, in small letters. */
const _inUse = new Set<string>(), _known = new Map<string, number>();
const _shareOf = (full: string): string | null => { const m = /^\\\\(?:\?\\UNC\\)?([^\\?.][^\\]*)\\([^\\]+)(?=\\|$)/i.exec(full); return m && `\\\\${m[1]}\\${m[2]}\\`.toLowerCase(); };

/** `place` is the user's own (the vault, the profile), never a path from a tool call: its share is in use, and the one its link leads to. */
function useShareOf(place: unknown): void {
  if (!_isWindows() || typeof place !== "string" || !place || (_known.get(place) || 0) > Date.now()) return;
  const add = (p: string) => { const share = _shareOf(path.resolve(p)); if (share) _inUse.add(share); };
  add(place);
  let found = false;
  // `native` also says where a drive letter for a network drive leads.
  for (const real of [fs.realpathSync, fs.realpathSync.native]) try { add(real(place)); found = true; } catch { /* not there, or not now */ }
  _known.set(place, found ? Infinity : Date.now() + 10_000);
}
/**
 * Whether a name in a path means this computer for certain. Its own name isn't read (the README says so, and a name taken
 * from the environment could be made up): a path with it counts as one on another computer, so the user is asked.
 */
const _isThisComputer = (name: string): boolean => /^(?:localhost|127(?:\.\d{1,3}){3}|--1\.ipv6-literal\.net)$/i.test(name);

/** The path to ask the disk about, or null when that would leave this computer or touch a device. */
function near(p: string): string | null {
  if (!_isWindows() || /^[A-Za-z]:[\\/](?![\\/.?])[^:?]*$/.test(p)) return p; // the usual case, without taking it apart
  const full = path.resolve(p);
  // `\??\C:\x` is Windows' inner form of `\\?\C:\x`. Node takes it for a folder called `??`, other programs open it; no real name has a `?`.
  const inner = /^[A-Za-z]:\\\?\?\\(.*)$/s.exec(full);
  if (inner) return near(`\\\\?\\${inner[1]}`);
  if (/^[A-Za-z]:/.test(full)) return p;
  const drive = /^\\\\[?.]\\([A-Za-z]:\\.*)$/s.exec(full);
  if (drive) return drive[1];
  const share = _shareOf(full);
  if (share === null) return null;
  const [, , name, what] = share.split("\\"), letter = /^([a-z])\$$/.exec(what);
  // `\\localhost\C$\x` is `C:\x`, and can be asked about as that.
  if (letter && _isThisComputer(name)) return `${letter[1].toUpperCase()}:\\${full.replace(/^\\\\(?:\?\\UNC\\)?[^\\]+\\[^\\]+\\?/i, "")}`;
  return _inUse.has(share) ? p : null;
}
/** `\\name\C$\x` with a name that isn't known here: the place it means if that computer is this one, `C:\x`. The checks look there as well. */
function perhapsHere(p: string): string | null {
  if (!isAway(p)) return null;
  const share = /^(?:\\\\+(?:[?.]\\+UNC\\+)?|\\\?\?\\+UNC\\+)[^\\]+\\+([A-Za-z])\$(?:\\+(.*))?$/is;
  // As it is written, so that a `..` behind a link stays one; else as Windows puts it in order.
  const m = share.exec(p.replace(/\//g, "\\")) || share.exec(path.resolve(p));
  return m && !m[2]?.includes("?") ? `${m[1].toUpperCase()}:\\${m[2] || ""}` : null; // no real name has a `?`: such names inside each other end here
}
/** Whether an absolute path names another computer or a device. */
const isAway = (p: string): boolean => _isWindows() && near(p) === null;

const MAX_LINKS = 64, MAX_FULL = 32_767, SEEN_FOR_MS = 1000;
/** Folders seen just now: until when it counts that they are plain ones, no links, or not there at all. */
const _plain = new Map<string, number>(), _missing = new Map<string, number>();
/** For the start of a check: what was seen in the one before doesn't count. */
function forgetFolders(): void { _plain.clear(); _missing.clear(); }
/** Whether every link on the way to `p` (and `p` itself, if `last`) stays near. One part after the other, each link read as text before anything goes through it. */
function _linksStayNear(p: string, last: boolean, links = 0): boolean {
  const at = near(p);
  if (at === null || links > MAX_LINKS) return false;
  const full = path.resolve(at), now = Date.now();
  if (full.length > MAX_FULL) return false;
  // `link:side` opens a side of `link`, so the link counts and not the whole name.
  const root = path.parse(full).root, parts = full.slice(root.length).split("\\").filter(Boolean), end = last ? parts.length : parts.length - 1;
  for (let i = 0, upTo = root.length - (root.endsWith("\\") ? 1 : 0); i < end; i++) {
    upTo += 1 + parts[i].length;
    const colon = parts[i].indexOf(":"), way = full.slice(0, colon > 0 ? upTo - parts[i].length + colon : upTo);
    if ((_plain.get(way) || 0) > now) continue;
    if ((_missing.get(way) || 0) > now) return true;
    let to: string | null;
    try { to = fs.lstatSync(way).isSymbolicLink() ? fs.readlinkSync(way) : null; } catch { // nothing there, or it can't be read: then going through it fails, too
      if (_missing.size > 20_000) _missing.clear();
      _missing.set(way, now + SEEN_FOR_MS); return true;
    }
    if (to !== null) return _linksStayNear(path.join(path.resolve(path.dirname(way), to), ...parts.slice(i + 1)), last, links + 1);
    if (colon > 0) continue;
    if (_plain.size > 20_000) _plain.clear();
    _plain.set(way, now + SEEN_FOR_MS);
  }
  return true;
}
/** Whether an absolute path names another computer or a device, or leads there over a link. */
const leadsAway = (p: string): boolean => _isWindows() && !_linksStayNear(p, true);

/** Each call as in `fs`, for a path that is near; an error like for a missing file otherwise. */
function _asked<K extends "lstatSync" | "statSync" | "realpathSync" | "readlinkSync" | "readdirSync" | "openSync" | "existsSync">(name: K): (typeof fs)[K] {
  return ((p: unknown, ...rest: unknown[]) => {
    const ask = fs[name] as unknown as (...a: unknown[]) => unknown;
    if (typeof p !== "string") return ask(p, ...rest);
    const at = near(p);
    if (at !== null && (!_isWindows() || _linksStayNear(at, name !== "lstatSync" && name !== "readlinkSync"))) return ask(at, ...rest);
    if (name === "existsSync") return false;
    throw Object.assign(new Error(`ENOENT: not looked for, it leads to another computer or a device: ${p}`), { code: "ENOENT" });
  }) as unknown as (typeof fs)[K];
}
const lstatSync = _asked("lstatSync"), statSync = _asked("statSync"), realpathSync = _asked("realpathSync"), readlinkSync = _asked("readlinkSync");
const readdirSync = _asked("readdirSync"), openSync = _asked("openSync"), existsSync = _asked("existsSync");

export { near, isAway, leadsAway, perhapsHere, forgetFolders, useShareOf, lstatSync, statSync, realpathSync, readlinkSync, readdirSync, openSync, existsSync };
