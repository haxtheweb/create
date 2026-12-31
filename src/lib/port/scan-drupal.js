// What a Drupal module adds to a site and what it hooks into, read from its files. The result has the shape scan.js gives
// for a WordPress plugin, so the rest of `hax port` takes either.
//
// A Drupal module says most of what it adds in YAML (routes, permissions, settings, content types and their fields) and in
// where a class is kept (src/Plugin/Block). Its hooks are functions named after it, methods marked #[Hook], or answers to
// events. Drupal 7 modules, with an .info file, are read for their hooks, tables and settings.
//
// Security (scanned-plugins-untrusted): as in scan.js. YAML is read as data; a tag in it makes nothing but its own value.
import * as fs from "node:fs";
import * as path from "node:path";
import yaml from "js-yaml";
import {
  callsIn,
  closeOf,
  constantsIn,
  functionsIn,
  tokensOf,
  wordsOf,
} from "./php.js";
import { bump, filesOf, listOf, read, sameHook } from "./scan.js";

const WANTED = /\.(?:php|inc|module|install|profile|theme|info|yml)$/;
const CODE = /\.(?:php|inc|module|install|profile|theme)$/;

// Drupal's own YAML has tags such as !tagged_iterator; what they stand for does not matter here
const SCHEMA = yaml.DEFAULT_SCHEMA.extend(
  ["scalar", "sequence", "mapping"].map(
    (kind) =>
      new yaml.Type("!", { kind, multi: true, construct: (data) => data }),
  ),
);
/** A YAML file as an object, or an empty one when it cannot be read as such. */
function data(text) {
  try {
    const value = yaml.load(text, { schema: SCHEMA });
    return isObject(value) ? value : {};
  } catch {
    return {};
  }
}
const isObject = (v) =>
  v !== null && typeof v === "object" && !Array.isArray(v);

/** A Drupal 7 .info file: lines of name = value. */
function info(text) {
  const out = {};
  for (const line of text.split("\n")) {
    const at = line.indexOf("=");
    if (at > 0 && !line.trim().startsWith(";"))
      out[line.slice(0, at).trim()] = line
        .slice(at + 1)
        .trim()
        .replace(/^["']|["']$/g, "");
  }
  return out;
}

/** The module in a folder: the .info.yml or .info directly in it, or null. */
export function moduleIn(dir) {
  const names = fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && /\.info(?:\.yml)?$/.test(e.name))
    .map((e) => e.name)
    .sort((a, b) => (a < b ? -1 : 1));
  // a folder's own module goes before another one beside it
  const own = names.find((n) => n.startsWith(`${path.basename(dir)}.info`));
  for (const name of own ? [own, ...names] : names) {
    const text = read(path.join(dir, name)) || "";
    const said = name.endsWith(".yml") ? data(text) : info(text);
    if (typeof said.name === "string")
      return {
        file: name,
        machine: name.slice(0, name.indexOf(".info")),
        name: said.name,
        ...(said.version ? { version: String(said.version) } : {}),
        type: said.type || "module",
        requires: Array.isArray(said.dependencies)
          ? said.dependencies.map(
              (d) => String(d).split(":").pop().split(" ")[0],
            )
          : [],
      };
  }
  return null;
}

/** What a folder under src/Plugin holds. What is not here belongs to another module's kind of plugin. */
const PLUGINS = {
  Block: "block",
  "Field/FieldFormatter": "formatter",
  "Field/FieldType": "fieldType",
  "Field/FieldWidget": "fieldWidget",
  Filter: "textFilter",
  QueueWorker: "queue",
  Action: "bulkAction",
  Condition: "condition",
  "rest/resource": "restRoute",
  "Validation/Constraint": "check",
  EntityReferenceSelection: "fieldWidget",
  CKEditorPlugin: "editorButton",
  CKEditor5Plugin: "editorButton",
  Layout: "blockPattern",
  Mail: "mail",
  ImageEffect: "imageSize",
  Derivative: null,
  Menu: null,
};
const PLUGIN_GROUPS = { views: "viewsPart", migrate: "migration" };

/** What a file in config/install is, by how its name starts: the kind, and the part of the name to keep. */
const CONFIG = [
  ["node.type.", "postType"],
  ["taxonomy.vocabulary.", "taxonomy"],
  ["paragraphs.paragraphs_type.", "block"],
  ["block_content.type.", "block"],
  ["media.type.", "mediaType"],
  ["views.view.", "view"],
  ["image.style.", "imageSize"],
  ["responsive_image.styles.", "imageSize"],
  ["user.role.", "role"],
  ["system.menu.", "menu"],
  ["workflows.workflow.", "postStatus"],
  ["webform.webform.", "form"],
  ["contact.form.", "form"],
  ["rest.resource.", "restRoute"],
  ["pathauto.pattern.", "address"],
  ["system.action.", "bulkAction"],
  ["migrate_plus.migration.", "migration"],
  ["search_api.", "searchIndex"],
  ["facets.", "searchIndex"],
];
/** Set up for screens and parts of Drupal that HAX has no use for. */
const PLUMBING =
  /^(?:core\.|field\.|editor\.|filter\.|language\.|block\.block\.|entity_browser\.|embed\.|field_group\.|metatag\.|linkit\.|simple_sitemap\.|scheduled_transitions\.)/;

const FIELD_TYPES = [
  [/^(?:boolean)$/, "boolean"],
  [/^(?:integer|timestamp|created|changed|serial|int)$/, "integer"],
  [/^(?:decimal|float|numeric)$/, "number"],
];
const fieldType = (type) => {
  const known = FIELD_TYPES.find(([test]) => test.test(type));
  return known ? known[1] : "string";
};

/** The kind of record a field points at, or undefined when it holds a value of its own. */
function refers(said) {
  if (/^(?:image|file)$/.test(said.field_type)) return "file";
  const handler = isObject(said.settings) ? said.settings.handler : null;
  const of = typeof handler === "string" ? handler.split(":").pop() : null;
  if (!/^entity_reference/.test(said.field_type || "") || !of) return undefined;
  // a list picked by a view names the view, not the kind
  return /^(?:node|taxonomy_term|media|user|file)$/.test(of) ? of : "other";
}

const FIRES = {
  "->invokeAll": "",
  "->invokeAllWith": "",
  "->invoke": "",
  "->hasImplementations": "",
  "->alter": "_alter",
  "->alterDeprecated": "_alter",
  module_invoke_all: "",
  module_implements: "",
  drupal_alter: "_alter",
};
const NEEDS = {
  drupal_mail: "mail:send",
  drupal_http_request: "network:egress",
  "->httpClient": "network:egress",
  "Drupal::httpClient": "network:egress",
  file_save_upload: "files:write",
  file_save_data: "files:write",
  "Node::create": "items:write",
  node_save: "items:write",
  "User::create": "users:full",
  user_save: "users:full",
  exec: "exec:run",
  shell_exec: "exec:run",
  proc_open: "exec:run",
};
const SERVICES = {
  "plugin.manager.mail": "mail:send",
  http_client: "network:egress",
};
const DATABASE =
  /^->(?:select|insert|update|delete|merge|upsert|query|truncate)$/;
const DATABASE_7 =
  /^db_(?:select|insert|update|delete|merge|query|query_range)$/;

/** The names after "Implements hook_" in a file's comments, with the parts written in capitals as "*". */
function saidHooks(text) {
  const out = new Set();
  for (const m of text.matchAll(/Implements\s+hook_(\w+)/g))
    out.add(m[1].replace(/[A-Z][A-Z0-9_]*[A-Z0-9]|[A-Z]/g, "*"));
  return out;
}

/**
 * Read the module in a folder, with the modules inside it. `isPlatforms` says whether a hook is one the platform is known
 * to have: a function "event_mail" of the module "event" is hook_mail only if there is such a hook. `named` leaves out the
 * patterns that start with a star, which half of all functions fit.
 */
export function scanModule(dir, { isPlatforms = () => false } = {}) {
  const module = moduleIn(dir) || {};
  const machines = new Set();
  const known = new Map();
  const code = [];
  const configs = [];
  const declares = {};
  const content = new Map();
  let large = 0;
  const add = (kind, name) => {
    declares[kind] = declares[kind] || { names: new Set(), unnamed: 0 };
    if (name) declares[kind].names.add(name);
    else declares[kind].unnamed++;
  };
  const record = (name, source, isPublic) => {
    if (!content.has(name))
      content.set(name, { name, source, public: isPublic, fields: [] });
    return content.get(name);
  };
  const heard = new Map();
  const needs = new Set();
  const labels = new Map();

  for (const file of filesOf(dir, WANTED)) {
    const rel = path.relative(dir, file).split(path.sep).join("/");
    const name = path.basename(file);
    const text = read(file);
    if (text === null) {
      large++;
      continue;
    }
    if (CODE.test(name)) {
      if (name.endsWith(".tpl.php") || name.endsWith(".api.php")) continue;
      const tokens = tokensOf(text);
      code.push({ rel, tokens, said: saidHooks(text), text });
      for (const c of constantsIn(tokens)) {
        const key = c.of ? `${c.of}::${c.name}` : c.name;
        known.set(
          key,
          known.has(key) && known.get(key) !== c.value ? null : c.value,
        );
      }
      continue;
    }
    if (/\.info(?:\.yml)?$/.test(name)) {
      machines.add(name.slice(0, name.indexOf(".info")));
      continue;
    }
    if (/(?:^|\/)config\/(?:install|optional|sync)\//.test(rel)) {
      configs.push([name.slice(0, -4), data(text)]);
      continue;
    }
    if (name.endsWith(".routing.yml")) {
      for (const [id, route] of Object.entries(data(text))) {
        if (!isObject(route) || typeof route.path !== "string") continue;
        const defaults = isObject(route.defaults) ? route.defaults : {};
        add(
          route.path.startsWith("/admin") ||
            defaults._form ||
            defaults._entity_form
            ? "adminScreen"
            : "restRoute",
          id,
        );
      }
    } else if (name.endsWith(".permissions.yml"))
      for (const id of Object.keys(data(text)))
        add("permission", id === "permission_callbacks" ? null : id);
    else if (name.endsWith(".schema.yml"))
      for (const [id, entry] of Object.entries(data(text))) {
        if (isObject(entry) && entry.type === "config_object")
          for (const key of Object.keys(
            isObject(entry.mapping) ? entry.mapping : {},
          ))
            add("setting", `${id}.${key}`);
      }
    else if (name.endsWith(".services.yml")) {
      const services = data(text).services;
      for (const service of Object.values(isObject(services) ? services : {}))
        for (const tag of isObject(service) && Array.isArray(service.tags)
          ? service.tags
          : []) {
          const said = typeof tag === "string" ? tag : tag && tag.name;
          if (typeof said === "string" && said !== "event_subscriber")
            bump(heard, `tag:${said}`);
        }
    } else if (name.endsWith(".component.yml"))
      add("block", name.slice(0, -".component.yml".length));
  }

  // fields come after the types they are on, whatever order the files are in
  for (const [id] of configs) {
    const found = CONFIG.find(([start]) => id.startsWith(start));
    if (found) {
      const name = id.slice(found[0].length);
      add(found[1], name);
      if (found[1] === "postType") record(name, "postType", true);
    } else if (
      ![...machines].some((m) => id.startsWith(`${m}.`)) &&
      !PLUMBING.test(id)
    )
      add("otherConfig", id);
  }
  for (const [id, said] of configs) {
    if (!id.startsWith("field.field.")) continue;
    const [entity, bundle, ...rest] = id
      .slice("field.field.".length)
      .split(".");
    const name = rest.join(".");
    if (!name) continue;
    add("field", `${entity}.${bundle}.${name}`);
    const of = entity === "node" ? content.get(bundle) : null;
    if (of)
      of.fields.push({
        name,
        type: fieldType(said.field_type),
        ...(refers(said) ? { refers: refers(said) } : {}),
        ...(typeof said.label === "string" ? { label: said.label } : {}),
        ...(said.required === true ? { required: true } : {}),
      });
  }
  for (const [id, said] of configs)
    if (id.startsWith("node.type.") && typeof said.name === "string")
      labels.set(id.slice("node.type.".length), said.name);
  for (const [name, label] of labels) content.get(name).label = label;

  const constantOf = (of, name) =>
    known.get(of ? `${of}::${name}` : name) ?? undefined;
  const fired = new Set();
  const classes = new Set(code.map((c) => path.basename(c.rel, ".php")));
  let unknownHooks = 0;
  let sql = 0;
  for (const { rel, tokens, said, text } of code) {
    const inPlugin = /(?:^|\/)src\/Plugin\/(.+)\/([^/]+)\.php$/.exec(rel);
    if (inPlugin && !/(?:Base|Interface|Trait|Deriver)$/.test(inPlugin[2])) {
      const [, kind, name] = inPlugin;
      const group = PLUGIN_GROUPS[kind.split("/")[0]];
      const of = Object.keys(PLUGINS).find(
        (k) => kind === k || kind.startsWith(`${k}/`),
      );
      const found = group || (of === undefined ? "pluginType" : PLUGINS[of]);
      if (found) add(found, found === "pluginType" ? `${kind}/${name}` : name);
    }
    if (/(?:^|\/)src\/Entity\/[^/]+\.php$/.test(rel)) {
      const type =
        /(?:@|#\[\s*)(Content|Config)EntityType\s*\([\s*]*id\s*[=:]\s*["']([\w-]+)["']/.exec(
          text.slice(0, 20000),
        );
      if (type) {
        const isContent = type[1] === "Content";
        add(isContent ? "contentEntity" : "configEntity", type[2]);
        const of = record(
          type[2],
          isContent ? "contentEntity" : "configEntity",
          false,
        );
        if (isContent) of.fields.push(...baseFieldsIn(tokens));
      }
    }
    if (rel.endsWith(".install"))
      for (const table of schemaIn(tokens)) {
        add("table", table.name);
        record(table.name, "table", false).fields = table.fields;
      }
    for (const m of text.matchAll(/@command\s+([\w:-]+)/g))
      add("cliCommand", m[1]);

    for (const { name, old } of functionsIn(tokens)) {
      if (old) continue;
      const machine = [...machines]
        .filter((m) => name.startsWith(`${m}_`))
        .sort((a, b) => b.length - a.length)[0];
      if (!machine) continue;
      const hook = name.slice(machine.length + 1);
      if (isPlatforms(hook, { named: true })) bump(heard, hook);
      else {
        const as = [...said].find((s) => sameHook(s, hook));
        if (as) bump(heard, as.includes("*") ? as : hook);
      }
    }
    for (const { name, args, at } of callsIn(tokens)) {
      if (name === "Hook") {
        const hook = wordsOf(unnamed(args[0]), constantOf);
        if (hook) bump(heard, hook);
        else unknownHooks++;
      } else if (
        name === "Command" &&
        tokens[at - 1] &&
        /[[,]/.test(tokens[at - 1].v)
      ) {
        add("cliCommand", wordsOf(unnamed(args[0]), constantOf));
      } else if (Object.hasOwn(FIRES, name)) {
        for (const hook of hooksGiven(args[0], constantOf))
          fired.add(`${hook}${FIRES[name]}`);
      } else if (Object.hasOwn(NEEDS, name)) needs.add(NEEDS[name]);
      else if (
        DATABASE_7.test(name) ||
        (DATABASE.test(name) && onDatabase(tokens, at))
      )
        sql++;
      else if (name === "variable_get")
        add("setting", wordsOf(args[0], constantOf));
    }
    for (const event of eventsIn(tokens)) {
      if (!classes.has(event.slice(0, event.indexOf("::"))))
        bump(heard, `event:${event}`);
    }
    for (const token of tokens)
      if (token.t === "s" && Object.hasOwn(SERVICES, token.v))
        needs.add(SERVICES[token.v]);
  }

  const patterns = [...fired].filter((f) => /^[^*]{4,}\*/.test(f));
  const outside = new Map();
  let own = 0;
  for (const [hook, uses] of heard) {
    if (
      !isPlatforms(hook) &&
      (fired.has(hook) ||
        patterns.some((p) => sameHook(p, hook)) ||
        [...machines].some(
          (m) => hook.startsWith(`${m}_`) || hook.startsWith(`tag:${m}`),
        ))
    )
      own += uses;
    else outside.set(hook, uses);
  }
  const requires = (module.requires || []).filter((r) => r && !machines.has(r));
  return {
    slug: module.machine || path.basename(path.resolve(dir)),
    name: module.name || path.basename(path.resolve(dir)),
    ...(module.version ? { version: module.version } : {}),
    ...(requires.length ? { requires } : {}),
    files: code.length,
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

/** An argument without the name it is given by: `name: "x"` is "x". */
function unnamed(arg) {
  return arg &&
    arg.length > 2 &&
    arg[0].t === "w" &&
    arg[1].t === "p" &&
    arg[1].v === ":"
    ? arg.slice(2)
    : arg;
}

/** The hooks a call fires: one name, or a list of them. */
function hooksGiven(arg, constantOf) {
  if (!arg || !arg.length) return [];
  if (arg[0].t === "p" && arg[0].v === "[")
    return arg.filter((x) => x.t === "s" && x.open < 0).map((x) => x.v);
  const one = wordsOf(arg, constantOf);
  return one ? [one] : [];
}

/** Whether the method at `at` is called on a database connection, by what it is called. */
function onDatabase(tokens, at) {
  const of = tokens[at - 2];
  if (!of) return false;
  if (of.t === "w" || of.t === "v")
    return /^(?:database|connection|db)$/i.test(of.v);
  // \Drupal::database()->select()
  const back = tokens[at - 4];
  return (
    of.v === ")" &&
    Boolean(back) &&
    back.t === "w" &&
    /^(?:database|getConnection)$/.test(back.v)
  );
}

/** The events a subscriber listens to, as "Class::NAME" or the name in quotes. */
function eventsIn(tokens) {
  const out = [];
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].t !== "w" || tokens[i].v !== "getSubscribedEvents") continue;
    let from = i;
    while (
      from < tokens.length &&
      tokens[from].v !== "{" &&
      tokens[from].v !== ";"
    )
      from++;
    if (!tokens[from] || tokens[from].v !== "{") continue;
    const end = closeOf(tokens, from);
    for (let k = from; k < Math.min(end, tokens.length - 1); k++) {
      const [a, b, c, d] = [
        tokens[k],
        tokens[k + 1],
        tokens[k + 2],
        tokens[k + 3],
      ];
      if (
        a.t === "w" &&
        b.v === "::" &&
        c &&
        c.t === "w" &&
        d &&
        (d.v === "]" || d.v === "=>") &&
        !/^(?:self|static|parent)$/.test(a.v)
      )
        out.push(`${a.v.slice(a.v.lastIndexOf("\\") + 1)}::${c.v}`);
      // $events['name'][] = and 'name' => 'method'
      if (
        a.t === "s" &&
        /^[a-z]\w*\.[\w.]+$/.test(a.v) &&
        ((b.v === "]" && c && c.v !== ";" && c.v !== ",") || b.v === "=>")
      )
        out.push(`::${a.v}`);
    }
    i = end;
  }
  return out;
}

/** The fields a content entity gives itself: $fields['name'] = BaseFieldDefinition::create('string'). */
function baseFieldsIn(tokens) {
  const out = [];
  for (let i = 0; i < tokens.length - 9; i++) {
    const [v, open, name, close, set, of, dots, create, bracket, type] =
      tokens.slice(i, i + 10);
    if (
      v.t === "v" &&
      v.v === "fields" &&
      open.v === "[" &&
      name.t === "s" &&
      close.v === "]" &&
      set.v === "=" &&
      of.t === "w" &&
      of.v.endsWith("BaseFieldDefinition") &&
      dots.v === "::" &&
      create.v === "create" &&
      bracket.v === "(" &&
      type.t === "s" &&
      !out.some((f) => f.name === name.v)
    )
      out.push({ name: name.v, type: fieldType(type.v) });
  }
  return out;
}

/** The tables in hook_schema: $schema['table'] = ['fields' => ['column' => ['type' => 'int']]]. */
function schemaIn(tokens) {
  const out = [];
  for (let i = 0; i < tokens.length - 6; i++) {
    const [v, open, name, close, set, list] = tokens.slice(i, i + 6);
    if (
      v.t !== "v" ||
      v.v !== "schema" ||
      open.v !== "[" ||
      name.t !== "s" ||
      close.v !== "]" ||
      set.v !== "=" ||
      !(list.v === "[" || list.v === "array")
    )
      continue;
    const from = list.v === "[" ? i + 5 : i + 6;
    const table = entriesOf(tokens, from);
    const fields = [];
    if (table.has("fields"))
      for (const [column, at] of entriesOf(
        tokens,
        listAt(tokens, table.get("fields")),
      )) {
        const type = entriesOf(tokens, listAt(tokens, at)).get("type");
        fields.push({
          name: column,
          type: fieldType(
            type !== undefined && tokens[type].t === "s" ? tokens[type].v : "",
          ),
        });
      }
    out.push({ name: name.v, fields });
  }
  return out;
}
const listAt = (tokens, at) =>
  tokens[at] && tokens[at].v === "array" ? at + 1 : at;
/** The keys directly in the list whose bracket is at `from`, each with the token its value starts at. */
function entriesOf(tokens, from) {
  const out = new Map();
  const end = closeOf(tokens, from);
  for (let i = from + 1; i < end; i++) {
    const token = tokens[i];
    if (
      token.t === "p" &&
      (token.v === "[" || token.v === "(" || token.v === "{")
    )
      i = closeOf(tokens, i);
    else if (token.t === "s" && tokens[i + 1] && tokens[i + 1].v === "=>") {
      out.set(token.v, i + 2);
      i++;
    }
  }
  return out;
}
