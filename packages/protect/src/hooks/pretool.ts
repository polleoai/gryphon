#!/usr/bin/env node
/**
 * PreToolUse hook (v0.6.0 Stage 4 + Round-6 review fixes + Round-11
 * shared-helper refactor).
 *
 * Extracts tool_name + tool_input from CC's hook input, asks the Gryphon
 * IPC server to classify the call, and translates the response into the
 * permissionDecision shape CC expects.
 *
 * Fail-closed (design invariant #3). Every exit path writes a
 * permissionDecision; we never allow silently. Belt-and-braces:
 *
 *   1. Per-step try/catch inside main()
 *   2. installHookDeadline() — wall-clock timer + idempotent
 *      emitAndExit. If readStdinJson hangs (CC writes nothing and
 *      never closes stdin), the deadline fires a deny before CC's
 *      300s hook timeout — whose default behaviour is undocumented.
 *   3. main.catch(crashHandler) — last-resort deny if the body
 *      throws past our per-step catches.
 *
 * Exit code convention:
 *   0 → JSON on stdout is authoritative
 *   2 → blocking error; stderr is shown to Claude
 *   other → non-blocking error; stderr logged to CC transcript
 */

import {
  readStdinJson,
  sendToGryphon,
  traceHook,
  installHookDeadline,
} from "./common/ipc-client";
import {
  normalizeAntigravityInput,
  buildHookDecision,
} from "./common/dialects";

// The plugin's reply to a `classify` request (permission-ipc-server).
interface ClassifyReply {
  resp?: string;
  error?: string;
  decision?: string;
  reason?: string;
}

// Wall-clock budget for the whole hook. CC's configured PreToolUse
// timeout is 300s; we leave a 15s gap so our own deny lands before CC
// reacts to its timeout.
const OVERALL_DEADLINE_MS = 285_000;

// Shorter than OVERALL_DEADLINE_MS so if the IPC call hangs, main()'s
// `sendToGryphon` catch produces a clean deny before the deadline timer
// fires (nicer error message).
const IPC_TIMEOUT_MS = 270_000;

/**
 * Build the decision payload in the dialect the active CLI expects.
 *
 * Claude Code + Codex CLI: `{ hookSpecificOutput: { hookEventName,
 * permissionDecision, permissionDecisionReason } }`
 *
 * Gemini CLI: `{ decision, reason }` (flat shape, no
 * hookSpecificOutput envelope, different field names). The
 * dispatcher passes `GRYPHON_HOOK_DIALECT=gemini` in the spawn env
 * when the active provider is gemini-cli; absent / "claude" /
 * "codex" all use the Claude-Code-shape output.
 *
 * Antigravity CLI: also flat `{ decision, reason }`, but with its own
 * decision vocabulary (allow / deny / ask / force_ask) — see
 * `dialects.ts`. Its `deny` hard-blocks the tool even under
 * `--dangerously-skip-permissions`, which is what makes this provider
 * enforceable at all.
 */
function buildDecision(decision: string, reason?: string | null) {
  return buildHookDecision(process.env.GRYPHON_HOOK_DIALECT, decision, reason);
}

const { emitAndExit, crashHandler } = installHookDeadline({
  deadlineMs: OVERALL_DEADLINE_MS,
  onTimeoutPayload: buildDecision(
    "deny",
    `Gryphon security check timed out after ${OVERALL_DEADLINE_MS / 1000}s ` +
    `and fell back to deny. The plugin may be unloaded or unresponsive — ` +
    `reload Gryphon and retry.`,
  ),
  onCrashPayload: buildDecision("deny", "Gryphon security check crashed."),
});

async function main() {
  let input: Record<string, unknown> | null = null;
  try {
    input = await readStdinJson();
  } catch {
    await emitAndExit(buildDecision(
      "deny",
      "Gryphon security check could not parse the request from Claude Code.",
    ));
    return;
  }
  traceHook("PreToolUse", input);

  // Antigravity sends a camelCase, nested `toolCall` payload instead of the
  // flat snake_case shape the other three CLIs share, and names its tools
  // and argument fields differently. Translate before anything below reads
  // the input — a missed mapping here does not throw, it just produces a
  // payload the classifier reads as "nothing to gate".
  if (process.env.GRYPHON_HOOK_DIALECT === "antigravity") {
    const normalized = normalizeAntigravityInput(input);
    if (!normalized || typeof normalized.tool_name !== "string" || !normalized.tool_name) {
      // FAIL CLOSED. Every other CLI keeps its own approval prompt, so their
      // fall-through below is survivable. Antigravity is spawned with
      // `--dangerously-skip-permissions` (without it, headless `agy`
      // auto-denies every tool and the provider is unusable), so this hook is
      // the ONLY gate. A payload we cannot read is precisely when allowing is
      // indefensible — a future `agy` that renames `toolCall.name` would
      // otherwise sail past unchecked.
      await emitAndExit(buildDecision(
        "deny",
        "Gryphon could not read this Antigravity tool request, so it was " +
        "refused rather than allowed unchecked. This usually means the " +
        "Antigravity CLI changed its hook format — update Gryphon, and " +
        "report it if the update doesn't help.",
      ));
      return;
    }
    input = normalized;
  }

  const toolName = input && input.tool_name;
  const toolInput = input && input.tool_input;
  if (typeof toolName !== "string" || !toolInput || typeof toolInput !== "object") {
    // Nothing to classify — allow. The CLI's own checks still run. (Not
    // reachable for antigravity: the branch above already denied.)
    await emitAndExit(buildDecision("allow"));
    return;
  }

  // Issue #33: identify which CLI host invoked this hook so the plugin
  // can mark the correct provider for "force fresh next spawn" on a
  // protected deny — robust to the cases where session_id-keyed taint
  // misses (hook input without session_id, CLI thread-id rotation
  // across resume, etc.). GRYPHON_HOOK_PROVIDER is set by each CLI's
  // hook adapter at spawn time. Purely advisory: classify decisions
  // don't depend on it; it only targets the next-spawn signal.
  const provider = process.env.GRYPHON_HOOK_DIALECT === "antigravity" ? "antigravity-cli" : process.env.GRYPHON_HOOK_PROVIDER || null;
  // `toolName` is a string here, so `input` is an object.
  const hookInput = input as Record<string, unknown>;

  let result: ClassifyReply | null | undefined;
  try {
    result = await sendToGryphon<ClassifyReply>({
      req: "classify",
      tool: toolName,
      input: toolInput,
      permissionMode: hookInput.permission_mode || null,
      cwd: hookInput.cwd || null,
      sessionId: hookInput.session_id || null,
      provider,
    }, { timeoutMs: IPC_TIMEOUT_MS });
  } catch (e) {
    const err = e as Error | null | undefined;  // sendToGryphon rejects with Errors
    await emitAndExit(buildDecision(
      "deny",
      `Gryphon could not reach the plugin to approve this ${toolName} call ` +
      `(${(err && err.message) || String(err)}). Try again once Gryphon is loaded, or ` +
      `turn off "Interactive CLI protection" in Gryphon settings to fall back.`,
    ));
    return;
  }

  // Round-6 F4: IPC server emits `{resp:"error", error:"..."}` when a
  // handler throws. Surface that error so the user can diagnose.
  if (result && (result.resp === "error" || typeof result.error === "string")) {
    await emitAndExit(buildDecision(
      "deny",
      `Gryphon classify request errored: ${result.error || "(no detail)"}. ` +
      `Check Obsidian's Developer Tools console for plugin logs.`,
    ));
    return;
  }

  const decision = result && result.decision === "allow" ? "allow" : "deny";
  await emitAndExit(buildDecision(decision, result && result.reason ? result.reason : null));
}

main().catch(crashHandler);
