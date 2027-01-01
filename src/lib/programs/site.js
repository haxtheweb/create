#!/usr/bin/env node
import { setTimeout } from "node:timers/promises";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import open from "open";
import * as p from "@clack/prompts";
import * as ejs from "ejs";
import color from "picocolors";
import { dump, load } from "js-yaml";

import { parse } from "node-html-parser";
import { merlinSays, communityStatement } from "../statements.js";
import {
  dashToCamel,
  interactiveExec,
  exec,
  runCommand,
  findAvailablePort,
  validateNpmClient,
  spawn,
  readConfigFile,
  validateDomain,
  initGitRepo,
  hasNameSpecialCharacters,
  rejectLeadingDash,
  rejectShellMetacharacters,
} from "../utils.js";
import {
  log,
  structuredOutputEnabled,
  writeData,
  isStructuredFormat,
} from "../logging.js";
import { startThemeShells } from "./theme-shell.js";
import {
  isSSRFError,
  resolveLocalPath,
  sanitizeIfString,
} from "../site-security.js";
import {
  enableKitFilePlugins,
  kitPluginIds,
  kitPluginReport,
  parseKitPlugins,
  promptKitPlugins,
} from "../kit-plugins.js";
import { t, getLanguage } from "../i18n.js";
import {
  BACKEND_CONFIG_FILE,
  bundledBackend,
  describeBackend,
  resolveBackend,
} from "../backend-source.js";
import * as waypointLib from "../waypoint.js";
import { normalizeSiteLanguage } from "../language-registry.js";
import { apiMessage, annotateApiBody } from "../api-messages.js";
import {
  addAlias,
  userAliasFile,
  PROJECT_ALIAS_FILE,
  normalizeAliasName,
} from "../site-aliases.js";
import {
  resolveLoginLinkBase,
  buildLoginLinkUrl,
  buildLoginLinkPath,
  loadMagicLinkStore,
  parseLoginLinkTtl,
  isPhpInstall,
  phpInstallError,
} from "../login-link.js";
import {
  loadSiteAddress,
  renameContext,
  renameSiteFolder,
  noticeLines,
} from "../site-rename.js";
import { finishHere } from "../site-here.js";
import {
  validateSite,
  parseRebuildTargets,
  defaultArchivePath,
  defaultExportPath,
  createSiteArchive,
  restoreSiteArchive,
  assertArchiveRestorable,
  readCliLogs,
  listSites,
  generateCount,
  placeholderPageHtml,
  copyToPrivateTemp,
} from "../site-tools.js";
import {
  REPORT_SECTIONS,
  REPORT_FAIL_ON,
  analyzerFolder,
  analyzeSiteFiles,
  buildSiteReport,
  reportSections,
} from "../site-report.js";

// Security (in-process-converters): the deprecated @haxtheweb/open-apis npm dependency was
// removed; converter calls now route in-process through haxcms-nodejs handlers
// via invokeRoute() (same pattern as download-skeleton below), so no cloud
// (open-apis.hax.cloud) URLs are referenced and the xlsx advisory is gone.
import packageJson from "../../../package.json" with { type: "json" };
import {
  FUNCTION_FILE as VERCEL_FUNCTION_FILE,
  apiSlugs as vercelApiSlugs,
  setupVercel,
} from "../vercel-setup.js";
import { shipLocalAssets } from "./local-assets.js";
import { recordPluginAssets } from "./static-plugin-assets.js";
import {
  PUBLISH_PROVIDERS,
  ghPagesTarget,
  githubPagesAddress,
  netlifyPublishArgs,
  prepareVercelBuild,
  publishGhPages,
  rememberPublish,
} from "./site-publish.js";
import { parseSiteConfigArgs, readSiteConfig } from "../site-config.js";
import {
  DEPLOY_STEPS,
  deployRsyncArgs,
  deployTarget,
  runDeploy,
} from "../site-deploy.js";
import * as haxcmsLib from "@haxtheweb/haxcms-nodejs/dist/lib/HAXCMS.js";
import * as allRoutesLib from "@haxtheweb/haxcms-nodejs/dist/lib/allRoutes.js";
import * as josfile from "@haxtheweb/haxcms-nodejs/dist/lib/JSONOutlineSchema.js";
const JSONOutlineSchema = josfile.default;
// Security (ssrf-guarded-fetch): reuse haxcms-nodejs' SSRF-guarded fetch wrapper so
// import/content/image fetches reject private/loopback/link-local/metadata
// IPs, cap redirects, and enforce timeouts — matching the server posture.
import * as safeFetchLib from "@haxtheweb/haxcms-nodejs/dist/lib/safeFetch.js";
import * as outlineUpkeepLib from "@haxtheweb/haxcms-nodejs/dist/lib/outlineUpkeep.js";
import * as pageMetadataLib from "@haxtheweb/haxcms-nodejs/dist/lib/sanitizePageMetadata.js";
const safeFetch = safeFetchLib.safeFetch;
const assertUrlNotSSRF = safeFetchLib.assertUrlNotSSRF;
const HAXCMS = haxcmsLib.HAXCMS;
const systemStructureContext = haxcmsLib.systemStructureContext;

let sysSurge = true;
// surge 0.40 reorganized the CLI: a bare `surge .` no longer publishes (it
// only prints project info); publishing is `surge . <domain>` or
// `surge . publish` (domain remembered in the project's CNAME file). Capture
// the installed version so the publish flow can fall back to the legacy
// `surge .` form on pre-0.40 installs.
let sysSurgeVersion = null;
exec("surge --version", (error, stdout) => {
  if (error) {
    sysSurge = false;
  } else {
    const versionMatch = String(stdout).match(/\d+\.\d+\.\d+/);
    sysSurgeVersion = versionMatch ? versionMatch[0] : null;
  }
});

let sysNetlify = true;
// from 21 on `netlify deploy` builds first unless told not to
let sysNetlifyVersion = null;
exec("netlify --version", (error, stdout) => {
  if (error) {
    sysNetlify = false;
  } else {
    const versionMatch = String(stdout).match(/\d+\.\d+\.\d+/);
    sysNetlifyVersion = versionMatch ? versionMatch[0] : null;
  }
});

let sysVercel = true;
exec("vercel --version", (error) => {
  if (error) {
    sysVercel = false;
  }
});

let sysRsync = true;
exec("rsync --version", (error) => {
  if (error) {
    sysRsync = false;
  }
});

// Security (confirmed-pinned-installs): publish CLIs are only installed globally after the user
// agrees (or passed --y), and pinned to the major version current when this
// was written so a hijacked or breaking new major is never pulled in silently.
export const PUBLISH_CLI_PACKAGES = {
  surge: "surge@^0.46.0",
  netlify: "netlify-cli@^27.13.0",
  vercel: "vercel@^64.5.0",
};

// ask before a global install (skipped with --y); throws if declined
export async function confirmPublishCliInstall(tool, commandRun) {
  if (commandRun.options.y) {
    return;
  }
  const approved = await p.confirm({
    message: t("sitePublishCliInstallConfirm", {
      command: `npm install --global ${PUBLISH_CLI_PACKAGES[tool]}`,
    }),
    initialValue: true,
  });
  if (p.isCancel(approved) || !approved) {
    throw new Error(t("sitePublishCliInstallDeclined", { tool: tool }));
  }
}

export function installPublishCli(tool) {
  return runCommand("npm", ["install", "--global", PUBLISH_CLI_PACKAGES[tool]]);
}

// Security (no-leading-dash, validated-cli-options): one check for rsync source / destination /
// exclude values, whether they come from flags or prompts. Returns an error
// message (for prompt validate callbacks) or undefined when the value is OK.
export function rsyncArgError(value, optionName) {
  try {
    rejectShellMetacharacters(value, optionName);
    rejectLeadingDash(value, optionName);
  } catch (e) {
    return e.message;
  }
  return undefined;
}

let haxcmsNodejsCli = null;

async function getHaxcmsNodejsCli() {
  if (!haxcmsNodejsCli) {
    haxcmsNodejsCli = await import("@haxtheweb/haxcms-nodejs/dist/cli.js");
  }
  return haxcmsNodejsCli;
}

// fake response class so we can capture the response from the headless route as opposed to print to console
// this way we can handle as data or if use is requesting output format to change we can respond
class Res {
  constructor() {
    this.query = {};
    this.data = null;
    this.statusCode = null;
  }
  send(data) {
    this.data = data;
    return this;
  }
  status(status) {
    this.statusCode = status;
    return this;
  }
  json(data) {
    // same message codes the haxcms-nodejs HTTP server adds (issues#3157)
    this.data = annotateApiBody(
      JSON.parse(JSON.stringify(data)),
      this.statusCode === null ? 200 : this.statusCode,
    );
    return this;
  }
  sendStatus(status) {
    this.statusCode = status;
    this.data = status;
    return this;
  }
  setHeader() {
    return this;
  }
}

// Security (in-process-converters): params added so the site/import/:platform dispatcher
// (replacing the open-apis broker) can receive the platform name in-process.
// Backward-compatible: existing callers omit params, defaulting to {}.
async function invokeRoute(
  routeHandler,
  body = {},
  query = {},
  params = {},
  files = undefined,
) {
  let res = new Res();
  // Site-scoped reads (site:search, site:tags, site:blocks, site:analytics,
  // site:list-files) pass query.siteName; set the auth context so
  // isAnonymousSiteApiRequest sees the CLI as authenticated and hidden/
  // unpublished items are included for the CLI owner. System-route calls
  // (site creation, skeletons, download-skeleton, save-as-template) pass no
  // siteName and never read haxcmsSiteApiAuth, so they are unaffected.
  const siteAuthContext = query.siteName
    ? {
        siteName: query.siteName,
        authenticated: true,
        securityLevel: "authenticated-site",
      }
    : undefined;
  const run = () =>
    routeHandler(
      {
        body: body,
        query: query,
        params: params,
        headers: {
          "x-haxcms-user-token": query.user_token || "fakeToken",
          "x-haxcms-site-token": query.site_token || "fakeToken",
          "x-hax-actor": cliActor(),
        },
        haxcmsSiteApiAuth: siteAuthContext,
        // file importer routes read their upload from req.files
        files: files,
      },
      res,
    );
  // haxtheweb/issues#3191: route handlers run in-process here, so the web
  // server's commit wrapper never sees them; give their commits the same
  // "[actor:operationId:txn]" prefix it would.
  const commitContext = cliCommitContextFor(routeHandler);
  if (commitContext) {
    await commitContextLib.runWithCommitContext(commitContext, run);
  } else {
    await run();
  }
  return res;
}

// haxtheweb/issues#3191: HAXcms records who made each change in a site's git
// history. Older haxcms-nodejs releases have no commitContext module; then
// commits are simply not prefixed, as before.
let commitContextLib = null;
try {
  // optional: only in haxcms-nodejs releases with commit op codes

  commitContextLib = require("@haxtheweb/haxcms-nodejs/dist/lib/commitContext.js");
} catch {
  commitContextLib = null;
}
// haxtheweb/issues#3327: haxcms-nodejs renders the pages a static host
// serves (metadata, structured data and each page's text in the HTML).
// Older releases have no renderer; then a static publish ships the
// ghpages.html shell alone, as before.
let staticPagesLib = null;
try {
  // optional: only in haxcms-nodejs releases with the static page renderer

  staticPagesLib = require("@haxtheweb/haxcms-nodejs/dist/lib/staticPages.js");
} catch {
  staticPagesLib = null;
}

// haxtheweb/issues#3513: which plugins a static copy carries and which of
// its pages use blocks that need the live site. Older releases have none;
// then nothing is reported.
let staticPluginsLib = null;
try {
  // optional: only in haxcms-nodejs releases that carry plugin front ends

  staticPluginsLib = require("@haxtheweb/haxcms-nodejs/dist/lib/plugins/staticPlugins.js");
} catch {
  staticPluginsLib = null;
}

// haxtheweb/issues#3364: importer plugins (import.platform) run through the
// installed haxcms-nodejs's plugin system, the same one the dashboard and
// haxcms-mcp use. Older releases have none; then only core's importers exist.
let pluginSystemLib = null;
try {
  // optional: only in haxcms-nodejs releases with the plugin platform

  pluginSystemLib = require("@haxtheweb/haxcms-nodejs/dist/lib/plugins/pluginSystem.js");
} catch {
  pluginSystemLib = null;
}

/**
 * The importer plugins the CLI offers: the enabled import.platform plugins
 * that list the cli surface (hidden helpers never), each with what it asks
 * for ({ id, title, description, input, uploads }). Empty when the plugin
 * system is off or the installed haxcms-nodejs has none.
 * @returns {Promise<Array>}
 */
export async function pluginImporters() {
  if (!pluginSystemLib || process.env.HAXCMS_PLUGINS === "off") {
    return [];
  }
  try {
    if (
      typeof pluginSystemLib.engineAvailable === "function" &&
      !(await pluginSystemLib.engineAvailable())
    ) {
      return [];
    }
    const h = await pluginSystemLib.systemHost({ user: null });
    return h && typeof h.contractImplementers === "function"
      ? h.contractImplementers("import.platform", { surface: "cli" })
      : [];
  } catch {
    return [];
  }
}

/**
 * The importer plugin an --import-structure names: its id (importer-hugo) or
 * its id without "importer-" (hugo), the names site/import/:platform takes.
 * @param {Array} importers from pluginImporters()
 * @param {string} name
 * @returns {Object|null}
 */
export function pluginImporterFor(importers, name) {
  const want = String(name || "")
    .toLowerCase()
    .trim();
  if (want === "" || !Array.isArray(importers)) {
    return null;
  }
  return (
    importers.find((row) => row && row.id === want) ||
    importers.find((row) => row && row.id === `importer-${want}`) ||
    null
  );
}

/**
 * The live-server files a static host must not ship as they are (llms.txt
 * linking x/api routes, .well-known/api-catalog advertising the API), as the
 * installed haxcms-nodejs names them. Its renderStaticPages returns the
 * static replacement where there is one. [] with a release that has no list,
 * so an older renderer's site keeps those files.
 */
// a rendered page (index.html, <slug>/index.html), not one of the alternate
// format files or llms.txt renderStaticPages also returns
function isRenderedPagePath(relative) {
  return /(^|\/)index\.html$/.test(String(relative));
}

// the site's redirects (haxtheweb/issues#3580)
const STATIC_REDIRECTS_FILE = "_config/settings/redirects.json";

export function staticHostLiveOnlyFiles() {
  const list =
    staticPagesLib && Array.isArray(staticPagesLib.STATIC_HOST_LIVE_ONLY)
      ? staticPagesLib.STATIC_HOST_LIVE_ONLY
      : [];
  return list.filter(
    (relative) =>
      typeof relative === "string" &&
      relative !== "" &&
      !path.isAbsolute(relative) &&
      !relative.split(/[\\/]/).includes(".."),
  );
}
// a person ran the CLI unless --agent / HAX_ACTOR=agent says an agent did
export function cliActor() {
  return String(process.env.HAX_ACTOR || "").toLowerCase() === "agent"
    ? "agent"
    : "human";
}
let routeOperationIndex = null;
// handler function -> the write route it is registered for, so invokeRoute
// callers do not have to pass route keys around. A handler registered for
// more than one route, or for a read as well (e.g. GET and POST skeletons),
// is ambiguous: invokeRoute cannot tell which call it is, so it gets no
// context rather than a wrong one.
function routeFor(handler) {
  if (!routeOperationIndex) {
    const routes = new Map();
    const all = allRoutesLib.allRoutes || {};
    for (const scope of ["system", "site"]) {
      const map = all[scope] && all[scope].map ? all[scope].map : {};
      for (const method of Object.keys(map)) {
        for (const key of Object.keys(map[method])) {
          const fn = map[method][key];
          if (!routes.has(fn)) {
            routes.set(fn, []);
          }
          routes.get(fn).push({ scope: scope, method: method, key: key });
        }
      }
    }
    routeOperationIndex = new Map();
    for (const [fn, list] of routes) {
      if (list.length === 1 && list[0].method !== "get") {
        routeOperationIndex.set(fn, list[0]);
      }
    }
  }
  return routeOperationIndex.get(handler) || null;
}
// the commit context for one in-process write route call, or null for reads,
// ambiguous handlers, and when the installed haxcms-nodejs has no commit op
// codes. The operationId is looked up only if the call actually commits
// (the first lookup reads both OpenAPI specs).
export function cliCommitContextFor(handler) {
  if (!commitContextLib) {
    return null;
  }
  const route = routeFor(handler);
  if (!route) {
    return null;
  }
  const context = commitContextLib.createRequestCommitContext(
    { headers: { "x-hax-actor": cliActor() } },
    "",
  );
  let op = null;
  Object.defineProperty(context, "op", {
    enumerable: true,
    get() {
      if (op === null) {
        op = commitContextLib.getOperationId(
          route.scope,
          route.method,
          route.key,
        );
      }
      return op;
    },
  });
  return context;
}
// Security (in-process-converters): map --import-structure names to on-prem haxcms-nodejs
// route handlers (replaces the deprecated @haxtheweb/open-apis broker). Platform
// converters go through the site/import/:platform dispatcher with the source URL;
// file importers (routeKey) are the backends' upload routes and are handed the
// local file named by --import-site. evolutionToSite (custom zip upload) is
// intentionally absent and falls through to the hidden-methodologies branch below.
export const IMPORT_STRUCTURE_MAP = {
  haxcmsToSite: { platform: "haxcms" },
  pressbooksToSite: { platform: "pressbooks" },
  gitbookToSite: { platform: "gitbook" },
  notionToSite: { platform: "notion" },
  elmslnToSite: { platform: "elmsln" },
  ploneToSite: { platform: "plone" },
  wordpressPagesToSite: { platform: "wordpress" },
  drupalToSite: { platform: "drupal" },
  openstaxToSite: { platform: "openstax" },
  vitepressToSite: { platform: "vitepress" },
  quartoToSite: { platform: "quarto" },
  htmlToSite: { platform: "html" },
  docxToSite: { routeKey: "actions/import-docx" },
  odtToSite: { routeKey: "actions/import-odt" },
  pdfToSite: { routeKey: "actions/import-pdf" },
  pptxToSite: { routeKey: "actions/import-pptx" },
  odpToSite: { routeKey: "actions/import-odp" },
  xlsxToSite: { routeKey: "actions/import-xlsx" },
  // the spreadsheet route reads .ods with the same columns
  odsToSite: { routeKey: "actions/import-xlsx" },
  // .txt is read as Markdown
  mdToSite: { routeKey: "actions/import-md" },
};
// A local file given to --import-site with no --import-structure picks its
// file importer from the extension.
export const IMPORT_STRUCTURE_FOR_EXTENSION = {
  docx: "docxToSite",
  odt: "odtToSite",
  pdf: "pdfToSite",
  pptx: "pptxToSite",
  odp: "odpToSite",
  xlsx: "xlsxToSite",
  xls: "xlsxToSite",
  ods: "odsToSite",
  md: "mdToSite",
  markdown: "mdToSite",
  txt: "mdToSite",
};
/**
 * The upload a file importer route reads (req.files) for the local file named
 * by --import-site, or null when it is not an existing file (a URL, a
 * directory, a missing path).
 * @param {string} source
 * @param {string} [cwd]
 * @returns {Array<{originalname: string, path: string}>|null}
 */
export function importFileUpload(source, cwd) {
  if (
    typeof source !== "string" ||
    source === "" ||
    /^[a-z][a-z0-9+.-]*:\/\//i.test(source)
  ) {
    return null;
  }
  const filePath = path.resolve(cwd || process.cwd(), source);
  let stat = null;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return null;
  }
  if (!stat.isFile()) {
    return null;
  }
  return [{ originalname: path.basename(filePath), path: filePath }];
}
/**
 * The --import-structure to use for an --import-site source when none was
 * given: a local file's importer by extension, else HAXcms to HAXcms.
 * @param {string} source
 * @param {string} [cwd]
 * @returns {string}
 */
export function defaultImportStructure(source, cwd) {
  if (importFileUpload(source, cwd)) {
    const ext = path.extname(source).slice(1).toLowerCase();
    if (IMPORT_STRUCTURE_FOR_EXTENSION[ext]) {
      return IMPORT_STRUCTURE_FOR_EXTENSION[ext];
    }
  }
  return "haxcmsToSite";
}
/**
 * A command that was asked for wrongly: create.js prints the message alone,
 * with no stack, and exits 1 so a script sees that nothing was made.
 */
export class UsageError extends Error {}

/**
 * The kinds of content --import-include names (haxtheweb/issues#3585), checked
 * against what the importer says can be chosen for this source. A name it does
 * not know is an error: the importer would drop it, and with none left bring
 * everything over.
 * @param {string} include the option's value, names separated by commas
 * @param {Object|null} inspected site/import/:platform/inspect's data
 * @returns {string[]}
 */
export function importIncludeKinds(include, inspected) {
  const kinds = [
    ...new Set(
      String(include)
        .split(",")
        .map((kind) => kind.trim())
        .filter((kind) => kind !== ""),
    ),
  ];
  const available =
    inspected && Array.isArray(inspected.selectable)
      ? inspected.selectable
      : [];
  if (!available.length) {
    throw new UsageError(
      t("siteImportIncludeNoChoice", { flag: "--import-include" }),
    );
  }
  const unknown = kinds.filter((kind) => !available.includes(kind));
  if (unknown.length || !kinds.length) {
    throw new UsageError(
      t("siteImportIncludeUnknown", {
        unknown: unknown.join(", ") || '""',
        available: available.join(", "),
      }),
    );
  }
  return kinds;
}
// Build the build.files map for a scraped Drupal7 book-print-html page: each
// <img src="/..."> (absolute-path, not protocol-relative //) is recorded as
// files[relativeSrc] = absoluteImgUrl so the backend's bulk-import path can
// download it. The leading slash is stripped from the key because both
// backends' normalizeBulkImportName() reject keys that start with '/' (the
// file is saved relative to files/ anyway). Each image URL is SSRF-validated
// before being recorded. Returns { files, skipped } where skipped lists the
// SSRF-rejected URLs for caller logging. Exported for unit testing.
export async function buildDrupalImageFilesMap(
  html,
  origin,
  { assertUrlNotSSRF } = {},
) {
  const files = {};
  const skipped = [];
  if (typeof html !== "string" || html === "") {
    return { files, skipped };
  }
  const dom = parse(html);
  for (const image of dom.querySelectorAll("img[src^='/']")) {
    const imgSrc = image.getAttribute("src");
    if (!imgSrc || imgSrc.startsWith("//")) {
      continue;
    }
    const imgUrl = `${origin}${imgSrc}`;
    if (typeof assertUrlNotSSRF === "function") {
      try {
        await assertUrlNotSSRF(imgUrl);
      } catch {
        skipped.push(imgUrl);
        continue;
      }
    }
    // strip leading slashes so the key is files/-relative, not absolute;
    // both backends reject leading-slash keys via normalizeBulkImportName.
    const relativeSrc = imgSrc.replace(/^\/+/, "");
    if (relativeSrc) {
      files[relativeSrc] = imgUrl;
    }
  }
  return { files, skipped };
}
export function formatStructuredOutput(commandRun, value) {
  if (commandRun.options.format === "yaml") {
    return dump(value);
  }
  if (typeof value === "string") {
    return value;
  }
  return JSON.stringify(value, null, 2);
}

// haxtheweb/issues#3542 V19: node:add / node:edit answer with a
// machine-readable result only for --output-format json|yaml (their --format
// is the content format). Returns true when it wrote one.
export function nodeResultOutput(commandRun, value) {
  const options = (commandRun && commandRun.options) || {};
  const format = options.outputFormat;
  if (!isStructuredFormat(format)) {
    return false;
  }
  writeData(format === "yaml" ? dump(value) : JSON.stringify(value, null, 2));
  return true;
}

// the fields of a page node:add / node:edit report
export function nodeResultFields(item) {
  const source = item && typeof item === "object" ? item : {};
  const out = {};
  ["id", "title", "slug", "parent", "order"].forEach((field) => {
    if (typeof source[field] !== "undefined") {
      out[field] = source[field];
    }
  });
  return out;
}

function logStructuredOutput(commandRun, value, level = "info") {
  // --format json|yaml: the payload is the only thing written to stdout
  if (level === "info" && structuredOutputEnabled()) {
    writeData(formatStructuredOutput(commandRun, value));
    return;
  }
  log(formatStructuredOutput(commandRun, value), level);
}

export function formatErrorForLogging(error) {
  if (error === null || error === undefined) {
    return "Unknown error";
  }
  if (
    error &&
    typeof error.stderr === "string" &&
    error.stderr.trim().length > 0
  ) {
    return error.stderr.trim();
  }
  if (
    error &&
    typeof error.stdout === "string" &&
    error.stdout.trim().length > 0
  ) {
    return error.stdout.trim();
  }
  if (
    error &&
    typeof error.message === "string" &&
    error.message.trim().length > 0
  ) {
    return error.message.trim();
  }
  if (typeof error === "string" && error.trim().length > 0) {
    return error.trim();
  }
  try {
    const serializedError = JSON.stringify(error);
    if (serializedError && serializedError !== "{}") {
      return serializedError;
    }
  } catch {
    // best-effort serialization attempt failed; fall through to the generic message
  }
  return "Unknown error";
}

// Offline fix (issue #2993): `npx @haxtheweb/haxcms-nodejs` has to touch the
// npm registry to resolve/verify the package, which hangs or fails outright
// when there is no network connection (e.g. airplane mode). haxcms-nodejs is
// already a direct dependency of this CLI (see package.json), so resolve and
// spawn its bin entry directly out of create's own node_modules instead of
// shelling out through npx. Falls back to the original npx invocation if
// local resolution or the direct spawn fails, so unusual install layouts
// keep working exactly as before.
export function resolveHaxcmsNodejsBin() {
  const bundled = bundledBackend((request) => require.resolve(request));
  return bundled ? bundled.entry : null;
}

// Security: the npx fallback downloads and runs code from the registry, so it
// is pinned to the same semver range this package depends on rather than
// whatever "latest" is, and the user is asked first (skipped with --y or when
// there is no TTY to answer, where npx's own install gating applies).
export const HAXCMS_NODEJS_FALLBACK_SPEC = `@haxtheweb/haxcms-nodejs@${packageJson.dependencies["@haxtheweb/haxcms-nodejs"]}`;

export async function execNpxHaxcmsNodejsFallback(cwd, env, assumeYes) {
  if (!assumeYes && process.stdin.isTTY) {
    const approved = await p.confirm({
      message: t("siteNpxFallbackConfirm", {
        command: `npx ${HAXCMS_NODEJS_FALLBACK_SPEC}`,
      }),
      initialValue: true,
    });
    if (p.isCancel(approved) || !approved) {
      throw new Error(t("siteNpxFallbackDeclined"));
    }
  }
  return runCommand("npx", [HAXCMS_NODEJS_FALLBACK_SPEC], { cwd, env });
}

// Security (loopback-dev-server): every local launch runs haxcms-nodejs with
// HAXCMS_DISABLE_JWT_CHECKS, i.e. with no login. Newer haxcms-nodejs binds
// 127.0.0.1 on its own in that mode, but the published 26.8.x line this CLI
// still depends on binds every interface, so the CLI pins the bind address
// itself rather than trusting the server to. An explicit HAXCMS_HOST in the
// caller's environment is honoured (that is the documented override).
export const LOCAL_HAXCMS_HOST = "127.0.0.1";

export function localHaxcmsServerEnv(baseEnv = process.env, extra = {}) {
  const env = { ...baseEnv, ...extra };
  if (
    typeof env.HAXCMS_HOST !== "string" ||
    env.HAXCMS_HOST.trim().length === 0
  ) {
    env.HAXCMS_HOST = LOCAL_HAXCMS_HOST;
  }
  return env;
}

// Launches the local HAXcms server for site:start/site:serve/site creation's
// launch-on-create flow. Prefers spawning the already-installed dependency
// in-process (no network required); only falls back to `npx` if that isn't
// possible.
// haxtheweb/issues#3495: `launch.backend` (--backend), HAXCMS_NODEJS_PATH in
// `env`, or a path saved with `hax backend set` runs a haxcms-nodejs checkout
// instead (see ../backend-source.js). Every launch prints which backend it
// runs, to stderr so it never mixes with data on stdout. A chosen checkout
// that can't run rejects with a BackendError instead of quietly running the
// bundled copy.
export function readSavedBackendPath() {
  return readConfigFile(BACKEND_CONFIG_FILE);
}

export function announceBackend(backend, quiet = false) {
  if (quiet) {
    return;
  }
  process.stderr.write(
    `${color.dim("⚙️ ")} ${describeBackend(backend, HAXCMS_NODEJS_FALLBACK_SPEC)}\n`,
  );
  if (backend.stale) {
    process.stderr.write(
      `${color.yellow(
        t("backendStaleDist", {
          path: backend.root,
          command: `cd ${backend.root} && npm run build`,
        }),
      )}\n`,
    );
  }
}

export function spawnHaxcmsNodejs(cwd, env, assumeYes, launch = {}) {
  let backend;
  try {
    backend = resolveBackend({
      flag: launch.backend,
      env: env || {},
      config: readSavedBackendPath(),
    });
  } catch (e) {
    return Promise.reject(e);
  }
  announceBackend(backend, launch.quiet);
  if (backend.source === "npx") {
    return execNpxHaxcmsNodejsFallback(cwd, env, assumeYes);
  }
  const resolvedBin = backend.entry;
  return new Promise((resolve, reject) => {
    let settled = false;
    const child = spawn(process.execPath, [resolvedBin], {
      cwd,
      env,
      stdio: "inherit",
    });
    child.on("error", (err) => {
      if (settled) {
        return;
      }
      settled = true;
      if (backend.source === "checkout") {
        // a deliberately chosen checkout never silently becomes npm's copy
        reject(err);
        return;
      }
      // local resolution succeeded but spawning node directly failed for some
      // reason (permissions, corrupted install, etc); fall back to npx.
      execNpxHaxcmsNodejsFallback(cwd, env, assumeYes).then(resolve, reject);
    });
    child.on("exit", (code) => {
      if (settled) {
        return;
      }
      settled = true;
      // normal server shutdown (Ctrl+C) exits via signal with a null code;
      // treat that the same as a clean exit rather than an error.
      if (code === 0 || code === null) {
        resolve();
      } else {
        reject(new Error(`haxcms-nodejs exited with code ${code}`));
      }
    });
  });
}

// Issue #3116 + surge 0.40 CLI reorganization: `surge .` alone no longer
// publishes, so every publish invocation needs either a domain or the
// `publish` verb. Unknown version (probe skipped/mocked, or a fresh global
// install) assumes the modern grammar, which is what npm ships today.
export function surgeUsesNewGrammar(version = sysSurgeVersion) {
  if (typeof version !== "string" || !/^\d+\.\d+/.test(version)) {
    return true;
  }
  const [major, minor] = version.split(".").map((part) => parseInt(part, 10));
  if (!Number.isFinite(major) || !Number.isFinite(minor)) {
    return true;
  }
  return major > 0 || (major === 0 && minor >= 40);
}

// surge remembers a project's domain in a CNAME file at the root of the
// published directory (a convention shared with GitHub Pages) and never
// overwrites it, so repeat publishes can resolve the same target without
// being told the domain again.
export function readSurgeCnameDomain(siteDirectory) {
  try {
    const cnamePath = path.join(siteDirectory, "CNAME");
    if (fs.existsSync(cnamePath)) {
      const domain = fs.readFileSync(cnamePath, "utf8").trim();
      if (domain) {
        return domain;
      }
    }
  } catch {
    // best-effort read; publish without a remembered domain
  }
  return null;
}

export function cleanupSiteForPublish(siteDirectory) {
  const brokenSymlinks = [];
  try {
    if (!fs.existsSync(siteDirectory)) {
      return brokenSymlinks;
    }
    // Scan recursively for broken symlinks
    function scanDir(dir) {
      let items = [];
      try {
        items = fs.readdirSync(dir);
      } catch {
        return;
      }
      for (const item of items) {
        const itemPath = path.join(dir, item);
        let lstat;
        try {
          lstat = fs.lstatSync(itemPath);
        } catch {
          continue;
        }
        if (lstat.isSymbolicLink()) {
          try {
            fs.statSync(itemPath);
          } catch {
            // Broken symlink: statSync fails but lstatSync succeeded
            brokenSymlinks.push(itemPath);
            try {
              fs.unlinkSync(itemPath);
            } catch {
              // Ignore unlink errors
            }
          }
        } else if (
          lstat.isDirectory() &&
          item !== "node_modules" &&
          item !== ".git"
        ) {
          scanDir(itemPath);
        }
      }
    }
    scanDir(siteDirectory);
  } catch {
    // Silent failure; cleanup is best-effort
  }
  return brokenSymlinks;
}

export function fixLegacyIgnoreFile(siteDirectory, ignoreFileName) {
  const ignoreFilePath = path.join(siteDirectory, ignoreFileName);
  if (!fs.existsSync(ignoreFilePath)) {
    return false;
  }
  try {
    let contents = fs.readFileSync(ignoreFilePath, "utf8");
    // Legacy templates had !node_modules/ which is the wrong syntax for
    // excluding directories. If we find that exact line, replace the whole file.
    if (contents.includes("!node_modules/")) {
      let newContents = "";
      if (ignoreFileName === ".surgeignore") {
        newContents = `node_modules
dist
!custom/build
!build/es6/node_modules
!build/es6/node_modules/**

# Version control
.git/

# IDE files
.vscode/
.idea/

# Local files
.DS_Store
Thumbs.db

# Logs
logs
*.log

# HAX development artifacts
.cache/
.tmp/
`;
      } else if (ignoreFileName === ".netlifyignore") {
        newContents = `node_modules
dist
!custom/build
!build/es6/node_modules
!build/es6/node_modules/**

# Local files
.DS_Store
Thumbs.db

# Logs
logs
*.log

# Development files
.env.local
.env.development.local
.env.test.local
.env.production.local

# IDE files
.vscode/
.idea/

# Version control
.git/

# HAX development artifacts
.cache/
.tmp/
`;
      } else if (ignoreFileName === ".vercelignore") {
        newContents = `node_modules
dist
!custom/build
!build/es6/node_modules
!build/es6/node_modules/**

# Local files
.DS_Store
Thumbs.db

# Logs
logs
*.log
npm-debug.log*
yarn-debug.log*
yarn-error.log*

# Development files
.env.local
.env.development.local
.env.test.local
.env.production.local

# IDE files
.vscode/
.idea/

# Version control
.git/

# Cache directories
.cache/
.tmp/
`;
      }
      if (newContents) {
        fs.writeFileSync(ignoreFilePath, newContents);
        return true;
      }
    }
  } catch {
    // Silent failure; fix is best-effort
  }
  return false;
}

// haxtheweb/issues#3104: llms-full.txt is the whole site as one markdown
// document for AI agents. HAXcms servers answer it on request; a static host
// has no server, so the publish step writes it as a file. Same format and
// visibility rule as GET x/api/v1/site/export/md for an anonymous caller
// (haxcms-nodejs src/siteRoutes/v1/exports.js buildSiteExportMarkdown).
// Directories where this process wrote llms-full.txt, so restore can remove
// it again: on a HAXcms server a stale file on disk would shadow the live one.
const llmsFullWrittenFor = new Set();

function isMetadataFalse(value) {
  if (value === false || value === 0) {
    return true;
  }
  return (
    typeof value === "string" &&
    ["0", "false", "no", "off"].includes(value.trim().toLowerCase())
  );
}

function isMetadataTrue(value) {
  if (value === true || value === 1) {
    return true;
  }
  return (
    typeof value === "string" &&
    ["1", "true", "yes", "on"].includes(value.trim().toLowerCase())
  );
}

// published and not hidden from the menu (site API anonymous rule)
function isItemVisibleForLlmsFull(item) {
  if (!item || typeof item !== "object") {
    return false;
  }
  const metadata =
    item.metadata && typeof item.metadata === "object" ? item.metadata : {};
  if (
    Object.prototype.hasOwnProperty.call(metadata, "published") &&
    isMetadataFalse(metadata.published)
  ) {
    return false;
  }
  if (
    Object.prototype.hasOwnProperty.call(metadata, "hideInMenu") &&
    isMetadataTrue(metadata.hideInMenu)
  ) {
    return false;
  }
  return true;
}

function encodeSlugPathForLlmsFull(slug = "") {
  return String(slug)
    .split("/")
    .map((part) => part.trim())
    .filter((part) => part !== "")
    .map((part) => encodeURIComponent(part))
    .join("/");
}

/**
 * Build llms-full.txt for a site directory, or return null when the site is
 * private or has no readable site.json.
 */
/**
 * @description The readable text of a page's HTML: no markup, script or
 * style content, a blank line after each block and a line break for <br>.
 * The HTML is parsed, so text that only looks like a tag once other tags are
 * removed stays text.
 * @param {string} html page HTML
 * @returns {string}
 */
export function htmlToPageText(html) {
  const root = parse(String(html || ""));
  root.querySelectorAll("script, style").forEach((el) => {
    el.replaceWith(" ");
  });
  root.querySelectorAll("br").forEach((el) => {
    el.replaceWith("\n");
  });
  root
    .querySelectorAll(
      "p, div, h1, h2, h3, h4, h5, h6, li, section, article, blockquote",
    )
    .forEach((el) => {
      el.insertAdjacentHTML("afterend", "\n\n");
    });
  return root.rawText.replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n");
}

export function buildStaticLlmsFull(siteDirectory) {
  let manifest;
  try {
    manifest = JSON.parse(
      fs.readFileSync(path.join(siteDirectory, "site.json"), "utf8"),
    );
  } catch {
    return null;
  }
  if (!manifest || typeof manifest !== "object") {
    return null;
  }
  const settings =
    manifest.metadata &&
    manifest.metadata.site &&
    manifest.metadata.site.settings
      ? manifest.metadata.site.settings
      : {};
  if (isMetadataTrue(settings.private)) {
    return null;
  }
  let items = Array.isArray(manifest.items)
    ? manifest.items.filter((item) => item)
    : [];
  try {
    const jos = new JSONOutlineSchema();
    jos.items = items;
    items = jos.orderTree(items);
  } catch {
    // keep site.json order
  }
  const domain =
    manifest.metadata && manifest.metadata.site
      ? manifest.metadata.site.domain
      : "";
  const pageUrlBase =
    typeof domain === "string" && /^https?:\/\//i.test(domain)
      ? domain.replace(/\/+$/, "") + "/"
      : "/";
  const parts = [
    `# ${manifest.title ? String(manifest.title) : (manifest.metadata && manifest.metadata.site && manifest.metadata.site.name) || "Site export"}`,
  ];
  const description = manifest.description
    ? String(manifest.description).replace(/\s+/g, " ").trim()
    : "";
  if (description !== "") {
    parts.push("");
    parts.push(`> ${description}`);
  }
  const realSiteDirectory = fs.realpathSync(siteDirectory);
  for (const item of items) {
    if (!isItemVisibleForLlmsFull(item)) {
      continue;
    }
    parts.push("");
    parts.push(`## ${item.title || item.slug || item.id || "Item export"}`);
    parts.push("");
    if (item.slug) {
      parts.push(
        `Source: ${pageUrlBase}${encodeSlugPathForLlmsFull(item.slug)}`,
      );
      parts.push("");
    }
    let body = "";
    if (
      typeof item.location === "string" &&
      item.location !== "" &&
      !item.location.includes("..")
    ) {
      const markdownLocation = /\.html?$/i.test(item.location)
        ? item.location.replace(/\.html?$/i, ".md")
        : `${item.location}.md`;
      const htmlPath = path.resolve(realSiteDirectory, item.location);
      const markdownPath = path.resolve(realSiteDirectory, markdownLocation);
      if (
        markdownPath.startsWith(realSiteDirectory + path.sep) &&
        fs.existsSync(markdownPath)
      ) {
        // the save-time sidecar, same source the servers use
        body = fs.readFileSync(markdownPath, "utf8");
      } else if (
        htmlPath.startsWith(realSiteDirectory + path.sep) &&
        fs.existsSync(htmlPath)
      ) {
        // no sidecar: fall back to the page text
        body = htmlToPageText(fs.readFileSync(htmlPath, "utf8"));
      }
    }
    parts.push(String(body).trim());
  }
  return parts.join("\n").trim() + "\n";
}

/**
 * Write llms-full.txt into a site directory for a static publish. Returns
 * true when written. Never overwrites a file this process didn't create.
 */
export function writeStaticLlmsFull(siteDirectory) {
  try {
    const target = path.join(siteDirectory, "llms-full.txt");
    if (
      fs.existsSync(target) &&
      !llmsFullWrittenFor.has(path.resolve(siteDirectory))
    ) {
      return false;
    }
    const markdown = buildStaticLlmsFull(siteDirectory);
    if (markdown === null) {
      return false;
    }
    fs.writeFileSync(target, markdown);
    llmsFullWrittenFor.add(path.resolve(siteDirectory));
    return true;
  } catch {
    // best-effort; never block a publish
    return false;
  }
}

/**
 * Remove an llms-full.txt this process wrote for a static publish.
 */
export function removeStaticLlmsFull(siteDirectory) {
  const key = path.resolve(siteDirectory);
  if (!llmsFullWrittenFor.has(key)) {
    return false;
  }
  llmsFullWrittenFor.delete(key);
  try {
    fs.unlinkSync(path.join(siteDirectory, "llms-full.txt"));
    return true;
  } catch {
    return false;
  }
}

// Local build artifacts that must not be shipped to a static host. They are
// moved aside (never deleted) for the duration of the publish and moved back
// afterwards: `build/` can be a real directory holding a user's unbundled
// build, and wc-registry.json is regenerated only by a full rebuild, so
// deleting them from the live site was data loss when a publish was declined
// or crashed. Nothing in this flow ever rm's a real directory.
const STATIC_PUBLISH_ARTIFACTS = ["build", "wc-registry.json"];
// links to the legacy-browser shims older sites still hold (paths the site
// folder contract has retired); they point into a multi-site install a static
// host does not have. Exact names, so a site's own assets are never touched.
const STATIC_PUBLISH_RETIRED_ASSETS = [
  path.join("assets", "babel-top.js"),
  path.join("assets", "babel-bottom.js"),
];
// folders the stash holds single files from (the retired assets, and the live-only
// .well-known/api-catalog); the site keeps the folder itself, so unstash moves
// their files back one by one
const STATIC_PUBLISH_NESTED_DIRS = ["assets", ".well-known"];

/**
 * Sibling directory (outside the site, so it can't be published) where the
 * artifacts are parked during a static publish. Deterministic so a restore
 * can find a stash left behind by a crashed run.
 */
export function staticPublishStashDir(siteDirectory) {
  const resolved = path.resolve(siteDirectory);
  return path.join(
    path.dirname(resolved),
    `.${path.basename(resolved)}.hax-publish-stash`,
  );
}

function lexists(target) {
  try {
    fs.lstatSync(target);
    return true;
  } catch {
    return false;
  }
}

// rename src -> dest without ever overwriting an existing dest; returns
// true on success, false if left in place.
function moveAside(src, dest) {
  if (!lexists(src) || lexists(dest)) {
    return false;
  }
  try {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.renameSync(src, dest);
    return true;
  } catch {
    return false;
  }
}

/**
 * Move the local-only build artifacts out of the site into the stash dir.
 * Returns { stashDir, moved: [relative paths], skipped: [relative paths] };
 * skipped entries were left in place untouched (never deleted).
 */
export function stashStaticPublishArtifacts(siteDirectory) {
  const stashDir = staticPublishStashDir(siteDirectory);
  const result = { stashDir, moved: [], skipped: [] };
  // live-only files go aside too; the static copies renderStaticPages
  // returns are written in their place and removed again on restore
  const candidates = [
    ...STATIC_PUBLISH_ARTIFACTS,
    ...STATIC_PUBLISH_RETIRED_ASSETS,
    ...staticHostLiveOnlyFiles(),
  ];
  for (const rel of candidates) {
    const src = path.join(siteDirectory, rel);
    if (!lexists(src)) {
      continue;
    }
    if (moveAside(src, path.join(stashDir, rel))) {
      result.moved.push(rel);
    } else {
      result.skipped.push(rel);
    }
  }
  return result;
}

/**
 * Move everything in the stash dir back into the site. Existing files in
 * the site are never overwritten; anything that can't go back stays in the
 * stash (and the stash dir is kept) so nothing is lost. Returns the number
 * of entries moved back.
 */
export function unstashStaticPublishArtifacts(siteDirectory) {
  const stashDir = staticPublishStashDir(siteDirectory);
  let restored = 0;
  if (!lexists(stashDir)) {
    return restored;
  }
  const entries = [];
  try {
    for (const item of fs.readdirSync(stashDir)) {
      if (STATIC_PUBLISH_NESTED_DIRS.includes(item)) {
        const stashedAssets = path.join(stashDir, item);
        try {
          for (const asset of fs.readdirSync(stashedAssets)) {
            entries.push(path.join(item, asset));
          }
        } catch {
          // not a directory; treat as a plain entry
          entries.push(item);
        }
      } else {
        entries.push(item);
      }
    }
  } catch {
    return restored;
  }
  for (const rel of entries) {
    if (moveAside(path.join(stashDir, rel), path.join(siteDirectory, rel))) {
      restored++;
    }
  }
  // only an empty stash is removed (rmdirSync refuses non-empty dirs)
  for (const dir of [
    ...STATIC_PUBLISH_NESTED_DIRS.map((nested) => path.join(stashDir, nested)),
    stashDir,
  ]) {
    try {
      fs.rmdirSync(dir);
    } catch {
      // non-empty or already gone; leave it
    }
  }
  return restored;
}

// pages written into a site for a static publish are listed here (in the
// stash dir, outside the site) so a restore, or the next publish after a
// crashed one, removes exactly those files and nothing else
const STATIC_PAGES_RECORD = "static-pages.json";

/**
 * The address a static publish goes to, as an absolute URL, or "" when it
 * isn't known yet: --domain, then the CNAME a previous publish left.
 */
export function staticPublishDomain(siteDirectory, domainOption) {
  let domain =
    typeof domainOption === "string" && domainOption.trim() !== ""
      ? domainOption.trim()
      : readSurgeCnameDomain(siteDirectory);
  if (!domain || /\s/.test(domain)) {
    return "";
  }
  if (!/^https?:\/\//i.test(domain)) {
    domain = "https://" + domain;
  }
  try {
    const url = new URL(domain);
    return url.protocol + "//" + url.host + url.pathname;
  } catch {
    return "";
  }
}

/**
 * Remove the pages writeStaticPublishPages put in a site (as listed in the
 * record): only those files, then each folder it made if it is empty.
 * Returns the number of files removed.
 */
export function removeStaticPublishPages(siteDirectory) {
  const recordPath = path.join(
    staticPublishStashDir(siteDirectory),
    STATIC_PAGES_RECORD,
  );
  let removed = 0;
  let record = null;
  try {
    record = JSON.parse(fs.readFileSync(recordPath, "utf8"));
  } catch {
    return removed;
  }
  const root = path.resolve(siteDirectory);
  const inside = (relative) => {
    if (typeof relative !== "string" || relative === "") {
      return null;
    }
    const full = path.resolve(root, relative);
    return full.startsWith(root + path.sep) ? full : null;
  };
  const files = record && Array.isArray(record.files) ? record.files : [];
  for (const relative of files) {
    const full = inside(relative);
    try {
      if (full && fs.lstatSync(full).isFile()) {
        fs.unlinkSync(full);
        removed++;
      }
    } catch {
      // already gone
    }
  }
  const dirs = record && Array.isArray(record.dirs) ? record.dirs : [];
  // deepest first, so a parent is empty by the time it is checked
  for (const relative of [...dirs].sort((a, b) => b.length - a.length)) {
    const full = inside(relative);
    try {
      if (full) {
        // rmdirSync refuses a folder that isn't empty
        fs.rmdirSync(full);
      }
    } catch {
      // not empty or already gone; leave it
    }
  }
  try {
    fs.unlinkSync(recordPath);
  } catch {
    // best-effort
  }
  try {
    // only an empty stash is removed
    fs.rmdirSync(staticPublishStashDir(siteDirectory));
  } catch {
    // stash still holds artifacts; restore handles it
  }
  return removed;
}

/**
 * Write the pages a static host serves into a site prepared with
 * prepareSiteForStaticPublish (haxtheweb/issues#3327): the rendered home
 * page over the swapped-in index.html, <slug>/index.html for each
 * published page with its <slug>.<format> alternate files, and the static
 * llms.txt (prepare moved the live one aside). A file or folder the site
 * already has is never replaced. Every file and folder written is recorded
 * so removeStaticPublishPages (run by restoreSiteAfterStaticPublish) takes
 * them out again.
 * Returns the number of pages written; 0 with an older haxcms-nodejs.
 */
export async function writeStaticPublishPages(siteDirectory, domain = "") {
  if (
    !staticPagesLib ||
    typeof staticPagesLib.renderStaticPages !== "function" ||
    !fs.existsSync(siteDirectory)
  ) {
    return 0;
  }
  const root = path.resolve(siteDirectory);
  const record = { files: [], dirs: [] };
  const saveRecord = () => {
    const stashDir = staticPublishStashDir(siteDirectory);
    fs.mkdirSync(stashDir, { recursive: true });
    fs.writeFileSync(
      path.join(stashDir, STATIC_PAGES_RECORD),
      JSON.stringify(record),
    );
  };
  let written = 0;
  try {
    const site = new haxcmsLib.HAXCMSSite();
    await site.loadSingle(root);
    const drawing = await startThemeShells(root, site.manifest, {
      roots: [root],
    });
    let pages;
    try {
      pages = await staticPagesLib.renderStaticPages(site, {
        domain,
        renderShell: drawing.renderShell,
        shellStyles: drawing.shellStyles,
        siteChrome: drawing.siteChrome,
      });
    } finally {
      if (drawing.close) {
        drawing.close();
      }
    }
    for (const page of pages) {
      const target = path.resolve(root, page.path);
      if (!target.startsWith(root + path.sep)) {
        continue;
      }
      if (page.path === "index.html") {
        // only over the ghpages.html copy prepare made (the original is
        // in index.html.bak); never over a site's own index.html
        if (fs.existsSync(path.join(root, "index.html.bak"))) {
          fs.writeFileSync(target, page.html);
          written++;
        }
        continue;
      }
      if (fs.existsSync(target)) {
        continue;
      }
      // folders are recorded before anything is written into them
      const made = [];
      let dir = path.dirname(target);
      while (dir !== root && !fs.existsSync(dir)) {
        made.unshift(dir);
        dir = path.dirname(dir);
      }
      for (const folder of made) {
        record.dirs.push(path.relative(root, folder));
      }
      record.files.push(page.path);
      saveRecord();
      for (const folder of made) {
        fs.mkdirSync(folder);
      }
      fs.writeFileSync(target, page.html, { flag: "wx" });
      if (isRenderedPagePath(page.path) && !page.redirect) {
        written++;
      }
    }
  } catch {
    // best-effort: a publish never fails over its pages; whatever was
    // written is in the record and is removed on restore
  }
  return written;
}

// site:build-static (haxtheweb/issues#3352, #2765): a folder a static host
// serves as is, built from a site without changing it. A folder this wrote
// carries this marker, and only such a folder (or an empty one) is replaced.
export const STATIC_BUILD_MARKER = ".hax-static-build";
// haxtheweb/issues#3429: where the front-end build comes from for a static
// build. The page shell checks at load time with a synchronous request;
// site:build-static knows the answer (it never copies the build/ symlinks,
// so the output ships build/ only if the site holds a real copy) and writes
// it into the pages instead. --cdn names another place (a mirror, a Waypoint).
export const STATIC_DEFAULT_CDN = "https://cdn.hax.cloud/cdn/";
const STATIC_OWN_BUILD = [
  "build",
  "es6",
  "node_modules",
  "@haxtheweb",
  "wc-autoload",
  "wc-autoload.js",
];

// true when the output holds its own build/ (real folders and files, no links)
export function staticBuildShipsOwnBuild(out) {
  let at = path.resolve(out);
  for (const part of STATIC_OWN_BUILD) {
    at = path.join(at, part);
    try {
      if (fs.lstatSync(at).isSymbolicLink()) {
        return false;
      }
    } catch {
      return false;
    }
  }
  return true;
}

// "./" or an https base ending in "/", the same rule the renderer applies
export function staticBuildCdn(out, requested = "") {
  if (requested) {
    const cdn = String(requested).trim();
    if (
      cdn === "./" ||
      /^https:\/\/[a-z0-9.-]+(:[0-9]+)?\/([a-z0-9._~-]+\/)*$/i.test(cdn)
    ) {
      return cdn;
    }
    throw new Error(
      `--cdn must be "./" or an https address ending in "/" (got ${cdn})`,
    );
  }
  return staticBuildShipsOwnBuild(out) ? "./" : STATIC_DEFAULT_CDN;
}
// never copied: version control, CI, installed packages, earlier builds
// (dist/, ignored by git and the publish ignore files), logs, publish
// leftovers. Symbolic links aren't copied either: in a site they point at a
// HAXcms server's shared front-end build, which a static host doesn't have
// (the magic script loads it from the CDN instead).
const STATIC_COPY_SKIP = new Set([
  ".git",
  ".github",
  "node_modules",
  "dist",
  "logs",
  "index.html.bak",
]);
// the dot files a static host needs: agent discovery and GitHub Pages' flag
const STATIC_COPY_DOTFILES = new Set([".well-known", ".nojekyll"]);
// Invariant: a static build ships nothing that only works on a HAX server.
// The rebuild writes these back from the boilerplate, so they come out after
// it: PHP entry points and server config a static host would serve as plain
// files, the container setup, and the API catalog, which describes the
// server's /x/api (a static host has none).
const STATIC_SERVER_ONLY = [
  "index.php",
  "config.php",
  "Dockerfile",
  "docker",
  ".htaccess",
  "files/.htaccess",
  ".well-known/api-catalog",
];
// llms.txt list entries that point into the server's /x/api/ (the whole-site
// HTML export): on a static host they would 404
const STATIC_SERVER_LINK = /^- \[[^\]]*\]\([^)]*\/x\/api\/[^)]*\)/;

// One canonical Markdown URL for agents that ask for the site as Markdown:
// /index.md is the front page's Markdown with front matter (title,
// description, canonical, updated), and /llms.md is llms.txt under the name
// agents probe for. A site's own index.md or llms.md is never replaced.
function writeStaticRootMarkdown(out, site, domain) {
  try {
    const manifest = site.manifest || {};
    const meta = (manifest.metadata && manifest.metadata.site) || {};
    const llms = path.join(out, "llms.txt");
    const llmsMd = path.join(out, "llms.md");
    if (fs.existsSync(llms) && !fs.existsSync(llmsMd)) {
      fs.copyFileSync(llms, llmsMd);
    }
    const indexMd = path.join(out, "index.md");
    if (fs.existsSync(indexMd)) {
      return;
    }
    const items = Array.isArray(manifest.items) ? manifest.items : [];
    const front = items.find(
      (item) =>
        item &&
        item.location &&
        !(
          item.metadata &&
          (item.metadata.published === false ||
            item.metadata.published === "false")
        ),
    );
    if (!front || typeof site.getPageAlternateLocation !== "function") {
      return;
    }
    const source = path.resolve(
      out,
      site.getPageAlternateLocation(front.location, "md") || "",
    );
    if (
      !source.startsWith(out + path.sep) ||
      !fs.existsSync(source) ||
      !fs.statSync(source).isFile()
    ) {
      return;
    }
    const updated =
      (front.metadata && front.metadata.updated) || meta.updated || 0;
    const lines = ["---"];
    const field = (key, value) => {
      if (value) {
        lines.push(key + ": " + JSON.stringify(String(value)));
      }
    };
    field("title", manifest.title);
    field("description", manifest.description);
    field("canonical", meta.domain || domain);
    if (updated) {
      field("updated", new Date(Number(updated) * 1000).toISOString());
    }
    lines.push("---", "");
    fs.writeFileSync(
      indexMd,
      lines.join("\n") + "\n" + fs.readFileSync(source, "utf8"),
    );
  } catch {
    // best-effort, like the other generated files
  }
}

// remove what only a HAX server can answer from a static build in out
function stripServerOnlyFromStaticBuild(out) {
  for (const rel of STATIC_SERVER_ONLY) {
    const target = path.join(out, rel);
    if (fs.existsSync(target)) {
      fs.rmSync(target, { recursive: true, force: true });
    }
  }
  const llms = path.join(out, "llms.txt");
  if (fs.existsSync(llms)) {
    const lines = fs.readFileSync(llms, "utf8").split("\n");
    const kept = lines.filter((line) => !STATIC_SERVER_LINK.test(line));
    if (kept.length !== lines.length) {
      fs.writeFileSync(llms, kept.join("\n"));
    }
  }
}

// The page folders (pages/<id>/) a static build leaves out, as absolute paths
// under root: those of unpublished pages, and those no page in site.json uses
// any more (a deleted page's folder stays in the site, where git history and
// a restore can use it). Their sources (index.html and its .md, .json, .xml,
// .yaml copies) are then not downloadable from the static host. site.json
// itself is copied unchanged (it powers the site); a draft's entry stays in
// it. A folder a published page uses, or that holds one, is kept.
export function unpublishedPageFolders(root) {
  let items = [];
  try {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(root, "site.json"), "utf8"),
    );
    items = Array.isArray(manifest.items) ? manifest.items : [];
  } catch {
    return new Set();
  }
  const pagesRoot = path.resolve(root, "pages") + path.sep;
  const folderOf = (item) =>
    item && typeof item.location === "string" && item.location !== ""
      ? path.resolve(root, path.dirname(item.location))
      : "";
  const kept = new Set();
  const drafts = new Set();
  for (const item of items) {
    const folder = folderOf(item);
    // only a folder under pages/, never pages/ itself or anything else
    if (
      folder === "" ||
      (folder + path.sep).indexOf(pagesRoot) !== 0 ||
      folder + path.sep === pagesRoot
    ) {
      continue;
    }
    if (item.metadata && item.metadata.published === false) {
      drafts.add(folder);
    } else {
      kept.add(folder);
    }
  }
  for (const folder of kept) {
    drafts.delete(folder);
  }
  // folders under pages/ that no page in site.json uses
  const used = new Set(kept);
  for (const folder of drafts) {
    used.add(folder);
  }
  const holdsUsed = (dir) => {
    for (const folder of used) {
      if (folder === dir || folder.indexOf(dir + path.sep) === 0) {
        return true;
      }
    }
    return false;
  };
  let entries = [];
  try {
    entries = fs.readdirSync(pagesRoot, { withFileTypes: true });
  } catch {
    entries = [];
  }
  for (const entry of entries) {
    const dir = path.join(pagesRoot, entry.name);
    if (entry.isDirectory() && !holdsUsed(dir)) {
      drafts.add(dir);
    }
  }
  return drafts;
}

// haxtheweb/issues#3447: a site's _config/ is public (regions, templates,
// theme settings) and a static build copies it. Plugin settings and secrets
// belong to the HAXcms-level private cascade, never the site; a site that ran
// an early plugin engine may still hold them under _config/plugins/, so the
// build leaves those and any *.secrets.json out. The one exception is the
// site's own plugin list, _config/plugins/enabled.json (the public
// site-plugins entity, haxtheweb/issues#3535): the build renders from its
// copy, so the list has to travel or every static-capable plugin (such as
// network-bar) is off in the published pages.
const STATIC_PRIVATE_CONFIG_FILE = /\.secrets\.json$/i;
const STATIC_SITE_PLUGIN_LIST = "enabled.json";
export function staticPrivateConfigFolders(root) {
  const plugins = path.join(root, "_config", "plugins");
  if (!fs.existsSync(plugins)) {
    return [];
  }
  let entries = [];
  try {
    entries = fs.readdirSync(plugins, { withFileTypes: true });
  } catch {
    return [plugins];
  }
  const carriesList = entries.some(
    (entry) => entry.isFile() && entry.name === STATIC_SITE_PLUGIN_LIST,
  );
  if (!carriesList) {
    return [plugins];
  }
  return entries
    .filter(
      (entry) => !(entry.isFile() && entry.name === STATIC_SITE_PLUGIN_LIST),
    )
    .map((entry) => path.join(plugins, entry.name));
}

function copySiteForStaticBuild(from, to, skipDir, skipFolders = new Set()) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from)) {
    if (
      STATIC_COPY_SKIP.has(entry) ||
      /\.log$/i.test(entry) ||
      STATIC_PRIVATE_CONFIG_FILE.test(entry)
    ) {
      continue;
    }
    if (entry.charAt(0) === "." && !STATIC_COPY_DOTFILES.has(entry)) {
      continue;
    }
    const source = path.join(from, entry);
    if (source === skipDir || skipFolders.has(source)) {
      continue;
    }
    const stat = fs.lstatSync(source);
    if (stat.isDirectory()) {
      copySiteForStaticBuild(
        source,
        path.join(to, entry),
        skipDir,
        skipFolders,
      );
    } else if (stat.isFile()) {
      fs.copyFileSync(source, path.join(to, entry));
    }
  }
}

/**
 * Build a site for a static host into outDirectory (or in place when it is
 * the site's own folder, for a build that already is a disposable copy):
 * the site's files, its managed and generated files rebuilt (robots.txt,
 * llms.txt, sitemap, feeds, search index, agent skills), ghpages.html as
 * the entry point, llms-full.txt, and each published page rendered with its
 * metadata and content (writeStaticPublishPages' renderer), index.md and
 * llms.md for agents that ask for Markdown, without the files and links
 * only a HAX server answers. domain is the
 * published address when site.json has none. Returns
 * { out, pages, renderer, cdn, shells } where renderer is false with a
 * haxcms-nodejs that has no page renderer (the shell is then the entry
 * point, as before) and shells counts the pages drawn with the site's theme
 * ({ drawn, failed, skipped? }, see theme-shell.js).
 */
// ---- Waypoints (haxtheweb/issues#3422, #3465 Phase 5) ---------------------
// site:waypoint, site:beam, site:preview and site:launch: the CLI's client
// for the Waypoint spec (https://github.com/haxtheweb/waypoint-schema), the
// same checks Make makes. The site is sent as its site:build-static output,
// built into a private temp folder that is removed afterwards.

// what a person reads after a Waypoint action
function reportWaypointResult(action, raw) {
  // Security (waypoint-client): host text has its control characters taken
  // out before it reaches the terminal (runWaypointAction does it too)
  const result = { ...raw };
  for (const key of [
    "name",
    "owner",
    "bridge",
    "hostRelease",
    "certifiedBy",
    "trustNote",
    "waypoint",
    "beam",
    "url",
    "expires",
  ]) {
    if (typeof result[key] === "string") {
      result[key] = waypointLib.plainText(result[key], 2048);
    }
  }
  if (action === "site:waypoint") {
    const can = result.capabilities;
    const doing = [
      can.beam ? t("waypointCanBeam") : null,
      can.preview ? t("waypointCanPreview") : null,
      can.broadcast ? t("waypointCanLaunch") : null,
    ].filter(Boolean);
    p.note(
      [
        t("waypointReportOwner", { owner: result.owner || "-" }),
        result.bridge
          ? t("waypointReportBridge", { operator: result.bridge })
          : null,
        t("waypointReportCan", { list: doing.join(", ") || "-" }),
        t(result.up ? "waypointReportUp" : "waypointReportDown"),
        result.hostRelease
          ? t("waypointReportRelease", { release: result.hostRelease })
          : null,
        result.certified
          ? t("waypointReportCertified", { publisher: result.certifiedBy })
          : t("waypointReportNotCertified", {
              reason: result.trustNote || t("waypointReportNoList"),
            }),
      ]
        .filter(Boolean)
        .join("\n"),
      result.name,
    );
    return;
  }
  if (result.newerThanHost) {
    log(
      t("waypointNewerThanHost", {
        cli: result.cliRelease,
        host: result.hostRelease,
      }),
      "warn",
    );
  }
  if (action === "site:beam") {
    p.outro(
      `${color.green("✓")} ${t("waypointBeamDone", { name: result.waypoint, beam: result.beam || "-" })}`,
    );
  } else if (action === "site:preview") {
    p.outro(
      `${color.green("✓")} ${t("waypointPreviewDone", { url: result.url, expires: result.expires || "-" })}`,
    );
  } else {
    p.outro(
      `${color.green("✓")} ${t("siteSitePublished", { url: result.url })}`,
    );
  }
}

export const WAYPOINT_ACTIONS = {
  "site:beam": "beam",
  "site:preview": "preview",
  "site:launch": "broadcast",
};

// the HAX platform release this CLI builds sites with
export function platformRelease() {
  try {
    return JSON.parse(
      fs.readFileSync(
        require.resolve("@haxtheweb/haxcms-nodejs/package.json"),
        "utf8",
      ),
    ).version;
  } catch {
    return "";
  }
}

// Read a trust list from --trust-list: a file on this computer, or an https
// address (fetched through the Waypoint transport, so safeFetch).
async function readTrustList(value, request) {
  if (/^https?:\/\//i.test(String(value))) {
    const response = await request(String(value));
    if (!response.ok) {
      throw new Error(t("waypointTrustUnreadable"));
    }
    return response.json();
  }
  return JSON.parse(fs.readFileSync(resolveLocalPath(String(value)), "utf8"));
}

// What site:waypoint reports, and the basis for the others: the definition
// read and checked, whether it is up, and whether a trust list certifies it.
export async function inspectWaypoint(options, deps) {
  const waypoint = await waypointLib.describe(options.waypoint, deps);
  const up = await waypointLib.health(waypoint, deps);
  let trust = null;
  if (options.trustList) {
    let list = null;
    try {
      list = await readTrustList(options.trustList, deps.request);
    } catch {
      list = null;
    }
    trust = waypointLib.checkTrust(list, options.trustKey, waypoint);
  }
  const release = platformRelease();
  return {
    name: waypoint.name,
    machineName: waypoint.machineName,
    owner: waypoint.owner,
    bridge: waypoint.bridge || null,
    definition: waypoint.source,
    capabilities: waypoint.capabilities,
    limits: waypoint.limits,
    cost: waypoint.cost,
    dataLocation: waypoint.dataLocation,
    tracksVisitors: waypoint.tracks,
    buildIsolated: waypoint.isolated,
    up: up.up,
    hostRelease: up.release || null,
    cliRelease: release || null,
    newerThanHost: !!(
      up.release &&
      release &&
      waypointLib.compareRelease(release, up.release) > 0
    ),
    certified: trust ? trust.certified : false,
    certifiedBy: trust && trust.certified ? trust.publisher : null,
    trustNote: trust && !trust.certified ? trust.reason : null,
    waypoint,
  };
}

// Security (waypoint-client): the pass in WAYPOINT_TOKEN goes only to the
// origin WAYPOINT_TOKEN_ORIGIN names, exactly, so an environment set up for
// one host never hands its pass to another. Returns { token } or { ignored }
// (why it was left out, for the person).
export function waypointEnvToken(origin, env = process.env) {
  const token = env.WAYPOINT_TOKEN || "";
  if (!token) {
    return { token: "" };
  }
  const allowed = env.WAYPOINT_TOKEN_ORIGIN || "";
  if (!allowed) {
    return { token: "", ignored: t("waypointEnvTokenNoOrigin", { origin }) };
  }
  // compared as an origin, so case or a trailing slash don't matter; a path,
  // query or user name means it isn't one
  let named = "";
  try {
    const url = new URL(allowed);
    if (
      url.pathname === "/" &&
      !url.search &&
      !url.hash &&
      !url.username &&
      !url.password
    ) {
      named = url.origin;
    }
  } catch {
    named = "";
  }
  if (named !== origin) {
    return {
      token: "",
      ignored: t("waypointEnvTokenOtherOrigin", {
        origin,
        allowed: waypointLib.plainText(allowed, 300),
      }),
    };
  }
  return { token };
}

/**
 * Run one Waypoint action for the site at siteDirectory. deps: { request,
 * openBrowser, allowLocal, onStep, sleep, buildStatic, warn }; the CLI passes
 * its own (safeFetch transport, the system browser, buildStaticSite, stderr).
 * Returns what the command reports.
 */
export async function runWaypointAction(action, siteDirectory, options, deps) {
  const warn = deps.warn || ((line) => process.stderr.write(`${line}\n`));
  const report = await inspectWaypoint(options, deps);
  const { waypoint } = report;
  delete report.waypoint;
  if (action === "site:waypoint") {
    return report;
  }
  const kind = WAYPOINT_ACTIONS[action];
  if (!report.up) {
    throw new waypointLib.WaypointError(
      t("waypointDown", { name: waypoint.name }),
      "WAYPOINT_DOWN",
    );
  }
  // Security (waypoint-client): a list was given and doesn't vouch for the
  // place: stop, unless --allow-uncertified. --y and --auto (yes to
  // questions) never skip this, and going ahead always says why.
  if (options.trustList && !report.certified) {
    if (!options.allowUncertified) {
      throw new waypointLib.WaypointError(
        t("waypointNotCertifiedStop", {
          name: waypoint.name,
          reason: report.trustNote || "",
        }),
        "WAYPOINT_NOT_CERTIFIED",
      );
    }
    warn(
      t("waypointGoingAheadUncertified", {
        name: waypoint.name,
        reason: report.trustNote || "",
      }),
    );
  }
  const name = options.waypointSite
    ? waypointLib.cleanSiteName(options.waypointSite)
    : waypointLib.suggestSiteName(path.basename(path.resolve(siteDirectory)));
  if (!name) {
    throw new waypointLib.WaypointError(
      t("waypointBadSiteName", { name: String(options.waypointSite) }),
      "WAYPOINT_BAD_NAME",
    );
  }
  // Security (no-secrets-in-logs): the pass is held in memory for this one
  // command; it is never logged or written anywhere. --token is used as
  // given; WAYPOINT_TOKEN only for the origin WAYPOINT_TOKEN_ORIGIN names.
  let token = options.token || "";
  if (!token) {
    const fromEnv = waypointEnvToken(waypoint.origin);
    token = fromEnv.token;
    if (fromEnv.ignored) {
      warn(fromEnv.ignored);
    }
  }
  if (!token) {
    if (options.noInteraction) {
      throw new waypointLib.WaypointError(
        t("waypointNeedsToken", { name: waypoint.name }),
        "WAYPOINT_NEEDS_TOKEN",
      );
    }
    token = await waypointLib.signIn(waypoint, deps);
  }
  let archive = null;
  let built = null;
  if (!options.beam) {
    // Security (private-temp-files): the build goes into a mkdtemp folder
    // and is removed as soon as the archive is packed in memory, so it is
    // not left on disk while the site is sent
    built = fs.mkdtempSync(path.join(os.tmpdir(), "hax-waypoint-"));
    try {
      await deps.buildStatic(siteDirectory, path.join(built, "site"));
      archive = waypointLib.packFiles(
        waypointLib.collectFiles(path.join(built, "site")),
      );
    } finally {
      fs.rmSync(built, { recursive: true, force: true });
      built = null;
    }
  }
  try {
    const sent = await waypointLib.sendSite(
      waypoint,
      token,
      {
        kind,
        name,
        archive,
        beamId: options.beam,
        onStep: deps.onStep,
        sleep: deps.sleep,
      },
      deps,
    );
    const out = {
      action,
      waypoint: waypoint.name,
      site: name,
      job: sent.job.id,
      files: archive ? archive.files : null,
      bytes: archive ? archive.body.length : null,
      hostRelease: report.hostRelease,
      cliRelease: report.cliRelease,
      newerThanHost: report.newerThanHost,
      certified: report.certified,
      certifiedBy: report.certifiedBy,
      uncertifiedReason: report.certified
        ? null
        : report.trustNote || t("waypointReportNoList"),
    };
    // Security (waypoint-client): what the host reports back is plain text
    if (kind === "beam") {
      out.beam = sent.result.beam
        ? waypointLib.plainText(sent.result.beam, 140) || null
        : null;
    } else if (kind === "preview") {
      out.url =
        typeof sent.result.url === "string"
          ? waypointLib.plainText(sent.result.url, 2048)
          : "";
      out.expires = sent.result.expires
        ? waypointLib.plainText(sent.result.expires, 40) || null
        : null;
    } else {
      out.url = await waypointLib.siteAddress(
        waypoint,
        token,
        name,
        sent.result,
        deps,
      );
    }
    return out;
  } finally {
    if (built) {
      fs.rmSync(built, { recursive: true, force: true });
    }
  }
}

export async function buildStaticSite(
  siteDirectory,
  outDirectory,
  domain = "",
  requestedCdn = "",
  options = {},
) {
  const root = path.resolve(siteDirectory);
  const out = path.resolve(outDirectory);
  if (!fs.existsSync(path.join(root, "site.json"))) {
    throw new Error(`${root} is not a HAXsite (no site.json)`);
  }
  const inPlace = root === out;
  if (!inPlace) {
    if (root.startsWith(out + path.sep)) {
      throw new Error("The output folder can't contain the site");
    }
    let outStat = null;
    try {
      outStat = fs.lstatSync(out);
    } catch {
      outStat = null;
    }
    if (outStat && !outStat.isDirectory()) {
      throw new Error(`${out} exists and is not a folder; not replacing it`);
    }
    if (outStat) {
      const entries = fs.readdirSync(out);
      if (entries.length > 0 && !entries.includes(STATIC_BUILD_MARKER)) {
        throw new Error(
          `${out} is not empty and was not made by site:build-static; not replacing it`,
        );
      }
      fs.rmSync(out, { recursive: true, force: true });
    }
    // unpublished pages' sources stay out of what a static host serves
    copySiteForStaticBuild(
      root,
      out,
      out,
      new Set([
        ...unpublishedPageFolders(root),
        ...staticPrivateConfigFolders(root),
      ]),
    );
    fs.writeFileSync(path.join(out, STATIC_BUILD_MARKER), "");
  }
  const site = new haxcmsLib.HAXCMSSite();
  await site.loadSingle(out);
  // what the site has turned on is kept by the install under the site's own
  // folder; a copy of it in another folder has no records of its own
  if (!inPlace) {
    site.recordsDirectory = root;
  }
  if (
    domain &&
    site.manifest.metadata &&
    site.manifest.metadata.site &&
    !site.manifest.metadata.site.domain
  ) {
    // in memory only: the address the generated files use
    site.manifest.metadata.site.domain = domain;
  }
  // page sidecars (index.md, .json, ...) are written on save, and a live
  // server writes a missing one on its first request; a static host can't,
  // so pages never saved through HAX get theirs now (llms.txt and each
  // page's alternate links point at them)
  if (typeof site.writePageAlternateFormats === "function") {
    for (const item of site.manifest.items || []) {
      // an unpublished page's sources were left out on purpose
      if (item && item.metadata && item.metadata.published === false) {
        continue;
      }
      try {
        const markdown =
          item && typeof item.location === "string"
            ? site.getPageAlternateLocation(item.location, "md")
            : "";
        if (markdown && !fs.existsSync(path.join(out, markdown))) {
          await site.writePageAlternateFormats(item);
        }
      } catch {
        // best-effort, as on save
      }
    }
  }
  try {
    await site.rebuildManagedFiles();
  } catch {
    // a template that can't render keeps the site's own copy
  }
  try {
    await site.updateAlternateFormats();
  } catch {
    // feeds and indexes are best-effort, as on save
  }
  const ghpages = path.join(out, "ghpages.html");
  if (fs.existsSync(ghpages)) {
    fs.copyFileSync(ghpages, path.join(out, "index.html"));
  }
  if (!fs.existsSync(path.join(out, "llms-full.txt"))) {
    const markdown = buildStaticLlmsFull(out);
    if (markdown !== null) {
      fs.writeFileSync(path.join(out, "llms-full.txt"), markdown);
    }
  }
  stripServerOnlyFromStaticBuild(out);
  const ownLlmsMd = fs.existsSync(path.join(out, "llms.md"));
  writeStaticRootMarkdown(out, site, domain);
  // --local-assets: the front-end files this site uses go along, unless the
  // site already holds a build of its own (haxtheweb/issues#3407)
  const localAssets =
    !!(options && options.localAssets) && !staticBuildShipsOwnBuild(out);
  let assets = null;
  if (options && options.localAssets && requestedCdn && requestedCdn !== "./") {
    throw new Error("Use --local-assets or --cdn, not both");
  }
  if (localAssets) {
    assets = shipLocalAssets(out, options.assetsFrom);
  }
  const cdn = staticBuildCdn(out, requestedCdn);
  // what the copy carries of the site's plugins, and the pages whose blocks
  // need the live site (haxtheweb/issues#3513), said before anything is drawn
  let plugins = { carried: [], liveOnly: [] };
  if (
    staticPluginsLib &&
    typeof staticPluginsLib.staticPluginReport === "function"
  ) {
    try {
      plugins = await staticPluginsLib.staticPluginReport(site);
    } catch {
      plugins = { carried: [], liveOnly: [] };
    }
    if (options && typeof options.onPluginReport === "function") {
      options.onPluginReport(plugins);
    }
  }
  if (!inPlace) {
    recordPluginAssets(out, plugins);
  }
  const renderer = !!(
    staticPagesLib && typeof staticPagesLib.renderStaticPages === "function"
  );
  let pages = 0;
  // pages drawn with the site's theme (haxtheweb/issues#3431)
  let shells = { drawn: 0, failed: 0, skipped: "renderer" };
  if (renderer) {
    // the live-only files (llms.txt with x/api links, the API catalog) leave
    // the output; the renderer returns the static llms.txt written below
    for (const relative of staticHostLiveOnlyFiles()) {
      const target = path.resolve(out, relative);
      try {
        if (
          target.startsWith(out + path.sep) &&
          fs.lstatSync(target).isFile()
        ) {
          fs.unlinkSync(target);
        }
      } catch {
        // not there
      }
    }
    // older haxcms-nodejs releases ignore cdn and keep the shell's own check
    // (and renderShell: the pages are then written without a drawn theme)
    const drawing = await startThemeShells(out, site.manifest, {
      cdn,
      // the site's own folder: a build can install the theme there
      roots: [root],
      // with none there, the build may install it (see theme-shell-install.js)
      install: options && options.installTheme ? options.installTheme : false,
    });
    let rendered;
    try {
      rendered = await staticPagesLib.renderStaticPages(site, {
        domain,
        cdn,
        // where a notice for a block that needs the live site points
        liveUrl: (options && options.liveUrl) || "",
        renderShell: drawing.renderShell,
        shellStyles: drawing.shellStyles,
        siteChrome: drawing.siteChrome,
      });
    } finally {
      if (drawing.close) {
        drawing.close();
      }
    }
    shells = drawing.stats
      ? {
          drawn: drawing.stats.drawn,
          failed: drawing.stats.failed,
          installed: drawing.stats.installed || [],
        }
      : {
          drawn: 0,
          failed: 0,
          skipped: drawing.skipped,
          message: drawing.message || "",
        };
    for (const page of rendered) {
      const target = path.resolve(out, page.path);
      if (!target.startsWith(out + path.sep)) {
        continue;
      }
      // index.html and 404.html are the renderer's own versions of the
      // shell and the redirect page (404.html says where the site lives,
      // haxtheweb/issues#3427); anything else the site already has stays
      // (a copy's list of redirects is the renderer's too: it leaves out those
      // to pages that are not published, haxtheweb/issues#3580)
      if (
        page.path !== "index.html" &&
        page.path !== "404.html" &&
        (inPlace || page.path !== STATIC_REDIRECTS_FILE) &&
        fs.existsSync(target)
      ) {
        continue;
      }
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, page.html);
      if (isRenderedPagePath(page.path) && !page.redirect) {
        pages++;
      }
    }
    // the renderer wrote the final llms.txt just now, so the llms.md made from
    // the earlier one is made again; a site's own llms.md stays
    if (!ownLlmsMd && fs.existsSync(path.join(out, "llms.txt"))) {
      fs.copyFileSync(path.join(out, "llms.txt"), path.join(out, "llms.md"));
    }
  }
  if (localAssets) {
    // once more, for what the drawn pages brought in
    assets = shipLocalAssets(out, options.assetsFrom);
  }
  return {
    out,
    pages,
    renderer,
    cdn,
    shells,
    plugins,
    ...(assets ? { assets } : {}),
  };
}

/**
 * Prepare a live HAXcms site directory for a static host: swap ghpages.html
 * in as index.html (backing the original up), write llms-full.txt, and move
 * local-only build artifacts aside. Returns false only when the directory
 * does not exist; otherwise { indexSwapped, stash } so the caller can log
 * what happened and MUST call restoreSiteAfterStaticPublish() in a finally.
 */
export function prepareSiteForStaticPublish(siteDirectory) {
  if (!fs.existsSync(siteDirectory)) {
    return false;
  }
  const state = {
    indexSwapped: false,
    stash: {
      stashDir: staticPublishStashDir(siteDirectory),
      moved: [],
      skipped: [],
    },
  };
  try {
    // pages and a stash left behind by a crashed/killed earlier publish
    // come out / go back first
    removeStaticPublishPages(siteDirectory);
    unstashStaticPublishArtifacts(siteDirectory);
    // static hosts have no server to answer llms-full.txt (#3104)
    writeStaticLlmsFull(siteDirectory);
    const indexPath = path.join(siteDirectory, "index.html");
    const ghpagesPath = path.join(siteDirectory, "ghpages.html");
    const backupPath = path.join(siteDirectory, "index.html.bak");
    // Only prepare if ghpages.html exists and is different from index.html
    if (fs.existsSync(ghpagesPath)) {
      // Backup current index.html if it exists
      if (fs.existsSync(indexPath)) {
        fs.copyFileSync(indexPath, backupPath);
      }
      // Copy ghpages.html to index.html so the host serves it as the entry point
      fs.copyFileSync(ghpagesPath, indexPath);
      state.indexSwapped = true;
    }
    // Park local build artifacts that won't exist on a static host; they
    // come back in restoreSiteAfterStaticPublish (never deleted)
    state.stash = stashStaticPublishArtifacts(siteDirectory);
  } catch {
    // Silent failure; prep is best-effort
  }
  return state;
}

/**
 * Undo prepareSiteForStaticPublish: remove the static llms-full.txt, put the
 * original index.html back and move the stashed build artifacts home.
 * Returns true when anything was restored.
 */
export function restoreSiteAfterStaticPublish(siteDirectory) {
  let restored = false;
  try {
    if (!fs.existsSync(siteDirectory)) {
      return false;
    }
    // llms-full.txt was only for the static host; HAXcms serves it live
    removeStaticLlmsFull(siteDirectory);
    // so were the rendered pages (HAXcms renders them per request)
    if (removeStaticPublishPages(siteDirectory) > 0) {
      restored = true;
    }
    const indexPath = path.join(siteDirectory, "index.html");
    const backupPath = path.join(siteDirectory, "index.html.bak");
    if (fs.existsSync(backupPath)) {
      fs.copyFileSync(backupPath, indexPath);
      fs.unlinkSync(backupPath);
      restored = true;
    }
  } catch {
    // Silent failure; restore is best-effort
  }
  try {
    if (unstashStaticPublishArtifacts(siteDirectory) > 0) {
      restored = true;
    }
  } catch {
    // best-effort; the stash dir is left on disk if anything went wrong
  }
  return restored;
}

// body for a site:files-upload request: --target-path is the folder under
// files/ (the API's subfolder field; the backend checks it)
export function filesUploadBody(siteName, targetPath) {
  const body = { site: { name: siteName } };
  if (typeof targetPath === "string" && targetPath.trim() !== "") {
    body.subfolder = targetPath.trim();
  }
  return body;
}

// the message an upload response gives for a refused file
export function uploadFailureMessage(data) {
  if (data && data.data && typeof data.data.message === "string") {
    return data.data.message;
  }
  return t("siteUploadUnknownFailure");
}

// actions the site dispatcher accepts that are not listed in siteActions()
// (aliases for common mistypes plus scripted-only operations).
// site:file-list is an alias of site:list-files, which is listed.
export function siteHiddenActions() {
  return [
    "site:status",
    "node:status",
    "site:file-list",
    "site:search-replace",
    "site:doctor",
    "quit",
  ];
}

function editDistance(a, b) {
  const rows = a.length + 1;
  const cols = b.length + 1;
  let prev = Array.from({ length: cols }, (_, j) => j);
  for (let i = 1; i < rows; i++) {
    const cur = [i];
    for (let j = 1; j < cols; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    prev = cur;
  }
  return prev[cols - 1];
}

// closest known site action for a mistyped one, or null if nothing is close
export function suggestSiteAction(action) {
  if (!action) {
    return null;
  }
  const known = [...siteActions().map((a) => a.value), ...siteHiddenActions()];
  let best = null;
  let bestScore = Infinity;
  for (const candidate of known) {
    const score = editDistance(String(action), candidate);
    if (score < bestScore) {
      best = candidate;
      bestScore = score;
    }
  }
  return bestScore <= 3 ? best : null;
}

export function unknownSiteActionMessage(action) {
  const suggestion = suggestSiteAction(action);
  return suggestion
    ? t("siteUnknownActionSuggest", {
        action,
        suggestion,
        command: "`hax site --help`",
      })
    : t("siteUnknownAction", { action, command: "`hax site --help`" });
}

export function siteActions() {
  return [
    { value: "start", label: t("siteActionStart") },
    { value: "serve", label: t("siteActionServe") },
    { value: "node:stats", label: t("siteActionNodeStats") },
    { value: "node:add", label: t("siteActionNodeAdd") },
    { value: "node:edit", label: t("siteActionNodeEdit") },
    { value: "node:delete", label: t("siteActionNodeDelete") },
    { value: "node:generate", label: t("siteActionNodeGenerate") },
    { value: "site:stats", label: t("siteActionSiteStats") },
    { value: "site:items", label: t("siteActionSiteItems") },
    { value: "site:items-import", label: t("siteActionSiteItemsImport") },
    { value: "site:list-files", label: t("siteActionSiteListFiles") },
    { value: "site:files-upload", label: t("siteActionSiteFilesUpload") },
    { value: "site:files-delete", label: t("siteActionSiteFilesDelete") },
    { value: "site:search", label: t("siteActionSiteSearch") },
    { value: "site:tags", label: t("siteActionSiteTags") },
    { value: "site:blocks", label: t("siteActionSiteBlocks") },
    { value: "site:analytics", label: t("siteActionSiteAnalytics") },
    { value: "site:template-list", label: t("siteActionSiteTemplateList") },
    { value: "site:template-save", label: t("siteActionSiteTemplateSave") },
    {
      value: "site:template-delete",
      label: t("siteActionSiteTemplateDelete"),
    },
    { value: "site:theme-settings", label: t("siteActionSiteThemeSettings") },
    {
      value: "site:theme-settings-save",
      label: t("siteActionSiteThemeSettingsSave"),
    },
    { value: "site:attribution", label: t("siteActionSiteAttribution") },
    { value: "site:config", label: t("siteActionSiteConfig") },
    { value: "site:revisions", label: t("siteActionSiteRevisions") },
    { value: "site:validate", label: t("siteActionSiteValidate") },
    { value: "site:report", label: t("siteActionSiteReport") },
    { value: "site:rebuild", label: t("siteActionSiteRebuild") },
    { value: "site:rename", label: t("siteActionSiteRename") },
    { value: "site:archive", label: t("siteActionSiteArchive") },
    { value: "site:restore", label: t("siteActionSiteRestore") },
    { value: "site:logs", label: t("siteActionSiteLogs") },
    { value: "site:list", label: t("siteActionSiteList") },
    { value: "site:export", label: t("siteActionSiteExport") },
    { value: "site:theme", label: t("siteActionSiteTheme") },
    { value: "site:element", label: t("siteActionSiteElement") },
    { value: "site:html", label: t("siteActionSiteHtml") },
    { value: "site:md", label: t("siteActionSiteMd") },
    { value: "site:schema", label: t("siteActionSiteSchema") },
    { value: "site:skeleton-export", label: t("siteActionSiteSkeletonExport") },
    {
      value: "site:skeleton-install",
      label: t("siteActionSiteSkeletonInstall"),
    },
    { value: "site:sync", label: t("siteActionSiteSync") },
    { value: "site:rsync", label: t("siteActionSiteRsync") },
    { value: "site:build-static", label: t("siteActionSiteBuildStatic") },
    { value: "site:publish", label: t("siteActionSitePublish") },
    { value: "site:deploy", label: t("siteActionSiteDeploy") },
    { value: "site:surge", label: t("siteActionSiteSurge") },
    { value: "site:netlify", label: t("siteActionSiteNetlify") },
    { value: "site:vercel", label: t("siteActionSiteVercel") },
    { value: "site:waypoint", label: t("siteActionSiteWaypoint") },
    { value: "site:beam", label: t("siteActionSiteBeam") },
    { value: "site:preview", label: t("siteActionSitePreview") },
    { value: "site:launch", label: t("siteActionSiteLaunch") },
    { value: "site:login-link", label: t("siteActionSiteLoginLink") },
    { value: "setup:github-actions", label: t("siteActionSetupGithubActions") },
    { value: "setup:gitlab-ci", label: t("siteActionSetupGitlabCi") },
    { value: "setup:replit", label: t("siteActionSetupReplit") },
    { value: "setup:vercel", label: t("siteActionSetupVercel") },
    { value: "issue:general", label: t("siteActionIssueGeneral") },
    { value: "issue:theme", label: t("siteActionIssueTheme") },
  ];
}

// haxtheweb/issues#3116: one command (`hax site`) tells a cold agent what it is
// standing in, which files it owns, and the scriptable verbs to use.
export function siteAgentOrientation(siteDirectory) {
  const keyFiles = [
    "site.json",
    "pages/",
    "files/",
    "theme/",
    "AGENTS.md",
    "llms.txt",
    ".well-known/agent-skills/index.json",
  ];
  let files = {};
  keyFiles.forEach((file) => {
    files[file] =
      !!siteDirectory && fs.existsSync(path.join(siteDirectory, file));
  });
  return {
    readFirst: [
      "AGENTS.md",
      "llms.txt",
      ".well-known/agent-skills/index.json",
    ].filter((file) => files[file]),
    files: files,
    authored:
      "site.json holds structure (change it only through the hax CLI); pages/<id>/index.html holds page content",
    managed:
      "Generated files (llms.txt, sitemap.xml, rss.xml, manifest.json, lunrSearchIndex.json, ...) are rebuilt by tooling; do not hand-edit them",
    commands: [
      "hax site site:items --format json --y --no-i",
      'hax site node:add --title "Page" --slug page --content ./page.html --y --no-i',
      'hax site node:edit --item-id page --title "New title" --content ./page.html --y --no-i',
      "hax site site:items-import --items-import ./items.json --y --no-i",
      "hax site site:files-upload --source ./photo.jpg --y --no-i",
      "hax site site:validate --format json --y --no-i",
      "hax site site:report --format json --y --no-i",
      "hax site site:archive --y --no-i",
      "hax site site:rebuild --y --no-i",
      "hax site site:export --y --no-i",
      "hax serve",
    ],
    tips: [
      "Always pass --y --no-i in scripts; without a TTY the CLI now implies --no-i",
      "Before bulk changes run site:archive, and site:validate before and after; it exits 1 on structural errors",
      "Regenerate llms.txt, feeds, sitemap and the search index with site:rebuild instead of editing them",
      "`hax list --format json` lists every command, action and option",
      "Use the global `hax` command, not `npx hax` (a different npm package)",
    ],
  };
}

export function formatAgentOrientation(agent) {
  let lines = [];
  if (agent.readFirst.length > 0) {
    lines.push(t("siteAgentReadFirst", { files: agent.readFirst.join(", ") }));
  }
  lines.push(
    t("siteAgentFiles", {
      files: Object.keys(agent.files)
        .map((file) => `${file} ${agent.files[file] ? "✓" : "✗"}`)
        .join("  "),
    }),
  );
  lines.push(t("siteAgentAuthored", { text: agent.authored }));
  lines.push(t("siteAgentManaged", { text: agent.managed }));
  lines.push(t("siteAgentScriptableCommands"));
  agent.commands.forEach((command) => {
    lines.push(`  ${command}`);
  });
  agent.tips.forEach((tip) => {
    lines.push(t("siteAgentTip", { tip }));
  });
  return lines.join("\n");
}

/**
 * Reports' settings people changed for a site, kept outside the site folder
 * (haxtheweb/issues#3574); {} on a haxcms-nodejs release that keeps none.
 */
async function reportSettings(siteUuid) {
  try {
    // optional: only in haxcms-nodejs releases after 26.12.2
    const optionalModule = "@haxtheweb/haxcms-nodejs/dist/lib/insightsStore.js";
    const mod = await import(optionalModule);
    const store = mod.readRecord ? mod : mod.default;
    return store.readRecord(HAXCMS.configDirectory, siteUuid).settings || {};
  } catch {
    return {};
  }
}

/**
 * `hax site site:report`: run the analyzer behind Reports on the site's files
 * and print what it found. Reads only; exits 1 when --fail-on names a
 * severity that was found, so a build can depend on it.
 */
async function siteReportCommand(commandRun, activeHaxsite) {
  const { only, failOn, itemId, format, quiet, toFile } = commandRun.options;
  const sections = reportSections(only);
  if (!sections) {
    throw new Error(
      t("siteReportUnknownSection", {
        sections: only,
        valid: REPORT_SECTIONS.join(", "),
      }),
    );
  }
  if (failOn !== undefined && !REPORT_FAIL_ON.includes(failOn)) {
    throw new Error(
      t("siteReportUnknownFailOn", {
        value: failOn,
        valid: REPORT_FAIL_ON.join(", "),
      }),
    );
  }
  const manifest = activeHaxsite.manifest;
  let root = null;
  if (itemId) {
    root = manifest.items.find(
      (item) => item.id === itemId || item.slug === itemId,
    );
    if (!root) {
      throw new Error(t("siteReportNoPage", { id: itemId }));
    }
  }
  const folder = analyzerFolder();
  if (!folder) {
    throw new Error(t("siteReportUnavailable"));
  }
  const { results, settingsSkipped } = await analyzeSiteFiles({
    folder,
    siteDirectory: activeHaxsite.siteDirectory,
    manifest,
    items: root
      ? manifest.findBranch(root.id)
      : manifest.orderTree(manifest.items),
    rootId: root ? root.id : null,
    settings: await reportSettings(manifest.id),
  });
  if (settingsSkipped) {
    log(t("siteReportSettingsSkipped"), "warn");
  }
  const report = buildSiteReport(results, { sections, failOn });
  if (format || quiet) {
    logStructuredOutput(commandRun, report);
  } else {
    report.findings.forEach((finding) => {
      const pages = finding.pageList.map((page) => page.slug || page.title);
      const more = finding.pages - pages.length;
      log(
        [
          `[${finding.section}] ${finding.title}`,
          finding.detail,
          pages.length ? t("siteReportPages", { pages: pages.join(", ") }) : "",
          pages.length && more > 0 ? t("siteReportMore", { count: more }) : "",
        ]
          .filter(Boolean)
          .join("\n  "),
        { error: "error", warning: "warn" }[finding.severity] || "info",
      );
    });
    p.outro(
      t("siteReportSummary", {
        score: report.score === null ? "–" : report.score,
        errors: report.summary.errors,
        warnings: report.summary.warnings,
        info: report.summary.info,
        pages: report.totals.pages,
      }),
    );
  }
  if (toFile) {
    fs.writeFileSync(toFile, formatStructuredOutput(commandRun, report));
  }
  if (report.failed) {
    process.exitCode = 1;
  }
}

export async function siteCommandDetected(commandRun) {
  let activeHaxsite = await systemStructureContext();
  let actionAssigned = false;
  // default to status unless already set so we don't issue a create in a create
  if (!commandRun.arguments.action) {
    actionAssigned = true;
    commandRun.arguments.action = "site:status";
  }
  commandRun.command = "site";
  if (
    !commandRun.options.y &&
    commandRun.options.i &&
    !commandRun.options.quiet
  ) {
    p.intro(`${color.bgBlack(color.white(` ${t("siteDetected")} `))}`);
    p.intro(
      `${color.bgBlue(color.white(` ${t("siteDetectedName", { name: activeHaxsite.name })} `))}`,
    );
  }
  // defaults if nothing set via CLI
  let operation = {
    ...commandRun.arguments,
    ...commandRun.options,
  };
  // node:edit only changes the title when one was actually passed
  const titleWasProvided = !!commandRun.options.title;
  if (!commandRun.options.title) {
    commandRun.options.title = "New Page";
  }
  // infinite loop until quitting the cli
  while (operation.action !== "quit") {
    let actions = siteActions();
    actions.push({ value: "quit", label: `🚪 ${t("siteActionQuit")}` });
    if (!operation.action) {
      commandRun = {
        command: null,
        arguments: {},
        options: {},
      };
      // ensures data is updated and stateful per action
      activeHaxsite = await systemStructureContext();
      operation = await p.group(
        {
          action: () =>
            p.select({
              message: t("siteActionsPrompt"),
              options: actions,
            }),
        },
        {
          onCancel: () => {
            if (!commandRun.options.quiet) {
              p.cancel(`🧙 ${t("siteMerlinCancel")} 🪄`);
              communityStatement();
            }
            process.exit(0);
          },
        },
      );
    }
    if (operation.action) {
      p.intro(`hax site ${color.bold(operation.action)}`);
    }
    switch (operation.action) {
      case "site:status": // easy mistype
      case "site:stats": {
        const date = new Date(
          activeHaxsite.manifest.metadata.site.updated * 1000,
        );
        let siteItems = [];
        if (
          commandRun.options.itemId !== null &&
          commandRun.options.itemId !== undefined
        ) {
          siteItems = activeHaxsite.manifest.findBranch(
            commandRun.options.itemId,
          );
        } else {
          siteItems = activeHaxsite.manifest.orderTree(
            activeHaxsite.manifest.items,
          );
        }
        let els = {};
        for (let i in siteItems) {
          let page = activeHaxsite.loadNode(siteItems[i].id);
          let html = await activeHaxsite.getPageContent(page);
          let dom = parse(`<div id="fullpage">${html}</div>`);
          for (let j in dom.querySelector("#fullpage").childNodes) {
            let node = dom.querySelector("#fullpage").childNodes[j];
            if (node && node.getAttribute) {
              let haxel = await nodeToHaxElement(node, null);
              if (!els[haxel.tag]) {
                els[haxel.tag] = 0;
              }
              els[haxel.tag]++;
            }
          }
        }
        let siteStats = {
          title: activeHaxsite.manifest.title,
          description: activeHaxsite.manifest.description,
          themeName: activeHaxsite.manifest.metadata.theme.name,
          themeElement: activeHaxsite.manifest.metadata.theme.element,
          pageCount: activeHaxsite.manifest.items.length,
          lastUpdated: date.toLocaleDateString("en-US"),
          tagUsage: els,
          agent: siteAgentOrientation(activeHaxsite.directory),
        };
        if (!commandRun.options.format && !commandRun.options.quiet) {
          p.intro(
            `${color.bgBlue(color.white(` ${t("siteStatsTitle", { title: siteStats.title })} `))}`,
          );
          p.intro(
            `${color.bgBlue(color.white(` ${t("siteStatsDescription", { description: siteStats.description })} `))}`,
          );
          p.intro(
            `${color.bgBlue(color.white(` ${t("siteStatsTheme", { name: siteStats.themeName, element: siteStats.themeElement })}`))}`,
          );
          p.intro(
            `${color.bgBlue(color.white(` ${t("siteStatsPages", { count: siteStats.pageCount })} `))}`,
          );
          p.intro(
            `${color.bgBlue(color.white(` ${t("siteStatsLastUpdated", { date: siteStats.lastUpdated })} `))}`,
          );
          p.intro(
            `${color.bgBlue(color.white(` ${t("siteStatsTagsUsed", { tags: JSON.stringify(siteStats.tagUsage, null, 2) })} `))}`,
          );
          p.note(
            formatAgentOrientation(siteStats.agent),
            t("siteAgentNoteTitle"),
          );
        } else {
          logStructuredOutput(commandRun, siteStats);
        }
        // simple redirecting to file
        if (commandRun.options.toFile) {
          if (commandRun.options.format === "yaml") {
            fs.writeFileSync(commandRun.options.toFile, dump(siteStats));
          } else {
            fs.writeFileSync(
              commandRun.options.toFile,
              JSON.stringify(siteStats, null, 2),
            );
          }
        }
        break;
      }
      case "site:items": {
        let siteitems = [];
        if (
          commandRun.options.itemId !== null &&
          commandRun.options.itemId !== undefined
        ) {
          siteitems = activeHaxsite.manifest.findBranch(
            commandRun.options.itemId,
          );
        } else {
          siteitems = activeHaxsite.manifest.orderTree(
            activeHaxsite.manifest.items,
          );
        }
        for (let i in siteitems) {
          let page = await activeHaxsite.loadNode(siteitems[i].id);
          siteitems[i].content = await activeHaxsite.getPageContent(page);
        }
        // simple redirecting to file if asked for
        if (commandRun.options.toFile) {
          let contents = "";
          if (commandRun.options.format === "yaml") {
            contents = dump(siteitems);
          } else {
            contents = JSON.stringify(siteitems, null, 2);
          }
          fs.writeFileSync(commandRun.options.toFile, contents);
        } else {
          logStructuredOutput(commandRun, siteitems);
        }
        break;
      }
      case "site:items-import": {
        // need source, then resolve what it is
        if (commandRun.options.itemsImport) {
          let location = commandRun.options.itemsImport;
          let josImport = new JSONOutlineSchema();
          // the folder of a local site.json, whose pages are read from disk
          let localBase = null;
          // support for address, as in import from some place else
          if (
            location.startsWith("https://") ||
            location.startsWith("http://")
          ) {
            if (location.endsWith("/site.json")) {
              location = location.replace("/site.json", "");
            } else if (!location.endsWith("/")) {
              location = location + "/";
            }
            // Security (ssrf-guarded-fetch): fetch the remote site.json through safeFetch so
            // loopback/private/metadata IPs are rejected before the request.
            let f;
            try {
              const resp = await safeFetch(`${location}site.json`);
              f = resp.ok ? await resp.json() : null;
            } catch (e) {
              if (isSSRFError(e)) {
                log(
                  `Import URL rejected as SSRF target: ${location}site.json (${e.message})`,
                  "error",
                );
              } else {
                log(formatErrorForLogging(e), "error");
              }
              f = null;
            }
            if (f && f.items) {
              josImport.items = f.items;
            } else {
              // invalid data
              process.exit(0);
            }
          }
          // look on prem
          else if (fs.existsSync(location)) {
            // Security (safe-local-paths): canonicalize + reject null bytes for local paths.
            const localPath = resolveLocalPath(location);
            let fileContents = await fs.readFileSync(localPath);
            let parsed = null;
            if (location.endsWith(".json")) {
              parsed = JSON.parse(fileContents);
            } else if (location.endsWith(".yaml")) {
              parsed = await load(fileContents);
            }
            // an items list (site:items) or a whole site.json (JSON Outline
            // Schema, its items under "items"); a site.json's pages are read
            // from the folder it sits in
            if (
              parsed &&
              !Array.isArray(parsed) &&
              Array.isArray(parsed.items)
            ) {
              parsed = parsed.items;
              localBase = path.dirname(localPath);
            }
            josImport.items = parsed;
          }
          if (
            josImport.items !== null &&
            josImport.items !== undefined &&
            (!Array.isArray(josImport.items) ||
              josImport.items.some(
                (item) =>
                  !item || typeof item !== "object" || Array.isArray(item),
              ))
          ) {
            log(t("siteItemsImportNotItems"), "error");
            process.exitCode = 1;
            break;
          }
          for (let i in josImport.items) {
            if (
              localBase &&
              josImport.items[i].location &&
              !josImport.items[i].content
            ) {
              // Security (safe-local-paths): a page file is read only from
              // inside the folder of the site.json that lists it, wherever a
              // link in that folder points
              let content = "";
              try {
                const base = fs.realpathSync(localBase);
                const pageFile = fs.realpathSync(
                  path.resolve(base, String(josImport.items[i].location)),
                );
                const rel = path.relative(base, pageFile);
                if (
                  rel !== "" &&
                  !rel.startsWith("..") &&
                  !path.isAbsolute(rel) &&
                  fs.statSync(pageFile).isFile()
                ) {
                  content = fs.readFileSync(pageFile, "utf8");
                }
              } catch {
                // no such page file: the page comes in empty
              }
              josImport.items[i].content = content;
              continue;
            }
            if (josImport.items[i].location && !josImport.items[i].content) {
              // Security (ssrf-guarded-fetch): resolve each remote-controlled item location
              // against the import base via new URL() (so an absolute/
              // protocol-relative location can't bypass validation) and fetch
              // through safeFetch to block SSRF targets.
              try {
                const itemUrl = new URL(
                  josImport.items[i].location,
                  location,
                ).toString();
                const resp = await safeFetch(itemUrl);
                josImport.items[i].content = resp.ok ? await resp.text() : "";
              } catch (e) {
                if (isSSRFError(e)) {
                  log(
                    `Import item URL rejected as SSRF target: ${josImport.items[i].location} (${e.message})`,
                    "error",
                  );
                } else {
                  log(formatErrorForLogging(e), "error");
                }
                josImport.items[i].content = "";
              }
            }
          }
          let itemIdMap = {};
          let importChangedManifest = false;
          // Security (kept-import-ids): addPage stores an id through
          // generateMachineName (lower case, [a-z0-9_-] only), so "Item-A"
          // and "item.a" both land on pages/item-a/. Ids are compared in that
          // stored form, against the site's pages and the ids this import
          // has already kept, or a kept id would write over another page.
          const storedIdOf = (id) => HAXCMS.generateMachineName(String(id));
          const takenIds = new Set(
            (activeHaxsite.manifest &&
            Array.isArray(activeHaxsite.manifest.items)
              ? activeHaxsite.manifest.items
              : []
            )
              .filter(
                (item) => item && item.id !== undefined && item.id !== null,
              )
              .map((item) => storedIdOf(item.id)),
          );
          // add each parent before its children: a saved outline lists items
          // by order across the whole tree, so a child (order 0) can come
          // before its parent (order 1), and its parent id would then be
          // remapped too late
          josImport.items = parentsFirst(josImport.items);
          for (let i in josImport.items) {
            // if we have a parent set by force to append this structure to
            // then see if parent = null (implying top level in full site import)
            // or match on itemId to imply that it's the top (no matter parent status)
            if (commandRun.options.parentId) {
              if (
                josImport.items[i].parent === null ||
                josImport.items[i].id === commandRun.options.itemId
              ) {
                josImport.items[i].parent = commandRun.options.parentId;
              }
            }
            // see if map has an entry that is already set
            if (itemIdMap[josImport.items[i].parent]) {
              // remaps the parent of this item bc the thing imported has changed ID
              josImport.items[i].parent = itemIdMap[josImport.items[i].parent];
            }
            // --keep-ids: an item keeps its id when the site doesn't hold it
            // yet, so importing the same items again gives the same pages
            // (haxtheweb/issues#3404); a taken id still gets a new one
            let keepId = null;
            if (
              commandRun.options.keepIds &&
              josImport.items[i].id !== undefined &&
              josImport.items[i].id !== null &&
              String(josImport.items[i].id).trim() !== "" &&
              !takenIds.has(storedIdOf(josImport.items[i].id))
            ) {
              keepId = storedIdOf(josImport.items[i].id);
              takenIds.add(keepId);
            }
            let tmpAddedItem = await activeHaxsite.addPage(
              josImport.items[i].parent,
              josImport.items[i].title,
              "html",
              josImport.items[i].slug,
              keepId,
              josImport.items[i].indent,
              // Security (sanitize-remote-html): sanitize remote item content before storing.
              sanitizeIfString(josImport.items[i].content),
              josImport.items[i].order,
              josImport.items[i].metadata,
            );
            // set in the map for future translations
            itemIdMap[josImport.items[i].id] = tmpAddedItem.id;
            // addPage takes no description, so an item's description was
            // dropped; store it as plain text, the way node:add / node:edit do
            const importedDescription = pageMetadataLib
              .toPlainText(josImport.items[i].description)
              .trim();
            if (
              importedDescription !== "" &&
              activeHaxsite.manifest &&
              Array.isArray(activeHaxsite.manifest.items)
            ) {
              const added = activeHaxsite.manifest.items.find(
                (item) => item && item.id === tmpAddedItem.id,
              );
              if (added) {
                added.description = importedDescription;
                importChangedManifest = true;
              }
            }
          }
          // the items keep the orders they came with, which may start at 1 or
          // count across the whole site; number each parent's children
          // 0..n-1 the way every later page operation does, so the first
          // edit after an import doesn't renumber the whole outline
          // (haxtheweb/issues#3403)
          if (
            activeHaxsite.manifest &&
            Array.isArray(activeHaxsite.manifest.items) &&
            outlineUpkeepLib.compactSiblingOrders(activeHaxsite.manifest.items)
          ) {
            importChangedManifest = true;
          }
          // indent is each page's depth; addPage takes it from the item as
          // given (none, for most imports), so set it from the parents the
          // way every later page operation does
          if (
            activeHaxsite.manifest &&
            Array.isArray(activeHaxsite.manifest.items) &&
            typeof outlineUpkeepLib.syncIndentToDepth === "function"
          ) {
            const indentsBefore = activeHaxsite.manifest.items
              .map((item) => (item ? item.indent : null))
              .join(",");
            outlineUpkeepLib.syncIndentToDepth(activeHaxsite.manifest.items);
            if (
              activeHaxsite.manifest.items
                .map((item) => (item ? item.indent : null))
                .join(",") !== indentsBefore
            ) {
              importChangedManifest = true;
            }
          }
          if (importChangedManifest) {
            await activeHaxsite.manifest.save();
            if (typeof activeHaxsite.updateAlternateFormats === "function") {
              await activeHaxsite.updateAlternateFormats();
            }
          }
          // the import is its own commit: left uncommitted, it went into the
          // next change's commit under that change's message
          await cliSiteCommit(
            activeHaxsite,
            // commit messages stay English, like logs
            `Imported ${josImport.items.length} pages`,
            "importItems",
          );
          if (!commandRun.options.quiet) {
            log(`${josImport.items.length} nodes imported`);
          }
        } else if (!commandRun.options.quiet) {
          log(
            "Must specify --items-import as path to valid item export file or URL",
            "error",
          );
        }
        break;
      }
      case "start":
        try {
          const port = await findAvailablePort();
          if (!commandRun.options.quiet) {
            p.intro(`${t("siteStartingServer")} `);
            p.note(`🚀 ${t("siteServerRunningAt", { url: color.underline(color.cyan(`http://localhost:${port}`)) })}
⌨️  ${t("siteServerStopPress", { keys: color.bold(color.black(color.bgRed(` ${t("wcCtrlCOrBreak")} `))) })}`);
          }
          // Security (loopback-dev-server): HAXCMS_DISABLE_JWT_CHECKS is scoped to
          // local dev only and the server is pinned to loopback via
          // HAXCMS_HOST (see localHaxcmsServerEnv), so the no-login server
          // isn't reachable from the network.
          // Issue #2993: spawn the locally-resolved haxcms-nodejs bin
          // directly (no npx/network round-trip); falls back to npx only
          // if local resolution fails.
          await spawnHaxcmsNodejs(
            activeHaxsite.directory,
            localHaxcmsServerEnv(process.env, {
              PORT: `${port}`,
              HAXCMS_DISABLE_JWT_CHECKS: "true",
            }),
            commandRun.options.y,
            {
              backend: commandRun.options.backend,
              quiet: commandRun.options.quiet,
            },
          );
        } catch (e) {
          log(formatErrorForLogging(e), "error");
        }
        break;
      case "serve":
        try {
          const port = await findAvailablePort();
          if (!commandRun.options.quiet) {
            p.intro(`${t("siteStartingServerDev")} `);
            p.note(`🚀 ${t("siteServerRunningAt", { url: color.underline(color.cyan(`http://localhost:${port}`)) })}
💻 ${t("siteServerLiveReload", { path: color.bold("custom/src") })}
⌨️  ${t("siteServerStopPress", { keys: color.bold(color.black(color.bgRed(` ${t("wcCtrlCOrBreak")} `))) })}`);
          }
          // Security (loopback-dev-server): same loopback-only, scoped JWT-disable as start.
          // Issue #2993: same in-process spawn (with npx fallback) as start.
          await spawnHaxcmsNodejs(
            activeHaxsite.directory,
            localHaxcmsServerEnv(process.env, {
              PORT: `${port}`,
              HAXCMS_DISABLE_JWT_CHECKS: "true",
              NODE_ENV: "development",
            }),
            commandRun.options.y,
            {
              backend: commandRun.options.backend,
              quiet: commandRun.options.quiet,
            },
          );
        } catch (e) {
          log(formatErrorForLogging(e), "error");
        }
        break;
      case "node:status": // easy mistype
      case "node:stats":
        try {
          // without a prompt: --item-id is required, and the page's details
          // are what it shows unless --node-op names another view
          const nodeStatsNonInteractive =
            commandRun.options.i === false || commandRun.options.y;
          if (!commandRun.options.itemId && nodeStatsNonInteractive) {
            console.error(
              t("siteNodeStatsNeedsItemId", {
                flag: "--item-id <id or slug>",
              }),
            );
            process.exitCode = 1;
            break;
          }
          if (!commandRun.options.nodeOp && nodeStatsNonInteractive) {
            commandRun.options.nodeOp = "details";
          }
          if (!commandRun.options.itemId) {
            commandRun.options.itemId = await p.select({
              message: t("siteSelectItemToEdit"),
              required: true,
              options: [
                { value: null, label: `-- ${t("siteEditNothingExit")} --` },
                ...(await siteItemsOptionsList(activeHaxsite)),
              ],
            });
          }
          if (commandRun.options.itemId) {
            let nodeOps = siteNodeStatsOperations();
            let page = activeHaxsite.loadNode(commandRun.options.itemId);
            if (!page) {
              console.error(
                t("siteNodeStatsNoPage", { id: commandRun.options.itemId }),
              );
              process.exitCode = 1;
              break;
            }
            // select which aspect of this we are editing
            if (!commandRun.options.nodeOp) {
              commandRun.options.nodeOp = await p.select({
                message: t("siteNodeOperationsFor", {
                  title: page.title,
                  id: page.id,
                }),
                required: true,
                options: [
                  { value: null, label: `-- ${t("siteExit")} --` },
                  ...nodeOps,
                ],
              });
            }
            if (
              commandRun.options.nodeOp &&
              siteNodeStatsOperations(commandRun.options.nodeOp)
            ) {
              switch (commandRun.options.nodeOp) {
                case "details":
                  logStructuredOutput(commandRun, page);
                  // simple redirecting to file
                  if (commandRun.options.toFile) {
                    if (commandRun.options.format === "yaml") {
                      fs.writeFileSync(commandRun.options.toFile, dump(page));
                    } else {
                      fs.writeFileSync(
                        commandRun.options.toFile,
                        JSON.stringify(page, null, 2),
                      );
                    }
                  }
                  break;
                case "html": {
                  let itemHTML = await activeHaxsite.getPageContent(page);
                  // simple redirecting to file
                  if (commandRun.options.toFile) {
                    fs.writeFileSync(commandRun.options.toFile, itemHTML);
                  } else {
                    log(itemHTML);
                  }
                  break;
                }
                case "schema": {
                  // next up
                  let html = await activeHaxsite.getPageContent(page);
                  let dom = parse(`<div id="fullpage">${html}</div>`);
                  let els = [];
                  for (let i in dom.querySelector("#fullpage").childNodes) {
                    let node = dom.querySelector("#fullpage").childNodes[i];
                    if (node && node.getAttribute) {
                      els.push(await nodeToHaxElement(node, null));
                    }
                  }
                  // simple redirecting to file
                  if (commandRun.options.toFile) {
                    if (commandRun.options.format === "yaml") {
                      fs.writeFileSync(commandRun.options.toFile, dump(els));
                    } else {
                      fs.writeFileSync(
                        commandRun.options.toFile,
                        JSON.stringify(els, null, 2),
                      );
                    }
                  } else {
                    logStructuredOutput(commandRun, els);
                  }
                  break;
                }
                case "md": {
                  // Security (in-process-converters): on-prem haxcms-nodejs handler in-process
                  // (replaces @haxtheweb/open-apis broker); result string now at
                  // .data.data.contents (haxcms-nodejs response envelope).
                  let resp = await invokeRoute(
                    allRoutesLib.allRoutes.system.map.post[
                      "actions/html-to-md"
                    ],
                    { html: await activeHaxsite.getPageContent(page) },
                  );
                  let mdContent =
                    resp && resp.data && resp.data.data
                      ? resp.data.data.contents
                      : "";
                  // simple redirecting to file
                  if (commandRun.options.toFile) {
                    fs.writeFileSync(commandRun.options.toFile, mdContent);
                  } else {
                    log(mdContent);
                  }
                  break;
                }
              }
            }
          }
        } catch (e) {
          log(formatErrorForLogging(e), "error");
        }
        break;
      case "node:add":
        try {
          if (!commandRun.options.title) {
            commandRun.options.title = await p.text({
              message: t("siteTitleForPage"),
              placeholder: t("siteNewPagePlaceholder"),
              initialValue: "New page",
              required: true,
              validate: (value) => {
                if (!value) {
                  return t("siteTitleRequired");
                }
              },
            });
          }
          // the title is stored trimmed, as the API and the editor store it,
          // and a blank title or the text "null" gets the default page title
          commandRun.options.title = pageTitleOrDefault(
            commandRun.options.title,
          );
          let createNodeBody = {
            site: activeHaxsite,
            node: {
              title: commandRun.options.title,
            },
          };
          const addParent = resolveParentOption(
            activeHaxsite,
            commandRun.options.parent,
          );
          if (addParent) {
            createNodeBody.parent = addParent;
          }
          if (
            commandRun.options.order &&
            !Number.isNaN(parseInt(commandRun.options.order))
          ) {
            createNodeBody.order = parseInt(commandRun.options.order);
          } else {
            // haxtheweb/issues#3127: append after the last sibling instead of order 0
            createNodeBody.order = nextSiblingOrder(
              activeHaxsite.manifest.items,
              createNodeBody.parent,
            );
          }
          if (commandRun.options.slug && commandRun.options.slug !== "") {
            createNodeBody.node.location = commandRun.options.slug;
          }
          if (
            commandRun.options.description &&
            commandRun.options.description !== ""
          ) {
            createNodeBody.description = commandRun.options.description;
          }
          if (commandRun.options.tags && commandRun.options.tags !== "") {
            createNodeBody.metadata = { tags: commandRun.options.tags };
          }
          // haxtheweb/issues#3125: file / URL / inline content all resolve here
          const nodeContent = await resolveNodeContent(commandRun);
          if (nodeContent) {
            // only API where it's called contents and already out there {facepalm}
            // but user already has commands where it's --content as arg
            createNodeBody.node.contents = nodeContent.contents;
            if (nodeContent.title) {
              createNodeBody.node.title = nodeContent.title;
            }
          }
          const cliBridge = await getHaxcmsNodejsCli();
          let resp = await cliBridge.cliBridge(
            "v1/items",
            createNodeBody,
            "post",
          );
          const created = resp && resp.res ? resp.res.data : null;
          if (commandRun.options.v) {
            log(created, "silly");
          }
          if (!created || (created.status && created.status >= 400)) {
            console.error(
              t("siteNodeAddFailed", {
                reason: apiMessage(created, t("siteNoApiResponse")),
              }),
            );
            process.exitCode = 1;
          } else {
            const createdId =
              created.data && created.data.id ? created.data.id : "";
            // --published / --hide-in-menu / --locked: the create call takes
            // the page's fields only, so these go through the path node:edit
            // uses (they were listed for node:add but silently dropped)
            const flagEdits = {};
            ["published", "hideInMenu", "locked"].forEach((field) => {
              if (typeof commandRun.options[field] !== "undefined") {
                flagEdits[field] = commandRun.options[field];
              }
            });
            // only the id is needed for these item operations, and the
            // site loaded before the create doesn't hold the new page yet
            let flagsChanged = [];
            if (createdId && Object.keys(flagEdits).length > 0) {
              flagsChanged = await applyNodeEdits(
                activeHaxsite,
                { id: createdId, title: createNodeBody.node.title },
                flagEdits,
                commandRun,
              );
            }
            const wroteResult = nodeResultOutput(
              commandRun,
              Object.assign(
                { action: "node:add" },
                nodeResultFields(
                  Object.assign(
                    { title: createNodeBody.node.title },
                    created.data,
                  ),
                ),
                { changed: Array.isArray(flagsChanged) ? flagsChanged : [] },
              ),
            );
            if (!commandRun.options.quiet && !wroteResult) {
              log(
                `"${createNodeBody.node.title}" added to site${createdId ? ` (id: ${createdId})` : ""}`,
                "info",
                createNodeBody.node,
              );
            }
          }
        } catch (e) {
          log(formatErrorForLogging(e), "error");
          process.exitCode = 1;
        }
        break;
      case "node:edit":
        try {
          const nodeEditNonInteractive =
            commandRun.options.i === false || commandRun.options.y;
          // haxtheweb/issues#3126: any field flags (--title, --slug, --content, ...)
          // are applied together without prompting
          const nodeEdits = nodeEditsFromOptions(
            commandRun.options,
            titleWasProvided,
          );
          if (!commandRun.options.itemId) {
            if (nodeEditNonInteractive) {
              console.error(
                t("siteNodeEditNeedsItemId", {
                  flag: "--item-id <id or slug>",
                }),
              );
              process.exitCode = 1;
              break;
            }
            commandRun.options.itemId = await p.select({
              message: t("siteSelectItemToEdit"),
              required: true,
              options: [
                { value: null, label: `-- ${t("siteEditNothingExit")} --` },
                ...(await siteItemsOptionsList(activeHaxsite)),
              ],
            });
          }
          if (commandRun.options.itemId) {
            let page = findNodeByIdOrSlug(
              activeHaxsite,
              commandRun.options.itemId,
            );
            if (!page) {
              console.error(
                t("siteNodeEditNoPage", { id: commandRun.options.itemId }),
              );
              process.exitCode = 1;
              break;
            }
            if (
              !commandRun.options.nodeOp &&
              Object.keys(nodeEdits).length > 0
            ) {
              const changed = await applyNodeEdits(
                activeHaxsite,
                page,
                nodeEdits,
                commandRun,
              );
              nodeEditResultOutput(commandRun, page, nodeEdits, changed);
              break;
            }
            if (!commandRun.options.nodeOp && nodeEditNonInteractive) {
              console.error(
                t("siteNodeEditNothingToChange", {
                  flags:
                    "--title, --slug, --content, --description, --tags, --parent, --order, --move, --published, --hide-in-menu, --locked, --theme",
                }),
              );
              process.exitCode = 1;
              break;
            }
            let nodeOps = siteNodeOperations();
            // select which aspect of this we are editing
            if (!commandRun.options.nodeOp) {
              commandRun.options.nodeOp = await p.select({
                message: t("siteNodeOperationsFor", {
                  title: page.title,
                  id: page.id,
                }),
                required: true,
                options: [
                  { value: null, label: `-- ${t("siteExit")} --` },
                  ...nodeOps,
                ],
              });
            }
            if (
              commandRun.options.nodeOp &&
              siteNodeOperations(commandRun.options.nodeOp)
            ) {
              let nodeProp = commandRun.options.nodeOp;
              let propValue = commandRun.options[nodeProp];
              // verify we have a setting for the operation requested
              // otherwise we get interactive again
              if (!commandRun.options[nodeProp]) {
                let val = page[nodeProp];
                if (
                  [
                    "tags",
                    "published",
                    "hideInMenu",
                    "locked",
                    "theme",
                  ].includes(nodeProp)
                ) {
                  val = page.metadata[nodeProp];
                } else if (nodeProp === "content") {
                  val = await activeHaxsite.getPageContent(page);
                }
                //  boolean is confirm
                if (["published", "hideInMenu", "locked"].includes(nodeProp)) {
                  propValue = await p.confirm({
                    message: `${nodeProp}:`,
                    initialValue: Boolean(val),
                  });
                }
                // a direction, picked from the four the backend knows
                else if (nodeProp === "move") {
                  propValue = await p.select({
                    message: `${nodeProp}:`,
                    options: Object.keys(NODE_MOVE_OPERATIONS).map(
                      (direction) => ({ value: direction, label: direction }),
                    ),
                  });
                }
                // these have fixed possible values
                else if (["parent", "theme"].includes(nodeProp)) {
                  let l =
                    nodeProp === "parent"
                      ? `-- ${t("siteNoParent")} --`
                      : `-- ${t("siteNoTheme")} --`;
                  let list =
                    nodeProp === "parent"
                      ? await siteItemsOptionsList(activeHaxsite, page.id)
                      : await siteThemeList(true);
                  propValue = await p.select({
                    message: `${nodeProp}:`,
                    defaultValue: val,
                    initialValue: val,
                    options: [{ value: null, label: l }, ...list],
                  });
                } else {
                  propValue = await p.text({
                    message: `${nodeProp}:`,
                    initialValue: val,
                    defaultValue: val,
                  });
                }
              }
              // account for CLI
              if (propValue === "null") {
                propValue = null;
              }
              // ensure we set empty values, just not completely undefined values
              if (typeof propValue !== "undefined") {
                const changed = await applyNodeEdits(
                  activeHaxsite,
                  page,
                  { [nodeProp]: propValue },
                  commandRun,
                );
                nodeEditResultOutput(
                  commandRun,
                  page,
                  { [nodeProp]: propValue },
                  changed,
                );
              }
            }
          }
        } catch (e) {
          log(formatErrorForLogging(e), "error");
          process.exitCode = 1;
        }
        break;
      case "node:delete":
        try {
          if (!commandRun.options.itemId) {
            commandRun.options.itemId = await p.select({
              message: t("siteSelectItemToDelete"),
              required: true,
              options: [
                { value: null, label: `-- ${t("siteDeleteNothingExit")} --` },
                ...(await siteItemsOptionsList(activeHaxsite)),
              ],
            });
          }
          if (commandRun.options.itemId) {
            // resolve the page locally first (id or slug, like node:edit):
            // an unknown or path-like id never reaches the backend, and a
            // missing page is a failure (exit 1), not a warning
            const page = findNodeByIdOrSlug(
              activeHaxsite,
              commandRun.options.itemId,
            );
            if (!page) {
              console.error(
                t("siteNodeDeleteNotFound", {
                  id: commandRun.options.itemId,
                }),
              );
              process.exitCode = 1;
              break;
            }
            let del = false;
            if (!commandRun.options.y) {
              del = await p.confirm({
                message: t("siteConfirmDeleteItem", {
                  id: commandRun.options.itemId,
                }),
                initialValue: true,
              });
            } else {
              del = true;
            }
            // extra confirmation given destructive operation
            if (del) {
              const cliBridge = await getHaxcmsNodejsCli();
              let resp = await cliBridge.cliBridge(
                "v1/items/" + page.id,
                {
                  site: activeHaxsite,
                  node: { id: page.id },
                },
                "delete",
              );
              // D1 error envelope: failures are {status:4xx/5xx,data:{message}}
              // objects, never the bare number 500. No response at all is a
              // failure too.
              const respData = resp && resp.res ? resp.res.data : null;
              if (!respData || respData.status >= 400) {
                // say why the backend refused (a locked page answers 423);
                // "not found" only when the backend said so or said nothing
                const notFound = t("siteNodeDeleteNotFound", {
                  id: commandRun.options.itemId,
                });
                console.error(
                  respData && respData.status !== 404
                    ? apiMessage(respData, notFound)
                    : notFound,
                );
                process.exitCode = 1;
              } else {
                log(`"${commandRun.options.itemId}" deleted`);
              }
            } else {
              log(`Delete operation canceled`);
            }
          }
        } catch (e) {
          log(formatErrorForLogging(e), "error");
          process.exitCode = 1;
        }
        break;
      case "site:skeleton-export":
        try {
          let skeletonResponse = await invokeRoute(
            allRoutesLib.allRoutes.system.map.post[
              "sites/:siteName/download-skeleton"
            ],
            {
              site: {
                name: activeHaxsite.name,
              },
            },
            {
              user_token: "fakeToken",
            },
          );
          if (
            !skeletonResponse ||
            !skeletonResponse.data ||
            skeletonResponse.data.status !== 200 ||
            !skeletonResponse.data.data ||
            !skeletonResponse.data.data.skeleton
          ) {
            throw new Error(t("siteSkeletonExportFailed"));
          }
          const skeletonData = skeletonResponse.data.data.skeleton;
          const fileName = skeletonResponse.data.data.filename
            ? skeletonResponse.data.data.filename
            : `${normalizeSkeletonMachineName(activeHaxsite.name)}.json`;
          let targetFilePath = commandRun.options.toFile
            ? commandRun.options.toFile
            : fileName;
          targetFilePath = resolveAbsolutePath(targetFilePath);
          fs.writeFileSync(
            targetFilePath,
            `${JSON.stringify(skeletonData, null, 2)}\n`,
          );
          if (!commandRun.options.quiet) {
            p.outro(
              `${color.green("✓")} ${t("siteSkeletonExportedTo", { path: targetFilePath })}`,
            );
          } else {
            logStructuredOutput(commandRun, { file: targetFilePath });
          }
        } catch (e) {
          log(`Skeleton export failed: ${e.message}`, "error");
          if (!commandRun.options.quiet) {
            p.outro(`${color.red("✗")} ${e.message}`);
          }
        }
        break;
      case "site:skeleton-install":
        try {
          if (commandRun.options.skeletonFile) {
            const installData = installSkeletonFile(
              commandRun.options.skeletonFile,
              commandRun.options.skeletonMachineName,
            );
            if (!commandRun.options.quiet) {
              p.outro(
                `${color.green("✓")} ${t("siteTemplateInstalledAs", { name: installData.machineName, path: installData.installPath })}`,
              );
            } else {
              logStructuredOutput(commandRun, installData);
            }
          } else {
            let saveResponse = await invokeRoute(
              allRoutesLib.allRoutes.system.map.post[
                "sites/:siteName/save-as-template"
              ],
              {
                site: {
                  name: activeHaxsite.name,
                },
              },
              {
                user_token: "fakeToken",
              },
            );
            if (
              !saveResponse ||
              !saveResponse.data ||
              saveResponse.data.status !== 200 ||
              !saveResponse.data.data
            ) {
              throw new Error(t("siteSkeletonSaveFailed"));
            }
            const installData = saveResponse.data.data;
            if (!commandRun.options.quiet) {
              p.outro(
                `${color.green("✓")} ${t("siteTemplateInstalledName", { name: installData.name })}`,
              );
            } else {
              logStructuredOutput(commandRun, installData);
            }
          }
        } catch (e) {
          log(`Skeleton install failed: ${e.message}`, "error");
          if (!commandRun.options.quiet) {
            p.outro(`${color.red("✗")} ${e.message}`);
          }
        }
        break;
      case "site:sync":
        // @todo git sync might need other arguments / be combined with publishing
        try {
          // Security (no-shell-strings): directory travels as cwd, never shell text
          await runCommand("git", ["pull"], { cwd: activeHaxsite.directory });
          await runCommand("git", ["push"], { cwd: activeHaxsite.directory });
        } catch (e) {
          log(formatErrorForLogging(e), "error");
        }
        break;
      case "site:rsync":
        try {
          if (!sysRsync) {
            if (!commandRun.options.quiet) {
              p.intro(
                `${color.bgRed(color.white(` ${t("siteRsyncNotFound")} `))}`,
              );
              p.outro(`${color.red(t("siteRsyncRequired"))}`);
              p.outro(`${color.yellow(t("siteRsyncInstall"))}`);
              p.outro(
                `${color.gray("  Ubuntu/Debian: sudo apt install rsync")}`,
              );
              p.outro(`${color.gray("  macOS: brew install rsync")}`);
              p.outro(`${color.gray("  CentOS/RHEL: sudo yum install rsync")}`);
            }
            break;
          }

          let source = commandRun.options.source || activeHaxsite.directory;
          let destination = commandRun.options.destination;
          let excludePatterns = commandRun.options.exclude
            ? commandRun.options.exclude.split(",").map((p) => p.trim())
            : ["node_modules", ".git", ".DS_Store", "dist", "build"];
          let dryRun = commandRun.options.dryRun || false;

          // Interactive prompts if not provided via CLI
          if (!commandRun.options.y && !destination) {
            let action = await p.select({
              message: t("siteRsyncActionPrompt"),
              options: [
                { value: "to-remote", label: t("siteRsyncToRemote") },
                { value: "to-local", label: t("siteRsyncToLocal") },
                { value: "from-remote", label: t("siteRsyncFromRemote") },
                { value: "test", label: t("siteRsyncTest") },
              ],
            });

            if (action === "test") {
              dryRun = true;
            }

            if (action === "from-remote") {
              source = await p.text({
                message: t("siteRsyncSourcePrompt", {
                  example: "user@host:/path",
                }),
                placeholder: "user@example.com:/var/www/html",
                validate: (value) => {
                  if (!value) return t("siteRsyncSourceRequired");
                  // Security (validated-cli-options): same checks as --source
                  return rsyncArgError(value, "source");
                },
              });
              destination = activeHaxsite.directory;
            } else {
              destination = await p.text({
                message:
                  action === "to-remote"
                    ? t("siteRsyncDestinationRemotePrompt", {
                        example: "user@host:/path",
                      })
                    : t("siteRsyncDestinationDirPrompt"),
                placeholder:
                  action === "to-remote"
                    ? "user@example.com:/var/www/html"
                    : "/backup/location",
                validate: (value) => {
                  if (!value) return t("siteRsyncDestinationRequired");
                  // Security (validated-cli-options): same checks as --destination
                  return rsyncArgError(value, "destination");
                },
              });
            }

            let excludeInput = await p.text({
              message: t("siteRsyncExcludePrompt"),
              placeholder: "node_modules,.git,.DS_Store,dist,build",
              initialValue: "node_modules,.git,.DS_Store,dist,build",
              validate: (value) => {
                // Security (validated-cli-options): same checks as --exclude
                const patterns = value ? value.split(",") : [];
                for (const pattern of patterns) {
                  const error = rsyncArgError(pattern.trim(), "exclude");
                  if (error) return error;
                }
              },
            });

            if (excludeInput) {
              excludePatterns = excludeInput.split(",").map((p) => p.trim());
            }

            if (!dryRun && action !== "test") {
              dryRun = await p.confirm({
                message: t("siteRsyncDryRunFirst"),
                initialValue: true,
              });
            }
          }

          if (!destination) {
            if (!commandRun.options.quiet) {
              p.intro(
                `${color.bgRed(color.white(` ${t("siteRsyncDestinationMissing")} `))}`,
              );
            }
            break;
          }

          // Build rsync command
          let rsyncArgs = [
            "-avz", // archive, verbose, compress
            "--progress", // show progress
            "--stats", // show stats
          ];

          // Add dry run flag if requested
          if (dryRun) {
            rsyncArgs.push("--dry-run");
          }

          // Add exclude patterns (--exclude=<pattern> so a pattern can never
          // be read as a separate option)
          excludePatterns.forEach((pattern) => {
            rsyncArgs.push(`--exclude=${pattern}`);
          });

          // Add delete flag to mirror source (be careful with this)
          if (commandRun.options.delete) {
            rsyncArgs.push("--delete");
          }

          // Add source and destination
          // Ensure source ends with / for directory contents
          if (!source.endsWith("/") && fs.lstatSync(source).isDirectory()) {
            source += "/";
          }

          // Security (no-leading-dash): "--" ends option parsing so source and
          // destination are always treated as paths, never as rsync options
          // like -e <cmd>.
          rsyncArgs.push("--", source, destination);

          if (!commandRun.options.quiet) {
            p.intro(
              `${dryRun ? color.yellow(`🧪 ${t("siteRsyncDryRunLabel")} `) : color.green(`🚀 ${t("siteRsyncRunningLabel")} `)}rsync ${rsyncArgs.join(" ")}`,
            );
          }

          if (commandRun.options.i && !commandRun.options.quiet) {
            // Interactive execution for real-time progress
            await interactiveExec("rsync", rsyncArgs);
          } else {
            // Silent execution. Security (no-leading-dash): argument array, no shell, so
            // spaces/quotes in a path can't split into extra rsync options.
            const result = await runCommand("rsync", rsyncArgs);
            if (!commandRun.options.quiet && result.stdout) {
              console.log(result.stdout);
            }
            if (result.stderr) {
              console.error(result.stderr);
            }
          }
          if (!commandRun.options.quiet) {
            p.outro(
              `${color.green("✓")} ${dryRun ? t("siteRsyncDryRunCompleted") : t("siteRsyncCompleted")}`,
            );
          }
        } catch (e) {
          log(`Rsync error: ${e.message}`, "error");
          if (!commandRun.options.quiet) {
            p.intro(`${color.bgRed(color.white(` ${t("siteRsyncError")} `))}`);
            p.outro(`${color.red("✗")} ${e.message}`);
          }
        }
        break;
      case "site:theme":
        try {
          //theme
          activeHaxsite = await systemStructureContext();
          let list = await siteThemeList(true, activeHaxsite.directory);

          let val = activeHaxsite.manifest.metadata.theme.element;
          if (!commandRun.options.theme) {
            commandRun.options.theme = await p.select({
              message: t("siteSelectTheme"),
              defaultValue: val,
              initialValue: val,
              options: list,
            });
          }

          if (commandRun.options.theme === "custom-theme") {
            if (!commandRun.options.customThemeName) {
              commandRun.options.customThemeName = await p.text({
                message: t("siteThemeNamePrompt"),
                placeholder: `custom-${activeHaxsite.name}-theme`,
                initialValue: `custom-${activeHaxsite.name}-theme`,
                required: false,
                validate: (value) => {
                  if (!value) {
                    return t("siteThemeNameRequired");
                  }
                  if (list.some((theme) => theme.value === value)) {
                    return t("siteThemeNameInUse");
                  }
                  if (/^\d/.test(value)) {
                    return t("siteThemeNameStartsWithNumber");
                  }
                  if (/[A-Z]/.test(value)) {
                    return t("siteThemeNameNoUppercase");
                  }
                  if (value.indexOf(" ") !== -1) {
                    return t("siteThemeNameNoSpaces");
                  }
                  // Security (strict-names): theme name becomes a file path and a
                  // JS import / class name; no /, ., quotes, etc.
                  if (hasNameSpecialCharacters(value)) {
                    return t("utilNameSpecialCharacters");
                  }
                },
              });
            }

            if (!commandRun.options.customThemeTemplate) {
              const options = [
                { value: "base", label: t("siteThemeTemplateBase") },
                { value: "starter", label: t("siteThemeTemplateStarter") },
                {
                  value: "polaris-flex",
                  label: t("siteThemeTemplatePolarisFlex"),
                },
                {
                  value: "polaris-sidebar",
                  label: t("siteThemeTemplatePolarisSidebar"),
                },
              ];

              commandRun.options.customThemeTemplate = await p.select({
                message: t("siteTemplatePrompt"),
                required: false,
                options: options,
                initialValue: options[0],
              });
            }
          }

          let themes = await HAXCMS.getThemes();

          if (themes && commandRun.options.theme) {
            if (themes[commandRun.options.theme]) {
              // haxtheweb/issues#3292: same operation as the API's
              // PATCH /v1/site/appearance so site.json matches
              await setSiteThemeThroughBackend(
                activeHaxsite,
                commandRun.options.theme,
                commandRun,
              );
            } else if (commandRun.options.theme === "custom-theme") {
              commandRun.options.name = activeHaxsite.name;
              commandRun.options.directory = activeHaxsite.directory;
              // temporary for proof of concept
              commandRun.options.npmClient = "npm";

              await customSiteTheme(commandRun, {});
            } else if (!themes[commandRun.options.theme]) {
              let themeObj = {
                element: commandRun.options.theme,
                path: "./custom/build/custom.es6.js",
                name: dashToCamel(commandRun.options.theme),
              };

              activeHaxsite.manifest.metadata.theme = withSiteThemeVariables(
                themeObj,
                activeHaxsite.manifest.metadata.theme,
              );
              activeHaxsite.manifest.save(false);
            }
          }
        } catch (e) {
          log(formatErrorForLogging(e), "error");
          process.exitCode = 1;
        }
        break;
      case "site:element":
        try {
          const reservedNames = [
            "annotation-xml",
            "color-profile",
            "font-face",
            "font-face-src",
            "font-face-uri",
            "font-face-format",
            "font-face-name",
            "missing-glyph",
          ];
          activeHaxsite = await systemStructureContext();

          if (!commandRun.options.name) {
            commandRun.options.name = await p.text({
              message: t("siteComponentNamePrompt"),
              placeholder: "my-component",
              initialValue: "my-component",
              required: true,
              validate: (value) => {
                if (!value) {
                  return t("siteNameRequired");
                }
                if (reservedNames.includes(value)) {
                  return t("siteNameReserved", { name: color.bold(value) });
                }
                if (value.toLocaleLowerCase() !== value) {
                  return t("siteNameLowercase");
                }
                if (/^\d/.test(value)) {
                  return t("siteNameStartsWithNumber");
                }
                if (/[`~!@#$%^&*()_=+[\]{}|;:'",<.>/?\\]/.test(value)) {
                  return t("siteNameNoSpecialChars");
                }
                if (value.indexOf(" ") !== -1) {
                  return t("siteNameNoSpaces");
                }
                if (
                  value.indexOf("-") === -1 ||
                  value.replace("--", "") !== value ||
                  value[0] === "-" ||
                  value[value.length - 1] === "-"
                ) {
                  return t("siteNameDash");
                }
                // Check for any other syntax errors
                if (!/^[a-z][a-z0-9.-]*-[a-z0-9.-]*$/.test(value)) {
                  return t("siteNameSyntax", {
                    example: color.bold("my-component"),
                  });
                }
                // assumes auto was selected in CLI
                let joint = process.cwd();
                if (commandRun.options.path) {
                  joint = commandRun.options.path;
                }
                if (fs.existsSync(path.join(joint, value))) {
                  return t("siteNameExists", { path: path.join(joint, value) });
                }
              },
            });
          } else {
            let value = commandRun.options.name;
            if (!value) {
              console.error(color.red(t("siteNameRequired")));
              process.exit(1);
            }
            if (reservedNames.includes(value)) {
              console.error(
                color.red(t("siteNameReserved", { name: color.bold(value) })),
              );
              process.exit(1);
            }
            if (value.toLocaleLowerCase() !== value) {
              console.error(color.red(t("siteNameLowercase")));
              process.exit(1);
            }
            if (/^\d/.test(value)) {
              console.error(color.red(t("siteNameStartsWithNumber")));
              process.exit(1);
            }
            if (/[`~!@#$%^&*()_=+[\]{}|;:'",<.>/?\\]/.test(value)) {
              console.error(color.red(t("siteNameNoSpecialChars")));
              process.exit(1);
            }
            if (value.indexOf(" ") !== -1) {
              console.error(color.red(t("siteNameNoSpaces")));
              process.exit(1);
            }
            if (
              value.indexOf("-") === -1 ||
              value.replace("--", "") !== value ||
              value[0] === "-" ||
              value[value.length - 1] === "-"
            ) {
              console.error(color.red(t("siteNameDash")));
              process.exit(1);
            }
            // Check for any other syntax errors
            if (!/^[a-z][a-z0-9.-]*-[a-z0-9.-]*$/.test(value)) {
              console.error(
                color.red(
                  t("siteNameSyntax", { example: color.bold("my-component") }),
                ),
              );
              process.exit(1);
            }
            // assumes auto was selected in CLI
            let joint = process.cwd();
            if (commandRun.options.path) {
              joint = commandRun.options.path;
            }
            if (fs.existsSync(path.join(joint, value))) {
              console.error(
                color.red(
                  t("siteNameExists", { path: path.join(joint, value) }),
                ),
              );
              process.exit(1);
            }
          }

          const project = {
            name: commandRun.options.name,
            path: activeHaxsite.directory,
            className: dashToCamel(commandRun.options.name),
            year: new Date().getFullYear(),
          };

          if (!project.author) {
            try {
              let value = await runCommand("git", ["config", "user.name"]);
              project.author = value.stdout.trim();
            } catch {
              log(
                `
                   git user name not configured. Run the following to do this:\n
                   git config --global user.name "namehere"\n
                   git config --global user.email "email@here`,
                "debug",
              );
            }
          }

          const filePath = `${project.path}/custom/src/${project.name}.js`;
          await fs.copyFileSync(
            `${process.mainModule.path}/templates/generic/sitecomponent.js`,
            filePath,
          );

          const ejsString = ejs.fileLoader(filePath, "utf8");
          let content = ejs.render(ejsString, project);
          // file written successfully
          fs.writeFileSync(filePath, content);

          if (!commandRun.options.npmClient) {
            commandRun.options.npmClient = "npm";
          }
          if (fs.existsSync(`${project.path}/custom/custom-elements.json`)) {
            // Security (no-shell-strings): cwd instead of `cd custom && ...`
            await runCommand(commandRun.options.npmClient, ["run", "analyze"], {
              cwd: path.join(project.path, "custom"),
            });
          }

          p.note(
            `🧙  ${t("siteAddToWebComponent", { code: color.underline(color.bold(color.yellow(color.bgBlack(`import ./${project.name}.js`)))) })}`,
          );
          // at least a second to see the message print at all
          await setTimeout(1000);
        } catch (e) {
          log(e.stderr);
          // Original ejs.render error checking
          console.error(color.red(process.cwd()));
          console.error(color.red(e));
        }
        break;
      // haxtheweb/issues#3407: one publish path for every host. The older
      // names stay as aliases of site:publish --provider <name>
      case "site:publish":
      case "site:surge":
      case "site:netlify":
      case "site:vercel": {
        try {
          const provider = await publishProvider(commandRun);
          if (provider) {
            const published = await publishSite(
              provider,
              activeHaxsite,
              commandRun,
            );
            if (published && commandRun.options.format) {
              logStructuredOutput(commandRun, published);
            }
          }
        } catch (e) {
          log(formatErrorForLogging(e), "error");
          process.exitCode = 1;
        }
        break;
      }
      // haxtheweb/issues#3229: validate, archive, rebuild and publish in one
      case "site:deploy":
        try {
          await siteDeployCommand(activeHaxsite, commandRun);
        } catch (e) {
          log(formatErrorForLogging(e), "error");
          process.exitCode = 1;
        }
        break;
      case "setup:github-actions":
        try {
          let s = p.spinner();
          s.start(merlinSays(t("siteGithubActionsSettingUp")));

          // Create .github/workflows directory
          const workflowDir = path.join(
            activeHaxsite.directory,
            ".github",
            "workflows",
          );
          if (!fs.existsSync(workflowDir)) {
            fs.mkdirSync(workflowDir, { recursive: true });
          }

          // Copy the workflow file
          const workflowFile = path.join(workflowDir, "deploy.yml");
          if (fs.existsSync(workflowFile) && !commandRun.options.y) {
            s.stop(merlinSays(t("siteGithubActionsExists")));
            let overwrite = await p.confirm({
              message: t("siteGithubActionsOverwrite"),
              initialValue: false,
            });
            if (!overwrite) {
              log("Skipped GitHub Actions setup");
              break;
            }
          }

          await fs.copyFileSync(
            path.join(
              process.mainModule.path,
              "templates/sitedotfiles/_github_workflows_deploy.yml",
            ),
            workflowFile,
          );

          s.stop(merlinSays(t("siteGithubActionsCreated")));
          // sites start with the branch-publishing workflow from the site
          // boilerplate; left in place, every push would publish twice
          const branchWorkflow = path.join(workflowDir, "main.yml");
          const hasBranchWorkflow =
            fs.existsSync(branchWorkflow) &&
            fs
              .readFileSync(branchWorkflow, "utf8")
              .includes("github-pages-deploy-action");
          if (!commandRun.options.quiet) {
            p.note(
              `🚀 ${t("siteGithubActionsReady")}\n\n${t("siteNextSteps")}\n1. ${t("sitePushChanges", { command: color.bold('git add . && git commit -m "Add GitHub Actions workflow" && git push') })}\n2. ${t("siteGithubActionsEnablePages")}\n3. ${t("siteGithubActionsSelectSource")}\n4. ${t("siteGithubActionsAutoDeploy")}`,
            );
          }
          if (hasBranchWorkflow) {
            log(
              `.github/workflows/main.yml also publishes this site (to the gh-pages branch). Delete it so each push runs one deploy instead of two.`,
              "warn",
            );
          }
        } catch (e) {
          log(formatErrorForLogging(e), "error");
        }
        break;
      case "setup:gitlab-ci":
        try {
          let s = p.spinner();
          s.start(merlinSays(t("siteGitlabSettingUp")));

          // Copy the GitLab CI file
          const ciFile = path.join(activeHaxsite.directory, ".gitlab-ci.yml");
          if (fs.existsSync(ciFile) && !commandRun.options.y) {
            s.stop(merlinSays(t("siteGitlabExists")));
            let overwrite = await p.confirm({
              message: t("siteFileExistsOverwrite", { file: ".gitlab-ci.yml" }),
              initialValue: false,
            });
            if (!overwrite) {
              log("Skipped GitLab CI setup");
              break;
            }
          }

          await fs.copyFileSync(
            path.join(
              process.mainModule.path,
              "templates/sitedotfiles/_gitlab-ci.yml",
            ),
            ciFile,
          );

          s.stop(merlinSays(t("siteGitlabCreated")));
          if (!commandRun.options.quiet) {
            p.note(
              `🚀 ${t("siteGitlabReady")}\n\n${t("siteNextSteps")}\n1. ${t("sitePushChanges", { command: color.bold('git add . && git commit -m "Add GitLab CI pipeline" && git push') })}\n2. ${t("siteGitlabPagesEnabled")}\n3. ${t("siteGitlabAutoDeploy")}\n4. ${t("siteGitlabAccessAt", { url: color.cyan("https://yourusername.gitlab.io/yourproject") })}`,
            );
          }
        } catch (e) {
          log(formatErrorForLogging(e), "error");
        }
        break;
      case "setup:replit":
        try {
          let s = p.spinner();
          s.start(merlinSays(t("siteReplitSettingUp")));

          // Copy the .replit file
          const replitFile = path.join(activeHaxsite.directory, ".replit");
          if (fs.existsSync(replitFile) && !commandRun.options.y) {
            s.stop(merlinSays(t("siteFileExists", { file: ".replit" })));
            let overwrite = await p.confirm({
              message: t("siteFileExistsOverwrite", { file: ".replit" }),
              initialValue: false,
            });
            if (!overwrite) {
              log("Skipped Replit setup");
              break;
            }
          }

          await fs.copyFileSync(
            path.join(
              process.mainModule.path,
              "templates/sitedotfiles/_replit",
            ),
            replitFile,
          );

          s.stop(merlinSays(t("siteReplitCreated")));
          if (!commandRun.options.quiet) {
            p.note(
              `🚀 ${t("siteReplitReady")}\n\n${t("siteNextSteps")}\n1. ${t("siteReplitImport")}\n2. ${t("siteReplitAutoRun", { command: color.bold("npm run serve") })}\n3. ${t("siteReplitSecrets", { username: color.bold("HAXCMS_RUNTIME_USERNAME"), password: color.bold("HAXCMS_RUNTIME_PASSWORD") })}\n4. ${t("siteReplitRedeploy")}`,
            );
          }
        } catch (e) {
          log(formatErrorForLogging(e), "error");
        }
        break;
      case "setup:vercel":
        // missing paths answer agents with a JSON or markdown 404 on Vercel
        // (haxtheweb/issues#3550); see src/lib/vercel-setup.js
        try {
          const done = setupVercel(
            activeHaxsite.directory,
            fs.readFileSync(
              path.resolve(
                __dirname,
                "../../templates/sitedotfiles/_vercel_haxcms-not-found.js",
              ),
              "utf8",
            ),
            { overwrite: !!commandRun.options.y },
          );
          if (done.error) {
            process.exitCode = 1;
            log(
              t(
                done.error === "routes"
                  ? "siteVercelSetupRoutes"
                  : done.error === "function-exists"
                    ? "siteVercelSetupFunctionExists"
                    : "siteVercelSetupInvalid",
                { file: VERCEL_FUNCTION_FILE },
              ),
              "error",
            );
            break;
          }
          const clash = vercelApiSlugs(activeHaxsite.manifest);
          if (clash.length > 0) {
            log(
              t("siteVercelSetupApiSlugs", { slugs: clash.join(", ") }),
              "warn",
            );
          }
          if (commandRun.options.format) {
            logStructuredOutput(commandRun, {
              function: VERCEL_FUNCTION_FILE,
              functionWritten: done.functionWritten,
              configChanged: done.configChanged,
            });
          } else if (!commandRun.options.quiet) {
            p.note(
              `🚀 ${t("siteVercelSetupReady")}\n\n${t("siteNextSteps")}\n1. ${t("sitePushChanges", { command: color.bold('git add vercel.json api && git commit -m "Answer agents with readable 404s on Vercel" && git push') })}\n2. ${t("siteVercelSetupCheck", { command: color.bold("curl -i -H 'Accept: text/markdown' https://<your-site>/no-such-page") })}`,
            );
          }
        } catch (e) {
          process.exitCode = 1;
          log(formatErrorForLogging(e), "error");
        }
        break;
      case "site:waypoint":
      case "site:beam":
      case "site:preview":
      case "site:launch": {
        try {
          if (!commandRun.options.waypoint) {
            throw new Error(t("waypointNeedsAddress"));
          }
          if (operation.action !== "site:preview") {
            remindShareAlikeOnPublish(activeHaxsite.directory, commandRun);
          }
          const allowLocal = !!commandRun.options.allowHttpLocalhost;
          const request = waypointLib.transportFor({ safeFetch, allowLocal });
          const quiet =
            commandRun.options.quiet || structuredOutputEnabled(commandRun);
          const result = await runWaypointAction(
            operation.action,
            activeHaxsite.directory,
            {
              waypoint: commandRun.options.waypoint,
              token: commandRun.options.token,
              trustList: commandRun.options.trustList,
              trustKey: commandRun.options.trustKey,
              waypointSite: commandRun.options.waypointSite,
              beam: commandRun.options.beam,
              allowUncertified: !!commandRun.options.allowUncertified,
              noInteraction:
                commandRun.options.i === false || !process.stdin.isTTY,
            },
            {
              request,
              allowLocal,
              openBrowser: (url) => open(url),
              onWaiting: (url, port) => {
                // Security (no-secrets-in-logs): the sign-in address carries
                // a one-time state; it goes to the terminal (stderr, so
                // --format json stays clean), never the log file
                process.stderr.write(`${t("waypointOpenToAllow", { url })}\n`);
                // Security: a page that names another port was not started here
                process.stderr.write(`${t("waypointCheckPort", { port })}\n`);
              },
              onStep: (line) => {
                if (!quiet) {
                  log(line);
                }
              },
              warn: (line) => process.stderr.write(`${line}\n`),
              buildStatic: (site, out) =>
                buildStaticSite(
                  site,
                  out,
                  staticPublishDomain(site, commandRun.options.domain),
                  commandRun.options.cdn,
                  { installTheme: true },
                ),
            },
          );
          if (commandRun.options.format) {
            logStructuredOutput(commandRun, result);
          } else if (!commandRun.options.quiet) {
            reportWaypointResult(operation.action, result);
          }
        } catch (e) {
          log(formatErrorForLogging(e), "error");
          process.exitCode = 1;
        }
        break;
      }
      case "site:login-link":
        // haxtheweb/issues#2854: recover access to a deployed HAXcms by
        // minting a one-time sign-in link straight into the _config this
        // site's server reads. Filesystem access to _config is the trust
        // boundary (it already allows replacing .user), so no password needed.
        try {
          // a link minted into a PHP install's _config could never redeem
          if (isPhpInstall(HAXCMS.configDirectory)) {
            throw phpInstallError();
          }
          const magicLinkStore = await loadMagicLinkStore();
          const ttlSeconds = parseLoginLinkTtl(commandRun.options.ttl);
          const issued = magicLinkStore.issueMagicLink(HAXCMS, {
            user:
              typeof commandRun.options.user === "string"
                ? commandRun.options.user
                : undefined,
            channel: "cli",
            ttlSeconds: ttlSeconds,
          });
          const manifestDomain =
            activeHaxsite.manifest &&
            activeHaxsite.manifest.metadata &&
            activeHaxsite.manifest.metadata.site
              ? activeHaxsite.manifest.metadata.site.domain
              : "";
          const base = resolveLoginLinkBase(
            commandRun.options.domain,
            manifestDomain,
          );
          const expires = new Date(issued.expiresAt * 1000);
          const result = {
            url: base ? buildLoginLinkUrl(base, issued.token) : null,
            path: buildLoginLinkPath(issued.token),
            user: issued.user,
            expiresAt: expires.toISOString(),
            ttlSeconds: issued.ttlSeconds,
            configDirectory: HAXCMS.configDirectory,
          };
          // the link IS the output, so it is printed even with --quiet
          if (structuredOutputEnabled() || commandRun.options.i === false) {
            // Security (no-secrets-in-logs): written to stdout only. log()
            // also appends to ~/.haxtheweb/create.log, which would keep a
            // working sign-in token on disk.
            writeData(formatStructuredOutput(commandRun, result));
          } else {
            const where = result.url
              ? color.bold(result.url)
              : `${color.bold(result.path)}\n${t("loginLinkNoBase")}`;
            p.note(
              `${where}\n\n${t("loginLinkDetails", {
                user: color.bold(issued.user),
                expires: (() => {
                  // format in the CLI's language, not just the OS locale
                  try {
                    return expires.toLocaleString(getLanguage());
                  } catch {
                    return expires.toLocaleString();
                  }
                })(),
                minutes: Math.round(issued.ttlSeconds / 60),
              })}`,
              t("loginLinkTitle"),
            );
          }
        } catch (e) {
          log(formatErrorForLogging(e), "error");
          process.exitCode = 1;
        }
        break;
      case "site:file-list":
      case "site:list-files": {
        let res = await invokeRoute(
          allRoutesLib.allRoutes.site.map.get["v1/files"],
          {},
          {
            siteName: activeHaxsite.name,
            filename: commandRun.options.filename,
            user_token: "fakeToken",
            site_token: "fakeToken",
          },
        );
        logStructuredOutput(commandRun, res.data);
        break;
      }
      case "site:search":
        try {
          if (!commandRun.options.search) {
            commandRun.options.search = await p.text({
              message: t("siteSearchQueryPrompt"),
              placeholder: t("siteSearchPlaceholder"),
              validate: (value) => {
                if (!value) {
                  return t("siteSearchQueryRequired");
                }
                if (value.length > 256) {
                  return t("siteSearchQueryTooLong", { max: 256 });
                }
              },
            });
          }
          // v1 search contract (GET /v1/search) requires `q` and supports
          // `fields` (CSV of: title,slug,description,tags,content,id,location),
          // `sort`, and `page.limit`/`page.offset` pagination. The legacy v0
          // params (searchCaseSensitive, searchSelector, searchMode) have no
          // v1 equivalent: v1 search is always case-insensitive and only does
          // text matching across fields (no selector/DOM-query mode). The
          // --search-selector / --search-mode CLI flags are kept to avoid a
          // breaking interface change but are intentionally not forwarded.
          let searchRouteParams = {
            siteName: activeHaxsite.name,
            q: commandRun.options.search,
            user_token: "fakeToken",
            site_token: "fakeToken",
          };
          if (commandRun.options.searchField) {
            searchRouteParams.fields = commandRun.options.searchField;
          }
          if (commandRun.options.searchLimit) {
            searchRouteParams["page.limit"] = commandRun.options.searchLimit;
          }
          let searchRes = await invokeRoute(
            allRoutesLib.allRoutes.site.map.get["v1/search"],
            {},
            searchRouteParams,
          );
          logStructuredOutput(commandRun, searchRes.data);
        } catch (e) {
          log(formatErrorForLogging(e), "error");
        }
        break;
      case "site:tags":
        try {
          let res = await invokeRoute(
            allRoutesLib.allRoutes.site.map.get["v1/tags"],
            {},
            {
              siteName: activeHaxsite.name,
              user_token: "fakeToken",
              site_token: "fakeToken",
            },
          );
          logStructuredOutput(commandRun, res.data);
        } catch (e) {
          log(formatErrorForLogging(e), "error");
        }
        break;
      case "site:blocks":
        try {
          let res = await invokeRoute(
            allRoutesLib.allRoutes.site.map.get["v1/blocks"],
            {},
            {
              siteName: activeHaxsite.name,
              user_token: "fakeToken",
              site_token: "fakeToken",
            },
          );
          logStructuredOutput(commandRun, res.data);
        } catch (e) {
          log(formatErrorForLogging(e), "error");
        }
        break;
      case "site:analytics":
        try {
          let res = await invokeRoute(
            allRoutesLib.allRoutes.site.map.get["v1/analytics"],
            {},
            {
              siteName: activeHaxsite.name,
              user_token: "fakeToken",
              site_token: "fakeToken",
            },
          );
          logStructuredOutput(commandRun, res.data);
        } catch (e) {
          log(formatErrorForLogging(e), "error");
        }
        break;
      // haxtheweb/issues#3052: saved templates are template entity records,
      // read and written through the same site routes the editor uses
      case "site:template-list":
        try {
          logStructuredOutput(
            commandRun,
            await listSiteTemplates(activeHaxsite, commandRun.options),
          );
        } catch (e) {
          log(formatErrorForLogging(e), "error");
          process.exitCode = 1;
        }
        break;
      case "site:template-save":
        try {
          const saved = await saveSiteTemplate(activeHaxsite, commandRun);
          logStructuredOutput(commandRun, saved);
          if (saved.status >= 400) process.exitCode = 1;
        } catch (e) {
          log(formatErrorForLogging(e), "error");
          process.exitCode = 1;
        }
        break;
      case "site:template-delete":
        try {
          if (!commandRun.options.templateId) {
            throw new Error(t("siteTemplateIdRequired"));
          }
          const removed = await siteTemplateRequest(
            activeHaxsite,
            "delete",
            commandRun.options.templateScope,
            commandRun.options.templateId,
          );
          logStructuredOutput(commandRun, removed);
          if (removed.status >= 400) process.exitCode = 1;
        } catch (e) {
          log(formatErrorForLogging(e), "error");
          process.exitCode = 1;
        }
        break;
      // haxtheweb/issues#3467: a theme's settings form and this site's values
      // for it, through the same site route the editor's Appearance uses
      case "site:theme-settings":
        try {
          const shown = await siteThemeSettingsRequest(
            activeHaxsite,
            "get",
            commandRun.options.theme,
          );
          logStructuredOutput(commandRun, shown);
          if (shown.status >= 400) process.exitCode = 1;
        } catch (e) {
          log(formatErrorForLogging(e), "error");
          process.exitCode = 1;
        }
        break;
      case "site:theme-settings-save":
        try {
          const saved = await siteThemeSettingsRequest(
            activeHaxsite,
            "post",
            commandRun.options.theme,
            { values: themeSettingsValues(commandRun.options.themeSettings) },
          );
          logStructuredOutput(commandRun, saved);
          if (saved.status >= 400) process.exitCode = 1;
        } catch (e) {
          log(formatErrorForLogging(e), "error");
          process.exitCode = 1;
        }
        break;
      // haxtheweb/issues#2743: opt in to credit when remixed, the setting
      // next to the license; the site keeps it on while it holds a lineage
      case "site:attribution":
        try {
          let raw = commandRun.options.attribution;
          if (
            (raw === undefined || raw === null || raw === "") &&
            !commandRun.options.y
          ) {
            raw = (await p.confirm({
              message: t("siteAttributionPrompt"),
            }))
              ? "on"
              : "off";
          }
          const set = await siteAttributionRequest(
            activeHaxsite,
            attributionValue(raw),
          );
          logStructuredOutput(commandRun, set);
          if (set.status >= 400) process.exitCode = 1;
        } catch (e) {
          log(formatErrorForLogging(e), "error");
          process.exitCode = 1;
        }
        break;
      // haxtheweb/issues#3229: read or change one of the site's settings
      case "site:config":
        try {
          await siteConfigCommand(activeHaxsite, commandRun);
        } catch (e) {
          log(formatErrorForLogging(e), "error");
          process.exitCode = 1;
        }
        break;
      case "site:revisions":
        try {
          if (!commandRun.options.itemId) {
            commandRun.options.itemId = await p.select({
              message: t("siteSelectItemRevisions"),
              required: true,
              options: [
                { value: null, label: `-- ${t("siteExitLower")} --` },
                ...(await siteItemsOptionsList(activeHaxsite)),
              ],
            });
          }
          if (commandRun.options.itemId) {
            const cliBridge = await getHaxcmsNodejsCli();
            if (commandRun.options.restore) {
              let revisionId = commandRun.options.revisionId;
              if (!revisionId && !commandRun.options.y) {
                revisionId = await p.text({
                  message: t("siteRevisionIdPrompt"),
                  placeholder: "abc1234",
                  validate: (value) => {
                    if (!value) return t("siteRevisionIdRequired");
                  },
                });
              }
              if (revisionId) {
                let del = true;
                if (!commandRun.options.y) {
                  del = await p.confirm({
                    message: t("siteConfirmRestoreRevision", {
                      revision: revisionId,
                      id: commandRun.options.itemId,
                    }),
                    initialValue: true,
                  });
                }
                if (del) {
                  let resp = await cliBridge.cliBridge(
                    `v1/items/${commandRun.options.itemId}/revisions/${revisionId}/restore`,
                    {
                      site: { name: activeHaxsite.name },
                    },
                    "post",
                  );
                  logStructuredOutput(commandRun, resp.res.data);
                }
              } else {
                log("Revision ID is required for restore", "error");
              }
            } else {
              let resp = await cliBridge.cliBridge(
                `v1/items/${commandRun.options.itemId}/revisions`,
                {
                  site: { name: activeHaxsite.name },
                },
                "get",
              );
              logStructuredOutput(commandRun, resp.res.data);
            }
          }
        } catch (e) {
          log(formatErrorForLogging(e), "error");
        }
        break;
      case "site:export":
        try {
          let exportFormat =
            commandRun.options.exportFormat || commandRun.options.format;
          const validExportFormats = [
            "pdf",
            "docx",
            "epub",
            "html",
            "zip",
            "markdown",
            "skeleton",
          ];
          if (!exportFormat || !validExportFormats.includes(exportFormat)) {
            if (!commandRun.options.y) {
              exportFormat = await p.select({
                message: t("siteExportFormatPrompt"),
                options: [
                  { value: "pdf", label: "PDF" },
                  { value: "docx", label: "DOCX" },
                  { value: "epub", label: "EPUB" },
                  { value: "html", label: "HTML" },
                  { value: "zip", label: "ZIP" },
                  { value: "markdown", label: "Markdown" }, // i18n-ignore: format name
                  { value: "skeleton", label: t("siteExportSkeletonLabel") },
                ],
              });
            } else {
              log(
                "Export format is required (pdf, docx, epub, html, zip, markdown, skeleton)",
                "error",
              );
              break;
            }
          }
          if (exportFormat) {
            const cliBridge = await getHaxcmsNodejsCli();
            let resp = await cliBridge.cliBridge(
              `v1/site/export/${exportFormat}`,
              {
                site: { name: activeHaxsite.name },
              },
              "get",
            );
            if (resp.res.statusCode >= 400) {
              console.error(
                t("siteExportFailed", {
                  reason: apiMessage(
                    resp.res.data,
                    typeof resp.res.data === "string"
                      ? resp.res.data
                      : JSON.stringify(resp.res.data),
                  ),
                }),
              );
              break;
            }
            // pdf/docx/epub return a binary buffer; html returns the full
            // HTML document as a string. Both are file downloads the CLI
            // writes directly to disk. zip/markdown/skeleton return a JSON
            // export descriptor (data.export.href points at the real
            // download) rather than the archive/markdown itself — printed
            // below so the caller can follow the href.
            const downloadFormats = ["pdf", "docx", "epub", "html"];
            if (downloadFormats.includes(exportFormat) && resp.res.data) {
              // --to-file, else outside the site (~/.haxtheweb/exports/<site>/)
              let targetFile = commandRun.options.toFile
                ? resolveLocalPath(commandRun.options.toFile)
                : defaultExportPath(activeHaxsite.name, exportFormat);
              targetFile = path.resolve(targetFile);
              fs.mkdirSync(path.dirname(targetFile), { recursive: true });
              fs.writeFileSync(targetFile, resp.res.data);
              if (!commandRun.options.quiet) {
                p.outro(
                  `${color.green("✓")} ${t("siteExportedTo", { path: targetFile })}`,
                );
              }
            } else {
              // zip/markdown/skeleton: the v1 backend returns a JSON export
              // descriptor (follow data.export.href for the actual file),
              // not the archive/markdown itself.
              if (!commandRun.options.quiet) {
                log(
                  `${exportFormat} export returned a JSON descriptor (follow data.export.href for the actual file):`,
                );
              }
              logStructuredOutput(commandRun, resp.res.data);
              if (commandRun.options.toFile) {
                fs.writeFileSync(
                  commandRun.options.toFile,
                  formatStructuredOutput(commandRun, resp.res.data),
                );
              }
            }
          }
        } catch (e) {
          log(formatErrorForLogging(e), "error");
        }
        break;
      case "site:files-upload":
        try {
          if (!commandRun.options.source) {
            commandRun.options.source = await p.text({
              message: t("siteUploadSourcePrompt"),
              placeholder: "./assets/image.png",
              validate: (value) => {
                if (!value) return t("siteSourcePathRequired");
                if (!fs.existsSync(value)) return t("siteSourcePathMissing");
              },
            });
          }
          if (
            commandRun.options.source &&
            fs.existsSync(commandRun.options.source)
          ) {
            const stats = fs.statSync(commandRun.options.source);
            const cliBridge = await getHaxcmsNodejsCli();
            if (stats.isDirectory()) {
              let files = fs.readdirSync(commandRun.options.source);
              let uploaded = 0;
              for (let file of files) {
                let filePath = path.join(commandRun.options.source, file);
                let fileStats = fs.statSync(filePath);
                if (fileStats.isFile()) {
                  // Security (private-temp-files): staged in a private folder
                  const staged = copyToPrivateTemp(filePath, file);
                  let fileObj = {
                    path: staged.file,
                    originalname: file,
                    name: file,
                    size: fileStats.size,
                  };
                  let resp;
                  try {
                    resp = await cliBridge.cliBridge(
                      "v1/files",
                      filesUploadBody(
                        activeHaxsite.name,
                        commandRun.options.targetPath,
                      ),
                      "post",
                      fileObj,
                    );
                  } finally {
                    staged.remove();
                  }
                  if (resp.res.data && resp.res.data.status === 200) {
                    uploaded++;
                  } else {
                    // say which file was refused and why (an invalid
                    // --target-path refuses every one)
                    process.exitCode = 1;
                    log(
                      t("siteUploadFileFailed", {
                        name: file,
                        message: uploadFailureMessage(resp.res.data),
                      }),
                      "error",
                    );
                  }
                }
              }
              if (!commandRun.options.quiet) {
                p.outro(
                  `${color.green("✓")} ${t("siteUploadedFiles", { count: uploaded })}`,
                );
              }
            } else {
              const uploadName = path.basename(commandRun.options.source);
              // Security (private-temp-files): staged in a private folder
              const staged = copyToPrivateTemp(
                commandRun.options.source,
                uploadName,
              );
              let fileObj = {
                path: staged.file,
                originalname: uploadName,
                name: uploadName,
                size: stats.size,
              };
              let resp;
              try {
                resp = await cliBridge.cliBridge(
                  "v1/files",
                  filesUploadBody(
                    activeHaxsite.name,
                    commandRun.options.targetPath,
                  ),
                  "post",
                  fileObj,
                );
              } finally {
                staged.remove();
              }
              if (!resp.res.data || resp.res.data.status !== 200) {
                process.exitCode = 1;
              }
              logStructuredOutput(commandRun, resp.res.data);
            }
          }
        } catch (e) {
          log(formatErrorForLogging(e), "error");
        }
        break;
      case "site:files-delete":
        try {
          let fileUuid = commandRun.options.fileUuid;
          if (!fileUuid) {
            if (!commandRun.options.y) {
              fileUuid = await p.text({
                message: t("siteFileUuidPrompt"),
                placeholder: "abc12345-...",
                validate: (value) => {
                  if (!value) return t("siteFileUuidRequired");
                },
              });
            } else {
              log("File UUID is required for files-delete", "error");
              break;
            }
          }
          if (fileUuid) {
            let del = true;
            if (!commandRun.options.y) {
              del = await p.confirm({
                message: t("siteConfirmDeleteFile", { id: fileUuid }),
                initialValue: true,
              });
            }
            if (del) {
              const cliBridge = await getHaxcmsNodejsCli();
              let resp = await cliBridge.cliBridge(
                `v1/files/${fileUuid}`,
                {
                  site: { name: activeHaxsite.name },
                },
                "delete",
              );
              logStructuredOutput(commandRun, resp.res.data);
            }
          }
        } catch (e) {
          log(formatErrorForLogging(e), "error");
        }
        break;
      case "site:search-replace":
        try {
          if (!commandRun.options.search) {
            commandRun.options.search = await p.text({
              message: t("siteSearchTextPrompt"),
              placeholder: t("siteSearchTextPlaceholder"),
              validate: (value) => {
                if (!value) return t("siteSearchTextRequired");
                if (value.length <= 1) return t("siteSearchTextTooShort");
              },
            });
          }
          if (
            !commandRun.options.replace &&
            commandRun.options.replace !== ""
          ) {
            commandRun.options.replace = await p.text({
              message: t("siteReplacementTextPrompt"),
              placeholder: t("siteReplacementTextPlaceholder"),
              initialValue: "",
            });
          }
          let replaceBody = {
            site: { name: activeHaxsite.name },
            operation: "replace",
            search: commandRun.options.search,
            replace: commandRun.options.replace,
            searchCaseSensitive: !!commandRun.options.searchCaseSensitive,
          };
          if (commandRun.options.replace === "") {
            if (commandRun.options.y || commandRun.options.destroyConfirm) {
              replaceBody.replaceDestroyConfirm = true;
            } else {
              let destroyConfirm = await p.confirm({
                message: t("siteConfirmRemoveMatched"),
                initialValue: false,
              });
              if (!destroyConfirm) {
                log("Operation cancelled");
                break;
              }
              replaceBody.replaceDestroyConfirm = true;
            }
          }
          if (commandRun.options.y || commandRun.options.confirm) {
            replaceBody.replaceConfirm = true;
          } else {
            let confirm = await p.confirm({
              message: t("siteConfirmReplaceAll", {
                search: commandRun.options.search,
                replace: commandRun.options.replace,
              }),
              initialValue: true,
            });
            if (!confirm) {
              log("Operation cancelled");
              break;
            }
            replaceBody.replaceConfirm = true;
          }
          const cliBridge = await getHaxcmsNodejsCli();
          let resp = await cliBridge.cliBridge(
            "v1/content",
            replaceBody,
            "patch",
          );
          logStructuredOutput(commandRun, resp.res.data);
        } catch (e) {
          log(formatErrorForLogging(e), "error");
        }
        break;
      case "site:html":
      case "site:md":
      case "site:schema": {
        let siteContent = "";
        activeHaxsite = await systemStructureContext();
        let items = [];
        if (
          commandRun.options.itemId !== null &&
          commandRun.options.itemId !== undefined
        ) {
          items = activeHaxsite.manifest.findBranch(commandRun.options.itemId);
        } else {
          items = activeHaxsite.manifest.orderTree(
            activeHaxsite.manifest.items,
          );
        }
        if (operation.action === "site:schema") {
          let els = [];
          for (let i in items) {
            let page = activeHaxsite.loadNode(items[i].id);
            let html = await activeHaxsite.getPageContent(page);
            let dom = parse(`<div id="fullpage">${html}</div>`);
            els.push({
              tag: "h1",
              properties: {
                "data-jos-item-id": items[i].id,
              },
              content: `${items[i].title}`,
            });
            for (let j in dom.querySelector("#fullpage").childNodes) {
              let node = dom.querySelector("#fullpage").childNodes[j];
              if (node && node.getAttribute) {
                els.push(await nodeToHaxElement(node, null));
              }
            }
          }
          // simple redirecting to file
          if (commandRun.options.toFile) {
            if (commandRun.options.format === "yaml") {
              fs.writeFileSync(commandRun.options.toFile, dump(els));
            } else {
              fs.writeFileSync(
                commandRun.options.toFile,
                JSON.stringify(els, null, 2),
              );
            }
          } else {
            logStructuredOutput(commandRun, els);
          }
        } else {
          for (let i in items) {
            let page = activeHaxsite.loadNode(items[i].id);
            siteContent += `<h1>${items[i].title}</h1>\n\r`;
            siteContent += `<div data-jos-item-id="${items[i].id}">\n\r${await activeHaxsite.getPageContent(page)}\n\r</div>\n\r`;
          }
          if (operation.action === "site:md") {
            // Security (in-process-converters): on-prem haxcms-nodejs handler in-process
            // (replaces @haxtheweb/open-apis broker); result at .data.data.contents.
            let resp = await invokeRoute(
              allRoutesLib.allRoutes.system.map.post["actions/html-to-md"],
              { html: siteContent },
            );
            let mdContent =
              resp && resp.data && resp.data.data
                ? resp.data.data.contents
                : "";
            if (commandRun.options.toFile) {
              fs.writeFileSync(commandRun.options.toFile, mdContent);
              if (!commandRun.options.quiet) {
                log(`${commandRun.options.toFile} written`);
              }
            } else {
              log(mdContent);
            }
          } else {
            if (commandRun.options.toFile) {
              fs.writeFileSync(commandRun.options.toFile, siteContent);
              if (!commandRun.options.quiet) {
                log(`${commandRun.options.toFile} written`);
              }
            } else {
              log(siteContent);
            }
          }
        }
        break;
      }
      // haxtheweb/issues#3228: drush-inspired site commands
      case "site:doctor":
      case "site:validate": {
        const report = validateSite(
          activeHaxsite.siteDirectory,
          activeHaxsite.manifest,
          loadElementRegistry(activeHaxsite.siteDirectory),
        );
        if (commandRun.options.format || commandRun.options.quiet) {
          logStructuredOutput(commandRun, report);
        } else {
          report.errors.forEach((e) => log(e.message, "error"));
          report.warnings.forEach((w) => log(w.message, "warn"));
          p.outro(
            t("siteValidateSummary", {
              errors: report.summary.errors,
              warnings: report.summary.warnings,
              pages: report.summary.pagesChecked,
            }),
          );
        }
        if (commandRun.options.toFile) {
          fs.writeFileSync(
            commandRun.options.toFile,
            formatStructuredOutput(commandRun, report),
          );
        }
        if (report.errors.length > 0) {
          process.exitCode = 1;
        }
        break;
      }
      // haxtheweb/issues#3574: what Reports shows in the editor
      case "site:report":
        try {
          await siteReportCommand(commandRun, activeHaxsite);
        } catch (e) {
          log(formatErrorForLogging(e), "error");
          process.exitCode = 1;
        }
        break;
      case "site:rebuild": {
        try {
          const targets = parseRebuildTargets(commandRun.options.only);
          const rebuilt = await rebuildSiteTargets(activeHaxsite, targets);
          await cliSiteCommit(
            activeHaxsite,
            // commit messages stay English, like logs
            `Rebuilt ${rebuilt.join(" ")}`,
            "upgradeManagedFiles",
          );
          if (commandRun.options.format) {
            logStructuredOutput(commandRun, { rebuilt: rebuilt });
          } else if (!commandRun.options.quiet) {
            p.outro(
              `${color.green("✓")} ${t("siteRebuildDone", { targets: rebuilt.join(", ") })}`,
            );
          }
        } catch (e) {
          log(formatErrorForLogging(e), "error");
          process.exitCode = 1;
        }
        break;
      }
      case "site:build-static": {
        try {
          remindShareAlikeOnPublish(activeHaxsite.directory, commandRun);
          const outDirectory = commandRun.options.outDir
            ? resolveLocalPath(commandRun.options.outDir)
            : path.join(
                path.dirname(path.resolve(activeHaxsite.directory)),
                `${path.basename(path.resolve(activeHaxsite.directory))}-static`,
              );
          const built = await buildStaticSite(
            activeHaxsite.directory,
            outDirectory,
            staticPublishDomain(
              activeHaxsite.directory,
              commandRun.options.domain,
            ),
            commandRun.options.cdn,
            staticBuildOptions(commandRun),
          );
          if (commandRun.options.format) {
            logStructuredOutput(commandRun, built);
          } else if (!commandRun.options.quiet) {
            p.outro(
              `${color.green("✓")} ${t("siteBuildStaticDone", { out: built.out, pages: built.pages })}`,
            );
            logLocalAssets(built);
            if (!built.renderer) {
              log(t("siteBuildStaticNoRenderer"), "warn");
            } else if (built.shells && built.shells.drawn > 0) {
              if (built.shells.installed && built.shells.installed.length) {
                log(
                  t("siteBuildStaticShellsInstalled", {
                    count: built.shells.installed.length,
                  }),
                );
              }
              log(
                t("siteBuildStaticShells", {
                  drawn: built.shells.drawn,
                  failed: built.shells.failed,
                }),
              );
            } else if (
              built.shells &&
              (built.shells.skipped === "missing-elements" ||
                built.shells.skipped === "missing-theme")
            ) {
              log(
                t("siteBuildStaticShellsMissing", {
                  reason: built.shells.message || built.shells.skipped,
                }),
                "warn",
              );
            }
          }
          // --cdn ./ with no build/ in the output: the published site has no
          // front end to load (said with --format json too, on stderr)
          if (built.cdn === "./" && !staticBuildShipsOwnBuild(built.out)) {
            process.exitCode = 1;
            log(t("siteBuildStaticNoBuild", { out: built.out }), "warn");
          }
        } catch (e) {
          log(formatErrorForLogging(e), "error");
          process.exitCode = 1;
        }
        break;
      }
      // haxtheweb/issues#3548: the checks the workbench's Change address has.
      // --y alone is never a yes: it needs the new name spelled out too
      case "site:rename": {
        try {
          const siteAddress = await loadSiteAddress();
          const context = renameContext(HAXCMS, activeHaxsite);
          if (context.served && !siteAddress.isRenameEnabled(context.haxcms)) {
            throw new siteAddress.SiteAddressError("disabled");
          }
          const interactive =
            commandRun.options.i !== false && !commandRun.options.y;
          let newName = commandRun.options.newName;
          if (!newName && interactive) {
            newName = await p.text({
              message: t("siteRenameNamePrompt"),
              validate: (value) =>
                siteAddress.checkRename(
                  context.haxcms,
                  activeHaxsite,
                  value || "-",
                ).message || undefined,
            });
          }
          if (!newName || p.isCancel(newName)) {
            log(t("siteRenameNameRequired"), "error");
            process.exitCode = 1;
            break;
          }
          const check = siteAddress.checkRename(
            context.haxcms,
            activeHaxsite,
            newName,
          );
          if (!check.valid) {
            throw new siteAddress.SiteAddressError(check.problem);
          }
          if (!commandRun.options.y) {
            if (!interactive) {
              log(t("siteRenameNeedsConfirm"), "error");
              process.exitCode = 1;
              break;
            }
            p.note(
              [
                `${context.basePath}${context.name}/ → ${context.basePath}${check.newName}/`,
                "",
                t("siteRenameBreaks"),
                ...noticeLines(check.notices),
              ].join("\n"),
              t("siteRenameTitle"),
            );
            const typed = await p.text({
              message: t("siteRenameTypeName", { name: context.name }),
            });
            if (p.isCancel(typed) || String(typed).trim() !== context.name) {
              log(t("siteRenameNotConfirmed"), "error");
              process.exitCode = 1;
              break;
            }
          }
          const renamed = await renameSiteFolder(
            siteAddress,
            context,
            activeHaxsite,
            newName,
            commandRun.options,
          );
          activeHaxsite = await systemStructureContext();
          if (commandRun.options.format) {
            logStructuredOutput(commandRun, renamed);
          } else if (!commandRun.options.quiet) {
            noticeLines(renamed.notices).forEach((line) => p.log.warn(line));
            p.outro(
              `${color.green("✓")} ${t("siteRenameDone", {
                from: renamed.previousName,
                to: renamed.name,
                path: renamed.siteDirectory,
              })}`,
            );
          }
        } catch (e) {
          log(formatErrorForLogging(e), "error");
          process.exitCode = 1;
        }
        break;
      }
      case "site:archive": {
        try {
          const target = commandRun.options.toFile
            ? resolveLocalPath(commandRun.options.toFile)
            : defaultArchivePath(activeHaxsite.name);
          const file = await createSiteArchive(
            activeHaxsite.siteDirectory,
            target,
          );
          if (commandRun.options.format) {
            logStructuredOutput(commandRun, { archive: file });
          } else if (!commandRun.options.quiet) {
            p.outro(
              `${color.green("✓")} ${t("siteArchiveDone", { path: file })}`,
            );
          }
        } catch (e) {
          log(formatErrorForLogging(e), "error");
          process.exitCode = 1;
        }
        break;
      }
      case "site:restore": {
        try {
          let source = commandRun.options.source;
          if (
            !source &&
            commandRun.options.i !== false &&
            !commandRun.options.y
          ) {
            source = await p.text({
              message: t("siteRestoreSourcePrompt"),
              validate: (value) => {
                if (!value) return t("siteRestoreSourceRequired");
              },
            });
          }
          if (!source || p.isCancel(source)) {
            log(t("siteRestoreSourceRequired"), "error");
            process.exitCode = 1;
            break;
          }
          source = resolveLocalPath(source);
          if (!fs.existsSync(source) || !fs.statSync(source).isFile()) {
            log(t("siteRestoreSourceMissing", { path: source }), "error");
            process.exitCode = 1;
            break;
          }
          let confirmed = !!(
            commandRun.options.y || commandRun.options.confirm
          );
          if (!confirmed && commandRun.options.i !== false) {
            const answer = await p.confirm({
              message: t("siteRestoreConfirm", {
                site: activeHaxsite.name,
                path: source,
              }),
              initialValue: false,
            });
            confirmed = answer === true;
          }
          if (!confirmed) {
            log(t("siteRestoreNeedsConfirm"), "error");
            process.exitCode = 1;
            break;
          }
          // refuse a bad archive before anything is touched
          await assertArchiveRestorable(source);
          // always keep the current state before replacing it
          const safety = await createSiteArchive(
            activeHaxsite.siteDirectory,
            defaultArchivePath(`${activeHaxsite.name}-pre-restore`),
          );
          const restored = await restoreSiteArchive(
            source,
            activeHaxsite.siteDirectory,
          );
          if (commandRun.options.format) {
            logStructuredOutput(commandRun, {
              restored: source,
              safetyArchive: safety,
              skippedLinks: restored.skippedLinks,
            });
          } else if (!commandRun.options.quiet) {
            p.outro(
              `${color.green("✓")} ${t("siteRestoreDone", { path: source, safety: safety })}`,
            );
          }
        } catch (e) {
          log(formatErrorForLogging(e), "error");
          process.exitCode = 1;
        }
        break;
      }
      case "site:logs": {
        const entries = readCliLogs({
          search: commandRun.options.search,
          limit: commandRun.options.searchLimit,
        });
        if (commandRun.options.format) {
          logStructuredOutput(commandRun, entries);
        } else if (entries.length === 0) {
          p.outro(t("siteLogsEmpty"));
        } else {
          writeData(
            entries
              .map((e) => `${e.timestamp || "-"} ${e.level} ${e.message}`)
              .join("\n"),
          );
        }
        if (commandRun.options.toFile) {
          fs.writeFileSync(
            commandRun.options.toFile,
            formatStructuredOutput(commandRun, entries),
          );
        }
        break;
      }
      case "site:list":
        siteListOutput(commandRun, process.cwd());
        break;
      case "node:generate": {
        const count = generateCount(commandRun.options.count);
        const prefix = titleWasProvided
          ? commandRun.options.title
          : t("siteGenerateDefaultTitle");
        let parent = null;
        try {
          parent = resolveParentOption(
            activeHaxsite,
            commandRun.options.parent,
          );
        } catch (e) {
          log(formatErrorForLogging(e), "error");
          process.exitCode = 1;
          break;
        }
        let order = nextSiblingOrder(activeHaxsite.manifest.items, parent);
        const created = [];
        try {
          const cliBridge = await getHaxcmsNodejsCli();
          for (let i = 1; i <= count; i++) {
            const body = {
              site: activeHaxsite,
              node: {
                title: `${prefix} ${i}`,
                contents: placeholderPageHtml(i),
              },
              order: order++,
            };
            if (parent) {
              body.parent = parent;
            }
            const resp = await cliBridge.cliBridge("v1/items", body, "post");
            const data = resp && resp.res ? resp.res.data : null;
            if (!data || (data.status && data.status >= 400)) {
              throw new Error(
                t("siteNodeAddFailed", {
                  reason: apiMessage(data, t("siteNoApiResponse")),
                }),
              );
            }
            created.push(
              data.data && data.data.id ? data.data.id : body.node.title,
            );
          }
        } catch (e) {
          log(formatErrorForLogging(e), "error");
          process.exitCode = 1;
        }
        if (commandRun.options.format) {
          logStructuredOutput(commandRun, { created: created });
        } else if (!commandRun.options.quiet) {
          p.outro(t("siteGenerateDone", { count: created.length }));
        }
        break;
      }
      case "issue:general":
        // open the issues
        p.intro(
          `${color.bgBlue(color.white(` ${t("siteIssueSubmitGeneral")} `))}`,
        );
        p.intro(
          `${color.bgBlue(color.white(` ${t("siteOpeningInBrowser")} `))}`,
        );
        await open("https://github.com/haxtheweb/issues/issues/new");
        p.outro(
          `${color.bgBlue(color.white(` https://github.com/haxtheweb/issues/issues/new `))}`,
        );
        break;
      case "issue:theme": {
        // open the issues
        p.intro(
          `${color.bgBlue(color.white(` ${t("siteIssueSubmitTheme")} `))}`,
        );
        p.intro(
          `${color.bgBlue(color.white(` ${t("siteOpeningInBrowser")} `))}`,
        );
        let allContents = "";
        fs.readdir(`${activeHaxsite.directory}/custom/src`, (err, files) => {
          if (err) {
            console.error(t("siteErrorReadingDirectory"), err);
            return;
          }
          files.forEach((file, index) => {
            const filePath = path.join(
              `${activeHaxsite.directory}/custom/src`,
              file,
            );

            if (fs.lstatSync(filePath).isFile()) {
              const content = fs.readFileSync(filePath, "utf-8");
              // append file name as a JS comment
              allContents += `\n// FILENAME: ${file}\n` + content + "\n"; // Add newline between files if desired
            }

            if (index === files.length - 1) {
              console.log(`${t("siteCombinedContents")}\n`, allContents);
            }
          });
        });
        console.log(allContents);
        await open(
          `https://github.com/haxtheweb/issues/issues/new?template=new-design.md`,
        );
        p.outro(
          `${color.bgBlue(color.white(` ${t("siteIssueCopyConsole")} `))}`,
        );
        p.outro(
          `${color.bgBlue(color.white(` https://github.com/haxtheweb/issues/issues/new?template=new-design.md `))}`,
        );
        break;
      }
      case "quit":
        // quit
        process.exit(0);
        break;
      default:
        // an unknown action used to exit 0 with no output, which hid typos
        // like `hax site node:ad` from people and agents alike
        log(unknownSiteActionMessage(operation.action), "error");
        process.exitCode = 1;
        if (commandRun.options.y || !commandRun.options.i || !actionAssigned) {
          process.exit(1);
        }
        break;
    }
    // y or noi need to act like it ran and finish instead of looping options
    if (commandRun.options.y || !commandRun.options.i || !actionAssigned) {
      // keep a failure exit code set by the action (e.g. node:add / node:edit)
      process.exit(process.exitCode || 0);
    }
    operation.action = null;
  }
  if (!commandRun.options.quiet) {
    communityStatement();
  }
}

// haxtheweb/issues#3228: element registry for site:validate. A site's own
// wc-registry.json wins; otherwise the registry this CLI ships with.
export function loadElementRegistry(siteDirectory) {
  const candidates = [
    siteDirectory ? path.join(siteDirectory, "wc-registry.json") : null,
    path.join(__dirname, "../wc-registry.json"),
  ].filter(Boolean);
  for (const file of candidates) {
    try {
      return JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      // missing or unreadable: try the next registry
    }
  }
  return {};
}

// regenerate derived files through the same HAXcms site methods a save uses
export async function rebuildSiteTargets(site, targets) {
  const done = [];
  for (const target of targets) {
    if (["rss", "sitemap", "search", "llms"].includes(target)) {
      await site.updateAlternateFormats(target);
    } else if (target === "managed") {
      await site.rebuildManagedFiles();
    } else if (target === "skills") {
      if (typeof site.rebuildAgentSkills === "function") {
        await site.rebuildAgentSkills();
      }
    } else if (target === "images") {
      // pages written by an import, a Kit or by hand get the framing cuts
      // and simple-img variants saveNode makes (haxtheweb/issues#3439);
      // a haxcms-nodejs without it has nothing to do here
      if (typeof site.rebuildPageImages === "function") {
        await site.rebuildPageImages();
      }
    }
    done.push(target);
  }
  return done;
}

// commit a CLI-made change with the same [actor:op:txn] prefix as route calls
export async function cliSiteCommit(site, message, op) {
  if (!site || typeof site.gitCommit !== "function") {
    return;
  }
  const run = async () => {
    try {
      await site.gitCommit(message, op);
    } catch {
      // nothing changed, or no git: a rebuild never fails on its commit
    }
  };
  if (commitContextLib) {
    const context = commitContextLib.createRequestCommitContext(
      { headers: { "x-hax-actor": cliActor() } },
      op,
    );
    await commitContextLib.runWithCommitContext(context, run);
  } else {
    await run();
  }
}

// site:list works inside a site, in a folder of sites, or a HAXcms root
export function siteListOutput(commandRun, directory) {
  const sites = listSites(directory);
  if (commandRun.options.format) {
    logStructuredOutput(commandRun, sites);
  } else if (sites.length === 0) {
    log(t("siteListEmpty", { path: directory }));
  } else {
    writeData(
      sites
        .map(
          (s) =>
            `${s.name}\t${s.title || "-"}\t${s.theme || "-"}\t${s.pages}\t${s.updated || "-"}`,
        )
        .join("\n"),
    );
  }
  if (commandRun.options.toFile) {
    fs.writeFileSync(
      commandRun.options.toFile,
      formatStructuredOutput(commandRun, sites),
    );
  }
  return sites;
}

// haxtheweb/issues#3127: order for a new node so it lands after its siblings
// the id of the page a --parent option names, by id or slug. No option, an
// empty one, or the word null is the top level (null). A parent the site
// does not have is an error, the same as node:edit --parent.
export function resolveParentOption(activeHaxsite, value) {
  if (value === undefined || value === null) {
    return null;
  }
  const wanted = String(value).trim();
  if (wanted === "" || wanted === "null") {
    return null;
  }
  const parentNode = findNodeByIdOrSlug(activeHaxsite, wanted);
  if (!parentNode) {
    throw new Error(t("siteParentNotFound", { parent: wanted }));
  }
  return parentNode.id;
}

export function nextSiblingOrder(items, parent = null) {
  let max = -1;
  (items || []).forEach((item) => {
    const itemParent = item.parent ? item.parent : null;
    if (itemParent === (parent ? parent : null)) {
      const order = parseInt(item.order);
      if (!Number.isNaN(order) && order > max) {
        max = order;
      }
    }
  });
  return max + 1;
}

// resolve a node by id, falling back to slug
/**
 * Items in an order where each item comes after its parent, when the parent
 * is one of the items. Otherwise the order they came in is kept, and an item
 * whose parent never appears (or a parent loop) keeps its place at the end.
 */
export function parentsFirst(items) {
  if (!Array.isArray(items)) {
    return items;
  }
  const ids = new Set(
    items
      .filter((item) => item && item.id !== undefined && item.id !== null)
      .map((item) => String(item.id)),
  );
  const placed = new Set();
  const out = [];
  let pending = items.slice();
  while (pending.length > 0) {
    const next = [];
    for (const item of pending) {
      const parent =
        item && item.parent !== undefined && item.parent !== null
          ? String(item.parent)
          : null;
      if (parent === null || !ids.has(parent) || placed.has(parent)) {
        out.push(item);
        if (item && item.id !== undefined && item.id !== null) {
          placed.add(String(item.id));
        }
      } else {
        next.push(item);
      }
    }
    if (next.length === pending.length) {
      // a parent loop: nothing more can be placed, keep the rest as given
      return out.concat(next);
    }
    pending = next;
  }
  return out;
}

export function findNodeByIdOrSlug(activeHaxsite, idOrSlug) {
  if (!activeHaxsite || !idOrSlug) {
    return null;
  }
  let page = activeHaxsite.loadNode(idOrSlug);
  if (!page && activeHaxsite.manifest && activeHaxsite.manifest.items) {
    const match = activeHaxsite.manifest.items.find(
      (item) => item.slug === idOrSlug,
    );
    if (match) {
      page = activeHaxsite.loadNode(match.id);
    }
  }
  return page ? page : null;
}

const NODE_CONTENT_FORMATS = ["html", "md", "json", "yaml"];

function contentFormatFromPath(location) {
  const ext = path.extname(location).toLowerCase();
  if (ext === ".md" || ext === ".markdown") {
    return "md";
  }
  if (ext === ".json") {
    return "json";
  }
  if (ext === ".yaml" || ext === ".yml") {
    return "yaml";
  }
  return "html";
}

// Saved templates (haxtheweb/issues#3052). The CLI works on one site, so
// --template-scope defaults to site (this site's _config); user is the
// HAXcms-level My templates the editor offers first.
const TEMPLATE_SCOPES = ["site", "user"];

function templateScopeOf(scope) {
  const value = scope || "site";
  if (!TEMPLATE_SCOPES.includes(value)) {
    throw new Error(
      t("siteTemplateUnknownScope", {
        scope: value,
        scopes: TEMPLATE_SCOPES.join(", "),
      }),
    );
  }
  return value;
}

// one call to /x/api/v1/entities/template[/{key}], in-process
export async function siteTemplateRequest(
  activeHaxsite,
  method,
  scope,
  key = null,
  body = {},
) {
  const map = allRoutesLib.allRoutes.site.map[method];
  const route = key ? "v1/entities/:type/:key" : "v1/entities/:type";
  const params = key ? { type: "template", key } : { type: "template" };
  const res = await invokeRoute(
    map[route],
    body,
    {
      siteName: activeHaxsite.name,
      scope: templateScopeOf(scope),
      user_token: "fakeToken",
      site_token: "fakeToken",
    },
    params,
  );
  return res.data;
}

// both scopes unless --template-scope names one; records carry their scope
export async function listSiteTemplates(activeHaxsite, options = {}) {
  const scopes = options.templateScope
    ? [templateScopeOf(options.templateScope)]
    : TEMPLATE_SCOPES;
  const items = [];
  for (const scope of scopes) {
    const res = await siteTemplateRequest(activeHaxsite, "get", scope);
    if (res && res.status === 200 && res.data && res.data.items) {
      res.data.items.forEach((item) =>
        items.push(Object.assign({ scope }, item)),
      );
    } else if (
      options.templateScope ||
      !res ||
      !res.data ||
      res.data.reason !== "scope-not-allowed"
    ) {
      // a host without a per-user scope refuses user; anything else is real
      throw new Error((res && res.data && res.data.message) || scope);
    }
  }
  return { items, total: items.length };
}

// Theme settings (haxtheweb/issues#3467): --theme picks the theme, the
// site's active theme when left out; --theme-settings is a JSON object of
// values (null or "" puts a setting back to its default). The route checks
// them against the theme's own settings form.
export function themeSettingsElement(activeHaxsite, theme) {
  if (typeof theme === "string" && theme.trim() !== "") {
    return theme.trim();
  }
  const active =
    activeHaxsite &&
    activeHaxsite.manifest &&
    activeHaxsite.manifest.metadata &&
    activeHaxsite.manifest.metadata.theme
      ? activeHaxsite.manifest.metadata.theme.element
      : "";
  if (typeof active !== "string" || active === "") {
    throw new Error(t("siteThemeSettingsNoTheme"));
  }
  return active;
}

export function themeSettingsValues(raw) {
  if (typeof raw !== "string" || raw.trim() === "") {
    throw new Error(t("siteThemeSettingsValuesRequired"));
  }
  let values;
  try {
    values = JSON.parse(raw);
  } catch {
    throw new Error(t("siteThemeSettingsValuesNotJson"));
  }
  if (!values || typeof values !== "object" || Array.isArray(values)) {
    throw new Error(t("siteThemeSettingsValuesNotJson"));
  }
  return values;
}

// one call to /x/api/v1/themes/{themeName}/settings, in-process
export async function siteThemeSettingsRequest(
  activeHaxsite,
  method,
  theme,
  body = {},
) {
  const map = allRoutesLib.allRoutes.site.map[method];
  const handler = map ? map["v1/themes/:themeName/settings"] : null;
  if (!handler) {
    throw new Error(t("siteThemeSettingsUnsupported"));
  }
  const res = await invokeRoute(
    handler,
    body,
    {
      siteName: activeHaxsite.name,
      user_token: "fakeToken",
      site_token: "fakeToken",
    },
    { themeName: themeSettingsElement(activeHaxsite, theme) },
  );
  return res.data;
}

// --attribution: on/off (true/false, yes/no, 1/0)
export function attributionValue(raw) {
  const value = raw === undefined || raw === null ? "" : String(raw).trim();
  if (/^(on|true|yes|1)$/i.test(value)) {
    return true;
  }
  if (/^(off|false|no|0)$/i.test(value)) {
    return false;
  }
  throw new Error(t("siteAttributionInvalid"));
}

// a remix of ShareAlike work (its lineage in the site's public _config,
// haxtheweb/issues#2743): publishing it is when the license and credit have to
// go along, so the publishing commands remind, the same way the License field
// in the editor does. Matches haxcms-nodejs lib/lineage.js shareAlike().
const SHARE_ALIKE_LICENSE = /(^|-)SA(-|$)/i;
export function siteIsShareAlikeRemix(siteDirectory) {
  let lineage = null;
  try {
    lineage = JSON.parse(
      fs.readFileSync(
        path.join(path.resolve(siteDirectory), "_config", "lineage.json"),
        "utf8",
      ),
    );
  } catch {
    return false;
  }
  const entries =
    lineage && Array.isArray(lineage.entries) ? lineage.entries : [];
  return entries.some(
    (entry) =>
      !!entry &&
      typeof entry === "object" &&
      !!entry.license &&
      typeof entry.license === "object" &&
      SHARE_ALIKE_LICENSE.test(String(entry.license.id || "")),
  );
}

// the reminder goes to stderr so --format json output stays clean; it never
// stops the publish (a reminder, not a lock)
export function remindShareAlikeOnPublish(siteDirectory, commandRun = {}) {
  const options = (commandRun && commandRun.options) || {};
  if (options.quiet || !siteIsShareAlikeRemix(siteDirectory)) {
    return false;
  }
  process.stderr.write(`${t("siteShareAlikePublishReminder")}\n`);
  return true;
}

// site:attribution: setAttribution through PATCH /x/api/v1/site/details,
// the route the site's license settings use (haxtheweb/issues#2743)
export async function siteAttributionRequest(activeHaxsite, attribution) {
  const map = allRoutesLib.allRoutes.site.map.patch;
  const handler = map ? map["v1/site/details"] : null;
  if (!handler) {
    throw new Error(t("siteAttributionUnsupported"));
  }
  const res = await invokeRoute(
    handler,
    { operation: "setAttribution", attribution: attribution },
    {
      siteName: activeHaxsite.name,
      user_token: "fakeToken",
      site_token: "fakeToken",
    },
  );
  return res.data;
}

/**
 * site:config get [key] | set <key> <value>. Reading is site.json as loaded;
 * writing is PATCH /x/api/v1/site/settings, in-process.
 */
export async function siteConfigCommand(activeHaxsite, commandRun) {
  const asked = parseSiteConfigArgs(commandRun.arguments.params);
  if (asked.verb === "get") {
    const value = readSiteConfig(activeHaxsite.manifest, asked.key);
    if (commandRun.options.format) {
      logStructuredOutput(commandRun, value);
    } else if (value !== null && typeof value === "object") {
      writeData(JSON.stringify(value, null, 2));
    } else {
      writeData(value === null ? "" : String(value));
    }
    return;
  }
  const map = allRoutesLib.allRoutes.site.map.patch;
  const handler = map ? map["v1/site/settings"] : null;
  if (!handler) {
    throw new Error(t("siteConfigUnsupported"));
  }
  const res = await invokeRoute(
    handler,
    { settings: { [asked.key]: asked.value } },
    {
      siteName: activeHaxsite.name,
      user_token: "fakeToken",
      site_token: "fakeToken",
    },
  );
  const saved = res.data;
  if (!saved || saved.status !== 200) {
    throw new Error(apiMessage(saved, t("siteNoApiResponse")));
  }
  const value = saved.data.settings[asked.key];
  if (commandRun.options.format) {
    logStructuredOutput(commandRun, { key: asked.key, value: value });
  } else if (!commandRun.options.quiet) {
    p.outro(
      `${color.green("✓")} ${
        value === null
          ? t("siteConfigRemoved", { key: asked.key })
          : t("siteConfigSaved", {
              key: asked.key,
              value: typeof value === "object" ? JSON.stringify(value) : value,
            })
      }`,
    );
  }
}

// the build of a site sent to a folder or server with rsync
async function deployRsync(activeHaxsite, destination, commandRun) {
  const site = path.resolve(activeHaxsite.directory);
  const options = commandRun.options;
  remindShareAlikeOnPublish(site, commandRun);
  const scratch = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "hax-site-deploy-")),
  );
  try {
    const built = await buildStaticSite(
      site,
      path.join(scratch, path.basename(site)),
      staticPublishDomain(site, options.domain),
      options.cdn,
      staticBuildOptions(commandRun),
    );
    if (built.cdn === "./" && !staticBuildShipsOwnBuild(built.out)) {
      throw new Error(t("siteBuildStaticNoBuild", { out: built.out }));
    }
    await runCommand(
      "rsync",
      deployRsyncArgs(built.out, destination, options.delete === true),
    );
    return { published: true, pages: built.pages };
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

/** site:deploy: validate, archive, rebuild, then publish to one target. */
export async function siteDeployCommand(activeHaxsite, commandRun) {
  const options = commandRun.options;
  let target = deployTarget(options);
  if (!target && options.dryRun) {
    throw new Error(t("siteDeployTargetRequired"));
  }
  if (!target) {
    const provider = await publishProvider(commandRun);
    if (!provider) {
      return;
    }
    target = { type: "provider", provider: provider };
  }
  // known now, so found out before the site is archived and rebuilt
  if (target.type === "rsync" && !options.dryRun) {
    const problem = sysRsync
      ? rsyncArgError(target.destination, "destination")
      : t("siteRsyncRequired");
    if (problem) {
      throw new Error(problem);
    }
  }
  const where =
    target.type === "rsync"
      ? target.destination
      : PUBLISH_PROVIDER_NAMES[target.provider];
  const labels = {
    validate: t("siteDeployStepValidate"),
    archive: t("siteDeployStepArchive"),
    rebuild: t("siteDeployStepRebuild"),
    publish: t("siteDeployStepPublish", { target: where }),
  };
  if (options.dryRun) {
    if (options.format) {
      logStructuredOutput(commandRun, {
        dryRun: true,
        target: target,
        steps: DEPLOY_STEPS,
      });
    } else {
      writeData(
        DEPLOY_STEPS.map((step, i) => `${i + 1}. ${labels[step]}`).join("\n"),
      );
    }
    return;
  }
  const result = await runDeploy(
    target,
    {
      validate: () => {
        const report = validateSite(
          activeHaxsite.siteDirectory,
          activeHaxsite.manifest,
          loadElementRegistry(activeHaxsite.siteDirectory),
        );
        report.errors.forEach((e) => log(e.message, "error"));
        return {
          errors: report.errors.length,
          warnings: report.warnings.length,
        };
      },
      archive: async () => ({
        archive: await createSiteArchive(
          activeHaxsite.siteDirectory,
          defaultArchivePath(activeHaxsite.name),
        ),
      }),
      rebuild: async () => {
        const rebuilt = await rebuildSiteTargets(
          activeHaxsite,
          parseRebuildTargets(),
        );
        await cliSiteCommit(
          activeHaxsite,
          // commit messages stay English, like logs
          `Rebuilt ${rebuilt.join(" ")}`,
          "upgradeManagedFiles",
        );
        return { rebuilt: rebuilt };
      },
      publish: () =>
        target.type === "rsync"
          ? deployRsync(activeHaxsite, target.destination, commandRun)
          : publishSite(target.provider, activeHaxsite, commandRun),
    },
    (step) => {
      if (!options.format && !options.quiet) {
        log(labels[step]);
      }
    },
  );
  const steps = result.steps.map((step) =>
    step.error ? { ...step, error: formatErrorForLogging(step.error) } : step,
  );
  const last = steps[steps.length - 1];
  if (options.format) {
    logStructuredOutput(commandRun, { ...result, steps: steps });
  }
  if (result.ok) {
    if (!options.format && !options.quiet) {
      p.outro(`${color.green("✓")} ${t("siteDeployDone", { target: where })}`);
    }
    return;
  }
  process.exitCode = 1;
  if (last.status === "cancelled") {
    log(t("siteDeployCancelled"), "warn");
    return;
  }
  log(last.error || t("siteDeployHasErrors", { errors: last.errors }), "error");
  const backup = steps.find((step) => step.archive);
  if (backup) {
    log(t("siteDeployBackup", { path: backup.archive }));
  }
}

// a page's content as a template: every block but Page details
export function pageTemplateContent(html) {
  const dom = parse(`<div id="fullpage">${html || ""}</div>`);
  const root = dom.querySelector("#fullpage");
  root.querySelectorAll("page-break").forEach((node) => node.remove());
  return root.innerHTML.trim();
}

// --item-id saves that page (templateType page); --content saves the given
// HTML, Markdown or file (templateType area); --template-type overrides
export async function saveSiteTemplate(activeHaxsite, commandRun) {
  const options = commandRun.options || {};
  const title = typeof options.title === "string" ? options.title.trim() : "";
  if (title === "") {
    throw new Error(t("siteTemplateTitleRequired"));
  }
  let content = "";
  let templateType = "area";
  if (options.itemId) {
    const page = activeHaxsite.loadNode(options.itemId);
    if (!page) {
      throw new Error(t("siteTemplateItemNotFound", { id: options.itemId }));
    }
    content = pageTemplateContent(await activeHaxsite.getPageContent(page));
    templateType = "page";
  } else {
    // --format is the output format here; only --content-format describes
    // the content
    const resolved = await resolveNodeContent({
      options: Object.assign({}, options, { format: undefined }),
    });
    const contents = resolved ? resolved.contents : null;
    if (typeof contents !== "string" || contents.trim() === "") {
      throw new Error(t("siteTemplateContentRequired"));
    }
    content = contents.trim();
  }
  if (options.templateType) {
    if (!["page", "area"].includes(options.templateType)) {
      throw new Error(
        t("siteTemplateUnknownType", { type: options.templateType }),
      );
    }
    templateType = options.templateType;
  }
  const metadata = { templateType };
  if (typeof options.description === "string" && options.description.trim()) {
    metadata.description = options.description.trim();
  }
  return siteTemplateRequest(
    activeHaxsite,
    "post",
    options.templateScope,
    null,
    { title, metadata, content },
  );
}

// haxtheweb/issues#3125: --content may be a local file, a URL, or inline
// content. Files are read as utf8 (they used to arrive as a Buffer and save an
// empty page) and inline content is no longer discarded when --format is set.
// --content-format (html, md, json, yaml) is preferred; --format still works
// for node:add / node:edit but also means "output format" elsewhere.
export async function resolveNodeContent(commandRun) {
  const options = commandRun.options || {};
  if (typeof options.content === "undefined" || options.content === null) {
    return null;
  }
  const content = String(options.content);
  let format = options.contentFormat || options.format || null;
  if (format === "markdown") {
    format = "md";
  }
  if (format && !NODE_CONTENT_FORMATS.includes(format)) {
    throw new Error(
      t("siteUnknownContentFormat", {
        format,
        formats: NODE_CONTENT_FORMATS.join(", "),
      }),
    );
  }
  let contents = content;
  let isFile = false;
  const isUrl = content.startsWith("https://") || content.startsWith("http://");
  if (
    !isUrl &&
    content !== "" &&
    !content.includes("\n") &&
    content.length < 4096
  ) {
    try {
      isFile = fs.existsSync(content) && fs.statSync(content).isFile();
    } catch {
      isFile = false;
    }
  }
  if (isUrl) {
    // Security (ssrf-guarded-fetch): route through safeFetch to block SSRF targets
    // (private/loopback/link-local/metadata IPs) and cap redirects.
    const resp = await safeFetch(content);
    if (!resp.ok) {
      throw new Error(
        t("siteUnableToFetchContent", { url: content, status: resp.status }),
      );
    }
    contents = await resp.text();
  } else if (isFile) {
    // Security (safe-local-paths): canonicalize + reject null bytes for local paths.
    contents = fs.readFileSync(resolveLocalPath(content), "utf8");
    if (!format) {
      format = contentFormatFromPath(content);
    }
  }
  switch (format) {
    case "json":
      contents = JSON.parse(contents);
      break;
    case "yaml":
      contents = await load(contents);
      break;
    case "md": {
      // Security (in-process-converters): on-prem haxcms-nodejs handler in-process
      // (replaces @haxtheweb/open-apis broker); raw mode dropped —
      // haxcms-nodejs returns HTML at .data.data.contents.
      let resp = await invokeRoute(
        allRoutesLib.allRoutes.system.map.post["actions/md-to-html"],
        { md: contents },
      );
      if (resp.data && resp.data.data && resp.data.data.contents) {
        contents = resp.data.data.contents;
      }
      break;
    }
  }
  let title = null;
  // support for scraper mode to find title from the content response
  if (options.titleScrape) {
    const titleNode = parse(`${contents}`).querySelector(
      `${options.titleScrape}`,
    );
    if (titleNode) {
      title = titleNode.textContent;
    }
  }
  // support scraper mode which targets a wrapper for the actual content
  if (options.contentScrape) {
    const contentNode = parse(`${contents}`).querySelector(
      `${options.contentScrape}`,
    );
    if (!contentNode) {
      throw new Error(
        t("siteContentScrapeNoMatch", {
          flag: "--content-scrape",
          selector: options.contentScrape,
        }),
      );
    }
    contents = contentNode.innerHTML;
  }
  // Security (sanitize-remote-html): sanitize remote/scraped HTML before storing.
  // Objects (json/yaml format) pass through sanitizeIfString unchanged.
  return { contents: sanitizeIfString(contents), title: title };
}

// haxtheweb/issues#3126: the node fields node:edit can change from flags
export function nodeEditsFromOptions(options, titleWasProvided = true) {
  let edits = {};
  if (titleWasProvided && options.title) {
    edits.title = options.title;
  }
  [
    "slug",
    "content",
    "description",
    "tags",
    "parent",
    "order",
    "published",
    "hideInMenu",
    "locked",
    "theme",
    "move",
  ].forEach((field) => {
    if (typeof options[field] !== "undefined") {
      edits[field] = options[field];
    }
  });
  return edits;
}

function toBoolean(value) {
  if (typeof value === "string") {
    return !["false", "0", "no", "off", ""].includes(
      value.trim().toLowerCase(),
    );
  }
  return Boolean(value);
}

// throw when an in-process backend call (cliBridge) did not answer 2xx
function assertBackendOk(resp, fallback) {
  const res = resp && resp.res ? resp.res : null;
  const data = res ? res.data : null;
  const status =
    data && typeof data.status === "number"
      ? data.status
      : res && typeof res.statusCode === "number"
        ? res.statusCode
        : null;
  if (!res || data === null || (status !== null && status >= 400)) {
    throw new Error(apiMessage(data, fallback));
  }
  return data;
}

function escapePageBreakAttribute(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

// haxtheweb/issues#3292: the <page-break> the HAX editor sends in front of a
// page body on save, describing the item's current properties. saveNode
// re-applies every attribute and resets published, hide-in-menu,
// override-pathauto, locked, tags, icon, image... when one is absent, so a
// content save has to echo the item's existing state. description is left out
// on purpose: saveNode then regenerates it from the new body, as the editor
// does. `theme` overrides the page theme (null removes it).
export function pageBreakForItem(item, overrides = {}) {
  const m = item && item.metadata ? item.metadata : {};
  const attrs = [
    ["item-id", item.id],
    ["title", item.title],
  ];
  // a page from before pages had slugs has none: leave it out, or it is saved
  // as the word "undefined" and every such page gets the same address
  if (item.slug) {
    attrs.push(["slug", item.slug]);
  }
  if (item.parent) {
    attrs.push(["parent", item.parent]);
  }
  attrs.push(["order", item.order === undefined ? 0 : item.order]);
  attrs.push(["depth", item.indent === undefined ? 0 : item.indent]);
  if (m.published !== false) {
    attrs.push(["published", true]);
  }
  if (m.hideInMenu) {
    attrs.push(["hide-in-menu", true]);
  }
  if (m.overridePathauto) {
    attrs.push(["override-pathauto", true]);
  }
  if (m.locked) {
    attrs.push(["locked", true]);
  }
  const optional = [
    ["tags", m.tags],
    ["icon", m.icon],
    ["image", m.image],
    ["page-type", m.pageType],
    ["related-items", m.relatedItems],
    ["accent-color", m.accentColor],
    ["link-url", m.linkUrl],
    ["link-target", m.linkTarget],
  ];
  let theme = null;
  if (m.theme && typeof m.theme === "object") {
    theme = m.theme.key || m.theme.element || null;
  }
  if (Object.prototype.hasOwnProperty.call(overrides, "theme")) {
    theme = overrides.theme;
  }
  optional.push(["developer-theme", theme]);
  for (const [name, value] of optional) {
    if (value !== undefined && value !== null && value !== "") {
      attrs.push([name, value]);
    }
  }
  // booleans are written name="name": older haxcms-nodejs releases read a
  // bare attribute (published) as unset
  const html = attrs
    .map(
      ([name, value]) =>
        `${name}="${escapePageBreakAttribute(value === true ? name : value)}"`,
    )
    .join(" ");
  return `<page-break ${html}></page-break>`;
}

// the title a page gets when it has none, and the rule for "none": empty,
// only white space, or the text "null" in any case. Same rule as the
// haxcms-nodejs and haxcms-php APIs.
export const DEFAULT_PAGE_TITLE = "New page";

export function pageTitleOrDefault(value) {
  const title =
    value === null || value === undefined ? "" : String(value).trim();
  return title === "" || title.toLowerCase() === "null"
    ? DEFAULT_PAGE_TITLE
    : title;
}

// --move <direction>: the item operation each direction runs
export const NODE_MOVE_OPERATIONS = {
  up: "moveUp",
  down: "moveDown",
  indent: "indent",
  outdent: "outdent",
};

const NODE_EDIT_ITEM_OPERATIONS = [
  ["title", "setTitle"],
  ["slug", "setSlug"],
  ["description", "setDescription"],
  ["tags", "setTags"],
  ["published", "setPublished"],
  ["hideInMenu", "setHideInMenu"],
];

// haxtheweb/issues#3292: the backend calls node:edit makes, in order, for a
// set of already-validated edits. Content and the page theme are one saveNode
// (PATCH v1/content/:id) like an editor save; every other field is the item
// PATCH operation the API runs (PATCH v1/items/:id). `body` is the page body
// to save when content or theme changes. `parent` is an item id or null.
export function nodeEditRequests(page, edits, items = [], body = "") {
  const has = (field) => Object.prototype.hasOwnProperty.call(edits, field);
  const requests = [];
  // a locked page refuses changes to its title, content and other page
  // details (moves still work), so an unlock goes before the other edits and
  // a lock after them
  const lockRequest = has("locked")
    ? {
        fields: ["locked"],
        route: `v1/items/${page.id}`,
        body: { operation: "setLocked", locked: toBoolean(edits.locked) },
      }
    : null;
  if (lockRequest && !lockRequest.body.locked) {
    requests.push(lockRequest);
  }
  if (has("content") || has("theme")) {
    const fields = [];
    if (has("content")) {
      fields.push("content");
    }
    if (has("theme")) {
      fields.push("theme");
    }
    requests.push({
      fields: fields,
      route: `v1/content/${page.id}`,
      body: {
        content:
          pageBreakForItem(page, has("theme") ? { theme: edits.theme } : {}) +
          (body === null || body === undefined ? "" : String(body)),
      },
    });
  }
  for (const [field, operation] of NODE_EDIT_ITEM_OPERATIONS) {
    if (!has(field)) {
      continue;
    }
    let value = edits[field];
    if (field === "published" || field === "hideInMenu") {
      value = toBoolean(value);
    } else if (value === null || value === undefined) {
      value = "";
    } else {
      value = String(value);
    }
    requests.push({
      fields: [field],
      route: `v1/items/${page.id}`,
      body: { operation: operation, [field]: value },
    });
  }
  if (has("parent") || has("order")) {
    const currentParent = page.parent ? page.parent : null;
    const newParent = has("parent") && edits.parent ? edits.parent : null;
    const parent = has("parent") ? newParent : currentParent;
    let order;
    if (has("order")) {
      order = edits.order;
    } else if (has("parent")) {
      // haxtheweb/issues#3127: like the API's setParent, a page given a
      // parent (even its current one) goes after the last of its siblings
      order = nextSiblingOrder(
        (items || []).filter((item) => item && item.id !== page.id),
        parent,
      );
    } else {
      order = parseInt(page.order);
      if (Number.isNaN(order)) {
        order = 0;
      }
    }
    const fields = [];
    if (has("parent")) {
      fields.push("parent");
    }
    if (has("order")) {
      fields.push("order");
    }
    requests.push({
      fields: fields,
      route: `v1/items/${page.id}`,
      body: { operation: "setParent", parent: parent, order: order },
    });
  }
  // last, so a move is made from where --parent / --order just put the page
  if (has("move")) {
    requests.push({
      fields: ["move"],
      route: `v1/items/${page.id}`,
      body: { operation: NODE_MOVE_OPERATIONS[edits.move] },
    });
  }
  if (lockRequest && lockRequest.body.locked) {
    requests.push(lockRequest);
  }
  return requests;
}

// apply one or more field edits to a node through the same haxcms-nodejs
// operations the API runs (haxtheweb/issues#3292), so a CLI edit leaves
// site.json exactly as the same edit through the API would.
// node:edit's --output-format result: the page's id and title after the
// edit and what changed (a changed slug, parent or order is left out rather
// than reported as it was before; the backend may have normalized it)
export function nodeEditResultOutput(commandRun, page, edits, changed) {
  const after = Object.assign({}, nodeResultFields(page));
  const list = Array.isArray(changed) ? changed : [];
  if (list.includes("title") && edits && typeof edits.title !== "undefined") {
    after.title = pageTitleOrDefault(edits.title);
  }
  ["slug", "parent", "order"].forEach((field) => {
    if (list.includes(field) || (field !== "slug" && list.includes("move"))) {
      delete after[field];
    }
  });
  return nodeResultOutput(
    commandRun,
    Object.assign({ action: "node:edit" }, after, { changed: list }),
  );
}

export async function applyNodeEdits(activeHaxsite, page, edits, commandRun) {
  const options = commandRun && commandRun.options ? commandRun.options : {};
  const clean = {};
  for (const field of Object.keys(edits)) {
    clean[field] = edits[field] === "null" ? null : edits[field];
  }
  // a title can't be the text "null" or blank: it becomes the default title,
  // the same rule the API keeps
  if (Object.prototype.hasOwnProperty.call(edits, "title")) {
    clean.title = pageTitleOrDefault(edits.title);
  }
  const has = (field) => Object.prototype.hasOwnProperty.call(clean, field);
  // validate everything before the first write
  if (has("parent")) {
    if (clean.parent) {
      const parentNode = findNodeByIdOrSlug(activeHaxsite, clean.parent);
      if (!parentNode) {
        throw new Error(t("siteParentNotFound", { parent: clean.parent }));
      }
      if (parentNode.id === page.id) {
        throw new Error(t("siteOwnParent"));
      }
      clean.parent = parentNode.id;
    } else {
      clean.parent = null;
    }
  }
  if (has("order")) {
    const order = parseInt(clean.order);
    if (Number.isNaN(order)) {
      throw new Error(
        t("siteOrderNotNumber", { flag: "--order", value: clean.order }),
      );
    }
    clean.order = order;
  }
  if (has("move")) {
    const direction = String(clean.move === null ? "" : clean.move)
      .trim()
      .toLowerCase();
    if (
      !Object.prototype.hasOwnProperty.call(NODE_MOVE_OPERATIONS, direction)
    ) {
      throw new Error(
        t("siteMoveInvalid", {
          flag: "--move",
          choices: Object.keys(NODE_MOVE_OPERATIONS).join(", "),
          value: clean.move,
        }),
      );
    }
    clean.move = direction;
  }
  if (has("theme")) {
    if (clean.theme) {
      const themes = await HAXCMS.getThemes();
      if (!themes || !themes[clean.theme]) {
        throw new Error(t("siteUnknownTheme", { theme: clean.theme }));
      }
    } else {
      clean.theme = null;
    }
  }
  let body = "";
  if (has("content")) {
    const resolved = await resolveNodeContent({
      options: {
        ...options,
        content: clean.content === null ? "" : clean.content,
      },
    });
    body = resolved ? resolved.contents : "";
    if (typeof body !== "string") {
      throw new Error(t("siteFailedWritePageContent", { id: page.id }));
    }
  } else if (has("theme")) {
    // a theme change is an editor save of the unchanged body
    body = await activeHaxsite.getPageContent(page);
  }
  const items =
    activeHaxsite.manifest && Array.isArray(activeHaxsite.manifest.items)
      ? activeHaxsite.manifest.items
      : [];
  const requests = nodeEditRequests(page, clean, items, body);
  const changed = [];
  if (requests.length === 0) {
    return changed;
  }
  const cliBridge = await getHaxcmsNodejsCli();
  const site = { name: activeHaxsite.name };
  for (const request of requests) {
    const resp = await cliBridge.cliBridge(
      request.route,
      { site: site, ...request.body },
      "patch",
    );
    const data = assertBackendOk(
      resp,
      request.fields.includes("content")
        ? t("siteFailedWritePageContent", { id: page.id })
        : t("siteNoApiResponse"),
    );
    if (options.v) {
      log(data, "silly");
    }
    changed.push(...request.fields);
  }
  if (changed.length > 0 && !options.quiet) {
    log(
      `node:edit updated ${changed.join(", ")} on "${page.title}" (${page.id})`,
    );
  }
  return changed;
}

export function siteNodeStatsOperations(search = null) {
  let obj = [
    { value: "details", label: t("siteNodeOpDetails") },
    { value: "html", label: t("siteNodeOpHtml") },
    { value: "schema", label: t("siteNodeOpSchema") },
    { value: "md", label: t("siteNodeOpMd") },
  ];
  if (search) {
    for (const op of obj) {
      if (op.value === search) {
        return true;
      }
    }
    return false;
  }
  return obj;
}

export function siteNodeOperations(search = null) {
  let obj = [
    { value: "title", label: t("siteNodeOpTitle") },
    { value: "content", label: t("siteNodeOpContent") },
    { value: "slug", label: t("siteNodeOpSlug") },
    { value: "published", label: t("siteNodeOpPublished") },
    { value: "tags", label: t("siteNodeOpTags") },
    { value: "parent", label: t("siteNodeOpParent") },
    { value: "order", label: t("siteNodeOpOrder") },
    { value: "theme", label: t("siteNodeOpTheme") },
    { value: "hideInMenu", label: t("siteNodeOpHideInMenu") },
    { value: "move", label: t("siteNodeOpMove") },
    { value: "locked", label: t("siteNodeOpLocked") },
  ];
  if (search) {
    for (const op of obj) {
      if (op.value === search) {
        return true;
      }
    }
    return false;
  }
  return obj;
}

// Security (in-process-converters): openApiBroker() removed — the deprecated
// @haxtheweb/open-apis broker (dynamic-importing handlers from that package's
// dist/) was replaced by in-process invokeRoute() calls against haxcms-nodejs
// route handlers (see IMPORT_STRUCTURE_MAP above and the string-converter
// migrations). No cloud (open-apis.hax.cloud) URLs are referenced.

export function applyImportedSiteMetadata(siteRequest, importedSiteData) {
  if (!siteRequest || !siteRequest.site) {
    return;
  }
  if (!importedSiteData || typeof importedSiteData !== "object") {
    return;
  }
  if (typeof importedSiteData.license === "string") {
    const license = importedSiteData.license.trim();
    if (license !== "") {
      siteRequest.site.license = license;
    }
  }
}

export function isObjectLike(value) {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export function normalizeSkeletonMachineName(value) {
  if (typeof value !== "string") {
    return "";
  }
  return HAXCMS.generateMachineName(value)
    .replace(/\.json$/i, "")
    .trim()
    .toLowerCase();
}

export function resolveAbsolutePath(pathValue) {
  if (!pathValue || typeof pathValue !== "string") {
    return "";
  }
  if (path.isAbsolute(pathValue)) {
    return pathValue;
  }
  return path.join(process.cwd(), pathValue);
}

export function extractSkeletonPayload(rawData) {
  let skeleton = rawData;
  if (
    isObjectLike(rawData) &&
    isObjectLike(rawData.data) &&
    isObjectLike(rawData.data.skeleton)
  ) {
    skeleton = rawData.data.skeleton;
  }
  if (!isObjectLike(skeleton)) {
    throw new Error(t("siteInvalidSkeletonJson"));
  }
  if (!isObjectLike(skeleton.meta)) {
    skeleton.meta = {};
  }
  if (!isObjectLike(skeleton.site)) {
    skeleton.site = {};
  }
  if (!isObjectLike(skeleton.build)) {
    skeleton.build = {};
  }
  if (!Array.isArray(skeleton.build.items)) {
    skeleton.build.items = [];
  }
  if (
    typeof skeleton.build.files === "undefined" ||
    skeleton.build.files === null
  ) {
    skeleton.build.files = [];
  }
  if (!skeleton.build.structure) {
    skeleton.build.structure = "from-skeleton";
  }
  if (!skeleton.build.type) {
    skeleton.build.type = "skeleton";
  }
  const machineName = normalizeSkeletonMachineName(
    skeleton.meta.machineName
      ? skeleton.meta.machineName
      : skeleton.meta.name
        ? skeleton.meta.name
        : "site-template",
  );
  skeleton.meta.machineName = machineName;
  skeleton.meta.name = machineName;
  return {
    skeleton,
    machineName,
  };
}

export function loadSkeletonFileData(skeletonFilePath) {
  const absolutePath = resolveAbsolutePath(skeletonFilePath);
  if (!absolutePath) {
    throw new Error(t("siteSkeletonPathRequired"));
  }
  if (!fs.existsSync(absolutePath)) {
    throw new Error(t("siteSkeletonFileMissing", { path: absolutePath }));
  }
  if (!fs.lstatSync(absolutePath).isFile()) {
    throw new Error(t("siteSkeletonPathNotFile", { path: absolutePath }));
  }
  const rawContents = fs.readFileSync(absolutePath, "utf8");
  const parsed = JSON.parse(rawContents);
  const normalized = extractSkeletonPayload(parsed);
  return {
    ...normalized,
    absolutePath,
  };
}

export function installSkeletonFile(
  skeletonFilePath,
  machineNameOverride = null,
) {
  const loadedSkeleton = loadSkeletonFileData(skeletonFilePath);
  const skeleton = loadedSkeleton.skeleton;
  const overrideName = normalizeSkeletonMachineName(machineNameOverride);
  const machineName = overrideName || loadedSkeleton.machineName;
  if (!machineName) {
    throw new Error(t("siteSkeletonNameUnresolved"));
  }
  skeleton.meta.machineName = machineName;
  skeleton.meta.name = machineName;
  const skeletonTargetDirectory = path.join(
    HAXCMS.configDirectory,
    "user",
    "skeletons",
  );
  if (!fs.existsSync(skeletonTargetDirectory)) {
    fs.mkdirSync(skeletonTargetDirectory, { recursive: true });
  }
  const installPath = path.join(skeletonTargetDirectory, `${machineName}.json`);
  fs.writeFileSync(installPath, `${JSON.stringify(skeleton, null, 2)}\n`);
  return {
    machineName,
    installPath,
  };
}
// process site creation
/**
 * Set the language of a site that was just created (--site-lang, or the
 * language prompt). Nothing is written when no language was chosen, or when
 * English was picked from the prompt, so the backend default (English) stays
 * as it was. --site-lang en is explicit and is written.
 * @returns the language written, or null
 */
export async function applySiteLanguage(commandRun, project) {
  const explicit = commandRun.options.siteLang;
  const chosen = explicit || project.siteLang;
  if (!chosen) {
    return null;
  }
  const lang = normalizeSiteLanguage(chosen);
  if (!lang || (!explicit && lang === "en")) {
    return null;
  }
  try {
    const sitePath = path.join(project.path, project.name);
    const created = await systemStructureContext(sitePath);
    const manifest = created.manifest;
    if (!manifest.metadata) {
      manifest.metadata = {};
    }
    if (!manifest.metadata.site) {
      manifest.metadata.site = {};
    }
    if (!manifest.metadata.site.settings) {
      manifest.metadata.site.settings = {};
    }
    manifest.metadata.site.settings.lang = lang;
    manifest.save(false);
    return lang;
  } catch (e) {
    log(formatErrorForLogging(e), "error");
    return null;
  }
}

// haxtheweb/issues#3292: the createSite request for a new site. Flags the
// user gave (--theme, --description, --title) are sent; everything else is
// left to the API's createSite so a CLI-made site matches a dashboard-made one.
export function newSiteRequest(options = {}, project = {}) {
  const site = { name: project.name };
  // --title: the site's title (createSite keeps the machine name without it)
  if (typeof options.title === "string" && options.title.trim() !== "") {
    site.title = options.title;
  }
  const theme = options.theme ? options.theme : project.theme;
  if (theme) {
    site.theme = theme;
  }
  const description = options.description
    ? options.description
    : project.description;
  if (typeof description === "string" && description !== "") {
    site.description = description;
  }
  return { site: site };
}

// haxtheweb/issues#3434: Kit answers. --choice id=value, repeatable; the
// value is read by the Kit's question type (skeleton `choices`) before it is
// sent: boolean takes true/false/yes/no, pages takes a comma-separated list
// of page ids, the rest are text.
export function collectChoice(value, previous = {}) {
  const raw = typeof value === "string" ? value : "";
  const at = raw.indexOf("=");
  if (at < 1) {
    throw new Error(t("siteChoiceFormat", { value: raw }));
  }
  const answers = isObjectLike(previous) ? { ...previous } : {};
  answers[raw.slice(0, at).trim()] = raw.slice(at + 1);
  return answers;
}

export function skeletonChoiceList(skeleton) {
  return isObjectLike(skeleton) && Array.isArray(skeleton.choices)
    ? skeleton.choices.filter(
        (c) => isObjectLike(c) && typeof c.id === "string" && c.id !== "",
      )
    : [];
}

export function coerceChoiceAnswers(choices, answers = {}) {
  const byId = {};
  choices.forEach((c) => {
    byId[c.id] = c;
  });
  const out = {};
  for (const id of Object.keys(answers)) {
    const value = answers[id];
    const choice = byId[id];
    if (!choice || typeof value !== "string") {
      // unknown ids are sent as given; createSite says what is wrong
      out[id] = value;
      continue;
    }
    if (choice.type === "boolean") {
      const v = value.trim().toLowerCase();
      if (v === "true" || v === "yes" || v === "y" || v === "1") {
        out[id] = true;
      } else if (v === "false" || v === "no" || v === "n" || v === "0") {
        out[id] = false;
      } else {
        out[id] = value;
      }
    } else if (choice.type === "pages") {
      out[id] = value
        .split(",")
        .map((v) => v.trim())
        .filter((v) => v !== "");
    } else {
      out[id] = value;
    }
  }
  return out;
}

// ask the Kit's unanswered questions in an interactive run
export async function promptChoiceAnswers(choices, answers = {}) {
  const out = { ...answers };
  for (const choice of choices) {
    if (Object.prototype.hasOwnProperty.call(out, choice.id)) {
      continue;
    }
    const message = choice.label || choice.id;
    const options = Array.isArray(choice.options)
      ? choice.options
          .filter((o) => isObjectLike(o) && typeof o.value === "string")
          .map((o) => ({ value: o.value, label: o.label || o.value }))
      : [];
    let value;
    if (choice.type === "boolean") {
      value = await p.confirm({
        message: message,
        initialValue: choice.default === true,
      });
    } else if (choice.type === "pages" && options.length) {
      value = await p.multiselect({
        message: message,
        options: options,
        initialValues: Array.isArray(choice.default)
          ? choice.default
          : options.map((o) => o.value),
        required: false,
      });
    } else if (
      (choice.type === "select" || choice.type === "theme") &&
      options.length
    ) {
      value = await p.select({
        message: message,
        options: options,
        initialValue:
          typeof choice.default === "string"
            ? choice.default
            : options[0].value,
      });
    } else {
      value = await p.text({
        message: message,
        placeholder: choice.description || "",
        initialValue: typeof choice.default === "string" ? choice.default : "",
        validate: (v) =>
          choice.required && (!v || String(v).trim() === "")
            ? t("siteChoiceRequired", { choice: message })
            : undefined,
      });
    }
    if (p.isCancel(value)) {
      throw new Error(t("siteChoicesCancelled"));
    }
    out[choice.id] = value;
  }
  return out;
}

// the backend's own resolver (haxcms-nodejs src/lib/skeletonChoices.js),
// used for a --skeleton-file Kit; null on a haxcms-nodejs that predates Kits
let skeletonChoicesResolver;
async function loadSkeletonChoicesResolver() {
  if (typeof skeletonChoicesResolver === "undefined") {
    try {
      // optional: ships in haxcms-nodejs releases after 26.11, and an older
      // one has no Kits (the caller says so), so it is not a static import
      const optionalModule =
        "@haxtheweb/haxcms-nodejs/dist/lib/skeletonChoices.js";
      const mod = await import(optionalModule);
      const lib = mod && mod.applySkeletonChoices ? mod : mod && mod.default;
      skeletonChoicesResolver =
        lib && typeof lib.applySkeletonChoices === "function"
          ? lib.applySkeletonChoices
          : null;
    } catch {
      skeletonChoicesResolver = null;
    }
  }
  return skeletonChoicesResolver;
}

// a createSite refusal (or a local Kit refusal) in the user's language
function createSiteFailure(body) {
  return new Error(apiMessage(body, t("siteNoApiResponse")));
}

function logLocalAssets(built) {
  if (built.assets) {
    log(
      t("siteBuildStaticLocalAssets", {
        count: built.assets.files,
        size: (built.assets.bytes / 1048576).toFixed(1),
      }),
    );
  }
}

// --live-url: a web address, or nothing
function staticBuildLiveUrl(value) {
  if (!value) {
    return "";
  }
  let url = null;
  try {
    url = new URL(String(value));
  } catch {
    url = null;
  }
  if (!url || !["http:", "https:"].includes(url.protocol)) {
    throw new Error(t("siteBuildStaticLiveUrlInvalid", { url: value }));
  }
  return url.href;
}

// what a static build asks and tells the person, the same for
// site:build-static and site:publish
function staticBuildOptions(commandRun) {
  return {
    liveUrl: staticBuildLiveUrl(commandRun.options.liveUrl),
    localAssets: commandRun.options.localAssets === true,
    // pages whose plugin blocks need the live site, told first
    // (haxtheweb/issues#3513); a notice stands in for each block
    onPluginReport: (report) => {
      if (
        commandRun.options.format ||
        commandRun.options.quiet ||
        !report ||
        !Array.isArray(report.liveOnly)
      ) {
        return;
      }
      for (const plugin of report.liveOnly) {
        log(
          t("siteBuildStaticLiveOnly", {
            count: plugin.pages.length,
            title: plugin.title,
            pages: plugin.pages.join(", "),
          }),
          "warn",
        );
      }
    },
    // the theme's code for server-drawn pages, when the build has
    // none: asked first in a terminal unless --y
    installTheme:
      commandRun.options.y || !process.stdin.isTTY
        ? true
        : async (packages) => {
            const approved = await p.confirm({
              message: t("siteBuildStaticInstallConfirm", {
                packages: packages.join(" "),
              }),
              initialValue: true,
            });
            return !p.isCancel(approved) && approved === true;
          },
  };
}

/**
 * The host to publish to: the action's own name (site:surge), --provider,
 * or asked for in a terminal. Null when the question was cancelled.
 */
async function publishProvider(commandRun) {
  const action = commandRun.arguments.action;
  let provider =
    action === "site:publish" || action === "site:deploy"
      ? commandRun.options.provider
      : action.replace("site:", "");
  if (!provider && !commandRun.options.y && commandRun.options.i !== false) {
    provider = await p.select({
      message: t("sitePublishProviderPrompt"),
      options: PUBLISH_PROVIDERS.map((value) => ({
        value,
        label: PUBLISH_PROVIDER_NAMES[value],
      })),
    });
    if (p.isCancel(provider)) {
      return null;
    }
  }
  if (!PUBLISH_PROVIDERS.includes(provider)) {
    throw new Error(
      t("sitePublishProviderUnknown", {
        providers: PUBLISH_PROVIDERS.join(", "),
      }),
    );
  }
  return provider;
}

// brand names, the same in every language
const PUBLISH_PROVIDER_NAMES = {
  surge: "Surge",
  netlify: "Netlify",
  vercel: "Vercel",
  "gh-pages": "GitHub Pages",
};

// a host's own CLI, installed after asking when it isn't here
async function ensurePublishCli(provider, installed, commandRun) {
  if (installed) {
    return;
  }
  const said = {
    surge: [t("siteSurgeInstalling"), t("siteSurgeInstalled")],
    netlify: [t("siteNetlifyInstalling"), t("siteNetlifyInstalled")],
    vercel: [t("siteVercelInstalling"), t("siteVercelInstalled")],
  }[provider];
  await confirmPublishCliInstall(provider, commandRun);
  const s = p.spinner();
  s.start(merlinSays(said[0]));
  const execOutput = await installPublishCli(provider);
  s.stop(merlinSays(said[1]));
  log(execOutput.stdout.trim());
}

// run a host's CLI: with --y no question can stop it, otherwise the person
// answers it in the terminal
async function runPublishCli(command, args, cwd, commandRun, messages) {
  if (commandRun.options.y) {
    const s = p.spinner();
    s.start(merlinSays(messages.start));
    let execOutput;
    try {
      execOutput = await runCommand(command, args, { cwd });
    } catch (e) {
      s.stop(merlinSays(t("sitePublishFailed")));
      throw e;
    }
    log(execOutput.stdout.trim());
    s.stop(merlinSays(messages.done));
  } else {
    await interactiveExec(command, args, { cwd });
    log(merlinSays(messages.done));
  }
}

// surge 0.40+ publishes with `surge . <domain>` or `surge . publish`; a bare
// `surge .` only prints project info, so there is always a target: --domain,
// then the domain remembered from the last publish, then (with --y, so
// scripts get the same first target every time) haxcli-<name>.surge.sh
function surgeTarget(activeHaxsite, commandRun) {
  if (commandRun.options.domain) {
    return commandRun.options.domain;
  }
  const remembered = readSurgeCnameDomain(activeHaxsite.directory);
  if (remembered) {
    // Security (validated-cli-options): the CNAME file is read from disk and
    // passed to the publish tool, so it gets the check --domain gets
    try {
      const domain = validateDomain(remembered);
      if (!commandRun.options.quiet) {
        log(
          `Publishing to the domain remembered in CNAME: https://${domain}`,
          "info",
        );
      }
      return domain;
    } catch {
      if (!commandRun.options.quiet) {
        log(
          `Ignoring invalid domain in CNAME (${remembered}); pass --domain to publish somewhere specific.`,
          "warn",
        );
      }
    }
  }
  return commandRun.options.y ? `haxcli-${activeHaxsite.name}.surge.sh` : "";
}

/**
 * Publish a site to a host (haxtheweb/issues#3407): build it for a static
 * host, then send that build. The build goes to --out-dir when given, and to
 * a temporary folder that is removed afterwards when not. Answers what was
 * published, or null when the person said no.
 */
async function publishSite(provider, activeHaxsite, commandRun) {
  const site = path.resolve(activeHaxsite.directory);
  const options = commandRun.options;
  remindShareAlikeOnPublish(site, commandRun);
  // an earlier version published the site folder itself; if one was stopped
  // halfway, put the site back the way it was first
  restoreSiteAfterStaticPublish(site);
  let address = "";
  let domain = options.domain || "";
  let pagesTarget = null;
  if (provider === "surge") {
    domain = surgeTarget(activeHaxsite, commandRun);
    address = staticPublishDomain(site, domain);
  } else if (provider === "gh-pages") {
    pagesTarget = await ghPagesTarget(site);
    if (!pagesTarget) {
      throw new Error(t("sitePublishGhPagesNoRepo"));
    }
    address =
      staticPublishDomain(site, domain || pagesTarget.cname) ||
      githubPagesAddress(pagesTarget.remote);
    if (!options.y) {
      if (options.i === false) {
        throw new Error(t("sitePublishGhPagesNeedsConfirm"));
      }
      const approved = await p.confirm({
        message: t("sitePublishGhPagesConfirm", {
          remote: pagesTarget.remote.replace(/\/\/[^/@]+@/, "//"),
        }),
        initialValue: true,
      });
      if (p.isCancel(approved) || !approved) {
        return null;
      }
    }
  } else {
    address = staticPublishDomain(site, domain);
  }
  // the host's tool first, so a refused install doesn't cost a build
  if (provider === "surge") {
    await ensurePublishCli(provider, sysSurge, commandRun);
    if (!sysSurge) {
      sysSurge = true;
      // a fresh global install ships the modern CLI (>= 0.40)
      sysSurgeVersion = null;
    }
  } else if (provider === "netlify") {
    await ensurePublishCli(provider, sysNetlify, commandRun);
    if (!sysNetlify) {
      sysNetlify = true;
      sysNetlifyVersion = null;
    }
  } else if (provider === "vercel") {
    await ensurePublishCli(provider, sysVercel, commandRun);
    sysVercel = true;
  }
  const scratch = options.outDir
    ? ""
    : fs.realpathSync(
        fs.mkdtempSync(path.join(os.tmpdir(), "hax-site-publish-")),
      );
  // named after the site: Vercel suggests the folder's name for a new project
  const out = options.outDir
    ? resolveLocalPath(options.outDir)
    : path.join(scratch, path.basename(site));
  try {
    const built = await buildStaticSite(
      site,
      out,
      address,
      options.cdn,
      staticBuildOptions(commandRun),
    );
    if (built.cdn === "./" && !staticBuildShipsOwnBuild(built.out)) {
      throw new Error(t("siteBuildStaticNoBuild", { out: built.out }));
    }
    if (!options.quiet && !options.format) {
      log(t("siteBuildStaticDone", { out: built.out, pages: built.pages }));
      logLocalAssets(built);
    }
    let published = true;
    if (provider === "surge") {
      const args = ["."];
      if (domain) {
        args.push(domain);
      } else if (surgeUsesNewGrammar()) {
        // the publish verb asks for a domain and remembers it in CNAME
        args.push("publish");
      }
      await runPublishCli("surge", args, built.out, commandRun, {
        start: t("siteSurgeSending"),
        done: domain
          ? t("siteSitePublished", { url: `https://${domain}` })
          : t("siteSitePublishedNoUrl"),
      });
    } else if (provider === "netlify") {
      // from the site folder: its netlify.toml and its link to a project
      await runPublishCli(
        "netlify",
        netlifyPublishArgs(built.out, domain, sysNetlifyVersion),
        site,
        commandRun,
        { start: t("siteNetlifyDeploying"), done: t("siteNetlifyDeployed") },
      );
    } else if (provider === "vercel") {
      prepareVercelBuild(site, built.out);
      const args = ["--prod"];
      if (domain) {
        // Security (no-leading-dash): --name=<v>, never a separate argument
        args.push(`--name=${domain}`);
      }
      await runPublishCli("vercel", args, built.out, commandRun, {
        start: t("siteVercelDeploying"),
        done: t("siteVercelDeployed"),
      });
    } else {
      const result = await publishGhPages(site, built.out, pagesTarget);
      published = result.pushed;
      if (!options.quiet && !options.format) {
        log(
          merlinSays(
            published
              ? t("sitePublishGhPagesDone", { url: address || "gh-pages" })
              : t("sitePublishGhPagesUnchanged"),
          ),
        );
      }
    }
    rememberPublish(provider, site, built.out);
    return {
      provider,
      published,
      url: address,
      pages: built.pages,
      out: options.outDir ? built.out : null,
    };
  } finally {
    if (scratch) {
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  }
}

// the Kit's plugins as a checklist, by the names the plugin system has for them
async function askKitPlugins(skeleton) {
  let registry = [];
  try {
    registry = await pluginSystemLib.registry(null, { user: null });
  } catch {
    // no plugin system here: the ids are shown, and the result says why
  }
  return promptKitPlugins(kitPluginIds(skeleton), registry);
}

// the site is made either way: a failure here is reported, never thrown
async function turnOnKitFilePlugins(project, skeleton, requested) {
  try {
    const site = await systemStructureContext(
      path.join(project.path, project.name),
    );
    const user = pluginSystemLib?.userRecord
      ? pluginSystemLib.userRecord(HAXCMS.getActiveUserName())
      : null;
    const result = await enableKitFilePlugins(site, skeleton, requested, {
      user,
    });
    if (result?.enabled.length) {
      await cliSiteCommit(site, "Kit plugins turned on", "createSite");
    }
    return result;
  } catch (e) {
    log(formatErrorForLogging(e), "error");
    return {
      enabled: [],
      skipped: (requested || kitPluginIds(skeleton)).map((id) => ({
        id,
        reason: "refused",
      })),
    };
  }
}

export async function siteProcess(commandRun, project, port = "3000") {
  // auto select operations to perform if requested
  // Security (npm-client-allowlist): defense-in-depth re-check of --npm-client at the point it
  // is run as a program. create.js validates earlier,
  // but the site/webcomponent subcommand option paths can bypass that check.
  if (commandRun.options.npmClient) {
    commandRun.options.npmClient = validateNpmClient(
      commandRun.options.npmClient,
    );
  }
  let s = p.spinner();
  // if we have no extras, or they are empty then set for launch
  if (!project.extras) {
    project.extras = [];
    if (commandRun.options.i) {
      project.extras = ["launch"];
    }
  }
  // haxtheweb/issues#3292: the same request the API's createSite gets from
  // the dashboard. Only what the user chose is sent; createSite fills in its
  // own defaults (clean-two theme, the default-starter "Home" page, no build
  // block).
  let siteRequest = newSiteRequest(commandRun.options, project);
  let skeletonFilePath = commandRun.options.skeletonFile
    ? commandRun.options.skeletonFile
    : project.skeletonFile
      ? project.skeletonFile
      : null;
  let skeletonMachineName = commandRun.options.skeletonMachineName
    ? commandRun.options.skeletonMachineName
    : project.skeletonMachineName
      ? project.skeletonMachineName
      : null;
  if (skeletonFilePath && skeletonMachineName) {
    throw new Error(
      t("siteOneSkeletonSource", {
        fileFlag: "--skeleton-file",
        nameFlag: "--skeleton-machine-name",
      }),
    );
  }
  if (
    (skeletonFilePath || skeletonMachineName) &&
    commandRun.options.importSite
  ) {
    throw new Error(t("siteSkeletonNoImport", { flag: "--import-site" }));
  }
  const givenChoices = isObjectLike(commandRun.options.choice)
    ? commandRun.options.choice
    : {};
  if (
    Object.keys(givenChoices).length > 0 &&
    !skeletonFilePath &&
    !skeletonMachineName
  ) {
    throw new Error(
      t("siteChoiceNeedsKit", {
        nameFlag: "--skeleton-machine-name",
        fileFlag: "--skeleton-file",
      }),
    );
  }
  // which of the Kit's plugins to turn on; null leaves it to the Kit
  // (haxtheweb/issues#3521)
  let kitPlugins = parseKitPlugins(commandRun.options.kitPlugins);
  if (kitPlugins && !skeletonFilePath && !skeletonMachineName) {
    throw new Error(
      t("siteKitPluginsNeedKit", {
        nameFlag: "--skeleton-machine-name",
        fileFlag: "--skeleton-file",
      }),
    );
  }
  // a Kit file whose plugins are turned on once its site is made
  let kitFile = null;
  // the Kit's questions are asked only in an interactive run
  const askChoices = Boolean(
    commandRun.options.i && !commandRun.options.auto && !commandRun.options.y,
  );
  if (skeletonFilePath || skeletonMachineName) {
    siteRequest.build = {
      structure: "from-skeleton",
      type: "skeleton",
      items: [],
      files: [],
    };
    if (skeletonMachineName) {
      const normalizedMachineName =
        normalizeSkeletonMachineName(skeletonMachineName);
      if (!normalizedMachineName) {
        throw new Error(t("siteInvalidSkeletonName"));
      }
      siteRequest.build.skeletonMachineName = normalizedMachineName;
      // Kit answers: createSite fills them in (haxtheweb/issues#3434)
      const skeletonRoute =
        allRoutesLib.allRoutes.system.map.get["skeletons/:skeletonName"];
      const skeletonResponse =
        typeof skeletonRoute === "function"
          ? await invokeRoute(
              skeletonRoute,
              {},
              { name: normalizedMachineName, user_token: "fakeToken" },
              { skeletonName: normalizedMachineName },
            )
          : null;
      const installedSkeleton =
        skeletonResponse &&
        skeletonResponse.data &&
        isObjectLike(skeletonResponse.data.data)
          ? skeletonResponse.data.data
          : null;
      const choices = skeletonChoiceList(installedSkeleton);
      let answers = coerceChoiceAnswers(choices, givenChoices);
      if (askChoices && choices.length) {
        answers = await promptChoiceAnswers(choices, answers);
      }
      if (choices.length || Object.keys(answers).length > 0) {
        siteRequest.build.choices = answers;
      }
      if (!kitPlugins && askChoices && kitPluginIds(installedSkeleton).length) {
        kitPlugins = await askKitPlugins(installedSkeleton);
      }
      if (kitPlugins) {
        siteRequest.build.plugins = kitPlugins;
      }
    } else if (skeletonFilePath) {
      const skeletonFileData = loadSkeletonFileData(skeletonFilePath);
      let skeleton = skeletonFileData.skeleton;
      const choices = skeletonChoiceList(skeleton);
      if (choices.length || Object.keys(givenChoices).length) {
        // a Kit file is not installed, so its answers are filled in here,
        // with the backend's own resolver, before the build is sent
        const applySkeletonChoices = await loadSkeletonChoicesResolver();
        if (!applySkeletonChoices) {
          throw new Error(t("siteChoicesNeedNewerBackend"));
        }
        let answers = coerceChoiceAnswers(choices, givenChoices);
        if (askChoices && choices.length) {
          answers = await promptChoiceAnswers(choices, answers);
        }
        const themes = HAXCMS.getThemes();
        const answered = applySkeletonChoices(
          skeleton,
          answers,
          isObjectLike(themes) ? Object.keys(themes) : [],
        );
        if (!answered.ok) {
          const failure = { message: answered.message };
          if (answered.choice) {
            failure.choice = answered.choice;
          }
          throw createSiteFailure(
            annotateApiBody({ status: 400, data: failure }, 400),
          );
        }
        skeleton = answered.skeleton;
      }
      if (kitPlugins || kitPluginIds(skeleton).length) {
        kitFile = skeleton;
        if (!kitPlugins && askChoices) {
          kitPlugins = await askKitPlugins(skeleton);
        }
      }
      siteRequest.build.structure = skeleton.build.structure;
      siteRequest.build.type = skeleton.build.type;
      siteRequest.build.items = skeleton.build.items;
      siteRequest.build.files = skeleton.build.files;
      if (
        isObjectLike(skeleton.site) &&
        typeof skeleton.site.theme === "string" &&
        skeleton.site.theme !== ""
      ) {
        siteRequest.site.theme = skeleton.site.theme;
      }
      if (
        isObjectLike(skeleton.site) &&
        typeof skeleton.site.description === "string" &&
        skeleton.site.description !== ""
      ) {
        siteRequest.site.description = skeleton.site.description;
      }
      applyImportedSiteMetadata(siteRequest, skeleton.site);
    }
  }
  const importInclude = commandRun.options.importInclude;
  if (importInclude !== undefined && !commandRun.options.importSite) {
    throw new UsageError(
      t("siteImportIncludeNeedsSite", { flag: "--import-include" }),
    );
  }
  // allow for importSite option
  if (commandRun.options.importSite) {
    if (!commandRun.options.importStructure) {
      // a local file picks its importer by extension; otherwise assume
      // hax to hax
      commandRun.options.importStructure = defaultImportStructure(
        commandRun.options.importSite,
      );
    }
    // Security (in-process-converters): verify this is a valid import structure and route
    // it in-process to the on-prem haxcms-nodejs handler (replaces the
    // @haxtheweb/open-apis broker + MicroFrontendRegistry lookup). Platform
    // converters go through the site/import/:platform dispatcher; file
    // importers get the local file as their upload.
    let importConfig = IMPORT_STRUCTURE_MAP[commandRun.options.importStructure];
    // an enabled importer plugin, by its id or short name (haxtheweb/issues#3364)
    if (
      !importConfig &&
      commandRun.options.importStructure &&
      commandRun.options.importStructure !== "drupal7-book-print-html"
    ) {
      const plugin = pluginImporterFor(
        await pluginImporters(),
        commandRun.options.importStructure,
      );
      if (plugin) {
        importConfig = {
          platform: plugin.id,
          plugin: true,
          upload:
            Array.isArray(plugin.input) && plugin.input.includes("upload"),
        };
      }
    }
    if (commandRun.options.importStructure && importConfig) {
      let resp;
      // a local file goes to an importer plugin that takes uploads as its upload
      const pluginUpload =
        importConfig.plugin && importConfig.upload
          ? importFileUpload(commandRun.options.importSite)
          : null;
      // only some kinds of content: ask the importer what this source holds
      // that can be chosen, before anything is imported
      const importBody = pluginUpload
        ? {}
        : { repoUrl: commandRun.options.importSite };
      if (importInclude !== undefined) {
        const inspectRoute =
          allRoutesLib.allRoutes.system.map.post[
            "site/import/:platform/inspect"
          ];
        let inspected = null;
        if (importConfig.plugin && typeof inspectRoute === "function") {
          const count = await invokeRoute(
            inspectRoute,
            importBody,
            {},
            { platform: importConfig.platform },
            pluginUpload || undefined,
          );
          if (count.statusCode >= 400) {
            throw createSiteFailure(count.data);
          }
          inspected = count.data && count.data.data ? count.data.data : null;
        }
        importBody.include = importIncludeKinds(importInclude, inspected);
      }
      if (pluginUpload) {
        resp = await invokeRoute(
          allRoutesLib.allRoutes.system.map.post["site/import/:platform"],
          importBody,
          {},
          { platform: importConfig.platform },
          pluginUpload,
        );
      } else if (importConfig.platform) {
        resp = await invokeRoute(
          allRoutesLib.allRoutes.system.map.post["site/import/:platform"],
          importBody,
          {},
          { platform: importConfig.platform },
        );
      } else {
        const upload = importFileUpload(commandRun.options.importSite);
        const importRoute =
          allRoutesLib.allRoutes.system.map.post[importConfig.routeKey];
        if (typeof importRoute !== "function") {
          // the installed haxcms-nodejs predates this importer
          resp = {
            statusCode: 501,
            data: { error: t("siteImportNotInBackend") },
          };
        } else if (!upload) {
          resp = {
            statusCode: 400,
            data: { error: t("siteImportNeedsLocalFile") },
          };
        } else {
          resp = await invokeRoute(
            importRoute,
            { method: "site" },
            {},
            {},
            upload,
          );
        }
      }
      const importedData =
        resp && resp.data && resp.data.data ? resp.data.data : null;
      const importStatus =
        resp && resp.statusCode
          ? resp.statusCode
          : resp && resp.data && typeof resp.data.status === "number"
            ? resp.data.status
            : 200;
      if (importStatus >= 400) {
        // say why instead of silently creating an empty site
        p.log.warn(
          t("siteImportFailed", {
            source: commandRun.options.importSite,
            reason: apiMessage(resp.data, t("siteNoApiResponse")),
          }),
        );
      }
      if (importedData && importedData.items) {
        siteRequest.build = siteRequest.build || {};
        siteRequest.build.structure = "import";
        siteRequest.build.items = importedData.items;
      }
      if (importedData && importedData.files) {
        siteRequest.build = siteRequest.build || {};
        siteRequest.build.files = importedData.files;
      }
      if (importedData && importedData.siteFiles) {
        siteRequest.build = siteRequest.build || {};
        siteRequest.build.siteFiles = importedData.siteFiles;
      }
      if (importedData && importedData.site) {
        applyImportedSiteMetadata(siteRequest, importedData.site);
      }
    }
    // hidden import methodologies: none of them can leave anything out
    else if (importInclude !== undefined) {
      throw new UsageError(
        t("siteImportIncludeNoChoice", { flag: "--import-include" }),
      );
    } else if (commandRun.options.importStructure) {
      if (commandRun.options.importStructure === "drupal7-book-print-html") {
        // Security (ssrf-guarded-fetch): fetch the import source through safeFetch so SSRF
        // targets (loopback/private/metadata) are rejected before the request.
        let siteContent = "";
        try {
          const resp = await safeFetch(commandRun.options.importSite);
          siteContent = resp.ok ? await resp.text() : "";
        } catch (e) {
          if (isSSRFError(e)) {
            log(
              `Import URL rejected as SSRF target: ${commandRun.options.importSite} (${e.message})`,
              "error",
            );
          } else {
            log(formatErrorForLogging(e), "error");
          }
        }
        if (siteContent) {
          // @todo refactor to support 9 levels of hierarchy as this is technically what Drupal supports
          let dom = parse(siteContent);
          // pull all of level 1 of hierarchy
          let depth;
          let order = 0;
          let parent = null;
          let items = [];
          for (let branch1 of dom.querySelectorAll(".section-2")) {
            parent = null;
            depth = 0;
            let itemID = branch1.getAttribute("id");
            let item = {
              id: itemID,
              order: order,
              indent: depth,
              title: branch1.querySelector("h1").innerText,
              slug: itemID.replace("-", "/"),
              // Security (sanitize-remote-html): sanitize scraped Drupal7 body HTML before storing.
              contents: sanitizeIfString(
                branch1.querySelector(`.field.field-name-body .field-item`)
                  .innerHTML,
              ),
              parent: parent,
            };
            items.push(item);
            order++;
            depth = 1;
            let parent2 = itemID;
            let order2 = 0;
            for (let branch2 of branch1.querySelectorAll(".section-3")) {
              itemID = branch2.getAttribute("id");
              let item = {
                id: itemID,
                order: order2,
                indent: depth,
                title: branch2.querySelector("h1").innerText,
                slug: itemID.replace("-", "/"),
                // Security (sanitize-remote-html): sanitize scraped Drupal7 body HTML before storing.
                contents: sanitizeIfString(
                  branch2.querySelector(`.field.field-name-body .field-item`)
                    .innerHTML,
                ),
                parent: parent2,
              };
              items.push(item);
              order2++;
              depth = 2;
              let parent3 = itemID;
              let order3 = 0;
              for (let branch3 of branch2.querySelectorAll(".section-4")) {
                itemID = branch3.getAttribute("id");
                let item = {
                  id: itemID,
                  order: order3,
                  indent: depth,
                  title: branch3.querySelector("h1").innerText,
                  slug: itemID.replace("-", "/"),
                  // Security (sanitize-remote-html): sanitize scraped Drupal7 body HTML before storing.
                  contents: sanitizeIfString(
                    branch3.querySelector(`.field.field-name-body .field-item`)
                      .innerHTML,
                  ),
                  parent: parent3,
                };
                items.push(item);
                order3++;
              }
            }
          }
          // Obtain all images to bring along with the spider request; strip
          // leading slashes from the keys so both backends' bulk-import
          // normalizeBulkImportName() accepts them (it rejects leading '/').
          // Security (ssrf-guarded-fetch): each image URL is SSRF-validated inside the helper
          // before being recorded.
          const importOrigin = new URL(commandRun.options.importSite).origin;
          const { files: drupalFiles, skipped: drupalSkipped } =
            await buildDrupalImageFilesMap(siteContent, importOrigin, {
              assertUrlNotSSRF,
            });
          for (const skippedUrl of drupalSkipped) {
            if (!commandRun.options.quiet) {
              log(`Skipping image URL (SSRF-guarded): ${skippedUrl}`, "warn");
            }
          }
          siteRequest.build = {
            structure: "import",
            items: items,
            files: drupalFiles,
          };
        }
      } else {
        // nothing answers to this name: say so instead of making an empty
        // site, and name the importer plugins that are on
        const plugins = (await pluginImporters()).map((row) => row.id);
        p.log.warn(
          t("siteImportUnknownStructure", {
            name: commandRun.options.importStructure,
            plugins: plugins.length
              ? plugins.join(", ")
              : t("siteImportNoPlugins"),
          }),
        );
      }
    }
  }
  HAXCMS.cliWritePath = `${project.path}`;
  let res = await invokeRoute(
    allRoutesLib.allRoutes.system.map.post["sites"],
    siteRequest,
    {
      user_token: "fakeToken",
      site_token: "fakeToken",
    },
  );
  // a refused Kit answer creates nothing: say why and stop
  if (
    siteRequest.build &&
    siteRequest.build.choices &&
    res &&
    typeof res.statusCode === "number" &&
    res.statusCode >= 400
  ) {
    throw createSiteFailure(res.data);
  }

  // a Kit file's plugins; an installed Kit's are in createSite's answer
  const kitPluginResult = kitFile
    ? await turnOnKitFilePlugins(project, kitFile, kitPlugins)
    : res?.data?.data?.plugins;

  // so we run it and then clear the screen
  // this is a bit of a hack but it works to give the user the feedback that the site was
  // created successfully, but only if not in quiet mode (default)
  if (!commandRun.options.quiet) {
    process.stdout.write("\x1Bc");
    s.start(merlinSays(t("siteCreatingSite", { name: project.name })));
    await setTimeout(1000);
  }
  // matching the common object elsewhere tho different reference in this command since it creates from nothing
  // capture this if use input on the fly
  if (!commandRun.arguments.action) {
    commandRun.arguments.action = project.name;
  }
  commandRun.options.theme = project.theme;
  await applySiteLanguage(commandRun, project);
  if (commandRun.options.v) {
    logStructuredOutput(commandRun, res.data, "silly");
  }
  if (!commandRun.options.quiet) {
    s.stop(merlinSays(t("siteCreatedSuccessfully", { name: project.name })));
    await setTimeout(500);
    const kitReport = kitPluginReport(kitPluginResult);
    if (kitReport.on) {
      p.log.info(kitReport.on);
    }
    kitReport.off.forEach((line) => p.log.warn(line));
  }

  // Write theme template to site/custom
  if (
    (commandRun.options.theme === "custom-theme" &&
      commandRun.options.customThemeName &&
      commandRun.options.customThemeTemplate) ||
    (project.customThemeName && project.customThemeTemplate)
  ) {
    s.start(
      merlinSays(
        t("siteCreatingTheme", {
          name: commandRun.options.customThemeName
            ? commandRun.options.customThemeName
            : project.customThemeName,
        }),
      ),
    );

    await customSiteTheme(commandRun, project);

    s.stop(
      merlinSays(
        t("siteThemeCreated", {
          name: commandRun.options.customThemeName
            ? commandRun.options.customThemeName
            : project.customThemeName,
        }),
      ),
    );
  }

  if (project.gitRepo && !commandRun.options.isMonorepo) {
    try {
      // Security (strict-names): no shell string, so the site name / path can't
      // inject commands
      await initGitRepo(path.join(project.path, project.name), project.gitRepo);
    } catch {
      // best-effort: a failed git init/commit shouldn't block site creation
    }
  }
  // ensure dot files is there because it doesn't copy for some reason for sites :\
  if (!fs.existsSync(`${project.path}/${project.name}/.gitignore`)) {
    await fs.copyFileSync(
      `${process.mainModule.path}/templates/sitedotfiles/_gitignore`,
      `${project.path}/${project.name}/.gitignore`,
    );
  }
  if (!fs.existsSync(`${project.path}/${project.name}/._npmignore`)) {
    await fs.copyFileSync(
      `${process.mainModule.path}/templates/sitedotfiles/_npmignore`,
      `${project.path}/${project.name}/.npmignore`,
    );
  }
  if (!fs.existsSync(`${project.path}/${project.name}/._surgeignore`)) {
    await fs.copyFileSync(
      `${process.mainModule.path}/templates/sitedotfiles/_surgeignore`,
      `${project.path}/${project.name}/.surgeignore`,
    );
  }
  if (!fs.existsSync(`${project.path}/${project.name}/.netlifyignore`)) {
    await fs.copyFileSync(
      `${process.mainModule.path}/templates/sitedotfiles/_netlifyignore`,
      `${project.path}/${project.name}/.netlifyignore`,
    );
  }
  if (!fs.existsSync(`${project.path}/${project.name}/.vercelignore`)) {
    await fs.copyFileSync(
      `${process.mainModule.path}/templates/sitedotfiles/_vercelignore`,
      `${project.path}/${project.name}/.vercelignore`,
    );
  }
  // `hax site .`: from its hidden folder into this one. What follows (an
  // alias, the server, the closing note) is about the folder it is in now
  if (commandRun.here) {
    finishHere(commandRun.here, path.join(project.path, project.name));
    project.path = path.dirname(commandRun.here.folder);
    project.name = path.basename(commandRun.here.folder);
  }
  // options for install, git and other extras
  // can't launch if we didn't install first so launch implies installation
  await offerSiteAlias(commandRun, project);
  if (
    project.extras &&
    project.extras.includes &&
    project.extras.includes("launch")
  ) {
    let optionPath = `${project.path}/${project.name}`;
    // Security (loopback-dev-server): scoped JWT-disable for local launch; the
    // server is pinned to loopback via localHaxcmsServerEnv. 'command' is
    // shown to the user as the "launch later" instructions (issue #2993).
    let command = `hax serve`;
    if (!commandRun.options.quiet) {
      p.note(`${merlinSays(`${t("siteSummonedDaemon")} 👹`)}

🚀  ${t("siteRunningYour", { type: color.bold(project.type), name: color.bold(project.name) })}
${color.underline(color.cyan(`http://localhost:${port}`))}

🏠  ${t("siteLaunched", { path: color.underline(color.bold(color.yellow(color.bgBlack(`${optionPath}`)))) })}
💻  ${t("siteFolder", { command: color.bold(color.yellow(color.bgBlack(`cd ${optionPath}`))) })}
📂  ${t("siteOpenFolder", { command: color.bold(color.yellow(color.bgBlack(`open ${optionPath}`))) })}
📘  ${t("siteVsCodeProject", { command: color.bold(color.yellow(color.bgBlack(`code ${optionPath}`))) })}
🚧  ${t("siteLaunchLater", { command: color.bold(color.yellow(color.bgBlack(`${command}`))) })}

⌨️  ${t("siteResumeMerlin", { merlin: "🧙 Merlin", keys: color.bold(color.black(color.bgRed(` ${t("wcCtrlCOrBreak")} `))) })}
`);
    }
    // at least a second to see the message print at all
    await setTimeout(1000);
    try {
      // Issue #2993: spawn the locally-resolved haxcms-nodejs bin directly
      // (no npx/network round-trip); falls back to npx only if local
      // resolution fails.
      await spawnHaxcmsNodejs(
        optionPath,
        localHaxcmsServerEnv(process.env, {
          HAXCMS_DISABLE_JWT_CHECKS: "true",
        }),
        commandRun.options.y,
        {
          backend: commandRun.options.backend,
          quiet: commandRun.options.quiet,
        },
      );
    } catch (e) {
      // server output is already on screen, so stay quiet about ordinary
      // shutdowns; a chosen backend that can't run (#3495) must still say why
      if (e && e.code === "HAX_BACKEND_INVALID") {
        log(e.message, "error");
      }
    }
  } else if (!commandRun.options.quiet) {
    // `hax serve` is the dev server; `hax start` inside a site only shows its status
    let nextSteps =
      commandRun.here && commandRun.here.folder === process.cwd()
        ? "hax serve"
        : `cd ${project.path}/${project.name} && hax serve`;
    p.note(t("siteReadyToGo", { name: project.name }));
    p.outro(nextSteps);
  }
}

// haxtheweb/issues#3229: after an interactive `hax site <name>`, offer (never
// assume) an alias for the new site. Scripted runs (--y / --no-i) skip this;
// they can call `hax alias add` themselves.
export async function offerSiteAlias(commandRun, project) {
  if (
    commandRun.options.y ||
    commandRun.options.i === false ||
    commandRun.options.quiet ||
    !process.stdin.isTTY
  ) {
    return null;
  }
  const wanted = await p.confirm({
    message: t("aliasOfferPrompt", { name: project.name }),
    initialValue: false,
  });
  if (p.isCancel(wanted) || wanted !== true) {
    return null;
  }
  const name = await p.text({
    message: t("aliasOfferName"),
    initialValue: project.name,
    validate: (value) => {
      try {
        normalizeAliasName(value);
      } catch (e) {
        return e.message;
      }
    },
  });
  if (p.isCancel(name)) {
    return null;
  }
  const where = await p.select({
    message: t("aliasOfferWhere"),
    options: [
      { value: "user", label: t("aliasOfferUser", { file: userAliasFile() }) },
      {
        value: "project",
        label: t("aliasOfferProject", {
          file: path.join(project.path, PROJECT_ALIAS_FILE),
        }),
      },
    ],
  });
  if (p.isCancel(where)) {
    return null;
  }
  try {
    const result = addAlias({
      file:
        where === "project"
          ? path.join(project.path, PROJECT_ALIAS_FILE)
          : userAliasFile(),
      name: name,
      root: path.join(project.path, project.name),
      project: where === "project",
      overwrite: false,
    });
    p.note(
      t("aliasAdded", {
        alias: result.name,
        root: result.alias.root,
        file: result.file,
      }),
    );
    return result;
  } catch (e) {
    // an alias is a convenience; never fail site creation over it
    log(e.message, "warn");
    return null;
  }
}

export async function siteItemsOptionsList(activeHaxsite, skipId = null) {
  let items = activeHaxsite.manifest.orderTree(activeHaxsite.manifest.items);
  let optionItems = [];
  for (let i in items) {
    // ensure we remove self if operation is about page in question like parent selector
    if (items[i].id !== skipId) {
      optionItems.push({
        value: items[i].id,
        label: ` ${"-".repeat(parseInt(items[i].indent))}${items[i].title}`,
      });
    }
  }
  return optionItems;
}

export async function siteSkeletonList(asOptions = false) {
  let skeletonListResponse = await invokeRoute(
    allRoutesLib.allRoutes.system.map.get["skeletons"],
    {},
    {
      user_token: "fakeToken",
    },
  );
  let skeletons = [];
  if (
    skeletonListResponse &&
    skeletonListResponse.data &&
    Array.isArray(skeletonListResponse.data.data)
  ) {
    skeletons = skeletonListResponse.data.data;
  }
  skeletons.sort((a, b) => {
    const aPriority = Number(a.priority);
    const bPriority = Number(b.priority);
    const normalizedAPriority = Number.isFinite(aPriority) ? aPriority : 0;
    const normalizedBPriority = Number.isFinite(bPriority) ? bPriority : 0;
    if (normalizedAPriority !== normalizedBPriority) {
      return normalizedAPriority - normalizedBPriority;
    }
    const aTitle = typeof a.title === "string" ? a.title : "";
    const bTitle = typeof b.title === "string" ? b.title : "";
    return aTitle.localeCompare(bTitle);
  });
  if (!asOptions) {
    return skeletons;
  }
  let options = [];
  for (let i in skeletons) {
    const skeleton = skeletons[i];
    const machineName = skeleton.machineName
      ? skeleton.machineName
      : skeleton["machine-name"]
        ? skeleton["machine-name"]
        : null;
    if (!machineName) {
      continue;
    }
    const title = skeleton.title ? skeleton.title : machineName;
    const scope = skeleton.scope ? `(${skeleton.scope})` : "";
    options.push({
      value: machineName,
      label: `${title} ${scope}`.trim(),
    });
  }
  return options;
}

/**
 * Whether an explicitly requested theme can be used to create a site.
 * The interactive prompt only lists common themes, but a theme named on
 * purpose (e.g. --theme training-theme) is valid when it is installed at all,
 * hidden or not, matching `site:theme` and the API's createSite.
 */
export async function isValidSiteTheme(themeKey) {
  if (!themeKey || typeof themeKey !== "string") {
    return false;
  }
  if (themeKey === "custom-theme") {
    return true;
  }
  const themes = (await HAXCMS.getThemes()) || {};
  return Object.prototype.hasOwnProperty.call(themes, themeKey);
}

export async function siteThemeList(coreOnly = true, directory = null) {
  const isTruthyValue = (value) =>
    value === true || value === "true" || value === 1 || value === "1";
  const isCommonTheme = (themeKey, themeData) => {
    const hidden = isTruthyValue(themeData.hidden);
    const terrible =
      isTruthyValue(themeData.terrible) || themeKey.indexOf("terrible") === 0;
    const legacy =
      isTruthyValue(themeData.legacy) ||
      isTruthyValue(themeData.deprecated) ||
      isTruthyValue(themeData.isLegacy);
    return !(hidden || terrible || legacy);
  };
  const themes = (await HAXCMS.getThemes()) || {};
  let items = [];
  let themedItems = [];
  for (let themeKey in themes) {
    const theme = themes[themeKey];
    if (!theme) {
      continue;
    }
    if (coreOnly && !isCommonTheme(themeKey, theme)) {
      continue;
    }
    const priority = Number(theme.priority);
    themedItems.push({
      value: themeKey,
      label: theme.name ? theme.name : themeKey,
      priority: Number.isFinite(priority) ? priority : 0,
    });
  }
  themedItems.sort((a, b) => {
    if (a.priority !== b.priority) {
      return a.priority - b.priority;
    }
    return a.label.localeCompare(b.label);
  });
  for (let i in themedItems) {
    items.push({
      value: themedItems[i].value,
      label: themedItems[i].label,
    });
  }
  if (coreOnly) {
    items.push({
      value: "custom-theme",
      label: t("siteCreateCustomTheme"),
    });
    if (
      directory &&
      fs.existsSync(`${directory}/custom/custom-elements.json`)
    ) {
      try {
        const customThemeModules = JSON.parse(
          fs.readFileSync(`${directory}/custom/custom-elements.json`, "utf8"),
        ).modules;
        if (Array.isArray(customThemeModules)) {
          for (let j in customThemeModules) {
            const module = customThemeModules[j];
            if (
              module &&
              module.declarations &&
              module.declarations[0] &&
              module.declarations[0].superclass &&
              module.declarations[0].superclass.name &&
              (module.declarations[0].superclass.name === "PolarisFlexTheme" ||
                module.declarations[0].superclass.name ===
                  "HAXCMSLitElementTheme") &&
              module.declarations[0].tagName &&
              !items.some(
                (themeItem) =>
                  themeItem.value === module.declarations[0].tagName,
              )
            ) {
              items.push({
                value: module.declarations[0].tagName,
                label: module.declarations[0].name
                  ? module.declarations[0].name
                  : module.declarations[0].tagName,
              });
            }
          }
        }
      } catch {
        // best-effort: custom-elements.json parse failures just skip the extra theme options
      }
    }
  }
  return items;
}

/**
 * Build the site-level theme object for a theme switch.
 * Registry entries describe the theme only; `variables` (icon, hexCode,
 * cssVariable, image, palette, ...) are the site's own appearance settings,
 * so they carry over from the previous theme. Values the site already has
 * win over any defaults the new theme ships. Always returns `variables` so
 * backends that read `theme.variables.*` never see undefined.
 * Returns a copy so the cached theme registry is never mutated.
 */
// haxtheweb/issues#3292: switch the site theme through the appearance
// settings operation the API's PATCH /v1/site/appearance runs.
export function siteThemeRequest(siteName, themeKey) {
  return {
    site: { name: siteName },
    manifest: {
      theme: { "manifest-metadata-theme-element": themeKey },
    },
  };
}

async function setSiteThemeThroughBackend(activeHaxsite, themeKey, commandRun) {
  const cliBridge = await getHaxcmsNodejsCli();
  const resp = await cliBridge.cliBridge(
    "v1/site/appearance",
    siteThemeRequest(activeHaxsite.name, themeKey),
    "patch",
  );
  assertBackendOk(resp, t("siteUnknownTheme", { theme: themeKey }));
  if (commandRun.options.v) {
    log(resp.res.data, "silly");
  }
  return resp.res.data;
}

export function withSiteThemeVariables(nextTheme, previousTheme) {
  const next = { ...(nextTheme || {}) };
  const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);
  const themeDefaults = isObj(next.variables) ? next.variables : {};
  const siteValues =
    previousTheme && isObj(previousTheme.variables)
      ? previousTheme.variables
      : {};
  next.variables = { ...themeDefaults, ...siteValues };
  return next;
}

async function customSiteTheme(commandRun, project) {
  // pass theme name for twig templates
  project.customThemeName = commandRun.options.customThemeName
    ? commandRun.options.customThemeName
    : project.customThemeName;
  // Security (strict-names): the name becomes a file path, a JS import line in
  // custom.js and a class name in generated code. Enforce the rule here too
  // so no caller (CLI flag, prompt, programmatic) can pass ../ or quotes.
  if (
    !project.customThemeName ||
    hasNameSpecialCharacters(project.customThemeName) ||
    /[A-Z]/.test(project.customThemeName) ||
    /^\d/.test(project.customThemeName)
  ) {
    throw new Error(t("utilNameSpecialCharacters"));
  }

  // validate start and end tags for theme name
  if (
    /^custom/.test(project.customThemeName) &&
    !/^custom-/.test(project.customThemeName)
  ) {
    project.customThemeName = project.customThemeName.replace(
      /^custom/,
      "custom-",
    );
  } else if (!/^custom-/.test(project.customThemeName)) {
    project.customThemeName = `custom-${project.customThemeName}`;
  }

  if (
    /theme$/.test(project.customThemeName) &&
    !/-theme$/.test(project.customThemeName)
  ) {
    project.customThemeName = project.customThemeName.replace(
      /theme$/,
      "-theme",
    );
  } else if (!/-theme$/.test(project.customThemeName)) {
    project.customThemeName = `${project.customThemeName}-theme`;
  }

  // set camel case class name
  project.className = dashToCamel(project.customThemeName);

  // path to hax site
  let sitePath;
  if (!commandRun.options.directory) {
    sitePath = `${commandRun.options.path ? commandRun.options.path : project.path}/${commandRun.options.name ? commandRun.options.name : project.name}`;
  } else {
    // existing sites
    sitePath = commandRun.options.directory;
  }

  // path to new theme file
  const filePath = `${sitePath}/custom/src/${project.customThemeName}.js`;

  if (!project.year) {
    project.year = new Date().getFullYear();
  }

  if (!project.author) {
    try {
      let value = await runCommand("git", ["config", "user.name"]);
      project.author = value.stdout.trim();
    } catch {
      log(
        `
          git user name not configured. Run the following to do this:\n
          git config --global user.name "namehere"\n
          git config --global user.email "email@here`,
        "debug",
      );
    }
  }

  // theme template to use
  const themeTemplate = commandRun.options.customThemeTemplate
    ? commandRun.options.customThemeTemplate
    : project.customThemeTemplate;
  if (themeTemplate === "polaris-flex") {
    await fs.copyFileSync(
      `${process.mainModule.path}/templates/sitetheme/flex-theme.js`,
      `${sitePath}/custom/src/flex-theme.js`,
    );
    await fs.renameSync(`${sitePath}/custom/src/flex-theme.js`, filePath);
  } else if (themeTemplate === "polaris-sidebar") {
    await fs.copyFileSync(
      `${process.mainModule.path}/templates/sitetheme/sidebar-theme.js`,
      `${sitePath}/custom/src/sidebar-theme.js`,
    );
    await fs.renameSync(`${sitePath}/custom/src/sidebar-theme.js`, filePath);
  } else if (themeTemplate === "starter") {
    // full theme contract, marked up for `hax audit theme`
    await fs.copyFileSync(
      `${process.mainModule.path}/templates/sitetheme/starter-theme.js`,
      `${sitePath}/custom/src/starter-theme.js`,
    );
    await fs.renameSync(`${sitePath}/custom/src/starter-theme.js`, filePath);
  } else {
    // vanilla theme is default
    await fs.copyFileSync(
      `${process.mainModule.path}/templates/sitetheme/base-theme.js`,
      `${sitePath}/custom/src/base-theme.js`,
    );
    await fs.renameSync(`${sitePath}/custom/src/base-theme.js`, filePath);
  }

  try {
    // ensure we don't try to pattern rewrite image files
    if (!filePath.endsWith(".jpg") && !filePath.endsWith(".png")) {
      const ejsString = ejs.fileLoader(filePath, "utf8");
      let content = ejs.render(ejsString, project);
      // file written successfully
      fs.writeFileSync(filePath, content);
    }
  } catch (err) {
    console.error(filePath);
    console.error(err);
  }

  // import theme to custom.js
  await fs.appendFileSync(
    `${sitePath}/custom/src/custom.js`,
    `\n import "./${project.customThemeName}.js";`,
  );
  let activeHaxsite = await systemStructureContext(sitePath);

  // add theme to site.json
  let themeObj = {
    element: project.customThemeName,
    path: "./custom/build/custom.es6.js",
    name: project.className,
  };

  activeHaxsite.manifest.metadata.theme = withSiteThemeVariables(
    themeObj,
    activeHaxsite.manifest.metadata.theme,
  );
  activeHaxsite.manifest.save(false);

  // install and build theme dependencies
  // Security (strict-names, no-shell-strings): site path travels as cwd, not shell text
  const npmClient = validateNpmClient(commandRun.options.npmClient || "npm");
  const customDir = path.join(sitePath, "custom");
  await runCommand(npmClient, ["install"], { cwd: customDir });
  await runCommand(npmClient, ["run", "build"], { cwd: customDir });
  await runCommand(npmClient, ["run", "analyze"], { cwd: customDir });
}

// @fork of the hax core util for this so that we avoid api difference between real dom and parse nodejs dom
export async function nodeToHaxElement(node, eventName = "insert-element") {
  if (!node) {
    return null;
  }
  // build out the properties to send along
  let props = {};
  // support basic styles
  if (typeof node.getAttribute("style") !== typeof undefined) {
    props.style = node.getAttribute("style");
  }
  // don't set a null style
  if (props.style === null || props.style === "null") {
    delete props.style;
  }
  // test if a class exists, not everything scopes
  if (typeof node.getAttribute("class") !== typeof undefined) {
    props.class = node.getAttribute("class").replace("hax-active", "");
  }
  // test if a id exists as its a special case in attributes... of course
  if (typeof node.getAttribute("id") !== typeof undefined) {
    props.id = node.getAttribute("id");
  }
  let tmpProps;
  // weak fallback
  if (typeof tmpProps === typeof undefined) {
    tmpProps = node.__data;
  }
  // complex elements need complex support
  if (typeof tmpProps !== typeof undefined) {
    // run through attributes, though non-reflected props won't be here
    // run through props, we always defer to property values
    for (let property in tmpProps) {
      // make sure we only set things that have a value
      if (
        property !== "class" &&
        property !== "style" &&
        Object.prototype.hasOwnProperty.call(tmpProps, property) &&
        typeof node[property] !== "undefined" &&
        node[property] !== null &&
        node[property] !== ""
      ) {
        props[property] = node[property];
      }
      // special support for false boolean
      else if (node[property] === false) {
        props[property] = false;
      } else if (node[property] === true) {
        props[property] = true;
      } else if (node[property] === 0) {
        props[property] = 0;
      } else {
        // unknown prop setting / ignored
        //console.warn(node[property], property);
      }
    }
    for (let attribute in node._attrs) {
      // make sure we only set things that have a value
      if (
        typeof node._attrs[attribute] !== typeof undefined &&
        attribute !== "class" &&
        attribute !== "style" &&
        attribute !== "id" &&
        typeof node._attrs[attribute] !== "undefined" &&
        node._attrs[attribute] !== null &&
        node._attrs[attribute] !== ""
      ) {
        props[attribute] = node._attrs[attribute];
      } else if (node._attrs[attribute] === "0") {
        props[attribute] = node._attrs[attribute];
      } else {
        // note: debug here if experiencing attributes that won't bind
      }
    }
  } else {
    // much easier case, usually just in primatives
    for (let attribute in node._attrs) {
      // make sure we only set things that have a value
      if (
        typeof node._attrs[attribute] !== typeof undefined &&
        attribute !== "class" &&
        attribute !== "style" &&
        attribute !== "id" &&
        typeof node._attrs[attribute] !== "undefined" &&
        node._attrs[attribute] !== null &&
        node._attrs[attribute] !== ""
      ) {
        props[attribute] = node._attrs[attribute];
      }
    }
  }
  // support sandboxed environments which
  // will hate iframe tags but love webview
  let tag = node.tagName.toLowerCase();
  if (
    globalThis.HaxStore &&
    globalThis.HaxStore.instance &&
    globalThis.HaxStore.instance._isSandboxed &&
    tag === "iframe"
  ) {
    tag = "webview";
  }
  let slotContent = "";
  // if hax store around, allow it to get slot content of the node
  if (globalThis.HaxStore && globalThis.HaxStore.instance) {
    slotContent = await globalThis.HaxStore.instance.getHAXSlot(node);
  } else {
    // if HAX isn't around, just return the innerHTML as a string for asignment to content
    slotContent = node.innerHTML;
  }
  // support fallback on inner text if there were no nodes
  if (slotContent === "") {
    slotContent = node.innerText;
  }
  let element = {
    tag: tag,
    properties: props,
    content: slotContent,
  };
  if (eventName !== null) {
    element.eventName = eventName;
  }
  return element;
}
