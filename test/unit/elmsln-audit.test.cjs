"use strict";

// haxtheweb/issues#3533: `hax elmsln-audit`, the temporary read-only report
// of links HAX sites still make to a retiring ELMS:LN deployment
// (src/lib/programs/elmsln-audit.js). Remove with the command.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

require("@babel/register");

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  auditHtml,
  classifyUrl,
  findSites,
  hostMatches,
  isMalformed,
  markdownCell,
  malformedReason,
  parseHosts,
  runElmslnAudit,
  ElmslnAuditError,
} = require("../../src/lib/programs/elmsln-audit.js");

const HOSTS = ["*.aanda.psu.edu", "aanda.psu.edu"];

function tmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

// a minimal HAXcms site folder: site.json + one page per entry
function makeSite(dir, pages, files = []) {
  fs.mkdirSync(path.join(dir, "pages"), { recursive: true });
  const items = pages.map((html, i) => {
    const id = `item-${i}`;
    const location = `pages/${id}/index.html`;
    fs.mkdirSync(path.join(dir, "pages", id), { recursive: true });
    fs.writeFileSync(path.join(dir, location), html);
    return { id, location, slug: `page-${i}`, title: `Page ${i}` };
  });
  for (const f of files) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), "x");
  }
  fs.writeFileSync(
    path.join(dir, "site.json"),
    JSON.stringify({ id: "s", title: path.basename(dir), items }),
  );
  return dir;
}

const kinds = (findings) => findings.map((f) => f.kind).sort();

test("hosts: wildcard subdomains, exact bare domain, parsing", () => {
  assert.equal(hostMatches("media.aanda.psu.edu", HOSTS), true);
  assert.equal(hostMatches("aanda.psu.edu", HOSTS), true);
  assert.equal(hostMatches("aanda.psu.edu.evil.com", HOSTS), false);
  assert.equal(hostMatches("hax.psu.edu", HOSTS), false);
  assert.deepEqual(parseHosts("https://a.edu/x, *.b.edu  c.edu"), [
    "a.edu",
    "*.b.edu",
    "c.edu",
  ]);
  assert.deepEqual(parseHosts(""), []);
});

test("absolute links are classified by what they point at", () => {
  const c = (u, iframe) => classifyUrl(u, HOSTS, iframe);
  assert.equal(c("https://media.aanda.psu.edu/f/lecture.mp4"), "file");
  assert.equal(c("//courses.aanda.psu.edu/arth112/x/Figure%201.PDF"), "file");
  assert.equal(
    c("https://courses.aanda.psu.edu/x/map.kml"),
    "file-unsupported",
  );
  assert.equal(
    c("https://media.aanda.psu.edu/sites/media/aa/files/h5p/exports/q-1.h5p"),
    "h5p",
  );
  assert.equal(
    c("https://media.aanda.psu.edu/entity_iframe/node/12", true),
    "embed",
  );
  assert.equal(c("https://interact.aanda.psu.edu/node/45", true), "embed");
  assert.equal(c("https://courses.aanda.psu.edu/arth112/node/9"), "page-link");
  assert.equal(
    c("https://courses.aanda.psu.edu/arth112/syllabus"),
    "page-link",
  );
  assert.equal(c("https://www.youtube.com/watch?v=x"), null);
  assert.equal(c("not a url"), null);
});

test("malformed links", () => {
  assert.equal(
    isMalformed("/gd110/haxcms/Retrieved https://www.example.com/a"),
    true,
  );
  assert.equal(isMalformed("https:=//courses.aanda.psu.edu/x"), true);
  assert.equal(isMalformed("flav=1&width=600"), true);
  assert.equal(isMalformed("https://courses.aanda.psu.edu/a/b.pdf"), false);
  assert.equal(isMalformed("files/images/a.jpg"), false);
});

test("a page's references: every kind, each reported once", () => {
  const dir = makeSite(
    tmp("elmsln-audit-site-"),
    [""],
    ["files/images/here.jpg"],
  );
  const html = [
    '<p><img src="https://media.aanda.psu.edu/f/a.jpg" alt="https://media.aanda.psu.edu/f/a.jpg"></p>',
    '<p><a href="https://media.aanda.psu.edu/f/a.jpg">again, same link</a></p>',
    '<iframe src="https://media.aanda.psu.edu/entity_iframe/node/12"></iframe>',
    '<video-player source="https://media.aanda.psu.edu/f/v.mp4"></video-player>',
    '<a href="node/14">next</a> <a href="/arth112/node/3/hax">old</a>',
    '<a href="/courses/elimedia/x.pdf">root</a>',
    '<a href="/gd110/haxcms/Retrieved https://www.example.com/a">bad</a>',
    '<img src="files/images/gone.jpg"> <img src="files/images/here.jpg">',
    '<div class="textbook_box textbook_box_required"><h3>Required</h3></div>',
    "<p>See https://courses.aanda.psu.edu/arth112/files/reading.pdf.</p>",
    '<a href="https://www.youtube.com/watch?v=1">fine</a>',
    '<a href="https://hax.psu.edu/x?u=https://other.example.com">not ours</a>',
  ].join("\n");
  const findings = auditHtml(html, HOSTS, dir);
  assert.deepEqual(kinds(findings), [
    "embed",
    "file",
    "file",
    "file",
    "malformed",
    "missing-file",
    "page-link",
    "page-link",
    "reading-box",
    "root-relative",
  ]);
  // the alt text is never read as a link; the text address is
  assert.ok(
    findings.some((f) => f.tag === null && /reading\.pdf$/.test(f.value)),
  );
  assert.ok(!findings.some((f) => f.attr === "alt"));
});

test("files/ links that escape the site are not checked", () => {
  const dir = makeSite(tmp("elmsln-audit-esc-"), [""]);
  assert.deepEqual(
    auditHtml('<a href="files/../../../etc/passwd">x</a>', HOSTS, dir),
    [],
  );
});

test("findSites skips node_modules and dot folders and stops at a site", () => {
  const root = tmp("elmsln-audit-root-");
  makeSite(path.join(root, "bto108", "sites", "ist256"), ["<p>hi</p>"]);
  makeSite(path.join(root, "abc1", "sites", "gd110"), ["<p>hi</p>"]);
  makeSite(path.join(root, "node_modules", "x"), ["<p>hi</p>"]);
  makeSite(path.join(root, ".trash", "y"), ["<p>hi</p>"]);
  const found = findSites(root).map((d) => path.relative(root, d));
  assert.deepEqual(found, [
    path.join("abc1", "sites", "gd110"),
    path.join("bto108", "sites", "ist256"),
  ]);
});

test("runElmslnAudit: --all report, totals, and it changes nothing", () => {
  const root = tmp("elmsln-audit-run-");
  const dirty = makeSite(path.join(root, "a"), [
    '<img src="https://media.aanda.psu.edu/f/a.jpg">',
    "<p>clean</p>",
  ]);
  makeSite(path.join(root, "b"), ["<p>clean</p>"]);
  const before = fs.readFileSync(
    path.join(dirty, "pages/item-0/index.html"),
    "utf8",
  );
  const result = runElmslnAudit(
    { options: { hosts: HOSTS.join(","), all: true, sitesIn: root } },
    root,
  );
  assert.equal(result.ok, true);
  assert.equal(result.data.sitesScanned, 2);
  assert.equal(result.data.sitesAffected, 1);
  assert.equal(result.data.byKind.file, 1);
  assert.equal(result.data.sites[0].pages.length, 1);
  assert.equal(result.data.sites[0].pages[0].slug, "page-0");
  assert.match(result.markdown, /\| page-0 \| file \| src \|/);
  assert.equal(
    fs.readFileSync(path.join(dirty, "pages/item-0/index.html"), "utf8"),
    before,
  );
});

test("runElmslnAudit: hosts are required; a non-site folder is refused", () => {
  const root = tmp("elmsln-audit-err-");
  assert.throws(() => runElmslnAudit({ options: {} }, root), ElmslnAuditError);
  assert.throws(
    () => runElmslnAudit({ options: { hosts: "a.edu" } }, root),
    ElmslnAuditError,
  );
  const clean = makeSite(path.join(root, "c"), ["<p>hi</p>"]);
  const result = runElmslnAudit(
    { options: { hosts: "a.edu", site: clean } },
    root,
  );
  assert.equal(result.data.sitesAffected, 0);
  assert.match(result.lines.join("\n"), /All clear/);
});

test("entities are decoded once; table cells are escaped", () => {
  const f = auditHtml(
    '<a href="https://media.aanda.psu.edu/f/a.pdf?x=1&amp;amp;quot;y">x</a>',
    HOSTS,
  );
  assert.equal(
    f[0].value,
    "https://media.aanda.psu.edu/f/a.pdf?x=1&amp;quot;y",
  );
  assert.equal(markdownCell("a\\b|c\nd"), "a\\\\b\\|c d");
});

test("follows the migration script: what is and isn't reported", () => {
  const f = (html) => auditHtml(html, HOSTS).map((x) => `${x.kind} ${x.value}`);
  // other file types on the old host are left alone, as the script does
  assert.deepEqual(
    f('<a href="https://courses.aanda.psu.edu/feed.xml">x</a>'),
    [],
  );
  // a normal query holding an address is not malformed
  assert.deepEqual(
    f('<a href="https://hax.psu.edu/r?u=https://a.example.com">x</a>'),
    [],
  );
  // an ELMS embed is reported on any host
  assert.deepEqual(
    f('<iframe src="https://elms.other.edu/entity_iframe/node/3"></iframe>'),
    ["embed https://elms.other.edu/entity_iframe/node/3"],
  );
  // node/N on another host is not a link into the old courses
  assert.deepEqual(f('<a href="https://www.example.com/node/4">x</a>'), []);
  // alt and aria text are not links
  assert.deepEqual(
    f('<img alt="/courses/x.jpg" aria-label="/courses/y.jpg">'),
    [],
  );
  assert.equal(
    malformedReason("/gd110/haxcms/Retrieved https://www.example.com/a"),
    "second-address",
  );
  assert.equal(
    malformedReason("ttps://courses.aanda.psu.edu/x"),
    "broken-scheme",
  );
  assert.equal(malformedReason("#top"), null);
});

test("every page file and site.json are read", () => {
  const dir = makeSite(tmp("elmsln-audit-files-"), ["<p>clean</p>"]);
  fs.mkdirSync(path.join(dir, "pages", "orphan"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "pages", "orphan", "index.html"),
    '<img src="https://media.aanda.psu.edu/f/b.png">',
  );
  const sj = JSON.parse(fs.readFileSync(path.join(dir, "site.json"), "utf8"));
  sj.metadata = { site: { logo: "https://media.aanda.psu.edu/f/logo.png" } };
  fs.writeFileSync(path.join(dir, "site.json"), JSON.stringify(sj));
  const result = runElmslnAudit(
    { options: { hosts: HOSTS.join(","), site: dir } },
    dir,
  );
  const rows = result.data.sites[0].pages.map(
    (p) => `${p.location} ${p.findings[0].kind}`,
  );
  assert.deepEqual(rows, [
    "pages/orphan/index.html file",
    "site.json site-json",
  ]);
});

test("sites with no sign of ELMS:LN don't count, unless --include-unrelated", () => {
  const root = tmp("elmsln-audit-unrelated-");
  makeSite(path.join(root, "my-interest-in-cycling"), [
    '<a href="/url?sa=t&amp;url=https://example.com">r</a><img src="files/gone.png" alt="g">',
  ]);
  makeSite(path.join(root, "arth112"), [
    '<a href="node/14">next</a><a href="/courses/elimedia/x.pdf">x</a>',
  ]);
  const opts = { hosts: HOSTS.join(","), all: true, sitesIn: root };
  const r = runElmslnAudit({ options: opts }, root);
  assert.equal(r.data.sitesAffected, 1);
  assert.equal(r.data.sitesHidden, 1);
  assert.equal(r.data.byKind["root-relative"], 1);
  assert.match(r.lines.join("\n"), /1 site\(s\) had only root-relative/);
  assert.match(r.markdown, /--include-unrelated/);
  const all = runElmslnAudit(
    { options: { ...opts, includeUnrelated: true } },
    root,
  );
  assert.equal(all.data.sitesAffected, 2);
  assert.equal(all.data.sitesHidden, 0);
});

test("a site's own root-relative iframe isn't an ELMS embed", () => {
  const f = auditHtml(
    '<iframe src="/afg6036/sites/andrew-grabowy/files/Resume.pdf"></iframe><iframe src="/x/entity_iframe/node/3"></iframe>',
    HOSTS,
  );
  assert.deepEqual(f.map((x) => x.kind).sort(), ["embed", "root-relative"]);
  const root = tmp("elmsln-audit-resume-");
  makeSite(path.join(root, "andrew-grabowy"), [
    '<iframe src="/afg6036/sites/andrew-grabowy/files/Resume.pdf"></iframe>',
  ]);
  const r = runElmslnAudit(
    { options: { hosts: HOSTS.join(","), all: true, sitesIn: root } },
    root,
  );
  assert.equal(r.data.sitesAffected, 0);
  assert.equal(r.data.sitesHidden, 1);
});
