"use strict";
/**
 * Anthropic pricing view — thin derivation over the canonical registry.
 *
 * Public API matches what `provider-runtime/.../anthropic-api.js`
 * previously inlined (MODEL_PRICES, MODEL_ALIAS, resolveModel, priceFor,
 * computeCost), so this can be imported and re-exported without caller
 * changes.
 *
 * USD per million tokens. Cache-write tokens billed at 1.25× input rate
 * (5-min ephemeral); cache-read tokens billed at the model's `cached_input`
 * rate, or 0.1× input where the registry lists none (#59).
 * Source: Anthropic pricing page. Update registry.js when prices change.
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
exports.DEFAULT_MODEL = exports.MODEL_ALIAS = exports.MODEL_PRICES = void 0;
exports.resolveModel = resolveModel;
exports.priceFor = priceFor;
exports.ratesFor = ratesFor;
exports.computeCost = computeCost;
const registry = __importStar(require("../registry"));
// Guard against NaN / Infinity token counts from malformed usage objects.
// `|| 0` passes NaN through as 0 only after the logical-OR coercion, which
// means NaN || 0 = 0 — but that silently zeroes a bad field and lets the
// budget cap see $0 cost, bypassing the per-call ceiling. Explicit finite
// check makes the intent clear and future-proofs against undefined fields.
function _finite(n) {
    return (typeof n === "number" && Number.isFinite(n)) ? n : 0;
}
// Derive MODEL_PRICES object keyed by model id (back-compat shape).
// Includes `_default` fallback for unknown model ids — uses Sonnet
// (the mid-tier reference) so cost estimates are never wildly off.
const MODEL_PRICES = (() => {
    const out = {};
    for (const m of registry.modelsByVendor("anthropic")) {
        out[m.id] = m.pricing;
    }
    out._default = registry.VENDOR_FALLBACK_PRICING.anthropic;
    return out;
})();
exports.MODEL_PRICES = MODEL_PRICES;
// Derive cross-vendor + native-passthrough alias map.
// Cross-vendor: haiku/sonnet/opus/opus[1m] → concrete Anthropic ids.
// Native passthrough: concrete id → itself (so resolveModel is a no-op
// for callers already holding a concrete id).
const MODEL_ALIAS = (() => {
    const out = {};
    for (const [alias, perVendor] of Object.entries(registry.CROSS_VENDOR_ALIASES)) {
        const pv = perVendor;
        if (pv.anthropic)
            out[alias] = pv.anthropic;
    }
    for (const m of registry.modelsByVendor("anthropic")) {
        if (out[m.id] && out[m.id] !== m.id) {
            throw new Error(`pricing/anthropic.js: alias collision — concrete id "${m.id}" would overwrite ` +
                `cross-vendor mapping "${m.id}" → "${out[m.id]}". Rename either the model ` +
                `id or the cross-vendor alias in registry.js.`);
        }
        out[m.id] = m.id;
    }
    return out;
})();
exports.MODEL_ALIAS = MODEL_ALIAS;
const DEFAULT_MODEL = registry.defaultModelFor("anthropic");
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
 * Return the pricing object for a model id. Falls back to _default for
 * unknown ids (e.g. a future model id not yet in the registry).
 */
function priceFor(modelId) {
    return MODEL_PRICES[modelId] || MODEL_PRICES._default;
}
/**
 * #46: the rates one request pays — the model's long-context tier when its
 * prompt is over the tier's threshold, else its standard rates.
 */
function ratesFor(modelId, promptTokens) {
    const lc = registry.longContextFor(modelId, "anthropic");
    return lc && promptTokens > lc.above ? lc.pricing : priceFor(modelId);
}
/**
 * Compute USD cost for ONE Anthropic API request (tiers are per request:
 * price a multi-request turn by summing each request's cost).
 *
 * Cache-write tokens (cache_creation_input_tokens) billed at 1.25× input
 * rate; cache-read tokens (cache_read_input_tokens) billed at the model's
 * cached_input rate, else 0.1× input (#59). Returns a number (not an object).
 *
 * Return shape matches the existing anthropic-api.js behavior exactly:
 * a plain number representing total USD cost.
 */
function computeCost(usage, modelId) {
    if (!usage)
        return 0;
    // #46: the prompt-size tier is per request and counts every input token,
    // cache reads and writes included; over it, the whole request pays it.
    const promptTokens = _finite(usage.input_tokens) +
        _finite(usage.cache_creation_input_tokens) + _finite(usage.cache_read_input_tokens);
    const p = ratesFor(modelId, promptTokens);
    const inputTokens = _finite(usage.input_tokens) +
        _finite(usage.cache_creation_input_tokens) * 1.25; // write premium
    // #59: the model's listed cache-read rate; 0.1x input where none is listed.
    const readRate = p.cached_input ?? p.input * 0.1;
    const outputTokens = _finite(usage.output_tokens);
    return (inputTokens / 1_000_000) * p.input +
        (_finite(usage.cache_read_input_tokens) / 1_000_000) * readRate +
        (outputTokens / 1_000_000) * p.output;
}
