// A HAX theme made to look like a site, from its design (design.js). It is one of HAX's own themes with the site's
// colours, typefaces, logo and bands put on it, so the menu, the search, dark mode, editing and everything else a
// theme owes a HAX site are HAX's and keep working.
//
// Security: a design can come from a file, and from there into code. Every value is checked here for being exactly
// what it says it is (a colour, a name of a typeface, a web address) and nothing else gets in.
import { contrast, READABLE, readableOn } from "./design.js";

const COLORS =
  "background text heading link button onButton menu onMenu header onHeader footer onFooter brand".split(
    " ",
  );
const HEX = /^#[0-9a-f]{6}$/;
/** What every theme made here says it is, which is how one is told from code somebody wrote. */
export const MADE =
  "a HAX theme matched to the site its content came from by `hax blueprint`.";
// every region a HAX theme can have, top to bottom
export const REGIONS = [
  "header",
  "sidebarFirst",
  "sidebarSecond",
  "contentTop",
  "contentBottom",
  "footerPrimary",
  "footerSecondary",
];
export const WIDTHS = [480, 1920];
export const FACE = /^[\p{L}\p{N}][\p{L}\p{N} _-]{0,60}$/u;

/** The mode in which words of a colour are the usual ones. */
const modeOf = (ink) =>
  contrast(ink, "#000000") > contrast(ink, "#ffffff") ? "dark" : "light";

/** A design with only what a theme can use, or an Error saying what in it cannot be used. */
export function checkDesign(given) {
  const bad = (what, value) => {
    throw new Error(`${what}: ${JSON.stringify(value)}`);
  };
  if (!given || typeof given !== "object" || Array.isArray(given))
    bad("design", given);
  const colors = {};
  for (const [name, value] of Object.entries(given.colors || {})) {
    const c = String(value).toLowerCase();
    if (!COLORS.includes(name)) bad(`colors.${name}`, value);
    if (!HEX.test(c)) bad(`colors.${name}`, value);
    colors[name] = c;
  }
  const fonts = {};
  for (const name of ["body", "heading"]) {
    const value = (given.fonts || {})[name];
    if (value && !FACE.test(value)) bad(`fonts.${name}`, value);
    fonts[name] = value || "";
    fonts[`${name}Serif`] = Boolean((given.fonts || {})[`${name}Serif`]);
  }
  const bands = given.bands || [];
  if (!Array.isArray(bands) || !bands.every((c) => HEX.test(c)))
    bad("bands", bands);
  const regions = given.regions || [];
  if (!Array.isArray(regions) || !regions.every((x) => REGIONS.includes(x)))
    bad("regions", regions);
  const settings = {};
  for (const [name, value] of Object.entries(given.settings || {})) {
    const right = {
      stickyHeader: (v) => typeof v === "boolean",
      contentWidth: (v) =>
        Number.isInteger(v) && v >= WIDTHS[0] && v <= WIDTHS[1],
      footerText: (v) => typeof v === "string" && v.length <= 300,
    };
    if (!Object.hasOwn(right, name) || !right[name](value))
      bad(`settings.${name}`, value);
    settings[name] = value;
  }
  const design = {
    bands: [...new Set(bands)].slice(0, 24),
    colors,
    fonts,
    menu: given.menu === "side" ? "side" : "top",
    ...(regions.length
      ? { regions: REGIONS.filter((x) => regions.includes(x)) }
      : {}),
    ...(Object.keys(settings).length ? { settings } : {}),
    uppercaseHeadings: Boolean(given.uppercaseHeadings),
  };
  if (
    given.logo &&
    /^(files\/[\p{L}\p{N}_-]+\.[a-z]+|data:image\/svg\+xml;base64,[A-Za-z0-9+/]+=*)$/u.test(
      given.logo.src,
    )
  ) {
    design.logo = { src: given.logo.src, alt: String(given.logo.alt || "") };
  } else if (given.logo) {
    let url;
    try {
      url = new URL(given.logo.src);
    } catch {
      bad("logo.src", given.logo.src);
    }
    if (!/^https?:$/.test(url.protocol)) bad("logo.src", given.logo.src);
    design.logo = { src: url.href, alt: String(given.logo.alt || "") };
  }
  if (given.logo) {
    if (given.logo.width !== undefined) {
      if (
        !Number.isInteger(given.logo.width) ||
        given.logo.width < 16 ||
        given.logo.width > 1000
      )
        bad("logo.width", given.logo.width);
      design.logo.width = given.logo.width;
    }
  }
  return design;
}

// text that is safe inside a quoted string of a script, and inside the markup that script holds
const quoted = (s) =>
  JSON.stringify(s).replace(
    /[<>`$\u2028\u2029]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );

/** The settings a theme made from a design has: with a menu at the side there is no header to keep in view. */
const settingsOf = ({ menu, settings = {} }) =>
  Object.fromEntries(
    Object.entries(settings).filter(
      ([name]) => name !== "stickyHeader" || menu !== "side",
    ),
  );
const FORM = {
  stickyHeader: {
    title: "Keep the header in view",
    description: "On a wide screen it stays at the top as the page moves.",
    inputMethod: "boolean",
  },
  contentWidth: {
    title: "Width of the page",
    description: "In pixels, from 480 to 1920. A small screen is never wider.",
    inputMethod: "number",
  },
  footerText: {
    title: "Line at the foot of every page",
    description: "A copyright line, for one.",
    inputMethod: "textfield",
  },
};
/**
 * The form an editor sees under Appearance for a theme made from this design, and what it starts with:
 * { form, defaults }, or null when the design has no settings.
 */
export function settingsFor(given) {
  const defaults = settingsOf(checkDesign(given));
  const names = Object.keys(FORM).filter((n) => Object.hasOwn(defaults, n));
  if (!names.length) return null;
  return {
    form: { configure: names.map((n) => ({ property: n, ...FORM[n] })) },
    defaults: Object.fromEntries(names.map((n) => [n, defaults[n]])),
  };
}

/**
 * The source of the theme, a module that is its own build: it imports nothing but HAX. `name` is the element's name,
 * ending in -theme.
 */
export function themeFor(
  given,
  name,
  { footer: hasFooter = false, frontTitle = true } = {},
) {
  if (!/^custom-[a-z0-9-]+-theme$/.test(name)) throw new Error(name);
  const {
    bands,
    colors: c,
    fonts,
    menu,
    logo,
    uppercaseHeadings,
    regions = [],
    settings: asked,
  } = checkDesign(given);
  const settings = settingsOf({ menu, settings: asked });
  const background = c.background || "#ffffff";
  const text = readableOn(background, c.text);
  const on = (fill, words) => readableOn(fill, words, c.brand, text);
  const header = c.header || background;
  const onHeader = on(header, c.onHeader);
  const nav = c.menu || header;
  const onNav = on(nav, c.onMenu);
  const footer = c.footer || header;
  const onFooter = on(footer, c.onFooter);
  const link =
    [c.link, c.brand].find((x) => x && contrast(x, background) >= READABLE) ||
    // HAX's own link colour is for a light page
    (contrast("#005fa9", background) < READABLE ? text : undefined);
  const heading =
    c.heading && contrast(c.heading, background) >= READABLE ? c.heading : text;
  const button = c.button || c.brand;
  const accent = c.brand || button || text;
  const face = (n) => {
    const own = fonts[n];
    const names = own ? [own] : [];
    // renamed when it was made free; HAX has it under the new name
    if (/^source sans pro$/i.test(own)) names.push("Source Sans 3");
    return `${names.map((x) => `"${x}", `).join("")}${fonts[`${n}Serif`] ? "serif" : "sans-serif"}`;
  };
  const load = [
    ...new Set(
      [fonts.body, fonts.heading]
        .filter(Boolean)
        .map((x) => (/^source sans pro$/i.test(x) ? "Source Sans 3" : x)),
    ),
  ];
  const className = name
    .split("-")
    .map((x) => x.charAt(0).toUpperCase() + x.slice(1))
    .join("");
  const side = menu === "side";
  const hasSettings = Object.keys(settings).length > 0;
  const sticky = Object.hasOwn(settings, "stickyHeader");
  const has = (region) => regions.includes(region);
  const region = (x) => `<site-region name="${x}"></site-region>`;
  const sides = ["sidebarFirst", "sidebarSecond"].filter(has);
  const Base = side ? "HomageSidebarTheme" : "HomageColumnTheme";
  const variables = [
    [
      "--homage-bg",
      `light-dark(${background}, var(--ddd-theme-default-coalyGray))`,
    ],
    ["--homage-text", `light-dark(${text}, var(--ddd-theme-default-white))`],
    [
      "--homage-accent",
      `light-dark(${link || text}, var(--ddd-theme-default-linkLight))`,
    ],
    ["--homage-font-body", face("body")],
    ["--homage-font-heading", face("heading")],
    ["--homage-column-width", `${settings.contentWidth || 1200}px`],
    ["--homage-header-bg", header],
    ["--homage-header-text", onHeader],
    ["--matched-nav-bg", nav],
    ["--matched-nav-text", onNav],
    ["--matched-footer-bg", footer],
    ["--matched-footer-text", onFooter],
    ...(side
      ? [
          ["--homage-sidebar-bg", nav],
          ["--homage-sidebar-text", onNav],
          ["--homage-sidebar-accent", onNav],
        ]
      : []),
  ];
  return `/**
 * ${className}: ${MADE}
 * The values below are that site's design. Change them here, in custom/src and custom/build alike, or change the
 * design file and make the theme again.
 * @element ${name}
 */
import { html, css } from "@haxtheweb/haxcms-elements/lib/core/HAXCMSLitElementTheme.js";
import { ${Base} } from "@haxtheweb/papermod-theme/lib/${Base}.js";
import { haxFontURL, loadFontFamily } from "@haxtheweb/d-d-d/lib/fonts.js";
import { readingStyle } from "@haxtheweb/haxcms-elements/lib/core/utils/HAXCMSReadingSettingsMixin.js";
import { readPreference, writePreference } from "@haxtheweb/utils/lib/user-preferences.js";${
    frontTitle
      ? ""
      : `
import { store } from "@haxtheweb/haxcms-elements/lib/core/haxcms-site-store.js";`
  }

const LOGO = ${logo ? quoted(logo.src) : '""'};
const LOGO_ALT = ${logo ? quoted(logo.alt) : '""'};${
    hasSettings
      ? `
// what each setting is until somebody changes it
const SETTINGS = {${Object.entries(settings)
          .map(
            ([k, v]) => `\n  ${k}: ${typeof v === "string" ? quoted(v) : v},`,
          )
          .join("")}
};`
      : ""
  }

class ${className} extends ${Base} {
  static get tag() {
    return "${name}";
  }
${
  hasSettings
    ? `
  // the form for these is in custom/settings.schema.json, and its values are saved with the site
  static get hasThemeSettings() {
    return true;
  }
`
    : ""
}
  constructor() {
    super();
    this.listVariant = "grid";
    // only typefaces HAX serves itself; another one shows when the visitor has it, and nothing is asked of its maker
    for (const family of ${JSON.stringify(load)})
      if (haxFontURL(family)) loadFontFamily(family);
  }

  // the old site had one look, whatever the visitor's computer prefers, so this opens in it. Someone who picks dark
  // mode or a page colour gets what they picked
  _applyReading() {
    super._applyReading();
    const picked = readPreference("reading.page", null);
    const site = readPreference("hax.darkMode", null);
    // on a computer set to dark HAX takes the page to be dark, while this one is light until someone picks
    if (picked === null && site === null && this._reading.page === "dark") {
      this._reading = { ...this._reading, page: "light" };
      const { vars, attrs } = readingStyle(this._reading, "light");
      for (const [name, value] of Object.entries(vars))
        this.style.setProperty(name, value);
      if (attrs["reading-page"])
        this.setAttribute("reading-page", attrs["reading-page"]);
      else this.removeAttribute("reading-page");
    }
    this.style.colorScheme =
      picked === "dark" ? "only dark" : site === null ? "only light" : "";
  }

  // for the same reason picking Dark there is a choice to keep, though HAX sees no change in it
  setReadingSetting(key, value) {
    super.setReadingSetting(key, value);
    if (
      key === "page" &&
      value === "dark" &&
      readPreference("reading.page", null) === null &&
      readPreference("hax.darkMode", null) === null
    ) {
      writePreference("reading.page", "dark");
      this._applyReading();
    }
  }

${
  frontTitle
    ? ""
    : `  static get properties() {
    return {
      ...super.properties,
      front: { type: Boolean, reflect: true },
    };
  }

  // the old front page did not say its own title
  _readPageDates() {
    super._readPageDates();
    const item = store.activeItem;
    this.front = Boolean(item && item.slug === "home");
  }

`
}${
    hasSettings
      ? `  willUpdate(changed) {
    super.willUpdate(changed);
    if (!this.hasUpdated || changed.has("themeSettings")) {
      const set = { ...SETTINGS, ...this.themeSettings };${
        Object.hasOwn(settings, "stickyHeader")
          ? `
      this.stickyHeader = set.stickyHeader === true;`
          : ""
      }${
        Object.hasOwn(settings, "contentWidth")
          ? `
      const width = Number(set.contentWidth);
      this.style.setProperty(
        "--homage-column-width",
        \`\${width >= ${WIDTHS[0]} && width <= ${WIDTHS[1]} ? width : SETTINGS.contentWidth}px\`,
      );`
          : ""
      }${
        Object.hasOwn(settings, "footerText")
          ? `
      this._footerText = String(set.footerText || "");`
          : ""
      }
    }
  }

`
      : ""
  }  // content is outside the theme's own styles, so what the design says about it is set for the page
  HAXCMSGlobalStyleSheetContent() {
    return [
      ...super.HAXCMSGlobalStyleSheetContent(),
      css\`${
        sticky
          ? `
        /* what is jumped to is not under the header */
        @media (min-width: 900px) and (min-height: 600px) {
          html:has(${name}[sticky-header]) {
            scroll-padding-top: 200px;
          }
        }`
          : ""
      }
        ${name} {
          --ddd-font-primary: ${face("body")};
          --ddd-font-secondary: ${face("heading")};
          --ddd-font-heading: ${face("heading")};
          --ddd-font-navigation: ${face("body")};${link ? `\n          --ddd-theme-default-link: ${link};` : ""}
          --ddd-palette-accent: ${accent};
          --ddd-palette-accent-ink: ${readableOn(accent)};
          font-family: var(--ddd-font-primary);
        }
        /* a button with a long label takes the room it needs */
        ${name} ddd-card::part(button-wrapper) {
          height: auto;
        }
        ${name} ddd-card::part(title) {
          font-family: var(--ddd-font-heading);
          color: light-dark(${c.heading && c.heading !== text ? heading : link || heading}, var(--ddd-theme-default-white));
        }
        /* headings in a column keep the same distance from the next one as the words under them */
        ${name} grid-plate > :is(h1, h2, h3, h4, h5, h6) {
          margin: var(--ddd-spacing-4) 0 0;
          padding: 0 var(--ddd-spacing-8);
        }
        /* cards in a row are one height, and none hides part of what it says */
        ${name} ddd-card {
          --ddd-card-height: auto;
        }
        /* a width that is a part of its column only counts on a wide screen; on a phone an icon would fill it */
        @media (max-width: 599px) {
          ${name} grid-plate > media-image[size="small"][data-width] {
            width: 40%;
            max-width: 120px;
            margin-inline: auto;
          }
        }
        ${name} grid-plate > ddd-card {
          box-sizing: border-box;
          width: auto;
          height: calc(100% - var(--ddd-spacing-8));
        }
        ${name} :is(h1, h2, h3, h4, h5, h6) {
          font-family: var(--ddd-font-heading);
          color: light-dark(${heading}, var(--ddd-theme-default-white));${uppercaseHeadings ? "\n          text-transform: uppercase;" : ""}
        }
        /* words on a picture are light, as the hero's own are */
        ${name} ddd-hero :is(h1, h2, h3, h4, h5, h6, p a, li a) {
          color: var(--ddd-theme-default-white);
        }${
          button
            ? `
                ${name} simple-cta {
          --simple-cta-fill: ${button};
          --simple-cta-ink: ${readableOn(button, c.onButton)};
        }
        /* a slideshow draws its slides inside itself, where only what is inherited reaches */
        ${name} play-list {
          --ddd-palette-accent: ${button};
          --ddd-palette-accent-ink: ${readableOn(button, c.onButton)};
        }`
            : ""
        }${
          bands.length
            ? `
        ${name} page-section {
          --page-section-padding: var(--ddd-spacing-8) 0;
          --page-section-content-width: auto;
          --page-section-content-padding: 0 var(--ddd-spacing-8);
          --page-section-content-max-width: none;
          margin: var(--ddd-spacing-8) 0;
        }
        /* page-section sets words at its own, larger steps; on a band they are the size they are everywhere else */
        ${name} page-section {
          --ddd-font-size-xl: var(--ddd-font-size-m);
          --ddd-font-size-s: var(--ddd-theme-body-font-size, 20px);
        }
        /* a card has a colour of its own, so the words on it are not the band's */
        ${name} page-section ddd-card {
          --ddd-theme-default-link: light-dark(${link || text}, var(--ddd-theme-default-linkLight));
        }`
            : ""
        }${bands
          .map((b) => {
            const ink = readableOn(b, text, "#ffffff");
            return `
        ${name} page-section[bg="${b}"] {
          color: ${ink};
          --ddd-theme-default-link: ${readableOn(b, link, ink)};
        }
        ${name} page-section[bg="${b}"] a11y-collapse {
          color-scheme: ${modeOf(ink)};
        }
        ${name} page-section[bg="${b}"] :is(h1, h2, h3, h4, h5, h6, p, li, a):not(ddd-card *, ddd-hero *) {
          color: ${ink};
        }`;
          })
          .join("")}
      \`,
    ];
  }

  static get styles() {
    return [
      super.styles,
      css\`
        :host {
${variables.map(([k, v]) => `          ${k}: ${v};`).join("\n")}
        }
        #contentcontainer {
          --ddd-theme-measure: 100%;
        }
${
  frontTitle
    ? ""
    : `        /* still there for screen readers, and for whoever edits the page */
        :host([front]:not([edit-mode])) site-active-title {
          position: absolute;
          width: 1px;
          height: 1px;
          overflow: hidden;
          clip-path: inset(50%);
          white-space: nowrap;
        }
`
}        site-active-title h1 {
          color: light-dark(${heading}, var(--ddd-theme-default-white));${uppercaseHeadings ? "\n          text-transform: uppercase;" : ""}
        }
        /* a drawing can have no size of its own, so one side is always given */
        .logo {
          display: block;
          flex: none;
          max-width: 70vw;
        }
        .logo img {
          display: block;
          ${logo && logo.width ? `width: ${logo.width}px;\n          height: auto;` : "height: 64px;\n          width: auto;"}
          max-width: 100%;
        }
        .band {
          color: var(--matched-nav-text);
          background-color: var(--matched-nav-bg);
        }
        .band site-top-menu {
          --site-top-menu-link-color: var(--matched-nav-text);
          --site-top-menu-link-color-hover: var(--matched-nav-text);
          --site-top-menu-link-active-color: var(--matched-nav-text);
        }
                /* the menu's buttons take the page's type, not the browser's */
        site-top-menu::part(button) {
          font-family: var(--homage-font-body);
          font-size: var(--ddd-font-size-4xs);
          font-weight: var(--ddd-font-weight-medium);
          padding: var(--ddd-spacing-2) var(--ddd-spacing-3);
        }
                /* the header keeps its colours in dark mode, so what is on it does too */
        :host .bar .reading-settings-btn {
          color: var(--homage-header-text);
        }
        main.inner {
          padding-top: var(--ddd-spacing-8);
          padding-bottom: var(--ddd-spacing-8);
        }
        .bar {
          justify-content: space-between;
        }
${
  sticky
    ? `        :host([sticky-header]) .header {
          position: static;
        }
        /* on a small screen it would cover too much of the page */
        @media (min-width: 900px) and (min-height: 600px) {
          :host([sticky-header]) header {
            position: sticky;
            top: var(--homage-top);
            z-index: 2;
          }
        }
`
    : ""
}${
    has("header") && !side
      ? `        .above {
          color: var(--homage-header-text);
          background-color: var(--homage-header-bg);
          color-scheme: ${modeOf(onHeader)};
          font-size: var(--ddd-font-size-4xs);
          text-align: end;
        }
        .above site-region:not([empty]) {
          display: block;
          padding: var(--ddd-spacing-2) 0;
        }
`
      : ""
  }${
    sides.length && !side
      ? `        /* what counts is the room the page has, which a setting can make small on a wide screen too */
        main.inner {
          container-type: inline-size;
        }
        .columns {
          display: flex;
          align-items: flex-start;
          gap: var(--ddd-spacing-10);
        }
        .columns .page {
          flex: 1 1 0;
          min-width: 0;
        }
        .columns .side {
          flex: 0 0 260px;
          min-width: 0;
          box-sizing: border-box;
        }
        /* before the page for the eye, after it for a keyboard and a small screen: the page comes first */
        .columns .first {
          order: -1;
        }
        /* nothing in it and nobody here to put something there: no column */
        .columns .side:has(site-region[empty]:not([available])) {
          display: none;
        }
        @container (max-width: 940px) {
          .columns {
            display: block;
          }
          .columns .side {
            margin-top: var(--ddd-spacing-8);
          }
        }
`
      : ""
  }${
    sides.length && side
      ? `        .sidebar site-region {
          color: inherit;
          color-scheme: ${modeOf(onNav)};
        }
        .sidebar site-region :is(p, li, a, h2, h3, h4) {
          color: inherit;
        }
        .sidebar site-region :is(p, li, a) {
          font-size: var(--ddd-font-size-4xs);
        }
        /* on a small screen they fold away with the menu, so the page is the first thing there */
        @media (max-width: 900px) {
          :host(:not([menu-open])) .sidebar site-region {
            display: none;
          }
        }
`
      : ""
  }${
    regions.length
      ? `        /* words in a region are the site's own: links and headings look as they do on its pages */
        main site-region a {
          color: light-dark(${link || text}, var(--ddd-theme-default-linkLight));
        }
        main site-region :is(h2, h3, h4) {
          color: light-dark(${heading}, var(--ddd-theme-default-white));
          font-family: var(--homage-font-heading);
        }
        /* a link among other words is told by more than its colour */
        site-region[name] .site-region-wrapper p a[href] {
          text-decoration: underline;
        }
        :is(.side, .sidebar, footer) site-region :is(h2, h3, h4) {
          margin-top: 0;
          font-size: var(--ddd-font-size-s);
        }
        :is(footer, footer ~ *) :is(p, li, a),
        .foot-text {
          font-size: var(--ddd-font-size-4xs);
        }
`
      : ""
  }${
    has("header")
      ? `        /* a list over the page is a row of links, with room enough to press each */
        site-region[name="header"] :is(p, ul, li) {
          margin: 0;
          padding: 0;
        }
        site-region[name="header"] :is(p, li, a) {
          font-size: var(--ddd-font-size-4xs);
        }
        site-region[name="header"] ul {
          display: flex;
          flex-flow: row wrap;
          ${side ? "" : "justify-content: flex-end;\n          "}gap: var(--ddd-spacing-1) var(--ddd-spacing-4);
          list-style: none;
        }
        site-region[name="header"] li::before,
        site-region[name="header"] li::marker {
          content: none;
        }
        site-region[name="header"] li a {
          display: inline-block;
          padding: var(--ddd-spacing-1) 0;
        }${
          side
            ? ""
            : `
        .above site-region a {
          color: inherit;
        }`
        }
`
      : ""
  }        .foot {
          margin-top: var(--ddd-spacing-12);
          padding: var(--ddd-spacing-10) 0;
          color: var(--matched-footer-text);
          background-color: var(--matched-footer-bg);
          /* the band is one colour in both modes, so what stands on it is too */
          color-scheme: ${modeOf(onFooter)};${
            button
              ? `
          --ddd-palette-accent: ${button};
          --ddd-palette-accent-ink: ${readableOn(button, c.onButton)};`
              : ""
          }
        }
        .foot .site-footer {
          margin: 0;
          padding: 0;
          border: 0;
          color: inherit;
        }
        .foot a,
        .foot site-region,
        .foot :is(h2, h3, h4) {
          color: inherit;
        }
        .foot :is(p, li, a) {
          font-family: var(--homage-font-body);
          font-size: var(--ddd-font-size-4xs);
          line-height: var(--ddd-lh-150);
        }
        .foot a {
          font-weight: var(--ddd-font-weight-regular);
        }
        .foot strong a {
          font-weight: var(--ddd-font-weight-bold);
        }
        .foot ul {
          margin: 0;
          padding: 0;
          list-style: none;
        }
        .foot li {
          margin: 0 0 var(--ddd-spacing-2);
        }
        .foot grid-plate {
          --grid-plate-item-margin: 0 0 var(--ddd-spacing-3);
          --grid-plate-item-padding: 0 var(--ddd-spacing-4) 0 0;
        }
      \`,
    ];
  }

  renderIdentity() {
    return LOGO
      ? html\`<a class="logo" href="home" part="logo"
          ><img src="\${LOGO}" alt="\${LOGO_ALT || this.siteTitle}"
        /></a>\`
      : html\`<site-title
          ?disabled="\${this.editMode}"
          part="site-title"
        ></site-title>\`;
  }
${
  has("contentTop") || has("contentBottom")
    ? `
  renderContent() {
    return html\`
      ${has("contentTop") ? `${region("contentTop")}\n      ` : ""}\${super.renderContent()}${has("contentBottom") ? `\n      ${region("contentBottom")}` : ""}
    \`;
  }
`
    : ""
}${
    has("footerSecondary") || Object.hasOwn(settings, "footerText")
      ? `
  renderFooter() {
    return html\`
      \${super.renderFooter()}${has("footerSecondary") ? `\n      ${region("footerSecondary")}` : ""}${
        Object.hasOwn(settings, "footerText")
          ? `
      \${this._footerText
        ? html\`<p class="foot-text">\${this._footerText}</p>\`
        : ""}`
          : ""
      }
    \`;
  }
`
      : ""
  }${
    side && has("header")
      ? `
  renderPageHead() {
    return html\`
      ${region("header")}
      \${super.renderPageHead()}
    \`;
  }
`
      : ""
  }${
    side && sides.length
      ? `
  renderTools() {
    return html\`
      ${sides.map(region).join("\n      ")}
      \${super.renderTools()}
    \`;
  }
`
      : ""
  }${
    side
      ? ""
      : `
  render() {
    return html\`
      <a class="skip-link" href="#contentcontainer">\${this.t.skipToContent}</a>
      <div id="haxcms-theme-top"></div>
      <header part="header">${
        has("header")
          ? `
        <div class="above">
          <div class="inner">${region("header")}</div>
        </div>`
          : ""
      }
        <div class="header">
          <div class="inner bar">\${this.renderIdentity()} \${this.renderTools()}</div>
        </div>
        <div class="band">
          <nav class="inner" aria-label="\${this.t.siteNavigation}">
            <site-top-menu indicator="none" part="site-menu"></site-top-menu>
          </nav>
        </div>
      </header>
      <main class="inner haxcms-reading-page">
${
  sides.length
    ? `        <div class="columns">
          <div class="page">
            \${this.renderPageHead()} \${this.renderContent()}
            \${this.renderPageFoot()}
          </div>${sides
            .map(
              (x) => `
          <div class="side ${x === "sidebarFirst" ? "first" : "second"}">
            ${region(x)}
          </div>`,
            )
            .join("")}
        </div>`
    : `        \${this.renderPageHead()} \${this.renderContent()}
        \${this.renderPageFoot()}`
}
      </main>
      <div class="foot">
        <div class="inner">${hasFooter ? "" : "${this.siteTitle} "}\${this.renderFooter()}</div>
      </div>
    \`;
  }
`
  }}
globalThis.customElements.define(${className}.tag, ${className});
export { ${className} };
`;
}
