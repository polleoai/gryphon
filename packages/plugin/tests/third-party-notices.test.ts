/**
 * main.js and THIRD-PARTY-NOTICES.md name every package from others that is
 * bundled, with its license text, and every package.json names our own license.
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const cwd = process.cwd();
const { NOTICES, LICENSE_LINE, noticesComment, REPO_ROOT } = require("../build");
const { renderNotices, licenseText, innerOf, foreignMarks } = require("../scripts/third-party-notices");
process.chdir(cwd); // build.ts moves to the repo root

const lf = (s: string) => s.replace(/\r\n/g, "\n");

test("THIRD-PARTY-NOTICES.md is what the build holds (npm run notices -w @polleoai/gryphon-plugin)", async () => {
  const { text, packages } = await renderNotices();
  assert.ok(packages.length > 10, `only ${packages.length} packages`);
  assert.equal(lf(fs.readFileSync(NOTICES, "utf8")), text);
});

test("main.js starts with our license and ends with those notices, as comments", () => {
  const main = fs.readFileSync(path.join(REPO_ROOT, "main.js"), "utf8");
  assert.ok(main.startsWith(LICENSE_LINE + "\n"), main.slice(0, 80));
  assert.ok(main.trimEnd().endsWith(noticesComment()), "the notices aren't at the end");
  assert.equal(noticesComment().indexOf("*/"), noticesComment().length - 2, "a license text ends the comment early");
});

test("code that a package copied from somebody else has its own entry", () => {
  const main = fs.readFileSync(path.join(REPO_ROOT, "main.js"), "utf8");
  for (const holder of ["Nathan LaFreniere", "2017 indgov", "2023 Promplate Dev Team", "2015 James Messinger", "2017 Samuel Reed", "Markus Kuhn", "Node.js contributors", "2019, Sideway Inc", "Microsoft Corporation"]) assert.ok(main.includes(holder), `main.js doesn't name ${holder}`);
  assert.equal(innerOf("ws", "lib/sender.js"), null);
  assert.equal(innerOf("openai", "internal/qs/stringify.mjs").name, "qs (BSD-3-Clause)");
  for (const file of ["_vendor/zod-to-json-schema/index.mjs", "dist/vendor/x.js", "third-party/y.js"]) assert.throws(() => innerOf("openai", file), /no entry/, file);
});

test("a comment that names somebody else is noticed, a specification or the package's own holder isn't", () => {
  const own = "MIT License\n\nCopyright (c) 2020 Jane Doe";
  for (const s of ["// Adapted from\n// https://github.com/somebody/thing", "/* Ported from https://example.org/x.c by A. N. Other */", "/* Copyright (c) 2019 Somebody Else */", "// Copyright 2018 Acme Corp", "// (c) BSD-3-Clause"]) {
    assert.equal(foreignMarks(s, own, false).length, 1, s);
  }
  for (const s of ["// Taken from https://datatracker.ietf.org/doc/html/rfc3986#section-3.3", "/* Copyright (c) 2020 Jane Doe <jane@example.org> */", "const f = (c) => c;", "if (toString.call(c) === x) {"]) {
    assert.deepEqual(foreignMarks(s, own, false), [], s);
  }
  assert.equal(foreignMarks("// Copyright 2025 Google LLC", own, false).length, 1);
  assert.deepEqual(foreignMarks("// Copyright 2025 Google LLC", own, true), []);
});

test("a package without a license text stops it", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gryphon-notices-"));
  try {
    assert.throws(() => licenseText({ dir, json: { name: "nobody", version: "1.0.0", license: "MIT" } }), /no license text/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("every package names the license that is in LICENSE", () => {
  assert.match(fs.readFileSync(path.join(REPO_ROOT, "LICENSE"), "utf8"), /^Required Notice: Copyright \(c\) 2026 POLLEO\.AI .*\n\n# PolyForm Noncommercial License 1\.0\.0\n/);
  for (const p of [".", "packages/plugin", "packages/protect", "packages/provider-config", "packages/provider-runtime"]) {
    assert.equal(JSON.parse(fs.readFileSync(path.join(REPO_ROOT, p, "package.json"), "utf8")).license, "PolyForm-Noncommercial-1.0.0", p);
  }
});
