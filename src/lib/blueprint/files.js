// The pictures and documents of a converted site, brought into the new one, so that it keeps them when the old site is
// gone. A file is read once however many pages show it, by the rules the pages were read by (robots.txt, its delay).
//
// Nothing is guessed: what a file is comes from what the server says it is, and one that does not come over keeps its
// old address and is listed with the reason.
import { createHash } from "node:crypto";

const KINDS = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/avif": "avif",
  "image/svg+xml": "svg",
  "application/pdf": "pdf",
  "application/msword": "doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
    "docx",
  "application/vnd.ms-excel": "xls",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.ms-powerpoint": "ppt",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation":
    "pptx",
  "text/csv": "csv",
  "audio/mpeg": "mp3",
  "video/mp4": "mp4",
  "text/vtt": "vtt",
};
const DOCUMENT = /\.(pdf|docx?|xlsx?|pptx?|csv)$/i;
const ENDING =
  /\.(jpe?g|png|gif|webp|avif|svg|pdf|docx?|xlsx?|pptx?|csv|mp[34]|vtt)$/;
const MEDIA = /\.(mp3|mp4|vtt)$/i;

const unescape = (s) =>
  s
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
const escape = (s) =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
const ATTRIBUTE = /<([a-z][a-z0-9-]*)((?:\s+[\w-]+(?:="[^"]*")?)*)\s*>/g;
const PICTURED = new Set("media-image ddd-hero ddd-card img".split(" "));
const PLAYED = new Set("video-player audio-player".split(" "));

/** What an attribute of converted markup points at when that is a file to bring over; "" when it is not. */
function fileAt(tag, name, value, origin) {
  const url = unescape(value);
  if (!/^https?:\/\//.test(url)) return "";
  let u;
  try {
    u = new URL(url);
  } catch {
    return "";
  }
  if ((name === "source" || name === "src") && PICTURED.has(tag)) return url;
  if ((name === "source" || name === "track") && PLAYED.has(tag))
    return MEDIA.test(u.pathname) && bare(u) === bare(new URL(origin))
      ? url
      : "";
  // a document of the site's own; one somewhere else is somebody else's to keep
  if ((name === "href" || name === "link") && DOCUMENT.test(u.pathname))
    return bare(u) === bare(new URL(origin)) ? url : "";
  return "";
}
const bare = (u) => u.hostname.replace(/^www\./, "");
const eachFile = (html, origin, use) =>
  html.replace(ATTRIBUTE, (all, tag, attributes) =>
    all.replace(attributes, () =>
      attributes.replace(
        /(\s)([\w-]+)="([^"]*)"/g,
        (one, space, name, value) => {
          const url = fileAt(tag, name, value, origin);
          const now = url ? use(url) : null;
          return now ? `${space}${name}="${escape(now)}"` : one;
        },
      ),
    ),
  );

/** The addresses of every file some converted markup shows or links to, each once. */
export function filesIn(htmls, origin) {
  const found = new Set();
  for (const html of htmls)
    eachFile(html, origin, (url) => {
      found.add(url);
      return null;
    });
  return [...found];
}
/** Markup with the files that came over at their new addresses. */
export const withFiles = (html, origin, places) =>
  eachFile(html, origin, (url) => places.get(url) || null);

/**
 * Markup without the banners whose picture is gone from the old site too: white words on nothing cannot be read, so
 * they go back to being words on the page.
 */
export const withoutLost = (html, lost) =>
  html.replace(
    /<ddd-hero((?:\s+[\w-]+(?:="[^"]*")?)*)>([^]*?)<\/ddd-hero>/g,
    (all, attributes, inner) => {
      const of = (name) =>
        (new RegExp(`\\s${name}="([^"]*)"`).exec(attributes) || [])[1] || "";
      if (!lost.has(unescape(of("source")))) return all;
      const slot = /\sslot="[^"]*"/.exec(attributes);
      const words = `${of("heading") ? `<h2>${of("heading")}</h2>` : ""}${inner}`;
      return slot ? `<div${slot[0]}>${words}</div>` : words;
    },
  );

/** A file's name in the new site: its old one, tidied, with the ending of what it really is. */
export function nameFor(url, type) {
  const ending = KINDS[type.split(";")[0].trim().toLowerCase()];
  if (!ending) return "";
  let last = new URL(url).pathname.split("/").filter(Boolean).pop() || "";
  try {
    last = decodeURIComponent(last);
  } catch {
    // as it was written, then
  }
  let stem = last.toLowerCase();
  // image servers add an ending to the one a file had (photo.png.webp)
  while (ENDING.test(stem)) stem = stem.slice(0, stem.lastIndexOf("."));
  stem = stem
    .split(/[^\p{L}\p{N}_]/u)
    .filter(Boolean)
    .join("-")
    .slice(0, 80);
  return `${stem || "file"}.${ending}`;
}

/**
 * Bring files over. `fetchFile(url)` returns { ok, status, type, bytes }, `save(name, bytes)` the file's address in the
 * site. Returns { places: Map of old address to new, missed: [{ src, reason }], bytes }.
 */
export async function bringFiles(
  urls,
  {
    fetchFile,
    save,
    allowed = () => true,
    paceOf = () => 0,
    pause = 100,
    wait = (ms) => new Promise((r) => setTimeout(r, ms)),
    onStep = () => {},
  },
) {
  const places = new Map();
  const missed = [];
  const same = new Map();
  let bytes = 0;
  for (const [i, url] of urls.entries()) {
    const pace = Math.max(pause, paceOf(url));
    onStep({ read: i, of: urls.length, pause: pace });
    const miss = (reason) => missed.push({ src: url, reason });
    if (!allowed(url)) {
      miss("robots.txt");
      continue;
    }
    await wait(pace);
    try {
      const r = await fetchFile(url);
      const name = r.ok ? nameFor(url, r.type || "") : "";
      if (!r.ok) miss(`HTTP ${r.status}`);
      else if (!name) miss(r.type || "?");
      else if (!r.bytes.length) miss("0 bytes");
      else {
        // the same picture under two addresses is one file
        const hash = createHash("sha256").update(r.bytes).digest("hex");
        if (!same.has(hash)) {
          same.set(hash, await save(name, r.bytes));
          bytes += r.bytes.length;
        }
        places.set(url, same.get(hash));
      }
    } catch (e) {
      miss(e.message);
    }
  }
  return { places, missed, bytes };
}
