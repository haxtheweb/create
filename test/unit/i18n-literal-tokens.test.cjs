"use strict";

// Two rules for every CLI locale (src/locales/create.<lang>.json):
// - in the languages with noun-class prefixes (Xhosa, Zulu, Shona), a CLI
//   flag (--name, --{option}) is never joined to a word, so it can be copied
//   from the message and pasted as written: the flag is set apart instead.
// - SSR audit status words stay in English in every language, because they
//   land in logs and CI output that scripts and people search for.

const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const assert = require("node:assert/strict");

const localesDir = path.join(__dirname, "..", "..", "src", "locales");
const locales = fs
  .readdirSync(localesDir)
  .filter((f) => /^create\.[^.]+\.json$/.test(f))
  .map((f) => ({
    file: f,
    strings: JSON.parse(fs.readFileSync(path.join(localesDir, f), "utf8")),
  }));

const SSR_STATUS_WORDS = {
  auditSsrStatusRendered: "rendered",
  auditSsrStatusShell: "shell",
  auditSsrStatusEmpty: "empty",
  auditSsrStatusNoShadow: "no-shadow-root",
  auditSsrStatusNonVisual: "non-visual",
  auditSsrStatusSkipped: "skipped",
  auditSsrStatusThrew: "threw",
};

const NOUN_CLASS_LOCALES = [
  "create.xh.json",
  "create.zu.json",
  "create.sn.json",
];

test("CLI flags are set apart, never prefixed, in Xhosa, Zulu and Shona", () => {
  const joined = /\p{L}-?--[a-z{]/u;
  const problems = [];
  for (const { file, strings } of locales) {
    if (!NOUN_CLASS_LOCALES.includes(file)) {
      continue;
    }
    for (const [key, value] of Object.entries(strings)) {
      if (typeof value === "string" && joined.test(value)) {
        problems.push(`${file} ${key}: ${value}`);
      }
    }
  }
  assert.deepEqual(problems, []);
});

test("SSR audit status words stay in English in every locale", () => {
  const problems = [];
  for (const { file, strings } of locales) {
    for (const [key, word] of Object.entries(SSR_STATUS_WORDS)) {
      const value = strings[key];
      if (typeof value !== "string") {
        continue;
      }
      // the status word, then the language's own separator (: ： ፦ ՝ ៖)
      if (!new RegExp(`^${word}\\s*[:：፦՝៖]`).test(value)) {
        problems.push(`${file} ${key}: ${value}`);
      }
    }
  }
  assert.deepEqual(problems, []);
});
