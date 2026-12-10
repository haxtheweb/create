"use strict";

// The publishing commands (site:build-static, site:surge, site:netlify,
// site:vercel, site:beam, site:launch) remind when the site is a remix of
// ShareAlike work, read from its lineage in the public _config
// (haxtheweb/issues#2743). A reminder, never a stop.
//
// Constraints honored: CommonJS (.cjs), require(), globalThis (not window),
// node:test + node:assert/strict.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { probeModule } = require("../_helpers/module-canary.cjs");
const {
  available,
  skipReason,
  module: siteModule,
} = probeModule("src/lib/programs/site.js");

const { siteIsShareAlikeRemix, remindShareAlikeOnPublish } = available
  ? siteModule
  : {};

const opts = { skip: skipReason, timeout: 15000 };

function siteWithLineage(entries) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hax-sa-"));
  fs.writeFileSync(path.join(dir, "site.json"), "{}");
  if (entries !== undefined) {
    fs.mkdirSync(path.join(dir, "_config"));
    fs.writeFileSync(
      path.join(dir, "_config", "lineage.json"),
      typeof entries === "string" ? entries : JSON.stringify({ entries }),
    );
  }
  return dir;
}

const entry = (id) => ({
  title: "Source",
  source: "https://example.org/",
  license: { id, url: "https://creativecommons.org/licenses/" },
  date: "2026-12-01",
});

function captureStderr(fn) {
  const original = process.stderr.write;
  let written = "";
  process.stderr.write = (chunk) => {
    written += String(chunk);
    return true;
  };
  try {
    return { result: fn(), written };
  } finally {
    process.stderr.write = original;
  }
}

test("a ShareAlike license anywhere in the lineage counts", opts, () => {
  assert.equal(
    siteIsShareAlikeRemix(siteWithLineage([entry("CC-BY-SA-4.0")])),
    true,
  );
  assert.equal(
    siteIsShareAlikeRemix(
      siteWithLineage([entry("CC-BY-4.0"), entry("CC-BY-NC-SA-4.0")]),
    ),
    true,
  );
});

test("other licenses, no lineage and a broken file don't", opts, () => {
  assert.equal(
    siteIsShareAlikeRemix(siteWithLineage([entry("CC-BY-4.0")])),
    false,
  );
  assert.equal(
    siteIsShareAlikeRemix(siteWithLineage([entry("SAMPLE")])),
    false,
  );
  assert.equal(siteIsShareAlikeRemix(siteWithLineage()), false);
  assert.equal(siteIsShareAlikeRemix(siteWithLineage("{not json")), false);
  assert.equal(siteIsShareAlikeRemix(siteWithLineage({ entries: "x" })), false);
});

test("the reminder goes to stderr and --quiet silences it", opts, () => {
  const dir = siteWithLineage([entry("CC-BY-SA-4.0")]);
  const loud = captureStderr(() =>
    remindShareAlikeOnPublish(dir, { options: {} }),
  );
  assert.equal(loud.result, true);
  assert.match(loud.written, /ShareAlike/);
  const quiet = captureStderr(() =>
    remindShareAlikeOnPublish(dir, { options: { quiet: true } }),
  );
  assert.equal(quiet.result, false);
  assert.equal(quiet.written, "");
  const plain = captureStderr(() =>
    remindShareAlikeOnPublish(siteWithLineage([entry("CC-BY-4.0")]), {
      options: {},
    }),
  );
  assert.equal(plain.result, false);
  assert.equal(plain.written, "");
});
