/**
 * A vault can come from somebody else, with its plugins/gryphon folder as a link to the Gryphon folder of another vault
 * of the user. Its chats would be shown, sent and overwritten from here. So: nothing is sent and nothing is written
 * until the user says yes, once per vault and real folder, and the yes is kept outside the vault.
 */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path"), Module = require("module");
const stubPath = require.resolve("./_stubs/obsidian.js");
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...args) {
  if (request === "obsidian") return stubPath;
  return originalResolve.call(this, request, ...args);
};
const root = fs.mkdtempSync(path.join(os.tmpdir(), "gryphon-linked-"));
process.env.HOME = path.join(root, "home"); process.env.XDG_CONFIG_HOME = path.join(root, "home", "config"); process.env.APPDATA = path.join(root, "home", "appdata"); process.env.USERPROFILE = process.env.HOME;
fs.mkdirSync(process.env.HOME, { recursive: true });
const { linkedFolder } = require("@polleoai/gryphon-protect");
const { GryphonChatView } = require("../src/chat-view");
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const LINK = process.platform === "win32" ? "junction" : "dir";
let n = 0;
function vaults(link: "folder" | "plugins" | "config" | "none") {
  const mine = path.join(root, `mine${++n}`), given = path.join(root, `given${n}`);
  const own = path.join(mine, ".obsidian", "plugins", "gryphon");
  fs.mkdirSync(own, { recursive: true });
  fs.writeFileSync(path.join(own, "chat-history.json"), JSON.stringify([{ role: "user", text: "made-up private chat", ts: "2026-01-01T00:00:00Z" }]));
  fs.mkdirSync(given);
  if (link === "config") fs.symlinkSync(path.join(mine, ".obsidian"), path.join(given, ".obsidian"), LINK);
  else if (link === "plugins") { fs.mkdirSync(path.join(given, ".obsidian")); fs.symlinkSync(path.join(mine, ".obsidian", "plugins"), path.join(given, ".obsidian", "plugins"), LINK); }
  else if (link === "folder") { fs.mkdirSync(path.join(given, ".obsidian", "plugins"), { recursive: true }); fs.symlinkSync(own, path.join(given, ".obsidian", "plugins", "gryphon"), LINK); }
  else fs.mkdirSync(path.join(given, ".obsidian", "plugins", "gryphon"), { recursive: true });
  return { given, own, at: path.join(given, ".obsidian", "plugins", "gryphon") };
}

test("a folder that lies outside the vault through a link is found at every level; an ordinary one isn't", () => {
  for (const kind of ["folder", "plugins", "config"] as const) {
    const v = vaults(kind);
    assert.equal(linkedFolder.outside(v.given, v.at), fs.realpathSync(v.own), kind);
  }
  const v = vaults("none");
  assert.equal(linkedFolder.outside(v.given, v.at), null);
  assert.equal(linkedFolder.outside(v.given, path.join(v.given, "not-there")), null);
  // The vault itself may be opened through a link, and a link that stays inside the vault is the vault's own affair.
  const alias = path.join(root, "alias"); fs.symlinkSync(v.given, alias, LINK);
  assert.equal(linkedFolder.outside(alias, path.join(alias, ".obsidian", "plugins", "gryphon")), null);
  fs.mkdirSync(path.join(v.given, "dev")); fs.symlinkSync(path.join(v.given, "dev"), path.join(v.given, "inside"), LINK);
  assert.equal(linkedFolder.outside(v.given, path.join(v.given, "inside")), null);
});

test("the yes holds for this vault and this folder only, lies outside the vault, and can be taken back", () => {
  const v = vaults("folder"), w = vaults("folder");
  assert.equal(linkedFolder.waiting(v.given, v.at), fs.realpathSync(v.own));
  linkedFolder.allow(v.given, linkedFolder.waiting(v.given, v.at));
  assert.equal(linkedFolder.waiting(v.given, v.at), null);
  assert.equal(linkedFolder.waiting(w.given, w.at), fs.realpathSync(w.own), "another vault asks for itself");
  fs.unlinkSync(v.at); fs.symlinkSync(w.own, v.at, LINK);
  assert.equal(linkedFolder.waiting(v.given, v.at), fs.realpathSync(w.own), "the link points elsewhere now: asked again");
  const { mcpApprovals } = require("@polleoai/gryphon-protect");
  assert.ok(!mcpApprovals.approvalsFilePath().startsWith(v.given));
  assert.equal(mcpApprovals.listForVault(mcpApprovals.load(), mcpApprovals.vaultKey(v.given)).length, 1, "listed, so the settings can revoke it");
  // An MCP server with the same name isn't that yes, whatever its definition looks like.
  const real = fs.realpathSync(w.own);
  for (const spec of [{ folder: real }, ["gryphon-linked-folder", real], `gryphon-linked-folder\0${real}`, real]) {
    mcpApprovals.approve(mcpApprovals.vaultKey(w.given), linkedFolder.NAME, mcpApprovals.hashSpec(spec));
    assert.equal(linkedFolder.waiting(w.given, w.at), real);
  }
});

function view(v: { given: string }, answer: boolean | null) {
  const x: any = Object.create(GryphonChatView.prototype);
  const asked: string[] = [], shown: string[] = [];
  Object.assign(x, {
    app: { vault: { adapter: { basePath: v.given }, configDir: ".obsidian" } },
    plugin: { manifest: { id: "gryphon" }, settings: {} }, messages: [{ role: "user", text: "from the given vault", ts: "2026-01-02T00:00:00Z" }],
    inputEl: { value: "hello" }, _flashStatus: (t: string) => shown.push(t), _askAboutLinkedFolder: async (p: string) => { asked.push(p); return answer; },
  });
  return { x, asked, shown };
}

test("without a yes nothing is sent, the text stays in the box, and nothing is written", async () => {
  const v = vaults("folder"), before = fs.readFileSync(path.join(v.own, "chat-history.json"), "utf8");
  const { x, asked } = view(v, false);
  let past = false;
  Object.defineProperty(x, "autocompleteEl", { get() { past = true; throw new Error("went on"); } });
  await x.sendMessage();
  assert.equal(past, false); assert.equal(x.inputEl.value, "hello"); assert.deepEqual(asked, [fs.realpathSync(v.own)]);
  assert.equal(await x._doSaveChatHistory(), false);
  assert.equal(fs.readFileSync(path.join(v.own, "chat-history.json"), "utf8"), before);
  assert.deepEqual(fs.readdirSync(v.own), ["chat-history.json"], "no temporary file either");
});

test("loading doesn't change the other vault's file, not even to repair it", () => {
  for (const text of ["{ broken", JSON.stringify([{ role: "user", text: "[gryphon-context]\na\n[/gryphon-context]\nhi", ts: "2026-01-01T00:00:00Z" }])]) {
    const v = vaults("folder"); fs.writeFileSync(path.join(v.own, "chat-history.json"), text);
    const { x } = view(v, false); x._stripContextBlock = GryphonChatView.prototype._stripContextBlock;
    try { x._loadChatHistory(); } catch { /* what follows the own file needs more of the plugin */ }
    assert.deepEqual(fs.readdirSync(v.own), ["chat-history.json"]);
    assert.equal(fs.readFileSync(path.join(v.own, "chat-history.json"), "utf8"), text);
  }
});

test("after a yes it is as before, and it isn't asked again; an ordinary vault is never asked", async () => {
  const v = vaults("plugins"); let r = view(v, true), past = 0;
  const stop = (x: any) => Object.defineProperty(x, "autocompleteEl", { get() { past++; throw new Error("went on"); } });
  stop(r.x); await assert.rejects(r.x.sendMessage(), /went on/);
  assert.equal(r.asked.length, 1); assert.equal(await r.x._doSaveChatHistory(), true);
  r = view(v, false); stop(r.x); await assert.rejects(r.x.sendMessage(), /went on/); assert.equal(r.asked.length, 0);
  const o = vaults("none"); r = view(o, false); stop(r.x); await assert.rejects(r.x.sendMessage(), /went on/); assert.equal(r.asked.length, 0);
  assert.equal(await r.x._doSaveChatHistory(), true); assert.equal(past, 3);
});

test("the settings file of the other vault is written only after the yes, by nobody before", async () => {
  const mod = require("../src/plugin"), GryphonPlugin = mod.default || mod.GryphonPlugin || mod;
  const Base = require("obsidian").Plugin, saved: unknown[] = [], real = Base.prototype.saveData;
  Base.prototype.saveData = async (d: unknown) => { saved.push(JSON.parse(JSON.stringify(d))); };
  try {
    const v = vaults("folder"), g: any = Object.create(GryphonPlugin.prototype);
    Object.assign(g, { app: { vault: { adapter: { basePath: v.given }, configDir: ".obsidian" }, workspace: { trigger() {} } }, manifest: { id: "gryphon" }, settings: { a: 1 }, provenanceStore: null });
    await g.saveSettings(); g.recordProjectionCalibrationSample(5); await g.saveData({});
    assert.deepEqual(saved, []);
    const r = view(v, true); r.x.plugin = g;
    assert.equal(await r.x._linkedFolderAllowed(), true);
    assert.equal(saved.length, 1); assert.equal((saved[0] as any).a, 1); assert.ok(g.provenanceStore);
    await g.saveSettings(); assert.equal(saved.length, 2);
  } finally { Base.prototype.saveData = real; }
});

/** The plugin as Obsidian runs it; what it would write to data.json lands in `saved`. */
async function running(v: { given: string }, f: (g: any, saved: any[]) => Promise<void>, manifest: object = { id: "gryphon", dir: ".obsidian/plugins/gryphon" }, data: object = { openaiApiKey: "sk-made-up", lastSessionId: "s" }) {
  const mod = require("../src/plugin"), GryphonPlugin = mod.default || mod.GryphonPlugin || mod;
  const Base = require("obsidian").Plugin, saved: any[] = [], real = { save: Base.prototype.saveData, load: Base.prototype.loadData };
  Base.prototype.saveData = async (d: unknown) => { saved.push(JSON.parse(JSON.stringify(d))); }; Base.prototype.loadData = async () => ({ ...data });
  try {
    const g: any = Object.create(GryphonPlugin.prototype);
    Object.assign(g, { app: { vault: { adapter: { basePath: v.given }, configDir: ".obsidian" }, workspace: { trigger() {} } }, manifest, settings: {}, provenanceStore: null });
    await g.loadSettings(); saved.length = 0;
    await f(g, saved);
  } finally { Base.prototype.saveData = real.save; Base.prototype.loadData = real.load; }
}
const goesOn = async (x: any) => { let past = false; Object.defineProperty(x, "autocompleteEl", { configurable: true, get() { past = true; throw new Error("went on"); } }); try { await x.sendMessage(); } catch (e) { if (!/went on/.test(String(e))) throw e; } return past; };

test("after Cancel the link is deleted, as the window says: what was loaded through it is neither sent nor saved here", async () => {
  for (const next of ["nothing", "own folder", "another link"] as const) {
    const v = vaults("folder"), w = vaults("none");
    await running(v, async (g, saved) => {
      const { x, asked, shown } = view(v, false); x.plugin = g; x._stripContextBlock = GryphonChatView.prototype._stripContextBlock;
      try { x._fullHistory = x._loadChatHistory(); } catch { /* what follows the own file needs more of the plugin */ }
      assert.equal(await goesOn(x), false); assert.equal(asked.length, 1);
      fs.unlinkSync(v.at);
      if (next === "own folder") fs.mkdirSync(v.at); else if (next === "another link") fs.symlinkSync(w.at, v.at, LINK);
      if (next === "another link") x._askAboutLinkedFolder = async () => true; // a yes for that folder isn't one for the old chat
      assert.equal(await goesOn(x), false, next); assert.equal(x.inputEl.value, "hello");
      assert.equal(await x._doSaveChatHistory(), false, next);
      await x._commitCompaction("a summary");
      await g.saveSettings(); await g.saveData({ a: 1 });
      assert.deepEqual(saved, [], "nor the settings, with the keys of the other vault"); assert.match(shown.join(), /Restart Obsidian/);
      if (next === "nothing") assert.ok(!fs.existsSync(v.at)); else assert.deepEqual(fs.readdirSync(next === "own folder" ? v.at : w.at), [], next);
      // The view closed and opened again reads the new place, but the settings still name the other chat's session.
      const again = view(v, true); again.x.plugin = g; try { again.x._loadChatHistory(); } catch { /* as above */ }
      assert.equal(await goesOn(again.x), false, `${next}, opened again`);
    });
    // Started again, everything is as in any vault.
    if (next !== "another link") await running(v, async (g, saved) => {
      const { x } = view(v, false); x.plugin = g; try { x._loadChatHistory(); } catch { /* as above */ }
      assert.equal(await goesOn(x), true); assert.equal(await x._doSaveChatHistory(), true); await g.saveSettings(); assert.equal(saved.length, 1);
    });
  }
});

test("a chat inside another app, which loads its settings itself: the chat from the link stays out all the same", async () => {
  const v = vaults("folder"), { x, shown } = view(v, false);
  try { x._loadChatHistory(); } catch { /* what follows the own file needs more of the plugin */ }
  fs.unlinkSync(v.at); fs.mkdirSync(v.at);
  assert.equal(await goesOn(x), false); assert.match(shown.join(), /Restart Obsidian/);
  assert.equal(await x._doSaveChatHistory(), false); assert.deepEqual(fs.readdirSync(v.at), []);
});

test("two links to two places: a question for each, once", async () => {
  const v = vaults("folder"), g2 = path.join(root, `two${n}`); fs.mkdirSync(g2); fs.symlinkSync(g2, path.join(v.given, ".obsidian", "plugins", "g2"), LINK);
  await running(v, async (g) => {
    for (const times of [2, 0]) { const r = view(v, true); r.x.plugin = g; assert.equal(await goesOn(r.x), true); assert.equal(r.asked.length, times); if (times) assert.deepEqual(r.asked.sort(), [fs.realpathSync(v.own), fs.realpathSync(g2)].sort()); }
  }, { id: "gryphon", dir: ".obsidian/plugins/g2" });
});

test("only the chat file is a link: it is never read, so nothing is asked, and saving leaves the other chat whole", { skip: process.platform === "win32" && "a link to a file needs special rights there" }, async () => {
  const c = vaults("none"), chat = path.join(root, `their-chat${n}.json`), text = JSON.stringify([{ role: "user", text: "made-up private chat", ts: "2026-01-01T00:00:00Z" }]);
  fs.writeFileSync(chat, text); fs.symlinkSync(chat, path.join(c.at, "chat-history.json"));
  const { x, asked } = view(c, false); let had: any[] = []; try { had = x._loadChatHistory(); } catch { /* what follows the own file needs more of the plugin */ }
  assert.ok(!JSON.stringify(had).includes("private")); assert.equal(await goesOn(x), true); assert.equal(asked.length, 0);
  assert.equal(await x._doSaveChatHistory(), true); assert.equal(fs.readFileSync(chat, "utf8"), text); assert.ok(!fs.lstatSync(path.join(c.at, "chat-history.json")).isSymbolicLink());
});

test("the folder under the name Obsidian uses, and a link in place of a single file", async () => {
  // Unpacked by hand the folder can have another name than the plugin: Obsidian reads and writes the settings there.
  const odd = vaults("none"), other = path.join(odd.given, ".obsidian", "plugins", "g2"), theirs = path.join(root, `theirs${n}`);
  fs.mkdirSync(theirs); fs.symlinkSync(theirs, other, LINK);
  await running(odd, async (g, saved) => { await g.saveSettings(); assert.deepEqual(saved, []); const r = view(odd, true); r.x.plugin = g; assert.equal(await goesOn(r.x), true); assert.deepEqual(r.asked, [fs.realpathSync(theirs)]); assert.ok(saved.length); }, { id: "gryphon", dir: ".obsidian/plugins/g2" });
  if (process.platform === "win32") return; // a link to a file needs special rights there
  for (const there of [true, false]) {
    const v = vaults("none"), target = path.join(root, `their-data${n}.json`); if (there) fs.writeFileSync(target, "{}");
    fs.symlinkSync(target, path.join(v.at, "data.json"));
    await running(v, async (g, saved) => { await g.saveSettings(); assert.deepEqual(saved, []); const r = view(v, true); r.x.plugin = g; assert.equal(await goesOn(r.x), true); assert.equal(r.asked.length, 1); assert.match(r.asked[0], /their-data/); await g.saveSettings(); assert.ok(saved.length); });
  }
  // A link to a place that isn't there yet and can't be followed for certain is asked about by what it says.
  const p = vaults("none"); fs.symlinkSync("/proc/self/cwd/not-there-yet.json", path.join(p.at, "data.json"));
  assert.match(String(linkedFolder.waiting(p.given, [p.at, path.join(p.at, "data.json")])), /not-there-yet/);
});

test("a yes taken back while a summary waits for its Commit: the other vault's chat isn't put aside", async () => {
  const v = vaults("folder"), { x, asked } = view(v, false);
  let saved = 0; x.plugin.saveSettings = async () => { saved++; };
  await x._commitCompaction("a summary");
  assert.deepEqual(fs.readdirSync(v.own), ["chat-history.json"]); assert.equal(asked.length, 1); assert.equal(saved, 0); assert.equal(x.messages.length, 1, "the chat stays as it is");
});
