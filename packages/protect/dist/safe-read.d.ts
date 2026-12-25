type SafeRead = {
    raw: string;
    st: import("fs").Stats;
} | {
    raw: null;
    absent: boolean;
    error?: NodeJS.ErrnoException;
};
/**
 * `follow`: a store the user keeps as a symlink (dotfile managers do) is
 * read through the link — the target must still be a regular file. Gryphon's
 * OWN record is never read through a link (follow = false), and since the
 * record is always on disk, a link can't be used to pick a read error.
 */
declare function readRegularFile(file: string, opts?: {
    follow?: boolean;
}): SafeRead;
/** `raw` is null exactly when there is a `why`; `error` comes with "error". */
type OwnRead = {
    raw: string | null;
    why?: "missing" | "link" | "error";
    error?: Error;
};
/**
 * Read a file of Gryphon's own in the vault's folder, only if it lies there itself. A vault from somebody else can
 * bring a link in its place, to the same file of another vault of the user's (2.14.4). Judged by the file that was
 * opened: with O_NOFOLLOW the system refuses a link; Windows has no such flag, so there the opened file has to be
 * the plain file that lies at the path. The look before keeps a link to a server from being followed at all.
 */
declare function readOwnFile(file: string, nofollow?: number): OwnRead;
/**
 * Clear what sits at `p` when it isn't a regular file, without ever deleting
 * recursively (a planted directory or Windows junction is removed as one
 * entry, or moved aside).
 */
declare function clearNonFile(p: string): void;
export { readRegularFile, readOwnFile, clearNonFile };
