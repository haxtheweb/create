"use strict";

// Covers siteActions() in src/lib/programs/site.js — the fixed menu list
// behind `hax site`. Same conventions as the partyActions() tests in
// party-helpers.test.cjs. HOME is isolated BEFORE requiring site.js (via the
// canary) because site.js imports HAXCMS which inits a configDirectory on
// load; the canary keeps the file CI-safe when the haxcms-nodejs dist dep
// is missing.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const ISOLATED_HOME = fs.mkdtempSync(
  path.join(os.tmpdir(), "hax-site-actions-"),
);
process.env.HOME = ISOLATED_HOME;
process.env.USERPROFILE = ISOLATED_HOME;

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  available,
  skipReason,
  module: siteModule,
} = require("../_helpers/site-canary.cjs");

const {
  siteActions,
  suggestSiteAction,
  unknownSiteActionMessage,
  rebuildSiteTargets,
  filesUploadBody,
  uploadFailureMessage,
} = available ? siteModule : {};

const opts = { skip: skipReason, timeout: 15000 };

// --- siteActions: fixed menu list ---

test("siteActions returns the expected fixed list of actions", opts, () => {
  const actions = siteActions();
  assert.ok(Array.isArray(actions));
  const values = actions.map((a) => a.value);
  assert.deepEqual(values, [
    "start",
    "serve",
    "node:stats",
    "node:add",
    "node:edit",
    "node:delete",
    "node:generate",
    "site:stats",
    "site:items",
    "site:items-import",
    "site:list-files",
    "site:files-upload",
    "site:files-delete",
    "site:search",
    "site:tags",
    "site:blocks",
    "site:analytics",
    "site:template-list",
    "site:template-save",
    "site:template-delete",
    "site:theme-settings",
    "site:theme-settings-save",
    "site:attribution",
    "site:config",
    "site:revisions",
    "site:validate",
    "site:report",
    "site:rebuild",
    "site:rename",
    "site:archive",
    "site:restore",
    "site:logs",
    "site:list",
    "site:export",
    "site:theme",
    "site:element",
    "site:html",
    "site:md",
    "site:schema",
    "site:skeleton-export",
    "site:skeleton-install",
    "site:sync",
    "site:rsync",
    "site:build-static",
    "site:publish",
    "site:deploy",
    "site:surge",
    "site:netlify",
    "site:vercel",
    "site:waypoint",
    "site:beam",
    "site:preview",
    "site:launch",
    "site:login-link",
    "setup:github-actions",
    "setup:gitlab-ci",
    "setup:replit",
    "setup:vercel",
    "issue:general",
    "issue:theme",
  ]);
  for (const action of actions) {
    assert.equal(typeof action.value, "string");
    assert.equal(typeof action.label, "string");
    assert.ok(action.label.length > 0);
  }
});

test(
  "siteActions returns a fresh array each call (no shared state)",
  opts,
  () => {
    const a = siteActions();
    const b = siteActions();
    assert.notEqual(a, b);
    a.push({ value: "mutated", label: "mutated" });
    assert.equal(b.length, 60);
  },
);

// --- unknown action suggestions ---

test(
  "suggestSiteAction finds the closest action for common typos",
  opts,
  () => {
    assert.equal(suggestSiteAction("node:ad"), "node:add");
    assert.equal(suggestSiteAction("sitestats"), "site:stats");
    assert.equal(suggestSiteAction("site:item"), "site:items");
    assert.equal(
      suggestSiteAction("site:search-replac"),
      "site:search-replace",
    );
  },
);

test("suggestSiteAction returns null when nothing is close", opts, () => {
  assert.equal(suggestSiteAction("completely-unrelated-words"), null);
  assert.equal(suggestSiteAction(""), null);
  assert.equal(suggestSiteAction(undefined), null);
});

test(
  "unknownSiteActionMessage names the action and points at --help",
  opts,
  () => {
    assert.match(
      unknownSiteActionMessage("node:ad"),
      /Unknown site action "node:ad"\. Did you mean node:add\?/,
    );
    assert.match(unknownSiteActionMessage("zzzzzzzzzzzz"), /hax site --help/);
    assert.doesNotMatch(
      unknownSiteActionMessage("zzzzzzzzzzzz"),
      /Did you mean/,
    );
  },
);

// --- site:rebuild images (haxtheweb/issues#3439) ---

test(
  "rebuildSiteTargets images calls the site's rebuildPageImages",
  opts,
  async () => {
    let calls = 0;
    const site = {
      rebuildPageImages: async () => {
        calls++;
        return { pages: 1, framings: [], variants: [] };
      },
    };
    assert.deepEqual(await rebuildSiteTargets(site, ["images"]), ["images"]);
    assert.equal(calls, 1);
  },
);

test(
  "rebuildSiteTargets images is a no-op on a backend without it",
  opts,
  async () => {
    assert.deepEqual(await rebuildSiteTargets({}, ["images"]), ["images"]);
  },
);

// --- site:files-upload --target-path ---

test("filesUploadBody sends --target-path as the subfolder", opts, () => {
  assert.deepEqual(filesUploadBody("pizza", "menus"), {
    site: { name: "pizza" },
    subfolder: "menus",
  });
  assert.deepEqual(filesUploadBody("pizza", "  photos/2026 "), {
    site: { name: "pizza" },
    subfolder: "photos/2026",
  });
  // no flag, an empty one or a bare --target-path: files/ itself
  for (const none of [undefined, "", "   ", true]) {
    assert.deepEqual(filesUploadBody("pizza", none), {
      site: { name: "pizza" },
    });
  }
});

test("uploadFailureMessage gives the server's reason", opts, () => {
  assert.equal(
    uploadFailureMessage({
      status: 400,
      data: { message: "Invalid subfolder" },
    }),
    "Invalid subfolder",
  );
  assert.equal(uploadFailureMessage(null), "the server gave no reason");
});
