"use strict";

// A component scaffolded by `hax webcomponent` has to build as scaffolded.
// @web/rollup-plugin-import-meta-assets stops the build on any
// `new URL(..., import.meta.url)` whose path it cannot work out at build
// time, and @haxtheweb/d-d-d/lib/fonts.js has one (the stylesheet is picked
// by name at runtime). Both templates must leave that file to run as written.
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const assert = require("node:assert/strict");

const TEMPLATES = path.join(
  __dirname,
  "..",
  "..",
  "src",
  "templates",
  "webcomponent",
);

for (const template of ["training", "compliant"]) {
  test(`${template} template: rollup leaves DDD's runtime font URL alone`, () => {
    const config = fs.readFileSync(
      path.join(TEMPLATES, template, "rollup.config.js"),
      "utf8",
    );
    assert.match(
      config,
      /importMetaAssets\(\{[\s\S]*?exclude:\s*\[[^\]]*@haxtheweb\/d-d-d\/lib\/fonts\.js/,
      "importMetaAssets excludes @haxtheweb/d-d-d/lib/fonts.js",
    );
    // that file asks for fonts/<family>/<family>.css beside the bundle at
    // runtime, so the build has to put DDD's fonts folder there
    assert.match(
      config,
      /cpSync\(\s*fonts,\s*`\$\{options\.dir\}\/fonts`/,
      "the build copies DDD's fonts folder next to the bundle",
    );
    assert.match(
      config,
      /^\s*copyDDDFonts\(\),$/m,
      "the copy step is in plugins",
    );
  });
}
