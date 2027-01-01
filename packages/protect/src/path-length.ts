/**
 * Very long paths. The checks look at a path in several ways, and some of those take time that grows with the square of
 * its length: a path of a million characters could hold Obsidian up. No system opens a path of more than 4,096
 * characters as it is written (Windows: 32,767), so of a long one only the short form counts: `a/../`, `./` and
 * repeated slashes taken out, which is what a program does that opens it all the same.
 */
import * as path from "path";

const MAX_AS_WRITTEN = 4096;
const MAX_ANYWHERE = 32767;
const MAX_UPS = 2048; // more steps up than any folder is deep

/** The path itself, or the short form of a long one; null when even that is too long for any system. */
function openablePath(p: string): string | null {
  if (p.length <= MAX_AS_WRITTEN) return p;
  const root = path.parse(p).root;
  const kept: string[] = [];
  let ups = 0;
  for (const part of p.slice(root.length).split(path.sep === "\\" ? /[\\/]/ : "/")) {
    if (part === "" || part === ".") continue;
    if (part !== "..") kept.push(part);
    else if (kept.length) kept.pop();
    else if (!root && ups < MAX_UPS) ups++;
  }
  const short = (root ? path.parse(p.slice(0, root.length)).root : "") + [...Array.from({ length: ups }, () => ".."), ...kept].join(path.sep);
  return short.length > MAX_ANYWHERE ? null : short || ".";
}

/** Without the characters of `chars` at its end. A pattern (`/x+$/`) takes the square of the length for this. */
function withoutTail(s: string, chars: string): string {
  let end = s.length;
  while (end > 0 && chars.includes(s[end - 1])) end--;
  return end === s.length ? s : s.slice(0, end);
}

/**
 * Windows drops dots and spaces at the end of every part of a path, and `name:stream` opens a side of the file `name`.
 * Node looks for such a name as it is written and finds nothing; other programs get the file.
 */
function plainWindowsName(p: string): string {
  return p.split(/([\\/]+)/).map((part, i) => {
    if (i % 2 || /^\.{1,2}$/.test(part) || /^[A-Za-z]:$/.test(part)) return part;
    return withoutTail(part.split(":", 1)[0], ". ") || part;
  }).join("");
}

export { openablePath, plainWindowsName, withoutTail, MAX_AS_WRITTEN };
