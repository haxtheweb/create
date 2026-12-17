// test/parity: the accepted-difference list stays narrow (only the listed
// paths and values are normalized) and the summary output is safe to render.
const test = require("node:test");
const assert = require("node:assert/strict");
const { applyAccepted, HTML_REPAIRS } = require("../parity/normalize.cjs");
const { compareSnapshots } = require("../parity/snapshot.cjs");
const { cell } = require("../parity/summary.cjs");
const { loadConfig } = require("../parity/config.cjs");

function snap(location, page) {
  return {
    manifest: { location, items: { L0: { id: "L0", title: "Welcome" } } },
    sequence: ["L0"],
    pages: { L0: page },
  };
}

test("site.json.location: /_sites and /sites normalize to the same value", () => {
  const a = snap("/_sites/demo/index.html", "<p>x</p>");
  const b = snap("/sites/demo/index.html", "<p>x</p>");
  assert.deepEqual(applyAccepted(a), ["site-location"]);
  assert.deepEqual(applyAccepted(b), ["site-location"]);
  assert.deepEqual(compareSnapshots(a, b), []);
});

test("site.json.location: other differences stay strict", () => {
  const a = snap("/_sites/demo/index.html", "<p>x</p>");
  const b = snap("/_sites/other/index.html", "<p>x</p>");
  const c = snap("/elsewhere/demo/index.html", "<p>x</p>");
  applyAccepted(a);
  applyAccepted(b);
  applyAccepted(c);
  assert.equal(compareSnapshots(a, b).length, 1);
  assert.equal(c.manifest.location, "/elsewhere/demo/index.html");
  // absent vs null is not a deployment path difference
  const d = snap(null, "<p>x</p>");
  const e = snap(undefined, "<p>x</p>");
  delete e.manifest.location;
  assert.deepEqual(applyAccepted(d), []);
  assert.deepEqual(applyAccepted(e), []);
  assert.equal(compareSnapshots(d, e).length, 1);
});

test("html-repair: every listed parser rendition compares equal", () => {
  const forms = HTML_REPAIRS[0].renditions;
  const base = snap("/_sites/demo/index.html", "<h2>t</h2>" + forms[0]);
  applyAccepted(base);
  for (const form of forms) {
    const other = snap("/sites/demo/index.html", "<h2>t</h2>" + form);
    assert.ok(applyAccepted(other).includes("html-repair"));
    assert.deepEqual(compareSnapshots(base, other), [], form);
  }
});

test("html-repair: an unlisted rendition or other content stays strict", () => {
  const forms = HTML_REPAIRS[0].renditions;
  const a = snap("/_sites/demo/index.html", forms[1]);
  const b = snap(
    "/_sites/demo/index.html",
    "<div><p>Unclosed paragraph</p></div><div>bad nesting</div>",
  );
  const c = snap("/_sites/demo/index.html", forms[1] + "<p>extra</p>");
  applyAccepted(a);
  applyAccepted(b);
  applyAccepted(c);
  assert.equal(compareSnapshots(a, b).length, 1);
  assert.equal(compareSnapshots(a, c).length, 1);
});

test("summary cells are escaped for markdown tables and HTML", () => {
  const out = cell('<script>alert("x")</script> | `tick`\nnext');
  assert.ok(!out.includes("<script>"));
  assert.ok(!out.slice(6, -7).includes("|"));
  assert.ok(!out.includes("\n"));
  assert.match(out, /^<code>.*<\/code>$/);
});

test("config: flags beat env vars, env vars beat defaults", () => {
  const env = { HAX_PARITY_OPS: "25", HAX_PARITY_SEQ: "b" };
  let cfg = loadConfig([], env);
  assert.equal(cfg.ops, 25);
  assert.deepEqual(cfg.seq, ["B"]);
  cfg = loadConfig(["--ops", "7", "--seq=A,B"], env);
  assert.equal(cfg.ops, 7);
  assert.deepEqual(cfg.seq, ["A", "B"]);
  assert.throws(() => loadConfig(["--ops", "lots"], {}));
  assert.throws(() => loadConfig(["--seq", "C"], {}));
});

// haxtheweb/issues#3542 V12: the accepted response differences match only
// the requests and values they name.
const { acceptedResponseDifference } = require("../parity/normalize.cjs");
const { diffResponses } = require("../parity/fuzz.cjs");

function accepted(request, ref, other) {
  return diffResponses(ref, other).map((d) =>
    acceptedResponseDifference(request, d, ref, other),
  );
}

test("yaml-nul-byte: only yamlToJson with a NUL byte, only 400 vs 200", () => {
  const ref = { status: 400, json: { status: 400, data: { error: "x" } } };
  const other = { status: 200, json: { status: 200, data: { contents: "y" } } };
  const nul = { operationId: "yamlToJson", body: { yaml: "page\u0000.html" } };
  assert.ok(accepted(nul, ref, other).every((id) => id === "yaml-nul-byte"));
  const plain = { operationId: "yamlToJson", body: { yaml: "page.html" } };
  assert.ok(accepted(plain, ref, other).every((id) => id === null));
  const otherOp = { operationId: "jsonToYaml", body: { yaml: "a\u0000" } };
  assert.ok(accepted(otherOp, ref, other).every((id) => id === null));
  const server = { status: 500, json: { status: 500 } };
  assert.ok(accepted(nul, server, other).every((id) => id === null));
});

test("plugin-empty-segment: only an empty plugin path param, only 405 vs 404", () => {
  const ref = { status: 405, json: { status: 405 } };
  const other = { status: 404, json: { status: 404 } };
  const empty = {
    operationId: "getSitePluginSettings",
    path: "/v1/plugins/{plugin}/settings",
    pathParams: { plugin: "" },
  };
  assert.ok(
    accepted(empty, ref, other).every((id) => id === "plugin-empty-segment"),
  );
  const named = Object.assign({}, empty, { pathParams: { plugin: "demo" } });
  assert.ok(accepted(named, ref, other).every((id) => id === null));
  const notPlugin = {
    operationId: "getItem",
    path: "/v1/items/{idOrSlug}",
    pathParams: { idOrSlug: "" },
  };
  assert.ok(accepted(notPlugin, ref, other).every((id) => id === null));
});

test("plugins-openapi-yaml-quoting: same document only", () => {
  const request = { operationId: "getSitePluginsOpenApiYaml" };
  const node = {
    status: 200,
    text: "openapi: 3.1.0\ninfo:\n  title: HAXcms plugins\npaths: {}\n",
  };
  const php = {
    status: 200,
    text: "openapi: 3.1.0\ninfo:\n  title: 'HAXcms plugins'\npaths: {  }\n",
  };
  assert.deepEqual(accepted(request, node, php), [
    "plugins-openapi-yaml-quoting",
  ]);
  const changed = {
    status: 200,
    text: "openapi: 3.1.0\ninfo:\n  title: 'Other'\npaths: {  }\n",
  };
  assert.deepEqual(accepted(request, node, changed), [null]);
  assert.deepEqual(accepted({ operationId: "getSiteOpenApiYaml" }, node, php), [
    null,
  ]);
});

test("server-upload-limit: only data.serverMaxUploadSizeMb of the media settings", () => {
  const request = { operationId: "getMediaSettings" };
  const node = {
    status: 200,
    json: {
      status: 200,
      data: { maxUploadSizeMb: 256, serverMaxUploadSizeMb: 1024 },
    },
  };
  const php = {
    status: 200,
    json: {
      status: 200,
      data: { maxUploadSizeMb: 256, serverMaxUploadSizeMb: 2 },
    },
  };
  assert.deepEqual(accepted(request, node, php), ["server-upload-limit"]);
  const lowered = {
    status: 200,
    json: {
      status: 200,
      data: { maxUploadSizeMb: 2, serverMaxUploadSizeMb: 2 },
    },
  };
  assert.ok(accepted(request, node, lowered).includes(null));
  assert.deepEqual(accepted({ operationId: "getSiteDetails" }, node, php), [
    null,
  ]);
});

test("the generated run skips accepted response differences unless strict", async () => {
  const { executeSequence } = require("../parity/fuzz.cjs");
  const leg = (name, settings) => ({
    name,
    reset: async () => {},
    state: async () => ({}),
    send: async () => ({
      status: 200,
      json: { status: 200, data: settings },
    }),
  });
  const legs = [
    leg("nodejs", { maxUploadSizeMb: 256, serverMaxUploadSizeMb: 1024 }),
    leg("php", { maxUploadSizeMb: 256, serverMaxUploadSizeMb: 2 }),
  ];
  const sequence = [{ operationId: "getMediaSettings", method: "GET" }];
  assert.equal(await executeSequence(legs, sequence, new Set()), null);
  const strict = await executeSequence(legs, sequence, new Set(), true);
  assert.ok(strict);
  assert.equal(strict.diffs[0].path, ".data.serverMaxUploadSizeMb");
});
