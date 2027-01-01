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
exports.MAX_AS_WRITTEN = void 0;
exports.openablePath = openablePath;
exports.plainWindowsName = plainWindowsName;
exports.withoutTail = withoutTail;
/**
 * Very long paths. The checks look at a path in several ways, and some of those take time that grows with the square of
 * its length: a path of a million characters could hold Obsidian up. No system opens a path of more than 4,096
 * characters as it is written (Windows: 32,767), so of a long one only the short form counts: `a/../`, `./` and
 * repeated slashes taken out, which is what a program does that opens it all the same.
 */
const path = __importStar(require("path"));
const MAX_AS_WRITTEN = 4096;
exports.MAX_AS_WRITTEN = MAX_AS_WRITTEN;
const MAX_ANYWHERE = 32767;
const MAX_UPS = 2048; // more steps up than any folder is deep
/** The path itself, or the short form of a long one; null when even that is too long for any system. */
function openablePath(p) {
    if (p.length <= MAX_AS_WRITTEN)
        return p;
    const root = path.parse(p).root;
    const kept = [];
    let ups = 0;
    for (const part of p.slice(root.length).split(path.sep === "\\" ? /[\\/]/ : "/")) {
        if (part === "" || part === ".")
            continue;
        if (part !== "..")
            kept.push(part);
        else if (kept.length)
            kept.pop();
        else if (!root && ups < MAX_UPS)
            ups++;
    }
    const short = (root ? path.parse(p.slice(0, root.length)).root : "") + [...Array.from({ length: ups }, () => ".."), ...kept].join(path.sep);
    return short.length > MAX_ANYWHERE ? null : short || ".";
}
/** Without the characters of `chars` at its end. A pattern (`/x+$/`) takes the square of the length for this. */
function withoutTail(s, chars) {
    let end = s.length;
    while (end > 0 && chars.includes(s[end - 1]))
        end--;
    return end === s.length ? s : s.slice(0, end);
}
/**
 * Windows drops dots and spaces at the end of every part of a path, and `name:stream` opens a side of the file `name`.
 * Node looks for such a name as it is written and finds nothing; other programs get the file.
 */
function plainWindowsName(p) {
    return p.split(/([\\/]+)/).map((part, i) => {
        if (i % 2 || /^\.{1,2}$/.test(part) || /^[A-Za-z]:$/.test(part))
            return part;
        return withoutTail(part.split(":", 1)[0], ". ") || part;
    }).join("");
}
