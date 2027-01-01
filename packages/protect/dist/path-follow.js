"use strict";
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
exports.UNCLEAR = exports.newSeen = exports.joinedPath = void 0;
exports.fileAddress = fileAddress;
exports.readableAddress = readableAddress;
exports.namesAway = namesAway;
exports.followed = followed;
exports.placesOf = placesOf;
exports.pathsInAddress = pathsInAddress;
/**
 * Every place a path may lead to. On paper `link/../x` is `x`; on the disk it is the neighbour of what `link` points to.
 * Some programs go by the paper, some by the disk, so both are checked. The way over the disk is followed here part by
 * part, without asking the system for the whole path: so its length doesn't matter, and `/proc` is seen on the way.
 */
const path = __importStar(require("path"));
const url_1 = require("url");
const disk = __importStar(require("./near-disk"));
const path_length_1 = require("./path-length");
/** Stands for a path whose end can't be known here: it leads through another process's folder, or in circles. */
const UNCLEAR = "/proc/self/cwd";
exports.UNCLEAR = UNCLEAR;
const MAX_LINKS = 1000;
const MAX_STEPS = 3_000_000;
const MAX_MS = 2000; // for all paths of one check together
const MAX_LENGTH = 2_000_000; // taking a longer one apart takes seconds by itself
const newSeen = () => ({ links: new Map(), steps: 0, until: Date.now() + MAX_MS, linked: false });
exports.newSeen = newSeen;
function _linkAt(p, seen) {
    if (p.length > path_length_1.MAX_AS_WRITTEN)
        return null;
    let to = seen.links.get(p);
    if (to === undefined) {
        try {
            to = disk.lstatSync(p).isSymbolicLink() ? disk.readlinkSync(p) : null;
        }
        catch {
            to = null;
        }
        seen.links.set(p, to);
    }
    return to;
}
const _parts = (p) => p.split(path.sep === "\\" ? /[\\/]/ : "/");
/** `dir` and `name` as one path. On Windows a root can end in either slash: `/` and `\\` together would name another computer. */
const _joined = (dir, name) => (/[\\/]$/.test(dir) && (path.sep === "\\" || dir.endsWith("/")) ? dir + name : dir + path.sep + name);
exports.joinedPath = _joined;
const _hasUp = (p) => /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(p);
/** The absolute path `p` with its links and its `..` followed in turn, or null when that can't be known here. */
function followed(p, seen = newSeen()) {
    seen.linked = false;
    if (p.length > MAX_LENGTH || Date.now() > seen.until)
        return null;
    let root = path.parse(p).root, links = 0;
    let at = [], ways = [root]; // the names so far, and the path up to each; past the longest a system takes it stays as it is
    const todo = _parts(p.slice(root.length)).reverse();
    while (todo.length) {
        if (++seen.steps > MAX_STEPS || (seen.steps % 1000 === 0 && Date.now() > seen.until))
            return null;
        const part = todo.pop();
        if (part === "" || part === ".")
            continue;
        if (part === "..") {
            if (at.length) {
                at.pop();
                ways.pop();
            }
            continue;
        }
        const up = ways[ways.length - 1], way = up.length > path_length_1.MAX_AS_WRITTEN ? up : _joined(up, part);
        if (root === "/" && at.length === 2 && at[0] === "proc" && /^(?:cwd|root|fd|task)$/.test(part))
            return null;
        const to = _linkAt(way, seen);
        if (to === null) {
            at.push(part);
            ways.push(way);
            continue;
        }
        if (++links > MAX_LINKS)
            return null;
        seen.linked = true;
        if (path.isAbsolute(to)) {
            const top = path.parse(to).root;
            if (top.length > 1 || root === "/")
                root = top; // Windows: `\\x` starts at the drive it stands on
            at = [];
            ways = [root];
            todo.push(..._parts(to.slice(top.length)).reverse());
        }
        else
            todo.push(..._parts(to).reverse());
    }
    return at.length ? _joined(root, at.join(path.sep)) : root;
}
/**
 * For the absolute path `p`: the path as it is written (a long one in its short form) and the way over the disk, where
 * the system can't tell it: with `..`, and through a link to something that isn't there yet (a write makes it there). Of a path too long for any system the beginning: some programs stop at a sign in the middle of it.
 */
function placesOf(p, seen = newSeen()) {
    if (p.length > MAX_LENGTH)
        return [p.slice(0, path_length_1.MAX_AS_WRITTEN), UNCLEAR];
    const short = (0, path_length_1.openablePath)(p), way = followed(p, seen);
    const out = [short ?? path.resolve(p).slice(0, path_length_1.MAX_AS_WRITTEN)];
    if (way === null)
        out.push(UNCLEAR);
    else if (_hasUp(p) || (seen.linked && !disk.existsSync(p)))
        out.push(short === null ? way.slice(0, path_length_1.MAX_AS_WRITTEN) : way);
    // Over the network name of a computer that may be this one: the same place on this drive, with its links and its `..`.
    const here = disk.perhapsHere(p);
    if (here !== null)
        out.push(...placesOf(here, seen));
    return [...new Set(out)];
}
/**
 * The `file:` address in a text, or null. As a program reads it that knows addresses: signs that aren't seen before and
 * behind it don't count, and tabs and line breaks inside it are dropped (`fi<tab>le:` is `file:`).
 */
function fileAddress(text) {
    let from = 0, to = text.length;
    while (from < to && text.charCodeAt(from) <= 32)
        from++;
    if (!/^f$/i.test(text.charAt(from)))
        return null;
    while (to > from && text.charCodeAt(to - 1) <= 32)
        to--;
    const plain = text.slice(from, to).replace(/[\t\r\n]+/g, "");
    return /^file:/i.test(plain) ? plain : null;
}
/**
 * The path in a `file:` address as it is written: reading it as an address takes the `..` out. Some programs end it at a
 * `#` or `?`, some only take `file://` away and keep the rest, so it's both.
 */
function pathsInAddress(address) {
    const whole = address.replace(/^file:(?:[\\/]{2}[^\\/]*(?=[\\/]))?/i, "");
    const all = address.replace(/^file:[\\/]{0,2}/i, ""); // `file://~/x`, `file://notes/x`: what stands where the computer's name belongs
    return [...new Set([whole, whole.replace(/[?#].*$/s, ""), all, all.replace(/[?#].*$/s, "")])].flatMap((p) => {
        try {
            return [...new Set([decodeURIComponent(p), p])];
        }
        catch {
            return [p];
        }
    }).map((p) => (process.platform === "win32" ? p.replace(/^[\\/](?=[A-Za-z]:)/, "") : p.replace(/\\/g, "/")));
}
/** Whether an argument names another computer or a device by its text, as a path or as an address. */
function namesAway(value) {
    const written = [value, value.trim()], address = fileAddress(value);
    if (address !== null) {
        written.push(...pathsInAddress(address));
        try {
            written.push((0, url_1.fileURLToPath)(address));
        }
        catch { /* as written */ }
    }
    return written.some((v) => path.isAbsolute(v) && disk.isAway(v));
}
/** Whether a `file:` address names a file on this computer for certain. */
function readableAddress(address) { try {
    return !!(0, url_1.fileURLToPath)(address);
}
catch {
    return false;
} }
