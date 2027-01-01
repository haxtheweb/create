// hax port records (haxtheweb/issues#3600). The dumps and the export here are written by the test.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as zlib from "node:zlib";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import {
  readRows,
  statementsIn,
  tablesOf,
  unserialize,
} from "../../dist/lib/port/dump.js";
import {
  partsOf,
  recordsFrom,
  typeOf,
  uuidFor,
  valueAs,
} from "../../dist/lib/port/records.js";
import { runPort } from "../../dist/lib/programs/port.js";

const dirs = [];
function put(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hax-records-"));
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

const WP = `-- MySQL dump; it's here
/*!40101 SET NAMES utf8mb4 */;
CREATE TABLE \`wp_posts\` (
  \`ID\` bigint(20) unsigned NOT NULL,
  \`post_type\` varchar(20) DEFAULT 'post,x',
  \`post_status\` varchar(20),
  \`post_password\` varchar(255),
  \`post_title\` text,
  \`post_content\` longtext,
  \`post_date_gmt\` datetime,
  PRIMARY KEY (\`ID\`),
  KEY \`x\` (\`post_type\`(3),\`ID\`)
);
CREATE TABLE \`wp_postmeta\` (\`meta_id\` bigint, \`post_id\` bigint, \`meta_key\` varchar(255), \`meta_value\` longtext);
CREATE TABLE \`wp_tide_log\` (\`id\` int, \`note\` text, \`count\` int);
INSERT INTO \`wp_postmeta\` VALUES (1,1,'depth','2.5'),(2,1,'tags','a:2:{i:0;s:5:"caf\u00e9";i:1;s:1:"b";}'),(3,2,'depth','secret'),(4,1,'_note','only us'),(5,5,'depth','deep'),(6,1,'extra','7'),(7,1,'_edit_lock','1:1');
INSERT INTO \`wp_posts\` VALUES
(1,'tide','publish','','Bob\\'s; (pier)','<p>It''s\\nhere -- /* yes */</p>','2020-01-02 03:04:05'),
(2,'tide','draft','','Draft','x','0000-00-00 00:00:00'),
(3,'tide','publish','pw','Locked','x','2020-01-02 03:04:05'),
(4,'page','publish','','A page','x','2020-01-02 03:04:05'),
(5,'tide','publish','','','','0000-00-00 00:00:00'),
(6,'memo','private','','A memo','for us',NULL);
INSERT INTO \`wp_tide_log\` (\`note\`,\`id\`,\`count\`) VALUES ('first',9,NULL),('second',10,3);
`;
const PORT = {
  platform: "wordpress",
  plugin: "tides",
  kinds: [
    {
      from: "tide",
      source: "postType",
      entity: "tidesTide",
      label: "Tide",
      public: true,
      fields: [
        { name: "title", type: "string", from: "post_title" },
        { name: "content", type: "string", from: "post_content" },
        { name: "date", type: "string", from: "post_date_gmt" },
        { name: "depth", type: "number", from: "depth" },
        { name: "tags", type: "string", from: "tags" },
      ],
    },
    {
      from: "memo",
      source: "postType",
      entity: "tidesMemo",
      public: false,
      fields: [{ name: "content", type: "string", from: "post_content" }],
    },
    {
      from: "tide_log",
      source: "table",
      entity: "tidesLog",
      public: false,
      fields: [
        { name: "note", type: "string", from: "note" },
        { name: "count", type: "integer", from: "count" },
      ],
    },
  ],
};

test("a WordPress dump: what was public comes along, with its values as their types", async () => {
  const file = path.join(put({ "a.sql": WP }), "a.sql");
  const { records, report } = await recordsFrom(file, PORT);
  assert.deepEqual(records.tidesTide, [
    {
      uuid: uuidFor("wordpress", "tide", "1"),
      title: "Bob's; (pier)",
      content: "<p>It's\nhere -- /* yes */</p>",
      date: "2020-01-02 03:04:05",
      depth: 2.5,
      tags: "caf\u00e9, b",
    },
    { uuid: uuidFor("wordpress", "tide", "5"), title: "Tide 5" },
  ]);
  assert.equal(report[0].notPublished, 2);
  assert.deepEqual(report[0].notValid, { depth: 1 });
  assert.deepEqual(
    report[0].noField.map((f) => [f.name, f.type]),
    [
      ["_note", "string"],
      ["extra", "integer"],
    ],
  );
  // a kind visitors never saw keeps what was not public, and stays that way
  assert.equal(records.tidesMemo[0].content, "for us");
  assert.deepEqual(
    records.tidesLog.map(({ uuid, ...r }) => r),
    [
      { title: "tide_log 9", note: "first" },
      { title: "tide_log 10", note: "second", count: 3 },
    ],
  );
});

test("the same records come from a .gz and in whatever pieces a file is read", async () => {
  const dir = put({ "a.sql": WP, "a.sql.gz": zlib.gzipSync(WP) });
  const plain = await recordsFrom(path.join(dir, "a.sql"), PORT);
  assert.deepEqual(await recordsFrom(path.join(dir, "a.sql.gz"), PORT), plain);
  const all = async (size) => {
    const out = [];
    const chunks = [];
    for (let i = 0; i < WP.length; i += size)
      chunks.push(WP.slice(i, i + size));
    for await (const s of statementsIn(chunks, () => true)) out.push(s);
    return out;
  };
  const whole = await all(WP.length);
  assert.equal(whole.length, 6);
  for (const size of [1, 2, 7, 199]) assert.deepEqual(await all(size), whole);
});

test("a sqlite dump has no backslashes in its strings", async () => {
  const file = path.join(
    put({
      "a.sql": `PRAGMA foreign_keys=OFF;\nCREATE TABLE t(id INTEGER, path TEXT);\nINSERT INTO t VALUES(1,'C:\\');\nINSERT INTO t VALUES(2,'it''s');\n`,
    }),
    "a.sql",
  );
  const rows = [];
  await readRows(file, await tablesOf(file), new Set(["t"]), (_, r) =>
    rows.push(r.path),
  );
  assert.deepEqual(rows, ["C:\\", "it's"]);
});

test("a WordPress export gives what a dump gives, but for tables", async () => {
  const item = (id, status, title, meta = "", password = "") =>
    `<item><title>${title}</title><content:encoded><![CDATA[a ]]]]><![CDATA[> b]]></content:encoded><wp:post_id>${id}</wp:post_id><wp:post_date_gmt><![CDATA[2020-01-02 03:04:05]]></wp:post_date_gmt><wp:status><![CDATA[${status}]]></wp:status><wp:post_type><![CDATA[tide]]></wp:post_type><wp:post_password><![CDATA[${password}]]></wp:post_password>${meta}</item>`;
  const xml = `<?xml version="1.0"?><rss xmlns:wp="http://wordpress.org/export/1.2/"><channel>${item(1, "publish", "A &amp;lt; B", "<wp:postmeta><wp:meta_key><![CDATA[depth]]></wp:meta_key><wp:meta_value><![CDATA[3]]></wp:meta_value></wp:postmeta>")}${item(2, "draft", "x")}${item(3, "publish", "x", "", "pw")}</channel></rss>`;
  const file = path.join(put({ "a.xml": xml }), "a.xml");
  const { records, report } = await recordsFrom(file, PORT);
  assert.deepEqual(records.tidesTide, [
    {
      uuid: uuidFor("wordpress", "tide", "1"),
      title: "A &lt; B",
      content: "a ]]> b",
      date: "2020-01-02 03:04:05",
      depth: 3,
    },
  ]);
  assert.equal(report[0].notPublished, 2);
  assert.match(report[2].missing, /not in an export/);
});

const DRUPAL = `CREATE TABLE \`config\` (\`name\` varchar(255));
CREATE TABLE \`users_field_data\` (\`uid\` int);
CREATE TABLE \`node_field_data\` (\`nid\` int, \`vid\` int, \`type\` varchar(32), \`langcode\` varchar(12), \`status\` tinyint, \`uid\` int, \`title\` varchar(255), \`default_langcode\` tinyint);
CREATE TABLE \`taxonomy_term_field_data\` (\`tid\` int, \`name\` varchar(255));
CREATE TABLE \`node__field_region\` (\`bundle\` varchar(9), \`deleted\` tinyint, \`entity_id\` int, \`delta\` int, \`field_region_target_id\` int);
CREATE TABLE \`node__field_near\` (\`bundle\` varchar(9), \`deleted\` tinyint, \`entity_id\` int, \`delta\` int, \`field_near_target_id\` int);
CREATE TABLE \`node__field_keeper\` (\`bundle\` varchar(9), \`deleted\` tinyint, \`entity_id\` int, \`delta\` int, \`field_keeper_target_id\` int);
CREATE TABLE \`node__field_open\` (\`bundle\` varchar(9), \`deleted\` tinyint, \`entity_id\` int, \`delta\` int, \`field_open_value\` tinyint);
INSERT INTO \`node_field_data\` VALUES (1,1,'tide','en',1,4,'Pier',1),(1,1,'tide','fr',1,4,'Quai',0),(2,2,'tide','en',0,4,'Draft',1),(3,3,'tide','en',1,4,'Bay',1);
INSERT INTO \`taxonomy_term_field_data\` VALUES (7,'North'),(8,'South');
INSERT INTO \`node__field_region\` VALUES ('tide',0,1,0,7),('tide',0,1,1,8),('tide',1,3,0,7);
INSERT INTO \`node__field_near\` VALUES ('tide',0,1,0,3);
INSERT INTO \`node__field_keeper\` VALUES ('tide',0,1,0,4);
INSERT INTO \`node__field_open\` VALUES ('tide',0,1,0,0);
`;
test("a Drupal dump: terms by name, pages by their new uuid, and people left behind", async () => {
  const file = path.join(put({ "a.sql": DRUPAL }), "a.sql");
  const field = (name, type, refers) => ({
    name,
    type,
    from: `field_${name}`,
    ...(refers ? { refers } : {}),
  });
  const { records, report } = await recordsFrom(file, {
    platform: "drupal",
    plugin: "tides",
    kinds: [
      {
        from: "tide",
        source: "postType",
        entity: "tidesTide",
        public: true,
        fields: [
          field("region", "string", "taxonomy_term"),
          field("near", "string", "node"),
          field("keeper", "string", "user"),
          field("open", "boolean"),
        ],
      },
    ],
  });
  assert.deepEqual(records.tidesTide, [
    {
      uuid: uuidFor("drupal", "tide", "1"),
      title: "Pier",
      region: "North, South",
      near: uuidFor("drupal", "tide", "3"),
      open: false,
    },
    { uuid: uuidFor("drupal", "tide", "3"), title: "Bay" },
  ]);
  assert.equal(report[0].notPublished, 1);
  assert.equal(report[0].people, 1);
});

test("serialized PHP is read for lists and words, never for objects", () => {
  assert.deepEqual(unserialize('a:2:{s:1:"a";i:1;s:1:"b";b:0;}'), {
    a: 1,
    b: false,
  });
  for (const bad of [
    'O:8:"stdClass":0:{}',
    'a:1:{i:0;O:1:"X":0:{}}',
    "a:999999999:{}",
    's:99:"a";',
    "a:1:{",
    "",
  ])
    assert.equal(unserialize(bad), undefined, bad);
  const deep = "a:1:{i:0;".repeat(5000);
  assert.equal(unserialize(deep), undefined);
  assert.equal(valueAs("string", 'O:1:"X":0:{}'), 'O:1:"X":0:{}');
  assert.equal(valueAs("integer", "1e999"), undefined);
  assert.equal(valueAs("boolean", "0"), false);
  assert.equal(typeOf(["1", "2.5"]), "number");
  assert.equal(typeOf(["007"]), "string");
});

test("records are split into files the screen can take", () => {
  const list = Array.from({ length: 10 }, (_, i) => ({ uuid: `${i}` }));
  const parts = partsOf("tides", { a: list, b: list, c: [] }, 260);
  assert.ok(parts.length > 1);
  assert.deepEqual(
    parts.flatMap((p) => p.records.a || []),
    list,
  );
  assert.deepEqual(
    parts.flatMap((p) => p.records.b || []),
    list,
  );
  for (const p of parts) {
    assert.equal(p.plugin, "tides");
    assert.ok(JSON.stringify(p).length <= 260);
  }
  assert.deepEqual(partsOf("tides", { a: [] }), []);
});

const PHP = `<?php
/*
Plugin Name: Tides
*/
register_post_type('tide', array('public' => true));
register_post_meta('tide', 'depth', array('type' => 'number'));
`;
test("scaffold finds the fields the records show, and records fills the plugin's file", async () => {
  const dir = put({ "tides/tides.php": PHP, "old.sql": WP });
  const run = (action, target, options = {}) =>
    runPort({ arguments: { action, target }, options }, dir);
  await run("scaffold", "tides", { into: "made", records: "old.sql" });
  const port = JSON.parse(
    fs.readFileSync(path.join(dir, "made/port.json"), "utf8"),
  );
  // what WordPress keeps from visitors does not become a field they can read
  assert.deepEqual(port.kinds[0].fields.map((f) => f.from).filter(Boolean), [
    "post_content",
    "post_date_gmt",
    "depth",
    "extra",
    "tags",
  ]);
  const out = await run("records", "old.sql", { plugin: "made", into: "out" });
  assert.equal(out.ok, true);
  assert.equal(out.data.files.length, 1);
  const text = fs.readFileSync(out.data.files[0], "utf8");
  assert.doesNotMatch(text, /only us|Draft|Locked|secret/);
  assert.equal(JSON.parse(text).plugin, "tides");
  if (process.platform !== "win32")
    assert.equal(fs.statSync(out.data.files[0]).mode & 0o777, 0o600);
  assert.match(out.lines.join("\n"), /2 left out[\s\S]*Visitors will/);

  // what it made brings them in: 450 in three lists, or one by one where a HAXcms has no saveMany; one that is
  // refused is named, and the rest are added
  const kind = port.kinds[0].entity;
  const records = Array.from({ length: 450 }, (_, i) => ({
    uuid: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    title: `Tide ${i}`,
  }));
  const sent = JSON.stringify({
    plugin: "tides",
    records: { [kind]: [...records, { uuid: "x", title: "Bad" }] },
  });
  const expected = { added: 449, there: 0, left: 0, refused: 2 };
  const { default: made } = await import(
    pathToFileURL(path.join(dir, "made/src/nodejs/index.js")).href
  );
  for (const many of [true, false]) {
    const held = new Map();
    const calls = [];
    const one = (r) => {
      if (r.title === "Tide 7")
        return { record: null, veto: { message: "no" } };
      held.set(r.uuid, r);
      return { record: r };
    };
    const ctx = {
      plugin: { id: "tides" },
      now: () => 0,
      entities: {
        list: async () => [...held.values()],
        save: async (_, r) => (calls.push(1), one(r)),
        ...(many && {
          saveMany: async (_, list) => (calls.push(list.length), list.map(one)),
        }),
      },
    };
    const req = { body: { file: { text: sent } } };
    const first = await made.operations.tidesImport(ctx, req);
    assert.deepEqual(
      { ...first, refused: first.refused.length, message: undefined },
      { ...expected, message: undefined },
    );
    assert.ok(
      first.refused.some((r) => r.title === "Tide 7" && r.error === "no"),
    );
    assert.equal(calls.join(), many ? "200,200,50" : Array(450).fill(1).join());
    const again = await made.operations.tidesImport(ctx, req);
    assert.deepEqual([again.added, again.there], [0, 449]);
  }
  fs.writeFileSync(path.join(dir, "sent.json"), sent);
  fs.writeFileSync(
    path.join(dir, "run.php"),
    `<?php
require __DIR__ . '/made/src/php/Plugin.php';
class One {
  public $held = []; public $calls = [];
  public function list($k) { return array_values($this->held); }
  protected function one($r) { if ($r['title'] === 'Tide 7') { return ['record' => null, 'veto' => ['message' => 'no']]; } $this->held[$r['uuid']] = $r; return ['record' => $r]; }
  public function save($k, $r) { $this->calls[] = 1; return $this->one($r); }
}
class Many extends One { public function saveMany($k, $list) { $this->calls[] = count($list); return array_map([$this, 'one'], $list); } }
$out = [];
foreach ([new Many(), new One()] as $entities) {
  $ctx = new class($entities) { public $plugin = ['id' => 'tides']; public $entities; function __construct($e) { $this->entities = $e; } function now() { return 0; } };
  $r = (new TidesPlugin())->tidesImport($ctx, ['body' => ['file' => ['text' => file_get_contents(__DIR__ . '/sent.json')]]]);
  $out[] = ['added' => $r['added'], 'there' => $r['there'], 'left' => $r['left'], 'refused' => count($r['refused']), 'calls' => count($entities->calls)];
}
echo json_encode($out);
`,
  );
  const php = spawnSync("php", [path.join(dir, "run.php")]);
  if (!php.error)
    assert.deepEqual(JSON.parse(String(php.stdout)), [
      { ...expected, calls: 3 },
      { ...expected, calls: 450 },
    ]);

  const no = (args, why) => assert.rejects(run(...args), why);
  await no(["records", undefined], /Give the dump/);
  await no(["records", "old.sql", { plugin: "tides" }], /no port\.json/);
  await no(["records", "none.sql", { plugin: "made" }], /No such file/);
  await no(
    ["records", "tides/tides.php", { plugin: "made" }],
    /could not be read/,
  );
});
