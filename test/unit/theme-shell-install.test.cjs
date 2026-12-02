"use strict";

// Covers src/lib/programs/theme-shell-install.js: which packages a site's
// theme needs on the server, where they go, and how they are installed
// (pinned, @haxtheweb only, asked first when the caller asks).

require("@babel/register");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  packageOf,
  themePackages,
  designSystemPackage,
  cliVersion,
  themeShellCacheDir,
  missingPackages,
  installThemePackages,
  prepareThemeCode,
} = require("../../src/lib/programs/theme-shell-install.js");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "hax-tsi-"));
const STORE = "@haxtheweb/haxcms-elements";

// a fake npm: "installs" each name@version it is given into cwd
function fakeNpm(calls, { fail = false, skip = [] } = {}) {
  return async (command, args, options) => {
    calls.push({ command, args, cwd: options.cwd });
    if (fail) {
      const error = new Error("npm failed");
      error.stderr = "npm ERR! 404 Not Found\nnpm ERR! no such version";
      throw error;
    }
    for (const arg of args.filter((a) => a.startsWith("@"))) {
      const name = arg.slice(0, arg.lastIndexOf("@"));
      if (skip.includes(name)) {
        continue;
      }
      const dir = path.join(options.cwd, "node_modules", name);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "package.json"), "{}");
    }
    return { stdout: "", stderr: "" };
  };
}

test("packageOf: the @haxtheweb package a specifier is in", () => {
  assert.equal(
    packageOf("@haxtheweb/clean-two/clean-two.js"),
    "@haxtheweb/clean-two",
  );
  assert.equal(packageOf("@haxtheweb/d-d-d"), "@haxtheweb/d-d-d");
  for (const bad of [
    "lit/index.js",
    "@other/x/y.js",
    "@haxtheweb/../x",
    "@haxtheweb/A b/x.js",
    "",
    null,
  ]) {
    assert.equal(packageOf(bad), null, String(bad));
  }
});

test("themePackages: the store, then the theme's package or what a custom theme imports", () => {
  assert.deepEqual(
    themePackages({ path: "@haxtheweb/clean-two/clean-two.js" }, "/site"),
    [STORE, "@haxtheweb/clean-two"],
  );
  const site = tmp();
  const outside = tmp();
  try {
    fs.mkdirSync(path.join(site, "custom", "build"), { recursive: true });
    fs.writeFileSync(
      path.join(site, "custom", "build", "custom.es6.js"),
      [
        'import"@haxtheweb/retro-tv/retro-tv.js";',
        'import { store } from "@haxtheweb/haxcms-elements/lib/core/haxcms-site-store.js";',
        "const later = () => import('@haxtheweb/video-player/video-player.js');",
        'import "@haxtheweb/retro-tv/lib/x.js";',
        'import "lit";',
        'const not = "@haxtheweb/Bad Name/x.js";',
      ].join("\n"),
    );
    assert.deepEqual(
      themePackages({ path: "./custom/build/custom.es6.js" }, site),
      [STORE, "@haxtheweb/retro-tv", "@haxtheweb/video-player"],
    );
    // a link out of the site, a missing file, a path that climbs out: the store alone
    fs.writeFileSync(
      path.join(outside, "away.js"),
      'import "@haxtheweb/x/x.js";',
    );
    fs.symlinkSync(
      path.join(outside, "away.js"),
      path.join(site, "custom", "away.js"),
    );
    for (const p of [
      "./custom/away.js",
      "./custom/gone.js",
      "./custom/../../x.js",
    ]) {
      assert.deepEqual(themePackages({ path: p }, site), [STORE], p);
    }
  } finally {
    fs.rmSync(site, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test("designSystemPackage: read from the installed store's registry", () => {
  const root = tmp();
  try {
    assert.equal(designSystemPackage(root, "carbon"), null);
    const lib = path.join(root, "node_modules", STORE, "lib");
    fs.mkdirSync(lib, { recursive: true });
    fs.writeFileSync(
      path.join(lib, "designSystems.json"),
      JSON.stringify({
        carbon: {
          path: "@haxtheweb/carbon-theme/lib/CarbonDesignSystem.js",
          activate: "a",
        },
        odd: { path: "https://example.com/x.js" },
      }),
    );
    assert.equal(
      designSystemPackage(root, "carbon"),
      "@haxtheweb/carbon-theme",
    );
    assert.equal(designSystemPackage(root, "odd"), null);
    assert.equal(designSystemPackage(root, "none"), null);
    assert.equal(designSystemPackage(root, ""), null);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("cliVersion and the cache folder", () => {
  const own = JSON.parse(
    fs.readFileSync(path.join(__dirname, "../../package.json"), "utf8"),
  ).version;
  assert.equal(cliVersion(), own);
  assert.equal(
    themeShellCacheDir("26.12.0", { HAX_THEME_SHELL_CACHE: "/x/cache" }),
    path.resolve("/x/cache", "26.12.0"),
  );
});

test("installThemePackages: pinned, scripts off, @haxtheweb only, earlier ones kept", async () => {
  const cacheDir = path.join(tmp(), "26.12.0");
  try {
    const calls = [];
    const done = await installThemePackages([STORE, "@haxtheweb/clean-two"], {
      version: "26.12.0",
      cacheDir,
      run: fakeNpm(calls),
    });
    assert.deepEqual(done, {
      ok: true,
      installed: [STORE, "@haxtheweb/clean-two"],
    });
    assert.equal(calls[0].command, "npm");
    assert.equal(calls[0].cwd, cacheDir);
    assert.deepEqual(calls[0].args, [
      "install",
      "--save-exact",
      "--no-package-lock",
      "--no-audit",
      "--no-fund",
      "--ignore-scripts",
      "--loglevel=error",
      `${STORE}@26.12.0`,
      "@haxtheweb/clean-two@26.12.0",
    ]);
    // the folder's package.json is what keeps them through later installs
    assert.ok(fs.existsSync(path.join(cacheDir, "package.json")));
    // installed already: npm isn't run
    const again = await installThemePackages([STORE], {
      version: "26.12.0",
      cacheDir,
      run: fakeNpm(calls),
    });
    assert.deepEqual(again, { ok: true, installed: [] });
    assert.equal(calls.length, 1);
    // only what is missing goes to npm
    await installThemePackages([STORE, "@haxtheweb/glossy-portfolio-theme"], {
      version: "26.12.0",
      cacheDir,
      run: fakeNpm(calls),
    });
    assert.deepEqual(calls[1].args.slice(7), [
      "@haxtheweb/glossy-portfolio-theme@26.12.0",
    ]);
    assert.deepEqual(missingPackages(cacheDir, [STORE, "@haxtheweb/x"]), [
      "@haxtheweb/x",
    ]);
  } finally {
    fs.rmSync(path.dirname(cacheDir), { recursive: true, force: true });
  }
});

test("installThemePackages refuses other names and versions, and says why npm failed", async () => {
  const cacheDir = path.join(tmp(), "v");
  try {
    const calls = [];
    for (const name of ["lit", "@other/x", "@haxtheweb/x --global", "-g"]) {
      const done = await installThemePackages([name], {
        version: "26.12.0",
        cacheDir,
        run: fakeNpm(calls),
      });
      assert.equal(done.ok, false, name);
    }
    for (const version of ["latest", "^26.0.0", "26.12.0 && x", ""]) {
      const done = await installThemePackages([STORE], {
        version,
        cacheDir,
        run: fakeNpm(calls),
      });
      assert.equal(done.ok, false, version);
    }
    assert.equal(calls.length, 0);
    const failed = await installThemePackages([STORE], {
      version: "26.12.0",
      cacheDir,
      run: fakeNpm(calls, { fail: true }),
    });
    assert.equal(failed.ok, false);
    assert.match(failed.message, /no such version/);
    // npm said fine but a package isn't there
    const partial = await installThemePackages([STORE, "@haxtheweb/a"], {
      version: "26.12.0",
      cacheDir,
      run: fakeNpm(calls, { skip: ["@haxtheweb/a"] }),
    });
    assert.deepEqual(partial, {
      ok: false,
      installed: [],
      message: "not installed: @haxtheweb/a",
    });
  } finally {
    fs.rmSync(path.dirname(cacheDir), { recursive: true, force: true });
  }
});

test("prepareThemeCode: asks with the pinned list, installs the design system's package too", async () => {
  const cacheDir = path.join(tmp(), "26.12.0");
  try {
    const calls = [];
    const asked = [];
    // the "store" brings a design system registry with it
    const run = async (command, args, options) => {
      const result = await fakeNpm(calls)(command, args, options);
      const lib = path.join(options.cwd, "node_modules", STORE, "lib");
      fs.mkdirSync(lib, { recursive: true });
      fs.writeFileSync(
        path.join(lib, "designSystems.json"),
        JSON.stringify({
          carbon: { path: "@haxtheweb/carbon-theme/lib/C.js", activate: "a" },
        }),
      );
      return result;
    };
    const ready = await prepareThemeCode(
      "/site",
      { path: "@haxtheweb/clean-two/clean-two.js", designSystem: "carbon" },
      async (list) => {
        asked.push(list);
        return true;
      },
      { env: {}, version: "26.12.0", cacheDir, run },
    );
    assert.deepEqual(asked, [
      [`${STORE}@26.12.0`, "@haxtheweb/clean-two@26.12.0"],
      ["@haxtheweb/carbon-theme@26.12.0"],
    ]);
    assert.deepEqual(ready, {
      root: cacheDir,
      installed: [STORE, "@haxtheweb/clean-two", "@haxtheweb/carbon-theme"],
    });
    // everything there: nothing asked, nothing run
    const again = await prepareThemeCode(
      "/site",
      { path: "@haxtheweb/clean-two/clean-two.js", designSystem: "carbon" },
      async () => {
        throw new Error("should not ask");
      },
      { env: {}, version: "26.12.0", cacheDir, run },
    );
    assert.deepEqual(again, { root: cacheDir, installed: [] });
    assert.equal(calls.length, 2);
  } finally {
    fs.rmSync(path.dirname(cacheDir), { recursive: true, force: true });
  }
});

test("prepareThemeCode: off, declined or failed means no root", async () => {
  const theme = { path: "@haxtheweb/clean-two/clean-two.js", designSystem: "" };
  const cacheDir = path.join(tmp(), "26.12.0");
  try {
    const calls = [];
    const deps = { env: {}, version: "26.12.0", cacheDir, run: fakeNpm(calls) };
    assert.equal(
      (await prepareThemeCode("/site", theme, false, deps)).root,
      undefined,
    );
    assert.equal(
      (
        await prepareThemeCode("/site", theme, true, {
          ...deps,
          env: { HAX_THEME_SHELL_INSTALL: "0" },
        })
      ).root,
      undefined,
    );
    assert.deepEqual(
      await prepareThemeCode("/site", theme, async () => false, deps),
      {
        message: "declined",
      },
    );
    assert.equal(calls.length, 0);
    const failed = await prepareThemeCode("/site", theme, true, {
      ...deps,
      run: fakeNpm(calls, { fail: true }),
    });
    assert.equal(failed.root, undefined);
    assert.match(failed.message, /no such version/);
  } finally {
    fs.rmSync(path.dirname(cacheDir), { recursive: true, force: true });
  }
});
