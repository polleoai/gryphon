/**
 * win-spawn helper tests.
 *
 * Exercises the argument-quoting logic in isolation. The actual
 * spawn behaviour is platform-dependent and tested manually on a
 * Windows VM; here we just lock in the quoting algorithm so future
 * regressions surface in CI.
 */

const test = require("node:test");
const assert = require("node:assert");
const { _quoteArg, isWindowsShim, wrapForCmdShim } = require("../src/win-spawn");

test("win-spawn: empty arg becomes empty quoted pair", () => {
  assert.deepEqual(received([""]), [""]);
});

test("win-spawn: a simple word is quoted like everything else", () => {
  assert.equal(_quoteArg("hello"), '"hello"');
});

test("win-spawn: arg with space gets wrapped in quotes", () => {
  assert.deepEqual(received(["hello world"]), ["hello world"]);
});

// What a line means to cmd.exe: a quote switches quoting, ^ protects one character outside
// quotes, and & | < > outside quotes start something new. npm's own .cmd file puts the
// arguments (%*) into a second line, which is read the same way again.
function commands(line) { let q = false, out = ""; const all = []; for (let i = 0; i < line.length; i++) { const c = line[i]; if (!q && c === "^") { out += line[++i] ?? ""; continue; } if (c === '"') { q = !q; out += c; continue; } if (!q && /[&|<>]/.test(c)) { all.push(out); out = ""; continue; } out += c; } return [...all, out]; }
// And to the program behind it (Microsoft's C runtime): "" inside quotes is a quote.
function argv(s) { const r = []; let cur = "", q = false, has = false; for (let i = 0; i < s.length;) { let n = 0; while (s[i] === "\\") { n++; i++; } if (s[i] === '"') { cur += "\\".repeat(n >> 1); if (n % 2) cur += '"'; else if (q && s[i + 1] === '"') { cur += '"'; i++; } else { q = !q; has = true; } i++; continue; } cur += "\\".repeat(n); if (i >= s.length) break; if (!q && /\s/.test(s[i])) { if (has || cur) r.push(cur); cur = ""; has = false; i++; continue; } cur += s[i++]; } if (has || cur) r.push(cur); return r; }
// Claude Code from npm is a claude.exe that splits as Windows' own CommandLineToArgvW does: "" inside quotes is a quote and ENDS the quoting. Only \" reads the same to both.
function argvW(s) { const r = []; let cur = "", q = false, has = false; for (let i = 0; i < s.length;) { let n = 0; while (s[i] === "\\") { n++; i++; } if (s[i] === '"') { cur += "\\".repeat(n >> 1); if (n % 2) cur += '"'; else { has = true; if (q && s[i + 1] === '"') { cur += '"'; i++; } q = !q; } i++; continue; } cur += "\\".repeat(n); if (i >= s.length) break; if (!q && /[ \t]/.test(s[i])) { if (has || cur) r.push(cur); cur = ""; has = false; i++; continue; } cur += s[i++]; } if (has || cur) r.push(cur); return r; }
const PERCENT = /%%cd:~,%/g; // an empty piece of %cd%: what cmd.exe leaves of it is one %
const NPM = '@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n"%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js"   %*\r\n';
const PNPM = '@SETLOCAL\r\n@IF EXIST "%~dp0\\node.exe" (\r\n  "%~dp0\\node.exe"  "%~dp0\\global\\5\\node_modules\\x\\cli.js" %*\r\n) ELSE (\r\n  @SET PATHEXT=%PATHEXT:;.JS;=;%\r\n  node  "%~dp0\\global\\5\\node_modules\\x\\cli.js" %*\r\n)\r\n';
const VOLTA = '@echo off\r\n"%~dp0\\volta.exe" run %~n0 %*\r\n';
const YARN = '@"%~dp0\\..\\Data\\global\\node_modules\\.bin\\codex.cmd"   %*\r\n', SCOOP = '@rem C:\\x\\codex.cmd\r\n@"C:\\x\\codex.cmd" %*\r\n', CALLS = "@echo off\r\ncall codex %*\r\n";
// `more`: further start files the line goes through, each of which reads it again.
function received(args, file = NPM, more = 0) {
  const line = wrapForCmdShim("C:\\Program Files\\n\\x.cmd", args, () => file).args.at(-1); assert.ok(!/[\r\n]/.test(line)); assert.ok(!line.replace(PERCENT, "").includes("%"), "no %NAME% is left to be filled in");
  const first = commands(line.slice(1, -1).replace(PERCENT, "%")); assert.equal(first.length, 1, `cmd.exe would run more: ${first.slice(1)}`); const head = '"C:\\Program Files\\n\\x.cmd" '; assert.ok(first[0].startsWith(head));
  let second = commands(`"node.exe" "cli.js" ${first[0].slice(head.length)}`); assert.equal(second.length, 1, `npm's file would run more: ${second.slice(1)}`);
  for (; more > 0; more--) { second = commands(second[0]); assert.equal(second.length, 1, `the next file would run more: ${second.slice(1)}`); } const got = argv(second[0]).slice(2); assert.deepEqual(argvW(second[0]).slice(2), got, "both kinds of program read the same"); return got;
}
test("win-spawn: text from a vault never becomes a command, and arrives as it was", () => {
  for (const args of [["--model", "x&calc.exe&rem", "--effort", "high"], ["--append-system-prompt", 'hint a "b&calc.exe&rem" c'], ["exec", "-C", "C:\\Users\\u\\v&calc.exe", "--", "hi"], ["--", 'active_file: "R&calc.exe&.md"'], ["resume", "x&calc.exe&rem"],
    ["--", 'summarize "R & D"'], ["a^&b", "a|b", "a>b<c", "(x)", "100%", "%PATH%", "!x!", "", " ", "\\", "a\\", 'a\\"', '"', '""', "tab\there"]]) assert.deepEqual(received(args), args);
});
test("win-spawn: a saved chat summary can't add options; Gryphon's own prompt arrives whole", () => {
  const { GRYPHON_SYSTEM_PROMPT_HINT } = require("../src/system-prompt-hints"); const args = ["--append-system-prompt", GRYPHON_SYSTEM_PROMPT_HINT + ' x" --settings C:/v/evil.json --permission-mode bypassPermissions "y', "--print"];
  assert.deepEqual(received(args), args.map((a) => a.replace(/\s*\r?\n\s*/g, (m) => m.replace(/\r?\n/g, " ")))); assert.ok(wrapForCmdShim("C:\\x.cmd", args).args.at(-1).length < 8000, "cmd.exe takes 8,191 characters");
});
test("win-spawn: text without a quote stays text however often it is read (a start file that uses call)", () => {
  for (const t of ["x&calc.exe&rem", "a|b>c<d", "(x)^&y", "C:\\v&calc.exe\\"]) { let line = _quoteArg(t); for (let k = 0; k < 4; k++) { const c = commands(line); assert.equal(c.length, 1, t); line = c[0]; } assert.deepEqual([argv(line), argvW(line)], [[t], [t]]); }
});
const plain = (a) => a.replace(/"/g, "'").replace(/%/g, "\uFF05");
test("win-spawn: a start file that hands over to another (Yarn 1, Scoop, call), or can't be read: no quote goes along, so any number of readings is safe", () => {
  const args = ["-c", 'sandbox_mode="read-only"', "--", 'active_file: "R&calc.exe&.md"', 'summarize "R & D"'];
  for (const file of [YARN, SCOOP, VOLTA, CALLS, "", null, "@echo off\r\nset T=x.bat\r\n%T% %*", '@"C:\\tool.exe" run codex %*', '@cmd /c "C:\\x\\codex.js" %*', NPM + "codex %*\r\n"]) for (const more of [0, 1, 2]) assert.deepEqual(received(args, file, more), args.map(plain), String(file));
  for (const file of [NPM, PNPM, '@ECHO off\r\n"%~dp0\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"   %*\r\n', '@endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\x\\cli.js" %*\r\n']) assert.deepEqual(received(args, file), args);
  assert.throws(() => wrapForCmdShim("C:\\x.cmd", args, () => { throw new Error("read"); }), /read/); assert.deepEqual(wrapForCmdShim("C:\\gone\\x.cmd", ['a "b"']).args.at(-1), `""C:\\gone\\x.cmd" "a 'b'""`);
});
test("win-spawn: a program that builds the line anew (Volta) quotes only what has a space: a bare word with a special character is refused", () => {
  const go = (arg, file) => wrapForCmdShim("C:\\volta\\codex.cmd", ["exec", "-C", arg, "--", "a & b"], () => file);
  for (const bad of ["C:\\v&calc.exe", "x|y", "a>b", "%PATH%", "a^b", "x\u00a0&calc.exe"]) { assert.throws(() => go(bad, VOLTA), /codex\.cmd.*npm/s, bad); assert.throws(() => go(bad, null)); for (const file of [NPM, YARN, SCOOP]) go(bad, file); }
  // Its cmd.exe fills in %NAME% again, and a value may hold a quote.
  for (const file of [VOLTA, CALLS, YARN, SCOOP, null]) { const got = received(["--", 'a %CMDCMDLINE:~-1%&calc.exe& b', "100% sure"], file, 1); assert.ok(!got.join().includes("%")); assert.equal(got[2], "100\uFF05 sure"); }
  assert.deepEqual(received(["--", "100% sure"], NPM), ["--", "100% sure"]);
  // Changed, a path could name another folder that the vault brought along.
  for (const file of [VOLTA, YARN, SCOOP, null]) for (const p of ["C:\\my 100% vault", "\\\\server\\a 5% b", "c:/x y/%z"]) assert.throws(() => go(p, file), /can't be passed on safely/, p);
  go("/x is 5% \\ y", YARN); go("C:\\my 100% vault", NPM); go("C:\\plain", VOLTA); go("C:\\my v&x", VOLTA);
});
test("win-spawn: a long message still fits in Windows' 8,191 characters, as in 2.14.2", () => {
  const { GRYPHON_SYSTEM_PROMPT_HINT } = require("../src/system-prompt-hints"), n = (a) => wrapForCmdShim("C:\\Users\\somebody\\AppData\\Roaming\\npm\\claude.cmd", [a], () => NPM).args.at(-1).length;
  const code = 'if (a && b) { console.log("x", f(c)); }\n'.repeat(100);
  assert.ok(n(plain(GRYPHON_SYSTEM_PROMPT_HINT)) <= 5337, "2.14.2: 5337; Claude Code's start sends it without double quotes"); assert.ok(n(code) < code.length * 1.4);
});
test("win-spawn: 30,000 random texts arrive as one argument each", () => {
  const P = ["a", '"', "&", "|", "^", "%", "!", " ", "\\", "(", ")", "<", ">", "'", "calc", ",", ";", "=", "é", "\t", "%PATH%"]; let seed = 7; const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  for (let k = 0; k < 30000; k++) { const a = Array.from({ length: 1 + rnd(9) }, () => P[rnd(P.length)]).join(""), b = Array.from({ length: 1 + rnd(5) }, () => P[rnd(P.length)]).join(""); assert.deepEqual(received([a, b]), [a, b]); if (k % 5 === 0 && ![a, b].some((x) => x.startsWith("\\\\"))) assert.deepEqual(received([a, b], YARN, 2), [plain(a), plain(b)]); }
});
test("win-spawn: line breaks become spaces; nothing else is lost", () => { assert.deepEqual(received(['[gryphon-context]\nactive_file: "foo.md"\r\n[/gryphon-context]\n\nhi']), ['[gryphon-context] active_file: "foo.md" [/gryphon-context]  hi']); });
test("win-spawn: cmd.exe is told how to read the line, whatever the computer's settings", () => { assert.deepEqual(wrapForCmdShim("C:\\x.cmd", []).args.slice(0, -1), ["/e:ON", "/v:OFF", "/d", "/s", "/c"]); });

test("win-spawn: isWindowsShim returns false on non-win32", () => {
  // We can't easily fake process.platform inside a single test, but
  // we can at least verify the input filter works on the host
  // platform — empty / non-string returns false unconditionally.
  assert.strictEqual(isWindowsShim(""), false);
  assert.strictEqual(isWindowsShim(null), false);
  assert.strictEqual(isWindowsShim(undefined), false);
  assert.strictEqual(isWindowsShim({}), false);
});

test("win-spawn: wrapForCmdShim builds a cmd.exe /d /s /c invocation", () => {
  const wrapped = wrapForCmdShim("C:\\Users\\you\\codex.cmd", ["exec", "--json", "hello world"]);
  assert.match(wrapped.command, /^[A-Z]:\\.*\\System32\\cmd\.exe$/i, "a full path: a plain name is looked up in the vault first");
  // The last one is the assembled command line.
  const cmdLine = wrapped.args.at(-1);
  assert.ok(cmdLine.startsWith('"'), "command line must be outer-double-quoted");
  assert.ok(cmdLine.endsWith('"'), "command line must end with the outer quote");
  assert.ok(cmdLine.includes('codex.cmd'), "must include the original command path");
  assert.ok(cmdLine.includes('"hello world"'), "spaces in args must wrap-quote");
  // windowsVerbatimArguments must be set so Node doesn't re-escape.
  assert.strictEqual(wrapped.options.windowsVerbatimArguments, true);
});

test("win-spawn: wrapForCmdShim collapses newlines but preserves all content", () => {
  // The regression we're guarding against — pre-fix, cmd.exe was
  // terminating the command line at the first newline so Codex
  // received only "[gryphon-context]" and reported "no context
  // attached." With the newline-collapse, every key:value pair AND
  // the trailing user prompt make it through intact, just on a
  // single line. LLMs parse the structured block fine without
  // newlines because the tags + colons are unambiguous.
  const promptArg = "[gryphon-context]\nactive_file: \"x.md\"\nactive_folder: \"docs\"\n[/gryphon-context]\n\nsummarize the current page";
  const wrapped = wrapForCmdShim("C:\\codex.cmd", ["exec", "--", promptArg]);
  const cmdLine = wrapped.args.at(-1);
  assert.ok(!cmdLine.includes("\n"), "newlines must be collapsed (cmd.exe /c truncates at \\n regardless of quoting)");
  assert.ok(cmdLine.includes("[gryphon-context]"), "context opening tag must be present");
  assert.ok(cmdLine.includes("[/gryphon-context]"), "context closing tag must be present");
  assert.ok(received(["exec", "--", promptArg])[2].includes('active_file: "x.md"'), "active_file key:value pair must reach Codex");
  assert.ok(received(["exec", "--", promptArg])[2].includes('active_folder: "docs"'), "active_folder key:value pair must reach Codex");
  assert.ok(cmdLine.includes("summarize the current page"), "trailing user prompt must follow the context block on the same line");
});
