"use strict";

// A Kit's plugins from the CLI (haxtheweb/issues#3521): src/lib/kit-plugins.js.
// How siteProcess() uses it is in site-process.test.cjs.
const { installClackStub } = require("../_helpers/clack-stub.cjs");
const stub = installClackStub();

require("@babel/register");

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  kitPluginIds,
  parseKitPlugins,
  promptKitPlugins,
  kitPluginReport,
} = require("../../src/lib/kit-plugins.js");

test("reads the ids a Kit names, once each, and drops bad ones", () => {
  assert.deepEqual(
    kitPluginIds({
      site: { plugins: ["feeds", "feeds", "../x", 3, null, "log"] },
    }),
    ["feeds", "log"],
  );
  assert.deepEqual(kitPluginIds({ site: { plugins: "feeds" } }), []);
  assert.deepEqual(kitPluginIds(null), []);
});

test("--kit-plugins takes a list or none", () => {
  assert.equal(parseKitPlugins(undefined), null);
  assert.deepEqual(parseKitPlugins("none"), []);
  assert.deepEqual(parseKitPlugins(""), []);
  assert.deepEqual(parseKitPlugins(" feeds, log ,,feeds"), ["feeds", "log"]);
});

test("the checklist starts with every plugin on, by name", async () => {
  let asked = null;
  stub.multiselect = async (config) => {
    asked = config;
    return ["log"];
  };
  const picked = await promptKitPlugins(
    ["feeds", "log"],
    [{ id: "feeds", title: "Feeds", description: "RSS and Atom" }],
  );
  assert.deepEqual(picked, ["log"]);
  assert.deepEqual(asked.initialValues, ["feeds", "log"]);
  assert.equal(asked.required, false);
  assert.deepEqual(asked.options, [
    { value: "feeds", label: "Feeds", hint: "RSS and Atom" },
    { value: "log", label: "log", hint: undefined },
  ]);
});

test("the report names what is on, and why the rest is not", () => {
  assert.deepEqual(kitPluginReport(null), { on: "", off: [] });
  const report = kitPluginReport({
    enabled: ["feeds", "log"],
    skipped: [
      { id: "a", reason: "not-in-kit" },
      { id: "b", reason: "not-installed" },
      { id: "c", reason: "blocked" },
      { id: "d", reason: "refused", dependencies: ["e", "f"] },
      { id: "g", reason: "refused", message: "raw engine text" },
      { id: "h", reason: "plugins-unavailable" },
    ],
  });
  assert.match(report.on, /feeds, log/);
  assert.equal(report.off.length, 6);
  assert.match(report.off[0], /^a .*doesn't name it/);
  assert.match(report.off[1], /^b .*isn't installed/);
  assert.match(report.off[2], /^c .*doesn't allow/);
  assert.match(report.off[3], /^d .*needs e, f/);
  assert.doesNotMatch(report.off[4], /raw engine text/);
  assert.match(report.off[5], /hax update/);
});
