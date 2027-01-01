// What a page's stylesheets make of its elements, worked out without a browser: enough of the cascade to say what
// colour, font and width a thing has on a wide screen. Anything that depends on scripts, pointers or measured
// sizes is out of reach, and a selector this cannot read matches nothing, so it is never a guess.
import { classesOf, find } from "./html.js";

// the screen pages are read for: a desktop one, light, with a mouse
const WIDTH = 1280;
const EM = 16;
const INHERITED = new Set([
  "color",
  "font-family",
  "font-size",
  "font-weight",
  "text-align",
  "text-transform",
]);
const KEPT = new Set([
  ...INHERITED,
  "background-color",
  "background-image",
  "background-repeat",
  "background-size",
  "border-radius",
  "column-count",
  "display",
  "flex-basis",
  "flex-direction",
  "flex-grow",
  "flex-wrap",
  "float",
  "grid-area",
  "grid-column",
  "grid-template-columns",
  "height",
  "left",
  "max-width",
  "opacity",
  "position",
  "visibility",
  "width",
]);

/** Split on a separator that is not inside brackets or quotes. */
export function splitTop(text, separator) {
  const out = [];
  let depth = 0;
  let quote = "";
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = "";
    } else if (c === "\\") i++;
    else if (c === '"' || c === "'") quote = c;
    else if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth--;
    else if (
      depth <= 0 &&
      (separator === " " ? /\s/.test(c) : c === separator)
    ) {
      out.push(text.slice(from, i));
      from = i + 1;
    }
  }
  out.push(text.slice(from));
  return out.map((x) => x.trim()).filter(Boolean);
}

// ---- colours ----
const NAMES = {
  black: "000000",
  white: "ffffff",
  red: "ff0000",
  green: "008000",
  blue: "0000ff",
  navy: "000080",
  gray: "808080",
  grey: "808080",
  silver: "c0c0c0",
  maroon: "800000",
  purple: "800080",
  teal: "008080",
  olive: "808000",
  orange: "ffa500",
  yellow: "ffff00",
  gold: "ffd700",
  whitesmoke: "f5f5f5",
  lightgray: "d3d3d3",
  lightgrey: "d3d3d3",
  darkgray: "a9a9a9",
  darkgrey: "a9a9a9",
  dimgray: "696969",
};
const clamp = (n) => Math.max(0, Math.min(255, Math.round(n)));
const amount = (s, of) =>
  s.endsWith("%") ? (parseFloat(s) / 100) * of : parseFloat(s);
/** A colour as [r, g, b, a], or null for anything that is not one. */
export function colorOf(value) {
  const v = String(value || "")
    .trim()
    .toLowerCase();
  if (v === "transparent") return [0, 0, 0, 0];
  const hex =
    v[0] === "#" ? v.slice(1) : Object.hasOwn(NAMES, v) ? NAMES[v] : "";
  if (/^([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.test(hex)) {
    const full = hex.length < 6 ? [...hex].map((c) => c + c).join("") : hex;
    const n = (i) => parseInt(full.slice(i, i + 2), 16);
    return [n(0), n(2), n(4), full.length === 8 ? n(6) / 255 : 1];
  }
  const f = /^(rgba?|hsla?|oklch)\(([^()]*)\)$/.exec(v);
  if (!f) return null;
  const p = f[2].split(/[\s,/]+/).filter(Boolean);
  const a = p[3] === undefined ? 1 : amount(p[3], 1);
  if (p.length < 3 || p.slice(0, 3).some((x) => Number.isNaN(parseFloat(x))))
    return null;
  if (f[1].startsWith("rgb"))
    return [...p.slice(0, 3).map((x) => clamp(amount(x, 255))), a];
  if (f[1].startsWith("hsl")) {
    const h = ((parseFloat(p[0]) % 360) + 360) % 360;
    const s = parseFloat(p[1]) / 100;
    const l = parseFloat(p[2]) / 100;
    const at = (n) => {
      const k = (n + h / 30) % 12;
      return clamp(
        255 *
          (l -
            s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1))),
      );
    };
    return [at(0), at(8), at(4), a];
  }
  const L = amount(p[0], 1);
  const C = amount(p[1], 0.4);
  const H = (parseFloat(p[2]) * Math.PI) / 180;
  const A = C * Math.cos(H);
  const B = C * Math.sin(H);
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  const out = (x) =>
    clamp(255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055));
  return [
    out(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    out(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    out(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
    a,
  ];
}
export const hexOf = (c) =>
  `#${c
    .slice(0, 3)
    .map((n) => n.toString(16).padStart(2, "0"))
    .join("")}`;

// ---- reading a stylesheet ----
const lengthIn = (s) => {
  const n = parseFloat(s);
  return /r?em$/.test(s) ? n * EM : n;
};
/** Whether a media query holds on the screen pages are read for. */
export function mediaHolds(query) {
  return splitTop(query.toLowerCase(), ",").some((one) => {
    if (
      /\bprint\b|\bspeech\b/.test(one) &&
      !/\bnot\s+(print|speech)\b/.test(one)
    )
      return false;
    if (/\bnot\s+(all|screen)\b/.test(one)) return false;
    for (const m of one.matchAll(/\(\s*([^()]*?)\s*\)/g)) {
      const [name, value = ""] = m[1].split(":").map((x) => x.trim());
      if (name === "min-width" && lengthIn(value) > WIDTH) return false;
      if (name === "max-width" && lengthIn(value) < WIDTH) return false;
      const range =
        /^(?:([\d.]+\w+)\s*(<=?|>=?)\s*)?width\s*(?:(<=?|>=?)\s*([\d.]+\w+))?$/.exec(
          m[1],
        );
      if (range) {
        if (
          range[1] &&
          (range[2][0] === "<"
            ? lengthIn(range[1]) > WIDTH
            : lengthIn(range[1]) < WIDTH)
        )
          return false;
        if (
          range[4] &&
          (range[3][0] === "<"
            ? lengthIn(range[4]) < WIDTH
            : lengthIn(range[4]) > WIDTH)
        )
          return false;
      }
      if (name === "prefers-color-scheme" && value !== "light") return false;
      if (name === "prefers-reduced-motion" && value === "reduce") return false;
      if (name === "prefers-contrast" || name === "forced-colors") return false;
      if (name === "orientation" && value === "portrait") return false;
      if ((name === "hover" || name === "pointer") && /none|coarse/.test(value))
        return false;
    }
    return true;
  });
}

/** The declarations of a block, shorthands taken apart into the properties kept here. */
export function readDeclarations(text) {
  const out = [];
  const add = (name, value, important) => out.push({ name, value, important });
  for (const d of splitTop(text, ";")) {
    const at = d.indexOf(":");
    if (at < 1) continue;
    const raw = d.slice(0, at).trim();
    const name = raw.startsWith("--") ? raw : raw.toLowerCase();
    let value = d.slice(at + 1).trim();
    const important = /!\s*important$/i.test(value);
    if (important) value = value.replace(/!\s*important$/i, "").trim();
    if (!value) continue;
    if (name === "grid-area") {
      // it says the row and the column at once
      const p = splitTop(value, "/");
      if (p.length === 4) add("grid-column", `${p[1]} / ${p[3]}`, important);
    }
    if (name.startsWith("--") || KEPT.has(name)) add(name, value, important);
    else if (name === "background") {
      add("background-color", `bg(${value})`, important);
      const picture = /url\((?:\\.|[^)\\])*\)/i.exec(value);
      add("background-image", picture ? picture[0] : "none", important);
      if (/\/\s*cover\b/.test(value))
        add("background-size", "cover", important);
    } else if (name === "font") {
      const f = /(?:^|\s)([\d.]+(?:px|r?em|%|pt|v\w))\S*\s+(.+)$/.exec(value);
      if (f) {
        add("font-size", f[1], important);
        add("font-family", f[2], important);
        const weight = /(?:^|\s)(bold|[1-9]00)\s/.exec(value);
        add("font-weight", weight ? weight[1] : "400", important);
      }
    } else if (name === "flex") {
      const p = splitTop(value, " ");
      add(
        "flex-grow",
        value === "none" ? "0" : value === "auto" ? "1" : p[0],
        important,
      );
      const basis =
        p.slice(1).find((x) => /[a-z%]/.test(x)) ||
        (value === "auto" ? "auto" : p.length > 2 ? p[2] : "0%");
      add("flex-basis", basis, important);
    } else if (name === "flex-flow") {
      const dir = splitTop(value, " ").find((x) => /^(row|column)/.test(x));
      if (dir) add("flex-direction", dir, important);
      const wrap = splitTop(value, " ").find((x) => /wrap/.test(x));
      if (wrap) add("flex-wrap", wrap, important);
    } else if (
      (name === "grid" || name === "grid-template") &&
      value.includes("/")
    )
      add("grid-template-columns", splitTop(value, "/")[1], important);
    else if (name === "grid-column-end" && value.startsWith("span"))
      add("grid-column", value, important);
  }
  return out;
}

const withoutComments = (css) => {
  let out = "";
  let at = 0;
  for (;;) {
    const from = css.indexOf("/*", at);
    if (from < 0) return out + css.slice(at);
    out += css.slice(at, from);
    const to = css.indexOf("*/", from + 2);
    if (to < 0) return out;
    at = to + 2;
  }
};
/** A stylesheet as { rules: [{ selectors, declarations }], imports }, for the screen pages are read for. */
export function readStylesheet(css, base) {
  let text = withoutComments(String(css || ""));
  // a picture's address is counted from the stylesheet it is named in
  if (base)
    text = text.replace(
      /url\(\s*(["']?)((?:\\.|[^"')\s\\])+)\1\s*\)/gi,
      (all, _, address) => {
        if (/^(data:|#)/i.test(address)) return all;
        try {
          return `url("${new URL(address.replace(/\\(.)/g, "$1"), base).href}")`;
        } catch {
          return all;
        }
      },
    );
  const rules = [];
  const imports = [];
  // what a rule says, with the rules written inside it as rules of their own
  const rule = (selectors, body, inside) => {
    let own = "";
    const later = [];
    let start = 0;
    let quote = "";
    for (let i = 0; i < body.length; i++) {
      const c = body[i];
      if (c === "\\") i++;
      else if (quote) {
        if (c === quote) quote = "";
      } else if (c === '"' || c === "'") quote = c;
      else if (c === ";") {
        own += body.slice(start, i + 1);
        start = i + 1;
      } else if (c === "{") {
        let depth = 1;
        let j = i + 1;
        for (; j < body.length && depth; j++)
          if (body[j] === "\\") j++;
          else if (body[j] === "{") depth++;
          else if (body[j] === "}") depth--;
        later.push([body.slice(start, i).trim(), body.slice(i + 1, j - 1)]);
        i = j - 1;
        start = j;
      }
    }
    const declarations = readDeclarations(own + body.slice(start));
    if (declarations.length) rules.push({ selectors, declarations });
    if (inside > 6) return;
    for (const [head, inner] of later) {
      const media = /^@media\b(.*)$/is.exec(head);
      if (media ? mediaHolds(media[1]) : /^@(supports|layer)\b/i.test(head))
        rule(selectors, inner, inside + 1);
      else if (head[0] !== "@")
        rule(
          splitTop(head, ",").flatMap((h) =>
            selectors.map((x) =>
              h.includes("&") ? h.split("&").join(x) : `${x} ${h}`,
            ),
          ),
          inner,
          inside + 1,
        );
    }
  };
  const block = (from, to, inside) => {
    let start = from;
    let quote = "";
    for (let i = from; i < to; i++) {
      const c = text[i];
      if (quote) {
        if (c === "\\") i++;
        else if (c === quote) quote = "";
        continue;
      }
      // a quote or a brace in the name of a class (`.content-\[\'\'\]`) opens nothing
      if (c === "\\") i++;
      else if (c === '"' || c === "'") quote = c;
      else if (c === ";") {
        const at =
          /^@import\s+(?:url\()?\s*["']?([^"')\s;]+)["']?\s*\)?\s*([^]*)$/i.exec(
            text.slice(start, i).trim(),
          );
        if (at && (!at[2] || mediaHolds(at[2]))) imports.push(at[1]);
        start = i + 1;
      } else if (c === "{") {
        let depth = 1;
        let j = i + 1;
        let q = "";
        for (; j < to && depth; j++) {
          const d = text[j];
          if (q) {
            if (d === "\\") j++;
            else if (d === q) q = "";
          } else if (d === "\\") j++;
          else if (d === '"' || d === "'") q = d;
          else if (d === "{") depth++;
          else if (d === "}") depth--;
        }
        const head = text.slice(start, i).trim();
        const end = depth ? to : j - 1;
        if (head[0] === "@") {
          const kind = /^@([\w-]+)/.exec(head);
          const rest = head.slice(kind ? kind[0].length : 1).trim();
          const name = kind ? kind[1].toLowerCase() : "";
          if (
            inside < 12 &&
            ((name === "media" && mediaHolds(rest)) ||
              name === "supports" ||
              name === "layer")
          )
            block(i + 1, end, inside + 1);
        } else if (head) {
          rule(splitTop(head, ","), text.slice(i + 1, end), 0);
        }
        i = j - 1;
        start = j;
      } else if (c === "}") start = i + 1;
    }
  };
  block(0, text.length, 0);
  return { rules, imports };
}

// ---- selectors ----
const NAME = /^-?(?:[\w-]|[^\0-\x7f]|\\.)+/;
const plain = (s) => s.replace(/\\(.)/g, "$1");
/** One simple-selector run (`a.b[c]:not(.d)`) as tests, or null when a part of it cannot be known here. */
function readCompound(text) {
  const c = { tag: "", id: "", classes: [], tests: [], weight: [0, 0, 0] };
  let s = text;
  while (s) {
    const first = s[0];
    if (first === "*") {
      s = s.slice(1);
      continue;
    }
    if (first === "#" || first === ".") {
      const m = NAME.exec(s.slice(1));
      if (!m) return null;
      if (first === "#") {
        c.id = plain(m[0]);
        c.weight[0]++;
      } else {
        c.classes.push(plain(m[0]));
        c.weight[1]++;
      }
      s = s.slice(1 + m[0].length);
    } else if (first === "[") {
      const m =
        /^\[\s*([\w-]+)\s*(?:([~|^$*]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\]\s]+))\s*[is]?\s*)?\]/i.exec(
          s,
        );
      if (!m) return null;
      const [all, name, op] = m;
      const want = m[3] ?? m[4] ?? m[5] ?? "";
      c.weight[1]++;
      c.tests.push((n) => {
        const v = n.attrs.get(name.toLowerCase());
        if (v === undefined) return false;
        if (!op) return true;
        if (op === "=") return v === want;
        if (!want) return false;
        if (op === "~=") return v.split(/\s+/).includes(want);
        if (op === "|=") return v === want || v.startsWith(`${want}-`);
        return op === "^="
          ? v.startsWith(want)
          : op === "$="
            ? v.endsWith(want)
            : v.includes(want);
      });
      s = s.slice(all.length);
    } else if (first === ":") {
      const m = /^:([\w-]+)/.exec(s);
      if (!m) return null; // ::before and the like are not elements
      s = s.slice(m[0].length);
      let arg = null;
      if (s[0] === "(") {
        let depth = 0;
        let i = 0;
        for (; i < s.length; i++) {
          if (s[i] === "(") depth++;
          else if (s[i] === ")" && --depth === 0) break;
        }
        arg = s.slice(1, i);
        s = s.slice(i + 1);
      }
      const name = m[1].toLowerCase();
      if (arg !== null && ["not", "is", "where", "matches"].includes(name)) {
        const list = splitTop(arg, ",").map(readSelector);
        if (name === "not" && list.some((x) => !x)) return null;
        const known = list.filter(Boolean);
        if (name !== "where") {
          const top = known
            .map((x) => x.weight)
            .sort(heavier)
            .pop();
          if (top) c.weight = c.weight.map((n, i) => n + top[i]);
        }
        c.tests.push(
          (n) => known.some((x) => matches(n, x)) !== (name === "not"),
        );
      } else if (name === "root") {
        c.weight[1]++;
        c.tests.push((n) => n.tag === "html");
      } else if (
        [
          "first-child",
          "last-child",
          "only-child",
          "nth-child",
          "first-of-type",
          "last-of-type",
        ].includes(name)
      ) {
        const step = name === "nth-child" ? readStep(arg || "") : null;
        if (name === "nth-child" && !step) return null;
        c.weight[1]++;
        c.tests.push((n) => {
          const all = n.parent
            ? n.parent.children.filter(
                (x) =>
                  typeof x !== "string" &&
                  (!name.endsWith("type") || x.tag === n.tag),
              )
            : [n];
          const i = all.indexOf(n) + 1;
          if (step)
            return step.a === 0
              ? i === step.b
              : (i - step.b) / step.a >= 0 && (i - step.b) % step.a === 0;
          return (
            (!/^(first|only)/.test(name) || i === 1) &&
            (!/^(last|only)/.test(name) || i === all.length)
          );
        });
      } else if (name === "link" || name === "any-link") {
        c.weight[1]++;
        c.tests.push((n) => n.tag === "a" && n.attrs.has("href"));
      } else return null;
    } else {
      const m = NAME.exec(s);
      if (!m) return null;
      c.tag = plain(m[0]).toLowerCase();
      c.weight[2]++;
      s = s.slice(m[0].length);
    }
  }
  return c;
}
const readStep = (s) => {
  const v = s.replace(/\s+/g, "").toLowerCase();
  if (v === "odd") return { a: 2, b: 1 };
  if (v === "even") return { a: 2, b: 0 };
  const m = /^(?:([+-]?\d*)n)?([+-]?\d+)?$/.exec(v);
  if (!m || !v) return null;
  const a =
    m[1] === undefined
      ? 0
      : m[1] === "" || m[1] === "+"
        ? 1
        : m[1] === "-"
          ? -1
          : +m[1];
  return { a, b: +(m[2] || 0) };
};
const heavier = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

/** A selector as its compounds from right to left, or null when it needs something that cannot be known here. */
export function readSelector(text) {
  const parts = [];
  let from = 0;
  let depth = 0;
  let link = " ";
  const s = text.trim();
  const take = (to, next) => {
    const compound = readCompound(s.slice(from, to));
    if (!compound || to === from) return false;
    parts.unshift({ ...compound, link });
    link = next;
    return true;
  };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "\\") i++;
    else if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth--;
    else if (!depth && /[\s>+~]/.test(c)) {
      let j = i;
      let next = " ";
      while (j < s.length && /[\s>+~]/.test(s[j])) {
        if (s[j].trim()) next = s[j];
        j++;
      }
      if (!take(i, next)) return null;
      from = j;
      i = j - 1;
    }
  }
  if (!take(s.length, " ")) return null;
  return {
    parts,
    weight: parts.reduce(
      (sum, p) => sum.map((n, i) => n + p.weight[i]),
      [0, 0, 0],
    ),
  };
}
const fitsOne = (n, p) =>
  n.attrs &&
  (!p.tag || n.tag === p.tag) &&
  (!p.id || n.attrs.get("id") === p.id) &&
  (!p.classes.length || p.classes.every((c) => classesOf(n).includes(c))) &&
  p.tests.every((test) => test(n));
/**
 * Whether an element is what a read selector names. Each element is asked about each compound once: without that, a
 * selector such as "div div div p" on nested divs takes exponential time to fail.
 */
export function matches(node, { parts }) {
  if (!fitsOne(node, parts[0])) return false;
  if (parts.length === 1) return true;
  const seen = parts.map(() => new Map());
  // the first child of an element that matches from a compound on: "~" holds for every child after it
  const firsts = parts.map(() => new Map());
  const firstChild = (parent, at) => {
    if (!firsts[at].has(parent))
      firsts[at].set(
        parent,
        parent.children.findIndex((x) => typeof x !== "string" && fits(x, at)),
      );
    return firsts[at].get(parent);
  };
  const tied = (n, at) => {
    // each compound carries how it is tied to the one before it, which is the one to its left
    const { link } = parts[at];
    if (link === ">")
      return !!(n.parent && n.parent.attrs && fits(n.parent, at + 1));
    if (link === " ") {
      for (let up = n.parent; up && up.attrs; up = up.parent)
        if (fits(up, at + 1)) return true;
      return false;
    }
    if (!n.parent) return false;
    const all = n.parent.children;
    if (link === "+") {
      let i = all.indexOf(n) - 1;
      while (i >= 0 && typeof all[i] === "string") i--;
      return i >= 0 && fits(all[i], at + 1);
    }
    const first = firstChild(n.parent, at + 1);
    return first >= 0 && first < all.indexOf(n);
  };
  const fits = (n, at) => {
    let answer = seen[at].get(n);
    if (answer === undefined) {
      answer =
        fitsOne(n, parts[at]) && (at === parts.length - 1 || tied(n, at));
      seen[at].set(n, answer);
    }
    return answer;
  };
  return fits(node, 0);
}

// ---- the cascade ----
/** What a browser colours a link nobody styled: no choice of the site's. */
export const LINK = "#0000ee";
const BROWSER = readStylesheet(`
  a[href]{color:${LINK}} b,strong,h1,h2,h3,h4,h5,h6,th{font-weight:700}
  h1{font-size:2em} h2{font-size:1.5em} h3{font-size:1.17em}
  html,body,div,p,section,article,main,header,footer,nav,aside,ul,ol,dl,dd,dt,h1,h2,h3,h4,h5,h6,figure,form,fieldset,blockquote,pre,hr,address{display:block}
  li{display:list-item} table{display:table} tr{display:table-row} td,th{display:table-cell}
  script,style,template,head,title,meta,link,[hidden]{display:none}
`).rules;

/** Where the stylesheets of a page are: its <style> text and the addresses of its links, in order. */
export function sheetsOf(page) {
  const out = [];
  for (const n of find(
    page.root,
    (x) => x.tag === "style" || x.tag === "link",
  )) {
    const media = n.attrs.get("media");
    if (media && !mediaHolds(media)) continue;
    if (n.tag === "style") {
      out.push({ css: n.children.join("") });
      continue;
    }
    const rel = (n.attrs.get("rel") || "").toLowerCase().split(/\s+/);
    if (!rel.includes("stylesheet") || rel.includes("alternate")) continue;
    try {
      const u = new URL(n.attrs.get("href") || "", page.at || page.url);
      if (/^https?:$/.test(u.protocol) && n.attrs.get("href"))
        out.push({ url: u.href });
    } catch {
      // an address that is not one styles nothing
    }
  }
  return out;
}

/**
 * The styles of a page's elements. `sheets` are read stylesheets in order; the answer is a function giving an
 * element's own values, those it takes from its parents included.
 */
export function cascade(sheets) {
  const byKey = new Map();
  let order = 0;
  const index = (rules, layer) => {
    for (const r of rules)
      for (const text of r.selectors) {
        // Squarespace hides each banner's picture where its script draws it again, fixed behind the page
        if (/\.parallax-scrolling\b/.test(text)) continue;
        const selector = readSelector(text);
        order++;
        if (!selector) continue;
        const last = selector.parts[0];
        const key = last.id
          ? `#${last.id}`
          : last.classes.length
            ? `.${last.classes[0]}`
            : last.tag || "*";
        if (!byKey.has(key)) byKey.set(key, []);
        byKey
          .get(key)
          .push({ selector, declarations: r.declarations, order, layer });
      }
  };
  index(BROWSER, 0);
  for (const s of sheets) index(s.rules, 1);
  const done = new WeakMap();
  // rem is counted from <html>, which many sites set to 10px
  const rootSize = (node) => {
    let top = node;
    while (top && top.tag !== "html") top = top.parent;
    return top && top !== node
      ? parseFloat(styleOf(top).get("font-size")) || EM
      : EM;
  };
  const styleOf = (node) => {
    if (!node || !node.attrs) return new Map();
    if (done.has(node)) return done.get(node);
    const above = styleOf(node.parent);
    const found = [];
    const id = node.attrs.get("id");
    for (const key of new Set([
      "*",
      node.tag,
      ...(id ? [`#${id}`] : []),
      ...classesOf(node).map((c) => `.${c}`),
    ]))
      for (const r of byKey.get(key) || [])
        if (matches(node, r.selector)) found.push(r);
    found.sort(
      (a, b) =>
        a.layer - b.layer ||
        heavier(a.selector.weight, b.selector.weight) ||
        a.order - b.order,
    );
    const inline = node.attrs.get("style");
    if (inline) found.push({ declarations: readDeclarations(inline) });
    const own = new Map();
    for (const important of [false, true])
      for (const r of found)
        for (const d of r.declarations)
          if (d.important === important) own.set(d.name, d.value);
    const style = new Map();
    for (const [k, v] of above)
      if (INHERITED.has(k) || k.startsWith("--")) style.set(k, v);
    for (const [k, v] of own) if (k.startsWith("--")) style.set(k, v);
    for (const [k, v] of own) {
      if (k.startsWith("--")) continue;
      const value = resolve(v, style);
      if (
        value === null ||
        /^(initial|unset|revert|revert-layer)$/.test(value)
      ) {
        if (!INHERITED.has(k)) style.delete(k);
      } else if (value === "inherit" || value === "currentcolor") {
        const from = value === "inherit" ? above.get(k) : style.get("color");
        if (from !== undefined) style.set(k, from);
      } else if (k === "font-size")
        style.set(k, sizeOf(value, above.get(k), rootSize(node)));
      else if (k === "background-color" && value.startsWith("bg(")) {
        const c = splitTop(value.slice(3, -1), " ").find((x) => colorOf(x));
        // the first colour of a gradient stands for it; a picture alone leaves the colour behind it
        const g = /gradient\(/.test(value)
          ? splitTop(value.replace(/^[^]*?gradient\(/, ""), ",")
              .map((x) => splitTop(x, " ")[0])
              .find((x) => colorOf(x))
          : "";
        if (c || g) style.set(k, c || g);
        else if (value === "bg(none)") style.set(k, "transparent");
      } else style.set(k, value);
    }
    done.set(node, style);
    return style;
  };
  return styleOf;
}
/** var() filled in; null when a variable has no value and no fallback. */
function resolve(value, vars, depth = 0) {
  if (!value.includes("var(")) return value;
  if (depth > 8) return null;
  let out = "";
  let rest = value;
  for (;;) {
    const at = rest.indexOf("var(");
    if (at < 0) return out + rest;
    let i = at + 3;
    let open = 0;
    for (; i < rest.length; i++) {
      if (rest[i] === "(") open++;
      else if (rest[i] === ")" && --open === 0) break;
    }
    const inside = rest.slice(at + 4, i);
    const comma = inside.indexOf(",");
    const name = (comma < 0 ? inside : inside.slice(0, comma)).trim();
    const has = vars.has(name)
      ? resolve(vars.get(name), vars, depth + 1)
      : null;
    const got =
      has ??
      (comma < 0
        ? null
        : resolve(inside.slice(comma + 1).trim(), vars, depth + 1));
    if (got === null) return null;
    out += rest.slice(0, at) + got;
    rest = rest.slice(i + 1);
    // Tailwind and others nest one in another many times; this much text is not a value any more
    if (out.length > 2000) return null;
  }
}
/** calc() with its lengths turned into numbers by `measure`; NaN when it holds more than sums and products. */
function calculate(text, measure) {
  const tokens =
    text
      .match(/[()*/]|[+-](?=\s)|[+-]?[\d.]+[a-z%]*/gi)
      ?.map((x) => x.trim()) || [];
  let at = 0;
  const atom = () => {
    const x = tokens[at++];
    if (x === "(") {
      const n = sum();
      at++;
      return n;
    }
    if (x === undefined) return NaN;
    return /[a-z%]$/i.test(x) ? measure(x) : parseFloat(x);
  };
  const product = () => {
    let n = atom();
    while (tokens[at] === "*" || tokens[at] === "/")
      n = tokens[at++] === "*" ? n * atom() : n / atom();
    return n;
  };
  const sum = () => {
    let n = product();
    while (tokens[at] === "+" || tokens[at] === "-")
      n = tokens[at++] === "+" ? n + product() : n - product();
    return n;
  };
  return sum();
}
/** How many tracks a `grid-column` spans, sums and min() worked out; 0 when it does not say. */
export function spanOf(place) {
  const count = (text) => {
    const list = /^(min|max)\(([^]*)\)$/.exec(text.trim());
    return list
      ? Math[list[1]](...splitTop(list[2], ",").map(count))
      : calculate(text.replace(/\bcalc\(/g, "("), () => NaN);
  };
  const n = count(
    (/\bspan\s+([^/]+)/.exec(String(place || "")) || [])[1] || "",
  );
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 0;
}
const sizeOf = (value, above, root) => {
  const base = parseFloat(above) || EM;
  if (/^(clamp|min|max)\(/.test(value))
    return sizeOf(
      splitTop(value.slice(value.indexOf("(") + 1, -1), ",").pop() || "",
      above,
      root,
    );
  if (value.startsWith("calc(")) {
    const n = calculate(value.slice(5, -1), (x) =>
      parseFloat(sizeOf(x, above, root)),
    );
    return `${Number.isFinite(n) ? n : base}px`;
  }
  const n = parseFloat(value);
  if (Number.isNaN(n)) return `${base}px`;
  if (/rem$/.test(value)) return `${n * root}px`;
  if (/em$/.test(value)) return `${n * base}px`;
  if (/%$/.test(value)) return `${(n / 100) * base}px`;
  if (/pt$/.test(value)) return `${(n * 4) / 3}px`;
  return /vw$/.test(value) ? `${(n / 100) * WIDTH}px` : `${n}px`;
};
