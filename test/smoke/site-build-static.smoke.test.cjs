"use strict";

// site:build-static from the CLI: --cdn ./ means the published pages load the
// front end from the site's own build/ folder; when the output has none, the
// site would not load, so the command says so and exits 1 (also with
// --format json, where the warning goes to stderr).

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const {
  isolatedEnv,
  cliSkipReason,
  hax,
  createSite,
} = require("../_helpers/cli-smoke.cjs");

const { env } = isolatedEnv("hax-build-static-home-");
const skipReason = cliSkipReason(env);
const opts = { skip: skipReason, timeout: 180000 };
const NI = ["--y", "--no-i"];

const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "hax-build-static-"));
test.after(() => fs.rmSync(workDir, { recursive: true, force: true }));

test("--cdn ./ with no build/ in the output warns and exits 1", opts, () => {
  const siteDir = createSite(env, workDir, "static-nobuild");
  const out = path.join(workDir, "out-nobuild");
  const res = hax(
    env,
    [
      "site",
      "site:build-static",
      "--out-dir",
      out,
      "--cdn",
      "./",
      "--format",
      "json",
      ...NI,
    ],
    siteDir,
  );
  assert.equal(res.status, 1, res.describe);
  assert.match(res.stderr, /has no build\/ folder/);
  // the build itself still happened
  assert.ok(fs.existsSync(path.join(out, "index.html")));
  assert.ok(!fs.existsSync(path.join(out, "build")));
});

test("the default CDN build does not warn", opts, () => {
  const siteDir = createSite(env, workDir, "static-cdn");
  const out = path.join(workDir, "out-cdn");
  const res = hax(
    env,
    ["site", "site:build-static", "--out-dir", out, "--format", "json", ...NI],
    siteDir,
  );
  assert.equal(res.status, 0, res.describe);
  assert.doesNotMatch(res.stderr, /has no build\/ folder/);
});
