"use strict";

// spec/06 Traces, "Where it came from": the CLI declares itself as
// hax-cli/<version> in HAX_CLIENT for haxcms-nodejs's CLI bridge to put on the
// request it builds, unless a tool running the CLI already set its own.
require("@babel/register");
const test = require("node:test");
const assert = require("node:assert/strict");
const { declareCliClient } = require("../../src/lib/cli-client.js");
const packageJson = require("../../package.json");

test("declares hax-cli with the CLI's version", () => {
  const env = {};
  assert.equal(
    declareCliClient(packageJson.version, env),
    `hax-cli/${packageJson.version}`,
  );
  assert.equal(env.HAX_CLIENT, `hax-cli/${packageJson.version}`);
});

test("keeps a value a tool running the CLI already set", () => {
  const env = { HAX_CLIENT: "haxcms-desktop/26.12.0" };
  assert.equal(declareCliClient("1.0.0", env), "haxcms-desktop/26.12.0");
});

test("the version matches the pattern HAXcms accepts, so the CLI is not recorded as unknown", () => {
  // schema/trace-callers.json versionPattern in haxtheweb/haxcms-plugins
  assert.match(
    packageJson.version,
    /^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,6}(-[0-9A-Za-z.]{1,20})?$/,
  );
});
