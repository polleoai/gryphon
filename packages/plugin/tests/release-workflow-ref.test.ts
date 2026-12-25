/**
 * The release workflow builds the tag's own commit (2.14.4).
 *
 * For a plain name actions/checkout takes a BRANCH of that name before the tag, so a branch called like the
 * next version would have been built, signed and published under the honest tag.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const text = fs.readFileSync(path.resolve(__dirname, "..", "..", "..", ".github", "workflows", "release.yml"), "utf8");

test("every checkout names a full ref, never a plain name", () => {
  const checkouts = text.split("uses: actions/checkout@").slice(1);
  assert.ok(checkouts.length >= 2);
  for (const c of checkouts) {
    const ref = /^\s+ref: (.*)$/m.exec(c.split(/^ {6}- /m)[0]);
    assert.match(c.split(/^ {6}- /m)[0], /^\s+persist-credentials: false/m, "no write token is left for what runs later");
    assert.ok(ref && ["refs/tags/${{ env.TAG_NAME }}", "${{ github.ref }}"].includes(ref[1].trim()), `ref: ${ref && ref[1]}`);
  }
});

/** The steps of the job that builds and releases, each as its text. */
const jobText = text.slice(text.indexOf("\n  build-and-release:"), text.indexOf("\n  npm-build:"));
const steps = jobText.split(/^ {6}- /m).slice(1);
const at = (what: string | RegExp) => {
  const hits = steps.flatMap((s: string, i: number) => ((typeof what === "string" ? s.startsWith(`name: ${what}\n`) : what.test(s)) ? [i] : []));
  assert.equal(hits.length, 1, `exactly one step: ${what}`);
  return hits[0];
};
/** A step's own script. It has to be able to stop the job. */
function script(name: string): string {
  const s = steps[at(name)];
  assert.doesNotMatch(s, /continue-on-error|^ {8}if:|^ {8}shell:/m, `${name} always runs, and stops the job`);
  const m = /^ {8}run: \|\n((?: {10}.*\n|\n)+)/m.exec(s);
  assert.ok(m, name);
  return m![1].replace(/^ {10}/gm, "");
}
test("the commit is compared right after the checkout, and once more right before the release is written", () => {
  assert.equal(at("Check that this is the tag's commit"), at(/uses: actions\/checkout@/) + 1);
  assert.equal(at("Check that the tag still names what was built"), at(/uses: softprops\/action-gh-release@/) - 1);
  assert.doesNotMatch(jobText, /continue-on-error/);
  assert.match(text, /^concurrency:\n {2}group: release-\$\{\{ github\.event\.inputs\.tag \|\| github\.ref_name \}\}\n {2}cancel-in-progress: false$/m);
});
test("the comparison stops a build of anything but the tag's commit", { skip: process.platform === "win32" && "the workflow runs on Linux" }, () => {
  const run = script("Check that this is the tag's commit"), again = script("Check that the tag still names what was built");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gryphon-release-ref-"));
  const env = { PATH: process.env.PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };
  const git = (...a: string[]) => { const r = spawnSync("git", a, { cwd: dir, env, encoding: "utf8" }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  const check = (pushed: string) => spawnSync("bash", ["-e", "-c", run], { cwd: dir, env: { ...env, TAG_NAME: "9.9.9", PUSHED_SHA: pushed }, encoding: "utf8" }).status;
  try {
    git("init", "-q"); git("commit", "-q", "--allow-empty", "-m", "honest"); const honest = git("rev-parse", "HEAD");
    git("tag", "-a", "9.9.9", "-m", "annotated");
    git("checkout", "-q", "-b", "9.9.9"); git("commit", "-q", "--allow-empty", "-m", "foreign"); const foreign = git("rev-parse", "HEAD");
    assert.equal(check(honest), 1, "the branch of the same name is checked out");
    assert.equal(check(""), 1, "the same on a manual run");
    git("checkout", "-q", "--detach", "refs/tags/9.9.9");
    assert.equal(check(honest), 0, "the tag's commit, on a push");
    assert.equal(check(""), 0, "the tag's commit, on a manual run");
    assert.equal(check(foreign), 1, "the tag was moved after the push");
    // GitHub's answer comes from a stand-in: the first word decides what the tag names now.
    fs.mkdirSync(path.join(dir, "bin"));
    const later = (answer: string, fails = false) => {
      fs.writeFileSync(path.join(dir, "bin", "gh"), `#!/bin/sh\n[ "$2" = "repos/o/r/commits/refs/tags/9.9.9" ] || exit 3\n${fails ? "exit 1" : `echo ${answer}`}\n`, { mode: 0o755 });
      return spawnSync("bash", ["-e", "-c", again], { cwd: dir, env: { ...env, PATH: `${path.join(dir, "bin")}:${env.PATH}`, TAG_NAME: "9.9.9", GITHUB_REPOSITORY: "o/r" }, encoding: "utf8" }).status;
    };
    assert.equal(later(honest), 0, "still the same commit");
    assert.notEqual(later(foreign), 0, "moved while it was built");
    assert.notEqual(later("", true), 0, "GitHub can't say: no release");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("the npm job compares the pushed commit before it installs or builds", () => {
  const job = text.slice(text.indexOf("\n  npm-build:"), text.indexOf("\n  npm-stage:"));
  const at = job.indexOf('if [ "$head" != "$PUSHED_SHA" ]');
  assert.ok(at > job.indexOf("actions/checkout@") && at < job.indexOf("actions/setup-node@"), "right after the checkout");
  assert.match(job, /PUSHED_SHA: \$\{\{ github\.sha \}\}/);
});
