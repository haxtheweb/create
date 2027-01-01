"use strict";

// `hax site .` (src/lib/site-here.js, haxtheweb/issues#2910): the site is
// made in the folder you are in, or the folder is left exactly as it was.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
require("@babel/register");
const { test, describe, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const {
  nameFromFolder,
  startHere,
  finishHere,
} = require("../../src/lib/site-here.js");

let root;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "hax-here-"));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

const put = (file, text = "x") => {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), text);
};
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

// what siteProcess does between the two: a site in the stage
function makeSite(here) {
  const site = path.join(here.stage, here.name);
  for (const file of ["site.json", "README.md", ".gitignore", "pages/a.html"]) {
    fs.mkdirSync(path.dirname(path.join(site, file)), { recursive: true });
    fs.writeFileSync(path.join(site, file), "site's");
  }
  fs.symlinkSync("../../build", path.join(site, "build"));
  return site;
}

describe("a site in the folder you are in", () => {
  test("takes its name from the folder, or the one given", () => {
    assert.equal(nameFromFolder("/a/My Course"), "my-course");
    assert.equal(nameFromFolder("/a/Ünï (2)"), "n-2");
    assert.equal(startHere(root, "mine").name, "mine");
  });

  test("keeps what a new repository has", () => {
    put(".git/HEAD", "ref");
    put("README.md", "mine");
    put("LICENSE", "mine");
    const here = startHere(root);
    finishHere(here, makeSite(here));
    assert.equal(read("README.md"), "mine");
    assert.equal(read(".git/HEAD"), "ref");
    assert.equal(read("site.json"), "site's");
    assert.equal(read(".gitignore"), "site's");
    assert.equal(read("pages/a.html"), "site's");
    assert.equal(fs.readlinkSync(path.join(root, "build")), "../../build");
    assert.deepEqual(
      fs.readdirSync(root).filter((name) => name.startsWith(".hax-new-")),
      [],
    );
  });

  test("is not made over anything else, and then nothing changes", () => {
    put("pages/mine.html", "mine");
    const before = fs.readdirSync(root);
    const here = startHere(root);
    assert.throws(() => finishHere(here, makeSite(here)), /pages/);
    assert.deepEqual(fs.readdirSync(root), before);
    assert.equal(read("pages/mine.html"), "mine");
  });

  test("says so before making anything, where it can", () => {
    fs.symlinkSync("nowhere", path.join(root, "index.html"));
    const boilerplate = path.join(root, "boilerplate");
    put("boilerplate/index.html");
    assert.throws(() => startHere(root, "", boilerplate), /index\.html/);
    put("site.json", "{}");
    assert.throws(() => startHere(root), /site\.json/);
    assert.deepEqual(fs.readdirSync(root).sort(), [
      "boilerplate",
      "index.html",
      "site.json",
    ]);
  });
});
