// What a theme of another platform says about itself, read from its files: the places it has for things, its menus, the
// settings its owner can change, the kinds of page it draws, and its colours and typefaces.
//
// A theme's pages are too much its own to read, but what it declares is short, and each platform has it in one or two
// files: register_sidebar and theme.json (WordPress), <name>.info.yml (Drupal), templateDetails.xml (Joomla),
// blueprints.yaml (Grav). Where a place is on the page comes from the file, or the element, it is drawn in.
//
// Nothing here says what any of it means for HAX: see theme.js and themes.json.
//
// Security (scanned-plugins-untrusted): as in scan.js. Every file is read as text or as data and nothing of it is run.
import * as fs from "node:fs";
import * as path from "node:path";
import yaml from "js-yaml";
import { cascade, readStylesheet } from "../blueprint/css.js";
import { readDesign } from "../blueprint/design.js";
import { FACE } from "../blueprint/theme.js";
import { parseHtml } from "../blueprint/html.js";
import { argumentsAt, callsIn, tokensOf } from "./php.js";
import { filesOf, read } from "./scan.js";
import { tagsIn } from "./xml.js";

const MOST_PARENTS = 4;
const MOST_SHEETS = 40;
const MOST_CSS = 1500000;
const WORD = /^[\w.-]+$/;
const isObject = (v) =>
  v !== null && typeof v === "object" && !Array.isArray(v);
const data = (text, parse) => {
  try {
    const value = parse(text || "");
    return isObject(value) ? value : {};
  } catch {
    return {};
  }
};
const at = (dir, ...rest) => {
  const file = path.join(dir, ...rest);
  try {
    // a link could be to anything
    return fs.lstatSync(file).isFile() ? read(file) || "" : "";
  } catch {
    return "";
  }
};
const namesIn = (dir, ...rest) => {
  try {
    return fs
      .readdirSync(path.join(dir, ...rest), { withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => e.name)
      .sort((a, b) => (a < b ? -1 : 1));
  } catch {
    return [];
  }
};
const jsonAt = (dir, ...rest) => data(at(dir, ...rest), JSON.parse);
const yamlAt = (dir, ...rest) => data(at(dir, ...rest), yaml.load);
const inWords = (id) => {
  const s = String(id)
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[-_.]+/g, " ")
    .trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
};
/** Words without the markup around them, on one line and no longer than a name is. */
const short = (v) => {
  const words = String(v ?? "")
    .split("<")
    .map((part, i) => (i ? part.slice(part.indexOf(">") + 1) : part))
    .join("");
  return [...words.replace(/\s+/g, " ").trim()].slice(0, 200).join("");
};

// ---- PHP values ----

const is = (token, v) => Boolean(token) && token.t === "p" && token.v === v;
/**
 * What a few tokens say when they are plain: words, a number, true and false, a list of these, and the words given to a
 * function that translates them. Undefined for anything worked out when it runs.
 */
function valueOf(tokens, depth = 0) {
  if (!tokens || !tokens.length || depth > 8) return undefined;
  const [a, b] = tokens;
  const last = tokens[tokens.length - 1];
  if (tokens.length === 1) {
    if (a.t === "s") return a.open < 0 ? a.v : undefined;
    if (a.t === "n") return Number.isNaN(Number(a.v)) ? undefined : Number(a.v);
    if (a.t === "w")
      return { true: true, false: false, null: null }[a.v.toLowerCase()];
    return undefined;
  }
  const list = is(a, "[")
    ? 0
    : a.t === "w" && a.v.toLowerCase() === "array" && is(b, "(")
      ? 1
      : -1;
  if (list >= 0 && (is(last, "]") || is(last, ")"))) {
    const out = {};
    let n = 0;
    for (const item of argumentsAt(tokens, list, 400)) {
      let arrow = -1;
      let inside = 0;
      for (let i = 0; i < item.length && arrow < 0; i++) {
        if (item[i].t !== "p") continue;
        if (/^[([{]$/.test(item[i].v)) inside++;
        else if (/^[)\]}]$/.test(item[i].v)) inside--;
        else if (!inside && item[i].v === "=>") arrow = i;
      }
      const key = arrow < 0 ? n++ : valueOf(item.slice(0, arrow), depth + 1);
      const value = valueOf(item.slice(arrow + 1), depth + 1);
      if (
        (typeof key === "string" && key !== "__proto__") ||
        typeof key === "number"
      )
        out[key] = value;
    }
    return out;
  }
  // __( "Sidebar", "domain" ), esc_html_x( … ), $this->t( … ), t( … )
  const open = tokens.findIndex((t) => is(t, "("));
  if (
    open > 0 &&
    tokens[open - 1].t === "w" &&
    /^(?:__|_e|_x|_ex|_n|t|esc_(?:html|attr)(?:__|_e|_x))$/.test(
      tokens[open - 1].v,
    ) &&
    is(last, ")")
  )
    return valueOf(argumentsAt(tokens, open)[0], depth + 1);
  return undefined;
}

// ---- where a place is on the page ----

const LANDMARK = /^(?:header|footer|aside)$/;
/**
 * Where the marks of a template are: inside a header, a footer or an aside, or before or after the page's content.
 * `mark` finds them, its first group being the name; the one `content` fits is the page itself.
 */
function placesIn(text, mark, content) {
  const found = new Map();
  const steps = [];
  for (const m of text.matchAll(/<(\/?)([a-z][a-z0-9]*)\b/gi))
    if (LANDMARK.test(m[2].toLowerCase()))
      steps.push({ i: m.index, tag: m[2].toLowerCase(), closes: m[1] === "/" });
  for (const m of text.matchAll(mark)) steps.push({ i: m.index, name: m[1] });
  steps.sort((x, y) => x.i - y.i);
  const open = [];
  let past = false;
  const hasContent = steps.some((s) => s.name && content.test(s.name));
  for (const s of steps) {
    if (s.tag && s.closes) {
      const i = open.lastIndexOf(s.tag);
      if (i >= 0) open.length = i;
    } else if (s.tag) open.push(s.tag);
    else if (content.test(s.name)) past = true;
    else if (!found.has(s.name))
      found.set(
        s.name,
        open[open.length - 1] || (!hasContent ? "" : past ? "after" : "before"),
      );
  }
  return found;
}
/** A template without its comments, which name every region there can be. */
function withoutNotes(text) {
  for (const [from, to] of [
    ["{#", "#}"],
    ["/*", "*/"],
    ["<!--", "-->"],
  ])
    text = text
      .split(from)
      .map((part, i) => {
        const end = i ? part.indexOf(to) : -1;
        return end < 0 ? part : part.slice(end + to.length);
      })
      .join("");
  return text;
}
/** Where a WordPress file draws things, from what the file is called. */
const placeOfFile = (file) =>
  /(?:^|[/_-])footer/i.test(file)
    ? "footer"
    : /(?:^|[/_-])(?:header|top-?bar|masthead|branding)/i.test(file)
      ? "header"
      : /(?:^|[/_-])sidebar/i.test(file)
        ? "aside"
        : /(?:^|[/_-])(?:front-?page|home(?:page)?)\b/i.test(file)
          ? "before"
          : "";

// ---- what a theme looks like ----

// a page with the parts themes style, by the names they usually give them
const PAGE = parseHtml(`<html><body class="home page wp-site-blocks">
<header id="masthead" class="site-header header"><p class="site-title"><a href="/">Name of the site</a></p>
<nav class="main-navigation navbar menu"><ul class="menu nav"><li><a href="/a">About us</a></li><li><a href="/b">News</a></li></ul></nav></header>
<main id="content" class="site-main content"><h1 class="entry-title page-title">A heading of the page</h1>
<div class="entry-content field--name-body"><h2>Another heading, lower</h2><p>Words of the page, enough of them to be what most of it is made of, and then <a href="/c">a link in them</a> and some more words after that.</p>
<p><a class="button btn btn-primary wp-block-button__link wp-element-button" href="/d">A button</a></p></div></main>
<footer id="colophon" class="site-footer footer"><p>Words at the foot of the page</p></footer></body></html>`);
const NOT_THE_PAGE =
  /(?:^|[./_-])(?:admin|editor|ckeditor\d?|tinymce|login|print|rtl|ie\d*|install|customizer?|woocommerce|bbpress|buddypress|amp|maintenance|offline|blocks?-editor|style-editor|theme-check|docs?|demo|examples?|icons?|font-?awesome|dark|high-contrast|pygments|prism|highlight)(?:[._-]|$)/i;
/** A theme's colours and typefaces from its stylesheets, as blueprint reads them from a site's pages. */
function looksFrom(dirs) {
  const sheets = [];
  let size = 0;
  for (const dir of dirs) {
    const files = filesOf(dir, /\.css$/);
    const names = new Set(files);
    for (const file of files) {
      const rel = path.relative(dir, file);
      if (
        NOT_THE_PAGE.test(rel) ||
        // the same again with the spaces taken out
        (/\.min\.css$/.test(file) &&
          names.has(file.replace(/\.min\.css$/, ".css")))
      )
        continue;
      const css = read(file);
      if (!css || size + css.length > MOST_CSS || sheets.length >= MOST_SHEETS)
        continue;
      size += css.length;
      sheets.push(readStylesheet(css, "https://theme.example/"));
    }
  }
  if (!sheets.length) return {};
  const page = { root: PAGE, url: "https://theme.example/" };
  const d = readDesign(
    [{ page, blueprint: { body: "#content" }, styleOf: cascade(sheets) }],
    { menu: ".main-navigation", sameSite: () => true },
  );
  const fonts = { ...d.fonts };
  // the first named face of a list that starts with "whatever the system has"
  for (const k of ["body", "heading"])
    if (
      !FACE.test(fonts[k] || "") ||
      /^(?:Segoe UI|NonBreakingSpaceOverride|BlinkMacSystemFont)$/i.test(
        fonts[k],
      )
    )
      delete fonts[k];
  return {
    colors: d.colors,
    fonts,
    ...(d.uppercaseHeadings ? { uppercaseHeadings: true } : {}),
  };
}

const HEX = /^#(?:[0-9a-f]{3}){1,2}$/i;
const sixOf = (v) => {
  const c = String(v || "").trim();
  if (!HEX.test(c)) return "";
  return (
    c.length === 4 ? `#${[...c.slice(1)].map((x) => x + x).join("")}` : c
  ).toLowerCase();
};
const GENERIC =
  /^(?:serif|sans-serif|monospace|cursive|fantasy|system-ui|ui-[\w-]+|-apple-system|blinkmacsystemfont|inherit|initial)$/i;
/** theme.json's colours and typefaces: each is a name for one in the theme's lists. */
function looksOf(json) {
  const settings = isObject(json.settings) ? json.settings : {};
  const styles = isObject(json.styles) ? json.styles : {};
  const listed = (list, key) => {
    const all = Array.isArray(list)
      ? list
      : isObject(list)
        ? Object.values(list).filter(Array.isArray).flat()
        : [];
    return new Map(
      all.filter(isObject).map((x) => [String(x.slug), String(x[key] ?? "")]),
    );
  };
  const palette = listed((settings.color || {}).palette, "color");
  const faces = listed((settings.typography || {}).fontFamilies, "fontFamily");
  const custom = (name) => {
    let v = settings.custom;
    for (const part of name.split("--")) {
      if (!isObject(v)) return "";
      const key = Object.keys(v).find(
        (k) =>
          k === part ||
          k.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase() === part,
      );
      v = key === undefined ? undefined : v[key];
    }
    return typeof v === "string" ? v : "";
  };
  const said = (value, depth = 0) => {
    const v = String(value ?? "").trim();
    const m =
      /^var\(\s*--wp--(?:preset--(color|font-family)|custom)--([\w-]+)/.exec(
        v,
      ) || /^var:(?:preset\|(color|font-family)|custom)\|([\w|-]+)/.exec(v);
    if (!m || depth > 4) return v;
    const name = m[2].replace(/\|/g, "--");
    const next =
      m[1] === "color"
        ? palette.get(name)
        : m[1]
          ? faces.get(name)
          : custom(name);
    return next ? said(next, depth + 1) : "";
  };
  const of = (...names) => {
    let v = styles;
    for (const n of names) v = isObject(v) ? v[n] : undefined;
    return said(v);
  };
  const colors = {};
  const set = (name, value) => {
    const c = sixOf(value);
    if (c) colors[name] = c;
  };
  set("background", of("color", "background"));
  set("text", of("color", "text"));
  set(
    "heading",
    of("elements", "heading", "color", "text") ||
      of("elements", "h1", "color", "text") ||
      of("elements", "h2", "color", "text"),
  );
  set("link", of("elements", "link", "color", "text"));
  set(
    "button",
    of("elements", "button", "color", "background") ||
      of("blocks", "core/button", "color", "background"),
  );
  set(
    "onButton",
    of("elements", "button", "color", "text") ||
      of("blocks", "core/button", "color", "text"),
  );
  const brand = [...palette].find(([slug]) =>
    /^(?:primary|brand|accent|accent-1)$/.test(slug),
  );
  if (brand) set("brand", said(brand[1]));
  const fonts = {};
  const face = (name, value) => {
    const list = String(value)
      .split(",")
      .map((x) => x.trim().replace(/^["']|["']$/g, ""));
    const own = list.find((x) => x && !GENERIC.test(x));
    if (own && FACE.test(own)) {
      fonts[name] = own;
      if (list.includes("serif")) fonts[`${name}Serif`] = true;
    }
  };
  face("body", of("typography", "fontFamily"));
  face(
    "heading",
    of("elements", "heading", "typography", "fontFamily") ||
      of("elements", "h1", "typography", "fontFamily"),
  );
  return {
    colors,
    fonts,
    ...(of("elements", "heading", "typography", "textTransform") === "uppercase"
      ? { uppercaseHeadings: true }
      : {}),
  };
}

/** Design systems a theme is built on, from what it names as its packages and what its stylesheets are called. */
function builtOn(dir, extra = "") {
  const pkg = jsonAt(dir, "package.json");
  const names = [
    ...Object.keys(isObject(pkg.dependencies) ? pkg.dependencies : {}),
    ...Object.keys(isObject(pkg.devDependencies) ? pkg.devDependencies : {}),
    ...Object.keys(data(at(dir, "composer.json"), JSON.parse).require || {}),
    ...filesOf(dir, /\.(?:s?css|js)$/).map((f) => path.basename(f)),
    extra,
  ].join(" ");
  return [
    ["uswds", /(?:^|[\s/@_-])uswds\b/i],
    ["bootstrap", /(?:^|[\s/@_-])_?bootstrap(?:[\s._-]|$)/i],
    ["tailwind", /\btailwind(?:css)?\b/i],
    ["material", /@material\/|\bmaterialize\b|\bmaterial-components\b/i],
    ["carbon", /@carbon\/|\bcarbon-components\b/i],
    ["patternfly", /\bpatternfly\b/i],
    ["fluent", /@fluentui\//i],
    ["primer", /@primer\//i],
  ]
    .filter(([, test]) => test.test(names))
    .map(([name]) => name);
}

// ---- WordPress ----

const HEAD = {
  name: "Theme Name",
  version: "Version",
  license: "License",
  parent: "Template",
};
function wordpressIn(dir) {
  const top = at(dir, "style.css").slice(0, 8192);
  if (!/Theme Name\s*:/i.test(top)) return null;
  const out = { platform: "wordpress", slug: path.basename(path.resolve(dir)) };
  for (const [key, label] of Object.entries(HEAD)) {
    const line = top
      .split("\n")
      .find((l) => l.replace(/^[\s/*]+/, "").startsWith(`${label}:`));
    if (line)
      out[key] = short(line.slice(line.indexOf(":") + 1).replace("*/", ""));
  }
  return out.name ? out : null;
}
/** What a control's second argument, or the object given in its place, says: [id, options]. */
function controlOf(args) {
  const [first, second] = args;
  if (first && first[0] && first[0].t === "w" && first[0].v === "new") {
    const open = first.findIndex((t) => is(t, "("));
    const inside = open < 0 ? [] : argumentsAt(first, open);
    const kind = open < 1 ? "" : String(first[open - 1].v);
    const o = valueOf(inside[2]);
    return [
      valueOf(inside[1]),
      {
        ...(/colou?r/i.test(kind) ? { type: "color" } : {}),
        ...(/image|media|logo|upload/i.test(kind) ? { type: "image" } : {}),
        ...(isObject(o) ? o : {}),
      },
    ];
  }
  const o = valueOf(second);
  return [valueOf(first), isObject(o) ? o : {}];
}
function readWordpress(dirs, me) {
  const regions = new Map();
  const menus = new Map();
  const settings = new Map();
  const layouts = new Map();
  const places = new Map();
  const unknown = { regions: 0, settings: 0 };
  let json = {};
  let side = false;
  // the parent first, so that a child's own answer is the one that stays
  for (const dir of [...dirs].reverse()) {
    for (const file of filesOf(dir, /\.php$/)) {
      const text = read(file);
      if (!text) continue;
      const rel = path.relative(dir, file).split(path.sep).join("/");
      const named = /Template Name ?:([^\n\r*]+)/.exec(text.slice(0, 2048));
      if (named) layouts.set(rel, short(named[1]));
      const tokens = tokensOf(text);
      for (const { name, args, at: where } of callsIn(tokens)) {
        if (name === "register_sidebar") {
          const o = valueOf(args[0]);
          const id = isObject(o) ? o.id : undefined;
          if (typeof id === "string")
            regions.set(id, { id, title: short(o.name) || inWords(id) });
          else if (isObject(o) && typeof o.name === "string") {
            // WordPress numbers the ones without an id
            const own = `sidebar-${regions.size + 1}`;
            regions.set(own, { id: own, title: short(o.name) });
          } else unknown.regions++;
        } else if (name === "register_nav_menus") {
          const o = valueOf(args[0]);
          for (const [id, title] of Object.entries(isObject(o) ? o : {}))
            menus.set(id, { id, title: short(title) || inWords(id) });
        } else if (name === "register_nav_menu") {
          const id = valueOf(args[0]);
          if (typeof id === "string")
            menus.set(id, {
              id,
              title: short(valueOf(args[1])) || inWords(id),
            });
        } else if (name === "dynamic_sidebar" || name === "is_active_sidebar") {
          const id = valueOf(args[0]);
          const place = placeOfFile(rel);
          if (typeof id === "string" && place && !places.has(id))
            places.set(id, place);
        } else if (name === "->add_setting" || name === "->add_control") {
          // page builders have an add_control too
          const on = tokens[where - 2];
          if (!on || !/custom|manager/i.test(on.v)) continue;
          const [own, o] = controlOf(args);
          const id = typeof o.settings === "string" ? o.settings : own;
          if (typeof id !== "string") {
            if (name === "->add_setting") unknown.settings++;
            continue;
          }
          const key = id.replace(/\]/g, "").split("[").pop();
          const was = settings.get(key) || { key };
          if (name === "->add_setting") {
            if (o.default !== undefined && !isObject(o.default))
              was.default = o.default;
          } else {
            if (typeof o.label === "string") was.label = short(o.label);
            if (typeof o.type === "string") was.type = o.type;
            if (isObject(o.choices)) was.options = o.choices;
          }
          settings.set(key, was);
        }
      }
    }
    const own = jsonAt(dir, "theme.json");
    if (own.version !== undefined || own.settings || own.styles) {
      json = merged(json, own);
      for (const p of Array.isArray(own.templateParts) ? own.templateParts : [])
        if (isObject(p) && typeof p.name === "string")
          regions.set(p.name, {
            id: p.name,
            title: short(p.title) || inWords(p.name),
            part: true,
            place:
              { header: "header", footer: "footer", sidebar: "aside" }[
                p.area
              ] || "",
          });
      for (const c of Array.isArray(own.customTemplates)
        ? own.customTemplates
        : [])
        if (isObject(c) && typeof c.name === "string")
          layouts.set(c.name, short(c.title) || inWords(c.name));
    }
    for (const folder of ["parts", "block-template-parts"])
      for (const n of namesIn(dir, folder)) {
        const id = n.replace(/\.html$/, "");
        if (n.endsWith(".html") && !regions.has(id))
          regions.set(id, {
            id,
            title: inWords(id),
            part: true,
            place: placeOfFile(id),
          });
      }
    for (const folder of ["templates", "block-templates"])
      side = side || sideHeader(at(dir, folder, "index.html"));
  }
  for (const [id, place] of places) {
    const r = regions.get(id);
    if (r && !r.place) r.place = place;
  }
  const block = Object.keys(json).length > 0 && hasTemplates(dirs);
  const looks = looksOf(json);
  const sheets =
    Object.keys(looks.colors).length >= 2 ? {} : looksFrom([...dirs].reverse());
  const styles = new Set(
    dirs.flatMap((d) => namesIn(d, "styles").filter((n) => /\.json$/.test(n))),
  );
  const { wideSize, contentSize } = (json.settings || {}).layout || {};
  const wide = [wideSize, contentSize].find((w) => /^\d+px$/.test(w));
  return {
    ...me,
    ...(wide ? { width: parseInt(wide, 10) } : {}),
    kind: block ? "block" : "classic",
    regions: [...regions.values()],
    menus: [...menus.values()],
    // one nobody can change is the theme's own business
    settings: [...settings.values()].filter((x) => x.type || x.label),
    layouts: [...layouts].map(([id, title]) => ({ id, title })),
    ...(styles.size ? { variations: styles.size } : {}),
    unknown,
    design: joined(looks, sheets, side ? { menu: "side" } : {}),
  };
}
const hasTemplates = (dirs) =>
  dirs.some((d) =>
    ["templates", "block-templates"].some((f) =>
      namesIn(d, f).some((n) => n.endsWith(".html")),
    ),
  );
/** A block theme with its header in a column beside the page. */
function sideHeader(text) {
  const open = [];
  for (const m of text.matchAll(/<!-- (\/?)wp:([\w/-]+)(\s[^<>]*)>/g)) {
    if (m[1]) {
      const i = open.lastIndexOf(m[2]);
      if (i >= 0) open.length = i;
    } else if (m[2] === "template-part") {
      if (/"(?:slug|area)":"[\w-]*header/.test(m[3]))
        return open.includes("column");
    } else if (!m[3].endsWith("/--")) open.push(m[2]);
  }
  return false;
}
/** One theme.json over another, as WordPress joins a child's with its parent's: lists are replaced whole. */
function merged(a, b, depth = 0) {
  if (!isObject(a) || !isObject(b) || depth > 12)
    return b === undefined ? a : b;
  const out = { ...a };
  for (const [k, v] of Object.entries(b))
    if (k !== "__proto__") out[k] = merged(out[k], v, depth + 1);
  return out;
}
/** What was read of a look, the first answer to each thing. */
function joined(...looks) {
  const out = { colors: {}, fonts: {} };
  for (const l of looks) {
    for (const k of ["colors", "fonts"])
      for (const [n, v] of Object.entries(l[k] || {}))
        if (v && !out[k][n]) out[k][n] = v;
    for (const k of ["menu", "uppercaseHeadings"])
      if (l[k] && !out[k]) out[k] = l[k];
  }
  return out;
}

// ---- Drupal ----

/** The .info.yml, or Drupal 7's .info, of a theme: [name, what it says, whether it is Drupal 7's]. */
function infoIn(dir) {
  const names = namesIn(dir);
  for (const n of names.filter((x) => x.endsWith(".info.yml"))) {
    const said = yamlAt(dir, n);
    if (said.type === "theme") return [n.slice(0, -9), said, false];
  }
  for (const n of names.filter((x) => x.endsWith(".info"))) {
    const said = { regions: {}, settings: {} };
    for (const line of at(dir, n).split("\n")) {
      const eq = line.indexOf("=");
      if (eq < 1 || line.trimStart().startsWith(";")) continue;
      const [name, inside] = line.slice(0, eq).trim().split("[");
      const value = line
        .slice(eq + 1)
        .trim()
        .replace(/^(["'])(.*)\1$/, "$2");
      const key = name.trim();
      if (key === "__proto__") continue;
      if (inside === undefined) said[key] = value;
      else if (isObject(said[key]))
        said[key][inside.split("]")[0].trim()] = value;
    }
    if (said.engine || Object.keys(said.regions).length || said["base theme"])
      return [n.slice(0, -5), said, true];
  }
  return null;
}
function drupalIn(dir) {
  const info = infoIn(dir);
  if (!info) return null;
  const [slug, said] = info;
  return {
    platform: "drupal",
    slug,
    name: short(said.name) || slug,
    ...(said.version ? { version: short(said.version) } : {}),
    ...(typeof said["base theme"] === "string" && said["base theme"]
      ? { parent: said["base theme"] }
      : {}),
  };
}
// what every theme has that names none itself
const DRUPALS_OWN = {
  sidebar_first: "Left sidebar",
  sidebar_second: "Right sidebar",
  content: "Content",
  header: "Header",
  primary_menu: "Primary menu",
  secondary_menu: "Secondary menu",
  footer: "Footer",
  highlighted: "Highlighted",
  help: "Help",
  breadcrumb: "Breadcrumb",
};
/** The settings of a form made in PHP: $form["group"]["name"] = ["#type" => …, "#title" => …]. */
function formSettings(text, settings) {
  const tokens = tokensOf(text);
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].t !== "v" || tokens[i].v !== "form") continue;
    let key = "";
    let j = i + 1;
    while (is(tokens[j], "[") && tokens[j + 1] && is(tokens[j + 2], "]")) {
      key = tokens[j + 1].t === "s" ? tokens[j + 1].v : "";
      j += 3;
    }
    if (!key || key.startsWith("#") || !is(tokens[j], "=")) continue;
    let end = j + 1;
    let depth = 0;
    while (end < tokens.length && (depth || !is(tokens[end], ";"))) {
      if (tokens[end].t === "p" && /^[([{]$/.test(tokens[end].v)) depth++;
      if (tokens[end].t === "p" && /^[)\]}]$/.test(tokens[end].v)) depth--;
      end++;
    }
    const o = valueOf(tokens.slice(j + 1, end));
    i = end;
    if (!isObject(o) || typeof o["#type"] !== "string") continue;
    if (typeof o["#title"] !== "string") continue;
    if (
      /^(?:details|fieldset|container|vertical_tabs|item|markup|submit|hidden|value|horizontal_tabs)$/.test(
        o["#type"],
      )
    )
      continue;
    settings.set(key, {
      ...(settings.get(key) || { key }),
      ...(typeof o["#title"] === "string" ? { label: short(o["#title"]) } : {}),
      type: o["#type"],
      ...(isObject(o["#options"]) ? { options: o["#options"] } : {}),
    });
  }
}
function readDrupal(dirs, me) {
  const regions = new Map();
  const settings = new Map();
  const layouts = new Map();
  const on = [];
  dirs.forEach((dir, depth) => {
    const [slug, info, old] = infoIn(dir);
    on.push(
      JSON.stringify([info["base theme"], info.libraries, info.dependencies]),
    );
    // a theme that names regions has those alone; one that names none has its parent's page, so its parent's regions
    if (!regions.size && isObject(info.regions)) {
      const named = old ? /\/page\.tpl\.php$/ : /\/page\.html\.twig$/;
      const page = dirs
        .slice(depth)
        .map((d) =>
          filesOf(d, named)
            .map((f) => read(f) || "")
            .join("\n"),
        )
        .find(Boolean);
      const places = placesIn(
        withoutNotes(page || ""),
        old ? /\$page\[['"](\w+)['"]\]/g : /\bpage\.(\w+)/g,
        /^content$/,
      );
      for (const [id, title] of Object.entries(info.regions))
        if (WORD.test(id))
          regions.set(id, {
            id,
            title: short(title) || inWords(id),
            place: places.get(id) || "",
          });
    }
    const kept = old
      ? info.settings
      : yamlAt(dir, "config", "install", `${slug}.settings.yml`);
    const schema = Object.assign(
      {},
      ...namesIn(dir, "config", "schema")
        .filter((n) => n.endsWith(".yml"))
        .map((n) => yamlAt(dir, "config", "schema", n)),
    );
    const typed = isObject(schema[`${slug}.settings`])
      ? schema[`${slug}.settings`].mapping || {}
      : {};
    const found = new Map();
    for (const [key, value] of [
      ...Object.entries(typed).map(([k]) => [k, undefined]),
      ...Object.entries(isObject(kept) ? kept : {}),
    ]) {
      if (
        /^(?:_core|langcode|third_party_settings|features|favicon|logo)$/.test(
          key,
        )
      )
        continue;
      if (isObject(value) || Array.isArray(value)) continue;
      const said = isObject(typed[key]) ? typed[key] : {};
      if (said.type === "mapping" || said.type === "sequence") continue;
      found.set(key, {
        key,
        ...(typeof said.label === "string" ? { label: short(said.label) } : {}),
        ...(typeof said.type === "string" ? { type: said.type } : {}),
        ...(value !== undefined ? { default: value } : {}),
      });
    }
    for (const n of ["theme-settings.php", `${slug}.theme`, "template.php"])
      formSettings(at(dir, n), found);
    for (const file of filesOf(dir, /\.php$/).filter(
      (f) => f.includes("/src/") && /Form|Setting/.test(path.basename(f)),
    ))
      formSettings(read(file) || "", found);
    // a child's own value, with the words of the parent that asks for it
    for (const [key, one] of found)
      settings.set(key, { ...one, ...(settings.get(key) || {}) });
    for (const file of filesOf(
      dir,
      /(?:^|\/)page--[\w-]+\.(?:html\.twig|tpl\.php)$/,
    )) {
      const id = path.basename(file).replace(/\.(?:html\.twig|tpl\.php)$/, "");
      layouts.set(id, inWords(id.replace(/^page--/, "")));
    }
  });
  if (!regions.size)
    for (const [id, title] of Object.entries(DRUPALS_OWN))
      regions.set(id, { id, title, place: "" });
  return {
    ...me,
    kind: "theme",
    regions: [...regions.values()],
    // Drupal's menus are blocks, so where they go is in its regions
    menus: [],
    settings: [...settings.values()],
    layouts: [...layouts].map(([id, title]) => ({ id, title })),
    unknown: { regions: 0, settings: 0 },
    design: joined(looksFrom([...dirs].reverse())),
    on: on.join(" "),
  };
}

// ---- Joomla ----

const attrOf = (tag, name) =>
  Object.hasOwn(tag.attrs, name) ? tag.attrs[name] : "";
function joomlaIn(dir) {
  const tags = tagsIn(at(dir, "templateDetails.xml"));
  const [root] = tags;
  if (!root || !["extension", "install"].includes(root.name)) return null;
  if (attrOf(root, "type") !== "template") return null;
  const said = (name) =>
    (tags.find((t) => t.name === name && t.path.length === 1) || {}).text || "";
  return {
    platform: "joomla",
    slug: path.basename(path.resolve(dir)),
    name: short(said("name")) || path.basename(path.resolve(dir)),
    ...(said("version") ? { version: short(said("version")) } : {}),
    ...(said("parent") ? { parent: short(said("parent")) } : {}),
  };
}
/** The words of a template's language files: KEY="words". */
function iniWords(dir) {
  const words = new Map();
  const slug = path.basename(path.resolve(dir));
  // Joomla keeps the ones of its own templates beside the rest of the site's
  const beside = path.join(dir, "..", "..", "language", "en-GB");
  const files = [
    ...filesOf(dir, /\/en-GB\/[^/]*\.ini$/),
    ...namesIn(beside)
      .filter((n) => n === `tpl_${slug}.ini`)
      .map((n) => path.join(beside, n)),
  ];
  for (const file of files)
    for (const line of (read(file) || "").split("\n")) {
      const m = /^([A-Z][A-Z0-9_]*)\s*=\s*"(.*)"$/.exec(line.trim());
      if (m) words.set(m[1], m[2].replace(/\\"/g, '"'));
    }
  return words;
}
function readJoomla(dirs, me) {
  const regions = new Map();
  const settings = new Map();
  const words = new Map(dirs.flatMap((d) => [...iniWords(d)]));
  // a label nobody translated is said by the setting's own name
  const wordsFor = (key) =>
    words.get(key) ?? (/^[A-Z][A-Z0-9_]+$/.test(key) ? "" : key);
  for (const dir of dirs) {
    const places = placesIn(
      // what is left is the name of each position, and the component: the page itself
      at(dir, "index.php").replaceAll('type="modules"', ""),
      /<jdoc:include\s[^<>"]*"([\w-]+)"/g,
      /^component$/,
    );
    const tags = tagsIn(at(dir, "templateDetails.xml"));
    for (const t of tags) {
      if (t.name === "position" && WORD.test(t.text.trim())) {
        const id = t.text.trim();
        if (!regions.has(id))
          regions.set(id, {
            id,
            title: inWords(id),
            place: places.get(id) || "",
          });
      }
      if (t.name === "field" && t.path.includes("config")) {
        const key = attrOf(t, "name");
        const type = attrOf(t, "type");
        if (
          !key ||
          settings.has(key) ||
          /^(?:note|spacer|hidden|group|asset|helix\w*)$/.test(type)
        )
          continue;
        settings.set(key, {
          key,
          ...(wordsFor(attrOf(t, "label"))
            ? { label: short(wordsFor(attrOf(t, "label"))) }
            : {}),
          ...(type ? { type } : {}),
          ...(attrOf(t, "default") !== ""
            ? { default: attrOf(t, "default") }
            : {}),
        });
      }
    }
  }
  // an installed Joomla keeps a template's stylesheets apart from it
  const styled = [...dirs]
    .reverse()
    .flatMap((d) => [
      d,
      ...[
        path.join(
          d,
          "..",
          "..",
          "media",
          "templates",
          "site",
          path.basename(path.resolve(d)),
        ),
      ].filter((m) => fs.existsSync(m)),
    ]);
  const joomlas = looksFrom(styled);
  return {
    ...me,
    kind: "template",
    regions: [...regions.values()],
    menus: [],
    settings: [...settings.values()],
    layouts: [],
    unknown: { regions: 0, settings: 0 },
    design: joined(joomlas),
  };
}

// ---- Grav ----

function gravThemeIn(dir) {
  const said = yamlAt(dir, "blueprints.yaml");
  const isTheme =
    said.type === "theme" ||
    (said.name &&
      !said.type &&
      fs.existsSync(path.join(dir, "templates", "partials", "base.html.twig")));
  if (!isTheme || typeof said.name !== "string") return null;
  return {
    platform: "grav",
    slug:
      typeof said.slug === "string" && WORD.test(said.slug)
        ? said.slug
        : path.basename(path.resolve(dir)).replace(/^grav-theme-/, ""),
    name: short(said.name),
    ...(said.version ? { version: short(said.version) } : {}),
  };
}
const TWIGS_OWN =
  /^(?:head|html|title|meta\w*|stylesheets?|styles?|css|javascripts?|scripts?|js|assets|body_classes|bottom|deferred|links?|extra\w*|content_surround|page_?title|lang\w*|item|taxonomy\w*)$/i;
function readGrav(dirs, me) {
  const [dir] = dirs;
  const said = yamlAt(dir, "blueprints.yaml");
  const kept = yamlAt(dir, `${me.slug}.yaml`);
  const flat = (o, before = "", out = new Map(), depth = 0) => {
    for (const [k, v] of Object.entries(isObject(o) ? o : {}))
      if (isObject(v) && depth < 4) flat(v, `${before}${k}.`, out, depth + 1);
      else out.set(`${before}${k}`, v);
    return out;
  };
  const words = flat({
    ...yamlAt(dir, "languages", "en.yaml"),
    ...(yamlAt(dir, "languages.yaml").en || {}),
  });
  const defaults = flat(kept);
  const settings = new Map();
  const each = (fields, before = "", depth = 0) => {
    for (const [name, f] of Object.entries(isObject(fields) ? fields : {})) {
      if (!isObject(f) || depth > 8) continue;
      const type = String(f.type || "");
      const key = name.startsWith(".")
        ? `${before}${name}`
        : name.replace(/^header\./, "");
      const holds =
        isObject(f.fields) &&
        /^(?:section|fieldset|tabs?|columns?|conditional|elements?|)$/.test(
          type,
        );
      if (holds) each(f.fields, before, depth + 1);
      if (
        !type ||
        /^(?:section|fieldset|tabs?|columns?|spacer|display|conditional|elements?|ignore|nonce)$/.test(
          type,
        )
      )
        continue;
      const label = String(f.label || "");
      settings.set(key, {
        key,
        ...(short(words.get(label) ?? (/^[A-Z_.]+$/.test(label) ? "" : label))
          ? { label: short(words.get(label) ?? label) }
          : {}),
        type,
        ...(defaults.has(key) || f.default !== undefined
          ? { default: defaults.get(key) ?? f.default }
          : {}),
        ...(isObject(f.options) ? { options: f.options } : {}),
      });
    }
  };
  each((isObject(said.form) ? said.form : {}).fields);
  const regions = new Map();
  const add = (id, place) => {
    if (!regions.has(id))
      regions.set(id, {
        id,
        title: inWords(id),
        place,
        // the whole of the header, not a place in it
        ...(id === "header" ? { part: true, place: "header" } : {}),
      });
  };
  const base = at(dir, "templates", "partials", "base.html.twig");
  const places = placesIn(base, /\{%-?\s*block\s+(\w+)/g, /^(?:content|body)$/);
  for (const [id, place] of places) if (!TWIGS_OWN.test(id)) add(id, place);
  const partials = namesIn(dir, "templates", "partials").map((n) =>
    n.replace(/\.html\.twig$/, ""),
  );
  for (const n of partials)
    if (/^(?:header|footer|sidebar\w*|hero|breadcrumbs?)$/.test(n))
      add(n, placeOfFile(n));
  const menus = partials
    .filter((n) => /nav|menu/.test(n))
    .map((id) => ({ id, title: inWords(id) }));
  const layouts = [
    ...namesIn(dir, "templates").map((n) => [n, ""]),
    ...namesIn(dir, "templates", "modular").map((n) => [n, "modular/"]),
  ]
    .filter(([n]) => n.endsWith(".html.twig"))
    .map(([n, before]) => {
      const id = n.replace(/\.html\.twig$/, "");
      return { id: `${before}${id}`, title: inWords(id) };
    });
  return {
    ...me,
    kind: "theme",
    regions: [...regions.values()],
    menus,
    settings: [...settings.values()],
    layouts,
    unknown: { regions: 0, settings: 0 },
    design: joined(looksFrom([dir])),
  };
}

// ---- any of them ----

const READERS = {
  wordpress: [wordpressIn, readWordpress],
  drupal: [drupalIn, readDrupal],
  joomla: [joomlaIn, readJoomla],
  grav: [gravThemeIn, readGrav],
};
/** The theme in a folder, { platform, slug, name, version?, parent? }, or null. */
export function themeIn(dir, platform) {
  for (const name of platform ? [platform] : Object.keys(READERS)) {
    const found = READERS[name] && READERS[name][0](dir);
    if (found) return found;
  }
  return null;
}
/** A theme's folder, then its parents', as far as they are beside it. `missing` is the first one that is not. */
function familyOf(dir, me) {
  const dirs = [dir];
  let parent = me.parent;
  let missing = "";
  // Drupal's themes can be in folders of their own: core/themes, themes/contrib, themes/custom
  const around = [
    path.dirname(path.resolve(dir)),
    path.join(path.resolve(dir), "..", "..", "contrib"),
    path.join(path.resolve(dir), "..", "..", "..", "core", "themes"),
  ];
  while (parent && WORD.test(parent) && dirs.length < MOST_PARENTS) {
    const next = around
      .map((a) => path.join(a, parent))
      .find((d) => {
        const found = fs.existsSync(d) && themeIn(d, me.platform);
        return found && found.slug === parent;
      });
    if (!next || dirs.includes(next)) {
      missing = parent;
      break;
    }
    dirs.push(next);
    parent = themeIn(next, me.platform).parent;
  }
  return { dirs, missing };
}
/** Everything a theme says about itself. */
export function scanTheme(dir, platform) {
  const me = themeIn(dir, platform);
  if (!me) return null;
  const { dirs, missing } = familyOf(dir, me);
  const { on, ...found } = READERS[me.platform][1](dirs, me);
  const clean = (list) =>
    list.map((x) =>
      Object.fromEntries(
        Object.entries(x).filter(([k, v]) => !(k === "place" && !v)),
      ),
    );
  return {
    ...found,
    regions: clean(found.regions),
    ...(missing ? { missing } : {}),
    on: [...new Set(dirs.flatMap((d) => builtOn(d, on)))],
  };
}
