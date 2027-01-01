// hax blueprint: sites served from memory, so nothing here reaches the network.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as zlib from "node:zlib";
import {
  find,
  parseHtml,
  selectAll,
  htmlOf,
  selectOne,
  textOf,
} from "../../dist/lib/blueprint/html.js";
import {
  cascade,
  colorOf,
  matches,
  mediaHolds,
  readSelector,
  readStylesheet,
  spanOf,
} from "../../dist/lib/blueprint/css.js";
import {
  closingOf,
  contrast,
  mainMenu,
  readDesign,
} from "../../dist/lib/blueprint/design.js";
import { checkDesign, themeFor } from "../../dist/lib/blueprint/theme.js";
import {
  bringFiles,
  filesIn,
  nameFor,
  withFiles,
  withoutLost,
} from "../../dist/lib/blueprint/files.js";
import {
  convertBody,
  convertSite,
  layoutFor,
  slugOf,
  sumOf,
  tracksOf,
  videoOf,
} from "../../dist/lib/blueprint/convert.js";
import { formOf, pictureOf } from "../../dist/lib/blueprint/review.js";
import {
  families,
  kindOf,
  ownNames,
  partsOf,
  schemeFor,
} from "../../dist/lib/blueprint/parts.js";
import { fallbackOf } from "../../dist/lib/blueprint/scripted.js";
import {
  analyze,
  fitOf,
  platformOf,
  readPage,
  isSpecific,
  pageTitle,
  stableClass,
  takenFrom,
  toBlueprint,
  worthKeeping,
} from "../../dist/lib/blueprint/fingerprint.js";
import {
  crawl,
  pageAddress,
  readRobots,
  spread,
} from "../../dist/lib/blueprint/crawl.js";
import {
  pageCache,
  readable,
  runBlueprint,
  scanSite,
} from "../../dist/lib/programs/blueprint.js";

import {
  duration,
  progress,
} from "../../dist/lib/programs/blueprint-progress.js";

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
  assert.equal(
    selectOne(
      parseHtml('<a href="/x?a=1&copy=2&amp;b=3">&copy; &para;</a>'),
      "a",
    ).attrs.get("href"),
    "/x?a=1&copy=2&b=3",
  );
});

// pages of one made-up site, analyzed the way a scan does
const site = (pages) => {
  const read = pages.map((html, i) => readPage(`https://a.example/${i}`, html));
  return {
    read,
    ...analyze(read, { sameSite: () => "" }),
  };
};
const shell = (main, extra = "") =>
  `<title>T</title><body><header><nav><a href="/">Home</a><a href="/a">About us</a></nav></header>${main}<footer><p>Copyright The Example Organization</p>${extra}</footer></body>`;

test("fingerprint: names that change per page or per build do not count", () => {
  assert.equal(stableClass("post-123"), "post-#");
  assert.equal(stableClass("css-1q2w3e"), "");
  assert.equal(stableClass("is-active"), "");
  assert.equal(stableClass("entry-content"), "entry-content");
});

test("fingerprint: what is inside a page's content does not split its template", () => {
  // a page builder: every page arranges its own sections inside the same theme
  const { templates } = site(
    [0, 1, 2, 3, 4, 5].map((i) =>
      shell(
        `<main class="page"><div class="content">${Array.from(
          { length: i + 1 },
          (_, k) =>
            `<section class="block-${"abc"[k % 3]}"><div class="inner"><div class="col"><p>${words(`s${i}k${k}`, 12)}</p></div></div></section>`,
        ).join("")}</div></main>`,
      ),
    ),
  );
  assert.equal(templates.length, 1);
  assert.equal(templates[0].pages.length, 6);
});

test("fingerprint: a page's own id on its wrapper does not split its template", () => {
  const ids = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot"];
  const { templates } = site(
    ids.map((id) =>
      shell(
        `<div id="pages"><div id="${id}"><div class="${id}-wrap"><main><p>${words(id, 20)}</p></main></div></div></div>`,
      ),
    ),
  );
  assert.equal(templates.length, 1);
});

test("fingerprint: page types printed on body keep templates apart", () => {
  const p = (type, i) =>
    `<title>T</title><body class="${type}"><main><div><p>${words(`t${i}`, 15)}</p></div></main></body>`;
  const { templates } = site([
    p("page-node-type-article", 1),
    p("page-node-type-person", 2),
    p("page-node-type-article", 3),
  ]);
  assert.deepEqual(
    templates.map((g) => [g.type, g.pages.length]),
    [
      ["article", 2],
      ["person", 1],
    ],
  );
});

const platformOfHtml = (html) =>
  platformOf([readPage("https://a.example/", html)]);

test("platform: told by the marks a platform leaves, the strongest winning", () => {
  assert.equal(
    platformOfHtml('<meta name="Generator" content="Drupal 11">').importer,
    "drupal",
  );
  assert.equal(
    platformOfHtml(
      '<img src="https://static.wixstatic.com/a.png"><script src="https://static.parastorage.com/x.js"></script><img src="https://static.wixstatic.com/b.png">',
    ).id,
    "wix",
  );
  assert.equal(platformOfHtml('<html data-wf-page="1">').id, "webflow");
  assert.equal(platformOfHtml("<p>plain</p>").id, "unknown");
  // a store button on a WordPress site does not make it a Shopify site
  assert.equal(
    platformOfHtml(
      '<link rel="stylesheet" href="/wp-content/themes/a/style.css"><script src="/wp-includes/js/a.js"></script><script src="/wp-content/plugins/b.js"></script><script src="https://cdn.shopify.com/buy-button.js"></script>',
    ).id,
    "wordpress",
  );
});

test("platform: a link or a mention in the page's words is not a mark", () => {
  assert.equal(
    platformOfHtml(
      '<p>Thanks to our sponsor <a href="https://www.squarespace.com/">Squarespace</a>. This is Squarespace country. Read our <a href="https://example.org/wp-content/report.pdf">report</a>.</p>',
    ).id,
    "unknown",
  );
  // and one stray image from another host names nothing
  assert.equal(
    platformOfHtml('<img src="https://static.wixstatic.com/a.png">').id,
    "unknown",
  );
});

test("body: navigation is the site's, even when each section has its own", () => {
  // a section menu longer than the page's text, different in every section
  const page = (i) =>
    shell(
      `<div class="wrap"><aside><nav class="section-menu">${words(`menu${i % 3}`, 60)}</nav></aside><div class="copy"><p>${words(`p${i}`, 20)}</p></div></div>`,
    );
  const { templates } = site([0, 1, 2, 3, 4, 5].map(page));
  assert.equal(templates[0].blueprint.body, "div.copy");
  assert.equal(templates[0].fits, 1);
});

test("body: a container that holds the content but mostly the theme is not a body", () => {
  const { read } = site(
    [0, 1, 2, 3].map((i) =>
      shell(
        `<div class="all"><div class="promo"><p>${words("same", 80)}</p></div><div class="copy"><p>${words(`p${i}`, 20)}</p></div></div>`,
      ),
    ),
  );
  const wide = fitOf(read, "div.all");
  assert.equal(wide.fits, 1);
  assert.ok(wide.extra > 0.5, "most of it repeats across the site");
  assert.deepEqual(fitOf(read, "div.copy"), { fits: 1, holds: 1, extra: 0 });
  assert.deepEqual(fitOf(read, "div.nowhere"), { fits: 0, holds: 0, extra: 0 });
  assert.equal(
    fitOf(read, "div:not(.x)").fits,
    0,
    "a selector not understood fits nothing",
  );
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

test("crawl: the pace robots.txt asks for is kept in full, for pages, sitemaps and stylesheets", async () => {
  const run = async (rule, delay) => {
    const site = wordpress("one.example", "Lake");
    site.files["/robots.txt"] = ["text/plain", `User-agent: *\n${rule}\n`];
    for (const [p, file] of Object.entries(site.files))
      if (file[0] === "text/html")
        site.files[p] = [
          file[0],
          file[1].replace(
            "</head>",
            '<link rel="stylesheet" href="/s.css"><link rel="stylesheet" href="https://cdn.example/t.css"></head>',
          ),
        ];
    site.files["/s.css"] = ["text/css", "h1 { color: #123456 }"];
    const other = {
      host: "cdn.example",
      files: { "/t.css": ["text/css", "p { color: #654321 }"] },
    };
    const { fetcher } = serve(site, other);
    let waited = 0;
    const waits = {};
    await scanSite("https://one.example/", {
      fetcher: async (url) => {
        waits[url] = waited;
        waited = 0;
        return fetcher(url);
      },
      wait: async (ms) => {
        waited += ms;
      },
      delay,
      styles: true,
      library: [],
    });
    return waits;
  };
  const slow = await run("Crawl-delay: 30", 500);
  for (const p of ["sitemap.xml", "about", "s.css"])
    assert.equal(slow[`https://one.example/${p}`], 30000, p);
  assert.equal(
    slow["https://cdn.example/t.css"],
    200,
    "another host did not ask for it",
  );
  // the slower of the two wins
  assert.equal(
    (await run("Crawl-delay: 1", 5000))["https://one.example/about"],
    5000,
  );
  // no pace asked for: as before
  const free = await run("Disallow:", 500);
  assert.equal(free["https://one.example/sitemap.xml"], 0);
  assert.equal(free["https://one.example/about"], 500);
  assert.equal(free["https://one.example/s.css"], 200);
  // a timer given more than it can hold would not wait at all
  const huge = await run("Crawl-delay: 99999999", 500);
  assert.equal(huge["https://one.example/about"], 2 ** 31 - 1);
});

test("crawl: an address with a path is a site of its own, and stays under it", async () => {
  const page = (links) =>
    links.map((l) => `<a href="${l}">${l}</a>`).join("") +
    `<p>${words("w", 10)}</p>`;
  const files = {
    "/office": page(["/office/team", "/admissions", "/"]),
    "/office/team": page(["/office", "/office/team/ann"]),
    "/office/team/ann": page([]),
    "/admissions": page([]),
    "": page(["/office"]),
  };
  const fetcher = async (url) => {
    const hit = files[new URL(url).pathname.replace(/\/$/, "")];
    return hit === undefined
      ? { ok: false, status: 404, url, type: "", text: "" }
      : { ok: true, status: 200, url, type: "text/html", text: hit };
  };
  const under = await crawl("https://a.example/office/", {
    fetcher,
    wait: async () => {},
  });
  assert.deepEqual(under.pages.map((p) => new URL(p.url).pathname).sort(), [
    "/office",
    "/office/team",
    "/office/team/ann",
  ]);
  // one page of a site, given as the address, is not a site of its own
  const whole = await crawl("https://a.example/admissions", {
    fetcher: async (url) =>
      new URL(url).pathname === "/admissions"
        ? {
            ok: true,
            status: 200,
            url,
            type: "text/html",
            text: page(["/", "/office"]),
          }
        : fetcher(url),
    wait: async () => {},
  });
  assert.ok(whole.pages.some((p) => new URL(p.url).pathname === "/office"));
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
  assert.equal(data.pagesAnswered, 8);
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
  assert.deepEqual([posts.fits, posts.holds, posts.extra], [1, 1, 0]);
  assert.equal(posts.sample[0].title, "Lake post 10");
  assert.equal(pages.how, "inferred");
  assert.equal(pages.body, "div.copy");
  assert.ok(data.menu.includes("nav"));
  assert.equal(data.tokens.briefs, 0);
  assert.equal(blueprints.length, 2);
  assert.deepEqual(Object.keys(blueprints[0]).sort(), [
    "body",
    "id",
    "menu",
    "platform",
    "title",
    "type",
  ]);
  assert.ok(
    !JSON.stringify(blueprints).includes("Lake"),
    "a blueprint holds none of the site's words",
  );
});

test("scan: a second site built the same way is known from the first", async () => {
  const first = await scanSite("https://one.example/", {
    ...serve(wordpress("one.example", "Lake")),
    library: [],
  });
  const { data, blueprints } = await scanSite("https://two.example/", {
    ...serve(wordpress("two.example", "Hill")),
    library: first.blueprints,
  });
  assert.deepEqual(
    data.templates.map((x) => x.how),
    ["known", "known"],
  );
  assert.equal(data.templates[0].body, "div.entry-content");
  assert.equal(
    data.templates[0].blueprint,
    first.blueprints.find((b) => b.body === "div.entry-content").id,
  );
  assert.deepEqual(
    blueprints,
    [],
    "what was already known is not stored again",
  );
});

test("scan: a stored blueprint is tried on the pages, not believed", async () => {
  // same platform and page type as the site, but its body is somewhere this site keeps other things, or nowhere
  const wrong = [
    {
      id: "wordpress-1",
      platform: "wordpress",
      type: "post",
      body: "aside.sidebar",
      title: "title",
    },
    {
      id: "wordpress-2",
      platform: "wordpress",
      type: "post",
      body: "div.post-body",
      title: "title",
    },
    {
      id: "wordpress-3",
      platform: "wordpress",
      type: "post",
      body: "div[data-x]",
      title: "title",
    },
  ];
  const { data } = await scanSite("https://one.example/", {
    ...serve(wordpress("one.example", "Lake")),
    library: wrong,
  });
  assert.deepEqual(
    data.templates.map((x) => [x.how, x.body]),
    [
      ["inferred", "div.entry-content"],
      ["inferred", "div.copy"],
    ],
  );
});

test("scan: a stored blueprint is only tried on its own platform, and only when its name says something", async () => {
  const stored = (platform, body) => ({
    id: "x-1",
    platform,
    type: "",
    body,
    title: "title",
  });
  const how = async (b) =>
    (
      await scanSite("https://one.example/", {
        ...serve(wordpress("one.example", "Lake")),
        library: [b],
      })
    ).data.templates[0].how;
  assert.equal(await how(stored("wordpress", "div.entry-content")), "known");
  // div#content on a WordPress site and on a hand-made one is the same word, not the same template
  assert.equal(await how(stored("drupal", "div.entry-content")), "inferred");
  for (const s of ["main", "div#content", "main#main-content", "div.row"])
    assert.equal(isSpecific(s), false, s);
  for (const s of ["div.entry-content", "section.gh-content.gh-canvas"])
    assert.equal(isSpecific(s), true, s);
});

test("html: what is in noscript is read, since no script runs here", () => {
  const r = parseHtml(
    '<div><script type="text/template"><p>no</p></script><noscript><p>the post</p></noscript></div>',
  );
  assert.equal(textOf(r), "the post");
});

test("body: with no container for the content alone, what the site repeats is named, to be left out", () => {
  const page = (i) =>
    `<title>T${i}</title><body><div class="page-wrap"><div class="top-links"><a href="/">Home</a> <a href="/a">About our organization</a> <a href="/b">Everything we do for you</a></div><div class="b${i}x"><p>${words(`own${i}`, 6)}</p></div><div class="legal-line">Copyright The Example Organization, all rights reserved</div></div></body>`;
  const { read, templates } = site([0, 1, 2, 3, 4, 5].map(page));
  const [tpl] = templates;
  assert.equal(templates.length, 1);
  assert.notEqual(tpl.how, "unsure");
  assert.deepEqual(tpl.blueprint.drop, ["div.legal-line", "div.top-links"]);
  assert.equal(
    takenFrom(read[0], tpl.blueprint).characters,
    words("own0", 6).length,
  );
});

test("body: a list only one template repeats is the theme's, not its pages' own", () => {
  const latest = [0, 1, 2, 3, 4, 5, 6, 7]
    .map((i) => `<li>${words(`headline${i}`, 5)}</li>`)
    .join("");
  const post = (i) =>
    shell(
      `<div class="post-layout"><aside class="latest-posts"><ul>${latest}</ul></aside><div class="post-text"><p>${words(`post${i}`, 20)}</p></div></div>`,
    );
  const plain = (i) =>
    shell(
      `<main class="doc-page"><section class="doc-text"><p>${words(`doc${i}`, 20)}</p></section></main>`,
    );
  const n = Array.from({ length: 24 }, (_, i) => i);
  const { templates } = site([...n.slice(0, 6).map(post), ...n.map(plain)]);
  const tpl = templates.find((t) => t.pages.length === 6);
  assert.equal(tpl.blueprint.body, "div.post-text");
});

test("scan: a page whose body comes out empty is named, not counted as answered", async () => {
  const web = wordpress("one.example", "Lake");
  const key = "/news/p-12";
  web.files[key] = [
    "text/html",
    web.files[key][1].replace(
      /(<div class="entry-content">).*?(<\/div>)/s,
      "$1$2",
    ),
  ];
  const { data } = await scanSite("https://one.example/", {
    ...serve(web),
    library: [],
  });
  assert.deepEqual(
    [data.pages, data.pagesAnswered, data.pagesBlank],
    [8, 7, 1],
  );
  assert.deepEqual(
    data.templates.flatMap((x) => x.blank || []),
    ["https://one.example/news/p-12"],
  );
  // a picture with no words is still something
  const p = readPage(
    "https://a.example/",
    '<div class="g"><img src="a.jpg"></div><div class="e"></div>',
  );
  assert.equal(takenFrom(p, { body: "div.g" }).blank, false);
  assert.equal(takenFrom(p, { body: "div.e" }).blank, true);
  assert.equal(takenFrom(p, { body: "div.none" }).blank, true);
});

test("crawl: a page that timed out is asked for once more", async () => {
  const { fetcher } = serve(wordpress("one.example", "Lake"));
  let failures = 0;
  const flaky = async (url) => {
    if (url.endsWith("/robots.txt") && failures++ === 0)
      throw new Error("request timed out");
    return fetcher(url);
  };
  const r = await crawl("https://one.example/", {
    fetcher: flaky,
    delay: 0,
    wait: async () => {},
  });
  assert.equal(r.pages.length, 8);
  await assert.rejects(
    crawl("https://one.example/", {
      fetcher: async () => {
        throw new Error("request timed out");
      },
      delay: 0,
      wait: async () => {},
    }),
  );
});

test("scan: a page nothing can be compared with gets a brief, not a guess", async () => {
  const html = `<title>Only</title><div class="a"><div class="left"><p>${words("l", 20)}</p></div><div class="right"><p>${words("r", 20)}</p></div></div>`;
  const { data, blueprints } = await scanSite("https://solo.example/", {
    ...serve({ host: "solo.example", files: { "": ["text/html", html] } }),
    library: [],
  });
  assert.equal(data.templates[0].how, "unsure");
  assert.equal(data.pagesAnswered, 0);
  assert.match(data.templates[0].brief, /div\.left/);
  assert.ok(data.templates[0].brief.length < html.length);
  assert.deepEqual(blueprints, []);
});

test("blueprint: two sites built the same way make the same blueprint, and a bare tag is not one", async () => {
  const one = await scanSite("https://one.example/", {
    ...serve(wordpress("one.example", "Lake")),
    library: [],
  });
  const two = await scanSite("https://two.example/", {
    ...serve(wordpress("two.example", "Hill")),
    library: [],
  });
  assert.deepEqual(one.blueprints, two.blueprints);
  const tpl = { type: "", blueprint: { body: "main", title: "title" } };
  assert.equal(toBlueprint(tpl, "hugo", null).menu, undefined);
  // a site whose body is plain <main> is answered, and has nothing to teach the next site
  const plain = (i) => shell(`<main><p>${words(`m${i}`, 20)}</p></main>`);
  const files = {
    "": [
      "text/html",
      plain(0) + '<a href="/b">b</a><a href="/c">c</a><a href="/d">d</a>',
    ],
  };
  for (const [i, k] of ["b", "c", "d"].entries())
    files[`/${k}`] = ["text/html", plain(i + 1)];
  const { data, blueprints } = await scanSite("https://plain.example/", {
    ...serve({ host: "plain.example", files }),
    library: [],
  });
  assert.equal(data.templates[0].body, "main");
  assert.deepEqual(blueprints, []);
});

test("cache: a site read once is not asked again", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hax-blueprint-cache-"));
  const web = serve(wordpress("one.example", "Lake"));
  const waits = [];
  const wait = async (ms) => waits.push(ms);
  const first = await scanSite("https://one.example/", {
    ...web,
    wait,
    library: [],
    cache: dir,
  });
  const asked = web.asked.length;
  assert.ok(asked > 8 && waits.length > 0);
  assert.deepEqual(fs.readdirSync(dir), ["one.example.json.gz"]);
  waits.length = 0;
  const again = await scanSite("https://one.example/", {
    ...web,
    wait,
    library: [],
    cache: dir,
  });
  assert.equal(web.asked.length, asked, "nothing more was asked of the site");
  assert.deepEqual(waits, [], "and there was nothing to wait for");
  assert.deepEqual(again.data, first.data);
  // a site at a path keeps its own file; a file that is not a cache is said to be one
  assert.equal(
    typeof pageCache(dir, new URL("https://one.example/office/"), web.fetcher)
      .has,
    "function",
  );
  fs.writeFileSync(path.join(dir, "bad.example.json.gz"), "not gzip");
  assert.throws(
    () => pageCache(dir, new URL("https://bad.example/"), web.fetcher),
    /bad\.example/,
  );
  fs.rmSync(dir, { recursive: true });
});

test("command: seed builds its library from its list alone, counts groups, and keeps going past a site that is down", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hax-blueprint-"));
  fs.writeFileSync(
    path.join(dir, "sites.json"),
    JSON.stringify({
      sites: [
        { url: "https://one.example/", platform: "wordpress" },
        { url: "https://gone.example/", platform: "wix" },
        { url: "https://two.example/", platform: "drupal", group: "campus" },
        { url: "https://three.example/", group: "campus" },
      ],
    }),
  );
  // a library left by an earlier run would make every site know itself
  fs.writeFileSync(
    path.join(dir, "lib.json"),
    JSON.stringify([
      {
        id: "old-1",
        platform: "old",
        type: "",
        body: "div.old",
        title: "title",
      },
    ]),
  );
  const web = serve(
    wordpress("one.example", "Lake"),
    wordpress("two.example", "Hill"),
    wordpress("three.example", "Glen"),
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
    sites: 4,
    read: 3,
    pages: 24,
    pagesAnswered: 24,
    pagesBlank: 0,
    templates: 6,
    known: 4,
    unsure: 0,
    blueprints: 2,
  });
  assert.deepEqual(r.data.groups, {
    campus: {
      sites: 2,
      read: 2,
      pages: 16,
      pagesAnswered: 16,
      pagesBlank: 0,
      templates: 4,
      known: 4,
      unsure: 0,
    },
  });
  assert.ok(r.data.sites[1].error);
  assert.equal(r.data.sites[2].asExpected, false);
  assert.equal(
    r.data.sites[3].asExpected,
    undefined,
    "a site listed without a platform has nothing to check",
  );
  assert.deepEqual(r.data.sites[0].bodies[0], {
    pages: 5,
    how: "inferred",
    body: "div.entry-content",
    title: "h1.entry-title",
    fits: 1,
    holds: 1,
    extra: 0,
  });
  const saved = JSON.parse(fs.readFileSync(path.join(dir, "lib.json"), "utf8"));
  assert.deepEqual(saved.map((b) => b.body).sort(), [
    "div.copy",
    "div.entry-content",
  ]);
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

const screen = (isTTY, columns = 200) => {
  const written = [];
  return { isTTY, columns, written, write: (x) => written.push(x) };
};

test("progress: a terminal sees the site, page, pause and time left, on one line", () => {
  assert.deepEqual([5, 75, 3700].map(duration), ["5s", "1m 15s", "1h 1m"]);
  const out = screen(true);
  let clock = 0;
  const p = progress(6, { out, now: () => clock });
  for (const n of [1, 2, 3]) {
    p.begin(`https://${n}.example/`);
    clock += 60000;
    p.end(`ok  ${n}`);
  }
  assert.ok(!out.written.join("").includes("left"), "too early to say");
  p.begin("https://4.example/");
  p.step({ read: 14, of: 40, pause: 10000 });
  const last = out.written.at(-1);
  for (const part of [
    "[4/6]",
    "4.example",
    "page 14 of 40",
    "10s between",
    "3m 0s",
    "about 3m 0s left",
  ])
    assert.ok(last.includes(part), `${part} in ${last}`);
  p.stop();
  // a line longer than the terminal would wrap, and then could not be redrawn
  const narrow = screen(true, 40);
  const q = progress(1, { out: narrow, now: () => 0 });
  q.begin(`https://${"long".repeat(20)}.example/`);
  q.stop();
  assert.ok(narrow.written.every((w) => w.length < 40));
});

test("progress: a log gets one plain line per finished site, and the result stays clean", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hax-blueprint-"));
  fs.writeFileSync(
    path.join(dir, "sites.json"),
    JSON.stringify({
      sites: [
        { url: "https://one.example/", platform: "wordpress" },
        { url: "https://gone.example/", platform: "wix" },
      ],
    }),
  );
  const run = async (out) =>
    runBlueprint(
      { arguments: { action: "seed", target: "sites.json" }, options: {} },
      dir,
      {
        ...serve(wordpress("one.example", "Lake")),
        library: [],
        progress: { out },
      },
    );
  const log = screen(false);
  const { data } = await run(log);
  assert.equal(log.written.length, 2);
  assert.match(log.written[0], /^\[1\/2\] ok {2}https:\/\/one/);
  assert.match(log.written[1], /^\[2\/2\] -- /);
  const tty = screen(true);
  assert.deepEqual((await run(tty)).data, data);
  assert.ok(tty.written.some((w) => w.includes("page 1 of")));
  fs.rmSync(dir, { recursive: true });
});

test("the shipped seed list covers each platform at least twice, and names where each claim comes from", () => {
  const { sites } = JSON.parse(
    fs.readFileSync(
      new URL("../../src/lib/blueprint/seed-sites.json", import.meta.url),
      "utf8",
    ),
  );
  const per = {};
  for (const s of sites.filter((x) => x.platform))
    per[s.platform] = (per[s.platform] || 0) + 1;
  assert.equal(Object.keys(per).length, 23);
  assert.ok(Object.values(per).every((n) => n >= 2));
  assert.equal(new Set(sites.map((s) => s.url)).size, sites.length);
  assert.ok(
    sites.every((s) => s.platform || s.group),
    "every site is there for a platform or a group",
  );
  assert.ok(sites.filter((s) => s.group === "penn-state").length >= 9);
});

test("platform: each of the enterprise and docs systems is told by what it leaves in a page", () => {
  const marks = {
    sharepoint: '<meta name="GENERATOR" content="Microsoft SharePoint">',
    sitecore:
      '<img src="/-/media/a.jpg"><img src="/-/media/b.jpg"><img src="/-/media/c.jpg">',
    aem: '<link rel="stylesheet" href="/etc.clientlibs/a.css"><script src="/etc.clientlibs/a.js"></script><img src="/content/dam/a.jpg">',
    "modern-campus":
      '<!-- ouc:div label="maincontent" --><a href="https://a.cms.omniupdate.com/11/">©</a>',
    terminalfour: "<!-- navigation object : Main menu --><nav></nav>",
    gatsby: '<div id="___gatsby"></div>',
    docusaurus: '<meta name="generator" content="Docusaurus v3.9.2">',
    mkdocs: '<meta name="generator" content="mkdocs-1.6.1">',
    eleventy: '<meta name="generator" content="Eleventy v3.1.2">',
  };
  for (const [id, html] of Object.entries(marks))
    assert.equal(platformOf([readPage("https://a.example/", html)]).id, id);
});

test("html: markup is written back without scripts, and what it quotes stays quoted", () => {
  const r = parseHtml(
    '<p title="a &quot;b&quot;" onclick="x()">1 &lt; 2<script>x</script><br><i>y</i></p><div class="ad">z</div>',
  );
  const out = htmlOf(r, { without: new Set(selectAll(r, "div.ad")) });
  assert.equal(
    out,
    '<p title="a &quot;b&quot;" onclick="x()">1 &lt; 2<br><i>y</i></p>',
  );
});

test("review: a form is its questions, with no value and no hidden field", () => {
  const r = parseHtml(
    `<form action="/send?token=abc" method="POST"><input type="hidden" name="csrf" value="s3cret">
<label for="n">Your name *</label><input id="n" name="name" required value="Pat">
<label>Topic <select name="topic"><option>Tours<option>Gifts</select></label>
<fieldset><legend>Send me</legend><label><input type="checkbox" name="send[]" value="1"> News</label><label><input type="checkbox" name="send[]" value="2"> Events</label></fieldset>
<label>Leave this field blank <input name="hp"></label><button>Go</button></form>`,
  );
  const f = formOf(selectOne(r, "form"), "https://a.example/contact/");
  assert.deepEqual(f, {
    kind: "form",
    sendsTo: "https://a.example/send",
    method: "post",
    fields: [
      { name: "name", type: "text", label: "Your name *", required: true },
      {
        name: "topic",
        type: "select",
        label: "Topic",
        required: false,
        options: ["Tours", "Gifts"],
      },
      {
        name: "send[]",
        type: "checkbox",
        label: "Send me",
        required: false,
        options: ["News", "Events"],
      },
    ],
  });
  assert.doesNotMatch(JSON.stringify(f), /s3cret|Pat|abc/);
});

test("review: a picture loaded late is found at its real address", () => {
  const img = (html) => selectOne(parseHtml(html), "img");
  const at = "https://a.example/x/";
  assert.equal(
    pictureOf(img('<img src="data:image/gif;base64,R0" data-src="p.jpg">'), at),
    "https://a.example/x/p.jpg",
  );
  assert.equal(
    pictureOf(img('<img srcset="/s.jpg 1x, /b.jpg 2x">'), at),
    "https://a.example/s.jpg",
  );
});

test("review: each picture says what it needs, and a site's own alt text is offered back to it", async () => {
  const web = wordpress("one.example", "Lake");
  const pic = {
    10: '<img src="/i/dock-300x200.jpg" alt="Two canoes tied to the wooden dock at sunset">',
    11: '<img src="/i/dock.jpg">',
    12: '<figure><img src="/i/map.png"><figcaption>Trails open in May</figcaption></figure>',
    13: '<img src="/i/pat.jpg" alt="Pat Jones"><h2>A</h2><h4>B</h4><a href="/visit/">click here</a>',
  };
  for (const [i, html] of Object.entries(pic)) {
    const f = web.files[`/news/p-${i}`];
    f[1] = f[1].replace("</div></article>", `${html}</div></article>`);
  }
  const { data } = await scanSite("https://one.example/", {
    ...serve(web),
    library: [],
    review: true,
  });
  const by = (end) =>
    data.review.pictures.list.find((p) => p.src.endsWith(end));
  assert.equal(data.review.checked, true);
  assert.deepEqual(
    [by("/dock.jpg").needs, by("/dock.jpg").use],
    ["auto", "Two canoes tied to the wooden dock at sunset"],
  );
  assert.deepEqual(
    [by("/map.png").needs, by("/map.png").caption],
    ["write", "Trails open in May"],
  );
  assert.equal(by("/pat.jpg").needs, "look");
  assert.deepEqual(
    data.review.skippedHeadings.map((h) => h.url),
    ["https://one.example/news/p-13"],
  );
  assert.deepEqual(data.review.vagueLinks, [
    { url: "https://one.example/news/p-13", count: 1 },
  ]);
});

test("html: a page with two body tags is one body, as in a browser", () => {
  const r = parseHtml(
    '<html><head><title>T</title><!--[if !IE]>--><body><!--<![endif]--><link rel="x" href="y"></head><body class="page"><p>words</p></body></html>',
  );
  const bodies = selectAll(r, "body");
  assert.equal(bodies.length, 1);
  assert.equal(bodies[0].attrs.get("class"), "page");
  assert.equal(textOf(bodies[0]), "words");
});

test("crawl: a front page at an address of its own does not become the whole site", async () => {
  const html = (n, links) =>
    `<title>${n}</title><p>${words(n, 40)}</p>${links.map((l) => `<a href="${l}">x</a>`).join("")}`;
  const files = {
    "/": html("home", ["/Pages/a.aspx", "/tax/Pages/b.aspx"]),
    "/Pages/a.aspx": html("a", []),
    "/tax/Pages/b.aspx": html("b", ["/tax/Pages/c.aspx"]),
    "/tax/Pages/c.aspx": html("c", []),
  };
  const fetcher = async (url) => {
    const path = new URL(url).pathname;
    const text = files[path];
    return {
      ok: Boolean(text),
      status: text ? 200 : 404,
      url: path === "/" ? "https://state.example/Pages/home.aspx" : url,
      type: "text/html",
      text: text || "",
    };
  };
  const options = { fetcher, delay: 0, wait: async () => {} };
  const r = await crawl("https://state.example/", options);
  assert.equal(r.pages.length, 4);
  // /en.html is the front page of what is under /en/
  const en = {
    "/en.html": html("en", ["/en/news.html", "/de.html"]),
    "/en/news.html": html("news", []),
    "/de.html": html("de", []),
  };
  const two = await crawl("https://uni.example/en.html", {
    ...options,
    fetcher: async (url) => {
      const text = en[new URL(url).pathname];
      return {
        ok: Boolean(text),
        status: text ? 200 : 404,
        url,
        type: "text/html",
        text: text || "",
      };
    },
  });
  assert.deepEqual(two.pages.map((p) => p.url).sort(), [
    "https://uni.example/en.html",
    "https://uni.example/en/news.html",
  ]);
});

test("crawl: when a sitemap names only a few pages, the links on them go on", async () => {
  const web = wordpress("one.example", "Lake");
  web.files["/sitemap.xml"][1] =
    "<urlset><url><loc>https://one.example/</loc></url><url><loc>https://one.example/news/p-10/</loc></url></urlset>";
  const r = await crawl("https://one.example/", {
    ...serve(web),
    delay: 0,
  });
  assert.equal(r.source, "sitemap");
  // home and the one post listed, then About and Visit from the menu
  assert.equal(r.pages.length, 4);
});

test("platform: a framework is the answer only when nothing behind it leaves a mark", () => {
  const next = '<script src="/_next/static/a.js"></script>'.repeat(6);
  const page = (more) => readPage("https://a.example/", next + more);
  assert.equal(platformOf([page(""), page("")]).id, "nextjs");
  const media = '<img src="https://edge.sitecorecloud.io/a.jpg">';
  assert.equal(platformOf([1, 2, 3].map(() => page(media))).id, "sitecore");
});

test("body: names a build made up are used for this site, and never stored", () => {
  const page = (i) =>
    `<title>T${i}</title><body><div id="root"><div class="page-module--Side--9cc11"><nav>${"<a href='/a'>A long list of links</a> ".repeat(12)}</nav></div><div class="page-module--Box--be0a1"><p>${words(`own${i}`, 9)}</p></div></div></body>`;
  const { templates } = site([0, 1, 2, 3, 4, 5].map(page));
  assert.equal(templates[0].blueprint.body, "div.page-module--Box--be0a1");
  assert.equal(worthKeeping(templates[0]), false);
});

test("title: a heading several pages share is their department, not their title", () => {
  const page = (i) =>
    `<title>Topic ${i} | Parking Office | State</title><body><h1>${i < 4 ? "Parking Office" : `Topic ${i}`}</h1><div class="page-text"><p>${words(`own${i}`, 20)}</p></div></body>`;
  const { templates, affix } = site(
    Array.from({ length: 12 }, (_, i) => page(i)),
  );
  for (const t of templates)
    assert.notEqual(
      pageTitle(t.pages[0], t.blueprint, affix),
      "Parking Office",
    );
});

const inBody = (htmls) =>
  htmls.map((h, i) => ({
    page: readPage(`https://a.example/${i}`, `<main>${h}</main>`),
    blueprint: { body: "main", title: "title" },
  }));

test("parts: each platform's stamped names are told apart, and a made up name is told by its words", () => {
  const seen = (platform, html) =>
    Object.fromEntries(
      partsOf(inBody([html]), platform).list.map((p) => [p.name, p.kind]),
    );
  assert.deepEqual(
    seen(
      "squarespace",
      '<div class="sqs-block sqs-block-html"><div class="sqs-block-content">words</div></div><div class="sqs-block sqs-block-gallery"></div>',
    ),
    { "sqs-block-html": "text", "sqs-block-gallery": "gallery" },
  );
  assert.deepEqual(
    seen(
      "drupal",
      '<div class="paragraph paragraph--type--news-carousel"></div><div class="paragraph--type--animated-50-50"></div>',
    ),
    {
      "paragraph--type--news-carousel": "carousel",
      "paragraph--type--animated-50-50": "",
    },
  );
  assert.deepEqual(
    seen(
      "wordpress",
      '<div class="wp-block-group is-layout-flow wp-block-group-is-layout-flow"><blockquote class="wp-block-quote">q</blockquote></div>',
    ),
    { "wp-block-group": "layout", "wp-block-quote": "quote" },
  );
  assert.deepEqual(seen("wix", '<a class="abC1 wixui-button">b</a>'), {
    "wixui-button": "button",
  });
  // a name on an element that Object.prototype also has is not a part
  assert.deepEqual(seen("webflow", '<div class="constructor">x</div>'), {});
  assert.equal(kindOf("constructor"), "");
});

test("parts: words count once, in the outermost part that says what it is, and what is dropped does not count", () => {
  const pages = inBody([
    `<div class="wixui-section"><div class="wixui-rich-text">${"a".repeat(60)}<div class="wixui-image">${"b".repeat(20)}</div></div></div><p>${"c".repeat(20)}</p><div class="ad">${"d".repeat(500)}</div>`,
  ]);
  pages[0].blueprint.drop = ["div.ad"];
  const { covered, list } = partsOf(pages, "wix");
  assert.equal(covered, 0.79);
  assert.equal(list.length, 3);
});

test("parts: a scheme a site made up is found when it has enough names on enough pages", () => {
  const html =
    '<div class="component-text">a</div><div class="component-accordion">b</div><div class="component-quick-facts">c</div><div class="block-image">d</div>';
  const found = partsOf(inBody([html, html]), "unknown");
  assert.equal(found.scheme, "own");
  assert.deepEqual(found.list.map((p) => p.kind).sort(), [
    "accordion",
    "image",
    "stats",
    "text",
  ]);
  assert.equal(partsOf(inBody([html]), "unknown").scheme, "");
  assert.equal(partsOf(inBody(["<p>x</p>", "<p>y</p>"]), "unknown").scheme, "");
});

test("families: sites are related by names their builders made up, not by a toolkit or a hosted platform's", () => {
  const letters = "abcdefghijklmnopqrstuvwxyz".split("");
  const own = letters.map((c) => `<i class="unit-${c}${c}"></i>`).join("");
  const toolkit = letters
    .map((c) => `<i class="btn-${c}${c} text-${c}${c}"></i>`)
    .join("");
  const names = (html, platform) => ownNames(inBody([html, html]), platform);
  const site = (n, html, platform = "unknown") => ({
    url: `https://${n}.example/`,
    names: names(html, platform),
  });
  const found = families([
    site("one", own + toolkit),
    site("two", own),
    site("three", toolkit),
    site("four", own, "wix"),
  ]);
  assert.equal(found.length, 1);
  assert.deepEqual(found[0].sites, [
    "https://one.example/",
    "https://two.example/",
  ]);
  assert.equal(found[0].shared, 26);
  assert.equal(names(own, "wix"), null);
});

/** One body converted. `platform` decides which names mean something. */
const converted = (
  html,
  { platform = "", answers, title = "", css = "", bands, menus } = {},
) => {
  const root = parseHtml(`<main>${html}</main>`);
  return convertBody(selectOne(root, "main"), new Set(), {
    scheme: schemeFor(inBody([html]), platform),
    answers,
    title,
    bands,
    menus,
    ...(css ? { styleOf: cascade([readStylesheet(css)]) } : {}),
    url: "https://a.example/x/",
    altFor: () => "",
    linkTo: (href) => (href === "/known" ? "known" : ""),
  });
};
const PROSE = "The lake was calm that morning and everyone went out. ";

test("convert: plain writing keeps its words and marks, and loses the old design", () => {
  const { html } = converted(
    `<div class="w1"><h1>Title</h1><h1>Other</h1><div style="color:red">loose <b class="q">bold</b> words</div>
     <p onclick="x()">See <a href="/known" class="z">this</a> &amp; <a href="b.html">that</a> <a href="javascript:x()">not</a></p>
     <p>&nbsp;</p><script>bad()</script><ul class="n"><li><p>one</p></li><li>two</li></ul></div>`,
    { title: "Title" },
  );
  assert.equal(
    html,
    [
      "<h2>Other</h2>",
      "<p>loose <b>bold</b> words</p>",
      '<p>See <a href="known">this</a> &amp; <a href="https://a.example/x/b.html">that</a> not</p>',
      "<ul><li>one</li><li>two</li></ul>",
    ].join("\n"),
  );
});

test("convert: what a script was to fill in is left out, and what is written stays", () => {
  const long = PROSE.repeat(5);
  const page = (inner) => `<div ng-controller="Course">${inner}</div>`;
  const c = converted(
    page(`<h2>Registration</h2>
<div data-ng-if="open"><ul><li ng-repeat="s in sections"><a href="#">{{ ::(s.start | date) }}</a> Seats</li></ul>
<div ng-repeat="s in sections"><p>You are registered.</p><a class="btn" href="/cart">Proceed to Cart</a> {{ s.fee | currency }}</div></div>
<div ng-if="!open"><div ng-show="error"><h4>Temporarily unavailable</h4></div><div ng-show="full"><h4>Sold out</h4></div></div>
<div ng-if="open"><p>${long}</p></div>
<p>Tel <a href="tel:{{ (staff.phone || '250-555-0100') | phoneLink }}">{{ staff.phone || '250-555-0100' }}</a> or {{ "desk@a.example" }}</p>
<div ng-if="open"><a href="/known">Apply online</a></div><p><span ng-if="!mail">Email <a href="mailto:{{ 'in@a.example' }}">{{ 'in@a.example' }}</a></span></p>
<div ng-if="open"><h4>Added to Cart</h4><a href="/x">Continue Browsing</a> <a href="/cart">Proceed to Cart</a></div>
<div ng-if="late"><p>Under way. Please <a href="/known">contact us</a> for more details.</p><a href="#">Add to list</a></div>
<p>{{ staff.title }}</p><p><strong>{{ a ? 'Yes' : 'No' }}</strong></p>
<p><a href="/{{ id }}">Read on</a></p>
<div ng-if="true"><p>Always here.</p></div>
<pre><code>{{ kept }}</code></pre>`),
  );
  assert.ok(c.html.includes("The lake was calm"));
  assert.ok(c.html.includes("<p>Always here.</p>"));
  assert.ok(
    c.html.includes(
      '<p>Tel <a href="tel:250-555-0100">250-555-0100</a> or desk@a.example</p>',
    ),
  );
  assert.ok(c.html.includes('<a href="known">Apply online</a>'));
  assert.ok(
    c.html.includes('Email <a href="mailto:in@a.example">in@a.example</a>'),
  );
  assert.ok(c.html.includes("<p>Read on</p>"));
  assert.ok(c.html.includes("{{ kept }}"));
  assert.equal(c.html.split("{{").length, 2);
  for (const not of [
    "registered",
    "Browsing",
    "Under way",
    "Add to list",
    "Cart",
    "Seats",
    "unavailable",
    "Sold",
    "Yes",
    "<p></p>",
  ])
    assert.ok(!c.html.includes(not), not);
  assert.deepEqual(
    c.notes.map((n) => [n.what, n.kind]),
    [["left out", "script"]],
  );

  // a page a browser or a server has filled in keeps all of it, whatever attributes are left on it
  const filled = converted(
    page(
      '<ul><li ng-repeat="s in sections">Jan 11</li></ul><p ng-if="full">Sold out</p>',
    ),
  );
  assert.ok(filled.html.includes("Jan 11") && filled.html.includes("Sold out"));
  assert.deepEqual(filled.notes, []);
  // and braces on a page without such a script are writing about braces
  assert.ok(
    converted("<p>Write {{ name }} here</p>").html.includes("{{ name }}"),
  );
});

test("scripted: the words an expression names itself", () => {
  for (const [e, words] of [
    ["'a|b'", "a|b"],
    ["::name || 'Front desk'", "Front desk"],
    ['(a.b || "x") | upper | trim', "x"],
    ["a || b", null],
    ["a ? 'x' : 'y'", null],
    ["'tel:' + n", null],
    ["n", null],
    ["", null],
    ["'", null],
  ])
    assert.equal(fallbackOf(e), words, e);
});

test("convert: a Slider Revolution slideshow is a slideshow", () => {
  const slide = (i, more = "") =>
    `<li data-transition="fade"${more}><img src="/${i}.jpg" alt="Picture ${i}"><div class="tp-caption"><h3>Slide &amp; ${i}</h3></div><div class="tp-caption"><span>Words ${i}</span><br><button>Learn more</button></div></li>`;
  const show = (inner) =>
    converted(
      `<div class="tp-banner-container"><div class="tp-banner"><ul>${inner}</ul><div class="tp-bannertimer"></div></div></div>`,
    ).html;
  assert.equal(
    show(slide(1, ' data-link="/known"') + slide(2)),
    '<play-list navigation pagination><ddd-hero source="https://a.example/1.jpg" alt="Picture 1" heading="Slide &amp; 1"><p>Words 1</p><simple-cta label="Learn more" link="known"></simple-cta></ddd-hero><ddd-hero source="https://a.example/2.jpg" alt="Picture 2" heading="Slide &amp; 2"><p>Words 2</p></ddd-hero></play-list>',
  );
  assert.match(show(slide(1)), /^<ddd-hero /);
  // a slide without a picture is not this, and nothing it says is lost
  const odd = show(slide(1) + "<li><p>Only words</p></li>");
  assert.ok(!odd.includes("play-list") && odd.includes("Only words"));
});

test("convert: a table scrolls on a phone, and one an editable-table would change stays as it is", () => {
  const th = (...x) => `<tr>${x.map((c) => `<th>${c}</th>`).join("")}</tr>`;
  const td = (...x) => `<tr>${x.map((c) => `<td>${c}</td>`).join("")}</tr>`;
  // a first row of headings is the head, marked or not; words, links and lists in it stay
  assert.equal(
    converted(
      `<table class="t">${th("Program", "Kind")}${td('<a href="/known">Lakes</a>', "<ul><li>one</li></ul>")}</table>`,
    ).html,
    '<editable-table hide-block-header><table><thead><tr><th>Program</th><th>Kind</th></tr></thead><tbody><tr><td><a href="known">Lakes</a></td><td><ul><li>one</li></ul></td></tr></tbody></table></editable-table>',
  );
  // a caption is said in the header; a first column of headings stays one
  assert.equal(
    converted(
      "<table><caption>Hours</caption><tr><th>Mon</th><td>9 to 5</td></tr><tr><th>Tue</th><td>10 to 4</td></tr></table>",
    ).html,
    "<editable-table><table><caption>Hours</caption><tbody><tr><th>Mon</th><td>9 to 5</td></tr><tr><th>Tue</th><td>10 to 4</td></tr></tbody></table></editable-table>",
  );
  for (const [why, rows] of [
    ["merged cells", th("A", "B") + '<tr><td colspan="2">both</td></tr>'],
    [
      "two rows of headings",
      `<thead>${th("A", "B")}${th("C", "D")}</thead>${td(1, 2)}`,
    ],
    ["a heading in the middle", th("A", "B") + "<tr><td>1</td><th>2</th></tr>"],
    ["headings in some rows", `<tr><th>A</th><td>1</td></tr>${td(2, 3)}`],
    ["only headings", th("A", "B")],
    ["a place links lead to", td('<h3 id="here">Here</h3>', "x")],
  ]) {
    const c = converted(`<table>${rows}</table>`);
    assert.match(c.html, /^<table>/, why);
    assert.deepEqual(
      c.notes.map((n) => [n.what, n.kind]),
      [["simplified", "table"]],
      why,
    );
  }
  // colspan="1" merges nothing
  assert.match(
    converted(
      `<table>${th("A", "B")}<tr><td colspan="1">1</td><td>2</td></tr></table>`,
    ).html,
    /^<editable-table/,
  );
});

test("convert: parts become the element made for them", () => {
  const wp = (html) => converted(html, { platform: "wordpress" }).html;
  assert.equal(
    wp(
      '<div class="wp-block-button"><a class="b" href="/known">Apply</a></div>',
    ),
    '<simple-cta label="Apply" link="known"></simple-cta>',
  );
  assert.equal(
    wp("<blockquote><p>So it goes.</p><cite>\u2014 K. V.</cite></blockquote>"),
    '<block-quote citation="K. V."><p>So it goes.</p></block-quote>',
  );
  assert.equal(
    wp(
      '<figure><img src="/a.jpg" alt="A lake"><figcaption>Dawn</figcaption></figure>',
    ),
    '<media-image source="https://a.example/a.jpg" alt="A lake" caption="Dawn"></media-image>',
  );
  assert.match(
    wp(
      '<figure class="wp-block-gallery"><img src="/a.jpg" alt="A"><img src="/b.jpg" alt="B"></figure>',
    ),
    /^<image-gallery mode="masonry">(<media-image [^>]*><\/media-image>){2}<\/image-gallery>$/,
  );
  assert.equal(
    wp(
      '<iframe src="https://www.youtube-nocookie.com/embed/abc?rel=0" title="Tour"></iframe>',
    ),
    '<video-player source="https://www.youtube.com/watch?v=abc" media-title="Tour"></video-player>',
  );
  assert.equal(
    wp(
      '<pre><code class="language-js">if (a &lt; b) {\n  <span class="k">go</span>();\n}</code></pre>',
    ),
    '<code-sample type="javascript" copy-clipboard-button><template preserve-content="preserve-content">if (a &lt; b) {\n  go();\n}</template></code-sample>',
  );
});

test("convert: what a page says opens what becomes a collapse, wherever it is, and an empty one keeps its words", () => {
  const { html } = converted(
    `<details><summary>When?</summary><p>At noon.</p></details>
     <h3><button aria-controls="p1">Where?</button></h3><div id="p1" hidden><p>By the lake.</p></div>
     <button aria-controls="p2">A question nobody ever answered here</button><div id="p2"></div>
     <details></details>`,
  );
  assert.ok(
    html.includes(
      '<a11y-collapse heading="When?" heading-button><p>At noon.</p></a11y-collapse>',
    ),
  );
  assert.ok(
    html.includes(
      '<a11y-collapse heading="Where?" heading-button><p>By the lake.</p></a11y-collapse>',
    ),
  );
  assert.ok(html.includes("A question nobody ever answered here"));
  // Bootstrap: the whole heading is a link to the panel. A link among other words is only a link
  const panel = (heading) =>
    converted(
      `<div class="panel"><div><h4>${heading}</h4></div><div id="c1" class="collapse"><p>By card.</p></div></div>`,
    ).html;
  const toggle = '<a data-bs-toggle="collapse" href="#c1">How to pay</a>';
  assert.equal(
    panel(toggle),
    '<a11y-collapse heading="How to pay" heading-button><p>By card.</p></a11y-collapse>',
  );
  assert.ok(!panel(`${toggle} and when`).includes("a11y-collapse"));
  assert.ok(!html.includes("<h3></h3>"));
  assert.equal(
    converted(
      '<div class="docusaurus-mt-lg tabs-container"><ul role="tablist"><li role="tab">npm</li><li role="tab">Yarn</li></ul><div><div role="tabpanel"><p>one</p></div><div role="tabpanel"><p>two</p></div></div></div>',
      { answers: { "tabs-container": "tabs" } },
    ).html,
    '<a11y-tabs><a11y-tab label="npm"><p>one</p></a11y-tab><a11y-tab label="Yarn"><p>two</p></a11y-tab></a11y-tabs>',
  );
});

test("convert: menus and forms are left out and said to be, writing beside or inside one is not", () => {
  const menu =
    '<nav><a href="/a">Alpha</a><a href="/b">Beta</a></nav>' +
    `<p>${PROSE.repeat(2)}</p>`;
  const left = converted(menu);
  assert.ok(!left.html.includes("Alpha"));
  assert.equal(left.notes[0].what, "left out");
  assert.equal(left.omitted.size, 1);
  // an answer in a <nav>, as Webflow has it
  assert.ok(
    converted(`<nav><p>${PROSE.repeat(2)}</p></nav><p>x</p>`).html.includes(
      "lake",
    ),
  );
  const form = converted(
    `<p>${PROSE}</p><form><label>Name <input name="n" value="secret"></label></form>`,
  );
  assert.deepEqual(
    form.notes.map((n) => n.what),
    ["form"],
  );
  assert.ok(!/Name|secret/.test(form.html));
  // a system that wraps every page in one form
  assert.ok(
    converted(
      `<form><input type="hidden"><p>${PROSE.repeat(20)}</p></form>`,
    ).html.includes("lake"),
  );
});

test("convert: nothing is made up for a picture without alt text, and an icon that means nothing is dropped", () => {
  const { html, notes } = converted(
    '<img src="/a.jpg"><img src="/b.jpg" alt=""><img src="/plus.svg" alt="">',
  );
  assert.equal((html.match(/alt=""/g) || []).length, 2);
  assert.ok(!html.includes("plus.svg"));
  assert.deepEqual(notes, [{ what: "alt", src: "https://a.example/a.jpg" }]);
});

test("convert: an answer goes before what a name seems to be", () => {
  const html = `<div class="paragraph--type--odd"><h3>One</h3><p>Text</p><a href="/known">More</a></div><p>${PROSE}</p>`;
  assert.ok(
    converted(html, { platform: "drupal" }).notes.some(
      (n) => n.what === "unknown part" && n.name === "paragraph--type--odd",
    ),
  );
  assert.match(
    converted(html, {
      platform: "drupal",
      answers: { "paragraph--type--odd": "card" },
    }).html,
    /^<ddd-card title="One" href="known" label="More"><p>Text<\/p><\/ddd-card>/,
  );
});

test("convert: a page's address and a video's own address", () => {
  assert.equal(slugOf("https://a.example/About Us/Team.aspx"), "about-us/team");
  assert.equal(slugOf("https://a.example/"), "home");
  assert.equal(slugOf("https://a.example/x/search"), "x-x/search");
  // HAX keeps its own files in pages/, and takes the word out of an address
  assert.equal(slugOf("https://a.example/pages/about"), "about");
  assert.equal(slugOf("https://a.example/en/Pages/a.aspx"), "en/a");
  assert.equal(
    videoOf("https://player.vimeo.com/video/12?h=a"),
    "https://vimeo.com/12",
  );
  assert.equal(videoOf("https://a.example/page"), "");
  assert.equal(
    pictureOf(
      parseHtml(
        '<img src="https://static.wixstatic.com/media/a~mv2.jpg/v1/fill/w_49,h_12,blur_2/a.jpg">',
      ).children[0],
      "https://a.example/",
    ),
    "https://static.wixstatic.com/media/a~mv2.jpg/v1/fit/w_2000,h_2000,q_85/a~mv2.jpg",
  );
});

test("convert: a site becomes a tree with its front page first, links that hold, and a list of moved addresses", () => {
  const page = (url, body) => ({
    page: readPage(url, `<main>${body}</main>`),
    blueprint: { body: "main", title: "h1" },
    title: url.split("/").pop() || "Front",
  });
  const c = convertSite(
    [
      page(
        "https://a.example/docs/one.html",
        '<h2 id="part">Part</h2><p><a href="#part">down</a> or <a href="#gone">lost</a></p>',
      ),
      page(
        "https://a.example/docs",
        '<p><a href="/docs/one.html#part">part</a> or <a href="/docs/one.html#no">none</a></p>',
      ),
      page("https://a.example/", "<p>Welcome</p>"),
    ],
    {
      platform: "unknown",
      home: "https://a.example/",
      menu: null,
      sameSite: (href, base) => pageAddress(href, base),
    },
  );
  assert.deepEqual(
    c.items.map((i) => [i.slug, i.indent, i.order]),
    [
      ["home", 0, 0],
      ["docs/one", 1, 0],
      ["docs", 0, 1],
    ],
  );
  const by = (slug) => c.items.find((i) => i.slug === slug);
  assert.equal(by("docs/one").parent, by("docs").id);
  assert.ok(
    by("docs/one").content.includes('<a href="docs/one#part">down</a> or lost'),
  );
  assert.ok(
    by("docs").content.includes(
      '<a href="docs/one#part">part</a> or <a href="docs/one">none</a>',
    ),
  );
  assert.deepEqual(c.redirects, [{ from: "/docs/one.html", to: "docs/one" }]);
  assert.ok(c.pages.every((p) => p.kept === 1));
});

test("command: convert writes items site:items-import takes, and keeps answers about parts in a file", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hax-blueprint-convert-"));
  const run = (options) =>
    runBlueprint(
      {
        arguments: { action: "convert", target: "https://one.example/" },
        options,
      },
      dir,
      { ...serve(wordpress("one.example", "Lake")), wait: async () => {} },
    );
  const { data } = await run({ items: "items.json", parts: "parts.json" });
  const items = JSON.parse(
    fs.readFileSync(path.join(dir, "items.json"), "utf8"),
  );
  assert.deepEqual(items, data.converted.items);
  assert.equal(items[0].slug, "home");
  assert.equal(new Set(items.map((i) => i.slug)).size, items.length);
  assert.ok(items.length > 4 && items.every((i) => i.title && i.content));
  assert.ok(data.converted.pages.every((p) => p.kept >= 0.95));
  assert.equal(
    typeof JSON.parse(fs.readFileSync(path.join(dir, "parts.json"), "utf8")),
    "object",
  );
  fs.writeFileSync(path.join(dir, "parts.json"), '{"thing":"crad"}');
  await assert.rejects(run({ parts: "parts.json" }), /crad.*card/s);
  fs.writeFileSync(path.join(dir, "parts.json"), "[1]");
  await assert.rejects(run({ parts: "parts.json" }), /parts\.json/);
  fs.rmSync(dir, { recursive: true });
});

test("css: the rule a browser would take is the one taken", () => {
  const root = parseHtml(
    '<html><body><div id="a" class="x y"><p style="color:#010101">one</p><p class="z">two</p><a href="#">l</a></div></body></html>',
  );
  const styleOf = cascade([
    readStylesheet(`
      /* .x{color:red} */
      :root{--brand:#1e407c;--deep:var(--brand)} html{font-size:62.5%} body{font:400 1.6rem/1.5 "Source Sans Pro",sans-serif}
      .x{color:var(--deep);background:url("a;b.png") no-repeat #FFF} .x.y>.z{color:rgb(9 31 64 / 1)} p.z{color:green!important}
      #a .nope:hover,.z::before{color:red}
      @media (max-width:600px){.x{color:red}} @media print{.x{color:red}} @media (min-width:700px){.x{display:flex}}
      @supports (display:grid){.x{flex-flow:row wrap}}
      .z{color:var(--missing);width:calc(50% - 1px)}`),
  ]);
  const div = selectOne(root, "div.x");
  const [one, two] = selectAll(root, "p");
  assert.equal(styleOf(div).get("color"), "#1e407c");
  assert.equal(styleOf(div).get("background-color"), "#FFF");
  assert.equal(styleOf(div).get("display"), "flex");
  assert.equal(styleOf(div).get("flex-wrap"), "wrap");
  assert.equal(styleOf(one).get("color"), "#010101");
  assert.equal(styleOf(two).get("color"), "green");
  assert.equal(styleOf(two).get("font-size"), "16px");
  assert.equal(styleOf(two).get("font-family"), '"Source Sans Pro",sans-serif');
  assert.equal(readSelector("a:hover"), null);
  assert.equal(readSelector("a::before"), null);
  assert.ok(readSelector(".sm\\:flex > li:not(.a, .b):nth-child(2n+1)"));
  assert.ok(mediaHolds("screen and (min-width: 48em)"));
  assert.ok(mediaHolds("(400px <= width < 90rem)"));
  assert.ok(!mediaHolds("(prefers-color-scheme: dark)"));
  assert.deepEqual(colorOf("hsl(217, 61%, 30%)"), [30, 66, 123, 1]);
  assert.deepEqual(colorOf("#abc8"), [170, 187, 204, 136 / 255]);
  assert.equal(colorOf("url(x)"), null);
  // a sheet that never closes ends the reading, not the program
  assert.equal(readStylesheet("a{color:red} b{color:").rules.length, 1);
});

const SITE = `<html><body>
  <header class="top"><a href="/"><img class="logo" src="/logo.svg" alt="Lake College"></a>
  <nav class="main-menu"><ul><li><a href="/about">About</a><ul><li><a href="/about/team">Team</a></li></ul></li>
  <li><a href="#">Study</a><ul><li><a href="/study/apply">Apply</a></li></ul></li><li><a href="/news">News</a></li></ul></nav></header>
  <main><h2>Welcome</h2><p>The lake was calm that morning. <a href="/about">Read about it</a></p><a class="btn" href="/study/apply">Apply</a></main>
  <footer class="foot"><p>Lake College, 1 Shore Road</p></footer></body></html>`;
const LOOK = `body{font-family:"Open Sans",Arial;color:#222} h2{font-family:Lora,serif;color:#7a1f1f} a{color:#0b5fa5}
  .btn{background:#ffcc00;color:#333} nav{background:#7a1f1f} nav a{color:#fff} nav ul{display:flex} .foot{background-color:#111;color:#eee}`;
const looked = () => {
  const page = readPage("https://a.example", SITE);
  return readDesign([
    {
      page,
      blueprint: { body: "main" },
      styleOf: cascade([readStylesheet(LOOK)]),
    },
  ]);
};

test("design: the head and the foot are the site's when the content is a box around the whole page", () => {
  const boxed = SITE.replace("<body>", '<body><div class="all">')
    .replace("</body>", "</div></body>")
    .replace('<header class="top">', '<div id="top">')
    .replace("</header>", "</div>")
    .replace(
      '<footer class="foot">',
      '<div id="bottom"><div class="footer foot">',
    )
    .replace("</footer>", "</div></div>");
  const page = readPage("https://a.example", boxed);
  const styleOf = cascade([readStylesheet(LOOK)]);
  const read = (more) => {
    const front = {
      page,
      title: "Front",
      styleOf,
      blueprint: { body: "div.all", ...more.blueprint },
      ...(more.leave ? { leave: more.leave } : {}),
    };
    const sameSite = (href, base) => pageAddress(href, base);
    const c = convertSite([front], {
      platform: "unknown",
      home: "https://a.example",
      menu: null,
      sameSite,
    });
    return {
      design: readDesign([front]),
      content: c.items[0].content,
      footer: c.footer,
    };
  };
  const whole = looked();
  for (const more of [
    { blueprint: { drop: ["#top", "#bottom"] } },
    // the same, named for this page alone
    {
      blueprint: {},
      leave: ["#top", "#bottom"].map((s) => selectOne(page.root, s)),
    },
  ]) {
    const { design, content, footer } = read(more);
    assert.equal(design.logo.src, "https://a.example/logo.svg");
    assert.equal(design.colors.footer, whole.colors.footer);
    assert.equal(design.colors.menu, whole.colors.menu);
    assert.equal(footer, "<p>Lake College, 1 Shore Road</p>");
    assert.ok(content.includes("The lake was calm"));
    assert.ok(!content.includes("Shore Road"));
  }
  // a foot the template counts as content is not said twice
  const kept = read({ blueprint: { drop: ["#top"] } });
  assert.ok(kept.content.includes("Shore Road"));
  assert.equal(kept.footer, "");
});

test("design: colours by the job they do, typefaces, logo and where the menu is", () => {
  const d = looked();
  assert.deepEqual(d.colors, {
    background: "#ffffff",
    text: "#222222",
    heading: "#7a1f1f",
    link: "#0b5fa5",
    button: "#ffcc00",
    onButton: "#333333",
    menu: "#7a1f1f",
    onMenu: "#ffffff",
    header: "#ffffff",
    onHeader: "#0b5fa5",
    footer: "#111111",
    onFooter: "#eeeeee",
    brand: "#7a1f1f",
  });
  assert.deepEqual(d.fonts, {
    body: "Open Sans",
    heading: "Lora",
    headingSerif: true,
  });
  assert.deepEqual(d.logo, {
    src: "https://a.example/logo.svg",
    alt: "Lake College",
  });
  assert.equal(d.menu, "top");
  assert.equal(
    mainMenu(
      parseHtml(
        "<footer><ul><li><a>a</a><li><a>b</a><li><a>c</a></ul></footer>",
      ),
    ),
    null,
  );
});

test("theme: a design becomes a HAX theme whose words can be read, and nothing in it becomes code", () => {
  const code = themeFor(looked(), "custom-lake-theme");
  assert.match(code, /class CustomLakeTheme extends HomageColumnTheme/);
  assert.match(code, /--matched-nav-bg: #7a1f1f;/);
  assert.match(code, /Lora/);
  // pale words on a pale band are made readable
  const pale = themeFor(
    { colors: { menu: "#eeeeee", onMenu: "#dddddd" } },
    "custom-pale-theme",
  );
  const on = /--matched-nav-text: (#\w+)/.exec(pale)[1];
  assert.ok(contrast(on, "#eeeeee") >= 4.5);
  assert.match(
    themeFor({ menu: "side" }, "custom-side-theme"),
    /extends HomageSidebarTheme/,
  );
  for (const bad of [
    { colors: { text: "red;}</style>" } },
    { colors: { other: "#ffffff" } },
    { fonts: { body: 'x";}' } },
    { logo: { src: "javascript:alert(1)" } },
    [],
    null,
  ])
    assert.throws(() => checkDesign(bad));
  const sly = themeFor(
    { logo: { src: "https://a.example/l.png", alt: "`${alert(1)}</script>" } },
    "custom-sly-theme",
  );
  assert.ok(!sly.includes("${alert") && !sly.includes("</script>"));
  assert.throws(() => themeFor({}, "../x"));
});

test("columns: what a wide screen shows side by side stays side by side", () => {
  assert.equal(layoutFor([0.74, 0.26]), "3-1");
  assert.equal(layoutFor([0.33, 0.33, 0.33]), "1-1-1");
  assert.equal(layoutFor(Array(9).fill(1)), "");
  assert.equal(tracksOf("repeat(4, 1fr)", 4).length, 4);
  assert.equal(tracksOf("repeat(auto-fit, minmax(300px, 1fr))", 3).length, 3);
  assert.deepEqual(tracksOf("25% 1fr", 2), [0.25, 0.75]);
  const cell = (n) => `<div><h3>Part ${n}</h3><p>${PROSE}</p></div>`;
  const grid = (css, n = 3) =>
    converted(
      `<div class="g">${[...Array(n).keys()].map(cell).join("")}</div>`,
      { css },
    ).html;
  assert.match(
    grid(".g{display:grid;grid-template-columns:repeat(3,1fr)}"),
    /^<grid-plate layout="1-1-1"><h3 slot="col-1">Part 0<\/h3><p slot="col-1">[^]*<h3 slot="col-3">/,
  );
  // a short last row keeps the columns above it
  assert.equal(
    (
      grid(".g{display:grid;grid-template-columns:repeat(3,1fr)}", 5).match(
        /layout="1-1-1"/g,
      ) || []
    ).length,
    2,
  );
  assert.match(grid(".g{display:flex}.g div{flex:1}", 2), /layout="1-1"/);
  assert.match(grid(".g div{float:left;width:50%}", 2), /layout="1-1"/);
  for (const css of [
    ".g{color:red}",
    ".g{display:flex;flex-direction:column}",
    "@media (max-width:600px){.g{display:grid;grid-template-columns:1fr 1fr}}",
  ])
    assert.ok(!grid(css).includes("grid-plate"), css);
  // Umbraco says how many of twelve columns a block takes in variables and min()
  const blocks = (span) =>
    converted(
      `<div class="g" style="--all: 12">${[0, 1].map((n) => cell(n).replace("<div>", `<div style="--mine: ${span}">`)).join("")}</div>`,
      {
        css: ".g{display:grid;grid-template-columns:repeat(var(--all),minmax(0,1fr))}.g>div{grid-column-end:span min(calc(var(--mine) * 3),var(--all))}@media (min-width:1024px){.g>div{grid-column-end:span min(var(--mine),var(--all))}}",
      },
    ).html;
  assert.ok(!blocks(12).includes("grid-plate"));
  assert.match(blocks(6), /layout="1-1"/);
  assert.equal(spanOf("span min(calc(2 * 3), 12)"), 6);
  assert.equal(spanOf("1 / span 3"), 3);
  assert.equal(spanOf("1 / 3"), 0);
  // a line of small things is not a layout
  assert.ok(
    !converted("<div class=g><span>Home</span><span>About us</span></div>", {
      css: ".g{display:flex}",
    }).html.includes("grid-plate"),
  );
});

test("columns: a row of cards becomes cards, and a copy kept for phones is dropped", () => {
  const card = (n) =>
    `<a class="c" href="/known"><img src="/${n}.jpg" alt="Picture ${n}"><h2>Card ${n}</h2><h3>Card ${n}</h3><p>${PROSE}</p><span class="c-link">See ${n}</span></a>`;
  const { html, omitted } = converted(
    `<div class="g">${card(1)}${card(2)}${card(3)}</div><div class="phone">Card 1</div><div class="phone">An answer said nowhere else</div>`,
    {
      css: ".g{display:grid;grid-template-columns:1fr 1fr 1fr}.phone{display:none}",
    },
  );
  assert.equal((html.match(/<ddd-card slot="col-/g) || []).length, 3);
  assert.match(html, /title="Card 1"[^>]*label="See 1"/);
  assert.equal(omitted.size, 1);
  assert.ok(html.includes("An answer said nowhere else"));
});

test("headings: words only styled as a heading become one", () => {
  const css =
    "body{font-size:16px}.t{font-size:2rem;font-weight:700}.s{font-size:2rem}";
  assert.equal(
    converted(`<div class="t">A title</div><p>${PROSE}</p>`, {
      css,
    }).html.split("\n")[0],
    "<h2>A title</h2>",
  );
  assert.ok(
    !converted('<div class="s">Not bold</div>', { css }).html.includes("<h"),
  );
});

test("menu: the site's own tree is kept, with a page for a heading that is not one", () => {
  const page = (url, title) => ({
    page: readPage(url, SITE),
    blueprint: { body: "main", title: "h2" },
    title,
  });
  const c = convertSite(
    [
      page("https://a.example", "Front"),
      page("https://a.example/study/apply", "Apply"),
      page("https://a.example/about", "About"),
      page("https://a.example/about/team", "Team"),
      page("https://a.example/lost", "Lost"),
    ],
    {
      platform: "unknown",
      home: "https://a.example",
      menu: null,
      sameSite: (href, base) => pageAddress(href, base),
    },
  );
  const title = (id) => (c.items.find((i) => i.id === id) || {}).title;
  assert.deepEqual(
    c.items.map((i) => [
      i.title,
      title(i.parent),
      Boolean(i.metadata.hideInMenu),
    ]),
    [
      ["Front", undefined, true],
      ["About", undefined, false],
      ["Team", "About", false],
      ["Study", undefined, false],
      ["Apply", "Study", false],
      // in the menu's first row, so it keeps its place though its page did not come over
      ["News", undefined, false],
      ["Lost", undefined, true],
    ],
  );
  assert.equal(c.sections, 2);
  assert.equal(
    c.notes.find((n) => n.what === "menu page not converted").page,
    "https://a.example/news",
  );
  assert.equal(c.footer, "<p>Lake College, 1 Shore Road</p>");
  assert.equal(c.pages.length, 5);
});

test("menu: links in a box under an item, and in columns under a heading, are under them", () => {
  const nav = `<nav class="navbar"><ul class="navbar-nav">
<li><a href="/" aria-label="Home"><i></i></a></li>
<li class="dropdown"><a href="#">Study</a><div class="dropdown-menu"><div class="row">
  <div class="col"><h5><a href="/programs">Programs overview</a></h5><div class="list"><a href="/programs/online">Online</a><a href="/coming-soon">Soon</a></div>
  <h5>Money</h5><div class="list"><a href="/fees">Fees</a></div></div>
  <div class="col"><h5><a href="/visit">Visit</a></h5></div>
</div></div></li>
<li><button>Campus</button><div><h4>Campus</h4><a href="/food">Food</a></div></li>
<li><a href="/about">About</a><div><a href="/about/team">Team</a></div></li>
<li><a href="/news">News</a> <a href="/news-feed">Feed</a></li>
</ul></nav>`;
  // a second menu, longer and flat, is not the main one
  const flat = `<nav class="navbar"><ul>${"abcdefgh"
    .split("")
    .map((x) => `<li><a href="/${x}">${x}</a></li>`)
    .join("")}</ul></nav>`;
  const html = `<html><body><header>${flat}${nav}</header><main><h2>T</h2><p>${words("w", 10)}</p></main></body></html>`;
  const page = (path) => ({
    page: readPage(`https://a.example${path}`, html),
    blueprint: { body: "main", title: "h2" },
    title: path.split("/").pop() || "Front",
  });
  const c = convertSite(
    [
      "",
      "/programs",
      "/programs/online",
      "/coming-soon",
      "/fees",
      "/visit",
      "/food",
      "/about",
      "/about/team",
      "/news",
      "/news-feed",
    ].map(page),
    {
      platform: "unknown",
      home: "https://a.example",
      menu: null,
      sameSite: (href, base) => pageAddress(href, base),
    },
  );
  const title = (id) => (c.items.find((i) => i.id === id) || {}).title;
  assert.deepEqual(
    c.items.slice(1).map((i) => [i.title, title(i.parent)]),
    [
      ["Study", undefined],
      ["programs", "Study"],
      ["online", "programs"],
      ["coming-soon", "programs"],
      ["Money", "Study"],
      ["fees", "Money"],
      ["visit", "Study"],
      ["Campus", undefined],
      ["food", "Campus"],
      ["about", undefined],
      ["team", "about"],
      ["news", undefined],
      // beside News, not under it
      ["news-feed", undefined],
    ],
  );
  assert.equal(c.sections, 3);
  assert.equal(Math.max(...c.items.map((i) => i.indent)), 2);
});

test("menu: a first row uses the menu's short names, and the page keeps its own title", () => {
  const page = (url, title) => ({
    page: readPage(url, SITE),
    blueprint: { body: "main", title: "h2" },
    title,
  });
  const c = convertSite(
    [
      page("https://a.example", "Front"),
      page("https://a.example/about", "About the College by the Lake"),
      page("https://a.example/news", "News"),
    ],
    {
      platform: "unknown",
      home: "https://a.example",
      menu: null,
      sameSite: (href, base) => pageAddress(href, base),
    },
  );
  const about = c.items.find((i) => i.slug === "about");
  assert.equal(about.title, "About");
  assert.ok(about.content.startsWith("<h2>About the College by the Lake</h2>"));
});

test("slides: words over a picture become a hero, a slideshow of them a play-list, and too many words neither", () => {
  const css =
    ".s{position:relative}.s .p{position:absolute}.b{background:url(/b.jpg) center/cover}.t{background:url(/dots.svg) center/cover}";
  const slide = (n, text = PROSE) =>
    `<div class="s"><div class="p"><img src="/${n}.jpg" alt="Pic ${n}"></div><div><h2>Slide ${n}</h2><p>${text}</p></div></div>`;
  const { html } = converted(
    `<div class="slider">${slide(1)}${slide(2)}</div>`,
    { css },
  );
  assert.match(
    html,
    /^<play-list navigation pagination><ddd-hero source="https:\/\/a.example\/1.jpg" alt="Pic 1" heading="Slide 1" fade="bottom"><p>The lake/,
  );
  assert.equal((html.match(/<ddd-hero /g) || []).length, 2);
  assert.ok(
    !converted(slide(1, PROSE.repeat(12)), { css }).html.includes("ddd-hero"),
  );
  // a tile keeps its link, and a word on a photo does not make a banner of it
  const tile = converted(`<a href="/known">${slide(3)}</a>`, { css }).html;
  assert.ok(!tile.includes("ddd-hero") && tile.includes('href="known"'));
  assert.ok(
    !converted(
      '<div class="s"><div class="p"><img src="/z.jpg" alt=""></div><p>press to zoom</p></div>',
      { css },
    ).html.includes("ddd-hero"),
  );
  assert.match(
    converted(`<section class="b"><h2>Over</h2><p>${PROSE}</p></section>`, {
      css,
    }).html,
    /^<ddd-hero source="https:\/\/a.example\/b.jpg" alt="" heading="Over"/,
  );
  assert.ok(
    !converted(`<section class="t"><p>${PROSE}</p></section>`, {
      css,
    }).html.includes("ddd-hero"),
  );
});

test("looks: a link on its own colour is a button, a drawn link gets a name, and a band is told to the theme", () => {
  const css =
    ".go{background:#fc0;color:#000}.band{background:#123456;color:#fff}";
  assert.equal(
    converted('<p><a class="go" href="/known">Go</a></p>', { css }).html,
    '<simple-cta label="Go" link="known"></simple-cta>',
  );
  assert.match(
    converted(
      '<p>Follow <a href="https://www.instagram.com/x"><svg></svg></a></p>',
    ).html,
    /<a href="https:\/\/www.instagram.com\/x">Instagram<\/a>/,
  );
  // a link an editor left empty shows nothing, so it says nothing
  assert.equal(
    converted(
      '<p>A <a href="/known">certificate</a><a href="/known" title="Diplomas"></a> and more</p>',
    ).html,
    '<p>A <a href="known">certificate</a> and more</p>',
  );
  const bands = new Set();
  const html = `<div class="band"><p>Follow us on the water</p></div><p>${PROSE.repeat(2)}</p>`;
  assert.match(
    converted(html, { css, bands }).html,
    /^<page-section bg="#123456"><p>Follow us on the water<\/p><\/page-section>/,
  );
  assert.deepEqual([...bands], ["#123456"]);
  assert.ok(!converted(html, { css }).html.includes("page-section"));
  const code = themeFor({ bands: ["#123456"] }, "custom-band-theme");
  assert.match(code, /page-section\[bg="#123456"\] \{\s+color: #ffffff;/);
  // a card on a band is not the band's colour, so its words are not either
  assert.match(code, /:is\([^)]*\):not\(ddd-card \*, ddd-hero \*\)/);
  assert.match(code, /page-section ddd-card \{\s+--ddd-theme-default-link:/);
  assert.throws(() => checkDesign({ bands: ["red"] }));
  assert.throws(() =>
    checkDesign({ logo: { src: "https://a.example/l.png", width: "1;}" } }),
  );
});

test("files: pictures and the site's own documents are found, read once, and pointed at where they went", async () => {
  const html =
    '<media-image source="https://cdn.example/a.png.webp?x=1&amp;y=2" alt="a &gt; b"></media-image>' +
    '<ddd-card slot="col-1" src="https://a.example/b.jpg" title="T"></ddd-card>' +
    '<p><a href="https://www.a.example/doc.pdf">Doc</a> <a href="https://b.example/doc.pdf">Theirs</a> <a href="about">x</a></p>' +
    '<video-player source="https://www.youtube.com/watch?v=1"></video-player>';
  const urls = filesIn([html, html], "https://a.example/");
  assert.deepEqual(urls, [
    "https://cdn.example/a.png.webp?x=1&y=2",
    "https://a.example/b.jpg",
    "https://www.a.example/doc.pdf",
  ]);
  const saved = [];
  const { places, missed } = await bringFiles(
    [
      ...urls,
      "https://a.example/copy.jpg",
      "https://a.example/no.jpg",
      "https://a.example/page.jpg",
    ],
    {
      wait: async () => {},
      allowed: (u) => !u.includes("/no."),
      fetchFile: async (u) => ({
        ok: true,
        status: 200,
        type: u.includes("page")
          ? "text/html"
          : u.includes(".pdf")
            ? "application/pdf"
            : "image/webp; q=1",
        bytes: Buffer.from(u.includes("copy") ? "https://a.example/b.jpg" : u),
      }),
      save: async (name) => {
        saved.push(name);
        return `files/${name}`;
      },
    },
  );
  assert.deepEqual(saved, ["a.webp", "b.webp", "doc.pdf"]);
  assert.equal(places.get("https://a.example/copy.jpg"), "files/b.webp");
  assert.deepEqual(
    missed.map((m) => m.reason),
    ["robots.txt", "text/html"],
  );
  const now = withFiles(html, "https://a.example/", places);
  assert.ok(now.includes('<media-image source="files/a.webp" alt="a &gt; b">'));
  assert.ok(
    now.includes('<ddd-card slot="col-1" src="files/b.webp" title="T">'),
  );
  assert.ok(
    now.includes('href="files/doc.pdf"') &&
      now.includes("https://b.example/doc.pdf"),
  );
  assert.equal(
    nameFor("https://a.example/../x/%2E%2E%2Fetc.PNG", "image/png"),
    "etc.png",
  );
  assert.equal(nameFor("https://a.example/uuid", "text/html"), "");
});

test("looks: a link beside a heading stays out of it, and a footer's row of links stays a row", () => {
  const css = ".t{font-size:32px;font-weight:700}.f li{display:inline-block}";
  assert.equal(
    converted('<div class="t">News <a href="/known">View all news</a></div>', {
      css,
    }).html,
    '<h2>News</h2>\n<p><a href="known">View all news</a></p>',
  );
  assert.equal(
    converted('<div class="t"><a href="/known">All a link</a></div>', { css })
      .html,
    '<h2><a href="known">All a link</a></h2>',
  );
  assert.equal(
    converted(
      '<ul class="f"><li><a href="/known">One</a></li><li><a href="/known">Two</a></li></ul>',
      { css, menus: true },
    ).html,
    '<p><a href="known">One</a> | <a href="known">Two</a></p>',
  );
});

test("menu: a page in the first row and under a heading too is in the first row", () => {
  const twice = SITE.replace(
    '<li><a href="/about/team">Team</a></li>',
    '<li><a href="/news">News</a></li>',
  );
  const page = (url, title) => ({
    page: readPage(url, twice),
    blueprint: { body: "main", title: "h2" },
    title,
  });
  const c = convertSite(
    [
      page("https://a.example", "Front"),
      page("https://a.example/about", "About"),
      page("https://a.example/news", "News"),
    ],
    {
      platform: "unknown",
      home: "https://a.example",
      menu: null,
      sameSite: (href, base) => pageAddress(href, base),
    },
  );
  assert.equal(c.items.find((i) => i.title === "News").parent, null);
});

test("builders: the colour of a layer behind something is what it stands on", () => {
  const css =
    ".top{position:relative}.bg{position:absolute;background:#222}.line{position:absolute;height:2px;background:#f00}.nav a{color:#fff}";
  const nav =
    '<div class="nav main-menu"><ul><li><a href="/about">About</a></li><li><a href="/news">News</a></li><li><a href="/more">More</a></li></ul></div>';
  const read = (layers) => {
    const page = readPage(
      "https://a.example",
      `<style>${css}</style><header class="top">${layers}${nav}</header><main><h2>Front</h2><p>${PROSE}</p></main>`,
    );
    return readDesign([
      {
        page,
        blueprint: { body: "main", title: "h2" },
        styleOf: cascade([readStylesheet(css)]),
      },
    ]).colors;
  };
  assert.equal(read('<div><div class="bg"></div></div>').menu, "#222222");
  assert.equal(read('<div class="line"></div>').menu, "#ffffff");
});

test("builders: hidden copies, opened text and patterns made of words are said once", () => {
  const long = "The soap is made by hand from plants that grow near the river";
  const { html } = converted(
    `<h3>Clean</h3><h3 class="ghost">Clean</h3>
    <div class="p">${"River Soap ".repeat(20)}</div>
    <div><input type="checkbox" id="t"><div>${long}...<label for="t">Show More</label></div>
    <div class="shut">${long}, and dried for a month.<label for="t">Show Less</label></div></div>
    <p class="mid">In the middle</p><p>At the side</p>`,
    {
      css: ".ghost{visibility:hidden}.p{position:absolute}.shut{display:none}.mid{text-align:center}",
    },
  );
  assert.equal(html.match(/Clean/g).length, 1);
  assert.ok(!html.includes("River Soap"));
  assert.equal(html.match(/made by hand/g).length, 1);
  assert.ok(html.includes("dried for a month"));
  assert.ok(!/Show (More|Less)/.test(html));
  assert.ok(html.includes('<p data-text-align="center">In the middle</p>'));
  assert.ok(html.includes("<p>At the side</p>"));
});

test("titles: a page is called what its site calls it, not what its browser tab says", () => {
  const nav =
    '<nav aria-label="Main"><ul><li><a href="/">Home</a></li><li><a href="/about">About</a></li><li><a href="/food">Menu</a></li></ul></nav>';
  const extra =
    '<a href="/drinks">Drinks</a> <a href="/drinks" lang="fr">Next</a> <a href="/sweets">Next</a>';
  const page = (url, tab, heading) => {
    const root = readPage(
      url,
      `<title>${tab}</title><header>${nav}</header><main><h2>${heading}</h2><p>${PROSE}</p>${extra}</main>`,
    );
    return {
      page: root,
      blueprint: { body: "main", title: "title" },
      title: tab,
    };
  };
  const c = convertSite(
    [
      page("https://a.example", "Best Soup in Town | Soup Place", "Welcome"),
      page("https://a.example/about", "Our Story | Soup Place", "Who we are"),
      page("https://a.example/food", "Food", "Food"),
      page("https://a.example/drinks", "Food", "Food"),
      page("https://a.example/sweets", "Food", "Food"),
      page("https://a.example/jobs", "Jobs | Soup Place", "Work here"),
    ],
    {
      platform: "unknown",
      home: "https://a.example",
      menu: null,
      sameSite: (href, base) => pageAddress(href, base),
    },
  );
  const title = (slug) => c.items.find((i) => i.slug === slug).title;
  assert.equal(c.title, "Soup Place");
  assert.equal(title("home"), "Home");
  assert.equal(title("about"), "About");
  assert.equal(title("food"), "Menu");
  assert.equal(title("drinks"), "Drinks");
  assert.equal(title("sweets"), "Food");
  assert.equal(c.frontTitled, false);
  const design = { colors: {}, fonts: {} };
  assert.match(
    themeFor(design, "custom-a-theme", { frontTitle: false }),
    /:host\(\[front\]:not\(\[edit-mode\]\)\) site-active-title/,
  );
  assert.ok(!themeFor(design, "custom-a-theme").includes("front:"));
});

test("crawl: pages for a visitor's account are not pages of the site", () => {
  for (const p of ["m/create-account", "m/orders", "forgot-password"])
    assert.equal(pageAddress(`https://a.example/${p}`), "", p);
  assert.ok(pageAddress("https://a.example/orders-of-magnitude"));
});

test("layout: things one grid places by a distance are side by side, and a foot copied into pages is the foot", () => {
  const css =
    ".m{display:grid}.a{position:relative;grid-area:1 / 1 / 2 / 2;left:500px;width:400px}.b{position:relative;grid-area:1 / 1 / 2 / 2;left:0px;width:400px}.c{position:relative;grid-area:2 / 1 / 3 / 2;left:0px;width:900px}";
  const { html } = converted(
    `<div class="m"><div class="a"><p>${PROSE} right</p></div><div class="b"><p>${PROSE} left</p></div><div class="c"><p>${PROSE} below</p></div></div>`,
    { css },
  );
  assert.match(html, /^<grid-plate layout="1-1">/);
  assert.ok(html.indexOf(" left") < html.indexOf(" right"));
  assert.ok(html.indexOf(" right") < html.indexOf("</grid-plate>"));
  assert.ok(html.indexOf("</grid-plate>") < html.indexOf(" below"));

  const page = (url, hours) => ({
    page: readPage(
      url,
      `<main><h2>${url.slice(-3)}</h2><p>${PROSE} ${PROSE}</p><div><p>12 Lake Road, open every day ${hours}, call 555 0100</p></div></main>`,
    ),
    blueprint: { body: "main", title: "h2" },
    title: url.slice(-3),
  });
  const pages = [
    page("https://a.example", "9 to 5"),
    page("https://a.example/one", "9 to 5"),
    page("https://a.example/two", "9 to 6"),
  ];
  const closing = closingOf([...pages].reverse(), "https://a.example");
  assert.equal(closing.size, 3);
  const c = convertSite(pages, {
    platform: "unknown",
    home: "https://a.example",
    menu: null,
    sameSite: (href, base) => pageAddress(href, base),
    closing,
  });
  assert.ok(c.footer.includes("12 Lake Road"));
  assert.ok(c.items.every((i) => !i.content.includes("Lake Road")));
  assert.equal(closingOf(pages.slice(0, 2), "https://a.example").size, 0);
  // a page with hardly anything else keeps what it has
  const few = readPage(
    "https://a.example/few",
    "<main><section><h2>Menu</h2><div><p>12 Lake Road, open every day 9 to 5, call 555 0100</p></div></section></main>",
  );
  const last = closingOf(
    [
      ...pages,
      { page: few, blueprint: { body: "main", title: "h2" }, title: "Menu" },
    ],
    "https://a.example",
  ).get("https://a.example/few");
  assert.ok(last && !textOf(last).includes("Menu"));
});

test("pictures: a small one stays small, drawings between badges are left out, and a file name is not alt text", () => {
  const img = (n, alt, width = 120) =>
    `<div><img src="/${n}.png" alt="${alt}" width="${width}" height="100"></div>`;
  const root = readPage(
    "https://a.example",
    `<main><h2>Front</h2><p>${PROSE}</p>${img("solo", "A tomato on a table")}<p>${PROSE}</p><section>${img("b1", "Best_Of_2019.jpg")}${img("doodle", "")}${img("b2", "Winner of 2020")}${img("b3", "unnamed.png")}</section>${img("wide", "", 900)}</main>`,
  );
  const c = convertSite(
    [
      {
        page: root,
        blueprint: { body: "main", title: "h2" },
        title: "Front",
        styleOf: cascade([]),
      },
    ],
    {
      platform: "unknown",
      home: "https://a.example",
      menu: null,
      sameSite: (href, base) => pageAddress(href, base),
    },
  );
  const html = c.items[0].content;
  assert.match(html, /solo\.png"[^>]*size="small"/);
  assert.match(
    html,
    /<grid-plate layout="1-1-1">(<media-image slot="col-\d"[^>]* data-width="25"[^>]*><\/media-image>){3}/,
  );
  assert.ok(html.includes('alt="Best Of 2019"'));
  assert.ok(!html.includes("doodle") && !html.includes("unnamed"));
  assert.ok(html.includes("wide.png"));
  assert.ok(c.notes.some((n) => n.kind === "decoration"));
});

test("command: --site makes a site, with a matched theme or the one asked for, and --design carries a look over", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hax-blueprint-site-"));
  const asked = [];
  const run = async (args, cwd) => {
    asked.push(args.slice(0, 2).join(" "));
    if (args[1] === "node:delete" || args[1] === "site:items-import") return;
    const at = path.join(cwd, args[1]);
    fs.mkdirSync(path.join(at, "custom", "src"), { recursive: true });
    fs.writeFileSync(path.join(at, "custom", "src", "custom.js"), "");
    fs.writeFileSync(
      path.join(at, "site.json"),
      JSON.stringify({
        title: "x",
        metadata: { theme: { element: "clean-one" } },
      }),
    );
  };
  const convert = (options) =>
    runBlueprint(
      {
        arguments: { action: "convert", target: "https://one.example/" },
        options,
      },
      dir,
      {
        ...serve(wordpress("one.example", "Lake")),
        wait: async () => {},
        run,
        fetchFile: async (u) => ({
          ok: true,
          status: 200,
          type: "image/svg+xml",
          bytes: Buffer.from("<svg/>"),
        }),
        fileSaver: async () => async () => {
          throw new Error("svg is not accepted");
        },
        saveRegion: async (at, region, html) => {
          saved.push([path.basename(at), region, html]);
        },
      },
    );
  const saved = [];
  await convert({ site: "lake", design: "brand.json" });
  assert.deepEqual(asked, [
    "site lake",
    "site node:delete",
    "site site:items-import",
  ]);
  const site = (name) =>
    JSON.parse(fs.readFileSync(path.join(dir, name, "site.json"), "utf8"));
  assert.equal(site("lake").metadata.theme.element, "custom-lake-theme");
  const built = (name) =>
    fs.readFileSync(path.join(dir, name, "custom/build/custom.es6.js"), "utf8");
  assert.match(built("lake"), /custom-lake-theme/);
  // the file is written once, and is what counts from then on
  const file = path.join(dir, "brand.json");
  const brand = JSON.parse(fs.readFileSync(file, "utf8"));
  brand.colors.menu = "#123456";
  fs.writeFileSync(file, JSON.stringify(brand));
  await convert({ site: "pond", design: "brand.json" });
  assert.match(built("pond"), /--matched-nav-bg: #123456/);
  await convert({ site: "sea", theme: "polaris-flex-theme" });
  assert.equal(site("sea").metadata.theme.element, "clean-one");
  assert.ok(!fs.existsSync(path.join(dir, "sea", "custom/build")));
  await assert.rejects(convert({ site: "sea" }), /sea/);
  await assert.rejects(convert({ site: "../up" }), /name/);
  fs.writeFileSync(file, '{"colors":{"text":"red"}}');
  await assert.rejects(convert({ design: "brand.json" }), /colors\.text/);
  fs.rmSync(dir, { recursive: true });
});

test("the shipped library holds selectors that parse, on platforms the scan can name, and no site's words", () => {
  const read = (f) =>
    JSON.parse(
      fs.readFileSync(
        new URL(`../../src/lib/blueprint/${f}`, import.meta.url),
        "utf8",
      ),
    );
  const library = read("library.json");
  const platforms = new Set(
    read("seed-sites.json").sites.map((s) => s.platform),
  );
  assert.ok(library.length > 0);
  assert.equal(new Set(library.map((b) => b.id)).size, library.length);
  const page = parseHtml("<p>x</p>");
  for (const b of library) {
    assert.ok(platforms.has(b.platform), b.id);
    assert.ok(isSpecific(b.body), b.id);
    for (const [k, v] of Object.entries(b)) {
      assert.ok(
        ["id", "platform", "type", "body", "title", "menu"].includes(k),
        `${b.id} ${k}`,
      );
      if (["body", "title", "menu"].includes(k)) selectOne(page, v);
    }
  }
});

test("css: escaped names and rules inside rules are read", () => {
  const root = parseHtml(
    '<main><div class="md:it\'s w-1/2">a</div><p class="lead">b <b>c</b></p></main>',
  );
  const styleOf = cascade([
    readStylesheet(
      ".md\\:it\\'s{color:#010101}.w-1\\/2{width:50%}.lead{color:#020202;& b{color:#030303}}main{color:#040404}",
    ),
  ]);
  const [div] = selectAll(root, "div");
  assert.equal(styleOf(div).get("color"), "#010101");
  assert.equal(styleOf(div).get("width"), "50%");
  assert.equal(styleOf(selectOne(root, "p")).get("color"), "#020202");
  assert.equal(styleOf(selectOne(root, "b")).get("color"), "#030303");
  assert.equal(styleOf(selectOne(root, "main")).get("color"), "#040404");
});

test("menu: rows of boxes, panels written elsewhere, and what is not the menu", () => {
  const link = (x) => `<a href="/${x}">${x}</a>`;
  const labels = (html, inSite) => {
    const root = parseHtml(`<body class="has-footer">${html}</body>`);
    const nav = mainMenu(root, null, inSite ? { inSite } : {});
    return nav && nav.children.filter((c) => c.tag).map((c) => textOf(c));
  };
  assert.deepEqual(
    labels(
      `<header><nav><div>${["One", "Two", "Three", "Four"].map(link).join("")}</div></nav></header>`,
    ),
    ["One", "Two", "Three", "Four"],
  );
  // a list of languages, and a menu that leads away
  assert.equal(
    labels(
      `<header><nav class="main-menu"><ul>${["en", "fr", "es", "de"].map((l) => `<li><a href="/${l}" lang="${l}">${l}</a></li>`).join("")}</ul></nav></header>`,
    ),
    null,
  );
  assert.equal(
    labels(
      `<header><nav class="main-menu"><ul>${["a", "b", "c", "d"].map((l) => `<li><a href="https://${l}.example">${l}</a></li>`).join("")}</ul></nav></header>`,
      () => false,
    ),
    null,
  );
  // each item opens a box that is written after the menu
  const root = parseHtml(
    `<body><header><nav class="main-menu"><ul>${["A", "B", "C"].map((x) => `<li><a href="#" aria-controls="p${x}">${x}</a></li>`).join("")}</ul></nav>
    ${["A", "B", "C"].map((x) => `<div id="p${x}">${link(`${x}1`)}${link(`${x}2`)}</div>`).join("")}</header></body>`,
  );
  const nav = mainMenu(root, null, { inSite: () => true });
  assert.equal(selectAll(nav, "li")[1].children.length, 2);
  assert.match(textOf(selectAll(nav, "li")[1]), /B1/);
});

test("convert: a banner is a film, a painted box or a picture behind words, and a portrait is not one", () => {
  const css =
    ".under{position:absolute}.on{position:relative}.face{width:4rem;height:4rem;background-size:cover}.big{background-size:cover}";
  const hero = (html) => converted(html, { css }).html;
  assert.match(
    hero(
      `<header><h2 class="on">Over it</h2><div class="under"><video autoplay loop muted src="/a.mp4"></video></div><p class="on">${PROSE}</p></header>`,
    ),
    /^<ddd-hero source="https:\/\/a.example\/a.mp4"[^>]* heading="Over it"/,
  );
  assert.match(
    hero(
      `<section class="big" style="background-image:url(/b.jpg)"><h2>Here</h2><p>${PROSE}</p></section>`,
    ),
    /^<ddd-hero source="https:\/\/a.example\/b.jpg"/,
  );
  const face = hero(
    `<div><div class="face" style="background-image:url(/me.jpg)"></div><div><h2>Ann</h2><p>${PROSE}</p></div></div>`,
  );
  assert.ok(!face.includes("ddd-hero"));
  assert.match(face, /<media-image source="[^"]*me.jpg"[^>]* size="small"/);
  assert.ok(
    !hero(`<p>${PROSE}</p><img src="/play-button.png" alt="Play">`).includes(
      "play-button",
    ),
  );
  assert.ok(!hero(`<p>${PROSE}</p><div>Scroll down</div>`).includes("Scroll"));
});

test("convert: icons stay small, and one drawn twice is there once", () => {
  const { html } = converted(
    `<p>${PROSE}</p><a href="/known"><img src="/green/cap.png" alt="Cap"><img src="/blue/cap.png" alt="Cap"></a><img class="i" src="/c.png" alt="Mark"><img src="/site-icons/pin.png" alt="Pin"><img src="/lake.jpg" alt="Lake">`,
    { css: ".i{width:48px}" },
  );
  assert.equal(html.match(/cap\.png/g).length, 1);
  assert.match(html, /c\.png" alt="Mark" size="small"/);
  assert.match(html, /pin\.png" alt="Pin" size="small"/);
  assert.ok(!/lake\.jpg"[^>]*size=/.test(html));
});

test("scan: a page sent compressed without saying so is unpacked, and a copy kept garbled is read again", async () => {
  const text = `<p>${PROSE} Déjà vu</p>`.repeat(20);
  for (const bytes of [
    Buffer.from(text),
    zlib.gzipSync(text),
    zlib.brotliCompressSync(text),
  ])
    assert.equal(readable(bytes, "text/html; charset=utf-8"), text);
  assert.equal(
    readable(Buffer.from([0x63, 0xe9]), "text/html; charset=iso-8859-1"),
    "cé",
  );
  assert.equal(
    readable(Buffer.from("plain"), "text/html; charset=nonsense"),
    "plain",
  );
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hax-blueprint-kept-"));
  const at = new URL("https://a.example/");
  const answer = (said) => async () => ({ ok: true, text: said });
  const was = pageCache(dir, at, answer(zlib.gzipSync(text).toString("utf8")));
  await was(at.href);
  was.flush();
  const now = pageCache(dir, at, answer(text));
  assert.equal(now.has(at.href), false);
  assert.equal((await now(at.href)).text, text);
  assert.equal(now.has(at.href), true);
  fs.rmSync(dir, { recursive: true });
});

test("menu: the headings of a page and another site's drop-downs are not the menu", () => {
  const li = (href, text, more = "") =>
    `<li><a href="${href}">${text}</a>${more}</li>`;
  const inSite = (a) => /^\//.test(a.attrs.get("href") || "");
  const labels = (html) => {
    const nav = mainMenu(parseHtml(`<body>${html}</body>`), null, { inSite });
    return nav && selectAll(nav, "li").map((x) => textOf(x));
  };
  const names = ["One", "Two", "Three", "Four"];
  const own = `<nav class="tabs"><ul>${names.map((x) => li(`/${x}`, x)).join("")}</ul></nav>`;
  const above = (one) =>
    `<nav class="main-nav"><ul>${["A", "B", "C"].map(one).join("")}</ul></nav>`;
  assert.deepEqual(labels(above((x) => li(`#${x}`, x)) + own), names);
  const away = `<ul>${li("https://b.example/x", "x")}${li("https://b.example/y", "y")}</ul>`;
  assert.deepEqual(labels(above((x) => li("#", x, away)) + own), names);
});

test("columns: widths a browser works out, columns that grow, and a grid with a heading and a link in it", () => {
  assert.equal(sumOf("calc(4 / 12 * 100%)").toFixed(3), "0.333");
  assert.equal(sumOf("calc(100% - 300px)"), 0.75);
  assert.equal(sumOf("calc((100% - 120px) / 2)").toFixed(2), "0.45");
  assert.equal(sumOf("calc(var(--x) * 2)"), null);
  assert.equal(sumOf("calc(1px"), null);
  const layout = (html, css) =>
    (/<grid-plate layout="([^"]+)"/.exec(converted(html, { css }).html) ||
      [])[1];
  const three = `<div class="row">${`<div class="col"><p>${PROSE}</p></div>`.repeat(3)}</div>`;
  const row = ".row{display:flex;flex-wrap:wrap}";
  assert.equal(
    layout(three, `${row}.col{flex:0 0 calc(4 / 12 * 100%)}`),
    "1-1-1",
  );
  assert.equal(layout(three, `${row}.col{flex:1 0 0%;width:100%}`), "1-1-1");
  // few words, in a place measured out for them
  assert.equal(
    layout(
      `<div class="row">${'<div class="col"><p>16K</p><p>Students</p></div>'.repeat(4)}</div>`,
      `${row}.col{width:25%}`,
    ),
    "1-1-1-1",
  );
  assert.equal(
    layout(
      `<div class="g"><h2 class="all">New</h2>${`<div><p>${PROSE}</p></div>`.repeat(4)}<a href="/known">More</a></div>`,
      ".g{display:grid;grid-template-columns:repeat(4,1fr)}.all{grid-column:1/-1}",
    ),
    "1-1-1-1",
  );
  // half of a row that is only painted
  const { html } = converted(
    `<div class="row"><div class="a"><h2>Studio</h2><p>${PROSE}</p></div><div class="b"></div></div>`,
    {
      css: ".row{display:flex}.a{width:33.3%}.b{width:66.6%;background-image:url(/s.jpg);background-size:cover}",
    },
  );
  assert.match(html, /^<grid-plate layout="1-2">/);
  assert.match(html, /<media-image slot="col-2" source="[^"]*s\.jpg"/);
});

test("columns: an icon keeps its size in one, and icons over words are not cards", () => {
  const { html } = converted(
    `<div class="row">${["a", "b", "c"].map((x) => `<div class="col"><img class="i" src="/${x}.png" alt="${x}"><h3>${x}</h3><p>${PROSE}</p></div>`).join("")}</div>`,
    { css: ".row{display:flex}.col{width:33.3%}.i{width:64px}" },
  );
  assert.ok(!html.includes("ddd-card"));
  assert.equal(html.match(/size="small" data-width="25"/g).length, 3);
});

test("banners: glass over a picture is kept, a fade to nothing is not glass, and a photograph is not laid on another", () => {
  const css = (glass) =>
    `.h{position:relative}.p,.g{position:absolute}.t{position:relative}.g{${glass}}`;
  const fade = (glass) =>
    (/fade="(\w+)"/.exec(
      converted(
        `<div class="h"><div class="p"><img src="/a.jpg" alt=""></div><div class="g"></div><div class="t"><h2>Over</h2><p>${PROSE}</p></div></div>`,
        { css: css(glass) },
      ).html,
    ) || [])[1];
  assert.equal(fade("background-color:rgba(0,30,68,.7)"), "blue");
  assert.equal(fade("background-color:rgba(0,0,0,.5)"), "bottom");
  assert.equal(
    fade("background-image:linear-gradient(90deg,#0000 30%,#0019318c)"),
    "bottom",
  );
  const two = (top) =>
    converted(
      `<div class="h"><div class="p"><img src="/a.jpg" alt=""></div><div class="t"><img src="/${top}" alt=""></div></div>`,
      { css: css("") },
    ).html;
  assert.match(two("letters.png"), /<ddd-hero[^>]*><media-image/);
  assert.ok(!two("b.jpg").includes("ddd-hero"));
});

test("accordions: ones made by hand, ones that name no panel, and links that open something", () => {
  const heads = (one) =>
    [
      ...converted(["Algeria", "Bahrain"].map(one).join("")).html.matchAll(
        /<a11y-collapse[^>]* heading="([^"]*)"/g,
      ),
    ].map((m) => m[1]);
  const both = ["Algeria", "Bahrain"];
  const text = `<p>${PROSE}</p>`;
  assert.deepEqual(
    heads(
      (x) =>
        `<div class="collapsible-item"><h3>${x}</h3><div>${text}</div></div>`,
    ),
    both,
  );
  assert.deepEqual(
    heads(
      (x) =>
        `<section><p class="accordion-title">${x}</p><a href="#${x}">Toggle More Info</a><div id="${x}">${text}</div></section>`,
    ),
    both,
  );
  assert.deepEqual(
    heads(
      (x) =>
        `<div><h3><button aria-expanded="false">${x} +</button></h3><div>${text}</div></div>`,
    ),
    both,
  );
  assert.deepEqual(
    heads(
      (x) =>
        `<div><div><a href="#${x}" aria-expanded="false" aria-controls="${x}">${x}</a></div><div id="${x}">${text}</div></div>`,
    ),
    both,
  );
  // a title and its words are not an accordion because there are two of them
  assert.deepEqual(
    heads((x) => `<div><h3>${x}</h3><div>${text}</div></div>`),
    [],
  );
});

test("files: a banner whose picture is gone is words again", () => {
  const hero = (more) =>
    `<ddd-hero${more} source="https://a.example/x?a=1&amp;b=2" alt="" heading="Hi"><p>There</p></ddd-hero>`;
  const lost = new Set(["https://a.example/x?a=1&b=2"]);
  assert.equal(withoutLost(hero(""), lost), "<h2>Hi</h2><p>There</p>");
  assert.equal(
    withoutLost(hero(' slot="col-1"'), lost),
    '<div slot="col-1"><h2>Hi</h2><p>There</p></div>',
  );
  assert.equal(withoutLost(hero(""), new Set()), hero(""));
});

test("scan: a page whose pictures' addresses stop working is read again, once", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hax-blueprint-old-"));
  const at = new URL("https://a.example/");
  const text =
    '<img src="https://lh7-us.googleusercontent.com/sitesv-images-rt/abc=w1280">';
  fs.writeFileSync(
    path.join(dir, "a.example.json.gz"),
    zlib.gzipSync(JSON.stringify({ [at.href]: { ok: true, text } })),
  );
  let asked = 0;
  const cache = pageCache(dir, at, async () => {
    asked++;
    return { ok: true, text };
  });
  await cache(at.href);
  await cache(at.href);
  assert.equal(asked, 1);
  fs.rmSync(dir, { recursive: true });
});

test("a page that nests without end is read, not a stack overflow", () => {
  const root = parseHtml("<i>".repeat(50000) + "deep");
  assert.equal(textOf(root), "deep");
  assert.equal(find(root, () => true).length, 50000);
});

test("hostile pages and selectors do not stall the readers", () => {
  const timed = (name, run) => {
    const start = performance.now();
    run();
    assert.ok(performance.now() - start < 3000, name);
  };
  timed("close tags that close nothing", () =>
    parseHtml("<b>".repeat(40000) + "</z>".repeat(40000)),
  );
  const nested = parseHtml("<div>".repeat(200) + "<p>x</p>");
  timed("a long descendant selector", () =>
    assert.equal(
      matches(
        find(nested, (n) => n.tag === "p")[0],
        readSelector(".none " + "div ".repeat(60) + "p"),
      ),
      false,
    ),
  );
  const row = parseHtml("<div>" + "<i></i>".repeat(5000) + "<p>x</p></div>");
  timed("a sibling selector over many siblings", () =>
    assert.equal(
      matches(
        find(row, (n) => n.tag === "p")[0],
        readSelector("b ~ i ~ i ~ p"),
      ),
      false,
    ),
  );
});

test("selectors tie elements the way CSS does", () => {
  const root = parseHtml(
    "<main><h2>a</h2>text<p class='x'><b>1</b></p><p class='y'><b>2</b></p></main>",
  );
  const picks = (selector) =>
    find(root, (n) => matches(n, readSelector(selector))).map((n) => textOf(n));
  assert.deepEqual(picks("main b"), ["1", "2"]);
  assert.deepEqual(picks("main > b"), []);
  assert.deepEqual(picks("h2 + p b"), ["1"]);
  assert.deepEqual(picks("h2 ~ p > b"), ["1", "2"]);
  assert.deepEqual(picks("p.x ~ p"), ["2"]);
  assert.deepEqual(picks("p ~ h2"), []);
});

test("convert: a link in a sentence stays in it, however it is drawn", () => {
  const css = ".b{background-color:#003366;color:#fff;display:inline-block}";
  const link = '<a class="b" href="/known">Reading Room</a>';
  const inText = converted(
    `<p>Before you ask, look for it in the ${link}.</p>`,
    { css },
  ).html;
  assert.ok(!inText.includes("simple-cta"));
  assert.match(inText, /in the <a [^>]*>Reading Room<\/a>\./);
  assert.match(
    converted(`<p>${PROSE}</p><p>${link}</p>`, { css }).html,
    /<simple-cta label="Reading Room"/,
  );
});

test("columns: never more than four in a grid, and lists the browser pours into columns", () => {
  const css = (n) => `.row{display:flex}.col{width:${100 / n}%}`;
  const grids = (n) =>
    [
      ...converted(
        `<div class="row">${`<div class="col"><p>${PROSE}</p></div>`.repeat(n)}</div>`,
        { css: css(n) },
      ).html.matchAll(/<grid-plate layout="([^"]+)"/g),
    ].map((m) => m[1]);
  assert.deepEqual(grids(4), ["1-1-1-1"]);
  assert.deepEqual(grids(5), ["1-1-1", "1-1-1"]);
  assert.deepEqual(grids(6), ["1-1-1", "1-1-1"]);
  const { html } = converted(
    `<p>${PROSE}</p><ul class="l">${Array.from({ length: 10 }, (_, i) => `<li>Item ${i}</li>`).join("")}</ul>`,
    { css: ".l{column-count:3}" },
  );
  assert.match(
    html,
    /<grid-plate layout="1-1-1"><ul slot="col-1"><li>Item 0<\/li>(<li>Item \d<\/li>){3}<\/ul><ul slot="col-2">/,
  );
});

test("pictures: a filler over a painted tile, an address with brackets, and several laid on each other", () => {
  const css =
    ".row{display:flex}.col{width:50%}.h{height:600px;background-image:url(/a%20\\(1\\).webp),radial-gradient(#000,#111);background-size:cover,auto;background-repeat:no-repeat,repeat}";
  const tiles = converted(
    `<div class="row">${["x", "y"].map((n) => `<div class="col"><div style="background-image:url(/${n}.jpg)"><img src="/transparent_filler.png" alt="Blank Filler"></div><h2>${n}</h2></div>`).join("")}</div>`,
    { css },
  ).html;
  assert.match(tiles, /source="[^"]*\/x\.jpg"/);
  assert.ok(!tiles.includes("filler"));
  const long = `<section class="h"><h2>Homes</h2>${Array.from({ length: 12 }, (_, i) => `<p>${i} ${PROSE}</p>`).join("")}</section>`;
  // too much to stand on the picture: the title does, the rest is under it
  assert.match(
    converted(long, { css }).html,
    /^<ddd-hero source="https:\/\/a\.example\/a%20\(1\)\.webp"[^>]* heading="Homes"[^>]*><\/ddd-hero>\s*<p>/,
  );
});

test("leftovers: SharePoint's own lists become lists of links, its picture library goes, a table of content stays", () => {
  const table = (heads, cells) =>
    converted(
      `<p>${PROSE}</p><table class="ms-listviewtable"><tr>${heads.map((h) => `<th>${h}</th>`).join("")}</tr><tr>${cells.map((c) => `<td>${c}</td>`).join("")}</tr></table>`,
    ).html;
  const list = table(
    ["Title", "WebsiteLink", "Description", "SlideOrder"],
    [
      '<a href="/_layouts/15/listform.aspx?ID=2">Parks</a>',
      '<a href="https://parks.example/">parks.example</a>',
      "Trails & lakes",
      "7",
    ],
  );
  assert.doesNotMatch(list, /<table|_layouts|7/);
  assert.match(
    list,
    /<li><a href="https:\/\/parks\.example\/">Parks<\/a><br>Trails &amp; lakes<\/li>/,
  );
  assert.doesNotMatch(
    table(["Name", "Picture Size"], ["slide1", "10 x 20"]),
    /<table|slide1/,
  );
  assert.match(table(["Meeting date", "Title"], ["a", "b"]), /<table/);
});

test("accordions: a question in a paragraph, named the way FAQs are", () => {
  const one = (x) =>
    `<div class="faq_item_wrapper"><div class="faq_question"><p>${x}</p></div><div class="faq_answer"><p>${PROSE}</p></div></div>`;
  assert.equal(
    converted(one("Breakfast") + one("Lunch")).html.match(/<a11y-collapse /g)
      .length,
    2,
  );
});

test("design: a logo drawn in the page is not replaced by the next picture", () => {
  const read = (logo) => {
    const root = parseHtml(
      `<body><header><a href="/">${logo}</a><a href="/news"><img src="/thumb.jpg" alt="News"></a></header><main><p>${PROSE}</p></main></body>`,
    );
    return readDesign([
      {
        page: { url: "https://a.example/", root },
        blueprint: { body: "main" },
        styleOf: cascade([]),
      },
    ]);
  };
  assert.equal(read("<svg></svg>").logo, undefined);
  assert.equal(
    read('<img src="/logo.png" alt="A">').logo.src,
    "https://a.example/logo.png",
  );
});

test("tables: a list with nothing in it is left out, and one with rows is kept", () => {
  const head =
    "<thead><tr><th>Location</th><th>Start Time</th><th>Title</th></tr></thead>";
  const convert = (rows) =>
    converted(`<p>${PROSE}</p><table>${head}${rows}</table>`).html;
  assert.doesNotMatch(convert(""), /<table/);
  assert.match(
    converted(
      `<p>${PROSE}</p><table><thead><tr><th><a href="https://b.example/">Book a visit</a></th><th>Call us</th></tr></thead></table>`,
    ).html,
    /Book a visit/,
  );
  assert.match(
    convert("<tbody><tr><td>Hall</td><td>Noon</td><td>Fair</td></tr></tbody>"),
    /<table[\s\S]*Hall/,
  );
});
