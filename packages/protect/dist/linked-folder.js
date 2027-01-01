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
exports.NAME = void 0;
exports.outside = outside;
exports.outsideOf = outsideOf;
exports.waiting = waiting;
exports.loadedWithoutYes = loadedWithoutYes;
exports.allow = allow;
/**
 * Gryphon's folder in the vault can be a link that leads out of it. Developers do that on purpose; a vault from somebody
 * else can do it to reach the chats in another vault of the user: they would be shown, sent to the model and overwritten
 * from there. Which of the two it is only the user knows, so it takes one yes per vault and real folder. The same goes
 * for a single file in it, and for what was loaded through such a link after the link itself is gone.
 *
 * The yes is kept with the approved MCP servers: outside every vault, closed to the assistant, checked for changes from
 * outside Gryphon, and with a Revoke button in the settings.
 */
const crypto = __importStar(require("crypto"));
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
const mcpApprovals = __importStar(require("./mcp-approvals"));
const near_disk_1 = require("./near-disk");
const path_follow_1 = require("./path-follow");
const NAME = "Gryphon's folder, a link out of this vault";
exports.NAME = NAME;
/** Not made the way a server's is (from JSON, which has no NUL), so approving a server can never stand for this. */
const _hash = (real) => crypto.createHash("sha256").update(`gryphon-linked-folder\0${real}`).digest("hex");
/** One yes each: the folder and its settings can be links to different places. */
const _slots = [NAME, ...Array.from({ length: 7 }, (_, i) => `${NAME} (${i + 2})`)];
/** For this session, when the yes couldn't be saved. */
const _session = new Set();
const _key = (vaultRoot, real) => `${mcpApprovals.vaultKey(vaultRoot)}\u0000${real}`;
/** Where a folder or file really is; also where a link leads whose end isn't there yet: a write would make it there. */
function _real(p) {
    try {
        return fs.realpathSync(p);
    }
    catch { /* not there, or a link to nowhere */ }
    try {
        if (!fs.lstatSync(p).isSymbolicLink())
            return null;
        const dir = fs.realpathSync(path.dirname(p));
        return (0, path_follow_1.followed)(path.join(dir, path.basename(p))) ?? path.resolve(dir, fs.readlinkSync(p)); // through /proc: by what the link says
    }
    catch {
        return null;
    }
}
const _within = (dir, p) => { const rel = path.relative(dir, p); return rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel); };
/** Where `place` really is, if that isn't in the vault; null when it is, or when there is no such thing. */
function outside(vaultRoot, place) {
    (0, near_disk_1.useShareOf)(vaultRoot);
    const root = _real(vaultRoot), real = _real(place);
    return root && real && !_within(root, real) ? real : null;
}
/** The places outside the vault that these folders and files lead to; a file isn't named beside the folder it lies in. */
function outsideOf(vaultRoot, places) {
    const out = [];
    for (const p of places) {
        const real = outside(vaultRoot, p);
        if (real && !out.some((o) => _within(o, real)))
            out.push(real);
    }
    return out;
}
function allowed(vaultRoot, real) {
    if (_session.has(_key(vaultRoot, real)))
        return true;
    try {
        const kept = mcpApprovals.reader(), vault = mcpApprovals.vaultKey(vaultRoot);
        return _slots.some((name) => kept.lookup(vault, name) === _hash(real));
    }
    catch {
        return false; /* unreadable: no yes */
    }
}
/** The first place outside the vault the user hasn't said yes to yet, or null. */
function waiting(vaultRoot, places) {
    return outsideOf(vaultRoot, typeof places === "string" ? [places] : places).find((real) => !allowed(vaultRoot, real)) ?? null;
}
/** Of the places something was loaded from: the first without a yes. After the link is gone nobody can say yes to it. */
function loadedWithoutYes(vaultRoot, from) {
    return (from || []).find((real) => !allowed(vaultRoot, real)) ?? null;
}
function allow(vaultRoot, real) {
    try {
        const kept = mcpApprovals.reader(), vault = mcpApprovals.vaultKey(vaultRoot);
        mcpApprovals.approve(vault, _slots.find((name) => !kept.lookup(vault, name)) || NAME, _hash(real));
    }
    catch (e) {
        _session.add(_key(vaultRoot, real));
        console.warn("[gryphon] couldn't save the answer about the linked folder; it holds until Obsidian closes:", e.message);
    }
}
