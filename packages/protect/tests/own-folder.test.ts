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
