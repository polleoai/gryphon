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
interface ModelPricing {
    input: number;
    output: number;
    cached_input?: number;
    [rate: string]: number | undefined;
}
declare const MODEL_PRICES: Record<string, ModelPricing>;
declare const MODEL_ALIAS: Record<string, string>;
declare const DEFAULT_MODEL: string;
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
declare function resolveModel(alias: string | null | undefined): string;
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
declare function coerceToVendorModel(alias: string | null | undefined): string;
declare const CODEX_CLI_SUPPORTED_MODELS: Set<string>;
declare function priceFor(modelId: string): ModelPricing;
declare function ratesFor(modelId: string, promptTokens: number): ModelPricing;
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
declare function computeCost(usage: Record<string, unknown> | null | undefined, modelId: string): {
    cost: number;
    breakdown: {
        input: number;
        output: number;
        cachedTokens: number;
    };
};
/**
 * Returns the dropdown-ordered list of models for the panel header. Mirror
 * shape the chat-view consumes from anthropic-api: `[{ id, label }]`.
 */
declare function getModelDropdownOptions(): {
    id: string;
    label: string;
}[];
/**
 * Codex-CLI-specific dropdown — filters the OpenAI list to only models
 * confirmed to work with Codex CLI's ChatGPT-account auth path. See the
 * `CODEX_CLI_SUPPORTED_MODELS` block above for the empirically-tested
 * supported set and the rationale.
 */
declare function getCodexCliModelDropdownOptions(): {
    id: string;
    label: string;
}[];
declare const CODEX_CLI_DEFAULT_MODEL = "gpt-5.6-luna";
/**
 * Codex-CLI-specific resolver — like `coerceToVendorModel` but further
 * restricts to the ChatGPT-account-supported subset. Cross-vendor stale
 * ids (`sonnet`, `gemini-2.5-flash`), API-only ids (`gpt-5-mini`,
 * `gpt-4o`), and unknowns all fall through to the Codex default rather
 * than reaching codex's spawn arg and getting a 400 at request time.
 */
declare function coerceToCodexCliModel(alias: string | null | undefined): string;
export { MODEL_PRICES, MODEL_ALIAS, DEFAULT_MODEL, resolveModel, coerceToVendorModel, priceFor, ratesFor, computeCost, getModelDropdownOptions, CODEX_CLI_SUPPORTED_MODELS, CODEX_CLI_DEFAULT_MODEL, getCodexCliModelDropdownOptions, coerceToCodexCliModel, };
