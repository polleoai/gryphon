/**
 * Writes THIRD-PARTY-NOTICES.md: the packages from others inside main.js, with
 * their license texts. build.ts puts the same text at the end of main.js,
 * because an install from Obsidian's directory gets no other file.
 *
 *   node --import tsx scripts/third-party-notices.ts           write it
 *   node --import tsx scripts/third-party-notices.ts --check   exit 1 if it isn't what the build holds now
 *
 * The list is the build's own (esbuild's metafile): a package counts when its
 * code is in main.js. A license that isn't on ALLOWED stops it: somebody has to
 * look first. So does a package without a license text.
 */
const fs = require("fs");
const path = require("path");
const { config, sdkAgentTools, NOTICES, REPO_ROOT } = require("../build");

const ALLOWED = new Set(["MIT", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "ISC", "0BSD", "Unlicense"]);
const OURS = (name: string) => name.startsWith("@polleoai/") || name === "obsidian-gryphon";
// Packages that ship no license file. The copyright line is the one in their repository
// (standard-webhooks/standard-webhooks, libraries/javascript/LICENSE).
const HOLDER: Record<string, string> = { standardwebhooks: "Copyright (c) 2023 Standard Webhooks" };
const MIT = `Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

const SECURE_JSON_PARSE = `Copyright (c) 2019, Sideway Inc, and project contributors
Copyright (c) 2019-present The Fastify team <https://github.com/fastify/fastify#team>
All rights reserved.

The complete list of contributors can be found at:
- https://github.com/hapijs/bourne/graphs/contributors
- https://github.com/fastify/secure-json-parse/graphs/contributors

Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution.

3. Neither the name of the copyright holder nor the names of its contributors may be used to endorse or promote products derived from this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.`;

// Code that a package has copied from somebody else into a folder of its own: `where` is matched against the path inside
// the package. Where the copy comes without a text, it is the one of the npm package or page that the file or its README names.
type Inner = { pkg: string; where: RegExp; name: string; text: (dir: string) => string };
const QS = (dir: string) => fs.readFileSync(path.join(dir, "src", "internal", "qs", "LICENSE.md"), "utf8").trim();
const mit = (holder: string) => () => `MIT License\n\n${holder}\n\n${MIT}`;
const PLATFORM = { where: /^internal\/detect-platform\.m?js$/, name: "@jsdevtools/host-environment (MIT), one function", text: mit("Copyright (c) 2015 James Messinger") };
const INNER: Inner[] = [
  { pkg: "@anthropic-ai/sdk", where: /^internal\/qs\//, name: "qs (BSD-3-Clause)", text: QS },
  { pkg: "openai", where: /^internal\/qs\//, name: "qs (BSD-3-Clause)", text: QS },
  { pkg: "@anthropic-ai/sdk", where: /^_vendor\/partial-json-parser\//, name: "partial-json-parser (MIT)", text: mit("Copyright (c) 2017 indgov") },
  { pkg: "openai", where: /^_vendor\/partial-json-parser\//, name: "partial-json (MIT)", text: mit("Copyright (c) 2023 Promplate Dev Team") },
  { pkg: "@anthropic-ai/sdk", ...PLATFORM },
  { pkg: "openai", ...PLATFORM },
  { pkg: "ws", where: /^lib\/limiter\.js$/, name: "async-limiter (MIT)", text: mit("Copyright (c) 2017 Samuel Reed <samuel.trace.reed@gmail.com>") },
  { pkg: "ws", where: /^lib\/validation\.js$/, name: "utf8_check.c (MIT, by its author's choice of licenses), one function", text: () => "Markus Kuhn <http://www.cl.cam.ac.uk/~mgk25/> -- 2005-03-30\nLicense: http://www.cl.cam.ac.uk/~mgk25/short-license.html" },
  { pkg: "google-logging-utils", where: /^build\/src\/logging-utils\.js$/, name: "Node.js, lib/internal/util/debuglog.js (MIT), some functions", text: mit("Copyright Node.js contributors. All rights reserved.") },
  { pkg: "json-bigint", where: /^lib\/parse\.js$/, name: "secure-json-parse (BSD-3-Clause), two patterns", text: () => SECURE_JSON_PARSE },
  { pkg: "@google/genai", where: /^dist\/node\/index\.m?js$/, name: "TypeScript's helper functions (0BSD)", text: (dir) => {
    const m = /Copyright \(c\) Microsoft Corporation\.[\s\S]*?PERFORMANCE OF THIS SOFTWARE\./.exec(fs.readFileSync(path.join(dir, "dist", "node", "index.mjs"), "utf8"));
    if (!m) throw new Error("@google/genai: Microsoft's text isn't where it was");
    return m[0];
  } },
];

/** The entry for a bundled file that its package copied from somebody else, null for the package's own; a copy without an entry stops it. */
function innerOf(pkg: string, file: string): Inner | null {
  const hit = INNER.find((i) => i.pkg === pkg && i.where.test(file));
  if (!hit && /(^|\/)(_?vendor(ed)?|third[-_]?party|external|qs)\//i.test(file)) throw new Error(`${pkg}: ${file} looks like somebody else's code, and INNER has no entry for it`);
  return hit || null;
}

// Pages that a comment may name as its source without any code having come from there.
const NO_CODE = /\/\/(?:[\w-]+\.)*(?:ietf\.org|whatwg\.org|w3\.org|docs\.aws\.amazon\.com|cloud\.google\.com|stackoverflow\.com)\//;
/** Comments in a bundled file that name somebody else as its source or holder: anybody whose name isn't in the package's own license. */
function foreignMarks(source: string, ownLicense: string, googles: boolean): string[] {
  const from = [...source.matchAll(/\b(?:adapted|ported|copied|vendored|modified|borrowed|taken|derived|extracted|based)\s+(?:from|on)\b[^\n]*(?:\n[^\n]*)?https?:\/\/[^\s)*]+/gi)].map((m) => m[0]).filter((t) => !NO_CODE.test(t));
  const holders = [...source.matchAll(/Copyright\s+(?:\(c\)\s*|©\s*)?(?:\d{4}(?:\s*-\s*\d{4})?,?\s*)?([A-Z][^\n<*]{2,60})/gi)]
    .filter((m) => /\d{4}|\(c\)|©/i.test(m[0]) && !(googles && /^Google LLC/.test(m[1])) && !ownLicense.toLowerCase().includes(m[1].trim().split(/[\s,]+/).slice(0, 2).join(" ").toLowerCase())).map((m) => m[0]);
  const ids = [...source.matchAll(/\(c\) (?:MIT|BSD|ISC|Apache|GPL|LGPL|AGPL|MPL)[^\n]*/g)].map((m) => m[0]);
  return [...from, ...holders, ...ids].map((t) => t.replace(/\s+/g, " ").slice(0, 160));
}
const GOOGLES = new Set(["@google/genai", "google-auth-library", "gaxios", "gcp-metadata", "google-logging-utils"]);

type Pkg = { dir: string; json: { name: string; version: string; license?: unknown } };

function packageOf(file: string): Pkg {
  for (let d = path.dirname(file); ; d = path.dirname(d)) {
    const f = path.join(d, "package.json");
    if (fs.existsSync(f)) {
      const json = JSON.parse(fs.readFileSync(f, "utf8"));
      if ((json.name && json.version) || d === REPO_ROOT) return { dir: d, json };
    }
    if (d === path.dirname(d)) throw new Error(`no package for ${file}`);
  }
}

function licenseText({ dir, json }: Pkg): string {
  const files = fs.readdirSync(dir).filter((f: string) => /^(licen[sc]e|copying|notice)(\.|$)/i.test(f)).sort();
  if (files.length) return files.map((f: string) => fs.readFileSync(path.join(dir, f), "utf8").trim()).join("\n\n");
  const readme = fs.readdirSync(dir).find((f: string) => /^readme/i.test(f));
  const m = readme && /\n(\(The MIT License\)\n[\s\S]*?OTHER DEALINGS IN THE\s+SOFTWARE\.)/i.exec(fs.readFileSync(path.join(dir, readme), "utf8"));
  if (m) return m[1].replace(/&lt;/g, "<").replace(/&gt;/g, ">").trim();
  if (json.license === "MIT" && HOLDER[json.name]) return `MIT License\n\n${HOLDER[json.name]}\n\n${MIT}`;
  throw new Error(`${json.name} ${json.version}: no license text found`);
}

/** What THIRD-PARTY-NOTICES.md has to say, from a build of its own that writes nothing. */
async function renderNotices(): Promise<{ text: string; packages: string[] }> {
  const { metafile } = await require("esbuild").build({ ...config, plugins: [sdkAgentTools], write: false, metafile: true, logLevel: "error" });
  const found = new Map<string, Pkg>(), inner = new Map<string, string>();
  const inputs = (Object.values(metafile.outputs)[0] as { inputs: Record<string, { bytesInOutput: number }> }).inputs;
  for (const [file, { bytesInOutput }] of Object.entries(inputs)) {
    if (!bytesInOutput) continue;
    const p = packageOf(path.resolve(REPO_ROOT, file));
    if (p.dir === REPO_ROOT || OURS(p.json.name)) continue;
    found.set(`${p.json.name} ${p.json.version}`, p);
    const part = innerOf(p.json.name, path.relative(p.dir, path.resolve(REPO_ROOT, file)).split(path.sep).join("/"));
    const marks = part ? [] : foreignMarks(fs.readFileSync(path.resolve(REPO_ROOT, file), "utf8"), licenseText(p), GOOGLES.has(p.json.name));
    if (marks.length) throw new Error(`${file} names somebody else, and INNER has no entry for it: ${marks[0]}`);
    if (part) inner.set(`${part.name}, a copy inside ${p.json.name} ${p.json.version}`, part.text(p.dir));
  }
  if (!found.size) throw new Error("the build names no package from others: that can't be right");
  const byText = new Map<string, string[]>();
  const add = (name: string, raw: string) => {
    const text = raw.replace(/\r\n/g, "\n").replace(/[ \t]+$/gm, "").trim();
    if (text.length < 60) throw new Error(`${name}: its license text is empty or too short to be one`);
    byText.set(text, [...(byText.get(text) || []), name]);
  };
  for (const [name, p] of [...found].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (!ALLOWED.has(p.json.license as string)) throw new Error(`${name} has the license ${JSON.stringify(p.json.license)}: look at it before it ships`);
    add(`${name} (${p.json.license})`, licenseText(p));
  }
  for (const [name, text] of [...inner].sort(([a], [b]) => (a < b ? -1 : 1))) add(name, text);
  const text = ["# Third-party notices", "",
    "Gryphon's `main.js` contains code from the packages below. Each one stays under its own license. Gryphon's own license is in `LICENSE`.", "",
    ...[...byText].flatMap(([t, names]) => [`## ${names.join(", ")}`, "", "````text", t, "````", ""])].join("\n");
  return { text, packages: [...found.keys(), ...inner.keys()] };
}

if (require.main === module) {
  renderNotices().then(({ text, packages }) => {
    if (process.argv.includes("--check")) {
      if (!fs.existsSync(NOTICES) || fs.readFileSync(NOTICES, "utf8").replace(/\r\n/g, "\n") !== text) throw new Error("THIRD-PARTY-NOTICES.md isn't what the build holds: run it without --check, then build");
      console.log(`THIRD-PARTY-NOTICES.md fits the build: ${packages.length} packages`);
    } else {
      fs.writeFileSync(NOTICES, text);
      console.log(`THIRD-PARTY-NOTICES.md: ${packages.length} packages, ${text.length} characters`);
    }
  }).catch((e: Error) => { console.error(`third-party-notices: ${e.message}`); process.exit(1); });
}

module.exports = { renderNotices, licenseText, innerOf, foreignMarks };
