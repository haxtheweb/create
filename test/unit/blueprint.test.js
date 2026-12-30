// hax blueprint: sites served from memory, so nothing here reaches the network.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  parseHtml,
  selectAll,
  selectOne,
  textOf,
} from "../../dist/lib/blueprint/html.js";
import {
  cluster,
  layoutOf,
  platformOf,
  readPage,
  stableClass,
} from "../../dist/lib/blueprint/fingerprint.js";
import {
  crawl,
  pageAddress,
  readRobots,
  spread,
} from "../../dist/lib/blueprint/crawl.js";
import { runBlueprint, scanSite } from "../../dist/lib/programs/blueprint.js";

const words = (seed, n) =>
  Array.from({ length: n }, (_, i) => `${seed}${i}word`).join(" ");

// a WordPress-like site: posts and pages from two templates, content of a different shape on every page
function wordpress(host, name) {
  const wrap = (type, id, title, body) =>
    `<!doctype html><html><head><title>${title} | ${name}</title><meta name="generator" content="WordPress 6.9"></head>
<body class="${type} postid-${id} wp-theme"><header class="site-header"><nav class="main-nav"><ul class="menu"><li><a href="/">Home</a><li><a href="/about/">About</a><li><a href="/visit/">Visit</a></ul></nav></header>
${body}<footer class="site-footer"><p>Copyright ${name}</p></footer></body></html>`;
  const post = (i) =>
    wrap(
      "single-post",
      i,
      `${name} post ${i}`,
      `<main class="site-main"><article class="post-${i} entry"><h1 class="entry-title">${name} post ${i}</h1><div class="entry-content">${
        i % 2
          ? `<p>${words(`${name}a${i}`, 30)}</p><ul><li>${words(`${name}b${i}`, 5)}</ul>`
          : `<h2>Part</h2><p>${words(`${name}c${i}`, 40)}</p><img src="/i/${i}.jpg">`
      }</div></article></main><aside class="sidebar"><p>Join our list today</p></aside>`,
    );
  const page = (i, title) =>
    wrap(
      "page-template-default",
      i,
      title,
      `<div class="full-width"><section class="page-body"><h1 class="page-title">${title}</h1><div class="copy"><p>${words(`${name}p${i}`, 25)}</p></div></section></div>`,
    );
  const pages = {
    "": page(1, `${name} home`),
    "/about": page(2, "About"),
    "/visit": page(3, "Visit"),
  };
  for (let i = 10; i < 16; i++) pages[`/news/p-${i}`] = post(i);
  const files = {
    "/robots.txt": ["text/plain", "User-agent: *\nDisallow: /news/p-15\n"],
    "/sitemap.xml": [
      "application/xml",
      `<urlset>${Object.keys(pages)
        .map((p) => `<url><loc>https://${host}${p}/</loc></url>`)
        .join("")}</urlset>`,
    ],
  };
  for (const [p, html] of Object.entries(pages)) files[p] = ["text/html", html];
  return { host, files };
}
function serve(...sites) {
  const asked = [];
  const fetcher = async (url) => {
    const u = new URL(url);
    asked.push(url);
    const site = sites.find((s) => s.host === u.host);
    const hit = site && site.files[u.pathname.replace(/\/$/, "")];
    return hit
      ? { ok: true, status: 200, url, type: hit[0], text: hit[1] }
      : { ok: false, status: 404, url, type: "text/html", text: "" };
  };
  return { fetcher, asked, wait: async () => {} };
}

test("html: unclosed and misnested tags still make a usable tree", () => {
  const r = parseHtml(
    '<ul><li>one<li>two <b>bold</ul><p>a<p>b<div class="x y">c</div><br>3 < 4<script>"<div>"</script><table><tr><td>1<td>2<tr><td>3</table>',
  );
  assert.equal(selectAll(r, "li").length, 2);
  assert.equal(selectAll(r, "p").length, 2);
  assert.equal(selectAll(r, "tr").length, 2);
  assert.equal(selectAll(r, "td").length, 3);
  assert.equal(textOf(selectOne(r, "div.y")), "c");
  assert.equal(selectAll(r, "div").length, 1, "a div in a script is no div");
});

test("html: a tag that never closes ends the reading, not the program", () => {
  assert.equal(textOf(parseHtml('<p>ok</p><a href="x')), "ok");
  assert.equal(textOf(parseHtml("<!-- open")), "");
  assert.equal(textOf(parseHtml(null)), "");
});

test("fingerprint: names that change per page or per build do not count", () => {
  assert.equal(stableClass("post-123"), "post-#");
  assert.equal(stableClass("css-1q2w3e"), "");
  assert.equal(stableClass("is-active"), "");
  assert.equal(stableClass("entry-content"), "entry-content");
  const a = layoutOf(parseHtml('<body><div class="post-1"><p>x</p></div>'));
  const b = layoutOf(
    parseHtml('<body><div class="post-2"><h2>y</h2><ul><li>z</ul></div>'),
  );
  assert.equal(a.hash, b.hash, "content and ids do not change a layout");
});

test("fingerprint: page types printed on body keep templates apart", () => {
  const p = (type, i) =>
    readPage(
      `https://a.example/${i}`,
      `<body class="${type}"><main><div></div></main>`,
    );
  const groups = cluster([
    p("page-node-type-article", 1),
    p("page-node-type-person", 2),
    p("page-node-type-article", 3),
  ]);
  assert.deepEqual(
    groups.map((g) => [g.type, g.pages.length]),
    [
      ["article", 2],
      ["person", 1],
    ],
  );
});

test("fingerprint: platforms are told by what they print", () => {
  assert.equal(
    platformOf('<meta name="Generator" content="Drupal 11">').importer,
    "drupal",
  );
  assert.equal(
    platformOf('<img src="https://static.wixstatic.com/a.png">').id,
    "wix",
  );
  assert.equal(platformOf('<html data-wf-page="1">').id, "webflow");
  assert.equal(platformOf("<p>plain</p>").id, "unknown");
});

test("crawl: robots.txt rules, longest match, own group first", () => {
  const r = readRobots(
    "User-agent: *\nDisallow: /private\nAllow: /private/open\nDisallow: /*.php$\nCrawl-delay: 2\nSitemap: https://a.example/s.xml",
  );
  assert.equal(r.allowed("/private/x"), false);
  assert.equal(r.allowed("/private/open/x"), true);
  assert.equal(r.allowed("/a/b.php"), false);
  assert.equal(r.allowed("/a/b.phpx"), true);
  assert.equal(r.delay, 2);
  assert.deepEqual(r.sitemaps, ["https://a.example/s.xml"]);
  const own = readRobots(
    "User-agent: *\nDisallow:\n\nUser-agent: HAXBlueprint\nDisallow: /",
  );
  assert.equal(own.allowed("/x"), false);
});

test("crawl: one address per page, and only pages", () => {
  const from = "https://a.example/b/";
  assert.equal(
    pageAddress("c/index.html?x=1#y", from),
    "https://a.example/b/c",
  );
  assert.equal(pageAddress("/file.pdf", from), "");
  assert.equal(pageAddress("mailto:a@example.org", from), "");
  assert.equal(pageAddress("javascript:alert(1)", from), "");
  assert.equal(pageAddress("/wp-admin/", from), "");
});

test("crawl: sections take turns, so a blog does not crowd out the rest", () => {
  const urls = [
    ...Array.from({ length: 50 }, (_, i) => `https://a.example/blog/${i}`),
    "https://a.example/about",
    "https://a.example/staff/ann",
  ];
  const picked = spread(urls, 5);
  assert.ok(picked.includes("https://a.example/about"));
  assert.ok(picked.includes("https://a.example/staff/ann"));
});

test("crawl: stops when the site asks for fewer requests or will not say what is allowed", async () => {
  const wait = async () => {};
  const busy = async (url) =>
    /robots|sitemap/.test(url)
      ? { ok: false, status: 404, url, type: "", text: "" }
      : /\/a$/.test(url)
        ? { ok: false, status: 429, url, type: "", text: "" }
        : {
            ok: true,
            status: 200,
            url,
            type: "text/html",
            text: '<a href="/a">a</a>',
          };
  await assert.rejects(
    crawl("https://a.example/", { fetcher: busy, wait }),
    /HTTP 429/,
  );
  const down = async (url) => ({
    ok: false,
    status: 503,
    url,
    type: "",
    text: "",
  });
  await assert.rejects(
    crawl("https://a.example/", { fetcher: down, wait }),
    /robots\.txt/,
  );
});

test("scan: templates, body and title are found by comparing pages", async () => {
  const web = serve(wordpress("one.example", "Lake"));
  const { data, blueprints } = await scanSite("one.example", {
    ...web,
    library: [],
  });
  assert.equal(data.platform, "wordpress");
  assert.equal(data.importer, "wordpress");
  assert.equal(data.pages, 8);
  assert.equal(data.skippedByRobots, 1);
  assert.ok(
    !web.asked.some((u) => u.includes("p-15")),
    "a refused page is not asked for",
  );
  assert.equal(data.templates.length, 2);
  const [posts, pages] = data.templates;
  assert.equal(posts.how, "inferred");
  assert.equal(posts.body, "div.entry-content");
  assert.equal(posts.title, "h1.entry-title");
  assert.equal(posts.holds, 1);
  assert.equal(posts.sample[0].title, "Lake post 10");
  assert.equal(pages.how, "inferred");
  assert.equal(pages.body, "div.copy");
  assert.ok(data.menu.includes("nav"));
  assert.equal(data.tokens.briefs, 0);
  assert.equal(blueprints.length, 2);
  assert.ok(
    !JSON.stringify(blueprints).includes("Lake"),
    "a blueprint holds none of the site's words",
  );
});

test("scan: a second site on the same theme is known from the first", async () => {
  const first = await scanSite("https://one.example/", {
    ...serve(wordpress("one.example", "Lake")),
    library: [],
  });
  const { data } = await scanSite("https://two.example/", {
    ...serve(wordpress("two.example", "Hill")),
    library: first.blueprints,
  });
  assert.deepEqual(
    data.templates.map((x) => x.how),
    ["known", "known"],
  );
  assert.equal(data.templates[0].body, "div.entry-content");
});

test("scan: a page nothing can be compared with gets a brief, not a guess", async () => {
  const html = `<title>Only</title><div class="a"><div class="left"><p>${words("l", 20)}</p></div><div class="right"><p>${words("r", 20)}</p></div></div>`;
  const { data, blueprints } = await scanSite("https://solo.example/", {
    ...serve({ host: "solo.example", files: { "": ["text/html", html] } }),
    library: [],
  });
  assert.equal(data.templates[0].how, "unsure");
  assert.match(data.templates[0].brief, /div\.left/);
  assert.ok(data.templates[0].brief.length < html.length);
  assert.deepEqual(blueprints, []);
});

test("command: seed marks a site that is not what the list says and keeps going past one that is down", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hax-blueprint-"));
  fs.writeFileSync(
    path.join(dir, "sites.json"),
    JSON.stringify({
      sites: [
        { url: "https://one.example/", platform: "wordpress" },
        { url: "https://gone.example/", platform: "wix" },
        { url: "https://two.example/", platform: "drupal" },
      ],
    }),
  );
  const web = serve(
    wordpress("one.example", "Lake"),
    wordpress("two.example", "Hill"),
  );
  const r = await runBlueprint(
    {
      arguments: { action: "seed", target: "sites.json" },
      options: { save: "lib.json" },
    },
    dir,
    { ...web, library: [] },
  );
  assert.deepEqual(r.data.totals, {
    sites: 3,
    read: 2,
    templates: 4,
    known: 2,
    unsure: 0,
    blueprints: 2,
  });
  assert.ok(r.data.sites[1].error);
  assert.equal(r.data.sites[2].asExpected, false);
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(dir, "lib.json"), "utf8")).length,
    2,
  );
  fs.rmSync(dir, { recursive: true });
});

test("command: says what is wrong with what it was given", async () => {
  const run = (action, target, options = {}) =>
    runBlueprint({ arguments: { action, target }, options }, os.tmpdir());
  await assert.rejects(run("guess", "x"), /guess/);
  await assert.rejects(run("scan"), /address/);
  await assert.rejects(run("scan", "https://a.example", { max: "0" }), /--max/);
  await assert.rejects(run("seed", "no-such-file.json"), /no-such-file/);
});

test("the shipped seed list has three sites for each platform, each a platform the scan can name", () => {
  const { sites } = JSON.parse(
    fs.readFileSync(
      new URL("../../dist/lib/blueprint/seed-sites.json", import.meta.url),
      "utf8",
    ),
  );
  const per = {};
  for (const s of sites) per[s.platform] = (per[s.platform] || 0) + 1;
  assert.equal(Object.keys(per).length, 14);
  assert.ok(Object.values(per).every((n) => n === 3));
  assert.equal(new Set(sites.map((s) => s.url)).size, sites.length);
});
