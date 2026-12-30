// Fingerprinting: which pages of a site were made by the same template, and where that template puts its title, body
// and menu. All of it is counting; nothing here calls a model.
//   1. A page is reduced to its layout: containers with their classes, no text and no content tags.
//   2. Pages with a close enough layout are one template. A page type the platform prints on <body> settles it.
//   3. Comparing pages shows what repeats (the theme) and what changes (the content), which locates the body.
//   4. A template that matches a stored blueprint skips step 3. One the counting is unsure of gets a short brief.
import {
  classesOf,
  decode,
  escText,
  find,
  parseHtml,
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
const SKIP = new Set(
  "script style noscript template svg head link meta".split(" "),
);
const STATE =
  /^(js|is|has|no)-|^(active|open|opened|closed|show|hide|hidden|visible|current|selected|loaded|loading|lazy.*|first|last|odd|even|clearfix|animated)$/i;
export const SAME_TEMPLATE = 0.7;
export const SAME_BLUEPRINT = 0.8;
export const SURE = 0.75;
// how much of a page's own content its body has to hold; less, and an import would lose some without saying so
const HOLDS = 0.95;

const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const round = (n) => Math.round(n * 100) / 100;

/** A class name without what changes per page or per build: numbers become #, generated names are dropped ("" ). */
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
  return s;
}
const stableId = (n) => {
  const id = n.attrs.get("id") || "";
  return /^[A-Za-z][A-Za-z_-]{1,40}$/.test(id) ? id : "";
};
function labelOf(n) {
  if (n.tag === "body") return "body"; // its classes are read as the page type instead
  const id = stableId(n);
  const classes = [...new Set(classesOf(n).map(stableClass).filter(Boolean))]
    .sort(byText)
    .slice(0, 4);
  return n.tag + (id ? `#${id}` : "") + classes.map((c) => `.${c}`).join("");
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

/** The layout of a page as { steps: Map(step -> weight), hash }. A step is a container and the two around it. */
export function layoutOf(root) {
  const steps = new Map();
  const go = (n, trail, depth) => {
    for (const c of n.children) {
      if (typeof c === "string" || SKIP.has(c.tag)) continue;
      if (c.tag === "html") {
        go(c, trail, depth);
        continue;
      }
      if (!isLayout(c.tag)) {
        if (!CONTENT.has(c.tag)) go(c, trail, depth);
        continue;
      }
      const next = [...trail, labelOf(c)].slice(-3);
      const key = next.join(">");
      if (!steps.has(key)) steps.set(key, 1 / depth); // outer containers say more about a template than inner ones
      go(c, next, depth + 1);
    }
  };
  go(root, [], 1);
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

// what a page says about how it was made (compared in lower case); the first with a hit wins. `importer` is one HAX
// already has that reads the platform's own data, which beats reading its pages.
const PLATFORMS = [
  {
    id: "haxcms",
    marks: ['name="generator" content="haxcms', "<haxcms-site-builder"],
    importer: "haxcms",
  },
  {
    id: "wix",
    marks: [
      "static.wixstatic.com",
      "static.parastorage.com",
      "wix.com website",
    ],
  },
  { id: "squarespace", marks: [".squarespace.com/", "this is squarespace"] },
  {
    id: "godaddy",
    marks: ["img1.wsimg.com", "starfield technologies", "go daddy website"],
  },
  { id: "shopify", marks: ["cdn.shopify.com", "/cdn/shop/", "shopify.theme"] },
  // Square Online grew out of Weebly and shares its file host, so its own marks are looked for first
  {
    id: "square-online",
    marks: ["editmysite.com/app/", "square.online", "squarecdn.com"],
  },
  { id: "weebly", marks: [".editmysite.com", "_w.configdomain"] },
  {
    id: "webflow",
    marks: ["data-wf-page=", "data-wf-site=", 'content="webflow'],
  },
  {
    id: "google-sites",
    marks: ['content="https://sites.google.com', "ssl.gstatic.com/atari"],
  },
  {
    id: "blogger",
    marks: ['content="blogger', "content='blogger", "blogger.com/static"],
  },
  { id: "ghost", marks: ['content="ghost '] },
  {
    id: "joomla",
    marks: ['content="joomla', "/media/system/js/", "/media/vendor/joomla"],
  },
  {
    id: "drupal",
    marks: [
      'content="drupal',
      "data-drupal-",
      "drupal.settings",
      "/sites/default/files/",
      "/sites/all/themes/",
      "/sites/all/modules/",
    ],
    importer: "drupal",
  },
  {
    id: "wordpress",
    marks: ['content="wordpress', "/wp-content/", "/wp-includes/"],
    importer: "wordpress",
  },
  {
    id: "hugo",
    marks: ['content="hugo '],
    importer: "importer-hugo (needs the repository)",
  },
  {
    id: "jekyll",
    marks: ['content="jekyll', "begin jekyll seo tag"],
    importer: "importer-jekyll (needs the repository)",
  },
];
export function platformOf(html) {
  const page = html.toLowerCase();
  const hit = PLATFORMS.find((p) => p.marks.some((m) => page.includes(m)));
  if (!hit) return { id: "unknown" };
  return hit.importer ? { id: hit.id, importer: hit.importer } : { id: hit.id };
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

// ---- locating title, body and menu by comparing pages ----

const norm = (s) => decode(s).replace(/\s+/g, " ").trim();
const bodyOf = (root) => find(root, (n) => n.tag === "body")[0] || root;

/** Text that repeats across a site's pages: the theme. */
export function chromeText(pages) {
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
    go(bodyOf(p.root));
    for (const t of mine) seen.set(t, (seen.get(t) || 0) + 1);
  }
  const least = Math.max(2, Math.ceil(pages.length * 0.4));
  return new Set([...seen].filter(([, n]) => n >= least).map(([t]) => t));
}
const MEDIA = new Set(["img", "video", "iframe"]);
const mediaKey = (n) => `${n.tag} ${n.attrs.get("src") || ""}`;
/** How much of a node's text (and media) is its own page's; `title` is left out, a body need not hold it. */
function ownContent(node, chrome, title = "") {
  let sum = 0;
  const go = (n) => {
    for (const c of n.children)
      if (typeof c === "string") {
        const t = norm(c);
        if (
          t &&
          !chrome.has(t) &&
          !(title && t.length > 3 && title.includes(t))
        )
          sum += t.length;
      } else if (!SKIP.has(c.tag)) {
        if (MEDIA.has(c.tag) && !chrome.has(mediaKey(c))) sum += 20;
        go(c);
      }
  };
  go(node);
  return sum;
}
/** The container that holds a page's own content: go in while one child holds nearly all of it. */
function regionOf(page, chrome) {
  let node = bodyOf(page.root);
  const title = headTitle(page.root);
  const total = ownContent(node, chrome, title);
  if (total < 40) return null;
  const path = [node];
  for (;;) {
    const next = node.children.find(
      (c) =>
        typeof c !== "string" &&
        isLayout(c.tag) &&
        ownContent(c, chrome, title) >= total * HOLDS,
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

function inferBody(group, chrome) {
  const pages = group.pages;
  const paths = pages.map((p) => regionOf(p, chrome));
  // every container on the way in is a candidate; the deepest that is right for most pages wins
  const score = new Map();
  paths.forEach((path, i) => {
    if (path)
      path.forEach((n, depth) => {
        const s = selectorFor(pages[i], n);
        if (!s) return;
        const e = score.get(s) || { hits: 0, depth: 0 };
        e.hits++;
        e.depth += depth;
        score.set(s, e);
      });
  });
  const usable = paths.filter(Boolean).length;
  let best = null;
  for (const [sel, e] of score) {
    const share = e.hits / usable;
    if (share < 0.8 && !(usable < 3 && share === 1)) continue;
    const depth = e.depth / e.hits;
    if (!best || depth > best.depth) best = { sel, share, depth };
  }
  if (!best || best.sel === "body") return { value: null, share: 0 };
  return { value: best.sel, share: best.share };
}
function inferTitle(group, chrome) {
  const picks = group.pages.map((p) => {
    const head = headTitle(p.root).toLowerCase();
    const h = find(p.root, (n) => n.tag === "h1").find((n) => {
      const t = textOf(n);
      return t && !chrome.has(t) && head.includes(t.toLowerCase());
    });
    return h ? selectorFor(p, h) : null;
  });
  const v = vote(picks, group.pages.length);
  return v.share >= 0.6 ? v : { value: "title", share: 0 }; // the <title> element, less what every page's repeats
}
/** The least any page of a template keeps of its own content inside a body selector, 0 to 1. */
export function holds(pages, selector, chrome) {
  let least = 1;
  for (const p of pages) {
    const title = headTitle(p.root);
    const all = ownContent(bodyOf(p.root), chrome, title);
    const body = selectOne(p.root, selector);
    if (all >= 40)
      least = Math.min(least, body ? ownContent(body, chrome, title) / all : 0);
  }
  return round(least);
}
/** The site's menu: the outermost list of internal links that most pages repeat, header before footer. */
export function inferMenu(pages, sameSite) {
  const picks = pages.map((p) => {
    let best = null;
    let most = 1;
    walk(bodyOf(p.root), (n) => {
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
  return vote(picks, pages.length);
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
};
function usualBody(platform, pages) {
  for (const sel of [
    ...(USUAL_BODY[platform] || []),
    "main article",
    "main",
    "article",
  ]) {
    if (
      pages.every((p) => {
        const n = selectOne(p.root, sel);
        return n && textOf(n).length > 40;
      })
    )
      return sel;
  }
  return null;
}

/** The stored blueprint this template matches, or null: { blueprint, score }. */
export function matchBlueprint(group, platform, library) {
  let best = null;
  for (const b of library) {
    if (b.platform !== platform || (b.type || "") !== group.type) continue;
    const s = similarity(new Map(Object.entries(b.layout)), group.core);
    if (s < SAME_BLUEPRINT || (best && s <= best.score)) continue;
    // a layout can look right and still not hold; the selector has to find something on most pages
    if (
      group.pages.filter((p) => selectOne(p.root, b.body)).length <
      group.pages.length * 0.8
    )
      continue;
    best = { blueprint: b, score: s };
  }
  return best;
}

/** What a model needs to name the body of one page, and no more: the layout with a few words of each text. */
export function briefOf(page, chrome, limit = 3000) {
  const lines = [];
  const go = (n, depth) => {
    let last = "";
    let times = 0;
    for (const c of n.children) {
      if (typeof c === "string" || SKIP.has(c.tag)) continue;
      const content = ownContent(c, chrome);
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
  go(bodyOf(page.root), 0);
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
    return v.share >= 0.6 && v.value ? v.value : "";
  };
  return { before: pick(false), after: pick(true) };
}
export function pageTitle(page, blueprint, affix) {
  if (blueprint.title && blueprint.title !== "title") {
    const n = selectOne(page.root, blueprint.title);
    const t = n ? textOf(n) : "";
    if (t) return t;
  }
  let t = headTitle(page.root);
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
  return { url, html, root, layout: layoutOf(root), type: pageTypeOf(root) };
}

/**
 * A site's pages in, its templates out. `library` holds stored blueprints; `sameSite(href, from)` resolves a link to
 * a page address of this site, or "". Each template has a blueprint and says how it was reached:
 * known (stored), inferred (by comparing pages), usual (the platform's habit) or unsure (needs a person or a model).
 */
export function analyze(pages, { library = [], sameSite }) {
  const votes = vote(
    pages.map((p) => platformOf(p.html).id).filter((id) => id !== "unknown"),
    pages.length,
  );
  const platform = votes.value
    ? platformOf(pages.find((p) => platformOf(p.html).id === votes.value).html)
    : { id: "unknown" };
  const chrome = chromeText(pages);
  const menu = inferMenu(pages, sameSite);
  const templates = cluster(pages).map((g, i) => {
    const base = {
      id: `t${i + 1}`,
      type: g.type,
      pages: g.pages,
      layout: g.core,
      hash: hashOf([...g.core.keys()].sort(byText).join("\n")),
    };
    const known = matchBlueprint(g, platform.id, library);
    if (known)
      return {
        ...base,
        how: "known",
        sure: round(known.score),
        blueprint: {
          id: known.blueprint.id,
          body: known.blueprint.body,
          title: known.blueprint.title,
          drop: known.blueprint.drop || [],
        },
      };
    const title = inferTitle(g, chrome);
    const body = inferBody(g, chrome);
    // one page has nothing of its own kind to be compared with, so it only counts when the whole site backs it up
    const sure = body.value
      ? body.share * (g.pages.length >= 3 ? 1 : pages.length >= 4 ? 0.8 : 0.6)
      : 0;
    if (sure >= SURE)
      return {
        ...base,
        how: "inferred",
        sure: round(sure),
        blueprint: { body: body.value, title: title.value, drop: [] },
      };
    const usual = usualBody(platform.id, g.pages);
    if (usual)
      return {
        ...base,
        how: "usual",
        sure: 0.6,
        blueprint: { body: usual, title: title.value, drop: [] },
      };
    return {
      ...base,
      how: "unsure",
      sure: round(sure),
      blueprint: { body: body.value || "body", title: title.value, drop: [] },
      brief: briefOf(g.pages[0], chrome),
    };
  });
  return {
    platform,
    chrome,
    menu: menu.share >= 0.5 ? menu.value : null,
    affix: titleAffix(pages.map((p) => headTitle(p.root))),
    templates,
  };
}

/** A template as a stored blueprint: layout and selectors only, none of the site's words or addresses. */
export function toBlueprint(template, platform, menu) {
  const layout = {};
  for (const k of [...template.layout.keys()].sort(byText))
    layout[k] = round(template.layout.get(k));
  const out = {
    id: `${platform}-${template.hash.slice(0, 8)}`,
    platform,
    type: template.type,
    body: template.blueprint.body,
    title: template.blueprint.title,
  };
  if (menu) out.menu = menu;
  if (template.blueprint.drop.length) out.drop = template.blueprint.drop;
  out.layout = layout;
  return out;
}
