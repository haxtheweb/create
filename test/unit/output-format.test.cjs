// haxtheweb/issues#3542 V19: --output-format chooses machine-readable output
// on every command; on node:add / node:edit --format stays the content
// format (legacy), so --output-format is the only way to ask for it there.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
// site.js loads HAXcms, which sets up a config folder under HOME
const ISOLATED_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hax-output-"));
process.env.HOME = ISOLATED_HOME;
process.env.USERPROFILE = ISOLATED_HOME;

const test = require("node:test");
const assert = require("node:assert/strict");
const { probeModule } = require("../_helpers/module-canary.cjs");

const logging = probeModule("src/lib/logging.js").module;
const siteProbe = probeModule("src/lib/programs/site.js");
const site = siteProbe.module;
const siteOpts = { skip: siteProbe.skipReason };

const run = (action, options) => ({
  command: "site",
  arguments: { action },
  options: Object.assign({}, options),
});

test("node:add / node:edit: --format is the content format, not the output", () => {
  for (const action of ["node:add", "node:edit"]) {
    const legacy = run(action, { format: "json" });
    assert.equal(logging.resolveOutputFormat(legacy), "");
    assert.equal(legacy.options.format, "json", "content format kept");
    const both = run(action, { format: "md", outputFormat: "json" });
    assert.equal(logging.resolveOutputFormat(both), "json");
    assert.equal(both.options.format, "md", "content format kept");
    const yaml = run(action, { outputFormat: "yaml" });
    assert.equal(logging.resolveOutputFormat(yaml), "yaml");
    assert.equal(yaml.options.format, undefined);
  }
});

test("other commands: --output-format is --format and wins over it", () => {
  const plain = run("site:validate", { format: "json" });
  assert.equal(logging.resolveOutputFormat(plain), "json");
  const alias = run("site:validate", { outputFormat: "yaml" });
  assert.equal(logging.resolveOutputFormat(alias), "yaml");
  assert.equal(alias.options.format, "yaml");
  const both = run("site:items", { format: "json", outputFormat: "yaml" });
  assert.equal(logging.resolveOutputFormat(both), "yaml");
  assert.equal(both.options.format, "yaml");
  const list = {
    command: "list",
    arguments: {},
    options: { outputFormat: "json" },
  };
  assert.equal(logging.resolveOutputFormat(list), "json");
  assert.equal(list.options.format, "json");
  assert.equal(logging.resolveOutputFormat(run("site:stats", {})), "");
});

test("--output-format only takes json or yaml", () => {
  for (const value of ["md", "html", "", "JSON"]) {
    assert.throws(
      () =>
        logging.resolveOutputFormat(run("node:add", { outputFormat: value })),
      (e) => e.code === "OUTPUT_FORMAT_INVALID" && e.value === value,
    );
  }
});

test(
  "node results: id, title, slug, parent, order and what changed",
  siteOpts,
  () => {
    assert.deepEqual(
      site.nodeResultFields({
        id: "item-1",
        title: "One",
        slug: "one",
        parent: null,
        order: 2,
        location: "pages/one/index.html",
        metadata: { tags: "" },
      }),
      { id: "item-1", title: "One", slug: "one", parent: null, order: 2 },
    );
    assert.deepEqual(site.nodeResultFields(null), {});
    // nothing is written without --output-format
    assert.equal(
      site.nodeResultOutput({ options: { format: "json" } }, { id: "x" }),
      false,
    );
  },
);
