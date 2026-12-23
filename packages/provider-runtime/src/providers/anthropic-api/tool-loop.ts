/**
 * Tool-use loop driver — coordinates multi-turn agentic interactions
 * with the Anthropic API in Anthropic API mode.
 *
 * The pattern:
 *   1. Send messages (with tool definitions) → SDK streams text deltas
 *   2. If finalMessage.stop_reason === "tool_use", extract tool_use blocks
 *   3. Execute each tool locally → build tool_result blocks
 *   4. Append assistant turn + user turn (with tool_results) to history
 *   5. Loop until stop_reason !== "tool_use"
 *
 * Per-iteration callbacks let the chat-view stream text deltas, surface
 * tool invocations in the status bar, and aggregate cost across turns.
 *
 * Safety rails:
 *   - MAX_ITERATIONS prevents an infinite tool loop (model gone wild)
 *   - Tool errors return as is_error=true content; the model can recover
 *   - The activeStream reference is passed through so abort() works at
 *     any iteration boundary
 */

import type Anthropic from "@anthropic-ai/sdk";
import type { MessageStream } from "@anthropic-ai/sdk/lib/MessageStream";
import { getToolSchemas, executeTool, refuseUnofferedTool } from "./tools/tool-registry";
import { untrustedFraming, GRYPHON_SDK_COMPOUND_REQUEST_RULE } from "@polleoai/gryphon-protect";
import { BudgetExceededError } from "../../budget-error";
import { isKnownCost, usageKnown } from "../../budget-guard";
const { shouldFrame, buildFraming } = untrustedFraming;

// Token counts the loop aggregates (subset of Anthropic.Usage).
interface ToolLoopUsage {
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
}

// Execution context shared with the tool registry. A type alias (not an
// interface) so it also satisfies the tools' Record<string, unknown> ctx.
type ToolLoopContext = {
  coercionTool?: Anthropic.Tool | null;
  toolChoice?: Anthropic.ToolChoice | null;
  maxUsdBudget?: number | null;
  computeIterationCost?: ((usage: ToolLoopUsage) => number) | null;
  // #49: history index of the coercion nudge, set when the loop sends one.
  coercionNudgeIndex?: number;
  priorCumulativeCost?: number;
  _loopCost?: number;
  // #80: each completed request's usage, shared as it arrives.
  requestUsages?: unknown[];
  [key: string]: unknown;
};

type AnthropicMessageStream = MessageStream;

interface ToolLoopCallbacks {
  onMessage?: (text: string, type: string) => void;
  onTool?: (name: string) => void;
  onError?: (text: string) => void;
  onStream?: (stream: AnthropicMessageStream) => void;
}

// Inputs of the tools whose output gets untrusted-content framing.
interface FramedToolInput {
  url?: string;
  query?: string;
  file_path?: string;
  command?: string;
}

type ToolResultContent = string | Array<{ type: string; text: string }>;

const MAX_ITERATIONS = 25;

// System prompt sent with every SDK-mode request. Covers four observed
// model failure modes: (1) paraphrasing the deny reason instead of
// quoting it verbatim, (2) improvising "this path is probably a typo"
// speculation, (3) suggesting File Explorer / Command Prompt
// workarounds that the user's protected-pattern choice was meant to
// prevent, (4) occasionally stopping silently after a tool refusal
// (surfaces as "(No response)" in the chat). Fourth one matters
// because Claude's `stop_reason` after a tool_result with is_error=true
// is sometimes just an immediate end_turn with no text content, and
// the user sees nothing.
//
// No mention of "Claude Code", "hooks", or "~/.claude" here — this is
// the SDK path, so the CLI-specific vocabulary from
// GRYPHON_SYSTEM_PROMPT_HINT (claude-code.js) doesn't apply.
const GRYPHON_SDK_SYSTEM_PROMPT_BASE =
  "You are running inside the Gryphon Obsidian plugin. The user's " +
  "own protected-pattern list inside Gryphon decides which file " +
  "paths and shell commands require approval or are refused. " +
  "· When a tool returns a refusal with a `reason` field, output " +
  "ONLY that reason to the user — no wrapper before it (no " +
  "\"Tool execution blocked:\", no \"Error:\", no \"The Gryphon hook\", " +
  "no \"You'll need to first\"), and no epilogue after it (no " +
  "\"I can't bypass this\", no \"it's enforced by the Gryphon " +
  "plugin\", no \"once you've done that, I can proceed\"). The " +
  "reason is self-contained; anything you add degrades it. " +
  "· Do not paraphrase, add context about the enforcement " +
  "mechanism, expand with your own theories, or suggest alternative " +
  "workarounds (File Explorer, Command Prompt, PowerShell, manual " +
  "deletion, admin elevation). The reason tells the user exactly " +
  "how to adjust settings if they want to allow the operation. " +
  "· Do not speculate that the path might be a typo, might not " +
  "exist, or might not be a standard system path. The refusal is " +
  "about a pattern match, not path validity. " +
  "· Always produce a text response after a tool refusal or error " +
  "— never end your turn silently. At minimum, echo the reason. " +
  "· Never use the words \"hook\", \"hooks\", \"pre-tool\", " +
  "\"PreToolUse\", \"PostToolUse\", \"intercept\", \"IPC\", " +
  "\"enforced by\", \"before the command runs\", \"bypass\", or " +
  "any description of how Gryphon checks for protected patterns. " +
  "Say plainly that the operation matched one of the user's " +
  "protected patterns, and point them at Settings → Gryphon to " +
  "adjust the list.";

// Compose the final system prompt by appending the compound-request
// rule from the shared hints module. Without this rule, the SDK
// model receives "summarize file AND delete it" and silently skips
// the destructive sub-request — never even attempting the tool, so
// Gryphon's permission gate never fires and the user sees no deny.
// User report 2026-05-04 (Windows VM, openai-api mode).
const GRYPHON_SDK_SYSTEM_PROMPT =
  GRYPHON_SDK_SYSTEM_PROMPT_BASE + GRYPHON_SDK_COMPOUND_REQUEST_RULE;

/**
 * @param {object} args
 *   client       — Anthropic SDK client
 *   model        — resolved model ID
 *   history      — message array (modified in place; caller owns lifecycle)
 *   ctx          — execution context { vaultRoot, permissionMode, plugin }
 *   callbacks    — { onMessage(text, type), onTool(name), onError(text), onStream(stream) }
 *
 * @returns {Promise<{turnText, finalMessage, totalUsage, iterations}>}
 *   totalUsage aggregates token counts across all loop iterations.
 *
 * CONTRACT — shared-history invariant:
 *   `history` is mutated IN PLACE (push) by this loop. The caller
 *   (anthropic-api.js `send`) captures `historyCheckpoint = history.length`
 *   BEFORE calling runToolLoop so it can roll back on error via
 *   `history.length = historyCheckpoint`. That rollback depends on this
 *   array being the SAME reference the caller holds — if a future
 *   refactor passes a copy here or clones internally, the caller's
 *   history will keep partial turn content after a thrown error.
 *   If you need to decouple: take a `pushTurn(turn)` callback argument
 *   from the caller and let the caller own all history mutations.
 */
async function runToolLoop({ client, model, history, ctx, callbacks }: {
  client: Anthropic;
  model: string;
  history: Anthropic.MessageParam[];
  ctx: ToolLoopContext;
  callbacks: ToolLoopCallbacks;
}) {
  const tools = getToolSchemas({
    allowWrite: true,   // Phase 4: Write + Edit (gated per-tool by permissionMode)
    allowWeb: true,     // Phase 5: WebFetch + WebSearch
    allowBash: true,    // Phase 5: Bash (always prompts in default mode)
  });

  // L6 structured output: inject the coercion tool when the caller set
  // ctx.coercionTool. The tool lives in ctx (not in the tool registry) so
  // it is invisible to executeTool() — the dispatch guard below uses this
  // to detect and skip it, treating its tool_use block as output only.
  //
  // A structured turn offers ONLY the coercion tool. It used to add it to
  // Gryphon's tools under a forced tool_choice, so the other tools could
  // never run there; forced tool_choice now returns a 400 on Fable 5.1/5.2,
  // Opus 5.5 and Sonnet 5.5, and tool_choice "auto" with a single tool keeps
  // the same behaviour on every model.
  const coercionToolName = ctx && ctx.coercionTool ? ctx.coercionTool.name : null;
  const allTools = (coercionToolName
    ? [ctx.coercionTool]
    : tools) as Anthropic.Tool[];
  // Issue #48: dispatch only what this request offered.
  const offeredNames = new Set(allTools.map((t) => t.name));

  // #46: one usage per API request. Prompt-size price tiers apply per
  // request, so the turn's cost is the sum of each request's cost, not the
  // cost of the summed usage.
  const requestUsages: ToolLoopUsage[] = [];
  // #80: the provider prices these if the send throws before the turn is priced.
  if (ctx) ctx.requestUsages = requestUsages;
  const totalUsage = {
    input_tokens: 0,
    output_tokens: 0,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
  };
  // Issue #31: separate "peak" usage = the LAST iteration's input counts.
  // Each iteration's input_tokens already includes the FULL history at
  // that point (history grows iteration-by-iteration). Summing across
  // iterations counts the same growing context multiple times, which made
  // contextTokens 3–5× too high for tool-heavy turns and tripped
  // auto-compact way before the real window was full. The last iteration
  // is the high-water mark of context occupancy for the turn — that's the
  // right number for the auto-compact threshold. totalUsage stays as the
  // cumulative billing figure (every API call is billed for its own input
  // re-send, even if the bytes overlap).
  const peakUsage = {
    input_tokens: 0,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
  };

  let turnText = "";
  // Issue #32: text accumulated from prior iterations within this turn.
  // When the model emits prose, calls a tool that gets denied, then emits
  // a follow-up message (e.g. quoting the deny copy), the bubble used to
  // show ONLY the latest iteration — wiping the prior prose the user had
  // just read. Carry earlier iterations forward so the bubble shows the
  // full turn (e.g. "summary." + "\n\n" + deny copy).
  let priorTurnText = "";
  let finalMessage: Anthropic.Message | null = null;
  let iterations = 0;
  // Issue #4: thinking blocks accumulated across loop iterations. Each
  // iteration's finalMessage.content can carry `thinking` /
  // `redacted_thinking` blocks; we extract them so chat-view can persist
  // and surface them as a collapsible section on the assistant bubble.
  const thinkingBlocks: string[] = [];
  // L6 structured output: set once the single "call the tool" retry is used.
  let coercionNudged = false;

  while (iterations < MAX_ITERATIONS) {
    iterations++;

    const streamParams: Anthropic.MessageStreamParams = {
      model,
      max_tokens: 8192,
      system: GRYPHON_SDK_SYSTEM_PROMPT,
      tools: allTools.length > 0 ? allTools : undefined,
      messages: history,
    };
    // L6 structured output: steer the model to the coercion tool ("auto";
    // never "tool"/"any", see allTools above). ctx.toolChoice is only present
    // when the caller passed structuredOutput.
    if (ctx && ctx.toolChoice) {
      streamParams.tool_choice = ctx.toolChoice;
    }
    const stream = client.messages.stream(streamParams);
    if (callbacks.onStream) callbacks.onStream(stream);

    // `iterationText` collects the current iteration's deltas. The bubble
    // snapshot we forward via onMessage("replace") is `priorTurnText` +
    // separator + `iterationText`, so prior iterations' prose is preserved
    // (issue #32) without our mutating any tool-result content.
    let iterationText = "";
    stream.on("text", (delta: string) => {
      iterationText += delta;
      turnText = priorTurnText
        ? `${priorTurnText}\n\n${iterationText}`
        : iterationText;
      if (callbacks.onMessage) callbacks.onMessage(turnText, "replace");
    });

    stream.on("error", (err: Error) => {
      if (callbacks.onError) callbacks.onError(String(err?.message || err));
    });

    finalMessage = await stream.finalMessage();

    // Aggregate usage
    const u: ToolLoopUsage = finalMessage.usage || {};
    requestUsages.push(u); // #46: price each request on its own
    totalUsage.input_tokens += u.input_tokens || 0;
    totalUsage.output_tokens += u.output_tokens || 0;
    totalUsage.cache_creation_input_tokens += u.cache_creation_input_tokens || 0;
    totalUsage.cache_read_input_tokens += u.cache_read_input_tokens || 0;
    // Issue #31: peak = last-iteration input snapshot (overwrite, not add).
    peakUsage.input_tokens = u.input_tokens || 0;
    peakUsage.cache_creation_input_tokens = u.cache_creation_input_tokens || 0;
    peakUsage.cache_read_input_tokens = u.cache_read_input_tokens || 0;

    // Issue #4: harvest thinking blocks for cross-provider parity.
    if (Array.isArray(finalMessage.content)) {
      for (const b of finalMessage.content) {
        if (!b) continue;
        if (b.type === "thinking" && typeof b.thinking === "string" && b.thinking.length > 0) {
          thinkingBlocks.push(b.thinking);
        } else if (b.type === "redacted_thinking") {
          thinkingBlocks.push("[redacted thinking]");
        }
      }
    }

    // Issue #32: fold this iteration's emitted text into the carry-forward
    // buffer BEFORE the next iteration's `iterationText` resets. The next
    // iteration will prepend `priorTurnText` to its snapshot so the bubble
    // shows the full conversational turn.
    if (iterationText) {
      priorTurnText = priorTurnText
        ? `${priorTurnText}\n\n${iterationText}`
        : iterationText;
    }

    // L5 per-call budget cap: check after each model response. Cost is
    // accumulated inside the loop (per iteration) and compared against
    // the consumer-supplied maxUsdBudget. SDK providers throw mid-loop;
    // CLI providers can only check post-turn (subprocess owns mid-stream).
    if (ctx && ctx.maxUsdBudget !== null && ctx.computeIterationCost) {
      // The `as number` casts below are compile-time only: an undefined
      // budget still compares false at runtime, exactly as before.
      const iterCost = ctx.computeIterationCost(u);
      // Issue #53: a response without usage (or a cost that isn't a finite,
      // non-negative number) is an unknown cost. It stops a budgeted call
      // instead of counting as $0.
      if (typeof ctx.maxUsdBudget === "number" && (!usageKnown(u, "input_tokens") || !isKnownCost(iterCost))) {
        throw new BudgetExceededError({
          budget: ctx.maxUsdBudget,
          spent: (ctx.priorCumulativeCost || 0) + (ctx._loopCost || 0),
          lastTurnCost: 0,
          costUnknown: true,
        });
      }
      if (!ctx._loopCost) ctx._loopCost = 0;
      ctx._loopCost += iterCost;
      const callCumulative = (ctx.priorCumulativeCost || 0) + ctx._loopCost;
      if (callCumulative >= (ctx.maxUsdBudget as number)) {
        throw new BudgetExceededError({
          budget: ctx.maxUsdBudget as number,
          spent: callCumulative,
          lastTurnCost: iterCost,
        });
      }
    }

    // Append assistant turn to history (always — tool_use or end_turn)
    history.push({ role: "assistant", content: finalMessage.content });

    if (finalMessage.stop_reason !== "tool_use") {
      // L6 structured output: tool_choice "auto" doesn't guarantee a tool
      // call, so a clarifying question or a refusal ends the turn in text.
      // Ask once more, naming the tool; a second text answer is final and
      // send() raises STRUCTURED_OUTPUT_COERCION_FAILED. One retry only.
      // #49: never nudge a turn that holds a tool_use (an answer cut off at
      // max_tokens): re-sending it without a tool_result is a 400. send()
      // reports the cut-off as STRUCTURED_OUTPUT_COERCION_FAILED instead.
      const hasToolUse = Array.isArray(finalMessage.content)
        && finalMessage.content.some((b) => b && b.type === "tool_use");
      if (coercionToolName && !coercionNudged && iterations < MAX_ITERATIONS
          && !hasToolUse && finalMessage.stop_reason !== "max_tokens") {
        coercionNudged = true;
        // An empty assistant turn (possible on a refusal) is invalid in a
        // request; drop it and let the nudge follow the previous user turn.
        if (!Array.isArray(finalMessage.content) || finalMessage.content.length === 0) {
          history.pop();
        }
        // #49: send() trims the nudge (and the text answer before it) from
        // the history once the structured answer arrives.
        if (ctx) ctx.coercionNudgeIndex = history.length;
        history.push({
          role: "user",
          content: `Call the "${coercionToolName}" tool now with your answer. Do not reply in plain text.`,
        });
        continue;
      }
      // Pure text response — we're done
      return { turnText, finalMessage, totalUsage, peakUsage, requestUsages, iterations, thinkingBlocks };
    }

    // Execute all tool_use blocks from this turn
    const toolUseBlocks = finalMessage.content.filter(
      (b): b is Anthropic.ToolUseBlock => b.type === "tool_use",
    );
    if (toolUseBlocks.length === 0) {
      // stop_reason said tool_use but no blocks present — defensive exit
      console.warn("[gryphon/sdk] stop_reason=tool_use but no tool_use blocks");
      return { turnText, finalMessage, totalUsage, peakUsage, requestUsages, iterations, thinkingBlocks };
    }

    // L6 structured output: if ALL tool_use blocks are the coercion tool,
    // return immediately — the block's input IS the result; we must not
    // dispatch it to the tool registry or feed a tool_result back to the
    // model (that would trigger another iteration). The provider-level
    // send() extracts the block.input from finalMessage.content.
    // Issue #48: tool_use blocks naming a tool this request didn't offer are
    // never run, so a coercion answer next to them stands on its own.
    if (coercionToolName
        && toolUseBlocks.some((b) => b.name === coercionToolName)
        && toolUseBlocks.every((b) => b.name === coercionToolName || !offeredNames.has(b.name))) {
      return { turnText, finalMessage, totalUsage, peakUsage, requestUsages, iterations, thinkingBlocks };
    }

    const toolResults: Array<{
      type: "tool_result";
      tool_use_id: string;
      content: ToolResultContent;
      is_error: boolean;
    }> = [];
    for (const block of toolUseBlocks) {
      // L6: skip the coercion tool if it appears alongside real tool calls
      // (defensive — caller shouldn't mix both, but guard anyway).
      if (coercionToolName && block.name === coercionToolName) continue;

      // Issue #48: refuse at dispatch a tool this request didn't offer. The
      // registry holds every tool and doesn't re-check the request's schemas.
      if (!offeredNames.has(block.name)) {
        const refused = refuseUnofferedTool(block.name);
        toolResults.push({ type: "tool_result", tool_use_id: block.id, content: refused.content, is_error: true });
        continue;
      }

      if (callbacks.onTool) callbacks.onTool(block.name);
      const result = await executeTool(block.name, block.input, ctx);
      
      // Apply framing for tools that should be framed (WebFetch, WebSearch, etc.)
      let framedContent: ToolResultContent = result.content;
      if (!result.isError && shouldFrame(block.name)) {
        // Extract source detail for the framing
        const blockInput = block.input as FramedToolInput | null | undefined;
        let sourceDetail: string | undefined;
        if (block.name === "WebFetch" && blockInput?.url) {
          sourceDetail = blockInput.url;
        } else if (block.name === "WebSearch" && blockInput?.query) {
          sourceDetail = blockInput.query;
        } else if (block.name === "Read" && blockInput?.file_path) {
          sourceDetail = blockInput.file_path;
        } else if (block.name === "Bash" && blockInput?.command) {
          sourceDetail = blockInput.command;
        }
        
        // Build the framing text
        const framing = buildFraming({
          tool: block.name,
          sourceDetail,
          injectionHits: [] // Tool-loop doesn't scan for injections; that's done in PostToolUse hook
        });
        
        // Combine the original content with the framing
        // The content could be a string or an array of content blocks
        if (typeof result.content === "string") {
          framedContent = result.content + "\n\n" + framing;
        } else if (Array.isArray(result.content)) {
          // Add framing as an additional text block
          framedContent = [
            ...result.content,
            { type: "text", text: "\n\n" + framing }
          ];
        }
      }
      
      toolResults.push({
        type: "tool_result",
        tool_use_id: block.id,
        content: framedContent,
        is_error: !!result.isError,
      });
    }

    // Feed tool results back as the next user turn
    history.push({ role: "user", content: toolResults as Anthropic.ToolResultBlockParam[] });
    // Loop continues
  }

  // Hit the iteration cap — surface as an error-shaped result
  if (callbacks.onError) {
    callbacks.onError(`Tool loop exceeded ${MAX_ITERATIONS} iterations — stopping. The model may be stuck in a tool loop.`);
  }
  return { turnText, finalMessage, totalUsage, peakUsage, requestUsages, iterations, thinkingBlocks };
}

export { runToolLoop, MAX_ITERATIONS, GRYPHON_SDK_SYSTEM_PROMPT };