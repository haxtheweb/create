// Reading a site politely: robots.txt first, then the sitemap (or links when there is none), one page at a time.
// `fetcher(url)` returns { ok, status, url, type, text }; the command passes one built on haxcms-nodejs safeFetch.
import { decode, find, textOf } from "./html.js";
import { readPage } from "./fingerprint.js";
import { readStylesheet, sheetsOf } from "./css.js";

export const AGENT = "HAXBlueprint";
// the longest a timer can wait; a longer one would fire at once, the opposite of what was asked for
const LONGEST = 2 ** 31 - 1;
const NOT_PAGES =
  /\.(jpe?g|png|gif|webp|avif|svg|ico|css|m?js|json|xml|rss|atom|txt|pdf|zip|gz|mp[34]|mov|webm|wav|docx?|xlsx?|pptx?|csv|ics|woff2?|ttf|eot)$/i;
const NOT_CONTENT =
  /\/(wp-(admin|json|login|content|includes)|xmlrpc|feed|cart|checkout|account|login|logout|signin|signup|user|admin|search|cdn-cgi|create-account|my-account|(?:reset|forgot|lost)-password|m\/(?:create|reset|orders|bookings))(\/|\.php|$)/i;

/** One address per page: no query, fragment, index file or trailing slash. "" for anything that is not a page. */
export function pageAddress(href, from) {
  if (typeof href !== "string" || href.trim() === "") return "";
  let u;
  try {
    u = new URL(href.trim(), from);
  } catch {
    return "";
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return "";
  if (NOT_PAGES.test(u.pathname) || NOT_CONTENT.test(u.pathname)) return "";
  let path = u.pathname.replace(/\/(index|default)\.(html?|php|aspx?)$/i, "/");
  while (path.endsWith("/")) path = path.slice(0, -1);
  return `${u.origin}${path}`;
}
const bareHost = (h) => h.replace(/^www\./, "");

/** The rules robots.txt gives this crawler: { allowed(path), delay (seconds), sitemaps }. */
export function readRobots(text) {
  const groups = [];
  const sitemaps = [];
  let agents = null;
  let rules = null;
  for (const raw of String(text || "").split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    const at = line.indexOf(":");
    if (at < 1) continue;
    const key = line.slice(0, at).trim().toLowerCase();
    const value = line.slice(at + 1).trim();
    if (key === "sitemap") sitemaps.push(value);
    else if (key === "user-agent") {
      if (!agents || rules.length) {
        agents = [];
        rules = [];
        groups.push({ agents, rules });
      }
      agents.push(value.toLowerCase());
    } else if (rules && ["allow", "disallow", "crawl-delay"].includes(key))
      rules.push({ key, value });
  }
  const mine = groups.filter((g) => g.agents.includes(AGENT.toLowerCase()));
  const use = (
    mine.length ? mine : groups.filter((g) => g.agents.includes("*"))
  ).flatMap((g) => g.rules);
  const fits = (rule, path) => {
    const anchored = rule.endsWith("$");
    const parts = (anchored ? rule.slice(0, -1) : rule).split("*");
    if (!path.startsWith(parts[0])) return false;
    let i = parts[0].length;
    for (const p of parts.slice(1)) {
      const f = path.indexOf(p, i);
      if (f < 0) return false;
      i = f + p.length;
    }
    return !anchored || i === path.length || parts[parts.length - 1] === "";
  };
  const delay = use.find((r) => r.key === "crawl-delay");
  return {
    sitemaps,
    delay: delay ? Math.max(0, parseFloat(delay.value) || 0) : 0,
    // the longest rule that fits decides, and allow wins a tie (RFC 9309)
    allowed(path) {
      let best = null;
      for (const r of use) {
        if (r.key === "crawl-delay" || r.value === "" || !fits(r.value, path))
          continue;
        if (
          !best ||
          r.value.length > best.value.length ||
          (r.value.length === best.value.length && r.key === "allow")
        )
          best = r;
      }
      return !best || best.key === "allow";
    },
  };
}

/** The addresses in a sitemap's <loc> elements, CDATA or not. */
const locs = (xml) =>
  String(xml)
    .split(/<loc>/i)
    .slice(1)
    .map((part) => {
      const text = part.slice(0, part.search(/<\/loc>/i)).trim();
      return decode(
        text.startsWith("<![CDATA[")
          ? text.slice(9, text.indexOf("]]>"))
          : text,
      ).trim();
    });

/** Take turns between the sections of a site, so a big blog cannot crowd out its other templates. */
export function spread(urls, max) {
  const sections = new Map();
  for (const u of urls) {
    const parts = new URL(u).pathname.split("/").filter(Boolean);
    const key = `${parts.length > 1 ? parts[0] : ""}:${parts.length}`;
    if (!sections.has(key)) sections.set(key, []);
    sections.get(key).push(u);
  }
  const lists = [...sections.values()];
  const out = [];
  for (let i = 0; out.length < max && lists.some((l) => i < l.length); i++)
    for (const l of lists) if (i < l.length && out.length < max) out.push(l[i]);
  return out;
}

/** Crawl a site: { start, pages, found, skipped, failed, source }. `onStep` hears of every page asked for. */
export async function crawl(address, options) {
  const {
    fetcher,
    max = 40,
    delay = 500,
    wait = (ms) => new Promise((r) => setTimeout(r, ms)),
    onStep = () => {},
    menuFirst = false,
  } = options;
  const tryFetch = async (url, again = true) => {
    try {
      return await fetcher(url);
    } catch (e) {
      // a busy server gets one more chance; anything else (no such host, a bad certificate) will not change
      if (again && /timed out|ECONNRESET|socket hang up/i.test(e.message)) {
        await wait(5000);
        return tryFetch(url, false);
      }
      return {
        ok: false,
        status: 0,
        url,
        type: "",
        text: "",
        error: e.message,
      };
    }
  };
  const given = new URL(address);
  const robotsAt = async (origin) => {
    const r = await tryFetch(`${origin}/robots.txt`);
    // RFC 9309: a server that cannot say (5xx, no answer) is read as "not now"; a missing file allows everything
    if (r.status >= 500 || r.status === 0)
      throw new Error(
        `${origin} did not answer its robots.txt (${r.error || `HTTP ${r.status}`})`,
      );
    return readRobots(r.ok && !/html/i.test(r.type) ? r.text : "");
  };
  let robots = await robotsAt(given.origin);
  if (!robots.allowed(given.pathname))
    throw new Error(`robots.txt does not allow ${given.href}`);
  const first = await tryFetch(given.href);
  if (!first.ok)
    throw new Error(
      `${given.href} could not be read (${first.error || `HTTP ${first.status}`})`,
    );
  // the site may answer from another address (https, www); that one is the site from here on
  const home = new URL(first.url || given.href);
  if (home.origin !== given.origin) robots = await robotsAt(home.origin);
  // a site that names its own pace gets that pace, however slow, for everything read from it
  const asked = Math.min(robots.delay * 1000, LONGEST);
  const pause = Math.max(delay, asked);
  // an address with a path (example.edu/president, sites.google.com/view/name) is a site of its own on a host it
  // shares: stay under that path. One given without a path is the whole site, wherever its front page really is
  // (/Pages/home.aspx, /en/); a page of its own (/en.html) stands for what is below it too (/en/news.html)
  let base =
    given.pathname === "/"
      ? ""
      : pageAddress(home.href, home.href)
          .slice(home.origin.length)
          .replace(/\.(html?|php|aspx?)$/i, "");
  const sameSite = (href, from) => {
    const a = pageAddress(href, from);
    if (!a) return "";
    const u = new URL(a);
    if (bareHost(u.hostname) !== bareHost(home.hostname)) return "";
    if (
      base &&
      u.pathname.replace(/\.(html?|php|aspx?)$/i, "") !== base &&
      !u.pathname.startsWith(`${base}/`)
    )
      return "";
    return `${home.origin}${u.pathname === "/" ? "" : u.pathname}`;
  };

  // sitemaps: the ones robots.txt names, or the usual place; an index leads to more
  const listed = new Set();
  const maps = robots.sitemaps.length
    ? [...robots.sitemaps]
    : [`${home.origin}/sitemap.xml`];
  const seenMaps = new Set();
  while (maps.length && seenMaps.size < 12) {
    let m;
    try {
      m = new URL(maps.shift(), home).href;
    } catch {
      continue;
    }
    if (
      seenMaps.has(m) ||
      bareHost(new URL(m).hostname) !== bareHost(home.hostname)
    )
      continue;
    seenMaps.add(m);
    if (asked && !(fetcher.has && fetcher.has(m))) await wait(asked);
    const r = await tryFetch(m);
    if (!r.ok || !/<(urlset|sitemapindex)/i.test(r.text)) continue;
    const isIndex = /<sitemapindex/i.test(r.text);
    for (const l of locs(r.text)) {
      if (isIndex) maps.push(l);
      else {
        const a = sameSite(l, home.href);
        if (a) listed.add(a);
      }
    }
  }

  const homeAddress = sameSite(home.href, home.href) || home.origin;
  const seen = new Set([homeAddress]);
  const pages = [];
  const failed = [];
  let skipped = 0;
  const linksOf = (page) =>
    find(page.root, (n) => n.tag === "a")
      .map((n) => sameSite(n.attrs.get("href"), page.at))
      .filter(Boolean);
  // the same page at two addresses (/ and /home) would look like a template that never changes
  const words = new Set();
  const keep = (address, r) => {
    const page = { ...readPage(address, r.text), at: r.url || address };
    const said = textOf(page.root);
    if (said.length > 200 && words.has(said)) return page;
    words.add(said);
    pages.push(page);
    return page;
  };
  const start = keep(homeAddress, first);

  const usesMap = listed.size > 1;
  let queue = usesMap
    ? spread(
        [...listed].filter((u) => u !== homeAddress),
        max * 2,
      )
    : linksOf(start);
  // nothing under the path given: it was one page of a site (example.edu/about), not a site of its own
  if (base && !queue.length) {
    base = "";
    queue = linksOf(start);
  }
  // for a conversion the pages the site's own menus lead to are the ones it cannot do without
  if (menuFirst) {
    const menus = find(
      start.root,
      (n) =>
        n.tag === "nav" ||
        n.tag === "header" ||
        n.attrs.get("role") === "navigation",
    );
    const named = new Set(
      menus.flatMap((n) => linksOf({ root: n, at: start.at })),
    );
    // a menu can name more pages than are read: its first row before what hangs under it
    const depth = new Map();
    for (const a of menus.flatMap((n) => find(n, (x) => x.tag === "a"))) {
      const to = sameSite(a.attrs.get("href"), start.at);
      let d = 0;
      for (let up = a.parent; up; up = up.parent) if (up.tag === "li") d++;
      if (to) depth.set(to, Math.min(d || 9, depth.get(to) ?? 9));
    }
    const ranked = [...named].sort((a, b) => depth.get(a) - depth.get(b));
    queue = [...new Set([...ranked, ...queue])].filter(
      (u) => u !== homeAddress,
    );
  }
  const found = new Set([homeAddress, ...(usesMap ? listed : queue)]);
  // a sitemap can name three pages of a site that has thousands: when it runs out, the links on its pages go on
  const linked = usesMap ? linksOf(start) : [];
  while (pages.length < max) {
    if (!queue.length) {
      queue = spread(
        [...new Set(linked.splice(0))].filter((u) => !seen.has(u)),
        max * 2,
      );
      if (!queue.length) break;
      for (const u of queue) found.add(u);
    }
    onStep({ read: pages.length, of: Math.min(max, found.size), pause });
    const url = queue.shift();
    if (seen.has(url)) continue;
    seen.add(url);
    if (!robots.allowed(new URL(url).pathname)) {
      skipped++;
      continue;
    }
    // a page a cache already holds costs the site nothing, so there is nothing to wait for
    if (!(fetcher.has && fetcher.has(url))) await wait(pause);
    const r = await tryFetch(url);
    if (r.status === 429 || r.status === 503)
      throw new Error(
        `${home.hostname} asked for fewer requests (HTTP ${r.status}); stopped after ${pages.length} pages`,
      );
    if (!r.ok || !/html/i.test(r.type)) {
      failed.push({ url, status: r.status });
      continue;
    }
    const answered = sameSite(r.url || url, url);
    if (!answered) continue; // it left the site
    if (answered !== url) {
      if (seen.has(answered)) continue;
      seen.add(answered);
    }
    const page = keep(answered, r);
    if (usesMap) linked.push(...linksOf(page));
    else
      for (const l of linksOf(page))
        if (!found.has(l)) {
          found.add(l);
          queue.push(l);
        }
  }
  return {
    start: home.href,
    pages,
    found: found.size,
    skipped,
    failed,
    source: usesMap ? "sitemap" : "links",
    sameSite,
    // the wait between two requests that robots.txt asks for (ms), for what else is read from this site
    paceOf: (url) => (new URL(url).origin === home.origin ? asked : 0),
    // for what else a page needs read (its stylesheets), by the same rules
    allowed: (url) =>
      new URL(url).origin !== home.origin ||
      robots.allowed(new URL(url).pathname),
  };
}

const MAX_SHEETS = 80;
/**
 * The stylesheets of some pages, read once each: a function giving the read ones of a page, in order. A sheet that does
 * not answer styles nothing, as in a browser.
 */
export async function readSheets(
  pages,
  { fetcher, allowed, wait, pause = 200, paceOf = () => 0 },
) {
  const read = new Map();
  const get = async (url, depth) => {
    if (read.has(url) || read.size >= MAX_SHEETS) return;
    read.set(url, []);
    if (!allowed(url)) return;
    if (!(fetcher.has && fetcher.has(url)))
      await (wait || ((ms) => new Promise((r) => setTimeout(r, ms))))(
        Math.max(pause, paceOf(url)),
      );
    let r;
    try {
      r = await fetcher(url);
    } catch {
      return;
    }
    if (!r.ok || /html/i.test(r.type)) return;
    read.set(
      url,
      await withImports(
        readStylesheet(r.text, r.url || url),
        r.url || url,
        depth,
      ),
    );
  };
  const withImports = async (sheet, base, depth) => {
    const out = [];
    for (const i of sheet.imports) {
      let url;
      try {
        url = new URL(i, base);
      } catch {
        continue;
      }
      if (depth > 3 || !/^https?:$/.test(url.protocol)) continue;
      await get(url.href, depth + 1);
      out.push(...(read.get(url.href) || []));
    }
    return [...out, sheet];
  };
  const own = new Map();
  for (const page of pages) {
    const sheets = [];
    for (const s of sheetsOf(page)) {
      if (s.url) await get(s.url, 0);
      sheets.push(
        s.url
          ? { url: s.url }
          : await withImports(
              readStylesheet(s.css, page.at || page.url),
              page.at || page.url,
              0,
            ),
      );
    }
    own.set(page, sheets);
  }
  return (page) =>
    (own.get(page) || []).flatMap((s) => (s.url ? read.get(s.url) || [] : s));
}
