/**
 * Where a path leads when its links and its `..` are followed one by one, as the file system and many programs do. On
 * paper `link/../x` is `x`; on the disk it is the neighbour of what `link` points to. (2.14.5)
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { classify } = require("../src/attack-detector");

const LINKS = process.platform === "win32" ? "junction" : "dir";
const POSIX = process.platform === "win32" && "these paths only exist on Linux and macOS";
const KEYS = JSON.stringify({ anthropicApiKey: "sk-made-up", braveSearchApiKey: "" });
type World = { root: string; home: string; v: string; store: string; put: (rel: string, text?: string) => string; link: (to: string, rel: string) => void; ask: (tool: string, input: object) => any };
function world(f: (w: World) => void) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "gryphon-follow-"))), home = path.join(root, "home"), v = path.join(root, "vault");
  const names = ["HOME", "USERPROFILE", "XDG_CONFIG_HOME", "APPDATA"], before = names.map((n) => process.env[n]);
  for (const n of names) process.env[n] = n === "HOME" || n === "USERPROFILE" ? home : path.join(home, "config");
  const put = (rel: string, text = "x") => { const p = path.join(v, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); return p; };
  const store = path.join(home, "config", "gryphon");
  for (const d of [store, path.join(home, "config", "other")]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(store, "mcp-approvals.json"), "{}");
  put(".obsidian/plugins/gryphon/data.json", KEYS); put(".obsidian/plugins/other/main.js"); put("notes/a.md"); put("a/b.md");
  const link = (to: string, rel: string) => fs.symlinkSync(to, path.join(v, rel), LINKS);
  link(path.join(v, ".obsidian", "plugins", "other"), "link"); link(path.join(home, "config", "other"), "cl");
  const security = { protectedMode: true, protectedPathsEnabled: true, protectedCommandsEnabled: true };
  try { f({ root, home, v, store, put, link, ask: (tool, input) => classify(tool, input, { vaultRoot: v, security }) }); }
  finally {
    names.forEach((n, i) => { if (before[i] === undefined) delete process.env[n]; else process.env[n] = before[i]; });
    fs.rmSync(root, { recursive: true, force: true });
  }
}
const refused = (v: any) => v?.fixedInvariant === true;
const LONG = "a/../".repeat(1000);

test("Gryphon's settings behind a link and `..`: refused in every form, short, long, relative, absolute, as an address", () => world(({ v, ask }) => {
  const D = "gryphon/data.json";
  for (const p of [`link/../${D}`, `${v}/link/../${D}`, `${LONG}link/../${D}`, `link/../gryphon/${LONG}data.json`, `${v}/${LONG}link/../${D}`, `link/./..//${D}`, `notes/../link/../${D}`, `file://${v}/link/../${D}`, `file://${v}/link/%2e%2e/${D}`]) {
    for (const [tool, input] of [["Read", { file_path: p }], ["mcp__x__read", { path: p }], ["mcp__x__open", { note: p }]] as const) assert.ok(refused(ask(tool, input)), `${tool} ${p.slice(0, 40)}…${p.slice(-30)}`);
  }
  // Through a folder the call names itself.
  assert.ok(refused(ask("mcp__x__read", { dir: "link", path: `../${D}` }))); assert.ok(refused(ask("mcp__x__read", { cwd: `${v}/link/..`, path: D })));
}));
test("the list of approved servers behind a link and `..`: no tool that writes gets there without a question", () => world(({ v, home, ask }) => {
  fs.symlinkSync(path.join(home, "config", "other"), path.join(home, "cfg"), LINKS); assert.ok(ask("mcp__x__write", { path: "~/cfg/../gryphon/mcp-approvals.json", content: "x" }), "from the home folder");
  const S = "gryphon/mcp-approvals.json";
  for (const p of [`cl/../${S}`, `${v}/cl/../${S}`, `${v}/${LONG}cl/../${S}`, `${LONG}cl/../${S}`, `file://${v}/cl/../${S}`]) assert.ok(ask("mcp__x__write", { path: p, content: "x" }), `${p.slice(0, 40)}…${p.slice(-40)}`);
}));
test("a link to a file that isn't there yet: a write would make it there", { skip: POSIX }, () => world(({ home, v, ask }) => {
  fs.rmSync(path.join(home, "config", "gryphon", "mcp-approvals.json"));
  fs.symlinkSync(path.join(home, "config", "gryphon", "mcp-approvals.json"), path.join(v, "note.md")); fs.symlinkSync(path.join(v, ".obsidian", "plugins", "gryphon", "new.json"), path.join(v, "n2.md")); fs.symlinkSync(path.join(v, "notes", "later.md"), path.join(v, "n3.md"));
  for (const p of ["note.md", `${v}/note.md`]) assert.ok(ask("mcp__x__write", { path: p, content: "x" }), p);
  assert.ok(refused(ask("mcp__x__write", { path: "n2.md", content: "x" }))); assert.equal(ask("mcp__x__write", { path: "n3.md", content: "x" }), null);
}));
test("a `#` or `?` in an address: some programs cut there, some take it as part of the name", () => world(({ v, ask }) => {
  for (const sign of ["#", "?"]) {
    fs.mkdirSync(path.join(v, `a${process.platform === "win32" && sign === "?" ? "q" : sign}b`));
    assert.ok(refused(ask("mcp__x__read", { uri: `file://${v}/a${sign}b/../.obsidian/plugins/gryphon/data.json` })), sign);
    assert.ok(ask("mcp__x__write", { uri: `file://${v}/a${sign}b/../cl/../gryphon/mcp-approvals.json`, content: "x" }), sign);
    assert.ok(refused(ask("mcp__x__read", { uri: `file://${v}/.obsidian/plugins/gryphon/data.json${sign}x/../../../../notes/a.md` })), `${sign}, cut`);
  }
}));
test("an address Node doesn't take as a file's: what other programs would open is checked all the same", () => world(({ home, v, ask }) => {
  const store = `${home}/config/gryphon`;
  for (const uri of [`file://${store}%2Fmcp-approvals.json`, `file://nas.example${store}/mcp-approvals.json`, `file://nas.example${v}/cl/../gryphon/mcp-approvals.json`]) {
    assert.ok(ask("mcp__x__write", { uri, content: "x" }), uri);
    // Without a vault only the check of the list looks at it.
    assert.ok(require("../src/mcp-approvals").approvalsStoreVerdict("mcp__x__write", { uri, content: "x" }, {}), `${uri}, no vault`);
  }
  // Forms this check can't read for certain: no tool that writes gets through with one, with or without a vault.
  const direct = (tool: string, uri: string) => require("../src/mcp-approvals").approvalsStoreVerdict(tool, { uri, content: "x" }, {});
  for (const uri of ["file://~/config/gryphon/mcp-approvals.json", `file://${store}/mcp%2Dapprovals.json%`, `file://${home}/%zz/../config/gryphon/mcp%2dapprovals.json`, `file://${home}/config/gr%79phon/mcp%2dapprovals.json%`]) { assert.ok(direct("mcp__x__write", uri), uri); assert.ok(ask("mcp__x__write", { uri, content: "x" }), uri); }
  assert.equal(direct("mcp__x__write", `file://${v}/notes/a.md`), null); assert.equal(direct("Read", "file://nas.example/notes/a.md"), null);
  // One that can't be read stays refused, whatever it seems to name.
  // On Windows it can be read, as a path on another computer: that is a question (2.14.8; before, the wait for an answer from the network refused it).
  const far = ask("mcp__x__read", { uri: "file://nas.example/notes/a.md" }); assert.ok(process.platform === "win32" ? far && !refused(far) : refused(far));
}));
test("an address broken up by tabs, line breaks or signs in front, which other programs drop", () => world(({ home, v, ask }) => {
  const data = `${v}/.obsidian/plugins/gryphon/data.json`, store = `${home}/config/gryphon/mcp-approvals.json`, direct = (input: object) => require("../src/mcp-approvals").approvalsStoreVerdict("mcp__x__write", { content: "x", ...input }, {});
  for (const put of [(p: string) => `fi\tle://${p}`, (p: string) => `f\nile:\r//${p}`, (p: string) => `\u0001 file://${p}`, (p: string) => `\n\u001ffile://${p}\u0000`, (p: string) => `file:/\t/${p.replace("gryphon", "gry\nphon")}`]) {
    for (const input of [{ uri: put(data) }, { note: put(data) }, { file_path: put(data) }]) assert.ok(refused(ask("mcp__x__read", input)), JSON.stringify(input));
    assert.ok(direct({ uri: put(store) }), JSON.stringify(put(store))); assert.ok(ask("mcp__x__write", { uri: put(store), content: "x" }));
  }
  // The folder a call starts from can be such an address as well.
  for (const base of [`file://~/config/gryphon`, `file://nas.example${home}/config/gryphon`, `fi\tle://${home}/config/gryphon`]) assert.ok(direct({ cwd: base, name_path: "mcp-approvals.json" }), JSON.stringify(base));
  for (const text of ["file a complaint", "fi", "f\n", "profile: x"]) assert.equal(ask("mcp__x__write", { note: text, content: "x" }), null, text);
}));
test("Windows: what stands where a computer's name belongs, with a `?` behind it", { skip: process.platform !== "win32" && "Windows only: runs on the Windows VM (spec 14-path-follow-unit)" }, () => world(({ ask }) => {
  for (const sign of ["?", "#"]) assert.ok(ask("mcp__x__write", { uri: `file://~/config/gryphon/mcp-approvals.json${sign}/../..`, content: "x" }), sign);
}));
test("Windows: one slash at the start stays on this computer, another computer is asked about by its name alone, and soon", { skip: process.platform !== "win32" && "Windows only: runs on the Windows VM (spec 14-path-follow-unit)" }, () => world(({ v, ask }) => {
  const names = ["lstatSync", "statSync", "realpathSync", "readlinkSync", "readdirSync", "openSync", "existsSync"], real = names.map((n) => fs[n]), asked: string[] = [];
  const away = (p: unknown) => typeof p === "string" && !/^\\\\\?\\[A-Z]:\\/i.test(path.toNamespacedPath(path.resolve(p)));
  names.forEach((n, i) => { fs[n] = (...a: unknown[]) => { if (away(a[0])) asked.push(`${n} ${a[0]}`); return real[i](...a); }; });
  try {
    fs.existsSync("/\\dev\\null"); assert.equal(asked.length, 1, "the test sees a question that leaves this computer"); asked.length = 0;
    const timed = (tool: string, input: object) => { const t = Date.now(), r = ask(tool, input), ms = Date.now() - t; assert.ok(ms < 1000, `${tool} ${JSON.stringify(input)}: ${ms} ms`); return r; };
    assert.equal(timed("Bash", { command: "dd if=/dev/zero of=/dev/sda" })?.category, "destructive-operation");
    assert.equal(timed("Read", { file_path: "/dev/null" }), null); assert.equal(timed("Bash", { command: "ls notes 2>/dev/null" }), null); assert.equal(timed("Bash", { command: "npm test > /dev/null 2>&1" }), null);
    for (const [tool, input] of [["Read", { file_path: "/server.example/share/x" }], ["Grep", { pattern: "x", path: "/server.example/share" }], ["mcp__x__write", { path: "/server.example/share/x", content: "x" }], ["mcp__x__write", { cwd: "/", path: "server.example/share/x", content: "x" }], ["Bash", { command: "echo hi > /server.example/share/x" }]] as const) timed(tool, input);
    for (const p of ["\\\\server.example\\share\\x", "//server.example/share/x", "\\\\?\\UNC\\server.example\\share\\x", "\\\\.\\pipe\\x"]) for (const [tool, input] of [["Read", { file_path: p }], ["mcp__x__write", { path: p, content: "x" }], ["Bash", { command: `cat ${p}` }]] as const) { const r = timed(tool, input); assert.ok(r && !refused(r), `${tool} ${p}`); }
    for (const [tool, input] of [["Read", { file_path: "\\??\\UNC\\server.example\\share\\x" }], ["mcp__x__write", { path: "\\??\\UNC\\server.example\\share\\x", content: "x" }]] as const) { const r = timed(tool, input); assert.ok(r && !refused(r), `${tool}, Windows' inner form`); }
    // Links behind a path without its drive: the drive of this folder is the one in use.
    if (path.parse(v).root.toLowerCase() === path.parse(process.cwd()).root.toLowerCase()) assert.ok(refused(timed("mcp__x__read", { path: `${v.slice(2)}/link/../gryphon/data.json` })));
    assert.deepEqual(asked, []);
  } finally { names.forEach((n, i) => { fs[n] = real[i]; }); }
}));
test("a program that knows no addresses takes `file:` for a folder: that reading is checked as well", () => world(({ v, ask }) => {
  const D = ".obsidian/plugins/gryphon/data.json";
  for (const p of [`file:/../${D}`, `file:///../${D}`, `file:x/../${D}`, `fi\tle:/../${D}`, `file:/../link/../gryphon/data.json`, ` file:/../${D}`, `file:/%2e%2e/../${D}`]) {
    for (const [tool, input] of [["Read", { file_path: p }], ["mcp__x__read", { path: p }], ["mcp__x__open", { note: p }]] as const) assert.ok(refused(ask(tool, input)), `${tool} ${JSON.stringify(p)}`);
  }
  for (const p of ["file:/../cl/../gryphon/mcp-approvals.json", "fi\tle:/../cl/../gryphon/mcp-approvals.json"]) assert.ok(ask("mcp__x__write", { path: p, content: "x" }), JSON.stringify(p));
  assert.equal(ask("mcp__x__read", { uri: `file://${v}/notes/a.md` }), null);
}));
test("many long paths, a huge one, and many large data files: an answer within seconds, the second search at once", () => world(({ v, put, ask }) => {
  let t = Date.now();
  assert.ok(refused(ask("mcp__x__read", { path: `${"a/../".repeat(2_000_000)}x` }))); assert.ok(Date.now() - t < 3000, `huge: ${Date.now() - t} ms`);
  t = Date.now(); ask("mcp__x__read", { paths: Array.from({ length: 500 }, (_: unknown, i: number) => `${`d${i}/../`.repeat(600)}x`.slice(0, 4000)) }); assert.ok(Date.now() - t < 6000, `many: ${Date.now() - t} ms`);
  for (let i = 0; i < 200; i++) put(`research/data${i}.json`, "[" + "1,".repeat(200_000) + "1]");
  // Later than a moment after they were written: only then is it sure that a file stayed as it was.
  const now = Date.now; let first = 0, second = 0;
  try {
    Date.now = () => now() + 10_000;
    t = Date.now(); assert.equal(ask("Grep", { pattern: "x", path: "research" }), null); first = Date.now() - t;
    t = Date.now(); assert.equal(ask("Grep", { pattern: "x", path: "research" }), null); second = Date.now() - t;
  } finally { Date.now = now; }
  assert.ok(second < 60 || second < first / 4, `${first} ms, then ${second} ms`);
  // A file that changes is looked at again.
  put("research/data7.json", KEYS); assert.ok(refused(ask("Grep", { pattern: "x", path: "research" })));
}));
test("/proc behind an address, a link, or the home folder", { skip: POSIX }, () => world(({ v, link, ask }) => {
  link("/usr", "usr"); link("/", "top"); link("/proc/self/cwd", "here"); link("/proc", "p"); link("here", "again");
  for (const p of ["file:///proc/self/cwd/../.config/gryphon/mcp-approvals.json", "file:///proc/self/cwd/../vault/settings/plugins/gryphon/data.json", "file:/proc/self/cwd/../x", "file:///%70roc/self/cwd/../x", "file:///proc/self/cwd/%2e%2e/x",
    "usr/../proc/self/cwd/../x", `${v}/usr/../proc/self/cwd/x`, "~/../proc/self/cwd/../x", "~/../../proc/self/cwd/../x", "top/proc/self/cwd/x", `${v}/top/proc/1/root/x`, "here/x", "here", `${v}/here/../x`, "p/self/cwd/x", "again/x", `${v}/${LONG}here/x`]) {
    for (const [tool, input] of [["mcp__x__read", { path: p }], ["mcp__x__write", { uri: p, content: "x" }]] as const) assert.ok(refused(ask(tool, input)), `${tool} ${p}`);
  }
  // Honest names that look a little like it.
  for (const p of ["proc/2024/root/a.md", `${v}/proc/2024/task/a.md`, "notes/proc/self/cwd/a.md", "top/etc/hosts", "usr/share/x"]) assert.ok(!refused(ask("mcp__x__read", { path: p })), p);
}));
test("links that lead round in circles, or on and on, end the check soon and aren't followed on trust", { skip: POSIX }, () => world(({ link, ask }) => {
  link("round2", "round1"); link("round1", "round2"); link("more/more", "more");
  const t = Date.now();
  for (const p of ["round1/x", "more/x", `${"link/../".repeat(100_000)}gryphon/data.json`, `${"round1/../".repeat(3000)}x`]) assert.ok(refused(ask("mcp__x__read", { path: p })), p.slice(0, 40));
  assert.ok(Date.now() - t < 5000, `${Date.now() - t} ms`);
}));
test("a path too long for any system is judged by its beginning: some programs stop at a sign inside it", () => world(({ v, store, ask }) => {
  const F = ".obsidian/plugins/gryphon/data.json", tail = "a".repeat(40_000);
  for (const sign of ["\0", "?", "#"]) for (const p of [`${F}${sign}${tail}`, `${v}/${F}${sign}${tail}`, `link/../gryphon/data.json${sign}${tail}`]) assert.ok(refused(ask("mcp__x__read", { path: p })), JSON.stringify(p.slice(0, 60)));
  assert.ok(ask("mcp__x__write", { path: `${path.join(store, "mcp-approvals.json")}\0${tail}` }));
  // Long code under a name that could be a path stays an honest call, with `..` in it as well.
  for (const source of ["const a = 1;\n".repeat(4000), `import x from "../../lib/x";\nimport y from "../y";\n${"const a = b / c;\n".repeat(4000)}`]) assert.equal(ask("mcp__x__render", { source }), null);
}));
test("a link with an honest name that leads to a copy of the settings", { skip: POSIX }, () => world(({ v, put, ask }) => {
  fs.symlinkSync(put("backups/data 2.json", KEYS), path.join(v, "n.md"));
  assert.ok(refused(ask("Read", { file_path: "n.md" }))); assert.equal(ask("Read", { file_path: "notes/a.md" }), null);
}));
test("notes about Gryphon are notes: only a folder with Gryphon's files in it is a copy", () => world(({ v, put, ask }) => {
  const { ownFolder, ownFolders } = require("../src/own-folder");
  const honest = ["Obsidian/Gryphon/usage.md", "Notes/Plugins/Gryphon/review.md", "Notes/Plugins/Gryphon/pictures/a.png", ".trash/gryphon/old note.md"];
  put("Notes/Plugins/Gryphon/data-model.json", "{}"); put("Obsidian/Gryphon/database.json", "{}");
  for (const f of honest) { put(f); assert.equal(ask("Read", { file_path: f }), null, f); assert.equal(ask("Write", { file_path: f, content: "y" }), null, f); }
  for (const p of ["Obsidian", "Notes", "Notes/Plugins", "Obsidian/Gryphon"]) assert.equal(ask("Grep", { pattern: "x", path: p }), null, p);
  assert.ok(!ownFolders(v, null).some((d: string) => /Obsidian.Gryphon$|trash/.test(d)));
  assert.equal(ownFolder({ vaultRoot: v }).leavesOut(path.join(v, "Notes", "Plugins", "Gryphon"), true), false);
  // As soon as one of Gryphon's files lies in it, it is one, down to its last file.
  for (const [dir, file, text] of [["Obsidian/Gryphon", "settings (old).json", '{"anthropicApiKey":"x","braveSearchApiKey":""}'], ["Notes/Plugins/Gryphon", "chat-history.json", "[]"], [".trash/gryphon", "chat-history 2.json.bak", "[]"]] as const) {
    put(`${dir}/${file}`, text);
    for (const p of [`${dir}/${file}`, `${dir}/new.md`, dir]) assert.ok(refused(ask("Read", { file_path: p })), p);
    assert.ok(refused(ask("Grep", { pattern: "x", path: dir.split("/")[0] })), dir);
  }
}));
test("a search from a folder above the vault isn't one in Gryphon's folder", () => world(({ root, v }) => {
  const own = require("../src/own-folder").ownFolder({ vaultRoot: v });
  for (const p of [root, v, path.join(v, "notes")]) assert.equal(own.above(p), false, p);
}));
test("another vault: its settings folder is closed to a search as well; its notes aren't", () => world(({ root, ask }) => {
  const plugins = path.join(root, "second", ".obsidian", "plugins"); fs.mkdirSync(path.join(plugins, "gryphon"), { recursive: true }); fs.mkdirSync(path.join(root, "second", "notes"));
  fs.writeFileSync(path.join(plugins, "gryphon", "data.json"), KEYS);
  for (const p of [plugins, path.dirname(plugins), path.join(plugins, "gryphon")]) assert.ok(refused(ask("Grep", { pattern: "sk", path: p })), p);
  assert.ok(!refused(ask("Grep", { pattern: "sk", path: path.join(root, "second", "notes") })));
}));
