// hax port regions (haxtheweb/issues#3600): widgets, blocks, modules and menus. The dumps here are written by the test.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";
import { databaseIn } from "../../dist/lib/port/to/index.js";
import { regionsFrom } from "../../dist/lib/port/to/regions.js";
import { menusFor, portTheme } from "../../dist/lib/port/theme.js";
import { PortError, runPort } from "../../dist/lib/programs/port.js";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hax-port-regions-"));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** A value as PHP's serialize() writes it. */
const php = (v) =>
  v === null
    ? "N;"
    : typeof v === "boolean"
      ? `b:${v ? 1 : 0};`
      : typeof v === "number"
        ? `i:${v};`
        : typeof v === "string"
          ? `s:${Buffer.byteLength(v)}:"${v}";`
          : `a:${Object.keys(v).length}:{${Object.entries(v)
              .map(([k, x]) => php(/^\d+$/.test(k) ? Number(k) : k) + php(x))
              .join("")}}`;
const sql = (v) =>
  v === null
    ? "NULL"
    : typeof v === "number"
      ? String(v)
      : `'${v.replaceAll("\\", "\\\\").replaceAll("'", "\\'").replaceAll("\n", "\\n")}'`;
/** A dump with these tables: name -> [columns, ...rows]. */
function dump(name, tables) {
  const file = path.join(tmp, `${name}.sql`);
  fs.writeFileSync(
    file,
    Object.entries(tables)
      .map(
        ([table, [columns, ...rows]]) =>
          `CREATE TABLE \`${table}\` (\n${columns.map((c) => `  \`${c}\` text`).join(",\n")}\n);\n${rows
            .map(
              (r) =>
                `INSERT INTO \`${table}\` VALUES (${r.map(sql).join(",")});`,
            )
            .join("\n")}`,
      )
      .join("\n"),
  );
  return file;
}
const read = async (file, options = {}) =>
  regionsFrom(await databaseIn(file), { themes: () => null, ...options });
const told = (found) =>
  Object.fromEntries(
    found.records.map((r) => [
      r.id,
      [r.metadata.region, r.metadata.visibility, r.content],
    ]),
  );
const why = (found) =>
  Object.fromEntries(found.left.map((x) => [x.name, x.why]));
const site = [
  { id: "item-1", slug: "home", parent: null },
  { id: "item-2", slug: "about", parent: null },
  { id: "item-3", slug: "about/team", parent: "item-2" },
];

const theme = path.join(tmp, "themes", "lake");
fs.mkdirSync(theme, { recursive: true });
fs.writeFileSync(path.join(theme, "style.css"), "/*\nTheme Name: Lake\n*/");
fs.writeFileSync(
  path.join(theme, "functions.php"),
  `<?php register_sidebar( array( 'name' => 'Main area', 'id' => 'area-1' ) ); register_sidebar( array( 'name' => 'Sidebar', 'id' => 'sidebar-1' ) );
register_nav_menus( array( 'top' => 'Top Menu', 'foot' => 'Footer Menu' ) );`,
);
fs.writeFileSync(
  path.join(theme, "footer.php"),
  "<?php dynamic_sidebar( 'area-1' );",
);

const post = (id, type, title, name, more = {}) => [
  id,
  type,
  more.status || "publish",
  name,
  more.parent || 0,
  title,
  "2024-05-06 10:00:00",
  more.order || 0,
  more.content || "",
];
const item = (id, rows) =>
  Object.entries(rows).map(([k, v]) => [id, `_menu_item_${k}`, v]);
const wordpress = dump("wordpress", {
  wp_options: [
    ["option_id", "option_name", "option_value"],
    [1, "home", "https://old.example/blog"],
    [2, "stylesheet", "lake"],
    [3, "template", "lake"],
    [4, "permalink_structure", "/%year%/%postname%/"],
    [5, "show_on_front", "page"],
    [6, "page_on_front", "1"],
    [
      7,
      "sidebars_widgets",
      php({
        wp_inactive_widgets: ["text-9"],
        "sidebar-1": [
          "text-2",
          "nav_menu-2",
          "recent-posts-2",
          "block-2",
          "text-4",
        ],
        "area-1": ["custom_html-2", "block-3"],
        array_version: 3,
      }),
    ],
    [
      8,
      "widget_text",
      php({
        2: {
          title: "Hours &amp; days",
          text: 'Monday\nTuesday\n\nCall <a href="tel:5">5</a> [contact-form-7 id="5"] [sic]',
          filter: true,
        },
        4: {
          title: "Members",
          text: "Only sometimes",
          conditions: { action: "show", rules: [{ major: "loggedin" }] },
        },
        9: { title: "", text: "Put away" },
      }),
    ],
    [
      9,
      "widget_custom_html",
      php({
        2: {
          title: "",
          content:
            '<script>alert(1)</script><p onclick="x()">Words</p><img src="https://old.example/blog/wp-content/uploads/a.png" alt="A badge">',
        },
      }),
    ],
    [10, "widget_nav_menu", php({ 2: { title: "Here", nav_menu: 7 } })],
    [11, "widget_recent-posts", php({ 2: { title: "Latest", number: 5 } })],
    [
      12,
      "widget_block",
      php({
        2: {
          content:
            "<!-- wp:group --><div><!-- wp:heading --><h2>Archives</h2><!-- /wp:heading --><!-- wp:archives /--></div><!-- /wp:group -->",
        },
        3: {
          content:
            '<!-- wp:paragraph --><p>Visit</p><!-- /wp:paragraph --><!-- wp:social-links --><ul><!-- wp:social-link {"url":"https://social.example/x","service":"mastodon"} /--></ul><!-- /wp:social-links -->',
        },
      }),
    ],
    [13, "theme_mods_lake", php({ nav_menu_locations: { top: 8, foot: 7 } })],
  ],
  wp_posts: [
    [
      "ID",
      "post_type",
      "post_status",
      "post_name",
      "post_parent",
      "post_title",
      "post_date",
      "menu_order",
      "post_content",
    ],
    post(1, "page", "Welcome", "welcome"),
    post(2, "page", "About", "about"),
    post(3, "page", "Team", "team", { parent: 2 }),
    post(4, "page", "Board", "board", { status: "private" }),
    post(5, "post", "News", "news"),
    post(11, "nav_menu_item", "", "11", { order: 1 }),
    post(12, "nav_menu_item", "The team & friends", "12", { order: 2 }),
    post(13, "nav_menu_item", "", "13", { order: 3 }),
    post(14, "nav_menu_item", "", "14", { order: 4 }),
    post(15, "nav_menu_item", "Bad", "15", { order: 5 }),
    post(16, "nav_menu_item", "Home", "16", { order: 1 }),
  ],
  wp_postmeta: [
    ["post_id", "meta_key", "meta_value"],
    ...item(11, { type: "post_type", object_id: "2", menu_item_parent: "0" }),
    ...item(12, { type: "post_type", object_id: "3", menu_item_parent: "11" }),
    ...item(13, { type: "post_type", object_id: "4", menu_item_parent: "0" }),
    ...item(14, { type: "post_type", object_id: "5", menu_item_parent: "0" }),
    ...item(15, {
      type: "custom",
      url: "javascript:alert(1)",
      menu_item_parent: "0",
    }),
    ...item(16, { type: "post_type", object_id: "1", menu_item_parent: "0" }),
  ],
  wp_terms: [
    ["term_id", "name", "slug"],
    [7, "Side", "side"],
    [8, "Main", "main"],
  ],
  wp_term_taxonomy: [
    ["term_taxonomy_id", "term_id", "taxonomy", "parent"],
    [70, 7, "nav_menu", 0],
    [80, 8, "nav_menu", 0],
  ],
  wp_term_relationships: [
    ["object_id", "term_taxonomy_id"],
    ...[11, 12, 13, 14, 15].map((id) => [id, 70]),
    [16, 80],
  ],
});

test("WordPress: widgets, blocks and menus go where the theme had them", async () => {
  const found = await read(wordpress, {
    themes: () => portTheme(theme),
    items: site,
  });
  const menu =
    '<ul><li><a href="about">About</a><ul><li><a href="about/team">The team &amp; friends</a></li></ul></li><li><a href="https://old.example/blog/2024/news/">News</a></li><li>Bad</li></ul>';
  const all = told(found);
  assert.deepEqual(all["port-wordpress-text-2"], [
    "sidebarFirst",
    "everywhere",
    '<h2>Hours &amp; days</h2>\n<p>Monday<br>Tuesday</p>\n<p>Call <a href="tel:5">5</a> [sic]</p>',
  ]);
  assert.deepEqual(all["port-wordpress-nav-menu-2"], [
    "sidebarFirst",
    "everywhere",
    `<h2>Here</h2>\n${menu}`,
  ]);
  // an area with a name that says nothing, drawn in the footer
  const [region, , html] = all["port-wordpress-custom-html-2"];
  assert.equal(region, "footerPrimary");
  assert.ok(html.includes("<p>Words</p>") && html.includes('alt="A badge"'));
  assert.ok(!/script|alert|onclick/.test(html));
  assert.match(
    all["port-wordpress-block-3"][2],
    /<p>Visit<\/p>\n?<ul><li><a href="https:\/\/social\.example\/x">Mastodon<\/a><\/li><\/ul>/,
  );
  assert.equal(all["port-wordpress-menu-foot"][2], menu);
  // the one menu over the page is HAX's own
  assert.ok(!all["port-wordpress-menu-top"]);
  assert.equal(found.records.length, 5);
  const left = why(found);
  assert.equal(left.Members, "sometimes");
  assert.equal(left.Latest, "made");
  assert.equal(left.Archives, "made");
  assert.ok(!JSON.stringify(found).includes("Put away"));
  assert.ok(!JSON.stringify(found).includes("Board"));
  assert.deepEqual(found.unlinked, ["/blog/2024/news/"]);
  assert.deepEqual(
    found.records
      .filter((r) => r.metadata.region === "sidebarFirst")
      .map((r) => r.order),
    [0, 1],
  );
});

test("the main menu is the first one over the page when no name says so", () => {
  const to = (menus) => menusFor(menus).map((m) => m.to);
  assert.deepEqual(
    to([
      { id: "top", title: "Top Menu" },
      { id: "social", title: "Social" },
    ]),
    ["part:menu", "region:footerPrimary"],
  );
  assert.deepEqual(
    to([
      { id: "a", title: "Secondary" },
      { id: "b", title: "Primary" },
    ]),
    ["region:header", "part:menu"],
  );
});

const block = (id, plugin, region, weight, more = {}) => [
  "",
  `block.block.${id}`,
  php({
    id,
    status: more.status ?? true,
    theme: more.theme || "marsh",
    region,
    weight,
    plugin,
    settings: {
      label: more.label || id,
      label_display: more.shown ? "visible" : "0",
    },
    visibility: more.visibility || {},
  }),
];
const drupal = dump("drupal", {
  config: [
    ["collection", "name", "data"],
    ["", "system.theme", php({ default: "marsh" })],
    ["", "system.site", php({ page: { front: "/node/1" } })],
    block("main", "system_main_block", "content", 0),
    block("before", "block_content:u1", "content", -3),
    block("after", "block_content:u2", "content", 3, {
      shown: true,
      label: "After",
    }),
    block("about", "block_content:u3", "sidebar_first", 0, {
      visibility: {
        request_path: {
          negate: false,
          pages: "/about\n/about/*\n<front>\n/gone",
        },
      },
    }),
    block("except", "block_content:u3", "sidebar_first", 1, {
      visibility: { request_path: { negate: true, pages: "/about" } },
    }),
    block("staff", "block_content:u4", "sidebar_first", 1, {
      visibility: { user_role: { roles: { editor: "editor" } } },
    }),
    block("everyone", "block_content:u2", "sidebar_second", 1, {
      visibility: {
        user_role: { roles: { anonymous: "anonymous", editor: "editor" } },
      },
    }),
    block("other", "block_content:u2", "footer", 1, { theme: "admin" }),
    block("off", "block_content:u2", "footer", 1, { status: false }),
    block("foot", "system_menu_block:footer", "footer", 0),
    block("nav", "system_menu_block:main", "primary_menu", 0),
    block("user", "system_menu_block:account", "secondary_menu", 0),
    block("list", "views_block:latest-block_1", "footer", 2),
  ],
  users_field_data: [["uid"]],
  block_content: [
    ["id", "uuid", "type"],
    [1, "u1", "basic"],
    [2, "u2", "basic"],
    [3, "u3", "basic"],
    [4, "u4", "basic"],
  ],
  block_content_field_data: [
    ["id", "info", "status", "default_langcode"],
    [1, "One", 1, 1],
    [2, "Two", 1, 1],
    [3, "Three", 1, 1],
    [4, "Four", 1, 1],
  ],
  block_content__body: [
    ["entity_id", "deleted", "body_value", "body_format"],
    [1, 0, "First\nsecond", "plain_text"],
    [2, 0, '<p>See <a href="/node/2">about</a></p>', "basic_html"],
    [3, 0, "<p>Three</p>", "basic_html"],
    [4, 0, "<p>Secret</p>", "basic_html"],
  ],
  menu_tree: [
    [
      "menu_name",
      "id",
      "parent",
      "route_name",
      "route_param_key",
      "url",
      "title",
      "enabled",
      "weight",
    ],
    [
      "footer",
      "a",
      "",
      "entity.node.canonical",
      "node=2",
      "",
      php("About"),
      1,
      2,
    ],
    ["footer", "b", "", "<front>", "", "", php("Front"), 1, 1],
    ["footer", "c", "a", "", "", "https://x.example/", php("Out"), 1, 0],
    ["footer", "d", "", "", "", "https://x.example/", php("Off"), 0, 0],
  ],
  path_alias: [
    ["path", "alias", "status"],
    ["/node/2", "/about", 1],
  ],
});
test("Drupal: blocks with their pages, their roles and the theme they are for", async () => {
  const found = await read(drupal, {
    items: site,
    from: "https://town.example/",
  });
  const all = told(found);
  assert.deepEqual(all["port-drupal-before"], [
    "contentTop",
    "everywhere",
    "<p>First<br>second</p>",
  ]);
  assert.deepEqual(all["port-drupal-after"], [
    "contentBottom",
    "everywhere",
    '<h2>After</h2>\n<p>See <a href="about">about</a></p>',
  ]);
  assert.equal(all["port-drupal-everyone"][0], "sidebarSecond");
  assert.equal(
    all["port-drupal-foot"][2],
    '<ul><li><a href="home">Front</a></li><li><a href="about">About</a><ul><li><a href="https://x.example/">Out</a></li></ul></li></ul>',
  );
  assert.deepEqual(
    found.records
      .filter((r) => r.id.startsWith("port-drupal-about"))
      .map((r) => [r.metadata.visibility, r.metadata.page]),
    [
      ["page", "item-2"],
      ["pageAndChildren", "item-2"],
      ["page", "item-1"],
    ],
  );
  assert.equal(found.records.length, 7);
  assert.deepEqual(found.left.map((x) => x.why).sort(), [
    "made",
    "pages",
    "private",
    "sometimes",
  ]);
  assert.ok(!JSON.stringify(found).includes("Secret"));
});

test("Drupal 7", async () => {
  const b = (module, delta, region, weight, more = {}) => [
    module,
    delta,
    "bartik",
    more.status ?? 1,
    weight,
    region,
    more.visibility ?? 0,
    more.pages || "",
    more.title || "",
  ];
  const found = await read(
    dump("seven", {
      d_node: [["nid"]],
      d_variable: [
        ["name", "value"],
        ["theme_default", php("bartik")],
        ["site_frontpage", php("node/1")],
      ],
      d_block: [
        [
          "module",
          "delta",
          "theme",
          "status",
          "weight",
          "region",
          "visibility",
          "pages",
          "title",
        ],
        b("block", "1", "sidebar_first", 0, { title: "Hours" }),
        b("block", "2", "footer", 0, {
          title: "<none>",
          visibility: 1,
          pages: "about\r\nabout/*",
        }),
        b("block", "3", "footer", 0, {
          visibility: 2,
          pages: "<?php return 1;",
        }),
        b("block", "4", "footer", 0),
        b("block", "5", "footer", 0),
        b("menu", "menu-more", "sidebar_second", 0),
        b("system", "main-menu", "header", 0),
        b("search", "form", "sidebar_first", -1),
      ],
      d_block_custom: [
        ["bid", "body", "info", "format"],
        [1, "<p>Nine</p>", "Hours block", "filtered_html"],
        [2, "<p>Pages</p>", "Two", "full_html"],
        [3, "<p>Three</p>", "Three", "full_html"],
        [4, "<?php echo 1; ?>", "Four", "php_code"],
        [5, "<p>Secret</p>", "Five", "full_html"],
      ],
      d_block_role: [
        ["module", "delta", "rid"],
        ["block", "5", "2"],
        ["block", "1", "1"],
        ["block", "1", "2"],
      ],
      d_menu_links: [
        [
          "menu_name",
          "mlid",
          "plid",
          "link_path",
          "link_title",
          "hidden",
          "weight",
        ],
        ["menu-more", 1, 0, "node/2", "About", 0, 0],
        ["menu-more", 2, 1, "https://x.example", "Out", 0, 0],
        ["menu-more", 3, 0, "node/9", "Hidden", 1, 0],
      ],
      d_url_alias: [
        ["source", "alias"],
        ["node/2", "about"],
      ],
    }),
    { items: site },
  );
  const all = told(found);
  assert.deepEqual(all["port-drupal-block-1"], [
    "sidebarFirst",
    "everywhere",
    "<h2>Hours</h2>\n<p>Nine</p>",
  ]);
  assert.deepEqual(all["port-drupal-block-2"], [
    "footerPrimary",
    "page",
    "<p>Pages</p>",
  ]);
  assert.equal(
    all["port-drupal-menu-menu-more"][2],
    '<ul><li><a href="about">About</a><ul><li><a href="https://x.example/">Out</a></li></ul></li></ul>',
  );
  assert.deepEqual(why(found), {
    Three: "sometimes",
    Four: "code",
    Five: "private",
  });
  assert.ok(!/Secret|echo/.test(JSON.stringify(found)));
});

const joomla = dump("joomla", {
  jos_extensions: [["extension_id"]],
  jos_assets: [["id"]],
  jos_template_styles: [
    ["template", "client_id", "home"],
    ["cassiopeia", 0, "1"],
  ],
  jos_modules: [
    [
      "id",
      "title",
      "content",
      "ordering",
      "position",
      "publish_up",
      "publish_down",
      "published",
      "module",
      "access",
      "showtitle",
      "params",
      "client_id",
      "language",
    ],
    ...[
      [1, "Hours", "<p>Nine {loadposition x}</p>", "sidebar-left", {}],
      [2, "Foot", "", "footer", { module: "mod_menu", menu: "foot" }],
      [3, "Main", "", "menu", { module: "mod_menu", menu: "main" }],
      [4, "Members", "<p>Secret</p>", "footer", { access: 2 }],
      [5, "Over", "<p>Over</p>", "footer", { down: "2001-01-01 00:00:00" }],
      [6, "Top", "<p>Top</p>", "banner", {}],
      [7, "Not there", "<p>x</p>", "footer", {}],
      [8, "Odd", "<p>x</p>", "position-7", {}],
    ].map(([id, title, content, position, o]) => [
      id,
      title,
      content,
      id,
      position,
      null,
      o.down || null,
      1,
      o.module || "mod_custom",
      o.access || 1,
      1,
      JSON.stringify(o.menu ? { menutype: o.menu } : {}),
      0,
      "*",
    ]),
  ],
  jos_modules_menu: [
    ["moduleid", "menuid"],
    ...[1, 2, 3, 4, 5, 8].map((id) => [id, 0]),
    [6, 21],
    [7, -21],
  ],
  jos_menu: [
    [
      "id",
      "menutype",
      "title",
      "path",
      "link",
      "type",
      "published",
      "parent_id",
      "access",
      "params",
      "lft",
      "home",
      "client_id",
    ],
    [20, "main", "Home", "home", "", "component", 1, 1, 1, "{}", 1, 1, 0],
    [21, "main", "About", "about", "", "component", 1, 1, 1, "{}", 3, 0, 0],
    [
      22,
      "foot",
      "Also about",
      "also",
      "",
      "alias",
      1,
      1,
      1,
      '{"aliasoptions":"21"}',
      5,
      0,
      0,
    ],
    [23, "foot", "Staff", "staff", "", "component", 1, 22, 2, "{}", 6, 0, 0],
  ],
});
test("Joomla: modules with their pages, their level and their dates", async () => {
  const found = await read(joomla, { items: site });
  const all = told(found);
  assert.deepEqual(all, {
    "port-joomla-1": [
      "sidebarFirst",
      "everywhere",
      "<h2>Hours</h2>\n<p>Nine</p>",
    ],
    "port-joomla-2": [
      "footerPrimary",
      "everywhere",
      '<h2>Foot</h2>\n<ul><li><a href="about">Also about</a></li></ul>',
    ],
    "port-joomla-6": ["contentTop", "page", "<h2>Top</h2>\n<p>Top</p>"],
  });
  assert.deepEqual(why(found), {
    "Hours: modules": "made",
    Members: "private",
    "Not there": "sometimes",
    Odd: "place",
  });
  assert.ok(!/Secret|Staff/.test(JSON.stringify(found)));
});

test("hax port regions tells what it found, and refuses what is not a database", async () => {
  const run = (target, options = {}) =>
    runPort({ arguments: { action: "regions", target }, options }, tmp);
  const r = await run("wordpress.sql", { theme: "themes" });
  assert.equal(r.ok, true);
  assert.equal(r.data.theme, "Lake");
  assert.equal(r.data.records.length, 5);
  assert.ok(r.lines.some((l) => l.includes("-> sidebarFirst")));
  // told before there is a site, so no page is missing from it
  const d = await run("drupal.sql");
  assert.ok(!d.data.left.some((x) => x.why === "pages"));
  await assert.rejects(run(undefined), PortError);
  await assert.rejects(run("no.sql"), PortError);
  await assert.rejects(run("drupal.sql", { into: "." }), PortError);
  await assert.rejects(run("drupal.sql", { from: "http://" }), PortError);
  fs.writeFileSync(path.join(tmp, "other.sql"), "CREATE TABLE `x` (`a` int);");
  await assert.rejects(run("other.sql"), PortError);
});

test("a theme's name in a database is not a way out of the folder", async () => {
  fs.cpSync(theme, path.join(tmp, "outside"), { recursive: true });
  const sly = path.join(tmp, "sly.sql");
  fs.writeFileSync(
    sly,
    fs
      .readFileSync(wordpress, "utf8")
      .replace("'stylesheet','lake'", "'stylesheet','../outside'")
      .replace("'template','lake'", "'template','..'"),
  );
  const r = await runPort(
    {
      arguments: { action: "regions", target: sly },
      options: { theme: "themes" },
    },
    tmp,
  );
  assert.equal(r.data.theme, null);
});

test("into a site: links, pictures, once only, and after what is there", async () => {
  const dir = path.join(tmp, "my-site");
  fs.mkdirSync(path.join(dir, "files"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "site.json"),
    JSON.stringify({
      id: "site-1",
      title: "Town",
      metadata: { site: { name: "my-site" }, theme: { element: "clean-two" } },
      items: site.map((i) => ({ ...i, title: i.slug, metadata: {} })),
    }),
  );
  const asked = [];
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    "base64",
  );
  const run = (options = {}) =>
    runPort(
      {
        arguments: { action: "regions", target: "wordpress.sql" },
        options: { theme: "themes", into: "my-site", ...options },
      },
      tmp,
      {
        wait: async () => {},
        fetchFile: async (url) => {
          asked.push(url);
          return { ok: true, status: 200, type: "image/png", bytes: png };
        },
      },
    );
  const html = (id) =>
    fs.readFileSync(path.join(dir, "_config", "regions", `${id}.html`), "utf8");
  const first = await run();
  assert.equal(first.data.records.length, 5);
  assert.deepEqual(asked, [
    "https://old.example/blog/wp-content/uploads/a.png",
  ]);
  assert.deepEqual(first.data.files, { copied: 1, missed: [] });
  assert.match(
    html("port-wordpress-custom-html-2"),
    /source="files\/a[^"]*\.png"/,
  );
  assert.match(html("port-wordpress-nav-menu-2"), /href="about\/team"/);
  // changed by somebody since: a second run leaves it
  const file = path.join(dir, "_config/regions/port-wordpress-text-2.html");
  fs.writeFileSync(file, "<p>Mine</p>");
  const again = await run();
  assert.equal(again.data.kept, 5);
  assert.equal(again.data.records.length, 0);
  assert.equal(fs.readFileSync(file, "utf8"), "<p>Mine</p>");

  // a footer that came with the pages is not brought twice
  fs.rmSync(path.join(dir, "_config"), { recursive: true });
  fs.mkdirSync(path.join(dir, "_config/entities"), { recursive: true });
  const { regionStore, FOOTER_RECORD } = await import(
    "../../dist/lib/programs/blueprint.js"
  );
  const store = await regionStore(dir);
  const put = (id, region) =>
    store.put({
      id,
      title: id,
      order: 4,
      metadata: { region, visibility: "everywhere", page: null },
      content: "<p>x</p>",
    });
  await put(FOOTER_RECORD, "footerPrimary");
  await put("mine", "sidebarFirst");
  const third = await run({ files: false });
  assert.ok(
    third.data.records.every((r) => r.metadata.region === "sidebarFirst"),
  );
  assert.equal(third.data.left.filter((x) => x.why === "footer").length, 3);
  const orders = store
    .list()
    .filter((r) => r.metadata.region === "sidebarFirst")
    .map((r) => [r.id, r.order]);
  assert.deepEqual(Object.fromEntries(orders), {
    mine: 4,
    "port-wordpress-text-2": 5,
    "port-wordpress-nav-menu-2": 6,
  });
});
