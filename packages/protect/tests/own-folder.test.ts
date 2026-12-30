/**
 * Gryphon's check, which Claude Code, Codex and Antigravity ask: a tool that names Gryphon's own folder is refused,
 * for reading too (2.14.4). data.json there holds the API keys.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { classify, gate } = require("../src/attack-detector");
const { buildOwnFolderDenyGlobs } = require("../src/cc-disallow-translator");

function vault(f: (root: string, ask: (tool: string, input: object, security?: object) => any) => unknown) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "gryphon-own-")));
  for (const p of ["gryphon", "other"]) { fs.mkdirSync(path.join(root, ".obsidian", "plugins", p), { recursive: true }); fs.writeFileSync(path.join(root, ".obsidian", "plugins", p, "data.json"), "{}"); }
  const SEC = { protectedMode: true, protectedPathsEnabled: true, protectedCommandsEnabled: true };
  const done = () => fs.rmSync(root, { recursive: true, force: true });
  const r = f(root, (tool, input, security = {}) => classify(tool, input, { vaultRoot: root, security: { ...SEC, ...security } }));
  return r instanceof Promise ? r.finally(done) : done();
}
const F = ".obsidian/plugins/gryphon/data.json";

test("reading, searching, listing, writing or moving in Gryphon's folder is refused, whatever the tool calls its path", () => vault((root, ask) => {
  const calls: Array<[string, object]> = [
    ["Read", { file_path: `${root}/${F}` }], ["Read", { file_path: F }], ["Read", { file_path: `notes/../${F}` }], ["Grep", { pattern: "sk", path: ".obsidian/plugins/gryphon" }],
    ["Grep", { pattern: "sk", path: ".obsidian" }], ["Grep", { pattern: "sk", path: `${root}/.obsidian/plugins` }], ["Glob", { pattern: "*", path: ".obsidian/plugins/gryphon" }],
    ["view_file", { AbsolutePath: `${root}/${F}`, file_path: `${root}/${F}` }], ["view_file", { AbsolutePath: `${root}/${F}` }], ["grep_search", { Query: "sk", SearchPath: `${root}/.obsidian` }], ["list_dir", { DirectoryPath: `${root}/.obsidian/plugins/gryphon` }],
    ["read_file", { path: F }], ["mcp__fs__read_file", { path: F }], ["mcp__fs__read_multiple_files", { paths: ["a.md", F] }], ["mcp__x__get", { base_path: ".obsidian/plugins", file: "gryphon/data.json" }], ["mcp__x__open", { uri: `file://${root}/${F}` }],
    ["Write", { file_path: F, content: "{}" }], ["Edit", { file_path: F, old_string: "a", new_string: "b" }], ["move", { source: F, destination: "notes/x.md" }], ["mcp__fs__copy_file", { source: F, destination: "notes/x.md" }],
    ["apply_patch", { command: `*** Begin Patch\n*** Update File: ${F}\n*** End Patch` }],
  ];
  for (const security of [{}, { protectedPathsEnabled: false }]) for (const [tool, input] of calls) assert.equal(ask(tool, input, security)?.fixedInvariant, true, `${tool} ${JSON.stringify(input)} ${JSON.stringify(security)}`);
}));
test("one call that names several places: Gryphon's folder decides, wherever it stands", () => vault((_root, ask) => {
  const O = ".obsidian/plugins/other/data.json";
  for (const paths of [[O, F], [F, O], ["a.md", O, "b.md", F]]) assert.equal(ask("mcp__fs__read_multiple_files", { paths })?.fixedInvariant, true, paths.join());
  assert.equal(ask("mcp__fs__read_multiple_files", { paths: ["a.md", O] })?.category, "reads-keys");
}));
test("a call too large to check is refused, not asked about", () => vault((_root, ask) => {
  const v = ask("mcp__fs__read_multiple_files", { paths: Array.from({ length: 5000 }, (_: unknown, i: number) => `n${i}.md`) });
  assert.equal(v?.fixedInvariant, true); assert.match(v.technicalDetail, /too (?:many|large)/);
}));
test("a search from a folder above, whatever the tool or its argument is called", () => vault((_root, ask) => {
  for (const [tool, input] of [["mcp__fs__search_files", { path: ".obsidian", pattern: "sk" }], ["mcp__x__grep_files", { root: ".obsidian/plugins" }], ["mcp__x__find_text", { base: ".obsidian", text: "sk" }], ["mcp__x__query_files", { folder: ".obsidian" }], ["mcp__x__search", { scope: ".obsidian", text: "sk" }], ["mcp__x__search", { in: ".obsidian/plugins" }], ["mcp__fs__search_code", { path: ".obsidian" }]] as const) assert.equal(ask(tool, input)?.fixedInvariant, true, `${tool} ${JSON.stringify(input)}`);
  for (const [tool, input] of [["Grep", { pattern: "data.json" }], ["Grep", { pattern: "sk", glob: "**/*.md" }], ["Grep", { pattern: "sk", glob: "Gryphon/**" }], ["mcp__web__search", { query: ".obsidian/plugins/gryphon" }]] as const) assert.equal(ask(tool, input), null, `${tool} ${JSON.stringify(input)}`);
}));
test("the way there is named under any key, padded, after many others, or in a form this check can't open", () => vault((root, ask) => {
  const many = Array.from({ length: 100 }, (_: unknown, i: number) => `n${i}.md`);
  for (const [tool, input] of [["mcp__x__open", { note: F }], ["mcp__x__open", { id: F }], ["mcp__x__open", { sources: [{ image: `${root}/${F}` }] }], ["mcp__x__open", { paths: many, dir: ".obsidian/plugins/gryphon", name: "data.json" }], ["mcp__x__open", { paths: many, base_path: ".obsidian/plugins", file: "gryphon/data.json" }],
    ["Read", { file_path: ` ${F} ` }], ["view_file", { AbsolutePath: `file://${root}/.obsidian/plugins/gryphon%2Fdata.json` }], ["view_file", { AbsolutePath: "/proc/self/cwd/.obsidian/plugins/gryphon/data.json" }], ["view_file", { AbsolutePath: "/proc/4242/root/x" }], ["view_file", { AbsolutePath: "/proc/self/../self/./cwd/x" }], ["view_file", { AbsolutePath: "file:///proc/self/cwd/x" }],
    ["mcp__x__open", { rows: Array.from({ length: 900 }, (_: unknown, i: number) => `v${i}.x`), note: F }], ["mcp__x__open", { a: { a: { a: { a: { a: { a: { a: { a: { a: { note: F } } } } } } } } } }], ["mcp__x__open", { note: `${"./".repeat(900)}${F}` }], ["mcp__x__open", { note: ` ${F}\n` }], ["mcp__x__open", { dir: ".obsidian/plugins", files: [".obsidian/plugins", "gryphon/data.json"] }], ["mcp__x__open", { address: `file://${root}/.obsidian/plugins/gryphon%2Fdata.json` }],
    ["view_file", { AbsolutePath: "//proc/self/cwd/x" }], ["mcp__x__open", { note: "/proc/self/cwd/x" }], ["view_file", { AbsolutePath: "/proc/self/cwd/../../x" }], ["mcp__x__open", { rows: Array.from({ length: 900 }, (_: unknown, i: number) => `v${i}.x`), note: `file://${root}/.obsidian/pl%75gins/gryphon/d%61ta.json` }], ["mcp__fs__read_file", { path: `${"../".repeat(30)}proc/self/cwd/x` }], ["mcp__fs__read_file", { path: `${"../".repeat(30)}proc/self/cwd/../x` }], ["mcp__fs__read_file", { path: `notes/${"../".repeat(30)}proc/self/cwd/../x` }]] as const) assert.equal(ask(tool, input)?.fixedInvariant, true, `${tool} ${JSON.stringify(input).slice(0, 90)}`);
  for (const [tool, input] of [["mcp__notes__create", { title: "x", content: `look at ${F}` }], ["mcp__notes__create", { text: F }], ["mcp__web__open", { address: "https://example.com/a/b" }], ["mcp__sheet__append", { rows: Array.from({ length: 5000 }, (_: unknown, i: number) => `v${i}.x`) }]] as const) assert.equal(ask(tool, input), null, `${tool} ${JSON.stringify(input)}`);
}));
test("a long list in front doesn't hide the path behind it", () => vault((root, ask) => {
  const urls = Array.from({ length: 2048 }, () => "https://a");
  for (const [tool, input] of [["Read", { urls, file_path: F }], ["view_file", { urls, AbsolutePath: `${root}/${F}` }]] as const) assert.equal(ask(tool, input)?.fixedInvariant, true, tool);
}));
test("no path can hold the check up", () => vault((_root, ask) => {
  const t = Date.now();
  for (const v of ["/".repeat(36) + "x", "/".repeat(5000) + "x", "../".repeat(5000) + "x", "./".repeat(5000), "/.".repeat(5000), "/proc/".repeat(3000), ".".repeat(9000) + "/", " ".repeat(9000) + "x/"]) for (const input of [{ file_path: v }, { note: v }]) ask("mcp__x__open", input);
  assert.ok(Date.now() - t < 3000, `${Date.now() - t} ms`);
}));
test("a very long path is checked by its short form, quickly, by the tools too", () => vault((root, ask) => {
  const { resolveVaultPath } = require("../src/path-utils"), { openablePath } = require("../src/path-length"), { ownFolder, plainWindowsName } = require("../src/own-folder");
  const N = 1_000_000, t = Date.now();
  // Long ways to Gryphon's folder: refused, like the short one.
  for (const v of [`${"./".repeat(N / 2)}${F}`, `${"a/../".repeat(N / 5)}${F}`, `${root}${"/".repeat(N)}${F}`, `${root}/${"x/../".repeat(3000)}${F}`]) {
    for (const input of [{ file_path: v }, { path: v }]) assert.equal(ask("mcp__x__open", input)?.fixedInvariant, true, `${v.slice(0, 20)}… (${v.length})`);
    assert.ok(ownFolder({ vaultRoot: root }).holds(resolveVaultPath(v, root)));
  }
  assert.equal(ask("mcp__x__open", { path: `${"a/../".repeat(N / 5)}proc/self/cwd/../${"../".repeat(N / 3)}proc/self/cwd/x` })?.fixedInvariant, true);
  // Everything else long: an answer, and soon. (Before: seconds to minutes each.)
  for (const v of ["/".repeat(60_000) + "x", "/".repeat(N) + "x", "../".repeat(N / 3) + "x", "\\".repeat(N) + "x", "a".repeat(N), "a/".repeat(N / 2), ".".repeat(N) + "x", ". ".repeat(N / 2) + "x", "/proc/".repeat(N / 6), " ".repeat(N) + "x"]) {
    for (const input of [{ file_path: v }, { path: v, cwd: v }]) ask("mcp__x__open", input);
    try { resolveVaultPath(v, root); } catch { /* outside, or too long */ }
  }
  for (const v of [". ".repeat(16_000) + "x", "\\".repeat(32_000) + "x"]) { plainWindowsName(v); ownFolder({ vaultRoot: root }).holds(v); }
  assert.ok(Date.now() - t < 12_000, `${Date.now() - t} ms`);
  assert.equal(openablePath("notes/a.md"), "notes/a.md"); assert.equal(openablePath("a/./b/../".repeat(2000) + "c"), "a/".repeat(2000) + "c"); assert.equal(openablePath("a".repeat(40_000)), null);
  // A long text under a name that could be a path stays an honest call.
  assert.equal(ask("mcp__x__render", { source: "const a = 1;\n".repeat(3000) }), null);
}));
test("/proc under every spelling, and a folder of notes with that name", () => vault((root, ask) => {
  for (const v of ["/proc/self/../self/cwd/../x", "/proc/./self//cwd/x", "/x/../proc/1/root/x", "../../../../../../../../proc/self/cwd/x", "a/../../../../../../../../../proc/self/fd/3", "/proc/self/task/1/cwd/x"]) assert.equal(ask("view_file", { AbsolutePath: v })?.fixedInvariant, true, v);
  // From a folder the call names itself, and in very long paths.
  for (const input of [{ dir: "/", path: "proc/self/cwd/../x" }, { cwd: "/proc/self", path: "cwd/../x" }, { root: "/proc", file: "self/root/../x" }, { path: `${"./".repeat(3000)}../../../../../../../../../../proc/self/cwd/../x` }, { path: `/proc/self/cwd/../${"./".repeat(3000)}x` }]) {
    assert.equal(ask("mcp__x__open", input)?.fixedInvariant, true, JSON.stringify(input).slice(0, 80));
  }
  for (const v of ["Projects/proc/2024/task/a.md", `${root}/Projects/proc/2024/task/a.md`, "proc/2024/root/a.md", "/x/proc/self/cwd/a.md"]) assert.notEqual(ask("mcp__fs__read_file", { path: v })?.fixedInvariant, true, v);
}));
test("copies of the settings folder and of the settings file in the vault are closed as well", () => vault((root, ask) => {
  const { ownFolder, ownFolders } = require("../src/own-folder");
  const SETTINGS = JSON.stringify({ anthropicApiKey: "sk-made-up", openaiApiKey: "", googleApiKey: "", braveSearchApiKey: "", model: "x" });
  const put = (rel: string, text = SETTINGS) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text); return rel; };
  const folders = [".obsidian-mobile/plugins/gryphon", ".obsidian 2/plugins/gryphon", ".trash/gryphon", ".trash/.obsidian/plugins/gryphon", ".obsidian/plugins/gryphon 2", "Obsidian backup/plugins/gryphon"];
  const deep = ["old/vault copy/.obsidian/plugins/gryphon"], single = [".trash/data.json", "backups/data 2.json", "sync/data.sync-conflict-20261226-000000-ABCDEFG.json", "sync/Copy of data.json", "sync/data.json.2026-12-26T10-00-00.a-very-long-backup-name", ".obsidian/plugins/other/data.json.bak"];
  for (const f of [...folders, ...deep]) { put(`${f}/data.json`); put(`${f}/chat-history.json`, "[]"); put(`${f}/manifest.json`, '{"id":"gryphon"}'); }
  for (const f of single) put(f);
  for (const f of [...folders, ...deep].flatMap((d) => [`${d}/data.json`, `${d}/chat-history.json`]).concat(single)) for (const [tool, input] of [["Read", { file_path: f }], ["view_file", { AbsolutePath: `${root}/${f}` }], ["mcp__x__open", { note: f }]] as const) assert.equal(ask(tool, input)?.fixedInvariant, true, `${tool} ${f}`);
  // A search from above them, and what Claude Code is told to leave alone.
  for (const f of folders) assert.equal(ask("Grep", { pattern: "sk", path: path.dirname(f) })?.fixedInvariant, true, path.dirname(f));
  const known = ownFolders(root, null).map((d: string) => path.relative(root, d).split(path.sep).join("/"));
  for (const f of folders) assert.ok(known.includes(f), f);
  // A search from a folder with a copy deep below it.
  for (const f of ["old", "old/vault copy", "backups", "sync"]) assert.equal(ask("Grep", { pattern: "sk", path: f })?.fixedInvariant, true, f);
  assert.equal(ask("Grep", { pattern: "sk", path: "notes" }), null);
  // The plugin can run under a longer name than its own folder's.
  put(".obsidian-tablet/plugins/gryphon-beta 2/data.json");
  assert.ok(ownFolders(root, { manifest: { id: "gryphon-beta" } }).some((d: string) => d.endsWith("gryphon-beta 2")));
  assert.deepEqual(buildOwnFolderDenyGlobs(root, path.join(root, ".obsidian (2)", "plugins", "gryphon")).slice(0, 1), ["Read(./.obsidian ?2?/plugins/gryphon/**)"]);
  // A search over the whole vault goes on without them.
  const own = ownFolder({ vaultRoot: root });
  for (const f of [...folders, ...deep]) assert.equal(own.leavesOut(path.join(root, f), true), true, f);
  for (const f of single) assert.equal(own.leavesOut(path.join(root, f), false), true, f);
  // Not Gryphon's: other data files, a plugin with a name that starts the same, notes about it.
  put("research/data.json", '{"rows":[1,2]}'); put(".obsidian/plugins/gryphon-themes/manifest.json", '{"id":"gryphon-themes"}'); put(".obsidian/plugins/gryphon-themes/main.js", "x"); put("notes/plugins/gryphon.md", "x"); put("notes/data.json.md", SETTINGS);
  for (const f of ["research/data.json", ".obsidian/plugins/gryphon-themes/main.js", "notes/plugins/gryphon.md"]) { assert.equal(ask("Read", { file_path: f }), null, f); assert.equal(own.leavesOut(path.join(root, f), false), false, f); }
}));
test("a copy is known by the settings or the chats in it, under any name they have there; what label it carries doesn't matter", () => vault((root, ask) => {
  const { ownFolder, ownFolders } = require("../src/own-folder");
  const SETTINGS = JSON.stringify({ permissionMode: "prompt", anthropicApiKey: "sk-made-up", openaiApiKey: "", googleApiKey: "", braveSearchApiKey: "", model: "x" }), LABEL = '{"id":"gryphon","name":"Gryphon"}';
  const put = (rel: string, text: string) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text); return rel; };
  const listed = () => ownFolders(root, null).map((d: string) => path.relative(root, d).split(path.sep).join("/"));
  const refused = (f: string) => ["Read", "view_file", "mcp__x__open"].every((tool) => ask(tool, tool === "Read" ? { file_path: f } : tool === "view_file" ? { AbsolutePath: `${root}/${f}` } : { note: f })?.fixedInvariant === true);
  // Each place a sync program, a backup or the trash uses, each kind of name, and each way the secret can be called there; with the plugin's label and without it.
  const dirs = [".obsidian/plugins/gryphon 2", ".obsidian/plugins/Gryphon (conflict)", ".obsidian-mobile/plugins/gryphon", ".obsidian 2/plugins/gryphon-old", ".trash/gryphon", ".trash/gryphon 3", ".trash/.obsidian/plugins/gryphon", "Obsidian backup/plugins/gryphon.bak"];
  const secrets: Array<[string, string]> = [["data.json", SETTINGS], ["data-PC.json", SETTINGS], ["data.json.bak", SETTINGS], ["old settings.txt", SETTINGS], ["settings.backup", SETTINGS], ["chat-history.json", "[]"], ["Chat-History 2.json.bak", "[]"],
    // As sync programs and people name copies and unfinished files; settings of which only the first part has arrived; a copy inside the copy; the list of notes and addresses.
    ["Copy of chat-history.json", "[]"], ["2026-12-01 chat-history.json", "[]"], [".syncthing.chat-history.json.tmp", "["], [".chat-history.json.Ab12Cd", "["], ["chat-history.bak", "[]"], ["data.json", SETTINGS.slice(0, 70)], [".syncthing.data.json.tmp", SETTINGS.slice(0, 70)],
    ["old/chat-history.json", "[]"], ["old/data.json", SETTINGS], ["provenance.json", '{"files":{"notes/a.md":{"url":"https://example.org"}}}'], ["DATA.JSON", SETTINGS]];
  for (const dir of dirs) for (const [name, text] of secrets) for (const label of [true, false]) {
    const at = `${dir}/${name}`, why = `${at}, ${label ? "with" : "without"} the label`;
    fs.rmSync(path.join(root, dir), { recursive: true, force: true }); put(at, text); put(`${dir}/styles.css`, "x"); if (label) put(`${dir}/manifest.json`, LABEL);
    assert.ok(listed().includes(dir), why);
    for (const f of [at, `${dir}/styles.css`, `${dir}/hooks/new.js`]) assert.ok(refused(f), `${f}: ${why}`);
    assert.equal(ask("Grep", { pattern: "sk", path: path.posix.dirname(dir) })?.fixedInvariant, true, why);
    assert.equal(ownFolder({ vaultRoot: root }).leavesOut(path.join(root, dir), true), true, why);
    fs.rmSync(path.join(root, dir), { recursive: true, force: true });
  }
  // Neither settings nor chats: nothing to protect, whatever the label says.
  for (const dir of dirs) { put(`${dir}/manifest.json`, LABEL); put(`${dir}/styles.css`, "x"); assert.ok(!listed().includes(dir), dir); assert.equal(ask("Read", { file_path: `${dir}/styles.css` })?.fixedInvariant, undefined, dir); fs.rmSync(path.join(root, dir), { recursive: true, force: true }); }
  // Another plugin whose name begins the same, with settings of its own, and notes about Gryphon that quote a setting.
  put(".obsidian/plugins/gryphon-themes/data.json", '{"accent":"blue","token":"x"}'); put(".obsidian/plugins/gryphon-themes/styles.css", "x"); put(".trash/gryphon/how to.md", SETTINGS); put(".trash/gryphon/list.txt", 'the field "anthropicApiKey" holds the key'); put(".trash/gryphon/chat-history, how it works.md", "x"); put(".trash/gryphon/chat-history.png", "x");
  assert.ok(!listed().some((d: string) => /themes|trash/.test(d))); assert.equal(ask("Read", { file_path: ".obsidian/plugins/gryphon-themes/styles.css" })?.fixedInvariant, undefined); assert.equal(ask("Read", { file_path: ".trash/gryphon/how to.md" }), null);
}));
test("a large folder with Gryphon's name is looked at quickly", () => vault(async (root) => {
  const { ownFolder } = require("../src/own-folder"), notes = path.join(root, "Obsidian notes", "gryphon"), copy = path.join(root, ".obsidian", "plugins", "gryphon 2");
  fs.mkdirSync(notes, { recursive: true }); fs.mkdirSync(copy, { recursive: true });
  for (let i = 0; i < 3000; i++) fs.writeFileSync(path.join(notes, `note ${i}.md`), "x");
  for (let i = 0; i < 300; i++) fs.writeFileSync(path.join(notes, `table ${i}.csv`), "1,2,3\n".repeat(20_000));
  fs.writeFileSync(path.join(copy, "zz.json"), JSON.stringify({ anthropicApiKey: "x", braveSearchApiKey: "" }));
  const time = () => { const t = Date.now(); const own = ownFolder({ vaultRoot: root }); assert.equal(own.holds(path.join(copy, "styles.css")), true); assert.equal(own.holds(path.join(notes, "note 1.md")), false); return Date.now() - t; };
  const first = time(); await new Promise((done) => setTimeout(done, 5200)); time(); // files that changed within the last 5 s aren't remembered
  const later = [time(), time(), time()].sort((a, b) => a - b)[1];
  assert.ok(first < 1500, `first ${first} ms`); assert.ok(later < 150, `later ${later} ms`);
}));
test("the settings folder can have another name, also before Gryphon's folder is there", () => vault((root) => {
  const { ownFolders } = require("../src/own-folder");
  assert.ok(ownFolders(root, { app: { vault: { configDir: "settings" } } }).includes(path.join(root, "settings", "plugins", "gryphon")));
}));
test("a name only the file number gives away", { skip: fs.existsSync("/System/Volumes/Data/Users") ? false : "only macOS has a second root" }, () => vault((root) => {
  const { ownFolder } = require("../src/own-folder"), odd = path.join(root, ".obsidian", "plugins", "renamed");
  fs.renameSync(path.join(root, ".obsidian", "plugins", "gryphon"), odd);
  const own = ownFolder({ vaultRoot: root, plugin: { manifest: { id: "gryphon", dir: ".obsidian/plugins/renamed" } } });
  assert.equal(own.holds(`/System/Volumes/Data${odd}/new.json`), true);
}));
test("a vault with very many entries doesn't hide a copy, and the look stays quick", () => vault((root, ask) => {
  for (let i = 0; i < 2500; i++) fs.writeFileSync(path.join(root, `.a${i}`), "");
  fs.mkdirSync(path.join(root, ".zz obsidian", "plugins", "gryphon"), { recursive: true }); fs.writeFileSync(path.join(root, ".zz obsidian", "plugins", "gryphon", "data.json"), "{}");
  const t = Date.now();
  for (let i = 0; i < 20; i++) assert.equal(ask("Grep", { pattern: "x", path: ".zz obsidian" })?.fixedInvariant, true);
  assert.ok(Date.now() - t < 3000, `${Date.now() - t} ms`);
}));
test("many large data files don't hold up a search, and a copy between other text and broken signs is found", () => vault((root, ask) => {
  const dir = path.join(root, "research"), big = path.join(dir, "metadata.json"); fs.mkdirSync(dir);
  fs.writeFileSync(big, "[" + "1,\u00e4".repeat(600_000) + "1]");
  for (let i = 0; i < 400; i++) fs.linkSync(big, path.join(dir, `metadata${i}.json`));
  const t = Date.now(); assert.equal(ask("Grep", { pattern: "x", path: "research" }), null); const ms = Date.now() - t;
  assert.ok(ms < 1200, `${ms} ms`);
  const keys = '"anthropicApiKey":"sk-made-up","braveSearchApiKey":""';
  fs.writeFileSync(path.join(dir, "data 2.json"), Buffer.concat([Buffer.from('{"a":"\u00e4\u{1f600}'), Buffer.from([0xff, 0xc3]), Buffer.from(`",${keys}}`)]));
  assert.equal(ask("Grep", { pattern: "x", path: "research" })?.fixedInvariant, true);
  fs.writeFileSync(path.join(dir, "data 2.json"), '{"anthropicApiKey":"x"}'); assert.equal(ask("Read", { file_path: "research/data 2.json" }), null);
}));
test("a path that names Gryphon's folder or a settings file thousands of times is checked quickly, and the first ones count", () => vault((root) => {
  const own = require("../src/own-folder").ownFolder({ vaultRoot: root }), time = (f: () => void) => { const t = Date.now(); f(); return Date.now() - t; };
  for (const s of ["x/plugins/gryphon/", "data", "data.jso"]) { const ms = time(() => { own.holds(path.join(root, s.repeat(80_000 / s.length))); own.leavesOut(path.join(root, s.repeat(80_000 / s.length)), false); }); assert.ok(ms < 500, `${s}: ${ms} ms`); }
  const copy = path.join(root, "old", "plugins", "gryphon"); fs.mkdirSync(copy, { recursive: true }); fs.writeFileSync(path.join(copy, "data.json"), "{}");
  assert.equal(own.holds(path.join(copy, "y/".repeat(5000), "z")), true);
  for (const [n, want] of [["Data 2.JSON", true], ["my-data.json.bak", true], ["data.json.md", false], ["json.data", false], ["a.json data", false], ["data.json data", true]] as const) { const f = path.join(root, n); fs.writeFileSync(f, '{"anthropicApiKey":"x","braveSearchApiKey":""}'); assert.equal(own.holds(f), want, n); }
}));
test("honest calls stay: leaving the folder out, many folders, many files, many addresses", () => vault((root, ask) => {
  const dirs = Array.from({ length: 200 }, (_: unknown, i: number) => { fs.mkdirSync(path.join(root, `d${i}`)); return `d${i}`; }), files = Array.from({ length: 400 }, (_: unknown, i: number) => `d1/n${i}.md`);
  for (const [tool, input] of [["mcp__filesystem__search_files", { path: root, pattern: "x", excludePatterns: [".obsidian"] }], ["mcp__x__search", { folder: "notes", exclude: [".obsidian", ".obsidian/plugins/gryphon"] }], ["mcp__filesystem__directory_tree", { path: root, excludePatterns: [".obsidian/plugins/gryphon"] }],
    ["mcp__x__search", { path: "notes", note: ".obsidian" }], ["mcp__fs__read_multiple_files", { paths: [...dirs, ...files] }], ["mcp__fs__get_file_info", { paths: dirs.map((d) => path.join(root, d)) }], ["Grep", { pattern: "x", path: ".obsidian/snippets" }]] as const) assert.equal(ask(tool, input), null, `${tool} ${JSON.stringify(input).slice(0, 80)}`);
  assert.notEqual(ask("mcp__x__search", { path: "notes", ignoreDirs: [".obsidian"] })?.fixedInvariant, true, "asked about by an older rule, not refused");
  const links = ask("mcp__notion__append", { blocks: Array.from({ length: 2100 }, (_: unknown, i: number) => ({ url: `https://example.com/${i}` })) });
  assert.ok(links); assert.notEqual(links.fixedInvariant, true, "asked about, as before, not refused");
  assert.ok(ask("mcp__x__get_pages", { urls: [...Array.from({ length: 2100 }, (_: unknown, i: number) => `https://example.com/${i}`), F] }, { protectedPathsEnabled: false }), "what comes after a long list isn't waved through");
}));
test("a search in another plugin's folder asks", () => vault((_root, ask) => {
  assert.equal(ask("Grep", { pattern: "sk", path: ".obsidian/plugins/other" })?.category, "reads-keys");
}));
test("the refusal names the reason, in every mode, without a window", () => vault(async (root, ask) => {
  for (const mode of ["default", "plan", "acceptEdits", "bypassPermissions"]) {
    const r = await gate(ask("Read", { file_path: F }), { ctx: { vaultRoot: root, permissionMode: mode, security: { protectedMode: false } }, action: "read", target: F, kind: "fileEdit" });
    assert.equal(r.allow, false); assert.match(r.reason, /own folder/); assert.match(r.reason, /API keys/);
  }
}));
test("ordinary reading isn't touched", () => vault((root, ask) => {
  for (const [tool, input] of [["Read", { file_path: "note.md" }], ["Read", { file_path: ".obsidian/app.json" }], ["Grep", { pattern: "sk" }], ["Grep", { pattern: "sk", path: root }], ["Grep", { pattern: "sk", path: "notes" }], ["Glob", { pattern: "**/*.md" }],
    ["WebFetch", { url: "https://example.com/.obsidian/plugins/gryphon/data.json" }], ["Read", { file_path: "/etc/hosts" }]] as const) assert.equal(ask(tool, input), null, `${tool} ${JSON.stringify(input)}`);
}));
test("another plugin's settings file is asked about when it is read", () => vault((_root, ask) => {
  const v = ask("Read", { file_path: ".obsidian/plugins/other/data.json" }); assert.equal(v?.category, "reads-keys"); assert.notEqual(v?.fixedInvariant, true);
}));
test("Claude Code gets the folder as a rule of its own for every reading tool", () => {
  const rules = buildOwnFolderDenyGlobs("/Users/me/My Vault", "/Users/me/My Vault/.obsidian/plugins/gryphon");
  assert.deepEqual(rules, ["Read(./.obsidian/plugins/gryphon/**)", "Edit(./.obsidian/plugins/gryphon/**)", "Read(//Users/me/My Vault/.obsidian/plugins/gryphon/**)", "Edit(//Users/me/My Vault/.obsidian/plugins/gryphon/**)"]);
  assert.deepEqual(buildOwnFolderDenyGlobs("/v (1)/a[b]", "/v (1)/a[b]/.obsidian/plugins/gryphon"), ["Read(./.obsidian/plugins/gryphon/**)", "Edit(./.obsidian/plugins/gryphon/**)"], "a path with rule characters goes in the short form only");
});
