// What a Joomla extension adds to a site and what it listens to, read from its files, in the shape scan.js gives.
//
// Joomla extensions describe themselves in XML: what each is, its settings, its menus and who may do what. Tables are in
// SQL files. A plugin's group (editors-xtd, task, finder) says what it is for, and what it listens to are methods named
// after an event, or a list of them.
//
// Security (scanned-plugins-untrusted): as in scan.js; for the XML see xml.js.
import * as fs from "node:fs";
import * as path from "node:path";
import { constantsIn, tokensOf, callsIn, wordsOf } from "./php.js";
import { Found, firedIn, methodsIn, subscribedIn } from "./events.js";
import { filesOf, read, tablesIn } from "./scan.js";
import { tagsIn } from "./xml.js";
import joomla from "./joomla.map.json" with { type: "json" };

const WANTED = /\.(?:php|xml|sql)$/;
/** SQL that is not how MySQL's tables are made: updates, other databases, example data. */
const OTHER_SQL =
  /(?:^|\/)(?:updates?|uninstall\w*|postgres\w*|sqlsrv|sqlazure|sqlite)(?:\/|\.)|(?:uninstall|postgres\w*|sqlsrv|sqlazure|update)[^/]*\.(?:sql|xml)$/i;

/** What an extension's first tag says it is, or null when the file is no manifest. */
function manifestOf(file) {
  const text = read(file);
  if (text === null || !/<(?:extension|install|mosinstall)\b/.test(text))
    return null;
  const tags = tagsIn(text);
  const [root] = tags;
  if (!root || !/^(?:extension|install|mosinstall)$/.test(root.name))
    return null;
  const { type } = root.attrs;
  if (
    !/^(?:component|module|plugin|template|package|library|file|language)$/.test(
      type || "",
    )
  )
    return null;
  const said = (name) => {
    const tag = tags.find((t) => t.name === name && t.path.length === 1);
    return tag ? tag.text.trim() : "";
  };
  const own = path.basename(file, ".xml").replace(/\.j\d+$/, "");
  // a module or plugin names itself on its main file
  const marked = tags
    .map((t) => t.attrs[type])
    .find((v) => v && /^[\w-]+$/.test(v));
  const element = (
    said("element") ||
    (type === "package" ? said("packagename") : "") ||
    (["module", "plugin"].includes(type) ? marked || "" : "") ||
    (/^(?:_|manifest$|install$)/.test(own) ? said("name") : own)
  )
    .toLowerCase()
    .replace(/[^\w-]+/g, "")
    .replace(/^(?:com|mod|pkg|tpl)_/, "");
  const name = said("name");
  return {
    type,
    group: (root.attrs.group || "").toLowerCase(),
    client: (root.attrs.client || "").toLowerCase(),
    element,
    // a name is often a word to look up in a language file
    name:
      name && !/^[A-Z0-9_]+$/.test(name) && !/^(?:com|plg|mod|pkg)_/.test(name)
        ? name
        : element,
    version: said("version"),
    dir: path.dirname(file),
    tags,
  };
}

const manifestsIn = (dir) => {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.endsWith(".xml"))
      .map((e) => e.name)
      .sort((a, b) => (a < b ? -1 : 1))
      .map((name) => manifestOf(path.join(dir, name)))
      .filter(Boolean);
  } catch {
    return [];
  }
};
const ORDER = [
  "component",
  "package",
  "plugin",
  "module",
  "template",
  "library",
];
const first = (list) =>
  [...list].sort((a, b) => ORDER.indexOf(a.type) - ORDER.indexOf(b.type))[0];
/** Folders that hold a component in a repository or a package, rather than beside it. */
const DEEP = 5;
const PASSED =
  /^(?:\..*|node_modules|vendor|tests?|docs?|build|media|language|languages|libraries)$/i;

/**
 * The extension in a folder: one with its manifest directly in it, or the only component a few folders down (or the one
 * the others there add to), with the modules and plugins that come with it. Null for a folder of several.
 */
export function extensionIn(dir) {
  const here = manifestsIn(dir).filter((m) =>
    ["component", "plugin", "module", "template"].includes(m.type),
  );
  if (here.length) return first(here);
  const found = [];
  const walk = (at, depth) => {
    if (depth > DEEP) return;
    const entries = fs
      .readdirSync(at, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !PASSED.test(e.name))
      .sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const e of entries) {
      const inside = path.join(at, e.name);
      const component = manifestsIn(inside).find((m) => m.type === "component");
      if (component) found.push(component);
      else walk(inside, depth + 1);
    }
  };
  // a whole site is many extensions
  if (!isSite(dir)) walk(dir, 1);
  // one with others that add to it: redevent, redeventsync
  const main = first(
    found.filter((m) => found.every((o) => o.element.startsWith(m.element))),
  );
  return main || null;
}

// where Joomla itself is; a repository can have the same folders without it
const isSite = (dir) =>
  fs.existsSync(path.join(dir, "administrator", "components", "com_config"));
/** The extensions a Joomla site has that did not come with Joomla. */
export function extensionsOf(site) {
  if (!isSite(site)) return [];
  const own = new Set(joomla.comesWith);
  const inside = (...at) => {
    const dir = path.join(site, ...at);
    return fs.existsSync(dir)
      ? fs
          .readdirSync(dir, { withFileTypes: true })
          .filter((e) => e.isDirectory())
          .map((e) => [...at, e.name])
      : [];
  };
  return [
    ...inside("administrator", "components"),
    ...inside("modules"),
    ...inside("administrator", "modules"),
    ...inside("plugins").flatMap((at) => inside(...at)),
    ...inside("templates"),
  ]
    .filter((at) => !own.has(at.slice(-2).join("/")))
    .map((at) => path.join(site, ...at))
    .filter((dir) => extensionIn(dir))
    .sort((a, b) => (a < b ? -1 : 1));
}

/** What a plugin is for, by its group. Content, system and user plugins only listen. */
const GROUPS = {
  "editors-xtd": "editorButton",
  editors: "editor",
  finder: "searchIndex",
  search: "searchIndex",
  quickicon: "dashboardWidget",
  fields: "fieldType",
  captcha: "spamCheck",
  authentication: "signIn",
  "api-authentication": "signIn",
  multifactorauth: "signIn",
  twofactorauth: "signIn",
  filesystem: "fileStore",
  sampledata: "migration",
};
const QUIET = new Set([
  "content",
  "system",
  "user",
  "extension",
  "installer",
  "privacy",
  "actionlog",
  "behaviour",
  "workflow",
  "schemaorg",
  "media-action",
  "ajax",
  // counted by the routes, jobs and commands in them
  "webservices",
  "task",
  "console",
  // Joomla 1.5's
  "xmlrpc",
]);

/** What Joomla keeps on a record for itself. */
export const JOOMLAS_OWN = new Set(
  "asset_id checked_out checked_out_time created_by created_by_alias created_user_id modified_by modified_user_id version params attribs metadata metakey metadesc xreference rules lft rgt level path hits access state published ordering trash language user_id userid".split(
    " ",
  ),
);

const NEEDS = [
  [/^(?:Factory|JFactory)::getMailer$/, "mail:send"],
  [/^->(?:createMailer|getMailer)$/, "mail:send"],
  [/^(?:HttpFactory|JHttpFactory)::getHttp$/, "network:egress"],
  [/^->getHttp$|^curl_init$|^->getAvailableDriver$/, "network:egress"],
  [/^(?:File|JFile)::(?:upload|write)$/, "files:write"],
  [/^(?:exec|shell_exec|proc_open)$/, "exec:run"],
];

/** SQL without its comments and with nothing in its quotes. */
function bareSql(text) {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === "'") {
      let end = i + 1;
      while (end < text.length && text[end] !== "'")
        end += text[end] === "\\" ? 2 : 1;
      out += "''";
      i = end + 1;
    } else if (
      (c === "-" && text[i + 1] === "-") ||
      (c === "#" && !text.startsWith("#__", i))
    ) {
      const end = text.indexOf("\n", i);
      i = end < 0 ? text.length : end;
    } else if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? text.length : end + 2;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/** A table as a kind of record: without what Joomla keeps for itself, and saying whether visitors saw it. */
function recordOf({ name, fields }) {
  const has = (n) => fields.some((f) => f.name === n);
  return {
    name,
    source: "table",
    // an address, who may read it and whether it is published: Joomla shows such a record on a page of its own
    public: has("alias") && has("access") && (has("state") || has("published")),
    fields: fields
      .filter((f) => !JOOMLAS_OWN.has(f.name.toLowerCase()))
      .map((f) =>
        f.name === "catid"
          ? {
              name: "catid",
              as: "category",
              type: "string",
              refers: "category",
            }
          : f,
      ),
  };
}

/** Read the extension in a folder, with the modules and plugins that come with it. */
export function scanJoomla(dir, { isPlatforms = () => false } = {}) {
  const extension = extensionIn(dir) || {};
  const found = new Found();
  const roots = [dir];
  // in a site, the pages of a component are kept away from its admin
  const at = path.resolve(dir).split(path.sep);
  if (
    /^com_/.test(at[at.length - 1]) &&
    at[at.length - 3] === "administrator"
  ) {
    const pages = path.join(dir, "..", "..", "..", "components", at.pop());
    if (fs.existsSync(pages)) roots.push(pages);
  }
  const code = [];
  const plugins = [];
  const seen = new Set();
  for (const root of roots)
    for (const file of filesOf(root, WANTED)) {
      const rel = path.relative(root, file).split(path.sep).join("/");
      const text = read(file);
      if (text === null) {
        found.large++;
        continue;
      }
      if (file.endsWith(".sql")) {
        if (!OTHER_SQL.test(rel))
          for (const table of tablesIn(bareSql(text).replaceAll("#__", "")))
            addTable(table.name, table);
        continue;
      }
      if (file.endsWith(".php")) {
        code.push({ file, rel, text });
        continue;
      }
      readXml(file, rel, text);
    }

  function addTable(name, table) {
    if (!name || /^if$/i.test(name) || found.content.has(name)) return;
    // one another extension has, filled in here
    if (/^(?:content_types|extensions|categories|assets|menu)$/.test(name))
      return;
    found.add("table", name);
    found.content.set(name, recordOf({ ...table, name }));
  }
  function readXml(file, rel, text) {
    // SQL can be kept in XML
    if (/\bCREATE TABLE\b/i.test(text)) {
      if (!OTHER_SQL.test(rel))
        for (const table of tablesIn(bareSql(text).replaceAll("#__", "")))
          addTable(table.name, table);
      return;
    }
    const manifest = manifestOf(file);
    if (manifest) {
      const { type, group, element, tags } = manifest;
      const id = `${type}/${group}/${element}`;
      const fields = tags.filter(
        (t) => t.name === "field" && t.path.includes("config"),
      );
      if (type === "plugin") {
        plugins.push({ dir: manifest.dir, group });
        // the same one again for an older Joomla
        if (seen.has(id)) return;
        const kind = Object.hasOwn(GROUPS, group)
          ? GROUPS[group]
          : QUIET.has(group)
            ? null
            : group
              ? "pluginType"
              : null;
        if (kind)
          found.add(
            kind,
            kind === "pluginType" ? `${group}/${element}` : element,
          );
        for (const f of fields)
          if (f.attrs.name && !/^(?:spacer|note)$/i.test(f.attrs.type || ""))
            found.add("setting", `${element}.${f.attrs.name}`);
      } else if (type === "module" && !seen.has(id))
        found.add(
          manifest.client === "administrator" ? "dashboardWidget" : "block",
          element,
        );
      else if (type === "template" && !seen.has(id))
        found.add("theme", element);
      else if (type === "component" && !seen.has(id))
        for (const t of tags)
          if (
            t.name === "menu" &&
            t.path.includes("administration") &&
            !t.attrs.hidden
          )
            found.add(
              "adminScreen",
              t.attrs.view || t.attrs.link || t.text.trim() || null,
            );
      seen.add(id);
      return;
    }
    const name = path.basename(file);
    if (
      !/^(?:config|access)\.xml$/.test(name) &&
      !/(?:^|\/)(?:tmpl|views?)\//.test(rel)
    )
      return;
    const tags = tagsIn(text);
    const root = tags[0] ? tags[0].name : "";
    if (name === "config.xml" && root === "config") {
      for (const f of tags)
        if (
          f.name === "field" &&
          f.attrs.name &&
          !/^(?:spacer|note|rules)$/i.test(f.attrs.type || "") &&
          f.attrs.name !== "rules"
        )
          found.add("setting", f.attrs.name);
    } else if (name === "access.xml" && root === "access") {
      for (const a of tags)
        if (a.name === "action" && a.attrs.name)
          found.add("permission", a.attrs.name);
    } else if (root === "metadata" && tags.some((t) => t.name === "layout")) {
      // a layout of a view that a menu can point at
      const parts = rel.split("/");
      const tmpl = parts.lastIndexOf("tmpl");
      const layout = path.basename(name, ".xml");
      const view =
        tmpl === parts.length - 2 ? parts[tmpl - 1] : parts[parts.length - 2];
      found.add("pageKind", layout === "default" ? view : `${view}/${layout}`);
    }
  }

  const known = new Map();
  for (const c of code) {
    c.tokens = tokensOf(c.text);
    for (const { of, name, value } of constantsIn(c.tokens)) {
      const key = of ? `${of}::${name}` : name;
      known.set(key, known.has(key) && known.get(key) !== value ? null : value);
    }
  }
  const constantOf = (of, name) =>
    known.get(of ? `${of}::${name}` : name) ?? undefined;
  found.files = code.length;
  for (const { file, tokens, text } of code) {
    const of = plugins
      .filter((p) => file.startsWith(p.dir + path.sep))
      .sort((a, b) => b.dir.length - a.dir.length)[0];
    if (of || /\bextends\s+\\?[\w\\]*Plugin\b/.test(text)) {
      const list = /\bgetSubscribedEvents\b/.test(text)
        ? subscribedIn(tokens)
        : methodsIn(tokens);
      // a plugin for this very component, or an event named after it
      const its = extension.element || "";
      const isIts = (name) =>
        its.length > 1 &&
        !isPlatforms(name) &&
        ((of && of.group.startsWith(its)) ||
          name.toLowerCase().startsWith(`on${its}`));
      for (const name of list)
        if (isIts(name)) found.hearOwn();
        else found.hear(name);
    }
    for (const name of firedIn(tokens, constantOf)) found.fire(name);
    for (const { name, args } of callsIn(tokens)) {
      if (name === "->createCRUDRoutes" || name === "->createFieldsRoutes")
        found.add("restRoute", wordsOf(args[0], constantOf));
      else if (/^->(?:setQuery|getQuery|createQuery)$/.test(name)) found.sql++;
      const need = NEEDS.find(([test]) => test.test(name));
      if (need) found.needs.add(need[1]);
    }
    for (const { kind, name } of saidIn(tokens)) found.add(kind, name);
    for (const token of tokens)
      if (token.t === "s" && token.v.length > 12)
        for (const table of tablesIn(token.v.replaceAll("#__", "")))
          addTable(table.name, table);
  }
  return found.result(
    {
      slug: extension.element || path.basename(path.resolve(dir)),
      name: extension.name || path.basename(path.resolve(dir)),
      ...(/^\d[\w.-]*$/.test(extension.version || "")
        ? { version: extension.version }
        : {}),
    },
    { isPlatforms, common: COMMON },
  );
}

/** Jobs (TASKS_MAP), commands ($defaultName) and routes (new Route) a class writes down. */
function saidIn(tokens) {
  const out = [];
  for (let i = 0; i < tokens.length - 3; i++) {
    const { t, v } = tokens[i];
    if (t === "w" && v === "TASKS_MAP" && tokens[i + 1].v === "=") {
      // the keys of the outer list
      let depth = 0;
      for (let k = i + 2; k < tokens.length; k++) {
        if (/^[[(]$/.test(tokens[k].v) && tokens[k].t === "p") depth++;
        else if (/^[\])]$/.test(tokens[k].v) && tokens[k].t === "p") depth--;
        else if (
          depth === 1 &&
          tokens[k].t === "s" &&
          tokens[k + 1] &&
          tokens[k + 1].v === "=>"
        )
          out.push({ kind: "schedule", name: tokens[k].v });
        if (depth <= 0) break;
      }
    } else if (
      t === "v" &&
      v === "defaultName" &&
      tokens[i + 1].v === "=" &&
      tokens[i + 2].t === "s"
    )
      out.push({ kind: "cliCommand", name: tokens[i + 2].v });
    else if (
      t === "w" &&
      v.toLowerCase() === "new" &&
      /(?:^|\\)Route$/.test(tokens[i + 1].v) &&
      tokens[i + 2].v === "("
    ) {
      const address = tokens
        .slice(i + 3, i + 14)
        .find((x) => x.t === "s" && x.v.includes("/"));
      if (address) out.push({ kind: "restRoute", name: address.v });
    }
  }
  return out;
}

/** The words Joomla's own events start with. */
const COMMON = new Set(
  "After Ajax Api Application Before Build Captcha Category Content Custom Display Editor Error Execute Extension File Finder Get Installer Joomla Load Mail Module Page Prepare Preprocess Privacy Render Sampledata Save Schema Search Set Setup Start Submit Table Task User Validate Workflow".split(
    " ",
  ),
);
