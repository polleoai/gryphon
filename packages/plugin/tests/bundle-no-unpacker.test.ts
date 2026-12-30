/**
 * main.js carries no code that unpacks archives (2.14.6).
 *
 * Anthropic's SDK has some for its hosted agent sessions (download a skill,
 * unpack it, write the files). Gryphon never calls it, but it was bundled, and
 * Obsidian's review of 2.14.5 failed on it. The build puts the SDK's own
 * stand-in there (build.ts, sdkAgentTools).
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..", "..", "..");
const MAIN_JS = path.join(ROOT, "main.js");
// Wherever the install put the SDK (npm: the root's node_modules, pnpm: the package's).
const SKILLS = path.join(path.dirname(require.resolve("@anthropic-ai/sdk")), "tools", "agent-toolset", "skills.mjs");

// Texts of the unpacker that minifying leaves as they are.
const MARKS = [".skill-archive-", ".skill-stage-", "refusing to extract", "skill extraction requires", "-Z1", "-tvf"];

test("the marks are the SDK's: its unpacker still has every one", () => {
  const sdk = fs.readFileSync(SKILLS, "utf8");
  assert.deepEqual(MARKS.filter((m) => !sdk.includes(m)), []);
});

test("main.js has none of the SDK's unpacker", () => {
  const main = fs.readFileSync(MAIN_JS, "utf8");
  assert.deepEqual(MARKS.filter((m) => main.includes(m)), []);
});

test("main.js has no archive library", () => {
  const main = fs.readFileSync(MAIN_JS, "utf8");
  assert.deepEqual(main.match(/jszip|adm-zip|fflate|yauzl|unzipper|extractAllTo|extract-zip|decompress-/gi) || [], []);
});
