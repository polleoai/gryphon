"use strict";
// TypeScript module marker.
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
exports.OWN_FOLDER_REFUSAL = exports.plainWindowsName = exports.ownFolderNames = void 0;
exports.ownFolder = ownFolder;
exports.ownFolders = ownFolders;
/**
 * Gryphon's own folder in the vault: `<config folder>/plugins/<id>/`. Its data.json holds the API keys, and the chats
 * lie there too. No tool of the assistant opens it (2.14.4): a text it reads could ask for the keys, and a web
 * address could carry them away. Other plugins keep passwords in their data.json as well; reading one asks.
 *
 * By file identity first, so another name for the same file (a link, a hard link, upper and lower case, a Windows
 * short name) is the same file here; by name as well, for drives that give files no number.
 */
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
const disk = __importStar(require("./near-disk"));
const path_identity_1 = require("./path-identity");
const path_length_1 = require("./path-length");
Object.defineProperty(exports, "plainWindowsName", { enumerable: true, get: function () { return path_length_1.plainWindowsName; } });
const CONFIG_DIR = `.obsidian`;
const MAX_ENTRIES = 2000;
const MAX_SETTINGS_BYTES = 2_000_000;
/** The longest path of a folder that a system opens. */
const MAX_FOLDER = process.platform === "win32" ? 32_767 : 4096;
const OWN_FOLDER_REFUSAL = "Gryphon's own folder is closed to the assistant, because the API keys are stored there. " +
    "Don't try another way to open it. The user can change Gryphon's settings in Obsidian: Settings → Gryphon. " +
    "To search other places beside it, name a narrower folder.";
exports.OWN_FOLDER_REFUSAL = OWN_FOLDER_REFUSAL;
const _variants = (p) => (process.platform === "win32" ? [...new Set([p, (0, path_length_1.plainWindowsName)(p)])] : [p]);
const _name = (p) => (0, path_length_1.withoutTail)(path.normalize(p).normalize("NFC").toLowerCase(), "\\/");
/** The path, and the one its links lead to. */
function _ways(p) {
    const out = [path.normalize(p)];
    try {
        const real = disk.realpathSync(p);
        if (real !== out[0])
            out.push(real);
    }
    catch { /* not there: by its name alone */ }
    return out;
}
const _names = (p) => _ways(p).map(_name);
const _under = (p, dir) => p === dir || p.startsWith(dir + path.sep);
function _entries(dir) { try {
    return disk.readdirSync(dir).slice(0, MAX_ENTRIES);
}
catch {
    return [];
} }
const _present = (xs) => new Set(xs.filter((x) => !!x));
/** What the folder may be called: Gryphon's own name, and the id of the plugin it runs in. */
const _ids = (host) => [...new Set(["gryphon", ...(typeof host?.manifest?.id === "string" && host.manifest.id ? [host.manifest.id] : [])])];
exports.ownFolderNames = _ids;
/** The folders in `dir`. Remembered while `dir` stays as it is: the trash can hold thousands, and every call asks. */
const _listed = new Map();
function _directories(dir) {
    try {
        const at = disk.statSync(dir).mtimeMs, known = _listed.get(dir);
        if (known && known.at === at)
            return known.names;
        const names = disk.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() || e.isSymbolicLink()).map((e) => e.name);
        if (_listed.size > 20_000)
            _listed.clear();
        if (Date.now() - at > 5000)
            _listed.set(dir, { at, names }); // a folder changed just now can change again within the same tick
        return names;
    }
    catch {
        return [];
    }
}
/**
 * Copies of Gryphon's folder in the vault: a sync program, a backup, a second settings folder (`.obsidian-mobile`) or the
 * trash leave them there, with the keys in them. Looked for where those put them: in hidden folders of the vault and in
 * those named after Obsidian, one level deeper in the trash. What lies deeper is known by its name and contents (`holds`).
 */
function _copies(vaultRoot, ids) {
    const out = [];
    const places = _directories(vaultRoot).filter((n) => n.startsWith(".") || /obsidian/i.test(n)).slice(0, MAX_ENTRIES).map((n) => path.join(vaultRoot, n));
    for (const place of [...places])
        if (/^\.?trash/i.test(path.basename(place)))
            places.push(..._directories(place).slice(0, MAX_ENTRIES).map((n) => path.join(place, n)));
    for (const place of places)
        for (const parent of [path.join(place, "plugins"), place]) {
            for (const n of _directories(parent)) {
                const near = ids.filter((x) => n.toLowerCase().startsWith(x.toLowerCase()));
                if (!near.length)
                    continue;
                const dir = path.join(parent, n);
                if (_isGryphons(dir, near.some((x) => n.toLowerCase() === x.toLowerCase())))
                    out.push(dir); // `gryphon 2`, but not `gryphon-themes`
            }
        }
    return out;
}
/** `data`, and `.json` somewhere behind it. Not as one pattern: that takes the square of the length of "datadatadata…". */
function _settingsName(file) {
    const name = path.basename(file).toLowerCase(), at = name.indexOf("data");
    return at >= 0 && name.includes(".json", at + 4) && !file.toLowerCase().endsWith(".md");
}
/** Read once while a file stays as it is: a search asks about every one, and data files can be large. */
const _read = new Map();
/** The names of two keys, which every version writes: a copy of Gryphon's settings, wherever it lies. */
const _BOTH_KEYS = (text) => text.includes('"anthropicApiKey"') && text.includes('"braveSearchApiKey"');
/** Any key at all: enough in a folder with Gryphon's name, where a sync program may have written only the first part. */
const _ANY_KEY = (text) => /"\w{0,40}api_?key"/i.test(text.toString("latin1"));
/** Whether a file is a copy of Gryphon's settings under any name a sync program or a backup gives it, or a link to one. */
function _isSettingsCopy(file) {
    try {
        return (_settingsName(file) || (disk.lstatSync(file).isSymbolicLink() && _settingsName(disk.realpathSync(file)))) && _finds(file, _BOTH_KEYS);
    }
    catch {
        return false;
    }
}
/** Whether `look` finds keys in a file, whatever it is called. */
function _finds(file, look) {
    let fd = -1;
    try {
        const st = disk.statSync(file);
        if (!st.isFile())
            return false;
        const key = (look === _ANY_KEY ? "any " : "") + file, known = _read.get(key);
        if (known && known.at === st.ctimeMs && known.size === st.size)
            return known.copy;
        fd = disk.openSync(file, "r");
        const room = Buffer.allocUnsafe(Math.min(st.size, MAX_SETTINGS_BYTES)), text = room.subarray(0, fs.readSync(fd, room, 0, room.length, 0)); // bytes: making text of them takes ten times as long
        const copy = look(text);
        if (_read.size > 20_000)
            _read.clear();
        if (Date.now() - st.ctimeMs > 5000)
            _read.set(key, { at: st.ctimeMs, size: st.size, copy }); // as in _directories
        return copy;
    }
    catch {
        return false;
    }
    finally {
        if (fd >= 0) {
            try {
                fs.closeSync(fd);
            }
            catch { /* closed */ }
        }
    }
}
/** Notes, pictures and code: no program keeps settings or chats in them, and a folder of notes can hold thousands. */
const _NO_DATA = /\.(?:md|canvas|js|css|map|png|jpe?g|gif|webp|svg|pdf|mp[34]|m4a|wav|mov|webm)$/i;
/** Chats, and the list of notes and web addresses that Gryphon marked: whatever a sync program puts before or behind the name. */
const _CHATS = /chat-history|provenance\.json/i;
/**
 * Whether a folder with Gryphon's name (`named`: exactly that name, not only at its start) is a copy of Gryphon's: by the
 * settings or the chats in it or one folder below. Not by its label (id and version, 2.14.7): a copy can have lost that.
 * A folder of notes about Gryphon isn't a copy.
 */
function _isGryphons(dir, named) {
    let entries;
    try {
        entries = disk.readdirSync(dir, { withFileTypes: true });
    }
    catch {
        return false;
    }
    const files = entries.filter((e) => !e.isDirectory()).map((e) => e.name);
    for (const e of entries.filter((x) => x.isDirectory()).slice(0, 100))
        files.push(..._entries(path.join(dir, e.name)).map((n) => path.join(e.name, n)));
    if (named && files.some((n) => /^data\.json/i.test(n)))
        return true;
    const data = files.filter((n) => !_NO_DATA.test(n));
    if (data.some((n) => _CHATS.test(path.basename(n))))
        return true;
    return data.slice(0, MAX_ENTRIES).some((n) => _finds(path.join(dir, n), /data|\.json/i.test(path.basename(n)) ? _ANY_KEY : _BOTH_KEYS));
}
/** The folders that are Gryphon's: where Obsidian loaded the running plugin from, its usual place, Gryphon's own usual one, and copies of them. */
function ownFolders(vaultRoot, plugin) {
    const host = plugin;
    const out = new Set([path.join(vaultRoot, CONFIG_DIR, "plugins", "gryphon")]);
    const config = (host && host.app && host.app.vault && host.app.vault.configDir) || CONFIG_DIR;
    out.add(path.join(vaultRoot, config, "plugins", "gryphon"));
    const { id, dir } = (host && host.manifest) || {};
    if (typeof id === "string" && id)
        out.add(path.join(vaultRoot, config, "plugins", id));
    // `dir` is the folder as it is called on the disk, relative to the vault: unpacked by hand it can have any name.
    if (typeof dir === "string" && dir)
        out.add(path.resolve(vaultRoot, dir));
    for (const c of _copies(vaultRoot, _ids(host)))
        out.add(c);
    try {
        const own = host && typeof host.absolutePluginDir === "function" ? host.absolutePluginDir() : null;
        if (own)
            out.add(path.resolve(own));
    }
    catch { /* the names above */ }
    return [...out];
}
function ownFolder(ctx) {
    const vaultRoot = ctx && typeof ctx.vaultRoot === "string" && ctx.vaultRoot ? path.resolve(ctx.vaultRoot) : "";
    disk.useShareOf(vaultRoot);
    if (!vaultRoot)
        return { holds: () => false, above: () => false, otherSettings: () => false, otherFolder: () => false, leavesOut: () => false };
    const dirs = ownFolders(vaultRoot, ctx && ctx.plugin);
    const dirIds = _present(dirs.map(path_identity_1.fileId)), dirNames = [...new Set(dirs.flatMap(_names))];
    const fileIds = _present(dirs.flatMap((d) => _entries(d).map((n) => path.join(d, n))).map(path_identity_1.fileId));
    // The folders between the vault and Gryphon's.
    const between = [...new Set(dirs.flatMap((d) => {
            const up = [];
            for (let c = path.dirname(d), i = 0; i < 64 && c !== vaultRoot && path.dirname(c) !== c && _under(c, vaultRoot); c = path.dirname(c), i++)
                up.push(c);
            return up;
        }))];
    const betweenIds = _present(between.map(path_identity_1.fileId)), betweenNames = new Set(between.flatMap(_names)), rootNames = new Set(_names(vaultRoot));
    const others = [...new Set(dirs.map((d) => path.dirname(d)))].flatMap((d) => _entries(d).map((n) => path.join(d, n, "data.json"))).filter((f) => disk.existsSync(f));
    const otherIds = _present(others.map(path_identity_1.fileId)), otherNames = new Set(others.flatMap(_names));
    const otherDirIds = _present(others.map((f) => (0, path_identity_1.fileId)(path.dirname(f)))), otherDirNames = new Set(others.flatMap((f) => _names(path.dirname(f))));
    // `…/plugins/gryphon/` in this vault however deep, and in the settings folder of any other vault, with Gryphon's files in it.
    const ids = _ids(ctx && ctx.plugin), lower = ids.map((id) => id.normalize("NFC").toLowerCase()), known = new Map();
    const inVault = (n) => [...rootNames].some((r) => n !== r && _under(n, r));
    const isCopy = (p) => {
        const parts = path.normalize(p).split(path.sep), low = parts.map((x) => x.normalize("NFC").toLowerCase());
        let length = parts.join(path.sep).length;
        for (let i = parts.length - 1; i > 0; length -= parts[i].length + 1, i--) {
            if (length > MAX_FOLDER)
                continue; // no system opens it, and a path can name Gryphon's folder thousands of times
            if (!lower.includes(low[i]) || low[i - 1] !== "plugins" || !(inVault(_name(p)) || (i > 1 && low[i - 2].includes("obsidian"))))
                continue;
            const dir = parts.slice(0, i + 1).join(path.sep);
            if (!known.has(dir))
                known.set(dir, _isGryphons(dir, true));
            if (known.get(dir))
                return true;
        }
        return false;
    };
    /** A copy somewhere under a folder that is to be searched. A look at up to 2,000 folders; what lies beyond stays open. */
    const copyBelow = (top) => {
        const queue = [top];
        for (let i = 0; i < queue.length && i < MAX_ENTRIES; i++) {
            let entries;
            try {
                entries = disk.readdirSync(queue[i], { withFileTypes: true });
            }
            catch {
                continue;
            }
            for (const e of entries) {
                const full = path.join(queue[i], e.name);
                if (e.isDirectory()) {
                    if (isCopy(full))
                        return true;
                    if (e.name !== "node_modules" && e.name !== ".git")
                        queue.push(full);
                }
                else if (e.isFile() && _isSettingsCopy(full))
                    return true;
            }
        }
        return false;
    };
    // On another computer nothing is looked for (near-disk.ts). Its name can stand for this one, so there the names decide.
    const tails = [...new Set([...dirs.filter((d) => _under(d, vaultRoot)).map((d) => _name(path.sep + path.relative(vaultRoot, d))), ...lower.map((id) => `${path.sep}plugins${path.sep}${id}`)])];
    /** The folders between a vault and Gryphon's, as the end of such a path: `\\.obsidian`, `\\.obsidian\\plugins`. */
    const folders = [...new Set(tails.filter((t) => !t.startsWith(`${path.sep}plugins${path.sep}`)).flatMap((t) => { const parts = t.split(path.sep).slice(1); return parts.slice(0, -1).map((_, i) => path.sep + parts.slice(0, i + 1).join(path.sep)); }))];
    const holds = (p) => _variants(p).some((v) => {
        if (disk.isAway(v)) {
            const here = disk.perhapsHere(v);
            if (here !== null && holds(here))
                return true;
            const n = _name(v) + path.sep;
            return tails.some((t) => n.includes(t + path.sep)) || (/~\d/.test(n) && lower.some((id) => n.includes(path.sep + id + path.sep)));
        }
        if (dirIds.size && (0, path_identity_1.isWithinIds)(v, dirIds))
            return true;
        const id = (0, path_identity_1.fileId)(v);
        if (id && fileIds.has(id))
            return true;
        return _ways(v).some((w) => { const n = _name(w); return dirNames.some((d) => _under(n, d)) || isCopy(w); }) || _isSettingsCopy(v);
    });
    const is = (p, ids, names) => _variants(p).some((v) => {
        const id = (0, path_identity_1.fileId)(v);
        return (!!id && ids.has(id)) || _names(v).some((n) => names.has(n));
    });
    return {
        holds,
        above: (written) => [written, disk.perhapsHere(written)].filter((x) => x !== null).flatMap(_variants).some((p) => {
            if (disk.isAway(p)) {
                const n = _name(p);
                return folders.some((f) => n.endsWith(f));
            }
            const names = _names(p);
            if (names.some((n) => rootNames.has(n)))
                return false;
            if (names.some(inVault))
                return is(p, betweenIds, betweenNames) || copyBelow(p);
            // Another vault: its settings folder and the plugins in it. A search over all of that vault stays possible.
            return _ways(p).some((w) => ids.some((id) => isCopy(path.join(w, id)) || isCopy(path.join(w, "plugins", id))));
        }),
        otherSettings: (p) => is(p, otherIds, otherNames) && !holds(p),
        otherFolder: (p) => is(p, otherDirIds, otherDirNames) && !holds(p),
        leavesOut: (full, isDirectory) => {
            const id = (0, path_identity_1.fileId)(full);
            if (isDirectory)
                return (id ? dirIds.has(id) : dirNames.includes(_name(full))) || isCopy(full);
            return (id ? fileIds.has(id) || otherIds.has(id) : otherNames.has(_name(full))) || _isSettingsCopy(full);
        },
    };
}
