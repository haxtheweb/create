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
];

// file extension -> group, exactly the formats HAXcms accepts for upload
// (SAFE_UPLOAD_FORMATS in haxcms-nodejs src/lib/mediaSettings.js)
const UPLOAD_GROUPS = {
  video: ["mp4", "mov", "webm"],
  audio: ["mp3"],
  images: ["jpg", "jpeg", "png", "gif", "webp"],
  captions: ["vtt"],
  documents: ["pdf", "doc", "docx", "ppt", "pptx", "xls", "xlsx", "csv", "rtf"],
  h5p: ["h5p"],
  maps: ["kmz"],
};
const EXT_GROUP = Object.fromEntries(
  Object.entries(UPLOAD_GROUPS).flatMap(([group, exts]) =>
    exts.map((ext) => [ext, group]),
  ),
);
const UNSUPPORTED_EXTS = new Set(
  "svg m4a m4v wav ogg oga ogv aac flac srt zip avi wmv flv tif tiff bmp heic key pages numbers odt odp ods epub swf kml mpg mpeg psd ai dwg skp 3dm".split(
    " ",
  ),
);

// name="value" attributes (HAX stores attributes double-quoted)
const ATTR_RE = /<([a-zA-Z][\w-]*)\b([^>]*)>/g;
const ONE_ATTR_RE = /\s([a-zA-Z_:][-a-zA-Z0-9_:.]*)="([^"]*)"/g;
const URL_RE = /(?:https?:)?\/\/[^\s"'<>()`\\]+/gi;
const TRAILING_JUNK = ".,;:!?]}";
const NODE_RE =
  /^(?:(?:https?:)?\/\/([^/]+))?\/?(?:\.\/)?(?:([a-z0-9_.-]+)\/)?node\/(\d+)(?:\/[^?#]*)?([?#].*)?$/i;
// attribute names that never hold a link
const NON_LINK_ATTRS = new Set([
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
const LINK_ATTRS = new Set([
  "href",
  "src",
  "source",
  "poster",
  "data",
  "srcset",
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

function extOf(pathname) {
  const base = pathname.split("/").pop() || "";
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.substring(dot + 1).toLowerCase() : "";
}

function parseUrl(value) {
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
  return "page-link";
}

/** a link value that is broken in a way only a person (or --fix-malformed) can fix */
export function isMalformed(value) {
  const v = value.trim();
  if (/^https?:=/i.test(v) || /^https?:\/{3,}/i.test(v)) {
    return true;
  }
  // a second address inside the link: /gd110/haxcms/Retrieved https://...
  const absolute = /^(?:https?:)?\/\//i.test(v);
  const rest = absolute ? v.replace(/^(?:https?:)?\/\//i, "") : v;
  if (/https?:\/\/[a-z0-9-]+\.[a-z]/i.test(rest)) {
    return true;
  }
  if (!absolute && /(?:^|\s)\/\/[a-z0-9-]+\.[a-z]{2,}/i.test(rest)) {
    return true;
  }
  // a query fragment pasted in as the link (flav=..., width=...)
  return /^[a-z_]+=/i.test(v);
}

// a malformed link counts when it was copied out of the old system: it is
// relative (it 404s in HAX) or names one of the old hosts somewhere inside
function mentionsHost(value, hosts) {
  if (!/^(?:https?:)?\/\//i.test(value.trim())) {
    return true;
  }
  for (const m of value.matchAll(/(?:https?:)?\/\/([a-z0-9.-]+)/gi)) {
    if (hostMatches(m[1], hosts)) {
      return true;
    }
  }
  return false;
}

function trimJunk(url) {
  let u = url;
  while (u.length > 0 && TRAILING_JUNK.includes(u[u.length - 1])) {
    u = u.substring(0, u.length - 1);
  }
  return u;
}

/**
 * Every finding in one page's HTML. siteDir lets files/... links be checked
 * against what the site actually has.
 * @returns {{kind:string, tag:string|null, attr:string|null, value:string}[]}
 */
export function auditHtml(html, hosts, siteDir = null) {
  const findings = [];
  const seen = new Set();
  const add = (kind, tag, attr, value) => {
    // one row per address per page: the migrate step rewrites every copy
    const key = `${kind}|${value}`;
    if (!seen.has(key)) {
      seen.add(key);
      findings.push({ kind, tag, attr, value });
    }
  };
  const text = String(html || "");
  for (const tagMatch of text.matchAll(ATTR_RE)) {
    const tag = tagMatch[1].toLowerCase();
    for (const attrMatch of tagMatch[2].matchAll(ONE_ATTR_RE)) {
      const attr = attrMatch[1].toLowerCase();
      // one pass, so "&amp;quot;" stays "&quot;" rather than becoming '"'
      const raw = attrMatch[2]
        .replace(/&(amp|quot);/g, (m, name) => (name === "amp" ? "&" : '"'))
        .trim();
      if (NON_LINK_ATTRS.has(attr) || raw.length === 0) {
        if (attr === "class" && /\btextbook_box\b/.test(raw)) {
          add("reading-box", tag, attr, raw);
        }
        continue;
      }
      const isLinkAttr = LINK_ATTRS.has(attr);
      if (isLinkAttr && isMalformed(raw) && mentionsHost(raw, hosts)) {
        add("malformed", tag, attr, raw);
        continue;
      }
      if (/^(?:https?:)?\/\//i.test(raw)) {
        const kind = classifyUrl(
          raw,
          hosts,
          tag === "iframe" && attr === "src",
        );
        if (kind) {
          add(kind, tag, attr, raw);
        }
        continue;
      }
      if (!isLinkAttr) {
        // an attribute that holds an address somewhere in its text (data-*, json)
        for (const m of raw.matchAll(URL_RE)) {
          const kind = classifyUrl(trimJunk(m[0]), hosts, false);
          if (kind) {
            add(kind, tag, attr, trimJunk(m[0]));
          }
        }
        continue;
      }
      if (raw.startsWith("/")) {
        add(NODE_RE.test(raw) ? "page-link" : "root-relative", tag, attr, raw);
        continue;
      }
      if (/^(?:\.\/)?node\/\d+/i.test(raw)) {
        add("page-link", tag, attr, raw);
        continue;
      }
      if (siteDir && /^(?:\.\/)?files\//i.test(raw)) {
        const rel = decodeURIComponent(
          raw.replace(/^\.\//, "").split(/[?#]/)[0],
        );
        const full = path.resolve(siteDir, rel);
        if (
          full.startsWith(path.resolve(siteDir) + path.sep) &&
          !fs.existsSync(full)
        ) {
          add("missing-file", tag, attr, raw);
        }
      }
    }
  }
  // addresses written as text, not in an attribute
  const bare = text.replace(/<[^>]*>/g, " ");
  for (const m of bare.matchAll(URL_RE)) {
    const value = trimJunk(m[0]);
    const kind = classifyUrl(value, hosts, false);
    if (kind) {
      add(kind, null, null, value);
    }
  }
  return findings;
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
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

/** Findings for one site, grouped by page. Never writes anything. */
export function auditSite(siteDir, hosts) {
  const site = readJson(path.join(siteDir, "site.json"));
  const items = Array.isArray(site.items) ? site.items : [];
  const pages = [];
  for (const item of items) {
    if (!item || typeof item.location !== "string") {
      continue;
    }
    const file = path.resolve(siteDir, item.location);
    if (
      !file.startsWith(path.resolve(siteDir) + path.sep) ||
      !fs.existsSync(file)
    ) {
      continue;
    }
    const findings = auditHtml(fs.readFileSync(file, "utf8"), hosts, siteDir);
    if (findings.length > 0) {
      pages.push({
        id: item.id || null,
        slug: item.slug || null,
        title: item.title || "",
        location: item.location,
        findings,
      });
    }
  }
  return {
    site: path.basename(siteDir),
    path: siteDir,
    title: site.title || "",
    pageCount: items.length,
    pages,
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
        const where = f.tag ? `${f.tag}${f.attr ? "@" + f.attr : ""}` : "text";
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
      sites.push(auditSite(dir, hosts));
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
