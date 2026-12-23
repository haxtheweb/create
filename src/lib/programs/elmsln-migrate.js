// `hax elmsln-migrate` (haxtheweb/issues#3533): the temporary fixing half of
// the ELMS:LN retirement, ported from the hax_media_localize.py migration
// script. Remove it with `hax elmsln-audit` once the deployments are retired.
//
//   hax elmsln-migrate --hosts "*.aanda.psu.edu,aanda.psu.edu"            # dry run, this site
//   hax elmsln-migrate --hosts "..." --all --sites-in /var/www/sites --apply
//
// A dry run (the default) changes nothing and never contacts the old hosts
// unless --check is passed. --apply brings files into each site and fixes
// links. Every change goes through this CLI's own site actions
// (site:files-upload, site:search-replace, node:edit), run as a child
// process in the site folder, so uploads get HAXcms's normal checks (file
// name cleanup, allowed types, size limit, collision-safe renames, HTML
// sanitizing) and each change lands in the site's git history. It never
// writes a site file directly. Safe to re-run: what was fixed no longer
// matches, and a file already in the site is reused, not uploaded again.
//
// Files come from --local-root first (the old server's files folder mounted
// read-only on this machine, mapped as host[/path]=folder, so only the files
// a site still uses are copied and the rest stay behind to be archived),
// then --staging (a folder laid out <host>/<path>, e.g. a targeted rsync
// from the old server), then over HTTP unless --no-download is set.
//
// --only images,documents,... limits a run to those kinds of files and
// changes nothing else, so a course can be moved in stages and each stage
// checked before the next. --format html writes a review page with the old
// and new address of every changed page and file (--sites-base makes the
// new addresses clickable) and every file that could not be brought in.
//
// Ported: files (1, 4), node/N links (2), H5P embeds (3), malformed links
// and missing local files (5), reading boxes (6), root-relative paths made
// absolute. Not ported yet, reported for a person instead: interact
// timelines, map embeds, rewriting other old page links, and the script's
// media optimizing (faststart, image scaling, PDF linearizing).

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import { t } from "../i18n.js";
import {
  EXT_GROUP,
  FILE_ATTRS,
  NODE_RE,
  NON_LINK_ATTRS,
  ONE_ATTR_RE,
  PAGE_EXTS,
  UNSUPPORTED_EXTS,
  UPLOAD_GROUPS,
  URL_RE,
  extOf,
  findSites,
  hasElmslnMetadata,
  hostMatches,
  isElmsEmbedPath,
  isRootRelative,
  isSiteDir,
  malformedFix,
  malformedReason,
  pageFiles,
  parseHosts,
  cleanMatch,
} from "./elmsln-audit.js";

export class ElmslnMigrateError extends Error {}
class DownloadError extends Error {}

// report categories, in report order
export const MIGRATE_CATEGORIES = [
  "site",
  "files",
  "root_relative",
  "missing_local",
  "unsupported",
  "node_links",
  "page_links",
  "embeds",
  "malformed",
  "readings",
  "site_json",
];
const CATEGORY_LABEL = {
  site: "elmslnMigCatSite",
  files: "elmslnMigCatFiles",
  root_relative: "elmslnMigCatRootRelative",
  missing_local: "elmslnMigCatMissing",
  unsupported: "elmslnMigCatUnsupported",
  node_links: "elmslnMigCatNodeLinks",
  page_links: "elmslnMigCatPageLinks",
  embeds: "elmslnMigCatEmbeds",
  malformed: "elmslnMigCatMalformed",
  readings: "elmslnMigCatReadings",
  site_json: "elmslnMigCatSiteJson",
};
const REASON_LABEL = {
  "second-address": "elmslnMigReasonSecondAddress",
  "broken-scheme": "elmslnMigReasonBrokenScheme",
  "query-not-address": "elmslnMigReasonQuery",
  spaces: "elmslnMigReasonSpaces",
};
// site:search-replace refuses longer search text
const SEARCH_MAX = 256;

// ---------------------------------------------------------------------------
// small helpers
// ---------------------------------------------------------------------------

const NAMED_ENTITIES = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

/** html.unescape for the entities page text actually holds */
export function htmlUnescape(value) {
  return String(value).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, name) => {
    if (name[0] === "#") {
      const code =
        name[1].toLowerCase() === "x"
          ? parseInt(name.substring(2), 16)
          : parseInt(name.substring(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000
        ? String.fromCodePoint(code)
        : m;
    }
    const v = NAMED_ENTITIES[name.toLowerCase()];
    return v === undefined ? m : v;
  });
}

// text only, for comparing and labels: strip tags until none are left
// (a single pass can leave "<scr<b>ipt" as "<script"), then any stray "<"
function stripTags(value) {
  let text = String(value);
  let prev;
  do {
    prev = text;
    text = text.replace(/<[^<>]*>/g, "");
  } while (text !== prev);
  return text.replace(/</g, "");
}

/** an address as it can be requested: entities decoded, // given https: */
export function urlForDownload(raw) {
  const u = htmlUnescape(raw);
  return u.startsWith("//") ? `https:${u}` : u;
}

/** the extension of a URL's path, lower case, or "" */
export function urlExtension(url) {
  try {
    return extOf(decodeURIComponent(new URL(url).pathname));
  } catch {
    return extOf(String(url).split(/[?#]/)[0]);
  }
}

function hostOf(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

/** The ELMS:LN node id in a stored id or location: node/123, item-123, 123 */
export function nodeIdOf(value) {
  const v = String(value).trim();
  const m = /(?:node|getNodeContent)\/(\d+)/.exec(v);
  if (m) {
    return m[1];
  }
  const whole = /^(?:item-|node-)?(\d+)$/.exec(v);
  return whole ? whole[1] : null;
}

/** a URL path or stored location, normalized for comparison */
export function tail(p) {
  let v = "";
  try {
    v = decodeURIComponent(p || "");
  } catch {
    v = String(p || "");
  }
  v = v
    .trim()
    .replace(/^\/+|\/+$/g, "")
    .toLowerCase();
  if (v.startsWith("pages/")) {
    v = v.substring(6);
  }
  v = v.replace(/\/index\.(?:html?|php)$/, "").replace(/\.(?:html?|php)$/, "");
  return v === "index" ? "" : v;
}

function siteName(site) {
  return path.basename(path.resolve(site));
}

function readSiteJson(site) {
  return JSON.parse(fs.readFileSync(path.join(site, "site.json"), "utf8"));
}

function elmslnMeta(item) {
  const el = item && item.metadata && item.metadata.elmsln;
  return el && typeof el === "object" ? el : {};
}

/**
 * The course's name on the old system, which can differ from the site
 * folder (arth112-root-s is arth112): the first path segment of the ELMS:LN
 * source addresses the importer saved, else the folder name up to a dash.
 */
export function courseName(site, siteJson = null) {
  const counts = new Map();
  let sj = siteJson;
  try {
    sj = sj || readSiteJson(site);
  } catch {
    sj = { items: [] };
  }
  for (const it of sj.items || []) {
    const loc = elmslnMeta(it).location;
    if (typeof loc === "string" && loc.startsWith("http")) {
      try {
        const seg = new URL(loc).pathname.replace(/^\/+/, "").split("/")[0];
        if (seg) {
          counts.set(seg, (counts.get(seg) || 0) + 1);
        }
      } catch {
        // not an address
      }
    }
  }
  if (counts.size > 0) {
    return [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
  }
  return siteName(site).split("-")[0];
}

/**
 * Every page of every site being processed: its slug, the ELMS:LN node id
 * it came from, and the other keys an old address could end in.
 */
export function buildPageIndex(sites) {
  const index = [];
  for (const site of sites) {
    let sj;
    try {
      sj = readSiteJson(site);
    } catch {
      continue;
    }
    const names = new Set([siteName(site).toLowerCase()]);
    const metaName = sj.metadata && sj.metadata.site && sj.metadata.site.name;
    if (typeof metaName === "string" && metaName) {
      names.add(metaName.toLowerCase());
    }
    names.add(courseName(site, sj).toLowerCase());
    const items = [];
    const nodes = new Map();
    for (const it of sj.items || []) {
      if (!it || typeof it !== "object") {
        continue;
      }
      const slug = String(it.slug || "").replace(/^\/+|\/+$/g, "");
      if (!slug) {
        continue;
      }
      const keys = new Set([tail(slug)]);
      const el = elmslnMeta(it);
      for (const k of ["location", "id"]) {
        const v = el[k];
        if (typeof v === "string" && v.trim()) {
          keys.add(tail(v));
          const nid = nodeIdOf(v);
          if (nid && !nodes.has(nid)) {
            nodes.set(nid, slug);
          }
        }
      }
      keys.delete("");
      items.push({ slug, title: it.title || "", keys });
    }
    index.push({
      site,
      names,
      keys: new Set([...names].map(courseKey)),
      items,
      nodes,
    });
  }
  return index;
}

function linkTo(targetSite, slug, thisSite, sitesBase) {
  if (targetSite === thisSite) {
    return { link: slug || "./" };
  }
  if (!sitesBase) {
    return { link: "", why: "other-site", site: siteName(targetSite) };
  }
  const base = `${sitesBase.replace(/\/+$/, "")}/${siteName(targetSite)}`;
  return { link: slug ? `${base}/${slug}` : `${base}/` };
}

/**
 * A course name compared loosely: lower case, leading zeros dropped from its
 * number, so the old system's art030 matches a site folder named art0030.
 */
export function courseKey(name) {
  return String(name || "")
    .toLowerCase()
    .replace(/(^|\D)0+(?=\d)/g, "$1");
}

/** Where node/N now lives: in the course the link names, else its own site. */
export function resolveNode(link, thisSite, index, sitesBase = "") {
  let target = null;
  if (link.course) {
    target =
      index.find((e) => e.names.has(link.course)) ||
      index.find((e) => e.keys && e.keys.has(courseKey(link.course))) ||
      null;
    if (!target) {
      return { link: "", why: "other-course", course: link.course };
    }
  } else {
    target = index.find((e) => e.site === thisSite) || null;
  }
  const slug = target && target.nodes.get(link.nid);
  if (!slug) {
    return { link: "", why: "no-node", nid: link.nid };
  }
  const to = linkTo(target.site, slug, thisSite, sitesBase);
  if (to.link && link.rest.startsWith("#")) {
    to.link += link.rest;
  }
  return to;
}

/** A page an old page address most likely became, for the report only. */
export function suggestLink(urlKey, thisSite, index, sitesBase = "") {
  let p = "";
  try {
    p = tail(new URL(urlKey).pathname);
  } catch {
    return { link: "" };
  }
  const segs = p ? p.split("/") : [];
  let matches = [];
  for (const entry of index) {
    const isName = (seg) =>
      entry.names.has(seg) || (entry.keys && entry.keys.has(courseKey(seg)));
    const named = segs.some(isName);
    if (segs.length > 0 && isName(segs[segs.length - 1])) {
      matches.push({ named, entry, slug: "" });
      continue;
    }
    for (const it of entry.items) {
      if ([...it.keys].some((k) => p === k || p.endsWith(`/${k}`))) {
        matches.push({ named, entry, slug: it.slug });
      }
    }
  }
  const named = matches.filter((m) => m.named);
  if (named.length > 0) {
    matches = named;
  }
  const distinct = new Set(matches.map((m) => `${m.entry.site}|${m.slug}`));
  if (distinct.size !== 1) {
    return { link: "" };
  }
  return linkTo(matches[0].entry.site, matches[0].slug, thisSite, sitesBase);
}

// ---------------------------------------------------------------------------
// reading boxes -> DDD reading lists (convert_readings in the script)
// ---------------------------------------------------------------------------

const TAG_SRC = "<(\\/?)([a-zA-Z][a-zA-Z0-9-]*)\\b[^>]*?(\\/?)>";
const VOID = new Set(
  "br hr img input meta link source track wbr col area embed param".split(" "),
);
const BOX_RE = /<div\b[^>]*\bclass="([^"]*\btextbook_box\b[^"]*)"[^>]*>/gi;
const EMPTY_P_RE = /<p\b[^>]*>(?:\s|&nbsp;|<br\b[^>]*>)*<\/p>/gi;

/** [start, end] of the closing tag matching the element opened at start */
export function matchClose(text, start, tag) {
  const re = new RegExp(TAG_SRC, "g");
  re.lastIndex = start;
  let depth = 0;
  let m;
  while ((m = re.exec(text)) !== null) {
    const name = m[2].toLowerCase();
    if (name !== tag || VOID.has(name) || m[3]) {
      continue;
    }
    depth += m[1] ? -1 : 1;
    if (depth === 0) {
      return [m.index, m.index + m[0].length];
    }
  }
  return null;
}

function tagAt(text, pos) {
  const re = new RegExp(TAG_SRC, "y");
  re.lastIndex = pos;
  return re.exec(text);
}

/** top-level children of a fragment [tag, start, end], or null on loose text */
function topLevel(inner) {
  const out = [];
  let pos = 0;
  for (;;) {
    const rest = inner.substring(pos);
    const stripped = rest.replace(/^\s+/, "");
    if (!stripped) {
      return out;
    }
    pos += rest.length - stripped.length;
    if (inner.startsWith("<!--", pos)) {
      const end = inner.indexOf("-->", pos);
      if (end === -1) {
        return null;
      }
      pos = end + 3;
      continue;
    }
    const m = tagAt(inner, pos);
    if (!m || m[1]) {
      return null;
    }
    const tag = m[2].toLowerCase();
    if (VOID.has(tag) || m[3]) {
      out.push([tag, pos, pos + m[0].length]);
      pos += m[0].length;
      continue;
    }
    const close = matchClose(inner, pos, tag);
    if (!close) {
      return null;
    }
    out.push([tag, pos, close[1]]);
    pos = close[1];
  }
}

function addAttr(openTag, name, value) {
  const m = /^<([a-zA-Z0-9]+)/.exec(openTag);
  return `<${m[1]} ${name}="${value}"${openTag.substring(m[0].length)}`;
}

/**
 * ELMS:LN reading boxes become the DDD reading list. Returns
 * { text, results }: one result per box, status "auto" (converted in text)
 * or "person", with kind, heading and reason (a message key or null).
 */
export function convertReadings(text) {
  const results = [];
  const out = [];
  let pos = 0;
  BOX_RE.lastIndex = 0;
  let m;
  while ((m = BOX_RE.exec(text)) !== null) {
    if (m.index < pos) {
      continue;
    }
    const close = matchClose(text, m.index, "div");
    if (!close) {
      continue;
    }
    const classes = m[1].split(/\s+/);
    const kind = classes.includes("textbook_box_required")
      ? "reading-required"
      : classes.includes("textbook_box_optional")
        ? "reading-optional"
        : null;
    let inner = text
      .substring(m.index + m[0].length, close[0])
      .replace(EMPTY_P_RE, "");
    let kids = topLevel(inner);
    let heading = "";
    let reason = null;
    if (kind === null) {
      reason = { key: "elmslnMigReadingUnknown", vars: { classes: m[1] } };
    } else if (kids === null) {
      reason = { key: "elmslnMigReadingLoose" };
    } else {
      const tags = kids.map((k) => k[0]);
      if (tags.length === 0 || !/^h[2-6]$/.test(tags[0])) {
        reason = { key: "elmslnMigReadingNoHeading" };
      } else if (
        !["ol", "ul"].includes(tags[tags.length - 1]) ||
        tags.slice(1, -1).some((tg) => tg !== "p")
      ) {
        reason = { key: "elmslnMigReadingMore" };
      }
    }
    if (kids && kids.length > 0 && /^h[2-6]$/.test(kids[0][0])) {
      heading = stripTags(inner.substring(kids[0][1], kids[0][2])).trim();
    }
    let hOpen = null;
    let lOpen = null;
    let h = null;
    let lst = null;
    if (reason === null) {
      h = kids[0];
      lst = kids[kids.length - 1];
      hOpen = tagAt(inner, h[1]);
      lOpen = tagAt(inner, lst[1]);
      if (lOpen[0].includes("data-design-treatment")) {
        reason = { key: "elmslnMigReadingTreated" };
      }
    }
    if (reason) {
      results.push({
        status: "person",
        kind: kind || "unknown",
        heading,
        reason,
      });
      continue;
    }
    // "OptionalA fun site to explore!": the label with list text pasted into
    // it; keep just the label
    let trimmed = null;
    const hClose = inner.lastIndexOf("<", h[2] - 1);
    const hText = inner.substring(hOpen.index + hOpen[0].length, hClose);
    const lab = /^\s*(Optional|Required)(?=\S)([\s\S]+)$/.exec(
      htmlUnescape(hText),
    );
    if (
      lab &&
      !hText.includes("<") &&
      htmlUnescape(stripTags(inner.substring(h[2]))).includes(lab[2].trim())
    ) {
      inner =
        inner.substring(0, hOpen.index + hOpen[0].length) +
        lab[1] +
        inner.substring(hClose);
      trimmed = lab[1];
      heading = lab[1];
      kids = topLevel(inner);
      h = kids[0];
      lst = kids[kids.length - 1];
      hOpen = tagAt(inner, h[1]);
      lOpen = tagAt(inner, lst[1]);
    }
    let newH = hOpen[0];
    if (!newH.includes("data-instructional-action")) {
      newH = addAttr(newH, "data-instructional-action", "read");
    }
    const newL = addAttr(lOpen[0], "data-design-treatment", kind);
    const hStart = hOpen.index;
    const lStart = lOpen.index;
    const newInner =
      inner.substring(0, hStart) +
      newH +
      inner.substring(hStart + hOpen[0].length, lStart) +
      newL +
      inner.substring(lStart + lOpen[0].length);
    out.push(text.substring(pos, m.index));
    out.push(newInner.trim());
    pos = close[1];
    results.push({
      status: "auto",
      kind,
      heading,
      intro: kids.length > 2 ? kids.length - 2 : 0,
      trimmed,
      reason: null,
    });
  }
  out.push(text.substring(pos));
  return { text: out.join(""), results };
}

// ---------------------------------------------------------------------------
// files: content sniffing, hashing, staging, download
// ---------------------------------------------------------------------------

const SNIFF_SAME_KIND = [
  new Set(["jpg", "jpeg", "png", "gif", "webp"]),
  new Set(["mp4", "mov", "webm"]),
];

/** the extension a file's first bytes say it is, or "" when unsure */
export function sniffExt(buf) {
  const b = Buffer.from(buf).subarray(0, 32);
  const at = (i, bytes) => bytes.every((v, k) => b[i + k] === v);
  if (at(0, [0xff, 0xd8, 0xff])) return "jpg";
  if (at(0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "png";
  const ascii = b.toString("latin1");
  if (ascii.startsWith("GIF87a") || ascii.startsWith("GIF89a")) return "gif";
  if (ascii.startsWith("RIFF") && ascii.substring(8, 12) === "WEBP")
    return "webp";
  if (at(0, [0x1a, 0x45, 0xdf, 0xa3])) return "webm";
  if (ascii.substring(4, 8) === "ftyp")
    return ascii.substring(8, 12) === "qt  " ? "mov" : "mp4";
  return "";
}

/**
 * When the content is another type of the same kind than the name says (a
 * JPEG named .png), rename so HAXcms accepts it. Returns { file, ext, from }.
 */
function fixExtension(file, ext) {
  const head = Buffer.alloc(32);
  const fd = fs.openSync(file, "r");
  try {
    fs.readSync(fd, head, 0, 32, 0);
  } finally {
    fs.closeSync(fd);
  }
  const real = sniffExt(head);
  if (
    !real ||
    !ext ||
    real === ext ||
    (["jpg", "jpeg"].includes(real) && ["jpg", "jpeg"].includes(ext))
  ) {
    return { file, ext, from: null };
  }
  if (!SNIFF_SAME_KIND.some((k) => k.has(real) && k.has(ext))) {
    return { file, ext, from: null };
  }
  const renamed = file.toLowerCase().endsWith(`.${ext}`)
    ? `${file.substring(0, file.length - ext.length - 1)}.${real}`
    : `${file}.${real}`;
  fs.renameSync(file, renamed);
  return { file: renamed, ext: real, from: ext };
}

function fileHash(file) {
  return crypto
    .createHash("sha256")
    .update(fs.readFileSync(file))
    .digest("hex");
}

/**
 * A download name with only letters, digits, dots, dashes and underscores:
 * this CLI refuses --source paths with shell characters.
 */
export function safeFileName(url) {
  let base = "download";
  try {
    base =
      path.posix.basename(decodeURIComponent(new URL(url).pathname)) || base;
  } catch {
    // keep the default
  }
  const dot = base.lastIndexOf(".");
  let stem = dot > 0 ? base.substring(0, dot) : base;
  let ext = dot > 0 ? base.substring(dot + 1) : "";
  stem =
    stem.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[-._]+|[-._]+$/g, "") ||
    "download";
  ext = ext.replace(/[^A-Za-z0-9]+/g, "").toLowerCase();
  return stem.substring(0, 120) + (ext ? `.${ext}` : "");
}

/**
 * --local-root: "host[/path]=folder" entries, comma separated. A file at
 * https://host/path/rest is read from folder/rest. The longest path wins.
 */
export function parseLocalRoots(value, cwd = process.cwd()) {
  const roots = [];
  for (const part of String(value || "")
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean)) {
    const eq = part.indexOf("=");
    if (eq < 1) {
      throw new ElmslnMigrateError(t("elmslnMigBadLocalRoot", { entry: part }));
    }
    const spec = part
      .substring(0, eq)
      .trim()
      .replace(/^https?:\/\//i, "");
    const folder = path.resolve(cwd, part.substring(eq + 1).trim());
    const slash = spec.indexOf("/");
    const host = (slash < 0 ? spec : spec.substring(0, slash)).toLowerCase();
    const prefix = (slash < 0 ? "" : spec.substring(slash))
      .replace(/\/+$/, "")
      .replace(/\/{2,}/g, "/");
    if (!host || !/^[a-z0-9.-]+(?::\d+)?$/.test(host)) {
      throw new ElmslnMigrateError(t("elmslnMigBadLocalRoot", { entry: part }));
    }
    if (!fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) {
      throw new ElmslnMigrateError(t("elmslnAuditNoFolder", { path: folder }));
    }
    roots.push({ host, prefix, folder, real: fs.realpathSync(folder) });
  }
  return roots.sort((a, b) => b.prefix.length - a.prefix.length);
}

/**
 * Where a URL's file is under a --local-root folder, or null. Never a path
 * outside the folder, even through a link inside it.
 */
export function localRootPath(roots, url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  let p = u.pathname;
  try {
    p = decodeURIComponent(p);
  } catch {
    // keep it encoded
  }
  p = path.posix.normalize(`/${p}`);
  const host = u.host.toLowerCase();
  for (const r of roots || []) {
    if (r.host !== host && r.host !== u.hostname.toLowerCase()) continue;
    if (r.prefix && p !== r.prefix && !p.startsWith(`${r.prefix}/`)) continue;
    const rest = p.substring(r.prefix.length);
    const full = path.resolve(r.folder, `.${path.posix.normalize(`/${rest}`)}`);
    if (!full.startsWith(r.folder + path.sep)) continue;
    if (!fs.existsSync(full)) continue;
    let real;
    try {
      real = fs.realpathSync(full);
    } catch {
      continue;
    }
    if (!real.startsWith(r.real + path.sep)) continue;
    if (!fs.statSync(real).isFile()) continue;
    return real;
  }
  return null;
}

/** where a URL's file would sit in a --staging folder laid out <host>/<path> */
export function stagingPath(staging, url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  let p = u.pathname;
  try {
    p = decodeURIComponent(p);
  } catch {
    // keep it encoded
  }
  const root = path.resolve(staging);
  const full = path.resolve(
    root,
    u.hostname,
    `.${path.posix.normalize(`/${p}`)}`,
  );
  return full.startsWith(root + path.sep) ? full : null;
}

/**
 * Parse CSV text (RFC 4180: quoted fields, doubled quotes, CRLF or LF) into
 * rows of strings.
 */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  const src = String(text).replace(/^\uFEFF/, "");
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        field += c;
      }
    } else if (c === '"') {
      quoted = true;
    } else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += c;
    }
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.length > 1 || r[0] !== "");
}

/** the forms an address can take in a page, for looking it up in a --key */
export function keyForms(url) {
  const out = new Set();
  const base = htmlUnescape(String(url || "").trim())
    .replace(/#.*$/, "")
    .replace(/^\/\//, "https://")
    .replace(/^http:\/\//i, "https://");
  if (!base) return [];
  out.add(base);
  let decoded = base;
  try {
    decoded = decodeURI(base);
  } catch {
    // keep it as it is
  }
  out.add(decoded);
  try {
    out.add(encodeURI(decoded));
  } catch {
    // a lone surrogate: skip this form
  }
  return [...out];
}

/** a key's local path (files/<host>/<path>) as the address it was copied from */
function keyPathUrl(rel) {
  const m = /^files\/([^/]+)\/(.+)$/.exec(rel);
  return m ? encodeURI(`https://${m[1]}/${m[2]}`) : "";
}

/**
 * --key: the key.csv written by the ELMS:LN media collection script
 * (migrationmedia.py). Each row maps an old address, as pages hold it, to the
 * files already copied under the key's folder (files/<host>/<path>), with
 * what an embed held (a player, an image, H5P). Only rows marked ready, with
 * every file present, are used; anything else falls back to the usual order.
 * Paths stay inside the key's folder.
 */
export function readMediaKey(file) {
  const dir = path.resolve(path.dirname(file));
  const rows = parseCsv(fs.readFileSync(file, "utf8"));
  const head = rows.shift() || [];
  const col = (name) => head.indexOf(name);
  const need = ["old_url", "local_paths", "ready"];
  if (need.some((n) => col(n) === -1)) {
    throw new ElmslnMigrateError(t("elmslnMigBadKey", { file }));
  }
  const index = new Map();
  let usable = 0;
  for (const r of rows) {
    if ((r[col("ready")] || "").trim() !== "yes") continue;
    // local paths are space separated and may hold spaces themselves; every
    // one starts with files/
    const rels = (r[col("local_paths")] || "")
      .split(/\s+(?=files\/)/)
      .map((x) => x.trim())
      .filter(Boolean);
    const files = [];
    for (const rel of rels) {
      const abs = path.resolve(dir, rel);
      if (!abs.startsWith(dir + path.sep) || !fs.existsSync(abs)) {
        files.length = 0;
        break;
      }
      files.push({ path: abs, url: keyPathUrl(rel) });
    }
    if (files.length === 0) continue;
    const entry = {
      files,
      kind: col("kind") === -1 ? "" : r[col("kind")] || "",
      elements: col("elements") === -1 ? "" : r[col("elements")] || "",
    };
    usable++;
    for (const f of keyForms(r[col("old_url")])) index.set(f, entry);
    // the copied files answer to their own addresses too
    for (const f of files) {
      for (const form of keyForms(f.url)) {
        if (!index.has(form)) index.set(form, { files: [f], kind: "file" });
      }
    }
  }
  return { dir, index, usable };
}

/** a --key entry for an address, or null */
export function keyEntry(key, url) {
  if (!key) return null;
  for (const f of keyForms(url)) {
    const e = key.index.get(f);
    if (e) return e;
  }
  return null;
}

const KEY_MEDIA = new Set([
  "mp4",
  "m4v",
  "mov",
  "webm",
  "mp3",
  "m4a",
  "wav",
  "ogg",
  "aac",
  "flac",
]);

/**
 * What an ELMS:LN media embed held, from a --key instead of the old server:
 * { url } for an H5P package, { video } for a player, or null when the key
 * has nothing usable (an image embed stays for a person: its alt text is
 * not in the key).
 */
export function embedFromKey(key, embedUrl) {
  const e = keyEntry(key, embedUrl);
  if (!e) return null;
  const ext = (f) => extOf(f.url).toLowerCase();
  const h5p = e.files.find((f) => ext(f) === "h5p");
  if (h5p) return { url: h5p.url, fromKey: true };
  const media = e.files.find((f) => KEY_MEDIA.has(ext(f)));
  if (media) {
    const track = e.files.find((f) => ext(f) === "vtt");
    return {
      video: {
        source: media.url,
        track: track ? track.url : "",
        thumbnailSrc: "",
      },
      base: media.url,
      fromKey: true,
    };
  }
  return null;
}

// redirects followed by hand, so every hop can be checked against --hosts
const MAX_REDIRECTS = 5;

/**
 * Security (elmsln-hosts-only): one GET that only ever talks to the old hosts
 * the operator named with --hosts. fetch() would follow a redirect anywhere;
 * here each hop is http(s) and on those hosts, or the request stops.
 */
export async function fetchOnHosts(url, options, fetchImpl = fetch) {
  const hosts = options.hosts || [];
  let current = new URL(url).href;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const parsed = new URL(current);
    if (
      !["http:", "https:"].includes(parsed.protocol) ||
      !hostMatches(hostOf(current), hosts)
    ) {
      throw new DownloadError(t("elmslnMigNotOnHosts", { url: current }));
    }
    const res = await fetchImpl(current, {
      signal: AbortSignal.timeout(options.timeoutMs),
      headers: { "user-agent": "hax-elmsln-migrate" },
      redirect: "manual",
    });
    const location =
      res.status >= 300 && res.status < 400 && res.status !== 304
        ? res.headers.get("location")
        : null;
    if (!location) {
      return { res, url: current };
    }
    // the body of a redirect is never read
    await res.body?.cancel().catch(() => {});
    current = new URL(location, current).href;
  }
  throw new DownloadError(
    t("elmslnMigUnreachable", { reason: "too many redirects" }),
  );
}

async function downloadOne(url, dest, options) {
  const retries = options.retries ?? 2;
  let last = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    let out = null;
    try {
      const { res, url: finalUrl } = await fetchOnHosts(url, options);
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        const err = new DownloadError(
          t("elmslnMigHttpStatus", { code: res.status }),
        );
        if ([401, 403, 404, 410].includes(res.status)) {
          throw err;
        }
        last = err;
        continue;
      }
      const ctype = (res.headers.get("content-type") || "").toLowerCase();
      if (ctype.includes("text/html")) {
        await res.body?.cancel().catch(() => {});
        throw new DownloadError(t("elmslnMigGotHtml", { url: finalUrl }));
      }
      const length = Number(res.headers.get("content-length") || 0);
      if (length > options.maxBytes) {
        await res.body?.cancel().catch(() => {});
        throw new DownloadError(t("elmslnMigOverMax"));
      }
      // written as it arrives: a file near --max-mb is never held in memory
      out = fs.openSync(dest, "w", 0o600);
      let total = 0;
      for await (const chunk of res.body) {
        total += chunk.length;
        if (total > options.maxBytes) {
          throw new DownloadError(t("elmslnMigOverMax"));
        }
        fs.writeSync(out, chunk);
      }
      fs.closeSync(out);
      out = null;
      if (total === 0) {
        fs.rmSync(dest, { force: true });
        throw new DownloadError(t("elmslnMigEmpty"));
      }
      return total;
    } catch (e) {
      if (out !== null) {
        fs.closeSync(out);
        fs.rmSync(dest, { force: true });
      }
      if (e instanceof DownloadError) {
        throw e;
      }
      last = new DownloadError(
        t("elmslnMigUnreachable", { reason: e.message }),
      );
    }
  }
  throw last;
}

/** get a file into workdir: --local-root, then --staging, else download */
async function fetchFile(urls, workdir, options) {
  let last = null;
  for (const url of urls) {
    const keyed = keyEntry(options.key, url);
    if (keyed && keyed.files.length > 0) {
      const f = keyed.files[0];
      const size = fs.statSync(f.path).size;
      if (size > options.maxBytes) {
        last = new DownloadError(t("elmslnMigOverMax"));
        continue;
      }
      if (size > 0) {
        const dest = path.join(workdir, safeFileName(f.url || url));
        fs.copyFileSync(f.path, dest);
        // the key's file may have another name than the old address (a
        // PageSpeed .webp that was really a .jpg): check against its own
        return { file: dest, from: "key", ext: urlExtension(f.url || url) };
      }
    }
    const dest = path.join(workdir, safeFileName(url));
    const local = localRootPath(options.localRoots, url);
    if (local) {
      const size = fs.statSync(local).size;
      if (size > options.maxBytes) {
        last = new DownloadError(t("elmslnMigOverMax"));
        continue;
      }
      if (size === 0) {
        last = new DownloadError(t("elmslnMigEmpty"));
        continue;
      }
      fs.copyFileSync(local, dest);
      return { file: dest, from: "local" };
    }
    if (options.staging) {
      const staged = stagingPath(options.staging, url);
      if (staged && fs.existsSync(staged) && fs.statSync(staged).isFile()) {
        fs.copyFileSync(staged, dest);
        return { file: dest, from: "staging" };
      }
    }
    if (options.noDownload) {
      last = new DownloadError(
        t(
          options.localRoots && options.localRoots.length > 0
            ? "elmslnMigNotLocal"
            : "elmslnMigNotStaged",
        ),
      );
      continue;
    }
    try {
      await downloadOne(url, dest, options);
      return { file: dest, from: "download" };
    } catch (e) {
      last = e;
    }
  }
  throw last || new DownloadError(t("elmslnMigNotStaged"));
}

// an embed page is read up to this many bytes; the rest is not downloaded
const TEXT_MAX_BYTES = 4 * 1024 * 1024;

async function fetchText(url, options) {
  const { res, url: finalUrl } = await fetchOnHosts(url, {
    ...options,
    timeoutMs: Math.min(options.timeoutMs, 60000),
  });
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new Error(t("elmslnMigHttpStatus", { code: res.status }));
  }
  const chunks = [];
  let total = 0;
  if (res.body) {
    for await (const chunk of res.body) {
      const room = TEXT_MAX_BYTES - total;
      if (chunk.length >= room) {
        chunks.push(chunk.subarray(0, room));
        total += room;
        await res.body.cancel().catch(() => {});
        break;
      }
      chunks.push(chunk);
      total += chunk.length;
    }
  }
  const body = Buffer.concat(chunks.map((c) => Buffer.from(c))).toString(
    "utf8",
  );
  return { body, url: finalUrl };
}

/**
 * For an ELMS:LN media embed that holds H5P, the address of its .h5p
 * package: the entity_iframe page frames /h5p/embed/<node>, whose
 * H5PIntegration data has an exportUrl. Returns { url } or { reason }.
 */
/** the quoted address around the first "h5p/embed/<n>" in a page, or null */
export function h5pEmbedAddress(body) {
  let at = body.indexOf("h5p/embed/");
  while (at !== -1) {
    const open = Math.max(body.lastIndexOf('"', at), body.lastIndexOf("'", at));
    const quote = body[open];
    const close = open === -1 ? -1 : body.indexOf(quote, at);
    if (open !== -1 && close !== -1 && close - open < 2048) {
      const value = body.substring(open + 1, close);
      if (/h5p\/embed\/\d+/.test(value) && !/[\s<>]/.test(value)) {
        return value;
      }
    }
    at = body.indexOf("h5p/embed/", at + 10);
  }
  return null;
}

/**
 * For an ELMS:LN media embed that holds H5P, the address of its .h5p
 * package: the entity_iframe page frames /h5p/embed/<node>, whose
 * H5PIntegration data has an exportUrl. Only addresses on the old hosts are
 * followed. Returns { url } or { reason }.
 */
/**
 * The video-player an ELMS:LN media embed draws (its video, audio and
 * external-video types all render HAX's own <video-player>), as
 * { source, track, thumbnailSrc }, or null. Audio carries its captions in a
 * single-quoted tracks='[{"src":...}]' attribute.
 */
export function parseVideoPlayer(body) {
  const m = /<video-player\b([^>]{0,8192})>/i.exec(String(body || ""));
  if (!m) {
    return null;
  }
  const attrs = {};
  for (const a of m[1].matchAll(
    /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g,
  )) {
    attrs[a[1].toLowerCase()] = htmlUnescape(a[2] !== undefined ? a[2] : a[3]);
  }
  let track = attrs.track || "";
  if (!track && attrs.tracks) {
    try {
      const list = JSON.parse(attrs.tracks);
      const first = Array.isArray(list) ? list.find((x) => x && x.src) : null;
      track = first ? String(first.src) : "";
    } catch {
      track = "";
    }
  }
  const out = {
    source: (attrs.source || "").trim(),
    track: track.trim(),
    thumbnailSrc: (attrs["thumbnail-src"] || "").trim(),
  };
  return out.source ? out : null;
}

/**
 * What an ELMS:LN media embed holds: { url } for an H5P package,
 * { video } for a video-player, else { reason }. Only addresses on the old
 * hosts are followed.
 */
export async function inspectEmbed(embedUrl, options) {
  const found = await h5pExportFor(embedUrl, options);
  if (found.notH5p && found.body) {
    const video = parseVideoPlayer(found.body);
    if (video) {
      return { video, base: found.base };
    }
  }
  delete found.body;
  return found;
}

export async function h5pExportFor(embedUrl, options) {
  const onHosts = (u) => hostMatches(hostOf(u), options.hosts || []);
  if (!onHosts(embedUrl)) {
    return { reason: t("elmslnMigNotOnHosts", { url: embedUrl }) };
  }
  let pages;
  try {
    pages = [await fetchText(embedUrl, options)];
  } catch (e) {
    return { reason: t("elmslnMigEmbedUnreachable", { reason: e.message }) };
  }
  const inner = h5pEmbedAddress(pages[0].body);
  if (inner) {
    let innerUrl = "";
    try {
      innerUrl = new URL(htmlUnescape(inner), pages[0].url).href;
    } catch {
      return { reason: t("elmslnMigH5pNoExport") };
    }
    if (!onHosts(innerUrl)) {
      return { reason: t("elmslnMigNotOnHosts", { url: innerUrl }) };
    }
    try {
      pages.push(await fetchText(innerUrl, options));
    } catch (e) {
      return { reason: t("elmslnMigEmbedUnreachable", { reason: e.message }) };
    }
  } else if (!pages[0].body.toLowerCase().includes("h5p")) {
    return {
      reason: t("elmslnMigNotH5p"),
      notH5p: true,
      body: pages[0].body,
      base: pages[0].url,
    };
  }
  for (const pg of pages) {
    for (const em of pg.body.matchAll(/"exportUrl"\s*:\s*"([^"]{1,2048})"/g)) {
      const raw = em[1].replace(/\\\//g, "/");
      let url = "";
      try {
        url = new URL(raw, pg.url).href;
      } catch {
        continue;
      }
      if (onHosts(url)) {
        return { url };
      }
      return { reason: t("elmslnMigNotOnHosts", { url }) };
    }
  }
  return { reason: t("elmslnMigH5pNoExport") };
}

// ---------------------------------------------------------------------------
// this CLI, run as a child process in a site folder
// ---------------------------------------------------------------------------

function findDeep(data, pick) {
  if (Array.isArray(data)) {
    for (const v of data) {
      const r = findDeep(v, pick);
      if (r !== undefined) return r;
    }
  } else if (data && typeof data === "object") {
    const r = pick(data);
    if (r !== undefined) return r;
    for (const v of Object.values(data)) {
      const d = findDeep(v, pick);
      if (d !== undefined) return d;
    }
  }
  return undefined;
}

function responseMessage(data, stderr) {
  const msg = findDeep(data, (d) =>
    typeof d.message === "string" ? d.message : undefined,
  );
  const lines = String(stderr || "")
    .trim()
    .split("\n");
  return msg || lines[lines.length - 1] || "";
}

/** `hax site <args>` in a site folder, --format json; returns the parsed data */
export function runSiteAction(site, args, cliEntry, timeoutMs = 1800000) {
  const proc = spawnSync(
    process.execPath,
    [cliEntry, "site", ...args, "--y", "--no-i", "--quiet", "--format", "json"],
    {
      cwd: site,
      encoding: "utf8",
      timeout: timeoutMs,
      maxBuffer: 64 * 1024 * 1024,
      env: { ...process.env, HAX_LANG: "en" },
    },
  );
  let data = null;
  const out = String(proc.stdout || "");
  const start = out.indexOf("{");
  if (start !== -1) {
    try {
      data = JSON.parse(out.substring(start));
    } catch {
      data = null;
    }
  }
  const status = findDeep(data, (d) =>
    typeof d.status === "number" ? d.status : undefined,
  );
  return {
    ok: proc.status === 0 && (status === undefined || status === 200),
    data,
    message: responseMessage(data, proc.stderr),
  };
}

function makeSiteOps(site, cliEntry) {
  return {
    upload(file, folder) {
      const r = runSiteAction(
        site,
        ["site:files-upload", "--source", file, "--target-path", folder],
        cliEntry,
      );
      const saved = findDeep(r.data, (d) =>
        d.file && typeof d.file.path === "string" ? d.file.path : undefined,
      );
      if (!r.ok || !saved) {
        throw new Error(t("elmslnMigUploadRefused", { message: r.message }));
      }
      return saved;
    },
    // literal, case-sensitive search and replace across the site's pages
    replace(search, replacement) {
      const r = runSiteAction(
        site,
        [
          "site:search-replace",
          "--search",
          search,
          "--replace",
          replacement,
          "--search-case-sensitive",
          "--confirm",
        ],
        cliEntry,
      );
      if (!r.ok) {
        if (/not found|no match/i.test(r.message)) {
          return false;
        }
        throw new Error(t("elmslnMigReplaceFailed", { message: r.message }));
      }
      return true;
    },
    // an exact attribute value, quotes included, so part of a longer address never changes
    replaceAttr(raw, value) {
      return this.replace(`="${raw}"`, `="${value}"`);
    },
    editPage(itemId, html) {
      if (!itemId) {
        throw new Error(t("elmslnMigNotInSiteJson"));
      }
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hax-elmsln-page-"));
      const file = path.join(dir, "page.html");
      try {
        fs.writeFileSync(file, html);
        const r = runSiteAction(
          site,
          [
            "node:edit",
            "--item-id",
            itemId,
            "--content",
            file,
            "--content-format",
            "html",
          ],
          cliEntry,
        );
        if (!r.ok) {
          throw new Error(t("elmslnMigSaveFailed", { message: r.message }));
        }
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}

// ---------------------------------------------------------------------------
// scanning (scan_site in the script, keeping raw values for exact rewrites)
// ---------------------------------------------------------------------------

function mapFileIn(src) {
  const s = htmlUnescape(src || "").trim();
  const cands = [s];
  try {
    for (const v of new URL(
      s.startsWith("//") ? `https:${s}` : s,
    ).searchParams.values()) {
      cands.push(v);
    }
  } catch {
    // not an address
  }
  return cands.some((c) => /\.km[lz]$/i.test(c.trim().split(/[?#]/)[0]));
}

/** What one site holds that the migration can act on. Reads only. */
export function scanSite(site, options) {
  const hosts = options.hosts;
  const rootHost = (options.rootHost || "").replace(/\/+$/, "");
  const scan = {
    media: new Map(),
    unsupported: new Map(),
    nodeLinks: new Map(),
    links: new Map(),
    embeds: [],
    malformed: new Map(),
    missing: new Map(),
    rootRel: new Map(),
    readings: new Map(),
    pageItems: new Map(),
    pageSlugs: new Map(),
    outside: [],
    hidden: 0,
  };
  const addTo = (map, key, init) => {
    if (!map.has(key)) map.set(key, init());
    return map.get(key);
  };
  const addMedia = (url, page, { plain, attr, origin = "absolute" }) => {
    const ext = urlExtension(url);
    const folder = EXT_GROUP[ext];
    if (!folder) {
      return false;
    }
    const e = addTo(scan.media, url, () => ({
      plain: new Set(),
      attr: new Set(),
      pages: new Set(),
      origins: new Set(),
      folder,
      alts: [],
    }));
    if (plain) e.plain.add(plain);
    if (attr) e.attr.add(attr);
    e.pages.add(page);
    e.origins.add(origin);
    return true;
  };
  let sj = { items: [] };
  try {
    sj = readSiteJson(site);
  } catch {
    // reported by the caller when site.json can't be read
  }
  for (const it of sj.items || []) {
    if (it && it.location && it.id) {
      scan.pageItems.set(path.posix.normalize(it.location), it.id);
      scan.pageSlugs.set(path.posix.normalize(it.location), it.slug || it.id);
    }
  }
  for (const file of pageFiles(site)) {
    const page = path.relative(site, file).split(path.sep).join("/");
    const text = fs.readFileSync(file, "utf8");
    if (!options.noReadings) {
      const { results } = convertReadings(text);
      if (results.length > 0) {
        scan.readings.set(page, results);
      }
    }
    for (const m of text.matchAll(/<iframe\b[^>]*?\ssrc="([^"]+)"/gi)) {
      const src = htmlUnescape(m[1]);
      const rootRel = isRootRelative(src);
      if (rootRel && !isElmsEmbedPath(src)) {
        // a site's own path (a PDF in an iframe): not an ELMS embed; the
        // attribute pass reports it as root-relative
        continue;
      }
      const url = rootRel && rootHost ? rootHost + src : urlForDownload(src);
      if (src.includes("entity_iframe") || hostMatches(hostOf(url), hosts)) {
        scan.embeds.push({ page, raw: m[1], src, url });
      }
    }
    for (const m of text.matchAll(URL_RE)) {
      const raw = cleanMatch(m[0]);
      const url = urlForDownload(raw);
      if (!hostMatches(hostOf(url), hosts)) {
        continue;
      }
      if (
        !addMedia(url, page, { plain: raw }) &&
        UNSUPPORTED_EXTS.has(urlExtension(url))
      ) {
        addTo(scan.unsupported, url, () => new Set()).add(page);
      }
    }
    for (const m of text.matchAll(ONE_ATTR_RE)) {
      const name = m[1].toLowerCase();
      const raw = m[2];
      if (NON_LINK_ATTRS.has(name) || name.startsWith("aria-") || !raw.trim()) {
        continue;
      }
      const value = htmlUnescape(raw);
      if (name === "href") {
        const nm = NODE_RE.exec(value);
        if (nm && (!nm[1] || hostMatches(nm[1].split(":")[0], hosts))) {
          addTo(scan.nodeLinks, raw, () => ({
            course: (nm[2] || "").toLowerCase(),
            nid: nm[3],
            rest: nm[4] || "",
            pages: new Set(),
          })).pages.add(page);
          continue;
        }
      }
      if (isRootRelative(value)) {
        const url = rootHost ? rootHost + value : "";
        if (
          url &&
          !addMedia(url, page, { attr: raw, origin: "root-relative" }) &&
          UNSUPPORTED_EXTS.has(urlExtension(url))
        ) {
          addTo(scan.unsupported, url, () => new Set()).add(page);
        }
        addTo(scan.rootRel, raw, () => ({ url, pages: new Set() })).pages.add(
          page,
        );
        continue;
      }
      if (/^(?:\.\/)?files\//.test(value) && FILE_ATTRS.has(name)) {
        let rel = value.split(/[?#]/)[0].replace(/^\.\//, "");
        try {
          rel = decodeURIComponent(rel);
        } catch {
          // keep it as written
        }
        const full = path.resolve(site, rel);
        if (
          full.startsWith(path.resolve(site) + path.sep) &&
          !fs.existsSync(full)
        ) {
          addTo(scan.missing, raw, () => ({
            pages: new Set(),
            oldUrl: null,
          })).pages.add(page);
        }
        continue;
      }
      if (name === "href" || name === "src") {
        const reason = malformedReason(raw);
        if (reason) {
          addTo(scan.malformed, raw, () => ({
            reason,
            fix: malformedFix(raw),
            pages: new Set(),
          })).pages.add(page);
          continue;
        }
      }
      if (name === "href" && /^(?:https?:)?\/\//i.test(value)) {
        const url = urlForDownload(value);
        if (!hostMatches(hostOf(url), hosts)) {
          continue;
        }
        const ext = urlExtension(url);
        if (ext && !PAGE_EXTS.has(ext)) {
          continue;
        }
        const key = url.split("#")[0];
        const e = addTo(scan.links, key, () => ({
          raw: new Set(),
          pages: new Set(),
        }));
        e.raw.add(raw);
        e.pages.add(page);
      }
    }
  }
  // missing local files: look where this course kept its files on the old
  // system, learned from its own links to files, then --old-files-url
  if (scan.missing.size > 0) {
    const bases = new Map();
    for (const u of [...scan.media.keys(), ...scan.unsupported.keys()]) {
      const b = /^(https?:\/\/[^/]+\/.*?\/files\/)/.exec(u);
      if (b) bases.set(b[1], (bases.get(b[1]) || 0) + 1);
    }
    const course = courseName(site, sj);
    for (const [raw, e] of scan.missing) {
      let p = htmlUnescape(raw)
        .split(/[?#]/)[0]
        .replace(/^(?:\.\/)?files\//, "");
      try {
        p = decodeURIComponent(p);
      } catch {
        // keep it as written
      }
      const quoted = p.split("/").map(encodeURIComponent).join("/");
      const guesses = [...bases.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([b]) => b + quoted);
      if (options.oldFilesUrl) {
        guesses.push(
          options.oldFilesUrl
            .replace(/\{site\}/g, siteName(site))
            .replace(/\{course\}/g, course)
            .replace(/\{path\}/g, quoted),
        );
      }
      const unique = [...new Set(guesses)];
      if (unique.length === 0) {
        continue;
      }
      e.oldUrl = unique[0];
      for (const pg of e.pages) {
        addMedia(unique[0], pg, { attr: raw, origin: "missing" });
      }
      scan.media.get(unique[0]).alts = unique.slice(1);
    }
  }
  // site.json: reported, not rewritten (search-replace changes page content)
  try {
    const raw = fs.readFileSync(path.join(site, "site.json"), "utf8");
    for (const m of raw.matchAll(URL_RE)) {
      const url = urlForDownload(cleanMatch(m[0]));
      if (hostMatches(hostOf(url), hosts) && EXT_GROUP[urlExtension(url)]) {
        scan.outside.push(url);
      }
    }
  } catch {
    // no site.json to read
  }
  scan.outside = [...new Set(scan.outside)].sort();
  // root-relative, missing-file and malformed links carry no old host: on a
  // site with no ELMS:LN sign they are just broken links, and --root-host
  // must never point them at the old system
  const signs =
    hasElmslnMetadata(sj.items || []) ||
    [...scan.media.values()].some((e) => e.origins.has("absolute")) ||
    [...scan.unsupported.keys()].some(
      (u) => !rootHost || !u.startsWith(rootHost + "/"),
    ) ||
    scan.nodeLinks.size > 0 ||
    scan.links.size > 0 ||
    scan.embeds.length > 0 ||
    scan.readings.size > 0 ||
    scan.outside.length > 0;
  if (!signs && !options.includeUnrelated) {
    scan.hidden = scan.rootRel.size + scan.missing.size + scan.malformed.size;
    scan.media.clear();
    scan.unsupported.clear();
    scan.rootRel.clear();
    scan.missing.clear();
    scan.malformed.clear();
  }
  return scan;
}

// ---------------------------------------------------------------------------
// acting on one site
// ---------------------------------------------------------------------------

function sorted(set) {
  return [...set].sort();
}

/** a file already in files/<folder>/ named stem.ext or stem_N.ext with the same bytes */
function existingSame(site, folder, file, digests) {
  const base = path.basename(file);
  const dot = base.lastIndexOf(".");
  const stem = dot > 0 ? base.substring(0, dot) : base;
  const ext = dot > 0 ? base.substring(dot + 1) : "";
  const dir = path.join(site, "files", folder);
  if (!fs.existsSync(dir)) {
    return null;
  }
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pat = new RegExp(`^${esc(stem)}(?:_\\d+)?\\.${esc(ext)}$`, "i");
  for (const name of fs.readdirSync(dir).sort()) {
    const p = path.join(dir, name);
    if (pat.test(name) && fs.statSync(p).isFile() && digests.has(fileHash(p))) {
      return `files/${folder}/${name}`;
    }
  }
  return null;
}

export async function migrateSite(site, scan, ctx) {
  const { options } = ctx;
  const apply = !!options.apply;
  const ops = ctx.ops || makeSiteOps(site, ctx.cliEntry);
  const actions = [];
  // pages are named by slug in the report (site.json is named as itself)
  const act = (
    outcome,
    category,
    item,
    key,
    vars = {},
    pages = [],
    extra = {},
  ) => {
    const named = [...new Set(pages)].map((p) => scan.pageSlugs.get(p) || p);
    actions.push({
      outcome,
      category,
      item,
      detail: t(key, vars),
      pages: sorted(new Set(named)),
      ...extra,
    });
  };
  const handledAttr = new Set();
  const byHash = new Map();
  const fetchOpts = {
    hosts: options.hosts,
    localRoots: options.localRoots || [],
    staging: options.staging,
    key: options.mediaKey || null,
    noDownload: !!options.noDownload,
    timeoutMs: ctx.timeoutMs,
    maxBytes: ctx.maxBytes,
    retries: 2,
  };
  const store = async (urls, folder, workdir) => {
    const got = await fetchFile(urls, workdir, fetchOpts);
    const fixed = fixExtension(got.file, got.ext || urlExtension(urls[0]));
    const digest = fileHash(fixed.file);
    let saved =
      byHash.get(digest) ||
      existingSame(site, folder, fixed.file, new Set([digest]));
    const reused = !!saved;
    if (!saved) {
      saved = ops.upload(fixed.file, folder);
    }
    byHash.set(digest, saved);
    fs.rmSync(fixed.file, { force: true });
    return {
      saved,
      reused,
      renamedFrom: fixed.from,
      ext: fixed.ext,
      from: got.from,
    };
  };
  const workdir = fs.mkdtempSync(path.join(os.tmpdir(), "hax-elmsln-media-"));
  try {
    // 4 (and 1, 5): files, longest address first so a shorter one never
    // rewrites part of a longer one
    for (const url of [...scan.media.keys()].sort(
      (a, b) => b.length - a.length,
    )) {
      const e = scan.media.get(url);
      const category = e.origins.has("root-relative")
        ? "root_relative"
        : e.origins.has("missing")
          ? "missing_local"
          : "files";
      const item =
        category !== "files" && e.attr.size > 0 ? sorted(e.attr)[0] : url;
      const folder = `files/${e.folder}`;
      const protocolRelative =
        [...e.plain].every((r) => r.startsWith("//")) && e.attr.size === 0;
      const urls = [url];
      if (protocolRelative && url.startsWith("https://")) {
        urls.push(`http://${url.substring(8)}`);
      }
      urls.push(...e.alts);
      if (!apply) {
        let staged = "";
        if (urls.some((u) => localRootPath(options.localRoots, u))) {
          staged = "local";
        } else if (urls.some((u) => keyEntry(options.mediaKey, u))) {
          staged = "key";
        } else if (
          options.staging &&
          urls.some((u) => {
            const sp = stagingPath(options.staging, u);
            return sp && fs.existsSync(sp);
          })
        ) {
          staged = "staging";
        }
        e.attr.forEach((a) => handledAttr.add(a));
        act(
          "fix",
          category,
          item,
          staged === "local"
            ? "elmslnMigBringInLocal"
            : staged === "key"
              ? "elmslnMigBringInKey"
              : staged
                ? "elmslnMigBringInStaged"
                : "elmslnMigBringIn",
          { folder },
          e.pages,
          { source: staged || "download" },
        );
        continue;
      }
      try {
        const r = await store(urls, e.folder, workdir);
        for (const raw of [...e.plain].sort((a, b) => b.length - a.length)) {
          ops.replace(raw, r.saved);
        }
        for (const raw of [...e.attr].sort((a, b) => b.length - a.length)) {
          ops.replaceAttr(raw, r.saved);
        }
        e.attr.forEach((a) => handledAttr.add(a));
        act(
          "fixed",
          category,
          item,
          r.reused
            ? "elmslnMigReused"
            : r.renamedFrom
              ? "elmslnMigBroughtInRenamed"
              : "elmslnMigBroughtIn",
          { saved: r.saved, from: r.renamedFrom, ext: r.ext },
          e.pages,
          { saved: r.saved, source: r.reused ? "site" : r.from, oldUrl: url },
        );
      } catch (err) {
        if (category !== "root_relative") {
          act(
            err instanceof DownloadError ? "person" : "failed",
            category,
            item,
            "elmslnMigCantBringIn",
            { reason: err.message },
            e.pages,
            { oldUrl: url },
          );
        }
      }
    }
    for (const [url, pages] of [...scan.unsupported.entries()].sort()) {
      act(
        "person",
        "unsupported",
        url,
        "elmslnMigUnsupported",
        { ext: urlExtension(url) },
        pages,
      );
    }

    // 2: node/N links
    for (const [raw, link] of [...scan.nodeLinks.entries()].sort()) {
      handledAttr.add(raw);
      const r = resolveNode(link, site, ctx.index, options.sitesBase);
      if (!r.link) {
        const key =
          r.why === "other-course"
            ? "elmslnMigNodeOtherCourse"
            : r.why === "other-site"
              ? "elmslnMigNodeOtherSite"
              : "elmslnMigNodeNone";
        act(
          "person",
          "node_links",
          raw,
          key,
          { course: r.course, nid: link.nid, site: r.site },
          link.pages,
        );
      } else if (!apply) {
        act(
          "fix",
          "node_links",
          raw,
          "elmslnMigTo",
          { link: r.link },
          link.pages,
        );
      } else {
        try {
          ops.replaceAttr(raw, r.link);
          act(
            "fixed",
            "node_links",
            raw,
            "elmslnMigTo",
            { link: r.link },
            link.pages,
          );
        } catch (err) {
          act(
            "failed",
            "node_links",
            raw,
            "elmslnMigError",
            { reason: err.message },
            link.pages,
          );
        }
      }
    }

    // other old page links: a suggestion for a person, never rewritten here
    for (const [key, link] of [...scan.links.entries()].sort()) {
      const s = suggestLink(key, site, ctx.index, options.sitesBase);
      act(
        "person",
        "page_links",
        key,
        s.link ? "elmslnMigPageLinkSuggest" : "elmslnMigPageLinkNone",
        { link: s.link },
        link.pages,
      );
    }

    // 3: embeds: H5P becomes an h5p-element playing the package from the site
    for (const emb of scan.embeds) {
      if (mapFileIn(emb.url) || mapFileIn(emb.src)) {
        act("person", "embeds", emb.src, "elmslnMigMapEmbed", {}, [emb.page]);
        continue;
      }
      if (hostOf(emb.url).startsWith("interact.")) {
        act("person", "embeds", emb.src, "elmslnMigTimelineEmbed", {}, [
          emb.page,
        ]);
        continue;
      }
      // an ELMS media embed (entity_iframe/node/N) or an H5P embed linked
      // straight to /h5p/embed/N
      if (
        !emb.src.includes("entity_iframe") &&
        !/\/h5p\/embed\/\d+/.test(emb.src)
      ) {
        act("person", "embeds", emb.src, "elmslnMigEmbedReview", {}, [
          emb.page,
        ]);
        continue;
      }
      const keyed = embedFromKey(options.mediaKey, emb.url);
      if (!keyed && !apply && !options.check) {
        act("fix", "embeds", emb.src, "elmslnMigEmbedMaybeH5p", {}, [emb.page]);
        continue;
      }
      const found = keyed || (await inspectEmbed(emb.url, fetchOpts));
      if (!found.url && !found.video) {
        act(
          "person",
          "embeds",
          emb.src,
          found.notH5p ? "elmslnMigEmbedReview" : "elmslnMigH5pMissing",
          { reason: found.reason },
          [emb.page],
        );
        continue;
      }
      if (!apply) {
        if (found.video) {
          act(
            "fix",
            "embeds",
            emb.src,
            "elmslnMigVideoWill",
            { file: found.video.source },
            [emb.page],
          );
        } else {
          const file = decodeURIComponent(
            path.posix.basename(new URL(found.url).pathname),
          );
          act("fix", "embeds", emb.src, "elmslnMigH5pWill", { file }, [
            emb.page,
          ]);
        }
        continue;
      }
      try {
        let player = "";
        let saved = "";
        if (found.video) {
          // bring each file the player loads into the site; an address
          // elsewhere (YouTube) stays as it is
          const local = async (value) => {
            if (!value) return "";
            let abs = "";
            try {
              abs = new URL(value, found.base).href;
            } catch {
              return value;
            }
            const group = EXT_GROUP[urlExtension(abs)];
            if (!group || !hostMatches(hostOf(abs), options.hosts)) {
              return value;
            }
            return (await store([abs], group, workdir)).saved;
          };
          const v = found.video;
          saved = await local(v.source);
          const track = await local(v.track);
          const poster = await local(v.thumbnailSrc);
          const attr = (name, value) =>
            value
              ? ` ${name}="${value.replace(/&/g, "&amp;").replace(/"/g, "&quot;")}"`
              : "";
          player =
            `<video-player${attr("source", saved)}${attr("track", track)}` +
            `${attr("thumbnail-src", poster)}></video-player>`;
        } else {
          saved = (await store([found.url], "h5p", workdir)).saved;
          player = `<h5p-element source="${saved}"></h5p-element>`;
        }
        const pageFile = path.join(site, emb.page);
        const current = fs.readFileSync(pageFile, "utf8");
        const frame = [
          ...current.matchAll(/<iframe\b[^>]*>[\s\S]*?<\/iframe>/gi),
        ]
          .map((mm) => mm[0])
          .find((f) => f.includes(emb.raw));
        if (!frame) {
          act("fixed", "embeds", emb.src, "elmslnMigH5pAlready", { saved }, [
            emb.page,
          ]);
          continue;
        }
        if (frame.length <= SEARCH_MAX) {
          ops.replace(frame, player);
        } else {
          ops.editPage(
            scan.pageItems.get(emb.page),
            current.replace(frame, player),
          );
        }
        act(
          "fixed",
          "embeds",
          emb.src,
          found.video ? "elmslnMigVideoReplaced" : "elmslnMigH5pReplaced",
          { saved },
          [emb.page],
        );
      } catch (err) {
        act(
          "person",
          "embeds",
          emb.src,
          found.video ? "elmslnMigVideoFailed" : "elmslnMigH5pFailed",
          { reason: err.message },
          [emb.page],
        );
      }
    }
  } finally {
    fs.rmSync(workdir, { recursive: true, force: true });
  }

  // 5: malformed links and missing local files
  for (const [raw, m] of [...scan.malformed.entries()].sort()) {
    const reason = t(REASON_LABEL[m.reason]);
    if (m.fix && options.fixMalformed) {
      if (!apply) {
        act(
          "fix",
          "malformed",
          raw,
          "elmslnMigMalformedFix",
          { reason, fix: m.fix },
          m.pages,
        );
      } else {
        try {
          ops.replaceAttr(raw, m.fix);
          handledAttr.add(raw);
          act(
            "fixed",
            "malformed",
            raw,
            "elmslnMigMalformedFix",
            { reason, fix: m.fix },
            m.pages,
          );
        } catch (err) {
          act(
            "failed",
            "malformed",
            raw,
            "elmslnMigError",
            { reason: err.message },
            m.pages,
          );
        }
      }
    } else {
      act(
        "person",
        "malformed",
        raw,
        m.fix ? "elmslnMigMalformedSuggest" : "elmslnMigReasonOnly",
        { reason, fix: m.fix },
        m.pages,
      );
    }
  }
  for (const [raw, m] of [...scan.missing.entries()].sort()) {
    if (handledAttr.has(raw)) {
      continue;
    }
    if (
      !actions.some((a) => a.item === raw && a.category === "missing_local")
    ) {
      act(
        "person",
        "missing_local",
        raw,
        m.oldUrl ? "elmslnMigMissingLooked" : "elmslnMigMissingNoGuess",
        { url: m.oldUrl },
        m.pages,
      );
    }
  }

  // 1: root-relative paths left over: point them at the old system
  for (const [raw, rr] of [...scan.rootRel.entries()].sort()) {
    if (handledAttr.has(raw)) {
      continue;
    }
    if (!rr.url) {
      act("person", "root_relative", raw, "elmslnMigRootNoHost", {}, rr.pages);
    } else if (!apply) {
      act(
        "fix",
        "root_relative",
        raw,
        "elmslnMigRootAbsolute",
        { url: rr.url },
        rr.pages,
      );
    } else {
      try {
        ops.replaceAttr(raw, rr.url);
        act(
          "fixed",
          "root_relative",
          raw,
          "elmslnMigRootAbsolute",
          { url: rr.url },
          rr.pages,
        );
      } catch (err) {
        act(
          "failed",
          "root_relative",
          raw,
          "elmslnMigError",
          { reason: err.message },
          rr.pages,
        );
      }
    }
  }

  // 6: reading boxes (last: works on each page as it now stands)
  for (const [page, results] of [...scan.readings.entries()].sort()) {
    for (const r of results) {
      const label = `${r.kind}: ${r.heading || "-"}`;
      if (r.status === "person") {
        act("person", "readings", label, r.reason.key, r.reason.vars || {}, [
          page,
        ]);
      } else if (!apply) {
        act("fix", "readings", label, "elmslnMigReadingFix", {}, [page]);
      }
    }
    if (apply && results.some((r) => r.status === "auto")) {
      try {
        const current = fs.readFileSync(path.join(site, page), "utf8");
        const conv = convertReadings(current);
        if (conv.results.some((r) => r.status === "auto")) {
          ops.editPage(scan.pageItems.get(page), conv.text);
        }
        for (const r of conv.results.filter((x) => x.status === "auto")) {
          act(
            "fixed",
            "readings",
            `${r.kind}: ${r.heading}`,
            "elmslnMigReadingFixed",
            {},
            [page],
          );
        }
      } catch (err) {
        act(
          "failed",
          "readings",
          page,
          "elmslnMigError",
          { reason: err.message },
          [page],
        );
      }
    }
  }
  for (const url of scan.outside) {
    act("person", "site_json", url, "elmslnMigSiteJson", {}, ["site.json"]);
  }
  return { site: siteName(site), path: site, actions };
}

/**
 * The folders --apply writes to that this user can't, or [] when it can
 * write them all (the site, pages/, files/ and .git/ where they exist).
 */
export function unwritable(site) {
  const out = [];
  for (const rel of [".", "pages", "files", ".git"]) {
    const dir = path.join(site, rel);
    if (rel !== "." && !fs.existsSync(dir)) continue;
    try {
      fs.accessSync(dir, fs.constants.W_OK);
    } catch {
      out.push(rel === "." ? "the site folder" : `${rel}/`);
    }
  }
  return out;
}

function whoami() {
  try {
    return os.userInfo().username;
  } catch {
    return String(process.getuid ? process.getuid() : "");
  }
}

// ---------------------------------------------------------------------------
// HAXcms upload limit, raised for a run and put back
// ---------------------------------------------------------------------------

// HAXcms's own ceiling for maxUploadSizeMb (haxcms-nodejs mediaSettings.js)
export const HAXCMS_MAX_UPLOAD_MB = 10240;

/**
 * The config folder an upload run in this site folder reads its media
 * settings from, found the way haxcms-nodejs's discoverConfigPath does: the
 * nearest _config marked .isHAXcmsConfig from the site folder up, else
 * ~/.haxcmsconfig.
 */
export function haxcmsConfigDir(site, home = os.homedir()) {
  let dir = path.resolve(site);
  for (;;) {
    const cfg = path.join(dir, "_config");
    if (fs.existsSync(path.join(cfg, ".isHAXcmsConfig"))) {
      return cfg;
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      break;
    }
    dir = parent;
  }
  return path.join(home, ".haxcmsconfig");
}

/**
 * Run fn with maxUploadSizeMb set to mb in the site's media settings, then
 * put the file back byte for byte (or remove it if it wasn't there), also
 * when the run is interrupted. Returns { result, file }.
 */
export async function withUploadLimit(site, mb, fn, home = os.homedir()) {
  const file = path.join(haxcmsConfigDir(site, home), "settings", "media.json");
  const original = fs.existsSync(file) ? fs.readFileSync(file) : null;
  let data = {};
  if (original) {
    try {
      data = JSON.parse(original.toString("utf8")) || {};
    } catch {
      data = {};
    }
  }
  let restored = false;
  const restore = () => {
    if (restored) return;
    restored = true;
    if (original === null) {
      fs.rmSync(file, { force: true });
    } else {
      fs.writeFileSync(file, original);
    }
  };
  const onSignal = (sig) => {
    restore();
    process.kill(process.pid, sig);
  };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    JSON.stringify({ ...data, maxUploadSizeMb: mb }, null, 2),
  );
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  try {
    return { result: await fn(), file };
  } finally {
    process.removeListener("SIGINT", onSignal);
    process.removeListener("SIGTERM", onSignal);
    restore();
  }
}

// ---------------------------------------------------------------------------
// report and command
// ---------------------------------------------------------------------------

export const ONLY_GROUPS = Object.keys(UPLOAD_GROUPS);

/** --only: the file groups to bring in this run, or null for everything */
export function parseOnly(value) {
  if (value === undefined || value === null || value === "") return null;
  const groups = String(value)
    .split(",")
    .map((g) => g.trim().toLowerCase())
    .filter(Boolean);
  const bad = groups.filter((g) => !ONLY_GROUPS.includes(g));
  if (groups.length === 0 || bad.length > 0) {
    throw new ElmslnMigrateError(
      t("elmslnMigBadOnly", {
        bad: bad.join(", ") || String(value),
        groups: ONLY_GROUPS.join(", "),
      }),
    );
  }
  return new Set(groups);
}

/**
 * Narrow a scan to the --only file groups: everything else (other files,
 * links, embeds that aren't H5P, reading boxes) is left untouched for a
 * later run. Returns how many items were left.
 */
export function limitScan(scan, only) {
  if (!only) return 0;
  let left = 0;
  for (const [url, e] of [...scan.media.entries()]) {
    if (!only.has(e.folder)) {
      scan.media.delete(url);
      left += 1;
    }
  }
  for (const key of [
    "unsupported",
    "nodeLinks",
    "links",
    "malformed",
    "missing",
    "rootRel",
    "readings",
  ]) {
    left += scan[key].size;
    scan[key].clear();
  }
  if (!only.has("h5p")) {
    left += scan.embeds.length;
    scan.embeds = [];
  }
  left += scan.outside.length;
  scan.outside = [];
  return left;
}

/**
 * Each page's address on the old system (from the importer's metadata) and
 * in the migrated site (when --sites-base says where the sites live), by
 * the slug the report names pages with.
 */
export function pageLinksFor(site, sitesBase = "") {
  const links = {};
  let sj = { items: [] };
  try {
    sj = readSiteJson(site);
  } catch {
    return links;
  }
  const base = sitesBase
    ? `${sitesBase.replace(/\/+$/, "")}/${siteName(site)}`
    : "";
  for (const it of sj.items || []) {
    if (!it || !it.id) continue;
    const slug = it.slug || it.id;
    const loc = elmslnMeta(it).location;
    links[slug] = {
      before: typeof loc === "string" && /^https?:\/\//i.test(loc) ? loc : "",
      after: base ? `${base}/${slug}` : "",
    };
  }
  links["site.json"] = { before: "", after: base ? `${base}/` : "" };
  return links;
}

function countSources(sites) {
  const c = { key: 0, local: 0, staging: 0, download: 0, site: 0 };
  for (const s of sites) {
    for (const a of s.actions) {
      if (a.outcome === "fixed" && a.source && a.source in c) {
        c[a.source] += 1;
      }
    }
  }
  return c;
}

function esc(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** a link when the address is http(s), else the text alone */
function linkOrText(url, text = url) {
  if (typeof url === "string" && /^https?:\/\//i.test(url)) {
    return `<a href="${esc(url)}" target="_blank" rel="noopener">${esc(text)}</a>`;
  }
  return esc(text || "");
}

/**
 * --format html: a review page. For every page this run changed, its old
 * and new address side by side with each file's old and new address, so a
 * person can click through and look; then everything still on the old
 * system or that failed.
 */
export function migrateHtml(data) {
  const out = [];
  out.push(
    "<!DOCTYPE html>",
    '<html lang="en"><head><meta charset="utf-8">',
    `<title>${esc(t("elmslnMigReviewTitle"))}</title>`,
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    "<style>",
    "body{font-family:system-ui,sans-serif;margin:0 auto;max-width:72rem;padding:1rem 1.5rem;line-height:1.5;color:#1d1d1d;background:#fff}",
    "h1{font-size:1.6rem}h2{font-size:1.3rem;margin-top:2rem;border-bottom:2px solid #1e407c}h3{font-size:1.05rem;margin:1.25rem 0 .25rem}",
    "table{border-collapse:collapse;width:100%;margin:.25rem 0 1rem}th,td{border:1px solid #6c6c6c;padding:.35rem .5rem;text-align:left;vertical-align:top;word-break:break-all}",
    "th{background:#e4e5e7}a{color:#005fa9}a:focus{outline:3px solid #001e44;outline-offset:2px}",
    ".pages a{margin-right:1rem;font-weight:600}.note{background:#fff8e1;border-left:4px solid #b06d00;padding:.5rem .75rem}",
    "@media (prefers-color-scheme:dark){body{background:#121212;color:#eee}th{background:#2b2b2b}a{color:#8ec5ff}a:focus{outline-color:#fff}.note{background:#2b2410;border-left-color:#ffc35a}}",
    "</style></head><body><main>",
    `<h1>${esc(t("elmslnMigReviewTitle"))}</h1>`,
    `<p>${esc(data.summary)}</p>`,
  );
  if (data.sources) {
    out.push(`<p>${esc(t("elmslnMigSources", data.sources))}</p>`);
  }
  if (data.only) {
    out.push(
      `<p>${esc(t("elmslnMigOnlyNote", { groups: data.only.join(", "), left: data.leftForLater }))}</p>`,
    );
  }
  if (!data.sitesBase) {
    out.push(`<p class="note">${esc(t("elmslnMigReviewNoBase"))}</p>`);
  }
  const fileish = new Set(["files", "root_relative", "missing_local"]);
  for (const s of data.sites) {
    if (s.actions.length === 0) continue;
    const links = s.pageLinks || {};
    out.push(`<h2>${esc(s.site)}</h2>`);
    const done = s.actions.filter(
      (a) => a.outcome === "fixed" || a.outcome === "fix",
    );
    const byPage = new Map();
    for (const a of done) {
      for (const pg of a.pages.length ? a.pages : ["site.json"]) {
        if (!byPage.has(pg)) byPage.set(pg, []);
        byPage.get(pg).push(a);
      }
    }
    for (const [pg, acts] of [...byPage.entries()].sort()) {
      const l = links[pg] || {};
      out.push(
        `<h3>${esc(pg)}</h3>`,
        `<p class="pages">${l.before ? linkOrText(l.before, t("elmslnMigReviewBefore")) : esc(t("elmslnMigReviewNoBefore"))}${l.after ? linkOrText(l.after, t("elmslnMigReviewAfter")) : ""}</p>`,
        `<table><thead><tr><th scope="col">${esc(t("elmslnMigReviewOld"))}</th><th scope="col">${esc(t("elmslnMigReviewNew"))}</th><th scope="col">${esc(t("elmslnMigReviewSource"))}</th></tr></thead><tbody>`,
      );
      for (const a of acts) {
        const oldUrl = a.oldUrl || a.item;
        let newCell = esc(a.detail);
        if (a.saved && fileish.has(a.category)) {
          const base = l.after ? l.after.replace(/\/[^/]*$/, "/") : "";
          newCell = base ? linkOrText(base + a.saved, a.saved) : esc(a.saved);
        }
        out.push(
          `<tr><td>${linkOrText(oldUrl)}</td><td>${newCell}</td><td>${esc(a.source || "")}</td></tr>`,
        );
      }
      out.push("</tbody></table>");
    }
    const left = s.actions.filter(
      (a) => a.outcome === "person" || a.outcome === "failed",
    );
    if (left.length > 0) {
      out.push(
        `<h3>${esc(t("elmslnMigReviewLeft"))} (${left.length})</h3>`,
        `<table><thead><tr><th scope="col">${esc(t("elmslnMigReviewOld"))}</th><th scope="col">${esc(t("elmslnMigReviewWhy"))}</th><th scope="col">${esc(t("elmslnMigReviewPages"))}</th></tr></thead><tbody>`,
      );
      for (const a of left) {
        const pagesCell = a.pages
          .map((pg) => linkOrText((links[pg] || {}).after, pg))
          .join(", ");
        out.push(
          `<tr><td>${linkOrText(a.oldUrl || a.item)}</td><td>${esc(a.detail)}</td><td>${pagesCell}</td></tr>`,
        );
      }
      out.push("</tbody></table>");
    }
  }
  out.push("</main></body></html>");
  return out.join("\n") + "\n";
}

function countOutcomes(sites) {
  const c = { fix: 0, fixed: 0, failed: 0, person: 0 };
  for (const s of sites) for (const a of s.actions) c[a.outcome] += 1;
  return c;
}

const OUTCOME_LABEL = {
  fix: "elmslnMigOutcomeFix",
  fixed: "elmslnMigOutcomeFixed",
  failed: "elmslnMigOutcomeFailed",
  person: "elmslnMigOutcomePerson",
};

/** Markdown grouped by outcome, then category, like the script's report */
export function migrateMarkdown(data) {
  const lines = [`# ${t("elmslnMigReportTitle")}`, "", data.summary, ""];
  const cell = (v) => String(v).replace(/\\/g, "\\\\").replace(/`/g, "'");
  for (const outcome of ["fixed", "failed", "fix", "person"]) {
    const rows = data.sites.flatMap((s) =>
      s.actions
        .filter((a) => a.outcome === outcome)
        .map((a) => ({ ...a, site: s.site })),
    );
    if (rows.length === 0) continue;
    lines.push(`## ${t(OUTCOME_LABEL[outcome])} (${rows.length})`);
    for (const cat of MIGRATE_CATEGORIES) {
      const inCat = rows.filter((r) => r.category === cat);
      if (inCat.length === 0) continue;
      lines.push(`### ${t(CATEGORY_LABEL[cat])} (${inCat.length})`);
      for (const r of inCat) {
        lines.push(`- **${r.site}** \`${cell(r.item)}\`: ${r.detail}  `);
        lines.push(`  ${r.pages.join(", ")}`);
      }
    }
    lines.push("");
  }
  return lines.join("\n") + "\n";
}

/**
 * Run `hax elmsln-migrate`.
 * @returns {Promise<{ok:boolean, data:object, lines:string[], markdown:string}>}
 */
export async function runElmslnMigrate(
  commandRun,
  cwd = process.cwd(),
  deps = {},
) {
  const options = { ...(commandRun.options || {}) };
  options.hosts = parseHosts(options.hosts);
  if (options.hosts.length === 0) {
    throw new ElmslnMigrateError(t("elmslnAuditNeedsHosts"));
  }
  if (options.staging) {
    options.staging = path.resolve(cwd, options.staging);
    if (
      !fs.existsSync(options.staging) ||
      !fs.statSync(options.staging).isDirectory()
    ) {
      throw new ElmslnMigrateError(
        t("elmslnAuditNoFolder", { path: options.staging }),
      );
    }
  }
  options.localRoots = options.localRoot
    ? parseLocalRoots(options.localRoot, cwd)
    : [];
  options.mediaKey = null;
  if (options.key) {
    const keyFile = path.resolve(cwd, options.key);
    if (!fs.existsSync(keyFile) || !fs.statSync(keyFile).isFile()) {
      throw new ElmslnMigrateError(t("elmslnMigBadKey", { file: keyFile }));
    }
    options.mediaKey = readMediaKey(keyFile);
    // the key's files folder is laid out <host>/<path>: a staging folder
    if (!options.staging) {
      const staged = path.join(options.mediaKey.dir, "files");
      if (fs.existsSync(staged) && fs.statSync(staged).isDirectory()) {
        options.staging = staged;
      }
    }
  }
  const only = parseOnly(options.only);
  if (options.rootHost && !/^https?:\/\/[^/]+/i.test(options.rootHost)) {
    throw new ElmslnMigrateError(t("elmslnMigBadRootHost"));
  }
  let uploadMb = 0;
  if (options.maxUploadMb !== undefined && options.maxUploadMb !== null) {
    uploadMb = Number(options.maxUploadMb);
    if (
      !Number.isInteger(uploadMb) ||
      uploadMb < 1 ||
      uploadMb > HAXCMS_MAX_UPLOAD_MB
    ) {
      throw new ElmslnMigrateError(
        t("elmslnMigBadUploadMb", { max: HAXCMS_MAX_UPLOAD_MB }),
      );
    }
  }
  let sites;
  if (options.all) {
    const root = path.resolve(cwd, options.sitesIn || ".");
    if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
      throw new ElmslnMigrateError(t("elmslnAuditNoFolder", { path: root }));
    }
    sites = findSites(root);
  } else {
    const dir = path.resolve(cwd, options.site || ".");
    if (!isSiteDir(dir)) {
      throw new ElmslnMigrateError(t("elmslnAuditNotASite", { path: dir }));
    }
    sites = [dir];
  }
  const ctx = {
    options,
    index: buildPageIndex(sites),
    cliEntry: deps.cliEntry || process.argv[1],
    timeoutMs: (Number(options.timeout) || 300) * 1000,
    maxBytes: (Number(options.maxMb) || 10240) * 1024 * 1024,
  };
  const results = [];
  const limitFiles = new Set();
  let hiddenSites = 0;
  let leftForLater = 0;
  for (const site of sites) {
    const scan = scanSite(site, options);
    leftForLater += limitScan(scan, only);
    if (scan.hidden > 0) {
      hiddenSites += 1;
    }
    const siteCtx = deps.opsFor ? { ...ctx, ops: deps.opsFor(site) } : ctx;
    // one clear failure, not one per file, when this user can't write here
    const blocked = options.apply ? unwritable(site) : [];
    if (blocked.length > 0) {
      results.push({
        site: path.basename(site),
        path: site,
        actions: [
          {
            outcome: "failed",
            category: "site",
            item: site,
            detail: t("elmslnMigCantWrite", {
              user: whoami(),
              folders: blocked.join(", "),
            }),
            pages: [],
          },
        ],
      });
      continue;
    }
    // sites run one after another, so a raised limit is only ever one
    // run's, and is put back before the next site starts
    if (uploadMb && options.apply) {
      const r = await withUploadLimit(
        site,
        uploadMb,
        () => migrateSite(site, scan, siteCtx),
        deps.home,
      );
      limitFiles.add(r.file);
      results.push(r.result);
    } else {
      results.push(await migrateSite(site, scan, siteCtx));
    }
  }
  for (const r of results) {
    r.pageLinks = pageLinksFor(r.path, options.sitesBase);
  }
  const c = countOutcomes(results);
  const sources = countSources(results);
  const summary = options.apply
    ? t("elmslnMigSummaryApply", c)
    : t("elmslnMigSummaryDry", c);
  const data = {
    hosts: options.hosts,
    apply: !!options.apply,
    counts: c,
    summary,
    uploadLimitMb: limitFiles.size > 0 ? uploadMb : null,
    sitesHidden: hiddenSites,
    sitesBase: options.sitesBase || "",
    sources,
    only: only ? [...only] : null,
    leftForLater: only ? leftForLater : 0,
    sites: results,
  };
  const lines = [summary];
  if (options.apply) {
    lines.push(t("elmslnMigSources", sources));
  }
  if (only) {
    lines.push(
      t("elmslnMigOnlyNote", {
        groups: [...only].join(", "),
        left: leftForLater,
      }),
    );
  }
  if (limitFiles.size > 0) {
    lines.push(
      t("elmslnMigUploadLimitNote", {
        mb: uploadMb,
        files: [...limitFiles].join(", "),
      }),
    );
  }
  if (hiddenSites > 0) {
    lines.push(t("elmslnMigHiddenSites", { sites: hiddenSites }));
  }
  for (const s of results) {
    const sc = countOutcomes([s]);
    if (s.actions.length > 0) {
      lines.push(t("elmslnMigSiteLine", { site: s.site, ...sc }));
    }
  }
  if (c.fix === 0 && c.failed === 0) {
    lines.push(t("elmslnMigAllClear", { person: c.person }));
  }
  return {
    ok: c.failed === 0,
    data,
    lines,
    markdown: migrateMarkdown(data),
    html: migrateHtml(data),
  };
}
