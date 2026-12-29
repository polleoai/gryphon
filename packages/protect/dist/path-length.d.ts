declare const MAX_AS_WRITTEN = 4096;
/** The path itself, or the short form of a long one; null when even that is too long for any system. */
declare function openablePath(p: string): string | null;
/** Without the characters of `chars` at its end. A pattern (`/x+$/`) takes the square of the length for this. */
declare function withoutTail(s: string, chars: string): string;
export { openablePath, withoutTail, MAX_AS_WRITTEN };
