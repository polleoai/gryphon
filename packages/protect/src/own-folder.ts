// TypeScript module marker.

/**
 * Gryphon's own folder in the vault: `<config folder>/plugins/<id>/`. Its data.json holds the API keys, and the chats
 * lie there too. No tool of the assistant opens it (2.14.4): a text it reads could ask for the keys, and a web
 * address could carry them away. Other plugins keep passwords in their data.json as well; reading one asks.
 *
 * By file identity first, so another name for the same file (a link, a hard link, upper and lower case, a Windows
 * short name) is the same file here; by name as well, for drives that give files no number.
 */
import * as fs from "fs";
import * as path from "path";
import { fileId, isWithinIds } from "./path-identity";

const CONFIG_DIR = `.obsidian`;
const MAX_ENTRIES = 2000;

const OWN_FOLDER_REFUSAL =
  "Gryphon's own folder is closed to the assistant, because the API keys are stored there. " +
  "Don't try another way to open it. The user can change Gryphon's settings in Obsidian: Settings → Gryphon. " +
  "To search other places beside it, name a narrower folder.";

interface OwnFolder {
  /** Whether `p` (absolute) is Gryphon's folder, lies in it, or is one of its files under another name. */
  holds(p: string): boolean;
  /** Whether `p` is a folder above it, inside the vault: a search there would reach it. */
  above(p: string): boolean;
  /** Whether `p` is another plugin's settings file. */
  otherSettings(p: string): boolean;
  /** Whether `p` is the folder of another plugin that has one. */
  otherFolder(p: string): boolean;
  /** For a walk from a folder that isn't closed: whether to leave out this entry. One look at the disk each. */
  leavesOut(full: string, isDirectory: boolean): boolean;
}

/**
 * Windows drops dots and spaces at the end of every part of a path, and `name:stream` opens a side of the file `name`.
 * Node looks for such a name as it is written and finds nothing; other programs get the file.
 */
function plainWindowsName(p: string): string {
  return p.split(/([\\/]+)/).map((part, i) => {
    if (i % 2 || /^\.{1,2}$/.test(part) || /^[A-Za-z]:$/.test(part)) return part;
    return part.replace(/:.*$/s, "").replace(/[. ]+$/, "") || part;
  }).join("");
}
const _variants = (p: string) => (process.platform === "win32" ? [...new Set([p, plainWindowsName(p)])] : [p]);

const _name = (p: string) => path.normalize(p).normalize("NFC").toLowerCase().replace(/[\\/]+$/, "");
function _names(p: string): string[] {
  const out = [_name(p)];
  try { out.push(_name(fs.realpathSync(p))); } catch { /* not there: by its name alone */ }
  return out;
}
const _under = (p: string, dir: string) => p === dir || p.startsWith(dir + path.sep);
function _entries(dir: string): string[] { try { return fs.readdirSync(dir).slice(0, MAX_ENTRIES); } catch { return []; } }
const _present = (xs: Array<string | null>) => new Set(xs.filter((x): x is string => !!x));

type HostLike = {
  absolutePluginDir?: () => string | null;
  manifest?: { id?: string; dir?: string };
  app?: { vault?: { configDir?: string; adapter?: { basePath?: string } } };
};

/** The folders that are Gryphon's: where Obsidian loaded the running plugin from, its usual place, and Gryphon's own usual one. */
function ownFolders(vaultRoot: string, plugin: unknown): string[] {
  const host = plugin as HostLike | null | undefined;
  const out = new Set([path.join(vaultRoot, CONFIG_DIR, "plugins", "gryphon")]);
  const config = (host && host.app && host.app.vault && host.app.vault.configDir) || CONFIG_DIR;
  out.add(path.join(vaultRoot, config, "plugins", "gryphon"));
  const { id, dir } = (host && host.manifest) || {};
  if (typeof id === "string" && id) out.add(path.join(vaultRoot, config, "plugins", id));
  // `dir` is the folder as it is called on the disk, relative to the vault: unpacked by hand it can have any name.
  if (typeof dir === "string" && dir) out.add(path.resolve(vaultRoot, dir));
  try { const own = host && typeof host.absolutePluginDir === "function" ? host.absolutePluginDir() : null; if (own) out.add(path.resolve(own)); } catch { /* the names above */ }
  return [...out];
}

function ownFolder(ctx: { vaultRoot?: unknown; plugin?: unknown } | null | undefined): OwnFolder {
  const vaultRoot = ctx && typeof ctx.vaultRoot === "string" && ctx.vaultRoot ? path.resolve(ctx.vaultRoot) : "";
  if (!vaultRoot) return { holds: () => false, above: () => false, otherSettings: () => false, otherFolder: () => false, leavesOut: () => false };
  const dirs = ownFolders(vaultRoot, ctx && ctx.plugin);
  const dirIds = _present(dirs.map(fileId)), dirNames = [...new Set(dirs.flatMap(_names))];
  const fileIds = _present(dirs.flatMap((d) => _entries(d).map((n) => path.join(d, n))).map(fileId));
  // The folders between the vault and Gryphon's.
  const between = [...new Set(dirs.flatMap((d) => {
    const up: string[] = [];
    for (let c = path.dirname(d), i = 0; i < 64 && c !== vaultRoot && path.dirname(c) !== c && _under(c, vaultRoot); c = path.dirname(c), i++) up.push(c);
    return up;
  }))];
  const betweenIds = _present(between.map(fileId)), betweenNames = new Set(between.flatMap(_names)), rootNames = new Set(_names(vaultRoot));
  const others = [...new Set(dirs.map((d) => path.dirname(d)))].flatMap((d) => _entries(d).map((n) => path.join(d, n, "data.json"))).filter((f) => fs.existsSync(f));
  const otherIds = _present(others.map(fileId)), otherNames = new Set(others.flatMap(_names));
  const otherDirIds = _present(others.map((f) => fileId(path.dirname(f)))), otherDirNames = new Set(others.flatMap((f) => _names(path.dirname(f))));

  const holds = (p: string): boolean => _variants(p).some((v) => {
    if (dirIds.size && isWithinIds(v, dirIds)) return true;
    const id = fileId(v);
    if (id && fileIds.has(id)) return true;
    return _names(v).some((n) => dirNames.some((d) => _under(n, d)));
  });
  const is = (p: string, ids: Set<string>, names: Set<string>) => _variants(p).some((v) => {
    const id = fileId(v);
    return (!!id && ids.has(id)) || _names(v).some((n) => names.has(n));
  });
  return {
    holds,
    above: (p) => is(p, betweenIds, betweenNames) && !_names(p).some((n) => rootNames.has(n)),
    otherSettings: (p) => is(p, otherIds, otherNames) && !holds(p),
    otherFolder: (p) => is(p, otherDirIds, otherDirNames) && !holds(p),
    leavesOut: (full, isDirectory) => {
      const id = fileId(full);
      if (isDirectory) return id ? dirIds.has(id) : dirNames.includes(_name(full));
      return id ? fileIds.has(id) || otherIds.has(id) : otherNames.has(_name(full));
    },
  };
}

export { ownFolder, ownFolders, plainWindowsName, OWN_FOLDER_REFUSAL };
export type { OwnFolder };
