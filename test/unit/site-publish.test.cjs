"use strict";

// Publishing a static build (haxtheweb/issues#3407): the parts that need no
// host, and gh-pages against a real git repository on disk.
const test = require("node:test");
const { probeModule } = require("../_helpers/module-canary.cjs");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const {
  githubPagesAddress,
  netlifyPublishArgs,
  ghPagesTarget,
  publishGhPages,
  prepareVercelBuild,
  rememberPublish,
} = probeModule("src/lib/programs/site-publish.js").module;

function scratch(t) {
  const dir = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "site-publish-")),
  );
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const git = (cwd, ...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
function write(dir, files) {
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
}

function repository(t) {
  const root = scratch(t);
  const origin = path.join(root, "origin.git");
  const site = path.join(root, "site");
  const built = path.join(root, "built");
  fs.mkdirSync(site);
  git(root, "init", "--quiet", "--bare", origin);
  git(site, "init", "--quiet", "-b", "main");
  git(site, "config", "user.name", "Test");
  git(site, "config", "user.email", "test@example.com");
  git(site, "config", "commit.gpgsign", "false");
  git(site, "remote", "add", "origin", origin);
  write(site, { "site.json": "{}", ".gitignore": "index.html\n" });
  git(site, "add", ".");
  git(site, "commit", "--quiet", "-m", "site");
  write(built, { "index.html": "one", "_private/a.txt": "a" });
  return { root, origin, site, built };
}

test("githubPagesAddress reads project and user sites from any remote form", () => {
  const cases = {
    "https://github.com/Btopro/blog.git": "https://btopro.github.io/blog/",
    "https://token@github.com/btopro/blog": "https://btopro.github.io/blog/",
    "git@github.com:btopro/blog.git": "https://btopro.github.io/blog/",
    "ssh://git@github.com/btopro/blog": "https://btopro.github.io/blog/",
    "https://github.com/btopro/btopro.github.io": "https://btopro.github.io/",
    "https://gitlab.com/btopro/blog": "",
    "https://evil.example/github.com/a/b": "",
    "": "",
  };
  for (const [remote, address] of Object.entries(cases)) {
    assert.equal(githubPagesAddress(remote), address, remote);
  }
});

test("netlify is told not to build where the option exists", () => {
  assert.ok(netlifyPublishArgs("/b", "", "27.13.0").includes("--no-build"));
  assert.ok(netlifyPublishArgs("/b").includes("--no-build"));
  assert.ok(!netlifyPublishArgs("/b", "", "19.1.7").includes("--no-build"));
  assert.ok(netlifyPublishArgs("/b", "x").includes("--site=x"));
});

test("gh-pages adds a commit to the branch and leaves the site's own branch alone", async (t) => {
  const { origin, site, built } = repository(t);
  const head = git(site, "rev-parse", "HEAD");
  const first = await ghPagesTarget(site);
  assert.equal(first.parent, "");
  assert.equal((await publishGhPages(site, built, first)).pushed, true);
  // ignored in the site, still published; Pages is told to serve _folders
  assert.deepEqual(
    git(origin, "ls-tree", "-r", "--name-only", "gh-pages").split("\n"),
    [".nojekyll", "_private/a.txt", "index.html"],
  );
  write(built, { "index.html": "two" });
  fs.rmSync(path.join(built, "_private"), { recursive: true });
  await publishGhPages(site, built, await ghPagesTarget(site));
  assert.equal(git(origin, "show", "gh-pages:index.html"), "two");
  assert.equal(git(origin, "rev-list", "--count", "gh-pages"), "2");
  assert.equal(
    git(origin, "ls-tree", "-r", "--name-only", "gh-pages"),
    ".nojekyll\nindex.html",
  );
  assert.equal(git(site, "rev-parse", "HEAD"), head);
  assert.equal(git(site, "branch", "--show-current"), "main");
  assert.equal(git(site, "status", "--porcelain"), "");
});

test("gh-pages: the same build again pushes nothing", async (t) => {
  const { origin, site, built } = repository(t);
  await publishGhPages(site, built, await ghPagesTarget(site));
  const again = await publishGhPages(site, built, await ghPagesTarget(site));
  assert.equal(again.pushed, false);
  assert.equal(git(origin, "rev-list", "--count", "gh-pages"), "1");
});

test("gh-pages keeps the custom domain already set on the branch", async (t) => {
  const { origin, site, built } = repository(t);
  write(built, { CNAME: "www.example.com\n" });
  await publishGhPages(site, built, await ghPagesTarget(site));
  // a new HAX site ships an empty CNAME; a surge publish leaves its own
  for (const cname of ["", "mine.surge.sh"]) {
    write(built, { CNAME: cname, "index.html": `after "${cname}"` });
    const target = await ghPagesTarget(site);
    assert.equal(target.cname, "www.example.com");
    await publishGhPages(site, built, target);
    assert.equal(git(origin, "show", "gh-pages:CNAME"), "www.example.com");
  }
});

test("gh-pages gets no CNAME when there is no custom domain", async (t) => {
  const { origin, site, built } = repository(t);
  write(built, { CNAME: "" });
  await publishGhPages(site, built, await ghPagesTarget(site));
  assert.ok(
    !git(origin, "ls-tree", "--name-only", "gh-pages").includes("CNAME"),
  );
});

test("gh-pages: a branch that moved on is not overwritten", async (t) => {
  const { root, origin, site, built } = repository(t);
  const stale = await ghPagesTarget(site);
  const other = path.join(root, "other");
  write(other, { "index.html": "theirs" });
  await publishGhPages(site, other, stale);
  await assert.rejects(publishGhPages(site, built, stale));
  assert.equal(git(origin, "show", "gh-pages:index.html"), "theirs");
});

test("gh-pages needs the site to be its own repository with an origin", async (t) => {
  const { site } = repository(t);
  const inner = path.join(site, "inner");
  fs.mkdirSync(inner);
  assert.equal(await ghPagesTarget(inner), null);
  git(site, "remote", "remove", "origin");
  assert.equal(await ghPagesTarget(site), null);
  assert.equal(await ghPagesTarget(scratch(t)), null);
});

test("a host's note about which project a site is comes back to the site", (t) => {
  const root = scratch(t);
  const site = path.join(root, "site");
  const built = path.join(root, "built");
  write(site, { "site.json": "{}" });
  write(built, {
    CNAME: "a.surge.sh",
    ".vercel/project.json": "{}",
    ".vercel/output/x": "x",
  });
  rememberPublish("surge", site, built);
  rememberPublish("vercel", site, built);
  assert.equal(fs.readFileSync(path.join(site, "CNAME"), "utf8"), "a.surge.sh");
  assert.deepEqual(fs.readdirSync(path.join(site, ".vercel")), [
    "project.json",
  ]);
});

test("a vercel.json that does not parse stops the publish", (t) => {
  const root = scratch(t);
  write(root, { "vercel.json": "{ nope" });
  assert.throws(() => prepareVercelBuild(root, root));
});
