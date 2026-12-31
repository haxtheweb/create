// What a Grav plugin (or theme) adds to a site and what it listens to, read from its files, in the shape scan.js gives.
//
// Grav has no database: a plugin says its settings in a blueprint, a form written in YAML, and so do the kinds of records
// it keeps (Flex) and the fields it adds to pages. Everything else is in the events it listens to.
//
// Security (scanned-plugins-untrusted): as in scan.js. YAML is read as data.
import * as fs from "node:fs";
import * as path from "node:path";
import yaml from "js-yaml";
import { callsIn, constantsIn, tokensOf, wordsOf } from "./php.js";
import { Found, firedIn, methodsIn, subscribedIn } from "./events.js";
import { filesOf, read } from "./scan.js";

const WANTED = /\.(?:php|yaml|html\.twig|md)$/;
const isObject = (v) =>
  v !== null && typeof v === "object" && !Array.isArray(v);
function data(text) {
  try {
    const value = yaml.load(text);
    return isObject(value) ? value : {};
  } catch {
    return {};
  }
}

/** The plugin or theme in a folder: what its blueprints.yaml says, or null. */
export function gravIn(dir) {
  const file = path.join(dir, "blueprints.yaml");
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return null;
  const said = data(read(file) || "");
  if (typeof said.name !== "string") return null;
  const own = path.basename(path.resolve(dir)).replace(/^grav-plugin-/, "");
  // the main file has the plugin's own name
  const slug =
    typeof said.slug === "string" && /^[\w-]+$/.test(said.slug)
      ? said.slug
      : fs.existsSync(path.join(dir, `${own}.php`))
        ? own
        : fs
            .readdirSync(dir)
            .filter((n) => n.endsWith(".php"))
            .map((n) => n.slice(0, -4))
            .find((n) => fs.existsSync(path.join(dir, `${n}.yaml`))) ?? own;
  return {
    slug,
    name: said.name,
    type: said.type === "theme" ? "theme" : "plugin",
    ...(said.version ? { version: String(said.version) } : {}),
    ...(typeof said.license === "string" ? { license: said.license } : {}),
    requires: (Array.isArray(said.dependencies) ? said.dependencies : [])
      .map((d) => (isObject(d) ? d.name : d))
      .filter((d) => typeof d === "string" && !/^(?:grav|php)$/.test(d)),
    form: said.form,
  };
}

/** Parts of a form that hold other fields or only words. */
const NO_VALUE =
  /^(?:section|fieldset|tabs?|columns?|spacer|display|conditional|header|element|elements|nonce|honeypot|captcha|uniqueid|ignore|key)$/;
const TYPES = [
  [/^(?:number|range|int|integer|order)$/, "number"],
  [/^(?:toggle|switch|checkbox|bool|boolean)$/, "boolean"],
];
/** The fields of a form, whatever they are inside of, each { name, type, label }. */
function fieldsIn(form, inside = "", depth = 0) {
  if (!isObject(form) || !isObject(form.fields) || depth > 20) return [];
  const out = [];
  for (const [key, field] of Object.entries(form.fields)) {
    if (!isObject(field)) continue;
    // ".server" belongs to what it is in
    const name = key.startsWith(".") ? `${inside}${key}` : key;
    const type = String(field.type || "");
    // the fields of a list are one value, a list
    if (type !== "list") out.push(...fieldsIn(field, name, depth + 1));
    if (!type || NO_VALUE.test(type) || !/^[\w.-]+$/.test(name)) continue;
    const check = isObject(field.validate) ? String(field.validate.type) : "";
    const as = TYPES.find(([test]) => test.test(check) || test.test(type));
    out.push({
      name,
      type: as ? as[1] : "string",
      ...(typeof field.label === "string" && !/^[A-Z0-9_.]+$/.test(field.label)
        ? { label: field.label }
        : {}),
      ...(isObject(field.validate) && field.validate.required === true
        ? { required: true }
        : {}),
    });
  }
  return out;
}

const NEEDS = [
  [/^->(?:sendEmail|buildMessage)$|^Utils::sendEmail$/, "mail:send"],
  [
    /^(?:Response|HTTP\w*|Client|HttpClient)::(?:get|create|fetch|request)$/,
    "network:egress",
  ],
  [/^curl_init$/, "network:egress"],
  [/^(?:exec|shell_exec|proc_open)$/, "exec:run"],
];

export function scanGrav(dir, { isPlatforms = () => false } = {}) {
  const plugin = gravIn(dir) || {};
  const found = new Found();
  const code = [];
  if (plugin.type === "theme") found.add("theme", plugin.slug);
  for (const f of fieldsIn(plugin.form))
    if (f.name !== "enabled") found.add("setting", f.name);
  for (const file of filesOf(dir, WANTED)) {
    const rel = path.relative(dir, file).split(path.sep).join("/");
    const name = path.basename(file);
    const text = read(file);
    if (text === null) {
      found.large++;
      continue;
    }
    if (name.endsWith(".php")) code.push({ rel, tokens: tokensOf(text), text });
    else if (name.endsWith(".yaml")) readYaml(rel, name, data(text));
    else if (/^templates\/[^/]+\.html\.twig$/.test(rel))
      found.add("pageKind", name.slice(0, -".html.twig".length));
    else if (/^templates\/forms\/fields\/.+\.html\.twig$/.test(rel))
      found.add("fieldWidget", rel.split("/")[3].replace(/\.html\.twig$/, ""));
    else if (
      /^admin\/(?:pages\/.+\.md|templates\/[^/]+\.html\.twig)$/.test(rel)
    )
      found.add("adminScreen", name.replace(/\.(?:md|html\.twig)$/, ""));
  }
  function readYaml(rel, name, said) {
    if (rel === "permissions.yaml") {
      const walk = (list, inside) => {
        for (const [key, action] of Object.entries(
          isObject(list) ? list : {},
        )) {
          const id = inside ? `${inside}.${key}` : key;
          if (isObject(action) && isObject(action.actions))
            walk(action.actions, id);
          else found.add("permission", id);
        }
      };
      walk(said.actions, "");
      return;
    }
    if (!/^blueprints\//.test(rel)) return;
    const id = name.slice(0, -".yaml".length);
    if (said.type === "flex-objects" || /\/flex-objects\//.test(rel)) {
      const config = isObject(said.config) ? said.config : {};
      found.add("contentEntity", id);
      found.content.set(id, {
        name: id,
        source: "flex",
        // it has pages of its own when it says where they are
        public: isObject(config.site) && isObject(config.site.router),
        ...(typeof said.title === "string" && !/^[A-Z0-9_.]+$/.test(said.title)
          ? { label: said.title }
          : {}),
        fields: fieldsIn(said.form).map((f) =>
          f.name === "published" ? { ...f, type: "boolean" } : f,
        ),
      });
      return;
    }
    // a page's own values are in its header
    for (const f of fieldsIn(said.form))
      if (f.name.startsWith("header.")) found.add("field", f.name);
  }

  const known = new Map();
  for (const { tokens } of code)
    for (const { of, name, value } of constantsIn(tokens)) {
      const key = of ? `${of}::${name}` : name;
      known.set(key, known.has(key) && known.get(key) !== value ? null : value);
    }
  const constantOf = (of, name) =>
    known.get(of ? `${of}::${name}` : name) ?? undefined;
  found.files = code.length;
  for (const { rel, tokens, text } of code) {
    if (/\bgetSubscribedEvents\b|->enable\s*\(/.test(text))
      for (const name of subscribedIn(tokens)) found.hear(name);
    else if (/\bextends\s+\\?[\w\\]*(?:Plugin|Theme)\b/.test(text))
      for (const name of methodsIn(tokens)) found.hear(name);
    for (const name of firedIn(tokens, constantOf)) found.fire(name);
    for (const { name, args } of callsIn(tokens)) {
      if (
        /^->(?:add|addRaw)$/.test(name) &&
        /(?:^|\/)shortcodes\//.test(rel) &&
        args.length > 1
      )
        found.add("shortcode", wordsOf(args[0], constantOf));
      else if (name === "->setName" && /(?:^|\/)cli\//.test(rel))
        found.add("cliCommand", wordsOf(args[0], constantOf));
      else if (name === "->addFunction" || name === "->addCommand") {
        const job = wordsOf(args[2], constantOf);
        if (job && args.length > 2 && /scheduler/i.test(text))
          found.add("schedule", job);
      } else if (name === "->registerBlock") found.add("block", null);
      const need = NEEDS.find(([test]) => test.test(name));
      if (need) found.needs.add(need[1]);
    }
    for (let i = 0; i < tokens.length - 3; i++)
      if (
        tokens[i].t === "w" &&
        /(?:^|\\)(?:Twig_?(?:Simple)?_?)(?:Function|Filter|Test)$/i.test(
          tokens[i].v,
        ) &&
        tokens[i + 1].v === "(" &&
        tokens[i + 2].t === "s"
      )
        found.add("templateTag", tokens[i + 2].v);
  }
  return found.result(
    {
      slug: plugin.slug || path.basename(path.resolve(dir)),
      name: plugin.name || path.basename(path.resolve(dir)),
      ...(plugin.version ? { version: plugin.version } : {}),
      ...(plugin.license ? { license: plugin.license } : {}),
      ...(plugin.requires && plugin.requires.length
        ? { requires: plugin.requires }
        : {}),
    },
    { isPlatforms, common: COMMON },
  );
}

/** The words Grav's own events start with. */
const COMMON = new Set(
  "Admin After Assets Backup Backups Before Blueprint Build Collection Data Flex Folder Form Get Http Image Markdown Media Output Page Pages Plugins Request Scheduler Shortcode Shutdown Task Theme Twig User".split(
    " ",
  ),
);
