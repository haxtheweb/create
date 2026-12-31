// What a WordPress plugin adds to a site and what it hooks into, read from its files.
//
// What a plugin declares (a post type, a shortcode, a setting) is short and lines up with things HAX has. Which hooks it
// uses is long: twelve well known plugins use close to two thousand different ones. So what is declared comes first.
//
// Security (scanned-plugins-untrusted): it is only read (see php.js), links in it are not followed, so nothing outside
// its folder is opened, and there is a limit on how large a file and how many files are looked at.
import * as fs from "node:fs";
import * as path from "node:path";
import { callsIn, constantsIn, tokensOf, wordsOf } from "./php.js";

const SKIP = new Set([
  "node_modules",
  "vendor",
  "vendors",
  "vendor_prefixed",
  "vendor-prefixed",
  "lib-vendor",
  "third-party",
  "libraries",
  "tests",
  "test",
  "__tests__",
  "phpunit",
  "languages",
  "bin",
]);
const FILE_BYTES = 2 * 1024 * 1024;
const MOST_FILES = 20000;

/** The files under a folder this looks at, in the same order everywhere. Links are not followed. */
export function filesOf(root, wanted = /\.(?:php|inc)$|(?:^|\/)block\.json$/) {
  const out = [];
  const walk = (dir) => {
    const entries = fs
      .readdirSync(dir, { withFileTypes: true })
      .sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const e of entries) {
      const file = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!e.name.startsWith(".") && !SKIP.has(e.name.toLowerCase()))
          walk(file);
      } else if (e.isFile() && wanted.test(file.split(path.sep).join("/"))) {
        if (out.length === MOST_FILES) return;
        out.push(file);
      }
    }
  };
  walk(root);
  return out;
}

const HEADERS = {
  name: "Plugin Name",
  version: "Version",
  license: "License",
  domain: "Text Domain",
  requires: "Requires Plugins",
};
/** What the comment at the top of a plugin's main file says, or null when the file has none. */
export function headerOf(text) {
  const top = text.slice(0, 8192);
  if (!top.includes(`${HEADERS.name}:`)) return null;
  const out = {};
  const lines = top.split("\n");
  for (const [key, label] of Object.entries(HEADERS)) {
    const line = lines.find((l) => {
      const at = l.indexOf(`${label}:`);
      // only a star, slashes and spaces may stand before it
      return at >= 0 && !/[^\s*/#<?ph]/.test(l.slice(0, at));
    });
    if (line) {
      const said = line.slice(line.indexOf(":") + 1);
      const end = said.indexOf("*/");
      out[key] = (end < 0 ? said : said.slice(0, end)).trim();
    }
  }
  return out.name ? out : null;
}
/** The main file of the plugin in a folder: the one directly in it whose first comment names a plugin. */
export function pluginIn(dir) {
  const files = fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith(".php"))
    .map((e) => e.name)
    .sort((a, b) => (a < b ? -1 : 1));
  for (const name of files) {
    const header = headerOf(read(path.join(dir, name)) || "");
    if (header) return { file: name, ...header };
  }
  return null;
}
/** A file's text, or null when it is larger than any plugin writes by hand. */
export function read(file) {
  // one open file for the size and the words, so it cannot become another one in between
  const handle = fs.openSync(file, "r");
  try {
    return fs.fstatSync(handle).size > FILE_BYTES
      ? null
      : fs.readFileSync(handle, "utf8");
  } finally {
    fs.closeSync(handle);
  }
}

/** Calls that declare something: what kind it is, and which argument names it (null: it is only counted). */
const DECLARES = {
  register_post_type: ["postType", 0],
  register_taxonomy: ["taxonomy", 0],
  add_shortcode: ["shortcode", 0],
  register_block_type: ["block", 0],
  register_block_type_from_metadata: ["block", 0],
  register_block_pattern: ["blockPattern", 0],
  register_rest_route: ["restRoute", [0, 1]],
  register_setting: ["setting", 1],
  add_option: ["setting", 0],
  wp_schedule_event: ["schedule", 2],
  as_schedule_recurring_action: ["schedule", 2],
  as_schedule_cron_action: ["schedule", 2],
  wp_register_ability: ["ability", 0],
  add_menu_page: ["adminScreen", 3],
  add_submenu_page: ["adminScreen", 4],
  add_options_page: ["adminScreen", 3],
  add_management_page: ["adminScreen", 3],
  add_meta_box: ["metaBox", 0],
  register_post_meta: ["field", 1],
  register_term_meta: ["field", 1],
  register_meta: ["field", 1],
  register_widget: ["widget", 0],
  register_sidebar: ["region", null],
  register_nav_menu: ["menu", 0],
  register_nav_menus: ["menu", null],
  add_role: ["role", 0],
  wp_add_dashboard_widget: ["dashboardWidget", 0],
  add_image_size: ["imageSize", 0],
  register_post_status: ["postStatus", 0],
  add_rewrite_rule: ["address", 0],
  add_rewrite_endpoint: ["address", 0],
  add_feed: ["feed", 0],
  "WP_CLI::add_command": ["cliCommand", 0],
};
/** Calls that say what a plugin needs to be allowed to do, by the name of the HAX capability. */
const NEEDS = {
  wp_mail: "mail:send",
  wp_remote_get: "network:egress",
  wp_remote_post: "network:egress",
  wp_remote_request: "network:egress",
  wp_safe_remote_get: "network:egress",
  wp_safe_remote_post: "network:egress",
  wp_safe_remote_request: "network:egress",
  wp_insert_post: "items:write",
  wp_update_post: "items:write",
  wp_handle_upload: "files:write",
  media_handle_upload: "files:write",
  wp_create_user: "users:full",
  wp_insert_user: "users:full",
  exec: "exec:run",
  shell_exec: "exec:run",
  proc_open: "exec:run",
};
const LISTENS = new Set(["add_action", "add_filter"]);
const FIRES = new Set([
  "do_action",
  "do_action_ref_array",
  "do_action_deprecated",
  "apply_filters",
  "apply_filters_ref_array",
  "apply_filters_deprecated",
]);

// words WordPress starts its own hooks with, so they say nothing about whose a hook is
const COMMON = new Set(
  "add admin after archive before block comment create customize default delete edit embed get load login option page plugin post pre register rest save single template the theme update upload user widget".split(
    " ",
  ),
);

const TABLE = /create\s+table\s+(?:if\s+not\s+exists\s+)?([^\s(]+)/gi;
const COLUMN_TYPES = [
  [/^(?:tinyint\(1\)|bool)/i, "boolean"],
  [/int|^serial/i, "integer"],
  [/^(?:decimal|float|double|numeric|real)/i, "number"],
];
/** The tables made by the SQL in a string, without the prefix that is only known when it runs, with their columns. */
export function tablesIn(text) {
  const out = [];
  for (const m of text.matchAll(TABLE)) {
    const name = m[1]
      .replace(/\{?\$[A-Za-z_>-]*\}?/g, "")
      .replace(/[`"'{}]/g, "");
    const from = text.indexOf("(", m.index + m[0].length);
    out.push({
      name: /^\w+$/.test(name) ? name : null,
      fields: from < 0 ? [] : columnsIn(text, from + 1),
    });
  }
  return out;
}
/** The columns named from `from` to the bracket that closes the list. */
function columnsIn(text, from) {
  const parts = [""];
  let depth = 1;
  for (let i = from; i < text.length && depth; i++) {
    if (text[i] === "(") depth++;
    if (text[i] === ")") depth--;
    if (text[i] === "," && depth === 1) parts.push("");
    else if (depth) parts[parts.length - 1] += text[i];
  }
  const fields = [];
  for (const part of parts) {
    const [name, type] = part
      .trim()
      // `name`TEXT is as good to MySQL as `name` TEXT
      .replace(/`([^`]*)`/g, "$1 ")
      .split(/\s+/);
    if (
      !type ||
      !/^[a-z]\w*$/i.test(name) ||
      // in quotes it is a name: Joomla keeps the rest of an article in `fulltext`
      (!/^\s*[`"]/.test(part) &&
        /^(?:primary|unique|key|index|constraint|fulltext|foreign|spatial|check)$/i.test(
          name,
        ))
    )
      continue;
    const known = COLUMN_TYPES.find(([test]) => test.test(type));
    fields.push({ name, type: known ? known[1] : "string" });
  }
  return fields;
}

/** Whether what is given to register_post_type says that visitors may see it. WordPress takes no answer for a no. */
function isPublic(arg) {
  return (arg || []).some(
    (token, i) =>
      token.t === "s" &&
      token.v === "public" &&
      arg[i + 2] &&
      arg[i + 2].t === "w" &&
      arg[i + 2].v.toLowerCase() === "true",
  );
}

/** The type an array of arguments gives a value, when it is one a HAX field has. */
function typeIn(arg) {
  const list = arg || [];
  const at = list.findIndex((token) => token.t === "s" && token.v === "type");
  const type = at < 0 ? null : list[at + 2];
  return type && /^(?:integer|number|boolean)$/.test(type.v)
    ? type.v
    : "string";
}

export const listOf = (counted) =>
  [...counted.entries()]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .map(([name, uses]) => ({ name, uses }));
export const bump = (map, key, n = 1) => map.set(key, (map.get(key) || 0) + n);

/** Whether a name with "*" in it can be the other one. */
export function sameHook(pattern, name) {
  if (pattern === name) return true;
  if (!pattern.includes("*")) return false;
  const parts = pattern.split("*");
  const last = parts.length - 1;
  if (!name.startsWith(parts[0])) return false;
  let at = parts[0].length;
  for (let i = 1; i < last; i++) {
    const found = name.indexOf(parts[i], at);
    if (found < 0) return false;
    at = found + parts[i].length;
  }
  return name.length - parts[last].length >= at && name.endsWith(parts[last]);
}

/**
 * Read the plugin in a folder: what it is, what it declares by kind, the hooks it uses that something else fires, how many
 * it fires itself, and what it needs to be allowed. Nothing here says what any of it means for HAX: see answer.js.
 * `isPlatforms` says whether a hook is the platform's: a plugin that also fires "the_content" does not own it.
 */
export function scanPlugin(dir, { isPlatforms = () => false } = {}) {
  const plugin = pluginIn(dir) || {};
  const files = [];
  const known = new Map();
  let large = 0;
  const declares = {};
  const add = (kind, name) => {
    declares[kind] = declares[kind] || { names: new Set(), unnamed: 0 };
    if (name) declares[kind].names.add(name);
    else declares[kind].unnamed++;
  };
  for (const file of filesOf(dir)) {
    const text = read(file);
    if (text === null) {
      large++;
      continue;
    }
    if (file.endsWith("block.json")) {
      try {
        const block = JSON.parse(text);
        if (typeof block.name === "string") add("block", block.name);
      } catch {
        // not a block WordPress could read either
      }
      continue;
    }
    const tokens = tokensOf(text);
    files.push(tokens);
    // two values for one name: neither can be told from the other here
    for (const c of constantsIn(tokens))
      for (const key of c.of ? [`${c.of}::${c.name}`, `::${c.name}`] : [c.name])
        known.set(
          key,
          known.has(key) && known.get(key) !== c.value ? null : c.value,
        );
  }
  const constantOf = (of, name) => {
    // self:: and static:: are looked up by the constant's name alone, when only one class has it
    const value = of
      ? known.get(`${of}::${name}`) ?? known.get(`::${name}`)
      : known.get(name);
    return value ?? undefined;
  };

  // the records a plugin keeps, with the fields it says they have
  const content = new Map();
  const heard = new Map();
  const fired = new Set();
  const needs = new Set();
  const fields = [];
  let unknownHooks = 0;
  let sql = 0;
  for (const tokens of files) {
    for (const { name, args } of callsIn(tokens)) {
      if (LISTENS.has(name)) {
        const hook = wordsOf(args[0], constantOf);
        if (hook) bump(heard, hook);
        else unknownHooks++;
      } else if (FIRES.has(name)) {
        const hook = wordsOf(args[0], constantOf);
        if (hook) fired.add(hook);
      } else if (name.startsWith("$wpdb->")) sql++;
      else if (Object.hasOwn(DECLARES, name)) {
        const [kind, at] = DECLARES[name];
        const names = [at ?? []]
          .flat()
          .map((n) => wordsOf(args[n], constantOf));
        // a block given as a folder is named in that folder's block.json
        const said = names.length && names.every(Boolean) ? names : [];
        if (kind === "block" && !/^[\w*-]+\/[\w*-]+$/.test(said[0] || ""))
          continue;
        add(kind, said.map((n) => n.replace(/^\/|\/$/g, "")).join("/"));
        if (kind === "postType" && said.length && !said[0].includes("*"))
          content.set(said[0], {
            name: said[0],
            source: "postType",
            public: isPublic(args[1]),
            // every post has these; a type that shows no editor keeps them empty
            fields: [
              { name: "post_content", as: "content", type: "string" },
              { name: "post_date_gmt", as: "date", type: "string" },
            ],
          });
        const of =
          kind === "field" && /^register_(?:post_)?meta$/.test(name)
            ? wordsOf(args[0], constantOf)
            : null;
        if (of && said.length) fields.push([of, said[0], typeIn(args[2])]);
      } else if (Object.hasOwn(NEEDS, name)) needs.add(NEEDS[name]);
    }
    for (const token of tokens)
      if (token.t === "s" && token.v.length > 12)
        for (const table of tablesIn(token.v)) {
          add("table", table.name);
          if (table.name)
            content.set(table.name, {
              ...table,
              source: "table",
              public: false,
            });
        }
  }

  for (const [of, name, type] of fields) {
    const record = content.get(of);
    if (
      record &&
      !name.includes("*") &&
      !record.fields.some((f) => f.name === name)
    )
      record.fields.push({ name, type });
  }

  // "*_saved" would claim half the hooks there are, so a pattern has to start with a name
  const patterns = [...fired].filter((f) => /^[^*]{4,}\*/.test(f));
  // the word it starts its own hooks with: "tec_" when it fires many that start so
  const starts = new Map();
  for (const f of fired) {
    const word = /^[a-z0-9]{3,}(?=[_/-])/.exec(f);
    if (word && !COMMON.has(word[0])) bump(starts, word[0]);
  }
  const family = [...starts].filter(([, n]) => n >= 5).map(([word]) => word);
  const isFamily = (hook) =>
    family.some((w) => hook.startsWith(w) && /[_/-]/.test(hook[w.length]));
  const outside = new Map();
  let own = 0;
  for (const [hook, uses] of heard) {
    if (
      !isPlatforms(hook) &&
      (fired.has(hook) ||
        isFamily(hook) ||
        patterns.some((p) => sameHook(p, hook)))
    )
      own += uses;
    else outside.set(hook, uses);
  }
  const requires = (plugin.requires || "")
    .split(",")
    .map((r) => r.trim())
    .filter(Boolean);
  return {
    slug: path.basename(path.resolve(dir)),
    name: plugin.name || path.basename(path.resolve(dir)),
    ...(plugin.version ? { version: plugin.version } : {}),
    ...(plugin.license ? { license: plugin.license } : {}),
    ...(plugin.domain ? { domain: plugin.domain } : {}),
    ...(requires.length ? { requires } : {}),
    files: files.length,
    ...(large ? { tooLarge: large } : {}),
    declares: Object.fromEntries(
      Object.keys(declares)
        .sort()
        .map((kind) => [
          kind,
          {
            names: [...declares[kind].names].sort(),
            ...(declares[kind].unnamed
              ? { unnamed: declares[kind].unnamed }
              : {}),
          },
        ]),
    ),
    content: [...content.values()].sort((a, b) => (a.name < b.name ? -1 : 1)),
    needs: [...needs].sort(),
    database: sql,
    hooks: { outside: listOf(outside), own, unknown: unknownHooks },
  };
}
