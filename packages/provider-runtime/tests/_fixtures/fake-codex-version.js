#!/usr/bin/env node
// Fake Codex CLI for #55 tests: answers --version like a current Codex so
// binary resolution succeeds without a real Codex installed. Any other
// invocation means a test spawned Codex when it shouldn't have.
if (process.argv.includes("--version")) { console.log("codex-cli 0.145.0"); process.exit(0); }
console.error("fake-codex-version: unexpected spawn"); process.exit(97);
