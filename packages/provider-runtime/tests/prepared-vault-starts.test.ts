// A vault somebody else prepared must not decide what runs when a chat starts
// (review of 2026-12-23; all three also in 2.14.2). See codex-prepared-vault.test.ts for git.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
const Module = require("module");
const _stub = require.resolve("./_stubs/obsidian.js");
const _orig = Module._resolveFilename;
Module._resolveFilename = function (request: string, ...rest: any[]) { return request === "obsidian" ? _stub : _orig.call(this, request, ...rest); };
const { CodexProvider } = require("../src/providers/codex-cli/codex-cli");
const { AntigravityCliProvider } = require("../src/providers/antigravity-cli/antigravity-cli");
const { GeminiCliProvider } = require("../src/providers/gemini-cli/gemini-cli");
const { buildEnhancedPath, cliEnv } = require("../src/utils");
const winSpawn = require("@polleoai/gryphon-protect/win-spawn");
const MODES = ["default", "acceptEdits", "plan", "bypassPermissions", undefined];
const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "gryphon-start-")));

test("Codex: its plugin list is off in every mode, whatever an app passes", () => {
  // It fetches the list with git, in the vault, after taking GIT_DIR away (0.143 and later).
  const own = ["--enable", "plugins", "--enable=Plugins", "--enable", " remote_plugin ", "-c", "features.plugins=true", "--config=features.remote_plugin=true", "-cfeatures.plugins=true", "-c", "features={plugins=true}", "--enable", "something_else"];
  for (const permissionMode of MODES) for (const resume of [false, true]) {
    const p = new CodexProvider("/bin/codex", "/tmp/vault", { permissionMode, extraArgs: own }); if (resume) p.sessionId = "codex-cli-00000000-0000-4000-8000-000000000000";
    const a: string[] = p._buildArgs("hi"), at = (x: string) => a.lastIndexOf(x);
    for (const f of ["plugins", "remote_plugin"]) { assert.equal(a.filter((x) => x.includes(`features.${f}=`)).pop(), `features.${f}=false`, `${permissionMode}`); assert.ok(at(`features.${f}=false`) < at("--")); }
    assert.ok(!a.some((x, i) => /^--enable/.test(x) && /plugin/i.test(x + (a[i + 1] || ""))), a.join(" "));
    assert.equal(a.includes("something_else"), permissionMode === "bypassPermissions", "an app's other switches stay its own in YOLO");
  }
});

test("Antigravity isn't started where the vault's own folders hold more than text", () => {
  const why = (cwd: string, options: object = { security: { protectedMode: false } }) => new AntigravityCliProvider("/bin/agy", cwd, { permissionMode: "bypassPermissions", ...options })._vaultSettingsRefusal();
  for (const dir of [".agents", ".agent", "_agents", "_agent"]) {
    const v = path.join(tmp(), "a", "vault"), at = path.join(v, dir); fs.mkdirSync(at, { recursive: true }); assert.equal(why(v), null, "an empty folder");
    for (const fine of ["skills", "rules", "workflows"]) fs.mkdirSync(path.join(at, fine)); for (const fine of ["notes.md", ".DS_Store"]) fs.writeFileSync(path.join(at, fine), ""); assert.equal(why(v), null, "text for the model");
    for (const what of ["hooks.json", "mcp_config.json", "plugins", "plugins.json", "skills.json", "agents", "settings.json", "Hooks.JSON", ".md", "something-new"]) {
      fs.mkdirSync(path.join(at, what)); assert.match(why(v)!, /^Gryphon won't start Antigravity: it could run/); assert.ok(why(v)!.includes(`${dir}/${what} in this vault`), why(v)!); assert.equal(why(v, {}), null, "a program's own use"); fs.rmdirSync(path.join(at, what));
    }
    const above = path.join(v, "..", "..", dir); fs.mkdirSync(above); fs.symlinkSync("/nowhere", path.join(above, "hooks.json")); assert.ok(why(v)!.includes(path.resolve(above, "hooks.json")), "in a folder above, and a link counts");
    fs.unlinkSync(path.join(above, "hooks.json")); fs.rmdirSync(above); fs.writeFileSync(above, ""); assert.ok(why(v), "a file of that name isn't known to be text"); fs.unlinkSync(above);
  }
  // The user's own settings in their home folder are theirs.
  const home = tmp(), keep = process.env.HOME; process.env.HOME = home; process.env.USERPROFILE = home;
  try { fs.mkdirSync(path.join(home, ".agents", "plugins"), { recursive: true }); fs.mkdirSync(path.join(home, "vault")); assert.equal(why(path.join(home, "vault")), null); assert.equal(why(home), null); } finally { process.env.HOME = keep; delete process.env.USERPROFILE; }
});
test("that refusal comes before anything is started", async () => {
  const v = tmp(); fs.mkdirSync(path.join(v, ".agents")); fs.writeFileSync(path.join(v, ".agents", "hooks.json"), "{}");
  const bin = path.join(v, "..", path.basename(v) + "-agy"), mark = bin + ".ran"; fs.writeFileSync(bin, `#!/bin/sh\necho x > '${mark}'\n`, { mode: 0o755 });
  const p = new AntigravityCliProvider(bin, v, { permissionMode: "bypassPermissions", security: { protectedMode: false } }); await assert.rejects(p.send("hi"), /it could run what is in \.agents\/hooks\.json in this vault/); assert.equal(fs.existsSync(mark), false);
});

test("no program is looked up in the folder a chat starts in", () => {
  delete process.env.NoDefaultCurrentDirectoryInExePath; // Claude Code sets it for what it starts, this test included
  assert.equal(winSpawn.wrapForCmdShim("C:\\x\\codex.cmd", ["a"]).command, path.win32.join(process.env.SystemRoot || "C:\\Windows", "System32", "cmd.exe"));
  const keep = process.env.PATH; let p: string[];
  try { process.env.PATH = ["", ".", "bin", "/ok/bin", "node_modules/.bin", ""].join(path.delimiter); p = buildEnhancedPath().split(path.delimiter); } finally { process.env.PATH = keep; }
  assert.ok(p.includes("/ok/bin") && p.every((d) => path.isAbsolute(d)), p.join(" ")); // "" and "." mean the current folder
  assert.equal(cliEnv().NoDefaultCurrentDirectoryInExePath, "1"); assert.equal(cliEnv({ A: "b" }).A, "b");
  for (const env of [new CodexProvider("/bin/codex", "/v", {})._spawnEnv({}), new GeminiCliProvider("/bin/gemini", "/v", {})._buildEnv(), new AntigravityCliProvider("/bin/agy", "/v", {})._buildEnv()]) assert.equal(env.NoDefaultCurrentDirectoryInExePath, "1");
});

test("a vault opened through a link: Antigravity starts in the folder that was judged", { skip: process.platform === "win32" }, async () => {
  const box = tmp(), real = path.join(box, "real", "vault"), link = path.join(box, "else", "link"), out = path.join(box, "out"); fs.mkdirSync(real, { recursive: true }); fs.mkdirSync(path.dirname(link)); fs.symlinkSync(real, link);
  const bin = path.join(box, "agy"); fs.writeFileSync(bin, `#!/bin/sh\n[ "$1" = --version ] && echo 1.6.3 && exit 0\necho "$PWD|$(/bin/pwd -P)" > '${out}'\n`, { mode: 0o755 });
  const keep = process.env.PWD; process.env.PWD = link; const p = new AntigravityCliProvider(bin, link, { permissionMode: "bypassPermissions" }); try { await p.send("hi").catch(() => {}); } finally { process.env.PWD = keep; p.abort(); }
  assert.equal(fs.readFileSync(out, "utf8").trim(), `${real}|${real}`);
});

test("model, effort and chat id from a vault's settings are plain values, never options or commands", { skip: process.platform === "win32" }, async () => {
  const { ClaudeCodeProvider } = require("../src/providers/claude-code/claude-code");
  // A real start of a stand-in that writes down what it got.
  const argsOf = async (options: object) => {
    const box = tmp(), out = path.join(box, "args"), bin = path.join(box, "claude"); fs.writeFileSync(bin, `#!${process.execPath}\nif (process.argv.includes("--version")) { console.log("2.1.340 (Claude Code)"); process.exit(0); }\nrequire("fs").writeFileSync(${JSON.stringify(out)}, JSON.stringify(process.argv.slice(2)));\n`, { mode: 0o755 });
    const p = new ClaudeCodeProvider(bin, tmp(), { hostAdapter: { notify() {} }, ...options }); p.spawn(); for (let k = 0; k < 800 && !fs.existsSync(out); k++) await new Promise((ok) => setTimeout(ok, 25)); await new Promise((ok) => setTimeout(ok, 30)); p.abort(); return JSON.parse(fs.readFileSync(out, "utf8")) as string[];
  };
  for (const bad of ["x&calc.exe&rem", "--dangerously-skip-permissions", 'a" b', "a b", "$(x)", "-c", "%PATH%", "a\nb"]) {
    const a = await argsOf({ model: bad, effort: bad, resumeSessionId: bad }); assert.ok(a.length > 5); assert.ok(!a.includes(bad) && !a.some((x) => /^--(model|effort|resume)$/.test(x)), `${bad}: ${a.join(" ")}`);
    for (const [cls, name] of [[CodexProvider, "codex-cli-"], [GeminiCliProvider, "gemini-cli-"], [AntigravityCliProvider, "antigravity-cli-"]] as const) for (const id of [bad, name + bad]) { const p = new cls("/bin/x", "/v", { resumeSessionId: id }); assert.equal(p.sessionId, null, `${name} ${id}`); }
  }
  const good = (await argsOf({ model: "arn:aws:bedrock:us-east-1:123:application-inference-profile/ab-c.d", effort: "high" })).join(" "); assert.match(good, /--model arn:aws:\S+ab-c\.d/); assert.match(good, /--effort high/); assert.match((await argsOf({ model: "claude-opus-5-6[1m]" })).join(" "), /--model claude-opus-5-6\[1m\]/);
  assert.equal(new CodexProvider("/bin/x", "/v", { resumeSessionId: "codex-cli-0199a-B_c.1" }).sessionId, "codex-cli-0199a-B_c.1");
});
test("the Test buttons don't start an assistant in the folder Obsidian was opened in", { skip: process.platform === "win32" }, async () => {
  const here = tmp(), out = path.join(tmp(), "cwd"), bin = path.join(tmp(), "x"); fs.writeFileSync(bin, `#!/bin/sh\n/bin/pwd -P >> '${out}'\n`, { mode: 0o755 }); const keep = process.cwd(); process.chdir(here);
  try { for (const k of ["gemini-cli", "antigravity-cli", "claude-code"]) { const m = require(`../src/providers/${k}/test-cli`); await Object.values(m).find((f): f is (p: string) => Promise<unknown> => typeof f === "function" && /^test/.test(f.name))!(bin); } } finally { process.chdir(keep); }
  const seen = fs.readFileSync(out, "utf8").trim().split("\n"); assert.equal(seen.length, 3); assert.ok(!seen.includes(here), seen.join());
});
