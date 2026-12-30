// A page's body, written again with HAX's own elements: `hax blueprint convert <url> --items <file.json>`.
//
// What a part is (parts.js) decides what it becomes; the table is KINDS below. Everything else is plain HTML, which
// HAX pages are made of too, so it is kept, less the wrappers and attributes that only carried the old design.
//
// Three rules hold throughout. No words are lost without being counted: `kept` compares the words of the body with
// the words that came out. Nothing is made up: a picture without alt text gets an empty one and is listed. And a
// part this does not know how to build keeps its content as plain HTML and is listed with what it was.
import { find, parseHtml, selectAll, selectOne, textOf } from "./html.js";
import { partOf, schemeFor } from "./parts.js";
import { pictureOf, samePicture } from "./review.js";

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
function tidyBreaks(html) {
  const pieces = html.split("<br>").map((x) => x.trim());
  while (pieces.length && !pieces[0]) pieces.shift();
  while (pieces.length && !pieces.at(-1)) pieces.pop();
  return pieces.filter((x, i) => x || pieces[i - 1]).join("<br>");
}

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
  // x/ is where HAX keeps its own pages
  return /^x(\/|$)/.test(slug) ? `page-${slug}` : slug || "home";
}

const headingIn = (n) =>
  find(n, (x) => /^(h[1-6]|summary|legend)$/.test(x.tag))[0];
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
    const panel = target && byId.get(target);
    if (!panel || taken.has(panel) || !textOf(n)) continue;
    // a button that hides the thing it stands in is not a heading for it
    let up = n.parent;
    while (up && up !== panel) up = up.parent;
    if (up === panel) continue;
    taken.add(panel);
    pairs.push({ label: n, panel });
  }
  return pairs;
}

/**
 * Convert one body. `context` is { scheme, answers, url, linkTo(href), altFor(src), title }. Returns { html, notes,
 * omitted }: the markup, what a person should look at, and the elements whose words were left out on purpose.
 */
export function convertBody(body, without, context) {
  const notes = [];
  const note = (what, detail) => notes.push({ what, ...detail });
  const gone = new Set();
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

  const picture = (img, more = {}) => {
    const src = pictureOf(img, url);
    if (!src) return "";
    let alt = img.attrs.has("alt") ? attr(img, "alt") : null;
    // a drawing the page itself says means nothing is an icon of the old design
    if (alt === "" && /\.svg([?#]|$)/i.test(src)) return "";
    if (!alt) {
      const known = context.altFor(src);
      if (known) alt = known;
      else if (alt === null) note("alt", { src });
    }
    return tag("media-image", { source: src, alt: alt || "", ...more });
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
      const inner = inline(c.children, linked || c.tag === "a");
      if (!inner.trim()) {
        out += inner ? " " : "";
        continue;
      }
      if (c.tag === "a") {
        const href = linked ? "" : link(c);
        out += href ? tag("a", { href }, inner) : inner;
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
  const blocks = (nodes, linked = "") => {
    const out = [];
    let run = [];
    const flush = () => {
      // links side by side with nothing between them were buttons in a row
      const real = run.filter((c) => typeof c !== "string" || c.trim());
      if (
        real.length > 1 &&
        real.every((c) => c.tag === "a" && link(c) && said(c))
      ) {
        run = [];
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
        out.push(`<p>${linked ? tag("a", { href: linked }, html) : html}</p>`);
    };
    for (const c of nodes) {
      if (typeof c !== "string" && (!live(c) || (GONE.has(c.tag) && !read(c))))
        continue;
      if (flows(c)) run.push(c);
      else {
        flush();
        out.push(...block(c, linked));
      }
    }
    flush();
    return out.filter(Boolean);
  };
  // the inside of a list item or a cell: one paragraph alone needs no <p>
  const within = (n) => {
    const html = blocks(n.children);
    return html.length === 1 && /^<p>[^]*<\/p>$/.test(html[0])
      ? html[0].slice(3, -4)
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
  const whole = words(said(body)).length;
  // menus are HAX's own to print; writing that was marked up as one is not a menu, nor is all a page has
  const menu = (n, kind) => {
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
        heads.length !== 1 ||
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
      const skip = [heads[0], ...(button ? [button] : []), ...imgs];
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
            label: button ? said(button) : undefined,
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
    for (const { label, panel, less: head } of [...pairs].reverse()) {
      const heading = said(label);
      const build = () => blocks(panel.children).join("");
      const html = head ? less(panel, head, build) : build();
      // with nothing to open, its label is only words on the page
      if (!html || !heading) continue;
      replaced.set(panel, collapse(heading, html));
      made.push(panel);
      if (!head) gone.add(label);
    }
    const out = blocks(n.children);
    for (const panel of made) replaced.delete(panel);
    for (const { label } of pairs) gone.delete(label);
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

  const block = (n, linked) => {
    if (replaced.has(n)) return [replaced.get(n)];
    if (
      /breadcrumb/i.test(
        `${attr(n, "class")} ${attr(n, "aria-label")} ${attr(n, "id")}`,
      ) &&
      words(said(n)).length < whole / 2
    )
      return omit(n, "left out", { kind: "breadcrumb" });
    const part = partHere(n);
    if (part) {
      const make = Object.hasOwn(KINDS, part.kind) ? KINDS[part.kind] : null;
      const made = make ? make(n) : null;
      if (made) return made;
      if (!part.kind)
        note("unknown part", { name: part.name, words: said(n).slice(0, 80) });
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
                { id },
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
      case "video":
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
        const head = rows.filter((r) => r.parent.tag === "thead");
        const rest = rows.filter((r) => r.parent.tag !== "thead");
        return [
          tag(
            "table",
            {},
            (caption ? tag("caption", {}, inline(caption.children)) : "") +
              (head.length ? tag("thead", {}, head.map(row).join("")) : "") +
              tag("tbody", {}, rest.map(row).join("")),
          ),
        ];
      }
      case "a":
        return blocks(n.children, linked || link(n));
    }
    return blocks(n.children, linked);
  };
  let titled = false;

  // things that open wherever they are, whether or not anything names the part they are in
  const html = folded(
    { children: [body] },
    disclosures(body, live).filter(
      ({ label }) => !/^(a|label)$/.test(label.tag),
    ),
  ).join("\n");
  return { html, notes, omitted };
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

/**
 * Convert a scanned site. `pages` is [{ page, blueprint, title }] with an answer, `home` the address of its first page,
 * `menu` the menu's selector or null. Returns { items, pages, notes, redirects }: JSON Outline Schema items `hax site site:items-import` takes.
 */
export function convertSite(
  pages,
  { platform, answers, menu, home, sameSite },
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
  const position = new Map();
  const first = pages[0];
  const nav = menu && first && selectOne(first.page.root, menu);
  if (nav)
    for (const a of find(nav, (n) => n.tag === "a")) {
      const to = sameSite(attr(a, "href"), first.page.url);
      if (to && !position.has(to)) position.set(to, position.size);
    }
  const order = pages
    .map((p, i) => ({
      ...p,
      at: i === 0 ? -1 : position.get(p.page.url) ?? 1e6 + i,
    }))
    .sort((a, b) => a.at - b.at);
  const ids = new Map(
    order.map((p, i) => [slugs.get(p.page.url), `item-${i + 1}`]),
  );
  const report = [];
  const notes = [];
  const siblings = new Map();
  const items = [];
  for (const { page, blueprint, title } of order) {
    const slug = slugs.get(page.url);
    const body = selectOne(page.root, blueprint.body);
    const without = new Set(
      (blueprint.drop || [])
        .flatMap((s) => selectAll(page.root, s))
        .filter((n) => n.tag !== "nav" || !isWriting(n)),
    );
    const made = body
      ? convertBody(body, without, {
          scheme,
          answers,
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
        })
      : { html: "", notes: [], omitted: new Set() };
    const kept =
      body && !made.omitted.has(body)
        ? shareKept(
            said(body, new Set([...without, ...made.omitted])),
            `${title} ${wordsIn(made.html)}`,
          )
        : made.html || made.omitted.size
          ? 1
          : 0;
    let parent = null;
    for (let p = slug; p.includes("/") && !parent; ) {
      p = p.slice(0, p.lastIndexOf("/"));
      parent = ids.get(p) || null;
    }
    const n = siblings.get(parent) || 0;
    siblings.set(parent, n + 1);
    items.push({
      id: ids.get(slug),
      title: title || slug,
      slug,
      parent,
      order: n,
      indent: 0,
      content: made.html,
      metadata: { published: true },
    });
    report.push({
      url: page.url,
      slug,
      kept: Math.round(kept * 100) / 100,
    });
    for (const x of made.notes) notes.push({ page: page.url, ...x });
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
    pages: report,
    notes,
    redirects: report
      .map((p) => ({ from: new URL(p.url).pathname, to: p.slug }))
      .filter((r) => r.from !== `/${r.to}` && r.from !== "/"),
  };
}
