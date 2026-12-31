// What makes a site look like itself, measured from its stylesheets: colours by the job they do, typefaces, logo,
// where the menu is. A design is plain data a person can read and change, so one read from the site an
// institution is proudest of can be given to every other site it moves.
import { find, selectOne, textOf } from "./html.js";
import { colorOf, hexOf, LINK } from "./css.js";

const attr = (n, name) => (n.attrs.get(name) || "").trim();
const count = (map, key, by) => map.set(key, (map.get(key) || 0) + by);
const most = (map) => [...map].sort((a, b) => b[1] - a[1]).map(([k]) => k);

const luminance = (hex) => {
  const [r, g, b] = colorOf(hex).map((n) => {
    const c = n / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
/** How far apart two colours are to read, 1 to 21 (WCAG). */
export function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
// WCAG AA for text of any size
export const READABLE = 4.5;
/** The first of some colours that can be read on a background; black or white when none can. */
export const readableOn = (background, ...wanted) =>
  wanted.find((c) => c && c !== LINK && contrast(c, background) >= READABLE) ||
  (contrast("#ffffff", background) >= contrast("#000000", background)
    ? "#ffffff"
    : "#000000");
const isGrey = (hex) => {
  const c = colorOf(hex).slice(0, 3);
  return Math.max(...c) - Math.min(...c) < 24;
};

const GENERIC =
  /^(serif|sans-serif|monospace|cursive|fantasy|system-ui|ui-\w[\w-]*|-apple-system|blinkmacsystemfont|inherit|emoji|math)$/i;
/** The first typeface of a font-family that is a real name, and whether it is one with serifs. */
export function typefaceOf(family) {
  const list = String(family || "")
    .split(",")
    .map((x) => x.trim().replace(/^["']|["']$/g, ""));
  const name = list.find((x) => x && !GENERIC.test(x)) || "";
  // letters, digits, spaces and dashes: a name that ends up in a stylesheet holds nothing else
  return /^[\p{L}\p{N}][\p{L}\p{N} _-]{0,60}$/u.test(name)
    ? { name, serif: list.includes("serif") }
    : { name: "", serif: list.includes("serif") };
}

/**
 * Read a site's design. `pages` is [{ page, blueprint, styleOf }], the front page first; `menu` the menu's selector or
 * null. A colour nobody could find is left out rather than made up.
 */
/**
 * The colour a thing stands on, "" for none of its own: its background, or that of an empty layer that fills it from
 * behind, which is how site builders paint a header or a section.
 */
export function fillOf(n, styleOf) {
  const solid = (x) => {
    const c = colorOf(styleOf(x).get("background-color"));
    return c && c[3] >= 0.5 ? hexOf(c) : "";
  };
  const own = solid(n);
  if (own) return own;
  const layer = (x, out) => {
    if (typeof x === "string" || !x.attrs || textOf(x)) return "";
    const s = styleOf(x);
    if (s.get("display") === "none" || s.get("visibility") === "hidden")
      return "";
    out = out || /absolute|fixed/.test(s.get("position") || "");
    // something with a size of its own is a line or a shape
    if (/^[\d.]+(px|r?em)$/.test(s.get("width") || "")) return "";
    if (/^[\d.]+(px|r?em)$/.test(s.get("height") || "")) return "";
    const c = out ? solid(x) : "";
    if (c) return c;
    // a picture painted over the colour is what is seen
    if (find(x, (y) => y.tag === "img" || y.tag === "video").length) return "";
    for (const y of x.children) {
      const found = layer(y, out);
      if (found) return found;
    }
    return "";
  };
  for (const x of n.children) {
    const found = /^(div|span)$/.test(x.tag || "") ? layer(x, false) : "";
    if (found) return found;
  }
  return "";
}

export function readDesign(pages, { menu, closing } = {}) {
  const seen = {
    text: new Map(),
    background: new Map(),
    heading: new Map(),
    link: new Map(),
    body: new Map(),
    title: new Map(),
    buttons: new Map(),
    upper: [0, 0],
  };
  const solid = (value) => {
    const c = colorOf(value);
    return c && c[3] >= 0.5 ? hexOf(c) : "";
  };
  const fills = new Map();
  const fill = (n, styleOf) => {
    if (!fills.has(n)) fills.set(n, fillOf(n, styleOf));
    return fills.get(n);
  };
  const behind = (n, styleOf) => {
    for (let x = n; x && x.attrs; x = x.parent) {
      const c = fill(x, styleOf);
      if (c) return c;
    }
    return "#ffffff";
  };
  const own = (n) =>
    n.children
      .filter((c) => typeof c === "string")
      .join("")
      .trim().length;
  const hidden = (n, styleOf) => {
    for (let x = n; x && x.attrs; x = x.parent) {
      const s = styleOf(x);
      if (s.get("display") === "none" || s.get("visibility") === "hidden")
        return true;
    }
    return false;
  };

  for (const { page, blueprint, styleOf } of pages) {
    const body = selectOne(page.root, blueprint.body);
    if (!body) continue;
    for (const n of find(body, () => true)) {
      const size = own(n);
      if (!size || hidden(n, styleOf)) continue;
      const s = styleOf(n);
      const color = solid(s.get("color")) || "#000000";
      const back = behind(n, styleOf);
      let link = null;
      let heading = null;
      for (let x = n; x && x !== body.parent; x = x.parent) {
        if (!link && x.tag === "a" && x.attrs.has("href")) link = x;
        if (!heading && /^h[1-3]$/.test(x.tag)) heading = x;
      }
      const box = link || (n.tag === "button" ? n : null);
      const fill = box && solid(styleOf(box).get("background-color"));
      if (fill && fill !== behind(box.parent, styleOf))
        count(seen.buttons, `${fill} ${color}`, 1);
      else if (heading) {
        // a heading on a picture or a band of colour is dressed for that band
        if (contrast(back, "#ffffff") < 1.2)
          count(seen.heading, color, link ? size / 4 : size);
        count(seen.title, s.get("font-family") || "", size);
        seen.upper[0] += s.get("text-transform") === "uppercase" ? size : 0;
        seen.upper[1] += size;
      } else {
        if (link) count(seen.link, color, size);
        else {
          count(seen.text, `${color} ${back}`, size);
          count(seen.background, back, size);
        }
        count(seen.body, s.get("font-family") || "", size);
      }
    }
  }

  const [text = "#000000", background = "#ffffff"] = (most(seen.text)[0] || "")
    .split(" ")
    .filter(Boolean);
  const colors = { background, text: readableOn(background, text) };
  const heading = most(seen.heading).find((c) => contrast(c, background) >= 3);
  if (heading) colors.heading = heading;
  // a link the colour of the words around it is a link by its underline
  const link = most(seen.link).find(
    (c) => c !== text && c !== LINK && contrast(c, background) >= 3,
  );
  if (link) colors.link = link;
  const button =
    most(seen.buttons).find((b) => !isGrey(b.split(" ")[0])) ||
    most(seen.buttons)[0];
  if (button) {
    const [fill, words] = button.split(" ");
    colors.button = fill;
    colors.onButton = readableOn(fill, words);
  }

  // the bands around the content, on the front page: what is behind the logo, the menu and the foot of the page
  const design = { colors, fonts: {}, menu: "top" };
  if (!pages.length) return design;
  const { page, styleOf } = pages[0];
  const root = page.root;
  const all = find(root, () => true);
  const body = selectOne(root, pages[0].blueprint.body);
  const inBody = new Set(body ? find(body, () => true) : []);
  const band = (n) => {
    const fill = behind(n, styleOf);
    const words = find(n, (x) => x.tag === "a" && textOf(x))[0] || n;
    return [fill, readableOn(fill, solid(styleOf(words).get("color")))];
  };
  const nav = mainMenu(root, body) || (menu ? selectOne(root, menu) : null);
  if (nav) {
    [colors.menu, colors.onMenu] = band(nav);
    design.menu = isSide(nav, styleOf) ? "side" : "top";
  }
  const logo = logoOf(all, inBody, page);
  if (logo) {
    design.logo = { src: logo.src, alt: logo.alt };
    const width =
      ["max-width", "width"]
        .map((k) => /^([\d.]+)px$/.exec(styleOf(logo.node).get(k) || ""))
        .find(Boolean) || /^(\d+)$/.exec(attr(logo.node, "width"));
    if (width && +width[1] >= 24 && +width[1] <= 600)
      design.logo.width = Math.round(+width[1]);
    [colors.header, colors.onHeader] = band(logo.node.parent);
  } else if (nav)
    [colors.header, colors.onHeader] = [colors.menu, colors.onMenu];
  const last = closing && closing.get(page.url);
  const foot = [...(last ? [last] : []), ...footOf(root, body)];
  if (foot.length) {
    // a foot can be several bands: the one that says most is the one people see
    const bands = new Map();
    const said = new Set(foot.flatMap((n) => find(n, (y) => own(y) > 0)));
    for (const x of said) {
      if (hidden(x, styleOf)) continue;
      const fill = behind(x, styleOf);
      count(bands, fill, own(x));
    }
    const [fill] = most(bands);
    if (fill) {
      const inks = new Map();
      for (const x of said)
        if (behind(x, styleOf) === fill && !hidden(x, styleOf))
          count(inks, solid(styleOf(x).get("color")) || "#000000", own(x));
      colors.footer = fill;
      colors.onFooter = readableOn(fill, most(inks)[0]);
    }
  }
  // the brand's own colour: the strongest one the bands, headings and buttons share out between them
  const brand = [
    colors.menu,
    colors.header,
    colors.footer,
    colors.heading,
    colors.link,
    colors.button,
  ].filter((c) => c && !isGrey(c));
  if (brand.length)
    colors.brand =
      brand.find((c) => contrast(c, "#ffffff") >= READABLE) || brand[0];

  const face = (map) => {
    const names = most(map).map(typefaceOf);
    return names.find((f) => f.name) || names[0] || { name: "", serif: false };
  };
  const words = face(seen.body);
  const titles = face(seen.title);
  design.fonts.body = words.name;
  design.fonts.heading = titles.name || words.name;
  if (words.serif) design.fonts.bodySerif = true;
  if (titles.serif) design.fonts.headingSerif = true;
  if (seen.upper[1] && seen.upper[0] / seen.upper[1] > 0.5)
    design.uppercaseHeadings = true;
  return design;
}

/** The parts of a page that are its foot, the outermost of each. */
export function footOf(root, body) {
  const inside = new Set(body ? find(body, () => true) : []);
  const isFoot = (n) =>
    n.tag === "footer" ||
    attr(n, "role") === "contentinfo" ||
    /(^|[\s_-])(site-)?footer([\s_-]|$)/i.test(
      `${attr(n, "id")} ${attr(n, "class")}`,
    );
  const all = find(
    root,
    (n) => n.tag !== "body" && !inside.has(n) && isFoot(n),
  );
  const some = new Set(all);
  return all.filter((n) => {
    for (let x = n.parent; x; x = x.parent) if (some.has(x)) return false;
    // one around the content is the page
    return !body || !find(n, (x) => x === body).length;
  });
}

/**
 * The foot some sites put at the end of every page's content instead of in the foot of the site: the last thing on the
 * first page that many others end with too, near enough word for word, since these are copies kept by hand. A map of
 * page address to that part, empty when there is none.
 */
export function closingOf(pages, home) {
  const bag = (n) => {
    const out = new Map();
    for (const w of textOf(n)
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) || [])
      count(out, w, 1);
    return out;
  };
  const total = (m) => [...m.values()].reduce((a, b) => a + b, 0);
  const alike = (a, b) => {
    let both = 0;
    for (const [w, n] of a) both += Math.min(n, b.get(w) || 0);
    return both / Math.max(total(a), total(b), 1);
  };
  // a picture says something too, on a page made of them
  const size = (n, words) =>
    words + 10 * find(n, (x) => x.tag === "img").length;
  const ends = pages.map(({ page, blueprint }) => {
    const body = selectOne(page.root, blueprint.body);
    const out = [];
    const first = page.url === home;
    const all = body ? size(body, total(bag(body))) : 0;
    for (let n = body; n; ) {
      const kids = n.children.filter((c) =>
        typeof c === "string" ? c.trim() : textOf(c),
      );
      n = kids[kids.length - 1];
      if (!n || typeof n === "string") break;
      const words = bag(n);
      const long = total(words);
      if (long < 8) break;
      // a front page that is mostly this is a page about it
      if (!first || size(n, long) <= all * 0.6) out.push({ node: n, words });
    }
    return { url: page.url, out };
  });
  const enough = Math.max(3, pages.length / 4);
  const front = ends.find((e) => e.url === home);
  for (const first of front ? front.out : []) {
    const same = new Map();
    for (const { url, out } of ends) {
      // the innermost: on a short page the box around everything is nearly the same words
      const one = out.filter((x) => alike(x.words, first.words) >= 0.7).pop();
      if (one) same.set(url, one.node);
    }
    if (same.size >= enough) return same;
  }
  return new Map();
}

/** The words an item of a menu goes by: its own link, button or span, not those of a list it holds. */
export const headOfItem = (li) =>
  find(li, (n) => n.tag === "a" || n.tag === "button" || n.tag === "span").find(
    (n) => {
      for (let up = n.parent; up && up !== li; up = up.parent)
        if (up.tag === "ul" || up.tag === "li") return false;
      return textOf(n);
    },
  );

/**
 * Whether a link hangs under the head of the menu item it is in: it is in a list of its own there, or in a box that opens
 * beside the head (`<li><a>Study</a><div><a>Apply</a></div></li>`). Two links next to each other are only that.
 */
export function hangsUnder(a, head, li) {
  if (!head || head === a) return false;
  const above = new Set();
  for (let x = head; x && x !== li; x = x.parent) above.add(x);
  let box = a;
  for (let x = a; x && x !== li; x = x.parent) {
    if (above.has(x)) break;
    if (x !== a && x.tag === "li") return true;
    box = x;
  }
  return box !== a && ["div", "section", "nav", "ul"].includes(box.tag);
}

const MENU_NAME = /main|primary|global|site-?nav|navbar|menu--?main|top-?nav/i;
/**
 * The site's main menu on a page: the list outside the content and the footer that is most like one, by its first row (a
 * handful of links), what hangs under them, and what it is called. A selector does not always exist for it, or finds a
 * bigger list. Null when nothing is.
 */
export function mainMenu(root, body) {
  const inside = new Set(body ? find(body, () => true) : []);
  // some builders put the head of the page in the same box as its content
  return menuIn(root, (n) => !inside.has(n)) || menuIn(root, () => true, true);
}

function menuIn(root, allowed, strict) {
  let best = null;
  let bestScore = 2;
  for (const n of find(root, (x) => x.tag === "ul" && allowed(x))) {
    let named = 0;
    let out = false;
    let nested = false;
    let top = false;
    for (let x = n; x && x.attrs; x = x.parent) {
      const names = `${attr(x, "id")} ${attr(x, "class")} ${attr(x, "aria-label")}`;
      if (
        x.tag === "footer" ||
        attr(x, "role") === "contentinfo" ||
        /(^|[\s_-])(footer|social|breadcrumbs?|utility|util)([\s_-]|$)/i.test(
          names,
        )
      )
        out = true;
      if (x !== n && x.tag === "li") nested = true;
      if (
        x.tag === "nav" ||
        x.tag === "header" ||
        /^(navigation|banner)$/.test(attr(x, "role"))
      )
        top = true;
      if (MENU_NAME.test(names)) named = 2;
      else if (!named && (x.tag === "nav" || x.tag === "header")) named = 1;
    }
    if (out || nested || !named || (strict && !top)) continue;
    const items = n.children.filter(
      (c) => c.tag === "li" && find(c, (x) => x.tag === "a")[0],
    );
    if (items.length < 3 || items.length > 14) continue;
    const deep = items.filter((i) => {
      if (find(i, (x) => x.tag === "ul").length) return true;
      const head = headOfItem(i);
      return find(i, (x) => x.tag === "a").some((a) => hangsUnder(a, head, i));
    }).length;
    const score = named + (deep ? 2 : 0) + Math.min(items.length, 8) / 8;
    if (score > bestScore) {
      best = n;
      bestScore = score;
    }
  }
  return best;
}

/** Whether a menu runs down the side: its first items are stacked, in something narrower than the page. */
function isSide(nav, styleOf) {
  const list = find(
    { children: [nav] },
    (n) =>
      n.tag === "ul" && n.children.filter((c) => c.tag === "li").length > 2,
  )[0];
  if (!list) return false;
  const s = styleOf(list);
  const row =
    (/flex/.test(s.get("display") || "") &&
      !/^column/.test(s.get("flex-direction") || "")) ||
    /grid/.test(s.get("display") || "");
  const items = list.children.filter((c) => c.tag === "li").map(styleOf);
  if (
    row ||
    items.some(
      (i) =>
        /inline|table-cell|flex/.test(i.get("display") || "") ||
        /left|right/.test(i.get("float") || ""),
    )
  )
    return false;
  for (let x = nav; x && x.attrs; x = x.parent) {
    if (x.tag === "header") return false;
    if (
      x.tag === "aside" ||
      /side-?(bar|nav|menu)/i.test(`${attr(x, "id")} ${attr(x, "class")}`)
    )
      return true;
    const w = styleOf(x).get("width") || styleOf(x).get("flex-basis") || "";
    if (/px$/.test(w) && parseFloat(w) > 120 && parseFloat(w) < 420)
      return true;
  }
  return false;
}

const inHead = (n) => {
  for (let x = n.parent; x && x.attrs; x = x.parent)
    if (x.tag === "header" || attr(x, "role") === "banner") return true;
  return false;
};

/** The site's logo: a picture outside the content that is called one, or that leads home from the top of the page. */
function logoOf(all, inBody, page) {
  const at = page.at || page.url;
  const home = new URL(at).origin;
  let best = null;
  let bestScore = 1;
  for (const n of all.filter(
    (x) => x.tag === "img" && (!inBody.has(x) || inHead(x)),
  )) {
    const src = attr(n, "src") || attr(n, "data-src");
    if (!src || src.startsWith("data:")) continue;
    let url;
    try {
      url = new URL(src, at);
    } catch {
      continue;
    }
    if (!/^https?:$/.test(url.protocol)) continue;
    let score = /logo|brand|wordmark/i.test(
      `${src} ${attr(n, "class")} ${attr(n, "id")} ${attr(n, "alt")}`,
    )
      ? 2
      : 0;
    for (let x = n.parent; x && x.attrs; x = x.parent) {
      if (x.tag === "a") {
        try {
          const to = new URL(attr(x, "href"), at);
          if (
            to.origin === home &&
            to.pathname.length <= new URL(at).pathname.length
          )
            score += 2;
        } catch {
          // leads nowhere
        }
      }
      if (/logo|brand/i.test(`${attr(x, "class")} ${attr(x, "id")}`))
        score += 1;
      if (x.tag === "header" || attr(x, "role") === "banner") score += 1;
      if (x.tag === "footer") score -= 3;
    }
    if (score > bestScore) {
      best = { node: n, src: url.href, alt: attr(n, "alt") };
      bestScore = score;
    }
  }
  return best;
}
