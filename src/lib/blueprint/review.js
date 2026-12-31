// What to fix or look at when a site moves: `hax blueprint scan <url> --review`.
//
// The pages a scan read, cut down to their bodies, go through the analyzer behind HAX's own Reports, so a site is
// held to the same rules before it moves and after. On top of that comes what only matters to a move: forms to
// rebuild, embeds, copies of the same page, pages nobody has touched in years.
//
// No model is called. Each finding says what it needs:
//   auto    a script can do it during the move (alt text this site already wrote for the same picture)
//   write   something is missing that no script can know: a person writes it, or a model drafts it and a person agrees
//   look    probably fine, worth a glance (alt text of two words, which is right for a portrait)
import { find, htmlOf, selectAll, selectOne, textOf } from "./html.js";
import { analyzerFolder, runWorker } from "../site-report.js";

export const STALE_YEARS = 3;
const YEAR = 365.25 * 24 * 60 * 60 * 1000;
const attr = (n, name) => (n.attrs.get(name) || "").trim();
const absolute = (value, base) => {
  try {
    return new URL(value, base).href;
  } catch {
    return "";
  }
};

/**
 * Where a picture really is. A page that loads its pictures late keeps the address beside a stand-in, and Wix sends
 * a small blurred copy first: the original is at the front of the same address.
 */
export function pictureOf(img, base) {
  const src = attr(img, "src");
  const late =
    attr(img, "data-src") ||
    attr(img, "data-lazy-src") ||
    attr(img, "data-original");
  const first = (attr(img, "srcset") || attr(img, "data-srcset")).split(
    /[\s,]+/,
  )[0];
  const at = [late, src, first].find((x) => x && !x.startsWith("data:"));
  return at
    ? absolute(at, base)
        .replace(
          // Wix serves a picture cut to the size of its box here and the upload itself, however big, without this
          /^(https:\/\/static\.wixstatic\.com\/media\/([^/]+\.(?:png|jpe?g|webp)))\/v1\/.*$/i,
          "$1/v1/fit/w_2000,h_2000,q_85/$2",
        )
        .replace(
          /^(https:\/\/static\.wixstatic\.com\/media\/[^/]+)\/v1\/(?!fit\/w_2000,).*$/,
          "$1",
        )
    : "";
}
// one picture is served in many sizes: the same file name in the same folder, less the size and the query
export const samePicture = (src) =>
  src.replace(/[?#].*$/, "").replace(/-\d+x\d+(?=\.\w+$)/, "");

/** The label a person sees for a form field. */
function labelOf(form, field) {
  const id = attr(field, "id");
  const wrap = find(form, (n) => n.tag === "label").find(
    (l) =>
      (id && attr(l, "for") === id) || find(l, (n) => n === field).length > 0,
  );
  const inside = new Set(
    wrap ? find(wrap, (n) => /^(select|textarea|option)$/.test(n.tag)) : [],
  );
  return (
    (wrap && textOf(wrap, inside)) ||
    attr(field, "aria-label") ||
    attr(field, "placeholder")
  );
}
/**
 * A form as a list of fields to rebuild. Only what a visitor is asked is kept: never a value, and never a hidden
 * field, which is where tokens live.
 */
export function formOf(form, base) {
  const fields = [];
  const groups = new Map();
  for (const n of find(form, (x) => /^(input|select|textarea)$/.test(x.tag))) {
    const type = (
      n.tag === "input" ? attr(n, "type") || "text" : n.tag
    ).toLowerCase();
    if (/^(hidden|submit|button|image|reset)$/.test(type)) continue;
    const label = labelOf(form, n);
    // a trap for spam programs, which people are told to leave empty
    if (/^(please )?leave this field (blank|empty)/i.test(label)) continue;
    const name = attr(n, "name") || attr(n, "id");
    const required =
      n.attrs.has("required") || attr(n, "aria-required") === "true";
    // boxes and buttons that share a name are one question with several answers
    if (/^(radio|checkbox)$/.test(type) && name) {
      const group = groups.get(name);
      if (group) {
        group.options.push(label);
        group.required = group.required || required;
        continue;
      }
      let box = n.parent;
      while (box && box !== form && box.tag !== "fieldset") box = box.parent;
      const legend =
        box && box.tag === "fieldset"
          ? find(box, (x) => x.tag === "legend")[0]
          : null;
      const field = {
        name,
        type,
        label: legend ? textOf(legend) : "",
        required,
        options: [label],
      };
      groups.set(name, field);
      fields.push(field);
      continue;
    }
    fields.push({
      name,
      type,
      label,
      required,
      ...(n.tag === "select"
        ? {
            options: find(n, (o) => o.tag === "option").map((o) => textOf(o)),
          }
        : {}),
    });
  }
  // a box on its own is its own question
  for (const f of groups.values())
    if (f.options.length === 1 && !f.label) {
      f.label = f.options[0];
      delete f.options;
    }
  const to = absolute(attr(form, "action") || base, base);
  return {
    // a form that only asks for a page narrows a list; one that posts sends something somewhere
    kind: /^post$/i.test(attr(form, "method")) ? "form" : "filter",
    // the address without its query, which can carry a visitor's or a session's own values
    sendsTo: to.replace(/[?#].*$/, ""),
    method: (attr(form, "method") || "get").toLowerCase(),
    fields,
  };
}
const isSearch = (form, f) =>
  attr(form, "role") === "search" ||
  (f.fields.length === 1 &&
    (f.fields[0].type === "search" ||
      /^(q|s|query|search|keys|keyword)s?$/i.test(f.fields[0].name) ||
      /search/i.test(f.fields[0].label)));

/** When a page says it last changed (ms), or null. */
function changedAt(page) {
  const meta = find(
    page.root,
    (n) =>
      n.tag === "meta" &&
      /^(article:modified_time|og:updated_time|last-modified|dcterms\.modified|date\.modified)$/i.test(
        attr(n, "property") || attr(n, "name") || attr(n, "http-equiv"),
      ),
  )[0];
  const at = meta ? Date.parse(attr(meta, "content")) : NaN;
  return Number.isFinite(at) ? at : null;
}

/**
 * Review a scanned site. `pages` is [{ page, body, title }]: a page as the scan read it, its template's blueprint,
 * and the title the blueprint gives it. Pages of a template with no answer are left out by the caller.
 */
export async function reviewSite(pages, { now = Date.now() } = {}) {
  const folder = analyzerFolder();
  const items = [];
  const forms = new Map();
  const embeds = new Map();
  const copies = new Map();
  const captions = new Map();
  const stale = [];
  for (const { page, blueprint, title } of pages) {
    const body = selectOne(page.root, blueprint.body);
    if (!body) continue;
    const without = new Set(
      (blueprint.drop || []).flatMap((s) => selectAll(page.root, s)),
    );
    // the plain copy of a picture that is loaded late is the same picture again
    for (const n of find(body, (x) => x.tag === "noscript"))
      if (find(n, (x) => x.tag === "img").length) without.add(n);
    const kept = (n) => {
      for (let x = n; x && x !== body; x = x.parent)
        if (without.has(x)) return false;
      return true;
    };
    const mine = (test) => find(body, test).filter(kept);
    for (const f of mine((n) => n.tag === "figure")) {
      const words = find(f, (n) => n.tag === "figcaption").map((n) =>
        textOf(n),
      )[0];
      const imgs = find(f, (n) => n.tag === "img");
      if (words && imgs.length === 1)
        captions.set(`${page.url}\n${pictureOf(imgs[0], page.url)}`, words);
    }
    for (const n of mine((x) => x.tag === "form")) {
      const f = formOf(n, page.url);
      if (!f.fields.length || isSearch(n, f)) continue;
      const key = JSON.stringify([f.method, f.fields]);
      if (!forms.has(key)) forms.set(key, { ...f, pages: [] });
      const seen = forms.get(key).pages;
      if (!seen.includes(page.url)) seen.push(page.url);
    }
    for (const n of mine((x) => x.tag === "iframe")) {
      const src = absolute(attr(n, "src") || attr(n, "data-src"), page.url);
      const host = src.startsWith("http") ? new URL(src).host : "";
      if (!host) continue;
      if (!embeds.has(host)) embeds.set(host, new Set());
      embeds.get(host).add(page.url);
    }
    const words = textOf(body, without);
    if (words.length >= 200) {
      if (!copies.has(words)) copies.set(words, []);
      copies.get(words).push(page.url);
    }
    const at = changedAt(page);
    if (at !== null && now - at > STALE_YEARS * YEAR)
      stale.push({
        url: page.url,
        changed: new Date(at).toISOString().slice(0, 10),
      });
    items.push({
      url: page.url,
      html: htmlOf(body, {
        without,
        attr: (n, name, v) =>
          n.tag === "img" && name === "src" ? pictureOf(n, page.url) : v,
      }),
      title,
    });
  }
  const report = {
    pages: items.length,
    forms: [...forms.values()],
    embeds: [...embeds]
      .map(([host, on]) => ({ host, pages: on.size }))
      .sort((a, b) => b.pages - a.pages || (a.host < b.host ? -1 : 1)),
    copies: [...copies.values()].filter((x) => x.length > 1),
    stale,
  };
  // a CLI installed without the front end's build has no analyzer; the rest still stands
  if (!folder || !items.length) return { ...report, checked: false };
  const { results } = await runWorker({
    folder,
    pages: items.map((x, i) => ({
      html: x.html,
      item: {
        id: `p${i}`,
        slug: x.url,
        title: x.title,
        parent: null,
        order: i,
        indent: 0,
        location: `p${i}`,
        metadata: { published: true },
      },
    })),
    manifest: { title: "", items: [], metadata: {} },
    settings: {},
    options: {
      now,
      scope: { mode: "site", rootId: null },
      extras: {},
      regions: {},
    },
  });
  return { ...report, checked: true, ...fromAnalyzer(results, captions) };
}

/** What of the analyzer's results holds for pages that are not in HAX yet, and what each picture needs. */
function fromAnalyzer(results, captions) {
  const a11y = results.accessibility;
  // what this site wrote for the same picture somewhere else, the most used wording first
  const known = new Map();
  for (const r of a11y.altRows)
    if (r.src && r.alt && r.status === "ok") {
      const key = samePicture(r.src);
      if (!known.has(key)) known.set(key, new Map());
      const said = known.get(key);
      said.set(r.alt, (said.get(r.alt) || 0) + 1);
    }
  const best = (src) =>
    [...(known.get(samePicture(src)) || [])].sort(
      (a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1),
    )[0]?.[0];
  const pictures = new Map();
  for (const r of a11y.altRows) {
    if (r.status === "ok") continue;
    const key = `${samePicture(r.src || "")}\n${r.alt ?? ""}`;
    if (!pictures.has(key)) {
      const same = r.src ? best(r.src) : undefined;
      const needs = r.status !== "fix" ? "look" : same ? "auto" : "write";
      const caption = captions.get(`${r.slug}\n${r.src}`);
      pictures.set(key, {
        src: r.src || "",
        alt: r.alt,
        reason: r.reasonText || r.reason,
        needs,
        // a caption is a start for whoever writes the text, not the text: it rarely says what is in the picture
        ...(needs === "auto" ? { use: same } : caption ? { caption } : {}),
        pages: [],
      });
    }
    const on = pictures.get(key).pages;
    if (!on.includes(r.slug)) on.push(r.slug);
  }
  // a page's own <h1> is its title, which HAX prints itself: the move takes it out. A skipped level stays to be judged
  const skips = a11y.headingErrors
    .map((r) => ({
      url: r.slug,
      problems: r.chips.filter((c) => c.includes("→")),
    }))
    .filter((r) => r.problems.length);
  const vague = new Map();
  for (const p of results.links.findings)
    if (p.code === "vagueText") {
      const page = p.slug;
      vague.set(page, (vague.get(page) || 0) + 1);
    }
  return {
    pictures: {
      total: a11y.altRows.length,
      ok: a11y.altRows.filter((r) => r.status === "ok").length,
      list: [...pictures.values()].sort(
        (a, b) => b.pages.length - a.pages.length || (a.src < b.src ? -1 : 1),
      ),
    },
    skippedHeadings: skips,
    vagueLinks: [...vague].map(([url, count]) => ({ url, count })),
    untitledEmbeds: a11y.kpis.untitledIframes,
    videosWithoutCaptions: a11y.kpis.videosWithoutTrack,
  };
}

/** A review as numbers, for a list of sites. */
export function reviewCounts(r) {
  const pictures = r.pictures?.list || [];
  const need = (what) => pictures.filter((p) => p.needs === what).length;
  return {
    altAuto: need("auto"),
    altWrite: need("write"),
    altLook: need("look"),
    skippedHeadings: r.skippedHeadings?.length || 0,
    vagueLinks: (r.vagueLinks || []).reduce((n, x) => n + x.count, 0),
    untitledEmbeds: r.untitledEmbeds || 0,
    videosWithoutCaptions: r.videosWithoutCaptions || 0,
    forms: r.forms.filter((f) => f.kind === "form").length,
    filters: r.forms.filter((f) => f.kind === "filter").length,
    embedHosts: r.embeds.length,
    copies: r.copies.length,
    stale: r.stale.length,
  };
}
