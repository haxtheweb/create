// Fingerprinting: which pages of a site were made by the same template, and where that template puts its title, body
// and menu. All of it is counting; nothing here calls a model.
//   1. Comparing a site's pages shows what repeats (the theme) and what changes (each page's own content).
//   2. A page is reduced to the theme's part of its layout: containers with their names, down to where the content
//      starts. What is inside the content is the page's, not the template's, so it does not split templates.
//   3. Pages with a close enough layout are one template. A page type the platform prints on <body> settles it.
//   4. A body is a container that holds nearly all of each page's own content and little of the theme. A stored
//      blueprint, the comparison of pages and the platform's habit each propose one; every proposal is measured the
//      same way on the pages themselves, and the tightest that fits wins. A template none fits gets a short brief.
import {
  classesOf,
  decode,
  escText,
  find,
  parseHtml,
  selectAll,
  selectOne,
  textOf,
  walk,
} from "./html.js";

const LAYOUT = new Set(
  "body header nav main article aside section footer div form".split(" "),
);
// a custom element (its name has a dash) holds other things as often as a div does
const isLayout = (tag) => LAYOUT.has(tag) || tag.includes("-");
const CONTENT = new Set(
  "p h1 h2 h3 h4 h5 h6 ul ol dl table figure blockquote pre picture img video audio iframe details a span".split(
    " ",
  ),
);
const SKIP = new Set("script style template svg head link meta".split(" "));
const STATE =
  /^(js|is|has|no)-|^(active|open|opened|closed|show|hide|hidden|visible|current|selected|loaded|loading|lazy.*|first|last|odd|even|clearfix|animated)$/i;
export const SAME_TEMPLATE = 0.7;
// a body has to hold this much of a page's own content; less, and an import would lose some without saying so
export const HOLDS = 0.9;
// and it has to do so on this share of a template's pages
export const FITS = 0.8;
// no more than this share of a body may be text the whole site repeats; more, and it is the theme, not a body
export const EXTRA = 0.5;

// fewer characters than this is a heading at most: nothing was found on that page
export const BLANK = 25;

const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const round = (n) => Math.round(n * 100) / 100;
const norm = (s) => decode(s).replace(/\s+/g, " ").trim();

/** A class name without what changes per page or per build: numbers become #, generated names are dropped (""). */
export function stableClass(name) {
  if (STATE.test(name) || name.length > 60 || /[^\w-]/.test(name)) return "";
  const s = name.replace(/\d+/g, "#");
  if ((s.match(/#/g) || []).length > 1) return ""; // css-1q2w3e, comp-l5x9
  // css-modules and styled-components: a short tail mixing upper and lower case
  if (
    /(^|[-_])(?=[A-Za-z]*[a-z][A-Z])[A-Za-z#]{5,8}$/.test(s) &&
    /__|--|^sc-/.test(s)
  )
    return "";
  if (/_(?=\w*[A-Z\d])[A-Za-z\d]{4}$/.test(name)) return ""; // title_Kdtz
  return s;
}
const stableId = (n) => {
  const id = n.attrs.get("id") || "";
  return /^[A-Za-z][A-Za-z_-]{1,40}$/.test(id) ? id : "";
};
/** The names a container goes by in a layout: its id and classes, less the ones in `rare`. */
function namesOf(n, rare) {
  const id = stableId(n);
  const classes = [...new Set(classesOf(n).map(stableClass).filter(Boolean))];
  return {
    id: id && !rare.has(`#${id}`) ? id : "",
    classes: classes.filter((c) => !rare.has(`.${c}`)).sort(byText),
  };
}
function labelOf(n, rare) {
  if (n.tag === "body") return "body"; // its classes are read as the page type instead
  const { id, classes } = namesOf(n, rare);
  return (
    n.tag +
    (id ? `#${id}` : "") +
    classes
      .slice(0, 4)
      .map((c) => `.${c}`)
      .join("")
  );
}

/** FNV-1a over UTF-8 bytes, twice with different seeds: 16 hex digits. */
export function hashOf(text) {
  const bytes = new TextEncoder().encode(text);
  const run = (h) => {
    for (const b of bytes) h = Math.imul(h ^ b, 16777619) >>> 0;
    return h.toString(16).padStart(8, "0");
  };
  return run(2166136261) + run(3735928559);
}

const MEDIA = new Set(["img", "video", "iframe"]);
const isNav = (n) => n.tag === "nav" || n.attrs.get("role") === "navigation";
const mediaKey = (n) => `${n.tag} ${n.attrs.get("src") || ""}`;

/** Text (and media) that repeats across a site's pages: the theme. */
export function chromeText(pages, share = 0.4) {
  const seen = new Map();
  for (const p of pages) {
    const mine = new Set();
    const go = (n) => {
      for (const c of n.children)
        if (typeof c === "string") {
          const t = norm(c);
          if (t) mine.add(t);
        } else if (!SKIP.has(c.tag)) {
          if (MEDIA.has(c.tag)) mine.add(mediaKey(c));
          go(c);
        }
    };
    go(p.body);
    for (const t of mine) seen.set(t, (seen.get(t) || 0) + 1);
  }
  const least = Math.max(2, Math.ceil(pages.length * share));
  return new Set([...seen].filter(([, n]) => n >= least).map(([t]) => t));
}

/**
 * Measure every container of a page once: how much of what it holds is the page's own, and how much the site
 * repeats. The page's title is neither: a body need not hold it. Navigation and the site's footer are the site's
 * however much they change from one section (or language) to the next, so nothing in them counts as the page's own.
 * Kept as page.sizes, a Map of node to [own, repeated].
 */
function sizeUp(page, chrome) {
  const sizes = new Map();
  const title = page.title;
  const go = (n, ofSite, inBody) => {
    let own = 0;
    let rep = 0;
    for (const c of n.children)
      if (typeof c === "string") {
        const t = norm(c);
        if (!t) continue;
        if (ofSite || chrome.has(t)) rep += t.length;
        else if (!(t.length > 3 && title.includes(t))) own += t.length;
      } else if (!SKIP.has(c.tag)) {
        const [o, r] = go(
          c,
          // a footer inside an article is the article's
          ofSite || isNav(c) || (c.tag === "footer" && !inBody),
          inBody || c.tag === "main" || c.tag === "article",
        );
        own += o;
        rep += r;
        if (MEDIA.has(c.tag)) {
          if (ofSite || chrome.has(mediaKey(c))) rep += 20;
          else own += 20;
        }
      }
    sizes.set(n, [own, rep]);
    return [own, rep];
  };
  go(page.body, false, false);
  page.sizes = sizes;
}
const ownOf = (page, n) => (page.sizes.get(n) || [0, 0])[0];

/** Names only one page of a site uses (a page's own id on its wrapper): they describe the page, not a template. */
export function rareNames(pages) {
  const seen = new Map();
  for (const p of pages) {
    const mine = new Set();
    walk(p.body, (n) => {
      if (SKIP.has(n.tag)) return false;
      if (!isLayout(n.tag)) return true;
      const id = stableId(n);
      if (id) mine.add(`#${id}`);
      for (const c of classesOf(n)) {
        const s = stableClass(c);
        if (s) mine.add(`.${s}`);
      }
      return true;
    });
    for (const k of mine) seen.set(k, (seen.get(k) || 0) + 1);
  }
  // with only a few pages, once is not rare
  if (pages.length < 5) return new Set();
  return new Set([...seen].filter(([, n]) => n === 1).map(([k]) => k));
}

/**
 * The layout of a page as { steps: Map(step -> weight), hash }. A step is a container and the two around it. Only
 * the theme's part is followed: a container holding nothing the site repeats is content, and is not looked into.
 */
export function layoutOf(page, rare = new Set()) {
  const steps = new Map();
  const go = (n, trail, depth) => {
    for (const c of n.children) {
      if (typeof c === "string" || SKIP.has(c.tag)) continue;
      if (!isLayout(c.tag)) {
        if (!CONTENT.has(c.tag)) go(c, trail, depth);
        continue;
      }
      const next = [...trail, labelOf(c, rare)].slice(-3);
      const key = next.join(">");
      if (!steps.has(key)) steps.set(key, 1 / depth); // outer containers say more about a template than inner ones
      if ((page.sizes.get(c) || [0, 0])[1] > 0) go(c, next, depth + 1);
    }
  };
  go(page.body, ["body"], 1);
  return { steps, hash: hashOf([...steps.keys()].sort(byText).join("\n")) };
}

/** Weighted overlap of two layouts, 0 to 1. */
export function similarity(a, b) {
  let both = 0;
  let all = 0;
  for (const [k, w] of a) {
    const v = b.get(k);
    all += Math.max(w, v || 0);
    if (v) both += Math.min(w, v);
  }
  for (const [k, w] of b) if (!a.has(k)) all += w;
  return all ? both / all : 1;
}

// the page type a platform prints on <body>
const PAGE_TYPE = [
  /^page-node-type-([\w-]+)$/,
  /^node-type-([\w-]+)$/,
  /^page-template-([\w-]+?)(?:-php)?$/,
  /^single-(?!format)([a-z][a-z-]*)$/,
  /^collection-type-([\w-]+)$/,
  /^template-([a-z][\w-]*)$/,
  /^view-([a-z]+)$/,
  /^(home|post|page|tag|author)-template$/,
  /^(archive|category|blog|error404|item-view)$/,
];
export function pageTypeOf(root) {
  const body = find(root, (n) => n.tag === "body")[0];
  if (!body) return "";
  const out = [];
  for (const re of PAGE_TYPE)
    for (const c of classesOf(body)) {
      const m = re.exec(c);
      if (m && !/\d/.test(m[1])) out.push(m[1]);
    }
  return [...new Set(out)].sort(byText).join("+");
}

// What a page says about how it was made. Only where a platform itself leaves marks counts: the generator it names,
// the hosts its own scripts, styles and images load from, attributes and elements it writes. A link or a mention in
// the page's words is not a mark: a site that thanks its sponsor is not built by them. `importer` is one HAX already
// has that reads the platform's own data, which beats reading its pages.
const PLATFORMS = [
  {
    id: "haxcms",
    generator: ["haxcms"],
    tags: ["haxcms-site-builder"],
    importer: "haxcms",
  },
  {
    id: "wix",
    generator: ["wix.com"],
    assets: ["static.wixstatic.com", "static.parastorage.com"],
  },
  {
    id: "squarespace",
    assets: [
      "static1.squarespace.com",
      "assets.squarespace.com",
      "images.squarespace-cdn.com",
    ],
    comments: ["<!-- this is squarespace"],
  },
  {
    id: "godaddy",
    generator: ["starfield technologies", "go daddy website builder"],
    assets: ["img1.wsimg.com"],
  },
  { id: "shopify", assets: ["cdn.shopify.com", "/cdn/shop/"] },
  // Square Online grew out of Weebly and shares its file host, so its own marks are looked for first
  { id: "square-online", assets: ["editmysite.com/app/", "squarecdn.com"] },
  { id: "weebly", assets: [".editmysite.com", "weebly.com/"] },
  {
    id: "webflow",
    generator: ["webflow"],
    attrs: ["data-wf-page", "data-wf-site"],
    assets: ["website-files.com", "uploads-ssl.webflow.com"],
  },
  {
    id: "google-sites",
    metas: ["https://sites.google.com"],
    assets: ["gstatic.com/atari", "gstatic.com/_/atari/"],
  },
  { id: "blogger", generator: ["blogger"], assets: ["blogger.com/static"] },
  { id: "ghost", generator: ["ghost "] },
  {
    id: "joomla",
    generator: ["joomla"],
    assets: ["/media/system/js/", "/media/vendor/", "/media/templates/"],
  },
  {
    id: "sharepoint",
    generator: ["microsoft sharepoint"],
    assets: ["/_layouts/15/", "/_catalogs/masterpage/", "/style%20library/"],
  },
  // its images and scripts keep these addresses whatever the site calls itself
  {
    id: "sitecore",
    assets: ["/-/media/", "/~/media/", ".sitecorecloud.io/"],
  },
  { id: "aem", assets: ["/etc.clientlibs/", "/etc/designs/", "/content/dam/"] },
  // the link its editors sign in with, and the comments around what they can edit
  {
    id: "modern-campus",
    comments: ["cms.omniupdate.com/", "<!-- com.omniupdate.", "<!-- ouc:"],
  },
  {
    id: "terminalfour",
    generator: ["terminalfour", "terminal four", "t4 "],
    comments: ["published by terminalfour", "<!-- navigation object"],
  },
  // Cascade writes plain files and signs none of them, so there is nothing to look for
  {
    id: "drupal",
    generator: ["drupal"],
    attrs: ["data-drupal-"],
    assets: ["/sites/default/files/", "/sites/all/", "/core/misc/"],
    importer: "drupal",
  },
  {
    id: "wordpress",
    generator: ["wordpress"],
    assets: ["/wp-content/", "/wp-includes/"],
    importer: "wordpress",
  },
  {
    id: "plone",
    generator: ["plone"],
    assets: ["++resource++", "++plone++", "++theme++"],
    importer: "plone",
  },
  // a framework, not a content system: it is the answer only when the service behind it, which the content is in,
  // leaves no mark on most pages
  { id: "nextjs", framework: true, assets: ["/_next/static/"] },
  { id: "gatsby", generator: ["gatsby"], comments: ['id="___gatsby"'] },
  { id: "docusaurus", generator: ["docusaurus"] },
  {
    id: "mkdocs",
    generator: ["mkdocs"],
    comments: ["mkdocs version :"],
  },
  { id: "eleventy", generator: ["eleventy"] },
  {
    id: "hugo",
    generator: ["hugo "],
    importer: "importer-hugo (needs the repository)",
  },
  {
    id: "jekyll",
    generator: ["jekyll"],
    comments: ["begin jekyll seo tag"],
    importer: "importer-jekyll (needs the repository)",
  },
];
const ASSET_ATTR = { script: "src", img: "src", link: "href" };
const ASSET_LINK = /stylesheet|preload|icon|preconnect|prefetch/;

/** One page's marks, scored per platform: Map(id -> score). A named generator outweighs everything else. */
export function evidenceOf(page) {
  let generator = "";
  const metas = [];
  const assets = [];
  const attrs = new Set();
  const tags = new Set();
  walk(page.root, (n) => {
    tags.add(n.tag);
    for (const name of n.attrs.keys())
      if (name.startsWith("data-")) attrs.add(name);
    if (n.tag === "meta") {
      const content = (n.attrs.get("content") || "").toLowerCase();
      if ((n.attrs.get("name") || "").toLowerCase() === "generator")
        generator = content;
      else metas.push(content);
    }
    const at = ASSET_ATTR[n.tag];
    if (at && (n.tag !== "link" || ASSET_LINK.test(n.attrs.get("rel") || "")))
      assets.push((n.attrs.get(at) || "").toLowerCase());
    return true;
  });
  const html = page.html.toLowerCase();
  const scores = new Map();
  for (const p of PLATFORMS) {
    let score = 0;
    if ((p.generator || []).some((g) => generator.startsWith(g))) score += 10;
    if ((p.tags || []).some((x) => tags.has(x))) score += 5;
    if ((p.attrs || []).some((a) => [...attrs].some((x) => x.startsWith(a))))
      score += 5;
    if ((p.comments || []).some((c) => html.includes(c))) score += 5;
    if ((p.metas || []).some((m) => metas.some((x) => x.startsWith(m))))
      score += 5;
    const hits = assets.filter((a) =>
      (p.assets || []).some((x) => a.includes(x)),
    ).length;
    score += Math.min(hits, 5);
    if (score) scores.set(p.id, score);
  }
  return scores;
}
/** The platform a site's pages point to: { id, importer? }. One stray image from another host names nothing. */
export function platformOf(pages) {
  const total = new Map();
  for (const p of pages)
    for (const [id, score] of evidenceOf(p))
      total.set(id, (total.get(id) || 0) + score);
  let best = null;
  for (const p of PLATFORMS) {
    const score = total.get(p.id) || 0;
    if (score < 3) continue;
    const behind = best?.p.framework && score >= pages.length;
    const ahead = p.framework && best && best.score >= pages.length;
    if (!best || behind || (score > best.score && !ahead)) best = { p, score };
  }
  if (!best) return { id: "unknown" };
  return best.p.importer
    ? { id: best.p.id, importer: best.p.importer }
    : { id: best.p.id };
}

/** Group pages by template: [{ type, pages, core }], biggest first. core is the layout most of its pages share. */
export function cluster(pages) {
  const groups = [];
  for (const p of pages) {
    let best = null;
    let score = 0;
    for (const g of groups) {
      if (g.type !== p.type) continue;
      const s = g.hashes.has(p.layout.hash)
        ? 1
        : similarity(g.core, p.layout.steps);
      if (s > score) {
        score = s;
        best = g;
      }
    }
    if (!best || score < SAME_TEMPLATE) {
      groups.push({
        type: p.type,
        pages: [p],
        hashes: new Set([p.layout.hash]),
        counts: new Map([...p.layout.steps.keys()].map((k) => [k, 1])),
        core: new Map(p.layout.steps),
      });
      continue;
    }
    best.pages.push(p);
    best.hashes.add(p.layout.hash);
    for (const [k, w] of p.layout.steps) {
      best.counts.set(k, (best.counts.get(k) || 0) + 1);
      if (!best.core.has(k)) best.core.set(k, w);
    }
    for (const [k, c] of best.counts)
      if (c / best.pages.length < 0.6) best.core.delete(k);
  }
  return groups.sort(
    (a, b) =>
      b.pages.length - a.pages.length || byText(a.pages[0].url, b.pages[0].url),
  );
}

// ---- locating title, body and menu ----

// how much of a page's own content a container needs to be worth proposing as its body; proposals are loose on
// purpose, since each one is measured afterwards
const WORTH_TRYING = 0.75;
/** The containers that could be a page's body, outermost first: go in while one child holds most of its content. */
function regionOf(page) {
  let node = page.body;
  const total = ownOf(page, node);
  if (total < 40) return null;
  const path = [node];
  for (;;) {
    const next = node.children.find(
      (c) =>
        typeof c !== "string" &&
        isLayout(c.tag) &&
        ownOf(page, c) >= total * WORTH_TRYING,
    );
    if (!next) return path;
    node = next;
    path.push(node);
  }
}
const own = (n) => {
  const id = stableId(n);
  // the class names as written, so the selector works on the page; only those that stay the same from page to page
  const classes = classesOf(n)
    .filter((c) => stableClass(c) === c)
    .slice(0, 3);
  return n.tag + (id ? `#${id}` : classes.map((c) => `.${c}`).join(""));
};
/** The shortest selector that finds this node first on its page. */
function selectorFor(page, node) {
  let sel = own(node);
  for (let up = node.parent; ; up = up.parent) {
    if (selectOne(page.root, sel) === node) return sel;
    if (!up || up.tag === "#root" || up.tag === "html") return null;
    const label = own(up);
    if (label !== up.tag || up.tag === "body" || up.tag === "main")
      sel = `${label} ${sel}`;
  }
}
/** The same, by any one class as it stands, a build's own (page-module--Box--9cc11) included. */
function builtSelectorFor(page, node) {
  for (const c of classesOf(node))
    if (/^[\w-]{1,80}$/.test(c)) {
      const sel = `${node.tag}.${c}`;
      if (selectOne(page.root, sel) === node) return sel;
    }
  return null;
}
/** The candidate most pages agree on: { value, share }. */
function vote(values, of) {
  const n = new Map();
  for (const v of values) if (v) n.set(v, (n.get(v) || 0) + 1);
  let value = null;
  let count = 0;
  for (const [v, c] of n)
    if (c > count) {
      value = v;
      count = c;
    }
  return { value, share: of ? count / of : 0 };
}

const headTitle = (root) => {
  const t =
    find(root, (n) => n.tag === "title" && n.parent.tag === "head")[0] ||
    find(
      root,
      (n) =>
        n.tag === "title" && !["svg", "symbol", "g"].includes(n.parent.tag),
    )[0];
  return t ? norm(t.children.join("")) : "";
};

/** The containers a template's pages suggest for their body, as selectors: any that half of them come up with. */
function inferBodies(group, selector = selectorFor) {
  const pages = group.pages;
  const hits = new Map();
  let usable = 0;
  pages.forEach((page) => {
    const path = regionOf(page);
    if (!path) return;
    usable++;
    for (const n of path) {
      const s = selector(page, n);
      // the whole page is not an answer, with or without the classes its body carries
      if (s && !/^body[.#\w-]*$/.test(s)) hits.set(s, (hits.get(s) || 0) + 1);
    }
  });
  return [...hits].filter(([, n]) => n >= usable / 2).map(([s]) => s);
}
/** Headings three pages or more share: a department's name over all of its pages, which is not the title of any. */
function sharedHeadings(pages) {
  const on = new Map();
  for (const p of pages)
    for (const t of new Set(
      find(p.root, (n) => n.tag === "h1").map((n) => textOf(n)),
    ))
      if (t) on.set(t, (on.get(t) || 0) + 1);
  return new Set([...on].filter(([, n]) => n >= 3).map(([t]) => t));
}
function inferTitle(group, chrome, shared) {
  const picks = group.pages.map((p) => {
    const head = p.title.toLowerCase();
    const h = find(p.root, (n) => n.tag === "h1").find((n) => {
      const t = textOf(n);
      return (
        t && !chrome.has(t) && !shared.has(t) && head.includes(t.toLowerCase())
      );
    });
    return h ? selectorFor(p, h) : null;
  });
  const v = vote(picks, group.pages.length);
  return v.share >= 0.6 ? v.value : "title"; // the <title> element, less what every page's repeats
}

// a short page can miss the mark over one line that stands beside its content (a byline, a button)
const holdsEnough = (held, all) =>
  held >= all * HOLDS || (held >= all * 0.8 && all - held <= 250);
/**
 * How well a body selector does on a template's pages: { fits, holds, extra }. fits is the share of pages where it
 * holds nearly all of the page's own content, holds is how much of that content it holds on average, and extra is
 * the share of what it holds that the whole site repeats. A page with next to nothing of its own says nothing
 * either way and is left out.
 */
export function fitOf(pages, selector) {
  let counted = 0;
  let fit = 0;
  let held = 0;
  let mine = 0;
  let repeated = 0;
  for (const p of pages) {
    const all = ownOf(p, p.body);
    if (all < 40) continue;
    counted++;
    let node = null;
    try {
      node = selectOne(p.root, selector);
    } catch {
      break; // a selector this reader does not understand fits nothing
    }
    const size = node && p.sizes.get(node);
    if (!size) continue;
    if (holdsEnough(size[0], all)) fit++;
    held += size[0] / all;
    mine += size[0];
    repeated += size[1];
  }
  return {
    fits: counted ? round(fit / counted) : 0,
    holds: counted ? round(held / counted) : 0,
    extra: mine + repeated ? round(repeated / (mine + repeated)) : 0,
  };
}
const fitsWell = (f) => f.fits >= FITS && f.extra <= EXTRA;
// names half the web uses. A body found by one is as good as any other, but it is a habit, not something learned from
// a site: finding #content on two sites says nothing about how either was built
const COMMON =
  /^(main|content|main-?content|page|body|wrap|wrapper|container|inner|row|col|column|grid|flex|site|post|entry|section|full|region|block|relative|absolute|hidden|[wh]-\w+|(?:min|max)-[wh]-\w+|[mp][xytblr]?-\w+|col-\w+)$/i;
export const isSpecific = (selector) =>
  (selector.match(/[.#][\w-]+/g) || []).some((n) => !COMMON.test(n.slice(1)));

/**
 * What a body drags along that the whole site repeats, as selectors to take out of it: containers inside it that
 * hold nothing of any page's own. Site builders often have no container for the content alone; the whole page less
 * its shared parts is then the answer. Worked out on the pages in hand, like everything else.
 */
function dropsFor(pages, selector) {
  const hits = new Map();
  for (const p of pages) {
    const body = selectOne(p.root, selector);
    if (!body) continue;
    const mine = new Set();
    const go = (n) => {
      for (const c of n.children) {
        const size = typeof c !== "string" && p.sizes.get(c);
        if (!size || !size[1]) continue;
        if (size[0]) go(c);
        else if (size[1] >= 20 && (isLayout(c.tag) || c.tag === "ul")) {
          const s = selectorFor(p, c);
          if (s) mine.add(s);
        }
      }
    };
    go(body);
    for (const s of mine) hits.set(s, (hits.get(s) || 0) + 1);
  }
  // only what most pages have, and what takes next to nothing of any page's own with it
  const total = pages.reduce((n, p) => n + ownOf(p, p.body), 0);
  return [...hits]
    .filter(([, n]) => n >= pages.length / 2)
    .map(([s]) => s)
    .filter((s) => {
      let lost = 0;
      let hurt = 0;
      for (const p of pages) {
        const own = selectAll(p.root, s).reduce((n, x) => n + ownOf(p, x), 0);
        lost += own;
        if (own > ownOf(p, p.body) * 0.1) hurt++;
      }
      return lost <= total * 0.01 && hurt <= pages.length * 0.05;
    })
    .sort(byText);
}
/** The share of a body that is still the site's once `drop` is taken out of it. */
function extraAfter(pages, selector, drop) {
  let mine = 0;
  let repeated = 0;
  for (const p of pages) {
    const body = selectOne(p.root, selector);
    if (!body) continue;
    const out = new Set(drop.flatMap((s) => selectAll(p.root, s)));
    const [o, r] = p.sizes.get(body) || [0, 0];
    let less = 0;
    walk(body, (n) => {
      if (!out.has(n)) return true;
      less += (p.sizes.get(n) || [0, 0])[1];
      return false;
    });
    mine += o;
    repeated += r - less;
  }
  return mine + repeated ? round(repeated / (mine + repeated)) : 0;
}

/** The site's menu: the outermost list of internal links that most pages repeat, header before footer. */
export function inferMenu(pages, sameSite) {
  const picks = pages.map((p) => {
    let best = null;
    let most = 1;
    walk(p.body, (n) => {
      if (n.tag === "footer") return false;
      if (n.tag !== "ul" && n.tag !== "nav") return true;
      const links = new Set(
        find(n, (a) => a.tag === "a")
          .map((a) => sameSite(a.attrs.get("href"), p.url))
          .filter(Boolean),
      ).size;
      if (links > most) {
        most = links;
        best = n;
      }
      return n.tag === "nav"; // a list's own sub-lists are part of it
    });
    return best ? selectorFor(p, best) : null;
  });
  const v = vote(picks, pages.length);
  return v.share >= 0.5 ? v.value : null;
}

// where a platform's own themes usually keep these; used when comparing pages is not enough (a template seen once)
const USUAL_BODY = {
  wordpress: [
    ".entry-content",
    ".wp-block-post-content",
    ".elementor-location-single",
  ],
  drupal: [".region-content", "#content .content"],
  squarespace: ["#sections", "main#page", ".sqs-layout"],
  shopify: ["main#MainContent", "main"],
  ghost: [".gh-content", ".post-content", "main"],
  joomla: [".com-content-article__body", "main", "#content"],
  blogger: [".post-body", "#main"],
  webflow: ["main", ".w-richtext"],
  weebly: ["#wsite-content"],
  wix: ["main#PAGES_CONTAINER", "main"],
  "google-sites": ["div.UtePc", "main"],
  jekyll: [".post-content", "main", "article"],
  hugo: ["main", "article"],
  sharepoint: ["#DeltaPlaceHolderMain", "#contentBox"],
  docusaurus: [".theme-doc-markdown", "main"],
  mkdocs: ["article.md-content__inner", "main"],
};
const usualBodies = (platform) => [
  ...(USUAL_BODY[platform] || []),
  "main article",
  "main",
  "article",
];

/** What a model needs to name the body of one page, and no more: the layout with a few words of each text. */
export function briefOf(page, limit = 3000) {
  const lines = [];
  const go = (n, depth) => {
    let last = "";
    let times = 0;
    for (const c of n.children) {
      if (typeof c === "string" || SKIP.has(c.tag)) continue;
      const content = ownOf(page, c);
      if (!content || !isLayout(c.tag)) continue;
      const label = own(c);
      if (label === last) {
        times++;
        continue;
      }
      if (times) lines.push(`${" ".repeat(depth)}(${times} more)`);
      last = label;
      times = 0;
      lines.push(
        `${" ".repeat(depth)}${label} ${content} "${escText(textOf(c).slice(0, 40))}"`,
      );
      go(c, depth + 1);
    }
    if (times) lines.push(`${" ".repeat(depth)}(${times} more)`);
  };
  go(page.body, 0);
  let out = "";
  for (const l of lines) {
    if (out.length + l.length > limit) {
      out += "...\n";
      break;
    }
    out += `${l}\n`;
  }
  return out;
}

const SEPARATORS = new Set([
  "|",
  "-",
  "\u2013",
  "\u2014",
  "\u00bb",
  "\u00ab",
  "\u00b7",
  "::",
  "~",
  "/",
]);
/** What every page title of a site repeats, so it can be taken off: { before, after }. */
export function titleAffix(titles) {
  const list = [...new Set(titles.filter(Boolean))];
  if (list.length < 2) return { before: "", after: "" };
  // the part most titles share, cut at a separator so words are never split; the home page often has its own form
  const pick = (end) => {
    const parts = list.map((t) => {
      const words = t.split(" ");
      const at = words.findIndex((w, i) => i > 0 && SEPARATORS.has(w));
      if (at < 0 || at === words.length - 1) return "";
      return end
        ? ` ${words.slice(at).join(" ")}`
        : `${words.slice(0, words.findLastIndex((w) => SEPARATORS.has(w)) + 1).join(" ")} `;
    });
    const v = vote(parts, list.length);
    // a third of a site's titles do not end the same way by chance
    return v.share >= 0.3 && v.share * list.length >= 3 ? v.value : "";
  };
  return { before: pick(false), after: pick(true) };
}
const SEEN = new Set("img picture video audio iframe object embed".split(" "));
/**
 * What a blueprint takes from one page: how many characters, and whether that is nothing at all (no words and no
 * picture or player either). A page can be empty while its template is right: a calendar or a shop its scripts draw.
 */
export function takenFrom(page, blueprint) {
  const body = selectOne(page.root, blueprint.body);
  if (!body) return { characters: 0, blank: true };
  const without = new Set(
    (blueprint.drop || []).flatMap((s) => selectAll(page.root, s)),
  );
  const characters = textOf(body, without).length;
  let seen = false;
  const look = (n) => {
    for (const c of n.children)
      if (typeof c !== "string" && !without.has(c)) {
        if (SEEN.has(c.tag)) seen = true;
        look(c);
      }
  };
  if (characters < BLANK) look(body);
  return { characters, blank: characters < BLANK && !seen };
}

export function pageTitle(page, blueprint, affix) {
  if (blueprint.title && blueprint.title !== "title") {
    const n = selectOne(page.root, blueprint.title);
    const t = n ? textOf(n) : "";
    if (t && !affix.shared?.has(t)) return t;
  }
  let t = page.title;
  if (
    affix.before &&
    t.startsWith(affix.before) &&
    t.length > affix.before.length
  )
    t = t.slice(affix.before.length);
  else if (
    affix.after &&
    t.endsWith(affix.after) &&
    t.length > affix.after.length
  )
    t = t.slice(0, -affix.after.length);
  if (t) return t;
  const h = find(page.root, (n) => n.tag === "h1" || n.tag === "h2")[0];
  return h ? textOf(h) : "";
}

export function readPage(url, html) {
  const root = parseHtml(html);
  return {
    url,
    html,
    root,
    body: find(root, (n) => n.tag === "body")[0] || root,
    title: headTitle(root),
    type: pageTypeOf(root),
  };
}

/** Whether a stored blueprint's title selector finds a title on most of these pages. */
const titleWorks = (pages, selector) =>
  selector === "title" ||
  pages.filter((p) => {
    try {
      const n = selectOne(p.root, selector);
      return n && textOf(n);
    } catch {
      return false;
    }
  }).length >=
    pages.length * FITS;

/** How far in a selector's container sits, on the first page that has it. */
function depthOf(pages, selector) {
  for (const p of pages) {
    let n = null;
    try {
      n = selectOne(p.root, selector);
    } catch {
      return 0;
    }
    if (!n) continue;
    let depth = 0;
    for (; n.parent; n = n.parent) depth++;
    return depth;
  }
  return 0;
}
// what a body is worth: the content it holds, less the theme it drags along
const worth = (c) => c.holds - c.extra;
/**
 * Every proposal for a template's body, measured on its pages: { best, tried }. A stored blueprint is not believed
 * because its site looked alike: it is tried, like any other proposal, on the pages in hand. best is the proposal
 * that fits and is worth most, or null.
 */
function chooseBody(group, { platform, library, inferred, built, sitePages }) {
  const tried = new Map();
  const propose = (how, body, more = {}) => {
    if (!body || tried.has(body)) return;
    tried.set(body, {
      how,
      body,
      ...fitOf(group.pages, body),
      depth: depthOf(group.pages, body),
      ...more,
    });
  };
  // another platform's blueprint fits only where both use the same common name, which is no match
  for (const b of library)
    if (
      typeof b.body === "string" &&
      b.platform === platform &&
      isSpecific(b.body)
    )
      propose("known", b.body, { from: b });
  // a single page has nothing of its own kind to compare with, so it only counts when a whole site backs it up
  if (group.pages.length >= 3 || sitePages >= 4)
    for (const body of inferred) propose("inferred", body);
  for (const body of usualBodies(platform)) propose("usual", body);
  const rank = { known: 0, inferred: 1, usual: 2 };
  const order = (a, b) =>
    round(worth(b)) - round(worth(a)) ||
    // worth the same, the one further in is the tighter of the two
    b.depth - a.depth ||
    rank[a.how] - rank[b.how] ||
    byText(a.body, b.body);
  const all = [...tried.values()];
  // whatever is chosen, what the site repeats inside it is named, so that it can be left behind
  const lessDrops = (c) => {
    const drop = c.extra ? dropsFor(group.pages, c.body) : [];
    return drop.length
      ? { ...c, drop, extra: extraAfter(group.pages, c.body, drop) }
      : c;
  };
  let best = all.filter(fitsWell).sort(order)[0] || null;
  if (!best && group.pages.length >= 3) {
    // names a build made up hold for this site until its next build, which is long enough to move it: they are used
    // when nothing better fits, and never stored
    for (const body of built()) propose("inferred", body, { passing: true });
    const found = [...tried.values()]
      .filter((c) => c.passing && fitsWell(c))
      .sort(order)[0];
    if (found) return { best: lessDrops(found), nearest: found };
  }
  if (best) best = { ...lessDrops(best), alone: true };
  else {
    // nothing holds the content alone: the tightest container that holds it, less what the site repeats inside it
    propose("inferred", "body");
    best =
      [...tried.values()]
        .filter((c) => c.fits >= FITS)
        .sort(order)
        .map(lessDrops)
        .find((c) => c.drop && fitsWell(c)) || null;
  }
  return {
    best,
    // when nothing fits, the nearest miss is what a reader (or a model) is shown
    nearest: all.filter((c) => c.holds > 0).sort(order)[0] || null,
  };
}

/**
 * A site's pages in, its templates out. `library` holds stored blueprints; `sameSite(href, from)` resolves a link to
 * a page address of this site, or "". Each template says how its body was reached, known (a stored blueprint),
 * inferred (by comparing pages), usual (the platform's habit) or unsure (needs a person or a model), and how well
 * that body does on its pages (fits, extra).
 */
export function analyze(pages, { library = [], sameSite }) {
  const platform = platformOf(pages);
  const chrome = chromeText(pages);
  const shared = sharedHeadings(pages);
  for (const p of pages) sizeUp(p, chrome);
  const rare = rareNames(pages);
  for (const p of pages) p.layout = layoutOf(p, rare);
  const templates = cluster(pages).map((g, i) => {
    const base = {
      id: `t${i + 1}`,
      type: g.type,
      pages: g.pages,
      layout: g.core,
      hash: hashOf([...g.core.keys()].sort(byText).join("\n")),
    };
    const inferred = {};
    const attempt = (repeats) => {
      for (const p of g.pages) sizeUp(p, repeats);
      inferred.title = inferTitle(g, repeats, shared);
      return chooseBody(g, {
        platform: platform.id,
        library,
        inferred: inferBodies(g),
        built: () => inferBodies(g, builtSelectorFor),
        sitePages: pages.length,
      });
    };
    // a blog's list of posts repeats on its posts and nowhere else: what a template repeats is not its pages' own.
    // Unless that leaves nothing to go by (pages that list the same things in another order), then the site's word
    let tried =
      g.pages.length >= 5
        ? attempt(new Set([...chrome, ...chromeText(g.pages, 0.5)]))
        : attempt(chrome);
    if (!tried.best && g.pages.length >= 5) tried = attempt(chrome);
    const { best: pick, nearest } = tried;
    const ownTitle = inferred.title;
    if (!pick) {
      const body = nearest ? nearest.body : "body";
      return {
        ...base,
        how: "unsure",
        ...fitOf(g.pages, body),
        blueprint: { body, title: ownTitle },
        brief: briefOf(g.pages[0]),
      };
    }
    const title =
      pick.from && pick.from.title && titleWorks(g.pages, pick.from.title)
        ? pick.from.title
        : ownTitle;
    return {
      ...base,
      how: pick.how,
      alone: Boolean(pick.alone),
      fits: pick.fits,
      holds: pick.holds,
      extra: pick.extra,
      blueprint: {
        ...(pick.from ? { id: pick.from.id } : {}),
        body: pick.body,
        title,
        ...(pick.drop ? { drop: pick.drop } : {}),
      },
    };
  });
  return {
    platform,
    chrome,
    menu: inferMenu(pages, sameSite),
    affix: { ...titleAffix(pages.map((p) => p.title)), shared },
    templates,
  };
}

/** Whether a template's answer is worth keeping for other sites: worked out here, on enough pages, and specific. */
export const worthKeeping = (template) =>
  template.how === "inferred" &&
  template.pages.length >= 3 &&
  // a body that only works with parts taken out of it is this site's answer, not the next one's
  template.alone &&
  isSpecific(template.blueprint.body);

/**
 * A template as a stored blueprint: where the body, title and menu are, and nothing else. It holds none of the
 * site's words, addresses or layout, and two sites built the same way make the same blueprint.
 */
export function toBlueprint(template, platform, menu) {
  const { body, title } = template.blueprint;
  const out = {
    id: `${platform}-${hashOf(`${platform}\n${body}\n${title}`).slice(0, 8)}`,
    platform,
    type: template.type,
    body,
    title,
  };
  if (menu) out.menu = menu;
  return out;
}
