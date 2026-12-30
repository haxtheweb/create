// `hax site site:report` (haxtheweb/issues#3574): what Reports shows in the
// editor, from the command line. It runs the same analyzer and rules the
// browser does (they ship inside haxcms-nodejs), on the site's files, so
// nothing is served and nothing is written to the site.
//
// What only a running site can answer (robots.txt of its host, whether pages
// read without JavaScript) stays unmeasured, as Reports itself says it when
// it cannot fetch them.

import * as fs from "node:fs";
import * as path from "node:path";
import { Worker } from "node:worker_threads";
import { resolveSitePath } from "./site-tools.js";

const CORE =
  "dist/public/build/es6/node_modules/@haxtheweb/haxcms-elements/lib/core";

export const REPORT_SECTIONS = [
  "overview",
  "accessibility",
  "content",
  "links",
  "media",
  "instructional",
  "freshness",
  "metadata",
  "components",
];

// what --fail-on takes: the severities that fail the run
const FAIL_ON = {
  error: ["error"],
  warning: ["error", "warning"],
};
export const REPORT_FAIL_ON = Object.keys(FAIL_ON);

// where region content may live: the same shape Reports accepts
// (haxcms-elements utils/site-regions.js RECORD_LOCATION)
const REGION_LOCATION =
  /^[A-Za-z0-9][A-Za-z0-9_-]*(?:\/[A-Za-z0-9][A-Za-z0-9_-]*)*\.html$/;
const REGION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const REGION_LABELS = {
  header: "Header",
  sidebarFirst: "First sidebar",
  sidebarSecond: "Second sidebar",
  // i18n-ignore: region names, as the analyzer's own English results use them
  contentTop: "Above the content",
  // i18n-ignore
  contentBottom: "Below the content",
  footerPrimary: "Footer",
  footerSecondary: "Second footer",
};

/** the analyzer's folder in the installed haxcms-nodejs, or null */
export function analyzerFolder(resolve = require.resolve) {
  try {
    const folder = path.join(
      path.dirname(resolve("@haxtheweb/haxcms-nodejs/package.json")),
      CORE,
    );
    return fs.existsSync(path.join(folder, "insights/insights-analyzer.js"))
      ? folder
      : null;
  } catch {
    return null;
  }
}

/** a file of the site as text, or null; never one outside the site */
function readSiteFile(siteDirectory, relativePath) {
  const file = resolveSitePath(siteDirectory, relativePath);
  if (!file) {
    return null;
  }
  try {
    const root = fs.realpathSync(siteDirectory);
    const real = fs.realpathSync(file);
    const inside = path.relative(root, real);
    if (inside.startsWith("..") || path.isAbsolute(inside)) {
      return null;
    }
    return fs.readFileSync(real, "utf8");
  } catch {
    return null;
  }
}

/** the site's region records as pages to check, named for their region */
export function siteRegionPages(siteDirectory) {
  const pages = [];
  const labels = {};
  let records = [];
  try {
    records = JSON.parse(
      readSiteFile(siteDirectory, "_config/entities/regions.json"),
    ).items;
  } catch {
    records = [];
  }
  for (const record of Array.isArray(records) ? records : []) {
    if (
      !record ||
      typeof record.id !== "string" ||
      !REGION_ID.test(record.id) ||
      typeof record.location !== "string" ||
      !REGION_LOCATION.test(record.location)
    ) {
      continue;
    }
    const html = readSiteFile(siteDirectory, `_config/${record.location}`);
    if (html === null) {
      continue;
    }
    const name =
      record.metadata && typeof record.metadata.region === "string"
        ? record.metadata.region
        : "";
    const region = Object.hasOwn(REGION_LABELS, name)
      ? REGION_LABELS[name]
      : name || "Region";
    const title = typeof record.title === "string" ? record.title : "";
    labels[record.id] = title
      ? `${region} region: ${title}` // i18n-ignore
      : region;
    pages.push({
      html,
      item: {
        id: record.id,
        slug: "",
        title,
        metadata: { published: true, hideInMenu: true },
      },
    });
  }
  return { pages, labels };
}

/** Run the analyzer in its worker: workerData as site-report-worker.mjs takes it. */
export function runWorker(workerData) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(
      path.join(__dirname, "programs/site-report-worker.mjs"),
      // plain Node: flags the CLI was started with are not for the analyzer
      { workerData, execArgv: [] },
    );
    let answered = false;
    worker.once("message", (message) => {
      answered = true;
      if (message.error) {
        reject(new Error(message.error));
      } else {
        resolve(message);
      }
    });
    worker.once("error", reject);
    worker.once("exit", (code) => {
      if (!answered) {
        reject(new Error(`site-report-worker exited with ${code}`));
      }
    });
  });
}

/**
 * Run the analyzer on a site's files.
 * @param {Object} o
 * @param {string} o.folder from analyzerFolder()
 * @param {string} o.siteDirectory
 * @param {Object} o.manifest site.json
 * @param {Array} o.items the pages to check, in outline order
 * @param {string|null} [o.rootId] when items is one page and those below it
 * @param {Object} [o.settings] what the site changed in Reports' settings
 * @param {number} [o.now] ms clock for ages
 * @returns {Promise<{results: Object, settingsSkipped: boolean}>} the
 *   analyzer's results, and whether o.settings could not be applied
 */
export async function analyzeSiteFiles(o) {
  const pages = o.items.map((item) => ({
    html: readSiteFile(o.siteDirectory, item.location) || "",
    item: item,
  }));
  // region content shows across the site, so only a whole-site run has it
  const regions = o.rootId
    ? { pages: [], labels: {} }
    : siteRegionPages(o.siteDirectory);
  const llms = readSiteFile(o.siteDirectory, "llms.txt");
  // plain copies: a worker cannot be sent class instances with methods
  const plain = (value) => JSON.parse(JSON.stringify(value));
  return runWorker({
    folder: o.folder,
    pages: plain(pages.concat(regions.pages)),
    manifest: plain(o.manifest),
    settings: plain(o.settings || {}),
    options: {
      now: typeof o.now === "number" ? o.now : Date.now(),
      scope: {
        mode: o.rootId ? "branch" : "site",
        rootId: o.rootId || null,
      },
      extras: llms === null ? {} : { llms: { found: true, text: llms } },
      regions: regions.labels,
    },
  });
}

/** the sections --only names, or null when one of them does not exist */
export function reportSections(only) {
  const names = String(only || "")
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);
  return names.every((name) => REPORT_SECTIONS.includes(name)) ? names : null;
}

/**
 * What the command prints: the score, totals and findings, then the sections
 * in full.
 * @param {Object} results from analyzeSiteFiles()
 * @param {Object} [options]
 * @param {string[]} [options.sections] only these sections ([] = all)
 * @param {string} [options.failOn] "error" or "warning"
 */
export function buildSiteReport(results, options = {}) {
  const sections = options.sections || [];
  const wanted = (name) => sections.length === 0 || sections.includes(name);
  const findings = results.overview.findings.filter(
    (finding) =>
      // the overview is every section's findings
      wanted(finding.section) || sections.includes("overview"),
  );
  const count = (severity) =>
    findings.filter((finding) => finding.severity === severity).length;
  const failing = FAIL_ON[options.failOn] || [];
  return {
    generatedAt: results.generatedAt,
    scope: results.scope,
    score: results.overview.health.score,
    totals: results.totals,
    summary: {
      errors: count("error"),
      warnings: count("warning"),
      info: count("info"),
    },
    failed: findings.some((finding) => failing.includes(finding.severity)),
    findings,
    sections: Object.fromEntries(
      REPORT_SECTIONS.filter((name) => wanted(name) && results[name]).map(
        (name) => [name, results[name]],
      ),
    ),
  };
}
