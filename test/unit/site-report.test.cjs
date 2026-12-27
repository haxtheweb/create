"use strict";

// `hax site site:report` (haxtheweb/issues#3574): the same results Reports
// has in the browser, from the site's files, changing nothing.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { pathToFileURL } = require("node:url");
const test = require("node:test");
const assert = require("node:assert/strict");

require("@babel/register");
const report = require("../../src/lib/site-report.js");

const NOW = Date.UTC(2026, 11, 26);
const folder = report.analyzerFolder();

function page(id, order, parent = null, metadata = {}) {
  return {
    id,
    indent: parent ? 1 : 0,
    location: `pages/${id}/index.html`,
    slug: parent ? `${parent}/${id}` : id,
    order,
    parent,
    title: `Page ${id}`,
    description: "",
    metadata: { published: true, updated: 1600000000, ...metadata },
  };
}

// a site folder with something for every section to find
function makeSite(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hax-report-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  };
  const manifest = {
    id: "3f0f2f60-2f39-4a3e-9d55-0c3a2b1c4d5e",
    title: "Report site",
    metadata: { site: { name: "report", basePath: "/sites/report/" } },
    items: [page("one", 0), page("two", 0, "one"), page("three", 1)],
  };
  write(
    "pages/one/index.html",
    `<h2>Start &amp; go</h2>${"<p>Words to read here.</p>".repeat(30)}
<video-player source="https://www.youtube.com/watch?v=abcdefghijk"></video-player>\n`,
  );
  write(
    "pages/two/index.html",
    '<h4>Skipped</h4><img src="files/a.png"><a href="gone">here</a><iframe src="https://example.com"></iframe>',
  );
  // page three has no file: an empty page, not a failed run
  write(
    "_config/entities/regions.json",
    JSON.stringify({
      items: [
        {
          id: "call",
          title: "Call us",
          location: "regions/call.html",
          metadata: { region: "footerPrimary" },
        },
        { id: "bad", title: "Bad", location: "../../secret.html" },
      ],
    }),
  );
  write("_config/regions/call.html", '<img src="files/logo.png">');
  write("site.json", JSON.stringify(manifest));
  return { dir, manifest };
}

const run = async (site, options = {}) =>
  (
    await report.analyzeSiteFiles({
      folder,
      siteDirectory: site.dir,
      manifest: site.manifest,
      items: site.manifest.items,
      now: NOW,
      ...options,
    })
  ).results;

test("finds what is wrong on pages and in regions", async (t) => {
  const site = makeSite(t);
  const results = await run(site);
  assert.equal(results.totals.pages, 3);
  const alts = results.accessibility.altRows.map((row) => row.pageTitle);
  assert.ok(alts.some((title) => title.includes("Footer region: Call us")));
  assert.equal(results.accessibility.kpis.untitledIframes, 1);
  assert.equal(results.accessibility.kpis.skipPages, 1);
  assert.equal(results.accessibility.kpis.youtubeVideos, 1);
  assert.ok(results.links.findings.some((row) => row.href === "gone"));
});

test("a page and those below it", async (t) => {
  const site = makeSite(t);
  const results = await run(site, {
    items: site.manifest.items.slice(0, 2),
    rootId: "one",
  });
  assert.deepEqual(results.scope, { mode: "branch", rootId: "one", pages: 2 });
  // region content belongs to the whole site
  assert.equal(results.totals.images, 1);
});

// Reports' own loader (insights-loader.js) in a process with the few browser
// globals it needs, given the same files the way a server sends them. Both
// must come to the same results.
test("the browser's Reports gives the same results", async (t) => {
  const site = makeSite(t);
  const escape = (text) => text.replace(/&/g, "&amp;");
  const html = `<main>\n<h1>Report site</h1>\n${site.manifest.items
    .map((item) => {
      const file = path.join(site.dir, item.location);
      const body = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
      return `<article data-item-id="${item.id}" data-item-slug="${item.slug}">\n<h2>${escape(item.title)}</h2>\n${body}\n</article>`;
    })
    .join("\n")}\n</main>`;
  const script = path.join(site.dir, "browser.mjs");
  fs.writeFileSync(
    script,
    `import { readFileSync } from "node:fs";
globalThis.HTMLElement = class {};
globalThis.customElements = { define() {}, get() {} };
const answer = (text) => ({ ok: true, status: 200, text: async () => text, json: async () => JSON.parse(text) });
globalThis.fetch = async (url) => {
  try { return answer(readFileSync(${JSON.stringify(site.dir)} + new URL(url).pathname.replace("/sites/report", ""), "utf8")); }
  catch { return { ok: false, status: 404 }; }
};
const base = ${JSON.stringify(pathToFileURL(path.join(folder, "insights") + path.sep).href)};
const { loadInsights } = await import(base + "insights-loader.js");
const results = await loadInsights({
  manifest: ${JSON.stringify(site.manifest)},
  spec: JSON.parse(readFileSync(new URL("insights-spec.json", base), "utf8")),
  baseUrl: "https://hax.example.edu/sites/report/",
  fetchImpl: async () => answer(${JSON.stringify(html)}),
  publicChecks: false, reportPageCheck: false, saveScan: false,
  mode: "main", now: ${NOW},
});
delete results.engine;
delete results.pageCheck;
console.log(JSON.stringify(results));
`,
  );
  const browser = spawnSync(process.execPath, [script], { encoding: "utf8" });
  assert.equal(browser.status, 0, browser.stderr);
  const mine = JSON.parse(JSON.stringify(await run(site)));
  assert.deepEqual(mine, JSON.parse(browser.stdout));
});

test("nothing outside the site is read", (t) => {
  const site = makeSite(t);
  const outside = `${site.dir}-secret.html`;
  fs.writeFileSync(outside, "<img src=x>");
  t.after(() => fs.rmSync(outside, { force: true }));
  fs.symlinkSync(outside, path.join(site.dir, "_config/regions/link.html"));
  fs.writeFileSync(
    path.join(site.dir, "_config/entities/regions.json"),
    JSON.stringify({
      items: [
        { id: "link", location: "regions/link.html" },
        { id: "up", location: `../../${path.basename(outside)}` },
        { id: "../up", location: "regions/call.html" },
        null,
      ],
    }),
  );
  assert.deepEqual(report.siteRegionPages(site.dir), { pages: [], labels: {} });
  fs.writeFileSync(
    path.join(site.dir, "_config/entities/regions.json"),
    "not json",
  );
  assert.deepEqual(report.siteRegionPages(site.dir), { pages: [], labels: {} });
});

test("--only and --fail-on", async (t) => {
  const site = makeSite(t);
  const results = await run(site);
  assert.deepEqual(report.reportSections("links, media"), ["links", "media"]);
  assert.deepEqual(report.reportSections(undefined), []);
  assert.equal(report.reportSections("links,constructor"), null);

  const all = report.buildSiteReport(results);
  assert.equal(all.failed, false);
  assert.ok(all.summary.errors > 0);
  assert.equal(
    report.buildSiteReport(results, { failOn: "error" }).failed,
    true,
  );

  const metadata = report.buildSiteReport(results, {
    sections: ["metadata"],
    failOn: "error",
  });
  assert.equal(metadata.failed, false, "no errors in this section");
  assert.deepEqual(Object.keys(metadata.sections), ["metadata"]);
  assert.ok(metadata.findings.every((f) => f.section === "metadata"));
  assert.equal(
    report.buildSiteReport(results, {
      sections: ["metadata"],
      failOn: "warning",
    }).failed,
    metadata.summary.warnings > 0,
  );
});

test("the command prints JSON, exits 1 on --fail-on and changes nothing", (t) => {
  const site = makeSite(t);
  const files = () =>
    fs
      .readdirSync(site.dir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => {
        const file = path.join(entry.parentPath, entry.name);
        return [file, fs.readFileSync(file, "utf8")];
      })
      .sort();
  const before = files();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "hax-report-home-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hax = (...args) =>
    spawnSync(
      process.execPath,
      [
        "--require",
        "@babel/register",
        path.join(__dirname, "../../src/create.js"),
        "site",
        "site:report",
        "--y",
        "--no-i",
        "--root",
        site.dir,
        ...args,
      ],
      {
        cwd: path.join(__dirname, "../.."),
        encoding: "utf8",
        env: { ...process.env, HOME: home, USERPROFILE: home, HAX_LANG: "en" },
        maxBuffer: 1 << 26,
      },
    );
  const ok = hax("--format", "json", "--only", "accessibility");
  assert.equal(ok.status, 0, ok.stderr);
  assert.ok(JSON.parse(ok.stdout).summary.errors > 0);
  assert.equal(hax("--format", "json", "--fail-on", "error").status, 1);
  const branch = hax("--format", "json", "--item-id", "one/two");
  assert.equal(JSON.parse(branch.stdout).totals.pages, 1);
  for (const bad of [
    ["--only", "nope"],
    ["--fail-on", "nope"],
    ["--item-id", "nope"],
  ]) {
    assert.equal(hax(...bad).status, 1, bad.join(" "));
  }
  assert.deepEqual(files(), before);
});
