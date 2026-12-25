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
exports.checkScriptsWereHere = checkScriptsWereHere;
exports.trustedCheckScripts = trustedCheckScripts;
exports.checkScriptsState = checkScriptsState;
exports.checkScriptsProblem = checkScriptsProblem;
/**
 * Gryphon's check scripts, run only when they are Gryphon's.
 *
 * They lie in the plugin's folder, which is part of the vault, and an install from
 * Obsidian's directory has none: a vault somebody else prepared can bring files of
 * those names. Running them would start that person's program on the first message
 * and let it answer for Gryphon's check. So each file is read once, compared with the
 * list built into this version, and what runs is a copy of the bytes that were
 * compared, in Gryphon's settings folder outside the vault.
 *
 * Not covered: somebody who can replace main.js itself. That is Obsidian's own
 * question about trusting a vault's plugins.
 */
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
const crypto = __importStar(require("crypto"));
const mcp_approvals_1 = require("./mcp-approvals");
const check_script_hashes_1 = require("./generated/check-script-hashes");
const _sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
/** One folder per version's set of scripts, so two versions side by side don't fight over it. */
const _SET = _sha(Buffer.from(JSON.stringify(check_script_hashes_1.hashes))).slice(0, 16);
const _MAX = 1024 * 1024;
function _bytes(file) {
    let fd;
    try {
        fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0));
    }
    catch {
        return null;
    }
    try {
        const st = fs.fstatSync(fd);
        if (!st.isFile())
            return null;
        if (st.size > _MAX)
            return "too big";
        const b = Buffer.alloc(st.size);
        return fs.readSync(fd, b, 0, st.size, 0) === st.size ? b : "too big";
    }
    catch {
        return null;
    }
    finally {
        try {
            fs.closeSync(fd);
        }
        catch { /* already closed */ }
    }
}
function _read(pluginDir) {
    const missing = [], changed = [], bytes = new Map();
    for (const [name, want] of Object.entries(check_script_hashes_1.hashes)) {
        const p = path.join(pluginDir, "hooks", name);
        // A regular file of a sensible size: a pipe or an endless file would hold up the window.
        const b = _bytes(p);
        if (b === null) {
            missing.push(p);
            continue;
        }
        if (b !== "too big" && _sha(b) === want)
            bytes.set(name, b);
        else
            changed.push(p);
    }
    return { ok: !missing.length && !changed.length, missing, changed, bytes };
}
/** Whether the folder holds this version's scripts. Runs and writes nothing. */
function checkScriptsState(pluginDir) {
    const { ok, missing, changed } = _read(pluginDir);
    return { ok, missing, changed };
}
/** What to tell the user when it doesn't. */
function checkScriptsProblem(pluginDir, s = checkScriptsState(pluginDir)) {
    if (s.changed.length) {
        return `the check files in ${path.join(pluginDir, "hooks")} aren't this version's. Delete that folder if you don't know where it comes from; ` +
            "if you built Gryphon yourself, build it again";
    }
    return s.missing.length ? "this install of Gryphon is missing it" : null;
}
function _same(file, want) {
    try {
        return fs.lstatSync(file).isFile() && _sha(fs.readFileSync(file)) === want;
    }
    catch {
        return false;
    }
}
/**
 * A folder whose hooks/ holds exactly this version's scripts, for the assistant to
 * run them from. Checked and put right before every start. Never throws.
 */
function trustedCheckScripts(pluginDir) {
    const { bytes, ...state } = _read(pluginDir);
    if (!state.ok)
        return { ...state, ok: false, reason: state.changed.length ? "hook scripts aren't Gryphon's own" : "hook scripts missing on disk" };
    const dir = path.join((0, mcp_approvals_1.approvalsDir)(), "hooks", `check-${_SET}`);
    const failed = (why) => ({ ok: false, missing: [], changed: [], reason: `hook scripts: couldn't write ${why}` });
    try {
        for (const sub of ["", "hooks", path.join("hooks", "common")]) {
            const d = path.join(dir, sub);
            fs.mkdirSync(d, { recursive: true, mode: 0o700 });
            if (!fs.lstatSync(d).isDirectory())
                return failed(`${d}: it isn't a folder`);
            if (process.platform !== "win32")
                fs.chmodSync(d, 0o700);
        }
        // Nothing else may lie there: Node.js reads a package.json beside a script, for one.
        const own = new Set(["hooks", ...Object.keys(check_script_hashes_1.hashes).map((n) => `hooks/${n}`), "hooks/common"]);
        for (const n of fs.readdirSync(dir, { recursive: true })) {
            if (!own.has(n.replace(/\\/g, "/")) && !/\.tmp$/.test(n))
                fs.rmSync(path.join(dir, n), { recursive: true, force: true });
        }
        for (const [name, b] of bytes) {
            const target = path.join(dir, "hooks", name);
            if (_same(target, check_script_hashes_1.hashes[name]))
                continue;
            const tmp = `${target}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
            fs.writeFileSync(tmp, b, { mode: 0o600, flag: "wx" });
            try {
                fs.renameSync(tmp, target);
            }
            catch (e) {
                try {
                    fs.unlinkSync(tmp);
                }
                catch { /* gone */ }
                throw e;
            }
            if (!_same(target, check_script_hashes_1.hashes[name]))
                return failed(`${target}: it didn't verify`);
        }
    }
    catch (e) {
        return failed(`${dir}: ${e.message}`);
    }
    try {
        fs.writeFileSync(_hadFile(pluginDir), "", { mode: 0o600 });
    }
    catch { /* the note only decides which message comes later */ }
    return { ok: true, dir };
}
/** A note outside the vault, per plugin folder: this install has had its check scripts. */
function _hadFile(pluginDir) {
    let real = pluginDir;
    try {
        real = fs.realpathSync(pluginDir);
    }
    catch { /* as given */ }
    return path.join((0, mcp_approvals_1.approvalsDir)(), "hooks", `had-${_sha(Buffer.from(real)).slice(0, 16)}`);
}
/** Whether this install has had its check scripts: if they are gone now, that is a fault and not a kind of install. */
function checkScriptsWereHere(pluginDir) { return fs.existsSync(_hadFile(pluginDir)); }
