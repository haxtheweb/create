// A page's body, written again with HAX's own elements: `hax blueprint convert <url> --items <file.json>`.
//
// What a part is (parts.js) decides what it becomes; the table is KINDS below. Everything else is plain HTML, which
// HAX pages are made of too, so it is kept, less the wrappers and attributes that only carried the old design.
//
// Three rules hold throughout. No words are lost without being counted: `kept` compares the words of the body with
// the words that came out. Nothing is made up: a picture without alt text gets an empty one and is listed. And a
// part this does not know how to build keeps its content as plain HTML and is listed with what it was.
import {
  decode,
  find,
  parseHtml,
  selectAll,
  selectOne,
  textOf,
} from "./html.js";
import { partOf, schemeFor } from "./parts.js";
import { pictureOf, samePicture } from "./review.js";
import { colorOf, spanOf, splitTop } from "./css.js";
import {
  contentOf,
  contrast,
  fillOf,
  footOf,
  hangsUnder,
  headOfItem,
  linksIn,
  mainMenu,
  menuAt,
  menuItems,
  namedMenu,
} from "./design.js";
import { settle } from "./scripted.js";

const escape = (s) =>
  String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
const attr = (n, name) => (n.attrs.get(name) || "").trim();
const classesOf = (n) => attr(n, "class").split(/\s+/).filter(Boolean);
const is = (n, tags) => typeof n !== "string" && tags.has(n.tag);
const words = (s) => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];

const isTemplate = (n) =>
  n.tag === "script" && /^text\/(x-)?(template|html)$/i.test(attr(n, "type"));

/** Whether something marked up as a menu is writing: Webflow, for one, puts the answers of an FAQ in a <nav>. */
const isWriting = (n) => {
  const links = new Set(find(n, (x) => x.tag === "a" || x.tag === "button"));
  return words(textOf(n, links)).length > MENU_WORDS;
};

/** A line's text without the breaks and spaces around it, and with no more than one blank line in a row inside. */
// the widest a picture can be, in pixels, and still be a mark, a badge or an icon
const SMALL = 200;
const MADE_SMALL = / size="small"( data-width="\d+" data-margin="center")?/;
// how wide the content of a page is in the themes these pages are made for
const PAGE = 1080;
/** Whether words are one phrase said six times or more and nothing else. */
function isPattern(text) {
  const all = words(text);
  for (let size = 1; size <= 8 && size * 6 <= all.length; size++)
    if (all.every((w, i) => w === all[i % size])) return true;
  return false;
}

/** The words of a checkbox that opens and closes something: a control, not something the page says. */
const isToggle = (n, near) =>
  n.tag === "label" &&
  attr(n, "for") &&
  find(near, (x) => x.tag === "input" && attr(x, "id") === attr(n, "for")).some(
    (x) => attr(x, "type") === "checkbox",
  );

function tidyBreaks(html) {
  const pieces = html.split("<br>").map((x) => x.trim());
  while (pieces.length && !pieces[0]) pieces.shift();
  while (pieces.length && !pieces.at(-1)) pieces.pop();
  return pieces.filter((x, i) => x || pieces[i - 1]).join("<br>");
}

const NETWORKS = {
  "facebook.com": "Facebook",
  "instagram.com": "Instagram",
  "linkedin.com": "LinkedIn",
  "twitter.com": "Twitter",
  "x.com": "X",
  "youtube.com": "YouTube",
  "tiktok.com": "TikTok",
  "github.com": "GitHub",
  "flickr.com": "Flickr",
  "pinterest.com": "Pinterest",
  "threads.net": "Threads",
  "bsky.app": "Bluesky",
  "vimeo.com": "Vimeo",
};
/** What a link that is only a drawing is called: by its label, by where it leads, or by the drawing's own title. */
const drawnName = (n) => {
  // an editor leaves links with nothing in them behind; no one sees those, so there is no drawing to name
  if (
    !n.children.some((c) => typeof c !== "string") &&
    !["aria-label", "class", "id", "style"].some((k) => attr(n, k))
  )
    return "";
  const label = attr(n, "aria-label") || attr(n, "title");
  if (label) return label;
  let host = "";
  try {
    host = new URL(attr(n, "href")).hostname.replace(/^www\./, "");
  } catch {
    // an address within the site
  }
  if (Object.hasOwn(NETWORKS, host)) return NETWORKS[host];
  const title = find(n, (x) => x.tag === "title")[0];
  return title
    ? title.children
        .filter((c) => typeof c === "string")
        .join("")
        .replace(/\bicon\b[\s_-]*/gi, "")
        .trim()
    : "";
};

/** An element as markup. Attributes with no value are left out; true writes a bare one. */
export function tag(name, attrs = {}, inner = "") {
  let out = `<${name}`;
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    out += v === true ? ` ${k}` : ` ${k}="${escape(v)}"`;
  }
  return `${out}>${inner}</${name}>`;
}

const set = (s) => new Set(s.split(" "));
const INLINE = set(
  "a abbr b bdi bdo br cite code del dfn em i ins kbd label mark q s samp small span strike strong sub sup time u var wbr font tt big",
);
// inline tags that mean something; the others are taken off and their words kept
const KEPT_INLINE = set(
  "abbr b bdi bdo cite code del dfn em i ins kbd mark q s samp small strong sub sup time u var",
);
// Slider Revolution's own names, the same on every site that has it
const REVOLUTION = /(^|\s)(tp-banner|rev_slider|fullwidthbanner)(\s|$)/;
const GONE = set(
  "script style template link meta noscript svg canvas object embed input select textarea option head title map area",
);
const FIELDS = set("input select textarea");
// a control says this much at most; a longer one is a card someone made into a button
const CONTROL_WORDS = 5;
// a menu has at most this many words that are not links; with more it is writing that was marked up as a menu
const MENU_WORDS = 12;
// a form's wrapper with more than this beside the form has something else to say as well
const BESIDE_A_FORM = 200;
// a form with more writing in it than this is a page that happens to be in a form
const LONG_FORM = 800;
const KEEP_ATTRS = {
  ol: ["start", "type", "reversed"],
  td: ["colspan", "rowspan", "headers"],
  th: ["colspan", "rowspan", "scope", "headers"],
  time: ["datetime"],
  abbr: ["title"],
  dfn: ["title"],
  bdo: ["dir"],
};
const keptAttrs = (n) => {
  const out = {};
  for (const name of [...(KEEP_ATTRS[n.tag] || []), "lang"])
    if (attr(n, name)) out[name] = attr(n, name);
  return out;
};

/** A video's own address, whatever its player's address looks like; "" for anything that is not a video. */
export function videoOf(src) {
  let u;
  try {
    u = new URL(src);
  } catch {
    return "";
  }
  const host = u.hostname.replace(/^(www|m)\./, "");
  const path = u.pathname.split("/").filter(Boolean);
  if (host === "youtu.be" && path[0])
    return `https://www.youtube.com/watch?v=${path[0]}`;
  if (host === "youtube.com" || host === "youtube-nocookie.com") {
    const id =
      path[0] === "embed" || path[0] === "shorts" || path[0] === "live"
        ? path[1]
        : u.searchParams.get("v");
    return id && id !== "videoseries"
      ? `https://www.youtube.com/watch?v=${id}`
      : "";
  }
  if (host === "vimeo.com" || host === "player.vimeo.com") {
    const id = path.find((p) => /^\d+$/.test(p));
    return id ? `https://vimeo.com/${id}` : "";
  }
  return /\.(mp4|webm|ogv|m3u8)$/i.test(u.pathname) ? u.href : "";
}

/** The part of a page's address a HAX page is found by. */
export function slugOf(url) {
  let path;
  const { pathname } = new URL(url);
  try {
    path = decodeURIComponent(pathname);
  } catch {
    path = pathname;
  }
  const slug = path
    .toLowerCase()
    .replace(/\.(html?|php|aspx?|cfm|jsp)$/, "")
    .replace(/[^\p{L}\p{N}/_-]+/gu, "-")
    .split("/")
    .map((p) => p.replace(/^-+|-+$/g, ""))
    .filter(Boolean)
    .join("/");
  // HAXcms takes "pages/" out of every address it is given and renames a part that is only "x", where its own pages are:
  // a page has to go by the name it will have there, or no link finds it
  const kept = slug
    .split("pages/")
    .join("")
    .split("/")
    .filter(Boolean)
    .map((p) => (p === "x" ? "x-x" : p))
    .join("/");
  return kept || "home";
}

const headingIn = (n) =>
  find(n, (x) => /^(h[1-6]|summary|legend)$/.test(x.tag))[0];
/** Whether a link is the whole of a heading and leads to the panel it opens, as in a Bootstrap accordion. */
const headsPanel = (n, panel) =>
  n.tag === "a" &&
  attr(n, "href") === `#${attr(panel, "id")}` &&
  /^h[1-6]$/.test((n.parent || {}).tag) &&
  textOf(n.parent) === textOf(n);
/** Pairs of a control and what it shows, told by what a page has to say for a screen reader to follow it. */
function disclosures(node, kept) {
  const all = find(node, () => true).filter(kept);
  const byId = new Map();
  for (const n of all) if (attr(n, "id")) byId.set(attr(n, "id"), n);
  const pairs = [];
  const taken = new Set();
  for (const n of all) {
    if (n.tag === "details") {
      const summary = n.children.find((c) => is(c, set("summary")));
      if (summary) pairs.push({ label: summary, panel: n, less: summary });
      continue;
    }
    if (classesOf(n).includes("w-dropdown-toggle")) {
      const next = n.parent.children.find(
        (c) =>
          typeof c !== "string" && classesOf(c).includes("w-dropdown-list"),
      );
      if (next && textOf(n)) {
        taken.add(next);
        pairs.push({ label: n, panel: next });
      }
      continue;
    }
    const target =
      attr(n, "aria-controls") ||
      (n.attrs.has("data-toggle") || n.attrs.has("data-bs-toggle")
        ? (
            attr(n, "data-bs-target") ||
            attr(n, "data-target") ||
            attr(n, "href")
          ).replace(/^#/, "")
        : "");
    const panel = (target && byId.get(target)) || nextTo(n);
    if (!panel || taken.has(panel) || !textOf(n)) continue;
    // a button that hides the thing it stands in is not a heading for it
    let up = n.parent;
    while (up && up !== panel) up = up.parent;
    if (up === panel) continue;
    taken.add(panel);
    pairs.push({ label: n, panel });
  }
  // made by hand: a list of boxes that call themselves an accordion, each a title and what opens under it
  const used = new Set(pairs.flatMap((p) => [p.label, p.panel]));
  for (const list of [node, ...all]) {
    const items = list.children
      .filter((c) => c.attrs && kept(c))
      .map((item) => foldOf(item, list))
      .filter(Boolean);
    if (items.length < 2) continue;
    for (const pair of items)
      if (
        ![pair.panel, pair.label].some(
          (x) => used.has(x) || find(x, (y) => used.has(y)).length,
        )
      ) {
        used.add(pair.panel);
        pairs.push(pair);
      }
  }
  return pairs;
}
/** What a button that says it opens something, and not what, stands right above. */
function nextTo(n) {
  if (!n.attrs.has("aria-expanded") || attr(n, "aria-haspopup")) return null;
  const head = /^h[1-6]$/.test((n.parent || {}).tag) ? n.parent : n;
  if (n.tag !== "button" && head === n) return null;
  const row = ((head.parent && head.parent.children) || []).filter(
    (c) => c.attrs,
  );
  const next = row[row.indexOf(head) + 1];
  return next && /^(div|section|ul|dd)$/.test(next.tag) && textOf(next)
    ? next
    : null;
}
const FOLDS = /accordion|collapsib|collapse|(^|[\s_-])faqs?([\s_-]|$)|toggle/i;
function foldOf(item, list) {
  const kids = item.children.filter((c) => c.attrs);
  if (kids.length < 2 || kids.length > 3) return null;
  if (![list, item, ...kids].some((x) => FOLDS.test(attr(x, "class"))))
    return null;
  const [label, ...rest] = kids;
  const panel = rest.pop();
  const plain = (n) =>
    !find(n, (x) => /^(ul|ol|table|iframe)$/.test(x.tag)).length &&
    find(n, (x) => x.tag === "p").length < 2 &&
    (n.tag === "button" || !find(n, (x) => x.tag === "img").length);
  // between the two is at most the button that does it
  if (
    !/^(h[1-6]|p|div|span|button|dt)$/.test(label.tag) ||
    !/^(div|section|dd)$/.test(panel.tag) ||
    !plain(label) ||
    textOf(label).length > 200 ||
    textOf(panel).length < textOf(label).length ||
    !textOf(label) ||
    rest.some((x) => x.tag !== "button" && !attr(x, "href").startsWith("#"))
  )
    return null;
  return { label, panel, extra: rest };
}

// the layouts grid-plate has, by how many columns
const LAYOUTS = [
  "1-1",
  "2-1",
  "1-2",
  "3-1",
  "1-3",
  "1-1-1",
  "2-1-1",
  "1-2-1",
  "1-1-2",
  "2-1-2",
  "1-1-1-1",
].map((name) => {
  const parts = name.split("-").map(Number);
  const all = parts.reduce((a, b) => a + b);
  return { name, shares: parts.map((x) => x / all) };
});
/** The grid-plate layout nearest to some shares of a row, or "" when it has none with that many columns. */
export function layoutFor(shares) {
  const all = shares.reduce((a, b) => a + b, 0);
  const off = (l) =>
    l.shares.reduce((sum, x, i) => sum + Math.abs(x - shares[i] / all), 0);
  const fits = LAYOUTS.filter((l) => l.shares.length === shares.length);
  return fits.length
    ? fits.reduce((a, b) => (off(b) < off(a) - 0.001 ? b : a)).name
    : "";
}
// a picture with more words on it than this would hide some of them on a phone
const HERO_WORDS = 460;
// how wide the content of a page is taken to be, for widths given in pixels
const CONTENT = 1200;
/** A width as a share of the row it is in; null when it does not say. */
const shareOf = (value) => {
  const v = String(value || "");
  if (v.startsWith("calc(")) return sumOf(v);
  const percent = /([\d.]+)%/.exec(v);
  if (percent) return Math.min(1, parseFloat(percent[1]) / 100);
  const px = /^([\d.]+)(px|r?em)$/.exec(v);
  return px
    ? Math.min(1, (parseFloat(px[1]) * (px[2] === "px" ? 1 : 16)) / CONTENT)
    : null;
};
/** What a calc() comes to as a share of the row; null when it holds something else than lengths and numbers. */
export function sumOf(value) {
  const parts = value
    .replaceAll("calc(", "(")
    .match(/\d*\.?\d+(?:%|px|r?em)?|[-+*/()]|[^\s]/g);
  let at = 0;
  const one = () => {
    const x = parts[at++];
    if (x === "(") {
      const inner = sum();
      return parts[at++] === ")" ? inner : NaN;
    }
    if (x === "-") return -one();
    const m = /^(\d*\.?\d+)(%|px|r?em)?$/.exec(x || "");
    if (!m) return NaN;
    const n = parseFloat(m[1]);
    if (!m[2]) return n;
    return m[2] === "%" ? n / 100 : (n * (m[2] === "px" ? 1 : 16)) / CONTENT;
  };
  const product = () => {
    let n = one();
    while (parts[at] === "*" || parts[at] === "/")
      n = parts[at++] === "*" ? n * one() : n / one();
    return n;
  };
  const sum = () => {
    let n = product();
    while (parts[at] === "+" || parts[at] === "-")
      n = parts[at++] === "+" ? n + product() : n - product();
    return n;
  };
  const n = sum();
  return at === parts.length && Number.isFinite(n) && n > 0
    ? Math.min(1, n)
    : null;
}
/** The tracks of a grid as shares of its width, for `count` things to put in it; [] when it cannot be told. */
export function tracksOf(value, count, room = CONTENT) {
  const sizes = [];
  for (const x of splitTop(String(value || ""), " ")) {
    const repeat = /^repeat\(\s*([\w-]+)\s*,\s*([^]+)\)$/.exec(x);
    if (!repeat) {
      if (x[0] !== "[") sizes.push(x);
      continue;
    }
    const inner = splitTop(repeat[2], " ").filter((y) => y[0] !== "[");
    let times = parseInt(repeat[1], 10);
    if (Number.isNaN(times)) {
      const least = /([\d.]+)(px|r?em)/.exec(inner[0] || "");
      if (!least) return [];
      times = Math.floor(
        room / (parseFloat(least[1]) * (least[2] === "px" ? 1 : 16)),
      );
      if (repeat[1] === "auto-fit") times = Math.min(times, count);
    }
    if (times < 1 || times > 24) return [];
    for (let i = 0; i < times; i++) sizes.push(...inner);
  }
  const fixed = sizes.map((x) =>
    /fr/.test(x) || !/\d/.test(x) ? null : shareOf(x),
  );
  const left = Math.max(0, 1 - fixed.reduce((a, b) => a + (b || 0), 0));
  const fr = sizes.map((x, i) =>
    fixed[i] !== null ? 0 : parseFloat((/([\d.]+)fr/.exec(x) || [])[1]) || 1,
  );
  const all = fr.reduce((a, b) => a + b, 0) || 1;
  return sizes.map((_, i) => fixed[i] ?? (fr[i] / all) * left);
}

/**
 * Convert one body. `context` is { scheme, answers, url, linkTo(href), altFor(src), title }. Returns { html, notes,
 * omitted }: the markup, what a person should look at, and the elements whose words were left out on purpose.
 */
export function convertBody(body, without, context) {
  const notes = [];
  const note = (what, detail) => notes.push({ what, ...detail });
  const gone = new Set();
  const styleOf = context.styleOf || null;
  const styled = (n, name) => (styleOf ? styleOf(n).get(name) || "" : "");
  // what was not brought over on purpose, so that its words are not counted as lost
  const omitted = new Set();
  const live = (n) => !without.has(n) && !gone.has(n);
  const url = context.url;
  const absolute = (v) => {
    try {
      const u = new URL(v, url);
      return /^(https?|mailto|tel|sms):$/.test(u.protocol) ? u.href : "";
    } catch {
      return "";
    }
  };
  const inside = (n, test) =>
    find(n, test).filter((x) => {
      for (let y = x; y && y !== n; y = y.parent) if (!live(y)) return false;
      return true;
    });
  const said = (n) => textOf(n, new Set([...without, ...gone]));
  const link = (n) => {
    const href = attr(n, "href");
    return href ? context.linkTo(href) || absolute(href) : "";
  };

  // a badge or a mark the page draws small is not blown up to the width of the page
  const small = new Map();
  // how wide a page draws a picture, as far as it says: 0 when it does not
  const widthOf = (img, source) => {
    if (!styleOf) return 0;
    const px = (n, k) => {
      const m = /^([\d.]+)(px|r?em)$/.exec(styled(n, k));
      return m ? parseFloat(m[1]) * (m[2] === "px" ? 1 : 16) : 0;
    };
    const said = [img, img.parent]
      .filter((n) => n && n.attrs)
      .flatMap((n) => [px(n, "width"), px(n, "max-width")])
      .filter((w) => w > 1);
    if (said.length) return Math.min(...said);
    const tall = px(img, "height") || px(img, "max-height");
    if (tall && tall <= SMALL / 2) return tall;
    const own = /^\d+(px)?$/.test(attr(img, "width"))
      ? parseInt(attr(img, "width"), 10)
      : 0;
    if (own) return own;
    // a drawing called an icon is one
    return /icon[^/]*\.(svg|png)([?#]|$)|icons?\/[^?#]*\.(svg|png)([?#]|$)/i.test(
      source || "",
    )
      ? 64
      : 0;
  };
  // of two pictures in one place the second is for when the pointer is on it, or for a dark page
  const fileOf = (img) => pictureOf(img, url).split(/[?#]/)[0].split("/").pop();
  const isSpare = (img) => {
    const near = [img.parent, img.parent && img.parent.parent]
      .filter((n) => n && n.attrs)
      .map((n) => find(n, (x) => x.tag === "img"))
      .find((all) => all.length > 1);
    if (!near || near.length > 3) return false;
    const off = (n) => {
      const names = attr(n, "class");
      return (
        styled(n, "display") === "none" ||
        styled(n, "visibility") === "hidden" ||
        styled(n, "opacity") === "0" ||
        /(^|[\s_-])(dark|hover)([\s_-]|$)/i.test(names)
      );
    };
    // an icon in a second colour says the same thing again
    const again =
      attr(img, "alt") &&
      near.length === 2 &&
      near[1] === img &&
      attr(near[0], "alt") === attr(img, "alt") &&
      fileOf(near[0]) === fileOf(img);
    return again || (off(img) && near.some((n) => n !== img && !off(n)));
  };
  // a column stretches what is in it, so there a picture's width is said as a part of the column
  const roomFor = (width, share) => {
    const part = share < 1 ? width / (share * PAGE) : 1;
    return part < 0.8
      ? {
          "data-width": part < 0.35 ? 25 : part < 0.6 ? 50 : 75,
          "data-margin": "center",
        }
      : {};
  };
  const shown = (attrs, img) => {
    const width = widthOf(img, attrs.source);
    if (!width || width > SMALL) return tag("media-image", attrs);
    const html = tag("media-image", {
      ...attrs,
      size: "small",
      ...roomFor(width, across),
    });
    small.set(html, width);
    return html;
  };
  // badges and marks in lines of up to four, which is as many columns as a grid-plate has
  const inLines = (all) => {
    const lines = Math.ceil(all.length / 4);
    const long = Math.ceil(all.length / lines);
    return Array.from({ length: lines }, (_, i) =>
      all.slice(i * long, (i + 1) * long),
    )
      .filter((line) => line.length)
      .map((line) =>
        tag(
          "grid-plate",
          { layout: layoutFor(Array(long).fill(1 / long)) },
          line
            .map((h, i) => {
              const part = roomFor(small.get(h), 1 / long)["data-width"];
              const now = part
                ? ` size="small" data-width="${part}" data-margin="center"`
                : "";
              return inSlot(h.replace(MADE_SMALL, now), i);
            })
            .join(""),
        ),
      );
  };
  // several of them after each other are a row
  const inRows = (all) => {
    // the same picture twice in a row is one cut for two sizes of screen, and a line three times is drawn that often
    const out = all.filter(
      (h, i) =>
        h !== all[i - 1] ||
        !(
          h.startsWith("<media-image") ||
          (/^<p[ >]/.test(h) && (h === all[i - 2] || h === all[i + 1]))
        ),
    );
    if (!small.size) return out;
    const made = [];
    let run = [];
    const end = () => {
      const all = [...new Set(run)];
      made.push(
        ...(all.length > 2
          ? across < 1
            ? [
                tag(
                  "image-gallery",
                  { mode: "masonry" },
                  all.map((h) => h.replace(MADE_SMALL, "")).join(""),
                ),
              ]
            : inLines(all)
          : run),
      );
      run = [];
    };
    for (const h of out)
      if (small.has(h)) run.push(h);
      else {
        end();
        made.push(h);
      }
    end();
    return made;
  };
  const isDrawn = (x) =>
    x.tag === "img" && !BLANK.test(pictureOf(x, url) || "");
  const picture = (img, more = {}) => {
    // the foot's pictures are marks drawn for the old band; the theme has the logo
    if (context.menus) return "";
    const src = pictureOf(img, url);
    if (!src || BLANK.test(src)) return "";
    if (isSpare(img) || PLAY.test(src)) return "";
    if (/^(pattern|texture)\b/i.test(attr(img, "alt"))) {
      note("left out", { kind: "decoration", src });
      return "";
    }
    if (context.isMark && !more.link && context.isMark(img, src)) {
      note("left out", { kind: "decoration", src });
      return "";
    }
    let alt = img.attrs.has("alt") ? attr(img, "alt") : null;
    // a file's name is not a description, but it can hold one
    if (
      alt &&
      /^\S*\.(jpe?g|png|gif|webp|heic)$|\.(jpe?g|png|gif|webp|heic)$/i.test(alt)
    ) {
      const named = alt
        .replace(/\.\w+$/, "")
        .replace(/[_\s-]+/g, " ")
        .trim();
      note("alt", { src, was: alt });
      alt =
        /^(unnamed|image|img|photo|picture|untitled|screen ?shot|dsc|\W|\d)/i.test(
          named,
        ) || !/\p{L}{3}/u.test(named)
          ? ""
          : named;
      if (!alt) return shown({ source: src, alt, ...more }, img);
    }
    // a drawing the page itself says means nothing is an icon of the old design
    if (alt === "" && /\.svg([?#]|$)/i.test(src)) return "";
    if (!alt) {
      const known = context.altFor(src);
      if (known) alt = known;
      else if (alt === null) note("alt", { src });
    }
    return shown({ source: src, alt: alt || "", ...more }, img);
  };
  const frame = (n) => {
    const from = attr(n, "src") || attr(n, "data-src");
    const src = from ? absolute(from) : "";
    if (!src) {
      // filled in by a script once the page is open, so what it shows is not in the page
      note("embed", { src: "" });
      return "";
    }
    const video = videoOf(src);
    const title = attr(n, "title");
    if (video)
      return tag("video-player", { source: video, "media-title": title });
    // a counter or a "like" button, not something to read
    const px = (k) => parseInt(attr(n, k), 10) || Infinity;
    if (px("width") <= 200 && px("height") <= 60) {
      note("left out", { kind: "decoration", src });
      return "";
    }
    note("embed", { src });
    return tag("iframe-loader", {
      source: src,
      height: /^\d+$/.test(attr(n, "height"))
        ? `${attr(n, "height")}px`
        : "500px",
      width: "100%",
    });
  };
  const media = (n) => {
    const own = attr(n, "src") || attr(n, "data-src");
    const from = own || attr(find(n, (x) => x.tag === "source")[0] || n, "src");
    const src = from ? absolute(from) : "";
    if (!src) return "";
    const track = find(n, (x) => x.tag === "track")[0];
    return tag(n.tag === "audio" ? "audio-player" : "video-player", {
      source: src,
      "media-title": attr(n, "title") || attr(n, "aria-label"),
      track: track ? absolute(attr(track, "src")) : undefined,
    });
  };
  const code = (n) => {
    const pre = n.tag === "pre" ? n : inside(n, (x) => x.tag === "pre")[0];
    if (!pre) return null;
    // code keeps its line ends, and the tags a highlighter put in it are only colours
    let raw = "";
    const go = (x) => {
      for (const c of x.children)
        if (typeof c === "string") raw += c;
        else if (c.tag === "br") raw += "\n";
        else if (!GONE.has(c.tag)) {
          go(c);
          // some highlighters make a line an element of its own
          if (
            /(^|\s)(token-line|line)(\s|$)/.test(attr(c, "class")) &&
            !raw.endsWith("\n")
          )
            raw += "\n";
        }
    };
    go(pre);
    if (!raw.trim()) return "";
    const names = [n, pre, ...find(pre, (x) => x.tag === "code")].flatMap(
      classesOf,
    );
    const named = names
      .map((c) => /^(?:language|lang|highlight-source)-([\w+#-]+)$/.exec(c))
      .find(Boolean);
    const lang = named ? named[1].toLowerCase() : "";
    const type =
      {
        js: "javascript",
        jsx: "javascript",
        ts: "javascript",
        sh: "bash",
        shell: "bash",
        console: "bash",
        yml: "yaml",
      }[lang] ||
      (/^(javascript|html|css|xml|json|yaml|php|bash)$/.test(lang)
        ? lang
        : "text");
    // the characters are as the page wrote them, so what was escaped there still is
    return `<code-sample type="${type}" copy-clipboard-button><template preserve-content="preserve-content">${raw
      .replace(/^\n+/, "")
      .trimEnd()
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")}</template></code-sample>`;
  };
  const collapse = (heading, html) =>
    tag("a11y-collapse", { heading, "heading-button": true }, html);

  // ---- inline ----
  const inline = (nodes, linked) => {
    let out = "";
    for (const c of nodes) {
      if (typeof c === "string") {
        out += c
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;")
          .replace(/\s+/g, " ");
        continue;
      }
      if (!live(c) || GONE.has(c.tag)) continue;
      if (c.tag === "br" || c.tag === "wbr") {
        out += c.tag === "br" ? "<br>" : "";
        continue;
      }
      let inner = inline(c.children, linked || c.tag === "a");
      // a link that is only a drawing says what it is for in its label
      if (
        !inner.trim() &&
        c.tag === "a" &&
        !inside(c, (x) => x.tag === "img").length
      )
        inner = escape(drawnName(c));
      if (!inner.trim()) {
        out += inner ? " " : "";
        continue;
      }
      if (c.tag === "a") {
        const href = linked ? "" : link(c);
        const made = href ? tag("a", { href }, inner) : inner;
        // the first link of a column in a footer is what the column is called
        out += isStrong(c) ? `<strong>${made}</strong>` : made;
      } else if (KEPT_INLINE.has(c.tag)) out += tag(c.tag, keptAttrs(c), inner);
      else out += inner;
    }
    return out;
  };
  // left out like the rest of its kind, but not without a look
  const read = (n) => FIELDS.has(n.tag) || isTemplate(n);
  // only what flows in a line, all the way down
  const flows = (n) =>
    typeof n === "string" ||
    !live(n) ||
    (GONE.has(n.tag) && !read(n)) ||
    (INLINE.has(n.tag) && !partHere(n) && n.children.every(flows));
  const parts = new Map();
  const partHere = (n) => {
    if (!parts.has(n)) parts.set(n, partOf(n, context.scheme, context.answers));
    const p = parts.get(n);
    return p && p.kind !== "layout" && p.kind !== "text" ? p : null;
  };

  // ---- blocks ----
  const fills = new Map();
  const solid = (n) => {
    if (!styleOf) return "";
    if (!fills.has(n)) fills.set(n, fillOf(n, styleOf));
    return fills.get(n);
  };
  const behind = (n) => {
    for (let x = n; x && x.attrs; x = x.parent) {
      const c = solid(x);
      if (c) return c;
    }
    return "#ffffff";
  };
  // a link with a colour of its own to stand on is a button
  const isStrong = (n) =>
    context.menus &&
    n.tag === "a" &&
    parseInt(styled(n, "font-weight"), 10) >= 700;
  const isButton = (n) => {
    if (
      !styleOf ||
      typeof n === "string" ||
      n.tag !== "a" ||
      context.menus ||
      !live(n)
    )
      return false;
    const fill = solid(n);
    const label = said(n);
    return Boolean(
      fill &&
        label &&
        label.length <= 60 &&
        link(n) &&
        fill !== behind(n.parent) &&
        n.children.every(flows),
    );
  };
  // links a footer has side by side stay on one line
  const inRow = (links) =>
    `<p>${links
      .map((c) => inline([c]).trim())
      .filter(Boolean)
      .join(" | ")}</p>`;
  // words set in the middle stay there; HAX's own headings and paragraphs start at the side
  const middle = (n) =>
    n && !context.menus && styled(n, "text-align") === "center"
      ? "center"
      : undefined;
  const owners = new Map(
    [body, ...find(body, () => true)].map((n) => [n.children, n]),
  );
  const blocks = (nodes, linked = "") => {
    const out = [];
    const owner =
      owners.get(nodes) ||
      (nodes.find((c) => typeof c !== "string") || {}).parent;
    // a link drawn like a button in the middle of a sentence is a word of it
    const spoken = nodes.some((c) => isButton(c))
      ? words(
          nodes
            .filter((c) => typeof c === "string" || (flows(c) && c.tag !== "a"))
            .map((c) => (typeof c === "string" ? c : said(c)))
            .join(" "),
        ).length > 3
      : false;
    let run = [];
    const flush = () => {
      // links side by side with nothing between them were buttons in a row
      const real = run.filter((c) => typeof c !== "string" || c.trim());
      if (
        real.length > 1 &&
        real.every((c) => c.tag === "a" && link(c) && (said(c) || drawnName(c)))
      ) {
        run = [];
        if (context.menus) {
          out.push(inRow(real));
          return;
        }
        out.push(
          tag(
            "ul",
            {},
            real.map((c) => tag("li", {}, inline([c]).trim())).join(""),
          ),
        );
        return;
      }
      const html = tidyBreaks(inline(run, Boolean(linked)));
      run = [];
      // a paragraph of only invisible characters is a blank line someone's editor made
      if (
        /[^\s\u200b-\u200d\u2060\ufeff]/.test(
          html.replace(/&(nbsp|#160|zwnj|zwj|#820[345]);/g, ""),
        )
      )
        out.push(
          tag(
            "p",
            { "data-text-align": middle(owner) },
            linked ? tag("a", { href: linked }, html) : html,
          ),
        );
    };
    for (const c of nodes) {
      if (typeof c !== "string" && (!live(c) || (GONE.has(c.tag) && !read(c))))
        continue;
      if (!spoken && isButton(c)) {
        flush();
        out.push(tag("simple-cta", { label: said(c), link: link(c) }));
      } else if (flows(c)) run.push(c);
      else {
        flush();
        out.push(...block(c, linked));
      }
    }
    flush();
    return inRows(out.filter(Boolean));
  };
  // the inside of a list item or a cell: one paragraph alone needs no <p>
  const within = (n) => {
    const html = blocks(n.children);
    return html.length === 1 && /^<p( [^>]*)?>[^]*<\/p>$/.test(html[0])
      ? html[0].replace(/^<p[^>]*>|<\/p>$/g, "")
      : html.join("");
  };
  const less = (n, what, build) => {
    gone.add(what);
    const html = build();
    gone.delete(what);
    return html;
  };

  const omit = (n, what, detail) => {
    omitted.add(n);
    if (said(n)) note(what, { ...detail, words: said(n).slice(0, 80) });
    return [];
  };

  // the rows of a SharePoint list as a list of links: each thing once, however many lists of the page hold it
  const listedOnce = new Set();
  const listed = (rows, heads) => {
    const clean = (c) =>
      c
        ? said(c)
            .replace(/[\u200b\s]+/g, " ")
            .trim()
        : "";
    const items = [];
    for (const r of rows) {
      const cells = r.children.filter((c) => c.tag === "td");
      if (cells.length !== heads.length) continue;
      const under = (name) => cells[heads.findIndex((h) => name.test(h))];
      const title = clean(under(/^\W*Title/)) || clean(under(/^\W*Name/));
      // the title links to the form that edits it; where it goes is in a column of its own
      const href = cells
        .flatMap((c) => inside(c, (x) => x.tag === "a"))
        .map(link)
        .find((to) => to && !/\/_layouts\/|^javascript:/i.test(to));
      const date = clean(under(/PublicationDate|^Start (Date|Time)/)).replace(
        / 12:00 AM$/,
        "",
      );
      const once = `${date} ${title} ${href}`;
      if (!title || listedOnce.has(once)) continue;
      listedOnce.add(once);
      const about = clean(under(/^Desc(ription)?(?![a-z])/));
      items.push(
        tag(
          "li",
          {},
          (date ? `${escape(date)}: ` : "") +
            (href ? tag("a", { href }, escape(title)) : escape(title)) +
            (about && about !== title ? `<br>${escape(about)}` : ""),
        ),
      );
    }
    return items.length ? [tag("ul", {}, items.join(""))] : [];
  };

  const unfilled = settle(body, without, (n) => {
    gone.add(n);
    omitted.add(n);
  });
  if (unfilled.length)
    note("left out", {
      kind: "script",
      parts: unfilled.length,
      words: unfilled.join(" / ").slice(0, 80),
    });

  if (styleOf) {
    // a page often holds the same thing twice, once for phones; the copy a wide screen does not show is not needed.
    // What is hidden and said nowhere else (an answer, a tab) is content and stays
    const hidden = find(
      body,
      (n) =>
        (styled(n, "display") === "none" ||
          styled(n, "visibility") === "hidden") &&
        textOf(n) &&
        !without.has(n),
    );
    const flat = (t) => t.toLowerCase().replace(/\s+/g, " ").trim();
    const drop = (n) => {
      gone.add(n);
      omitted.add(n);
    };
    if (hidden.length) {
      // the first lines of something, shown until it is opened: the whole of it is what the page says
      for (const n of hidden) {
        const all = flat(textOf(n));
        const row = (n.parent && n.parent.children) || [];
        for (const x of row.slice(0, row.indexOf(n)).slice(-4)) {
          if (typeof x === "string" || hidden.includes(x)) continue;
          const start = flat(
            textOf(x, new Set(find(x, (y) => isToggle(y, n.parent)))),
          ).replace(/[\s.\u2026]+$/, "");
          if (start.length < 40 || !all.startsWith(start)) continue;
          drop(x);
          find(n, (y) => isToggle(y, n.parent)).forEach(drop);
        }
      }
      const shown = flat(textOf(body, new Set([...without, ...hidden])));
      for (const n of hidden) if (shown.includes(flat(textOf(n)))) drop(n);
    }
    // a phrase said over and over behind the page is a pattern made of words
    for (const n of find(body, (x) =>
      /absolute|fixed/.test(styled(x, "position")),
    ))
      if (isPattern(textOf(n))) {
        drop(n);
        note("left out", { kind: "pattern", words: textOf(n).slice(0, 80) });
      }
  }
  // the name a menu has for screen readers only is not something to print over it
  if (context.menus)
    for (const n of find(body, (x) =>
      /(^|\s)(visually-hidden|sr-only|screen-reader-text)(\s|$)/.test(
        attr(x, "class"),
      ),
    ))
      gone.add(n);
  const whole = words(said(body)).length;
  // menus are HAX's own to print; writing that was marked up as one is not a menu, nor is all a page has
  const menu = (n, kind) => {
    if (context.menus) return null;
    return isWriting(n) || words(said(n)).length > whole / 2
      ? null
      : omit(n, "left out", { kind });
  };

  // what each kind of part becomes; null means "not this one, take it as plain HTML"
  const KINDS = {
    space: () => [],
    divider: () => ["<hr>"],
    navigation: (n) => menu(n, "navigation"),
    social: (n) => menu(n, "social"),
    account: (n) => menu(n, "account"),
    form: (n) => {
      if (!inside(n, (x) => FIELDS.has(x.tag)).length) return null;
      const form = inside(n, (x) => x.tag === "form")[0];
      return form && said(n).length - said(form).length > BESIDE_A_FORM
        ? null
        : omit(n, "form", {});
    },
    code: (n) => {
      const made = code(n);
      return made === null ? null : [made];
    },
    button: (n) => {
      const links = [n, ...inside(n, (x) => x.tag === "a")].filter(
        (x) => x.tag === "a" && link(x),
      );
      const label = said(n);
      return links.length === 1 &&
        label &&
        label.length <= 80 &&
        said(links[0]) === label
        ? [tag("simple-cta", { label, link: link(links[0]) })]
        : null;
    },
    quote: (n) => {
      const by = inside(n, (x) => /^(cite|figcaption|footer)$/.test(x.tag))[0];
      const plain = (html) => html.replace(/<(\/?)h[1-6]>/g, "<$1p>");
      const build = () => {
        const q =
          n.tag === "blockquote"
            ? n
            : inside(n, (x) => x.tag === "blockquote")[0] || n;
        return blocks(
          q === n
            ? n.children
            : [...before(n, q), ...q.children, ...after(n, q)],
        ).join("");
      };
      // words made large are still the quote, not a heading of the page
      const html = plain(by ? less(n, by, build) : build());
      return html
        ? [
            tag(
              "block-quote",
              {
                citation: by
                  ? said(by).replace(/^[\s\u2013\u2014-]+/, "")
                  : undefined,
              },
              html,
            ),
          ]
        : null;
    },
    callout: (n) => {
      const heading =
        inside(n, (x) =>
          classesOf(x).some((c) => /title|heading/i.test(c)),
        )[0] || headingIn(n);
      const name = classesOf(n).join(" ").toLowerCase();
      const status = /danger|error/.test(name)
        ? "stop"
        : /warn|caution/.test(name)
          ? "warning"
          : /success/.test(name)
            ? "success"
            : /tip/.test(name)
              ? "tip"
              : "info";
      const html = heading
        ? less(n, heading, () => blocks(n.children).join(""))
        : blocks(n.children).join("");
      return html
        ? [
            tag(
              "stop-note",
              {
                title: heading
                  ? said(heading).replace(/^./u, (c) => c.toUpperCase())
                  : "Note",
                status,
              },
              tag("div", { slot: "message" }, html),
            ),
          ]
        : null;
    },
    gallery: (n) => {
      const imgs = inside(n, (x) => x.tag === "img");
      const made = imgs.map((i) => {
        const fig = up(i, n, "figure");
        const caption = fig && inside(fig, (x) => x.tag === "figcaption")[0];
        const a = up(i, n, "a");
        return picture(i, {
          caption: caption ? said(caption) : undefined,
          link:
            a && !/\.(jpe?g|png|webp|gif)(\?|$)/i.test(attr(a, "href"))
              ? link(a)
              : undefined,
        });
      });
      const unique = [...new Set(made.filter(Boolean))];
      const captions = inside(n, (x) => x.tag === "figcaption")
        .map(said)
        .join(" ").length;
      // a gallery with writing of its own is more than its pictures
      return unique.length >= 2 && said(n).length - captions <= 40
        ? [tag("image-gallery", { mode: "masonry" }, unique.join(""))]
        : null;
    },
    carousel: (n) => {
      const imgs = [
        ...new Set(
          inside(n, (x) => x.tag === "img")
            .map((i) => picture(i))
            .filter(Boolean),
        ),
      ];
      if (imgs.length >= 2 && said(n).length <= 40)
        return [
          tag(
            "play-list",
            { navigation: true, pagination: true },
            imgs.join(""),
          ),
        ];
      note("simplified", { kind: "carousel", words: said(n).slice(0, 80) });
      return null;
    },
    accordion: (n) => {
      // already folded where the page itself said what opens what
      if (find(n, (x) => replaced.has(x)).length) return null;
      const pairs = disclosures(n, (x) => insideLive(x, n));
      if (!pairs.length) {
        note("simplified", { kind: "accordion", words: said(n).slice(0, 80) });
        return null;
      }
      return folded(n, pairs);
    },
    tabs: (n) => {
      const all = inside(n, () => true);
      let pairs = all
        .filter((x) => attr(x, "role") === "tab" && said(x))
        .map((x) => ({
          label: x,
          panel: all.find(
            (y) => attr(y, "id") && attr(y, "id") === attr(x, "aria-controls"),
          ),
        }));
      if (!pairs.length || pairs.some((p) => !p.panel)) {
        // tools that name no panel keep the two lists in the same order
        const labels = all.filter(
          (x) =>
            attr(x, "role") === "tab" ||
            classesOf(x).includes("w-tab-link") ||
            (x.tag === "label" && attr(x, "for")),
        );
        const panels = all.filter(
          (x) =>
            attr(x, "role") === "tabpanel" ||
            classesOf(x).some(
              (c) => c === "w-tab-pane" || c === "tabbed-block",
            ),
        );
        pairs =
          labels.length > 1 && labels.length === panels.length
            ? labels.map((label, i) => ({ label, panel: panels[i] }))
            : [];
      }
      if (pairs.length < 2) {
        note("simplified", { kind: "tabs", words: said(n).slice(0, 80) });
        return null;
      }
      return [
        tag(
          "a11y-tabs",
          {},
          pairs
            .map((p) =>
              tag(
                "a11y-tab",
                { label: said(p.label) },
                blocks(p.panel.children).join(""),
              ),
            )
            .join(""),
        ),
      ];
    },
    card: (n) => {
      const heads = inside(n, (x) => /^h[1-6]$/.test(x.tag));
      const imgs = inside(n, (x) => x.tag === "img" && pictureOf(x, url));
      const links = [
        ...(n.tag === "a" ? [n] : []),
        ...inside(n, (x) => x.tag === "a"),
      ].filter(link);
      const to = [...new Set(links.map(link))];
      if (
        !heads.length ||
        new Set(heads.map(said)).size !== 1 ||
        imgs.length > 1 ||
        to.length > 1 ||
        said(n).length > 600
      )
        return null;
      if (
        inside(n, (x) => /^(ul|ol|table|iframe|video|audio|form)$/.test(x.tag))
          .length
      )
        return null;
      const title = said(heads[0]);
      // the words of the link, unless it is the heading or wraps the whole card
      const button = links.find(
        (a) =>
          a !== n &&
          !inside(a, (x) => x === heads[0]).length &&
          !up(a, n, heads[0].tag) &&
          said(a) &&
          said(a).length <= 40,
      );
      // a card that is one big link still says somewhere in it what the link does
      const call =
        button ||
        (n.tag === "a" &&
          inside(
            n,
            (x) =>
              /(^|[\s_-])(link|button|btn|more|action)([\s_-]|$)/i.test(
                attr(x, "class"),
              ) &&
              said(x) &&
              said(x) !== title &&
              said(x).length <= 40,
          )[0]);
      const skip = [...heads, ...(call ? [call] : []), ...imgs];
      for (const x of skip) gone.add(x);
      const flat = inside(n, (x) => x.tag === "a");
      const html =
        flat.length || n.tag === "a"
          ? tag("p", {}, inline([n], true).trim())
          : blocks(n.children).join("");
      for (const x of skip) gone.delete(x);
      const img = imgs[0] ? altAndSource(imgs[0]) : {};
      return [
        tag(
          "ddd-card",
          {
            title,
            ...img,
            href: to[0],
            label: call ? said(call) : undefined,
          },
          html === "<p></p>" ? "" : html,
        ),
      ];
    },
    hero: (n) => {
      const heads = inside(n, (x) => /^h[1-6]$/.test(x.tag));
      const imgs = inside(n, (x) => x.tag === "img" && pictureOf(x, url));
      if (imgs.length !== 1 || heads.length > 1 || said(n).length > 500)
        return null;
      gone.add(imgs[0]);
      if (heads[0]) gone.add(heads[0]);
      const html = blocks(n.children).join("");
      gone.delete(imgs[0]);
      if (heads[0]) gone.delete(heads[0]);
      const { src, alt } = altAndSource(imgs[0]);
      const title = heads[0] ? said(heads[0]) : "";
      return [
        tag(
          "ddd-hero",
          {
            source: src,
            alt,
            heading: title && title !== context.title ? title : undefined,
          },
          html,
        ),
      ];
    },
  };
  // Slider Revolution: pictures as wide as the page with words laid over them, each of them a link at times
  const revolution = (n) => {
    const slides = inside(
      n,
      (x) =>
        x.tag === "rs-slide" ||
        (x.tag === "li" && x.parent.tag === "ul" && x.parent.parent === n),
    );
    const made = slides.map((s) => {
      const img = inside(s, (x) => x.tag === "img" && pictureOf(x, url))[0];
      if (!img || said(s).length > 500) return null;
      const href = attr(s, "data-link");
      const to = href ? context.linkTo(href) || absolute(href) : "";
      const button = to && inside(s, (x) => x.tag === "button" && said(x))[0];
      const html = less(s, img, () => blocks(s.children));
      const title = /^<h[1-6][^>]*>([^<]*)<\/h[1-6]>$/.exec(html[0] || "");
      if (title) html.shift();
      if (button)
        html.push(tag("simple-cta", { label: said(button), link: to }));
      const { src, alt } = altAndSource(img);
      return tag(
        "ddd-hero",
        { source: src, alt, heading: title ? decode(title[1]) : undefined },
        html.join(""),
      );
    });
    if (!made.length || !made.every(Boolean)) return null;
    return made.length > 1
      ? [
          tag(
            "play-list",
            { navigation: true, pagination: true },
            made.join(""),
          ),
        ]
      : made;
  };
  const altAndSource = (img) => {
    const made = picture(img);
    const src = pictureOf(img, url);
    const alt = attr(img, "alt") || context.altFor(src) || "";
    return made ? { src, alt } : {};
  };
  const insideLive = (x, n) => {
    for (let y = x; y && y !== n; y = y.parent) if (!live(y)) return false;
    return true;
  };
  const up = (x, stop, name) => {
    for (let y = x.parent; y && y !== stop; y = y.parent)
      if (y.tag === name) return y;
    return null;
  };
  // what stands beside a node inside its ancestor, so that taking the node apart loses nothing
  const holds = (n, x) => n === x || find(n, (y) => y === x).length > 0;
  const before = (n, x) => {
    const i = n.children.findIndex((c) => typeof c !== "string" && holds(c, x));
    if (i < 0) return [];
    const c = n.children[i];
    return [...n.children.slice(0, i), ...(c === x ? [] : before(c, x))];
  };
  const after = (n, x) => {
    const i = n.children.findIndex((c) => typeof c !== "string" && holds(c, x));
    if (i < 0) return [];
    const c = n.children[i];
    return [...(c === x ? [] : after(c, x)), ...n.children.slice(i + 1)];
  };
  // a set of things that open: each becomes a collapse where it stood, and what is around them stays
  const folded = (n, pairs) => {
    const made = [];
    // from the last to the first, so that one inside another is done before the one around it
    for (const { label, panel, extra, less: head } of [...pairs].reverse()) {
      // the sign that turns with it, drawn as a letter
      const heading = said(label)
        .replace(/\s*([+\u2212\u2013\u25be\u25bc\u203a-]|open close)$/i, "")
        .trim();
      const build = () => blocks(panel.children).join("");
      const html = head ? less(panel, head, build) : build();
      // with nothing to open, its label is only words on the page
      if (!html || !heading) continue;
      replaced.set(panel, collapse(heading, html));
      made.push(panel);
      if (!head) for (const x of [label, ...(extra || [])]) gone.add(x);
    }
    const out = blocks(n.children);
    for (const panel of made) replaced.delete(panel);
    for (const { label, extra } of pairs)
      for (const x of [label, ...(extra || [])]) gone.delete(x);
    const only = out.every((h) => h.startsWith("<a11y-collapse"));
    return out.length > 1 && only
      ? [tag("a11y-collapse-group", {}, out.join(""))]
      : out;
  };
  const replaced = new Map();
  const opened = new Set();

  // what links to a place in the page land on: a heading's own id, or that of a wrapper it is the first heading of
  const anchorOf = (h) => {
    for (let x = h; x && x !== body; x = x.parent)
      if (attr(x, "id"))
        return x === h || headingIn(x) === h ? attr(x, "id") : undefined;
    return undefined;
  };

  // things side by side on a wide screen stay side by side. Told from the page's own styles: a grid's tracks, what a
  // flexible row's items ask for, the width of what floats
  // words set large and bold on their own line are a heading to everyone but a screen reader, until they are one
  const looksLikeHeading = (n) => {
    if (!styleOf || !/^(p|div|span)$/.test(n.tag)) return 0;
    const text = said(n);
    if (
      !text ||
      text.length > 120 ||
      words(text).length < 1 ||
      !n.children.every(flows)
    )
      return 0;
    // the element that holds the words decides, so that one around it does not count for it
    const holds =
      find({ children: [n] }, (x) =>
        x.children.some((c) => typeof c === "string" && c.trim()),
      )[0] || n;
    const size = parseFloat(styled(holds, "font-size")) || 16;
    const weight = styled(holds, "font-weight");
    if (
      !(parseInt(weight, 10) >= 600 || weight === "bold") ||
      size < wordSize * 1.3
    )
      return 0;
    return size >= wordSize * 1.6 ? 2 : 3;
  };
  const wordSize = parseFloat(styled(body, "font-size")) || 16;
  let across = 1;
  // Wix gives everything in a section a row of one grid and a distance from its left edge: things that share rows and
  // not that distance are side by side, and the order in the page is not always the order on the screen
  const placed = (n, kids) => {
    if (!/grid/.test(styled(n, "display"))) return null;
    const at = kids.map((node) => {
      const m = /^(\d+)\s*\/\s*1\s*\/\s*(\d+)\s*\/\s*2$/.exec(
        styled(node, "grid-area"),
      );
      const px = (k) => parseFloat(/^-?[\d.]+px$/.exec(styled(node, k))) || 0;
      return (
        m && { node, top: +m[1], end: +m[2], x: px("left"), w: px("width") }
      );
    });
    if (at.some((a) => !a) || at.filter((a) => a.w).length < 2) return null;
    at.sort((a, b) => a.top - b.top || a.x - b.x);
    const rows = [];
    const box = (items) => ({
      tag: "div",
      attrs: new Map(),
      parent: n,
      children: items.map((i) => i.node),
    });
    for (let i = 0; i < at.length; ) {
      let end = at[i].end;
      let j = i + 1;
      while (j < at.length && at[j].top < end) end = Math.max(end, at[j++].end);
      const group = at.slice(i, j);
      i = j;
      const cols = [];
      for (const a of [...group].sort((x, y) => x.x - y.x)) {
        const last = cols[cols.length - 1];
        if (last && a.x < last.right - Math.min(a.w, last.right - last.x) / 4) {
          last.items.push(a);
          last.right = Math.max(last.right, a.x + a.w);
        } else cols.push({ x: a.x, right: a.x + a.w, items: [a] });
      }
      const long = cols.map((c) =>
        c.items.reduce((a, x) => a + words(said(x.node)).length, 0),
      );
      // one line whose box only reaches into the rows of something long is above or below it
      const line = cols.some(
        (c, k) =>
          long[k] < 15 &&
          Math.max(...long) > 100 &&
          Math.max(...long) > long[k] * 8 &&
          !c.items.some(
            (x) =>
              inside({ children: [x.node] }, (y) => y.tag === "img").length,
          ),
      );
      if (cols.length < 2 || cols.length > 4 || line) {
        // a row of many pictures is read from the left
        if (cols.length > 4) group.sort((x, y) => x.x - y.x);
        rows.push([{ node: box(group), share: 1 }]);
        continue;
      }
      for (const c of cols) c.items.sort((x, y) => x.top - y.top);
      const from = cols[0].x;
      const wide = cols[cols.length - 1].right - from;
      rows.push(
        cols.map((c, k) => ({
          node: box(c.items),
          share: ((cols[k + 1] ? cols[k + 1].x : from + wide) - c.x) / wide,
        })),
      );
    }
    rows.placed = true;
    return rows;
  };
  const rowsOf = (n) => {
    if (!styleOf || across < 0.4) return null;
    if (n.children.some((c) => typeof c === "string" && c.trim())) return null;
    const kids = n.children.filter(
      (c) =>
        typeof c !== "string" &&
        live(c) &&
        !GONE.has(c.tag) &&
        !/absolute|fixed/.test(styled(c, "position")) &&
        (said(c) ||
          inside(c, (x) => /^(img|video|iframe)$/.test(x.tag)).length ||
          [c, ...inside(c, () => true)].some(paintOf)),
    );
    if (kids.length < 2) return null;
    const mesh = placed(n, kids);
    if (mesh) return mesh;
    // a word and an arrow, an icon and its label: a row of those is a line, not a layout
    const says = (c) =>
      (context.menus && inside(c, (x) => x.tag === "a").length > 1) ||
      words(said(c)).length >= 8 ||
      // a part of the row that was measured out for it
      ["flex-basis", "width", "max-width"].some(
        (k) => /%/.test(styled(c, k)) && shareOf(styled(c, k)) < 0.9,
      ) ||
      [c, ...inside(c, () => true)].some((x) =>
        /^(img|video|iframe|h[1-6])$/.test(x.tag),
      );
    const display = styled(n, "display");
    // a grid was drawn on purpose, and a link to more of the same can stand in it
    const talk = kids.filter(says).length;
    if (talk < kids.length * (/grid/.test(display) ? 0.6 : 1)) return null;
    let shares;
    let wraps = true;
    if (/grid/.test(display)) {
      const tracks = tracksOf(
        styled(n, "grid-template-columns"),
        kids.length,
        across * PAGE,
      );
      if (tracks.length < 2) return null;
      let at = 0;
      shares = kids.map((c) => {
        const place = styled(c, "grid-column");
        const span = spanOf(place);
        const lines = /^(-?\d+)\s*\/\s*(-?\d+)$/.exec(place);
        let size = span
          ? span
          : lines
            ? (+lines[2] < 0 ? tracks.length + 2 + +lines[2] : +lines[2]) -
              +lines[1]
            : 1;
        size = Math.max(1, Math.min(size, tracks.length));
        if (at + size > tracks.length) at = 0;
        const share = tracks.slice(at, at + size).reduce((a, b) => a + b, 0);
        at = (at + size) % tracks.length;
        return share;
      });
    } else if (/flex/.test(display)) {
      if (/^column/.test(styled(n, "flex-direction"))) return null;
      wraps = /^wrap/.test(styled(n, "flex-wrap"));
      const asked = kids.map((c) => {
        const basis = styled(c, "flex-basis");
        // one that starts from nothing grows to what is left, whatever width it has on a phone
        const grows =
          /^0(%|px)?$/.test(basis) && styled(c, "flex-grow") !== "0";
        const all = [
          shareOf(basis),
          shareOf(styled(c, "width")),
          shareOf(styled(c, "max-width")),
        ].filter((x) => x && !grows);
        return all.length ? Math.min(...all) : null;
      });
      const left = 1 - asked.reduce((a, b) => a + (b || 0), 0);
      const open = asked.filter((x) => x === null).length;
      if (open && open < kids.length && left <= 0.05) return null;
      if (open === kids.length && kids.length > 6) return null;
      shares = asked.map((x) => x ?? left / open);
    } else {
      const beside = kids.filter(
        (c) =>
          /left|right/.test(styled(c, "float")) ||
          /inline-block|table-cell/.test(styled(c, "display")),
      );
      if (beside.length < kids.length) return null;
      shares = kids.map(
        (c) => shareOf(styled(c, "width")) || shareOf(styled(c, "max-width")),
      );
      if (shares.some((x) => !x)) return null;
    }
    const rows = [];
    let row = [];
    let used = 0;
    for (const [i, node] of kids.entries()) {
      if (
        row.length &&
        ((wraps && used + shares[i] > 1.02) ||
          row.length === (kids.length > 6 ? 4 : 6))
      ) {
        rows.push(row);
        row = [];
        used = 0;
      }
      row.push({ node, share: shares[i] });
      used += shares[i];
    }
    rows.push(row);
    return rows.some((r) => r.length > 1) ? rows : null;
  };
  // words laid over a picture: the picture is taken out of the flow under them, or is the background they stand on
  const isOut = (n) => /absolute|fixed/.test(styled(n, "position"));
  // a silent film that plays by itself over and over is a picture that moves
  const isLoop = (n) =>
    n.tag === "video" &&
    !n.attrs.has("controls") &&
    (n.attrs.has("autoplay") || n.attrs.has("loop")) &&
    (n.attrs.has("muted") || n.attrs.has("loop"));
  const loopOf = (n) => {
    const all = [n, ...find(n, (x) => x.tag === "source")];
    const srcs = all
      .map((x) => attr(x, "src") || attr(x, "data-src"))
      .filter(Boolean);
    const best = srcs.find((x) => /\.mp4([?#]|$)/i.test(x)) || srcs[0];
    const source = best ? absolute(best) : "";
    if (/\.(mp4|webm|ogv|ogg|mov|m4v)([?#]|$)/i.test(source)) return source;
    return attr(n, "poster") ? absolute(attr(n, "poster")) : "";
  };
  // the picture an element is painted with, "" for a drawing or a texture: that is a pattern, not a picture of something
  const paintOf = (n) => {
    const late =
      attr(n, "data-bg") ||
      attr(n, "data-background-image") ||
      attr(n, "data-background");
    const at =
      /url\(\s*["']?((?:\\.|[^"')\\])+)["']?\s*\)/.exec(
        styled(n, "background-image"),
      ) ||
      (/\.(jpe?g|png|webp|avif)([?#]|$)/i.test(late) && [0, late]);
    if (
      !at ||
      // of several laid on each other the first is the picture
      /repeat/.test(
        styled(n, "background-repeat").split(",")[0].replace("no-repeat", ""),
      )
    )
      return "";
    const source = absolute(at[1].replace(/\\(.)/g, "$1"));
    return /\.svg([?#]|$)/i.test(source) ||
      /pattern|texture|gradient|noise/i.test(source.split("/").pop())
      ? ""
      : source;
  };
  // a small box painted with a picture stands beside words, not behind them
  const isPortrait = (n) => {
    const width = widthOf(n, "");
    return width > 0 && width <= SMALL * 2;
  };
  const isSpoken = (n) =>
    /(^|\s)(visually-?hidden|sr-only|screen-reader-text)(\s|$)/.test(
      attr(n, "class"),
    );
  // what an element with no words of its own shows behind its neighbours: { source, alt, out }
  const backdrop = (c) => {
    // words only a screen reader finds there say what the film or the picture shows
    const told = inside(c, isSpoken);
    for (const x of told) gone.add(x);
    const shows = said(c);
    for (const x of told) gone.delete(x);
    if (shows) return null;
    const about = told.map(said).sort((a, b) => b.length - a.length)[0];
    const all = [c, ...inside(c, () => true)];
    const out = all.some((x) => isOut(x) && !told.includes(x));
    const films = all.filter(isLoop);
    if (films.length) {
      const source = loopOf(films[0]) || all.map(paintOf).find(Boolean);
      return source ? { source, alt: (about || "").slice(0, 400), out } : null;
    }
    const imgs = all.filter(
      (x) =>
        x.tag === "img" && pictureOf(x, url) && !PLAY.test(pictureOf(x, url)),
    );
    if (imgs.length) {
      // one picture, or one cut for each size of screen
      if (imgs.length > 3 || (imgs.length > 1 && !imgs.slice(1).every(isSpare)))
        return null;
      const width = widthOf(imgs[0], "");
      if (width && width <= SMALL * 2) return null;
      const source = pictureOf(imgs[0], url);
      const alt = attr(imgs[0], "alt");
      const named = /\.(jpe?g|png|gif|webp|heic)$/i.test(alt);
      return { source, alt: named ? "" : alt, out, img: imgs[0] };
    }
    const painted = all
      .filter((x) => !isPortrait(x))
      .map(paintOf)
      .find(Boolean);
    return painted ? { source: painted, alt: "", out } : null;
  };
  // whether a sheet of blue glass lies between the picture and the words; other banners keep the picture's own colours
  const isTinted = (n) =>
    [n, ...inside(n, () => true)].some((x) => {
      const glass = `${styled(x, "background-color")} ${styled(x, "background-image")}`;
      // one that fades to nothing leaves most of the picture as it is
      if (/#0000\b|transparent|,\s*0\)/.test(styled(x, "background-image")))
        return false;
      return (glass.match(/(rgba?|hsla?)\([^()]*\)|#[0-9a-f]{3,8}\b/gi) || [])
        .map(colorOf)
        .some((c) => {
          if (!c || c[2] <= c[0] * 1.3 || c[2] <= c[1] * 1.2) return false;
          const clear = c[3] * (parseFloat(styled(x, "opacity")) || 1);
          return clear >= 0.3 && clear < 0.95 && !said(x);
        });
    });
  const overlay = (n) => {
    if (!styleOf || across < 0.6) return null;
    const text = said(n);
    // the front page can open with more than fits on its picture; the title stays on it and the rest goes under it
    const tall =
      text.length > HERO_WORDS &&
      text.length < HERO_WORDS * 5 &&
      across === 1 &&
      parseFloat(styled(n, "height")) >= 500;
    if (text.length > HERO_WORDS && !tall) return null;
    const kids = n.children.filter(
      (c) => typeof c !== "string" && live(c) && !GONE.has(c.tag),
    );
    const behind = kids
      .map((c) => ({ c, back: backdrop(c) }))
      .filter((x) => x.back && x.back.source);
    // words drawn as a picture are laid over another one the same way
    if (!text) {
      const on = behind.filter((x) => x.back.out);
      const over = kids
        .filter((c) => c !== (on[0] || {}).c)
        .map((c) =>
          inside({ children: [c], attrs: n.attrs }, (x) => x.tag === "img"),
        )
        .filter((all) => all.length);
      // the one behind is written first; the box of the one on it can be placed by hand too
      if (!on.length || over.length !== 1 || over[0].length !== 1) return null;
      if (across < 1) return null;
      const top = picture(over[0][0]);
      const { source, alt } = on[0].back;
      if (!top) return null;
      // letters are drawn on something that can be seen through. A photograph on a photograph is the second one's
      // place, and of a drawing on a drawing the larger one is what there is to see
      if (/\.jpe?g/i.test(over[0][0] && pictureOf(over[0][0], url)))
        return null;
      if (/\.png/i.test(source))
        return widthOf(over[0][0], "") <
          (widthOf(on[0].back.img, "") || CONTENT)
          ? [
              tag("media-image", {
                source,
                alt: alt || context.altFor(source) || "",
              }),
            ]
          : [top.replace(MADE_SMALL, "")];
      return [
        tag(
          "ddd-hero",
          { source, alt: alt || context.altFor(source) || "", fade: "none" },
          top.replace(MADE_SMALL, ""),
        ),
      ];
    }
    const others = kids.filter((c) => said(c) && !backdrop(c));
    const lifted = (c) =>
      isOut(c) || c.children.some((x) => x.attrs && said(x) && isOut(x));
    const cell = (c) => styled(c, "grid-area") || styled(c, "grid-row");
    let back = null;
    let under = null;
    if (behind.length && others.length) {
      const [one] = behind;
      if (
        behind.every((x) => x.back.source === one.back.source || x.back.out) &&
        (one.back.out ||
          others.every(lifted) ||
          (cell(one.c) && others.every((c) => cell(c) === cell(one.c))))
      ) {
        back = one.back;
        under = behind.map((x) => x.c);
      }
    }
    if (!back) {
      const source = paintOf(n);
      const size = styled(n, "background-size");
      if (
        source &&
        (/cover|100%/.test(size) || attr(n, "style").includes("background")) &&
        !inside(n, isDrawn).length
      ) {
        back = { source, alt: "" };
        under = [];
      }
    }
    if (
      !back ||
      inside(n, (x) => /^(table|iframe|form)$/.test(x.tag)).length ||
      (!tall && inside(n, (x) => x.tag === "li").length > 6) ||
      inside(n, (x) => x.tag === "video").some((v) => !isLoop(v))
    )
      return null;
    const heads = inside(n, (x) => /^h[1-6]$/.test(x.tag));
    if (heads.length > 3 && !tall) return null;
    // a banner says something: a word or two on a picture is its label
    if (!heads.some(said) && words(text).length < 8) return null;
    if (inside(n, (x) => x.tag === "a").some((a) => said(a) === text))
      return null;
    const head = heads.find(said);
    const skip = [...under, ...(head ? [head] : [])];
    for (const x of skip) gone.add(x);
    replaced.set(n, "");
    // what is on a picture stands on the picture
    const around = banded;
    banded = true;
    const html = blocks(n.children).join("");
    banded = around;
    replaced.delete(n);
    for (const x of skip) gone.delete(x);
    const title = head ? said(head) : "";
    if (title && title === context.title) titled = true;
    const below = tall ? html : "";
    return [
      tag(
        "ddd-hero",
        {
          source: back.source,
          alt: back.alt || (back.img && context.altFor(back.source)) || "",
          heading: title && title !== context.title ? title : undefined,
          fade: isTinted(n) ? "blue" : "bottom",
        },
        tall ? "" : html,
      ),
      below,
    ].filter(Boolean);
  };
  // a stretch of the page on a colour of its own. Only for a theme that knows the colour, since the words on it
  // have to be readable
  let banded = false;
  // a colour that most of what is said in a part stands on
  const isBand = (n) => {
    const most = said(n).length / 2;
    return (
      most > 0 &&
      [n, ...inside(n, () => true)].some(
        (x) => solid(x) && said(x).length > most,
      )
    );
  };
  const band = (n) => {
    if (!context.bands || banded || across < 1) return "";
    // between bands of colour, a stretch with none of its own shows what the page itself is painted with
    const bare =
      !solid(n) &&
      context.background &&
      contrast(behind(n), context.background) >= 3 &&
      n.parent.children.some((c) => c.attrs && c !== n && isBand(c)) &&
      !isBand(n);
    const fill = solid(n) || (bare ? behind(n) : "");
    if (!fill || (!bare && contrast(fill, behind(n.parent)) < 1.05)) return "";
    const size = words(said(n)).length;
    // most of a page on a colour is what the page looks like, unless it is nothing like the rest of the site; a word or
    // two is a label
    const apart = context.background && contrast(fill, context.background) >= 3;
    return size >= 3 && (apart || size < whole * 0.7) ? fill : "";
  };
  const inSlot = (html, i) =>
    html.replace(/^<([\w-]+)/, `<$1 slot="col-${i + 1}"`);
  // a grid-plate has four columns at most, so five go in rows of three and eight in rows of four
  const inFours = (rows) => {
    if (!rows || rows.placed || rows.every((r) => r.length < 5)) return rows;
    return rows.flatMap((row) => {
      if (row.length < 5) return [row];
      const long = Math.ceil(row.length / Math.ceil(row.length / 4));
      return Array.from({ length: Math.ceil(row.length / long) }, (_, i) =>
        row
          .slice(i * long, (i + 1) * long)
          .map((c) => ({ ...c, share: 1 / long })),
      );
    });
  };
  const columns = (n, linked) => {
    const rows = inFours(rowsOf(n));
    if (!rows) return null;
    const cells = rows.flat();
    const cards =
      cells.length > 2 && !rows.placed
        ? cells.map((c) => KINDS.card(c.node))
        : [];
    // an icon over a few words is not the picture on a card, which goes from edge to edge
    const icons = cells.every((c) => {
      const all = inside(c.node, (x) => x.tag === "img");
      return all.every((x) => {
        const w = widthOf(x, pictureOf(x, url));
        return w && w <= SMALL / 2;
      });
    });
    const asCards =
      !icons &&
      cards.length > 0 &&
      cards.every(Boolean) &&
      cards.filter((c) => c[0].includes(' src="')).length >= cards.length / 2;
    const outer = across;
    const out = [];
    // the last row of a grid can be short; it keeps the columns of the ones above
    const full = rows.reduce((a, b) => (b.length > a.length ? b : a));
    let at = 0;
    for (const row of rows) {
      const like =
        !rows.placed &&
        row.length < full.length &&
        row.length > 0 &&
        rows.length > 1 &&
        full.every((c) => Math.abs(c.share - full[0].share) < 0.01)
          ? full
          : row;
      const layout = layoutFor(like.map((c) => c.share));
      const made = row.map((c) => {
        const i = at++;
        if (asCards) return cards[i];
        across = outer * c.share;
        const html = block(c.node, linked);
        across = outer;
        // one picture painted three times is one for each size of screen
        return html.filter(
          (h, k) =>
            h && (html.indexOf(h) === k || !/^<(media-image|p><a) /.test(h)),
        );
      });
      if (!layout || made.filter((m) => m.length).length < 2)
        out.push(...made.flat());
      else
        out.push(
          tag(
            "grid-plate",
            { layout },
            made.map((m, i) => m.map((h) => inSlot(h, i)).join("")).join(""),
          ),
        );
    }
    return out;
  };

  const block = (n, linked) => {
    if (replaced.has(n)) return [replaced.get(n)];
    if (
      /breadcrumb/i.test(
        `${attr(n, "class")} ${attr(n, "aria-label")} ${attr(n, "id")}`,
      ) &&
      words(said(n)).length < whole / 2
    )
      return omit(n, "left out", { kind: "breadcrumb" });
    if (REVOLUTION.test(attr(n, "class"))) {
      const made = revolution(n);
      if (made) return made;
    }
    const part = partHere(n);
    if (part) {
      const make = Object.hasOwn(KINDS, part.kind) ? KINDS[part.kind] : null;
      const made = make ? make(n) : null;
      if (made) return made;
      if (!part.kind)
        note("unknown part", { name: part.name, words: said(n).slice(0, 80) });
    }
    if (
      /^(div|section|article|header|ul|ol|main|figure|aside)$/.test(n.tag) &&
      !(n.tag === "figure" && /image/.test((part || {}).kind))
    ) {
      // a picture that is one big link is a tile; it stays a picture and a link
      // what tells a visitor there is more below a full screen
      if (/^scroll( down| to explore)?$/i.test(said(n).trim())) return [];
      // the button of a window that is not there any more, and the list of actions SharePoint keeps under each list
      if (/^(close|open menu)$/i.test(said(n).trim())) return [];
      if (/^ECBItems_/.test(attr(n, "id")))
        return omit(n, "left out", { kind: "controls" });
      const over = linked ? null : overlay(n);
      if (over) return over;
      const fill = band(n);
      if (fill) {
        banded = true;
        const html = (columns(n, linked) || blocks(n.children, linked)).join(
          "",
        );
        banded = false;
        if (!html) return [];
        // a banner is its own band
        if (html.startsWith("<ddd-hero") && !solid(n)) return [html];
        context.bands.add(fill);
        return [tag("page-section", { bg: fill }, html)];
      }
      if (attr(n, "style").includes("url(") && !said(n) && isPortrait(n)) {
        const source = paintOf(n);
        if (source && !inside(n, isDrawn).length)
          return [shown({ source, alt: context.altFor(source) || "" }, n)];
      }
      const side = columns(n, linked);
      if (side) return side;
      // half a row can be painted with a picture, with a button on it or nothing
      if (across < 1 && !replaced.has(n)) {
        const source = paintOf(n);
        if (source && !inside(n, isDrawn).length)
          return [
            tag("media-image", { source, alt: context.altFor(source) || "" }),
            ...blocks(n.children, linked),
          ];
      }
    }
    switch (n.tag) {
      case "h1":
      case "h2":
      case "h3":
      case "h4":
      case "h5":
      case "h6": {
        // a heading that links to itself is a tool for copying its address, and so is a mark beside it
        for (const x of find(n, (y) => y.tag === "a"))
          if (
            attr(x, "href").includes("#") &&
            /^[#\u00b6\u00a7\u200b\s]*$/.test(textOf(x))
          )
            gone.add(x);
        const own =
          find(n, (x) => x.tag === "a" && attr(x, "href").startsWith("#"))
            .length > 0;
        const html = inline(n.children, own || Boolean(linked)).trim();
        // the page's own title is printed by HAX
        const mine = !html || (said(n) && said(n) === context.title && !titled);
        if (mine && html) titled = true;
        const pics = inside(n, (x) => x.tag === "img").map((i) => picture(i));
        const level = n.tag === "h1" ? "h2" : n.tag;
        const id = anchorOf(n);
        return [
          ...pics,
          mine
            ? ""
            : tag(
                level,
                { id, "data-text-align": middle(n) },
                linked ? tag("a", { href: linked }, html) : html,
              ),
        ];
      }
      case "img":
        return [picture(n, { link: linked || undefined })];
      case "picture":
        return inside(n, (x) => x.tag === "img").map((i) =>
          picture(i, { link: linked || undefined }),
        );
      case "figure": {
        const imgs = inside(n, (x) => x.tag === "img");
        const caption = inside(n, (x) => x.tag === "figcaption")[0];
        if (
          imgs.length !== 1 ||
          (caption ? said(n) !== said(caption) : said(n))
        )
          break;
        const a = up(imgs[0], n, "a");
        return [
          picture(imgs[0], {
            caption: caption ? said(caption) : undefined,
            link: linked || (a ? link(a) : undefined),
          }),
        ];
      }
      case "iframe":
        return [frame(n)];
      case "video": {
        const source = isLoop(n) ? loopOf(n) : "";
        // on its own it is the page's banner, or a small one beside some words
        if (source)
          return [
            tag("ddd-hero", {
              source,
              alt: attr(n, "aria-label"),
              fade: "none",
            }),
          ];
        return [media(n)];
      }
      case "audio":
        return [media(n)];
      case "pre":
        return [code(n)];
      case "blockquote":
        return KINDS.quote(n) || [];
      case "details":
        // one with nothing in it is only its summary
        if (opened.has(n)) break;
        opened.add(n);
        return folded(
          { children: [n] },
          disclosures(
            { tag: "div", children: [n], attrs: new Map() },
            () => true,
          ),
        );
      case "hr":
        return ["<hr>"];
      case "form": {
        // some systems wrap a whole page in one form, and what is in there is the page
        const asked = inside(n, (x) => FIELDS.has(x.tag) || x.tag === "label");
        const long = asked.reduce((sum, x) => sum + said(x).length, 0);
        if (said(n).length - long > LONG_FORM) break;
        return omit(n, "form", {});
      }
      case "nav": {
        const made = menu(n, "navigation");
        if (made) return made;
        break;
      }
      case "button":
        if (words(said(n)).length > CONTROL_WORDS) break;
        omitted.add(n);
        return [];
      case "input":
      case "select":
      case "textarea":
        omitted.add(n);
        return [];
      case "script":
        // some blogs send a post as a template and put it in the page with a script
        return blocks(parseHtml(n.children.join("")).children, linked);
      case "ul":
      case "ol": {
        const items = n.children.filter(
          (c) => typeof c !== "string" && live(c),
        );
        if (
          context.menus &&
          items.length > 1 &&
          items.every(
            (c) =>
              c.tag === "li" && inside(c, (x) => x.tag === "a").length === 1,
          ) &&
          ((/flex/.test(styled(n, "display")) &&
            !/^column/.test(styled(n, "flex-direction"))) ||
            items.every(
              (c) =>
                /inline/.test(styled(c, "display")) ||
                /left|right/.test(styled(c, "float")),
            ))
        )
          return [inRow(items.flatMap((c) => inside(c, (x) => x.tag === "a")))];
        // a list only of pictures or parts is a layout, not a list
        if (
          items.some((c) => c.tag !== "li") ||
          items.every((c) => !said(c) || inside(c, partHere).length)
        )
          break;
        const html = items
          .map((c) => within(c))
          .filter((h) => h.trim())
          .map((h) => `<li>${h}</li>`)
          .join("");
        // a long list the browser poured into columns
        const poured = Math.min(
          4,
          parseInt(styled(n, "column-count"), 10) || 1,
        );
        if (poured > 1 && n.tag === "ul" && across === 1 && !context.menus) {
          const each = html.split("</li><li>").length;
          if (each >= poured * 3 && !/<[uo]l/.test(html)) {
            const all = html.slice(4, -5).split("</li><li>");
            const long = Math.ceil(all.length / poured);
            return [
              tag(
                "grid-plate",
                { layout: layoutFor(Array(poured).fill(1)) },
                Array.from({ length: poured }, (_, i) =>
                  inSlot(
                    tag(
                      "ul",
                      {},
                      all
                        .slice(i * long, (i + 1) * long)
                        .map((h) => `<li>${h}</li>`)
                        .join(""),
                    ),
                    i,
                  ),
                ).join(""),
              ),
            ];
          }
        }
        return [html ? tag(n.tag, keptAttrs(n), html) : ""];
      }
      case "dl":
        if (find(n, (x) => replaced.has(x)).length) break;
        return [
          tag(
            "dl",
            {},
            inside(n, (x) => x.tag === "dt" || x.tag === "dd")
              .map((x) => tag(x.tag, {}, within(x)))
              .join(""),
          ),
        ];
      case "table": {
        const rows = inside(n, (x) => x.tag === "tr");
        const heads = inside(n, (x) => x.tag === "th").map(said);
        // SharePoint keeps the lists behind a page in it as tables, named the way a database names things. What a
        // reader wants of one is what each thing is called, where it goes and what is said about it
        if (
          /\bms-listviewtable\b/.test(attr(n, "class")) &&
          heads.some((h) =>
            /[a-z][A-Z][a-z]|Approval Status|Picture Size|All Day Event/.test(
              h,
            ),
          )
        ) {
          omit(n, "left out", { kind: "controls" });
          return heads.some((h) => /Approval Status|Picture Size/.test(h))
            ? []
            : listed(rows, heads);
        }
        // a list with nothing in it is a row of headings and nothing under them
        if (
          rows.length === 1 &&
          inside(n, (x) => x.tag === "thead").length &&
          !inside(n, (x) => x.tag === "td").length &&
          !inside(n, (x) => x.tag === "a").some((a) => link(a))
        )
          return omit(n, "left out", { kind: "controls" });
        // tables were once used to lay pages out: one column, or another table inside, is that
        const nested = inside(n, (x) => x.tag === "table").length;
        const wide = Math.max(
          0,
          ...rows.map(
            (r) => r.children.filter((c) => is(c, set("td th"))).length,
          ),
        );
        if (nested || wide < 2) break;
        const caption = inside(n, (x) => x.tag === "caption")[0];
        const row = (r) =>
          tag(
            "tr",
            {},
            r.children
              .filter((c) => is(c, set("td th")) && live(c))
              .map((c) => tag(c.tag, keptAttrs(c), within(c)))
              .join(""),
          );
        const cellsOf = (r) => r.children.filter((c) => is(c, set("td th")));
        const head = rows.filter((r) => r.parent.tag === "thead");
        // a first row of nothing but headings is the head, whether or not it is marked as one
        if (
          !head.length &&
          rows.length > 1 &&
          cellsOf(rows[0]).length > 1 &&
          cellsOf(rows[0]).every((c) => c.tag === "th")
        )
          head.push(rows[0]);
        const rest = rows.filter((r) => !head.includes(r));
        const table = tag(
          "table",
          {},
          (caption ? tag("caption", {}, inline(caption.children)) : "") +
            (head.length ? tag("thead", {}, head.map(row).join("")) : "") +
            tag("tbody", {}, rest.map(row).join("")),
        );
        // a plain table runs off the side of a phone; an editable-table scrolls on its own. It has one row of headings,
        // one column of them and no merged cells, so a table with more than that stays as it is, for a person to look at
        const merged = rows.some((r) =>
          cellsOf(r).some(
            (c) =>
              Number(attr(c, "colspan") || 1) !== 1 ||
              Number(attr(c, "rowspan") || 1) !== 1,
          ),
        );
        const named = rest.filter((r) => cellsOf(r)[0]?.tag === "th").length;
        const simple =
          !merged &&
          head.length < 2 &&
          rest.length > 0 &&
          (!named || named === rest.length) &&
          !rest.some((r) => cellsOf(r).some((c, i) => i && c.tag === "th"));
        // what a link on the page points to has to stay in the page
        if (simple && !/ id="/.test(table))
          return [
            tag(
              "editable-table",
              // its own header is for a caption; without one it would only say that this is a table
              caption && said(caption) ? {} : { "hide-block-header": true },
              table,
            ),
          ];
        note("simplified", { kind: "table", words: said(n).slice(0, 80) });
        return [table];
      }
      case "a":
        return blocks(n.children, linked || link(n));
    }
    const level = looksLikeHeading(n);
    if (level) {
      // "News  View all news": the link beside a heading is not part of it
      const links = inside(n, (x) => x.tag === "a" && link(x));
      const rest = links.length
        ? textOf(n, new Set([...without, ...gone, ...links]))
        : "";
      if (!linked && /[\p{L}\p{N}]/u.test(rest) && said(n).startsWith(rest)) {
        for (const x of links) gone.add(x);
        const words = inline(n.children, true).trim();
        for (const x of links) gone.delete(x);
        return [
          tag(
            `h${level}`,
            { id: anchorOf(n), "data-text-align": middle(n) },
            words,
          ),
          `<p>${links
            .map((x) => inline([x]).trim())
            .filter(Boolean)
            .join(" ")}</p>`,
        ];
      }
      const html = inline(n.children, Boolean(linked)).trim();
      if (said(n) === context.title && !titled) {
        titled = true;
        return [];
      }
      return [
        tag(
          `h${level}`,
          { id: anchorOf(n), "data-text-align": middle(n) },
          linked ? tag("a", { href: linked }, html) : html,
        ),
      ];
    }
    const made = blocks(n.children, linked);
    // slides of words on pictures, in something that calls itself a slideshow
    return made.length > 1 &&
      made.every((h) => h.startsWith("<ddd-hero")) &&
      /carousel|slider|slick|swiper|slideshow/i.test(attr(n, "class"))
      ? [
          tag(
            "play-list",
            { navigation: true, pagination: true },
            made.join(""),
          ),
        ]
      : made;
  };
  let titled = false;

  // things that open wherever they are, whether or not anything names the part they are in
  const html = folded(
    { children: [body] },
    disclosures(body, live).filter(
      ({ label, panel }) =>
        label.tag !== "label" &&
        // a link that says what it shows is open or shut is a button, and so is one that is all of a heading
        (label.tag !== "a" ||
          headsPanel(label, panel) ||
          (label.attrs.has("aria-expanded") &&
            !/menu|nav/i.test(attr(label, "class")))),
    ),
  ).join("\n");
  return { html, notes, omitted, titled };
}

/** The share of a text's words that are in another, each counted as often as it is there. */
export function shareKept(from, to) {
  const have = new Map();
  for (const w of words(to)) have.set(w, (have.get(w) || 0) + 1);
  const all = words(from);
  let kept = 0;
  for (const w of all) {
    const n = have.get(w) || 0;
    if (n) {
      kept++;
      have.set(w, n - 1);
    }
  }
  return all.length ? kept / all.length : 1;
}

/** Every word a visitor would find in converted markup, the ones elements take as attributes included. */
/** Links to a place in a page that is not in it any more go to the page; those within one page are only words again. */
export function mendAnchors(items) {
  const ids = new Map(
    items.map((i) => [
      i.slug,
      new Set([...i.content.matchAll(/ id="([^"]*)"/g)].map((m) => m[1])),
    ]),
  );
  for (const i of items)
    i.content = i.content.replace(
      /<a href="([^"#:]*)#([^"]*)">([^]*?)<\/a>/g,
      (all, slug, hash, inner) => {
        let id = hash;
        try {
          id = escape(decodeURIComponent(hash));
        } catch {
          // as it was written, then
        }
        if (!ids.has(slug) || ids.get(slug).has(hash) || ids.get(slug).has(id))
          return all;
        return slug === i.slug ? inner : `<a href="${slug}">${inner}</a>`;
      },
    );
}

/** The words of a body, those in its templates included; a <noscript> only repeats or apologises. */
function said(body, without) {
  const out = [
    textOf(
      body,
      new Set([...without, ...find(body, (n) => n.tag === "noscript")]),
    ),
  ];
  for (const n of find(body, isTemplate))
    out.push(textOf(parseHtml(n.children.join(""))));
  return out.join(" ");
}

export function wordsIn(html) {
  const root = parseHtml(html);
  const out = [textOf(root)];
  for (const n of find(root, () => true)) {
    for (const a of [
      "heading",
      "label",
      "title",
      "caption",
      "citation",
      "media-title",
    ])
      if (n.attrs.has(a)) out.push(n.attrs.get(a));
    if (n.tag === "template")
      out.push(
        n.children
          .map((c) => (typeof c === "string" ? c : textOf(c)))
          .join(" "),
      );
  }
  return out.join(" ");
}

const HEADING = /^h[1-6]$/;
/** The heading that is all an element says, or null. */
function onlyHeading(n) {
  const h = HEADING.test(n.tag) ? n : find(n, (x) => HEADING.test(x.tag))[0];
  return h && textOf(h) && textOf(h) === textOf(n) ? h : null;
}

// a picture of nothing that holds a place open
const BLANK =
  /\/(blank|spacer|pixel|clear|transparent[_-]?filler)\.(gif|png)([?#]|$)/i;
// the button drawn over a film that has not started
const PLAY = /play[-_]?(button|btn|icon)[^/]*$/i;

/** The words of a menu's item without the sign that says it opens. */
const labelOf = (n) =>
  textOf(n).replace(
    /\s*([>\u203a\u25be\u25bc\u2304+]|\bchevron[-_ ]?\w*)\s*(open)?$/i,
    "",
  ) || textOf(n);

/**
 * What a link of a menu is under, nearest first: the headings of the columns it is in and the items whose lists or boxes
 * hold it. Each is { key, head }: the element it was found by and the words that name it.
 */
function headsOver(a, nav, items) {
  const out = [];
  const add = (key, head) => {
    const last = out[out.length - 1];
    // a box that opens under "Study" and says "Study" again at its top is one level, not two
    if (last && textOf(last.head) === textOf(head)) out.pop();
    out.push({ key, head });
  };
  for (let x = a; x && x !== nav; x = x.parent) {
    if (x.tag === "li" || items.has(x)) {
      const head = headOfItem(x);
      if (hangsUnder(a, head, x)) add(x, head);
    }
    const row = (x.parent && x.parent.children) || [];
    if (items.has(x)) break;
    if (x.tag === "li" || onlyHeading(x)) continue;
    for (let i = row.indexOf(x) - 1; i >= 0; i--) {
      const h = typeof row[i] === "string" ? null : onlyHeading(row[i]);
      if (!h) continue;
      add(h, find(h, (n) => n.tag === "a" && textOf(n))[0] || h);
      break;
    }
  }
  return out;
}

/**
 * The banner over a page that is not in the box its content is in: { html, source, titled }, or null. What comes before
 * the content is looked through for one, without the menus and the logo it can be in one box with.
 */
function bannerAbove(page, body, without, how) {
  if (!how.styleOf) return null;
  const menus = find(
    page.root,
    (n) =>
      n.tag === "nav" ||
      n.tag === "form" ||
      n.tag === "button" ||
      /navigation|search/.test(attr(n, "role")),
  );
  const skip = new Set([...without, ...menus]);
  for (const list of find(page.root, (n) => n.tag === "ul"))
    if (find(list, (n) => n.tag === "a").length > 3) skip.add(list);
  const before = [];
  for (let x = body; x.parent; x = x.parent) {
    const row = x.parent.children;
    before.unshift(...row.slice(0, row.indexOf(x)).filter((c) => c.attrs));
  }
  for (const n of before) {
    if (
      GONE.has(n.tag) ||
      skip.has(n) ||
      how.styleOf(n).get("display") === "none"
    )
      continue;
    const { html, titled } = convertBody(
      { children: [n], attrs: new Map(), tag: "div", parent: n.parent },
      skip,
      {
        ...how,
        bands: undefined,
      },
    );
    const hero = /<ddd-hero [^]*?<\/ddd-hero>/.exec(html);
    if (hero)
      return {
        html: hero[0],
        source: (/source="([^"]*)"/.exec(hero[0]) || [])[1],
        titled,
      };
  }
  return null;
}

/** What the site is called: what it says itself, else the part of its first page's title that other pages' share. */
function siteTitle({ page, title }, pages) {
  const said = find(
    page.root,
    (n) => n.tag === "meta" && attr(n, "property") === "og:site_name",
  )[0];
  if (said && attr(said, "content")) return attr(said, "content");
  const split = (s) =>
    (s || "")
      .split(/\s+[|\u2013\u2014\u00b7:-]\s+|\s*\|\s*/)
      .map((x) => x.trim())
      .filter(Boolean);
  const others = pages.slice(1).flatMap((p) => split(p.page.title));
  const shared = split(page.title)
    .map((x) => [x, others.filter((o) => o === x).length])
    .sort((a, b) => b[1] - a[1])[0];
  return shared && shared[1] > 1
    ? shared[0]
    : title.replace(/[\s|\u2013\u2014\u00b7:-]+$/, "");
}

/**
 * Convert a scanned site. `pages` is [{ page, blueprint, title }] with an answer, `home` the address of its first page,
 * `menu` the menu's selector or null. Returns { items, pages, notes, redirects }: JSON Outline Schema items `hax site site:items-import` takes.
 */
export function convertSite(
  pages,
  {
    platform,
    answers,
    menu,
    home,
    sameSite,
    bands,
    background,
    closing = new Map(),
  },
) {
  const scheme = schemeFor(pages, platform);
  const slugs = new Map();
  const used = new Set();
  // the page the site was read from comes first, whatever its address is
  pages = [...pages].sort(
    (a, b) => (b.page.url === home) - (a.page.url === home),
  );
  for (const { page } of pages) {
    const base = page.url === home ? "home" : slugOf(page.url);
    let slug = base;
    for (let i = 2; used.has(slug); i++) slug = `${base}-${i}`;
    used.add(slug);
    slugs.set(page.url, slug);
  }
  // alt text the site already wrote for the same picture
  const alts = new Map();
  for (const { page } of pages)
    for (const img of find(page.root, (n) => n.tag === "img")) {
      const alt = attr(img, "alt");
      const src = pictureOf(img, page.url);
      if (alt.split(/\s+/).length < 3 || !src) continue;
      const key = samePicture(src);
      if (!alts.has(key)) alts.set(key, alt);
    }
  // a small picture with no words for it that turns up again and again is part of the old design, as is a thin line
  const marks = new Map();
  const isSmall = (img) =>
    img.attrs.has("alt") &&
    !attr(img, "alt") &&
    /^\d+$/.test(attr(img, "width")) &&
    +attr(img, "width") <= SMALL;
  for (const { page } of pages)
    for (const img of find(page.root, (n) => n.tag === "img" && isSmall(n))) {
      const key = samePicture(pictureOf(img, page.url));
      marks.set(key, (marks.get(key) || 0) + 1);
    }
  // drawings with nothing said about them, scattered between badges that have a name, are the old design's too
  const amongBadges = (img) => {
    for (let x = img.parent, i = 0; x && x.attrs && i < 6; x = x.parent, i++) {
      const near = find(x, (n) => n.tag === "img");
      if (near.length < 4) continue;
      return (
        near.filter((n) => attr(n, "alt") && +attr(n, "width") <= SMALL)
          .length > 2
      );
    }
    return false;
  };
  const isMark = (img, src) =>
    isSmall(img) &&
    (amongBadges(img) ||
      marks.get(samePicture(src)) > 2 ||
      (/^\d+$/.test(attr(img, "height")) && +attr(img, "height") <= 16));
  const position = new Map();
  // what a page is under in the site's own menu
  const under = new Map();
  const first = pages[0];
  const front = first && selectOne(first.page.root, first.blueprint.body);
  const inFront = first && contentOf(first, front);
  const nav =
    first &&
    (mainMenu(first.page.root, front, {
      styleOf: first.styleOf,
      inSite: linksIn(first.page, sameSite),
      inside: inFront,
    }) ||
      (menu && namedMenu(first.page.root, menu)));
  const row = menuItems(menuAt(nav)).filter(
    (i) => !first.styleOf || first.styleOf(i).get("display") !== "none",
  );
  const rowItems = new Set(row);
  // a heading in the menu that is not a page that was read becomes a page of its own, with nothing on it but what HAX
  // lists there: the pages under it
  const sections = [];
  const sectionOf = new Map();
  let homeInMenu = false;
  // what the menu calls a page, which is shorter than what the page calls itself
  const labels = new Map();
  const firstRow = new Set();
  if (nav) {
    const addressOf = (n) =>
      (n &&
        n.tag === "a" &&
        // "#" is how a menu writes a heading that leads nowhere
        !attr(n, "href").startsWith("#") &&
        sameSite(attr(n, "href"), first.page.at || first.page.url)) ||
      "";
    // a page can be in the menu twice, under a heading as well as in the first row: the first row is where it is
    const heads = new Map();
    for (const li of row) {
      const a = headOfItem(li);
      if (addressOf(a)) heads.set(addressOf(a), a);
    }
    for (const a of find(nav, (n) => n.tag === "a")) {
      const to = addressOf(a);
      if (heads.has(to) && heads.get(to) !== a) continue;
      if (to === home && textOf(a)) {
        homeInMenu = true;
        // a link home further along is a language or a version to choose
        const [head] = heads.values();
        if (a === head && !attr(a, "lang") && !attr(a, "hreflang")) {
          labels.set(home, labelOf(a));
          firstRow.add(home);
        }
      }
      if (!to || !slugs.has(to) || position.has(to) || to === home) continue;
      position.set(to, position.size);
      labels.set(to, labelOf(a));
      let at = to;
      for (const { key, head } of headsOver(a, nav, rowItems)) {
        const above = addressOf(head);
        if (above === home) continue;
        const known = above && slugs.has(above) ? above : sectionOf.get(key);
        if (known) {
          // a page the menu has twice can be named as the head of what it is itself under
          let x = known;
          while (x && x !== at) x = under.get(x);
          if (!x) under.set(at, known);
          break;
        }
        const label = labelOf(head);
        const url = `section:${sections.length}`;
        let slug = above
          ? slugOf(above)
          : slugOf(`https://x.invalid/${encodeURIComponent(label)}`);
        while (used.has(slug)) slug += "-1";
        used.add(slug);
        slugs.set(url, slug);
        sectionOf.set(key, url);
        sections.push({ url, title: label, address: above });
        position.set(url, position.get(at) - 0.01);
        under.set(at, url);
        at = url;
      }
    }
  }
  if (nav) {
    // the first row is what a visitor finds their way by, so an item of it whose page did not come over keeps its place
    let last = -1;
    for (const li of row) {
      const from = first.page.at || first.page.url;
      const links = find({ children: [li] }, (n) => n.tag === "a");
      // a button that opens a menu leads nowhere; the first link in what it opens is not its page
      const a = headOfItem(li);
      const leads = a && a.tag === "a" && !attr(a, "href").startsWith("#");
      const to = leads ? sameSite(attr(a, "href"), from) : "";
      if (to && to === home) continue;
      const known = to && slugs.has(to) ? to : sectionOf.get(li);
      if (known) {
        firstRow.add(known);
        // what comes next comes after everything under this one
        last = Math.max(
          last,
          position.get(known) ?? -1,
          ...links.map(
            (n) => position.get(sameSite(attr(n, "href"), from)) ?? -1,
          ),
        );
        continue;
      }
      if (!to) continue;
      const url = `section:${sections.length}`;
      let slug = slugOf(to);
      while (used.has(slug)) slug += "-1";
      used.add(slug);
      slugs.set(url, slug);
      sections.push({ url, title: labelOf(a), address: to, missing: true });
      last += 0.01;
      position.set(url, last);
      firstRow.add(url);
    }
  }
  // with no menu to go by, a handful of pages can all be in it; of more, those that the whole site links to are
  const levels = (url) =>
    new URL(url).pathname.split("/").filter(Boolean).length;
  const crowded = position.size < 3 && row.length < 3 && pages.length > 12;
  if (crowded) {
    const to = new Map();
    for (const { page } of pages)
      for (const url of new Set(
        find(page.root, (n) => n.tag === "a").map((a) =>
          sameSite(attr(a, "href"), page.at || page.url),
        ),
      ))
        if (slugs.has(url) && url !== home) to.set(url, (to.get(url) || 0) + 1);
    const known = [...to].filter(([, n]) => n > pages.length * 0.6);
    // a list of the latest posts beside every page is linked to as often, and is not a menu
    // of too many, the ones at the top of the site's addresses
    const top = known.filter(([url]) => levels(url) < 2);
    const menu = [known, top].find((list) => list.length < 13) || [];
    for (const [url] of menu)
      if (!position.has(url)) position.set(url, position.size);
    homeInMenu = true;
  }
  // a menu this could not see the levels of comes out as one long row; the top of it is at the top of the addresses
  const wide = [...position.keys()].filter((url) => !under.has(url));
  if (!crowded && wide.length > 18)
    for (const url of wide)
      if (!firstRow.has(url) && !url.startsWith("section:") && levels(url) > 1)
        position.delete(url);
  // what a browser's tab says is written for search engines; a title is what a reader sees, or what the menu calls it
  const seen = new Map();
  const times = new Map();
  for (const { page, blueprint, title } of pages) {
    times.set(title, (times.get(title) || 0) + 1);
    seen.set(
      page.url,
      (blueprint.title && blueprint.title !== "title") ||
        find(page.root, (n) => HEADING.test(n.tag)).some(
          (h) => textOf(h).toLowerCase() === title.toLowerCase(),
        ),
    );
  }
  // pages that all have the same title are told apart by what the links to them say
  const called = new Map();
  const leads = new Map();
  if ([...times.values()].some((n) => n > 1))
    for (const { page } of pages)
      for (const a of find(page.root, (n) => n.tag === "a")) {
        const text = textOf(a);
        if (text.length > 60 || !/\p{L}{3}/u.test(text)) continue;
        const to = sameSite(attr(a, "href"), page.at || page.url);
        if (!slugs.has(to) || to === page.url) continue;
        if (!called.has(to)) called.set(to, new Map());
        const by = called.get(to);
        if (!by.has(text)) by.set(text, new Set());
        by.get(text).add(page.url);
        if (!leads.has(text)) leads.set(text, new Set());
        leads.get(text).add(to);
      }
  const nameOf = (url, title) => {
    const label = labels.get(url) || "";
    const alone = times.get(title) < 2;
    if (seen.get(url) && alone) return "";
    const same = [...labels.values()].filter((x) => x === label).length;
    if (label && label.length <= 60 && (alone || (label !== title && same < 2)))
      return label;
    if (alone || !called.has(url)) return "";
    // "Next" and "English" lead to many pages, and a link in one sentence is not a name
    const best = [...called.get(url)]
      .filter(
        ([text, by]) =>
          text !== title && by.size > 2 && leads.get(text).size === 1,
      )
      .sort((a, b) => b[1].size - a[1].size)[0];
    return best ? best[0] : "";
  };
  const order = [
    ...pages,
    ...sections.map((x) => ({
      page: { url: x.url },
      title: x.title,
      section: x,
    })),
  ]
    .map((p, i) => ({
      ...p,
      at: i === 0 ? -1 : position.get(p.page.url) ?? 1e6 + i,
    }))
    .sort((a, b) => a.at - b.at);
  const ids = new Map(
    order.map((p, i) => [slugs.get(p.page.url), `item-${i + 1}`]),
  );
  const report = [];
  let frontTitled = true;
  // a picture over every page is the old design; one of a page's own is its banner
  const banners = new Map();
  const notes = [];
  const siblings = new Map();
  const items = [];
  for (const { page, blueprint, title, styleOf, section, leave } of order) {
    const slug = slugs.get(page.url);
    const body = section ? null : selectOne(page.root, blueprint.body);
    const without = new Set(
      ((section ? null : blueprint.drop) || [])
        .flatMap((s) => selectAll(page.root, s))
        .filter((n) => n.tag !== "nav" || !isWriting(n))
        // pages were compared by their words, and this has none; a picture they all have is told apart below
        .filter((n) => textOf(n) || !find(n, (x) => x.tag === "img").length),
    );
    for (const n of leave || []) without.add(n);
    if (closing.has(page.url)) without.add(closing.get(page.url));
    const how = {
      scheme,
      answers,
      styleOf,
      bands,
      background,
      isMark,
      url: page.at || page.url,
      title,
      altFor: (src) => alts.get(samePicture(src)) || "",
      linkTo: (href) => {
        const to = sameSite(href, page.at || page.url);
        if (!to || !slugs.has(to)) return "";
        const at = href.indexOf("#");
        return (
          slugs.get(to) +
          (at >= 0 && href.length > at + 1 ? href.slice(at) : "")
        );
      },
    };
    const made = body
      ? convertBody(body, without, how)
      : { html: "", notes: [], omitted: new Set() };
    if (body && !made.html.startsWith("<ddd-hero")) {
      const top = bannerAbove(page, body, without, how);
      if (top && (page.url === home || (banners.get(top.source) || 0) < 3))
        made.html = `${top.html}${made.html ? `\n${made.html}` : ""}`;
      if (top) {
        banners.set(top.source, (banners.get(top.source) || 0) + 1);
        if (top.titled) made.titled = true;
      }
    }
    if (page.url === home && body) frontTitled = made.titled;
    const name = section ? "" : nameOf(page.url, title);
    const kept =
      body && !made.omitted.has(body)
        ? shareKept(
            said(body, new Set([...without, ...made.omitted])),
            `${title} ${name} ${wordsIn(made.html)}`,
          )
        : made.html || made.omitted.size
          ? 1
          : 0;
    let parent = under.has(page.url)
      ? ids.get(slugs.get(under.get(page.url)))
      : null;
    // a page of the menu's first row stays there, whatever its address
    for (
      let p = position.has(page.url) ? "" : slug;
      p.includes("/") && !parent;

    ) {
      p = p.slice(0, p.lastIndexOf("/"));
      parent = ids.get(p) || null;
    }
    const n = siblings.get(parent) || 0;
    siblings.set(parent, n + 1);
    // the first row says what the old one did; the page keeps its own title as its first heading
    const label = labels.get(page.url) || "";
    const short =
      firstRow.has(page.url) &&
      (section || seen.get(page.url)) &&
      label &&
      label.length <= 30 &&
      title.toLowerCase() !== label.toLowerCase();
    if (short)
      made.html = `<h2>${escape(title)}</h2>${made.html ? `\n${made.html}` : ""}`;
    items.push({
      id: ids.get(slug),
      title: name || (short ? label : title) || slug,
      slug,
      parent,
      order: n,
      indent: 0,
      content: made.html,
      metadata: {
        published: true,
        // the site's own menu does not have it either; it is still found by its links and by searching
        ...((position.size > 2 || row.length > 2 || crowded) &&
        !parent &&
        (slug === "home" ? !homeInMenu : !position.has(page.url))
          ? { hideInMenu: true }
          : {}),
      },
    });
    if (section) {
      notes.push({
        page: section.address || home,
        what: section.missing ? "menu page not converted" : "section",
        words: title,
      });
      continue;
    }
    report.push({
      url: page.url,
      slug,
      kept: Math.round(kept * 100) / 100,
    });
    for (const x of made.notes) notes.push({ page: page.url, ...x });
  }
  // what the foot of the site says, for the region a theme has for it
  let footer = "";
  if (first) {
    const { root } = first.page;
    const at = first.page.at || first.page.url;
    const last = closing.get(first.page.url);
    const feet = [...(last ? [last] : []), ...footOf(root, front, inFront)];
    footer = feet
      .map(
        (n) =>
          convertBody(n, new Set(), {
            scheme,
            answers,
            styleOf: first.styleOf,
            url: at,
            title: "",
            menus: true,
            altFor: () => "",
            linkTo: (href) => {
              const to = sameSite(href, at);
              return to && slugs.has(to) ? slugs.get(to) : "";
            },
          }).html,
      )
      .filter(Boolean)
      .join("\n")
      // a stack of links in one column is a list
      .replace(
        /(<p(?: slot="[^"]*")?>)<a [^>]*>[^<]*<\/a><\/p>\s*(?:\1<a [^>]*>[^<]*<\/a><\/p>\s*)+/g,
        (run, open) =>
          `${open.replace("<p", "<ul")}${run
            .match(/<a [^>]*>[^<]*<\/a>/g)
            .map((a) => `<li>${a}</li>`)
            .join("")}</ul>`,
      );
  }
  mendAnchors(items);
  const depth = new Map();
  const byId = new Map(items.map((i) => [i.id, i]));
  const deep = (i) => {
    if (!depth.has(i.id))
      depth.set(i.id, i.parent ? deep(byId.get(i.parent)) + 1 : 0);
    return depth.get(i.id);
  };
  for (const i of items) i.indent = deep(i);
  return {
    items,
    title: first ? siteTitle(first, pages) : "",
    // false when the first page does not say its own title, as most front pages do not
    frontTitled,
    pages: report,
    sections: sections.length,
    footer,
    notes,
    redirects: report
      .map((p) => ({ from: new URL(p.url).pathname, to: p.slug }))
      .filter((r) => r.from !== `/${r.to}` && r.from !== "/"),
  };
}
