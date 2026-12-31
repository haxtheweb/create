// What a page's own script was going to fill in or show, on a page read without running it.
//
// AngularJS and Vue pages can arrive as templates: {{ course.price }} where a price will be, one row to repeat for each
// of a list, and every message the page might show ("In your cart", "Sold out") one after the other. None of that is
// what a visitor reads. The rest of such a page is plain writing, also where a script decides whether to show it, and
// that stays.
import { find, textOf } from "./html.js";

const REPEAT = /^(?:(?:data-|x-)?ng-repeat|v-for)$/;
const SHOWN_IF =
  /^(?:(?:data-|x-)?ng-(?:if|show|hide)|v-(?:if|else-if|else|show))$/;
// these keep what is written in them as it is
const AS_WRITTEN = /^(?:(?:data-|x-)?ng-non-bindable|v-pre)$/;
const EXPRESSION = /\{\{([^{}]*)\}\}/g;
// a message a page shows or not is short; more than this is writing that happens to depend on something
const MESSAGE_WORDS = 40;
const SPOKEN = ["href", "src", "alt", "title", "aria-label", "value"];

const count = (text) => (text.match(/[\p{L}\p{N}]+/gu) || []).length;
const has = (n, test) => [...n.attrs.keys()].some((name) => test.test(name));
const open = (text) => text.includes("{{") && text.search(EXPRESSION) >= 0;

/** The words an expression names itself, `name || 'Front desk'`, whatever is done to them after; null without any. */
export function fallbackOf(expression) {
  let e = expression.trim().replace(/^::/, "").trim();
  for (;;) {
    // "| currency" is done to a value; "||" is a choice between two
    const parts = e.split("||");
    const last = parts.pop();
    const bar = last.lastIndexOf("|");
    const quote = Math.max(last.lastIndexOf("'"), last.lastIndexOf('"'));
    if (bar > quote) {
      e = [...parts, last.slice(0, bar)].join("||").trim();
      continue;
    }
    if (e.startsWith("(") && e.endsWith(")")) {
      e = e.slice(1, -1).trim();
      continue;
    }
    const words = last.trim();
    const mark = words[0];
    if (
      words.length < 2 ||
      (mark !== "'" && mark !== '"') ||
      words.indexOf(mark, 1) !== words.length - 1 ||
      parts.some((p) => !/^[\w$.[\]\s]+$/.test(p))
    )
      return null;
    return words.slice(1, -1);
  }
}

const fill = (text) =>
  text.replace(EXPRESSION, (all, e) => fallbackOf(e) ?? all);

/**
 * Take the unfilled parts of a page out of its body: the words in `body` are changed, and the elements to leave out are
 * given to `drop`. Returns what was left out, for a person to look at: [] on any page that is not such a template.
 */
export function settle(body, without, drop) {
  let top = body;
  while (top.parent) top = top.parent;
  const framework = (n) =>
    has(n, REPEAT) ||
    has(n, SHOWN_IF) ||
    has(n, /^(?:(?:data-|x-)?ng-(?:app|controller)|v-cloak)$/);
  if (!open(textOf(body)) || !find(top, framework).length) return [];

  const gone = new Set(without);
  const words = [];
  const live = (n) => {
    for (let x = n; x && x !== body; x = x.parent)
      if (
        gone.has(x) ||
        has(x, AS_WRITTEN) ||
        x.tag === "code" ||
        x.tag === "pre"
      )
        return false;
    return !gone.has(body);
  };
  const leave = (n) => {
    const said = textOf(n, gone);
    if (said) words.push(said);
    gone.add(n);
    drop(n);
  };

  for (const n of find(body, () => true)) {
    for (const name of SPOKEN) {
      const v = n.attrs.get(name);
      if (!v || !v.includes("{{") || !live(n)) continue;
      const filled = fill(v).trim();
      if (open(filled)) n.attrs.delete(name);
      else n.attrs.set(name, filled);
    }
    n.children.forEach((c, i) => {
      if (typeof c === "string" && c.includes("{{") && live(n))
        n.children[i] = fill(c);
    });
  }
  // one row of a list there is no list for yet. Rows a server or a browser has filled in are only rows
  for (const n of find(body, (x) => has(x, REPEAT)))
    if (n !== body && live(n) && open(textOf(n, gone))) leave(n);
  // "Apply online", or an address to write to, is there to be followed and not a message; two links are what a
  // dialog asks
  const leads = (n) => {
    const links = find(n, (x) => x.tag === "a").filter((a) =>
      /^(?!#|javascript:)./i.test((a.attrs.get("href") || "").trim()),
    );
    return (
      links.length === 1 &&
      count(textOf(links[0], gone)) * 2 >= Math.max(1, count(textOf(n, gone)))
    );
  };
  // the innermost first: a box with several messages in it is not one long one
  const maybe = find(body, (x) => has(x, SHOWN_IF)).reverse();
  for (const n of maybe) {
    if (n === body || !live(n)) continue;
    const when = [...n.attrs].find(([name]) => SHOWN_IF.test(name))[1];
    if (when.trim() === "true") continue;
    if (count(textOf(n, gone)) <= MESSAGE_WORDS && !leads(n)) leave(n);
  }
  // a value on its own takes what was there only to hold it along
  for (const n of find(body, () => true)) {
    if (!live(n)) continue;
    let cut = false;
    n.children = n.children.map((c) => {
      if (typeof c !== "string" || !open(c)) return c;
      words.push(c.replace(/\s+/g, " ").trim());
      cut = true;
      return " ";
    });
    for (let x = n; cut && x !== body; x = x.parent) {
      if (
        textOf(x, gone) ||
        find(x, (y) => /^(img|video|audio|iframe)$/.test(y.tag)).length
      )
        break;
      gone.add(x);
      drop(x);
    }
  }
  return words;
}
