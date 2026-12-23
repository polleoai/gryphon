/**
 * Sweep for unpriced tokens (2.14.0, #53 class), runtime side.
 * - Codex: reasoning_output_tokens is inside output_tokens (Responses API
 *   semantics; a live fixture has output 17 >= reasoning 10): priced once.
 * - Passive backend: a result without a usable total_cost_usd is an UNKNOWN
 *   cost. total_cost_usd stays 0 (the field is a number), and the result
 *   says costUnknown, so a caller never reads it as a known $0.
 */

const { test } = require("node:test");
const assert = require("node:assert/strict");
const Module = require("module");

const stubPath = require.resolve("./_stubs/obsidian.js");
const origResolve = Module._resolveFilename;
Module._resolveFilename = function (req, ...args) {
  if (req === "obsidian") return stubPath;
  return origResolve.call(this, req, ...args);
};
process.on("exit", () => { Module._resolveFilename = origResolve; });

const { CodexProvider } = require("../src/providers/codex-cli/codex-cli");
const { PassiveStreamParser } = require("../src/passive/stream-parser");

const M = 1_000_000;
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-12, `cost ${a}, want ${b}`);

test("Codex: reasoning_output_tokens inside output_tokens are priced once", () => {
  const p = new CodexProvider({ config: {}, hostAdapter: { notify: () => {} } });
  Object.assign(p, { _turnText: "x", resolvedModel: "gpt-5.4", _lastUsage: { input_tokens: 1_000, cached_input_tokens: 0, output_tokens: 5_000, reasoning_output_tokens: 4_500 } });
  let got = null;
  p._currentResolve = (r) => { got = r; };
  p._currentReject = (e) => { throw e; };
  p._handleClose(0);
  near(got.cost, 1_000 / M * 2.50 + 5_000 / M * 15.00);
});

function result(extra) {
  const p = new PassiveStreamParser();
  p.push({ type: "system", subtype: "init", session_id: "s" });
  return p.push({ type: "result", subtype: "success", stop_reason: "end_turn", session_id: "s", ...extra });
}

test("passive: a result without total_cost_usd says costUnknown", () => {
  const done = result({});
  assert.equal(done.total_cost_usd, 0);
  assert.equal(done.costUnknown, true);
});

test("passive: a non-number or negative total_cost_usd says costUnknown", () => {
  for (const bad of ["0.5", null, NaN, -1, Infinity]) {
    const done = result({ total_cost_usd: bad });
    assert.equal(done.total_cost_usd, 0, `total for ${String(bad)}`);
    assert.equal(done.costUnknown, true, `flag for ${String(bad)}`);
  }
});

test("passive: a real total_cost_usd is kept, with no costUnknown", () => {
  const done = result({ total_cost_usd: 0.25 });
  assert.equal(done.total_cost_usd, 0.25);
  assert.equal(done.costUnknown, undefined);
  const zero = result({ total_cost_usd: 0 });
  assert.equal(zero.total_cost_usd, 0);
  assert.equal(zero.costUnknown, undefined);
});
