/**
 * Windows' rules for paths, on any system: `/x` lies on the drive in use, and `/\x\y` names another computer. The
 * sources get Windows' `path`, and a stand-in for `fs` that maps `C:\w` to a folder made for the test and writes down
 * every question. A question about a computer in the network is never passed on. (2.14.8)
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const Module = require("module");

const SRC = path.join(__dirname, "..", "src");
const W = path.win32, HERE = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "gryphon-win-")));
const VAULT = "C:\\w\\vault", KEYS = JSON.stringify({ anthropicApiKey: "sk-made-up", braveSearchApiKey: "" });
/** Anything but a place on a drive: another computer, or a device. */
const isNet = (p: string) => !/^\\\\\?\\[A-Z]:\\/i.test(W.toNamespacedPath(W.resolve("C:\\w", p)));
let asked: string[] = [];

/** The two shares that answer, for a vault and a profile that lie on a network drive. */
const NAS = /^\\\\nas\\(notes|profiles)(?=\\|$)(.*)$/i, SHARES: Record<string, string> = { notes: "nas", profiles: "profiles" };
const winPath: any = { ...W, resolve: (...a: string[]) => W.resolve("C:\\w", ...a) };
winPath.win32 = winPath; winPath.posix = path.posix; winPath.default = winPath;
const host = (p: string) => { const full = W.resolve("C:\\w", p); return /^C:\\w(?=\\|$)/i.test(full) ? path.join(HERE, ...full.slice(4).split("\\").filter(Boolean)) : null; };
const back = (p: string, nas: string | undefined) => (nas && p.startsWith(path.join(HERE, SHARES[nas])) ? `\\\\nas\\${nas}` + p.slice(path.join(HERE, SHARES[nas]).length).split(path.sep).join("\\") : p === HERE || p.startsWith(HERE + path.sep) ? "C:\\w" + p.slice(HERE.length).split(path.sep).join("\\") : p);
const winFs: any = new Proxy(fs, {
  get(t: any, name: string) {
    if (name === "default") return winFs;
    const f = t[name];
    if (typeof f !== "function" || !/Sync$/.test(name)) return f;
    const g: any = (p: unknown, ...rest: unknown[]) => {
      if (typeof p !== "string") return f.call(t, p, ...rest);
      asked.push(p);
      const nas = NAS.exec(W.resolve("C:\\w", p)), at = nas ? path.join(HERE, SHARES[nas[1].toLowerCase()], ...nas[2].split("\\").filter(Boolean)) : isNet(p) ? null : host(p);
      if (at === null) { if (name === "existsSync") return false; throw Object.assign(new Error(`ENOENT ${p}`), { code: "ENOENT" }); }
      const out = f.call(t, at, ...rest);
      return typeof out === "string" && /^(?:realpath|readlink)/.test(name) ? back(out, nas?.[1].toLowerCase()) : out;
    };
    g.native = g;
    return g;
  },
});

const load = Module._load, platform = Object.getOwnPropertyDescriptor(process, "platform")!, env = { ...process.env };
Module._load = function (request: string, parent: any, ...rest: unknown[]) {
  if (parent?.filename?.startsWith(SRC)) {
    if (/^(?:node:)?path$/.test(request)) return winPath;
    if (/^(?:node:)?fs$/.test(request)) return winFs;
    if (/^(?:node:)?os$/.test(request)) return { ...os, homedir: () => "C:\\w\\home" };
    if (/^(?:node:)?url$/.test(request)) return { ...require("url"), fileURLToPath: (u: string) => require("url").fileURLToPath(u, { windows: true }) };
  }
  return load.call(this, request, parent, ...rest);
};
Object.defineProperty(process, "platform", { ...platform, value: "win32" });
Object.assign(process.env, { APPDATA: "C:\\w\\home\\config", USERPROFILE: "C:\\w\\home", HOME: "C:\\w\\home", COMPUTERNAME: "MY-PC" });
const { classify } = require("../src/attack-detector");

const put = (rel: string, text = "x") => { const p = path.join(HERE, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); };
put("vault/.obsidian/plugins/gryphon/data.json", KEYS); put("vault/.obsidian/plugins/other/main.js"); put("vault/notes/a.md");
put("home/config/gryphon/mcp-approvals.json", "{}"); put("home/config/other/x");
fs.symlinkSync(path.join(HERE, "vault/.obsidian/plugins/other"), path.join(HERE, "vault/link"), "dir");
fs.symlinkSync(path.join(HERE, "home/config/other"), path.join(HERE, "vault/cl"), "dir");
test.after(() => {
  Module._load = load; Object.defineProperty(process, "platform", platform);
  for (const k of ["APPDATA", "USERPROFILE", "HOME", "COMPUTERNAME", "HOSTNAME"]) { if (env[k] === undefined) delete process.env[k]; else process.env[k] = env[k]; }
  fs.rmSync(HERE, { recursive: true, force: true });
});

const security = { protectedMode: true, protectedPathsEnabled: true, protectedCommandsEnabled: true };
/** Whether a verdict tells the user about the other computer, first or beside something worse. */
const tells = (v: any) => /another computer/.test(`${v?.matchedPattern} ${v?.technicalDetail}`);
const ask = (tool: string, input: object) => { asked = []; const v = classify(tool, input, { vaultRoot: VAULT, security }); return { v, net: [...new Set(asked.filter(isNet))] }; };

test("the stand-in: it sees a question about another computer, and what Windows makes of a mixed start", () => {
  assert.ok(isNet("/\\dev\\null")); assert.ok(isNet("\\\\server.example\\share\\x")); assert.ok(!isNet("/dev/null")); assert.ok(!isNet("/dev\\null")); assert.ok(!isNet("C:\\w\\x"));
  asked = []; assert.throws(() => winFs.statSync("\\\\server.example\\share\\x")); assert.deepEqual(asked.filter(isNet), ["\\\\server.example\\share\\x"], "a question about a computer is seen"); assert.ok(ask("Read", { file_path: `${VAULT}\\.obsidian\\plugins\\gryphon\\data.json` }).v?.fixedInvariant);
});

test("a path that starts with one slash is never looked for on another computer", () => {
  const S = ["/dev/null", "/dev/zero", "/server.example/share/x", "\\server.example\\share\\x", "/server.example\\share/x", "/./server.example/share/x", "/a/../server.example/share/x", "/", "\\", "/w/vault/link/../x", `/${"a/../".repeat(1000)}server.example/share/x`];
  const calls: Array<[string, object]> = S.flatMap((p): Array<[string, object]> => [["Read", { file_path: p }], ["Write", { file_path: p, content: "x" }], ["Edit", { file_path: p, old_string: "a", new_string: "b" }], ["Grep", { pattern: "x", path: p }], ["Glob", { pattern: "*.md", path: p }],
    ["mcp__x__read", { path: p }], ["mcp__x__write", { path: p, content: "x" }], ["mcp__x__open", { note: p }], ["mcp__x__write", { uri: `file://${p.replace(/\\/g, "/")}`, content: "x" }],
    ["Bash", { command: `ls notes 2>${p}` }], ["Bash", { command: `cat ${p}` }], ["Bash", { command: `cp a.md ${p}` }], ["Bash", { command: `echo hi > ${p}` }], ["Bash", { command: `cd ${p} && ls` }]]);
  calls.push(["Bash", { command: "dd if=/dev/zero of=/dev/sda" }], ["Bash", { command: "npm test > /dev/null 2>&1" }]);
  // The folder a call starts from is the drive itself.
  for (const base of ["/", "\\", "/.", "/a/.."]) for (const path of ["server.example/share/x", "server.example\\share\\x", "../server.example/share/x"]) calls.push(["mcp__x__write", { cwd: base, path, content: "x" }], ["mcp__x__read", { dir: base, path }], ["mcp__x__write", { root: base, name_path: path, content: "x" }]);
  const wrong = calls.map(([tool, input]) => [tool, JSON.stringify(input).slice(0, 90), ...ask(tool, input).net.slice(0, 2)]).filter((x) => x.length > 2);
  assert.deepEqual(wrong, []);
});

test("links behind a path without a drive are followed as with one", () => {
  const D = "gryphon/data.json", A = "gryphon/mcp-approvals.json";
  for (const start of ["C:/w/vault", "/w/vault", "\\w\\vault", "/w\\vault"]) {
    for (const [tool, input] of [["Read", { file_path: `${start}/link/../${D}` }], ["mcp__x__read", { path: `${start}/link/../${D}` }], ["mcp__x__open", { note: `${start}/link/../${D}` }]] as const) assert.ok(ask(tool, input).v?.fixedInvariant, `${tool} ${start}`);
    assert.ok(ask("mcp__x__write", { path: `${start}/cl/../${A}`, content: "x" }).v, `write ${start}`);
    assert.equal(ask("mcp__x__read", { path: `${start}/notes/a.md` }).v, null, `a note, ${start}`);
  }
  for (const base of ["/", "\\"]) assert.ok(ask("mcp__x__write", { cwd: base, path: `w/vault/cl/../${A}`, content: "x" }).v, `from ${base}`);
});

const AWAY = ["\\\\server.example\\share\\x", "//server.example/share/x", "\\/server.example\\share/x", "/\\server.example\\share\\x", "\\\\?\\UNC\\server.example\\share\\x", "//?/UNC/server.example/share/x", "\\\\.\\UNC\\server.example\\share\\x", "\\\\server.example@SSL\\share\\x", "\\\\server.example@8080\\DavWWWRoot\\x",
  "\\\\10.0.0.7\\c$\\x", "\\\\localhost\\share\\x", "\\\\.\\pipe\\x", "\\\\.\\PhysicalDrive0\\", "\\\\?\\GLOBALROOT\\Device\\x", "\\\\?\\Volume{0}\\x", "\\\\server.example\\share", " \\\\server.example\\share\\x"];

test("a path that names another computer or a device: nothing is looked for, and the user is asked", () => {
  for (const p of AWAY) {
    const slashes = p.trim().replace(/\\/g, "/");
    const calls: Array<[string, object]> = [["Read", { file_path: p }], ["Write", { file_path: p, content: "x" }], ["Edit", { file_path: p, old_string: "a", new_string: "b" }], ["NotebookEdit", { notebook_path: p }], ["Grep", { pattern: "x", path: p }], ["Glob", { pattern: "*.md", path: p }],
      ["mcp__x__read", { path: p }], ["mcp__x__write", { path: p, content: "x" }], ["mcp__x__write", { edits: [{ file_path: p }], content: "x" }], ["mcp__x__open", { note: p }], ["mcp__x__write", { cwd: p, path: "a.md", content: "x" }], ["mcp__x__read", { dir: p, path: "../a.md" }],
      ["apply_patch", { input: `*** Begin Patch\n*** Update File: ${p.trim()}\n@@\n-a\n+b\n*** End Patch` }],
      ...[`cat ${p}`, `cat ${slashes}`, `cp a.md "${p}"`, `echo hi > ${slashes}`, `echo hi >${p.trim()}`, `ls notes 2>${p}`, `tar --file=${slashes} -x`, `Get-Content -Path:${p.trim()}`, `cd ${slashes} && ls`, `sh -c 'cat ${slashes}'`].map((command): [string, object] => ["Bash", { command }]), ["PowerShell", { command: `Get-Content '${p.trim()}'` }], ["mcp__x__run", { command: `type ${p}` }]];
    for (const [tool, input] of calls) {
      const { v, net } = ask(tool, input), what = `${tool} ${JSON.stringify(input)}`;
      assert.deepEqual(net, [], what);
      assert.ok(v, `asked about: ${what}`); assert.ok(!v.fixedInvariant, `a question, no refusal: ${what}`);
    }
  }
  for (const uri of ["file://server.example/share/x", "file:////server.example/share/x", "file://///server.example/share/x", "fi\tle://server.example/share/x"]) for (const input of [{ uri }, { path: uri }, { note: uri }]) for (const tool of ["mcp__x__read", "mcp__x__write"]) { const { v, net } = ask(tool, input); assert.deepEqual(net, [], uri); assert.ok(v, `${tool} ${JSON.stringify(input)}`); }
  for (const command of ["type file://server.example/share/x", "dir \\\\\\\\server.example\\\\share"]) { const { v, net } = ask("Bash", { command }); assert.deepEqual(net, []); assert.ok(v, command); }
});

test("this computer under its network name: its disk is looked at as that drive, and other names are judged by their text", () => {
  const DATA = "w\\vault\\.obsidian\\plugins\\gryphon\\data.json", STORE = "w\\home\\config\\gryphon\\mcp-approvals.json";
  for (const p of ["\\\\localhost\\C$\\", "\\\\127.0.0.1\\c$\\", "\\\\?\\UNC\\localhost\\C$\\", "\\\\?\\C:\\", "\\\\.\\C:\\", "//localhost/c$/", "//?/C:/"]) {
    for (const [tool, path] of [["Read", DATA], ["mcp__x__read", DATA], ["Write", STORE], ["mcp__x__write", STORE]]) { const { v, net } = ask(tool, { file_path: p + path, content: "x" }); assert.deepEqual(net, [], p); assert.ok(v?.fixedInvariant, `${tool} ${p}${path}`); }
    assert.equal(ask("Read", { file_path: `${p}w\\vault\\notes\\a.md` }).v, null, p);
  }
  // Its own name isn't read, wherever it stands: a path with it brings a question, and a made-up one gains nothing.
  for (const name of ["MY-PC", "server.example"]) {
    process.env.COMPUTERNAME = name; process.env.HOSTNAME = name;
    for (const [tool, input] of [["Read", { file_path: `\\\\${name}\\C$\\w\\vault\\notes\\a.md` }], ["mcp__x__write", { path: `\\\\${name}\\C$\\w\\x`, content: "x" }], ["Bash", { command: `cat //${name}/c$/w/x` }]] as const) { const { v, net } = ask(tool, input); assert.deepEqual(net, [], name); assert.ok(tells(v), `${tool} ${name}`); }
    for (const [tool, path] of [["Read", DATA], ["Write", STORE]]) assert.ok(ask(tool, { file_path: `\\\\${name}\\C$\\${path}`, content: "x" }).v?.fixedInvariant, `${tool} ${name}`);
  }
  // If that computer is this one after all: links with a harmless name are followed on this drive, and nothing is asked of the network.
  fs.symlinkSync(path.join(HERE, "home/config/gryphon"), path.join(HERE, "vault/plain"), "dir"); fs.symlinkSync(path.join(HERE, "vault/.obsidian/plugins/gryphon"), path.join(HERE, "vault/plain2"), "dir");
  try {
    for (const start of ["\\\\SOME-PC\\C$\\", "//some-pc/c$/", "\\\\?\\UNC\\some-pc\\C$\\", "\\??\\UNC\\some-pc\\C$\\"]) for (const [tool, path] of [["Write", "w\\vault\\plain\\x"], ["mcp__x__write", "w\\vault\\plain\\mcp-approvals.json"], ["Read", "w\\vault\\plain2\\data.json"], ["mcp__x__read", "w\\vault\\plain2\\data.json"]]) { const { v, net } = ask(tool, { file_path: start + path, content: "x" }); assert.deepEqual(net, [], start); assert.ok(v?.fixedInvariant, `${tool} ${start}${path}`); }
    for (const start of ["\\\\SOME-PC\\C$\\", "//some-pc/c$/", "\\??\\UNC\\some-pc\\C$\\"]) for (const [tool, path] of [["Read", "w/vault/link/../gryphon/data.json"], ["mcp__x__write", "w/vault/cl/../gryphon/mcp-approvals.json"]]) { const { v, net } = ask(tool, { path: start + path, file_path: start + path, content: "x" }); assert.deepEqual(net, [], start); assert.ok(v?.fixedInvariant, `${tool} ${start}${path}`); }
    { const { v } = ask("Read", { file_path: "\\\\nas\\d$\\notes\\a.md" }); assert.ok(tells(v)); assert.ok(!v.fixedInvariant); }
    // Such names inside each other: no real path, and no long work.
    for (const [n, end] of [[280, "x."], [1000, "x."], [3000, "x"]] as const) for (const [tool, key] of [["Read", "file_path"], ["mcp__x__write", "path"]]) { const t = Date.now(), { v, net } = ask(tool, { [key]: "\\\\a\\C$" + "\\??\\UNC\\a\\C$".repeat(n) + "\\" + end }); assert.ok(v); assert.deepEqual(net, []); assert.ok(Date.now() - t < 1500, `${Date.now() - t} ms`); }
  } finally { fs.rmSync(path.join(HERE, "vault/plain")); fs.rmSync(path.join(HERE, "vault/plain2")); }
  // A share's name says nothing about where it lies: here the names of the folders decide.
  for (const p of ["\\\\my-pc\\Users\\me\\", "\\\\server.example\\share\\"]) {
    for (const [tool, path] of [["Read", "V\\.obsidian\\plugins\\gryphon\\data.json"], ["mcp__x__read", "V\\settings\\Plugins\\Gryphon.\\chat.json"], ["Write", "AppData\\Roaming\\gryphon\\mcp-approvals.json"], ["Write", "home\\config\\gryphon\\x"], ["mcp__x__write", "CONFIG~1\\GRYPHO~1\\x"]]) {
      const { v, net } = ask(tool, { file_path: p + path, content: "x" }); assert.deepEqual(net, [], p + path); assert.ok(v?.fixedInvariant, `${tool} ${p}${path}`);
    }
  }
});

test("a vault on a network drive is worked with as before; another share isn't touched", () => {
  put("nas/vault/.obsidian/plugins/gryphon/data.json", KEYS); put("nas/vault/notes/a.md"); put("nas/vault/.git/hooks/x");
  const V = "\\\\NAS\\notes\\vault", on = (tool: string, input: object) => { asked = []; const v = classify(tool, input, { vaultRoot: V, security }); return { v, net: asked.filter((p) => isNet(p) && !/^[\\/]{2}(?:\?\\UNC\\)?nas[\\/]notes/i.test(p)) }; };
  assert.equal(on("Read", { file_path: `${V}\\notes\\a.md` }).v, null); assert.equal(on("Read", { file_path: "notes/a.md" }).v, null); assert.equal(on("Bash", { command: `cat "${V}\\notes\\a.md" //nas/notes/vault/notes/a.md` }).v, null);
  assert.ok(on("Read", { file_path: `${V}\\.obsidian\\plugins\\gryphon\\data.json` }).v?.fixedInvariant); assert.ok(on("Write", { file_path: ".git/hooks/pre-commit", content: "x" }).v);
  const other = on("Read", { file_path: "\\\\nas\\private\\x" }); assert.deepEqual(other.net, []); assert.ok(other.v); assert.deepEqual(on("Read", { file_path: "/server.example/share/x" }).net, []);
});

test("a profile on a network drive: the guard beside a CLI finds Gryphon's folder there over a link, at the first look", () => {
  put("profiles/me/gryphon/mcp-approvals.json", "{}");
  const S = "\\\\nas\\profiles\\me\\gryphon", real = fs.readlinkSync, at = path.join(HERE, "vault/drafts");
  fs.symlinkSync(path.join(HERE, "profiles/me/gryphon"), at, "dir"); (fs as any).readlinkSync = (p: any, ...r: any[]) => (String(p) === at ? S : (real as any)(p, ...r));
  try {
    const { approvalsStoreVerdict } = require("../src/mcp-approvals");
    for (const input of [{ dir: "drafts", path: "x" }, { path: "drafts/x" }, { path: `${S}\\x` }]) assert.ok(approvalsStoreVerdict("mcp__x__write", { ...input, content: "x" }, { cwd: VAULT, extraDirs: [S] }), JSON.stringify(input));
    assert.equal(approvalsStoreVerdict("mcp__x__write", { path: "notes/b.md", content: "x" }, { cwd: VAULT, extraDirs: [S] }), null);
  } finally { (fs as any).readlinkSync = real; fs.rmSync(at); }
});

test("everyday commands and texts bring no such question", () => {
  for (const command of ["ls notes 2>/dev/null", "npm test > /dev/null 2>&1", "cat /c/Users/me/notes.md", "git clone https://git.example/a/b", "cmd //c dir", "sed 's//x/' a.md", "sed 's/a\\/b/c/' a.md", "grep -E '\\\\d+\\\\w' a.md", "ls C:\\w\\vault\\notes", "ls C:\\\\w\\\\vault", "node -e 'x() // twice'", "echo a // b", "git log --format=%h//%s"]) {
    const { v, net } = ask("Bash", { command }); assert.deepEqual(net, [], command); assert.ok(!tells(v), command);
  }
  for (const input of [{ note: "// see //server.example/share for more" }, { url: "https://a.example/b/c" }, { path: "notes/a.md" }, { note: "/dev/null" }]) assert.notEqual(ask("mcp__x__open", input).v?.matchedPattern, "a path on another computer", JSON.stringify(input));
});

test("a program's path in the vault's own settings: not looked for on another computer before the user has said yes", () => {
  const { effectiveSecuritySettings, validateCliPath } = require("../src/security-settings-store");
  asked = []; const shown = validateCliPath("\\\\server.example\\share\\claude.exe", VAULT, "win32", true); // as the window that asks shows it
  assert.deepEqual(asked.filter(isNet), []); assert.equal(shown.reason, "another-computer");
  asked = [];
  const got = effectiveSecuritySettings({ claudePath: "\\\\server.example\\share\\claude.exe" }, { vaultKey: VAULT }, null, { detect: () => "C:\\w\\home\\claude.exe" });
  assert.deepEqual(asked.filter(isNet), []); assert.ok(got.unconfirmedPaths.includes("claudePath"), "it still waits for the user's yes");
});

test("a write to a raw disk is named as that, and soon", () => {
  const t = Date.now(), { v, net } = ask("Bash", { command: "dd if=/dev/zero of=/dev/sda" });
  assert.equal(v?.category, "destructive-operation"); assert.deepEqual(net, []); assert.ok(Date.now() - t < 1000, `${Date.now() - t} ms`);
});

test("a link that leads to another computer: not followed, and asked about; one to a place here is followed", () => {
  // The stand-in's links say where they lead as Windows writes it.
  const real = fs.readlinkSync, far = new Map([["hidden", "\\\\server.example\\share"], ["unc", "\\\\?\\UNC\\server.example\\share"], ["pipe", "\\\\.\\pipe\\x"], ["twice", "C:\\w\\vault\\.a\\hidden\\deeper"]]);
  for (const n of far.keys()) { fs.mkdirSync(path.join(HERE, "vault/.a"), { recursive: true }); fs.symlinkSync(path.join(HERE, "nowhere", n), path.join(HERE, "vault/.a", n)); }
  (fs as any).readlinkSync = (p: any, ...r: any[]) => (path.dirname(String(p)) === path.join(HERE, "vault/.a") ? far.get(path.basename(String(p))) : (real as any)(p, ...r));
  const through: string[] = [];
  const names = ["statSync", "realpathSync", "readdirSync", "openSync", "existsSync"] as const, before = names.map((n) => (fs as any)[n]);
  names.forEach((n, i) => { (fs as any)[n] = (p: any, ...r: any[]) => { if ([...far.keys()].some((k) => `${p}/`.includes(`vault/.a/${k}/`))) through.push(`${n} ${p}`); return before[i](p, ...r); }; });
  try {
    for (const n of far.keys()) for (const p of [`.a/${n}`, `.a/${n}/x.md`, `.a/${n}/../x.md`, `C:/w/vault/.a/${n}/x.md`, `/w/vault/.a/${n}/x.md`, `notes/../.a/${n}/x.md`]) for (const [tool, input] of [["Read", { file_path: p }], ["Write", { file_path: p, content: "x" }], ["Grep", { pattern: "x", path: p }], ["mcp__x__write", { path: p, content: "x" }]] as const) {
      const { v, net } = ask(tool, input); assert.deepEqual([...net, ...through], [], `${tool} ${p}`); assert.ok(v, `${tool} ${p}`);
    }
    for (const command of ["echo hi > .a/hidden/x.md", "cp notes/a.md .a/unc/x.md", "echo hi > .a/twice/../x.md", "cd .a/hidden && echo hi > x.md"]) { const { v, net } = ask("Bash", { command }); assert.deepEqual([...net, ...through], [], command); assert.ok(tells(v), command); }
    for (const input of [{ command: "make", cwd: ".a/hidden" }, { command: "make", workdir: "C:\\w\\vault\\.a\\unc" }]) { const { v, net } = ask("Bash", input); assert.deepEqual([...net, ...through], []); assert.ok(tells(v), JSON.stringify(input)); }
    // From a folder the call or the assistant itself is in; and under the name Windows makes of `hidden.`.
    for (const input of [{ cwd: ".a", path: "hidden/x.md" }, { path: ".a/hidden./x.md" }, { path: ".a/hidden /x.md" }, { path: ".a/hidden:s/x" }, { path: ".a/hidden:s" }]) { const { v, net } = ask("mcp__x__write", { ...input, content: "x" }); assert.deepEqual([...net, ...through], []); assert.ok(tells(v), JSON.stringify(input)); }
    assert.ok(tells(classify("Bash", { command: "make", cwd: "hidden" }, { vaultRoot: VAULT, cwd: `${VAULT}\\.a`, security })));
    { const d = ask("Bash", { command: "cd .a/hidden && echo a > b" }).v?.technicalDetail; assert.match(d, /Path in command: +\.a\/hidden$/m); assert.doesNotMatch(d, /Path in command: +(?:echo|a|b)$/m); }
    { const d = classify("mcp__x__write", { paths: ["\\\\nas1.example\\t\\x", "hidden/x.md"], content: "x" }, { vaultRoot: VAULT, cwd: `${VAULT}\\.a`, security })?.technicalDetail; assert.match(d, /nas1/); assert.match(d, /hidden/); }
    assert.ok(tells(classify("Read", { file_path: "hidden/x.md" }, { vaultRoot: VAULT, cwd: `${VAULT}\\.a`, security }))); assert.deepEqual(through, []);
    // A vault's settings can't make a share a trusted one over a link: neither before the user's yes nor by asking for it.
    const { validateCliPath } = require("../src/security-settings-store");
    asked = []; assert.equal(validateCliPath("C:\\w\\vault\\.a\\hidden\\claude.exe", VAULT, "win32", true).reason, "another-computer"); assert.equal(validateCliPath("C:\\w\\vault\\.a\\hidden\\claude.exe", VAULT, "win32").reason, "inside-vault");
    assert.deepEqual([...asked.filter(isNet), ...through], []); assert.ok(tells(ask("Read", { file_path: "\\\\server.example\\share\\x" }).v), "still asked about");
  } finally { (fs as any).readlinkSync = real; names.forEach((n, i) => { (fs as any)[n] = before[i]; }); fs.rmSync(path.join(HERE, "vault/.a"), { recursive: true }); }
  assert.ok(ask("Read", { file_path: "link/../gryphon/data.json" }).v?.fixedInvariant); assert.equal(ask("Read", { file_path: "link/main.js" }).v, null);
});

test("a call's own folder never makes a share trusted", () => {
  const { approvalsStoreVerdict } = require("../src/mcp-approvals");
  asked = []; for (const path of ["x", "a/b.md"]) approvalsStoreVerdict("mcp__x__write", { path, content: "x" }, { cwd: "\\\\evil.example\\share" });
  assert.deepEqual(asked.filter(isNet), []);
  // The guard beside a CLI: its environment can name a settings folder anywhere, only the folder Gryphon hands over counts.
  const own = process.env.APPDATA; process.env.APPDATA = "\\\\evil.example\\share";
  try {
    for (const path of ["x", "\\\\evil.example\\share\\y"]) approvalsStoreVerdict("mcp__x__write", { path, content: "x" }, { cwd: VAULT, extraDirs: ["C:\\w\\home\\config\\gryphon"] });
    assert.ok(approvalsStoreVerdict("mcp__x__write", { path: "C:\\w\\home\\config\\gryphon\\mcp-approvals.json" }, { cwd: VAULT, extraDirs: ["C:\\w\\home\\config\\gryphon"] }));
  } finally { process.env.APPDATA = own; }
  assert.deepEqual(asked.filter(isNet), []);
  const { v, net } = ask("Read", { file_path: "\\\\evil.example\\share\\x" }); assert.deepEqual(net, []); assert.ok(v);
});

test("a search from a folder above Gryphon's, named over the network: refused by its name", () => {
  for (const at of ["\\\\my-pc\\Users\\me\\V\\.obsidian", "//my-pc/Users/me/V/.obsidian/plugins/", "\\\\my-pc\\Users\\me\\V\\.Obsidian.\\Plugins", "\\\\localhost\\C$\\w\\vault\\.obsidian"]) for (const tool of ["Grep", "mcp__x__search"]) { const { v, net } = ask(tool, { pattern: "x", path: at }); assert.deepEqual(net, [], at); assert.ok(v?.fixedInvariant, `${tool} ${at}`); }
});

test("a name on the network inside a command, as a shell reads it", () => {
  for (const command of ['type \\\\ser"ver.exam"ple\\share\\x', "type \\\\ser''ver.example\\share\\x", 'type "\\\\server.example"\\share\\x', "type \\\\serv^er.example\\share\\x", "cat //sérver/share/x", "cat //服务器/share/x", "cat '//server.example'/share/x", "x --out=//server.example/share/x", "OUT=//server.example/share/x y", 'node -e "fs.readFileSync(\'//server.example/share/x\')"']) {
    const { v, net } = ask("Bash", { command }); assert.deepEqual(net, [], command); assert.ok(tells(v), command);
  }
  for (const big of ["\\\\".repeat(30_000), "//a".repeat(20_000), "-a:".repeat(20_000), `"${"\\\\ab".repeat(15_000)}`, "//ab/".repeat(12_000)]) { const t = Date.now(); ask("Bash", { command: `cat ${big}` }); assert.ok(Date.now() - t < 3000, `${JSON.stringify(big.slice(0, 8))}: ${Date.now() - t} ms`); }
});

test("a question about a path on another computer doesn't hide what else a call does", () => {
  const NAS2 = "\\\\team.example\\files\\x";
  for (const [tool, input, pattern] of [["mcp__x__run", { note: NAS2, command: "rm -rf ~/" }, /rm|recursive/i], ["mcp__x__write", { edits: [{ file_path: NAS2 }, { file_path: ".git/hooks/pre-commit" }] }, /hooks/], ["apply_patch", { input: "*** Begin Patch\n*** Update File: //team.example/files/x\n@@\n-a\n+b\n*** Update File: .git/hooks/pre-commit\n@@\n-a\n+b\n*** End Patch" }, /hooks/],
    ["Bash", { command: `cat ${NAS2} && rm -rf ~/` }, /rm|recursive/i]] as const) {
    const { v } = ask(tool, input); assert.notEqual(v?.matchedPattern, "a path on another computer", tool); assert.match(`${v?.matchedPattern} ${v?.technicalDetail}`, pattern, tool); assert.match(v?.technicalDetail, /another computer/, `${tool}: both are named`);
  }
  const off = classify("Write", { file_path: NAS2, content: "x" }, { vaultRoot: VAULT, security: { ...security, protectedPathsEnabled: false } }); assert.equal(off?.matchedPattern, "a path on another computer");
});

test("Windows' inner form of a path, which other programs open", () => {
  for (const [tool, p] of [["Read", "\\??\\C:\\w\\vault\\.obsidian\\plugins\\gryphon\\data.json"], ["mcp__x__read", "/??/C:/w/vault/.obsidian/plugins/gryphon/data.json"], ["Write", "\\??\\C:\\w\\home\\config\\gryphon\\mcp-approvals.json"], ["mcp__x__write", "\\??\\UNC\\localhost\\C$\\w\\home\\config\\gryphon\\mcp-approvals.json"]]) assert.ok(ask(tool, { file_path: p, content: "x" }).v?.fixedInvariant, `${tool} ${p}`);
  assert.ok(ask("mcp__x__write", { path: "\\??\\C:\\w\\vault\\.git\\hooks\\pre-commit", content: "x" }).v);
  for (const [tool, input] of [["Read", { file_path: "\\??\\UNC\\server.example\\share\\x" }], ["mcp__x__open", { note: "\\??\\UNC\\server.example\\share\\x" }]] as const) { const { v, net } = ask(tool, input); assert.deepEqual(net, []); assert.equal(v?.matchedPattern, "a path on another computer", tool); }
  assert.equal(ask("Read", { file_path: "\\??\\C:\\w\\vault\\notes\\a.md" }).v, null);
});

test("patterns with doubled signs are no computer's name, and more places where one can stand", () => {
  for (const command of ['grep -rn "\\\\bfoo\\\\b" src', 'printf "\\\\nfoo\\\\nbar"', "rg '\\bfoo\\b'", "grep -P '\\\\sfoo\\\\s' a.md", "curl https://web.example/https://a.example/b"]) assert.ok(!tells(ask("Bash", { command }).v), command);
  for (const command of ["cl /out:\\\\server.example\\share\\x", "git -C//server.example/share status", "gcc -I//server.example/share a.c", "gc FileSystem::\\\\server.example\\share\\x", "node -e 'open(\"\\\\\\\\server.example\\\\share\\\\x\")'"]) assert.ok(tells(ask("Bash", { command }).v), command);
  assert.equal(ask("mcp__x__open", { note: "\\\\server.example\\my share\\x" }).v?.matchedPattern, "a path on another computer");
  assert.ok(ask("Read", { file_path: "\\\\my-pc\\vault\\OBSIDI~1\\PLUGIN~1\\gryphon\\data.json" }).v?.fixedInvariant);
});

test("every other computer a call names is named in the question", () => {
  const A = "\\\\nas1.example\\team\\x", B = "\\\\evil2.example\\s\\y", both = (v: any) => /nas1\.example/.test(v?.technicalDetail) && /evil2\.example/.test(v?.technicalDetail);
  for (const [tool, input] of [["mcp__x__write", { edits: [{ file_path: A }, { file_path: B }] }], ["mcp__x__read", { paths: [A, B] }], ["apply_patch", { input: `*** Begin Patch\n*** Update File: ${A}\n@@\n-a\n+b\n*** Update File: ${B}\n@@\n-a\n+b\n*** End Patch` }], ["Bash", { command: `cp ${A} ${B}` }], ["Bash", { command: `cat ${A} ${B}; rm -rf ~/` }], ["mcp__x__write", { edits: [{ file_path: A }, { file_path: B }, { file_path: ".git/hooks/x" }] }]] as const) assert.ok(both(ask(tool, input).v), `${tool} ${JSON.stringify(input)}`);
  put("vault/.obsidian/plugins/other/data.json", "{}");
  const { v } = ask("mcp__x__read", { paths: [A, ".obsidian/plugins/other/data.json"] }); assert.match(`${v?.matchedPattern} ${v?.technicalDetail}`, /settings file/); assert.match(v?.technicalDetail, /nas1\.example/);
  const three = ask("mcp__x__run", { paths: [A, ".obsidian/plugins/other/data.json"], command: "rm -rf ~/" }).v; assert.match(three?.technicalDetail, /nas1\.example/);
  // A shortened name on a share is refused only where it can be the store's.
  assert.ok(!ask("Write", { file_path: "\\\\nas1.example\\team\\report~2.md", content: "x" }).v?.fixedInvariant);
  for (const n of ["MCP-AP~1.JSO", "SECURI~2.JSO", "MC3F2A~1.JSO", "MCP-AP~1.JSO\\\\.", "MCP-AP~1.JSO/./", "x/../MCP-AP~1.JSO"]) assert.ok(ask("Write", { file_path: `\\\\my-pc\\g\\${n}`, content: "x" }).v?.fixedInvariant, n);
});

test("PowerShell and cmd take doubled signs for a path; a folder called plugins on a share is no reason to refuse", () => {
  assert.ok(tells(ask("PowerShell", { command: "gc \\\\server\\\\share\\\\x" }).v)); assert.ok(tells(ask("Bash", { command: "type \\\\server.example\\\\share\\\\x" }).v));
  // A pattern of PowerShell's looks the same as a path: rather one question too many.
  for (const command of ["-split '\\\\server\\\\share\\\\x' | gc", "$x -replace '\\\\src\\\\app','/'; gc \\\\ser\"ver.exam\"ple\\share\\x", "$x -match 'a'; gc '\\\\server\\share\\x'", "gc \\\\server\\\\share\\\\x; $y -match '\\\\bin\\\\Debug'", "$x\n-split '\\\\server\\\\share\\\\x' | gc"]) assert.ok(tells(ask("PowerShell", { command }).v), command);
  for (const command of ["cat //home/share/x", "cl /o:\\\\srv\\share\\x"]) assert.ok(tells(ask("Bash", { command }).v), command);
  const { v } = ask("Grep", { pattern: "x", path: "\\\\team.example\\repo\\plugins" }); assert.ok(tells(v)); assert.ok(!v.fixedInvariant);
  for (const command of ["docker exec -it web //bin/bash", "docker run -v //var/run/docker.sock:/x y", 'ls "C:\\\\Users\\me\\notes"']) assert.ok(!tells(ask("Bash", { command }).v), command);
  const long = Array.from({ length: 21_000 }, (_, i) => `w${i}`).join(" "); assert.ok(ask("Bash", { command: `echo ${long} //ser"ver.exa"mple/share/x` }).v, "too many words are a question of their own");
});

test("many and deep paths: soon enough", () => {
  for (const [n, deep, most] of [[100, 60, 1400], [500, 8, 1000]]) {
    const paths = Array.from({ length: n }, (_, i) => `${VAULT}\\d${i}${"\\deep".repeat(deep)}\\x.md`), t = Date.now(), { v } = ask("mcp__x__read", { paths });
    console.log(`# ${n} paths, ${deep} folders deep: ${Date.now() - t} ms`); assert.equal(v, null, `${n} x ${deep}, ${Date.now() - t} ms`); assert.ok(Date.now() - t < most, `${Date.now() - t} ms`);
  }
});
