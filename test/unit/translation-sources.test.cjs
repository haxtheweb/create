"use strict";

// scripts/translation-sources.mjs lists CLI strings whose English was reworded
// after they were translated, until every language has new text.
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const assert = require("node:assert/strict");

const tool = import("../../scripts/translation-sources.mjs");
const ROOT = path.join(__dirname, "../..");

function git(root, ...args) {
  execFileSync(
    "git",
    [
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.com",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { cwd: root },
  );
}

const write = (root, lang, data) =>
  fs.writeFileSync(
    path.join(root, `src/locales/create.${lang}.json`),
    JSON.stringify(data),
  );

/** a CLI whose translations match their English */
async function repo(t) {
  const { compare, record } = await tool;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hax-sources-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, "src/locales"), { recursive: true });
  fs.mkdirSync(path.join(root, "scripts"));
  write(root, "en", { save: "Save", kits: "Skeletons" });
  write(root, "fr", { save: "Enregistrer", kits: "Squelettes" });
  write(root, "de", { save: "Speichern", kits: "Skelette" });
  record(root, "HEAD");
  git(root, "init", "-q");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "start");
  return { root, record, keys: () => compare(root).stale.map((s) => s.key) };
}

test("a reworded string is listed until every language is translated", async (t) => {
  const { root, record, keys } = await repo(t);
  assert.deepEqual(keys(), []);
  write(root, "en", { save: "Save", kits: "Kits" });
  assert.deepEqual(keys(), ["kits"]);
  write(root, "fr", { save: "Enregistrer", kits: "Kits" });
  assert.deepEqual(record(root, "HEAD"), {
    waiting: [{ key: "kits", languages: ["de"] }],
    updated: 0,
  });
  assert.deepEqual(keys(), ["kits"]);
  write(root, "de", { save: "Speichern", kits: "Kits" });
  assert.deepEqual(record(root, "HEAD"), { waiting: [], updated: 1 });
  assert.deepEqual(keys(), []);
});

test("--keep accepts translations that still fit", async (t) => {
  const { root, record, keys } = await repo(t);
  write(root, "en", { save: "Save.", kits: "Kits" });
  record(root, "HEAD", new Set(["save"]));
  assert.deepEqual(keys(), ["kits"]);
});

test("new and removed strings are not listed", async (t) => {
  const { root, record, keys } = await repo(t);
  write(root, "en", { save: "Save", more: "More" });
  assert.deepEqual(keys(), []);
  record(root, "HEAD");
  const saved = JSON.parse(
    fs.readFileSync(path.join(root, "scripts/translation-sources.json")),
  );
  assert.deepEqual(Object.keys(saved), ["save"]);
});

test("the record covers every translated string of the CLI", async () => {
  const { compare } = await tool;
  const saved = JSON.parse(
    fs.readFileSync(path.join(ROOT, "scripts/translation-sources.json")),
  );
  // a string first translated without `--record` would never be listed later
  assert.deepEqual(
    [...compare(ROOT).current.keys()].filter((key) => !(key in saved)),
    [],
    "run npm run translation-sources -- --record, and commit scripts/translation-sources.json",
  );
});
