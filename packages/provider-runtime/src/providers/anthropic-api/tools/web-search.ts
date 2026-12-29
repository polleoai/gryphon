/**
 * WebSearch tool — search the web via Brave Search API.
 *
 * Anthropic's first-party web search isn't exposed through the API, so
 * Anthropic API mode integrates with a third-party provider. Brave is the default:
 *   - Has a generous free tier (2000 queries/month)
 *   - Privacy-focused (no tracking, no Google logins)
 *   - Simple REST API (one auth header, JSON response)
 *
 * The user supplies their own Brave API key via plugin settings; the
 * tool gracefully degrades to an instructive error when no key is set
 * (rather than failing silently or pretending to search).
 *
 * Permission: read-only network. Refused only in plan mode.
 */
import { readJson } from "../../../host-response";

// These run in both the Obsidian renderer and headless Node paths (CLI probes,
// passive backend, hook/IPC subprocess) where `window` is unavailable, so bind
// the ambient timer global to a module-local. obsidianmd/prefer-window-timers
// accepts timer names that resolve to a local binding; window.* would throw in
// the headless paths.
const setTimeoutFn = setTimeout;


const SCHEMA = {
  name: "WebSearch",
  description:
    "Searches the web and returns ranked results with title, URL, and " +
    "snippet for each. Use this to find current information that isn't " +
    "in your training data, or to discover URLs you can then WebFetch.",
  input_schema: {
    type: "object",
    properties: {
      query: {
        type: "string",
        description: "The search query. Be specific — search engines don't read minds.",
      },
      max_results: {
        type: "integer",
        description: "Number of results to return (1-20). Default 10.",
      },
    },
    required: ["query"],
  },
};

// Network requests are routed through ctx.hostAdapter.fetch() (same
// reasoning as web-fetch.js — requestUrl in Obsidian, globalThis.fetch
// in headless). The module-level lazy require is gone; the adapter is
// injected at execute() time via ctx.

interface WebSearchInput {
  query?: unknown;
  max_results?: number | string;
}

// requestUrl-style response (Obsidian) or its headless equivalent.
interface HostResponse {
  status: number;
  json?: unknown;
  text?: unknown;
}

interface WebSearchHostAdapter {
  fetch(
    url: string,
    opts: { method: string; headers: Record<string, string>; throw: boolean },
  ): Promise<HostResponse>;
}

interface WebSearchToolContext {
  permissionMode?: string;
  plugin?: { settings?: { braveSearchApiKey?: string } } | null;
  hostAdapter: WebSearchHostAdapter;
}

interface BraveResult {
  title?: string;
  url?: string;
  description?: string;
}

interface BraveResponse {
  web?: { results?: BraveResult[] };
}

const BRAVE_ENDPOINT = "https://api.search.brave.com/res/v1/web/search";
const REQUEST_TIMEOUT_MS = 15_000;

async function execute(input: WebSearchInput, ctx: WebSearchToolContext) {
  const query = input.query;
  const maxResults = Math.min(20, Math.max(1, parseInt(String(input.max_results || 10), 10)));

  if (typeof query !== "string" || !query.trim()) {
    return _error("Missing or empty parameter: query");
  }

  if (ctx.permissionMode === "plan") {
    return _error(
      `Plan mode is active — WebSearch is not permitted. Describe the ` +
      `query you would run instead, or ask the user to switch modes.`
    );
  }

  const apiKey = (ctx.plugin && ctx.plugin.settings && ctx.plugin.settings.braveSearchApiKey) || "";
  if (!apiKey) {
    return _error(
      `Brave Search API key not configured. SDK-mode WebSearch requires ` +
      `a free Brave API key. Get one at https://brave.com/search/api/ and ` +
      `paste it into Settings → Gryphon → Brave Search API key. Until then, ` +
      `WebSearch is unavailable in Anthropic API mode (Claude Code mode uses Anthropic's ` +
      `built-in search and works without a Brave key).`
    );
  }

  const url = new URL(BRAVE_ENDPOINT);
  url.searchParams.set("q", query);
  url.searchParams.set("count", String(maxResults));

  // requestUrl doesn't support AbortSignal; enforce timeout via race.
  const timeoutError = new Error(`Brave Search timed out after ${REQUEST_TIMEOUT_MS / 1000}s`);
  const timeoutPromise = new Promise<never>((_, reject) => {
    setTimeoutFn(() => reject(timeoutError), REQUEST_TIMEOUT_MS);
  });

  const hostAdapter = ctx.hostAdapter;
  let response;
  try {
    response = await Promise.race([
      hostAdapter.fetch(url.toString(), {
        method: "GET",
        headers: {
          "Accept": "application/json",
          "X-Subscription-Token": apiKey,
        },
        throw: false,
      }),
      timeoutPromise,
    ]);
  } catch (e) {
    if (e === timeoutError) return _error(timeoutError.message);
    // The network's own words: marked as text from outside, and short, as in WebFetch.
    return { ..._error(`Brave Search request failed: ${String((e as Error).message).slice(0, 300)}`), fromOutside: true };
  }

  if (response.status === 401 || response.status === 403) {
    return _error(`Brave Search rejected the API key (HTTP ${response.status}). Check Settings → Gryphon → Brave Search API key.`);
  }
  if (response.status === 429) {
    return _error("Brave Search rate-limited. Wait a moment and retry, or check your monthly quota at brave.com/search/api/dashboard.");
  }
  if (response.status < 200 || response.status >= 300) {
    return _error(`Brave Search returned HTTP ${response.status}`);
  }

  // requestUrl's `.json` / `.text` properties, or fetch-style methods.
  const body = await readJson(response);
  if (!body || typeof body !== "object") {
    return _error("Brave Search returned empty or non-JSON response");
  }

  const brave = body as BraveResponse;
  const results = (brave.web && brave.web.results) || [];
  if (results.length === 0) {
    return _ok(`No results for "${query}".`);
  }

  const formatted = results.slice(0, maxResults).map((r: BraveResult, i: number) => {
    const title = r.title || "(no title)";
    const url = r.url || "";
    const snippet = (r.description || "").replace(/\s+/g, " ").trim();
    return `${i + 1}. ${title}\n   ${url}\n   ${snippet}`;
  });

  return _ok(
    `Top ${formatted.length} results for "${query}":\n\n` +
    formatted.join("\n\n")
  );
}

function _ok(text: string) {
  return { content: [{ type: "text", text }], isError: false };
}

function _error(text: string) {
  return { content: [{ type: "text", text: `Error: ${text}` }], isError: true };
}

export { SCHEMA, execute };