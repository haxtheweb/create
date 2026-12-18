"use strict";
// src/lib/vercel-setup.js and the function it writes
// (templates/sitedotfiles/_vercel_haxcms-not-found.js): missing paths on a
// Vercel-built site answer agents with a 404 they can read
// (haxtheweb/issues#3550).
require("@babel/register");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");
const assert = require("node:assert/strict");

const {
  FUNCTION_FILE,
  FUNCTION_MARK,
  FUNCTION_ROUTE,
  mergeVercelConfig,
  functionSource,
  apiSlugs,
  setupVercel,
} = require("../../src/lib/vercel-setup.js");

const TEMPLATE = fs.readFileSync(
  path.join(
    __dirname,
    "../../src/templates/sitedotfiles/_vercel_haxcms-not-found.js",
  ),
  "utf8",
);

// run the CommonJS template and return its handler
function loadHandler() {
  const module = { exports: {} };
  vm.runInNewContext(TEMPLATE, { module, exports: module.exports, URL });
  return module.exports;
}

function call(handler, url, accept) {
  const res = {
    statusCode: 200,
    headers: {},
    body: "",
    setHeader(key, value) {
      this.headers[key.toLowerCase()] = value;
    },
    end(body) {
      this.body = body;
    },
  };
  handler({ url, headers: accept ? { accept } : {} }, res);
  return res;
}

test("the template starts with the mark and ends in one export", () => {
  assert.ok(TEMPLATE.startsWith(FUNCTION_MARK));
  assert.match(TEMPLATE, /module\.exports = handler;\n$/);
  const esm = functionSource(TEMPLATE, true);
  assert.match(esm, /export default handler;\n$/);
  assert.equal(esm.indexOf("module.exports"), -1);
  assert.equal(esm.indexOf('"use strict"'), -1);
  assert.equal(functionSource(TEMPLATE, false), TEMPLATE);
});

test("markdown is a 404 with a heading and links agents can follow", () => {
  const res = call(
    loadHandler(),
    `${FUNCTION_ROUTE}?missing=/no/such-page`,
    "text/markdown",
  );
  assert.equal(res.statusCode, 404);
  assert.equal(res.headers["content-type"], "text/markdown; charset=utf-8");
  assert.equal(res.headers.vary, "Accept");
  assert.match(res.body, /^# Page not found\n/);
  assert.ok(res.body.includes("`/no/such-page`"));
  assert.ok(res.body.includes("](/llms.txt)"));
});

test("JSON is a 404 problem with a code, a hint and links", () => {
  const handler = loadHandler();
  for (const [url, accept] of [
    [`${FUNCTION_ROUTE}?missing=/x`, "application/json"],
    [`${FUNCTION_ROUTE}?missing=/data/thing.json`, "*/*"],
  ]) {
    const res = call(handler, url, accept);
    assert.equal(res.statusCode, 404);
    assert.equal(
      res.headers["content-type"],
      "application/json; charset=utf-8",
    );
    const body = JSON.parse(res.body);
    assert.equal(body.status, 404);
    assert.equal(body.code, "not_found");
    assert.ok(body.hint.length > 20);
    assert.equal(body.links.guide, "/llms.txt");
  }
  const problem = call(
    handler,
    `${FUNCTION_ROUTE}?missing=/x`,
    "application/problem+json",
  );
  assert.equal(
    problem.headers["content-type"],
    "application/problem+json; charset=utf-8",
  );
  // a .md file is markdown whatever was asked
  const md = call(handler, `${FUNCTION_ROUTE}?missing=/a.md`, "*/*");
  assert.equal(md.headers["content-type"], "text/markdown; charset=utf-8");
});

test("the missing path is printable, has no markup and is kept short", () => {
  const handler = loadHandler();
  const res = call(
    handler,
    `${FUNCTION_ROUTE}?missing=${encodeURIComponent('/a<b>`c"\\d\u0000e f')}`,
    "text/markdown",
  );
  assert.ok(res.body.includes("`/abcdef`"));
  const long = call(
    handler,
    `${FUNCTION_ROUTE}?missing=/${"a".repeat(500)}`,
    "application/json",
  );
  assert.equal(JSON.parse(long.body).instance.length, 203);
  // without the query, the request's own path
  const plain = call(handler, "/no-query", "text/markdown");
  assert.ok(plain.body.includes("`/no-query`"));
});

test("mergeVercelConfig keeps the site's config and adds its rewrites last", () => {
  const fresh = mergeVercelConfig(null);
  assert.equal(fresh.changed, true);
  const created = JSON.parse(fresh.text);
  assert.equal(created.$schema, "https://openapi.vercel.sh/vercel.json");
  assert.equal(created.rewrites.length, 2);
  for (const rewrite of created.rewrites) {
    assert.ok(rewrite.destination.startsWith(FUNCTION_ROUTE));
  }
  const existing = JSON.stringify({
    framework: null,
    outputDirectory: "_static",
    headers: [{ source: "/", headers: [{ key: "Link", value: "x" }] }],
    rewrites: [
      { source: "/a", destination: "/b" },
      { source: "/:path*", destination: `${FUNCTION_ROUTE}?old=1` },
    ],
  });
  const merged = JSON.parse(mergeVercelConfig(existing).text);
  assert.equal(merged.outputDirectory, "_static");
  assert.equal(merged.headers[0].headers[0].value, "x");
  assert.deepEqual(merged.rewrites[0], { source: "/a", destination: "/b" });
  assert.equal(merged.rewrites.length, 3);
  // stable: a second run changes nothing
  const again = mergeVercelConfig(mergeVercelConfig(existing).text);
  assert.equal(again.changed, false);
});

test("mergeVercelConfig refuses routes and invalid JSON", () => {
  assert.deepEqual(mergeVercelConfig("{ nope"), { error: "invalid" });
  assert.deepEqual(mergeVercelConfig("[]"), { error: "invalid" });
  assert.deepEqual(mergeVercelConfig('{"rewrites": {}}'), { error: "invalid" });
  assert.deepEqual(
    mergeVercelConfig('{"routes": [{"src": "/(.*)", "dest": "/x"}]}'),
    { error: "routes" },
  );
});

test("setupVercel writes ES modules for a module site and never replaces a function it didn't write", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hax-vercel-setup-"));
  try {
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({ type: "module" }),
    );
    const first = setupVercel(dir, TEMPLATE);
    assert.equal(first.functionWritten, true);
    assert.equal(first.configChanged, true);
    const fn = fs.readFileSync(path.join(dir, FUNCTION_FILE), "utf8");
    assert.match(fn, /export default handler;\n$/);
    const second = setupVercel(dir, TEMPLATE);
    assert.deepEqual(second, {
      functionWritten: false,
      configChanged: false,
      kept: true,
    });
    fs.writeFileSync(path.join(dir, FUNCTION_FILE), "export default 1;\n");
    fs.rmSync(path.join(dir, "vercel.json"));
    assert.deepEqual(setupVercel(dir, TEMPLATE), { error: "function-exists" });
    // nothing written on a refusal
    assert.equal(fs.existsSync(path.join(dir, "vercel.json")), false);
    assert.equal(
      setupVercel(dir, TEMPLATE, { overwrite: true }).functionWritten,
      true,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("apiSlugs lists pages that would share /api/ with functions", () => {
  assert.deepEqual(
    apiSlugs({
      items: [
        { slug: "api" },
        { slug: "api/reference" },
        { slug: "apis" },
        { slug: "docs/api" },
        {},
      ],
    }),
    ["api", "api/reference"],
  );
  assert.deepEqual(apiSlugs(null), []);
});
