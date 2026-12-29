"use strict";
/**
 * Tool registry — single source of truth for SDK-mode tool schemas and
 * dispatchers.
 *
 * Tools register themselves by adding to TOOLS_BY_PHASE; the schemas
 * shipped to the API are derived from the active set, scoped by which
 * phases are enabled (read-only Phase 3, +write Phase 4, +bash/web
 * Phase 5). Permission-gated tools (Write/Edit/Bash) check the caller's
 * permissionMode in their execute() before performing the side effect.
 */
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.getActiveTools = getActiveTools;
exports.getToolSchemas = getToolSchemas;
exports.executeTool = executeTool;
exports.refuseUnofferedTool = refuseUnofferedTool;
const Read = __importStar(require("./read"));
const Glob = __importStar(require("./glob"));
const Grep = __importStar(require("./grep"));
const Write = __importStar(require("./write"));
const Edit = __importStar(require("./edit"));
const WebFetch = __importStar(require("./web-fetch"));
const WebSearch = __importStar(require("./web-search"));
const Bash = __importStar(require("./bash"));
const gryphon_protect_1 = require("@polleoai/gryphon-protect");
// Tool sets, grouped by phase. Each phase gates additional capabilities
// in the tool-loop so we can experiment with subsets if needed.
const READ_ONLY_TOOLS = [Read, Glob, Grep];
const WRITE_TOOLS = [Write, Edit];
const WEB_BASH_TOOLS = [WebFetch, WebSearch, Bash];
/**
 * Returns the active tool set based on which phases are enabled.
 * @param {object} opts — { allowWrite, allowWeb, allowBash }
 * @returns {Array<{SCHEMA, execute}>}
 */
function getActiveTools(opts = {}) {
    const tools = [...READ_ONLY_TOOLS];
    if (opts.allowWrite)
        tools.push(...WRITE_TOOLS);
    if (opts.allowWeb || opts.allowBash)
        tools.push(...WEB_BASH_TOOLS);
    return tools;
}
/**
 * Returns the schema array shipped to the Anthropic API.
 */
function getToolSchemas(opts = {}) {
    return getActiveTools(opts).map((t) => t.SCHEMA);
}
/**
 * Dispatch a tool_use block to its execute() handler.
 * Always returns a tool_result-shaped object; throws never escape.
 *
 * Phase gating is enforced at schema-ship time (see getToolSchemas): a
 * tool whose phase is disabled never reaches the model in the first place,
 * so the model can't name it in a tool_use block. This dispatcher matches
 * that posture — it accepts any registered tool name. If phases ever
 * need to be enforced at dispatch too (e.g., when ship-time and
 * dispatch-time schemas can diverge), pass `opts` through from the caller.
 *
 * @param {string} name   — tool name from the model's tool_use block
 * @param {object} input  — tool input args from the model
 * @param {object} ctx    — { vaultRoot, permissionMode, plugin, ... }
 * @returns {Promise<{content, isError}>}
 */
async function executeTool(name, input, ctx) {
    // Look up against the full registry — this dispatcher does NOT re-check
    // phase; the shipped schemas already did (see doc comment above).
    const allTools = getActiveTools({ allowWrite: true, allowWeb: true, allowBash: true });
    const tool = allTools.find((t) => t.SCHEMA.name === name);
    if (!tool) {
        return {
            content: [{
                    type: "text",
                    text: `Error: Unknown tool '${name}'. Available tools: ${allTools.map((t) => t.SCHEMA.name).join(", ")}`,
                }],
            isError: true,
        };
    }
    try {
        return _framed(name, input, await tool.execute(input || {}, ctx));
    }
    catch (e) {
        // Last-resort guard. A throwing tool would otherwise crash the loop.
        console.error(`[gryphon/sdk] Tool '${name}' threw:`, e);
        // It can quote what came from outside: a reply that isn't JSON stands in the error about it.
        const text = `Error executing ${name}: ${String(e?.message || e).slice(0, 300)}`;
        return _framed(name, input, { content: [{ type: "text", text }], isError: true, fromOutside: true });
    }
}
/**
 * What a tool brought in, marked as data and not instructions. Here, and not in the loops: this is the only
 * way to a tool's result, so no provider's loop can leave it out (until 2.14.4, OpenAI's and Google's did).
 * An error is our own text and stays as it is, unless the tool says that it repeats something from outside.
 */
function _framed(name, input, result) {
    if (!result || (result.isError && !result.fromOutside) || !gryphon_protect_1.untrustedFraming.shouldFrame(name))
        return result;
    const framing = "\n\n" + gryphon_protect_1.untrustedFraming.buildFraming({ tool: name, sourceDetail: gryphon_protect_1.untrustedFraming.describeSource(name, input) });
    return {
        ...result,
        content: Array.isArray(result.content) ? [...result.content, { type: "text", text: framing }] : result.content + framing,
    };
}
/**
 * Issue #48: the result for a tool_use whose name wasn't offered in THIS
 * request. The tool loops call it at dispatch, before executeTool, so model
 * output (say, steered by injected note content) never reaches a tool the
 * request didn't offer. It is an is_error result, paired with the tool_use,
 * so the history stays valid and the model can carry on with what it has.
 */
function refuseUnofferedTool(name) {
    return {
        content: [{
                type: "text",
                text: `Error: tool '${name}' is not available in this turn. Use only the tools offered in this request.`,
            }],
        isError: true,
    };
}
