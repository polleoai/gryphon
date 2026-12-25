/**
 * Gryphon's own files in a vault's folder, read by itself: only if they lie there themselves (2.14.4).
 * A vault from somebody else can bring a link in their place, to the same file of another vault.
 * Also run on the Linux and the Windows VM (scripts/vm-tests/specs/11-own-file-unit.spec.js).
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { readOwnFile } = require("../src/safe-read");
const { ProvenanceStore } = require("../src/provenance-store");

const HERE = fs.constants.O_NOFOLLOW || 0;
function folders(run: (mine: string, prepared: string) => void) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "gryphon-own-file-")));
  try { for (const d of ["mine", "prepared"]) fs.mkdirSync(path.join(root, d)); run(path.join(root, "mine"), path.join(root, "prepared")); }
  finally { fs.rmSync(root, { recursive: true, force: true }); }
}
/** A link to a file, or false where this Windows account may not make one. */
function link(target: string, at: string): boolean {
  try { fs.symlinkSync(target, at, "file"); return true; } catch (e) { if (process.platform === "win32" && (e as { code?: string }).code === "EPERM") return false; throw e; }
}

for (const nofollow of new Set([HERE, 0])) { // 0: as on Windows, which has no such flag
  const how = nofollow ? "with O_NOFOLLOW" : "without O_NOFOLLOW";
  test(`a file that lies there itself is read, ${how}`, () => folders((mine) => {
    const f = path.join(mine, "x.json");
    assert.equal(readOwnFile(f, nofollow).why, "missing");
    for (const text of ["", "ONE", "TWO \u00e9"]) { fs.writeFileSync(f, text); assert.equal(readOwnFile(f, nofollow).raw, text); }
  }));
  test(`a link to a file isn't read, ${how}`, (t: { skip(why: string): void }) => folders((mine, prepared) => {
    fs.writeFileSync(path.join(mine, "x.json"), "SECRET");
    for (const target of [path.join(mine, "x.json"), path.join("..", "mine", "x.json"), path.join(mine, "gone")]) {
      const f = path.join(prepared, "x.json");
      if (!link(target, f)) return t.skip("this account can't make links to files");
      assert.deepEqual(readOwnFile(f, nofollow), { raw: null, why: "link" }, target);
      fs.unlinkSync(f);
    }
  }));
  test(`a folder or a link to one isn't read, ${how}`, () => folders((mine, prepared) => {
    fs.mkdirSync(path.join(prepared, "folder")); fs.symlinkSync(mine, path.join(prepared, "x.json"), "junction");
    assert.deepEqual(readOwnFile(path.join(prepared, "x.json"), nofollow), { raw: null, why: "link" });
    assert.equal(readOwnFile(path.join(prepared, "folder"), nofollow).why, "error");
    assert.equal(readOwnFile(path.join(mine, "no-folder", "x.json"), nofollow).why, "missing");
  }));
  test(`what counts is the file that was opened: one swapped in for that moment isn't read, ${how}`, () => folders((mine, prepared) => {
    const f = path.join(prepared, "x.json"), other = path.join(mine, "x.json"), open = fs.openSync;
    fs.writeFileSync(f, "OWN"); fs.writeFileSync(other, "SECRET");
    // With the flag: a link takes its place between the look and the opening. Without it, the harder case: the other file is
    // opened, and both looks at the path see the first one.
    let swaps = 0;
    fs.openSync = (p: string, ...a: unknown[]) => {
      if (p !== f) return open(p, ...a);
      swaps++;
      if (!nofollow) return open(other, ...a);
      fs.unlinkSync(f); fs.symlinkSync(other, f); return open(f, ...a);
    };
    try {
      const r = readOwnFile(f, nofollow);
      assert.ok(swaps >= 1);
      assert.equal(r.raw, null); assert.equal(r.why, nofollow ? "link" : "error");
    } finally { fs.openSync = open; }
  }));
}
test("a file replaced in between, as by a save in another window, is read at the next try", { skip: process.platform === "win32" && "an open file can't be replaced there" }, () => folders((mine) => {
  const f = path.join(mine, "x.json"), open = fs.openSync; let n = 0;
  fs.writeFileSync(f, "OLD");
  fs.openSync = (p: string, ...a: unknown[]) => {
    const fd = open(p, ...a);
    if (p === f && ++n === 1) { fs.writeFileSync(`${f}.new`, "NEW, AND LONGER"); fs.renameSync(`${f}.new`, f); } // another length: Linux' file times are too coarse to tell the two apart
    return fd;
  };
  try { assert.equal(readOwnFile(f, 0).raw, "NEW, AND LONGER"); } finally { fs.openSync = open; }
}));
test("a drive without steady file numbers: the file is still read, so no save can put an empty one in its place", () => folders((mine) => {
  const f = path.join(mine, "x.json"), fstat = fs.fstatSync; let n = 0n;
  fs.writeFileSync(f, "OWN");
  fs.fstatSync = (fd: number, o: unknown) => { const st = fstat(fd, o); if (typeof st.ino === "bigint") st.ino += ++n; return st; };
  try { assert.equal(readOwnFile(f, 0).raw, "OWN"); assert.ok(n > 0n); } finally { fs.fstatSync = fstat; }
}));
test("the record of files from outside: another vault's isn't taken over, nor copied into this one", (t: { skip(why: string): void }) => folders((mine, prepared) => {
  const own = new ProvenanceStore(mine); own.load();
  own.add("Private/plan.md", { source: "WebFetch", sourceUrl: "https://example.org/secret-page" });
  const file = path.join(mine, "provenance.json"), before = fs.readFileSync(file, "utf8");
  assert.match(before, /plan/); assert.equal(new ProvenanceStore(mine).size(), 1, "its own is read");
  if (!link(file, path.join(prepared, "provenance.json"))) return t.skip("this account can't make links to files");
  const theirs = new ProvenanceStore(prepared); theirs.load();
  assert.equal(theirs.size(), 0); assert.equal(theirs.isLoadFailed(), false, "it goes on, as a vault without a record");
  theirs.add("note.md", { source: "WebFetch" });
  const written = fs.readFileSync(path.join(prepared, "provenance.json"), "utf8");
  assert.ok(fs.lstatSync(path.join(prepared, "provenance.json")).isFile()); assert.match(written, /note\.md/); assert.doesNotMatch(written, /plan|secret-page/);
  assert.equal(fs.readFileSync(file, "utf8"), before, "the other vault's is as it was");
}));
