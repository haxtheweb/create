// hax port for Drupal, and hax port scaffold (haxtheweb/issues#3600). The modules here are written by the test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import yaml from "js-yaml";
import { moduleIn, scanModule } from "../../dist/lib/port/scan-drupal.js";
import { scanPlugin, tablesIn } from "../../dist/lib/port/scan.js";
import { PLATFORMS, portPlugin } from "../../dist/lib/port/answer.js";
import {
  camel,
  idFor,
  kindsOf,
  scaffoldPort,
  settingsOf,
} from "../../dist/lib/port/scaffold.js";
import { PortError, runPort } from "../../dist/lib/programs/port.js";

function folder(name, files) {
  const dir = path.join(
    fs.mkdtempSync(path.join(os.tmpdir(), "hax-port-")),
    name,
  );
  for (const [rel, text] of Object.entries(files)) {
    const file = path.join(dir, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  return dir;
}

const TIDES = {
  "tides.info.yml":
    "name: Tides\ntype: module\nversion: 2.0.0\ndependencies:\n  - drupal:node\n  - geofield:geofield (>=1.0)\n",
  "tides.routing.yml":
    "tides.settings:\n  path: '/admin/config/tides'\n  defaults: { _form: 'X' }\ntides.data:\n  path: '/tides/{station}'\n",
  "tides.permissions.yml":
    "administer tides:\n  title: x\npermission_callbacks:\n  - x\n",
  "tides.services.yml":
    "services:\n  tides.sub:\n    class: X\n    arguments: [!tagged_iterator thing]\n    tags:\n      - { name: event_subscriber }\n      - { name: breadcrumb_builder }\n",
  "config/schema/tides.schema.yml":
    "tides.settings:\n  type: config_object\n  mapping:\n    unit: { type: string }\n    api_key: { type: string }\n    last_update: { type: integer }\n",
  "config/install/node.type.tide_station.yml": "name: 'Tide station'\n",
  "config/install/field.field.node.tide_station.field_depth.yml":
    "field_type: decimal\nlabel: 'Depth, in \"metres\"'\n",
  "config/install/field.field.node.tide_station.field_tide_station_open.yml":
    "field_type: boolean\nlabel: Open\n",
  "config/install/taxonomy.vocabulary.region.yml": "name: Region\n",
  "config/install/tides.settings.yml": "unit: m\n",
  "config/optional/views.view.stations.yml": "label: Stations\n",
  "src/Plugin/Block/TideBlock.php": "<?php class TideBlock {}",
  "src/Plugin/Field/FieldFormatter/DepthFormatter.php":
    "<?php class DepthFormatter {}",
  "src/Plugin/Block/TideBlockBase.php": "<?php class TideBlockBase {}",
  "src/Entity/Reading.php": `<?php
/**
 * @ContentEntityType(
 *   id = "tide_reading",
 * )
 */
class Reading {
  function f() {
    $fields['height'] = BaseFieldDefinition::create('decimal')->setLabel(t('Height'));
    $fields['taken'] = BaseFieldDefinition::create('timestamp');
  }
}`,
  "src/Hook/TidesHooks.php": `<?php
class TidesHooks {
  #[Hook('node_presave')]
  public function presave($node) { $this->database->select('x'); }
  #[Hook(hook: 'cron')]
  public function cron() { \\Drupal::moduleHandler()->invokeAll('tides_ready'); }
}`,
  "src/EventSubscriber/S.php": `<?php
class S { public static function getSubscribedEvents(): array {
  $events[KernelEvents::REQUEST][] = ['onRequest', 5];
  return $events + [KernelEvents::RESPONSE => 'x', 'other.thing' => 'y'];
} }`,
  "tides.module": `<?php
/** Implements hook_form_FORM_ID_alter() for a form. */
function tides_form_node_form_alter(&$form) {}
/** Implements hook_help(). */
function tides_help() {}
function tides_helper_of_its_own() {}
function tides_draw_view() {}
#[LegacyHook]
function tides_node_presave($node) {}
/** Implements hook_tides_ready(). */
function tides_tides_ready() {}
class NotAHook { function tides_cron() {} }
`,
  "tides.install": `<?php
/** Implements hook_schema(). */
function tides_schema() {
  $schema['tide_log'] = [
    'description' => 'x',
    'fields' => [
      'id' => ['type' => 'serial'],
      'said' => ['type' => 'varchar', 'length' => 20],
      'count' => array('type' => 'int'),
    ],
    'primary key' => ['id'],
  ];
  return $schema;
}`,
  "tests/src/T.php": "<?php function tides_cron() {}",
};
const known = (hook, { named } = {}) =>
  ["node_presave", "cron", "help", "form_node_form_alter", "schema"].includes(
    hook,
  ) ||
  (!named && hook.endsWith("_view"));

test("a module's YAML, plugins, entities and tables are read", () => {
  const dir = folder("tides", TIDES);
  assert.equal(moduleIn(dir).machine, "tides");
  const r = scanModule(dir, { isPlatforms: known });
  assert.equal(r.name, "Tides");
  assert.deepEqual(r.requires, ["node", "geofield"]);
  const names = Object.fromEntries(
    Object.entries(r.declares).map(([k, v]) => [k, v.names]),
  );
  assert.deepEqual(names, {
    adminScreen: ["tides.settings"],
    block: ["TideBlock"],
    contentEntity: ["tide_reading"],
    field: [
      "node.tide_station.field_depth",
      "node.tide_station.field_tide_station_open",
    ],
    formatter: ["DepthFormatter"],
    permission: ["administer tides"],
    postType: ["tide_station"],
    restRoute: ["tides.data"],
    setting: [
      "tides.settings.api_key",
      "tides.settings.last_update",
      "tides.settings.unit",
    ],
    table: ["tide_log"],
    taxonomy: ["region"],
    view: ["stations"],
  });
  assert.equal(r.database, 1);
  const of = (name) => r.content.find((c) => c.name === name);
  assert.equal(of("tide_station").public, true);
  assert.equal(of("tide_reading").public, false);
  assert.deepEqual(of("tide_reading").fields, [
    { name: "height", type: "number" },
    { name: "taken", type: "integer" },
  ]);
  assert.deepEqual(of("tide_log").fields, [
    { name: "id", type: "integer" },
    { name: "said", type: "string" },
    { name: "count", type: "integer" },
  ]);
});

test("hooks are read from functions, attributes, events and tags, each once", () => {
  const r = scanModule(folder("tides", TIDES), { isPlatforms: known });
  assert.deepEqual(
    Object.fromEntries(r.hooks.outside.map((h) => [h.name, h.uses])),
    {
      // the marked copy for older Drupal does not count again
      node_presave: 1,
      cron: 1,
      help: 1,
      schema: 1,
      form_node_form_alter: 1,
      "event:KernelEvents::REQUEST": 1,
      "event:KernelEvents::RESPONSE": 1,
      "event:::other.thing": 1,
      "tag:breadcrumb_builder": 1,
    },
  );
  assert.equal(r.hooks.own, 1);
});

test("a Drupal 7 module is read too", () => {
  const dir = folder("old", {
    "old.info": 'name = "Old thing"\ncore = 7.x\n; a remark = x\n',
    "old.module":
      "<?php\n/** Implements hook_menu(). */\nfunction old_menu() { variable_get('old_unit', 1); db_query('x'); drupal_mail('a'); }",
  });
  const r = portPlugin(dir, PLATFORMS.drupal);
  assert.equal(r.name, "Old thing");
  assert.equal(r.hooks.map, 1);
  assert.deepEqual(r.needs, ["mail:send"]);
  assert.equal(r.database, 1);
  assert.deepEqual(r.declares[0].names, ["old_unit"]);
});

test("broken YAML and PHP in a module do not stop a scan", () => {
  const dir = folder("bad", {
    "bad.info.yml": "name: Bad\ntype: module\n",
    "bad.routing.yml": "a: [\n",
    "bad.permissions.yml": "- just\n- a list\n",
    "bad.services.yml": "services: 5\n",
    "config/schema/bad.schema.yml": "x:\n  type: config_object\n  mapping: 7\n",
    "bad.install": "<?php $schema['x'] = [ 'fields' => [ 'a' => [",
    "src/Entity/E.php": "<?php /** @ContentEntityType(id = ",
    "src/S.php": "<?php function getSubscribedEvents( { [A::B",
  });
  assert.doesNotThrow(() => portPlugin(dir, PLATFORMS.drupal));
});

test("a WordPress table's columns and a type's visibility are read", () => {
  assert.deepEqual(
    tablesIn(
      "CREATE TABLE {$wpdb->prefix}log (\n id bigint(20) unsigned NOT NULL,\n `price` decimal(10,2),\n said varchar(20) DEFAULT 'a',\n is_on tinyint(1),\n PRIMARY KEY  (id),\n KEY said (said)\n) $charset;",
    ),
    [
      {
        name: "log",
        fields: [
          { name: "id", type: "integer" },
          { name: "price", type: "number" },
          { name: "said", type: "string" },
          { name: "is_on", type: "boolean" },
        ],
      },
    ],
  );
  const r = scanPlugin(
    folder("w", {
      "w.php":
        "<?php\n/* Plugin Name: W */\nregister_post_type('seen', ['public' => true]);\nregister_post_type('hidden', ['public' => false]);\nregister_post_meta('seen', 'depth', []);",
    }),
  );
  assert.deepEqual(
    r.content.map((c) => [c.name, c.public, c.fields.map((f) => f.name)]),
    [
      ["hidden", false, ["post_content", "post_date_gmt"]],
      ["seen", true, ["post_content", "post_date_gmt", "depth"]],
    ],
  );
});

// ---- scaffold ----

const reportOf = (dir) => portPlugin(dir, PLATFORMS.drupal);

test("names become identifiers, without what they repeat", () => {
  assert.equal(camel("tide_station"), "tideStation");
  assert.equal(camel("3d-thing"), "x3dThing");
  assert.equal(camel("--"), "");
  const kinds = kindsOf(reportOf(folder("tides", TIDES)), "tides");
  const station = kinds.find((k) => k.from === "tide_station");
  assert.equal(station.entity, "tidesTideStation");
  assert.deepEqual(
    station.fields.map((f) => f.name),
    ["title", "depth", "open"],
  );
  const log = kinds.find((k) => k.from === "tide_log");
  // the uuid takes the place of its number
  assert.deepEqual(
    log.fields.map((f) => f.name),
    ["title", "said", "count"],
  );
});

test("settings leave out a plugin's notes to itself and keep keys secret", () => {
  const { use, leave } = settingsOf(reportOf(folder("tides", TIDES)), "tides");
  assert.deepEqual(
    use.map((s) => [s.name, s.secret]),
    [
      ["apiKey", true],
      ["unit", false],
    ],
  );
  assert.deepEqual(leave, ["tides.settings.last_update"]);
});

test("the files are a plugin: YAML and JSON parse, and both languages compile", () => {
  const report = reportOf(folder("tides", TIDES));
  const { files } = scaffoldPort(report, PLATFORMS.drupal, { id: "tides" });
  for (const [name, text] of Object.entries(files)) {
    if (name.endsWith(".yaml")) assert.ok(yaml.load(text), name);
    if (name.endsWith(".json")) assert.ok(JSON.parse(text), name);
  }
  const manifest = yaml.load(files["plugin.yaml"]);
  assert.equal(manifest.id, "tides");
  assert.deepEqual(manifest.runtimes, ["nodejs", "php"]);
  assert.equal(manifest.schedules, undefined);
  const { entities } = yaml.load(files["config/entities.yaml"]);
  assert.equal(entities.tidesTideStation.store, "records");
  // not said to be public: kept out of the site's own folder
  assert.equal(entities.tidesTideReading.store, "private-records");
  assert.equal(entities.tidesTideReading.views.private, true);
  const dir = folder("made", files);
  const node = spawnSync(
    process.execPath,
    ["--input-type=module", "--check", "-"],
    { input: files["src/nodejs/index.js"] },
  );
  assert.equal(node.status, 0, String(node.stderr));
  const php = spawnSync("php", ["-l", path.join(dir, "src/php/Plugin.php")]);
  if (!php.error) assert.equal(php.status, 0, String(php.stdout));
  for (const op of ["List", "Get", "Save", "Delete"])
    for (const file of ["src/nodejs/index.js", "src/php/Plugin.php"])
      assert.ok(
        files[file].includes(`Implements operation tidesTideStation${op}.`),
        `${op} in ${file}`,
      );
  assert.match(files["PORTING.md"], /`tide_station` is `tidesTideStation`/);
});

test("nothing a module is called gets into the code as it stands", async () => {
  const evil = `x*/ process.exit(7); /* ' . exit(7) . ' " \${process.exit(7)} ?> \\`;
  const dir = folder("evil", {
    "evil.info.yml": `name: ${JSON.stringify(evil)}\ntype: module\n`,
    "config/install/node.type.thing.yml": `name: ${JSON.stringify(`${evil}\nnew line`)}\n`,
    "config/install/field.field.node.thing.field_a.yml": `field_type: string\nlabel: ${JSON.stringify(evil)}\n`,
    "config/schema/evil.schema.yml": `evil.settings:\n  type: config_object\n  mapping:\n    ${JSON.stringify(`unit ${evil}`)}: { type: string }\n`,
    "src/Plugin/QueueWorker/Q.php": "<?php class Q {}",
  });
  const report = reportOf(dir);
  const { files } = scaffoldPort(report, PLATFORMS.drupal, { id: "evil" });
  for (const [name, text] of Object.entries(files)) {
    if (name.endsWith(".yaml")) assert.ok(yaml.load(text), name);
    if (name.endsWith(".json")) assert.ok(JSON.parse(text), name);
  }
  const made = folder("made", {
    "index.mjs": files["src/nodejs/index.js"],
    "Plugin.php": `${files["src/php/Plugin.php"]}\necho 'loaded';`,
  });
  const node = spawnSync(process.execPath, [
    "-e",
    `import(${JSON.stringify(`file://${made}/index.mjs`)}).then(() => console.log("loaded"))`,
  ]);
  assert.equal(String(node.stdout).trim(), "loaded", String(node.stderr));
  const php = spawnSync("php", [path.join(made, "Plugin.php")]);
  if (!php.error) assert.equal(String(php.stdout).trim(), "loaded");
});

const run = (action, target, options = {}, cwd = os.tmpdir()) =>
  runPort({ arguments: { action, target }, options }, cwd);

test("the platform is found out, and a folder of modules is read as one site", async () => {
  const dir = folder("tides", TIDES);
  assert.equal((await run("scan", dir)).data.platform, "drupal");
  const site = await run("scan", path.dirname(dir));
  assert.equal(site.data.platform, "drupal");
  assert.equal(site.data.plugins.length, 1);
  assert.equal((await run("lookup", "pathauto")).data.platform, "drupal");
  assert.equal((await run("lookup", "elementor")).data.platform, "wordpress");
  assert.equal((await run("gaps")).data.platform, "all");
  assert.ok(
    (await run("gaps")).data.gaps[0].plugins.length >=
      (await run("gaps", null, { platform: "drupal" })).data.gaps[0].plugins
        .length,
  );
});

test("scaffold writes once, and only what is asked for", async () => {
  const dir = folder("tides", TIDES);
  const into = fs.mkdtempSync(path.join(os.tmpdir(), "hax-port-into-"));
  const made = await run("scaffold", dir, { content: "tide_station" }, into);
  assert.equal(made.ok, true);
  assert.equal(made.data.folder, path.join(into, "tides"));
  assert.deepEqual(
    made.data.kinds.map((k) => k.from),
    ["tide_station"],
  );
  assert.ok(fs.existsSync(path.join(into, "tides/plugin.yaml")));
  await assert.rejects(run("scaffold", dir, {}, into), PortError);
  await assert.rejects(
    run("scaffold", dir, { content: "nope", id: "other" }, into),
    PortError,
  );
  await assert.rejects(run("scaffold", dir, { id: "../x" }, into), PortError);
  await assert.rejects(run("scaffold", path.dirname(dir), {}, into), PortError);
});

test("scaffold stops when HAX does it already, unless told to go on", async () => {
  const dir = folder("redirect", {
    "redirect.info.yml": "name: Redirect\ntype: module\n",
  });
  const into = fs.mkdtempSync(path.join(os.tmpdir(), "hax-port-into-"));
  const no = await run("scaffold", dir, {}, into);
  assert.equal(no.ok, false);
  assert.deepEqual(fs.readdirSync(into), []);
  assert.equal((await run("scaffold", dir, { anyway: true }, into)).ok, true);
  assert.equal(idFor({ slug: "9_Some Thing" }), "some-thing");
});
