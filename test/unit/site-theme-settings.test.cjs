"use strict";

// Theme settings from the CLI (haxtheweb/issues#3467): site:theme-settings
// and site:theme-settings-save call /x/api/v1/themes/{themeName}/settings
// in-process. The save rules are the json-outline-schema THS-* cases that
// haxcms-nodejs runs; these cover what the CLI decides before it calls the
// route.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const ISOLATED_HOME = fs.mkdtempSync(
  path.join(os.tmpdir(), "hax-theme-settings-"),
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

const { themeSettingsElement, themeSettingsValues } = available
  ? siteModule
  : {};

const opts = { skip: skipReason, timeout: 15000 };

test("--theme picks the theme, else the site's active theme", opts, () => {
  const site = { manifest: { metadata: { theme: { element: "clean-one" } } } };
  assert.equal(themeSettingsElement(site, "  geo-theme "), "geo-theme");
  assert.equal(themeSettingsElement(site, undefined), "clean-one");
  assert.throws(
    () => themeSettingsElement({ manifest: { metadata: {} } }, ""),
    /has no theme/,
  );
});

test("--theme-settings must be a JSON object", opts, () => {
  assert.deepEqual(themeSettingsValues('{"tagline":"Hi","counter":null}'), {
    tagline: "Hi",
    counter: null,
  });
  assert.throws(() => themeSettingsValues(undefined), /is required/);
  assert.throws(() => themeSettingsValues("tagline=Hi"), /JSON object/);
  assert.throws(() => themeSettingsValues('["tagline"]'), /JSON object/);
  assert.throws(() => themeSettingsValues("null"), /JSON object/);
});

// Attribution from the CLI (haxtheweb/issues#2743): site:attribution sends
// setAttribution to /x/api/v1/site/details; these cover what the CLI decides
// before it calls the route.
const { attributionValue } = available ? siteModule : {};

test("--attribution is on or off", opts, () => {
  for (const on of ["on", "ON", "true", "yes", "1", " on "]) {
    assert.equal(attributionValue(on), true, on);
  }
  for (const off of ["off", "false", "no", "0"]) {
    assert.equal(attributionValue(off), false, off);
  }
  assert.throws(() => attributionValue(undefined), /on or off/);
  assert.throws(() => attributionValue("maybe"), /on or off/);
});
