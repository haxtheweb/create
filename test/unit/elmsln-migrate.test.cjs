"use strict";

// haxtheweb/issues#3533: `hax elmsln-migrate`, the temporary fixing half of
// the ELMS:LN retirement (src/lib/programs/elmsln-migrate.js), ported from
// hax_media_localize.py. Remove with the command. Site changes go through
// injected site operations here; the real ones run this CLI's own
// site:files-upload, site:search-replace and node:edit.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

require("@babel/register");

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  buildPageIndex,
  convertReadings,
  courseName,
  fetchOnHosts,
  htmlUnescape,
  localRootPath,
  matchClose,
  nodeIdOf,
  parseLocalRoots,
  parseOnly,
  resolveNode,
  runElmslnMigrate,
  safeFileName,
  scanSite,
  sniffExt,
  stagingPath,
  suggestLink,
  tail,
  ElmslnMigrateError,
  embedFromKey,
  keyEntry,
  parseCsv,
  readMediaKey,
} = require("../../src/lib/programs/elmsln-migrate.js");

const PNG = Buffer.from(
  "89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c4944415408d763f8cfc000000301010018dd8db00000000049454e44ae426082",
  "hex",
);

function tmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

// a HAXcms site folder: site.json + one page per entry
function makeSite(dir, pages, extra = {}) {
  fs.mkdirSync(path.join(dir, "pages"), { recursive: true });
  const items = pages.map((page, i) => {
    const p = typeof page === "string" ? { html: page } : page;
    const id = `item-${i}`;
    const location = `pages/${id}/index.html`;
    fs.mkdirSync(path.join(dir, "pages", id), { recursive: true });
    fs.writeFileSync(path.join(dir, location), p.html);
    return {
      id,
      location,
      slug: p.slug || `page-${i}`,
      title: `Page ${i}`,
      metadata: p.elmsln ? { elmsln: p.elmsln } : {},
    };
  });
  fs.writeFileSync(
    path.join(dir, "site.json"),
    JSON.stringify({ id: "s", title: path.basename(dir), items, ...extra }),
  );
  return dir;
}

// site operations that record calls and change the page files the way the
// real CLI actions would
function fakeOps(site) {
  const calls = [];
  const pagesDo = (fn) => {
    for (const d of fs.readdirSync(path.join(site, "pages"))) {
      const f = path.join(site, "pages", d, "index.html");
      if (fs.existsSync(f)) fs.writeFileSync(f, fn(fs.readFileSync(f, "utf8")));
    }
  };
  return {
    calls,
    upload(file, folder) {
      calls.push(["upload", path.basename(file), folder]);
      const dest = path.join(site, "files", folder, path.basename(file));
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(file, dest);
      return `files/${folder}/${path.basename(file)}`;
    },
    replace(search, replacement) {
      calls.push(["replace", search, replacement]);
      pagesDo((s) => s.split(search).join(replacement));
      return true;
    },
    replaceAttr(raw, value) {
      return this.replace(`="${raw}"`, `="${value}"`);
    },
    editPage(itemId, html) {
      calls.push(["edit", itemId]);
      const i = itemId.replace("item-", "");
      fs.writeFileSync(
        path.join(site, "pages", `item-${i}`, "index.html"),
        html,
      );
    },
  };
}

test("small helpers match the script", () => {
  assert.equal(
    htmlUnescape("a&amp;b &#39;c&#x27; &nbsp;&bogus;"),
    "a&b 'c'  &bogus;",
  );
  assert.equal(nodeIdOf("/arth280/node/123/hax"), "123");
  assert.equal(nodeIdOf("item-45"), "45");
  assert.equal(nodeIdOf("welcome"), null);
  assert.equal(tail("/pages/week-1/index.html"), "week-1");
  assert.equal(tail("index"), "");
  assert.equal(
    safeFileName("https://a.edu/x/My File&'(1).JPG"),
    "My-File-1.jpg",
  );
  assert.equal(sniffExt(PNG), "png");
  assert.equal(sniffExt(Buffer.from("hello")), "");
  const st = tmp("elmsln-mig-stage-");
  assert.equal(
    stagingPath(st, "https://media.aanda.psu.edu/f/My%20File.png"),
    path.join(st, "media.aanda.psu.edu", "f", "My File.png"),
  );
  // a path can never leave the staging folder
  assert.equal(
    stagingPath(st, "https://h.edu/%2e%2e/%2e%2e/etc/passwd").startsWith(
      st + path.sep,
    ),
    true,
  );
  assert.deepEqual(matchClose("<div><div>a</div></div>b", 0, "div"), [17, 23]);
});

test("reading boxes: converted, trimmed, or left for a person", () => {
  const ok = convertReadings(
    'x<div class="textbook_box textbook_box_required"><h3>Required</h3><p></p><p>Intro</p><ol><li>A</li></ol></div>y',
  );
  assert.equal(
    ok.text,
    'x<h3 data-instructional-action="read">Required</h3><p>Intro</p><ol data-design-treatment="reading-required"><li>A</li></ol>y',
  );
  assert.equal(ok.results[0].status, "auto");
  assert.equal(ok.results[0].intro, 1);
  const trimmed = convertReadings(
    '<div class="textbook_box textbook_box_optional"><h3>OptionalA fun site</h3><ul><li>A fun site to explore</li></ul></div>',
  );
  assert.match(
    trimmed.text,
    /<h3 data-instructional-action="read">Optional<\/h3>/,
  );
  assert.equal(trimmed.results[0].trimmed, "Optional");
  const person = (html) => convertReadings(html).results[0].reason.key;
  assert.equal(
    person(
      '<div class="textbook_box textbook_box_required"><ol><li>A</li></ol></div>',
    ),
    "elmslnMigReadingNoHeading",
  );
  assert.equal(
    person(
      '<div class="textbook_box textbook_box_required"><h3>R</h3><ol></ol><p>after</p></div>',
    ),
    "elmslnMigReadingMore",
  );
  assert.equal(
    person(
      '<div class="textbook_box textbook_box_x"><h3>R</h3><ol></ol></div>',
    ),
    "elmslnMigReadingUnknown",
  );
  assert.equal(
    person(
      '<div class="textbook_box textbook_box_required">loose<ol></ol></div>',
    ),
    "elmslnMigReadingLoose",
  );
});

test("node/N links resolve through the importer's metadata; suggestions by slug", () => {
  const root = tmp("elmsln-mig-index-");
  const a = makeSite(path.join(root, "arth112"), [
    {
      html: "",
      slug: "lesson-2",
      elmsln: {
        id: "node/14",
        location: "https://courses.aanda.psu.edu/arth112/node/14",
      },
    },
    { html: "", slug: "syllabus" },
  ]);
  const b = makeSite(path.join(root, "gd110"), [
    { html: "", slug: "intro", elmsln: { id: "node/3" } },
  ]);
  const index = buildPageIndex([a, b]);
  assert.equal(courseName(a), "arth112");
  const r = (course, nid, rest = "", base = "") =>
    resolveNode({ course, nid, rest }, a, index, base).link;
  assert.equal(r("", "14", "#top"), "lesson-2#top");
  assert.equal(r("arth112", "14"), "lesson-2");
  assert.equal(r("", "99"), "");
  assert.equal(r("gd110", "3"), "");
  assert.equal(
    r("gd110", "3", "", "https://hax.psu.edu/sites/"),
    "https://hax.psu.edu/sites/gd110/intro",
  );
  assert.equal(r("nope", "3"), "");
  assert.equal(
    suggestLink("https://courses.aanda.psu.edu/arth112/syllabus", a, index)
      .link,
    "syllabus",
  );
  assert.equal(
    suggestLink("https://courses.aanda.psu.edu/arth112", a, index).link,
    "./",
  );
});

test("dry run, apply from --staging, then nothing left: no network, no direct writes", async () => {
  const root = tmp("elmsln-mig-run-");
  const O = "https://media.aanda.psu.edu/sites/media/aa/files";
  const site = makeSite(path.join(root, "arth112"), [
    {
      html: [
        `<p><img src="${O}/fig1.png" alt="Figure"></p>`,
        `<p>See ${O}/fig1.png</p>`,
        `<p><img src="${O}/photo.jpg" alt="really a png"></p>`,
        `<p><a href="${O}/map.kml">map</a></p>`,
        '<p><a href="/arth112/sites/edu.courses.arth112/files/rubric.pdf">rubric</a> <a href="/arth112/old">old</a></p>',
        '<p><a href="node/14">next</a> <a href="/gd110/haxcms/Retrieved https://www.example.com/a">bad</a></p>',
        '<div class="textbook_box textbook_box_required"><h3>Required</h3><ol><li>A</li></ol></div>',
      ].join("\n"),
    },
    { html: "<p>two</p>", slug: "lesson-2", elmsln: { id: "node/14" } },
  ]);
  const staging = path.join(root, "staging");
  const put = (host, p, data) => {
    const f = path.join(staging, host, p);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, data);
  };
  put("media.aanda.psu.edu", "sites/media/aa/files/fig1.png", PNG);
  // different bytes from fig1.png: identical files are uploaded once
  put(
    "media.aanda.psu.edu",
    "sites/media/aa/files/photo.jpg",
    Buffer.concat([PNG, Buffer.from([0])]),
  );
  put(
    "courses.aanda.psu.edu",
    "arth112/sites/edu.courses.arth112/files/rubric.pdf",
    "%PDF-1.4\n%%EOF\n",
  );
  const options = {
    hosts: "*.aanda.psu.edu",
    site,
    staging,
    noDownload: true,
    rootHost: "https://courses.aanda.psu.edu",
    fixMalformed: true,
  };
  const page = path.join(site, "pages/item-0/index.html");
  const before = fs.readFileSync(page, "utf8");
  let ops = null;
  const deps = { opsFor: (s) => (ops = fakeOps(s)) };

  const dry = await runElmslnMigrate({ options: { ...options } }, root, deps);
  assert.equal(fs.readFileSync(page, "utf8"), before);
  assert.deepEqual(ops.calls, []);
  assert.equal(dry.data.counts.fixed, 0);
  assert.ok(dry.data.counts.fix >= 6);
  assert.match(dry.markdown, /found in the staging folder/);
  assert.match(dry.markdown, /page-0/);

  const applied = await runElmslnMigrate(
    { options: { ...options, apply: true } },
    root,
    deps,
  );
  assert.equal(applied.data.counts.failed, 0);
  const after = fs.readFileSync(page, "utf8");
  assert.match(after, /<img src="files\/images\/fig1\.png" alt="Figure">/);
  assert.match(after, /See files\/images\/fig1\.png/);
  // the PNG named .jpg is saved as .png
  assert.match(after, /src="files\/images\/photo\.png"/);
  assert.match(after, /href="files\/documents\/rubric\.pdf"/);
  assert.match(
    after,
    /href="https:\/\/courses\.aanda\.psu\.edu\/arth112\/old"/,
  );
  assert.match(after, /href="lesson-2"/);
  assert.match(after, /href="https:\/\/www\.example\.com\/a"/);
  assert.match(after, /data-design-treatment="reading-required"/);
  // the .kml stays on the old host, for a person
  assert.match(after, /map\.kml/);
  assert.equal(ops.calls.filter((c) => c[0] === "upload").length, 3);

  const again = await runElmslnMigrate({ options: { ...options } }, root, deps);
  assert.equal(again.data.counts.fix, 0);
  assert.match(again.lines.join("\n"), /All clear/);
});

test("a file not in --staging with --no-download is for a person, and hosts are required", async () => {
  const root = tmp("elmsln-mig-miss-");
  const site = makeSite(path.join(root, "c"), [
    '<img src="https://media.aanda.psu.edu/f/a.png">',
  ]);
  const staging = path.join(root, "staging");
  fs.mkdirSync(staging);
  const r = await runElmslnMigrate(
    {
      options: {
        hosts: "*.aanda.psu.edu",
        site,
        staging,
        noDownload: true,
        apply: true,
      },
    },
    root,
    { opsFor: (s) => fakeOps(s) },
  );
  assert.equal(r.data.counts.person, 1);
  assert.match(r.markdown, /not in the staging folder/);
  await assert.rejects(
    runElmslnMigrate({ options: { site } }, root),
    ElmslnMigrateError,
  );
  await assert.rejects(
    runElmslnMigrate(
      { options: { hosts: "a.edu", site, rootHost: "nope" } },
      root,
    ),
    ElmslnMigrateError,
  );
});

test("scanSite reads only, and lists embeds by kind", () => {
  const site = makeSite(tmp("elmsln-mig-scan-"), [
    [
      '<iframe src="https://media.aanda.psu.edu/entity_iframe/node/2311"></iframe>',
      '<iframe src="https://interact.aanda.psu.edu/entity_iframe/node/45"></iframe>',
      '<iframe src="https://maps.google.com/maps?q=https://media.aanda.psu.edu/f/a.kmz&amp;output=embed"></iframe>',
    ].join(""),
  ]);
  const scan = scanSite(site, { hosts: ["*.aanda.psu.edu"] });
  // the map viewer is on another host; as in the script, only the two ELMS
  // embeds are listed, and the .kmz inside its query is not a file to bring in
  assert.equal(scan.embeds.length, 2);
  assert.equal(scan.media.size, 0);
});

test("identical files are uploaded once and reused", async () => {
  const root = tmp("elmsln-mig-dupe-");
  const O = "https://media.aanda.psu.edu/f";
  const site = makeSite(path.join(root, "c"), [
    `<img src="${O}/a.png"><img src="${O}/copy-of-a.png">`,
  ]);
  const staging = path.join(root, "staging");
  for (const n of ["a.png", "copy-of-a.png"]) {
    fs.mkdirSync(path.join(staging, "media.aanda.psu.edu", "f"), {
      recursive: true,
    });
    fs.writeFileSync(path.join(staging, "media.aanda.psu.edu", "f", n), PNG);
  }
  let ops = null;
  const r = await runElmslnMigrate(
    {
      options: {
        hosts: "*.aanda.psu.edu",
        site,
        staging,
        noDownload: true,
        apply: true,
      },
    },
    root,
    { opsFor: (s) => (ops = fakeOps(s)) },
  );
  assert.equal(r.data.counts.fixed, 2);
  assert.equal(ops.calls.filter((c) => c[0] === "upload").length, 1);
  assert.match(r.markdown, /the same file was already in the site/);
});

test("the H5P embed address is found without regex backtracking", () => {
  const {
    h5pEmbedAddress,
  } = require("../../src/lib/programs/elmsln-migrate.js");
  assert.equal(
    h5pEmbedAddress('<iframe src="/h5p/embed/77?x=1"></iframe>'),
    "/h5p/embed/77?x=1",
  );
  assert.equal(h5pEmbedAddress("<p>h5p/embed/ mentioned in text</p>"), null);
  const big = '"' + "a".repeat(200000) + "h5p/embed/";
  const start = Date.now();
  assert.equal(h5pEmbedAddress(big), null);
  assert.ok(Date.now() - start < 1000);
});

test("reading-box headings are plain text, whatever markup they held", () => {
  const r = convertReadings(
    '<div class="textbook_box textbook_box_required"><h3>Req<scr<b>ipt>uired</h3><ol><li>A</li></ol></div>',
  );
  assert.equal(r.results[0].heading.includes("<"), false);
});

// ---- round 2: video-player embeds, direct H5P embeds, unrelated sites,
// ---- raised upload limit

const http = require("node:http");
const {
  haxcmsConfigDir,
  inspectEmbed,
  parseVideoPlayer,
  withUploadLimit,
} = require("../../src/lib/programs/elmsln-migrate.js");

// an old media host: an H5P embed page, an ELMS video embed and its files
function oldMediaHost() {
  const pages = {
    "/h5p/embed/12":
      '<html><script>H5PIntegration={"contents":{"cid-12":{"library":"H5P.MultiChoice 1.16","exportUrl":"\\/sites\\/default\\/files\\/h5p\\/exports\\/q-12.h5p"}}}</script></html>',
    "/entity_iframe/node/9":
      '<html><body><video-player id="node-9" class="entity_iframe" accent-color="red" source="/files/lecture.mp4" track="/files/lecture.vtt" thumbnail-src="/files/poster.png" crossorigin="anonymous"></video-player></body></html>',
    "/entity_iframe/node/10":
      '<html><body><video-player source="https://www.youtube.com/watch?v=abc" tracks=\'[{"kind":"subtitles","src":"/files/talk.vtt"}]\'></video-player></body></html>',
  };
  const files = {
    "/sites/default/files/h5p/exports/q-12.h5p":
      Buffer.from("PK\u0003\u0004h5p"),
    "/files/lecture.mp4": Buffer.from("....ftypisom-video"),
    "/files/lecture.vtt": Buffer.from("WEBVTT\n\n"),
    "/files/talk.vtt": Buffer.from("WEBVTT\n\n00:00.000 --> 00:01.000\nHi\n"),
    "/files/poster.png": PNG,
  };
  const server = http.createServer((req, res) => {
    const p = req.url.split("?")[0];
    if (pages[p]) {
      res.writeHead(200, { "content-type": "text/html" });
      return res.end(pages[p]);
    }
    if (files[p]) {
      res.writeHead(200, { "content-type": "application/octet-stream" });
      return res.end(files[p]);
    }
    res.writeHead(404);
    res.end();
  });
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () =>
      resolve({ server, base: `http://127.0.0.1:${server.address().port}` }),
    ),
  );
}

test("parseVideoPlayer reads an ELMS media embed's player", () => {
  assert.deepEqual(
    parseVideoPlayer(
      '<video-player source="/a.mp4" track="/a.vtt" thumbnail-src="/a.png"></video-player>',
    ),
    { source: "/a.mp4", track: "/a.vtt", thumbnailSrc: "/a.png" },
  );
  assert.equal(
    parseVideoPlayer(
      '<video-player source="/b.mp3" tracks=\'[{"src":"/b.vtt"}]\'>',
    ).track,
    "/b.vtt",
  );
  assert.equal(parseVideoPlayer("<p>nothing</p>"), null);
  assert.equal(parseVideoPlayer("<video-player>"), null);
});

test("inspectEmbed: direct H5P embeds and video-player embeds", async () => {
  const { server, base } = await oldMediaHost();
  try {
    const opts = { hosts: ["127.0.0.1"], timeoutMs: 5000 };
    const h = await inspectEmbed(`${base}/h5p/embed/12`, opts);
    assert.equal(h.url, `${base}/sites/default/files/h5p/exports/q-12.h5p`);
    const v = await inspectEmbed(`${base}/entity_iframe/node/9`, opts);
    assert.equal(v.video.source, "/files/lecture.mp4");
    // never follows an address off the old hosts
    const off = await inspectEmbed(`${base}/h5p/embed/12`, {
      ...opts,
      hosts: ["x.edu"],
    });
    assert.ok(off.reason && !off.url);
  } finally {
    server.close();
  }
});

test("apply: a direct H5P embed and two ELMS video embeds become players", async () => {
  const { server, base } = await oldMediaHost();
  try {
    const root = tmp("elmsln-mig-embeds-");
    const site = makeSite(path.join(root, "phys010"), [
      [
        `<iframe src="${base}/h5p/embed/12" width="600"></iframe>`,
        `<iframe src="${base}/entity_iframe/node/9"></iframe>`,
        `<iframe src="${base}/entity_iframe/node/10"></iframe>`,
      ].join("\n"),
    ]);
    let ops = null;
    const r = await runElmslnMigrate(
      { options: { hosts: "127.0.0.1", site, apply: true } },
      root,
      { opsFor: (s) => (ops = fakeOps(s)) },
    );
    assert.equal(r.data.counts.failed, 0);
    const html = fs.readFileSync(
      path.join(site, "pages/item-0/index.html"),
      "utf8",
    );
    assert.match(
      html,
      /<h5p-element source="files\/h5p\/q-12\.h5p"><\/h5p-element>/,
    );
    assert.match(
      html,
      /<video-player source="files\/video\/lecture\.mp4" track="files\/captions\/lecture\.vtt" thumbnail-src="files\/images\/poster\.png"><\/video-player>/,
    );
    // a YouTube source stays as it is; its captions come into the site
    assert.match(
      html,
      /<video-player source="https:\/\/www\.youtube\.com\/watch\?v=abc" track="files\/captions\/talk\.vtt"><\/video-player>/,
    );
    assert.equal(html.includes("<iframe"), false);
    assert.equal(ops.calls.filter((c) => c[0] === "upload").length, 5);
  } finally {
    server.close();
  }
});

test("sites with no sign of ELMS:LN are left alone, even with --root-host", async () => {
  const root = tmp("elmsln-mig-unrelated-");
  const student = makeSite(path.join(root, "my-interest-in-cycling"), [
    '<img src="/images/a.png" alt="a"><a href="/url?sa=t&amp;url=x">r</a><img src="files/gone.png" alt="g">',
  ]);
  const opts = {
    hosts: ["*.aanda.psu.edu"],
    rootHost: "https://courses.aanda.psu.edu",
  };
  const scan = scanSite(student, opts);
  assert.equal(scan.rootRel.size + scan.missing.size + scan.media.size, 0);
  assert.equal(scan.hidden, 3);
  const all = scanSite(student, { ...opts, includeUnrelated: true });
  assert.equal(all.rootRel.size, 2);
  // an imported course keeps them
  const course = makeSite(path.join(root, "arth112"), [
    {
      html: '<a href="/courses/elimedia/x.pdf">x</a>',
      elmsln: { id: "node/1" },
    },
  ]);
  assert.equal(scanSite(course, opts).rootRel.size, 1);
  const r = await runElmslnMigrate(
    {
      options: {
        hosts: "*.aanda.psu.edu",
        all: true,
        sitesIn: root,
        rootHost: opts.rootHost,
      },
    },
    root,
    { opsFor: (s) => fakeOps(s) },
  );
  assert.equal(r.data.sitesHidden, 1);
  assert.match(
    r.lines.join("\n"),
    /1 site\(s\) with no sign of ELMS:LN were left alone/,
  );
});

test("--max-upload-mb raises the site's limit for its run and puts it back", async () => {
  const root = tmp("elmsln-mig-limit-");
  const home = path.join(root, "home");
  fs.mkdirSync(path.join(root, "users", "_config", "settings"), {
    recursive: true,
  });
  fs.writeFileSync(path.join(root, "users", "_config", ".isHAXcmsConfig"), "");
  const settings = path.join(
    root,
    "users",
    "_config",
    "settings",
    "media.json",
  );
  const original = '{\n  "jpegQuality": 80,\n  "maxUploadSizeMb": 256\n}\n';
  fs.writeFileSync(settings, original);
  const site = makeSite(path.join(root, "users", "_sites", "c"), ["<p>x</p>"]);
  assert.equal(
    haxcmsConfigDir(site, home),
    path.join(root, "users", "_config"),
  );
  let during = null;
  const r = await withUploadLimit(
    site,
    2048,
    async () => {
      during = JSON.parse(fs.readFileSync(settings, "utf8"));
      return "done";
    },
    home,
  );
  assert.equal(r.result, "done");
  assert.equal(during.maxUploadSizeMb, 2048);
  assert.equal(during.jpegQuality, 80);
  assert.equal(fs.readFileSync(settings, "utf8"), original);
  // restored when the run throws, and removed when it wasn't there
  await assert.rejects(
    withUploadLimit(
      site,
      512,
      async () => {
        throw new Error("boom");
      },
      home,
    ),
  );
  assert.equal(fs.readFileSync(settings, "utf8"), original);
  const bare = makeSite(path.join(root, "elsewhere", "s"), ["<p>x</p>"]);
  const homeFile = path.join(home, ".haxcmsconfig", "settings", "media.json");
  await withUploadLimit(
    bare,
    100,
    async () => {
      assert.equal(
        JSON.parse(fs.readFileSync(homeFile, "utf8")).maxUploadSizeMb,
        100,
      );
    },
    home,
  );
  assert.equal(fs.existsSync(homeFile), false);
  // bad values are refused before anything runs
  await assert.rejects(
    runElmslnMigrate(
      { options: { hosts: "a.edu", site, maxUploadMb: "99999" } },
      root,
    ),
    ElmslnMigrateError,
  );
});

// ---- round 3: course-name matching, root-relative iframes, unwritable sites

const {
  courseKey,
  unwritable,
} = require("../../src/lib/programs/elmsln-migrate.js");

test("node/N links name the course loosely: art030 is the art0030 site", () => {
  assert.equal(courseKey("art030"), courseKey("art0030"));
  assert.equal(courseKey("ART030"), "art30");
  assert.notEqual(courseKey("art030"), courseKey("art300"));
  const root = tmp("elmsln-mig-course-");
  const site = makeSite(path.join(root, "art0030"), [
    { html: "", slug: "critique", elmsln: { id: "node/124" } },
  ]);
  const index = buildPageIndex([site]);
  assert.equal(
    resolveNode({ course: "art030", nid: "124", rest: "" }, site, index).link,
    "critique",
  );
  // another course stays another course
  assert.equal(
    resolveNode({ course: "art031", nid: "124", rest: "" }, site, index).why,
    "other-course",
  );
});

test("a root-relative iframe is an ELMS embed only when it says so", () => {
  const site = makeSite(tmp("elmsln-mig-ifr-"), [
    [
      '<iframe src="/afg6036/sites/andrew-grabowy/files/Resume.pdf"></iframe>',
      '<iframe src="/media/entity_iframe/node/12"></iframe>',
    ].join(""),
  ]);
  const scan = scanSite(site, {
    hosts: ["*.aanda.psu.edu"],
    rootHost: "https://media.aanda.psu.edu",
    includeUnrelated: true,
  });
  assert.deepEqual(
    scan.embeds.map((e) => e.src),
    ["/media/entity_iframe/node/12"],
  );
  assert.ok(scan.rootRel.has("/afg6036/sites/andrew-grabowy/files/Resume.pdf"));
});

test("--apply on a site this user can't write: one clear failure, no downloads", async (t) => {
  if (process.getuid && process.getuid() === 0) {
    t.skip("root can write anywhere");
    return;
  }
  const root = tmp("elmsln-mig-ro-");
  const site = makeSite(path.join(root, "c"), [
    '<img src="https://media.aanda.psu.edu/f/a.png">',
  ]);
  fs.chmodSync(path.join(site, "pages"), 0o555);
  try {
    assert.deepEqual(unwritable(site), ["pages/"]);
    let ops = null;
    const r = await runElmslnMigrate(
      {
        options: {
          hosts: "*.aanda.psu.edu",
          site,
          apply: true,
          noDownload: true,
        },
      },
      root,
      { opsFor: (s) => (ops = fakeOps(s)) },
    );
    assert.equal(r.data.counts.failed, 1);
    assert.equal(r.data.sites[0].actions[0].category, "site");
    assert.match(r.markdown, /can't write to pages\//);
    assert.deepEqual(ops.calls, []);
  } finally {
    fs.chmodSync(path.join(site, "pages"), 0o755);
  }
});

test("--local-root maps host[/path] to a mounted folder, never outside it", () => {
  const root = tmp("elmsln-mig-local-");
  const mount = path.join(root, "mount");
  fs.mkdirSync(path.join(mount, "aa", "sub"), { recursive: true });
  fs.writeFileSync(path.join(mount, "aa", "sub", "a b.png"), PNG);
  fs.writeFileSync(path.join(root, "secret.txt"), "no");
  fs.symlinkSync(
    path.join(root, "secret.txt"),
    path.join(mount, "aa", "out.txt"),
  );
  const roots = parseLocalRoots(
    `media.aanda.psu.edu/sites/media/files=${mount},courses.aanda.psu.edu=${mount}`,
    root,
  );
  assert.equal(roots[0].prefix, "/sites/media/files");
  const real = fs.realpathSync(path.join(mount, "aa", "sub", "a b.png"));
  assert.equal(
    localRootPath(
      roots,
      "https://media.aanda.psu.edu/sites/media/files/aa/sub/a%20b.png?itok=x",
    ),
    real,
  );
  // host only: the whole path is under the folder
  assert.equal(
    localRootPath(roots, "https://courses.aanda.psu.edu/aa/sub/a%20b.png"),
    real,
  );
  // the prefix must match on a path boundary
  assert.equal(
    localRootPath(
      roots,
      "https://media.aanda.psu.edu/sites/media/filesX/aa/sub/a%20b.png",
    ),
    null,
  );
  assert.equal(
    localRootPath(roots, "https://other.psu.edu/aa/sub/a%20b.png"),
    null,
  );
  // no way out: dot segments, encoded slashes, links that leave the folder
  assert.equal(
    localRootPath(roots, "https://courses.aanda.psu.edu/aa/../../secret.txt"),
    null,
  );
  assert.equal(
    localRootPath(
      roots,
      "https://courses.aanda.psu.edu/aa%2F..%2F..%2Fsecret.txt",
    ),
    null,
  );
  assert.equal(
    localRootPath(roots, "https://courses.aanda.psu.edu/aa/out.txt"),
    null,
  );
  // a folder is not a file
  assert.equal(
    localRootPath(roots, "https://courses.aanda.psu.edu/aa/sub"),
    null,
  );
  assert.throws(() => parseLocalRoots("no-equals", root), ElmslnMigrateError);
  assert.throws(
    () => parseLocalRoots(`a.edu=${path.join(root, "nope")}`, root),
    ElmslnMigrateError,
  );
  assert.throws(() => parseOnly("images,pictures"), ElmslnMigrateError);
  assert.deepEqual(
    [...parseOnly("Images, documents")],
    ["images", "documents"],
  );
  assert.equal(parseOnly(undefined), null);
});

test("staged run: --only images from --local-root, a review page, then the rest", async () => {
  const root = tmp("elmsln-mig-only-");
  const O = "https://media.aanda.psu.edu/sites/media/aa/files";
  const site = makeSite(path.join(root, "arch100"), [
    {
      html: [
        `<p><img src="${O}/fig1.png" alt="Figure"></p>`,
        `<p><img src="${O}/gone.png" alt="Gone"></p>`,
        `<p><a href="${O}/syllabus.pdf">syllabus</a> <a href="node/14">next</a></p>`,
        '<div class="textbook_box textbook_box_required"><h3>Required</h3><ol><li>A</li></ol></div>',
      ].join("\n"),
      slug: "welcome",
      elmsln: { location: "https://courses.aanda.psu.edu/arch100/welcome" },
    },
    { html: "<p>two</p>", slug: "lesson-2", elmsln: { id: "node/14" } },
  ]);
  const mount = path.join(root, "mount");
  fs.mkdirSync(path.join(mount, "aa", "files"), { recursive: true });
  fs.writeFileSync(path.join(mount, "aa", "files", "fig1.png"), PNG);
  fs.writeFileSync(
    path.join(mount, "aa", "files", "syllabus.pdf"),
    "%PDF-1.4\n%%EOF\n",
  );
  const options = {
    hosts: "*.aanda.psu.edu",
    site,
    localRoot: `media.aanda.psu.edu/sites/media=${mount}`,
    noDownload: true,
    sitesBase: "https://sites.example.edu/user/sites",
  };
  const page = path.join(site, "pages/item-0/index.html");
  let ops = null;
  const deps = { opsFor: (s) => (ops = fakeOps(s)) };

  const dry = await runElmslnMigrate(
    { options: { ...options, only: "images" } },
    root,
    deps,
  );
  assert.match(dry.markdown, /found in the --local-root folder/);
  assert.doesNotMatch(dry.markdown, /syllabus\.pdf/);

  const images = await runElmslnMigrate(
    { options: { ...options, only: "images", apply: true } },
    root,
    deps,
  );
  let html = fs.readFileSync(page, "utf8");
  assert.match(html, /src="files\/images\/fig1\.png"/);
  // nothing outside --only changed
  assert.match(html, /syllabus\.pdf"/);
  assert.match(html, /href="node\/14"/);
  assert.match(html, /textbook_box/);
  assert.equal(images.data.sources.local, 1);
  assert.ok(images.data.leftForLater >= 3);
  assert.match(images.lines.join("\n"), /1 from --local-root/);
  // the miss is named for a person
  assert.equal(images.data.counts.person, 1);
  assert.match(images.markdown, /not found under --local-root/);
  // the review page: old and new page, old and new file, the miss
  const review = images.html;
  assert.match(
    review,
    /href="https:\/\/courses\.aanda\.psu\.edu\/arch100\/welcome"/,
  );
  assert.match(
    review,
    /href="https:\/\/sites\.example\.edu\/user\/sites\/arch100\/welcome"/,
  );
  assert.match(
    review,
    /href="https:\/\/sites\.example\.edu\/user\/sites\/arch100\/files\/images\/fig1\.png"/,
  );
  assert.match(review, /gone\.png/);
  assert.doesNotMatch(review, /<script/i);

  const rest = await runElmslnMigrate(
    { options: { ...options, apply: true } },
    root,
    deps,
  );
  html = fs.readFileSync(page, "utf8");
  assert.match(html, /href="files\/documents\/syllabus\.pdf"/);
  assert.match(html, /href="lesson-2"/);
  assert.equal(rest.data.only, null);
  assert.equal(ops.calls.filter((c) => c[0] === "upload").length, 1);
});

test("the review page escapes what pages hold", async () => {
  const root = tmp("elmsln-mig-esc-");
  const site = makeSite(path.join(root, "c"), [
    {
      html: '<img src="https://media.aanda.psu.edu/f/x.png?a=%22%3E%3Cscript%3E">',
      slug: 'p"><script>alert(1)</script>',
      elmsln: { location: "javascript:alert(1)" },
    },
  ]);
  const r = await runElmslnMigrate(
    {
      options: {
        hosts: "*.aanda.psu.edu",
        site,
        noDownload: true,
        apply: true,
      },
    },
    root,
    { opsFor: (s) => fakeOps(s) },
  );
  assert.doesNotMatch(r.html, /<script>/);
  assert.doesNotMatch(r.html, /href="javascript:/);
});

// Security (elmsln-hosts-only): a download only ever talks to the hosts named
// with --hosts, redirects included.
function fakeResponse(status, headers = {}) {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: (name) => headers[name.toLowerCase()] ?? null },
    body: { cancel: async () => {} },
  };
}

test("fetchOnHosts follows a redirect that stays on the named hosts", async () => {
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push([url, init.redirect]);
    return !url.includes("/moved/")
      ? fakeResponse(302, { location: "/moved/a.png" })
      : fakeResponse(200);
  };
  const got = await fetchOnHosts(
    "https://old.example.edu/a.png",
    { hosts: ["old.example.edu"], timeoutMs: 1000 },
    fetchImpl,
  );
  assert.equal(got.url, "https://old.example.edu/moved/a.png");
  assert.equal(got.res.status, 200);
  assert.deepEqual(seen, [
    ["https://old.example.edu/a.png", "manual"],
    ["https://old.example.edu/moved/a.png", "manual"],
  ]);
});

test("fetchOnHosts refuses a redirect that leaves the named hosts", async () => {
  const seen = [];
  const fetchImpl = async (url) => {
    seen.push(url);
    return fakeResponse(302, {
      location: "http://169.254.169.254/latest/meta-data/",
    });
  };
  await assert.rejects(
    fetchOnHosts(
      "https://old.example.edu/a.png",
      { hosts: ["old.example.edu"], timeoutMs: 1000 },
      fetchImpl,
    ),
    /169\.254\.169\.254/,
  );
  assert.deepEqual(seen, ["https://old.example.edu/a.png"]);
});

test("fetchOnHosts refuses a first address off the named hosts, an odd scheme and a redirect loop", async () => {
  let calls = 0;
  const loop = async () => {
    calls++;
    return fakeResponse(301, { location: "/again" });
  };
  const options = { hosts: ["old.example.edu"], timeoutMs: 1000 };
  await assert.rejects(
    fetchOnHosts("https://other.example.org/a", options, loop),
  );
  await assert.rejects(fetchOnHosts("ftp://old.example.edu/a", options, loop));
  assert.equal(calls, 0);
  await assert.rejects(
    fetchOnHosts("https://old.example.edu/a", options, loop),
  );
  assert.equal(calls, 6);
});

// --key: the key.csv the ELMS:LN media collection (migrationmedia.py) writes,
// beside a files/<host>/<path> folder of everything already copied over
function makeKey(root, rows, files) {
  const dir = path.join(root, "media");
  for (const [rel, data] of Object.entries(files)) {
    const f = path.join(dir, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, data);
  }
  const q = (v) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const lines = [
    "old_url,asset_key,kind,local_paths,external,elements,ready",
    ...rows.map((r) =>
      [
        r.old,
        r.key || "k",
        r.kind || "file",
        r.paths,
        "",
        r.elements || "",
        r.ready || "yes",
      ]
        .map(q)
        .join(","),
    ),
  ];
  fs.writeFileSync(path.join(dir, "key.csv"), lines.join("\n") + "\n");
  return path.join(dir, "key.csv");
}

test("parseCsv reads quoted fields, doubled quotes and CRLF", () => {
  assert.deepEqual(parseCsv('a,b\r\n"x, y","say ""hi"""\n'), [
    ["a", "b"],
    ["x, y", 'say "hi"'],
  ]);
});

test("--key: rescued, renamed and fallback files, and embeds, with no network", async () => {
  const root = tmp("elmsln-mig-key-");
  const M = "https://media.aanda.psu.edu";
  const C = "https://courses.aanda.psu.edu";
  const site = makeSite(path.join(root, "music011"), [
    {
      html: [
        // a dead host, rescued from the courses host's legacy folder
        '<p><img src="https://elimedia.psu.edu/sites/default/files/imagecache/none/images/q5.png" alt="Quiz 5"></p>',
        // a PageSpeed name standing for the real image
        `<p><img src="${C}/arch170n/sites/courses/aa/arch170n/files/xkatz.jpg.pagespeed.ic.AbC.webp" alt="Katz"></p>`,
        // a caption name that only exists without its _0
        `<p><a href="${M}/sites/media/aa/files/captions/caption-400_0.vtt">captions</a></p>`,
        // media embeds: audio with captions, and H5P
        `<iframe src="${M}/entity_iframe/node/1312" width="100%"></iframe>`,
        `<iframe src="${M}/entity_iframe/node/477"></iframe>`,
        // in the key but not ready: left for the usual path (none, no download)
        `<p><img src="${M}/sites/media/aa/files/gone.png" alt="Gone"></p>`,
      ].join("\n"),
    },
  ]);
  const key = makeKey(
    root,
    [
      {
        old: "https://elimedia.psu.edu/sites/default/files/imagecache/none/images/q5.png",
        kind: "file (rescued)",
        paths: "files/courses.aanda.psu.edu/courses/elimedia/images/q5.png",
      },
      {
        old: `${C}/arch170n/sites/courses/aa/arch170n/files/xkatz.jpg.pagespeed.ic.AbC.webp`,
        paths:
          "files/courses.aanda.psu.edu/arch170n/sites/courses/aa/arch170n/files/katz building.jpg",
      },
      {
        old: `${M}/sites/media/aa/files/captions/caption-400_0.vtt`,
        paths:
          "files/media.aanda.psu.edu/sites/media/aa/files/captions/caption-400_0.vtt",
      },
      {
        old: `${M}/entity_iframe/node/1312`,
        kind: "media node",
        elements: "a11y-media-player,source,track",
        paths:
          "files/media.aanda.psu.edu/sites/media/aa/files/audio/west end.mp3 files/media.aanda.psu.edu/sites/media/aa/files/captions/west.vtt",
      },
      {
        old: `${M}/entity_iframe/node/477`,
        kind: "media node",
        elements: "h5p",
        paths:
          "files/media.aanda.psu.edu/sites/media/aa/files/h5p/exports/quiz-477.h5p",
      },
      {
        old: `${M}/sites/media/aa/files/gone.png`,
        paths: "files/media.aanda.psu.edu/x/gone.png",
        ready: "no",
      },
    ],
    {
      "files/courses.aanda.psu.edu/courses/elimedia/images/q5.png": PNG,
      "files/courses.aanda.psu.edu/arch170n/sites/courses/aa/arch170n/files/katz building.jpg":
        Buffer.from([
          0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0,
        ]),
      "files/media.aanda.psu.edu/sites/media/aa/files/captions/caption-400_0.vtt":
        "WEBVTT\n\n1\n00:00.000 --> 00:01.000\nhi\n",
      "files/media.aanda.psu.edu/sites/media/aa/files/audio/west end.mp3":
        Buffer.from("ID3\u0003\u0000\u0000\u0000\u0000\u0000\u0000audio"),
      "files/media.aanda.psu.edu/sites/media/aa/files/captions/west.vtt":
        "WEBVTT\n\n1\n00:00.000 --> 00:01.000\nwest\n",
      "files/media.aanda.psu.edu/sites/media/aa/files/h5p/exports/quiz-477.h5p":
        Buffer.from("PK\u0003\u0004h5p"),
    },
  );

  const k = readMediaKey(key);
  assert.equal(k.usable, 5);
  assert.ok(
    keyEntry(
      k,
      "http://elimedia.psu.edu/sites/default/files/imagecache/none/images/q5.png",
    ),
  );
  assert.equal(keyEntry(k, `${M}/sites/media/aa/files/gone.png`), null);
  const audio = embedFromKey(k, `${M}/entity_iframe/node/1312`);
  assert.match(audio.video.source, /west%20end\.mp3$/);
  assert.match(audio.video.track, /west\.vtt$/);
  assert.match(
    embedFromKey(k, `${M}/entity_iframe/node/477`).url,
    /quiz-477\.h5p$/,
  );

  const options = {
    hosts: "*.aanda.psu.edu,elimedia.psu.edu",
    site,
    key,
    noDownload: true,
  };
  const page = path.join(site, "pages/item-0/index.html");
  const before = fs.readFileSync(page, "utf8");
  let ops = null;
  const deps = { opsFor: (s) => (ops = fakeOps(s)) };
  // anything reaching the network fails the test
  const realFetch = globalThis.fetch;
  globalThis.fetch = () => {
    throw new Error("network used");
  };
  try {
    const dry = await runElmslnMigrate({ options: { ...options } }, root, deps);
    assert.equal(fs.readFileSync(page, "utf8"), before);
    assert.deepEqual(ops.calls, []);
    assert.match(dry.markdown, /found in the media key/);
    assert.match(dry.markdown, /quiz-477\.h5p/);

    const applied = await runElmslnMigrate(
      { options: { ...options, apply: true } },
      root,
      deps,
    );
    assert.equal(applied.data.counts.failed, 0);
    const after = fs.readFileSync(page, "utf8");
    assert.match(after, /<img src="files\/images\/q5\.png" alt="Quiz 5">/);
    assert.match(
      after,
      /<img src="files\/images\/katz-building\.jpg" alt="Katz">/,
    );
    assert.match(after, /href="files\/[a-z]+\/caption-400_0\.vtt"/);
    assert.match(
      after,
      /<video-player source="files\/[a-z]+\/west-end\.mp3" track="files\/[a-z]+\/west\.vtt"><\/video-player>/,
    );
    assert.match(
      after,
      /<h5p-element source="files\/[a-z0-9]+\/quiz-477\.h5p"><\/h5p-element>/,
    );
    assert.doesNotMatch(after, /entity_iframe/);
    // not ready in the key and no download: still the old address, for a person
    assert.match(after, /gone\.png/);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("--key that is not a media key is refused", async () => {
  const root = tmp("elmsln-mig-badkey-");
  const site = makeSite(path.join(root, "s"), ["<p>x</p>"]);
  const bad = path.join(root, "bad.csv");
  fs.writeFileSync(bad, "a,b\n1,2\n");
  await assert.rejects(
    runElmslnMigrate(
      { options: { hosts: "*.aanda.psu.edu", site, key: bad } },
      root,
      {
        opsFor: (s) => fakeOps(s),
      },
    ),
    ElmslnMigrateError,
  );
});

test("--key: addresses inside an encoded JSON attribute are found and rewritten", async () => {
  const root = tmp("elmsln-mig-json-");
  const M = "https://media.aanda.psu.edu";
  const vtt = `${M}/sites/media/aa/files/captions/summer112l3_2_a.vtt`;
  const vtt2 = `${M}/sites/media/aa/files/captions/summer112l3_2_b.vtt`;
  const site = makeSite(path.join(root, "aa100"), [
    {
      html: [
        // tracks as HAX writes it: JSON with every quote encoded
        `<video-player source="${M}/sites/media/aa/files/video/x.mp4" tracks="[{&quot;src&quot;:&quot;${vtt}&quot;,&quot;srclang&quot;:&quot;en&quot;,&quot;label&quot;:&quot;English&quot;,&quot;kind&quot;:&quot;subtitles&quot;}]"></video-player>`,
        // the same, encoded twice
        `<p data-x="[{&amp;quot;src&amp;quot;:&amp;quot;${vtt2}&amp;quot;}]"></p>`,
      ].join("\n"),
    },
  ]);
  const WEBVTT = "WEBVTT\n\n1\n00:00.000 --> 00:01.000\nhi\n";
  const key = makeKey(
    root,
    [
      {
        old: `${M}/sites/media/aa/files/video/x.mp4`,
        paths: "files/media.aanda.psu.edu/sites/media/aa/files/video/x.mp4",
      },
      {
        old: vtt,
        paths:
          "files/media.aanda.psu.edu/sites/media/aa/files/captions/summer112l3_2_a.vtt",
      },
      {
        old: vtt2,
        paths:
          "files/media.aanda.psu.edu/sites/media/aa/files/captions/summer112l3_2_b.vtt",
      },
    ],
    {
      "files/media.aanda.psu.edu/sites/media/aa/files/video/x.mp4": Buffer.from(
        [0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32],
      ),
      "files/media.aanda.psu.edu/sites/media/aa/files/captions/summer112l3_2_a.vtt":
        WEBVTT,
      "files/media.aanda.psu.edu/sites/media/aa/files/captions/summer112l3_2_b.vtt":
        WEBVTT.replace("hi", "part b"),
    },
  );
  const scan = scanSite(site, { hosts: ["*.aanda.psu.edu"] });
  assert.ok(scan.media.has(vtt));
  assert.ok(scan.media.has(vtt2));
  const options = { hosts: "*.aanda.psu.edu", site, key, noDownload: true };
  const page = path.join(site, "pages/item-0/index.html");
  const deps = { opsFor: (s) => fakeOps(s) };
  const realFetch = globalThis.fetch;
  globalThis.fetch = () => {
    throw new Error("network used");
  };
  try {
    const applied = await runElmslnMigrate(
      { options: { ...options, apply: true } },
      root,
      deps,
    );
    assert.equal(applied.data.counts.failed, 0);
    const after = fs.readFileSync(page, "utf8");
    assert.doesNotMatch(after, /aanda\.psu\.edu/);
    // the JSON around each address is kept, quotes and all
    assert.match(
      after,
      /tracks="\[\{&quot;src&quot;:&quot;files\/[a-z]+\/summer112l3_2_a\.vtt&quot;,&quot;srclang&quot;:&quot;en&quot;,/,
    );
    assert.match(
      after,
      /data-x="\[\{&amp;quot;src&amp;quot;:&amp;quot;files\/[a-z]+\/summer112l3_2_b\.vtt&amp;quot;\}\]"/,
    );
    const again = await runElmslnMigrate(
      { options: { ...options } },
      root,
      deps,
    );
    assert.equal(again.data.counts.fix || 0, 0);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("cleanMatch cuts an address at an encoded quote", () => {
  const { cleanMatch } = require("../../src/lib/programs/elmsln-audit.js");
  const u = "https://media.aanda.psu.edu/a/b.vtt";
  assert.equal(cleanMatch(`${u}&quot;,&quot;srclang`), u);
  assert.equal(cleanMatch(`${u}&amp;quot;}]`), u);
  assert.equal(cleanMatch(`${u}&#39;x`), u);
  assert.equal(cleanMatch(`${u}&#x22;x`), u);
  // a query string keeps its encoded ampersands
  assert.equal(cleanMatch(`${u}?a=1&amp;b=2.`), `${u}?a=1&amp;b=2`);
});
