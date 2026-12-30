// `hax blueprint`: work out how a website is built, so its pages can be read by script instead of by a model.
//
//   hax blueprint scan https://example.edu                  # templates, how each was worked out, what is left for a model
//   hax blueprint scan https://example.edu --save lib.json  # and store its templates as blueprints
//   hax blueprint seed src/lib/blueprint/seed-sites.json    # scan a list of sites, saving as it goes
//
// Nothing here calls a model. The brief a scan prints for a template it is unsure of is what to hand to one.

import * as fs from "node:fs";
import * as path from "node:path";
import * as safeFetchLib from "@haxtheweb/haxcms-nodejs/dist/lib/safeFetch.js";
import { t } from "../i18n.js";
import { crawl, AGENT } from "../blueprint/crawl.js";
import {
  analyze,
  pageTitle,
  toBlueprint,
  holds,
} from "../blueprint/fingerprint.js";
import { selectOne, textOf } from "../blueprint/html.js";
import shipped from "../blueprint/library.json" with { type: "json" };

const safeFetch = safeFetchLib.safeFetch || safeFetchLib.default?.safeFetch;

export class BlueprintError extends Error {}
export const BLUEPRINT_ACTIONS = ["scan", "seed"];

// a rough count, the same rule for both sides of the comparison: four characters to a token
const tokens = (chars) => Math.ceil(chars / 4);

async function defaultFetcher(url) {
  const r = await safeFetch(url, {
    headers: {
      "User-Agent": `${AGENT}/1.0 (+https://haxtheweb.org)`,
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9",
    },
    maxBytes: 5 * 1024 * 1024,
  });
  return {
    ok: r.ok,
    status: r.status,
    url: r.url || url,
    type: r.headers.get("content-type") || "",
    text: await r.text(),
  };
}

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
  const site = await crawl(url.href, {
    fetcher: options.fetcher || defaultFetcher,
    max: options.max || 40,
    delay: options.delay ?? 500,
    ...(options.wait ? { wait: options.wait } : {}),
  });
  const result = analyze(site.pages, {
    library: options.library || shipped,
    sameSite: site.sameSite,
  });
  const templates = result.templates.map((tpl) => {
    const sample = tpl.pages.slice(0, 3).map((p) => {
      const body = selectOne(p.root, tpl.blueprint.body);
      return {
        url: p.url,
        title: pageTitle(p, tpl.blueprint, result.affix),
        characters: body ? textOf(body).length : 0,
      };
    });
    return {
      id: tpl.id,
      type: tpl.type,
      hash: tpl.hash,
      pages: tpl.pages.length,
      how: tpl.how,
      sure: tpl.sure,
      holds: holds(tpl.pages, tpl.blueprint.body, result.chrome),
      ...tpl.blueprint,
      ...(tpl.blueprint.id ? { blueprint: tpl.blueprint.id, id: tpl.id } : {}),
      sample,
      ...(tpl.brief ? { brief: tpl.brief } : {}),
    };
  });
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
      found: site.found,
      source: site.source,
      skippedByRobots: site.skipped,
      failed: site.failed,
      needsBrowser: empty > site.pages.length / 2,
      menu: result.menu,
      templates,
      tokens: { everyPage: tokens(raw), briefs: tokens(brief) },
    },
    blueprints: result.templates
      // a template seen on one page is as likely to be that page's own layout as a template
      .filter((x) => x.how === "inferred" && x.pages.length >= 3)
      .map((x) => toBlueprint(x, result.platform.id, result.menu)),
  };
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
      `${x.id}  ${x.pages}p  ${x.how} (${x.sure})  ${x.type || "-"}  ${x.hash}`,
      `    body: ${x.body}  ${t("blueprintHolds", { percent: Math.round(x.holds * 100) })}`,
      `    title: ${x.title}`,
    );
    for (const s of x.sample)
      lines.push(`    ${s.characters}  "${s.title}"  ${s.url}`);
    if (x.brief)
      lines.push(
        `    ${t("blueprintBrief")}`,
        ...x.brief
          .trimEnd()
          .split("\n")
          .map((l) => `    | ${l}`),
      );
  }
  lines.push(
    "",
    t("blueprintTokens", {
      every: d.tokens.everyPage,
      briefs: d.tokens.briefs,
    }),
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
  const { max, save } = commandRun.options;
  if (!BLUEPRINT_ACTIONS.includes(action))
    throw new BlueprintError(
      t("blueprintBadAction", {
        action,
        actions: BLUEPRINT_ACTIONS.join(", "),
      }),
    );
  if (!target)
    throw new BlueprintError(
      action === "scan" ? t("blueprintNeedsAddress") : t("blueprintNeedsList"),
    );
  const file = save ? path.resolve(cwd, save) : null;
  const own = file ? readLibrary(file) : [];
  const options = { ...seams, max: wholeNumber(max, "--max") };
  const library = () => [
    ...(seams.library || shipped),
    ...own.filter(
      (b) => !(seams.library || shipped).some((x) => x.id === b.id),
    ),
  ];
  const store = (blueprints) => {
    if (!file) return 0;
    const added = addToLibrary(own, blueprints);
    fs.writeFileSync(file, `${JSON.stringify(own, null, 2)}\n`);
    return added;
  };

  if (action === "scan") {
    const { data, blueprints } = await scanSite(target, {
      ...options,
      library: library(),
    });
    const lines = scanLines(data);
    if (file) {
      data.saved = store(blueprints);
      lines.push(t("blueprintSaved", { count: data.saved, file }));
    }
    return { ok: true, data, lines };
  }

  const seedFile = path.resolve(cwd, target);
  if (!fs.existsSync(seedFile))
    throw new BlueprintError(t("blueprintNoSeedFile", { file: seedFile }));
  const seeds = JSON.parse(fs.readFileSync(seedFile, "utf8")).sites;
  if (!Array.isArray(seeds))
    throw new BlueprintError(t("blueprintBadSeedFile", { file: seedFile }));
  const rows = [];
  const lines = [];
  for (const seed of seeds) {
    let row = { url: seed.url, expected: seed.platform };
    try {
      const { data, blueprints } = await scanSite(seed.url, {
        ...options,
        library: library(),
      });
      const count = (how) => data.templates.filter((x) => x.how === how).length;
      row = {
        ...row,
        platform: data.platform,
        asExpected: data.platform === seed.platform,
        pages: data.pages,
        templates: data.templates.length,
        known: count("known"),
        inferred: count("inferred"),
        usual: count("usual"),
        unsure: count("unsure"),
        needsBrowser: data.needsBrowser,
        tokens: data.tokens,
        added: store(blueprints),
      };
      lines.push(
        `${row.asExpected ? "ok" : "??"}  ${seed.url}  ${row.platform}  ${t("blueprintSeedRow", row)}`,
      );
    } catch (e) {
      row.error = e.message;
      lines.push(`--  ${seed.url}  ${e.message}`);
    }
    rows.push(row);
  }
  const read = rows.filter((r) => !r.error);
  const sum = (k) => read.reduce((n, r) => n + r[k], 0);
  const totals = {
    sites: rows.length,
    read: read.length,
    templates: sum("templates"),
    known: sum("known"),
    unsure: sum("unsure"),
    blueprints: own.length,
  };
  lines.push("", t("blueprintSeedTotal", totals));
  return { ok: read.length > 0, data: { totals, sites: rows }, lines };
}
