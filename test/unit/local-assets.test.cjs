"use strict";

// --local-assets (haxtheweb/issues#3407): only the front-end files a site
// uses are traced into its static build. A small stand-in for the front end
// covers each way a file is named.
const test = require("node:test");
const { probeModule } = require("../_helpers/module-canary.cjs");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { shipLocalAssets, namesInScript } = probeModule(
  "src/lib/programs/local-assets.js",
).module;

const H = "@haxtheweb/";
const CORE = `${H}haxcms-elements/lib/core/`;
const FRONT_END = {
  [`${H}wc-autoload/wc-autoload.js`]: "export default 1;",
  [`${CORE}haxcms-site-builder.js`]:
    'import "lit/index.js"; import("./haxcms-editor-builder.js"); import("./lost.js");',
  [`${CORE}haxcms-editor-builder.js`]: `import "${H}hax-body/hax-body.js";`,
  [`${CORE}lost.js`]:
    'export const t = `<simple-icon-lite icon="icons:home">`;',
  [`${CORE}admin/site-admin-sections.js`]:
    'export const s = [{ load: () => import("../screen.js") }];',
  [`${CORE}screen.js`]: "export default 1;",
  [`${H}haxcms-elements/lib/base.css`]: "body{}",
  [`${H}hax-body/hax-body.js`]: "export default 1;",
  "lit/index.js": 'export * from "../lit-html/lit-html.js";',
  "lit-html/lit-html.js": "export default 1;",
  [`${H}my-theme/my-theme.js`]:
    'import "../d-d-d/lib/fonts.js"; import "../haxcms-elements/lib/core/admin/site-admin-sections.js"; const css = "font-family: Roboto";',
  [`${H}d-d-d/lib/fonts.js`]: 'import "./fonts/registry.js";',
  [`${H}d-d-d/lib/fonts/registry.js`]:
    'export const r = {Roboto:{css:"roboto/roboto.css",license:"x"},"Work Sans":{css:"work-sans/work-sans.css",license:"x"}};',
  [`${H}d-d-d/lib/fonts/roboto/roboto.css`]:
    "@font-face{src:url(./roboto.woff2)}",
  [`${H}d-d-d/lib/fonts/roboto/roboto.woff2`]: "f",
  [`${H}d-d-d/lib/fonts/work-sans/work-sans.css`]: "@font-face{}",
  [`${H}my-block/my-block.js`]:
    'const a = new URL("./lib/bg.png", import.meta.url); const b = (n) => new URL(`./lib/pet/${n}.svg`, import.meta.url); reg({ namespace: "my-block", b: { icon: "settings" }, p: "./lib/my-block.haxProperties.json" });',
  [`${H}my-block/lib/bg.png`]: "p",
  [`${H}my-block/lib/pet/cat.svg`]: "<svg/>",
  [`${H}my-block/lib/my-block.haxProperties.json`]: "{}",
  [`${H}my-block/locales/my-block.es.json`]: "{}",
  [`${H}my-block/locales/my-block.fr.json`]: "{}",
  [`${H}my-math/my-math.js`]: 'load("mathjax/tex-svg.js");',
  "mathjax/tex-svg.js": "1",
  "mathjax/sre/en.json": "{}",
  [`${H}my-music/my-music.js`]:
    'const f = new URL("./lib/sounds", import.meta.url); this.icon = on ? "alarm" : "x"; const o = "other/lib/run.js";',
  [`${H}my-music/lib/sounds/a.mp3`]: "m",
  "other/lib/run.js": 'import "../../tslib/tslib.js";',
  "tslib/tslib.js": "1",
  [`${H}ocean-theme/lib/Ocean.js`]: "1",
  [`${H}haxcms-elements/lib/designSystems.json`]: `{"ocean":{"path":"${H}ocean-theme/lib/Ocean.js"}}`,
  [`${H}unused/unused.js`]: "export default 1;",
  [`${H}simple-icon/lib/svgs/icons/home.svg`]: "<svg/>",
  [`${H}simple-icon/lib/svgs/icons/settings.svg`]: "<svg/>",
  [`${H}simple-icon/lib/svgs/icons/face.svg`]: "<svg/>",
  [`${H}simple-icon/lib/svgs/icons/alarm.svg`]: "<svg/>",
};
const TAGS = {
  "my-block": `${H}my-block/my-block.js`,
  "my-math": `${H}my-math/my-math.js`,
  "my-music": `${H}my-music/my-music.js`,
  "my-run": "other/lib/run.js",
  unused: `${H}unused/unused.js`,
  "un-used": `${H}unused/unused.js`,
};

function write(dir, files) {
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
}
function setup(t, page = "<my-block></my-block>", extra = {}) {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "local-assets-")),
  );
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, "front");
  const modules = "build/es6/node_modules/";
  write(source, {
    "wc-registry.json": JSON.stringify(TAGS),
    "build/THIRD_PARTY_LICENSES.md": "licenses",
    ...Object.fromEntries(
      Object.entries(FRONT_END).map(([k, v]) => [modules + k, v]),
    ),
  });
  const out = path.join(root, "out");
  write(out, {
    "site.json": JSON.stringify({
      metadata: {
        site: { settings: { lang: "es-MX" } },
        theme: { element: "my-theme", path: `${H}my-theme/my-theme.js` },
      },
      items: [{ metadata: { icon: "icons:face" } }],
    }),
    "pages/a/index.html": page,
    ...extra,
  });
  return { root, source, out, modules: path.join(out, modules) };
}
const has = (s, name) => fs.existsSync(path.join(s.modules, name));

test("the files the site uses are there and the rest is not", (t) => {
  const s = setup(t);
  const result = shipLocalAssets(s.out, s.source);
  for (const name of [
    `${H}wc-autoload/wc-autoload.js`,
    `${CORE}lost.js`,
    `${H}haxcms-elements/lib/base.css`,
    "lit-html/lit-html.js",
    `${H}my-theme/my-theme.js`,
    `${H}my-block/lib/bg.png`,
    `${H}my-block/lib/pet/cat.svg`,
    `${H}simple-icon/lib/svgs/icons/home.svg`,
    `${H}simple-icon/lib/svgs/icons/settings.svg`,
    `${H}simple-icon/lib/svgs/icons/face.svg`,
    `${H}d-d-d/lib/fonts/roboto/roboto.woff2`,
  ]) {
    assert.ok(has(s, name), `${name} is shipped`);
  }
  for (const name of [
    `${H}unused/unused.js`,
    `${H}my-math/my-math.js`,
    "mathjax/tex-svg.js",
    `${H}simple-icon/lib/svgs/icons/alarm.svg`,
    `${H}d-d-d/lib/fonts/work-sans/work-sans.css`,
    `${H}my-block/lib/my-block.haxProperties.json`,
  ]) {
    assert.ok(!has(s, name), `${name} is left out`);
  }
  assert.equal(
    fs.readFileSync(path.join(s.out, "build/THIRD_PARTY_LICENSES.md"), "utf8"),
    "licenses",
  );
  assert.ok(result.files > 10 && result.bytes > 0);
});

test("the editor and the administration screens stay out", (t) => {
  const s = setup(t);
  shipLocalAssets(s.out, s.source);
  assert.ok(has(s, `${CORE}admin/site-admin-sections.js`));
  for (const name of [
    `${CORE}haxcms-editor-builder.js`,
    `${CORE}screen.js`,
    `${H}hax-body/hax-body.js`,
  ]) {
    assert.ok(!has(s, name), name);
  }
});

test("translations come for the site's language only", (t) => {
  const s = setup(t);
  shipLocalAssets(s.out, s.source);
  assert.ok(has(s, `${H}my-block/locales/my-block.es.json`));
  assert.ok(!has(s, `${H}my-block/locales/my-block.fr.json`));
});

test("a program that picks its own files brings its folder", (t) => {
  const s = setup(t, "<my-math>x</my-math>");
  shipLocalAssets(s.out, s.source);
  assert.ok(has(s, "mathjax/sre/en.json"));
});

test("sound folders, plain icons and a design system by its short name", (t) => {
  const s = setup(t, "<my-music></my-music><my-run></my-run>", {
    "_config/theme.json": '{"designSystem": "ocean"}',
  });
  shipLocalAssets(s.out, s.source);
  for (const name of [
    `${H}my-music/lib/sounds/a.mp3`,
    `${H}simple-icon/lib/svgs/icons/alarm.svg`,
    `${H}ocean-theme/lib/Ocean.js`,
    // in a folder taken whole, and also a script of its own
    "tslib/tslib.js",
  ]) {
    assert.ok(has(s, name), name);
  }
});

test("the registry lists only tags whose code is there", (t) => {
  const s = setup(t);
  shipLocalAssets(s.out, s.source);
  const registry = JSON.parse(
    fs.readFileSync(path.join(s.out, "wc-registry.json"), "utf8"),
  );
  assert.deepEqual(Object.keys(registry), ["my-block"]);
});

test("a second run adds what drawn pages brought in", (t) => {
  const s = setup(t);
  shipLocalAssets(s.out, s.source);
  write(s.out, { "a.html": "<my-math>x</my-math>" });
  shipLocalAssets(s.out, s.source);
  assert.ok(has(s, `${H}my-math/my-math.js`));
  assert.ok(has(s, `${H}my-block/my-block.js`));
});

test("a custom theme's package imports are followed", (t) => {
  const s = setup(t, "<p>x</p>", {
    "custom/build/custom.es6.js": `import "${H}unused/unused.js";`,
  });
  shipLocalAssets(s.out, s.source);
  assert.ok(has(s, `${H}unused/unused.js`));
});

test("the plugins the copy carries bring their icons and imports", (t) => {
  const s = setup(t, "<p>x</p>", {
    "files/haxcms-managed/plugins/tips/tip-jar.js": `import "${H}unused/unused.js"; header({ icon: "icons:alarm" });`,
    // an upload is a download, not code the site runs
    "files/mine.js": 'header({ icon: "icons:settings" });',
  });
  shipLocalAssets(s.out, s.source);
  assert.ok(has(s, `${H}simple-icon/lib/svgs/icons/alarm.svg`));
  assert.ok(has(s, `${H}unused/unused.js`));
  assert.ok(!has(s, `${H}simple-icon/lib/svgs/icons/settings.svg`));
});

test("a site can not name a file outside the front end", (t) => {
  const s = setup(t, "<p>x</p>", {
    "custom/build/custom.es6.js":
      'import "a/../../../../../../secret.js"; import("x/../../../../wc-registry.json");',
  });
  write(s.root, { "secret.js": "no" });
  shipLocalAssets(s.out, s.source);
  const all = fs.readdirSync(s.root, { recursive: true }).map(String);
  assert.equal(all.filter((f) => f.endsWith("secret.js")).length, 1);
});

test("a build/ that is a link is not written through", (t) => {
  const s = setup(t);
  const shared = path.join(s.root, "shared");
  fs.mkdirSync(shared);
  fs.symlinkSync(shared, path.join(s.out, "build"));
  assert.throws(() => shipLocalAssets(s.out, s.source), /is a link/);
  assert.deepEqual(fs.readdirSync(shared), []);
});

test("a script that does not parse is no reason to stop", () => {
  assert.deepEqual(namesInScript("this is not { javascript").imports, []);
});
