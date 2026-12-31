// hax port for Joomla and Grav (haxtheweb/issues#3600). The extensions here are written by the test.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { PLATFORMS, portPlugin, triageOf } from "../../dist/lib/port/answer.js";
import { recordsFrom } from "../../dist/lib/port/records.js";
import { gravIn, scanGrav } from "../../dist/lib/port/scan-grav.js";
import {
  extensionIn,
  extensionsOf,
  scanJoomla,
} from "../../dist/lib/port/scan-joomla.js";
import { tagsIn } from "../../dist/lib/port/xml.js";
import { runPort } from "../../dist/lib/programs/port.js";

const dirs = [];
function put(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hax-port-jg-"));
  dirs.push(dir);
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  return dir;
}
test.after(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

test("XML is cut into tags, and what a document type declares is passed over", () => {
  const tags = tagsIn(
    `<?xml version="1.0"?><!DOCTYPE a [<!ENTITY x SYSTEM "file:///etc/passwd">]><a b="1 > 0 &amp; &x;" c='d'><!-- <z/> --><e>t &lt; <![CDATA[<u>]]></e><f/></a><g>`,
  );
  assert.deepEqual(
    tags.map((t) => [t.name, t.path.join("/")]),
    [
      ["a", ""],
      ["e", "a"],
      ["f", "a"],
      ["g", ""],
    ],
  );
  assert.deepEqual(tags[0].attrs, { b: "1 > 0 & &x;", c: "d" });
  assert.equal(tags[1].text, "t < <u>");
  for (const bad of [
    "<",
    "<a",
    '<a b="',
    "<!--",
    "<![CDATA[",
    "</a>",
    "<a b=c d>",
  ])
    assert.ok(Array.isArray(tagsIn(bad)));
  const start = Date.now();
  tagsIn("<a>".repeat(100000));
  tagsIn(`<a ${"b=".repeat(200000)}>`);
  assert.ok(Date.now() - start < 5000);
});

const SQL = `-- the sites, with a comma
CREATE TABLE IF NOT EXISTS \`#__tides_sites\` (
  \`id\` int(11) NOT NULL,
  \`title\` varchar(250) NOT NULL DEFAULT 'a, b',
  \`alias\` varchar(250), \`catid\` int, \`state\` tinyint, \`access\` int,
  \`fulltext\` mediumtext, /* , */
  \`open\`tinyint(1),
  \`publish_up\` datetime, \`publish_down\` datetime,
  \`checked_out\` int, \`created_by\` int, \`params\` text,
  PRIMARY KEY (\`id\`), FULLTEXT \`x\` (\`title\`)
);
CREATE TABLE \`#__tides_log\` (\`id\` int, \`said\` text, \`userid\` int);
`;
const JOOMLA = {
  "tides.xml": `<?xml version="1.0"?><extension type="component" method="upgrade"><name>COM_TIDES</name><version>2.1.0</version>
    <administration><menu>COM_TIDES</menu><submenu><menu view="sites">x</menu></submenu></administration></extension>`,
  "admin/config.xml": `<config><fieldset><field name="unit" type="list"/><field name="api_key" type="text"/><field name="rules" type="rules"/><field name="s" type="spacer"/></fieldset></config>`,
  "admin/access.xml": `<access component="com_tides"><section name="component"><action name="core.edit"/><action name="tides.measure"/></section></access>`,
  "admin/sql/install.mysql.sql": SQL,
  "admin/sql/updates/2.0.sql": "CREATE TABLE `#__tides_old` (`id` int);",
  "admin/sql/uninstall.mysql.sql": "DROP TABLE x;",
  "site/tmpl/sites/default.xml": `<metadata><layout title="x"/></metadata>`,
  "site/tmpl/sites/map.xml": `<metadata><layout title="x"/></metadata>`,
  "site/src/Model.php": `<?php class Model { function onNotOne() {} function go() { $this->getDispatcher()->triggerEvent('onTidesTurn', []); } }`,
  "modules/mod_tides/mod_tides.xml": `<extension type="module" client="site"><name>mod_tides</name></extension>`,
  "modules/mod_tides_admin/mod_tides_admin.xml": `<extension type="module" client="administrator"><name>x</name></extension>`,
  "plugins/task/tides/tides.xml": `<extension type="plugin" group="task"><name>plg_task_tides</name></extension>`,
  "plugins/task/tides/src/Tides.php": `<?php final class Tides extends CMSPlugin { protected const TASKS_MAP = [ 'tides.fetch' => [ 'method' => 'x' ], 'tides.clean' => [] ];
    public static function getSubscribedEvents(): array { return ['onTaskOptionsList' => 'advertiseRoutines', 'onExecuteTask' => 'go']; } function onNotHeard() {} }`,
  "plugins/editors-xtd/tides/tides.xml": `<extension type="plugin" group="editors-xtd"><name>x</name></extension>`,
  "plugins/content/tides/tides.xml": `<extension type="plugin" group="content"><files><filename plugin="tides">tides.php</filename></files><config><fields name="params"><field name="limit" type="number"/></fields></config></extension>`,
  "plugins/content/tides/tides.php": `<?php class PlgContentTides extends JPlugin { public function onContentPrepare($c) {} function onTidesTurn() {} function onAcymSomething() {} function onNobodyKnows() {} }`,
  "plugins/webservices/tides/tides.xml": `<extension type="plugin" group="webservices"><name>x</name></extension>`,
  "plugins/webservices/tides/tides.php": `<?php class PlgWs extends CMSPlugin { function onBeforeApiRoute(&$router) { $router->createCRUDRoutes('v1/tides', 'tides'); $r = new Route(['GET'], 'v1/tides/now', 'x'); } }`,
};

test("a Joomla component is read with the modules and plugins that come with it", () => {
  const dir = put(JOOMLA);
  assert.equal(extensionIn(dir).type, "component");
  const r = portPlugin(dir, PLATFORMS.joomla);
  assert.equal(r.slug, "tides");
  assert.equal(r.version, "2.1.0");
  const names = Object.fromEntries(r.declares.map((d) => [d.kind, d.names]));
  assert.deepEqual(names, {
    adminScreen: ["COM_TIDES", "sites"],
    block: ["tides"],
    dashboardWidget: ["tides_admin"],
    editorButton: ["tides"],
    pageKind: ["sites", "sites/map"],
    permission: ["core.edit", "tides.measure"],
    restRoute: ["v1/tides", "v1/tides/now"],
    schedule: ["tides.clean", "tides.fetch"],
    setting: ["api_key", "tides.limit", "unit"],
    table: ["tides_log", "tides_sites"],
  });
  const [log, sites] = r.content;
  assert.equal(log.public, false);
  assert.deepEqual(
    log.fields.map((f) => f.name),
    ["id", "said"],
  );
  assert.equal(sites.public, true);
  // a column in quotes is a column, whatever it is called
  assert.deepEqual(
    sites.fields.map((f) => [f.name, f.type]),
    [
      ["id", "integer"],
      ["title", "string"],
      ["alias", "string"],
      ["catid", "string"],
      ["fulltext", "string"],
      ["open", "boolean"],
      ["publish_up", "string"],
      ["publish_down", "string"],
    ],
  );
  assert.equal(r.hooks.own, 1);
  assert.deepEqual(r.otherPlugins, [{ id: "acym", uses: 1 }]);
  assert.deepEqual(
    r.left.map((l) => l.hook),
    ["onNobodyKnows"],
  );
});

test("one component of several is the one the others add to; two of a kind are two", () => {
  const manifest = (name) =>
    `<extension type="component"><name>${name}</name></extension>`;
  const both = put({
    "a/tides.xml": manifest("x"),
    "b/tidessync.xml": manifest("x"),
  });
  assert.equal(extensionIn(both).element, "tides");
  const two = put({
    "a/tides.xml": manifest("x"),
    "b/moon.xml": manifest("x"),
  });
  assert.equal(extensionIn(two), null);
});

test("a Joomla site is read for what was added to it", async () => {
  const plugin = (group) =>
    `<extension type="plugin" group="${group}"><name>x</name></extension>`;
  const site = put({
    "administrator/components/com_config/config.xml": `<extension type="component"><name>x</name></extension>`,
    "administrator/components/com_tides/tides.xml": JOOMLA["tides.xml"],
    "components/com_tides/tmpl/sites/default.xml":
      JOOMLA["site/tmpl/sites/default.xml"],
    "plugins/content/joomla/joomla.xml": plugin("content"),
    "plugins/content/tides/tides.xml": plugin("content"),
  });
  assert.deepEqual(
    extensionsOf(site).map((d) =>
      path.relative(site, d).split(path.sep).join("/"),
    ),
    ["administrator/components/com_tides", "plugins/content/tides"],
  );
  const out = await runPort(
    { arguments: { action: "scan", target: site }, options: {} },
    os.tmpdir(),
  );
  assert.equal(out.data.platform, "joomla");
  // the pages of a component are beside its admin, not in it
  assert.ok(
    out.data.plugins[0].declares.some(
      (d) => d.kind === "pageKind" && d.names.includes("sites"),
    ),
  );
});

const portOf = (dir, platform, plugin) => {
  const { content } = PLATFORMS[platform].scan(dir);
  return {
    platform,
    plugin,
    kinds: content.map((c) => ({
      ...c,
      from: c.name,
      entity: c.name,
      fields: c.fields.map((f) => ({
        ...f,
        name: f.as || f.name,
        from: f.name,
      })),
    })),
  };
};

test("Joomla's records: only what everybody could read, on the day", async () => {
  const dir = put({ ...JOOMLA });
  const row = (id, state, access, up, down) =>
    `(${id},'T${id}','t',5,${state},${access},'body',1,${up},${down},NULL,42,'{}')`;
  const dump = `${SQL.replaceAll("#__", "jos_")}
CREATE TABLE \`jos_extensions\` (\`id\` int); CREATE TABLE \`jos_assets\` (\`id\` int);
CREATE TABLE \`jos_categories\` (\`id\` int, \`title\` text);
INSERT INTO \`jos_categories\` VALUES (5,'North');
INSERT INTO \`jos_tides_sites\` VALUES ${[
    row(1, 1, 1, "'0000-00-00 00:00:00'", "NULL"),
    row(2, 0, 1, "NULL", "NULL"),
    row(3, 1, 2, "NULL", "NULL"),
    row(4, 1, 1, "'2999-01-01 00:00:00'", "NULL"),
    row(5, 1, 1, "NULL", "'2001-01-01 00:00:00'"),
    row(6, -2, 1, "NULL", "NULL"),
  ].join(",")};
INSERT INTO \`jos_tides_log\` VALUES (1,'x',42);`;
  const file = path.join(put({ "a.sql": dump }), "a.sql");
  const { records, report } = await recordsFrom(
    file,
    portOf(dir, "joomla", "tides"),
  );
  assert.deepEqual(
    records.tides_sites.map(({ uuid, id, ...r }) => r),
    [
      {
        title: "T1",
        alias: "t",
        category: "North",
        fulltext: "body",
        open: true,
      },
    ],
  );
  assert.equal(report[1].notPublished, 5);
  assert.deepEqual(report[1].noField, []);
  assert.equal(records.tides_log[0].said, "x");
  assert.doesNotMatch(JSON.stringify(records), /42/);
});

const GRAV = {
  "blueprints.yaml": `name: Tides
type: plugin
version: 1.2.0
license: MIT
dependencies: [{ name: grav, version: '>=1.7' }, form, { name: login }]
form:
  fields:
    enabled: { type: toggle }
    tabs:
      type: tabs
      fields:
        one:
          type: tab
          fields:
            unit: { type: select }
            api.key: { type: password }
            list: { type: list, fields: { .inner: { type: text } } }
`,
  "tides.yaml": "enabled: true\n",
  "tides.php": `<?php class TidesPlugin extends Plugin { public static function getSubscribedEvents() { return [ 'onPluginsInitialized' => ['x', 0], PluginsLoadedEvent::class => ['y', 0] ]; }
    function onPluginsInitialized() { $this->enable(['onPageContentRaw' => ['z', 0], 'onSchedulerInitialized' => ['s', 0], 'onTidesTurn' => ['t', 0]]); $this->grav->fireEvent('onTidesTurn', new Event()); }
    function s($e) { $scheduler->addFunction('X::y', [], 'tides-fetch'); } }`,
  "shortcodes/TideShortcode.php": `<?php class TideShortcode extends Shortcode { function init() { $this->shortcode->getHandlers()->add('tide', function() {}); } }`,
  "cli/FetchCommand.php": `<?php class FetchCommand extends ConsoleCommand { function configure() { $this->setName('fetch'); } }`,
  "classes/Twig.php": `<?php class T { function f() { return [new TwigFunction('tide_now', [$this, 'x'])]; } }`,
  "templates/tides.html.twig": "",
  "templates/partials/no.html.twig": "",
  "permissions.yaml":
    "actions: { admin: { actions: { tides: { label: x } } } }",
  "blueprints/tide.yaml":
    "form: { fields: { header.depth: { type: number }, other: { type: text } } }",
  "blueprints/flex-objects/stations.yaml": `title: Stations
type: flex-objects
config: { site: { router: { path: /stations } } }
form:
  fields:
    published: { type: toggle }
    name: { type: text }
    depth: { type: text, label: Depth, validate: { type: number, required: true } }
    address.city: { type: text }
`,
};

test("a Grav plugin is read from its blueprints and the events it listens to", () => {
  const dir = put(GRAV);
  assert.equal(gravIn(dir).name, "Tides");
  const r = scanGrav(dir);
  assert.equal(r.slug, "tides");
  assert.deepEqual(r.requires, ["form", "login"]);
  assert.deepEqual(
    Object.fromEntries(
      Object.entries(r.declares).map(([k, v]) => [k, v.names]),
    ),
    {
      cliCommand: ["fetch"],
      contentEntity: ["stations"],
      field: ["header.depth"],
      pageKind: ["tides"],
      permission: ["admin.tides"],
      schedule: ["tides-fetch"],
      setting: ["api.key", "list", "unit"],
      shortcode: ["tide"],
      templateTag: ["tide_now"],
    },
  );
  assert.deepEqual(r.content[0], {
    name: "stations",
    source: "flex",
    public: true,
    label: "Stations",
    fields: [
      { name: "published", type: "boolean" },
      { name: "name", type: "string" },
      { name: "depth", type: "number", label: "Depth", required: true },
      { name: "address.city", type: "string" },
    ],
  });
  assert.equal(r.hooks.own, 1);
  assert.deepEqual(r.hooks.outside.map((h) => h.name).sort(), [
    "event:PluginsLoadedEvent",
    "onPageContentRaw",
    "onPluginsInitialized",
    "onSchedulerInitialized",
  ]);
  assert.equal(gravIn(put({ "blueprints.yaml": "title: a page" })), null);
  assert.equal(gravIn(put({ "blueprints.yaml": "- : [" })), null);
});

test("Grav's records come from one file, a folder of files, or a file each", async () => {
  const port = portOf(put(GRAV), "grav", "tides");
  const one = {
    published: true,
    name: "Pier",
    depth: "2.5",
    address: { city: "Rye" },
  };
  const hidden = { published: false, name: "secret" };
  const at = put({
    "all/stations.json": JSON.stringify({ a: one, b: hidden }),
    "each/stations/a.yaml":
      "published: true\nname: Pier\ndepth: 2.5\naddress: { city: Rye }\n",
    "each/stations/b/item.json": JSON.stringify(hidden),
    "none/x.json": "{}",
  });
  const whole = await recordsFrom(path.join(at, "all"), port);
  assert.deepEqual(
    whole.records.stations.map(({ uuid, ...r }) => r),
    [
      {
        title: "Pier",
        published: true,
        name: "Pier",
        depth: 2.5,
        "address.city": "Rye",
      },
    ],
  );
  assert.equal(whole.report[0].notPublished, 1);
  for (const from of ["all/stations.json", "each"])
    assert.deepEqual(await recordsFrom(path.join(at, from), port), whole, from);
  const none = await recordsFrom(path.join(at, "none"), port);
  assert.match(none.report[0].missing, /no stations/);
});

test("Joomla's names for its extensions are looked up without what they start with", () => {
  assert.equal(triageOf("com_k2", PLATFORMS.joomla).id, "k2");
  assert.equal(triageOf("com_akeeba", PLATFORMS.joomla).id, "akeebabackup");
  assert.equal(triageOf("JCE", PLATFORMS.joomla).verdict, "core");
  assert.equal(triageOf("shortcode-core", PLATFORMS.grav).verdict, "core");
});
