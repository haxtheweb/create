/**
 * Worker for static publishing's theme shells (haxtheweb/issues#3431): draws
 * a site's theme with Lit SSR, once per page, so each static page shows the
 * theme before any JavaScript runs. Runs in its own node process (see
 * theme-shell.js): the DOM shim it installs and the element modules it loads
 * must not touch the CLI's own process.
 *
 * Plain ESM, excluded from babel (babel.config.js): the babel build rewrites
 * import() into require(), which cannot load the ESM-only @lit-labs/ssr and
 * element modules.
 *
 * Protocol: JSON lines on stdin and stdout.
 *   in:  { init: { siteDirectory, element, path, designSystem, elementsRoot, roots, publicBuild } }
 *        first line; publicBuild is where the published page loads
 *        build/es6/node_modules/ from (assets elements point at go there)
 *   out: { ready: true, styles, designSystem } | { fatal: "<code>", message }
 *        designSystem: the design system the page was drawn on ("" for DDD)
 *        styles: the page-level sheets the browser would add from
 *        JavaScript: DDD's global styles (the SSR kit's globalCss) and the
 *        theme's own (themePageStyles); "" when there are none
 *   in:  { id, item: { id }, attributes: { name: value } }  one per page
 *   out: { id, shadow, palette, responsive }  the theme's shadow root, one
 *                        <template shadowrootmode="open">…</template>, the
 *                        palette it drew with ("" for none), and how it sizes
 *                        itself (responsiveOf, or null)
 *        { id, error }   this page is left without a drawn theme
 *
 * Elements come from a webcomponents checkout or node_modules that has
 * @haxtheweb/haxcms-elements: elementsRoot (HAX_SSR_ELEMENTS), then roots
 * (the site's own folder, where a build can install the theme), then
 * siteDirectory, then the CLI's folder. The theme draws itself fresh in the browser
 * (no hydration), so these may be a different release than the CDN's.
 */
/* eslint-disable n/no-process-exit --
   this is a standalone child process: it exits itself once stdout has flushed */
import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  findPackageDir,
  findSsrKit,
  installResolverFallback,
  installSiteResolver,
  isPackageThemeSpecifier,
  resolveElementFile,
} from "./ssr-resolve.mjs";

const STORE = "@haxtheweb/haxcms-elements/lib/core/haxcms-site-store.js";
// or a site's own theme, by its path in the site folder
// (./custom/build/custom.es6.js)
const SITE_THEME = /^\.\/[\w-]+(?:\/[\w.-]+)*\.js$/;

/**
 * The file a site's own theme loads from: a .js file inside the site folder
 * (its real path too, so a link can't point out of it), or null.
 * Security (site-code-untrusted): only when whoever runs the build trusts
 * the site's code (HAX_THEME_SHELL_CUSTOM=1); otherwise only @haxtheweb
 * themes are drawn.
 * @param {string} siteDirectory
 * @param {string} specifier the theme's path in site.json
 * @returns {string|null}
 */
export function siteThemeFile(siteDirectory, specifier) {
  if (
    !trustsSiteCode() ||
    !SITE_THEME.test(specifier) ||
    specifier.includes("..")
  ) {
    return null;
  }
  try {
    const site = realpathSync(siteDirectory);
    const file = realpathSync(path.join(site, specifier));
    return file.startsWith(site + path.sep) ? file : null;
  } catch {
    return null;
  }
}
// HAX_THEME_SHELL_CUSTOM=1 (or true): the site's own code may run here
function trustsSiteCode() {
  const value = String(process.env.HAX_THEME_SHELL_CUSTOM || "")
    .trim()
    .toLowerCase();
  return value === "1" || value === "true";
}
const THEME_TAG = /^[a-z][a-z0-9._]*-[a-z0-9._-]*$/;
const ATTRIBUTE_NAME = /^[a-z][a-z0-9-]*$/;
// the markers Lit SSR leaves for hydration; the theme draws itself fresh in
// the browser, so they are only bytes
const LIT_MARKERS = /<!--\/?lit-(?:part|node)[^>]{0,64}-->/g;

const out = (doc, done) =>
  process.stdout.write(JSON.stringify(doc) + "\n", done);

const escapeAttribute = (value) =>
  String(value)
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

/**
 * Where the elements come from: the first root that has haxcms-elements.
 * @returns {string|null}
 */
export function findElementsRoot(roots) {
  for (const root of roots) {
    if (!root) {
      continue;
    }
    const file = resolveElementFile(root, STORE);
    if (file && existsSync(file)) {
      return root;
    }
  }
  return null;
}

/**
 * The theme's own markup: the open declarative shadow root right inside the
 * theme element Lit SSR wrote, without Lit's markers, or null.
 * @param {string} rendered Lit SSR output for <tag ...></tag>
 * @param {string} tag
 */
export function shadowOf(rendered, tag) {
  const markup = String(rendered || "");
  const open = markup.indexOf("<" + tag);
  if (open === -1) {
    return null;
  }
  const openEnd = markup.indexOf(">", open);
  const close = markup.lastIndexOf("</" + tag + ">");
  if (openEnd === -1 || close === -1 || close < openEnd) {
    return null;
  }
  const inner = markup.substring(openEnd + 1, close).trim();
  const templateEnd = inner.lastIndexOf("</template>");
  if (
    !inner.startsWith("<template") ||
    templateEnd === -1 ||
    templateEnd + "</template>".length !== inner.length
  ) {
    return null;
  }
  return inner.replace(LIT_MARKERS, "");
}

/**
 * The palette the theme drew itself with (data-palette, which Lit SSR
 * reflects onto the theme element from its default), or "" when it has none.
 * The page writes it when the site picked none, so the drawn theme has the
 * colors it will have once its code runs.
 */
export function paletteOf(rendered, tag) {
  const markup = String(rendered || "");
  const open = markup.indexOf("<" + tag);
  const end = open === -1 ? -1 : markup.indexOf(">", open);
  if (end === -1) {
    return "";
  }
  const found = /\sdata-palette="(\d{1,2})"/.exec(markup.substring(open, end));
  return found ? found[1] : "";
}

// attributes a drawn theme's host doesn't take from the server render: the
// page's own (class, data-haxcms-ssr, theme-ready), what the sizing script
// sets from the width (responsive-*, menu-open), state the theme decides
// from the width or the loaded page (sidebar-open, empty-content,
// tray-status), and Lit's own
const UNREFLECTED = new Set([
  "class",
  "style",
  "id",
  "theme-ready",
  "data-palette",
  "defer-hydration",
  "responsive-size",
  "responsive-width",
  "menu-open",
  "sidebar-open",
  "empty-content",
  "tray-status",
  "edit-mode",
  "is-logged-in",
]);
const MAX_REFLECTED = 16;

const unescapeAttribute = (value) =>
  value
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");

/**
 * The attributes the theme reflected onto itself while it was drawn (Lit
 * SSR writes them on the host), from what it read in the site's data: such
 * as landing, which a theme's :host([landing]) styles lay out by. The page
 * writes them so the drawn theme's host matches its shadow root. Names in
 * UNREFLECTED, the ones the page already writes, and any name or value that
 * isn't plain are left out.
 * @param {string} rendered Lit SSR output for <tag ...></tag>
 * @param {string} tag
 * @param {Object} given the attributes the page writes on the theme
 * @returns {Object} name -> value ("" for a boolean attribute)
 */
export function reflectedAttributesOf(rendered, tag, given) {
  const markup = String(rendered || "");
  const open = markup.indexOf("<" + tag);
  const end = open === -1 ? -1 : markup.indexOf(">", open);
  const out = {};
  if (end === -1) {
    return out;
  }
  const opening = markup.substring(open + tag.length + 1, end);
  const attribute = /\s([a-z][a-z0-9-]{0,63})(?:="([^"]{0,200})")?(?=\s|$)/g;
  let found;
  let count = 0;
  while ((found = attribute.exec(opening)) !== null && count < MAX_REFLECTED) {
    const name = found[1];
    if (
      UNREFLECTED.has(name) ||
      name.startsWith("data-haxcms") ||
      (given && Object.prototype.hasOwnProperty.call(given, name))
    ) {
      continue;
    }
    out[name] = found[2] === undefined ? "" : unescapeAttribute(found[2]);
    count++;
  }
  return out;
}

/**
 * How the theme sizes itself in the browser, so the page can give its first
 * paint the same layout: the breakpoints it measures its width against
 * (responsive-utility's sm, md, lg, xl) and whether it has the mobile menu,
 * which opens from md up, and the media query below which its navigation
 * starts closed (sidebar, from the theme's sidebarMediaQuery). null when
 * the theme doesn't size itself.
 * @param {Function} Theme the theme's class
 */
export function responsiveOf(Theme) {
  let theme;
  try {
    theme = new Theme();
  } catch {
    return null;
  }
  // a theme whose navigation starts closed below a width (sidebar-open)
  let sidebar = "";
  try {
    sidebar = Theme.sidebarMediaQuery;
  } catch {
    sidebar = "";
  }
  sidebar =
    typeof sidebar === "string" && SIDEBAR_QUERY.test(sidebar) ? sidebar : "";
  const points = ["sm", "md", "lg", "xl"];
  if (!points.every((key) => Number.isInteger(theme[key]))) {
    return sidebar ? { sidebar } : null;
  }
  const responsive = { menu: typeof theme.HAXCMSMobileMenu === "function" };
  for (const key of points) {
    responsive[key] = theme[key];
  }
  if (sidebar) {
    responsive.sidebar = sidebar;
  }
  return responsive;
}

// the media queries a page's sizing script can use: one max-width in px
const SIDEBAR_QUERY = /^\(max-width: \d{1,5}px\)$/;

/** <tag a="b" c></tag>, with the names and values the page writes */
export function elementMarkup(tag, attributes) {
  let markup = "<" + tag;
  for (const name of Object.keys(attributes || {})) {
    if (!ATTRIBUTE_NAME.test(name)) {
      continue;
    }
    const value = attributes[name];
    markup +=
      value === "" || value === true
        ? " " + name
        : " " + name + '="' + escapeAttribute(value) + '"';
  }
  return markup + "></" + tag + ">";
}

/**
 * The page-level sheet the browser puts on the document from JavaScript
 * (DDD's global styles: tokens, fonts, palettes), without the SSR kit's
 * primitive rules (those are for fallback markup, not a site's content).
 */
async function pageStyles(kit, root, load, publish) {
  const file = resolveElementFile(root, "@haxtheweb/d-d-d/lib/DDDStyles.js");
  if (!file || !existsSync(file) || typeof kit.globalCss !== "function") {
    return "";
  }
  try {
    const ddd = await load(file);
    if (!ddd.DDDAllStyles) {
      return "";
    }
    const fonts = await fontFaces(root, load, ddd.DDDFonts);
    const css = publish(
      fonts + kit.globalCss(ddd.DDDAllStyles, { primitives: false }),
    );
    return kit.hasLocalPath(css) ? "" : css;
  } catch {
    return "";
  }
}

/**
 * The theme's own document-level sheet (HAXCMSGlobalStyleSheetContent: the
 * reading measure and spacing for the page content, which is the theme's
 * light DOM and so out of reach of its shadow styles). The theme puts it on
 * the page when its code runs; the drawn page needs it from the start.
 * @returns {string} CSS text, "" when the theme has none
 */
export function themePageStyles(kit, Theme) {
  if (!Theme || typeof kit.cssTextOf !== "function") {
    return "";
  }
  try {
    const theme = new Theme();
    if (typeof theme.HAXCMSGlobalStyleSheetContent !== "function") {
      return "";
    }
    return kit.cssTextOf(theme.HAXCMSGlobalStyleSheetContent());
  } catch {
    return "";
  }
}

/**
 * The @font-face rules for DDD's fonts, from the stylesheets HAX ships
 * (d-d-d/lib/fonts). In the browser DDD adds those stylesheets from
 * JavaScript; without them a drawn page painted in a fallback font and
 * moved when the font arrived. Each font file is addressed from its own
 * place on this machine here; publish() points it at the published build.
 * @returns {Promise<string>} CSS text, "" when there is none
 */
export async function fontFaces(root, load, families) {
  const file = resolveElementFile(root, "@haxtheweb/d-d-d/lib/fonts.js");
  if (!file || !existsSync(file) || !Array.isArray(families)) {
    return "";
  }
  let css = "";
  try {
    const { haxFontURL } = await load(file);
    for (const family of families) {
      const href = typeof haxFontURL === "function" ? haxFontURL(family) : null;
      if (!href || href.indexOf("file:") !== 0) {
        continue;
      }
      css += fontFaceText(readFileSync(fileURLToPath(href), "utf8"), href);
    }
  } catch {
    return "";
  }
  return css;
}

/**
 * A font stylesheet with each url(./file) addressed from the stylesheet's
 * own URL
 * @param {string} text the stylesheet
 * @param {string} href where it is
 */
export function fontFaceText(text, href) {
  return String(text).replace(
    /url\(\s*(["']?)(\.\/[^)"']+)\1\s*\)/g,
    (match, quote, rel) => `url(${quote}${new URL(rel, href).href}${quote})`,
  );
}

/**
 * A design system the theme turns on itself when it runs (static
 * ssrDesignSystem: { styles, fonts }, the definition it registers with the
 * design system manager), for the drawn page: its styles and font faces.
 * @returns {Promise<string>} CSS text, "" when the theme has none
 */
export async function themeDesignSystem(kit, root, load, Theme) {
  let system = null;
  try {
    system = Theme ? Theme.ssrDesignSystem : null;
  } catch {
    system = null;
  }
  if (!system) {
    system = activeThemeSystem();
  }
  return designSystemCss(kit, root, load, system);
}

/**
 * The design system a theme turned on while it was made (the bridge themes
 * call activate<Name>DesignSystem() in their constructor), as the design
 * system manager on the server holds it: its definition, or null for DDD
 * or none. A page drawn without it showed the theme's text in a fallback
 * font until the browser loaded the system's fonts, and moved.
 * @returns {Object|null}
 */
export function activeThemeSystem() {
  const holder = globalThis.DesignSystemManager;
  const manager = holder && holder.instance;
  if (!manager || typeof manager.active !== "string") {
    return null;
  }
  const name = manager.active;
  const system =
    name && name !== "ddd" && manager.systems ? manager.systems[name] : null;
  return system && system.styles && system.fonts ? system : null;
}

/**
 * The design system a site picks in site.json (metadata.theme.designSystem),
 * or, when it picks none, the one the theme starts on (defaultDesignSystem),
 * as the browser applies it (haxcms-elements HAXCMSDesignSystems.js): only
 * for a theme that accepts design systems, "" for DDD.
 * @param {string} picked the site's designSystem value
 * @param {Function} Theme the theme's class
 * @returns {string} the system's name, "" for none or DDD
 */
export function siteDesignSystemOf(picked, Theme) {
  const clean = (value) => {
    const name = typeof value === "string" ? value.trim().toLowerCase() : "";
    return /^[a-z0-9-]+$/.test(name) && name !== "ddd" ? name : "";
  };
  if (!Theme || Theme.acceptsDesignSystems !== true) {
    return "";
  }
  return clean(picked) || clean(Theme.defaultDesignSystem);
}

/**
 * A registered design system's definition ({ styles, fonts, ... }), read the
 * way the browser gets it: the registry (haxcms-elements
 * lib/designSystems.json) names the module and its activate function, which
 * registers the system with the manager it is given. Here that is a stand-in
 * manager that only keeps what is registered, so nothing touches a document.
 * @returns {Promise<Object|null>}
 */
export async function registeredDesignSystem(root, load, name) {
  const file = resolveElementFile(
    root,
    "@haxtheweb/haxcms-elements/lib/designSystems.json",
  );
  if (!name || !file || !existsSync(file)) {
    return null;
  }
  try {
    const registry = JSON.parse(readFileSync(file, "utf8"));
    const entry = registry[name];
    if (
      !entry ||
      typeof entry.path !== "string" ||
      !/^@haxtheweb\/[\w./-]+\.js$/.test(entry.path) ||
      typeof entry.activate !== "string"
    ) {
      return null;
    }
    const modulePath = resolveElementFile(root, entry.path);
    if (!modulePath || !existsSync(modulePath)) {
      return null;
    }
    const module = await load(modulePath);
    if (typeof module[entry.activate] !== "function") {
      return null;
    }
    const manager = {
      systems: {},
      active: null,
      addDesignSystem(system) {
        if (system && system.name && system.styles && system.fonts) {
          this.systems[system.name] = system;
        }
      },
    };
    module[entry.activate](manager);
    return manager.systems[name] || null;
  } catch {
    return null;
  }
}

// a custom element tag in page content: a name with a hyphen, then a space,
// a slash or the end of the tag
const CONTENT_TAG = /<([a-z][a-z0-9]*-[a-z0-9._-]*)(?=[\s/>])/g;

/**
 * The custom element tags page content uses, each once, in order.
 * @param {string} content
 * @returns {string[]}
 */
export function contentTags(content) {
  const tags = [];
  if (typeof content !== "string") {
    return tags;
  }
  CONTENT_TAG.lastIndex = 0;
  let match;
  while ((match = CONTENT_TAG.exec(content)) !== null) {
    if (!tags.includes(match[1])) {
      tags.push(match[1]);
    }
  }
  return tags;
}

const SAVED_VIEW =
  /<site-view\b[^>]*\sview="\s*([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\s*"/gi;

/**
 * What the saved views a page shows hold, by uuid: the files the views
 * plugin writes beside the pages for a copy with no server (views-<uuid>.json,
 * public like the page itself). A view with no file, or one that can't be
 * read, is left out, and is drawn as nothing.
 * @param {string} siteDirectory
 * @param {string} content
 * @returns {object}
 */
export function savedViews(siteDirectory, content) {
  const views = {};
  for (const match of String(content).matchAll(SAVED_VIEW)) {
    const uuid = match[1].toLowerCase();
    try {
      views[uuid] = JSON.parse(
        readFileSync(path.join(siteDirectory, `views-${uuid}.json`), "utf8"),
      );
    } catch {
      // no file: the plugin is off, or the view was deleted
    }
  }
  return views;
}

/**
 * Drawn page content keeps a drawn shadow root only where it shows at least
 * what the element showed undrawn: one that holds nothing a reader sees is
 * dropped, and so is one with no slot on an element that has light content
 * (the shadow root would hide that content until the element's code runs).
 * The element then paints as before, undrawn. Returns the markup again.
 * @param {string} markup drawn content
 * @param {{parseFragment: Function, serialize: Function}} parse5
 * @param {Function} hasContent the kit's hasContent(markup, tag)
 * @returns {string}
 */
export function keepShadowsThatShow(markup, parse5, hasContent) {
  const fragment = parse5.parseFragment(markup);
  const isShadow = (node) =>
    node &&
    node.nodeName === "template" &&
    Array.isArray(node.attrs) &&
    node.attrs.some(
      (attr) =>
        (attr.name === "shadowrootmode" || attr.name === "shadowroot") &&
        attr.value === "open",
    );
  const lightShows = (node) =>
    node.childNodes.some(
      (child) =>
        !isShadow(child) &&
        (child.nodeName === "#text"
          ? child.value.trim() !== ""
          : child.nodeName !== "#comment"),
    );
  const walk = (node) => {
    const children = node.content ? node.content.childNodes : node.childNodes;
    if (!Array.isArray(children)) {
      return;
    }
    for (let i = children.length - 1; i >= 0; i--) {
      const child = children[i];
      if (
        isShadow(child) &&
        node.nodeName &&
        node.nodeName.indexOf("-") !== -1
      ) {
        const inner = parse5.serialize(child.content);
        const shows = hasContent(inner, "template");
        const slots = /<slot[\s>/]/i.test(inner);
        if (!shows || (!slots && lightShows(node))) {
          children.splice(i, 1);
          continue;
        }
      }
      walk(child);
    }
  };
  walk(fragment);
  return parse5.serialize(fragment);
}

// how many times a page is rendered while replace-tags name elements that
// load in between (each pass can reveal the next level)
// a page's content larger than this isn't handed to the theme (it draws as
// if the page were empty)
export const MAX_PAGE_CONTENT = 1024 * 1024;
const MAX_DRAW_PASSES = 4;

// the HAX network bar a static page draws above the theme, and where it
// sits before its code runs (as haxcms-elements utils/network-bar-place.js
// places it): about 65px tall at every width, pinned to the top. Its own
// formatting context keeps the margins of what is drawn inside it from
// reaching the page, and until its code runs it is clipped to its height
// and hidden until all of it is read (data-haxcms-read, set by the static
// page): a browser can paint while it is still reading the drawn bar, whose
// styles come after its markup.
const NETWORK_BAR_MARKUP =
  "<hax-network-bar data-haxcms-network></hax-network-bar>";
const NETWORK_BAR_PAGE_CSS =
  ":root{--haxcms-top-offset:65px}" +
  "body>hax-network-bar[data-haxcms-network]{display:flow-root;position:sticky;top:0;z-index:1000}" +
  "body>hax-network-bar[data-haxcms-network]:not(:defined){min-height:65px;max-height:66px;overflow:clip}" +
  "body>hax-network-bar[data-haxcms-network]:not(:defined):not([data-haxcms-read]){visibility:hidden}";

/**
 * Whether a site asks for the HAX network bar: the theme variable
 * network: "hax" (site.json metadata.theme.variables).
 * @param {object} manifest site.json
 * @returns {boolean}
 */
export function wantsNetworkBar(manifest) {
  const theme =
    manifest && manifest.metadata && manifest.metadata.theme
      ? manifest.metadata.theme
      : null;
  return !!(theme && theme.variables && theme.variables.network === "hax");
}
// the registry the CLI ships (src/lib/wc-registry.json)
const CLI_REGISTRY = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "wc-registry.json",
);
// drawn page content may be this many times the page's own markup, plus this
// much, before the page is written undrawn (every drawn element repeats its
// first-paint styles)
const MAX_CONTENT_GROWTH = 8;
const MAX_CONTENT_EXTRA = 400000;

/**
 * Load the element a tag names in the registry (wc-registry.json: the
 * site's first, then the elements root's, then the one the CLI ships, for a
 * site whose registry is a link to a folder the build doesn't have), so the
 * server can draw it. Only @haxtheweb package modules load.
 * @returns {Promise<boolean>} whether the tag is defined afterwards
 */
export async function loadRegisteredElement(root, siteDirectory, load, tag) {
  if (globalThis.customElements.get(tag)) {
    return true;
  }
  for (const file of [
    siteDirectory ? path.join(siteDirectory, "wc-registry.json") : "",
    root ? path.join(root, "wc-registry.json") : "",
    CLI_REGISTRY,
  ]) {
    if (!file || !existsSync(file)) {
      continue;
    }
    try {
      const registry = JSON.parse(readFileSync(file, "utf8"));
      const specifier = registry && registry[tag];
      if (
        typeof specifier !== "string" ||
        !/^@haxtheweb\/[\w./-]+\.js$/.test(specifier) ||
        specifier.includes("..")
      ) {
        continue;
      }
      const modulePath = resolveElementFile(root, specifier);
      if (!modulePath || !existsSync(modulePath)) {
        continue;
      }
      await load(modulePath);
      return Boolean(globalThis.customElements.get(tag));
    } catch {
      return Boolean(globalThis.customElements.get(tag));
    }
  }
  return false;
}

/**
 * The page-level CSS of a design system definition: its font faces and its
 * styles (on top of DDD's, which the page already has, as the manager stacks
 * a system that extends DDD on DDD)
 * @returns {Promise<string>}
 */
async function designSystemCss(kit, root, load, system) {
  if (!system || typeof kit.cssTextOf !== "function") {
    return "";
  }
  const fonts = await fontFaces(root, load, system.fonts);
  return fonts + kit.cssTextOf(system.styles);
}

/**
 * Assets elements resolve from import.meta.url (simple-icon's SVGs, DDD's
 * icon masks) are file: URLs here; they point at the published build
 * instead. Whatever still names a file on this machine is never published.
 */
function publisher(kit, root, publicBuild) {
  return (markup) =>
    kit.publishUrls(
      kit.publishUrls(markup, path.join(root, "node_modules"), publicBuild),
      path.join(root, "elements"),
      publicBuild + "@haxtheweb/",
    );
}

/**
 * Where the published page loads the element build from: an http(s) URL or
 * a relative path ending in "/build/es6/node_modules/" (pages set <base> to
 * the site, so "./" works at any depth); "./build/es6/node_modules/" otherwise.
 */
export function publicBuildOf(value) {
  const fallback = "./build/es6/node_modules/";
  if (
    typeof value !== "string" ||
    !value.endsWith("/build/es6/node_modules/")
  ) {
    return fallback;
  }
  if (/^https?:\/\/[^/\s"'<>]+\//i.test(value) || /^\.\/build\//.test(value)) {
    return /["'<>\s]/.test(value) ? fallback : value;
  }
  return fallback;
}

async function start(init) {
  const cliDir = path.dirname(fileURLToPath(import.meta.url));
  const siteDirectory = path.resolve(init.siteDirectory || ".");
  const tag = String(init.element || "");
  const publicBuild = publicBuildOf(init.publicBuild);
  const specifier = String(init.path || "");
  // Security (site-code-untrusted): a package theme path never climbs out
  // of its package (isPackageThemeSpecifier); anything else is the site's
  // own code and loads only when the build trusts it (siteThemeFile)
  const packageTheme = isPackageThemeSpecifier(specifier);
  const siteTheme = packageTheme
    ? null
    : siteThemeFile(siteDirectory, specifier);
  if (!THEME_TAG.test(tag) || (!packageTheme && !siteTheme)) {
    return {
      fatal: "theme",
      message: `the theme ${tag} does not load from a @haxtheweb package or the site's folder`,
    };
  }
  const roots = Array.isArray(init.roots) ? init.roots : [];
  // Security (site-code-untrusted): the site's folder (its node_modules)
  // is searched only when its code is trusted
  const root = findElementsRoot([
    init.elementsRoot,
    ...roots,
    trustsSiteCode() ? siteDirectory : null,
    cliDir,
  ]);
  if (!root) {
    return {
      fatal: "missing-elements",
      message:
        "@haxtheweb/haxcms-elements is not installed (set HAX_SSR_ELEMENTS to a webcomponents checkout or a node_modules that has it)",
    };
  }
  const themeFile = siteTheme || resolveElementFile(root, specifier);
  if (!themeFile || !existsSync(themeFile)) {
    return { fatal: "missing-theme", message: `Cannot find ${specifier}` };
  }
  // the elements and the renderer share one copy of lit
  const ssrDir = findPackageDir("@lit-labs/ssr", [root, cliDir]);
  if (!ssrDir) {
    return { fatal: "missing-ssr", message: "@lit-labs/ssr is not installed" };
  }
  const litDir = findPackageDir("lit", [root, ssrDir, cliDir]);
  const kitFile = findSsrKit(cliDir, root);
  if (!litDir || !kitFile) {
    return {
      fatal: "missing-ssr-kit",
      message:
        "lit or the SSR render kit (@haxtheweb/haxcms-nodejs) is missing",
    };
  }
  const manifest = JSON.parse(
    readFileSync(path.join(siteDirectory, "site.json"), "utf8"),
  );
  const load = (file) => import(pathToFileURL(file).href);
  const kit = await load(kitFile);
  if (
    typeof kit.shellStylesRenderer !== "function" ||
    typeof kit.publishUrls !== "function"
  ) {
    return {
      fatal: "missing-ssr-kit",
      message: "the SSR render kit is from before theme shells",
    };
  }
  installResolverFallback(() => {});
  if (siteTheme) {
    installSiteResolver(siteDirectory, root);
  }
  // the shim has to exist before any element module is evaluated
  await load(path.join(ssrDir, "lib", "install-global-dom-shim.js"));
  kit.installInertDom();
  const { render } = await load(path.join(ssrDir, "lib", "render.js"));
  const { LitElementRenderer } = await load(
    path.join(ssrDir, "lib", "lit-element-renderer.js"),
  );
  const { html, unsafeStatic } = await load(
    path.join(litDir, "static-html.js"),
  );
  const { store } = await load(resolveElementFile(root, STORE));
  store.loadManifest(manifest);
  await load(themeFile);
  if (!globalThis.customElements.get(tag)) {
    return { fatal: "theme", message: `${specifier} does not define ${tag}` };
  }
  // replace-tag draws the element it names (the site menu, for one) where
  // the kit can; the elements it names are loaded as pages ask for them
  const wantedTags = new Set();
  const triedTags = new Set();
  const elementRenderers = [kit.shellStylesRenderer(LitElementRenderer)];
  if (
    typeof kit.replaceTagRenderer === "function" &&
    typeof kit.replaceTagsInPlace === "function"
  ) {
    if (!globalThis.customElements.get("replace-tag")) {
      await loadRegisteredElement(root, siteDirectory, load, "replace-tag");
    }
    const { FallbackRenderer } = await load(
      path.join(ssrDir, "lib", "element-renderer.js"),
    );
    const { renderValue } = await load(
      path.join(ssrDir, "lib", "render-value.js"),
    );
    elementRenderers.unshift(
      kit.replaceTagRenderer(
        { FallbackRenderer, renderValue, html, unsafeStatic },
        { wanted: (wantedTag) => wantedTags.add(wantedTag) },
      ),
    );
  }
  const renderInfo = { elementRenderers };
  // the parser Lit SSR uses, to check drawn page content (no parser: the
  // page content is written as it is, undrawn)
  let parse5 = null;
  try {
    parse5 = createRequire(path.join(ssrDir, "package.json"))("parse5");
  } catch {
    parse5 = null;
  }
  // the theme reads the site's data in connectedCallback (its autoruns: the
  // menu items, whether this is the landing page, ...), which Lit SSR skips
  // by default. The theme's own connectedCallback is called (Lit's
  // renderOptions), and anything it throws is let go: what it set before
  // that still counts. Its autoruns are stopped (disconnectedCallback) once
  // the page is drawn, so they don't run for the pages after it.
  const connectedThemes = [];
  // a theme that can't be drawn once connected is drawn as Lit SSR draws it
  let connectTheme = true;
  // the page being drawn: its content as HTML. On the server the theme has
  // no children, so a theme that lays itself out from its page (Learn's
  // video stage) reads serverPageContent instead, before its first render;
  // in the browser it reads its children, and the property isn't there
  let pageContent = "";
  if (Array.isArray(LitElementRenderer.renderOptions)) {
    LitElementRenderer.renderOptions.push((element) => {
      if (!element || element.constructor !== Theme) {
        return undefined;
      }
      element.serverPageContent = pageContent;
      if (!connectTheme) {
        return undefined;
      }
      const connect = element.connectedCallback;
      element.connectedCallback = function () {
        try {
          connect.call(this);
        } catch {
          // a theme whose connectedCallback needs the browser draws as before
        }
      };
      connectedThemes.push(element);
      return { connectedCallback: true };
    });
  }
  const disconnectThemes = () => {
    while (connectedThemes.length) {
      const element = connectedThemes.pop();
      try {
        element.disconnectedCallback();
      } catch {
        // nothing to stop
      }
    }
  };
  const responsive = responsiveOf(globalThis.customElements.get(tag));
  const publish = publisher(kit, root, publicBuild);
  const Theme = globalThis.customElements.get(tag);
  // the site's design system, when the theme takes one; a theme that turns
  // on its own (ssrDesignSystem) keeps that
  const systemName = siteDesignSystemOf(init.designSystem, Theme);
  let siteSystemCss = "";
  if (systemName) {
    const system = await registeredDesignSystem(root, load, systemName);
    if (!system) {
      return {
        fatal: "design-system",
        message: `the design system ${systemName} could not be read`,
      };
    }
    siteSystemCss = await designSystemCss(kit, root, load, system);
  }
  const themeCss =
    themePageStyles(kit, Theme) +
    (await themeDesignSystem(kit, root, load, Theme)) +
    siteSystemCss;
  const published = themeCss ? publish(themeCss) : "";
  if (themeCss && kit.hasLocalPath(published)) {
    return {
      fatal: "local-path",
      message: "the page styles name a file on this machine",
    };
  }
  // the HAX network bar above the theme, for a site in the network whose
  // theme doesn't draw it (haxcms-elements utils/network-bar-place.js keeps
  // this copy); best-effort, the pages are drawn without it otherwise
  let chrome = "";
  if (wantsNetworkBar(manifest) && !(Theme && Theme.drawsNetworkBar === true)) {
    try {
      if (
        await loadRegisteredElement(
          root,
          siteDirectory,
          load,
          "hax-network-bar",
        )
      ) {
        const drawnBar = await kit.collectCapped(
          render(html`${unsafeStatic(NETWORK_BAR_MARKUP)}`, renderInfo),
        );
        const bar = drawnBar.truncated ? "" : publish(drawnBar.html);
        if (bar && !kit.hasLocalPath(bar)) {
          chrome = bar;
        }
      }
    } catch {
      chrome = "";
    }
  }
  return {
    designSystem: systemName,
    chrome,
    styles:
      (await pageStyles(kit, root, load, publish)) +
      published +
      (chrome ? NETWORK_BAR_PAGE_CSS : ""),
    /**
     * The page content with its custom elements drawn (each a declarative
     * shadow root, as the theme is), or null to write it as it is: no
     * element to draw, an element that can't be drawn here, markup that
     * names a file on this machine, or a drawing far bigger than the page.
     */
    async drawContent(content) {
      const tags = contentTags(content);
      if (
        !parse5 ||
        tags.length === 0 ||
        typeof kit.hasContent !== "function"
      ) {
        return null;
      }
      for (const contentTag of tags) {
        if (
          !globalThis.customElements.get(contentTag) &&
          !triedTags.has(contentTag) &&
          !(
            typeof kit.ssrSkipReason === "function" &&
            kit.ssrSkipReason(contentTag)
          )
        ) {
          triedTags.add(contentTag);
          await loadRegisteredElement(root, siteDirectory, load, contentTag);
        }
      }
      if (
        !tags.some((contentTag) => globalThis.customElements.get(contentTag))
      ) {
        return null;
      }
      // what the saved views on this page show (site-view draws from it)
      globalThis.HAXCMSSavedViews = savedViews(siteDirectory, content);
      let rendered = "";
      for (let pass = 0; pass < MAX_DRAW_PASSES; pass++) {
        wantedTags.clear();
        const result = await kit.collectCapped(
          render(html`${unsafeStatic(content)}`, renderInfo),
        );
        if (result.truncated) {
          return null;
        }
        rendered = result.html;
        let loaded = false;
        for (const wantedTag of wantedTags) {
          if (!triedTags.has(wantedTag)) {
            triedTags.add(wantedTag);
            loaded =
              (await loadRegisteredElement(
                root,
                siteDirectory,
                load,
                wantedTag,
              )) || loaded;
          }
        }
        if (!loaded) {
          break;
        }
      }
      let placed =
        typeof kit.lightDomInPlace === "function"
          ? kit.lightDomInPlace(rendered)
          : rendered;
      if (typeof kit.replaceTagsInPlace === "function") {
        placed = kit.replaceTagsInPlace(placed);
      }
      placed = publish(keepShadowsThatShow(placed, parse5, kit.hasContent));
      if (
        kit.hasLocalPath(placed) ||
        placed.length > content.length * MAX_CONTENT_GROWTH + MAX_CONTENT_EXTRA
      ) {
        return null;
      }
      return placed;
    },
    async draw(item, attributes, content) {
      store.activeId = item && item.id ? String(item.id) : null;
      pageContent =
        typeof content === "string" && content.length <= MAX_PAGE_CONTENT
          ? content
          : "";
      const markup = elementMarkup(tag, attributes);
      let rendered = "";
      // again (a few times at most) when a replace-tag named an element
      // that wasn't loaded yet and now is
      for (let pass = 0; pass < MAX_DRAW_PASSES; pass++) {
        wantedTags.clear();
        const drawOnce = async () => {
          try {
            return await kit.collectCapped(
              render(html`${unsafeStatic(markup)}`, renderInfo),
            );
          } finally {
            disconnectThemes();
          }
        };
        let result;
        try {
          result = await drawOnce();
        } catch (error) {
          if (!connectTheme) {
            throw error;
          }
          connectTheme = false;
          result = await drawOnce();
        }
        if (result.truncated) {
          throw new Error("the theme's markup is too large");
        }
        rendered = result.html;
        let loaded = false;
        for (const wantedTag of wantedTags) {
          if (!triedTags.has(wantedTag)) {
            triedTags.add(wantedTag);
            loaded =
              (await loadRegisteredElement(
                root,
                siteDirectory,
                load,
                wantedTag,
              )) || loaded;
          }
        }
        if (!loaded) {
          break;
        }
      }
      // light-DOM elements (site-active-title) keep their template as
      // children, where the theme's styles reach it
      let placed =
        typeof kit.lightDomInPlace === "function"
          ? kit.lightDomInPlace(rendered)
          : rendered;
      if (typeof kit.replaceTagsInPlace === "function") {
        placed = kit.replaceTagsInPlace(placed);
      }
      let shadow = shadowOf(placed, tag);
      if (shadow === null) {
        throw new Error("the theme drew no shadow root");
      }
      shadow = publish(shadow);
      if (kit.hasLocalPath(shadow)) {
        throw new Error("the theme's markup names a file on this machine");
      }
      return {
        shadow,
        palette: paletteOf(rendered, tag),
        responsive,
        reflected: reflectedAttributesOf(rendered, tag, attributes),
      };
    },
  };
}

async function main() {
  // elements log, and anything they throw later belongs to no page: keep
  // stdout for the protocol
  console.log = () => {};
  console.info = () => {};
  console.debug = () => {};
  console.warn = () => {};
  console.error = () => {};
  process.on("uncaughtException", () => {});
  process.on("unhandledRejection", () => {});
  const lines = createInterface({ input: process.stdin });
  let theme = null;
  // pages are drawn one at a time: the store holds one active page
  let queue = Promise.resolve();
  lines.on("line", (line) => {
    queue = queue.then(async () => {
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        return;
      }
      if (message && message.init) {
        try {
          const started = await start(message.init);
          if (started.fatal) {
            out(started, () => process.exit(0));
            return;
          }
          theme = started;
          out({
            ready: true,
            styles: started.styles,
            designSystem: started.designSystem,
            chrome: started.chrome || "",
          });
        } catch (error) {
          out(
            {
              fatal: "start",
              message: String((error && error.message) || error).slice(0, 300),
            },
            () => process.exit(0),
          );
        }
        return;
      }
      if (!theme || !message || message.id === undefined) {
        return;
      }
      try {
        const drawn = await theme.draw(
          message.item,
          message.attributes,
          message.content,
        );
        // the page's own elements, best-effort: the theme stays drawn
        // when they can't be
        let content = null;
        if (typeof message.content === "string" && message.content !== "") {
          try {
            content = await theme.drawContent(message.content);
          } catch {
            content = null;
          }
        }
        out({
          id: message.id,
          shadow: drawn.shadow,
          palette: drawn.palette,
          responsive: drawn.responsive,
          reflected: drawn.reflected,
          content,
        });
      } catch (error) {
        out({
          id: message.id,
          error: String((error && error.message) || error).slice(0, 300),
        });
      }
    });
  });
  // exit once every answer is out: a pipe flushes after write() returns
  lines.on("close", () => {
    queue.then(() => process.stdout.write("", () => process.exit(0)));
  });
}

// imported by the unit tests for its helpers; run as a worker otherwise
if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === path.resolve(process.argv[1])
) {
  main();
}
