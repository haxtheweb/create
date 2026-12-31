// hax port (haxtheweb/issues#3600): the plugin scanned here is written by the test, so no other plugin's code is kept.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  argumentsAt,
  callsIn,
  constantsIn,
  tokensOf,
  wordsOf,
} from "../../dist/lib/port/php.js";
import { headerOf, sameHook, scanPlugin } from "../../dist/lib/port/scan.js";
import {
  checkPlatform,
  gapsOf,
  PLATFORMS,
  portPlugin,
  titleOf,
  triageOf,
} from "../../dist/lib/port/answer.js";
import { namesIn, PortError, runPort } from "../../dist/lib/programs/port.js";

const root = path.join(import.meta.dirname, "../..");
const json = (file) =>
  JSON.parse(fs.readFileSync(path.join(root, file), "utf8"));

const MAIN = `<?php
/**
 * Plugin Name: Tide Tables
 * Version: 1.2.0
 * License: GPL-2.0-or-later
 * Text Domain: tide-tables
 * Requires Plugins: woocommerce, forms-thing
 */
namespace Tides;
// register_post_type( 'in_a_comment', [] );
/* add_shortcode( 'also_a_comment', 'x' ); */
const SLUG = 'tide';
class Admin {
  const TYPE = 'tide_station';
  public static $tax = 'tide_region';
  function boot() {
    \\register_post_type( self::TYPE, array( 'label' => __( 'Stations, all', 'x' ) ) );
    register_taxonomy( Admin::$tax, self::TYPE );
    add_shortcode( 'tides', [ $this, 'show' ] );
    register_rest_route( 'tides/v1', '/stations/' . $id, [] );
    register_setting( 'tides', SLUG . '_unit' );
    wp_schedule_event( time(), 'daily', 'tide_refresh' );
    $this->register_widget( 'a method, not the function' );
    echo "add_shortcode( 'in_text', 'x' )";
    $wpdb->query( "CREATE TABLE IF NOT EXISTS {$wpdb->prefix}tide_log (id int)" );
    wp_remote_get( 'https://example.org' );
    register_block_type( __DIR__ . '/build/chart' );
  }
}
function add_action_wrapper() {}
add_action( 'init', 'a' );
add_action( 'save_post_' . $type, 'b' );
add_filter( "manage_{$type}_posts_columns", 'c' );
add_action( 'tide_refresh', 'd' );
add_action( 'woocommerce_thankyou', 'e' );
add_filter( 'the_content', 'f' );
add_filter( 'nobody_knows_this', 'g' );
add_action( $worked_out, 'h' );
do_action( 'tides_ready' ); add_action( 'tides_ready', 'i' );
apply_filters( 'the_content', $x );
?>
<p>add_shortcode( 'in_html', 'x' )</p>
<?php add_action( 'wp_footer', <<<'END'
add_shortcode( 'in_a_heredoc' );
END
);
`;

function plugin(files) {
  const dir = path.join(
    fs.mkdtempSync(path.join(os.tmpdir(), "hax-port-")),
    "tide-tables",
  );
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  return dir;
}
const tides = () =>
  plugin({
    "tide-tables.php": MAIN,
    "build/chart/block.json": '{ "name": "tides/chart" }',
    "vendor/other/other.php": "<?php add_shortcode( 'vendored', 'x' );",
  });

test("the words of a call are read, and comments, text and HTML are not", () => {
  const tokens = tokensOf(`<?php foo( 'it\\'s', "a $b {$c->d} e", [1,2] );`);
  const [call] = [...callsIn(tokens)];
  assert.equal(call.name, "foo");
  assert.equal(call.args.length, 3);
  assert.equal(wordsOf(call.args[0]), "it's");
  assert.equal(wordsOf(call.args[1]), "a * * e");
  assert.equal(wordsOf(call.args[2]), null);
  assert.deepEqual([...callsIn(tokensOf("foo('x')"))], []);
  assert.deepEqual([...callsIn(tokensOf("<?php # foo('x')\n// foo()"))], []);
  assert.deepEqual(argumentsAt(tokensOf("<?php ()"), 0), []);
});

test("constants are read, also typed ones and static ones", () => {
  const found = constantsIn(
    tokensOf(
      `<?php define('A','1'); class C { const B = '2'; const string D = '3'; static $e = '4'; }`,
    ),
  );
  assert.deepEqual(
    found.map((c) => [c.of, c.name, c.value]),
    [
      ["", "A", "1"],
      ["C", "B", "2"],
      ["C", "D", "3"],
      ["C", "$e", "4"],
    ],
  );
});

test("broken PHP is read to its end and does not throw", () => {
  for (const text of [
    "<?php '",
    '<?php "abc',
    "<?php /* never closed",
    "<?php add_action(",
    "<?php add_action( 'x', [ ( {",
    "<?php <<<X\nno end",
    "<?php ))))",
    "<?",
    "<?php <<<",
    "<?php $",
  ])
    assert.doesNotThrow(() => {
      const tokens = tokensOf(text);
      [...callsIn(tokens)];
      constantsIn(tokens);
    }, text);
});

test("reading a large file takes time in step with its size", () => {
  const started = Date.now();
  tokensOf(`<?php ${"<<<A ".repeat(40000)}`);
  tokensOf(`<?php ${"// ?".repeat(40000)}`);
  assert.ok(Date.now() - started < 5000);
});

test("sameHook takes a star for any words", () => {
  assert.ok(sameHook("save_post_*", "save_post_page"));
  assert.ok(sameHook("manage_*_columns", "manage_*_columns"));
  assert.ok(sameHook("a_*_b_*_c", "a_1_b_2_c"));
  assert.ok(!sameHook("a_*_a", "a_a"));
  assert.ok(!sameHook("save_post", "save_posts"));
});

test("a plugin's header is found, and a file without one has none", () => {
  assert.equal(headerOf(MAIN).name, "Tide Tables");
  assert.equal(headerOf("<?php // Plugin Name of nothing"), null);
});

test("scan reads what a plugin declares and hooks into", () => {
  const r = scanPlugin(tides(), {
    isPlatforms: (hook) => hook === "the_content",
  });
  assert.equal(r.name, "Tide Tables");
  assert.equal(r.version, "1.2.0");
  assert.deepEqual(r.requires, ["woocommerce", "forms-thing"]);
  const names = Object.fromEntries(
    Object.entries(r.declares).map(([k, v]) => [k, v.names]),
  );
  assert.deepEqual(names, {
    block: ["tides/chart"],
    postType: ["tide_station"],
    restRoute: ["tides/v1/stations/*"],
    schedule: ["tide_refresh"],
    setting: ["tide_unit"],
    shortcode: ["tides"],
    table: ["tide_log"],
    taxonomy: ["tide_region"],
  });
  assert.deepEqual(r.needs, ["network:egress"]);
  assert.equal(r.database, 1);
  // its own hook is counted apart; one it also fires but WordPress owns is not its own
  assert.equal(r.hooks.own, 1);
  assert.equal(r.hooks.unknown, 1);
  assert.ok(r.hooks.outside.some((h) => h.name === "the_content"));
  assert.ok(r.hooks.outside.some((h) => h.name === "manage_*_posts_columns"));
});

test("a link in a plugin's folder is not followed", () => {
  const dir = tides();
  const outside = plugin({
    "secret.php": "<?php add_shortcode('outside','x');",
  });
  fs.symlinkSync(outside, path.join(dir, "linked"));
  fs.symlinkSync(path.join(outside, "secret.php"), path.join(dir, "one.php"));
  assert.deepEqual(scanPlugin(dir).declares.shortcode.names, ["tides"]);
});

test("each hook gets one answer, and what has none is left", () => {
  const r = portPlugin(tides());
  assert.equal(r.triage, null);
  const { uses, map, drop, review, others, unknown } = r.hooks;
  assert.equal(uses, map + drop + review + others + unknown);
  // save_post_*, the_content, wp_footer
  assert.equal(map, 3);
  // init, manage_*
  assert.equal(drop, 2);
  assert.deepEqual(r.otherPlugins, [{ id: "woocommerce", uses: 1 }]);
  assert.deepEqual(
    r.left.map((l) => l.hook),
    ["nobody_knows_this"],
  );
  const type = r.declares.find((d) => d.kind === "postType");
  assert.deepEqual(type.to, ["part:entities", "part:stores"]);
});

test("every name the data uses exists in HAX", () => {
  const known = {
    hooks: new Set(
      json("src/lib/plugin-spec/hook-contracts.json").map((h) => h.name),
    ),
    plugins: new Set(json("src/lib/plugin-spec/shipped-plugins.json").plugins),
    elements: new Set(Object.keys(json("src/lib/wc-registry.json"))),
  };
  for (const [name, platform] of Object.entries(PLATFORMS))
    assert.deepEqual(checkPlatform(platform, known), [], name);
  for (const [id, core] of Object.entries(json("src/lib/port/hax.json").core)) {
    assert.ok(core.title, id);
    if (core.element) assert.ok(known.elements.has(core.element), id);
  }
});

test("the check finds what is wrong", () => {
  const none = { hooks: new Set(), plugins: new Set(), elements: new Set() };
  const wrong = checkPlatform(
    {
      map: {
        declares: { x: { do: "map", to: [] } },
        hooks: [{ do: "map", to: ["hook:nope", "odd:x"], hooks: ["a", "a"] }],
      },
      triage: {
        aliases: { z: "nobody" },
        plugins: [
          { id: "p", verdict: "gap", uses: [], missing: [] },
          { id: "p", verdict: "core", uses: ["plugin:gone"], missing: [] },
        ],
      },
    },
    none,
  );
  for (const part of [
    "x: maps to nothing",
    "HAX has no hook:nope",
    '"odd:x" is no kind',
    "a: is answered twice",
    "p: does not say what is missing",
    "p: is listed twice",
    "HAX has no plugin:gone",
    "z: stands for nobody",
  ])
    assert.ok(
      wrong.some((w) => w.includes(part)),
      `${part} in ${wrong.join("\n")}`,
    );
});

test("every kind a scanner finds has an answer and words", () => {
  const text = (file) => fs.readFileSync(path.join(root, file), "utf8");
  const command = text("src/lib/programs/port.js");
  const drupal = text("src/lib/port/scan-drupal.js");
  const joomla = text("src/lib/port/scan-joomla.js");
  const groups = joomla.slice(joomla.indexOf("const GROUPS"));
  const grav = text("src/lib/port/scan-grav.js");
  const kinds = {
    wordpress: [...text("src/lib/port/scan.js").matchAll(/: \["(\w+)", /g)]
      .map((m) => m[1])
      .concat("table"),
    drupal: [
      ...drupal.matchAll(/^\s+(?:"?[\w/]+"?): "([a-z]\w+)",$/gm),
      ...drupal.matchAll(/^\s+\["[\w.]+\.", "(\w+)"\],$/gm),
      ...drupal.matchAll(/\badd\("(\w+)"/g),
    ]
      .map((m) => m[1])
      .concat("contentEntity", "configEntity", "pluginType", "adminScreen"),
    joomla: [
      ...groups
        .slice(0, groups.indexOf("};"))
        .matchAll(/^\s+"?[\w-]+"?: "([a-z]\w+)",$/gm),
      ...joomla.matchAll(/\badd\(\s*"(\w+)"/g),
      ...joomla.matchAll(/kind: "(\w+)"/g),
    ]
      .map((m) => m[1])
      .concat("block", "dashboardWidget", "pluginType"),
    grav: [...grav.matchAll(/\badd\(\s*"(\w+)"/g)].map((m) => m[1]),
  };
  for (const [name, { map }] of Object.entries(PLATFORMS)) {
    assert.ok(new Set(kinds[name]).size > 10, name);
    for (const kind of kinds[name]) {
      assert.ok(map.declares[kind], `${name}: ${kind}`);
      assert.ok(command.includes(`${kind}: "portKind`), kind);
    }
  }
});

test("a plugin is looked up by its folder, a short name or its title", () => {
  for (const name of ["contact-form-7", "cf7", "Contact Form 7", " CF7 "])
    assert.equal(triageOf(name).id, "contact-form-7");
  assert.equal(triageOf("constructor"), null);
  assert.equal(triageOf("nobody-made-this"), null);
});

test("gaps count the plugins after each, the most wanted first", () => {
  const gaps = gapsOf();
  assert.ok(gaps.length > 5);
  for (let i = 1; i < gaps.length; i++)
    assert.ok(gaps[i - 1].plugins.length >= gaps[i].plugins.length);
  assert.deepEqual(
    gapsOf(PLATFORMS.wordpress, [triageOf("polylang")]).map((g) => g.id),
    ["multilingual"],
  );
  assert.equal(titleOf("plugin:forms"), "forms");
});

test("a list is one name a line, or what wp plugin list prints", () => {
  assert.deepEqual(namesIn("a\n\n# not this\n b \n"), ["a", "b"]);
  assert.deepEqual(namesIn('[{"name":"a","status":"active"},"b",{}]'), [
    "a",
    "b",
  ]);
});

const run = (action, target, options = {}) =>
  runPort({ arguments: { action, target }, options }, os.tmpdir());

test("the command scans one plugin or a folder of them, and looks names up", async () => {
  const dir = tides();
  const one = await run("scan", dir);
  assert.equal(one.data.plugins.length, 1);
  assert.match(one.lines.join("\n"), /Tide Tables 1\.2\.0/);
  assert.match(one.lines.join("\n"), /nobody_knows_this/);
  const many = await run("scan", path.dirname(dir));
  assert.equal(many.data.plugins[0].slug, "tide-tables");
  const known = await run("lookup", "redirection");
  assert.equal(known.data.plugins[0].triage.verdict, "core");
  const list = path.join(path.dirname(dir), "list.txt");
  fs.writeFileSync(list, "redirection\npolylang\nmy-own\n");
  const rows = await run("lookup", list);
  assert.deepEqual(
    rows.data.plugins.map((p) => p.triage && p.triage.verdict),
    ["core", "gap", null],
  );
  assert.ok((await run("gaps")).data.gaps.length);
});

test("a wrong action, platform, folder or list is said plainly", async () => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), "hax-port-none-"));
  fs.writeFileSync(path.join(empty, "bad.json"), "[{");
  for (const args of [
    ["dance", "x"],
    ["scan"],
    ["lookup"],
    ["scan", path.join(empty, "nowhere")],
    ["scan", empty],
    ["lookup", path.join(empty, "bad.json")],
    ["scan", empty, { platform: "constructor" }],
  ])
    await assert.rejects(run(...args), PortError, args.join(" "));
});

test("a scanned plugin's name cannot move the cursor", async () => {
  const dir = plugin({
    "x.php": "<?php\n/* Plugin Name: Nice\u001b[2J\u202eName */",
  });
  const { lines } = await run("scan", dir);
  assert.doesNotMatch(lines.join("\n"), /[\u001b\u202e]/);
});
