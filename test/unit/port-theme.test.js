// hax port scan and hax port theme on themes (haxtheweb/issues#3600). The themes here are written by the test.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";
import { hasOwnCode, installTheme } from "../../dist/lib/blueprint/install.js";
import {
  checkDesign,
  settingsFor,
  themeFor,
} from "../../dist/lib/blueprint/theme.js";
import { scanTheme, themeIn } from "../../dist/lib/port/scan-theme.js";
import {
  namesUnknown,
  portTheme,
  withTheme,
} from "../../dist/lib/port/theme.js";
import { PortError, runPort } from "../../dist/lib/programs/port.js";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hax-port-theme-"));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
/** A folder with these files in it. */
function folder(name, files) {
  const dir = path.join(tmp, name);
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  }
  return dir;
}
const went = (list) =>
  Object.fromEntries(
    list.map((x) => [x.id || x.key, x.do === "map" ? x.to : x.do]),
  );
const run = (action, target, options = {}) =>
  runPort({ arguments: { action, target }, options }, tmp);

const lake = folder("themes/lake", {
  "style.css": `/*
Theme Name: Lake
Version: 2.1
*/
body { background: #fdf6e3; color: #222222; font-family: Lora, serif; }
a { color: #0a58a8; }
.site-footer { background: #12344d; color: #ffffff; }`,
  "functions.php": `<?php
register_nav_menus( array( 'menu-1' => esc_html__( 'Primary', 'lake' ), 'menu-2' => __( 'Footer Menu', 'lake' ) ) );
register_sidebar( [ 'name' => __( 'Sidebar', 'lake' ), 'id' => 'sidebar-1' ] );
register_sidebar( array( 'name' => 'Sidebar Two', 'id' => 'sidebar-2' ) );
register_sidebar( array( 'name' => $name, 'id' => lake_id() ) );
add_action( 'customize_register', function ( $wp_customize ) {
  $wp_customize->add_setting( 'lake_sticky', array( 'default' => true ) );
  $wp_customize->add_control( 'lake_sticky', array( 'label' => __( 'Sticky header' ), 'type' => 'checkbox' ) );
  $wp_customize->add_setting( 'lake_copyright', array( 'default' => 'The Lake Town' ) );
  $wp_customize->add_control( 'lake_copyright', array( 'label' => 'Copyright', 'type' => 'text' ) );
  $wp_customize->add_setting( 'lake_accent', array( 'default' => '#ff0000' ) );
  $wp_customize->add_control( new WP_Customize_Color_Control( $wp_customize, 'lake_accent', array( 'label' => 'Accent' ) ) );
  $wp_customize->add_setting( 'logo_width', array( 'default' => 900 ) );
  $wp_customize->add_control( 'logo_width', array( 'label' => 'Width', 'type' => 'range' ) );
  $wp_customize->add_setting( 'lake_zorb', array( 'default' => 1 ) );
  $wp_customize->add_control( 'lake_zorb', array( 'label' => 'Zorb', 'type' => 'text' ) );
} );`,
  "sidebar.php": "<?php dynamic_sidebar( 'sidebar-1' );",
  "footer.php": "<?php dynamic_sidebar( 'sidebar-2' );",
  "landing.php": "<?php /* Template Name: Landing Page */",
});

test("every name the rules use is one there is", () => {
  assert.deepEqual(namesUnknown(), []);
});

test("a classic WordPress theme: places, menus, settings, page templates and looks", () => {
  const r = portTheme(lake);
  assert.equal(r.platform, "wordpress");
  assert.equal(r.version, "2.1");
  // called a sidebar, drawn in the footer
  assert.deepEqual(went(r.regions), {
    "sidebar-1": "region:sidebarFirst",
    "sidebar-2": "region:footerPrimary",
  });
  assert.equal(r.unknown.regions, 1);
  assert.deepEqual(went(r.menus), {
    "menu-1": "part:menu",
    "menu-2": "region:footerPrimary",
  });
  assert.deepEqual(went(r.settings), {
    lake_sticky: "setting:stickyHeader",
    lake_copyright: "setting:footerText",
    lake_accent: "design:colors",
    logo_width: "drop",
    lake_zorb: "review",
  });
  assert.deepEqual(went(r.layouts), { "landing.php": "core:templates" });
  assert.deepEqual(r.design.regions, ["sidebarFirst", "footerPrimary"]);
  assert.deepEqual(r.design.settings, {
    stickyHeader: true,
    footerText: "The Lake Town",
  });
  assert.equal(r.design.colors.background, "#fdf6e3");
  assert.equal(r.design.colors.footer, "#12344d");
  assert.equal(r.design.fonts.body, "Lora");
});

test("a block theme on its parent: the child's words win, the rest is the parent's", () => {
  folder("themes/shore", {
    "style.css": "/*\nTheme Name: Shore\n*/",
    "theme.json": JSON.stringify({
      version: 3,
      settings: {
        layout: { contentSize: "640px", wideSize: "3000px" },
        color: {
          palette: [
            { slug: "base", color: "#fff" },
            { slug: "contrast", color: "#111111" },
          ],
        },
        typography: {
          fontFamilies: [
            { slug: "body", fontFamily: '"Inter", sans-serif' },
            { slug: "display", fontFamily: "Cardo, serif" },
          ],
        },
      },
      styles: {
        color: {
          background: "var(--wp--preset--color--base)",
          text: "var:preset|color|contrast",
        },
        typography: { fontFamily: "var(--wp--preset--font-family--body)" },
        elements: {
          heading: {
            typography: {
              fontFamily: "var:preset|font-family|display",
              textTransform: "uppercase",
            },
          },
        },
      },
      templateParts: [
        { name: "header", title: "Header", area: "header" },
        { name: "footer", title: "Footer", area: "footer" },
        { name: "testimonials", title: "Testimonials", area: "uncategorized" },
      ],
    }),
    "templates/index.html": `<!-- wp:columns -->
<div><!-- wp:column {"width":"20%"} --><div><!-- wp:template-part {"slug":"header"} /--></div><!-- /wp:column --></div>`,
  });
  const dir = folder("themes/shore-child", {
    "style.css": "/*\nTheme Name: Shore child\nTemplate: shore\n*/",
    "theme.json": JSON.stringify({
      version: 3,
      styles: { color: { text: "#222222" } },
    }),
  });
  const r = portTheme(dir);
  assert.equal(r.kind, "block");
  assert.deepEqual(went(r.regions), {
    header: "part:header",
    footer: "region:footerPrimary",
    testimonials: "core:templates",
  });
  assert.equal(r.design.menu, "side");
  assert.equal(r.design.colors.background, "#ffffff");
  assert.equal(r.design.colors.text, "#222222");
  assert.equal(r.design.fonts.body, "Inter");
  assert.equal(r.design.fonts.heading, "Cardo");
  assert.equal(r.design.fonts.headingSerif, true);
  assert.equal(r.design.uppercaseHeadings, true);
  // wider than a HAX theme goes
  assert.equal(r.design.settings.contentWidth, 1920);
  assert.equal(r.missing, undefined);
  fs.renameSync(path.join(tmp, "themes/shore"), path.join(tmp, "away"));
  assert.equal(scanTheme(dir).missing, "shore");
  fs.renameSync(path.join(tmp, "away"), path.join(tmp, "themes/shore"));
});

test("a Drupal theme: regions from its page template, settings from its form", () => {
  const dir = folder("drupal/marsh", {
    "marsh.info.yml": `name: Marsh
type: theme
base theme: false
regions:
  top_bar: Top bar
  zone_a: Zone A
  zone_b: Zone B
  zone_c: Zone C
  content: Content
  sidebar_second: Secondary
  page_bottom: Page bottom`,
    "templates/page.html.twig": `{# - page.zone_b: named first, in a comment #}
<header>{{ page.top_bar }}</header>
<main>{{ page.zone_a }}{{ page.content }}{% if page.zone_b %}{{ page.zone_b }}{% endif %}</main>
<footer>{{ page.zone_c }}</footer>`,
    "config/install/marsh.settings.yml": "fixed_header: 1\nsite_width: 900",
    "theme-settings.php": `<?php
$form['marsh']['fixed_header'] = ['#type' => 'checkbox', '#title' => t('Fixed header')];
$form['marsh'] = ['#type' => 'details', '#title' => t('Marsh')];
$form['marsh']['site_width'] = ['#type' => 'number', '#title' => $this->t('Site width')];`,
  });
  const r = portTheme(dir);
  assert.deepEqual(went(r.regions), {
    top_bar: "region:header",
    zone_a: "region:contentTop",
    zone_b: "region:contentBottom",
    zone_c: "region:footerPrimary",
    content: "part:content",
    sidebar_second: "region:sidebarSecond",
    page_bottom: "drop",
  });
  assert.deepEqual(r.design.settings, {
    stickyHeader: true,
    contentWidth: 900,
  });
  // a child that names no regions has its parent's page
  const child = folder("drupal/reed", {
    "reed.info.yml": "name: Reed\ntype: theme\nbase theme: marsh",
    "config/install/reed.settings.yml": "fixed_header: 0",
  });
  const c = portTheme(child);
  assert.equal(c.regions.length, 7);
  assert.equal(c.design.settings.stickyHeader, false);
  // one with neither has Drupal's own
  const bare = folder("drupal/bare", {
    "bare.info.yml": "name: Bare\ntype: theme",
  });
  assert.equal(portTheme(bare).regions.length, 10);
  assert.equal(
    themeIn(
      folder("drupal/module", {
        "module.info.yml": "name: M\ntype: module",
      }),
    ),
    null,
  );
});

test("a Drupal 7 theme", () => {
  const r = portTheme(
    folder("drupal/old", {
      "old.info": `name = Old
engine = phptemplate
; regions[gone] = Gone
regions[content] = Content
regions[zone] = "A zone"
settings[width] = 960px`,
      "templates/page.tpl.php": `<?php print render($page['content']); ?><div id="footer"><footer><?php print render($page['zone']); ?></footer></div>`,
    }),
  );
  assert.deepEqual(went(r.regions), {
    content: "part:content",
    zone: "region:footerPrimary",
  });
  assert.equal(r.design.settings.contentWidth, 960);
});

test("a Joomla template", () => {
  const r = portTheme(
    folder("joomla/templates/bay", {
      "templateDetails.xml": `<?xml version="1.0"?><extension type="template" client="site"><name>bay</name><version>1.0</version>
<positions><position>top1</position><position>position7</position><position>zone</position><position>debug</position></positions>
<config><fields name="params"><fieldset name="advanced">
<field name="note" type="note" label="A note"/><field name="stickyHeader" type="radio" default="0" label="TPL_BAY_STICKY"/>
<field name="fluidContainer" type="radio" default="0" label="TPL_BAY_LAYOUT"/></fieldset></fields></config></extension>`,
      "index.php": `<jdoc:include type="component" /><jdoc:include type="modules" name="zone" style="none" />`,
      "language/en-GB/tpl_bay.ini":
        'TPL_BAY_STICKY="Sticky Header"\nTPL_BAY_LAYOUT="Layout"',
    }),
  );
  assert.equal(r.platform, "joomla");
  assert.deepEqual(went(r.regions), {
    top1: "region:header",
    position7: "review",
    zone: "region:contentBottom",
    debug: "drop",
  });
  assert.equal(r.settings[0].label, "Sticky Header");
  assert.deepEqual(went(r.settings), {
    stickyHeader: "setting:stickyHeader",
    fluidContainer: "setting:contentWidth",
  });
});

test("a Grav theme", () => {
  const r = portTheme(
    folder("grav/fen", {
      "blueprints.yaml": `name: Fen
slug: fen
type: theme
version: 1.2.0
form:
  fields:
    look:
      type: section
      fields:
        header-fixed: { type: toggle, label: THEME.FIXED }
        google_analytics_code: { type: text, label: Analytics code }`,
      "fen.yaml": "header-fixed: true",
      "languages.yaml": "en:\n  THEME:\n    FIXED: Fixed header",
      "templates/partials/base.html.twig": `{% block head %}{% endblock %}<header>{% block header %}{% endblock %}</header>{% block hero %}{% endblock %}{% block content %}{% endblock %}<footer>{% block footer %}{% endblock %}</footer>`,
      "templates/partials/navigation.html.twig": "",
      "templates/blog.html.twig": "",
      "templates/modular/features.html.twig": "",
    }),
  );
  assert.deepEqual(went(r.regions), {
    header: "part:header",
    hero: "region:contentTop",
    footer: "region:footerPrimary",
  });
  assert.equal(r.settings[0].label, "Fixed header");
  assert.equal(r.design.settings.stickyHeader, true);
  assert.deepEqual(went(r.layouts), {
    blog: "core:outline",
    "modular/features": "core:templates",
  });
});

test("nothing of a theme gets into the made one but what is checked", () => {
  for (const bad of [
    { regions: ["basement"] },
    { regions: "header" },
    { settings: { contentWidth: "900" } },
    { settings: { contentWidth: 90000 } },
    { settings: { stickyHeader: "yes" } },
    { settings: { constructor: 1 } },
  ])
    assert.throws(() => checkDesign(bad), JSON.stringify(bad));
  const code = themeFor(
    { settings: { footerText: '</script>`${alert(1)}"' } },
    "custom-a-theme",
  );
  assert.ok(!code.includes("${alert"));
  assert.ok(!code.includes("</script>"));
});

test("a made theme has the regions and settings of its design and no others", () => {
  const plain = themeFor({}, "custom-a-theme");
  assert.ok(!/SETTINGS|hasThemeSettings|sidebarFirst/.test(plain));
  const regions = [
    "header",
    "sidebarFirst",
    "sidebarSecond",
    "contentTop",
    "contentBottom",
    "footerPrimary",
    "footerSecondary",
  ];
  const settings = { stickyHeader: true, contentWidth: 900, footerText: "x" };
  for (const menu of ["top", "side"]) {
    const code = themeFor({ menu, regions, settings }, "custom-a-theme");
    // the one not drawn here is drawn by the theme under it
    for (const r of regions.filter((x) => x !== "footerPrimary"))
      assert.equal(code.split(`<site-region name="${r}">`).length, 2, r);
    assert.match(code, /static get hasThemeSettings\(\)/);
  }
  assert.deepEqual(
    settingsFor({ menu: "side", settings }).form.configure.map(
      (f) => f.property,
    ),
    ["contentWidth", "footerText"],
  );
  assert.equal(settingsFor({}), null);
});

test("a theme's structure joins a design that has the site's own look", () => {
  const own = portTheme(lake);
  const site = checkDesign({
    colors: { background: "#ffffff" },
    fonts: { heading: "Oswald" },
    regions: ["header"],
  });
  const d = withTheme(site, own);
  assert.equal(d.colors.background, "#ffffff");
  assert.equal(d.colors.text, "#222222");
  assert.equal(d.fonts.heading, "Oswald");
  assert.equal(d.fonts.body, "Lora");
  assert.deepEqual(d.regions, ["header", "sidebarFirst", "footerPrimary"]);
  assert.equal(d.settings.footerText, "The Lake Town");
  // once more changes nothing
  assert.deepEqual(withTheme(d, own), d);
});

test("hax port scan reads a theme, or a folder of them", async () => {
  const one = await run("scan", lake);
  assert.ok(one.lines.some((l) => l.includes("-> sidebarFirst")));
  assert.ok(one.lines.some((l) => l.includes("Zorb")));
  const all = await run("scan", path.join(tmp, "themes"));
  assert.equal(all.data.themes.length, 3);
  assert.equal(all.lines.length, 3);
});

test("hax port theme writes a design file and puts the theme in a site", async () => {
  await assert.rejects(run("theme", path.join(tmp, "themes")), PortError);
  await assert.rejects(run("theme", folder("empty", { a: "" })), PortError);
  await assert.rejects(run("theme", lake, { into: "empty" }), PortError);
  const made = await run("theme", lake, { design: "brand.json" });
  assert.equal(made.data.file, path.join(tmp, "brand.json"));
  const site = folder("my-site", {
    "site.json": JSON.stringify({
      title: "Town",
      metadata: { theme: { element: "clean-two", thumbnail: "x" } },
    }),
    "custom/src/custom.js": "// start",
    "custom/build/custom.es6.js": "// custom comment script here",
  });
  await run("theme", lake, { into: "my-site" });
  const said = JSON.parse(fs.readFileSync(path.join(site, "site.json"), "utf8"))
    .metadata.theme;
  assert.deepEqual(said, {
    element: "custom-my-site-theme",
    path: "./custom/build/custom.es6.js",
    name: "Town",
    settings: "custom/settings.schema.json",
  });
  const defaults = path.join(site, "custom/settings.defaults.json");
  assert.equal(
    JSON.parse(fs.readFileSync(defaults, "utf8")).footerText,
    "The Lake Town",
  );
  // again over its own work, but not over somebody else's
  await run("theme", lake, { into: "my-site" });
  const main = fs.readFileSync(path.join(site, "custom/src/custom.js"), "utf8");
  assert.equal(main.split("import ").length, 2);
  fs.writeFileSync(
    path.join(site, "custom/build/custom.es6.js"),
    "class Mine {}",
  );
  assert.equal(hasOwnCode(site), true);
  await assert.rejects(
    run("theme", lake, { into: "my-site", design: "other.json" }),
    PortError,
  );
  assert.ok(!fs.existsSync(path.join(tmp, "other.json")));
  await run("theme", lake, { into: "my-site", anyway: true });
  assert.equal(hasOwnCode(site), false);
  // a design without settings has no form
  assert.equal(installTheme(site, {}, "custom-b-theme").settings, undefined);
});

test("links in a theme's folder are not followed", () => {
  const dir = folder("linked", {
    "style.css": "/*\nTheme Name: Linked\n*/",
  });
  fs.symlinkSync(
    path.join(lake, "functions.php"),
    path.join(dir, "functions.php"),
  );
  assert.deepEqual(scanTheme(dir).regions, []);
});
