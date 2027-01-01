/** Stands for a path whose end can't be known here: it leads through another process's folder, or in circles. */
declare const UNCLEAR = "/proc/self/cwd";
/** What one check has seen of the disk: folder → where its link points, or null. */
interface Seen {
    links: Map<string, string | null>;
    steps: number;
    until: number;
    linked: boolean;
}
declare const newSeen: () => Seen;
/** `dir` and `name` as one path. On Windows a root can end in either slash: `/` and `\\` together would name another computer. */
declare const _joined: (dir: string, name: string) => string;
/** The absolute path `p` with its links and its `..` followed in turn, or null when that can't be known here. */
declare function followed(p: string, seen?: Seen): string | null;
/**
 * For the absolute path `p`: the path as it is written (a long one in its short form) and the way over the disk, where
 * the system can't tell it: with `..`, and through a link to something that isn't there yet (a write makes it there). Of a path too long for any system the beginning: some programs stop at a sign in the middle of it.
 */
declare function placesOf(p: string, seen?: Seen): string[];
/**
 * The `file:` address in a text, or null. As a program reads it that knows addresses: signs that aren't seen before and
 * behind it don't count, and tabs and line breaks inside it are dropped (`fi<tab>le:` is `file:`).
 */
declare function fileAddress(text: string): string | null;
/**
 * The path in a `file:` address as it is written: reading it as an address takes the `..` out. Some programs end it at a
 * `#` or `?`, some only take `file://` away and keep the rest, so it's both.
 */
declare function pathsInAddress(address: string): string[];
/** Whether an argument names another computer or a device by its text, as a path or as an address. */
declare function namesAway(value: string): boolean;
/** Whether a `file:` address names a file on this computer for certain. */
declare function readableAddress(address: string): boolean;
export { fileAddress, readableAddress, namesAway, _joined as joinedPath, followed, placesOf, pathsInAddress, newSeen, UNCLEAR };
export type { Seen };
