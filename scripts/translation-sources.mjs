/**
 * Which translations were made from English that has since been reworded?
 *
 * A missing translation is easy to see. One made from older English is not:
 * the file has text in it, so a translation pass takes it for finished and the
 * old meaning ships in every other language.
 *
 * scripts/translation-sources.json remembers, for each string of the CLI
 * (src/locales/create.en.json), a short hash of the English its translations
 * were made from. When the English no longer matches, the string is listed
 * here until it is translated again.
 *
 *   npm run translation-sources               list strings to retranslate
 *   npm run translation-sources -- --json     the same, for a tool to read
 *   npm run translation-sources -- --strict   exit 1 if there are any
 *   npm run translation-sources -- --record   after translating: remember the
 *       English now. A string stays listed while any language still has the
 *       text it had on the base branch (--base <ref>, default origin/main).
 *   npm run translation-sources -- --record --keep <key>
 *       the old translations still fit (a typo or punctuation fix)
 *
 * Changes that only touch English are expected to list strings and are never
 * blocked by it; the translation pass clears the list. The same check, with
 * the same options, is in haxtheweb/webcomponents.
 */
import { spawnSync } from "node:child_process";
import console from "node:console";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const RECORD = "scripts/translation-sources.json";
const LOCALES = "src/locales";
const ENGLISH = "create.en.json";

export const hashOf = (text) =>
  createHash("sha256").update(text).digest("hex").slice(0, 10);

const readStrings = (file) =>
  new Map(Object.entries(JSON.parse(fs.readFileSync(file, "utf8"))));

/** The CLI's other languages: code -> file. */
function languageFiles(root) {
  const found = new Map();
  for (const file of fs.readdirSync(path.join(root, LOCALES)).sort()) {
    const match = /^create\.([\w-]+)\.json$/.exec(file);
    if (match && file !== ENGLISH) {
      found.set(match[1], `${LOCALES}/${file}`);
    }
  }
  return found;
}

/** Compare the English now with the English the translations came from. */
export function compare(root) {
  const file = path.join(root, RECORD);
  const recorded = fs.existsSync(file) ? readStrings(file) : new Map();
  const translated = new Set();
  for (const locale of languageFiles(root).values()) {
    for (const [key, text] of readStrings(path.join(root, locale))) {
      if (text.trim()) {
        translated.add(key);
      }
    }
  }
  const current = new Map();
  const stale = [];
  for (const [key, english] of readStrings(path.join(root, LOCALES, ENGLISH))) {
    // nothing to be out of date yet
    if (!translated.has(key)) {
      continue;
    }
    const now = hashOf(english);
    const was = recorded.get(key);
    current.set(key, now);
    if (was && was !== now) {
      stale.push({ key, english, was });
    }
  }
  return { stale, current };
}

/** The strings of a language file as it is at a commit. */
function stringsAt(root, commit, file) {
  const show = spawnSync("git", ["show", `${commit}:${file}`], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  // a language added since then
  return show.status === 0
    ? new Map(Object.entries(JSON.parse(show.stdout)))
    : new Map();
}

/**
 * Remember the English now. A reworded string is only marked translated when
 * every language's text differs from the base branch, so a pass that covers
 * some languages cannot hide the rest.
 */
export function record(root, base, keep = new Set()) {
  const { stale, current } = compare(root);
  const waiting = [];
  const reworded = stale.filter(({ key }) => !keep.has(key));
  if (reworded.length) {
    const at = spawnSync("git", ["merge-base", "HEAD", base], {
      cwd: root,
      encoding: "utf8",
    });
    if (at.status !== 0) {
      throw new Error(`cannot find ${base}; fetch it or pass --base <ref>`);
    }
    const commit = at.stdout.trim();
    const languages = [...languageFiles(root)].map(([language, file]) => ({
      language,
      now: readStrings(path.join(root, file)),
      before: stringsAt(root, commit, file),
    }));
    for (const { key, was } of reworded) {
      const left = languages
        .filter(({ now }) => now.has(key))
        .filter(({ now, before }) => now.get(key) === before.get(key))
        .map(({ language }) => language);
      if (left.length) {
        current.set(key, was);
        waiting.push({ key, languages: left });
      }
    }
  }
  const sorted = Object.fromEntries(
    [...current].sort(([a], [b]) => (a < b ? -1 : 1)),
  );
  fs.writeFileSync(
    path.join(root, RECORD),
    `${JSON.stringify(sorted, null, 2)}\n`,
  );
  return { waiting, updated: stale.length - waiting.length };
}

/** The list in the job summary, when GitHub Actions runs this. */
function summary(stale) {
  if (!process.env.GITHUB_STEP_SUMMARY) {
    return;
  }
  const cell = (text) =>
    text.replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/\s+/g, " ");
  const out = ["## Translations made from older English", ""];
  if (stale.length) {
    out.push(
      `${stale.length} string(s) were reworded after they were translated. Nothing to do in a feature PR; the next translation pass picks them up.`,
      "",
      "| Key | English now |",
      "| --- | --- |",
      ...stale.map(({ key, english }) => `| ${cell(key)} | ${cell(english)} |`),
    );
  } else {
    out.push("None.");
  }
  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${out.join("\n")}\n`);
}

function main(argv) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const flags = new Set();
  const keep = new Set();
  let base = "origin/main";
  const args = argv[Symbol.iterator]();
  for (const arg of args) {
    if (arg === "--base") {
      base = args.next().value;
    } else if (arg === "--keep") {
      keep.add(args.next().value);
    } else if (["--record", "--json", "--strict"].includes(arg)) {
      flags.add(arg);
    } else {
      console.error(`translation-sources: unknown option ${arg}`);
      return 1;
    }
  }
  if (flags.has("--record")) {
    const { waiting, updated } = record(root, base, keep);
    console.log(
      `translation-sources: recorded, ${updated} reworded string(s) cleared`,
    );
    for (const { key, languages } of waiting) {
      const more = languages.length > 12 ? " ..." : "";
      console.log(
        `  still to translate: ${key} in ${languages.length} language(s): ${languages.slice(0, 12).join(" ")}${more}`,
      );
    }
    return 0;
  }
  const { stale } = compare(root);
  if (flags.has("--json")) {
    console.log(JSON.stringify(stale, null, 2));
  } else {
    for (const { key, english } of stale) {
      console.log(`  ${key}  ${english}`);
    }
    console.log(
      `translation-sources: ${stale.length} string(s) translated from older English`,
    );
  }
  summary(stale);
  return flags.has("--strict") && stale.length ? 1 : 0;
}

if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])
) {
  process.exitCode = main(process.argv.slice(2));
}
