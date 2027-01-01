declare const MAX_AS_WRITTEN = 4096;
/** The path itself, or the short form of a long one; null when even that is too long for any system. */
declare function openablePath(p: string): string | null;
/** Without the characters of `chars` at its end. A pattern (`/x+$/`) takes the square of the length for this. */
declare function withoutTail(s: string, chars: string): string;
/**
 * Windows drops dots and spaces at the end of every part of a path, and `name:stream` opens a side of the file `name`.
 * Node looks for such a name as it is written and finds nothing; other programs get the file.
 */
declare function plainWindowsName(p: string): string;
export { openablePath, plainWindowsName, withoutTail, MAX_AS_WRITTEN };
