// Outside YOLO Codex gets nothing that acts outside its sandbox: the apps of the
// user's ChatGPT account, browser and computer control, helpers (2.14.2). Seen live:
// `codex exec` can't ask about them and its sandbox doesn't cover them.
const test = require("node:test");
const assert = require("node:assert/strict");
const { CodexProvider } = require("../src/providers/codex-cli/codex-cli");
const OFF = ["apps", "enable_mcp_apps", "plugins", "remote_plugin", "browser_use", "browser_use_external", "browser_use_full_cdp_access", "in_app_browser", "computer_use", "image_generation", "multi_agent", "multi_agent_v2", "connectors", "collab"];
const args = (permissionMode, extraArgs, resume) => {
  const p = new CodexProvider("/bin/codex", "/tmp/vault", { permissionMode, extraArgs });
  if (resume) p.sessionId = "codex-cli-00000000-0000-4000-8000-000000000000";
  return p._buildArgs("hi");
};
const last = (a, f) => a.filter((x) => x.startsWith(`features.${f}=`)).pop();

test("off in every mode but YOLO, on first and continued messages, whatever an app passes", () => {
  const own = ["-c", "default_permissions=\"full\"", "-c", "profile=wide", "-c", "profiles.wide.sandbox_mode=\"danger-full-access\"", "--profile", "wide", "-p", "wide", "-pwide", "-sdanger-full-access", "--enable", "apps", "--enable=computer_use", "--enable", " Apps ", "-c", "features.plugins=true", "--config=features.browser_use=true", "--enable", "something_new", "-cfeatures.something_new=true", "-c", "features.connectors = true"];
  for (const mode of ["default", "acceptEdits", "plan", undefined]) for (const resume of [false, true]) {
    const a = args(mode, own, resume);
    for (const f of OFF) assert.equal(last(a, f), `features.${f}=false`, `${mode} ${f}`);
    assert.ok(!a.some((x) => /profile|default_permissions|^-p|^-s|wide|danger/.test(x)), `${mode}: ${a.join(" ")}`);
    assert.ok(!a.some((x) => /^--enable|features\.\S+\s*=\s*true/.test(x)), `${mode}: ${a.join(" ")}`);
    assert.ok(a.indexOf("--") > a.lastIndexOf("features.collab=false"));
  }
  const yolo = args("bypassPermissions", own);
  assert.ok(yolo.includes("--enable") && !yolo.includes("features.apps=false"));
});

test("an app's own switches to turn them off still get through", () => {
  for (const mode of ["default", "bypassPermissions"]) for (const resume of [false, true]) assert.ok(args(mode, ["-c", "features.apps=false", "-c", "features.some_new_thing=false"], resume).join(" ").includes("features.some_new_thing=false"));
});

test("a host's chat only reads outside YOLO, on first and continued messages; a program's own use keeps its sandbox", () => {
  const box = (options, resume) => {
    const p = new CodexProvider("/bin/codex", "/tmp/vault", options);
    if (resume) p.sessionId = "codex-cli-00000000-0000-4000-8000-000000000000";
    const a = p._buildArgs("hi");
    return resume ? /sandbox_mode="([\w-]+)"/.exec(a.join(" "))[1] : a[a.indexOf("--sandbox") + 1];
  };
  for (const resume of [false, true]) for (const host of [{ plugin: {} }, { security: { protectedMode: true } }, { security: { protectedMode: false } }]) {
    for (const permissionMode of ["default", "acceptEdits", "plan", undefined]) assert.equal(box({ ...host, permissionMode }, resume), "read-only", `${permissionMode}`);
    assert.equal(box({ ...host, permissionMode: "bypassPermissions" }, resume), "danger-full-access");
  }
  assert.equal(box({ permissionMode: "acceptEdits" }), "workspace-write");
});
