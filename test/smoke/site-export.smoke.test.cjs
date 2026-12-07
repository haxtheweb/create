"use strict";

// site:export with no --to-file writes outside the site, under
// ~/.haxtheweb/exports/<site>/, like site:archive: the export holds hidden
// and unpublished pages, and a file inside the site would be published by
// the next site:build-static or deploy. --to-file still goes where it says.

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

const { env } = isolatedEnv("hax-export-home-");
const skipReason = cliSkipReason(env);
const opts = { skip: skipReason, timeout: 180000 };
const NI = ["--y", "--no-i"];

const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "hax-export-"));
test.after(() => fs.rmSync(workDir, { recursive: true, force: true }));

test("an html export lands outside the site by default", opts, () => {
  const siteDir = createSite(env, workDir, "export-site");
  const before = fs.readdirSync(siteDir).sort();
  const res = hax(
    env,
    ["site", "site:export", "--export-format", "html", ...NI],
    siteDir,
  );
  assert.equal(res.status, 0, res.describe);
  assert.deepEqual(fs.readdirSync(siteDir).sort(), before, "site unchanged");
  const dir = path.join(env.HOME, ".haxtheweb", "exports", "export-site");
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".html"));
  assert.equal(files.length, 1, res.describe);
  assert.match(fs.readFileSync(path.join(dir, files[0]), "utf8"), /<html/i);
});

test("--to-file still writes where it says", opts, () => {
  const siteDir = createSite(env, workDir, "export-to-file");
  const target = path.join(workDir, "mine.html");
  const res = hax(
    env,
    [
      "site",
      "site:export",
      "--export-format",
      "html",
      "--to-file",
      target,
      ...NI,
    ],
    siteDir,
  );
  assert.equal(res.status, 0, res.describe);
  assert.ok(fs.existsSync(target));
});
