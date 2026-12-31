import * as fs from "node:fs";
import * as path from "node:path";
import { createRequire } from "node:module";
import * as p from "@clack/prompts";
import color from "picocolors";
import { load as loadYaml } from "js-yaml";
import { writeData } from "../logging.js";
import { t } from "../i18n.js";
import { discoverSchemaTargets, runValidator } from "./audit-schema.js";
import {
  loadSchemaSet,
  schemaValidator,
  schemaProblems,
} from "../json-schema.js";

// `hax kit validate`: the automated checks for a file Kit, a plugin of `kind: pack` (kit-schema SPEC.md; the pack
// format belongs to the plugin spec, https://github.com/haxtheweb/haxcms-plugins). It does not re-check what HAX
// already checks: the `plugin` step is hax-plugin-validate, the same validator `hax plugin validate` runs (plugin.yaml,
// the skeleton against json-outline-schema, `choices` against skeleton-choices.schema.json, README and AGENTS.md).
// The other steps are what a Kit adds (haxtheweb/issues#3463). `hax plugin validate` runs these too when it finds a
// pack, so a HAX Commons review, an agent and CI all get the same answer. The checks only report: a person still
// reviews a Kit's purpose, content, naming and media rights.

const requireHere = createRequire(__filename);
// the CLI's own package folder (dist/lib/programs/ in the built CLI). Security (checked-files-untrusted): validators
// are looked up from here, never from the folder being checked
export const CLI_ROOT = path.resolve(__dirname, "../../..");

export const KIT_STEPS = {
  plugin: "kitStepPlugin",
  declarative: "kitStepDeclarative",
  "hax-shipped": "kitStepHaxShipped",
  license: "kitStepLicense",
  lineage: "kitStepLineage",
  secrets: "kitStepSecrets",
  skeleton: "kitStepSkeleton",
  "test-site": "kitStepTestSite",
  a11y: "kitStepA11y",
  docs: "kitStepDocs",
};

/**
 * @description Actions available for the kit command
 */
export function kitActions() {
  return [{ value: "validate", label: t("kitActionValidate") }];
}

// ---- reference data -------------------------------------------------------

/**
 * @description The plugins HAX ships: the installed spec package's optional-plugins/ and core-plugins/, or the
 * snapshot bundled with the CLI when the package has neither.
 * @returns {Set<string>}
 */
export function shippedPlugins() {
  const ids = new Set();
  try {
    const spec = path.dirname(
      requireHere.resolve("@haxtheweb/haxcms-plugin-spec/package.json"),
    );
    for (const tier of ["core-plugins", "optional-plugins"]) {
      const dir = path.join(spec, tier);
      if (!fs.existsSync(dir)) continue;
      for (const name of fs.readdirSync(dir))
        if (fs.existsSync(path.join(dir, name, "plugin.yaml"))) ids.add(name);
    }
  } catch {
    // not installed
  }
  if (!ids.size) {
    const file = path.resolve(__dirname, "../plugin-spec/shipped-plugins.json");
    for (const id of JSON.parse(fs.readFileSync(file, "utf8")).plugins)
      ids.add(id);
  }
  return ids;
}

/**
 * @description The elements and themes HAX ships (the CLI's wc-registry.json).
 * @returns {Object<string,string>}
 */
export function haxRegistry() {
  return JSON.parse(
    fs.readFileSync(path.resolve(__dirname, "../wc-registry.json"), "utf8"),
  );
}

let lineageCheck = null;
function lineageValidator() {
  if (!lineageCheck) {
    const { schemas } = loadSchemaSet(
      "@haxtheweb/kit-schema",
      ["lineage.schema.json"],
      "kit-schema",
    );
    const ajv = schemaValidator(schemas);
    const schema = schemas["lineage.schema.json"];
    lineageCheck = (value) => schemaProblems(ajv, schema, value);
  }
  return lineageCheck;
}

// The skeleton schema, for when hax-plugin-validate could not check a skeleton: the plugin spec lists
// @haxtheweb/json-outline-schema-spec only as an optional peer, so a plain install has no copy for it to use. Taken
// from the CLI's own install of that package, else the snapshot in src/lib/json-outline-schema (never from the Kit).
// Ajv is set up as the plugin spec's validator sets it up (scripts/manifest-schema.mjs), so the answer is the one
// hax-plugin-validate gives when the package is installed.
let skeletonCheck = null;
export function skeletonValidator() {
  if (!skeletonCheck) {
    const { schemas, source } = loadSchemaSet(
      "@haxtheweb/json-outline-schema-spec",
      [
        "json-outline-schema.schema.json",
        "haxcms-site.schema.json",
        "skeleton.schema.json",
      ],
      "json-outline-schema",
      "schema",
    );
    const ajv = schemaValidator(schemas, { strict: false });
    const schema = schemas["skeleton.schema.json"];
    skeletonCheck = {
      source,
      check: (value) => schemaProblems(ajv, schema, value),
    };
  }
  return skeletonCheck;
}

// hax-plugin-validate's warning when it skipped a skeleton (scripts/validate.mjs in the plugin spec)
export const skippedSkeleton = (w) =>
  /json-outline-schema-spec not installed/.test(problemText(w));

/**
 * @description HAX's own hax-site-check (haxcms-nodejs dist/lib/shared), what a HAXcms site import accepts.
 * @returns {object|null}
 */
export function loadSiteCheck() {
  try {
    return requireHere(
      "@haxtheweb/haxcms-nodejs/dist/lib/shared/hax-site-check.js",
    );
  } catch {
    return null;
  }
}

// ---- helpers --------------------------------------------------------------

/**
 * @description Every file and link in a folder, as relative paths with forward slashes. node_modules and .git are
 * listed, not entered, so the declarative step can refuse them.
 * @returns {{files: string[], links: string[], folders: string[]}}
 */
export function walkKit(dir) {
  const out = { files: [], links: [], folders: [] };
  const visit = (at) => {
    for (const e of fs.readdirSync(at, { withFileTypes: true })) {
      const full = path.join(at, e.name);
      const rel = path.relative(dir, full).split(path.sep).join("/");
      if (e.isSymbolicLink()) out.links.push(rel);
      else if (e.isDirectory()) {
        out.folders.push(rel);
        if (e.name !== "node_modules" && e.name !== ".git") visit(full);
      } else if (e.isFile()) out.files.push(rel);
    }
  };
  if (fs.existsSync(dir)) visit(dir);
  return out;
}

const isBinary = (buf) => buf.subarray(0, 8000).includes(0);

/**
 * @description One step's result. status is pass, warn, fail or todo.
 */
function step(id) {
  const r = {
    id,
    title: t(KIT_STEPS[id]),
    status: "pass",
    errors: [],
    warnings: [],
    notes: [],
  };
  const api = {
    error: (m) => r.errors.push(m),
    warn: (m) => r.warnings.push(m),
    note: (m) => r.notes.push(m),
    done: (status) => {
      r.status =
        status ||
        (r.errors.length ? "fail" : r.warnings.length ? "warn" : "pass");
      return r;
    },
  };
  return api;
}

// Licenses: SPDX ids (plugin.yaml, lineage) or HAXcms codes (site.license: by, by-sa, by-nd ...)
export const isNoDerivatives = (id) =>
  /(^|[-_ ])ND([-_ .]|$)/i.test(id) || /noderiv/i.test(id);
export const isShareAlike = (id) =>
  /(^|[-_ ])SA([-_ .]|$)/i.test(id) || /sharealike/i.test(id);
const isCopyleft = (id) => /^(A|L)?GPL-/i.test(id);
const NOT_OPEN =
  /^(UNLICENSED|proprietary|all[- ]rights[- ]reserved|none|SEE LICENSE IN .*)$/i;
// SPDX ids that allow derivatives; anything else warns
const KNOWN_OPEN =
  /^(Apache-2\.0|MIT|MIT-0|ISC|BSD-[23]-Clause|0BSD|Unlicense|CC0-1\.0|CC-BY-[1-4]\.0|CC-BY-SA-[1-4]\.0|CC-BY-NC-[1-4]\.0|CC-BY-NC-SA-[1-4]\.0|MPL-2\.0|(A|L)?GPL-[23]\.0(-only|-or-later)?|LGPL-2\.1(-only|-or-later)?)$/i;

// Keys and personal details. Each names what it found; the value is never printed.
export const SECRET_PATTERNS = [
  ["kitSecretPrivateKey", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ["kitSecretAws", /\b(AKIA|ASIA)[0-9A-Z]{16}\b/],
  [
    "kitSecretGithub",
    /\b(gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})\b/,
  ],
  ["kitSecretModelKey", /\bsk-(or-v1-|proj-|ant-)?[A-Za-z0-9_-]{20,}\b/],
  ["kitSecretSlack", /\bxox[abposr]-[A-Za-z0-9-]{10,}\b/],
  ["kitSecretGoogle", /\bAIza[0-9A-Za-z_-]{35}\b/],
  ["kitSecretStripe", /\b(sk|rk)_live_[0-9A-Za-z]{16,}\b/],
  [
    "kitSecretJwt",
    /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/,
  ],
  [
    "kitSecretAssigned",
    /\b(api[_-]?key|secret|access[_-]?token|auth[_-]?token|password|passwd)["']?\s*[:=]\s*["'][^"'\s<>{}]{12,}["']/i,
  ],
];
const EMAIL_NAME_CHARACTER = /[A-Za-z0-9._%+-]/;
const EMAIL_DOMAIN = /^([A-Za-z0-9-]+\.)+[A-Za-z]{2,}(?!\w)/;
/** Every email address in a text, read outward from each "@", so a long text without one takes no longer. */
function emailsIn(s) {
  const found = [];
  let from = 0;
  for (let at = s.indexOf("@"); at !== -1; at = s.indexOf("@", at + 1)) {
    let start = at;
    while (start > from && EMAIL_NAME_CHARACTER.test(s[start - 1])) start--;
    while (start < at && !/\w/.test(s[start])) start++;
    if (start === at) continue;
    let end = at + 1;
    while (end < s.length && /[\w.-]/.test(s[end])) end++;
    const domain = EMAIL_DOMAIN.exec(s.slice(at + 1, end));
    if (!domain) continue;
    from = at + 1 + domain[0].length;
    found.push(s.slice(start, from));
  }
  return found;
}
// RFC 2606 and 6761 names, which are never anyone's address
const RESERVED_EMAIL_DOMAIN =
  /(^|\.)(example\.(com|org|net)|example|test|invalid|localhost|local)$/i;
const PHONE =
  /(?<![\w.-])(\+\d{1,3}[ .-]?)?\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}(?![\w-]|\.\d)/g;

/**
 * @description What a text holds that a Kit may not carry: keys (by kind), email addresses and phone numbers.
 * Values are never returned, only what kind of thing was found and how many.
 * @returns {{secrets: string[], emails: number, phones: number}}
 */
export function findSecrets(text) {
  const s = String(text);
  const emails = new Set(
    emailsIn(s).filter((e) => !RESERVED_EMAIL_DOMAIN.test(e.split("@")[1])),
  );
  return {
    secrets: SECRET_PATTERNS.filter(([, re]) => re.test(s)).map(([k]) => k),
    emails: emails.size,
    phones: [...s.matchAll(PHONE)].length,
  };
}

// A text up to its last ">". A tag ends in one, so nothing is lost, and "<a <a <a" can't send a tag pattern to the end
// of the text from every "<".
const untilLastTag = (text) => text.slice(0, text.lastIndexOf(">") + 1);

// Page content a Kit may not carry: code, or a way to run code
export const CODE_IN_CONTENT = [
  ["kitWhatScript", /<script\b/i],
  // tested tag by tag, so a long page can't make the pattern backtrack
  [
    "kitWhatHandler",
    {
      test: (text) =>
        [...untilLastTag(text).matchAll(/<[a-z][^>]*>/gi)].some((m) =>
          /\son[a-z]+\s*=/i.test(m[0]),
        ),
    },
  ],
  [
    "kitWhatJsUrl",
    /(href|src|source|action|formaction|data|link|url)\s*=\s*["']?\s*(javascript|vbscript):/i,
  ],
  ["kitWhatDataHtml", /=\s*["']?\s*data:text\/html/i],
  ["kitWhatSrcdoc", /\ssrcdoc\s*=/i],
  ["kitWhatEmbed", /<(object|embed|base)\b/i],
];

/**
 * @description The kinds of code a piece of page content carries (message keys), empty when none.
 */
export function codeInContent(text) {
  const s = String(text);
  return CODE_IN_CONTENT.filter(([, re]) => re.test(s)).map(([k]) => k);
}

const CODE_FILE =
  /\.(m?js|cjs|ts|tsx|jsx|php|phtml|phar|py|rb|sh|bash|wasm|exe|dll|so|dylib)$/i;
// plugin.yaml keys that mean code, routes or permissions
const CODE_KEYS = [
  "runtimes",
  "entry",
  "openapi",
  "hooks",
  "schedules",
  "implements",
  "contracts",
  "datastores",
  "entities",
  "egress",
  "capabilities",
  "assets",
];
const VOID = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "source",
  "track",
  "wbr",
]);

/**
 * @description Custom element names (with a dash) used in some HTML.
 */
export const customTags = (html) => [
  ...new Set(
    [...String(html).matchAll(/<([a-z][a-z0-9]*-[a-z0-9-]*)[\s>/]/g)].map(
      (m) => m[1],
    ),
  ),
];

/** A text without its closed comments. */
function withoutComments(text) {
  let out = "";
  let from = 0;
  for (;;) {
    const open = text.indexOf("<!--", from);
    const close = open === -1 ? -1 : text.indexOf("-->", open + 4);
    if (close === -1) return out + text.slice(from);
    out += text.slice(from, open);
    from = close + 3;
  }
}

/**
 * @description Unbalanced tags: custom elements must close; plain HTML mismatches are reported apart.
 * @returns {{custom: string[], plain: string[]}} messages
 */
export function tagBalance(html) {
  const custom = [];
  const plain = [];
  const stack = [];
  // Strip comments until none are left, so a nested "<!-<!---->-" can't hide
  // tags from the check; a comment that never closes, or comments nested
  // deeper than anyone writes them, are reported.
  let text = String(html);
  let nested = true;
  for (let pass = 0; nested && pass < 20; pass++) {
    const stripped = withoutComments(text);
    nested = stripped !== text;
    text = stripped;
  }
  const put = (name, msg) => (name.includes("-") ? custom : plain).push(msg);
  if (nested || text.includes("<!--")) plain.push(t("kitCommentNotClosed"));
  for (const m of untilLastTag(text).matchAll(
    /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)\b[^>]*?(\/?)>/g,
  )) {
    const [, closing, rawName, selfClosing] = m;
    const name = rawName.toLowerCase();
    if (VOID.has(name) || selfClosing) continue;
    if (!closing) {
      stack.push(name);
      continue;
    }
    const at = stack.lastIndexOf(name);
    if (at === -1) {
      put(name, t("kitTagClosesNothing", { tag: name }));
      continue;
    }
    for (const open of stack.splice(at).slice(1))
      put(open, t("kitTagNotClosed", { tag: open }));
  }
  for (const open of stack) put(open, t("kitTagNotClosed", { tag: open }));
  return { custom, plain };
}

const items = (sk) =>
  sk.data && sk.data.build && Array.isArray(sk.data.build.items)
    ? sk.data.build.items
    : [];

/**
 * @description The skeleton's pages with each choice's default filled in, the way createSite fills answers
 * (HTML-escaped in content), and pages a `pages` choice leaves out by default removed with their children.
 */
export function withDefaults(skeleton) {
  const choices = Array.isArray(skeleton.choices) ? skeleton.choices : [];
  const answer = Object.fromEntries(
    choices
      .filter((c) => c && typeof c.id === "string")
      .map((c) => [c.id, c.default === undefined ? "" : c.default]),
  );
  const esc = (s) =>
    String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  const fill = (s, html) =>
    s.replace(/\{\{\s*choices\.([A-Za-z0-9]+)\s*\}\}/g, (m, id) =>
      Object.prototype.hasOwnProperty.call(answer, id)
        ? html
          ? esc(answer[id])
          : String(answer[id])
        : m,
    );
  let list = items({ data: skeleton }).map((it) => ({
    ...it,
    title: fill(String(it.title || ""), false),
    content: fill(String(it.content || ""), true),
  }));
  for (const c of choices.filter(
    (x) => x && x.type === "pages" && Array.isArray(x.default),
  )) {
    const picked = new Set(c.default);
    const offered = new Set(
      (Array.isArray(c.options) ? c.options : []).map((o) => o && o.value),
    );
    const dropped = new Set(
      list
        .filter((it) => offered.has(it.id) && !picked.has(it.id))
        .map((it) => it.id),
    );
    let grew = true;
    while (grew) {
      grew = false;
      for (const it of list)
        if (!dropped.has(it.id) && dropped.has(it.parent)) {
          dropped.add(it.id);
          grew = true;
        }
    }
    list = list.filter((it) => !dropped.has(it.id));
  }
  return list;
}

// ---- the steps ------------------------------------------------------------

/**
 * @description Read a pack folder: its files, plugin.yaml and skeletons. Nothing in it is run.
 */
export function readPack(dir) {
  const walked = walkKit(dir);
  const pack = {
    dir,
    ...walked,
    manifest: null,
    manifestError: null,
    skeletons: [],
  };
  try {
    pack.manifest = loadYaml(
      fs.readFileSync(path.join(dir, "plugin.yaml"), "utf8"),
    );
  } catch (e) {
    pack.manifestError = e.message;
  }
  for (const f of pack.files.filter((n) =>
    /^registries\/skeletons\/[^/]+\.json$/.test(n),
  )) {
    try {
      pack.skeletons.push({
        file: f,
        data: JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")),
      });
    } catch (e) {
      pack.skeletons.push({ file: f, error: e.message });
    }
  }
  return pack;
}

const problemText = (e) =>
  typeof e === "string"
    ? e
    : `${e.path && e.path !== "/" ? `${e.path}: ` : ""}${e.message}`;

function pluginStep(report) {
  const r = step("plugin");
  if (!report) {
    r.error(t("kitPluginNoReport"));
    return r.done();
  }
  for (const e of report.errors || []) r.error(problemText(e));
  // a skipped skeleton is checked in the skeleton step instead, so it is a note here, not a warning
  for (const w of report.warnings || [])
    if (skippedSkeleton(w)) r.note(problemText(w));
    else r.warn(problemText(w));
  for (const n of report.notes || []) r.note(problemText(n));
  return r.done();
}

function declarativeStep(pack) {
  const r = step("declarative");
  const m = pack.manifest || {};
  if (m.kind !== "pack")
    r.error(t("kitNotPack", { kind: JSON.stringify(m.kind) }));
  for (const key of CODE_KEYS)
    if (m[key] !== undefined) r.error(t("kitCodeKey", { key }));
  for (const folder of ["src", "frontend", "node_modules"])
    if (pack.folders.includes(folder)) r.error(t("kitCodeFolder", { folder }));
  for (const f of pack.folders.filter((n) => /(^|\/)node_modules$/.test(n)))
    if (f !== "node_modules") r.error(t("kitCodeFolder", { folder: f }));
  for (const f of pack.links) r.error(t("kitLink", { file: f }));
  for (const f of pack.files.filter((n) => CODE_FILE.test(n)))
    r.error(t("kitCodeFile", { file: f }));
  for (const sk of pack.skeletons) {
    const build = (sk.data && sk.data.build) || {};
    if (build.siteFiles !== undefined)
      r.error(t("kitSiteFiles", { file: sk.file }));
    for (const it of items(sk))
      for (const what of codeInContent(it.content || ""))
        r.error(
          t("kitCodeInPage", { file: sk.file, slug: it.slug, what: t(what) }),
        );
  }
  // any other markup the pack ships (docs in .md are prose and may name the rules)
  for (const f of pack.files.filter((n) => /\.(html?|svg|xml|ya?ml)$/i.test(n)))
    for (const what of codeInContent(
      fs.readFileSync(path.join(pack.dir, f), "utf8"),
    ))
      r.error(t("kitCodeInFile", { file: f, what: t(what) }));
  return r.done();
}

function haxShippedStep(pack, shipped, registry) {
  const r = step("hax-shipped");
  const m = pack.manifest || {};
  const named = (ref) =>
    String(typeof ref === "string" ? ref : (ref && ref.id) || "").split("@")[0];
  const check = (id, where) => {
    if (id && id !== m.id && !shipped.has(id))
      r.error(t("kitPluginNotShipped", { where, id }));
  };
  for (const key of ["dependencies", "suggests", "testDependencies"])
    for (const ref of Array.isArray(m[key]) ? m[key] : [])
      check(named(ref), `plugin.yaml ${key}`);
  for (const sk of pack.skeletons) {
    const site = (sk.data && sk.data.site) || {};
    for (const id of Array.isArray(site.plugins) ? site.plugins : [])
      check(named(id), `${sk.file} site.plugins`);
    if (site.theme && !Object.hasOwn(registry, site.theme))
      r.error(t("kitThemeNotShipped", { file: sk.file, theme: site.theme }));
    const used = new Set();
    for (const it of items(sk))
      for (const tag of customTags(it.content || "")) used.add(tag);
    for (const tag of [...used].sort())
      if (!Object.hasOwn(registry, tag))
        r.error(t("kitElementNotShipped", { file: sk.file, tag }));
    if (used.size)
      r.note(
        t("kitElementsUsed", {
          file: sk.file,
          tags: [...used].sort().join(", "),
        }),
      );
    // embedded pages run on their own origin, in a frame: listed for the person reviewing
    const origins = new Set();
    for (const it of items(sk))
      for (const mm of String(it.content || "").matchAll(
        /<iframe-loader[^>]*\ssource="(https?:\/\/[^/"]+)/g,
      ))
        origins.add(mm[1]);
    if (origins.size)
      r.note(
        t("kitEmbeds", { file: sk.file, origins: [...origins].join(", ") }),
      );
  }
  r.note(
    t("kitShippedCounts", {
      plugins: shipped.size,
      elements: Object.keys(registry).length,
    }),
  );
  return r.done();
}

function licenseStep(pack, lineage) {
  const r = step("license");
  const m = pack.manifest || {};
  const id = typeof m.license === "string" ? m.license.trim() : "";
  if (!id) r.error(t("kitLicenseMissing"));
  else if (NOT_OPEN.test(id)) r.error(t("kitLicenseClosed", { id }));
  else if (isNoDerivatives(id)) r.error(t("kitLicenseNoDerivs", { id }));
  else {
    if (isShareAlike(id) || isCopyleft(id))
      r.warn(t("kitLicenseShareAlike", { id }));
    if (!KNOWN_OPEN.test(id)) r.warn(t("kitLicenseUnknown", { id }));
  }
  if (!pack.files.some((f) => /^(LICEN[CS]E|COPYING)(\.(md|txt))?$/i.test(f)))
    r.warn(t("kitLicenseNoFile"));
  const last = Array.isArray(lineage) && lineage.length ? lineage.at(-1) : null;
  if (last && last.license && id && last.license.id !== id)
    r.error(t("kitLicenseLineageDiffers", { id, lineage: last.license.id }));
  for (const sk of pack.skeletons) {
    const site = (sk.data && sk.data.site) || {};
    // the site's own license is the author's choice; ND there is fine (#3463)
    if (typeof site.license === "string" && site.license)
      r.note(t("kitSiteLicense", { file: sk.file, license: site.license }));
  }
  return r.done();
}

function lineageStep(pack) {
  const r = step("lineage");
  const file = path.join(pack.dir, "lineage.json");
  if (!pack.files.includes("lineage.json")) {
    r.error(t("kitLineageMissing"));
    return { result: r.done(), lineage: null };
  }
  let lineage;
  try {
    lineage = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    r.error(t("kitLineageInvalid", { problem: e.message }));
    return { result: r.done(), lineage: null };
  }
  const problems = lineageValidator()(lineage);
  if (problems.length) {
    for (const problem of problems)
      r.error(t("kitLineageInvalid", { problem }));
    return { result: r.done(), lineage: null };
  }
  // kit-schema SPEC.md, Rules a lineage keeps
  if (lineage[0].modified !== false) r.error(t("kitLineageFirstModified"));
  lineage.forEach((e, i) => {
    if (isNoDerivatives(e.license.id) && i < lineage.length - 1)
      r.error(t("kitLineageAfterNoDerivs", { index: i, id: e.license.id }));
    if (isShareAlike(e.license.id))
      r.warn(t("kitLineageShareAlike", { index: i, id: e.license.id }));
  });
  r.note(
    t("kitLineageNote", {
      count: lineage.length,
      title: lineage.at(-1).title,
      id: lineage.at(-1).license.id,
    }),
  );
  return { result: r.done(), lineage };
}

function secretsStep(pack) {
  const r = step("secrets");
  for (const f of pack.files) {
    const buf = fs.readFileSync(path.join(pack.dir, f));
    if (isBinary(buf)) {
      r.note(t("kitSecretBinary", { file: f }));
      continue;
    }
    const found = findSecrets(buf.toString("utf8"));
    for (const what of found.secrets)
      r.error(t("kitSecretFound", { file: f, what: t(what) }));
    if (found.emails)
      r.error(t("kitSecretEmail", { file: f, count: found.emails }));
    if (found.phones)
      r.error(t("kitSecretPhone", { file: f, count: found.phones }));
  }
  return r.done();
}

function skeletonStep(pack, report) {
  const r = step("skeleton");
  if (!pack.skeletons.length) r.error(t("kitSkeletonNone"));
  // hax-plugin-validate only warns when it could not check a skeleton against json-outline-schema; then the CLI
  // checks it here, so the step works from a plain install
  const unchecked =
    !report || ((report && report.warnings) || []).some(skippedSkeleton);
  const schema = unchecked ? skeletonValidator() : null;
  if (schema)
    r.note(
      t("kitSkeletonCheckedHere", {
        source: t(
          schema.source === "package"
            ? "kitSkeletonSourcePackage"
            : "kitSkeletonSourceSnapshot",
        ),
      }),
    );
  for (const sk of pack.skeletons) {
    if (sk.error) {
      r.error(t("kitSkeletonUnreadable", { file: sk.file, message: sk.error }));
      continue;
    }
    if (schema)
      for (const problem of schema.check(sk.data))
        r.error(t("kitSkeletonInvalid", { file: sk.file, problem }));
    const list = items(sk);
    if (!list.length) r.error(t("kitSkeletonEmpty", { file: sk.file }));
    const ids = new Set();
    const slugs = new Set();
    for (const it of list) {
      if (ids.has(it.id))
        r.error(t("kitSkeletonDuplicateId", { file: sk.file, id: it.id }));
      if (slugs.has(it.slug))
        r.error(
          t("kitSkeletonDuplicateSlug", { file: sk.file, slug: it.slug }),
        );
      ids.add(it.id);
      slugs.add(it.slug);
      if (typeof it.slug === "string" && it.slug.startsWith("x/"))
        r.error(t("kitSkeletonReservedSlug", { file: sk.file, slug: it.slug }));
    }
    for (const it of list)
      if (it.parent !== null && it.parent !== undefined && !ids.has(it.parent))
        r.error(t("kitSkeletonOrphan", { file: sk.file, slug: it.slug }));
    // {{choices.<id>}} must name a choice the skeleton asks (createSite would leave it as text)
    const asked = new Set(
      (Array.isArray(sk.data.choices) ? sk.data.choices : []).map(
        (c) => c && c.id,
      ),
    );
    for (const mm of JSON.stringify(sk.data).matchAll(
      /\{\{\s*choices\.([A-Za-z0-9]+)\s*\}\}/g,
    ))
      if (!asked.has(mm[1]))
        r.error(t("kitSkeletonUnknownChoice", { file: sk.file, id: mm[1] }));
    r.note(
      t("kitSkeletonNote", {
        file: sk.file,
        pages: list.length,
        choices: asked.size,
      }),
    );
  }
  return r.done();
}

function testSiteStep(pack, siteCheck) {
  const r = step("test-site");
  if (!siteCheck || typeof siteCheck.checkHaxSite !== "function") {
    r.error(t("kitTestSiteNoChecker"));
    return r.done();
  }
  r.note(t("kitTestSiteNote"));
  for (const sk of pack.skeletons.filter(
    (s) => s.data && typeof s.data === "object",
  )) {
    const list = withDefaults(sk.data);
    const site = sk.data.site || {};
    const meta = sk.data.meta || {};
    const siteJson = {
      id: "00000000-0000-4000-8000-000000000000",
      title: meta.useCaseTitle || meta.name || "kit-test-site",
      author: "",
      description: site.description || "",
      license: site.license || "by",
      metadata: {
        site: { name: "kit-test-site", settings: site.settings || {} },
        theme: { element: site.theme || "", variables: {} },
        node: { fields: {} },
      },
      items: list.map((it) => ({
        id: it.id,
        indent: Number(it.indent) || 0,
        location: `pages/${it.id}/index.html`,
        slug: it.slug,
        order: Number(it.order) || 0,
        parent: it.parent === undefined ? null : it.parent,
        title: it.title,
        description: "",
        metadata: it.metadata || {},
      })),
    };
    const files = ["site.json", ...siteJson.items.map((it) => it.location)];
    const checked = siteCheck.checkHaxSite({
      siteJson: JSON.stringify(siteJson),
      files,
      zipBytes: 1,
    });
    for (const pr of checked.problems || []) {
      const msg = t("kitTestSiteProblem", {
        file: sk.file,
        code: pr.code,
        where: pr.path ? ` (${pr.path})` : "",
        message: pr.message,
      });
      if (pr.severity === "error") r.error(msg);
      else r.warn(msg);
    }
    const slugs = new Set(list.map((it) => it.slug));
    for (const it of list) {
      if (!it.content.trim())
        r.warn(t("kitTestSiteEmptyPage", { file: sk.file, slug: it.slug }));
      const { custom, plain } = tagBalance(it.content);
      for (const problem of custom)
        r.error(t("kitTestSiteTag", { file: sk.file, slug: it.slug, problem }));
      for (const problem of plain)
        r.warn(t("kitTestSiteTag", { file: sk.file, slug: it.slug, problem }));
      for (const mm of it.content.matchAll(
        /\s(?:href|link)="([^"#?]+)[^"]*"/g,
      )) {
        if (/^([a-z][a-z0-9+.-]*:|\/\/|files\/)/i.test(mm[1])) continue;
        if (!slugs.has(mm[1].replace(/^\.?\//, "")))
          r.warn(
            t("kitTestSiteLink", { file: sk.file, slug: it.slug, link: mm[1] }),
          );
      }
    }
    r.note(t("kitTestSitePages", { file: sk.file, count: list.length }));
  }
  return r.done();
}

function a11yStep() {
  const r = step("a11y");
  // the declarative step refuses front-end code, so hax-plugin-check's axe layer never has anything to run on
  r.note(t("kitA11yTodo"));
  return r.done("todo");
}

function docsStep(pack) {
  const r = step("docs");
  const m = pack.manifest || {};
  const docs = (m.docs && typeof m.docs === "object" && m.docs) || {};
  const want = [
    typeof docs.readme === "string" ? docs.readme : "README.md",
    typeof docs.agents === "string" ? docs.agents : "AGENTS.md",
    "CHANGELOG.md",
  ];
  for (const f of want)
    if (!pack.files.includes(f)) r.error(t("kitDocMissing", { file: f }));
  return r.done();
}

/**
 * @description Every Kit step for one pack folder.
 * @param dir the pack folder
 * @param report its hax-plugin-validate report (from runValidator), or null when there is none
 * @param deps injectable reference data (tests): shipped, registry, siteCheck
 * @returns {{dir: string, ok: boolean, steps: object[]}}
 */
export function checkKit(dir, report, deps = {}) {
  const pack = readPack(path.resolve(dir));
  const shipped = deps.shipped || shippedPlugins();
  const registry = deps.registry || haxRegistry();
  const siteCheck =
    deps.siteCheck !== undefined ? deps.siteCheck : loadSiteCheck();
  const steps = [pluginStep(report)];
  if (pack.manifestError || !pack.manifest) {
    // hax-plugin-validate reports the parse error; nothing else can be read
    return { dir: pack.dir, ok: false, steps };
  }
  steps.push(declarativeStep(pack), haxShippedStep(pack, shipped, registry));
  const { result: lin, lineage } = lineageStep(pack);
  steps.push(
    licenseStep(pack, lineage),
    lin,
    secretsStep(pack),
    skeletonStep(pack, report),
    testSiteStep(pack, siteCheck),
    a11yStep(),
    docsStep(pack),
  );
  return { dir: pack.dir, ok: steps.every((s) => s.status !== "fail"), steps };
}

/**
 * @description Is this plugin folder a file Kit (plugin.yaml says kind: pack)?
 */
export function isPack(dir) {
  try {
    const m = loadYaml(fs.readFileSync(path.join(dir, "plugin.yaml"), "utf8"));
    return !!m && m.kind === "pack";
  } catch {
    return false;
  }
}

/**
 * @description The folders `hax kit validate` checks: the given folder when it holds a plugin.yaml (whatever its
 * kind, so a plugin given by name is told it is not a Kit), otherwise every pack under it (fixtures under test/tests
 * are skipped, as in hax audit schema).
 */
export function kitValidateTargets(target) {
  let full = path.resolve(target || process.cwd());
  if (fs.existsSync(full) && fs.statSync(full).isFile())
    full = path.dirname(full);
  if (fs.existsSync(path.join(full, "plugin.yaml"))) return [full];
  if (!fs.existsSync(full)) return [];
  return discoverSchemaTargets(full)
    .plugin.map((f) => path.dirname(f))
    .filter(isPack);
}

/**
 * @description Find a folder's report among hax-plugin-validate's reports (each names its plugin.yaml or folder).
 */
export function reportFor(reports, dir) {
  // compared as real paths: the validator may name /private/tmp for /tmp
  const real = (x) => {
    try {
      return fs.realpathSync(x);
    } catch {
      return path.resolve(x);
    }
  };
  const want = real(dir);
  return (
    (reports || []).find(
      (r) =>
        r &&
        typeof r.file === "string" &&
        (real(r.file) === want || real(path.dirname(r.file)) === want),
    ) || null
  );
}

/**
 * @description Pass or fail for one Kit's report: a failed step fails it, and with --strict so does a warning.
 */
export function kitPasses(kit, strict) {
  return kit.steps.every(
    (s) => s.status !== "fail" && (!strict || s.status !== "warn"),
  );
}

/**
 * @description Print one Kit's steps the way `hax plugin validate` prints a plugin.
 */
export function printKitSteps(kit) {
  for (const s of kit.steps) {
    const line = `  ${s.status.padEnd(4)}  ${s.id}: ${s.title}`;
    p.log.message(
      s.status === "fail"
        ? color.red(line)
        : s.status === "warn"
          ? color.yellow(line)
          : color.dim(line),
    );
    for (const e of s.errors) p.log.message(color.red(`    ✖ ${e}`));
    for (const w of s.warnings) p.log.message(color.yellow(`    ⚠ ${w}`));
  }
}

/**
 * @description `hax kit validate [path]`: run the Kit checks on a pack folder, or every pack under a folder. Exit
 * code 1 when a Kit fails (or, with --strict, has warnings). It only reports; nothing it prints approves a Kit.
 * @param commandRun CLI state; arguments.name or options.path picks the folder, options.format json prints the report
 * @param deps injectable validator runner and reference data (tests)
 * @returns {Promise<{valid: boolean, kits: object[]}>}
 */
export async function validateKits(commandRun, deps = {}) {
  const run = deps.runValidator || runValidator;
  const o = commandRun.options || {};
  const target = (commandRun.arguments && commandRun.arguments.name) || o.path;
  const dirs = kitValidateTargets(target);
  if (!dirs.length)
    throw new Error(
      t("kitValidateNone", { path: path.resolve(target || process.cwd()) }),
    );
  // Security (checked-files-untrusted): the plugin validator is found from the CLI's own install (or the pinned npx
  // fallback), never from the folder being checked, so a Kit can't bring the code that checks it
  const result = await run("plugin", dirs, {
    root: CLI_ROOT,
    ownFolder: true,
    assumeYes: !!o.y,
  });
  if (!result.ok) throw new Error(result.error);
  const kits = dirs.map((dir) => {
    const kit = checkKit(dir, reportFor(result.reports, dir), deps);
    return { ...kit, valid: kitPasses(kit, !!o.strict) };
  });
  const valid = kits.every((k) => k.valid);
  if (!valid) process.exitCode = 1;
  if (o.format === "json" || o.format === "yaml") {
    writeData(
      JSON.stringify(
        {
          valid,
          strict: !!o.strict,
          via: result.via,
          kits: kits.map(({ dir, valid, steps }) => ({ dir, valid, steps })),
        },
        null,
        2,
      ),
    );
    return { valid, kits };
  }
  for (const kit of kits) {
    const where = path.relative(process.cwd(), kit.dir) || kit.dir;
    const warned = kit.steps.some((s) => s.status === "warn");
    if (!kit.valid) p.log.error(where);
    else if (warned) p.log.warn(where);
    else p.log.success(where);
    printKitSteps(kit);
  }
  const bad = kits.filter((k) => !k.valid).length;
  if (bad)
    p.outro(
      color.red(t("kitValidateInvalid", { count: bad, total: kits.length })),
    );
  else p.outro(t("kitValidateValid", { count: kits.length }));
  return { valid, kits };
}

/**
 * @description Entry point for `hax kit [action]`.
 */
export async function kitCommandDetected(commandRun) {
  const action =
    (commandRun.arguments && commandRun.arguments.action) || "validate";
  if (action === "validate") return validateKits(commandRun);
  throw new Error(t("kitUnknownAction", { action }));
}
