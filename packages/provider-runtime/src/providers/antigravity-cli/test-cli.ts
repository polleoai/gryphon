/**
 * Antigravity CLI liveness test — spawn a trivial real completion
 * (`<antigravityPath> -p "..." --output-format stream-json
 * --dangerously-skip-permissions`) and assert it returns non-empty
 * assistant text.
 *
 * Issue #19: matches the hardened gemini-cli/codex-cli test-cli.ts —
 * `--version` alone would never catch the class of failure this provider
 * exists to route users away from (an account whose CLI protocol access
 * has been cut off but which still launches fine). Given Antigravity's
 * documented headless sharp edges (stdin hangs, silent stdout/stderr —
 * see antigravity-cli.ts header), a real-prompt liveness probe is even
 * more load-bearing here than for the other two CLIs.
 *
 * Timeout is 60s: a live model round-trip needs materially more headroom
 * than a local `--version` call, while staying short of a typical host
 * connection timeout (90-180s) so THIS test's specific failure message
 * surfaces first, not a generic "no response." It was 30s until agy 1.5.9
 * (2026-11-16), whose one-word replies measured 17-33s (47s on agy's own
 * default model), so 30s failed a healthy CLI.
 *
 * The probe names Gryphon's Antigravity default model, as the provider
 * would send it, rather than leaving the choice to agy: it tests the id
 * Gryphon ships, and agy's own default is its slowest.
 *
 * CORRECTION (2026-07-28): flags and event-parsing below were rewritten
 * to match the REAL `agy` v1.1.8 CLI, verified live — see
 * antigravity-cli.ts's header for the full verification writeup. The
 * old `-o stream-json --yes --no-color` argv and gemini-cli-shaped
 * `{ type: "message", ... }` parser never matched anything a real
 * install could produce.
 *
 * Returns { ok, message } with a user-facing message either way.
 */

// These run in both the Obsidian renderer and headless Node paths (CLI probes,
// passive backend, hook/IPC subprocess) where `window` is unavailable, so bind
// the ambient timer global to a module-local. obsidianmd/prefer-window-timers
// accepts timer names that resolve to a local binding; window.* would throw in
// the headless paths.
const setTimeoutFn = setTimeout;
// Same reason as setTimeoutFn: obsidianmd/prefer-window-timers accepts a
// timer name that resolves to a local binding, and window.clearTimeout
// would throw in the headless paths these probes run in.
const clearTimeoutFn = clearTimeout;


import * as os from "os";
import { spawn } from "child_process";
import type { SpawnOptionsWithStdioTuple, StdioNull, StdioPipe } from "child_process";
import { cliEnv } from "../../utils";
import { killProcessTree } from "../../subprocess-registry";
import { pricing } from "@polleoai/gryphon-provider-config";

// The --model the provider sends for the Antigravity default at no effort.
const _PROBE_MODEL = pricing.google.antigravityCliSpawnModel(pricing.google.ANTIGRAVITY_CLI_DEFAULT_MODEL);

const _LIVENESS_TIMEOUT_MS = 60000;
const _LIVENESS_PROMPT = "Reply with exactly the single word OK and nothing else.";

/** Result of a liveness probe: never throws, always settles. */
interface CliTestResult {
  ok: boolean;
  message: string;
}

/** One stream-json line (only the fields read here). */
interface ProbeEvent {
  event?: string;
  step_update?: { step_type?: string; text_delta?: unknown };
  result?: { status?: string; response?: unknown };
}

// #51: `timeoutMs` lets live-cli-probe set the limit from measured latency.
function testCli(antigravityPath: unknown, { timeoutMs = _LIVENESS_TIMEOUT_MS }: { timeoutMs?: number } = {}): Promise<CliTestResult> {
  return new Promise<CliTestResult>((resolve) => {
    if (!antigravityPath || typeof antigravityPath !== "string") {
      resolve({ ok: false, message: "No Antigravity CLI path configured." });
      return;
    }

    const isWindowsShim =
      process.platform === "win32" &&
      /\.(cmd|bat)$/i.test(antigravityPath);
    const opts: SpawnOptionsWithStdioTuple<StdioNull, StdioPipe, StdioPipe> = {
      env: cliEnv(),
      // The user's home. Never Obsidian's own folder: launched from a shell that can be a
      // vault, whose settings could start programs. Nor one others can write to.
      cwd: os.homedir(),
      // Close stdin — issue #19: `agy` otherwise blocks waiting on input
      // in headless mode.
      stdio: ["ignore", "pipe", "pipe"],
    };
    if (isWindowsShim) opts.shell = true;

    let proc;
    try {
      proc = spawn(
        antigravityPath,
        ["-p", _LIVENESS_PROMPT, "--output-format", "stream-json", "--dangerously-skip-permissions", "--model", _PROBE_MODEL],
        opts,
      );
    } catch (err) {
      resolve({ ok: false, message: `Could not spawn Antigravity CLI: ${(err as Error).message}` });
      return;
    }

    let out = "";
    let err = "";
    let settled = false;
    // Probe cleanup uses killProcessTree, not proc.kill.
    //
    // A Windows .cmd/.bat shim is spawned with shell:true, so the direct child is
    // cmd.exe and the real CLI is a GRANDCHILD — SIGTERM to the direct child
    // orphans it. Gryphon already solved this for provider spawns (v2.3.1
    // subprocess-registry); the probes were written without it and leaked a CLI
    // process per run, including on every release gate via live-cli-probe.sh.
    //
    // The liveness timer is also captured and cleared: unstored, it keeps the
    // event loop alive for its full duration after a fast probe, delaying exit of
    // the very script the gate runs.
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = (result: CliTestResult) => {
      if (settled) return;
      settled = true;
      if (timer) { try { clearTimeoutFn(timer); } catch { /* best-effort */ } timer = null; }
      try { killProcessTree(proc, "SIGTERM"); } catch { /* already exited */ }
      resolve(result);
    };

    proc.stdout.on("data", (d: Buffer) => { out += d.toString(); });
    proc.stderr.on("data", (d: Buffer) => { err += d.toString(); });
    proc.on("error", (e: Error) => finish({ ok: false, message: `Spawn error: ${e.message}` }));
    proc.on("close", (code: number | null) => {
      if (/not (?:authenticated|logged in)|authentication (?:required|failed)/i.test(err)) {
        finish({
          ok: false,
          message: "Antigravity CLI reports it isn't authenticated. Run `agy` once in a terminal to sign in, then retry.",
        });
        return;
      }

      const text = _extractAssistantText(out);
      if (code === 0 && text) {
        finish({ ok: true, message: `Antigravity CLI works: got a real completion (${text.length} chars).` });
        return;
      }

      const tail = (err || out).trim().slice(-240);
      finish({
        ok: false,
        message: code === 0
          ? `Antigravity CLI exited 0 but produced no completion text. ${tail}`
          : `Antigravity CLI returned exit code ${code}. ${tail}`,
      });
    });

    setTimeoutFn(() => finish({ ok: false, message: `Antigravity CLI timed out (${timeoutMs / 1000}s) waiting for a completion.` }), timeoutMs);
  });
}

// Scan stream-json JSONL for assistant text — REAL shape, verified live
// against agy v1.1.8 (see antigravity-cli.ts header for the full
// writeup). Every line is `{ event, <event>: {...} }`, not gemini-cli's
// flat `{ type, ... }`. The terminal `result.response` (present only on
// `status: "SUCCESS"`) is authoritative and preferred; the
// step_update-accumulated agent_response text_delta is the fallback for
// a stream that never reached its result line. Kept intentionally
// minimal since this is a liveness probe, not a real turn.
function _extractAssistantText(stdout: string): string {
  let accumulated = "";
  let resultResponse: string | null = null;
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let evt: ProbeEvent | null;
    try { evt = JSON.parse(line) as ProbeEvent | null; } catch { continue; }
    if (!evt || typeof evt !== "object") continue;
    if (evt.event === "step_update" && evt.step_update && evt.step_update.step_type === "agent_response") {
      if (typeof evt.step_update.text_delta === "string") {
        accumulated += evt.step_update.text_delta;
      }
    }
    if (evt.event === "result" && evt.result && evt.result.status === "SUCCESS" && typeof evt.result.response === "string") {
      resultResponse = evt.result.response;
    }
  }
  return (resultResponse !== null ? resultResponse : accumulated).trim();
}

export { testCli, _LIVENESS_TIMEOUT_MS as LIVENESS_TIMEOUT_MS };
