"use strict";

// Seam C: CLI public interface via subprocess. Tests run against the BUILT
// dist/create.js (already-compiled CJS), so no @babel/register needed here.
// Requires `npm run build` first; skipped if dist/ is absent.

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");

const CLI = path.resolve(__dirname, "..", "..", "dist", "create.js");
const { version } = require("../../package.json");

// Isolate HOME so the CLI's startup config write doesn't touch the real ~/.haxtheweb.
const ISOLATED_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hax-smoke-"));
const ISOLATED_ENV = { ...process.env, HOME: ISOLATED_HOME };

// Canary: verify the built CLI can actually load. create's CLI imports modules
// from @haxtheweb/haxcms-nodejs/dist/lib (e.g. allRoutes.js, safeFetch.js) that
// may not yet ship in the PUBLISHED haxcms-nodejs. Until that dependency is
// aligned the CLI can't start, so skip with the real reason instead of failing
// on a cross-repo dependency gap we can't fix from this repo.
let skipReason = false;
if (!fs.existsSync(CLI)) {
  skipReason = "dist/create.js not built — run `npm run build` first";
} else {
  const canary = spawnSync(process.execPath, [CLI, "--version"], {
    encoding: "utf8",
    env: ISOLATED_ENV,
    timeout: 15000,
  });
  if (canary.status !== 0) {
    const missing = (canary.stderr || "").match(/Cannot find module '([^']+)'/);
    skipReason = missing
      ? `built CLI fails to load — missing dependency module: ${missing[1]} (align @haxtheweb/haxcms-nodejs to enable smoke tests)`
      : `built CLI exits ${canary.status} on --version — stderr: ${(canary.stderr || "").trim().slice(0, 200)}`;
  }
}
const smokeOpts = { skip: skipReason, timeout: 15000 };

test("CLI --version prints the package version and exits 0", smokeOpts, () => {
  const res = spawnSync(process.execPath, [CLI, "--version"], {
    encoding: "utf8",
    env: ISOLATED_ENV,
    timeout: 15000,
  });
  assert.equal(res.status, 0, `stderr: ${res.stderr}`);
  assert.ok(
    res.stdout.includes(version),
    `expected stdout to include ${version}, got: ${res.stdout}`,
  );
});

test("CLI --help prints usage and exits 0", smokeOpts, () => {
  const res = spawnSync(process.execPath, [CLI, "--help"], {
    encoding: "utf8",
    env: ISOLATED_ENV,
    timeout: 15000,
  });
  assert.equal(res.status, 0, `stderr: ${res.stderr}`);
  assert.match(res.stdout, /Usage:/i);
});

test(
  "CLI site --help prints the site subcommand usage and exits 0",
  smokeOpts,
  () => {
    const res = spawnSync(process.execPath, [CLI, "site", "--help"], {
      encoding: "utf8",
      env: ISOLATED_ENV,
      timeout: 15000,
    });
    assert.equal(res.status, 0, `stderr: ${res.stderr}`);
    assert.match(res.stdout, /Usage:/i);
    // haxtheweb/issues#3440: the files/ actions are listed, with an example
    assert.match(res.stdout, /site:files-upload - /);
    assert.match(res.stdout, /site:files-delete - /);
    assert.match(
      res.stdout,
      /hax site site:files-upload --source \.\/menu\.pdf --y --no-i/,
    );
    assert.match(res.stdout, /--source <char>\s+file or folder to add/);
    assert.match(res.stdout, /--target-path menus --y --no-i/);
  },
);

test(
  "CLI webcomponent --help prints the wc subcommand usage and exits 0",
  smokeOpts,
  () => {
    const res = spawnSync(process.execPath, [CLI, "webcomponent", "--help"], {
      encoding: "utf8",
      env: ISOLATED_ENV,
      timeout: 15000,
    });
    assert.equal(res.status, 0, `stderr: ${res.stderr}`);
    assert.match(res.stdout, /Usage:/i);
  },
);

test(
  "CLI party --help prints the party subcommand usage and exits 0",
  smokeOpts,
  () => {
    const res = spawnSync(process.execPath, [CLI, "party", "--help"], {
      encoding: "utf8",
      env: ISOLATED_ENV,
      timeout: 15000,
    });
    assert.equal(res.status, 0, `stderr: ${res.stderr}`);
    assert.match(res.stdout, /Usage:/i);
  },
);

test(
  "CLI audit --help prints the audit subcommand usage and exits 0",
  smokeOpts,
  () => {
    const res = spawnSync(process.execPath, [CLI, "audit", "--help"], {
      encoding: "utf8",
      env: ISOLATED_ENV,
      timeout: 15000,
    });
    assert.equal(res.status, 0, `stderr: ${res.stderr}`);
    assert.match(res.stdout, /Usage:/i);
  },
);

test(
  "CLI skills --help prints the skills subcommand usage and exits 0",
  smokeOpts,
  () => {
    const res = spawnSync(process.execPath, [CLI, "skills", "--help"], {
      encoding: "utf8",
      env: ISOLATED_ENV,
      timeout: 15000,
    });
    assert.equal(res.status, 0, `stderr: ${res.stderr}`);
    assert.match(res.stdout, /Usage:/i);
  },
);

test(
  "CLI update --help prints the update subcommand usage and exits 0",
  smokeOpts,
  () => {
    const res = spawnSync(process.execPath, [CLI, "update", "--help"], {
      encoding: "utf8",
      env: ISOLATED_ENV,
      timeout: 15000,
    });
    assert.equal(res.status, 0, `stderr: ${res.stderr}`);
    assert.match(res.stdout, /Usage:/i);
  },
);

test(
  "CLI serve --help prints the serve subcommand usage and exits 0",
  smokeOpts,
  () => {
    const res = spawnSync(process.execPath, [CLI, "serve", "--help"], {
      encoding: "utf8",
      env: ISOLATED_ENV,
      timeout: 15000,
    });
    assert.equal(res.status, 0, `stderr: ${res.stderr}`);
    assert.match(res.stdout, /Usage:/i);
  },
);

test(
  "CLI start --help prints the start subcommand usage and exits 0",
  smokeOpts,
  () => {
    const res = spawnSync(process.execPath, [CLI, "start", "--help"], {
      encoding: "utf8",
      env: ISOLATED_ENV,
      timeout: 15000,
    });
    assert.equal(res.status, 0, `stderr: ${res.stderr}`);
    assert.match(res.stdout, /Usage:/i);
  },
);

test(
  "CLI audit exits 0 on a clean fixture directory (compliant)",
  smokeOpts,
  () => {
    // audit uses process.cwd() as the project root; run it with cwd = an empty
    // temp dir so there are no CSS files to flag and it exits 0 (compliant).
    const fixtureRoot = fs.mkdtempSync(
      path.join(os.tmpdir(), "hax-audit-smoke-"),
    );
    try {
      const res = spawnSync(process.execPath, [CLI, "audit"], {
        encoding: "utf8",
        env: ISOLATED_ENV,
        cwd: fixtureRoot,
        timeout: 15000,
      });
      assert.equal(res.status, 0, `stderr: ${res.stderr}`);
    } finally {
      fs.rmSync(fixtureRoot, { recursive: true, force: true });
    }
  },
);

test(
  "CLI audit exits 1 on a non-compliant fixture (flags color: blue)",
  smokeOpts,
  () => {
    // A CSS file with a non-DDD color triggers a suggestion -> checksPassed=false -> exit 1.
    // auditFile only checks lines that end with ';', so the property must be on
    // its own line (not `:host { color: blue; }` which ends with '}').
    const fixtureRoot = fs.mkdtempSync(
      path.join(os.tmpdir(), "hax-audit-smoke-bad-"),
    );
    try {
      fs.writeFileSync(
        path.join(fixtureRoot, "styles.css"),
        ":host {\n  color: blue;\n}",
      );
      const res = spawnSync(process.execPath, [CLI, "audit"], {
        encoding: "utf8",
        env: ISOLATED_ENV,
        cwd: fixtureRoot,
        timeout: 15000,
      });
      assert.equal(
        res.status,
        1,
        `expected exit 1 for non-compliant CSS, got ${res.status}`,
      );
    } finally {
      fs.rmSync(fixtureRoot, { recursive: true, force: true });
    }
  },
);

test(
  "CLI skills list --format json exits 0 and prints a valid JSON array",
  smokeOpts,
  () => {
    const res = spawnSync(
      process.execPath,
      [CLI, "skills", "list", "--format", "json"],
      {
        encoding: "utf8",
        env: ISOLATED_ENV,
        timeout: 15000,
      },
    );
    assert.equal(res.status, 0, `stderr: ${res.stderr}`);
    // stdout must be parseable as a JSON array
    let parsed;
    assert.doesNotThrow(() => {
      parsed = JSON.parse(res.stdout);
    }, "stdout is valid JSON");
    assert.ok(Array.isArray(parsed), "skills list JSON is an array");
  },
);

test(
  "CLI webcomponent creates a new element non-interactively (--y --no-i --no-extras)",
  smokeOpts,
  () => {
    // Run from an empty temp dir so there's no local package.json to confuse
    // monorepo/context detection, and --no-extras skips launch/install/git so
    // the test stays fast and side-effect-free.
    const parentDir = fs.mkdtempSync(path.join(os.tmpdir(), "hax-wc-smoke-"));
    const elementName = "my-smoke-element";
    try {
      const res = spawnSync(
        process.execPath,
        [
          CLI,
          "webcomponent",
          "--name",
          elementName,
          "--path",
          parentDir,
          "--y",
          "--no-i",
          "--no-extras",
        ],
        {
          encoding: "utf8",
          env: ISOLATED_ENV,
          cwd: parentDir,
          timeout: 15000,
        },
      );
      assert.equal(
        res.status,
        0,
        `stderr: ${res.stderr}\nstdout: ${res.stdout}`,
      );
      const projectDir = path.join(parentDir, elementName);
      assert.ok(
        fs.existsSync(projectDir),
        `expected project dir at ${projectDir}`,
      );
      // main element file renamed from webcomponent.js -> <name>.js
      const elementFile = path.join(projectDir, `${elementName}.js`);
      assert.ok(
        fs.existsSync(elementFile),
        `expected element file at ${elementFile}`,
      );
      const elementSource = fs.readFileSync(elementFile, "utf8");
      assert.match(
        elementSource,
        new RegExp(`customElements\\.define\\(\\w+\\.tag`),
      );
      assert.match(elementSource, new RegExp(elementName));
      // package.json reflects the element name
      const pkgPath = path.join(projectDir, "package.json");
      assert.ok(fs.existsSync(pkgPath), `expected package.json at ${pkgPath}`);
      const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
      assert.equal(pkg.name, elementName);
      assert.equal(pkg.main, `${elementName}.js`);
      // test file renamed alongside the element
      assert.ok(
        fs.existsSync(path.join(projectDir, "test", `${elementName}.test.js`)),
        "expected renamed test file",
      );
      // haxtheweb/issues#3119: agents find context in the scaffold itself
      assert.ok(
        fs.existsSync(path.join(projectDir, "AGENTS.md")),
        "expected AGENTS.md in the scaffold",
      );
      assert.ok(
        fs.existsSync(
          path.join(
            projectDir,
            ".agents",
            "skills",
            "hax-webcomponent-dev",
            "SKILL.md",
          ),
        ),
        "expected the hax-webcomponent-dev skill in the scaffold",
      );
    } finally {
      fs.rmSync(parentDir, { recursive: true, force: true });
    }
  },
);

test(
  "CLI site creates a new site non-interactively (--y --no-i --no-extras)",
  smokeOpts,
  () => {
    // Run from an empty temp dir (no site.json) so systemStructureContext()
    // treats this as site *creation*, not administration of an existing site.
    const parentDir = fs.mkdtempSync(path.join(os.tmpdir(), "hax-site-smoke-"));
    const siteName = "my-smoke-site";
    try {
      const res = spawnSync(
        process.execPath,
        [
          CLI,
          "site",
          "--name",
          siteName,
          "--path",
          parentDir,
          "--theme",
          "clean-one",
          "--y",
          "--no-i",
          "--no-extras",
        ],
        {
          encoding: "utf8",
          env: ISOLATED_ENV,
          cwd: parentDir,
          timeout: 15000,
        },
      );
      assert.equal(
        res.status,
        0,
        `stderr: ${res.stderr}\nstdout: ${res.stdout}`,
      );
      const siteJsonPath = path.join(parentDir, siteName, "site.json");
      assert.ok(
        fs.existsSync(siteJsonPath),
        `expected site.json at ${siteJsonPath}`,
      );
      const manifest = JSON.parse(fs.readFileSync(siteJsonPath, "utf8"));
      assert.ok(
        typeof manifest.id === "string" && manifest.id !== "",
        "manifest has an id",
      );
      assert.ok(
        typeof manifest.title === "string" && manifest.title !== "",
        "manifest has a title",
      );
      assert.ok(Array.isArray(manifest.items), "manifest.items is an array");
      // metadata.site.name must align with the folder the site is named after
      assert.equal(manifest.metadata.site.name, siteName);
    } finally {
      fs.rmSync(parentDir, { recursive: true, force: true });
    }
  },
);

// haxtheweb/issues#3116: the agent / CI path must work first try. These run
// through spawnSync, so stdout is never a TTY, which is exactly the context
// an agent sandbox or CI runner provides.

// Environment with no git identity from any config file or env var.
function noGitIdentityEnv() {
  const env = {
    ...ISOLATED_ENV,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: path.join(ISOLATED_HOME, "empty-gitconfig"),
  };
  for (const key of [
    "GIT_AUTHOR_NAME",
    "GIT_AUTHOR_EMAIL",
    "GIT_COMMITTER_NAME",
    "GIT_COMMITTER_EMAIL",
    "EMAIL",
  ]) {
    delete env[key];
  }
  return env;
}

test(
  "CLI site creation without --no-i returns promptly when there is no TTY",
  smokeOpts,
  () => {
    const parentDir = fs.mkdtempSync(path.join(os.tmpdir(), "hax-site-notty-"));
    const siteName = "notty-site";
    try {
      // deliberately no --no-i and no --no-extras: this is the README command
      // that used to launch a dev server and never return
      const res = spawnSync(
        process.execPath,
        [
          CLI,
          "site",
          "--name",
          siteName,
          "--path",
          parentDir,
          "--theme",
          "clean-one",
          "--y",
        ],
        {
          encoding: "utf8",
          env: ISOLATED_ENV,
          cwd: parentDir,
          timeout: 15000,
        },
      );
      assert.notEqual(
        res.signal,
        "SIGTERM",
        "site creation hung until the timeout killed it",
      );
      assert.equal(
        res.status,
        0,
        `stderr: ${res.stderr}\nstdout: ${res.stdout}`,
      );
      assert.match(res.stderr, /running as if --no-i was passed/);
      assert.ok(
        fs.existsSync(path.join(parentDir, siteName, "site.json")),
        "site.json created",
      );
    } finally {
      fs.rmSync(parentDir, { recursive: true, force: true });
    }
  },
);

// The git identity fallback lives in @haxtheweb/haxcms-nodejs (it makes the
// site's first commit). Skip until the installed version carries it.
let identitySkip = skipReason;
if (!identitySkip) {
  try {
    const backend = fs.readFileSync(
      require.resolve("@haxtheweb/haxcms-nodejs/dist/lib/HAXCMS.js"),
      "utf8",
    );
    if (!backend.includes("GIT_AUTHOR_EMAIL")) {
      identitySkip =
        "installed @haxtheweb/haxcms-nodejs predates the git identity fallback (haxtheweb/issues#3116)";
    }
  } catch {
    identitySkip = "could not read installed @haxtheweb/haxcms-nodejs";
  }
}

test(
  "CLI site creation with no git identity exits 0 without a stack trace",
  { ...smokeOpts, skip: identitySkip },
  () => {
    const parentDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "hax-site-noident-"),
    );
    const siteName = "noident-site";
    try {
      const res = spawnSync(
        process.execPath,
        [
          CLI,
          "site",
          "--name",
          siteName,
          "--path",
          parentDir,
          "--theme",
          "clean-one",
          "--y",
          "--no-i",
        ],
        {
          encoding: "utf8",
          env: noGitIdentityEnv(),
          cwd: parentDir,
          timeout: 15000,
        },
      );
      assert.equal(
        res.status,
        0,
        `stderr: ${res.stderr}\nstdout: ${res.stdout}`,
      );
      const output = `${res.stdout}\n${res.stderr}`;
      assert.doesNotMatch(output, /Author identity unknown/);
      assert.doesNotMatch(
        output,
        /^\s+at .+:\d+:\d+\)?$/m,
        "no stack trace lines",
      );
      const log = spawnSync("git", ["log", "--oneline"], {
        encoding: "utf8",
        cwd: path.join(parentDir, siteName),
      });
      assert.equal(log.status, 0, `initial commit missing: ${log.stderr}`);
    } finally {
      fs.rmSync(parentDir, { recursive: true, force: true });
    }
  },
);

test(
  "CLI site (default action) inside a site reports agent orientation",
  smokeOpts,
  () => {
    const parentDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "hax-site-orient-"),
    );
    const siteName = "orient-site";
    try {
      const create = spawnSync(
        process.execPath,
        [
          CLI,
          "site",
          "--name",
          siteName,
          "--path",
          parentDir,
          "--theme",
          "clean-one",
          "--y",
          "--no-i",
          "--no-extras",
        ],
        { encoding: "utf8", env: ISOLATED_ENV, cwd: parentDir, timeout: 15000 },
      );
      assert.equal(create.status, 0, `create stderr: ${create.stderr}`);
      const siteDir = path.join(parentDir, siteName);
      const statsPath = path.join(parentDir, "stats.json");
      const res = spawnSync(
        process.execPath,
        [
          CLI,
          "site",
          "--format",
          "json",
          "--to-file",
          statsPath,
          "--y",
          "--no-i",
        ],
        { encoding: "utf8", env: ISOLATED_ENV, cwd: siteDir, timeout: 15000 },
      );
      assert.equal(
        res.status,
        0,
        `stderr: ${res.stderr}\nstdout: ${res.stdout}`,
      );
      const stats = JSON.parse(fs.readFileSync(statsPath, "utf8"));
      assert.ok(stats.agent, "stats include agent orientation");
      assert.equal(stats.agent.files["site.json"], true);
      assert.ok(
        Array.isArray(stats.agent.commands) && stats.agent.commands.length > 0,
      );
    } finally {
      fs.rmSync(parentDir, { recursive: true, force: true });
    }
  },
);

// haxtheweb/issues#3119: `hax wc <name> --y --no-i` used to start the dev
// server and never return. --npm-client is pointed at a stub so the test does
// not install ~600 packages; the point is that it returns and never launches.
test(
  "CLI webcomponent with --y --no-i returns without launching a dev server",
  smokeOpts,
  () => {
    const parentDir = fs.mkdtempSync(path.join(os.tmpdir(), "hax-wc-noi-"));
    const elementName = "noi-element";
    try {
      const res = spawnSync(
        process.execPath,
        [
          CLI,
          "webcomponent",
          "--name",
          elementName,
          "--path",
          parentDir,
          "--npm-client",
          "pnpm",
          "--y",
          "--no-i",
        ],
        {
          encoding: "utf8",
          env: {
            ...ISOLATED_ENV,
            PATH: `${stubBinDir()}${path.delimiter}${process.env.PATH}`,
          },
          cwd: parentDir,
          timeout: 15000,
        },
      );
      assert.notEqual(
        res.signal,
        "SIGTERM",
        "webcomponent scaffold hung until the timeout killed it",
      );
      assert.equal(
        res.status,
        0,
        `stderr: ${res.stderr}\nstdout: ${res.stdout}`,
      );
      const calls = fs.existsSync(STUB_LOG)
        ? fs.readFileSync(STUB_LOG, "utf8")
        : "";
      assert.doesNotMatch(calls, /\bstart\b/, "dev server was started");
      assert.ok(fs.existsSync(path.join(parentDir, elementName, "AGENTS.md")));
    } finally {
      fs.rmSync(parentDir, { recursive: true, force: true });
    }
  },
);

// a fake `pnpm` that records its arguments and exits 0 immediately
const STUB_LOG = path.join(ISOLATED_HOME, "pnpm-stub.log");
function stubBinDir() {
  const dir = path.join(ISOLATED_HOME, "stub-bin");
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
    const script = path.join(dir, "pnpm");
    fs.writeFileSync(script, `#!/bin/sh\necho "$@" >> "${STUB_LOG}"\nexit 0\n`);
    fs.chmodSync(script, 0o755);
  }
  return dir;
}

// haxtheweb/issues#3116 acceptance idea, now that #3125 / #3126 / #3127 are
// fixed: with no TTY and no prompts, add pages with content in order, edit
// one, and list them. Runs against the real haxcms-nodejs backend.
test(
  "agent path: add pages with content in order, edit one, list items",
  { skip: skipReason, timeout: 120000 },
  () => {
    const parentDir = fs.mkdtempSync(path.join(os.tmpdir(), "hax-site-pages-"));
    const siteName = "pages-site";
    const run = (args, cwd) => {
      const res = spawnSync(process.execPath, [CLI, ...args], {
        encoding: "utf8",
        env: ISOLATED_ENV,
        cwd: cwd,
        timeout: 30000,
      });
      assert.notEqual(res.signal, "SIGTERM", `hung: hax ${args.join(" ")}`);
      assert.equal(
        res.status,
        0,
        `hax ${args.join(" ")}\nstderr: ${res.stderr}\nstdout: ${res.stdout}`,
      );
      return res;
    };
    try {
      run(
        [
          "site",
          "--name",
          siteName,
          "--path",
          parentDir,
          "--theme",
          "clean-one",
          "--y",
          "--no-i",
          "--no-extras",
        ],
        parentDir,
      );
      const siteDir = path.join(parentDir, siteName);
      const htmlFile = path.join(parentDir, "one.html");
      const mdFile = path.join(parentDir, "two.md");
      fs.writeFileSync(htmlFile, "<h2>Page one from a file</h2>");
      fs.writeFileSync(mdFile, "# Page two from markdown");
      run(
        [
          "site",
          "node:add",
          "--title",
          "One",
          "--slug",
          "one",
          "--content",
          htmlFile,
          "--y",
          "--no-i",
        ],
        siteDir,
      );
      run(
        [
          "site",
          "node:add",
          "--title",
          "Two",
          "--slug",
          "two",
          "--content",
          mdFile,
          "--y",
          "--no-i",
        ],
        siteDir,
      );
      run(
        [
          "site",
          "node:add",
          "--title",
          "Three",
          "--slug",
          "three",
          "--content",
          "<p>three inline</p>",
          "--content-format",
          "html",
          "--y",
          "--no-i",
        ],
        siteDir,
      );

      const readSite = () =>
        JSON.parse(fs.readFileSync(path.join(siteDir, "site.json"), "utf8"));
      const bySlug = (manifest, slug) =>
        manifest.items.find((item) => item.slug === slug);
      const pageHtml = (item) =>
        fs.readFileSync(path.join(siteDir, item.location), "utf8");
      let manifest = readSite();
      const one = bySlug(manifest, "one");
      const two = bySlug(manifest, "two");
      const three = bySlug(manifest, "three");
      assert.ok(
        one && two && three,
        `pages missing: ${manifest.items.map((i) => i.slug).join(", ")}`,
      );
      assert.ok(
        one.order < two.order && two.order < three.order,
        `order not appended: ${one.order}, ${two.order}, ${three.order}`,
      );
      assert.match(pageHtml(one), /Page one from a file/);
      assert.match(pageHtml(two), /Page two from markdown/);
      assert.match(pageHtml(three), /three inline/);

      run(
        [
          "site",
          "node:edit",
          "--item-id",
          "two",
          "--title",
          "Two edited",
          "--content",
          "<p>two edited</p>",
          "--y",
          "--no-i",
        ],
        siteDir,
      );
      manifest = readSite();
      const edited = manifest.items.find((item) => item.id === two.id);
      assert.equal(edited.title, "Two edited");
      assert.match(pageHtml(edited), /two edited/);

      // haxtheweb/issues#3542 V19: --output-format json is the result as
      // data; --format stays the content format on node:add / node:edit
      const added = run(
        [
          "site",
          "node:add",
          "--title",
          "Four",
          "--slug",
          "four",
          "--content",
          "# Four from markdown",
          "--content-format",
          "md",
          "--output-format",
          "json",
          "--y",
          "--no-i",
        ],
        siteDir,
      );
      const addResult = JSON.parse(added.stdout);
      manifest = readSite();
      const four = bySlug(manifest, "four");
      assert.ok(four, "node:add --output-format json added the page");
      assert.equal(addResult.action, "node:add");
      assert.equal(addResult.id, four.id);
      assert.equal(addResult.title, "Four");
      assert.equal(addResult.slug, "four");
      assert.deepEqual(addResult.changed, []);
      assert.match(pageHtml(four), /Four from markdown/);
      const legacy = run(
        [
          "site",
          "node:add",
          "--title",
          "Five",
          "--slug",
          "five",
          "--content",
          "# Five legacy",
          "--format",
          "md",
          "--y",
          "--no-i",
        ],
        siteDir,
      );
      assert.doesNotThrow(() => legacy.stdout, "legacy --format runs");
      manifest = readSite();
      assert.match(pageHtml(bySlug(manifest, "five")), /Five legacy/);
      const editedOut = run(
        [
          "site",
          "node:edit",
          "--item-id",
          "four",
          "--title",
          "Four edited",
          "--output-format",
          "yaml",
          "--y",
          "--no-i",
        ],
        siteDir,
      );
      assert.match(editedOut.stdout, /^action: node:edit$/m);
      assert.match(editedOut.stdout, new RegExp("^id: " + four.id + "$", "m"));
      assert.match(editedOut.stdout, /^title: Four edited$/m);
      assert.match(editedOut.stdout, /^changed:\n {2}- title$/m);
      const badOutput = spawnSync(
        process.execPath,
        [
          CLI,
          "site",
          "node:edit",
          "--item-id",
          "four",
          "--title",
          "x",
          "--output-format",
          "md",
          "--y",
          "--no-i",
        ],
        { encoding: "utf8", env: ISOLATED_ENV, cwd: siteDir, timeout: 30000 },
      );
      assert.equal(badOutput.status, 1);
      assert.match(badOutput.stderr, /--output-format must be json or yaml/);

      const itemsFile = path.join(parentDir, "items.json");
      run(
        [
          "site",
          "site:items",
          "--format",
          "json",
          "--to-file",
          itemsFile,
          "--y",
          "--no-i",
        ],
        siteDir,
      );
      const listed = JSON.parse(fs.readFileSync(itemsFile, "utf8"));
      assert.ok(
        Array.isArray(listed) && listed.length >= 3,
        "site:items lists the pages",
      );
    } finally {
      fs.rmSync(parentDir, { recursive: true, force: true });
    }
  },
);

function saveNodeScansFiles() {
  try {
    const saveNode = require.resolve(
      "@haxtheweb/haxcms-nodejs/dist/siteRoutes/v1/routes/saveNode.js",
    );
    return fs.readFileSync(saveNode, "utf8").includes("rebuildPageFilesUuids");
  } catch {
    return false;
  }
}

// haxtheweb/issues#3292: CLI edits run the same haxcms-nodejs operations as
// the API, so site.json comes out the way the API would leave it.
test(
  "CLI site creation and edits match the API's backend operations",
  { skip: skipReason, timeout: 180000 },
  () => {
    const parentDir = fs.mkdtempSync(path.join(os.tmpdir(), "hax-parity-"));
    const siteName = "parity-site";
    const siteDir = path.join(parentDir, siteName);
    const run = (args, cwd) => {
      const res = spawnSync(process.execPath, [CLI, ...args], {
        encoding: "utf8",
        env: ISOLATED_ENV,
        cwd: cwd,
        timeout: 30000,
      });
      assert.notEqual(res.signal, "SIGTERM", `hung: hax ${args.join(" ")}`);
      assert.equal(
        res.status,
        0,
        `hax ${args.join(" ")}\nstderr: ${res.stderr}\nstdout: ${res.stdout}`,
      );
      return res;
    };
    const edit = (...args) =>
      run(["site", "node:edit", ...args, "--y", "--no-i", "--quiet"], siteDir);
    const readSite = () =>
      JSON.parse(fs.readFileSync(path.join(siteDir, "site.json"), "utf8"));
    const byId = (id) => readSite().items.find((item) => item.id === id);
    try {
      run(
        [
          "site",
          "--name",
          siteName,
          "--path",
          parentDir,
          "--y",
          "--no-i",
          "--no-extras",
        ],
        parentDir,
      );
      // new site: createSite's defaults (clean-two, one starting page, no
      // build). haxcms-nodejs main starts a site from the default-starter
      // skeleton ("Home"); earlier releases add a "Welcome" page.
      let manifest = readSite();
      assert.equal(manifest.metadata.theme.element, "clean-two");
      assert.equal(manifest.metadata.build, undefined, "no build block");
      assert.notEqual(manifest.description, "own course");
      assert.equal(manifest.items.length, 1, "one starting page");
      assert.ok(
        ["Home", "Welcome"].includes(manifest.items[0].title),
        `starting page is Home or Welcome, got ${manifest.items[0].title}`,
      );
      for (const title of ["Alpha", "Beta", "Gamma"]) {
        run(
          ["site", "node:add", `--title=${title}`, "--y", "--no-i", "--quiet"],
          siteDir,
        );
      }
      manifest = readSite();
      const idOf = (title) =>
        manifest.items.find((item) => item.title === title).id;
      const alpha = idOf("Alpha");
      const beta = idOf("Beta");
      const gamma = idOf("Gamma");

      // content edit: saveNode fills description, readtime and media lists
      edit(
        `--item-id=${alpha}`,
        "--content=<p>Fresh words for the alpha page</p>",
      );
      const edited = byId(alpha);
      assert.equal(edited.description, "Fresh words for the alpha page");
      assert.equal(edited.metadata.readtime, 1);
      assert.deepEqual(edited.metadata.images, []);
      assert.deepEqual(edited.metadata.videos, []);
      // metadata.files comes from saveNode's file scan (haxcms-nodejs main;
      // older releases have no scan, so only check it where saveNode runs one)
      if (saveNodeScansFiles()) {
        assert.ok(Array.isArray(edited.metadata.files), "files filled");
      }
      assert.equal(edited.metadata.published, true);
      assert.equal(edited.metadata.hideInMenu, false);
      assert.equal(edited.metadata.locked, false);
      assert.equal(edited.metadata.overridePathauto, false);

      // reserved slug: x collides with the /x/api route
      edit(`--item-id=${beta}`, "--slug=x");
      assert.equal(byId(beta).slug, "x-x");

      // parent change: indent, slug from the new path, appended order
      edit(`--item-id=${gamma}`, `--parent=${alpha}`);
      edit(`--item-id=${beta}`, `--parent=${alpha}`);
      const movedGamma = byId(gamma);
      assert.equal(movedGamma.parent, alpha);
      assert.equal(movedGamma.indent, 1);
      assert.equal(movedGamma.order, 0);
      assert.equal(movedGamma.slug, "alpha/gamma");
      const movedBeta = byId(beta);
      assert.equal(movedBeta.order, 1, "after the existing child");
      assert.equal(movedBeta.slug, "x-x", "a set slug is kept");
      // --parent=null moves to the top level, after the last top page
      edit(`--item-id=${gamma}`, "--parent=null");
      const topGamma = byId(gamma);
      assert.equal(topGamma.parent, null);
      assert.equal(topGamma.indent, 0);
      assert.equal(topGamma.order, byId(alpha).order + 1);
      // the API's setParent appends even when the parent does not change:
      // --parent=null on a top-level page moves it after its siblings
      edit(`--item-id=${alpha}`, "--parent=null");
      // re-read gamma: haxcms-nodejs main renumbers siblings 0..n-1, so
      // alpha leaving its slot moves gamma up one
      assert.equal(byId(alpha).order, byId(gamma).order + 1);
      // same for the current parent id
      edit(`--item-id=${gamma}`, `--parent=${alpha}`);
      edit(`--item-id=${beta}`, `--parent=${alpha}`);
      assert.equal(byId(beta).order, byId(gamma).order + 1);

      // site theme: the appearance operation, no CLI-only variables
      run(
        ["site", "site:theme", "--theme=clean-one", "--y", "--no-i"],
        siteDir,
      );
      const theme = readSite().metadata.theme;
      assert.equal(theme.element, "clean-one");
      for (const key of ["icon", "hexCode", "cssVariable"]) {
        assert.equal(
          theme.variables ? theme.variables[key] : undefined,
          undefined,
          `theme.variables.${key} is not written`,
        );
      }
    } finally {
      fs.rmSync(parentDir, { recursive: true, force: true });
    }
  },
);

// haxtheweb/issues#3119: `hax wc --search` finds existing elements (offline:
// HAX_ELEMENTS_CATALOG points at a fixture so CI needs no network)
test("CLI wc --search returns matching elements as JSON", smokeOpts, () => {
  const fixture = path.join(ISOLATED_HOME, "catalog-fixture.json");
  fs.writeFileSync(
    fixture,
    JSON.stringify({
      preferred: [{ tag: "simple-tooltip", useFor: "tooltips" }],
      elements: [
        {
          tag: "simple-tooltip",
          title: "",
          description: "a simple tooltip",
          import: "@haxtheweb/simple-tooltip/simple-tooltip.js",
          type: "element",
          tags: [],
        },
        {
          tag: "video-player",
          title: "Video",
          description: "video",
          import: "@haxtheweb/video-player/video-player.js",
          type: "element",
          tags: [],
        },
      ],
    }),
  );
  const res = spawnSync(
    process.execPath,
    [CLI, "wc", "--search", "tooltip", "--format", "json"],
    {
      encoding: "utf8",
      env: { ...ISOLATED_ENV, HAX_ELEMENTS_CATALOG: fixture },
      cwd: ISOLATED_HOME,
      timeout: 15000,
    },
  );
  assert.equal(res.status, 0, `stderr: ${res.stderr}`);
  const results = JSON.parse(res.stdout);
  assert.deepEqual(
    results.map((r) => r.tag),
    ["simple-tooltip"],
  );
  assert.equal(results[0].preferred, "tooltips");
});

// --format json used to interleave clack banners and winston "info:" prefixes
// with the payload on stdout, so `hax site ... --format json | jq` failed.
// stdout must now be exactly the JSON document; chatter goes to stderr.
test(
  "CLI site --format json writes only parseable JSON to stdout",
  smokeOpts,
  () => {
    const parentDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "hax-json-stdout-"),
    );
    const siteName = "json-site";
    try {
      const create = spawnSync(
        process.execPath,
        [
          CLI,
          "site",
          "--name",
          siteName,
          "--path",
          parentDir,
          "--theme",
          "clean-one",
          "--y",
          "--no-i",
          "--no-extras",
        ],
        { encoding: "utf8", env: ISOLATED_ENV, cwd: parentDir, timeout: 15000 },
      );
      assert.equal(create.status, 0, `create stderr: ${create.stderr}`);
      const siteDir = path.join(parentDir, siteName);
      for (const action of ["site:stats", "site:items"]) {
        const res = spawnSync(
          process.execPath,
          [CLI, "site", action, "--format", "json", "--y", "--no-i"],
          {
            encoding: "utf8",
            env: ISOLATED_ENV,
            cwd: siteDir,
            timeout: 15000,
          },
        );
        assert.equal(res.status, 0, `${action} stderr: ${res.stderr}`);
        assert.doesNotThrow(
          () => JSON.parse(res.stdout),
          `${action} stdout is not pure JSON:\n${res.stdout}`,
        );
      }
    } finally {
      fs.rmSync(parentDir, { recursive: true, force: true });
    }
  },
);

// a mistyped site action used to exit 0 with no output at all
test(
  "CLI site with an unknown action exits 1 and suggests the closest one",
  smokeOpts,
  () => {
    const parentDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "hax-unknown-action-"),
    );
    const siteName = "typo-site";
    try {
      const create = spawnSync(
        process.execPath,
        [
          CLI,
          "site",
          "--name",
          siteName,
          "--path",
          parentDir,
          "--theme",
          "clean-one",
          "--y",
          "--no-i",
          "--no-extras",
        ],
        { encoding: "utf8", env: ISOLATED_ENV, cwd: parentDir, timeout: 15000 },
      );
      assert.equal(create.status, 0, `create stderr: ${create.stderr}`);
      const res = spawnSync(
        process.execPath,
        [CLI, "site", "node:ad", "--y", "--no-i"],
        {
          encoding: "utf8",
          env: ISOLATED_ENV,
          cwd: path.join(parentDir, siteName),
          timeout: 15000,
        },
      );
      assert.equal(res.status, 1);
      assert.match(
        res.stdout + res.stderr,
        /Unknown site action "node:ad"\. Did you mean node:add\?/,
      );
    } finally {
      fs.rmSync(parentDir, { recursive: true, force: true });
    }
  },
);

// the README documents `hax skills install --all` and `hax skills install <name>`;
// both used to be rejected by the argument parser
test(
  "CLI skills install accepts --all and a positional name into a new folder",
  smokeOpts,
  () => {
    const parentDir = fs.mkdtempSync(path.join(os.tmpdir(), "hax-skills-cli-"));
    try {
      const allTarget = path.join(parentDir, "all", "skills");
      const all = spawnSync(
        process.execPath,
        [CLI, "skills", "install", "--all", "--path", allTarget, "--no-i"],
        {
          encoding: "utf8",
          env: ISOLATED_ENV,
          cwd: parentDir,
          timeout: 15000,
        },
      );
      assert.equal(all.status, 0, `--all stderr: ${all.stderr}`);
      assert.ok(
        fs.readdirSync(allTarget).length > 0,
        "skills installed with --all",
      );
      const oneTarget = path.join(parentDir, "one");
      const one = spawnSync(
        process.execPath,
        [
          CLI,
          "skills",
          "install",
          "hax-site-building",
          "--path",
          oneTarget,
          "--no-i",
        ],
        {
          encoding: "utf8",
          env: ISOLATED_ENV,
          cwd: parentDir,
          timeout: 15000,
        },
      );
      assert.equal(one.status, 0, `positional stderr: ${one.stderr}`);
      assert.deepEqual(fs.readdirSync(oneTarget), ["hax-site-building"]);
      const none = spawnSync(
        process.execPath,
        [
          CLI,
          "skills",
          "install",
          "--no-i",
          "--path",
          path.join(parentDir, "none"),
        ],
        {
          encoding: "utf8",
          env: ISOLATED_ENV,
          cwd: parentDir,
          timeout: 15000,
        },
      );
      assert.equal(
        none.status,
        1,
        "no skill named in non-interactive mode fails",
      );
    } finally {
      fs.rmSync(parentDir, { recursive: true, force: true });
    }
  },
);

// HAXcms is loaded during import, so the CLI-mode flag has to be set by the
// first import. When it was set later, a fresh install printed the seeded
// admin password on the first run of any command, even `hax --version`.
test(
  "CLI first run on a fresh machine does not print admin credentials",
  smokeOpts,
  () => {
    const freshHome = fs.mkdtempSync(path.join(os.tmpdir(), "hax-fresh-home-"));
    try {
      const res = spawnSync(process.execPath, [CLI, "--version"], {
        encoding: "utf8",
        env: { ...process.env, HOME: freshHome, USERPROFILE: freshHome },
        cwd: freshHome,
        timeout: 15000,
      });
      assert.equal(res.status, 0, res.stderr);
      assert.doesNotMatch(
        res.stdout + res.stderr,
        /seeded credentials|password:/,
      );
    } finally {
      fs.rmSync(freshHome, { recursive: true, force: true });
    }
  },
);

// haxtheweb/issues#3228: drush-inspired commands through the built CLI
function runCli(args, cwd, env = ISOLATED_ENV) {
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    env: env,
    cwd: cwd,
    timeout: 60000,
  });
}

test("CLI list --format json describes every command", smokeOpts, () => {
  const res = runCli(["list", "--format", "json"], ISOLATED_HOME);
  assert.equal(res.status, 0, `stderr: ${res.stderr}`);
  const manifest = JSON.parse(res.stdout);
  assert.equal(manifest.name, "hax");
  assert.equal(manifest.version, version);
  const names = manifest.commands.map((c) => c.name);
  for (const name of ["site", "wc", "audit", "skills", "list", "completion"]) {
    assert.ok(names.includes(name), `manifest lists ${name}`);
  }
  const site = manifest.commands.find((c) => c.name === "site");
  const siteActions = site.actions.map((a) => a.value);
  for (const action of [
    "site:validate",
    "site:rebuild",
    "site:archive",
    "site:restore",
    "site:logs",
    "site:list",
    "node:generate",
  ]) {
    assert.ok(siteActions.includes(action), `site actions include ${action}`);
  }
  const audit = manifest.commands.find((c) => c.name === "audit");
  assert.deepEqual(
    audit.actions.map((a) => a.value),
    ["ddd", "schema", "i18n", "ssr", "theme", "fuzz", "all"],
  );
});

test(
  "CLI completion prints bash and zsh scripts and refuses others",
  smokeOpts,
  () => {
    const bash = runCli(["completion", "bash"], ISOLATED_HOME);
    assert.equal(bash.status, 0, `stderr: ${bash.stderr}`);
    assert.match(bash.stdout, /complete -F _hax_completion hax/);
    if (spawnSync("bash", ["--version"]).status === 0) {
      const syntax = spawnSync("bash", ["-n"], { input: bash.stdout });
      assert.equal(syntax.status, 0, String(syntax.stderr));
    }
    const zsh = runCli(["completion", "zsh"], ISOLATED_HOME);
    assert.equal(zsh.status, 0, `stderr: ${zsh.stderr}`);
    assert.match(zsh.stdout, /^#compdef hax/);
    const fish = runCli(["completion", "fish"], ISOLATED_HOME);
    assert.notEqual(fish.status, 0);
  },
);

test(
  "CLI site:validate, node:generate, site:archive, site:restore and site:list on a new site",
  { ...smokeOpts, timeout: 240000 },
  () => {
    const parentDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "hax-drush-smoke-"),
    );
    const siteName = "drush-smoke-site";
    const flags = ["--y", "--no-i"];
    try {
      const created = runCli(
        [
          "site",
          "--name",
          siteName,
          "--path",
          parentDir,
          "--theme",
          "clean-one",
          ...flags,
          "--no-extras",
        ],
        parentDir,
      );
      assert.equal(created.status, 0, `stderr: ${created.stderr}`);
      const siteDir = path.join(parentDir, siteName);

      const generated = runCli(
        ["site", "node:generate", "--count", "2", "--format", "json", ...flags],
        siteDir,
      );
      assert.equal(generated.status, 0, `stderr: ${generated.stderr}`);
      assert.equal(JSON.parse(generated.stdout).created.length, 2);

      const valid = runCli(
        ["site", "site:validate", "--format", "json", ...flags],
        siteDir,
      );
      assert.equal(valid.status, 0, `stderr: ${valid.stderr}`);
      const report = JSON.parse(valid.stdout);
      assert.deepEqual(report.errors, []);
      assert.equal(report.summary.items, 3);

      const archiveFile = path.join(parentDir, "snapshot.tar.gz");
      const archived = runCli(
        [
          "site",
          "site:archive",
          "--to-file",
          archiveFile,
          "--format",
          "json",
          ...flags,
        ],
        siteDir,
      );
      assert.equal(archived.status, 0, `stderr: ${archived.stderr}`);
      assert.ok(fs.existsSync(archiveFile));

      // break the site, then restore it
      const manifestPath = path.join(siteDir, "site.json");
      const original = fs.readFileSync(manifestPath, "utf8");
      const broken = JSON.parse(original);
      broken.items[1].parent = "missing-parent";
      fs.writeFileSync(manifestPath, JSON.stringify(broken));
      const invalid = runCli(
        ["site", "site:validate", "--quiet", ...flags],
        siteDir,
      );
      assert.equal(invalid.status, 1, "validate exits 1 on errors");

      const noConfirm = runCli(
        ["site", "site:restore", "--source", archiveFile, "--no-i"],
        siteDir,
      );
      assert.equal(noConfirm.status, 1, "restore needs --y or --confirm");

      const restored = runCli(
        [
          "site",
          "site:restore",
          "--source",
          archiveFile,
          "--format",
          "json",
          ...flags,
        ],
        siteDir,
      );
      assert.equal(restored.status, 0, `stderr: ${restored.stderr}`);
      const result = JSON.parse(restored.stdout);
      assert.ok(
        fs.existsSync(result.safetyArchive),
        "safety archive was written",
      );
      assert.equal(fs.readFileSync(manifestPath, "utf8"), original);

      const listed = runCli(
        ["site", "site:list", "--format", "json", ...flags],
        parentDir,
      );
      assert.equal(listed.status, 0, `stderr: ${listed.stderr}`);
      assert.deepEqual(
        JSON.parse(listed.stdout).map((s) => s.name),
        [siteName],
      );
    } finally {
      fs.rmSync(parentDir, { recursive: true, force: true });
    }
  },
);

// haxtheweb/issues#3229: `hax @name` runs against a named site from anywhere
test(
  "CLI resolves a project alias for site commands and alias list",
  { ...smokeOpts, timeout: 240000 },
  () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), "hax-alias-smoke-"));
    const flags = ["--y", "--no-i"];
    try {
      const created = runCli(
        [
          "site",
          "--name",
          "aliased",
          "--path",
          work,
          "--theme",
          "clean-one",
          ...flags,
          "--no-extras",
        ],
        work,
      );
      assert.equal(created.status, 0, `stderr: ${created.stderr}`);
      const project = path.join(work, "project");
      fs.mkdirSync(project);
      fs.writeFileSync(
        path.join(project, "hax.aliases.yml"),
        "course:\n  root: ../aliased\n",
      );

      const listed = runCli(["alias", "list", "--format", "json"], project);
      assert.equal(listed.status, 0, `stderr: ${listed.stderr}`);
      const rows = JSON.parse(listed.stdout).aliases;
      assert.deepEqual(
        rows.map((r) => [r.name, r.rootExists]),
        [["@course", true]],
      );

      const items = runCli(
        ["@course", "site:items", "--format", "json", ...flags],
        project,
      );
      assert.equal(items.status, 0, `stderr: ${items.stderr}`);
      assert.equal(JSON.parse(items.stdout).length, 1);

      const unknown = runCli(["@missing", "site:items", ...flags], project);
      assert.equal(unknown.status, 1);
      assert.match(unknown.stderr, /@missing/);

      // hax alias add / remove write only where asked, and only explicit targets
      const added = runCli(
        [
          "alias",
          "add",
          "second",
          "--root",
          "../aliased",
          "--project",
          "--format",
          "json",
        ],
        project,
      );
      assert.equal(added.status, 0, `stderr: ${added.stderr}`);
      assert.equal(JSON.parse(added.stdout).name, "@second");
      const dup = runCli(
        ["alias", "add", "second", "--root", "../aliased", "--project"],
        project,
      );
      assert.equal(dup.status, 1, "an existing alias needs --y to replace");
      const noTarget = runCli(
        ["alias", "add", "nothing", "--project"],
        project,
      );
      assert.equal(noTarget.status, 1, "no --root outside a site is an error");
      const viaSecond = runCli(
        ["@second", "site:items", "--format", "json", ...flags],
        project,
      );
      assert.equal(viaSecond.status, 0, `stderr: ${viaSecond.stderr}`);
      const removed = runCli(
        ["alias", "remove", "@second", "--project"],
        project,
      );
      assert.equal(removed.status, 0, `stderr: ${removed.stderr}`);
      assert.equal(
        fs.readFileSync(path.join(project, "hax.aliases.yml"), "utf8"),
        "course:\n  root: ../aliased\n",
      );
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
  },
);
