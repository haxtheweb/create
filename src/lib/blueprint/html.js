// A small, forgiving HTML reader: markup in, plain tree out. No dependency and no DOM, so it can be ported to PHP
// line for line. An element is { tag, attrs, children, parent }; text is a string kept exactly as written (entities
// are not decoded), so writing it back out can never turn text into markup.
const VOID = new Set(
  "area base br col embed hr img input link meta param source track wbr".split(
    " ",
  ),
);
const RAW = new Set("script style textarea title template iframe".split(" "));
// Nothing here runs scripts, so a <noscript> is read as what it is: the page for a reader like this one.
// opening one of these closes an open one of the listed tags, up to the nearest boundary
const CLOSES = {
  li: ["li"],
  dt: ["dt", "dd"],
  dd: ["dt", "dd"],
  tr: ["tr", "td", "th"],
  td: ["td", "th"],
  th: ["td", "th"],
  tbody: ["thead", "tbody", "tr", "td", "th"],
  tfoot: ["tbody", "tr", "td", "th"],
  option: ["option"],
};
const BOUNDARY = new Set("ul ol dl table select body html".split(" "));
const ENDS_P = new Set(
  "address article aside blockquote details div dl fieldset figure footer form h1 h2 h3 h4 h5 h6 header hr main nav ol p pre section table ul".split(
    " ",
  ),
);
const NAMED = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
  para: "\u00b6",
  sect: "\u00a7",
  ndash: "\u2013",
  mdash: "\u2014",
  rsquo: "\u2019",
  lsquo: "\u2018",
  ldquo: "\u201c",
  rdquo: "\u201d",
  hellip: "\u2026",
  raquo: "\u00bb",
  laquo: "\u00ab",
  middot: "\u00b7",
  copy: "\u00a9",
  colon: ":",
  tab: "\t",
  newline: "\n",
};

export function decode(text) {
  return String(text).replace(
    // a name with no ";" before "=" is a parameter in an address (?a=1&copy=2), not a character
    /&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|([a-z]+)(?![a-z]*=));?/gi,
    (all, hex, dec, name) => {
      if (name)
        return Object.prototype.hasOwnProperty.call(NAMED, name.toLowerCase())
          ? NAMED[name.toLowerCase()]
          : all;
      const n = hex ? parseInt(hex, 16) : parseInt(dec, 10);
      return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff)
        ? String.fromCodePoint(n)
        : "";
    },
  );
}
export const escText = (s) =>
  String(s).replace(/</g, "&lt;").replace(/>/g, "&gt;");
export const escAttr = (s) =>
  String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const SPACE = /\s/;
function readTag(s, at) {
  // s[at] is the first character of the name; returns { tag, attrs, end, self } with end after ">", or null
  let i = at;
  while (i < s.length && !SPACE.test(s[i]) && s[i] !== ">" && s[i] !== "/") i++;
  const tag = s.slice(at, i).toLowerCase();
  const attrs = new Map();
  let self = false;
  while (i < s.length) {
    while (i < s.length && SPACE.test(s[i])) i++;
    if (s[i] === ">") return { tag, attrs, end: i + 1, self };
    if (s[i] === "/") {
      self = s[i + 1] === ">";
      i++;
      continue;
    }
    const from = i;
    if (s[i] === "=") i++;
    while (
      i < s.length &&
      !SPACE.test(s[i]) &&
      s[i] !== "=" &&
      s[i] !== ">" &&
      s[i] !== "/"
    )
      i++;
    const name = s.slice(from, i).toLowerCase();
    while (i < s.length && SPACE.test(s[i])) i++;
    let value = "";
    if (s[i] === "=") {
      i++;
      while (i < s.length && SPACE.test(s[i])) i++;
      const q = s[i];
      if (q === '"' || q === "'") {
        const close = s.indexOf(q, i + 1);
        if (close < 0) return null;
        value = s.slice(i + 1, close);
        i = close + 1;
      } else {
        const v = i;
        while (i < s.length && !SPACE.test(s[i]) && s[i] !== ">") i++;
        value = s.slice(v, i);
      }
    }
    if (name && !attrs.has(name)) attrs.set(name, decode(value));
  }
  return null;
}

// How deep elements nest, the depth browsers stop at. Past it an element goes beside the last one instead of inside
// it, so a page can't overflow the readers here (they recurse) or make each close tag walk a long way up.
const MAX_DEPTH = 512;

export function parseHtml(source) {
  const s = String(source ?? "");
  const lower = s.replace(/[A-Z]/g, (c) => c.toLowerCase());
  const root = { tag: "#root", attrs: new Map(), children: [], parent: null };
  let cur = root;
  const depths = new WeakMap([[root, 0]]);
  const enter = (el) => {
    const depth = depths.get(el.parent) + 1;
    depths.set(el, depth);
    if (depth < MAX_DEPTH) cur = el;
  };
  const text = (t) => {
    if (t !== "") cur.children.push(t);
  };
  let body = null;
  const closeOpen = (names, stop) => {
    for (let n = cur; n.parent; n = n.parent) {
      if (names.includes(n.tag)) {
        cur = n.parent;
        return true;
      }
      if (stop.has(n.tag)) return false;
    }
    return false;
  };
  let i = 0;
  while (i < s.length) {
    const lt = s.indexOf("<", i);
    if (lt < 0) {
      text(s.slice(i));
      break;
    }
    text(s.slice(i, lt));
    if (s.startsWith("<!--", lt)) {
      const e = s.indexOf("-->", lt + 4);
      i = e < 0 ? s.length : e + 3;
      continue;
    }
    if (s[lt + 1] === "!" || s[lt + 1] === "?") {
      const e = s.indexOf(">", lt);
      i = e < 0 ? s.length : e + 1;
      continue;
    }
    if (s[lt + 1] === "/") {
      const e = s.indexOf(">", lt);
      if (e < 0) break;
      const name = lower
        .slice(lt + 2, e)
        .trim()
        .split(/\s/)[0];
      for (let n = cur; n.parent; n = n.parent)
        if (n.tag === name) {
          cur = n.parent;
          break;
        }
      i = e + 1;
      continue;
    }
    if (!/[a-z]/.test(lower[lt + 1] || "")) {
      text("&lt;");
      i = lt + 1;
      continue;
    }
    const t = readTag(s, lt + 1);
    if (!t) break;
    // a page has one body: a second tag for it (left by old browser switches) only adds its attributes to the first,
    // and either one ends the head, as in a browser
    if (t.tag === "body") {
      i = t.end;
      if (body) {
        for (const [k, v] of t.attrs)
          if (!body.attrs.has(k)) body.attrs.set(k, v);
        continue;
      }
      while (cur.parent && cur.tag !== "html") cur = cur.parent;
    }
    if (ENDS_P.has(t.tag) && cur.tag === "p") cur = cur.parent;
    if (CLOSES[t.tag]) while (closeOpen(CLOSES[t.tag], BOUNDARY));
    const el = { tag: t.tag, attrs: t.attrs, children: [], parent: cur };
    cur.children.push(el);
    if (t.tag === "body") body = el;
    i = t.end;
    if (RAW.has(t.tag)) {
      const close = lower.indexOf(`</${t.tag}`, i);
      const end = close < 0 ? s.length : close;
      if (end > i) el.children.push(s.slice(i, end));
      const gt = close < 0 ? -1 : s.indexOf(">", close);
      i = gt < 0 ? s.length : gt + 1;
    } else if (!VOID.has(t.tag) && !t.self) enter(el);
    else if (
      t.self &&
      !VOID.has(t.tag) &&
      !["svg", "path"].includes(t.tag) &&
      !inSvg(el)
    )
      enter(el); // <div/> opens a div in HTML
  }
  return root;
}
const inSvg = (el) => {
  for (let n = el; n; n = n.parent)
    if (n.tag === "svg" || n.tag === "math") return true;
  return false;
};

const NO_TEXT = new Set("script style template svg iframe title".split(" "));
/** Every element under a node, in document order; visit returns false to skip an element's insides. */
export function walk(node, visit) {
  for (const c of node.children)
    if (typeof c !== "string" && visit(c) !== false) walk(c, visit);
}
export function find(node, test) {
  const out = [];
  walk(node, (n) => {
    if (test(n)) out.push(n);
  });
  return out;
}
/** Readable text of a node, decoded, spaces collapsed; `without` is a Set of nodes to leave out. */
export function textOf(node, without) {
  let out = "";
  const go = (n) => {
    for (const c of n.children)
      if (typeof c === "string") out += c;
      else if (!NO_TEXT.has(c.tag) && !without?.has(c)) {
        out += " ";
        go(c);
        out += " ";
      }
  };
  go(node);
  return decode(out).replace(/\s+/g, " ").trim();
}
export const classesOf = (n) =>
  (n.attrs.get("class") || "").split(/\s+/).filter(Boolean);

// ---- selectors: tag, #id and .class compounds, joined by spaces (descendant). Nothing else is needed, or read.
const parseSelector = (sel) =>
  sel
    .trim()
    .split(/\s+/)
    .map((part) => {
      const m = /^([a-z][a-z0-9-]*)?((?:[.#][^.#]+)*)$/i.exec(part);
      if (!m) throw new Error(`selector not understood: ${sel}`);
      const bits = m[2].match(/[.#][^.#]+/g) || [];
      return {
        tag: m[1] || null,
        id: (bits.find((b) => b[0] === "#") || "").slice(1),
        classes: bits.filter((b) => b[0] === ".").map((b) => b.slice(1)),
      };
    });
const matches = (n, p) => {
  if (p.tag && n.tag !== p.tag) return false;
  if (p.id && n.attrs.get("id") !== p.id) return false;
  if (!p.classes.length) return true;
  const have = classesOf(n);
  return p.classes.every((c) => have.includes(c));
};
export function selectAll(root, selector) {
  const parts = parseSelector(selector);
  const last = parts.length - 1;
  return find(root, (n) => {
    if (!matches(n, parts[last])) return false;
    let at = last - 1;
    for (let a = n.parent; a && at >= 0; a = a.parent)
      if (matches(a, parts[at])) at--;
    return at < 0;
  });
}
export const selectOne = (root, selector) =>
  selectAll(root, selector)[0] || null;

const LEFT_OUT = new Set("script style template link meta".split(" "));
/**
 * The markup inside a node, written back out; `without` is a Set of nodes to leave out and `attr(node, name, value)`
 * may change an attribute's value on the way (null drops it). Scripts and styles never come along.
 */
export function htmlOf(node, { without, attr = (n, name, v) => v } = {}) {
  let out = "";
  for (const c of node.children) {
    if (typeof c === "string") {
      out += c.replace(/</g, "&lt;").replace(/>/g, "&gt;");
      continue;
    }
    if (LEFT_OUT.has(c.tag) || without?.has(c)) continue;
    out += `<${c.tag}`;
    for (const [name, value] of c.attrs) {
      const v = attr(c, name, value);
      if (v !== null && /^[a-z][\w:.-]*$/i.test(name))
        out += ` ${name}="${escAttr(v)}"`;
    }
    out += ">";
    if (!VOID.has(c.tag)) out += `${htmlOf(c, { without, attr })}</${c.tag}>`;
  }
  return out;
}
