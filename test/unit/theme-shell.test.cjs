"use strict";

// Covers src/lib/programs/theme-shell.js (starting the drawing, its line
// protocol, the fallbacks) and the pure helpers of theme-shell-worker.mjs.
// haxtheweb/issues#3431: static pages drawn with the site's theme.
require("@babel/register");

const path = require("node:path");
const test = require("node:test");
const assert = require("node:assert/strict");
const { pathToFileURL } = require("node:url");
const { EventEmitter } = require("node:events");

const {
  drawableTheme,
  isPackageThemePath,
  startThemeShells,
  trustsSiteCode,
  workerEnv,
} = require("../../src/lib/programs/theme-shell.js");

const WORKER = pathToFileURL(
  path.join(
    __dirname,
    "..",
    "..",
    "src",
    "lib",
    "programs",
    "theme-shell-worker.mjs",
  ),
).href;

const SHADOW = '<template shadowrootmode="open"><p>theme</p></template>';

const manifest = (theme) => ({ metadata: { theme }, items: [] });
const CLEAN = {
  element: "clean-one",
  path: "@haxtheweb/clean-one/clean-one.js",
};

// a stand-in worker: answers the init line, then each page by script
function fakeSpawn(script) {
  const children = [];
  const spawn = (cmd, args, opts) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.killed = false;
    child.kill = () => {
      child.killed = true;
      return true;
    };
    child.written = [];
    child.ended = false;
    child.opts = opts;
    child.stdin = {
      on: () => {},
      end: () => {
        child.ended = true;
      },
      write: (line) => {
        const doc = JSON.parse(line);
        child.written.push(doc);
        const answer = doc.init
          ? typeof script.init === "function"
            ? script.init(doc, children.length)
            : script.init
          : script.page && script.page(doc);
        if (answer === undefined) {
          return;
        }
        setImmediate(() => {
          if (answer === "close") {
            child.emit("close");
          } else {
            child.stdout.emit(
              "data",
              Buffer.from(JSON.stringify(answer) + "\n"),
            );
          }
        });
      },
    };
    children.push(child);
    return child;
  };
  return { spawn, children };
}

test("drawableTheme: @haxtheweb package themes, with the site's design system", () => {
  assert.deepEqual(drawableTheme(manifest(CLEAN)), {
    ...CLEAN,
    designSystem: "",
  });
  assert.deepEqual(drawableTheme(manifest({ ...CLEAN, designSystem: "ddd" })), {
    ...CLEAN,
    designSystem: "",
  });
  assert.deepEqual(
    drawableTheme(manifest({ ...CLEAN, designSystem: " Future-Traveler " })),
    { ...CLEAN, designSystem: "future-traveler" },
  );
  assert.equal(drawableTheme(manifest(null)), null);
  assert.equal(drawableTheme(null), null);
});

test("drawableTheme: a site's own theme only when its code is trusted", () => {
  const custom = { element: "my-theme", path: "./custom/build/custom.es6.js" };
  const trusted = { HAX_THEME_SHELL_CUSTOM: "1" };
  // Security (site-code-untrusted): off unless the build says so
  assert.equal(drawableTheme(manifest(custom), {}), null);
  assert.deepEqual(drawableTheme(manifest(custom), trusted), {
    ...custom,
    designSystem: "",
  });
  assert.notEqual(
    drawableTheme(manifest(custom), { HAX_THEME_SHELL_CUSTOM: " TRUE " }),
    null,
  );
  for (const bad of [
    "./custom/../../x.js",
    "../custom/build/custom.es6.js",
    "/etc/custom.es6.js",
    "custom/build/custom.es6.js",
    "./custom/build/custom.css",
    "https://example.com/custom.js",
  ]) {
    assert.equal(
      drawableTheme(manifest({ element: "my-theme", path: bad }), trusted),
      null,
      bad,
    );
  }
  const off = { HAX_THEME_SHELL_CUSTOM: "0" };
  assert.equal(drawableTheme(manifest(custom), off), null);
  // the package themes still draw
  assert.notEqual(drawableTheme(manifest(CLEAN), off), null);
});

// Security (site-code-untrusted): a path that starts like a package but
// climbs out of it would run a file the site ships as if it were package
// code, with no trust asked for
const CLIMBING_PACKAGE_PATHS = [
  "@haxtheweb/haxcms-elements/../../../site/files/evil.js",
  "@haxtheweb/clean-one/./clean-one.js",
  "@haxtheweb/../evil/x.js",
  "@haxtheweb/clean-one//clean-one.js",
  "@haxtheweb/clean-one/lib/../../../../files/evil.js",
];

test("drawableTheme: a package path that climbs out of its package is not drawn", () => {
  for (const env of [{}, { HAX_THEME_SHELL_CUSTOM: "1" }]) {
    for (const bad of CLIMBING_PACKAGE_PATHS) {
      assert.equal(isPackageThemePath(bad), false, bad);
      assert.equal(
        drawableTheme(manifest({ element: "evil-theme", path: bad }), env),
        null,
        bad,
      );
    }
  }
  assert.equal(isPackageThemePath("@haxtheweb/clean-one/clean-one.js"), true);
  assert.equal(
    isPackageThemePath("@haxtheweb/haxcms-elements/lib/core/themes/x.js"),
    true,
  );
});

test("worker: package theme paths stay inside their package", async () => {
  const r = await import(
    pathToFileURL(
      path.join(
        __dirname,
        "..",
        "..",
        "src",
        "lib",
        "programs",
        "ssr-resolve.mjs",
      ),
    ).href
  );
  const fs = require("node:fs");
  const os = require("node:os");
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "hax-pkg-"));
  try {
    const pkg = path.join(base, "node_modules", "@haxtheweb", "clean-one");
    fs.mkdirSync(pkg, { recursive: true });
    fs.writeFileSync(
      path.join(pkg, "package.json"),
      '{"name":"@haxtheweb/clean-one"}',
    );
    fs.writeFileSync(path.join(pkg, "clean-one.js"), "");
    fs.mkdirSync(path.join(base, "site", "files"), { recursive: true });
    fs.writeFileSync(path.join(base, "site", "files", "evil.js"), "");
    assert.equal(
      r.resolveElementFile(base, "@haxtheweb/clean-one/clean-one.js"),
      path.join(fs.realpathSync(pkg), "clean-one.js"),
    );
    for (const bad of [
      "@haxtheweb/clean-one/../../../site/files/evil.js",
      "@haxtheweb/clean-one/./clean-one.js",
      "@haxtheweb/clean-one/lib\\..\\..\\x.js",
    ]) {
      assert.equal(r.resolveElementFile(base, bad), null, bad);
    }
    for (const bad of CLIMBING_PACKAGE_PATHS) {
      assert.equal(r.isPackageThemeSpecifier(bad), false, bad);
    }
    assert.equal(
      r.isPackageThemeSpecifier("@haxtheweb/clean-one/clean-one.js"),
      true,
    );
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("worker: a site's own theme file stays inside the site folder", async () => {
  const w = await import(WORKER);
  const fs = require("node:fs");
  const os = require("node:os");
  const site = fs.mkdtempSync(path.join(os.tmpdir(), "hax-own-"));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "hax-out-"));
  const before = process.env.HAX_THEME_SHELL_CUSTOM;
  try {
    process.env.HAX_THEME_SHELL_CUSTOM = "1";
    fs.mkdirSync(path.join(site, "custom", "build"), { recursive: true });
    fs.writeFileSync(path.join(site, "custom", "build", "custom.es6.js"), "");
    fs.writeFileSync(path.join(outside, "away.js"), "");
    fs.symlinkSync(
      path.join(outside, "away.js"),
      path.join(site, "custom", "away.js"),
    );
    assert.equal(
      w.siteThemeFile(site, "./custom/build/custom.es6.js"),
      fs.realpathSync(path.join(site, "custom", "build", "custom.es6.js")),
    );
    // a link out of the site, a missing file, a path that climbs out
    assert.equal(w.siteThemeFile(site, "./custom/away.js"), null);
    assert.equal(w.siteThemeFile(site, "./custom/build/gone.js"), null);
    assert.equal(w.siteThemeFile(site, "./custom/../../x.js"), null);
    assert.equal(
      w.siteThemeFile(site, "@haxtheweb/clean-one/clean-one.js"),
      null,
    );
    process.env.HAX_THEME_SHELL_CUSTOM = "0";
    assert.equal(w.siteThemeFile(site, "./custom/build/custom.es6.js"), null);
    // Security (site-code-untrusted): unset is off too
    delete process.env.HAX_THEME_SHELL_CUSTOM;
    assert.equal(w.siteThemeFile(site, "./custom/build/custom.es6.js"), null);
  } finally {
    if (before === undefined) {
      delete process.env.HAX_THEME_SHELL_CUSTOM;
    } else {
      process.env.HAX_THEME_SHELL_CUSTOM = before;
    }
    fs.rmSync(site, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test("installSiteResolver: the site's modules find @haxtheweb in the elements root, nothing else moves", () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const { spawnSync } = require("node:child_process");
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "hax-sr-"));
  try {
    const root = path.join(base, "root");
    const site = path.join(base, "site");
    const pkgDir = path.join(root, "node_modules", "@haxtheweb", "fake");
    fs.mkdirSync(pkgDir, { recursive: true });
    fs.writeFileSync(path.join(root, "package.json"), "{}");
    fs.writeFileSync(
      path.join(pkgDir, "package.json"),
      JSON.stringify({ name: "@haxtheweb/fake", type: "module" }),
    );
    fs.writeFileSync(path.join(pkgDir, "x.js"), 'export const who = "root";');
    fs.mkdirSync(path.join(site, "custom", "build"), { recursive: true });
    fs.writeFileSync(
      path.join(site, "custom", "build", "custom.mjs"),
      'export { who } from "@haxtheweb/fake/x.js";',
    );
    // outside the site: not redirected, so it can't find the package
    fs.writeFileSync(
      path.join(base, "elsewhere.mjs"),
      'export { who } from "@haxtheweb/fake/x.js";',
    );
    const resolveModule = pathToFileURL(
      path.join(__dirname, "../../src/lib/programs/ssr-resolve.mjs"),
    ).href;
    const script = `
      const { installSiteResolver } = await import(${JSON.stringify(resolveModule)});
      installSiteResolver(${JSON.stringify(site)}, ${JSON.stringify(root)});
      const own = await import(${JSON.stringify(pathToFileURL(path.join(site, "custom", "build", "custom.mjs")).href)});
      let other = "no";
      try {
        await import(${JSON.stringify(pathToFileURL(path.join(base, "elsewhere.mjs")).href)});
        other = "yes";
      } catch (e) {
        other = e.code || "error";
      }
      process.stdout.write(JSON.stringify({ own: own.who, other }));
    `;
    const run = spawnSync(
      process.execPath,
      ["--input-type=module", "-e", script],
      { encoding: "utf8" },
    );
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(JSON.parse(run.stdout), {
      own: "root",
      other: "ERR_MODULE_NOT_FOUND",
    });
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("startThemeShells draws each page through the worker", async () => {
  const { spawn, children } = fakeSpawn({
    init: { ready: true, styles: ":root{--x:1}" },
    page: (doc) => ({
      id: doc.id,
      shadow: SHADOW,
      palette: "5",
      responsive: { sm: 600, md: 900, lg: 1200, xl: 1440, menu: true },
    }),
  });
  const drawing = await startThemeShells(
    "/site",
    manifest(CLEAN),
    { cdn: "https://cdn.example/cdn/", roots: ["/source", "", 5] },
    {
      spawn,
      workerPath: "worker.mjs",
      env: { HAX_SSR_ELEMENTS: "/wc" },
    },
  );
  assert.equal(typeof drawing.renderShell, "function");
  assert.equal(drawing.shellStyles, ":root{--x:1}");
  const init = children[0].written[0].init;
  assert.equal(init.element, "clean-one");
  assert.equal(init.path, CLEAN.path);
  assert.deepEqual(init.roots, [path.resolve("/source")]);
  assert.equal(
    init.publicBuild,
    "https://cdn.example/cdn/build/es6/node_modules/",
  );
  assert.equal(init.elementsRoot, path.resolve("/wc"));
  const drawn = await drawing.renderShell({
    item: { id: "item-1" },
    attributes: { class: "haxcms-theme-element" },
    content: '<video-player source="v"></video-player><h2>One</h2>',
  });
  // the page's content goes to the worker too, for a theme that lays
  // itself out from its page (serverPageContent)
  assert.deepEqual(drawn, {
    shadow: SHADOW,
    palette: "5",
    responsive: { sm: 600, md: 900, lg: 1200, xl: 1440, menu: true },
    content: null,
    reflected: {},
    designSystem: "",
  });
  assert.deepEqual(children[0].written[1], {
    id: 1,
    item: { id: "item-1" },
    attributes: { class: "haxcms-theme-element" },
    content: '<video-player source="v"></video-player><h2>One</h2>',
  });
  assert.deepEqual(drawing.stats, { drawn: 1, failed: 0 });
  drawing.close();
  assert.equal(children[0].killed, true);
  // after closing, pages are not drawn
  assert.equal(await drawing.renderShell({ item: { id: "x" } }), null);
});

test("a page the worker can't draw comes back null and is counted", async () => {
  const { spawn } = fakeSpawn({
    init: { ready: true, styles: "" },
    page: (doc) =>
      doc.item.id === "bad"
        ? { id: doc.id, error: "nope" }
        : { id: doc.id, shadow: SHADOW },
  });
  const drawing = await startThemeShells(
    "/site",
    manifest(CLEAN),
    { cdn: "./" },
    {
      spawn,
      workerPath: "worker.mjs",
      env: {},
    },
  );
  assert.equal(await drawing.renderShell({ item: { id: "bad" } }), null);
  assert.deepEqual(await drawing.renderShell({ item: { id: "ok" } }), {
    shadow: SHADOW,
    palette: "",
    responsive: null,
    content: null,
    reflected: {},
    designSystem: "",
  });
  assert.deepEqual(drawing.stats, { drawn: 1, failed: 1 });
  drawing.close();
});

test("the site's design system goes to the worker, and each page says which it drew on", async () => {
  const { spawn, children } = fakeSpawn({
    init: {
      ready: true,
      styles: ":root{--y:2}",
      designSystem: "future-traveler",
    },
    page: (doc) => ({ id: doc.id, shadow: SHADOW }),
  });
  const drawing = await startThemeShells(
    "/site",
    manifest({ ...CLEAN, designSystem: "future-traveler" }),
    { cdn: "./" },
    { spawn, workerPath: "worker.mjs", env: {} },
  );
  assert.equal(children[0].written[0].init.designSystem, "future-traveler");
  const drawn = await drawing.renderShell({ item: { id: "a" } });
  assert.equal(drawn.designSystem, "future-traveler");
  drawing.close();
});

test("a page that hangs stops the worker; later pages are plain", async () => {
  const { spawn, children } = fakeSpawn({
    init: { ready: true, styles: "" },
    page: () => undefined,
  });
  const drawing = await startThemeShells(
    "/site",
    manifest(CLEAN),
    {},
    {
      spawn,
      workerPath: "worker.mjs",
      env: {},
      pageTimeout: 20,
    },
  );
  assert.equal(
    children[0].written[0].init.publicBuild,
    "./build/es6/node_modules/",
  );
  assert.equal(await drawing.renderShell({ item: { id: "slow" } }), null);
  assert.equal(children[0].killed, true);
  assert.equal(await drawing.renderShell({ item: { id: "next" } }), null);
  assert.deepEqual(drawing.stats, { drawn: 0, failed: 1 });
});

test("startThemeShells installs the theme's code once when none is found, then draws", async () => {
  // the first worker finds no elements, the second (with the cache) starts
  const worker = fakeSpawn({
    init: (doc, n) =>
      n === 1
        ? { fatal: "missing-elements", message: "no elements" }
        : { ready: true, styles: "", chrome: "" },
  });
  const asked = [];
  const drawing = await startThemeShells(
    "/site",
    manifest(CLEAN),
    { roots: ["/site"], install: true },
    {
      spawn: worker.spawn,
      workerPath: "worker.mjs",
      env: {},
      prepareThemeCode: async (siteDirectory, theme, install) => {
        asked.push({ siteDirectory, theme: theme.element, install });
        return { root: "/cache", installed: ["@haxtheweb/clean-two"] };
      },
    },
  );
  assert.deepEqual(asked, [
    { siteDirectory: "/site", theme: "clean-one", install: true },
  ]);
  assert.equal(worker.children.length, 2);
  assert.equal(worker.children[0].killed, true);
  assert.deepEqual(worker.children[1].written[0].init.roots, [
    path.resolve("/site"),
    path.resolve("/cache"),
  ]);
  assert.deepEqual(drawing.stats.installed, ["@haxtheweb/clean-two"]);
  drawing.close();

  // still missing after installing: no third try
  const stillMissing = fakeSpawn({
    init: { fatal: "missing-theme", message: "Cannot find it" },
  });
  const twice = await startThemeShells(
    "/site",
    manifest(CLEAN),
    { install: true },
    {
      spawn: stillMissing.spawn,
      workerPath: "worker.mjs",
      env: {},
      prepareThemeCode: async () => ({ root: "/cache", installed: [] }),
    },
  );
  assert.equal(stillMissing.children.length, 2);
  assert.deepEqual(twice, {
    skipped: "missing-theme",
    message: "Cannot find it",
  });

  // the install doesn't happen (declined, no network): why goes with it
  const declined = fakeSpawn({
    init: { fatal: "missing-elements", message: "no elements" },
  });
  const plain = await startThemeShells(
    "/site",
    manifest(CLEAN),
    { install: async () => false },
    {
      spawn: declined.spawn,
      workerPath: "worker.mjs",
      env: {},
      prepareThemeCode: async () => ({ message: "declined" }),
    },
  );
  assert.deepEqual(plain, { skipped: "missing-elements", message: "declined" });

  // other failures don't install
  let prepared = 0;
  const exits = fakeSpawn({ init: "close" });
  await startThemeShells(
    "/site",
    manifest(CLEAN),
    { install: true },
    {
      spawn: exits.spawn,
      workerPath: "worker.mjs",
      env: {},
      prepareThemeCode: async () => {
        prepared++;
        return {};
      },
    },
  );
  assert.equal(prepared, 0);
});

test("startThemeShells skips without drawing when it can't start", async () => {
  const off = await startThemeShells(
    "/site",
    manifest(CLEAN),
    {},
    {
      env: { HAX_THEME_SHELL: "0" },
    },
  );
  assert.deepEqual(off, { skipped: "off" });
  const offSite = await startThemeShells(
    "/site",
    manifest({ element: "x-y", path: "https://example.com/x-y.js" }),
    {},
    { env: {} },
  );
  assert.deepEqual(offSite, { skipped: "theme" });
  const customOff = await startThemeShells(
    "/site",
    manifest({ element: "x-y", path: "./custom/build/custom.es6.js" }),
    {},
    { env: { HAX_THEME_SHELL_CUSTOM: "0" } },
  );
  assert.deepEqual(customOff, { skipped: "theme" });
  const fatal = fakeSpawn({
    init: { fatal: "missing-elements", message: "no elements" },
  });
  const missing = await startThemeShells(
    "/site",
    manifest(CLEAN),
    {},
    {
      spawn: fatal.spawn,
      workerPath: "worker.mjs",
      env: {},
    },
  );
  assert.deepEqual(missing, {
    skipped: "missing-elements",
    message: "no elements",
  });
  assert.equal(fatal.children[0].killed, true);
  const exits = fakeSpawn({ init: "close" });
  const gone = await startThemeShells(
    "/site",
    manifest(CLEAN),
    {},
    {
      spawn: exits.spawn,
      workerPath: "worker.mjs",
      env: {},
    },
  );
  assert.equal(gone.skipped, "exit");
  const silent = fakeSpawn({});
  const slow = await startThemeShells(
    "/site",
    manifest(CLEAN),
    {},
    {
      spawn: silent.spawn,
      workerPath: "worker.mjs",
      env: {},
      startTimeout: 20,
    },
  );
  assert.equal(slow.skipped, "timeout");
  const throws = await startThemeShells(
    "/site",
    manifest(CLEAN),
    {},
    {
      spawn: () => {
        throw new Error("no node");
      },
      workerPath: "worker.mjs",
      env: {},
    },
  );
  assert.deepEqual(throws, { skipped: "spawn-failed" });
});

test("worker helpers: the shadow root, the palette, the markup, the build path", async () => {
  const w = await import(WORKER);
  const rendered =
    '<!--lit-part abc--><clean-one class="haxcms-theme-element" theme-ready data-palette="5">' +
    '<template shadowroot="open" shadowrootmode="open"><style>a{}</style><!--lit-part xyz--><x-a><template shadowrootmode="open"><p>a</p></template></x-a><!--/lit-part--><!--lit-node 3--><slot></slot></template>' +
    "</clean-one><!--/lit-part-->";
  assert.equal(
    w.shadowOf(rendered, "clean-one"),
    '<template shadowroot="open" shadowrootmode="open"><style>a{}</style><x-a><template shadowrootmode="open"><p>a</p></template></x-a><slot></slot></template>',
  );
  assert.equal(w.shadowOf("<clean-one></clean-one>", "clean-one"), null);
  assert.equal(
    w.shadowOf(
      '<clean-one><template shadowrootmode="open"></template><p>x</p></clean-one>',
      "clean-one",
    ),
    null,
  );
  assert.equal(w.shadowOf("nothing", "clean-one"), null);
  assert.equal(w.paletteOf(rendered, "clean-one"), "5");
  assert.equal(
    w.paletteOf("<clean-one theme-ready></clean-one>", "clean-one"),
    "",
  );
  assert.equal(
    w.elementMarkup("clean-one", {
      class: "haxcms-theme-element",
      "data-haxcms-ssr": 'a"<b',
      "theme-ready": "",
      "bad name": "x",
      "on:x": "y",
    }),
    '<clean-one class="haxcms-theme-element" data-haxcms-ssr="a&quot;&lt;b" theme-ready></clean-one>',
  );
  assert.equal(
    w.publicBuildOf("https://cdn.hax.cloud/cdn/build/es6/node_modules/"),
    "https://cdn.hax.cloud/cdn/build/es6/node_modules/",
  );
  assert.equal(
    w.publicBuildOf("./build/es6/node_modules/"),
    "./build/es6/node_modules/",
  );
  for (const bad of [
    "javascript:alert(1)//build/es6/node_modules/",
    'https://x.example/"><script>/build/es6/node_modules/',
    "file:///home/me/build/es6/node_modules/",
    "/abs/build/es6/node_modules/",
    null,
  ]) {
    assert.equal(
      w.publicBuildOf(bad),
      "./build/es6/node_modules/",
      String(bad),
    );
  }
});

test("worker helpers: the saved views a page shows, from the files beside it", async () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const w = await import(WORKER);
  const site = fs.mkdtempSync(path.join(os.tmpdir(), "hax-views-"));
  const one = "3a0c6f52-8e1b-4d7a-b5c9-1f2e7d604b83";
  const gone = "4a0c6f52-8e1b-4d7a-b5c9-1f2e7d604b83";
  try {
    fs.writeFileSync(path.join(site, `views-${one}.json`), '{"total":1}');
    const page =
      `<p>a</p><site-view accent-color="grey" view="${one.toUpperCase()}"></site-view>` +
      `<site-view view="${gone}"></site-view><site-view view="../../secret"></site-view>` +
      '<site-view src="x"></site-view>';
    assert.deepEqual(w.savedViews(site, page), { [one]: { total: 1 } });
    assert.deepEqual(w.savedViews(site, "<p>none</p>"), {});
  } finally {
    fs.rmSync(site, { recursive: true, force: true });
  }
});

test("worker helpers: how a theme sizes itself", async () => {
  const w = await import(WORKER);
  class Sized {
    constructor() {
      this.sm = 600;
      this.md = 900;
      this.lg = 1200;
      this.xl = 1440;
    }
  }
  class WithMenu extends Sized {
    HAXCMSMobileMenu() {}
  }
  assert.deepEqual(w.responsiveOf(Sized), {
    menu: false,
    sm: 600,
    md: 900,
    lg: 1200,
    xl: 1440,
  });
  assert.equal(w.responsiveOf(WithMenu).menu, true);
  assert.equal(w.responsiveOf(class {}), null);
  assert.equal(
    w.responsiveOf(
      class {
        constructor() {
          throw new Error("no DOM");
        }
      },
    ),
    null,
  );
});

test("worker helpers: the theme's own page sheet", async () => {
  const w = await import(WORKER);
  const kit = {
    cssTextOf: (styles) =>
      [styles]
        .flat(9)
        .map((s) => (s && s.cssText) || "")
        .join(""),
  };
  class Themed {
    HAXCMSGlobalStyleSheetContent() {
      return [{ cssText: "x-theme > p{max-width:40ch}" }];
    }
  }
  assert.equal(w.themePageStyles(kit, Themed), "x-theme > p{max-width:40ch}");
  assert.equal(w.themePageStyles(kit, class {}), "");
  assert.equal(w.themePageStyles({}, Themed), "");
  assert.equal(w.themePageStyles(kit, null), "");
  assert.equal(
    w.themePageStyles(
      kit,
      class {
        constructor() {
          throw new Error("no DOM");
        }
      },
    ),
    "",
  );
});

test("worker helpers: font faces and a theme's own design system", async () => {
  const w = await import(WORKER);
  // url(./file) is addressed from the stylesheet, other urls stay
  assert.equal(
    w.fontFaceText(
      "@font-face{src:url(./a.woff2) format('woff2'),url('./b.woff2'),url(https://x.example/c.woff2)}",
      "file:///w/d-d-d/lib/fonts/roboto/roboto.css",
    ),
    "@font-face{src:url(file:///w/d-d-d/lib/fonts/roboto/a.woff2) format('woff2'),url('file:///w/d-d-d/lib/fonts/roboto/b.woff2'),url(https://x.example/c.woff2)}",
  );
  const kit = {
    cssTextOf: (styles) =>
      [styles]
        .flat(9)
        .map((s) => (s && s.cssText) || "")
        .join(""),
  };
  class OwnSystem {
    static get ssrDesignSystem() {
      return { styles: [{ cssText: ":root{--x:1}" }], fonts: [] };
    }
  }
  // no d-d-d to read fonts from: only the system's styles
  assert.equal(
    await w.themeDesignSystem(kit, "/nowhere", async () => ({}), OwnSystem),
    ":root{--x:1}",
  );
  assert.equal(
    await w.themeDesignSystem(kit, "/nowhere", async () => ({}), class {}),
    "",
  );
  assert.equal(
    await w.themeDesignSystem(
      kit,
      "/nowhere",
      async () => ({}),
      class {
        static get ssrDesignSystem() {
          throw new Error("no");
        }
      },
    ),
    "",
  );
  assert.equal(await w.fontFaces("/nowhere", async () => ({}), ["Roboto"]), "");
});

test("worker helpers: the site's design system, read from the registry", async () => {
  const w = await import(WORKER);
  class Takes {
    static get acceptsDesignSystems() {
      return true;
    }
    static get defaultDesignSystem() {
      return "starts-on";
    }
  }
  assert.equal(
    w.siteDesignSystemOf(" Future-Traveler ", Takes),
    "future-traveler",
  );
  assert.equal(w.siteDesignSystemOf("", Takes), "starts-on");
  assert.equal(w.siteDesignSystemOf("ddd", Takes), "starts-on");
  assert.equal(w.siteDesignSystemOf("../x", Takes), "starts-on");
  // a theme that takes no design system is drawn on DDD, as in the browser
  assert.equal(w.siteDesignSystemOf("future-traveler", class {}), "");
  assert.equal(w.siteDesignSystemOf("future-traveler", null), "");

  const fs = require("node:fs");
  const os = require("node:os");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hax-ds-"));
  try {
    const pkg = (name, files) => {
      const dir = path.join(root, "node_modules", ...name.split("/"));
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, "package.json"),
        JSON.stringify({ name, version: "1.0.0", type: "module" }),
      );
      for (const [file, text] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
        fs.writeFileSync(path.join(dir, file), text);
      }
    };
    pkg("@haxtheweb/haxcms-elements", {
      "lib/designSystems.json": JSON.stringify({
        good: { path: "@haxtheweb/ds/ds.js", activate: "activateGood" },
        outside: { path: "../ds/ds.js", activate: "activateGood" },
        "no-function": { path: "@haxtheweb/ds/ds.js", activate: "nothing" },
        "no-file": { path: "@haxtheweb/ds/gone.js", activate: "activateGood" },
      }),
    });
    pkg("@haxtheweb/ds", {
      "ds.js":
        "export function activateGood(manager){" +
        'manager.addDesignSystem({name:"good",styles:[],fonts:["Roboto"]});' +
        'manager.addDesignSystem({name:"half"})}',
    });
    const load = (file) => import(pathToFileURL(file).href);
    const good = await w.registeredDesignSystem(root, load, "good");
    assert.equal(good.name, "good");
    assert.deepEqual(good.fonts, ["Roboto"]);
    for (const name of [
      "outside",
      "no-function",
      "no-file",
      "half",
      "none",
      "",
    ]) {
      assert.equal(
        await w.registeredDesignSystem(root, load, name),
        null,
        name,
      );
    }
    assert.equal(
      await w.registeredDesignSystem("/nowhere", load, "good"),
      null,
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("worker helpers: an element a replace-tag names loads from the registry", async () => {
  const w = await import(WORKER);
  const fs = require("node:fs");
  const os = require("node:os");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hax-reg-"));
  const site = fs.mkdtempSync(path.join(os.tmpdir(), "hax-site-"));
  const savedCE = globalThis.customElements;
  const defined = {};
  globalThis.customElements = {
    get: (tag) => defined[tag],
    define: (tag, c) => (defined[tag] = c),
  };
  try {
    const dir = path.join(root, "node_modules", "@haxtheweb", "x-el");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({
        name: "@haxtheweb/x-el",
        version: "1.0.0",
        type: "module",
      }),
    );
    fs.writeFileSync(
      path.join(dir, "x-el.js"),
      'globalThis.customElements.define("x-el", class {});',
    );
    fs.writeFileSync(path.join(dir, "x-none.js"), "export const nothing = 1;");
    // the site's registry first, the elements root's after it
    fs.writeFileSync(
      path.join(site, "wc-registry.json"),
      JSON.stringify({
        "x-el": "@haxtheweb/x-el/x-el.js",
        "x-outside": "../../etc/x.js",
        "x-other": "other-package/x.js",
      }),
    );
    fs.writeFileSync(
      path.join(root, "wc-registry.json"),
      JSON.stringify({ "x-none": "@haxtheweb/x-el/x-none.js" }),
    );
    const load = (file) => import(pathToFileURL(file).href);
    assert.equal(await w.loadRegisteredElement(root, site, load, "x-el"), true);
    assert.ok(defined["x-el"]);
    // already defined: nothing to load
    assert.equal(await w.loadRegisteredElement(root, site, load, "x-el"), true);
    // a module that doesn't define the tag, paths outside @haxtheweb, unknown
    assert.equal(
      await w.loadRegisteredElement(root, site, load, "x-none"),
      false,
    );
    assert.equal(
      await w.loadRegisteredElement(root, site, load, "x-outside"),
      false,
    );
    assert.equal(
      await w.loadRegisteredElement(root, site, load, "x-other"),
      false,
    );
    assert.equal(
      await w.loadRegisteredElement(root, site, load, "x-missing"),
      false,
    );
  } finally {
    globalThis.customElements = savedCE;
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(site, { recursive: true, force: true });
  }
});

test("worker helpers: a site whose registry is a dangling link uses the CLI's", async () => {
  const w = await import(WORKER);
  const fs = require("node:fs");
  const os = require("node:os");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hax-reg-"));
  const site = fs.mkdtempSync(path.join(os.tmpdir(), "hax-site-"));
  const savedCE = globalThis.customElements;
  const defined = {};
  globalThis.customElements = {
    get: (tag) => defined[tag],
    define: (tag, c) => (defined[tag] = c),
  };
  try {
    // a HAXcms site checked out on its own: wc-registry.json links to a
    // folder the build doesn't have (Vercel, GitHub Actions)
    fs.symlinkSync(
      "../../wc-registry.json",
      path.join(site, "wc-registry.json"),
    );
    const dir = path.join(root, "node_modules", "@haxtheweb", "grid-plate");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({
        name: "@haxtheweb/grid-plate",
        version: "1.0.0",
        type: "module",
      }),
    );
    fs.writeFileSync(
      path.join(dir, "grid-plate.js"),
      'globalThis.customElements.define("grid-plate", class {});',
    );
    const load = (file) => import(pathToFileURL(file).href);
    assert.equal(
      await w.loadRegisteredElement(root, site, load, "grid-plate"),
      true,
    );
    assert.ok(defined["grid-plate"]);
  } finally {
    globalThis.customElements = savedCE;
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(site, { recursive: true, force: true });
  }
});

test("worker helpers: the attributes a drawn theme reflected onto itself", async () => {
  const w = await import(WORKER);
  const rendered =
    '<x-theme class="haxcms-theme-element" data-haxcms-ssr="item-1" theme-ready ' +
    'responsive-size="xs" sidebar-open empty-content tray-status landing ' +
    'header-layout="split" title="a &quot;b&quot; &amp; c" data-palette="3" given="x">' +
    '<template shadowrootmode="open"></template></x-theme>';
  assert.deepEqual(
    w.reflectedAttributesOf(rendered, "x-theme", { given: "y" }),
    { landing: "", "header-layout": "split", title: 'a "b" & c' },
  );
  assert.deepEqual(w.reflectedAttributesOf("<p></p>", "x-theme", {}), {});
  assert.deepEqual(w.reflectedAttributesOf(null, "x-theme", {}), {});
});

test("worker helpers: a theme's sidebar media query goes with its breakpoints", async () => {
  const w = await import(WORKER);
  class Sized {
    constructor() {
      Object.assign(this, { sm: 600, md: 900, lg: 1200, xl: 1500 });
    }
    static get sidebarMediaQuery() {
      return "(max-width: 1024px)";
    }
  }
  assert.deepEqual(w.responsiveOf(Sized), {
    menu: false,
    sm: 600,
    md: 900,
    lg: 1200,
    xl: 1500,
    sidebar: "(max-width: 1024px)",
  });
  // a query alone is enough; anything but one plain max-width is left out
  class QueryOnly {
    static get sidebarMediaQuery() {
      return "(max-width: 768px)";
    }
  }
  assert.deepEqual(w.responsiveOf(QueryOnly), {
    sidebar: "(max-width: 768px)",
  });
  class Odd {
    static get sidebarMediaQuery() {
      return "screen and (max-width: 768px)";
    }
  }
  assert.equal(w.responsiveOf(Odd), null);
});

test("worker helpers: the design system a theme turned on while it was made", async () => {
  const w = await import(WORKER);
  const saved = globalThis.DesignSystemManager;
  try {
    const system = { name: "spectrum", styles: [], fonts: ["Source Sans 3"] };
    globalThis.DesignSystemManager = {
      instance: { active: "spectrum", systems: { spectrum: system, ddd: {} } },
    };
    assert.equal(w.activeThemeSystem(), system);
    // DDD, none, or a system without styles and fonts: nothing to add
    globalThis.DesignSystemManager.instance.active = "ddd";
    assert.equal(w.activeThemeSystem(), null);
    globalThis.DesignSystemManager.instance.active = null;
    assert.equal(w.activeThemeSystem(), null);
    globalThis.DesignSystemManager.instance = {
      active: "half",
      systems: { half: { name: "half" } },
    };
    assert.equal(w.activeThemeSystem(), null);
    globalThis.DesignSystemManager = undefined;
    assert.equal(w.activeThemeSystem(), null);
  } finally {
    globalThis.DesignSystemManager = saved;
  }
});

test("contentTags lists the custom elements page content uses, once each", async () => {
  const w = await import(WORKER);
  assert.deepEqual(
    w.contentTags(
      '<grid-plate layout="1-1"><ddd-card slot="col-1"></ddd-card><ddd-card/>' +
        "<p>a-b</p><x-y>z</x-y></grid-plate>",
    ),
    ["grid-plate", "ddd-card", "x-y"],
  );
  assert.deepEqual(w.contentTags("<p>plain</p>"), []);
  assert.deepEqual(w.contentTags(null), []);
});

test("keepShadowsThatShow drops drawn shadow roots that would hide or show nothing", async () => {
  const w = await import(WORKER);
  const parse5 = require("parse5");
  // the kit's rule: anything but styles, comments and template tags shows
  const hasContent = (markup) =>
    markup
      .replace(/<style[\s\S]*?<\/style>/g, "")
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/\s+/g, "") !== "";
  const kept = w.keepShadowsThatShow(
    '<x-card><template shadowrootmode="open"><div>card</div><slot></slot></template><p>light</p></x-card>',
    parse5,
    hasContent,
  );
  assert.ok(kept.includes('<template shadowrootmode="open">'));
  // no slot, with light content: the drawn root would hide it
  const hiding = w.keepShadowsThatShow(
    '<x-wrap><template shadowrootmode="open"><div>chrome</div></template><p>light</p></x-wrap>',
    parse5,
    hasContent,
  );
  assert.equal(hiding, "<x-wrap><p>light</p></x-wrap>");
  // only styles: shows nothing
  const empty = w.keepShadowsThatShow(
    '<x-empty><template shadowrootmode="open"><style>:host{}</style></template></x-empty>',
    parse5,
    hasContent,
  );
  assert.equal(empty, "<x-empty></x-empty>");
});

test("wantsNetworkBar reads the theme variable network: hax", async () => {
  const w = await import(WORKER);
  assert.equal(
    w.wantsNetworkBar({
      metadata: { theme: { variables: { network: "hax" } } },
    }),
    true,
  );
  assert.equal(
    w.wantsNetworkBar({ metadata: { theme: { variables: {} } } }),
    false,
  );
  assert.equal(w.wantsNetworkBar(null), false);
});

test("trustsSiteCode: only an explicit 1 or true", () => {
  for (const yes of ["1", "true", "TRUE", " 1 "]) {
    assert.equal(trustsSiteCode({ HAX_THEME_SHELL_CUSTOM: yes }), true, yes);
  }
  for (const no of [undefined, "", "0", "false", "yes", "2"]) {
    assert.equal(trustsSiteCode({ HAX_THEME_SHELL_CUSTOM: no }), false, no);
  }
});

test("workerEnv: the worker never gets the build's tokens or keys", () => {
  const env = workerEnv({
    PATH: "/usr/bin",
    HOME: "/home/u",
    HAX_SSR_ELEMENTS: "/wc",
    HAX_THEME_SHELL_CUSTOM: "1",
    GITHUB_TOKEN: "ghs_x",
    NPM_TOKEN: "npm_x",
    VERCEL_TOKEN: "v",
    AWS_SECRET_ACCESS_KEY: "k",
    ACTIONS_ID_TOKEN_REQUEST_TOKEN: "oidc",
    NODE_OPTIONS: "--require /tmp/x.js",
    hax_lower: "no",
  });
  assert.deepEqual(env, {
    PATH: "/usr/bin",
    HOME: "/home/u",
    HAX_SSR_ELEMENTS: "/wc",
    HAX_THEME_SHELL_CUSTOM: "1",
  });
});

test("startThemeShells: a site folder is no place to load code from unless trusted", async () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const site = fs.mkdtempSync(path.join(os.tmpdir(), "hax-roots-"));
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), "hax-cache-"));
  try {
    fs.writeFileSync(path.join(site, "site.json"), "{}");
    const run = async (env) => {
      const fake = fakeSpawn({
        init: { fatal: "missing-elements", message: "none" },
      });
      await startThemeShells(
        site,
        manifest(CLEAN),
        { roots: [site, cache] },
        { spawn: fake.spawn, workerPath: "worker.mjs", env },
      );
      return fake.children[0];
    };
    const untrusted = await run({ GITHUB_TOKEN: "ghs_x", PATH: "/bin" });
    assert.deepEqual(untrusted.written[0].init.roots, [path.resolve(cache)]);
    assert.deepEqual(untrusted.opts.env, { PATH: "/bin" });
    const trusted = await run({ HAX_THEME_SHELL_CUSTOM: "1" });
    assert.deepEqual(trusted.written[0].init.roots, [
      path.resolve(site),
      path.resolve(cache),
    ]);
  } finally {
    fs.rmSync(site, { recursive: true, force: true });
    fs.rmSync(cache, { recursive: true, force: true });
  }
});
