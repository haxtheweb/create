// The parts a page is built from, told by the names its platform stamps on them.
//
// A body selector belongs to one site: the next site on the same platform calls its container something else. The
// parts inside it do not. Every Squarespace image is a sqs-block-image and every WordPress quote a wp-block-quote,
// whoever made the site, and a Drupal site names its own kinds in a fixed way (paragraph--type--accordion). So this
// is where what was learned from one site holds for the next, and it is the list a conversion works from: what each
// part is decides what it becomes.
//
// A scheme says which class names are parts and gives each a bare name. What a name means comes from the
// platform's own list, or from the words in it.
import { find, selectAll, selectOne, textOf } from "./html.js";

// [kind, the words that say so], first match wins. A name is matched word by word: news-carousel is a carousel
const WORDS = [
  ["accordion", "accordion collapsible collapse faq toggle details"],
  ["tabs", "tab tabs tabbed"],
  ["carousel", "carousel slider slideshow slides marquee"],
  ["gallery", "gallery mosaic lightbox"],
  ["hero", "hero jumbotron antihero banner"],
  ["quote", "quote pullquote blockquote testimonial"],
  ["video", "video videos youtube vimeo"],
  ["audio", "audio podcast"],
  ["map", "map"],
  ["form", "form newsletter subscribe signup contact login"],
  ["code", "code preformatted"],
  ["divider", "divider separator horizontalrule rule line"],
  ["space", "spacer space"],
  ["social", "social socialaccountlinks share sharing"],
  ["button", "button buttons btn cta"],
  ["callout", "admonition callout alert notice"],
  ["stats", "stats stat statistics facts figures counter number"],
  ["table", "table"],
  ["file", "file pdf download downloads"],
  ["embed", "embed iframe instagram twitter"],
  [
    "listing",
    "query listing repeater views news events posts articles directory feed latest aggregator items",
  ],
  ["card", "card cards promo blurb preview teaser bookmark summaries"],
  ["image", "image images photo picture cover"],
  ["byline", "author date writtenby published"],
  ["heading", "heading title header"],
  ["text", "text paragraph markdown rich list description excerpt intro"],
  ["navigation", "nav navigation menu breadcrumb breadcrumbs toc links"],
  [
    "layout",
    "columns column group section container row grid box layout inner strip page width float content block",
  ],
].map(([kind, words]) => [kind, new Set(words.split(" "))]);

/**
 * What a part is, by the words in its name; "" when none of them says. The rest of a page is plain HTML, which needs
 * no name to be read: a low share of words in named parts is a plain site, not a failure.
 */
export function kindOf(name) {
  const said = name.toLowerCase().split(/[^a-z]+/);
  for (const [kind, words] of WORDS)
    if (said.some((w) => words.has(w))) return kind;
  return "";
}

// names: [pattern whose first group is the part's name]; kinds: what names mean here when their words say otherwise;
// only: class names that are parts as they stand
const WORDPRESS = {
  names: [
    /^wp-block-([a-z][a-z0-9-]*)$/,
    /^elementor-widget-([a-z][a-z-]*)$/,
    /^et_pb_(text|image|blurb|button|cta|divider|testimonial|gallery|video|audio|slider|accordion|toggle|tabs|code|map|contact_form|fullwidth_header|blog|number_counter|team_member|social_media_follow)$/,
  ],
  skip: /-is-layout-|^(post-content|post|element)$/,
  kinds: {
    paragraph: "text",
    freeform: "text",
    "post-template": "listing",
    "query-pagination": "navigation",
    "media-text": "card",
    icon: "image",
    "text-editor": "text",
    toggle: "accordion",
    html: "embed",
    shortcode: "embed",
    blog: "listing",
    team_member: "card",
    fullwidth_header: "hero",
  },
};
const SCHEMES = {
  wordpress: WORDPRESS,
  drupal: {
    names: [
      /^paragraph--type--([a-z0-9][\w-]*)$/,
      /^media--type-([a-z0-9][\w-]*)$/,
    ],
    only: { "views-element-container": "listing", webform: "form" },
  },
  squarespace: {
    names: [/^sqs-block-([a-z]+)$/],
    skip: /^content$/,
    // its html block is the rich text one; what other tools call html is its code block
    kinds: { html: "text", code: "embed", search: "form", summary: "listing" },
  },
  webflow: {
    names: [],
    only: {
      "w-richtext": "text",
      "w-dyn-list": "listing",
      "w-form": "form",
      "w-button": "button",
      "w-embed": "embed",
      "w-slider": "carousel",
      "w-tabs": "tabs",
      "w-lightbox": "gallery",
      "w-video": "video",
      "w-background-video": "video",
      "w-dropdown": "accordion",
      "w-widget-map": "map",
      "w-row": "layout",
      "w-layout-grid": "layout",
      "w-layout-layout": "layout",
      "w-commerce-commerceaddtocartform": "shop",
    },
  },
  wix: {
    names: [/^wixui-([a-z]+(?:-[a-z]+)*)$/],
    kinds: { "vector-image": "image", "multi-state-box": "tabs" },
  },
  ghost: {
    names: [/^kg-([a-z]+)-card$/],
    kinds: { html: "embed", product: "card" },
  },
  aem: {
    names: [/^cmp-([a-z]+(?:-[a-z]+)*)$/],
    kinds: { experiencefragment: "layout", teaser: "card" },
  },
  docusaurus: {
    names: [],
    only: {
      "theme-admonition": "callout",
      "theme-code-block": "code",
      "theme-tabs-container": "tabs",
      "theme-doc-card-container": "card",
    },
  },
  mkdocs: {
    names: [],
    only: {
      admonition: "callout",
      "tabbed-set": "tabs",
      highlight: "code",
      "md-post": "listing",
    },
  },
  sharepoint: {
    names: [],
    only: {
      "ms-rtestate-field": "text",
      "ms-listviewtable": "table",
      "ms-rte-wpbox": "embed",
      "ms-webpartzone-cell": "layout",
    },
  },
  joomla: {
    names: [/^mod-([a-z]+(?:-[a-z]+)*)$/, /^com-([a-z]+-category(?:-blog)?)$/],
    kinds: {
      custom: "text",
      "content-category": "listing",
      "content-category-blog": "listing",
      "contact-category": "listing",
    },
  },
  godaddy: {
    names: [/^widget-([a-z]+)$/],
    kinds: {
      header: "navigation",
      footer: "layout",
      content: "text",
      about: "text",
      introduction: "text",
      html: "embed",
      messaging: "form",
      membership: "account",
      shop: "shop",
    },
  },
  // the same meaningless names on every site it makes, told by what they hold
  "google-sites": {
    names: [],
    only: { mGzaTb: "text", t3iYD: "image", yaqOZd: "layout" },
  },
  blogger: { names: [], only: { "post-body": "text" } },
  shopify: { names: [], only: { rte: "text", "shopify-section": "layout" } },
  jekyll: { names: [], only: { "highlighter-rouge": "code" } },
  hugo: { names: [], only: { highlight: "code" } },
};
// a site nobody has a scheme for often has one of its own, on one of these words
const OWN = {
  names: [
    /^(?:component|block|module|widget|paragraph|element|cmp)-([a-z][a-z-]*[a-z])$/,
  ],
};
const OWN_NEEDS = 4;
/** Every kind a part can be said to be. */
export const PART_KINDS = [
  ...WORDS.map(([kind]) => kind),
  "account",
  "shop",
].sort();

const classes = (n) =>
  (n.attrs.get("class") || "").split(/\s+/).filter(Boolean);
/**
 * The part an element is, { name, kind, by }, or null. `by` is "platform", "words" or "answer"; a kind of "" is
 * unknown. `answers` is what someone said a name is, { name: kind }, and it goes before what is known here.
 */
export function partOf(node, scheme, answers = {}) {
  const names = classes(node);
  for (const c of names)
    if (Object.hasOwn(answers, c) && answers[c])
      return { name: c, kind: answers[c], by: "answer" };
  for (const c of names) {
    if (scheme.only && Object.hasOwn(scheme.only, c))
      return { name: c, kind: scheme.only[c], by: "platform" };
    for (const p of scheme.names) {
      const m = p.exec(c);
      if (!m || (scheme.skip && scheme.skip.test(m[1]))) continue;
      return scheme.kinds && Object.hasOwn(scheme.kinds, m[1])
        ? { name: c, kind: scheme.kinds[m[1]], by: "platform" }
        : { name: c, kind: kindOf(m[1]), by: "words" };
    }
  }
  return null;
}

/**
 * The parts in a site's bodies. `pages` is [{ page, blueprint }], pages whose template has an answer. Returns
 * { scheme, covered, list }: whose names these are ("platform", "own" or ""), the share of the bodies' words that
 * stands in a part whose kind is known, and each part with how often it is used and on how many pages.
 */
export function partsOf(pages, platform, answers = {}) {
  const count = (scheme) => {
    const list = new Map();
    let words = 0;
    let known = 0;
    for (const { page, blueprint } of pages) {
      const body = selectOne(page.root, blueprint.body);
      if (!body) continue;
      const without = new Set(
        (blueprint.drop || []).flatMap((s) => selectAll(page.root, s)),
      );
      words += textOf(body, without).length;
      const on = new Set();
      const go = (n, inside) => {
        for (const c of n.children) {
          if (typeof c === "string" || without.has(c)) continue;
          const part = partOf(c, scheme, answers);
          let within = inside;
          if (part) {
            if (!list.has(part.name))
              list.set(part.name, { ...part, uses: 0, pages: 0 });
            const p = list.get(part.name);
            p.uses++;
            if (!on.has(part.name)) p.pages++;
            on.add(part.name);
            if (!inside && part.kind && part.kind !== "layout") {
              known += textOf(c, without).length;
              within = true;
            }
          }
          go(c, within);
        }
      };
      go(body, false);
    }
    return {
      covered: words ? Math.round((known / words) * 100) / 100 : 0,
      list: [...list.values()].sort(
        (a, b) =>
          b.pages - a.pages || b.uses - a.uses || (a.name < b.name ? -1 : 1),
      ),
    };
  };
  if (Object.hasOwn(SCHEMES, platform)) {
    const found = count(SCHEMES[platform]);
    if (found.list.length) return { scheme: "platform", ...found };
  }
  const own = count(OWN);
  return own.list.filter((p) => p.pages > 1).length >= OWN_NEEDS
    ? { scheme: "own", ...own }
    : { scheme: "", covered: 0, list: [] };
}

/** The scheme that tells a site's parts: its platform's, its own where it has one, or one that finds none. */
export function schemeFor(pages, platform) {
  const { scheme } = partsOf(pages, platform);
  if (scheme === "platform") return SCHEMES[platform];
  return scheme === "own" ? OWN : { names: [] };
}

// what a CSS toolkit names, not the people who built the site: two sites share these by using the same toolkit
const TOOLKIT =
  /^(text|bg|font|border|flex|grid|items|justify|leading|tracking|rounded|inline|overflow|object|align|space|gap|min|max|top|left|right|bottom|inset|z|w|h|d|p[xytblrse]?|m[xytblrse]?|col|row|order|offset|btn|card|nav|navbar|table|list|form|input|modal|dropdown|breadcrumb|badge|alert|accordion|carousel|tab|page|pagination|container|sr|screen|visually|fa[bsrl]?|icon|shadow|transition|duration|ease|animate|group|peer|divide|ring|opacity|whitespace|break|cursor|pointer|select|underline|no|not|has|is|js|swiper|slick|slide|size|wp|aligncenter|attachment|embed|ratio|position|float|clear|hidden|block-|theme-cache)([-_]|$)/;
// platforms that bring the design along: two sites with the same names there say nothing about who made them
const MADE_ALIKE = new Set(
  "wix squarespace godaddy google-sites sharepoint docusaurus mkdocs webflow blogger ghost".split(
    " ",
  ),
);
/** The class names that are this site's builders' own, or null where the platform brings the design. */
export function ownNames(pages, platform) {
  if (MADE_ALIKE.has(platform)) return null;
  const scheme = Object.hasOwn(SCHEMES, platform) ? SCHEMES[platform] : null;
  const on = new Map();
  for (const { page, blueprint } of pages) {
    const body = selectOne(page.root, blueprint.body);
    if (!body) continue;
    const here = new Set(find(body, () => true).flatMap(classes));
    for (const c of here) on.set(c, (on.get(c) || 0) + 1);
  }
  const names = new Set();
  for (const [c, n] of on)
    if (
      (n > 1 || pages.length < 4) &&
      /^[a-z]+(?:[-_]+[a-z]+)+$/i.test(c) &&
      !TOOLKIT.test(c) &&
      !(scheme && partOf({ attrs: new Map([["class", c]]) }, scheme)) &&
      !/^(wp-|et_|elementor|views?-|js-|field-|sqs-|w-)/.test(c)
    )
      names.add(c);
  return names;
}

/**
 * Sites built from the same parts: [{ sites, shared, share, names }]. `sites` is [{ url, names }]. One team's
 * component library shows up here whatever each site's platform says, and what is worked out for one of them holds
 * for the others.
 */
export function families(sites, { least = 20, share = 0.4 } = {}) {
  const found = [];
  for (let i = 0; i < sites.length; i++)
    for (let j = i + 1; j < sites.length; j++) {
      const [a, b] = [sites[i], sites[j]];
      if (!a.names || !b.names) continue;
      if (new URL(a.url).host === new URL(b.url).host) continue;
      const both = [...a.names].filter((c) => b.names.has(c));
      const part = both.length / Math.min(a.names.size, b.names.size);
      if (both.length >= least && part >= share)
        found.push({
          sites: [a.url, b.url],
          shared: both.length,
          share: Math.round(part * 100) / 100,
          names: both.sort(),
        });
    }
  return found.sort((a, b) => b.shared - a.shared);
}
