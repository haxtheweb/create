"use strict";

// site:config and site:deploy (haxtheweb/issues#3229)
const test = require("node:test");
const assert = require("node:assert/strict");
const { probeModule } = require("../_helpers/module-canary.cjs");

const config = probeModule("src/lib/site-config.js").module;
const deploy = probeModule("src/lib/site-deploy.js").module;
const { resolveAliasArgv } = probeModule("src/lib/site-aliases.js").module;

const manifest = {
  title: "Demo",
  items: [{ id: "a", title: "Home" }],
  metadata: {
    site: { name: "demo", settings: { lang: "en", private: false } },
    theme: { element: "clean-one" },
  },
};

test("get reads a setting by name, by address, and whole parts of site.json", () => {
  assert.equal(config.readSiteConfig(manifest, "lang"), "en");
  assert.equal(
    config.readSiteConfig(manifest, "metadata.site.settings.lang"),
    "en",
  );
  assert.deepEqual(config.readSiteConfig(manifest, "metadata.theme"), {
    element: "clean-one",
  });
  assert.equal(config.readSiteConfig(manifest, "items.0.title"), "Home");
  // false is a value; a setting the site lacks is null
  assert.equal(config.readSiteConfig(manifest, "private"), false);
  assert.equal(config.readSiteConfig(manifest, "gaID"), null);
  assert.equal(config.readSiteConfig(manifest).title, "Demo");
});

test("get refuses an address that names nothing, inherited names included", () => {
  for (const key of ["nope", "metadata.nope", "constructor", "__proto__"]) {
    assert.throws(() => config.readSiteConfig(manifest, key), /nothing at/);
  }
});

test("set only takes the settings on the list, by name or address", () => {
  assert.equal(config.writableSetting("lang"), "lang");
  assert.equal(config.writableSetting("metadata.site.settings.lang"), "lang");
  assert.throws(() => config.writableSetting("items"), /node:add/);
  assert.throws(() => config.writableSetting("items.0.slug"), /node:add/);
  assert.throws(
    () => config.writableSetting("metadata.theme.element"),
    /site:theme/,
  );
  for (const key of ["metadata.site.name", "id", "constructor", "__proto__"]) {
    assert.throws(() => config.writableSetting(key), /can't be changed/);
  }
});

test("set turns the text into what the route takes", () => {
  const value = config.siteConfigValue;
  assert.equal(value("title", "New"), "New");
  assert.equal(value("private", "on"), true);
  assert.equal(value("private", "FALSE"), false);
  assert.equal(value("private", ""), null);
  assert.throws(() => value("private", "maybe"), /on or off/);
  assert.throws(() => value("attribution", ""), /on or off/);
  assert.deepEqual(value("keywords", "a, b,,"), ["a", "b"]);
  assert.deepEqual(value("keywords", '["a, b"]'), ["a, b"]);
  assert.equal(value("keywords", ""), null);
  assert.throws(() => value("mcp", "a,b"), /list/);
  assert.throws(() => value("mcp", '{"a":1}'), /list/);
  assert.throws(() => value("title", undefined), /value/);
});

test("the words after site:config are get [key] or set <key> <value>", () => {
  const parse = config.parseSiteConfigArgs;
  assert.deepEqual(parse([]), { verb: "get", key: "" });
  assert.deepEqual(parse(["get", "lang"]), { verb: "get", key: "lang" });
  assert.deepEqual(parse(["set", "metadata.site.settings.lang", "fr"]), {
    verb: "set",
    key: "lang",
    value: "fr",
  });
  for (const bad of [["lang"], ["get", "a", "b"], ["set", "title", "a", "b"]]) {
    assert.throws(() => parse(bad), /Use: hax/);
  }
  assert.throws(() => parse(["set"]), /Name the setting/);
});

test("the list matches the backend's settings", (t) => {
  let backend;
  try {
    backend = require("@haxtheweb/haxcms-nodejs/dist/lib/siteSettings.js");
  } catch {
    t.skip("this haxcms-nodejs has no site settings route");
    return;
  }
  assert.deepEqual(
    config.siteConfigNames().sort(),
    backend.settingNames().sort(),
  );
});

test("a deploy goes to one place", () => {
  assert.equal(deploy.deployTarget({}), null);
  assert.deepEqual(deploy.deployTarget({ provider: "surge" }), {
    type: "provider",
    provider: "surge",
  });
  assert.deepEqual(deploy.deployTarget({ destination: "u@h:/w" }), {
    type: "rsync",
    destination: "u@h:/w",
  });
  assert.throws(
    () => deploy.deployTarget({ provider: "surge", destination: "x" }),
    /not both/,
  );
  assert.throws(() => deploy.deployTarget({ provider: "ftp" }), /surge/);
});

test("rsync gets the build's contents, and deletes only when asked", () => {
  assert.deepEqual(deploy.deployRsyncArgs("/b", "u@h:/w"), [
    "-az",
    "--",
    "/b/",
    "u@h:/w",
  ]);
  assert.deepEqual(deploy.deployRsyncArgs("/b/", "/w", true), [
    "-az",
    "--delete",
    "--",
    "/b/",
    "/w",
  ]);
});

const steps = (ran, change = {}) => {
  const run = {
    validate: () => ({ errors: 0, warnings: 1 }),
    archive: () => ({ archive: "/a.tar.gz" }),
    rebuild: () => ({ rebuilt: ["rss"] }),
    publish: () => ({ published: true }),
    ...change,
  };
  for (const name of Object.keys(run)) {
    const work = run[name];
    run[name] = async () => {
      ran.push(name);
      return work();
    };
  }
  return run;
};

test("a deploy runs every step in order", async () => {
  const ran = [];
  const result = await deploy.runDeploy({}, steps(ran));
  assert.equal(result.ok, true);
  assert.deepEqual(ran, ["validate", "archive", "rebuild", "publish"]);
  assert.deepEqual(ran, deploy.DEPLOY_STEPS);
});

test("a site with errors is not archived, rebuilt or published", async () => {
  const ran = [];
  const result = await deploy.runDeploy(
    {},
    steps(ran, { validate: () => ({ errors: 2, warnings: 0 }) }),
  );
  assert.equal(result.ok, false);
  assert.deepEqual(ran, ["validate"]);
  assert.equal(result.steps[0].status, "failed");
});

test("a failed or declined step stops the rest and is named", async () => {
  let ran = [];
  const failed = await deploy.runDeploy(
    {},
    steps(ran, {
      archive: () => {
        throw new Error("disk full");
      },
    }),
  );
  assert.deepEqual(ran, ["validate", "archive"]);
  assert.equal(failed.ok, false);
  assert.equal(failed.steps[1].error.message, "disk full");
  ran = [];
  const declined = await deploy.runDeploy(
    {},
    steps(ran, { publish: () => null }),
  );
  assert.equal(declined.ok, false);
  assert.equal(declined.steps[3].status, "cancelled");
});

test("site:deploy @name deploys to the alias's rsync address", () => {
  const aliases = {
    here: { name: "here", root: "/s", rsync: null, url: null },
    prod: { name: "prod", root: null, rsync: "u@h:/w", url: null },
    far: { name: "far", root: null, rsync: null, url: "https://x.y/" },
  };
  const argv = (...rest) =>
    resolveAliasArgv(["node", "hax", ...rest], aliases).argv.slice(2);
  assert.deepEqual(argv("site", "site:deploy", "@prod", "--y"), [
    "site",
    "site:deploy",
    "--destination",
    "u@h:/w",
    "--y",
  ]);
  assert.deepEqual(argv("@here", "site:deploy", "@prod"), [
    "site",
    "site:deploy",
    "--destination",
    "u@h:/w",
    "--root",
    "/s",
  ]);
  assert.throws(() => argv("site", "site:deploy", "@far"), /not supported yet/);
});
