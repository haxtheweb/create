#!/usr/bin/env node
// `hax blueprint batch`: convert a list of websites, one after another or a few at a time, for as long as it takes.
//
//   hax blueprint batch sites.json                      # a seed list, or a text file with an address on each line
//   hax blueprint batch sites.json --into runs --jobs 3 # where it goes, and how many sites at once
//
// Every site is converted by a `hax blueprint convert` of its own, so one that fails, hangs or runs out of memory costs
// only itself. The same command run again goes on where it stopped, and tries the ones that failed again. The folder it leaves:
//
//   sites/<name>/                 the HAX site
//   results/<name>.json           what happened, in short
//   results/<name>.full.json      what `convert --format json` says
//   results/<name>-1.jpg          the old page (left) and the new one (right)
//   blueprints.json               every blueprint the run worked out that did not ship with the CLI
//   results.json, index.html      all of it together
//
// Pages read are kept in `pages/`, so doing a site again (`--redo`) reads none of its pages twice.
import * as fs from "node:fs";
import * as path from "node:path";
import { execFile, spawn } from "node:child_process";
import { t } from "../i18n.js";
import { BlueprintError, addToLibrary, readLibrary } from "./blueprint.js";

const MINUTE = 60 * 1000;
// how long one site may take, and a page may take to draw
const SITE_TIME = 45 * MINUTE;
const PAGE_TIME = 45 * 1000;
const WIDE = 1280;
const TALL = 3600;
// an old page has to be longer than this for its length to say something
const SHORT = 1200;

/** The addresses in a list: a seed file, a JSON array, or text with one on each line (# starts a comment). */
export function readList(file) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    throw new BlueprintError(t("blueprintNoSeedFile", { file }));
  }
  let list;
  if (/^\s*[[{]/.test(text)) {
    try {
      const data = JSON.parse(text);
      list = Array.isArray(data) ? data : data.sites;
    } catch {
      list = null;
    }
  } else
    list = text
      .split(/\r?\n/)
      .map((l) => l.replace(/(^|\s)#.*$/, "").trim())
      .filter(Boolean);
  if (!Array.isArray(list))
    throw new BlueprintError(t("blueprintBadSeedFile", { file }));
  const names = new Set();
  const out = [];
  for (const one of list) {
    const url = typeof one === "string" ? one : one && one.url;
    if (typeof url !== "string" || !url) continue;
    const name = siteName(url);
    if (names.has(name)) continue;
    names.add(name);
    out.push({
      url,
      name,
      ...(one.platform ? { expected: one.platform } : {}),
    });
  }
  if (!out.length)
    throw new BlueprintError(t("blueprintBadSeedFile", { file }));
  return out;
}

/** A folder name for an address: letters, digits and dashes, starting with a letter. */
export function siteName(address) {
  const name = address
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .join("-")
    .slice(0, 60)
    .replace(/-+$/, "");
  return /^[a-z]/.test(name) ? name : `site-${name}`;
}

/** The converted pages with how many words each has now. */
export function withWords({ pages, items }) {
  const count = new Map(
    items.map((i) => [
      i.slug,
      (i.content.replace(/<[^>]*>/g, " ").match(/\S+/g) || []).length,
    ]),
  );
  return pages.map((p) => ({ ...p, words: count.get(p.slug) || 0 }));
}

/** The pages worth a picture: the first, the one with the most words, and one from the middle. */
export function pagesToShow(pages) {
  const [first, ...rest] = pages;
  if (!first) return [];
  const long = [...rest].sort((a, b) => (b.words || 0) - (a.words || 0));
  return [
    ...new Set(
      [first, long[0], long[Math.floor(long.length / 2)]].filter(Boolean),
    ),
  ];
}

/** How often a sentence is cut in two by a button that was a link in it: what is after the button goes on from before. */
export function cutSentences(items) {
  return items.reduce(
    (n, i) =>
      n +
      (
        i.content.match(
          /<\/simple-cta>\s*<p(?:\s[^>]*)?>\s*(?:[,.;:)]|[a-z]+\s)/g,
        ) || []
      ).length,
    0,
  );
}

/** The pages that came out far longer than the old ones: something folded away there is open here, or is not content. */
export function farLonger(shots) {
  return shots.filter(
    (s) =>
      s.height &&
      s.old &&
      // a page as low as the window is a refusal, or scrolls inside itself
      s.old.height >= SHORT &&
      s.height > s.old.height * 4,
  );
}

/** What a site has less of than after the run before this one. */
export function worse(r) {
  const was = r.was;
  if (!was || !was.ok) return [];
  const taller = (r.shots || []).filter((s) => {
    const old = (was.shots || []).find((x) => x.slug === s.slug);
    return old && old.height && s.height > old.height * 2;
  });
  return [
    // a shorter menu is often the better one; one that is gone is not
    was.menu > 1 && r.menu < 2 && `menu ${was.menu} to ${r.menu}`,
    r.pages < was.pages * 0.9 && `pages ${was.pages} to ${r.pages}`,
    r.words < was.words * 0.9 && `words ${was.words} to ${r.words}`,
    taller.length && `twice as long: ${taller.map((s) => s.slug).join(", ")}`,
  ].filter(Boolean);
}

/** What a site's run came to, in the few numbers that say whether to look at it. */
export function summaryOf(site, data) {
  const c = data.converted;
  const kept = c.pages.filter((p) => typeof p.kept === "number");
  const notes = {};
  for (const n of c.notes) {
    const key =
      n.kind && n.what === "left out" ? `left out: ${n.kind}` : n.what;
    notes[key] = (notes[key] || 0) + 1;
  }
  return {
    ...site,
    ok: true,
    platform: data.platform,
    pages: c.pages.length,
    skipped: (c.skipped || []).length,
    words: withWords(c).reduce((n, p) => n + p.words, 0),
    under95: kept.filter((p) => p.kept < 0.95).map((p) => p.slug),
    files: data.files
      ? {
          copied: data.files.copied,
          mb: +(data.files.bytes / 1048576).toFixed(1),
          missed: data.files.missed.length,
        }
      : null,
    needsBrowser: Boolean(data.needsBrowser),
    unnamedParts: ((data.parts && data.parts.list) || []).filter((p) => !p.kind)
      .length,
    menu: c.items.filter((i) => !i.parent && !(i.metadata || {}).hideInMenu)
      .length,
    footer: Boolean(c.footer),
    cut: cutSentences(c.items),
    notes,
  };
}

/** What to look at in a site, as short names; an empty list is a site that came over well. */
export function troubles(r) {
  if (!r.ok) return ["failed"];
  const shots = r.shots || [];
  const long = farLonger(shots);
  return [
    ...worse(r).map((x) => `worse than last time: ${x}`),
    long.length && `far longer: ${long.map((s) => s.slug).join(", ")}`,
    r.cut && `${r.cut} sentences cut by a button`,
    r.needsBrowser && "needs a browser",
    r.pages < 2 && "one page",
    r.under95.length && `words lost on ${r.under95.length}`,
    r.menu < 2 && "no menu",
    r.expected && r.platform !== r.expected && "other platform",
    r.files && r.files.missed > 0 && `${r.files.missed} files missed`,
    shots.some((s) => s.broken) &&
      `${shots.reduce((n, s) => n + (s.broken || 0), 0)} broken pictures`,
    shots.some((s) => s.wide) && "wider than the screen",
    shots.some((s) => s.error) && "no picture taken",
  ].filter(Boolean);
}

/** Run `hax` as a process of its own. */
const runHax = (args, cwd, timeout) =>
  new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      [process.argv[1], ...args],
      { cwd, timeout, killSignal: "SIGKILL", maxBuffer: 64 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (!error) resolve(stdout);
        else if (error.killed)
          reject(
            new Error(t("blueprintBatchSlow", { minutes: timeout / MINUTE })),
          );
        else {
          // the last line is the reason; what is before it is progress
          const said = String(stderr || "")
            .split("\u001b")
            .map((x) => x.replace(/^\[[0-9;]*[A-Za-z]/, ""))
            .join("")
            .trim()
            .split(/[\r\n]+/);
          reject(new Error(said[said.length - 1] || error.message));
        }
      },
    );
  });

/** The site running on this computer: { url, stop }. */
async function serve(dir) {
  const own = process.platform !== "win32";
  const child = spawn(
    process.execPath,
    [process.argv[1], "serve", "--y", "--no-i", "--skip"],
    { cwd: dir, detached: own, stdio: ["ignore", "pipe", "pipe"] },
  );
  const stop = () => {
    try {
      // it starts a server of its own, which has to stop with it
      if (own) process.kill(-child.pid, "SIGTERM");
      else child.kill();
    } catch {
      // it had stopped already
    }
    process.off("exit", stop);
  };
  process.on("exit", stop);
  let said = "";
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(t("blueprintBatchNoServer"))),
      60 * 1000,
    );
    const read = (chunk) => {
      said += chunk;
      const m = /(?:127\.0\.0\.1|localhost):(\d+)/.exec(said);
      if (!m) return;
      clearTimeout(timer);
      resolve(`http://127.0.0.1:${m[1]}`);
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    child.on("exit", () => {
      clearTimeout(timer);
      reject(new Error(t("blueprintBatchNoServer")));
    });
  }).catch((e) => {
    stop();
    throw e;
  });
  for (let i = 0; i < 60; i++) {
    const up = await fetch(url).then(
      (r) => r.ok,
      () => false,
    );
    if (up) return { url, stop };
    await new Promise((r) => setTimeout(r, 500));
  }
  stop();
  throw new Error(t("blueprintBatchNoServer"));
}

/** A camera on the Chrome of this computer, or null when there is none. */
export async function openCamera() {
  let launch;
  try {
    ({ launch } = await import("puppeteer-core"));
  } catch {
    return null;
  }
  const given = process.env.PUPPETEER_EXECUTABLE_PATH;
  const ways = [
    ...(given ? [{ executablePath: given }] : []),
    { channel: "chrome" },
    ...["chromium", "chromium-browser"]
      .map((n) => `/usr/bin/${n}`)
      .concat("/snap/bin/chromium")
      .filter((f) => fs.existsSync(f))
      .map((executablePath) => ({ executablePath })),
  ];
  // Chrome cannot make its sandbox as root, which is how containers run
  const args = process.getuid && process.getuid() === 0 ? ["--no-sandbox"] : [];
  for (const way of ways)
    try {
      return await launch({ ...way, headless: true, args });
    } catch {
      // the next way
    }
  return null;
}

/** A picture of a page and what a look at it says. */
async function look(browser, url) {
  const page = await browser.newPage();
  try {
    await page.setViewport({ width: WIDE, height: 900 });
    await page.goto(url, { waitUntil: "load", timeout: PAGE_TIME });
    // pictures that wait for someone to scroll to them, then whatever moves in
    await page.evaluate(async (tall) => {
      for (let y = 0; y < tall; y += 600) {
        globalThis.scrollTo(0, y);
        await new Promise((r) => setTimeout(r, 250));
      }
      globalThis.scrollTo(0, 0);
    }, TALL);
    await new Promise((r) => setTimeout(r, 4000));
    const found = await page.evaluate(() => {
      const pictures = [];
      const walk = (root) => {
        for (const e of root.querySelectorAll("*")) {
          if (e.localName === "img" && e.getAttribute("src")) pictures.push(e);
          if (e.shadowRoot) walk(e.shadowRoot);
        }
      };
      walk(globalThis.document);
      const { documentElement: root, body } = globalThis.document;
      return {
        pictures: pictures.length,
        broken: pictures.filter((i) => i.complete && !i.naturalWidth).length,
        wide: root.scrollWidth > root.clientWidth + 4,
        height: Math.max(root.scrollHeight, body.scrollHeight),
      };
    });
    const height = Math.min(TALL, Math.max(900, found.height));
    await page.setViewport({ width: WIDE, height });
    await new Promise((r) => setTimeout(r, 1000));
    const image = await page.screenshot({
      type: "jpeg",
      quality: 70,
      encoding: "base64",
    });
    return { ...found, image };
  } finally {
    await page.close().catch(() => {});
  }
}

/** The old page and the new one in one picture. */
async function pair(browser, before, after, file) {
  const page = await browser.newPage();
  try {
    await page.setViewport({ width: 1300, height: 800 });
    const img = (x) =>
      x && x.image
        ? `<img src="data:image/jpeg;base64,${x.image}" alt="">`
        : "<div></div>";
    await page.setContent(
      `<style>body{margin:0;display:flex;gap:20px;align-items:flex-start;background:#c00}img,div{width:640px;display:block}</style>${img(before)}${img(after)}`,
      { waitUntil: "load" },
    );
    await page.screenshot({
      path: file,
      type: "jpeg",
      quality: 65,
      fullPage: true,
    });
  } finally {
    await page.close().catch(() => {});
  }
}

async function takePictures(browser, dir, pages, results, name) {
  const shots = [];
  const server = await serve(dir);
  try {
    for (const [i, p] of pages.entries()) {
      const file = `${name}-${i + 1}.jpg`;
      const at = `${server.url}/${i === 0 ? "" : p.slug}`;
      const seen = [null, null];
      const errors = [];
      for (const [k, url] of [p.url, at].entries())
        try {
          seen[k] = await look(browser, url);
        } catch (e) {
          errors.push(`${k ? "new" : "old"}: ${e.message.split("\n")[0]}`);
        }
      const [before, after] = seen;
      if (before || after)
        await pair(browser, before, after, path.join(results, file));
      const { image, ...now } = after || {};
      shots.push({
        url: p.url,
        slug: p.slug,
        ...(before || after ? { file } : {}),
        ...now,
        ...(before
          ? { old: { pictures: before.pictures, height: before.height } }
          : {}),
        ...(errors.length ? { error: errors.join("; ") } : {}),
      });
    }
  } finally {
    server.stop();
  }
  return shots;
}

const escape = (s) =>
  String(s).replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );

/** The report as a page: the sites with something to look at first. */
export function reportPage(rows) {
  const card = (r) => {
    const all = troubles(r);
    const about = r.ok
      ? t("blueprintBatchRow", {
          platform: r.platform,
          pages: r.pages,
          files: r.files ? r.files.copied : 0,
          mb: r.files ? r.files.mb : 0,
        })
      : r.error;
    return `<section><h2><a href="${escape(/^https?:/i.test(r.url) ? r.url : `https://${r.url}`)}">${escape(r.name)}</a></h2>
<p>${escape(about)}</p>${all.length ? `<p><strong>${escape(all.join(", "))}</strong></p>` : ""}
${(r.shots || [])
  .filter((s) => s.file)
  .map(
    (s) =>
      `<a href="results/${escape(s.file)}"><img loading="lazy" src="results/${escape(s.file)}" alt="${escape(t("blueprintBatchAlt", { page: s.slug }))}"></a>`,
  )
  .join("\n")}</section>`;
  };
  const sorted = [...rows].sort(
    (a, b) => troubles(b).length - troubles(a).length,
  );
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>${escape(t("blueprintBatchTitle"))}</title>
<style>:root{color-scheme:light dark}body{font:16px/1.5 system-ui,sans-serif;margin:2rem auto;max-width:80rem;padding:0 1rem}section{border-top:1px solid;padding:1rem 0}img{width:24rem;max-width:100%;height:20rem;object-fit:cover;object-position:top}</style></head>
<body><h1>${escape(t("blueprintBatchTitle"))}</h1><p>${escape(t("blueprintBatchHelp"))}</p>
${sorted.map(card).join("\n")}
</body></html>
`;
}

/** Convert every site of a list. `seams` stands in for the processes and the browser in tests. */
export async function runBatch(listFile, cwd, options = {}, seams = {}) {
  const sites = readList(path.resolve(cwd, listFile));
  const home = path.resolve(cwd, options.into || "blueprint-batch");
  const at = (...p) => path.join(home, ...p);
  for (const d of ["sites", "results", "pages"])
    fs.mkdirSync(at(d), { recursive: true });
  const run = seams.run || runHax;
  const say = seams.say || ((line) => process.stderr.write(`${line}\n`));
  const camera =
    options.shots === false ? null : await (seams.openCamera || openCamera)();
  if (!camera && options.shots !== false) say(t("blueprintBatchNoChrome"));
  const read = (file) => {
    try {
      return JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      return null;
    }
  };
  const write = (file, data) => {
    // a run can be stopped at any moment, and half a file would count as a site that is done
    fs.writeFileSync(`${file}.part`, data);
    fs.renameSync(`${file}.part`, file);
  };
  const report = () => {
    const rows = sites
      .map((s) => read(at("results", `${s.name}.json`)))
      .filter(Boolean);
    write(at("results.json"), `${JSON.stringify(rows, null, 2)}\n`);
    write(at("index.html"), reportPage(rows));
    return rows;
  };
  // forgotten before anything starts, so that a redo that is stopped goes on with the plain command
  if (options.redo)
    for (const s of sites) {
      const file = at("results", `${s.name}.json`);
      const old = read(file);
      if (!old) continue;
      // what it is compared with; one run back is enough
      delete old.was;
      write(at("results", `${s.name}.last.json`), JSON.stringify(old));
      fs.rmSync(file, { force: true });
    }
  // a site that failed is tried again: what was wrong is often gone by then
  const waiting = sites.filter(
    (s) => !(read(at("results", `${s.name}.json`)) || {}).ok,
  );
  say(
    t("blueprintBatchStart", {
      count: waiting.length,
      done: sites.length - waiting.length,
      folder: home,
    }),
  );
  // two servers looking for a free port at once find the same one, so pictures are taken one site at a time
  let turn = Promise.resolve();
  const inTurn = (work) => {
    const mine = turn.then(work);
    turn = mine.catch(() => {});
    return mine;
  };
  // an interrupted run takes the site it had running with it
  const stopped = () => process.exit(130);
  process.once("SIGINT", stopped);
  process.once("SIGTERM", stopped);
  let count = 0;
  const one = async (site) => {
    const began = Date.now();
    const full = at("results", `${site.name}.full.json`);
    const found = at("results", `${site.name}.blueprints.json`);
    const dir = at("sites", site.name);
    let row;
    try {
      // what a stopped run or an earlier one left
      for (const f of [dir, full, found])
        fs.rmSync(f, { recursive: true, force: true });
      await run(
        [
          "blueprint",
          "convert",
          site.url,
          "--site",
          site.name,
          "--cache",
          at("pages"),
          "--save",
          found,
          "--format",
          "json",
          "--out",
          full,
          ...(options.max ? ["--max", String(options.max)] : []),
          ...(options.files === false ? ["--no-files"] : []),
        ],
        at("sites"),
        SITE_TIME,
      );
      const data = read(full);
      if (!data || !data.converted)
        throw new Error(t("blueprintBatchNoResult"));
      row = summaryOf(site, data);
      if (!row.pages) throw new Error(t("blueprintBatchNoPages"));
      if (camera)
        try {
          row.shots = await inTurn(() =>
            (seams.takePictures || takePictures)(
              camera,
              dir,
              pagesToShow(withWords(data.converted)),
              at("results"),
              site.name,
            ),
          );
        } catch (e) {
          row.shots = [{ error: e.message }];
        }
    } catch (e) {
      row = { ...site, ok: false, error: e.message };
    }
    const was = read(at("results", `${site.name}.last.json`));
    if (was) row.was = was;
    row.minutes = +((Date.now() - began) / MINUTE).toFixed(1);
    write(
      at("results", `${site.name}.json`),
      `${JSON.stringify(row, null, 2)}\n`,
    );
    report();
    const wrong = row.ok ? troubles(row).join(", ") : row.error;
    say(
      `[${++count}/${waiting.length}] ${row.ok ? "ok" : "--"}  ${site.name}  ${row.minutes} min${wrong ? `  ${wrong}` : ""}`,
    );
  };
  try {
    const queue = [...waiting];
    const jobs = Math.max(1, Math.min(options.jobs || 3, 8));
    await Promise.all(
      Array.from({ length: jobs }, async () => {
        while (queue.length) await one(queue.shift());
      }),
    );
  } finally {
    process.off("SIGINT", stopped);
    process.off("SIGTERM", stopped);
    if (camera) await camera.close();
  }
  const rows = report();
  const library = [];
  for (const s of sites)
    addToLibrary(
      library,
      readLibrary(at("results", `${s.name}.blueprints.json`)),
    );
  write(at("blueprints.json"), `${JSON.stringify(library, null, 2)}\n`);
  const good = rows.filter((r) => r.ok);
  const totals = {
    sites: rows.length,
    converted: good.length,
    clean: good.filter((r) => !troubles(r).length).length,
    pages: good.reduce((n, r) => n + r.pages, 0),
    blueprints: library.length,
    folder: home,
  };
  return {
    ok: good.length > 0,
    data: { totals, sites: rows },
    lines: ["", t("blueprintBatchTotal", totals)],
  };
}
