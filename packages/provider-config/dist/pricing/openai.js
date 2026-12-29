"use strict";
/**
 * OpenAI pricing view — thin derivation over the canonical registry.
 *
 * Public API preserved exactly for back-compat with v1.x callers
 * (provider-runtime's openai-api provider, plugin settings UI).
 *
 * Long-context tiers (prompts > 272K input tokens) come from the registry's
 * `longContext` and are applied per request by computeCost (#46).
 *
 * Cached prompt tokens pay the model's `cached_input` rate (#59; OpenAI
 * lists a cached rate for every model). Until #59 they paid the full input
 * rate, the v1.2 decision taken before those rates were published.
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
exports.CODEX_CLI_DEFAULT_MODEL = exports.CODEX_CLI_SUPPORTED_MODELS = exports.DEFAULT_MODEL = exports.MODEL_ALIAS = exports.MODEL_PRICES = void 0;
exports.resolveModel = resolveModel;
exports.coerceToVendorModel = coerceToVendorModel;
exports.priceFor = priceFor;
exports.ratesFor = ratesFor;
exports.computeCost = computeCost;
exports.getModelDropdownOptions = getModelDropdownOptions;
exports.getCodexCliModelDropdownOptions = getCodexCliModelDropdownOptions;
exports.coerceToCodexCliModel = coerceToCodexCliModel;
const registry = __importStar(require("../registry"));
// Guard against NaN / Infinity token counts (see anthropic.js for rationale).
function _finite(n) {
    return (typeof n === "number" && Number.isFinite(n)) ? n : 0;
}
// Derive MODEL_PRICES object keyed by model id (back-compat shape).
// Includes `_default` fallback for unknown model ids.
const MODEL_PRICES = (() => {
    const out = {};
    for (const m of registry.modelsByVendor("openai"))
        out[m.id] = m.pricing;
    out._default = registry.VENDOR_FALLBACK_PRICING.openai;
    return out;
})();
exports.MODEL_PRICES = MODEL_PRICES;
// Derive cross-vendor + native-passthrough alias map.
// Cross-vendor: haiku/sonnet/opus/opus[1m] → concrete OpenAI ids.
// Native passthrough: concrete id → itself (so resolveModel is a no-op
// for callers already holding a concrete id).
const MODEL_ALIAS = (() => {
    const out = {};
    for (const [alias, perVendor] of Object.entries(registry.CROSS_VENDOR_ALIASES)) {
        const pv = perVendor;
        if (pv.openai)
            out[alias] = pv.openai;
    }
    for (const m of registry.modelsByVendor("openai")) {
        if (out[m.id] && out[m.id] !== m.id) {
            throw new Error(`pricing/openai.js: alias collision — concrete id "${m.id}" would overwrite ` +
                `cross-vendor mapping "${m.id}" → "${out[m.id]}". Rename either the model ` +
                `id or the cross-vendor alias in registry.js.`);
        }
        out[m.id] = m.id;
    }
    return out;
})();
exports.MODEL_ALIAS = MODEL_ALIAS;
const DEFAULT_MODEL = registry.defaultModelFor("openai");
exports.DEFAULT_MODEL = DEFAULT_MODEL;
/**
 * Resolve an alias or concrete model id to a concrete model id for this vendor.
 *
 * - Falsy input (null, undefined, "") → DEFAULT_MODEL.
 * - Known cross-vendor alias (haiku/sonnet/opus/opus[1m]) → vendor-specific concrete id.
 * - Known concrete id (native passthrough) → returned unchanged.
 * - Unknown id → returned unchanged (callers may layer `coerceToVendorModel`
 *   on top for vendor-strict resolution; this function is permissive).
 *
 * @param {string|null|undefined} alias
 * @returns {string} concrete model id
 */
function resolveModel(alias) {
    if (!alias)
        return DEFAULT_MODEL;
    return MODEL_ALIAS[alias] || alias;
}
/**
 * Provider-strict resolver — mirrors `resolveModel` but rejects cross-vendor
 * leakage. Used by the OpenAIProvider constructor so a stale
 * `settings.model = "gemini-2.5-flash"` (carried over from prior Gemini use)
 * does NOT reach OpenAI's API verbatim and 400. Forward-compat preserved
 * for ids in OpenAI's namespace (`gpt-`, `o3`, `o4`) so brand-new model
 * names work without a code update.
 *
 * Issue #27.
 */
function coerceToVendorModel(alias) {
    const resolved = resolveModel(alias);
    if (MODEL_PRICES[resolved])
        return resolved;
    if (typeof resolved === "string" && /^(gpt-|o3|o4)/i.test(resolved))
        return resolved;
    return DEFAULT_MODEL;
}
// CODEX_CLI_SUPPORTED_MODELS — derived from registry's codexCliSupported flag.
// See registry.js for empirical verdict + rationale.
const CODEX_CLI_SUPPORTED_MODELS = registry.codexCliSupportedModels();
exports.CODEX_CLI_SUPPORTED_MODELS = CODEX_CLI_SUPPORTED_MODELS;
function priceFor(modelId) {
    return MODEL_PRICES[modelId] || MODEL_PRICES._default;
}
// #46: the rates one request pays: the long-context tier when the prompt is
// over its threshold, else the standard rates.
function ratesFor(modelId, promptTokens) {
    const lc = registry.longContextFor(modelId, "openai");
    return lc && promptTokens > lc.above ? lc.pricing : priceFor(modelId);
}
/**
 * Compute USD cost for a single completion given OpenAI's token-usage block.
 *
 * Expected `usage` shape (from chat.completions response):
 *   {
 *     prompt_tokens: number,
 *     completion_tokens: number,
 *     prompt_tokens_details?: { cached_tokens?: number },
 *   }
 *
 * `prompt_tokens` includes the cached tokens: those pay `cached_input`
 * (#59), the rest `input`. `cachedTokens` is returned in the breakdown.
 *
 * @returns {{ cost: number, breakdown: { input: number, output: number, cachedTokens: number } }}
 */
function computeCost(usage, modelId) {
    if (!usage)
        return { cost: 0, breakdown: { input: 0, output: 0, cachedTokens: 0 } };
    const inputTokens = _finite(usage.prompt_tokens);
    // #46: per-request prompt-size tier; over it, the whole request pays it.
    const p = ratesFor(modelId, inputTokens);
    const outputTokens = _finite(usage.completion_tokens);
    const ptd = usage.prompt_tokens_details;
    const cachedTokens = _finite(ptd && ptd.cached_tokens);
    // #59: cached tokens are part of prompt_tokens; capped at it so a bad
    // usage block can't make the uncached share negative.
    const cached = Math.min(cachedTokens, inputTokens);
    const inputCost = ((inputTokens - cached) / 1_000_000) * p.input +
        (cached / 1_000_000) * (p.cached_input ?? p.input);
    const outputCost = (outputTokens / 1_000_000) * p.output;
    return {
        cost: inputCost + outputCost,
        breakdown: { input: inputCost, output: outputCost, cachedTokens },
    };
}
/**
 * Returns the dropdown-ordered list of models for the panel header. Mirror
 * shape the chat-view consumes from anthropic-api: `[{ id, label }]`.
 */
function getModelDropdownOptions() {
    return _dropdownOptions(false);
}
function _dropdownOptions(includeApiHidden) {
    return registry.dropdownFor("openai", { includeApiHidden }).map((o) => ({
        id: o.id,
        label: o.desc ? `${o.label} · ${o.desc}` : o.label,
    }));
}
/**
 * Codex-CLI-specific dropdown — filters the OpenAI list to only models
 * confirmed to work with Codex CLI's ChatGPT-account auth path. See the
 * `CODEX_CLI_SUPPORTED_MODELS` block above for the empirically-tested
 * supported set and the rationale.
 */
function getCodexCliModelDropdownOptions() {
    return _dropdownOptions(true).filter((opt) => CODEX_CLI_SUPPORTED_MODELS.has(opt.id));
}
// gpt-5.6-luna, not the API default gpt-6.1-sol: with a ChatGPT sign-in Codex
// refuses every GPT-6 id on older clients, and gpt-5.6-terra since late
// 12-2026 (see registry.ts OpenAI header).
const CODEX_CLI_DEFAULT_MODEL = "gpt-5.6-luna";
exports.CODEX_CLI_DEFAULT_MODEL = CODEX_CLI_DEFAULT_MODEL;
/**
 * Codex-CLI-specific resolver — like `coerceToVendorModel` but further
 * restricts to the ChatGPT-account-supported subset. Cross-vendor stale
 * ids (`sonnet`, `gemini-2.5-flash`), API-only ids (`gpt-5-mini`,
 * `gpt-4o`), and unknowns all fall through to the Codex default rather
 * than reaching codex's spawn arg and getting a 400 at request time.
 */
function coerceToCodexCliModel(alias) {
    const resolved = coerceToVendorModel(alias);
    if (CODEX_CLI_SUPPORTED_MODELS.has(resolved))
        return resolved;
    return CODEX_CLI_DEFAULT_MODEL;
}
