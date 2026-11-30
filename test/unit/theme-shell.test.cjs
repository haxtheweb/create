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
  startThemeShells,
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
        const answer = doc.init ? script.init : script.page && script.page(doc);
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

test("drawableTheme: @haxtheweb package themes on DDD only", () => {
  assert.deepEqual(drawableTheme(manifest(CLEAN)), CLEAN);
  assert.deepEqual(
    drawableTheme(manifest({ ...CLEAN, designSystem: "ddd" })),
    CLEAN,
  );
  assert.equal(
    drawableTheme(manifest({ ...CLEAN, designSystem: "bootstrap" })),
    null,
  );
  assert.equal(
    drawableTheme(
      manifest({ element: "my-theme", path: "./custom/build/custom.es6.js" }),
    ),
    null,
  );
  assert.equal(drawableTheme(manifest(null)), null);
  assert.equal(drawableTheme(null), null);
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
  });
  assert.deepEqual(drawn, {
    shadow: SHADOW,
    palette: "5",
    responsive: { sm: 600, md: 900, lg: 1200, xl: 1440, menu: true },
  });
  assert.deepEqual(children[0].written[1], {
    id: 1,
    item: { id: "item-1" },
    attributes: { class: "haxcms-theme-element" },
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
  });
  assert.deepEqual(drawing.stats, { drawn: 1, failed: 1 });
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
  const custom = await startThemeShells(
    "/site",
    manifest({ element: "x-y", path: "./custom/build/custom.es6.js" }),
    {},
    { env: {} },
  );
  assert.deepEqual(custom, { skipped: "theme" });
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
