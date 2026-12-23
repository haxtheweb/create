// `hax elmsln-audit` (haxtheweb/issues#3533): a temporary, read-only report
// of every reference HAX sites still make to an old ELMS:LN deployment, so
// the "blast radius" of retiring one is known before it is switched off.
// Remove this command (and its strings and tests) once the ELMS:LN
// deployments are retired.
//
//   hax elmsln-audit --hosts "*.aanda.psu.edu,aanda.psu.edu"            # the site in this folder
//   hax elmsln-audit --hosts "..." --site path/to/site
//   hax elmsln-audit --hosts "..." --all --sites-in /var/www/sites --format json --out audit.json
//
// It never writes to a site. The kinds of reference it reports follow the
// detection of the hax_media_localize.py migration script, so its report
// lines up with what that script (or a later migrate step) can fix.

import * as fs from "node:fs";
import * as path from "node:path";
import { t } from "../i18n.js";

export class ElmslnAuditError extends Error {}

// what each kind of reference is; the order is the report's order
export const AUDIT_KINDS = [
  "file", // a file on an old host, of a type HAXcms accepts for upload
  "file-unsupported", // a file of a type HAXcms won't take
  "h5p", // an H5P package or an embed known to hold one
  "embed", // any other iframe to an old host (ELMS media, interact timelines)
  "page-link", // a link to a page on an old host (node/N or a course path)
  "root-relative", // /path links copied out of the old system; 404 in HAX
  "malformed", // a second address inside a link, scheme typos, flav=...
  "missing-file", // files/... link to a file this site doesn't have
  "reading-box", // ELMS:LN textbook_box markup
  "site-json", // an old-host file named in site.json (not in a page)
];

// file extension -> group, exactly the formats HAXcms accepts for upload
// (SAFE_UPLOAD_FORMATS in haxcms-nodejs src/lib/mediaSettings.js)
export const UPLOAD_GROUPS = {
  video: ["mp4", "mov", "webm"],
  audio: ["mp3"],
  images: ["jpg", "jpeg", "png", "gif", "webp"],
  captions: ["vtt"],
  documents: ["pdf", "doc", "docx", "ppt", "pptx", "xls", "xlsx", "csv", "rtf"],
  h5p: ["h5p"],
  maps: ["kmz"],
};
export const EXT_GROUP = Object.fromEntries(
  Object.entries(UPLOAD_GROUPS).flatMap(([group, exts]) =>
    exts.map((ext) => [ext, group]),
  ),
);
export const UNSUPPORTED_EXTS = new Set(
  "svg m4a m4v wav ogg oga ogv aac flac srt zip avi wmv flv tif tiff bmp heic key pages numbers odt odp ods epub swf kml mpg mpeg psd ai dwg skp 3dm".split(
    " ",
  ),
);

// name="value" attributes (HAX stores attributes double-quoted)
export const ONE_ATTR_RE = /\s([a-zA-Z_:][-a-zA-Z0-9_:.]*)="([^"]*)"/g;
export const URL_RE = /(?:https?:)?\/\/[^\s"'<>()`\\]+/gi;
const TRAILING_JUNK = ".,;:!?]}";
// extensions that mean "a web page" rather than a file
export const PAGE_EXTS = new Set([
  "html",
  "htm",
  "php",
  "asp",
  "aspx",
  "jsp",
  "cfm",
]);
export const NODE_RE =
  /^(?:(?:https?:)?\/\/([^/]+))?\/?(?:\.\/)?(?:([a-z0-9_.-]+)\/)?node\/(\d+)(?:\/[^?#]*)?([?#].*)?$/i;
// attribute names that never hold a link
export const NON_LINK_ATTRS = new Set([
  "style",
  "class",
  "id",
  "d",
  "alt",
  "title",
  "role",
  "name",
  "lang",
  "dir",
  "type",
  "width",
  "height",
  "points",
  "viewbox",
]);
// attributes whose files/... value must exist in the site
export const FILE_ATTRS = new Set([
  "href",
  "src",
  "source",
  "poster",
  "track",
  "image",
]);

/** "*.example.edu" matches every subdomain; anything else matches exactly. */
export function hostMatches(host, patterns) {
  const h = String(host || "").toLowerCase();
  return patterns.some((p) => {
    const pat = p.toLowerCase();
    return pat.startsWith("*.") ? h.endsWith(pat.substring(1)) : h === pat;
  });
}

/** --hosts "a,b c" -> ["a","b","c"]; empty means the caller must stop. */
export function parseHosts(value) {
  return String(value || "")
    .split(/[\s,]+/)
    .map((h) =>
      h
        .trim()
        .replace(/^https?:\/\//i, "")
        .replace(/\/.*$/, ""),
    )
    .filter((h) => h.length > 0);
}

export function extOf(pathname) {
  const base = pathname.split("/").pop() || "";
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.substring(dot + 1).toLowerCase() : "";
}

export function parseUrl(value) {
  try {
    return new URL(value.startsWith("//") ? `https:${value}` : value);
  } catch {
    return null;
  }
}

/**
 * What kind of old-host reference an absolute URL is, or null when it isn't
 * on one of the hosts. inIframe: it is an iframe's src.
 */
export function classifyUrl(value, hosts, inIframe = false) {
  const url = parseUrl(value);
  if (!url || !hostMatches(url.hostname, hosts)) {
    return null;
  }
  const p = decodeURIComponent(url.pathname).toLowerCase();
  const ext = extOf(p);
  if (ext === "h5p" || /\/h5p\//.test(p)) {
    return "h5p";
  }
  if (inIframe) {
    return "embed";
  }
  if (NODE_RE.test(value)) {
    return "page-link";
  }
  if (EXT_GROUP[ext]) {
    return "file";
  }
  if (UNSUPPORTED_EXTS.has(ext)) {
    return "file-unsupported";
  }
  // other file types (.txt, .xml, ...) are left alone, as the script does
  return !ext || PAGE_EXTS.has(ext) ? "page-link" : null;
}

/**
 * Why a link value is broken, or null. Mirrors malformed_reason() in
 * hax_media_localize.py: a second address inside the link (not one after
 * = ? & %, which is a normal query), a broken scheme, a query or setting
 * pasted in as the link, or spaces in a relative link.
 */
export function malformedReason(value) {
  const s = decodeEntities(String(value)).trim();
  const low = s.toLowerCase();
  if (!s || /^(?:#|mailto:|tel:|javascript:|data:)/.test(low)) {
    return null;
  }
  const inner = /(?<![=?&%])https?:\/\//.exec(s.substring(1));
  if (inner && (/\s/.test(s) || !/^(?:http|\/\/)/.test(low))) {
    return "second-address";
  }
  if (
    (low.startsWith("http") || low.startsWith("ttp")) &&
    !/^https?:\/\//.test(low)
  ) {
    return "broken-scheme";
  }
  const eq = /^([a-z][a-z0-9_-]*)=/.exec(low);
  if (eq && !eq[1].includes("/")) {
    return "query-not-address";
  }
  if (/\s/.test(s) && !/^(?:http|\/|\.)/.test(low)) {
    return "spaces";
  }
  return null;
}

/** The address inside a "second-address" link (what --fix-malformed uses), else null. */
export function malformedFix(value) {
  const s = decodeEntities(String(value)).trim();
  if (malformedReason(s) !== "second-address") {
    return null;
  }
  const inner = /(?<![=?&%])https?:\/\//.exec(s.substring(1));
  return s.substring(1 + inner.index).split(/\s/)[0];
}

/** true when malformedReason finds something */
export function isMalformed(value) {
  return malformedReason(value) !== null;
}

// one pass, so "&amp;quot;" stays "&quot;" rather than becoming '"'
export function decodeEntities(value) {
  return String(value).replace(/&(amp|quot|#39|lt|gt);/g, (m, name) => {
    const map = { amp: "&", quot: '"', "#39": "'", lt: "<", gt: ">" };
    return map[name];
  });
}

// an encoded quote (&quot;, &#34;, &#39;, &apos;, or one encoded twice) ends
// an address: a JSON attribute like tracks="[{&quot;src&quot;:&quot;…&quot;}]"
// holds whole addresses between them
const ENCODED_QUOTE_RE = /&(?:amp;)?(?:quot|#0*34|#0*39|#x0*2[27]|apos);/i;

/** a URL_RE match cut at the first encoded quote, then trimmed */
export function cleanMatch(match) {
  const m = String(match);
  const at = m.search(ENCODED_QUOTE_RE);
  return trimJunk(at === -1 ? m : m.substring(0, at));
}

export function trimJunk(url) {
  let u = url;
  while (u.length > 0 && TRAILING_JUNK.includes(u[u.length - 1])) {
    u = u.substring(0, u.length - 1);
  }
  return u;
}

/** an ELMS:LN embed path: entity_iframe/... or h5p/embed/N */
export function isElmsEmbedPath(src) {
  return /entity_iframe|\/h5p\/embed\/\d+/.test(String(src));
}

export function isRootRelative(v) {
  return (
    v.startsWith("/") && !v.startsWith("//") && v.length > 1 && !/\s/.test(v)
  );
}

/**
 * Every finding in one page's HTML, following scan_site() in
 * hax_media_localize.py: iframes to the old hosts (or any ELMS
 * entity_iframe), every old-host address anywhere in the text, then
 * attribute values (node/N links, root-relative, missing files/, malformed
 * links, links to old pages) and reading boxes. siteDir lets files/... links
 * be checked against what the site actually has.
 * @returns {{kind:string, tag:string|null, attr:string|null, value:string}[]}
 */
export function auditHtml(html, hosts, siteDir = null) {
  const findings = [];
  const seen = new Set();
  const add = (kind, tag, attr, value) => {
    // one row per address per page: the migrate step rewrites every copy
    if (!seen.has(value)) {
      seen.add(value);
      findings.push({ kind, tag, attr, value });
    }
  };
  const text = String(html || "");

  // 1. embeds
  for (const m of text.matchAll(/<iframe\b[^>]*?\ssrc="([^"]+)"/gi)) {
    const src = decodeEntities(m[1]);
    const url = parseUrl(src);
    const onHost = url && hostMatches(url.hostname, hosts);
    // a root-relative iframe is an ELMS embed only when it says so; anything
    // else (a site's own /user/sites/x/files/a.pdf) is just a broken path
    if (
      src.includes("entity_iframe") ||
      onHost ||
      (isRootRelative(src) && isElmsEmbedPath(src))
    ) {
      add(
        classifyUrl(src, hosts, true) === "h5p" ? "h5p" : "embed",
        "iframe",
        "src",
        src,
      );
    }
  }

  // 2. old-host addresses anywhere in the text (attributes included); name
  // the attribute when the address is one's whole value
  const attrOf = new Map();
  for (const m of text.matchAll(ONE_ATTR_RE)) {
    const value = decodeEntities(m[2]).trim();
    if (!attrOf.has(value)) {
      attrOf.set(value, m[1].toLowerCase());
    }
  }
  for (const m of text.matchAll(URL_RE)) {
    const value = decodeEntities(cleanMatch(m[0]));
    const kind = classifyUrl(value, hosts, false);
    if (kind && kind !== "page-link") {
      add(kind, null, attrOf.get(value) || null, value);
    }
  }

  // 3. attribute values
  for (const m of text.matchAll(ONE_ATTR_RE)) {
    const attr = m[1].toLowerCase();
    const raw = m[2];
    if (attr === "class" && /\btextbook_box\b/.test(raw)) {
      add("reading-box", "div", "class", raw);
      continue;
    }
    if (NON_LINK_ATTRS.has(attr) || attr.startsWith("aria-") || !raw.trim()) {
      continue;
    }
    const value = decodeEntities(raw);
    if (attr === "href") {
      const node = NODE_RE.exec(value);
      if (node && (!node[1] || hostMatches(node[1].split(":")[0], hosts))) {
        add("page-link", null, attr, value);
        continue;
      }
    }
    if (isRootRelative(value)) {
      add("root-relative", null, attr, value);
      continue;
    }
    if (/^(?:\.\/)?files\//.test(value) && FILE_ATTRS.has(attr)) {
      if (siteDir) {
        let rel = value.split(/[?#]/)[0].replace(/^\.\//, "");
        try {
          rel = decodeURIComponent(rel);
        } catch {
          // keep it as written
        }
        const full = path.resolve(siteDir, rel);
        if (
          full.startsWith(path.resolve(siteDir) + path.sep) &&
          !fs.existsSync(full)
        ) {
          add("missing-file", null, attr, value);
        }
      }
      continue;
    }
    if ((attr === "href" || attr === "src") && malformedReason(raw)) {
      add("malformed", null, attr, value);
      continue;
    }
    if (attr === "href" && /^(?:https?:)?\/\//i.test(value)) {
      const kind = classifyUrl(value, hosts, false);
      if (kind === "page-link") {
        add(kind, null, attr, value.split("#")[0]);
      }
    }
  }
  return findings;
}

/** A HAXcms site folder: a site.json with items and a pages/ folder. */
export function isSiteDir(dir) {
  return (
    fs.existsSync(path.join(dir, "site.json")) &&
    fs.existsSync(path.join(dir, "pages"))
  );
}

/** Every site folder under root, at most maxDepth levels down, sorted. */
export function findSites(root, maxDepth = 6) {
  const out = [];
  const walk = (dir, depth) => {
    if (isSiteDir(dir)) {
      out.push(dir);
      return;
    }
    if (depth >= maxDepth) {
      return;
    }
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (
        entry.isDirectory() &&
        !entry.name.startsWith(".") &&
        entry.name !== "node_modules"
      ) {
        walk(path.join(dir, entry.name), depth + 1);
      }
    }
  };
  walk(path.resolve(root), 0);
  return out.sort();
}

// every .html/.htm file under pages/, as hax_media_localize.py reads them
export function pageFiles(siteDir) {
  const out = [];
  const walk = (dir) => {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (/\.html?$/i.test(entry.name)) {
        out.push(full);
      }
    }
  };
  walk(path.join(siteDir, "pages"));
  return out;
}

// kinds that carry no old host: on their own they only mean "broken here",
// which any site can be, so they count only on a site with an ELMS:LN sign
export const UNTIED_KINDS = new Set([
  "root-relative",
  "missing-file",
  "malformed",
]);

/** an item imported from ELMS:LN keeps its source in metadata.elmsln */
export function hasElmslnMetadata(items) {
  return items.some(
    (it) =>
      it &&
      it.metadata &&
      it.metadata.elmsln &&
      typeof it.metadata.elmsln === "object",
  );
}

/**
 * Findings for one site, grouped by page. Never writes anything.
 * Root-relative, missing-file and malformed findings are kept only when the
 * site shows an ELMS:LN sign (another finding, or imported pages), unless
 * includeUnrelated; the count left out is in `hidden`.
 */
export function auditSite(siteDir, hosts, includeUnrelated = false) {
  const siteText = fs.readFileSync(path.join(siteDir, "site.json"), "utf8");
  const site = JSON.parse(siteText);
  const items = Array.isArray(site.items) ? site.items : [];
  const byLocation = new Map();
  for (const item of items) {
    if (item && typeof item.location === "string") {
      byLocation.set(path.normalize(item.location), item);
    }
  }
  const pages = [];
  for (const file of pageFiles(siteDir)) {
    const location = path.relative(siteDir, file).split(path.sep).join("/");
    const item = byLocation.get(path.normalize(location)) || {};
    const findings = auditHtml(fs.readFileSync(file, "utf8"), hosts, siteDir);
    if (findings.length > 0) {
      pages.push({
        id: item.id || null,
        slug: item.slug || null,
        title: item.title || "",
        location,
        findings,
      });
    }
  }
  // site.json: old-host files named outside any page (e.g. a site image)
  const outside = [];
  for (const m of siteText.matchAll(URL_RE)) {
    const value = cleanMatch(m[0]);
    const kind = classifyUrl(value, hosts, false);
    if (
      (kind === "file" || kind === "h5p") &&
      !outside.some((f) => f.value === value)
    ) {
      outside.push({ kind: "site-json", tag: null, attr: null, value });
    }
  }
  if (outside.length > 0) {
    pages.push({
      id: null,
      slug: "site.json",
      title: "",
      location: "site.json",
      findings: outside,
    });
  }
  let hidden = 0;
  const signs =
    hasElmslnMetadata(items) ||
    pages.some((pg) => pg.findings.some((f) => !UNTIED_KINDS.has(f.kind)));
  let kept = pages;
  if (!signs && !includeUnrelated) {
    hidden = pages.reduce((a, pg) => a + pg.findings.length, 0);
    kept = [];
  }
  return {
    site: path.basename(siteDir),
    path: siteDir,
    title: site.title || "",
    pageCount: items.length,
    pages: kept,
    hidden,
  };
}

function countKinds(sites) {
  const counts = Object.fromEntries(AUDIT_KINDS.map((k) => [k, 0]));
  for (const s of sites) {
    for (const p of s.pages) {
      for (const f of p.findings) {
        counts[f.kind] = (counts[f.kind] || 0) + 1;
      }
    }
  }
  return counts;
}

/** text safe inside a Markdown table cell: backslashes, pipes, no line breaks */
export function markdownCell(value) {
  return String(value)
    .replace(/\\/g, "\\\\")
    .replace(/\|/g, "\\|")
    .replace(/[\r\n]+/g, " ");
}

/** The report as Markdown: totals, then each affected site, page by page. */
export function auditMarkdown(data) {
  const lines = [
    `# ${t("elmslnAuditReportTitle")}`,
    "",
    t("elmslnAuditReportHosts", { hosts: data.hosts.join(", ") }),
    t("elmslnAuditReportSummary", {
      affected: data.sitesAffected,
      sites: data.sitesScanned,
      findings: data.findings,
    }),
    ...(data.sitesHidden > 0
      ? [t("elmslnAuditHidden", { sites: data.sitesHidden })]
      : []),
    "",
    `| ${t("elmslnAuditColKind")} | ${t("elmslnAuditColCount")} |`,
    "| --- | --- |",
  ];
  for (const kind of AUDIT_KINDS) {
    if (data.byKind[kind] > 0) {
      lines.push(`| ${kind} | ${data.byKind[kind]} |`);
    }
  }
  for (const s of data.sites) {
    if (s.pages.length === 0) {
      continue;
    }
    lines.push("", `## ${s.site}`, "", "`" + s.path + "`", "");
    lines.push(
      `| ${t("elmslnAuditColPage")} | ${t("elmslnAuditColKind")} | ${t("elmslnAuditColWhere")} | ${t("elmslnAuditColLink")} |`,
      "| --- | --- | --- | --- |",
    );
    for (const p of s.pages) {
      for (const f of p.findings) {
        const where = f.attr
          ? `${f.tag ? f.tag + "@" : ""}${f.attr}`
          : f.tag || "text";
        const link = markdownCell(f.value);
        lines.push(`| ${p.slug || p.id} | ${f.kind} | ${where} | ${link} |`);
      }
    }
  }
  if (data.sitesAffected === 0) {
    lines.push("", t("elmslnAuditAllClear"));
  }
  return lines.join("\n") + "\n";
}

/**
 * Run `hax elmsln-audit`.
 * @returns {{ ok: boolean, data: object, lines: string[], markdown: string }}
 */
export function runElmslnAudit(commandRun, cwd = process.cwd()) {
  const options = commandRun.options || {};
  const hosts = parseHosts(options.hosts);
  if (hosts.length === 0) {
    throw new ElmslnAuditError(t("elmslnAuditNeedsHosts"));
  }
  let siteDirs;
  if (options.all) {
    const root = path.resolve(cwd, options.sitesIn || ".");
    if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
      throw new ElmslnAuditError(t("elmslnAuditNoFolder", { path: root }));
    }
    siteDirs = findSites(root);
  } else {
    const dir = path.resolve(cwd, options.site || ".");
    if (!isSiteDir(dir)) {
      throw new ElmslnAuditError(t("elmslnAuditNotASite", { path: dir }));
    }
    siteDirs = [dir];
  }
  const sites = [];
  const problems = [];
  for (const dir of siteDirs) {
    try {
      sites.push(auditSite(dir, hosts, !!options.includeUnrelated));
    } catch (e) {
      problems.push({ path: dir, error: e.message });
    }
  }
  const byKind = countKinds(sites);
  const findings = Object.values(byKind).reduce((a, b) => a + b, 0);
  const data = {
    hosts,
    sitesScanned: sites.length,
    sitesAffected: sites.filter((s) => s.pages.length > 0).length,
    sitesHidden: sites.filter((s) => s.hidden > 0).length,
    findings,
    byKind,
    sites,
    problems,
  };
  const lines = [
    t("elmslnAuditReportSummary", {
      affected: data.sitesAffected,
      sites: data.sitesScanned,
      findings,
    }),
  ];
  for (const s of sites) {
    if (s.pages.length > 0) {
      const n = s.pages.reduce((a, p) => a + p.findings.length, 0);
      lines.push(
        t("elmslnAuditSiteLine", {
          site: s.site,
          pages: s.pages.length,
          findings: n,
        }),
      );
    }
  }
  for (const p of problems) {
    lines.push(t("elmslnAuditSiteFailed", { path: p.path, reason: p.error }));
  }
  if (data.sitesHidden > 0) {
    lines.push(t("elmslnAuditHidden", { sites: data.sitesHidden }));
  }
  if (data.sitesAffected === 0 && problems.length === 0) {
    lines.push(t("elmslnAuditAllClear"));
  }
  return {
    ok: problems.length === 0,
    data,
    lines,
    markdown: auditMarkdown(data),
  };
}
