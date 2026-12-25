"use strict";

// What a static copy carries of the site's plugins goes into the copy's own
// site.json as metadata.pluginAssets (haxtheweb/issues#3513). The data plugins
// keep on the site, metadata.plugins, is left as it is.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { probeModule } = require("../_helpers/module-canary.cjs");
const { recordPluginAssets } = probeModule(
  "src/lib/programs/static-plugin-assets.js",
).module;
const stored = { "custom-fields": { fields: [{ id: "room" }] } };
const carried = { id: "glossary", version: "1.2.0", assetsHash: "abc" };

function copy(metadata) {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "hax-plugin-assets-"));
  const file = path.join(out, "site.json");
  fs.writeFileSync(file, JSON.stringify({ id: "s", metadata, items: [] }));
  return { out, read: () => JSON.parse(fs.readFileSync(file, "utf8")) };
}

test("the copy names the plugins it carries and keeps their data", () => {
  const { out, read } = copy({ plugins: stored });
  recordPluginAssets(out, { metadata: [carried] });
  assert.deepEqual(read().metadata, {
    plugins: stored,
    pluginAssets: [carried],
  });
});

test("a list from an earlier copy does not stay", () => {
  const { out, read } = copy({ plugins: stored, pluginAssets: [carried] });
  recordPluginAssets(out, { metadata: [] });
  assert.deepEqual(read().metadata, { plugins: stored });
});

test("an older haxcms-nodejs that reports no list changes nothing", () => {
  const { out } = copy({ plugins: stored });
  const before = fs.readFileSync(path.join(out, "site.json"), "utf8");
  recordPluginAssets(out, { carried: [], liveOnly: [] });
  assert.equal(fs.readFileSync(path.join(out, "site.json"), "utf8"), before);
});
