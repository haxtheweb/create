// `hax blueprint`: work out how a website is built, so its pages can be read by script instead of by a model.
//
//   hax blueprint scan https://example.edu                  # templates, how each was worked out, what is left for a model
//   hax blueprint scan https://example.edu --save lib.json  # and store its templates as blueprints
//   hax blueprint seed src/lib/blueprint/seed-sites.json    # scan a list of sites, saving as it goes
//   hax blueprint seed sites.json --cache pages             # keep what was read, so the next run reads no site twice
//   hax blueprint scan https://example.edu --review         # and what to fix or look at when the site moves
//
// Nothing here calls a model. The brief a scan prints for a template it is unsure of is what to hand to one.
//
// An address with a path (example.edu/president) is scanned as a site of its own, under that path. A seed run starts
// its --save file over, so that a blueprint a site is said to know came from another site on the list.

import * as fs from "node:fs";
import * as os from "node:os";
import { execFile } from "node:child_process";
import * as path from "node:path";
import * as zlib from "node:zlib";
import * as safeFetchLib from "@haxtheweb/haxcms-nodejs/dist/lib/safeFetch.js";
import * as haxcmsLib from "@haxtheweb/haxcms-nodejs/dist/lib/HAXCMS.js";
import HAXCMSFile from "@haxtheweb/haxcms-nodejs/dist/lib/HAXCMSFile.js";
import stageRemote from "@haxtheweb/haxcms-nodejs/dist/lib/stageRemoteFile.js";
import EntityRegistry from "@haxtheweb/haxcms-nodejs/dist/lib/EntityRegistry.js";
import JosIndexStorage from "@haxtheweb/haxcms-nodejs/dist/lib/JosIndexStorage.js";
import { t } from "../i18n.js";
import { crawl, AGENT, readSheets } from "../blueprint/crawl.js";
import {
  analyze,
  pageTitle,
  takenFrom,
  toBlueprint,
  worthKeeping,
} from "../blueprint/fingerprint.js";
import { convertSite } from "../blueprint/convert.js";
import { cascade } from "../blueprint/css.js";
import { closingOf, readDesign } from "../blueprint/design.js";
import { checkDesign, themeFor } from "../blueprint/theme.js";
import {
  bringFiles,
  filesIn,
  withFiles,
  withoutLost,
} from "../blueprint/files.js";
import { find, textOf } from "../blueprint/html.js";
import { families, ownNames, PART_KINDS, partsOf } from "../blueprint/parts.js";
import { reviewCounts, reviewSite, STALE_YEARS } from "../blueprint/review.js";
import { progress } from "./blueprint-progress.js";
import shipped from "../blueprint/library.json" with { type: "json" };

const safeFetch = safeFetchLib.safeFetch || safeFetchLib.default?.safeFetch;

export class BlueprintError extends Error {}
export const BLUEPRINT_ACTIONS = ["scan", "convert", "seed", "batch"];

// a rough count, the same rule for both sides of the comparison: four characters to a token
const tokens = (chars) => Math.ceil(chars / 4);

const PAGE_BYTES = 5 * 1024 * 1024;
/** The words of an answer. Some servers send a compressed page without saying that it is one. */
export function readable(bytes, type) {
  // Security: what comes out is held to a size too, so a small file cannot fill the memory
  const most = { maxOutputLength: PAGE_BYTES * 4 };
  const ways =
    bytes[0] === 0x1f && bytes[1] === 0x8b
      ? [zlib.gunzipSync]
      : garbled(bytes.toString("utf8", 0, 2000))
        ? [zlib.brotliDecompressSync]
        : [];
  for (const way of ways)
    try {
      bytes = way(bytes, most);
      break;
    } catch {
      // it was not that one
    }
  const charset = /charset=["']?([\w-]+)/i.exec(type || "");
  try {
    return new TextDecoder(charset ? charset[1] : "utf-8").decode(bytes);
  } catch {
    return bytes.toString("utf8");
  }
}
/** Whether words are what a compressed page looks like when it is read as if it were not. */
function garbled(text) {
  const start = String(text || "").slice(0, 2000);
  return start.split("\ufffd").length - 1 > start.length / 10 && start !== "";
}

async function defaultFetcher(url) {
  const r = await safeFetch(url, {
    headers: {
      "User-Agent": `${AGENT}/1.0 (+https://haxtheweb.org)`,
      Accept:
        "text/html,application/xhtml+xml,application/xml;q=0.9,text/css;q=0.8",
    },
    maxBytes: PAGE_BYTES,
  });
  const type = r.headers.get("content-type") || "";
  return {
    ok: r.ok,
    status: r.status,
    url: r.url || url,
    type,
    text: readable(Buffer.from(await r.arrayBuffer()), type),
  };
}

// a file larger than this is left where it is and listed
const FILE_MB = 25;
const LOGO_BYTES = 256 * 1024;
async function defaultFileFetcher(url) {
  const r = await safeFetch(url, {
    headers: { "User-Agent": `${AGENT}/1.0 (+https://haxtheweb.org)` },
    maxBytes: FILE_MB * 1024 * 1024,
  });
  return {
    ok: r.ok,
    status: r.status,
    type: r.headers.get("content-type") || "",
    bytes: r.ok ? Buffer.from(await r.arrayBuffer()) : Buffer.alloc(0),
  };
}

/**
 * Keep what a site answered in one file per site under `dir`, and answer from it the next time. A site is read once,
 * however many times its pages are worked on afterwards. Returns the fetcher to use and `flush()` to write the file.
 */
// Google Sites gives a page's pictures addresses that stop working after a while, so a page with some is only good for as
// long as they are
const EXPIRES = /googleusercontent\.com\/sitesv-images-rt\//;
const FRESH = 30 * 60 * 1000;
export function pageCache(dir, address, fetcher) {
  // letters, digits, dots and dashes only, so a name can never leave the folder
  const name = `${address.host}${address.pathname}`
    .split(/[^a-z0-9.-]+/i)
    .filter(Boolean)
    .join("_");
  const file = path.join(dir, `${name}.json.gz`);
  let kept = {};
  try {
    kept = JSON.parse(zlib.gunzipSync(fs.readFileSync(file)).toString("utf8"));
  } catch (e) {
    if (e.code !== "ENOENT")
      throw new BlueprintError(t("blueprintBadCache", { file }));
  }
  let changed = false;
  const cached = async (url) => {
    if (cached.has(url)) return kept[url];
    const r = await fetcher(url);
    kept[url] = EXPIRES.test(r.text) ? { ...r, read: Date.now() } : r;
    changed = true;
    return r;
  };
  cached.has = (url) =>
    Object.hasOwn(kept, url) &&
    !garbled((kept[url] || {}).text) &&
    !(
      EXPIRES.test((kept[url] || {}).text) &&
      Date.now() - (kept[url].read || 0) > FRESH
    );
  cached.flush = () => {
    if (!changed) return;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, zlib.gzipSync(JSON.stringify(kept)));
    changed = false;
  };
  return cached;
}

/** Where the content of one page is, with no other page to compare it with: its main part, else all but head and foot. */
function wholePage(page) {
  const around = [
    "header",
    "footer",
    "nav",
    "#header",
    "#footer",
    ".header",
    ".footer",
    ".site-header",
    ".site-footer",
    ".skip-link",
  ];
  const all = { body: "body", title: "title", drop: around };
  const size = takenFrom(page, all).characters;
  const main = ["main", "#main-content", "#main", "#content"].find(
    (s) =>
      takenFrom(page, { body: s, drop: around }).characters > size * 0.6 &&
      size,
  );
  return main ? { ...all, body: main } : all;
}

/** The parts of a page that other pages say word for word: the old design around the content. */
function sharedParts(page, others) {
  const said = new Map();
  for (const { root } of others)
    for (const text of new Set(
      find(root, (n) => PART.test(n.tag)).map((n) => textOf(n)),
    ))
      said.set(text, (said.get(text) || 0) + 1);
  return find(page.root, (n) => PART.test(n.tag)).filter((n) => {
    const text = textOf(n);
    return text && said.get(text) >= Math.min(2, others.length);
  });
}
const PART = /^(div|section|header|nav|ul|aside|p|a)$/;

/** Scan one site and describe it as plain data. */
export async function scanSite(address, options = {}) {
  let url;
  try {
    url = new URL(
      /^https?:\/\//i.test(address) ? address : `https://${address}`,
    );
  } catch {
    throw new BlueprintError(t("blueprintBadUrl", { url: address }));
  }
  let fetcher = options.fetcher || defaultFetcher;
  if (options.cache) fetcher = pageCache(options.cache, url, fetcher);
  let site;
  let sheets = null;
  try {
    site = await crawl(url.href, {
      fetcher,
      max: options.max || 40,
      delay: options.delay ?? 500,
      ...(options.wait ? { wait: options.wait } : {}),
      ...(options.onStep ? { onStep: options.onStep } : {}),
      menuFirst: Boolean(options.styles),
    });
    if (options.styles)
      sheets = await readSheets(site.pages, {
        fetcher,
        allowed: site.allowed,
        paceOf: site.paceOf,
        ...(options.wait ? { wait: options.wait } : {}),
      });
  } finally {
    // what was read is kept even when the site stopped answering part of the way
    if (fetcher.flush) fetcher.flush();
  }
  const result = analyze(site.pages, {
    library: options.library || shipped,
    sameSite: site.sameSite,
  });
  const templates = result.templates.map((tpl) => {
    const sample = tpl.pages.slice(0, 3).map((p) => ({
      url: p.url,
      title: pageTitle(p, tpl.blueprint, result.affix),
      characters: takenFrom(p, tpl.blueprint).characters,
    }));
    // only a template with an answer can come up empty; the others are the brief's to settle
    const blank =
      tpl.how === "unsure"
        ? []
        : tpl.pages
            .filter((p) => takenFrom(p, tpl.blueprint).blank)
            .map((p) => p.url);
    return {
      id: tpl.id,
      type: tpl.type,
      hash: tpl.hash,
      pages: tpl.pages.length,
      how: tpl.how,
      fits: tpl.fits,
      holds: tpl.holds,
      extra: tpl.extra,
      body: tpl.blueprint.body,
      title: tpl.blueprint.title,
      ...(tpl.blueprint.drop ? { drop: tpl.blueprint.drop } : {}),
      ...(tpl.blueprint.id ? { blueprint: tpl.blueprint.id } : {}),
      sample,
      ...(blank.length ? { blank } : {}),
      ...(tpl.brief ? { brief: tpl.brief } : {}),
    };
  });
  const answered = result.templates
    .filter((tpl) => tpl.how !== "unsure")
    .flatMap((tpl) =>
      tpl.pages.map((page) => ({
        page,
        blueprint: tpl.blueprint,
        title: pageTitle(page, tpl.blueprint, result.affix),
        ...(sheets ? { styleOf: cascade(sheets(page)) } : {}),
      })),
    );
  // a site without its front page is not that site, so when no template says where its words are, the page itself is asked
  const home = site.pages[0];
  if (home) {
    const at = answered.findIndex((p) => p.page === home);
    if (at < 0 || takenFrom(home, answered[at].blueprint).blank) {
      const blueprint = wholePage(home);
      if (at >= 0) answered.splice(at, 1);
      if (!takenFrom(home, blueprint).blank)
        answered.unshift({
          page: home,
          blueprint,
          leave: sharedParts(home, site.pages.slice(1, 6)),
          title: pageTitle(home, blueprint, result.affix),
          ...(sheets ? { styleOf: cascade(sheets(home)) } : {}),
        });
    }
  }
  const closing = closingOf(answered, site.pages[0].url);
  let design = null;
  if (sheets) {
    // the front page, then one page of each template: what a site looks like does not take all of it to tell
    const front = answered.find((p) => p.page === site.pages[0]);
    const one = result.templates.map((tpl) =>
      answered.find((p) => p.page === tpl.pages[0]),
    );
    design = readDesign(
      [...new Set([front, ...one])].filter(Boolean).slice(0, 12),
      { menu: result.menu, closing, sameSite: site.sameSite },
    );
  }
  const parts = partsOf(answered, result.platform.id, options.answers);
  const review = options.review
    ? await reviewSite(answered, options.now ? { now: options.now } : {})
    : null;
  // markup without words is a page its scripts draw; reading it needs a browser, not a blueprint
  const empty = site.pages.filter((p) => textOf(p.root).length < 200).length;
  const raw = site.pages.reduce((n, p) => n + p.html.length, 0);
  const brief = templates.reduce((n, x) => n + (x.brief || "").length, 0);
  return {
    data: {
      url: site.start,
      platform: result.platform.id,
      ...(result.platform.importer
        ? { importer: result.platform.importer }
        : {}),
      pages: site.pages.length,
      // pages whose template has a body no model was needed for, and that body has something in it
      pagesAnswered: templates
        .filter((x) => x.how !== "unsure")
        .reduce((n, x) => n + x.pages - (x.blank || []).length, 0),
      pagesBlank: templates.reduce((n, x) => n + (x.blank || []).length, 0),
      found: site.found,
      source: site.source,
      skippedByRobots: site.skipped,
      failed: site.failed,
      needsBrowser: empty > site.pages.length / 2,
      menu: result.menu,
      templates,
      parts,
      ...(design ? { design } : {}),
      ...(review ? { review } : {}),
      tokens: { everyPage: tokens(raw), briefs: tokens(brief) },
    },
    blueprints: result.templates
      .filter(worthKeeping)
      .map((x) => toBlueprint(x, result.platform.id, result.menu)),
    pages: site.pages.map((p) => p.url),
    allowed: site.allowed,
    paceOf: site.paceOf,
    // for telling whether another site was built from the same parts
    names: ownNames(answered, result.platform.id),
    // for a conversion: the site as HAX pages. Pages that came out empty have nothing to bring over
    convert: ({ bands } = {}) => {
      const none = new Set(templates.flatMap((x) => x.blank || []));
      return convertSite(
        site.pages
          .map((page) => answered.find((p) => p.page === page))
          .filter((p) => p && (p.page === home || !none.has(p.page.url))),
        {
          platform: result.platform.id,
          answers: options.answers,
          menu: result.menu,
          home: site.pages[0].url,
          sameSite: site.sameSite,
          bands,
          background: design && design.colors.background,
          closing,
        },
      );
    },
  };
}

/** The parts in a few lines: what there is of each kind, then the names no kind is known for. */
export function partLines(parts) {
  if (!parts.scheme) return [t("blueprintPartsNone")];
  const kinds = new Map();
  for (const p of parts.list)
    if (p.kind) kinds.set(p.kind, (kinds.get(p.kind) || 0) + p.uses);
  const unknown = parts.list.filter((p) => !p.kind);
  return [
    t(parts.scheme === "own" ? "blueprintPartsOwn" : "blueprintParts", {
      covered: Math.round(parts.covered * 100),
      kinds: [...kinds]
        .sort((a, b) => b[1] - a[1])
        .map(([k, n]) => `${k} ${n}`)
        .join(", "),
    }),
    ...(unknown.length
      ? [
          `  ${t("blueprintPartsUnknown", { names: unknown.map((p) => `${p.name} (${p.pages}p)`).join(", ") })}`,
        ]
      : []),
  ];
}

// below this share of its words a page is named in the text output: something in it did not come over
const KEPT_WELL = 0.95;
/** A conversion in a few lines. */
export function convertLines(c) {
  const count = (what) => c.notes.filter((n) => n.what === what).length;
  const short = c.pages.filter((p) => p.kept < KEPT_WELL);
  return [
    "",
    t("blueprintConverted", {
      pages: c.pages.length,
      sections: c.sections,
      skipped: c.skipped.length,
      redirects: c.redirects.length,
    }),
    `  ${t("blueprintConvertedNotes", { alt: count("alt"), forms: count("form"), simple: count("simplified"), unknown: count("unknown part"), left: count("left out"), embeds: count("embed") })}`,
    ...(short.length
      ? [
          `  ${t("blueprintConvertedShort", { count: short.length, percent: KEPT_WELL * 100 })}`,
          ...short.map((p) => `    ${Math.round(p.kept * 100)}%  ${p.url}`),
        ]
      : []),
  ];
}

/** A design from a file, checked; null when there is no such file yet. */
export function readDesignFile(file) {
  if (!fs.existsSync(file)) return null;
  try {
    return checkDesign(JSON.parse(fs.readFileSync(file, "utf8")));
  } catch (e) {
    throw new BlueprintError(
      t("blueprintBadDesign", { file, reason: e.message }),
    );
  }
}
/** A design in a few lines. */
export function designLines(d, file, chosen) {
  return [
    "",
    t(chosen ? "blueprintDesignChosen" : "blueprintDesign", {
      menu: d.menu,
      logo: d.logo ? d.logo.src : "-",
    }),
    `  ${Object.entries(d.colors)
      .map(([k, v]) => `${k} ${v}`)
      .join(", ")}`,
    `  ${t("blueprintDesignFonts", { body: d.fonts.body || "-", heading: d.fonts.heading || "-" })}`,
    ...(file ? [`  ${file}`] : []),
  ];
}

// the same CLI, run as its own process: making a site ends the process that did it
const runCli = (args, cwd) =>
  new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      [process.argv[1], ...args],
      { cwd, maxBuffer: 64 * 1024 * 1024 },
      (error, stdout, stderr) =>
        error
          ? reject(new BlueprintError(stderr || error.message))
          : resolve(stdout),
    );
  });
/** Something for one of a site's regions, saved where the region editor finds it. HAXcms cleans it as it does a page. */
async function saveRegion(dir, region, content) {
  const site = await haxcmsLib.systemStructureContext(dir);
  const definition = new EntityRegistry(site).getDefinition("region");
  await new JosIndexStorage(definition, { site }).put(
    {
      id: "blueprint-footer",
      title: t("blueprintFooter"),
      order: 0,
      metadata: { region, visibility: "everywhere", page: null },
      content,
    },
    { scope: "site" },
  );
}
/** Files saved the way the editor saves an upload: checked, cleaned, named so none is written over, and in the site's list. */
async function fileSaver(dir) {
  const site = await haxcmsLib.systemStructureContext(dir);
  const root = stageRemote.getBulkImportStagingRoot();
  let n = 0;
  return async (name, bytes) => {
    const staged = stageRemote.stageFileBuffer(bytes, root, n++, name);
    try {
      const { status, data } = await new HAXCMSFile().save(
        {
          path: staged,
          name,
          originalname: name,
          size: bytes.length,
          "bulk-import": true,
        },
        site,
      );
      if (status !== 200)
        throw new Error((data && data.message) || `HTTP ${status}`);
      return data.file.url;
    } finally {
      if (staged) fs.rmSync(staged, { force: true });
    }
  };
}
const STARTER = "item-home-default-starter";
/** A HAX site of its own from converted pages: with a theme HAX has, or one matched to the design. */
export async function makeSite({
  site,
  title,
  frontTitle,
  cwd,
  theme,
  items,
  design,
  footer,
  saveRegion,
  run,
  files,
}) {
  const quiet = ["--y", "--no-i"];
  const dir = path.join(cwd, site);
  await run(
    [
      "site",
      site,
      ...quiet,
      "--no-extras",
      ...(theme ? ["--theme", theme] : []),
    ],
    cwd,
  );
  const siteFile = path.join(dir, "site.json");
  if (!fs.existsSync(siteFile))
    throw new BlueprintError(t("blueprintSiteFailed", { site }));
  // the page every new site starts with would keep the home address from the one that was converted
  await run(["site", "node:delete", "--item-id", STARTER, ...quiet], dir);
  let copied = null;
  if (files) {
    const { origin, saver, begin, end, ...how } = files;
    const logo = !theme && design.logo ? design.logo.src : "";
    const urls = filesIn(
      [...items.map((i) => i.content), footer || ""],
      origin,
    );
    begin();
    try {
      let drawn = null;
      const { places, missed, bytes } = await bringFiles(
        [...new Set([...(logo ? [logo] : []), ...urls])],
        {
          ...how,
          fetchFile: async (url) => {
            const r = await how.fetchFile(url);
            if (url === logo) drawn = r;
            return r;
          },
          save: await saver(dir),
        },
      );
      // Security: HAXcms does not take svg files unless it is told to, since one opened as a page can run scripts. A
      // logo that is one goes into the theme as the source of an <img>, where a browser never runs them
      if (
        logo &&
        !places.has(logo) &&
        drawn &&
        drawn.ok &&
        /^image\/svg\+xml\b/i.test(drawn.type) &&
        drawn.bytes.length <= LOGO_BYTES
      ) {
        places.set(
          logo,
          `data:image/svg+xml;base64,${drawn.bytes.toString("base64")}`,
        );
        missed.splice(
          missed.findIndex((m) => m.src === logo),
          1,
        );
      }
      copied = { count: new Set(places.values()).size, missed, bytes };
      if (places.has(logo))
        design = { ...design, logo: { ...design.logo, src: places.get(logo) } };
      // only the theme holds a logo that is not a file
      if (/^data:/.test(places.get(logo) || "")) places.delete(logo);
      const lost = new Set(
        missed
          .filter((m) => /^HTTP 4(0[34]|10)$/.test(m.reason))
          .map((m) => m.src),
      );
      items = items.map((i) => ({
        ...i,
        content: withFiles(withoutLost(i.content, lost), origin, places),
      }));
      footer = footer && withFiles(footer, origin, places);
    } finally {
      end();
    }
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hax-blueprint-"));
  try {
    const itemsFile = path.join(tmp, "items.json");
    fs.writeFileSync(itemsFile, JSON.stringify(items));
    await run(
      ["site", "site:items-import", "--items-import", itemsFile, ...quiet],
      dir,
    );
  } finally {
    fs.rmSync(tmp, { recursive: true });
  }
  const manifest = JSON.parse(fs.readFileSync(siteFile, "utf8"));
  if (title) manifest.title = title;
  if (!theme) {
    const name = `custom-${site}-theme`;
    const source = themeFor(design, name, {
      footer: Boolean(footer),
      frontTitle,
    });
    const custom = path.join(dir, "custom");
    fs.mkdirSync(path.join(custom, "build"), { recursive: true });
    fs.mkdirSync(path.join(custom, "src"), { recursive: true });
    fs.writeFileSync(path.join(custom, "src", `${name}.js`), source);
    fs.appendFileSync(
      path.join(custom, "src", "custom.js"),
      `\nimport "./${name}.js";\n`,
    );
    // it imports nothing that needs bundling, so there is nothing to install before it works
    fs.writeFileSync(path.join(custom, "build", "custom.es6.js"), source);
    manifest.metadata.theme = {
      ...manifest.metadata.theme,
      element: name,
      path: "./custom/build/custom.es6.js",
      name: site,
    };
  }
  fs.writeFileSync(siteFile, `${JSON.stringify(manifest, null, 2)}\n`);
  if (footer) await saveRegion(dir, "footerPrimary", footer);
  return { dir, files: copied };
}

/** What someone said the names in a parts file mean: { name: kind }, a kind still to be filled in being "". */
export function readAnswers(file) {
  if (!fs.existsSync(file)) return {};
  let said;
  try {
    said = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    said = null;
  }
  if (!said || typeof said !== "object" || Array.isArray(said))
    throw new BlueprintError(t("blueprintBadParts", { file }));
  for (const [name, kind] of Object.entries(said))
    if (kind !== "" && !PART_KINDS.includes(kind))
      throw new BlueprintError(
        t("blueprintBadKind", {
          file,
          name,
          kind: String(kind),
          kinds: PART_KINDS.join(", "),
        }),
      );
  return said;
}

export function scanLines(d) {
  const lines = [
    t("blueprintSite", { url: d.url, platform: d.platform }),
    t("blueprintPages", {
      pages: d.pages,
      found: d.found,
      source: d.source,
      templates: d.templates.length,
    }),
  ];
  if (d.importer) lines.push(t("blueprintImporter", { importer: d.importer }));
  if (d.needsBrowser) lines.push(t("blueprintNeedsBrowser"));
  if (d.skippedByRobots)
    lines.push(t("blueprintRobots", { count: d.skippedByRobots }));
  if (d.failed.length)
    lines.push(t("blueprintFailed", { count: d.failed.length }));
  lines.push(t("blueprintMenu", { menu: d.menu || "-" }), "");
  for (const x of d.templates) {
    lines.push(
      `${x.id}  ${x.pages}p  ${x.how}${x.blueprint ? ` ${x.blueprint}` : ""}  ${x.type || "-"}  ${x.hash}`,
      `    body: ${x.body}  ${t("blueprintQuality", { fits: Math.round(x.fits * 100), holds: Math.round(x.holds * 100), extra: Math.round(x.extra * 100) })}`,
      `    title: ${x.title}`,
      ...(x.drop
        ? [`    ${t("blueprintDrop", { drop: x.drop.join(", ") })}`]
        : []),
    );
    for (const s of x.sample)
      lines.push(`    ${s.characters}  "${s.title}"  ${s.url}`);
    if (x.blank)
      lines.push(
        `    ${t("blueprintBlank", { count: x.blank.length })}`,
        ...x.blank.map((u) => `    - ${u}`),
      );
    if (x.brief)
      lines.push(
        `    ${t("blueprintBrief")}`,
        ...x.brief
          .trimEnd()
          .split("\n")
          .map((l) => `    | ${l}`),
      );
  }
  lines.push("", ...partLines(d.parts));
  if (d.review) lines.push(...reviewLines(d.review));
  lines.push(
    "",
    t("blueprintTokens", {
      every: d.tokens.everyPage,
      briefs: d.tokens.briefs,
    }),
  );
  return lines;
}

/** The review in a few lines; the lists behind the numbers are in --format json. */
export function reviewLines(r) {
  const n = reviewCounts(r);
  const lines = ["", t("blueprintReview", { pages: r.pages })];
  if (!r.checked) lines.push(`  ${t("blueprintReviewUnchecked")}`);
  else
    lines.push(
      `  ${t("blueprintReviewAlt", { auto: n.altAuto, write: n.altWrite, look: n.altLook })}`,
      `  ${t("blueprintReviewText", { headings: n.skippedHeadings, links: n.vagueLinks })}`,
      `  ${t("blueprintReviewMedia", { embeds: n.untitledEmbeds, videos: n.videosWithoutCaptions })}`,
    );
  lines.push(
    `  ${t("blueprintReviewPages", { copies: n.copies, stale: n.stale, years: STALE_YEARS })}`,
    `  ${t("blueprintReviewForms", { forms: n.forms, filters: n.filters })}`,
  );
  for (const f of r.forms.filter((x) => x.kind === "form")) {
    const names = f.fields.map((x) => x.label || x.name || x.type);
    const more = names.length - 6;
    lines.push(
      `    ${f.pages[0]}  ${names.slice(0, 6).join(", ")}${more > 0 ? `, +${more}` : ""}`,
    );
  }
  if (r.embeds.length)
    lines.push(
      `  ${t("blueprintReviewEmbeds", { hosts: r.embeds.map((e) => `${e.host} (${e.pages})`).join(", ") })}`,
    );
  return lines;
}

export function readLibrary(file) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return []; // the first --save makes it
    throw e;
  }
  const list = JSON.parse(text);
  if (!Array.isArray(list))
    throw new BlueprintError(t("blueprintBadLibrary", { file }));
  return list;
}
/** Add blueprints the library does not have yet; how many were new. */
export function addToLibrary(library, blueprints) {
  let added = 0;
  for (const b of blueprints)
    if (!library.some((x) => x.id === b.id)) {
      library.push(b);
      added++;
    }
  library.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return added;
}

const wholeNumber = (value, name) => {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1)
    throw new BlueprintError(t("blueprintBadNumber", { option: name, value }));
  return n;
};

export async function runBlueprint(commandRun, cwd, seams = {}) {
  const { action, target } = commandRun.arguments;
  const { max, save, cache, review, parts, items, design, site, theme, files } =
    commandRun.options;
  if (!BLUEPRINT_ACTIONS.includes(action))
    throw new BlueprintError(
      t("blueprintBadAction", {
        action,
        actions: BLUEPRINT_ACTIONS.join(", "),
      }),
    );
  if (!target)
    throw new BlueprintError(
      action === "seed" || action === "batch"
        ? t("blueprintNeedsList", { action })
        : t("blueprintNeedsAddress"),
    );
  if (action === "batch") {
    const { into, jobs, redo, shots } = commandRun.options;
    // loaded here because it uses this file
    const { runBatch } = await import("./blueprint-batch.js");
    return runBatch(
      target,
      cwd,
      {
        into,
        jobs: wholeNumber(jobs, "--jobs"),
        max: wholeNumber(max, "--max"),
        redo: Boolean(redo),
        shots,
        files,
      },
      seams,
    );
  }
  const file = save ? path.resolve(cwd, save) : null;
  // a seed run builds its library from its list alone, so that a blueprint a site matches came from another site:
  // neither the library an earlier run saved nor the one shipped here (made from the same list) is looked at
  let own = file && action !== "seed" ? readLibrary(file) : [];
  const given = seams.library || (action === "seed" ? [] : shipped);
  const options = {
    ...seams,
    max: wholeNumber(max, "--max"),
    review: Boolean(review),
    ...(cache ? { cache: path.resolve(cwd, cache) } : {}),
    ...(parts ? { answers: readAnswers(path.resolve(cwd, parts)) } : {}),
  };
  const designFile = design ? path.resolve(cwd, design) : null;
  // a design in a file goes before the one read: that is how a look chosen ahead of time gets onto a site
  const chosen = designFile ? readDesignFile(designFile) : null;
  if (site && !/^[a-z][a-z0-9-]*$/.test(site))
    throw new BlueprintError(t("blueprintBadSite", { site }));
  if (site && fs.existsSync(path.join(cwd, site)))
    throw new BlueprintError(t("blueprintSiteThere", { site }));
  const library = () => [
    ...given,
    ...own.filter((b) => !given.some((x) => x.id === b.id)),
  ];
  const store = (blueprints) => {
    const added = addToLibrary(own, blueprints);
    if (file) fs.writeFileSync(file, `${JSON.stringify(own, null, 2)}\n`);
    return added;
  };

  if (action !== "seed") {
    const status = progress(1, seams.progress);
    status.begin(target);
    let found;
    try {
      found = await scanSite(target, {
        ...options,
        styles: action === "convert" || Boolean(design),
        library: library(),
        onStep: status.step,
      });
    } finally {
      status.stop();
    }
    const { data, blueprints } = found;
    const lines = scanLines(data);
    if (file) {
      data.saved = store(blueprints);
      lines.push(t("blueprintSaved", { count: data.saved, file }));
    }
    if (parts) {
      // names nobody has a meaning for are added with none, to be filled in
      const partsFile = path.resolve(cwd, parts);
      const said = { ...options.answers };
      const added = data.parts.list.filter(
        (p) => !p.kind && !Object.hasOwn(said, p.name),
      );
      for (const p of added) said[p.name] = "";
      if (added.length || !fs.existsSync(partsFile))
        fs.writeFileSync(partsFile, `${JSON.stringify(said, null, 2)}\n`);
      lines.push(
        t("blueprintPartsFile", {
          count: Object.values(said).filter((k) => !k).length,
          file: partsFile,
          kinds: PART_KINDS.join(", "),
        }),
      );
    }
    if (data.design) {
      if (designFile && !chosen) {
        fs.writeFileSync(
          designFile,
          `${JSON.stringify(data.design, null, 2)}\n`,
        );
      }
      if (chosen) data.design = chosen;
      lines.push(...designLines(data.design, designFile, Boolean(chosen)));
    }
    let bandsOf;
    if (action === "convert") {
      // colour bands are only for the matched theme, which is told what stands on them
      const bands = site && !theme ? new Set() : undefined;
      const converted = found.convert({ bands });
      const read = new Set(converted.pages.map((p) => p.url));
      converted.skipped = found.pages.filter((u) => !read.has(u));
      data.converted = converted;
      bandsOf = bands;
      lines.push(...convertLines(converted));
      if (items) {
        const itemsFile = path.resolve(cwd, items);
        fs.writeFileSync(
          itemsFile,
          `${JSON.stringify(converted.items, null, 2)}\n`,
        );
        lines.push(
          `  ${t("blueprintConvertedFile", { file: itemsFile, command: `hax site site:items-import --items-import ${itemsFile} --y --no-i` })}`,
        );
      }
    }
    if (action === "convert" && site) {
      const copying = progress(1, seams.progress);
      const made = await makeSite({
        site,
        title: data.converted.title,
        frontTitle: data.converted.frontTitled,
        cwd,
        files:
          files === false
            ? null
            : {
                origin: data.url,
                fetchFile: seams.fetchFile || defaultFileFetcher,
                saver: seams.fileSaver || fileSaver,
                allowed: found.allowed,
                paceOf: found.paceOf,
                ...(seams.wait ? { wait: seams.wait } : {}),
                begin: () => copying.begin(t("blueprintFilesCopying")),
                onStep: copying.step,
                end: copying.stop,
              },
        theme,
        items: data.converted.items,
        design: { ...data.design, bands: [...(bandsOf || [])] },
        footer: data.converted.footer,
        saveRegion: seams.saveRegion || saveRegion,
        run: seams.run || runCli,
      });
      data.site = path.join(cwd, site);
      if (made.files) {
        const { count, missed, bytes } = made.files;
        data.files = { copied: count, bytes, missed };
        lines.push(
          "",
          t("blueprintFiles", {
            count,
            size: (bytes / 1048576).toFixed(1),
            missed: missed.length,
          }),
          ...missed.slice(0, 10).map((m) => `    ${m.reason}  ${m.src}`),
        );
      }
      lines.push(
        "",
        t(theme ? "blueprintSiteMade" : "blueprintSiteMatched", {
          site: data.site,
          theme: theme || "",
        }),
      );
    }
    return { ok: true, data, lines };
  }

  const seedFile = path.resolve(cwd, target);
  if (!fs.existsSync(seedFile))
    throw new BlueprintError(t("blueprintNoSeedFile", { file: seedFile }));
  const seeds = JSON.parse(fs.readFileSync(seedFile, "utf8")).sites;
  if (!Array.isArray(seeds))
    throw new BlueprintError(t("blueprintBadSeedFile", { file: seedFile }));
  own = [];
  const named = [];
  const rows = [];
  const lines = [];
  const status = progress(seeds.length, seams.progress);
  for (const seed of seeds) {
    status.begin(seed.url);
    let row = {
      url: seed.url,
      ...(seed.platform ? { expected: seed.platform } : {}),
      ...(seed.group ? { group: seed.group } : {}),
    };
    try {
      const { data, blueprints, names } = await scanSite(seed.url, {
        ...options,
        library: library(),
        onStep: status.step,
      });
      const count = (how) => data.templates.filter((x) => x.how === how).length;
      row = {
        ...row,
        platform: data.platform,
        // a site listed without a platform is there for another reason (its group), so there is nothing to check
        ...(seed.platform
          ? { asExpected: data.platform === seed.platform }
          : {}),
        pages: data.pages,
        pagesAnswered: data.pagesAnswered,
        pagesBlank: data.pagesBlank,
        templates: data.templates.length,
        known: count("known"),
        inferred: count("inferred"),
        usual: count("usual"),
        unsure: count("unsure"),
        needsBrowser: data.needsBrowser,
        tokens: data.tokens,
        parts: data.parts,
        ownNames: names ? names.size : 0,
        ...(data.review ? { review: reviewCounts(data.review) } : {}),
        added: store(blueprints),
        // each template's answer, so a reader of the report can judge it without scanning again
        bodies: data.templates.map((x) => ({
          pages: x.pages,
          how: x.how,
          body: x.body,
          title: x.title,
          ...(x.drop ? { drop: x.drop } : {}),
          ...(x.blank ? { blank: x.blank } : {}),
          fits: x.fits,
          holds: x.holds,
          extra: x.extra,
          ...(x.blueprint ? { blueprint: x.blueprint } : {}),
        })),
      };
      named.push({ url: seed.url, names });
      const mark = !seed.platform ? "  " : row.asExpected ? "ok" : "??";
      lines.push(
        `${mark}  ${seed.url}  ${row.platform}  ${t("blueprintSeedRow", row)}`,
      );
    } catch (e) {
      row.error = e.message;
      lines.push(`--  ${seed.url}  ${e.message}`);
    }
    rows.push(row);
    status.end(lines[lines.length - 1]);
  }
  status.stop();
  const total = (list) => {
    const read = list.filter((r) => !r.error);
    const sum = (k) => read.reduce((n, r) => n + r[k], 0);
    return {
      sites: list.length,
      read: read.length,
      pages: sum("pages"),
      pagesAnswered: sum("pagesAnswered"),
      pagesBlank: sum("pagesBlank"),
      templates: sum("templates"),
      known: sum("known"),
      unsure: sum("unsure"),
    };
  };
  const totals = { ...total(rows), blueprints: own.length };
  lines.push("", t("blueprintSeedTotal", totals));
  // sites listed as a group (one organization's) are also counted together: do blueprints carry over inside it?
  const groups = {};
  for (const name of new Set(rows.map((r) => r.group).filter(Boolean))) {
    groups[name] = total(rows.filter((r) => r.group === name));
    lines.push(t("blueprintSeedGroup", { group: name, ...groups[name] }));
  }
  const related = families(named);
  for (const f of related)
    lines.push(
      t("blueprintFamily", {
        sites: f.sites.join(", "),
        shared: f.shared,
        share: Math.round(f.share * 100),
      }),
    );
  return {
    ok: totals.read > 0,
    data: { totals, groups, families: related, sites: rows },
    lines,
  };
}
