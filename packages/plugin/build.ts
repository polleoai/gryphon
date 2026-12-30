const esbuild = require("esbuild");
const fs = require("fs");
const path = require("path");

// Workspace move (v1.5.0): this file lives in `packages/plugin/`, but every
// path it touches — esbuild outfile (main.js), HOOK_FILES dest paths, the
// vault-discovery scan, and copyToVault — is naturally rooted at REPO ROOT.
// Downstream consumers vendor this repo as a git submodule and expect
// {main.js, manifest.json, styles.css, hooks/} at the submodule's root,
// and Obsidian loads them from the same root after the build sync. Rather
// than refactor every relative path, we chdir to the repo root once at
// startup and keep the existing semantics. Sources do move (src/ →
// packages/plugin/src/), so the few places we read from `src/` or
// `src/providers/shared/` get rewritten below to `packages/plugin/src/...`.
const REPO_ROOT = path.join(__dirname, "..", "..");
process.chdir(REPO_ROOT);
const PLUGIN_DIR = path.join("packages", "plugin");
const PLUGIN_SRC = path.join(PLUGIN_DIR, "src");
const PROTECT_DIR = path.join("packages", "protect");

const watch = process.argv.includes("--watch");

// Hook scripts (v0.6.0). These are plain Node scripts — no external
// deps except `net` / `crypto`, so we copy them into the plugin root
// at build time rather than bundling. Layout under the plugin dir:
//   hooks/pretool.js
//   hooks/posttool.js
//   hooks/...
//   hooks/common/ipc-client.js
// Claude Code invokes these by absolute path (configured via the hook
// settings file the CLI provider writes on each spawn).
const HOOK_FILES = [
  "hooks/pretool.js",
  "hooks/posttool.js",
  "hooks/session-start.js",
  "hooks/session-end.js",
  "hooks/user-prompt.js",
  "hooks/notification.js",
  "hooks/common/ipc-client.js",
  // v0.6.0 Stage 5: posttool.js needs the injection-pattern catalog
  // and the framing builder at hook-invocation time. The source of
  // truth for these modules is `src/providers/shared/` (SDK mode uses
  // the same files), so we copy them into the hook tree at build time
  // rather than forking the source.
  "hooks/common/injection-patterns.js",
  "hooks/common/untrusted-framing.js",
  // Issue #19: pretool.js requires this to translate Antigravity's
  // camelCase `toolCall` payload. Hook scripts are transpiled 1:1, NOT
  // bundled — omitting it here does not fail the build, it ships a
  // pretool.js that throws MODULE_NOT_FOUND at spawn. Antigravity treats a
  // crashed hook as ALLOW, so the miss is silent and un-gates the provider.
  "hooks/common/dialects.js",
];

// How they are made, and the list of what they must be (Gryphon runs no others):
// packages/protect/scripts/build-check-scripts.ts.
const { renderCheckScripts, assertHashesCurrent } = require("../protect/scripts/build-check-scripts");

// Artifacts Obsidian loads from <vault>/.obsidian/plugins/gryphon/ when the
// plugin is enabled. Keep this list in sync with what `copyToVault` pushes.
const ARTIFACT_FILES = ["main.js", "manifest.json", "styles.css", ...HOOK_FILES];
const PLUGIN_SUBPATH = path.join(".obsidian", "plugins", "gryphon");

// Default sync targets are AUTO-DISCOVERED rather than hardcoded — the
// build script scans known parent directories at build time and finds
// any standalone vault whose `.obsidian/plugins/gryphon/` already
// exists. Consumer projects (those that vendor Gryphon under
// `vendor/gryphon/` and run their own build) are deliberately EXCLUDED
// — they own their plugin-dir contents via their own bundle pipeline,
// and silently overwriting their plugin dir from this build would
// pin them to the dev tree instead of the gryphon release they pinned.
//
// Override or extend with GRYPHON_VAULT (comma- or colon-separated list)
// — those entries get the same install treatment alongside the auto-
// discovered defaults. Auto-discovery runs only when stdout is a terminal
// (a human's build), or with GRYPHON_SYNC=1; GRYPHON_NO_DEFAULT_SYNC=1
// always disables it (see autoSyncMode).
const HOME = require("os").homedir();

// Parent directories scanned for sibling vaults.
// `~/Documents` catches the canonical "standalone Gryphon test vault".
// `~/Projects` is also scanned for any non-consumer vault, but vaults
// whose root contains a `vendor/gryphon/` are filtered out as consumers.
const DEFAULT_SCAN_PARENTS = [
  path.join(HOME, "Documents"),
  path.join(HOME, "Projects"),
];

/**
 * Discover vault sync targets at build time. Pattern recognized inside
 * each scan-parent directory:
 *
 *   <parent>/<name>/.obsidian/plugins/gryphon/  → vault sync target
 *     (push artifacts into the active plugin folder so reload picks
 *     up new bytes)
 *
 * EXCLUSION: any candidate whose root also contains `vendor/gryphon/`
 * is treated as a consumer project and skipped. Consumer projects own
 * their own bundled-plugin pipeline via a pinned submodule; gryphon's
 * dev build must not write into their plugin dir, or it would override
 * whatever release they've pinned with whatever uncommitted dev state
 * we have right now.
 *
 * The scan is cheap (one readdir per parent + two stats per child) and
 * runs once per build invocation. Returns `{ vaults }`.
 *
 * The current Gryphon repo itself is excluded so we don't sync the
 * build artifacts back over our own source tree.
 */
function discoverSyncTargets() {
  const vaults = [];
  // After v1.5.0 build.js lives at packages/plugin/, NOT repo root.
  // The exclusion below ("don't sync over our own source") needs the
  // actual repo root — REPO_ROOT was computed at module load.
  const repoRoot = REPO_ROOT;
  for (const parent of DEFAULT_SCAN_PARENTS) {
    let entries;
    try { entries = fs.readdirSync(parent, { withFileTypes: true }); }
    catch (e) {
      // ENOENT (parent dir doesn't exist) is normal — quietly skip.
      // Other errors (EACCES on locked home, EIO on a flaky drive)
      // mask a missed vault sync; surface them so a "build succeeded
      // but nothing landed in the vault" mystery is debuggable.
      if (e && e.code !== "ENOENT") {
        console.warn(`[install] cannot scan ${parent}: ${e.message}`);
      }
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const child = path.join(parent, entry.name);
      // Exclude this repo itself — auto-syncing our own source tree
      // would create a fight between the build output and the git tree.
      if (path.resolve(child) === path.resolve(repoRoot)) continue;
      const vaultPlugin = path.join(child, PLUGIN_SUBPATH);
      if (!fs.existsSync(vaultPlugin)) continue;
      // Consumer-project filter: a vault that ALSO has vendor/gryphon
      // is a consumer project. Its plugin dir is owned by its own
      // build pipeline, not ours.
      const vendorDir = path.join(child, "vendor", "gryphon");
      if (fs.existsSync(vendorDir)) continue;
      vaults.push(child);
    }
  }
  return { vaults };
}

/**
 * Copy src/hooks/ → ./hooks/ alongside main.js so they're shipped as
 * part of the plugin artifacts. Preserves subdirectory structure
 * (common/ipc-client.js) because the hook scripts import it via
 * relative path.
 *
 * Done at build time, not bundle time: bundling each hook with esbuild
 * would drag in several hundred bytes of wrapper code per file. The
 * ipc-client module has zero external deps, so plain copy is simpler
 * and keeps the hook files readable for on-disk inspection.
 */
async function syncHooks() {
  const scripts = renderCheckScripts();
  assertHashesCurrent(scripts);
  for (const artifactRel of HOOK_FILES) {
    const code = scripts[artifactRel.replace(/^hooks\//, "")];
    if (typeof code !== "string") throw new Error(`no source for ${artifactRel} (build-check-scripts.ts)`);
    fs.mkdirSync(path.dirname(artifactRel), { recursive: true });
    fs.writeFileSync(artifactRel, code);
  }
}

/**
 * Parse GRYPHON_VAULT into an ordered list of vault root paths.
 * Accepts comma- or colon-separated entries so a user with multiple test
 * vaults can push fresh artifacts to all of them on every save:
 *   GRYPHON_VAULT=/path/to/vaultA,/path/to/vaultB npm run dev
 */
function parseVaultList(raw) {
  if (!raw || typeof raw !== "string") return [];
  return raw.split(/[,:]/).map((s) => s.trim()).filter(Boolean);
}

/**
 * Copy freshly-built artifacts into each vault's plugin folder.
 * Skips vaults whose plugin folder doesn't exist (typo guard — we don't
 * silently create empty plugin dirs that Obsidian would then pick up).
 * Errors are warnings, not fatal: a dev workflow should never halt
 * because one test vault was moved or unmounted.
 */
function copyToVault(vaultPaths, { warnOnMissing = true } = {}) {
  if (vaultPaths.length === 0) return;
  for (const vaultPath of vaultPaths) {
    const dest = path.join(vaultPath, PLUGIN_SUBPATH);
    if (!fs.existsSync(dest)) {
      if (warnOnMissing) {
        console.warn(`[install] Skipping ${vaultPath} — ${dest} not found (enable Gryphon once in Obsidian to create it).`);
      }
      continue;
    }
    let copied = 0;
    for (const file of ARTIFACT_FILES) {
      try {
        const destFile = path.join(dest, file);
        // Subpaths (e.g. "hooks/pretool.js") require the parent dir to
        // exist. mkdirSync with recursive is a no-op if it already does.
        const destFileDir = path.dirname(destFile);
        if (destFileDir !== dest && !fs.existsSync(destFileDir)) {
          fs.mkdirSync(destFileDir, { recursive: true });
        }
        fs.copyFileSync(file, destFile);
        copied += 1;
      } catch (e) {
        console.warn(`[install] Failed to copy ${file} → ${dest}: ${e.message}`);
      }
    }
    if (copied === ARTIFACT_FILES.length) {
      console.log(`[install] → ${dest}`);
    }
  }
}

/**
 * Whether auto-discovered vaults are synced (PGM 11-27: safe by default).
 * Only for a human at a terminal (stdout is a TTY): a launchd, ssh or CI
 * build has none, and never writes into a vault (a consumer's scheduled sync
 * build overwrote ~/Documents/gryphon on 11-27). GRYPHON_SYNC=1 forces it (a
 * non-interactive dev loop); GRYPHON_NO_DEFAULT_SYNC=1 always turns it off.
 */
function autoSyncMode(env, isTTY) {
  if (env.GRYPHON_NO_DEFAULT_SYNC === "1") return "off";
  if (env.GRYPHON_SYNC === "1") return "on";
  return isTTY ? "on" : "no-tty";
}
let noTtyNoted = false;

/**
 * Resolve the final ordered list of vault sync targets:
 *   auto-discovered vaults (see autoSyncMode) ∪ GRYPHON_VAULT entries
 * GRYPHON_VAULT is an explicit choice, so it is always honoured.
 */
function resolveSyncTargets() {
  const userVaults = parseVaultList(process.env.GRYPHON_VAULT);
  const mode = autoSyncMode(process.env, Boolean(process.stdout.isTTY));
  if (mode === "no-tty" && !noTtyNoted) {
    console.log("no TTY: vault sync skipped, set GRYPHON_SYNC=1 to force");
    noTtyNoted = true;
  }
  const discovered = mode === "on" ? discoverSyncTargets() : { vaults: [] };
  // Order: auto-discovered first, then user-supplied; de-dupe in insertion order.
  const seen = new Set();
  const result = [];
  for (const v of [...discovered.vaults, ...userVaults]) {
    if (seen.has(v)) continue;
    seen.add(v);
    result.push(v);
  }
  return result;
}

// esbuild plugin that syncs artifacts to GRYPHON_VAULT after every successful
// build (one-shot AND watch). Failures inside esbuild don't trigger the
// copy — we'd rather the vault keep its last good build than replace it
// with a broken one.
//
// We also re-sync src/hooks/ → ./hooks/ here so watch mode picks up hook
// edits on the next rebuild (esbuild itself doesn't watch src/hooks/
// because main.js doesn't import them). In practice hooks change rarely,
// and a re-copy of 7 tiny files is imperceptible.
const installToVaultPlugin = {
  name: "install-to-vault",
  setup(build) {
    build.onEnd(async (result) => {
      if (result.errors && result.errors.length > 0) return;
      try {
        await syncHooks();
      } catch (e) {
        // A build whose scripts Gryphon would refuse isn't one.
        if (!watch) throw e;
        console.warn(`[hooks] sync failed: ${e.message}`);
      }
      copyToVault(resolveSyncTargets());
    });
  },
};

// Step 3 (dist-vendoring task): esbuild bundles @polleoai/gryphon-* from their TypeScript
// src/ trees directly, bypassing the package.json `main`/`exports` which now
// point at dist/ for external plain-node consumers.  This preserves the pre-dist
// bundle size (~1352 KB) because esbuild tree-shakes the TS source the same way
// as before; the compiled dist/ trees carry extra tsc overhead (module.exports
// wrappers) that would inflate the bundle by ~120 KB otherwise.
//
// Cross-package reach-ins use package subpaths
// (`@polleoai/gryphon-provider-runtime/shell-quote`) so the compiled dist/
// resolves once installed from npm (#23, #26). The bundle must stay
// on src/ — one module instance, and no dependency on a prebuilt dist/ (release
// CI runs `npm run build` only) — so each subpath maps through the package's
// exports map (`./dist/x.js` → `src/x.ts`), one exact alias per subpath
// (esbuild matches the longest alias key). Aliases, not an onResolve plugin:
// a plugin-resolved path skips tsconfig, which silently drops alwaysStrict's
// "use strict" from those modules (#26).
const GRYPHON_SRC_ALIASES = {};
for (const dir of ["protect", "provider-config", "provider-runtime"]) {
  const pkgDir = path.resolve(REPO_ROOT, "packages", dir);
  const exports = JSON.parse(fs.readFileSync(path.join(pkgDir, "package.json"), "utf8")).exports;
  for (const [sub, entry] of Object.entries(exports)) {
    const target = entry && typeof entry === "object" ? entry.require : entry;
    if (typeof target !== "string" || !/^\.\/dist\/.+\.js$/.test(target)) continue; // ./package.json
    const src = path.join(pkgDir, "src", target.slice("./dist/".length).replace(/\.js$/, ".ts"));
    if (!fs.existsSync(src)) throw new Error(`build: @polleoai/gryphon-${dir} export "${sub}" has no src counterpart ${src}`);
    GRYPHON_SRC_ALIASES[`@polleoai/gryphon-${dir}${sub.slice(1)}`] = src;
  }
}

// Anthropic's SDK carries code for its hosted agent sessions that downloads
// skill archives, unpacks them and writes the files. Gryphon has no such
// sessions and never calls it, but a node bundle takes it along. A plugin has
// no business carrying an unpacker (Obsidian's review of 2.14.5 took it for a
// self-update), so the SDK's own stand-in for browsers goes in instead: same
// exports, each throws when called. The build fails if there was nothing to
// replace: then the SDK has moved the code, and this needs a new look.
const sdkAgentTools = {
  name: "sdk-agent-tools-stand-in",
  setup(build) {
    let replaced = 0;
    build.onStart(() => { replaced = 0; });
    build.onResolve({ filter: /[\\/]agent-toolset[\\/]node\.m?js$/ }, (args) => {
      if (!/[\\/]@anthropic-ai[\\/]sdk[\\/]/.test(args.resolveDir + path.sep)) return undefined;
      const standIn = path.resolve(args.resolveDir, args.path).replace(/\.(m?js)$/, ".browser.$1");
      if (!fs.existsSync(standIn)) return { errors: [{ text: `the SDK has no stand-in ${standIn}` }] };
      replaced += 1;
      return { path: standIn };
    });
    build.onEnd((result) => {
      if (replaced > 0 || (result.errors && result.errors.length > 0)) return undefined;
      // esbuild has written the file by now: don't leave a main.js with the unpacker in it.
      if (build.initialOptions.write !== false) fs.rmSync(path.resolve(REPO_ROOT, build.initialOptions.outfile), { force: true });
      return { errors: [{ text: "sdk-agent-tools-stand-in replaced nothing: look where the SDK keeps tools/agent-toolset now" }] };
    });
  },
};

// main.js names its license, and carries the notices of the packages in it: an
// install from Obsidian's directory gets main.js, manifest.json and styles.css
// only. The text is THIRD-PARTY-NOTICES.md (scripts/third-party-notices.ts writes it;
// a test compares it with what is bundled).
const NOTICES = path.join(REPO_ROOT, "THIRD-PARTY-NOTICES.md");
const LICENSE_LINE = "/* Gryphon. Required Notice: Copyright (c) 2026 POLLEO.AI (https://polleo.ai). PolyForm Noncommercial License 1.0.0, https://polyformproject.org/licenses/noncommercial/1.0.0. Notices of the packages inside: at the end of this file. */";
function noticesComment() {
  const text = fs.readFileSync(NOTICES, "utf8").replace(/\r\n/g, "\n").trim();
  return `/*\n${text.replace(/\*\//g, "* /")}\n*/`;
}

const config = {
  entryPoints: [path.resolve(PLUGIN_SRC, "plugin.ts")],
  outfile: "main.js",
  absWorkingDir: REPO_ROOT,
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "es2020",
  // Obsidian + Electron provide these at runtime; don't bundle them.
  // Nothing imports undici (removed in 2.13.0): WebFetch and the headless
  // fetch use Node's own http/https (provider-runtime/src/node-fetch.ts).
  external: ["obsidian", "electron", "@electron/remote"],
  sourcemap: false,
  banner: { js: LICENSE_LINE },
  // Minify production builds only — non-watch invocations are what users
  // install. Watch mode keeps readable output for stack traces during
  // development. Minification cuts the bundle from ~440kb to ~200kb,
  // mostly by collapsing the @anthropic-ai/sdk's internal layers.
  minify: !watch,
  logLevel: "info",
  alias: GRYPHON_SRC_ALIASES,
  // First, so that a build it fails is never copied into a vault.
  plugins: [sdkAgentTools, installToVaultPlugin],
};

async function run() {
  if (watch) {
    const ctx = await esbuild.context({ ...config, footer: { js: noticesComment() } });
    await ctx.watch();
    console.log(`Watching: ${config.entryPoints[0]} → ${config.outfile}`);
    const vaults = resolveSyncTargets();
    if (vaults.length > 0) {
      console.log(`Installing to: ${vaults.map((v) => path.join(v, PLUGIN_SUBPATH)).join(", ")}`);
      console.log("Reload Obsidian (Cmd+R / Ctrl+R) after each change to pick up fresh bytes.");
    } else {
      console.log("No sync targets — set GRYPHON_VAULT or unset GRYPHON_NO_DEFAULT_SYNC to enable.");
    }
  } else {
    assertHashesCurrent(renderCheckScripts());
    const result = await esbuild.build({ ...config, footer: { js: noticesComment() } });
    const size = fs.statSync(config.outfile).size;
    console.log(`Built ${config.outfile} — ${(size / 1024).toFixed(1)} kb`);
  }
}

if (require.main === module) {
  run().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}

module.exports = { config, sdkAgentTools, NOTICES, LICENSE_LINE, noticesComment, REPO_ROOT };
