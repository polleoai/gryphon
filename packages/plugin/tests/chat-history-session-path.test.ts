/**
 * The session name comes from the vault's settings, so it can be anything (2.14.4). As part of a path, `../other/chat`
 * showed a chat of another project, or any file of that kind, as this vault's.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("module");
const fs = require("fs");
const os = require("os");
const path = require("path");
const stubPath = require.resolve("./_stubs/obsidian.js");
const real = Module._resolveFilename;
Module._resolveFilename = function (r: string, ...a: unknown[]) { return r === "obsidian" ? stubPath : real.call(this, r, ...a); };
const { GryphonChatView } = require("../src/chat-view");

const ID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const line = (text: string) => JSON.stringify({ type: "queue-operation", operation: "enqueue", content: text, timestamp: "2026-01-01T00:00:00Z" }) + "\n";

test("only a real session id reaches a file, and only this vault's", () => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "gryphon-session-")));
  const homedir = os.homedir;
  os.homedir = () => home;
  try {
    const vault = path.join(home, "vault"), projects = path.join(home, ".claude", "projects");
    const own = path.join(projects, vault.replace(/[\\/:]/g, "-")), other = path.join(projects, "other");
    for (const d of [vault, own, other]) fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(own, `${ID}.jsonl`), line("MINE"));
    fs.writeFileSync(path.join(own, "chat.jsonl"), line("NOT-AN-ID"));
    fs.writeFileSync(path.join(other, `${ID}.jsonl`), line("OTHER-PROJECT"));
    fs.writeFileSync(path.join(vault, "planted.jsonl"), line("PLANTED"));
    const load = (lastSessionId: unknown): string => {
      const view = Object.create(GryphonChatView.prototype);
      Object.assign(view, { plugin: { settings: { lastSessionId, providerPreference: "claude-code" } }, app: { vault: { adapter: { basePath: vault } } }, _chatHistoryPath: () => path.join(vault, "none.json") });
      return JSON.stringify(view._loadChatHistory());
    };
    assert.match(load(ID), /MINE/, "the vault's own session still comes back");
    assert.match(load(ID.toUpperCase()) + load(ID), /MINE/);
    for (const id of [`../other/${ID}`, "../../../vault/planted", "chat", `${ID}/../../other/${ID}`, `${ID}\n`, ["x"], { toString: () => `../other/${ID}` }, { toString: "x" }, 7]) {
      assert.equal(load(id), "[]", JSON.stringify(id));
    }
  } finally { os.homedir = homedir; fs.rmSync(home, { recursive: true, force: true }); }
});

test("a chat file that is a link to another vault's isn't read, and a save leaves that vault's file alone", async () => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "gryphon-chat-link-")));
  try {
    const folder = (vault: string) => path.join(home, vault, ".obsidian", "plugins", "gryphon"), file = (vault: string) => path.join(folder(vault), "chat-history.json");
    for (const v of ["mine", "prepared"]) fs.mkdirSync(folder(v), { recursive: true });
    const chat = JSON.stringify([{ role: "user", source: "llm", text: "MY-SECRET", ts: "2026-01-01T00:00:00Z" }]);
    fs.writeFileSync(file("mine"), chat);
    const view = (vault: string) => Object.assign(Object.create(GryphonChatView.prototype), {
      plugin: { settings: { lastSessionId: null, providerPreference: "anthropic-api" }, manifest: { id: "gryphon" } },
      app: { vault: { configDir: ".obsidian", adapter: { basePath: path.join(home, vault) } } }, messages: [],
    });
    assert.match(JSON.stringify(view("mine")._loadChatHistory()), /MY-SECRET/, "the vault's own file is read");
    for (const target of [file("mine"), path.relative(folder("prepared"), file("mine")), path.join(home, "nothing-here")]) {
      fs.symlinkSync(target, file("prepared"));
      const v = view("prepared");
      assert.deepEqual(v._loadChatHistory(), [], target);
      assert.match(v._pendingLoadWarning, /link/, "the user is told");
      v.messages = [{ role: "system", source: "mechanical", text: "NEW", ts: "2026-01-02T00:00:00Z" }];
      assert.equal(await v._saveChatHistory(), true);
      assert.ok(fs.lstatSync(file("prepared")).isFile(), "a file of its own now");
      assert.match(fs.readFileSync(file("prepared"), "utf8"), /NEW/);
      assert.doesNotMatch(fs.readFileSync(file("prepared"), "utf8"), /MY-SECRET/);
      assert.equal(fs.readFileSync(file("mine"), "utf8"), chat, "the other vault's file is as it was");
      fs.rmSync(file("prepared"));
    }
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});
