/**
 * settings-view.ts — Gryphon's portable settings renderer.
 *
 * `renderGryphonSettings(hostPlugin, containerEl, options?)` draws the
 * *portable config zone* — the Provider section (provider dropdown, CLI
 * paths, Anthropic/OpenAI/Google API keys, Brave key, the SDK toggles,
 * Block-REST toggle, connection timeout) and the Defaults section
 * (provider-aware Default model + effort, permissions, open-in-main-tab,
 * max file size). This is exactly the set of fields the provider runtime
 * consumes, and nothing that depends on plugin-only internals.
 *
 * Why a shared function (issue #14): consumers that embed Gryphon's chat
 * previously hand-mirrored every `new Setting(...)` row
 * and drifted — most visibly dropping the API-key inputs so API-key
 * providers were unconfigurable from the host. A single host-agnostic
 * renderer makes that drift structurally impossible: add a field here and
 * every consumer gets it for free.
 *
 * Host contract (the 2.4.x guarding rule): `hostPlugin` need only satisfy
 * `{ settings, saveSettings }`. Every Gryphon-internal touch
 * (`_resetActiveSessions`, `_announceProviderChange`, the
 * `gryphon:settings-changed` workspace trigger, `app`) is optional-chained
 * so a minimal host never crashes. The standalone plugin is itself a valid
 * host, so standalone Gryphon behaves and looks exactly as before.
 *
 * Security settings (issue #29): `claudeCodeInheritUserConfig`,
 * `obsidianRestApiPolicy` and `permissionMode` show their EFFECTIVE value
 * and write through `applySecuritySetting` (the machine-local store), never
 * straight into `hostPlugin.settings`. That needs the optional `app`
 * (vault path) and `manifest.id` (store namespace; or pass
 * `options.securityHostId`); without them the controls show protected
 * defaults and a write raises a visible error. `options.securityOverrides`
 * shows host-set keys disabled, "Set by <host>". `_vaultRoot()` is never
 * used for the security scope.
 *
 * The Gryphon-plugin-only zone (Security / Protected-Mode / provenance /
 * diagnostics) stays in `GryphonSettingTab` — it depends on `provenanceStore`,
 * `@polleoai/gryphon-protect`, and REST internals a generic host does not have.
 */

import { Setting, Notice } from "obsidian";
import type { App } from "obsidian";
import * as securityUi from "./security-settings";
import { MODELS, EFFORTS, PERMS, PROVIDER_PREFS, FALLBACK_PROVIDER_PREFS, visibleProviderPrefs, resolveConnectionTimeoutMs } from "./constants";
import * as runtime from "@polleoai/gryphon-provider-runtime";
import { getActiveProviderKind, describeProviderReadiness, humanizeFailureReason, friendlyProviderLabel } from "@polleoai/gryphon-provider-runtime";
import { renderTabbedSettings } from "./settings-tabs";
import { renderApprovedServersSetting } from "./mcp-approval-ui";
import { resolveCliPath as protectResolveCliPath } from "@polleoai/gryphon-protect";

// The "Test key" validators are imported when the user clicks Test, not at
// plugin start: the Anthropic and OpenAI provider modules load their SDKs on
// first use, and nothing here should pull a provider module into startup
// (#38). Subpath exports: this tsconfig's moduleResolution (node10)
// can't resolve `exports` subpaths, so the signatures are spelled out.
type TestKeyResult = { ok: boolean; message: string };
type TestKeyModule = { testApiKey: (apiKey: string) => Promise<TestKeyResult> };
type GoogleTestKeyModule = { testApiKey: (apiKey: string, hostAdapter: unknown) => Promise<TestKeyResult> };

/** The settings fields this renderer reads and writes (plus any other key). */
interface GryphonSettingsLike {
  [key: string]: unknown;
  providerPreference?: string;
  fallbackProviderPreference?: string;
  fallbackModel?: string;
  model?: string;
  effort?: string;
  anthropicApiKey?: string;
  openaiApiKey?: string;
  googleApiKey?: string;
  braveSearchApiKey?: string;
  autoCompactSdk?: boolean;
  autoRetryOnRateLimit?: boolean;
  useExactTokenCounting?: boolean;
  confirmOnContextOverflow?: boolean;
  openInMainTab?: boolean;
  connectionTimeoutMs?: number | null;
  maxReadFileSizeMb?: number;
}

/**
 * Host contract: `{ settings, saveSettings }` is required; everything else is
 * optional (see the module header).
 */
interface SettingsHost {
  settings: GryphonSettingsLike;
  saveSettings: () => Promise<void> | void;
  app?: App;
  manifest?: { id?: string; name?: string };
  hostAdapter?: unknown;
  _resetActiveSessions?: () => void;
  _announceProviderChange?: (prev: string, next: string) => void;
}

/** `{ rerenderSelf, rerenderAll }` from the tab harness. */
interface TabCtx {
  rerenderSelf: () => void;
  rerenderAll: () => void;
}

interface TabDescriptor {
  id: string;
  label: string;
  render: (panelEl: HTMLElement, ctx: TabCtx) => void;
}

/** Issue #29/#30 security options threaded through the panels. */
interface SecurityRenderOpts {
  securityOverrides?: Record<string, unknown> | null;
  securityHostId?: string;
  rerender?: () => void;
}

interface RenderSettingsOptions extends SecurityRenderOpts {
  chrome?: boolean;
  extraTabs?: TabDescriptor[];
  initialTabId?: string;
  onTabChange?: (id: string) => void;
}

interface ModelOption { id: string; label: string }

type CliFindKey = "findClaudeBinary" | "findCodexBinary" | "findGeminiBinary" | "findAntigravityBinary";

/** Element carrying the self-owned hover tooltip's state. */
type TooltipTarget = HTMLElement & { _gryphonTip?: string; _gryphonTipBound?: boolean };

/**
 * Pick a sensible default model id for the active provider when the
 * persisted settings.model is not recognized by that provider's model
 * list. Used on Provider switch (in the dropdown's onChange) so the
 * chat-view toolbar + Settings dropdown stay in lockstep without showing
 * a stale cross-vendor id (e.g. "gpt-5.4-mini" lingering after switching
 * to Claude Code).
 *
 * Returns the new model id (or the unchanged current id when it's already
 * valid for the active provider). Caller is responsible for persisting.
 */
function _resetModelForProvider(plugin: SettingsHost): string {
  const settings: GryphonSettingsLike = plugin.settings || {};
  const current = settings.model;
  const kind = getActiveProviderKind(plugin) || settings.providerPreference;

  if (kind === "openai-api" || kind === "codex-cli") {
    // codex-cli's ChatGPT-account auth supports a smaller subset
    // (see CODEX_CLI_SUPPORTED_MODELS); openai-api supports the full
    // dropdown. Pick the right resolver + default per provider so a stale
    // persisted id (e.g. gpt-5-mini after switching from openai-api to
    // codex-cli) is corrected to a working default.
    const openaiPricing = runtime.pricing.openai;
    const isCodex = kind === "codex-cli";
    const options = isCodex
      ? openaiPricing.getCodexCliModelDropdownOptions()
      : openaiPricing.getModelDropdownOptions();
    const fallback = isCodex
      ? openaiPricing.CODEX_CLI_DEFAULT_MODEL
      : openaiPricing.DEFAULT_MODEL;
    return options.some((o) => o.id === current) ? current : fallback;
  }
  if (kind === "google-api" || kind === "gemini-cli" || kind === "antigravity-cli") {
    // All three reuse Google's pricing tables, but antigravity-cli serves
    // only the ids agy's own catalog accepts — same shape as codex-cli above.
    const googlePricing = runtime.pricing.google;
    const isAgy = kind === "antigravity-cli";
    const options = isAgy
      ? googlePricing.getAntigravityCliModelDropdownOptions()
      : googlePricing.getModelDropdownOptions();
    const fallback = isAgy ? googlePricing.ANTIGRAVITY_CLI_DEFAULT_MODEL : googlePricing.DEFAULT_MODEL;
    return options.some((o) => o.id === current) ? current : fallback;
  }
  // claude-code / anthropic-api / null → Anthropic MODELS list.
  return MODELS.some((m) => m.value === current) ? current : "claude-sonnet-5-5";
}

/**
 * Model dropdown options ([{id, label}]) for a fallback provider KIND (issue
 * #15). Mirrors the per-vendor lists the Default-model dropdown uses, so the
 * Fallback-model picker offers exactly the models that kind can serve.
 */
function _fallbackModelOptions(kind: string): ModelOption[] {
  if (kind === "openai-api") {
    return runtime.pricing.openai.getModelDropdownOptions().map((o) => ({ id: o.id, label: o.label }));
  }
  if (kind === "codex-cli") {
    return runtime.pricing.openai.getCodexCliModelDropdownOptions().map((o) => ({ id: o.id, label: o.label }));
  }
  if (kind === "antigravity-cli") {
    return runtime.pricing.google.getAntigravityCliModelDropdownOptions().map((o) => ({ id: o.id, label: o.label }));
  }
  if (kind === "google-api" || kind === "gemini-cli") {
    return runtime.pricing.google.getModelDropdownOptions().map((o) => ({ id: o.id, label: o.label }));
  }
  // anthropic-api / claude-code → Anthropic MODELS list.
  return MODELS.map((m) => ({ id: m.value, label: m.label }));
}

/**
 * Model to pre-select for a fallback provider: that kind's own default when
 * it is offered, else the first option. Not simply `opts[0]` — dropdowns are
 * in registry order, so the first entry is the cheapest tier (Haiku) or,
 * for Codex, a model older clients reject.
 */
function _defaultFallbackModel(kind: string, opts: ModelOption[]): string {
  const preferred = runtime.defaultModelForKind(kind);
  if (preferred && opts.some((o) => o.id === preferred)) return preferred;
  return opts[0] ? opts[0].id : "";
}

/**
 * Which credential field key(s) the Setup panel must render for a provider
 * preference. Returns null for "auto"/unknown — the caller then renders the
 * collapsed all-credentials group. The string keys map to the per-credential
 * row renderers below.
 */
function _credentialFieldsFor(pref: string): string[] | null {
  switch (pref) {
    case "anthropic-api": return ["anthropicKey"];
    case "openai-api": return ["openaiKey"];
    case "google-api": return ["googleKey"];
    case "claude-code": return ["claudePath"];
    case "codex-cli": return ["codexPath"];
    case "gemini-cli": return ["geminiPath", "googleKey"];
    // antigravity-cli: no key row. `agy` authenticates itself (run it once
    // in a terminal), the way codex-cli uses `codex login` — a Google API
    // key field here would imply a credential Gryphon never forwards.
    case "antigravity-cli": return ["antigravityPath"];
    default: return null;
  }
}

// ---------------------------------------------------------------------------
// Per-credential row renderers (bodies copied verbatim from renderGryphonSettings;
// originals stay in place until Task 6). Container variable → passed panelEl;
// API-key rows call refreshChip() instead of updateProviderReadiness().
// ---------------------------------------------------------------------------

/**
 * Shared CLI-path settings row — the single pattern ALL three CLI providers
 * (Claude / Codex / Gemini) use, so the rows can never drift apart again (the
 * drift that hid the gemini-detection bug). Renders: an inline detection status
 * pill on the row name (✓ detected at <path> / ⚠ not detected, with Flatpak
 * guidance), a path text field, and a Re-detect button that clears the binary
 * discovery cache and re-probes.
 *
 * Issue #30: the path is machine-scoped. The field shows and writes THIS
 * machine's confirmed location for the renderer's `securityHostId` (an
 * embedder's own id, or "gryphon" standalone), never the vault's data.json;
 * a path inside the vault, relative, missing or not executable is refused
 * inline. The pill shows the binary a spawn would actually run.
 *
 * @param opts.settingsKey  the store key (claudePath / codexPath / geminiCliPath / antigravityPath)
 * @param opts.findKey      provider-runtime export name (findClaudeBinary / …)
 * @param opts.cliLabel     human label for the pill tooltip ("Gemini CLI")
 * @param opts.installHint  not-detected tooltip (non-Flatpak)
 * @param opts.flatpakHint  short install pointer shown in the Flatpak tooltip
 */
interface CliPathRowOpts {
  name: string;
  tooltip: string;
  settingsKey: string;
  findKey: CliFindKey;
  defaultPlaceholder: string;
  cliLabel: string;
  installHint: string;
  flatpakHint: string;
}

function renderCliPathRow(host: SettingsHost, panelEl: HTMLElement, opts: CliPathRowOpts, sec?: SecurityRenderOpts) {
  const { name, tooltip, settingsKey, findKey, defaultPlaceholder, cliLabel, installHint, flatpakHint } = opts;
  const kind = securityUi.cliKindForPathKey(settingsKey);
  const secOpts = _securityOpts(sec);
  const cliSetting = descToTooltip(new Setting(panelEl).setName(name), tooltip);
  const cliStatusPill = cliSetting.nameEl.createSpan({ cls: "gryphon-cli-status-pill" });
  let rejectedText = "";

  const resolved = () => protectResolveCliPath(kind, {
    app: host.app, hostPlugin: host, hostId: secOpts.hostId,
    overrides: { paths: (secOpts.overrides && (secOpts.overrides as { paths?: unknown }).paths) || {} },
  });

  const renderCliStatus = () => {
    cliStatusPill.empty();
    cliStatusPill.className = "gryphon-cli-status-pill";
    const flatpak = runtime.detectFlatpakSandbox();
    const r = resolved();
    if (rejectedText) {
      cliStatusPill.addClass("is-warn");
      cliStatusPill.setText("⚠ Not saved");
      attachHoverTooltip(cliStatusPill, rejectedText);
    } else if (r.path && r.unavailable === "too-old") {
      cliStatusPill.addClass("is-warn");
      cliStatusPill.setText("⚠ Too old");
      attachHoverTooltip(cliStatusPill, `${cliLabel} at ${runtime.displayPath(r.path)} is too old: older versions can run programs from a folder you open.\n\nRun \`claude update\`, then choose Re-detect.`);
    } else if (r.path && r.unavailable === "no-answer") {
      cliStatusPill.addClass("is-warn");
      cliStatusPill.setText("⚠ Didn't answer");
      attachHoverTooltip(cliStatusPill, `${cliLabel} is installed but didn't answer in time:\n${runtime.displayPath(r.path)}\n\nChoose Re-detect to ask again.`);
    } else if (r.path) {
      cliStatusPill.addClass("is-ok");
      const shown = runtime.displayPath(r.path);
      cliStatusPill.setText(`✓ ${shown}`);
      const how = r.source === "machine" ? "set on this computer" : r.source === "override" ? `set by ${securityUi.hostDisplayName(host, secOpts.hostId)}` : "detected";
      attachHoverTooltip(cliStatusPill, `${cliLabel} (${how}):\n${shown}`);
    } else if (flatpak.isFlatpak) {
      cliStatusPill.addClass("is-warn");
      cliStatusPill.setText("⚠ Not detected (Flatpak sandbox)");
      attachHoverTooltip(
        cliStatusPill,
        `Obsidian is running in a Flatpak sandbox (${flatpak.appId}) ` +
        `which can't see /usr/bin. Fix:\n\n` +
        `• Install ${cliLabel} somewhere under $HOME (${flatpakHint}), then Re-detect.\n\n` +
        `• OR grant sandbox access:\n` +
        `    flatpak override --user --filesystem=/usr:ro ${flatpak.appId}\n\n` +
        `Then restart Obsidian.`,
      );
    } else {
      cliStatusPill.addClass("is-warn");
      cliStatusPill.setText("⚠ Not detected");
      attachHoverTooltip(cliStatusPill, installHint);
    }
  };

  cliSetting
    .addText((text) => {
      const adapter = host.app?.vault?.adapter as { getBasePath?: () => string } | undefined;
      const detected = runtime[findKey](adapter?.getBasePath?.()); // never one that lies in this vault
      const eff = securityUi.effectiveSecurityFor(host, secOpts);
      return text
        .setPlaceholder(detected ? runtime.displayPath(detected) : defaultPlaceholder)
        .setValue((eff.paths && (eff.paths as Record<string, string | undefined>)[settingsKey]) || "")
        .onChange(async (value) => {
          try {
            await securityUi.applyCliPathSetting(host, settingsKey, value.trim() || null, secOpts);
            rejectedText = "";
          } catch (e) {
            // Refused (relative, missing, inside the vault, …): nothing is
            // saved, and the row says why. Typing a path passes through
            // invalid prefixes, so this is inline rather than a Notice.
            const err = e as Error | null | undefined;
            rejectedText = (err && err.message) || String(err);
          }
          host._resetActiveSessions?.();
          renderCliStatus();
        });
    })
    .addButton((btn) =>
      btn
        .setButtonText("Re-detect")
        .setTooltip("Clear the discovery cache and probe again")
        .onClick(() => {
          runtime.clearBinaryDiscoveryCache();
          // Re-detect may resolve a DIFFERENT binary (e.g. a freshly-installed
          // newer version) than the live session is bound to. Retire active
          // sessions so the next message rebinds — same teardown the path-field
          // onChange does, so the two stay consistent (consumer-teardown class).
          host._resetActiveSessions?.();
          renderCliStatus();
        }),
    );
  renderCliStatus();
}

function renderClaudePathRow(host: SettingsHost, panelEl: HTMLElement, sec?: SecurityRenderOpts) {
  renderCliPathRow(host, panelEl, {
    name: "Claude Code path",
    tooltip:
      "Leave empty for auto-detect (checks common locations + your " +
      "login-shell PATH). Used in Claude Code mode only.",
    settingsKey: "claudePath",
    findKey: "findClaudeBinary",
    defaultPlaceholder: "/usr/local/bin/claude",
    cliLabel: "Claude CLI",
    installHint:
      "Gryphon checked common install locations and your login-shell PATH. " +
      "Install claude (npm / brew / apt) and restart Obsidian, or set the full " +
      "path in the field on the right if it's already installed in a " +
      "non-standard location.",
    flatpakHint: "e.g. npm config set prefix ~/.npm-global && npm install -g @anthropic-ai/claude-code",
  }, sec);
}

function renderAnthropicKeyRow(host: SettingsHost, panelEl: HTMLElement, refreshChip: () => void) {
  let keyStatusEl: HTMLElement | null = null;
  descToTooltip(
    new Setting(panelEl).setName("Anthropic API key"),
    "Required for Anthropic API mode. Paste your key here — stored in plugin " +
    "data.json. (Advanced: ANTHROPIC_API_KEY env var also works, but " +
    "only if Obsidian was launched from a shell that has the variable. " +
    "macOS GUI launches via Finder/Dock/Spotlight do NOT see ~/.zshrc " +
    "env vars.)",
  )
    .addText((text) => {
      text.inputEl.type = "password";
      text
        .setPlaceholder("sk-ant-...")
        .setValue(host.settings.anthropicApiKey || "")
        .onChange(async (value) => {
          host.settings.anthropicApiKey = value.trim();
          await host.saveSettings();
          host._resetActiveSessions?.();
          if (keyStatusEl) keyStatusEl.setText("");
          refreshChip();
        });
    })
    .addButton((btn) =>
      btn
        .setButtonText("Test key")
        .onClick(async () => {
          btn.setDisabled(true).setButtonText("Testing...");
          const key =
            (host.settings.anthropicApiKey || "").trim() ||
            process.env.ANTHROPIC_API_KEY ||
            "";
          const { testApiKey } = (await import("@polleoai/gryphon-provider-runtime/providers/anthropic-api/anthropic-api")) as TestKeyModule;
          const { ok, message } = await testApiKey(key);
          btn.setDisabled(false).setButtonText("Test key");
          if (keyStatusEl) {
            keyStatusEl.setText(ok ? `✓ ${message}` : `✗ ${message}`);
            keyStatusEl.setCssStyles({ color: ok ? "var(--color-green)" : "var(--color-red)" });
          }
          new Notice(`Anthropic API key: ${ok ? "OK" : message}`);
        })
    )
    .then((setting) => {
      keyStatusEl = setting.descEl.createDiv({ cls: "setting-item-description" });
      keyStatusEl.setCssStyles({ marginTop: "4px" });
    });
}

function renderOpenAIKeyRow(host: SettingsHost, panelEl: HTMLElement, refreshChip: () => void) {
  let openaiKeyStatusEl: HTMLElement | null = null;
  descToTooltip(
    new Setting(panelEl).setName("OpenAI API key"),
    "Required for OpenAI API mode (v1.2.0). Paste your key here — " +
    "stored in plugin data.json. (Advanced: OPENAI_API_KEY env var " +
    "also works, but only if Obsidian was launched from a shell that " +
    "has the variable.)",
  )
    .addText((text) => {
      text.inputEl.type = "password";
      text
        .setPlaceholder("sk-...")
        .setValue(host.settings.openaiApiKey || "")
        .onChange(async (value) => {
          host.settings.openaiApiKey = value.trim();
          await host.saveSettings();
          host._resetActiveSessions?.();
          if (openaiKeyStatusEl) openaiKeyStatusEl.setText("");
          refreshChip();
        });
    })
    .addButton((btn) =>
      btn
        .setButtonText("Test key")
        .onClick(async () => {
          btn.setDisabled(true).setButtonText("Testing...");
          const key =
            (host.settings.openaiApiKey || "").trim() ||
            process.env.OPENAI_API_KEY ||
            "";
          const { testApiKey } = (await import("@polleoai/gryphon-provider-runtime/providers/openai-api/openai-api")) as TestKeyModule;
          const { ok, message } = await testApiKey(key);
          btn.setDisabled(false).setButtonText("Test key");
          if (openaiKeyStatusEl) {
            openaiKeyStatusEl.setText(ok ? `✓ ${message}` : `✗ ${message}`);
            openaiKeyStatusEl.setCssStyles({ color: ok ? "var(--color-green)" : "var(--color-red)" });
          }
          new Notice(`OpenAI API key: ${ok ? "OK" : message}`);
        })
    )
    .then((setting) => {
      openaiKeyStatusEl = setting.descEl.createDiv({ cls: "setting-item-description" });
      openaiKeyStatusEl.setCssStyles({ marginTop: "4px" });
    });
}

function renderGoogleKeyRow(host: SettingsHost, panelEl: HTMLElement, refreshChip: () => void) {
  let googleKeyStatusEl: HTMLElement | null = null;
  descToTooltip(
    new Setting(panelEl).setName("Google API key"),
    "Required for Google Gemini API mode (v1.2.0). Paste your key " +
    "here — stored in plugin data.json. Get one free at " +
    "aistudio.google.com/apikey. (Advanced: GOOGLE_API_KEY env var " +
    "also works, but only if Obsidian was launched from a shell that " +
    "has the variable.)",
  )
    .addText((text) => {
      text.inputEl.type = "password";
      text
        .setPlaceholder("AIza...")
        .setValue(host.settings.googleApiKey || "")
        .onChange(async (value) => {
          host.settings.googleApiKey = value.trim();
          await host.saveSettings();
          host._resetActiveSessions?.();
          if (googleKeyStatusEl) googleKeyStatusEl.setText("");
          refreshChip();
        });
    })
    .addButton((btn) =>
      btn
        .setButtonText("Test key")
        .onClick(async () => {
          btn.setDisabled(true).setButtonText("Testing...");
          const key =
            (host.settings.googleApiKey || "").trim() ||
            process.env.GOOGLE_API_KEY ||
            "";
          const { testApiKey } = (await import("@polleoai/gryphon-provider-runtime/providers/google-api/test-key")) as GoogleTestKeyModule;
          const { ok, message } = await testApiKey(key, host.hostAdapter);
          btn.setDisabled(false).setButtonText("Test key");
          if (googleKeyStatusEl) {
            googleKeyStatusEl.setText(ok ? `✓ ${message}` : `✗ ${message}`);
            googleKeyStatusEl.setCssStyles({ color: ok ? "var(--color-green)" : "var(--color-red)" });
          }
          new Notice(`Google API key: ${ok ? "OK" : message}`);
        })
    )
    .then((setting) => {
      googleKeyStatusEl = setting.descEl.createDiv({ cls: "setting-item-description" });
      googleKeyStatusEl.setCssStyles({ marginTop: "4px" });
    });
}

function renderCodexPathRow(host: SettingsHost, panelEl: HTMLElement, sec?: SecurityRenderOpts) {
  renderCliPathRow(host, panelEl, {
    name: "Codex CLI path",
    tooltip:
      "Optional. Required only when Provider is Codex CLI. Empty string " +
      "auto-detects: macOS checks /Applications/Codex.app/Contents/Resources/codex " +
      "first, then PATH and common bin directories. Auth is handled by the " +
      "CLI itself — run `codex login` in a terminal once after installing.",
    settingsKey: "codexPath",
    findKey: "findCodexBinary",
    defaultPlaceholder: "/Applications/Codex.app/Contents/Resources/codex",
    cliLabel: "Codex CLI",
    installHint:
      "Gryphon checked common install locations and your login-shell PATH. " +
      "Install Codex from https://chatgpt.com/codex (the macOS app installs the " +
      "CLI), or set the full path in the field on the right if it's already " +
      "installed in a non-standard location. After installing, run `codex login`.",
    flatpakHint: "see https://chatgpt.com/codex",
  }, sec);
}

function renderGeminiPathRow(host: SettingsHost, panelEl: HTMLElement, sec?: SecurityRenderOpts) {
  renderCliPathRow(host, panelEl, {
    name: "Gemini CLI path",
    tooltip:
      "Optional. Required only when Provider is Gemini CLI. Empty string " +
      "auto-detects via PATH and common bin directories. Auth uses the " +
      "Google API key field above (forwarded as GEMINI_API_KEY env var " +
      "to the CLI).",
    settingsKey: "geminiCliPath",
    findKey: "findGeminiBinary",
    defaultPlaceholder: "/opt/homebrew/bin/gemini",
    cliLabel: "Gemini CLI",
    installHint:
      "Gryphon checked common install locations and your login-shell PATH. " +
      "Install via `npm install -g @google/gemini-cli` and restart Obsidian, " +
      "or set the full path in the field on the right if it's already " +
      "installed in a non-standard location.",
    flatpakHint: "e.g. npm config set prefix ~/.npm-global && npm install -g @google/gemini-cli",
  }, sec);
}

function renderAntigravityPathRow(host: SettingsHost, panelEl: HTMLElement, sec?: SecurityRenderOpts) {
  renderCliPathRow(host, panelEl, {
    name: "Antigravity CLI path",
    tooltip:
      "Optional. Required only when Provider is Antigravity CLI. Empty " +
      "string auto-detects via PATH and common bin directories. Auth is " +
      "handled by the CLI itself — run `agy` in a terminal once after " +
      "installing and sign in there. No API key is used.",
    settingsKey: "antigravityPath",
    findKey: "findAntigravityBinary",
    // Verified against a real v1.1.8 install: the installer puts `agy` on
    // ~/.local/bin (macOS/Linux), NOT ~/.antigravity/bin.
    defaultPlaceholder: process.platform === "win32"
      ? "%LOCALAPPDATA%\\agy\\bin\\agy.exe"
      : "~/.local/bin/agy",
    cliLabel: "Antigravity CLI",
    installHint:
      "Gryphon checked common install locations and your login-shell PATH. " +
      "Install with " +
      (process.platform === "win32"
        ? "`irm https://antigravity.google/cli/install.ps1 | iex` (PowerShell) "
        : "`curl -fsSL https://antigravity.google/cli/install.sh | bash` ") +
      "and restart Obsidian, or set the full path in the field on the right " +
      "if it's already installed in a non-standard location. After installing, " +
      "run `agy` once to authenticate.",
    flatpakHint: "e.g. curl -fsSL https://antigravity.google/cli/install.sh | bash",
  }, sec);
}

// credential-key -> renderer. Key rows take refreshChip; path rows ignore it.
function _renderCredentialRow(key: string, host: SettingsHost, panelEl: HTMLElement, refreshChip: () => void, sec?: SecurityRenderOpts) {
  switch (key) {
    case "anthropicKey": return renderAnthropicKeyRow(host, panelEl, refreshChip);
    case "openaiKey":    return renderOpenAIKeyRow(host, panelEl, refreshChip);
    case "googleKey":    return renderGoogleKeyRow(host, panelEl, refreshChip);
    case "claudePath":   return renderClaudePathRow(host, panelEl, sec);
    case "codexPath":    return renderCodexPathRow(host, panelEl, sec);
    case "geminiPath":   return renderGeminiPathRow(host, panelEl, sec);
    case "antigravityPath": return renderAntigravityPathRow(host, panelEl, sec);
    default: throw new Error(`unknown credential key: ${key}`);
  }
}

const ALL_CREDENTIAL_KEYS = [
  "anthropicKey", "openaiKey", "googleKey",
  "claudePath", "codexPath", "geminiPath", "antigravityPath",
];

/**
 * Setup rows: quick-start callout + readiness chip + Provider dropdown +
 * provider-scoped credentials. (Fallback rows render separately, last in the
 * Models tab — see `renderFallbackRows`.)
 *
 * @param hostPlugin  minimal duck type `{ settings, saveSettings }`.
 * @param panelEl     element this panel owns and renders into.
 * @param ctx         `{ rerenderSelf, rerenderAll }` from the tab harness.
 * @param sec         issue #29/#30 `{ securityOverrides, securityHostId }` —
 *                    CLI-path rows write under that host's scope.
 */
function renderSetupPanel(hostPlugin: SettingsHost, panelEl: HTMLElement, ctx: TabCtx, sec?: SecurityRenderOpts) {
  // No "Provider" section heading — the tab is already labelled "Models" and
  // the Provider dropdown immediately follows, so a heading would just repeat
  // the word "Provider".

  // Proactive provider readiness (issue #16). When the selected provider can't
  // run, the Provider dropdown itself goes red-bordered and reveals the reason
  // on hover — no separate warning icon needed.
  let providerSelectEl: (HTMLSelectElement & TooltipTarget) | null = null;
  const updateProviderReadiness = () => {
    if (!providerSelectEl) return;
    const { ready, reason } = describeProviderReadiness(hostPlugin);
    const bad = !ready && !!reason;
    if (typeof providerSelectEl.toggleClass === "function") {
      providerSelectEl.toggleClass("gryphon-input-error", bad);
    }
    if (bad) {
      const why = humanizeFailureReason(reason);
      const detail =
        `${why.charAt(0).toUpperCase()}${why.slice(1)} — this provider can't run, ` +
        `so it won't be used for your requests. Fix it above, or choose a ` +
        `different provider.`;
      attachHoverTooltip(providerSelectEl, detail);
    } else {
      // Usable again — clear any stale warning so hovering the dropdown is silent.
      providerSelectEl._gryphonTip = "";
    }
  };

  descToTooltip(
    new Setting(panelEl).setName("Provider"),
    "SDK uses the Anthropic API directly (recommended — pay-per-token, " +
    "unambiguously covered by your Anthropic API agreement). CLI spawns " +
    "a locally-installed `claude` binary as a subprocess — confirm your " +
    "usage complies with Anthropic's terms before enabling.",
  )
    .addDropdown((drop) => {
      providerSelectEl = drop.selectEl;
      for (const p of visibleProviderPrefs(PROVIDER_PREFS, hostPlugin.settings.providerPreference)) {
        drop.addOption(p.value, `${p.label} — ${p.desc}`);
      }
      drop.setValue(hostPlugin.settings.providerPreference || "auto");
      drop.onChange(async (value) => {
        const prevPreference = hostPlugin.settings.providerPreference || "auto";
        hostPlugin.settings.providerPreference = value;
        hostPlugin.settings.model = _resetModelForProvider(hostPlugin);
        await hostPlugin.saveSettings();
        hostPlugin._resetActiveSessions?.();
        if (prevPreference !== value) {
          hostPlugin._announceProviderChange?.(prevPreference, value);
        }
        ctx.rerenderAll();
      });
    })
    .then(() => {
      updateProviderReadiness();
    });

  // Provider-scoped credentials.
  const pref = hostPlugin.settings.providerPreference || "auto";
  const fields = _credentialFieldsFor(pref);
  if (fields) {
    for (const key of fields) {
      _renderCredentialRow(key, hostPlugin, panelEl, updateProviderReadiness, sec);
    }
  } else {
    // auto / unknown → collapsed group with ALL credential fields.
    const details = panelEl.createEl("details", { cls: "gryphon-credentials-group" });
    details.createEl("summary", { text: "Configure credentials", cls: "gryphon-credentials-summary" });
    for (const key of ALL_CREDENTIAL_KEYS) {
      _renderCredentialRow(key, hostPlugin, details, updateProviderReadiness, sec);
    }
  }

}

/**
 * Fallback provider + model rows (issue #15). Rendered LAST in the Models tab —
 * after the primary provider/credentials AND the default model settings — so the
 * secondary failover choice never splits the primary model configuration.
 * Fallback-provider change re-renders the whole Models panel (`ctx.rerenderSelf`)
 * so the conditional Fallback-model row appears/updates.
 */
function renderFallbackRows(hostPlugin: SettingsHost, panelEl: HTMLElement, ctx: TabCtx) {
  descToTooltip(
    new Setting(panelEl).setName("Fallback provider"),
    "When the active provider can't serve a request — no key/CLI, invalid " +
    "key, no credit, quota, or rate-limit — Gryphon retries once with this " +
    "provider and reports which one answered. Genuine content errors never " +
    "trigger failover. 'No fallback' surfaces a clear error instead.",
  )
    .addDropdown((drop) => {
      for (const p of visibleProviderPrefs(FALLBACK_PROVIDER_PREFS, hostPlugin.settings.fallbackProviderPreference)) {
        drop.addOption(p.value, `${p.label} — ${p.desc}`);
      }
      drop.setValue(hostPlugin.settings.fallbackProviderPreference || "none");
      drop.onChange(async (value) => {
        hostPlugin.settings.fallbackProviderPreference = value;
        if (value === "none" || value === "auto") {
          hostPlugin.settings.fallbackModel = "";
        } else {
          const opts = _fallbackModelOptions(value);
          const current = hostPlugin.settings.fallbackModel;
          hostPlugin.settings.fallbackModel =
            opts.some((o) => o.id === current) ? current : _defaultFallbackModel(value, opts);
        }
        await hostPlugin.saveSettings();
        ctx.rerenderSelf();
      });
    });

  // Fallback model — only meaningful for an explicit fallback provider.
  const fbPref = hostPlugin.settings.fallbackProviderPreference || "none";
  if (fbPref !== "none" && fbPref !== "auto") {
    const fbModels = _fallbackModelOptions(fbPref);
    if (fbModels.length && !fbModels.some((o) => o.id === hostPlugin.settings.fallbackModel)) {
      hostPlugin.settings.fallbackModel = _defaultFallbackModel(fbPref, fbModels);
      void hostPlugin.saveSettings();
    }
    new Setting(panelEl)
      .setName("Fallback model")
      .addDropdown((drop) => {
        for (const m of fbModels) drop.addOption(m.id, m.label);
        drop.setValue(hostPlugin.settings.fallbackModel || (fbModels[0] && fbModels[0].id) || "");
        drop.onChange(async (value) => {
          hostPlugin.settings.fallbackModel = value;
          await hostPlugin.saveSettings();
        });
      });
  }
}

// Self-owned hover tooltip. Neither Obsidian's setTooltip nor the native
// `title` attribute renders reliably inside the settings modal (Obsidian's
// tooltip layer misbehaves there, and Obsidian suppresses native titles
// app-wide), so we own the whole thing: a single body-appended, position-fixed
// element shown on mouseenter. Immune to Obsidian's tooltip system, native
// suppression, and settings-container clipping.
let _hoverTipEl: HTMLElement | null = null;
function _hoverTip(): HTMLElement {
  const doc: Document = typeof activeDocument !== "undefined" ? activeDocument : document;
  if (!_hoverTipEl || !(doc.body && doc.body.contains(_hoverTipEl))) {
    // Visibility is class-driven (.is-visible); position is set dynamically
    // via setCssStyles — both keep `element.style.* =` out of the code per the
    // obsidianmd no-static-styles-assignment rule.
    _hoverTipEl = doc.body.createDiv({ cls: "gryphon-hover-tooltip" });
  }
  return _hoverTipEl;
}
/**
 * Remove the body-appended hover-tooltip singleton. Obsidian asks plugins to
 * clean up DOM they add to `document.body`; the standalone plugin calls this
 * from `onunload()`. Safe to call when nothing was ever shown (no-op).
 */
function disposeHoverTooltip() {
  if (_hoverTipEl && typeof _hoverTipEl.remove === "function") _hoverTipEl.remove();
  _hoverTipEl = null;
}

function attachHoverTooltip(el: TooltipTarget | null, text: string) {
  if (!el || !text || typeof el.addEventListener !== "function") return;
  // Idempotent: store the (possibly updated) text and bind listeners once, so
  // callers that re-render the same element (e.g. the CLI status pill) don't
  // stack duplicate handlers.
  el._gryphonTip = text;
  // NB: deliberately NOT setting aria-label — Obsidian's global tooltip handler
  // fires on aria-label and would render a SECOND (native) tooltip on top of
  // this self-owned one.
  if (el._gryphonTipBound) return;
  el._gryphonTipBound = true;
  // mouseover/mouseout rather than mouseenter/leave: they fire more eagerly
  // (including right after the window regains focus) so the tooltip doesn't
  // need a priming click. mouseout to a child is ignored so it doesn't flicker.
  const show = () => {
    if (!el._gryphonTip) return;
    const tip = _hoverTip();
    tip.empty();
    tip.setText(el._gryphonTip);
    tip.addClass("is-visible");
    const r = el.getBoundingClientRect();
    const win: Window = typeof activeWindow !== "undefined" ? activeWindow : window;
    const tipW = tip.offsetWidth || 0;
    let left = r.left;
    const max = (win.innerWidth || 0) - tipW - 8;
    if (max > 0 && left > max) left = Math.max(8, max);
    tip.setCssStyles({ left: `${Math.round(left)}px`, top: `${Math.round(r.bottom + 6)}px` });
  };
  const hide = () => { if (_hoverTipEl) _hoverTipEl.removeClass("is-visible"); };
  el.addEventListener("mouseover", show);
  el.addEventListener("mouseout", (e: MouseEvent) => {
    if (e && e.relatedTarget && el.contains && el.contains(e.relatedTarget as Node)) return;
    hide();
  });
}

/**
 * Collapse a Setting row's description into a hover tooltip, attached to an
 * `(i)` info icon appended to the row's name span. Shared by the renderer and
 * (via delegation) by GryphonSettingTab's Gryphon-only zone so the info-icon
 * affordance is consistent across the whole settings tab.
 */
function descToTooltip(setting: Setting, tooltipText: string): Setting {
  if (setting == null || !tooltipText) return setting;
  setting.setDesc("");
  const info = setting.nameEl.createSpan({
    cls: "gryphon-info-icon gryphon-info-icon-inline",
    attr: { tabindex: "0" },
  });
  info.createSpan({ text: "i", cls: "gryphon-info-icon-glyph" });
  attachHoverTooltip(info, tooltipText);
  return setting;
}

/**
 * Render a section heading. With no `toggleKey` it's a lightweight h3-style
 * div (Provider / Defaults / Diagnostics). With a `toggleKey` it renders as
 * an Obsidian Setting row carrying a master toggle bound to
 * `plugin.settings[toggleKey]` — used by the Gryphon-only Security zone, which
 * is why this helper takes `plugin` explicitly (the renderer's portable zone
 * only ever uses the no-toggle form).
 */
function renderSectionHeading(
  parentEl: HTMLElement,
  opts: { title: string; tooltip?: string; toggleKey?: string; onToggle?: (value: boolean) => void },
  plugin: SettingsHost,
): HTMLElement | Setting {
  const { title, tooltip, toggleKey, onToggle } = opts;

  if (!toggleKey) {
    const wrap = parentEl.createDiv({ cls: "gryphon-section-heading" });
    wrap.createDiv({ text: title, cls: "gryphon-section-heading-label" });
    if (tooltip) {
      const info = wrap.createSpan({
        cls: "gryphon-info-icon",
        attr: { tabindex: "0" },
      });
      info.createSpan({ text: "i", cls: "gryphon-info-icon-glyph" });
      attachHoverTooltip(info, tooltip);
    }
    return wrap;
  }

  const setting = new Setting(parentEl).setName(title);
  setting.settingEl.classList.add(
    "gryphon-section-heading",
    "gryphon-section-heading-row",
  );
  if (tooltip) descToTooltip(setting, tooltip);
  else setting.setDesc("");
  // Issue #29: a weakening key (Protected Mode) shows the effective value
  // and writes the machine store; any other key is a plain data.json toggle.
  const isSecurity = (securityUi.WEAKENING_KEYS as readonly string[]).includes(toggleKey);
  setting.addToggle((toggle) => {
    const current = isSecurity
      ? securityUi.effectiveSecurityFor(plugin)[toggleKey] !== false
      : plugin.settings[toggleKey] !== false;
    toggle.setValue(current).onChange(async (value) => {
      if (isSecurity) {
        try {
          await securityUi.applySecuritySetting(plugin, toggleKey, !!value);
        } catch (e) {
          securityUi.reportSecurityWriteError(e);
          toggle.setValue(current);
          return;
        }
      } else {
        plugin.settings[toggleKey] = !!value;
        await plugin.saveSettings();
      }
      if (onToggle) onToggle(!!value);
    });
  });
  return setting;
}

/**
 * Issue #29: options for a security control — the renderer's
 * `securityOverrides` / `securityHostId`, in the shape applySecuritySetting
 * and effectiveSecurityFor take.
 */
function _securityOpts(sec: SecurityRenderOpts | null | undefined): { overrides: Record<string, unknown> | null; hostId: string | undefined } {
  return { overrides: (sec && sec.securityOverrides) || null, hostId: sec && sec.securityHostId };
}

/**
 * Issue #29: write a security key from a Settings control. Returns true on
 * success; on failure shows the Notice and returns false.
 */
async function _writeSecurity(hostPlugin: SettingsHost, key: string, value: unknown, sec: SecurityRenderOpts | undefined): Promise<boolean> {
  try {
    await securityUi.applySecuritySetting(hostPlugin, key, value, _securityOpts(sec));
    return true;
  } catch (e) {
    securityUi.reportSecurityWriteError(e);
    return false;
  }
}

/**
 * Issue #29: under a security control, the rows that explain its value:
 *   - set by the host plugin (securityOverrides) → "Set by <host>";
 *   - no security scope → "protections forced on";
 *   - the vault's settings file requests a weaker value not confirmed on
 *     this machine → "Vault file requests <value>, not confirmed on this
 *     machine — Confirm…", which opens the same prompt the chat view hosts.
 * Returns the row's Setting, or null when nothing needs explaining.
 */
function renderUnconfirmedSecurityRow(panelEl: HTMLElement, hostPlugin: SettingsHost, key: string, sec: SecurityRenderOpts | undefined): Setting | null {
  const opts = _securityOpts(sec);
  const { scope } = securityUi.securityScopeFor(hostPlugin, opts);
  const eff = securityUi.effectiveSecurityFor(hostPlugin, opts);
  if (eff.source[key] === "override") {
    return new Setting(panelEl).setDesc(`Set by ${securityUi.hostDisplayName(hostPlugin, opts.hostId)}.`);
  }
  if (!scope) {
    return new Setting(panelEl).setDesc("⚠ Protections forced on: Gryphon couldn't identify this vault/host, so this can't be changed here.");
  }
  if (!(eff.unconfirmed as readonly string[]).includes(key)) return null;
  const requested = securityUi.describeSecurityValue(key, hostPlugin.settings && hostPlugin.settings[key]);
  const row = new Setting(panelEl).setDesc(
    `⚠ Vault file requests ${requested}, not confirmed on this machine for ` +
    `${securityUi.hostDisplayName(hostPlugin, scope.hostId)}.`,
  );
  row.addButton((btn) => btn.setButtonText("Confirm…").onClick(() => {
    securityUi.maybePromptVaultSecurity(hostPlugin.app, hostPlugin, {
      ...opts, force: true, onDone: () => { if (sec && sec.rerender) sec.rerender(); },
    });
  }));
  return row;
}

/**
 * Render Gryphon's portable config zone (Provider + Defaults) into
 * `containerEl`.
 *
 * @param hostPlugin  minimal duck type `{ settings, saveSettings }`; may also
 *                    carry `app` + Gryphon-internal methods (all optional).
 * @param containerEl element the renderer owns and re-renders.
 * @param options     `{ chrome?, extraTabs?, initialTabId?, onTabChange? }`
 *                    - `chrome` (default true): when false, suppress the
 *                      quick-start callout + manual link (the embedded case).
 *                    - `extraTabs`: additional `TabDescriptor[]` appended after
 *                      the built-in Setup/Defaults/Advanced tabs.
 *                    - `initialTabId`: which tab to activate on first render.
 *                    - `onTabChange`: called with the tab id on activation.
 *                    - `securityOverrides` / `securityHostId` (issue #29):
 *                      the same values the host passes its chat view, so
 *                      both show the same effective security settings.
 */
function renderGryphonSettings(hostPlugin: SettingsHost, containerEl: HTMLElement, options?: RenderSettingsOptions | null) {
  options = options || {};
  const sec: SecurityRenderOpts = { securityOverrides: options.securityOverrides, securityHostId: options.securityHostId };

  const extraTabs = Array.isArray(options.extraTabs) ? options.extraTabs : [];

  const tabs: TabDescriptor[] = [
    // "Models" combines provider selection + scoped credentials + fallback
    // (Setup) with the per-session default model / effort / permissions
    // (Defaults) — they're all "which model am I talking to, and how" — into
    // one tab. "Models" is the term Cursor / Continue / OpenRouter / Jan /
    // LM Studio use for this surface.
    {
      id: "models",
      label: "Models",
      render: (panelEl, ctx) => {
        // Two outlined groups so the primary model choice and the fallback
        // read as distinct sections. Provider + credentials + per-session
        // defaults form the "Model" group; the failover provider/model is its
        // own "Fallback" group below it.
        const modelGroup = panelEl.createDiv("gryphon-settings-group");
        modelGroup.createDiv({ cls: "gryphon-settings-group-label", text: "Model" });
        renderSetupPanel(hostPlugin, modelGroup, ctx, sec);
        renderDefaultsPanel(hostPlugin, modelGroup, ctx, { ...sec, rerender: () => ctx && ctx.rerenderSelf && ctx.rerenderSelf() });

        const fallbackGroup = panelEl.createDiv("gryphon-settings-group");
        fallbackGroup.createDiv({ cls: "gryphon-settings-group-label", text: "Fallback" });
        renderFallbackRows(hostPlugin, fallbackGroup, ctx);
      },
    },
    { id: "advanced", label: "Advanced", render: (panelEl, ctx) => renderAdvancedPanel(hostPlugin, panelEl, ctx, { ...sec, rerender: () => ctx && ctx.rerenderSelf && ctx.rerenderSelf() }) },
    ...extraTabs,
  ];

  return renderTabbedSettings(containerEl, tabs, {
    initialTabId: options.initialTabId,
    onTabChange: options.onTabChange,
  });
}

/**
 * Advanced tab: optional Brave key + tuning toggles + connection timeout +
 * max file size. Niche knobs kept out of the primary Setup path.
 */
function renderAdvancedPanel(hostPlugin: SettingsHost, panelEl: HTMLElement, ctx: TabCtx, sec?: SecurityRenderOpts) {
  const secEff = securityUi.effectiveSecurityFor(hostPlugin, _securityOpts(sec));
  // Copy verbatim (originals remain in the flat renderGryphonSettings until
  // Task 6 deletes them), rendering into `panelEl` instead of `containerEl`.
  // No logic change.

  descToTooltip(
    new Setting(panelEl).setName("Brave Search API key"),
    "Optional. Enables SDK-mode WebSearch. Free at brave.com/search/api/ " +
    "(2000 queries/month). Claude Code mode uses Anthropic's built-in search and " +
    "ignores this.",
  )
    .addText((text) => {
      text.inputEl.type = "password";
      text
        .setPlaceholder("BSA...")
        .setValue(hostPlugin.settings.braveSearchApiKey || "")
        .onChange(async (value) => {
          hostPlugin.settings.braveSearchApiKey = value.trim();
          await hostPlugin.saveSettings();
          hostPlugin._resetActiveSessions?.();
        });
    });

  // Issue #25: off by default — a Gryphon chat runs without the user's
  // personal plugins / hooks / MCP servers. Issue #27: either way, the
  // vault's own .claude/settings files never load (they can run commands),
  // and MCP is always an explicit list. The signature check in chat-view
  // respawns on next message.
  descToTooltip(
    new Setting(panelEl).setName("Use my personal Claude Code configuration (plugins, hooks, MCP servers)"),
    "Claude Code mode only. Off (default): your personal plugins, hooks, " +
    "MCP servers and auto-memory stay out of the chat, and so do your " +
    "personal permission allow/deny rules; Gryphon's protected patterns " +
    "still apply. On: chats load your personal Claude Code settings and " +
    "the MCP servers in your ~/.claude.json. claude.ai connectors and MCP " +
    "servers provided by your Claude Code plugins don't load. Either way, " +
    "settings files inside the vault (.claude/settings.json and " +
    "settings.local.json) are never loaded, because they can run commands, " +
    "and MCP servers defined in the vault run only after you approve them. " +
    "Takes effect on your next message. Plugins that embed Gryphon may set " +
    "this for you, and their setting overrides this toggle.",
  )
    .addToggle((toggle) => {
      const current = secEff.claudeCodeInheritUserConfig === true;
      toggle.setValue(current)
        .setDisabled(secEff.source.claudeCodeInheritUserConfig === "override")
        .onChange(async (value) => {
          if (!(await _writeSecurity(hostPlugin, "claudeCodeInheritUserConfig", !!value, sec))) toggle.setValue(current);
        });
    });
  renderUnconfirmedSecurityRow(panelEl, hostPlugin, "claudeCodeInheritUserConfig", sec);

  // Issue #25 rev 2: vault .mcp.json servers run only once approved, and
  // the approvals live outside the vault. List + revoke for this vault.
  renderApprovedServersSetting(hostPlugin, panelEl, descToTooltip);

  descToTooltip(
    new Setting(panelEl).setName("Auto-compact at 95% (SDK mode)"),
    "Automatically summarize and reset the conversation when context " +
    "fills up. Disable to get an explicit \"context full\" warning at " +
    "95% and run /compact manually instead. Claude Code mode handles " +
    "its own auto-compaction and ignores this.",
  )
    .addToggle((toggle) =>
      toggle.setValue(hostPlugin.settings.autoCompactSdk !== false).onChange(async (value) => {
        hostPlugin.settings.autoCompactSdk = value;
        await hostPlugin.saveSettings();
      })
    );

  // Issue #34 deferred: opt-in auto-retry on rate-limit. Off by
  // default — automatic retries can pile up unintended cost on
  // metered APIs. When on, a single retry fires after the parsed
  // retry-after window (capped at 60s); a second 429 does not chain.
  descToTooltip(
    new Setting(panelEl).setName("Auto-retry on rate-limit"),
    "When a send fails with a rate-limit error and the response " +
    "includes a precise retry-after delay (≤60s), Gryphon will " +
    "automatically resubmit your prompt once after the window expires. " +
    "If turned off, your prompt is preserved in the input box and " +
    "you press Send manually when ready. Per-day quota errors are " +
    "never auto-retried.",
  )
    .addToggle((toggle) =>
      toggle.setValue(hostPlugin.settings.autoRetryOnRateLimit === true).onChange(async (value) => {
        hostPlugin.settings.autoRetryOnRateLimit = value;
        await hostPlugin.saveSettings();
      })
    );

  // v1.7.0 F1 — opt-out for SDK-mode authoritative token counting.
  // Anthropic's `messages.countTokens` endpoint is free (no charge,
  // no generation) and gives an exact pre-send token count. Default
  // on. Users who prefer zero "background" network activity can
  // disable; the heuristic estimator handles both CLI mode and the
  // SDK-disabled path.
  descToTooltip(
    new Setting(panelEl).setName("Use exact token counts (SDK mode)"),
    "When using the Anthropic API provider, Gryphon calls the free " +
    "messages.countTokens endpoint on debounced typing pauses to show " +
    "an exact projected context size before send. Anthropic does not " +
    "charge for this endpoint. Disable to keep all pre-send context " +
    "computation strictly local (the heuristic estimator is used as " +
    "the fallback). CLI providers (claude-code / codex-cli / gemini-cli / " +
    "antigravity-cli) are unaffected — they always use the local heuristic.",
  )
    .addToggle((toggle) =>
      toggle.setValue(hostPlugin.settings.useExactTokenCounting !== false).onChange(async (value) => {
        hostPlugin.settings.useExactTokenCounting = value;
        await hostPlugin.saveSettings();
      })
    );

  // v1.7.0 F1 — confirm modal when projected context is ≥95% of the
  // model's window. Default on. Users who push the limit on purpose
  // (one-shot long-context prompts where they know what they're doing)
  // can disable so the modal doesn't get in the way.
  descToTooltip(
    new Setting(panelEl).setName("Confirm before overflow sends"),
    "When the projected context for the next send is at or above " +
    "95% of the model's window, Gryphon shows a confirmation modal " +
    "with recovery suggestions (switch model / /compact / /clear). " +
    "Disable to send without confirmation even when overflow is likely.",
  )
    .addToggle((toggle) =>
      toggle.setValue(hostPlugin.settings.confirmOnContextOverflow !== false).onChange(async (value) => {
        hostPlugin.settings.confirmOnContextOverflow = value;
        await hostPlugin.saveSettings();
      })
    );

  // v1.7.0 F4 — Obsidian REST API access policy. Blocks claude-code's
  // built-in WebFetch from reaching the obsidian-local-rest-api
  // plugin on loopback (127.0.0.1:27124). Default blocked because
  // unrestricted access has been seen producing 500+ enumeration GETs
  // per question when vault-native search would close it in one call.
  // Users who actually want REST integration can flip this on per
  // session via the chat toolbar chip; the setting here defines the
  // start-of-session default.
  descToTooltip(
    new Setting(panelEl).setName("Block Obsidian REST API access"),
    "When on (default), Gryphon denies WebFetch calls to the Obsidian " +
    "REST API plugin on loopback. This prevents the language model " +
    "from enumerating the vault via REST when a single grep would " +
    "answer the same question. Turn off to let the model reach " +
    "127.0.0.1:27124 freely; a warning toast still fires when GETs " +
    "exceed the threshold below in one turn.",
  )
    .addToggle((toggle) => {
      const current = secEff.obsidianRestApiPolicy !== "allowed";
      toggle.setValue(current)
        .setDisabled(secEff.source.obsidianRestApiPolicy === "override")
        .onChange(async (value) => {
          if (!(await _writeSecurity(hostPlugin, "obsidianRestApiPolicy", value ? "blocked" : "allowed", sec))) {
            toggle.setValue(current);
            return;
          }
          try {
            // Preserve the cross-plugin contract: consumers listen on this
            // event for live provider/model teardown (Gryphon 2.4.4). Guard
            // the whole chain so a minimal host without app/workspace is safe.
            hostPlugin.app?.workspace?.trigger?.("gryphon:settings-changed");
          } catch { /* best-effort */ }
        });
    });
  renderUnconfirmedSecurityRow(panelEl, hostPlugin, "obsidianRestApiPolicy", sec);

  // Issue #38: cold-start connection-timeout override. Empty input
  // (or out-of-range) means "use the model-adaptive default" —
  // Haiku 30s, Sonnet 60s, Opus 120s, Opus 1M 180s, others 60s.
  // Bounds chosen so users can't disable the timer or set it so
  // long that a hung process is indistinguishable from a slow one.
  //
  // Round 4 review (SFH-4): a status line below the field shows the
  // EFFECTIVE timeout (override or model default) so the user
  // doesn't have to guess what was accepted. A typed "5000" (rejected
  // — out of range, user probably meant ms) shows the validation
  // error AND the effective fallback, so the input never silently
  // disappears into the void.
  let timeoutStatusEl: HTMLElement | null = null;
  const updateTimeoutStatus = (rawInput: string) => {
    if (!timeoutStatusEl) return;
    const trimmed = (rawInput || "").trim();
    const effectiveMs = resolveConnectionTimeoutMs({
      override: hostPlugin.settings.connectionTimeoutMs,
      model: hostPlugin.settings.model,
    });
    const effectiveSec = Math.round(effectiveMs / 1000);
    // Validation feedback for the current input value:
    let prefix: string;
    let color = "";
    if (!trimmed) {
      prefix = `Using model-adaptive default: ${effectiveSec}s`;
    } else {
      const sec = Number(trimmed);
      if (Number.isFinite(sec) && sec >= 5 && sec <= 600) {
        prefix = `✓ Override active: ${effectiveSec}s`;
        color = "var(--color-green)";
      } else {
        prefix = `✗ Invalid: must be 5–600 seconds. Currently using: ${effectiveSec}s`;
        color = "var(--color-red)";
      }
    }
    timeoutStatusEl.setText(prefix);
    timeoutStatusEl.setCssStyles({ color });
  };

  descToTooltip(
    new Setting(panelEl).setName("Connection timeout (seconds)"),
    "How long to wait for the model's first token before treating " +
    "the request as stuck. Leave empty for the model-adaptive " +
    "default (Haiku 30s, Sonnet 60s, Opus 120s, Opus 1M 180s; " +
    "non-Anthropic providers 60s). Set 5–600 to override for slow " +
    "networks or unusually large prompts.",
  )
    .addText((text) => {
      const stored = hostPlugin.settings.connectionTimeoutMs;
      const display = (typeof stored === "number" && Number.isFinite(stored) && stored > 0)
        ? String(Math.round(stored / 1000))
        : "";
      text
        .setPlaceholder("Default")
        .setValue(display)
        .onChange(async (value) => {
          const trimmed = (value || "").trim();
          if (!trimmed) {
            hostPlugin.settings.connectionTimeoutMs = null;
            await hostPlugin.saveSettings();
            updateTimeoutStatus(value);
            return;
          }
          const sec = Number(trimmed);
          if (Number.isFinite(sec) && sec >= 5 && sec <= 600) {
            hostPlugin.settings.connectionTimeoutMs = Math.round(sec) * 1000;
            await hostPlugin.saveSettings();
          }
          // Out-of-range or non-numeric: don't persist. The status
          // line below the field shows the validation error AND the
          // effective fallback so the user knows their input was
          // rejected and what's currently active.
          updateTimeoutStatus(value);
        });
    })
    .then((setting) => {
      timeoutStatusEl = setting.descEl.createDiv({ cls: "setting-item-description" });
      timeoutStatusEl.setCssStyles({ marginTop: "4px", fontStyle: "italic" });
      // Initial render — show the current effective timeout from the
      // stored setting so the user sees their last-saved state.
      const stored = hostPlugin.settings.connectionTimeoutMs;
      const initialDisplay = (typeof stored === "number" && Number.isFinite(stored) && stored > 0)
        ? String(Math.round(stored / 1000))
        : "";
      updateTimeoutStatus(initialDisplay);
    });

  descToTooltip(
    new Setting(panelEl).setName("Max file size (MB)"),
    "Upper bound on the size of a single file that Read or Edit " +
    "will load. Larger files are refused with a pointer to " +
    "offset/limit or Grep. Default 10 MB — raise with caution; " +
    "very large files can slow Obsidian.",
  )
    .addText((text) =>
      text
        .setPlaceholder("10")
        .setValue(String(hostPlugin.settings.maxReadFileSizeMb ?? 10))
        .onChange(async (value) => {
          const n = Number(value);
          if (Number.isFinite(n) && n > 0) {
            hostPlugin.settings.maxReadFileSizeMb = n;
            await hostPlugin.saveSettings();
          }
        })
    );
}

/**
 * Defaults tab: provider-aware Default model + Default effort + Default
 * permissions + Open-in-main-tab. (Per-session defaults, also reachable from
 * the chat toolbar.)
 */
function renderDefaultsPanel(hostPlugin: SettingsHost, panelEl: HTMLElement, _ctx: TabCtx | null, sec?: SecurityRenderOpts) {
  // Per-provider Default model + Default effort. When an adapter is
  // shipped, dropdowns read its native model list (with effort options
  // where applicable). When the adapter is still pending (google-api in
  // v1.2 — Stage 3), show a disabled row with a "pending" hint.
  // Use the resolved active provider (auto-fallthrough), not the literal
  // preference — so an Auto user with only an OpenAI key sees OpenAI's
  // model list here, matching what the chat-view toolbar shows.
  const activePref = getActiveProviderKind(hostPlugin) ||
                     hostPlugin.settings.providerPreference || "auto";

  if (activePref === "google-api" || activePref === "gemini-cli" ||
      activePref === "antigravity-cli") {
    // Gemini adapter shipped Stage 3 — render the real Gemini model
    // dropdown with the same auto-correct pattern as the OpenAI branch:
    // if the persisted settings.model isn't a Gemini id (e.g. cross-vendor
    // carryover), persist a sensible Gemini default before display.
    // antigravity-cli: agy accepts only its own catalog (registry
    // `antigravityCliSupported`; agy 1.5.25 serves only Gemini 4 Hydrogen), so
    // the row uses agy's subset, resolver and default, as codex-cli does
    // below. Otherwise a saved id agy rejects (gemini-3.8-flash) stays saved
    // and shown here while the toolbar and the spawn run the agy default.
    const googlePricing = runtime.pricing.google;
    const isAgy = activePref === "antigravity-cli";
    const geminiModels = isAgy
      ? googlePricing.getAntigravityCliModelDropdownOptions()
      : googlePricing.getModelDropdownOptions();
    const resolveGeminiModel = isAgy
      ? googlePricing.coerceToAntigravityCliModel
      : googlePricing.resolveModel;
    const GEMINI_DEFAULT_MODEL = isAgy
      ? googlePricing.ANTIGRAVITY_CLI_DEFAULT_MODEL
      : googlePricing.DEFAULT_MODEL;

    const isKnown = geminiModels.some((o) => o.id === hostPlugin.settings.model);
    if (!isKnown) {
      const resolved = resolveGeminiModel(hostPlugin.settings.model);
      const fitsDropdown = geminiModels.some((o) => o.id === resolved);
      const persistTarget = fitsDropdown ? resolved : GEMINI_DEFAULT_MODEL;
      if (hostPlugin.settings.model !== persistTarget) {
        hostPlugin.settings.model = persistTarget;
        void hostPlugin.saveSettings();
      }
    }

    new Setting(panelEl)
      .setName("Default model")
      .addDropdown((drop) => {
        for (const m of geminiModels) drop.addOption(m.id, m.label);
        drop.setValue(hostPlugin.settings.model);
        drop.onChange(async (value) => {
          hostPlugin.settings.model = value;
          await hostPlugin.saveSettings();
          hostPlugin._resetActiveSessions?.();
        });
      });

    new Setting(panelEl)
      .setName("Default effort")
      .addDropdown((drop) => {
        for (const e of EFFORTS) drop.addOption(e.value, `${e.label} — ${e.desc}`);
        drop.setValue(hostPlugin.settings.effort);
        drop.onChange(async (value) => {
          hostPlugin.settings.effort = value;
          await hostPlugin.saveSettings();
          hostPlugin._resetActiveSessions?.();
        });
      });
  } else if (activePref === "openai-api" || activePref === "codex-cli") {
    // OpenAI's reasoning models (o-series) take a `reasoning.effort`
    // request param but the chat-completions models don't. For v1.2
    // we surface the same effort dropdown as Anthropic so the panel
    // header pattern is consistent — the openai-api provider ignores
    // effort for non-reasoning models. Stage 5 may add per-model
    // gating if user feedback warrants it.
    //
    // codex-cli vs openai-api: Codex CLI's ChatGPT-account auth path
    // rejects API-only ids (gpt-5-mini, gpt-4*, o3, o4-mini) with a
    // 400 at request time. Filter the dropdown + use the codex-specific
    // resolver/default so users on codex-cli see only the empirically-
    // supported subset (see CODEX_CLI_SUPPORTED_MODELS).
    const openaiPricing = runtime.pricing.openai;
    const isCodex = activePref === "codex-cli";
    const openaiModels = isCodex
      ? openaiPricing.getCodexCliModelDropdownOptions()
      : openaiPricing.getModelDropdownOptions();
    const resolveModelFn = isCodex
      ? openaiPricing.coerceToCodexCliModel
      : openaiPricing.resolveModel;
    const fallbackDefault = isCodex
      ? openaiPricing.CODEX_CLI_DEFAULT_MODEL
      : openaiPricing.DEFAULT_MODEL;

    // Round 18 F23-1 fix (extended for codex-cli): when the persisted
    // settings.model is a non-OpenAI id (e.g. "sonnet" carried over
    // from prior Anthropic use) OR an API-only id while codex-cli is
    // active (e.g. "gpt-5-mini"), three surfaces would otherwise
    // disagree:
    //   • this dropdown's visual default
    //   • the chat-view toolbar's modelButtonText
    //   • the runtime resolver's actual spawn target
    // Resolve through the active resolver, fall back to the active
    // default if the result isn't in the dropdown, and PERSIST so all
    // surfaces converge.
    const isKnown = openaiModels.some((o) => o.id === hostPlugin.settings.model);
    if (!isKnown) {
      const resolved = resolveModelFn(hostPlugin.settings.model);
      const fitsDropdown = openaiModels.some((o) => o.id === resolved);
      const persistTarget = fitsDropdown ? resolved : fallbackDefault;
      if (hostPlugin.settings.model !== persistTarget) {
        hostPlugin.settings.model = persistTarget;
        // fire-and-forget save during render is safe — saveSettings is
        // idempotent + the UI re-renders below with the new value.
        void hostPlugin.saveSettings();
      }
    }

    new Setting(panelEl)
      .setName("Default model")
      .addDropdown((drop) => {
        for (const m of openaiModels) drop.addOption(m.id, m.label);
        drop.setValue(hostPlugin.settings.model);
        drop.onChange(async (value) => {
          hostPlugin.settings.model = value;
          await hostPlugin.saveSettings();
          hostPlugin._resetActiveSessions?.();
        });
      });

    new Setting(panelEl)
      .setName("Default effort")
      .addDropdown((drop) => {
        for (const e of EFFORTS) drop.addOption(e.value, `${e.label} — ${e.desc}`);
        drop.setValue(hostPlugin.settings.effort);
        drop.onChange(async (value) => {
          hostPlugin.settings.effort = value;
          await hostPlugin.saveSettings();
          hostPlugin._resetActiveSessions?.();
        });
      });
  } else {
    new Setting(panelEl)
      .setName("Default model")
      .addDropdown((drop) => {
        for (const m of MODELS) drop.addOption(m.value, `${m.label} — ${m.desc}`);
        drop.setValue(hostPlugin.settings.model);
        drop.onChange(async (value) => {
          hostPlugin.settings.model = value;
          await hostPlugin.saveSettings();
          hostPlugin._resetActiveSessions?.();
        });
      });

    new Setting(panelEl)
      .setName("Default effort")
      .addDropdown((drop) => {
        for (const e of EFFORTS) drop.addOption(e.value, `${e.label} — ${e.desc}`);
        drop.setValue(hostPlugin.settings.effort);
        drop.onChange(async (value) => {
          hostPlugin.settings.effort = value;
          await hostPlugin.saveSettings();
          hostPlugin._resetActiveSessions?.();
        });
      });
  }

  new Setting(panelEl)
    .setName("Default permissions")
    .addDropdown((drop) => {
      // Issue #29: the effective mode; a pick writes the machine store.
      const eff = securityUi.effectiveSecurityFor(hostPlugin, _securityOpts(sec));
      for (const p of PERMS) drop.addOption(p.value, `${p.label} — ${p.desc}`);
      drop.setValue(eff.permissionMode);
      drop.setDisabled(eff.source.permissionMode === "override");
      drop.onChange(async (value) => {
        if (!(await _writeSecurity(hostPlugin, "permissionMode", value, sec))) {
          drop.setValue(eff.permissionMode);
          return;
        }
        hostPlugin._resetActiveSessions?.();
      });
    });
  renderUnconfirmedSecurityRow(panelEl, hostPlugin, "permissionMode", sec);

  descToTooltip(
    new Setting(panelEl).setName("Open in main tab"),
    "Open chat in the main editor area instead of the sidebar " +
    "(takes effect next time the chat is opened).",
  )
    .addToggle((toggle) =>
      toggle.setValue(hostPlugin.settings.openInMainTab).onChange(async (value) => {
        hostPlugin.settings.openInMainTab = value;
        await hostPlugin.saveSettings();
      })
    );
}

/**
 * Build the close-time warning shown when the user leaves the settings with a
 * selected provider that can't actually run (no key / no CLI). Returns the
 * notice string, or null when the selected provider IS usable (the happy path
 * stays silent). Pure — reads `plugin.settings` + the readiness kernel, no
 * network, no Notice — so it's unit-testable; the caller (`GryphonSettingTab.
 * hide()`) wraps it in `new Notice(...)`.
 */
function buildProviderUnreadyNotice(plugin: SettingsHost | null | undefined): string | null {
  const { ready, reason } = describeProviderReadiness(plugin);
  if (ready || !reason) return null;
  const pref = (plugin && plugin.settings && plugin.settings.providerPreference) || "auto";
  const why = humanizeFailureReason(reason);
  if (pref === "auto") {
    return `⚠ Gryphon has no usable provider (${why}). It won't run until you ` +
      `configure one in Settings → Gryphon.`;
  }
  return `⚠ ${friendlyProviderLabel(pref)} — ${why}: it won't be used for your ` +
    `requests. Open Settings → Gryphon to fix it or pick another provider.`;
}

export {
  renderGryphonSettings,
  buildProviderUnreadyNotice,
  disposeHoverTooltip,
  renderSetupPanel,
  renderFallbackRows,
  renderAdvancedPanel,
  renderDefaultsPanel,
  _credentialFieldsFor,
  // Exported for unit testing only.
  _resetModelForProvider,
  _fallbackModelOptions,
  _defaultFallbackModel,
  renderSectionHeading,
  descToTooltip,
  renderUnconfirmedSecurityRow,
};
