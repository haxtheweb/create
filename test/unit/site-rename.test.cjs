"use strict";

// `hax site site:rename` (haxtheweb/issues#3548): src/lib/site-rename.js and
// the command itself. The rules are haxcms-nodejs's lib/siteAddress.js and are
// tested there; here it is what the CLI adds: which server the site belongs
// to, and that --y is never a yes without --new-name. The command tests need
// a haxcms-nodejs that has the module and are skipped on an older one.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");
const HOME = fs.realpathSync(
  fs.mkdtempSync(path.join(os.tmpdir(), "hax-site-rename-")),
);
process.env.HOME = HOME;
process.env.USERPROFILE = HOME;

const test = require("node:test");
const assert = require("node:assert/strict");

const { probeModule } = require("../_helpers/module-canary.cjs");
const {
  available,
  skipReason,
  module: mod,
} = probeModule("src/lib/site-rename.js");
const { renameContext, renameSiteFolder, noticeLines, loadSiteAddress } =
  available ? mod : {};
const opts = { skip: skipReason, timeout: 60000 };

test.after(() => fs.rmSync(HOME, { recursive: true, force: true }));

let count = 0;
// <root>/_sites/old-course, with _config beside _sites when served
function makeRoot(scope) {
  count += 1;
  const root = path.join(HOME, `root-${count}`);
  const siteDirectory = path.join(root, "_sites", "old-course");
  fs.mkdirSync(siteDirectory, { recursive: true });
  if (scope) {
    fs.writeFileSync(
      path.join(siteDirectory, "manifest.json"),
      JSON.stringify({ scope }),
    );
  }
  return { root, siteDirectory };
}

test("a site of the HAXcms the CLI found is served by it", opts, () => {
  const { root, siteDirectory } = makeRoot("/hax/_sites/old-course/");
  const haxcms = {
    configDirectory: path.join(root, "_config"),
    sitesDirectory: "other",
    config: { siteRename: false },
  };
  const context = renameContext(haxcms, { siteDirectory });
  assert.equal(context.served, true);
  assert.equal(context.name, "old-course");
  // the address stays beside the one it has now
  assert.equal(context.basePath, "/hax/_sites/");
  assert.equal(context.haxcms.sitesDirectory, "_sites");
  assert.equal(context.haxcms.runtimeServerMode, "multisite");
  assert.equal(context.haxcms.config.siteRename, false);
  assert.equal(haxcms.sitesDirectory, "other", "the CLI's own is unchanged");
});

test(
  "a site folder on its own has no server and no redirect",
  opts,
  async () => {
    const { root, siteDirectory } = makeRoot("/");
    const context = renameContext(
      { configDirectory: path.join(HOME, ".haxcmsconfig") },
      { siteDirectory },
    );
    assert.equal(context.served, false);
    assert.equal(context.basePath, "/");
    const cwd = process.cwd();
    try {
      let sent = null;
      const lib = {
        renameSite: async (_haxcms, _site, newName, options) => {
          sent = options;
          // the process has stepped out of the folder being moved
          assert.equal(process.cwd(), path.join(root, "_sites"));
          fs.renameSync(siteDirectory, path.join(root, "_sites", newName));
          return { name: newName, previousName: "old-course", notices: [] };
        },
      };
      const result = await renameSiteFolder(lib, context, {}, "new-course", {});
      assert.equal(sent.redirect, false);
      assert.equal(process.cwd(), path.join(root, "_sites", "new-course"));
      assert.equal(result.siteDirectory, process.cwd());
    } finally {
      process.chdir(cwd);
    }
  },
);

test(
  "a failed rename leaves the process in the site's folder",
  opts,
  async () => {
    const { siteDirectory } = makeRoot();
    const context = renameContext({}, { siteDirectory });
    const cwd = process.cwd();
    try {
      await assert.rejects(
        renameSiteFolder(
          {
            renameSite: async () => {
              throw new Error("no");
            },
          },
          context,
          {},
          "new-course",
          {},
        ),
        /no/,
      );
      assert.equal(process.cwd(), siteDirectory);
    } finally {
      process.chdir(cwd);
    }
  },
);

test("a notice of a kind this CLI does not know is left out", opts, () => {
  const lines = noticeLines([
    { type: "domain", value: "https://course.example.edu" },
    { type: "later", value: "x" },
  ]);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /course\.example\.edu/);
  assert.deepEqual(noticeLines(undefined), []);
});

test(
  "the command renames, and refuses what the server refuses",
  opts,
  async (t) => {
    try {
      await loadSiteAddress();
    } catch (e) {
      assert.equal(e.code, "SITE_RENAME_UNSUPPORTED");
      t.skip("the installed haxcms-nodejs has no lib/siteAddress.js yet");
      return;
    }
    const cli = path.join(__dirname, "..", "..", "dist", "create.js");
    if (!fs.existsSync(cli)) {
      t.skip("needs npm run build");
      return;
    }
    const sites = path.join(HOME, "standalone");
    fs.mkdirSync(sites);
    const env = {
      ...process.env,
      HOME,
      NO_COLOR: "1",
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@example.invalid",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@example.invalid",
    };
    const hax = (cwd, ...args) =>
      spawnSync(process.execPath, [cli, ...args, "--no-i"], {
        cwd,
        env,
        encoding: "utf8",
        timeout: 50000,
      });
    hax(sites, "site", "old-course", "--y", "--no-extras");
    const from = path.join(sites, "old-course");
    assert.ok(fs.existsSync(path.join(from, "site.json")));
    fs.mkdirSync(path.join(sites, "taken"));
    for (const args of [
      ["--y"],
      ["--new-name", "new-course"],
      ["--y", "--new-name", "taken"],
      ["--y", "--new-name", "files"],
      ["--y", "--new-name", "..."],
    ]) {
      const refused = hax(from, "site", "site:rename", ...args);
      assert.equal(refused.status, 1, args.join(" ") + refused.stdout);
      assert.ok(fs.existsSync(from), args.join(" "));
    }
    const done = hax(
      from,
      "site",
      "site:rename",
      "--new-name",
      "New Course",
      "--y",
      "--format",
      "json",
    );
    assert.equal(done.status, 0, done.stdout + done.stderr);
    assert.match(done.stdout, /"previousName": "old-course"/);
    const to = path.join(sites, "new-course");
    assert.equal(fs.existsSync(from), false);
    const site = JSON.parse(
      fs.readFileSync(path.join(to, "site.json"), "utf8"),
    );
    assert.equal(site.metadata.site.name, "new-course");
    assert.match(
      execFileSync("git", ["-C", to, "log", "-1", "--format=%s"], {
        encoding: "utf8",
      }),
      /renameSite.*old-course to new-course/,
    );
  },
);
