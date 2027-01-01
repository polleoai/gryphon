/**
 * The disk, asked only about places on this computer. On Windows a path can name another computer (`\\name\share\x`,
 * `//name/share/x`, `\\?\UNC\…`) or a device (`\\.\…`), and only asking whether such a file exists contacts that computer
 * with the user's sign-in. The checks run before the user is asked anything, so here such a path counts as "not there",
 * and the call that names it is asked about by its text (attack-detector.ts). A vault or a home folder that lies on a
 * network drive is in use anyway: its own share counts as near. On Linux and macOS nothing of this applies. (2.14.8)
 */
import * as fs from "fs";
/** `place` is the user's own (the vault, the profile), never a path from a tool call: its share is in use, and the one its link leads to. */
declare function useShareOf(place: unknown): void;
/** The path to ask the disk about, or null when that would leave this computer or touch a device. */
declare function near(p: string): string | null;
/** `\\name\C$\x` with a name that isn't known here: the place it means if that computer is this one, `C:\x`. The checks look there as well. */
declare function perhapsHere(p: string): string | null;
/** Whether an absolute path names another computer or a device. */
declare const isAway: (p: string) => boolean;
/** For the start of a check: what was seen in the one before doesn't count. */
declare function forgetFolders(): void;
/** Whether an absolute path names another computer or a device, or leads there over a link. */
declare const leadsAway: (p: string) => boolean;
declare const lstatSync: fs.StatSyncFn, statSync: fs.StatSyncFn, realpathSync: typeof fs.realpathSync, readlinkSync: typeof fs.readlinkSync;
declare const readdirSync: typeof fs.readdirSync, openSync: typeof fs.openSync, existsSync: typeof fs.existsSync;
export { near, isAway, leadsAway, perhapsHere, forgetFolders, useShareOf, lstatSync, statSync, realpathSync, readlinkSync, readdirSync, openSync, existsSync };
