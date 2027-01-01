// Turns what an old site kept into records for the plugin that takes its place. `hax port scaffold` leaves a port.json in
// the plugin that says which old kind of record became which entity, and which field came from where; this reads a dump
// with it and writes the file the plugin's own screen takes in, on either backend.
//
// What a site had not published does not become public here: drafts, what was in the bin and pages behind a password are
// left out of a kind that visitors may read, and counted.
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import yaml from "js-yaml";
import {
  isExport,
  readExport,
  readRows,
  tablesOf,
  unserialize,
} from "./dump.js";
import { JOOMLAS_OWN } from "./scan-joomla.js";

/** The same old record always gets the same uuid, so bringing them in twice adds nothing twice. */
export function uuidFor(...parts) {
  const h = createHash("sha256").update(JSON.stringify(parts)).digest();
  h[6] = (h[6] & 0x0f) | 0x80;
  h[8] = (h[8] & 0x3f) | 0x80;
  const x = h.toString("hex");
  return [
    x.slice(0, 8),
    x.slice(8, 12),
    x.slice(12, 16),
    x.slice(16, 20),
    x.slice(20, 32),
  ].join("-");
}

/** A value as the type its field has, or undefined when it cannot be one. Lists of words become one line. */
export function valueAs(type, given) {
  let v = given;
  if (
    typeof v === "string" &&
    /^(?:a:\d+:\{|s:\d+:"|[bid]:-?[\d.]+;|N;)/.test(v)
  ) {
    const read = unserialize(v);
    if (read !== undefined) v = read;
  }
  if (v === null || v === undefined || v === "") return undefined;
  if (typeof v === "object") {
    const list = Array.isArray(v) ? v : Object.values(v);
    if (!list.length) return undefined;
    v = list.every((x) => typeof x !== "object")
      ? list.join(", ")
      : JSON.stringify(v);
  }
  if (type === "string") return String(v);
  if (type === "boolean") return !/^(?:0|false|no|off)$/i.test(String(v));
  const n = Number(v);
  if (!Number.isFinite(n) || (type === "integer" && !Number.isSafeInteger(n)))
    return undefined;
  return n;
}

const PRIVATE_STATUS = /^(?:auto-draft|inherit)$/;
/** What WordPress keeps on a post for itself. */
const WP_OWN = /^(?:_edit_|_wp_|_oembed_|_encloseme$|_pingme$|_thumbnail_id$)/;

/** Collects records by kind, with what could not be brought along. */
class Collection {
  constructor(platform, kinds) {
    this.platform = platform;
    this.kinds = kinds.map((k) => ({
      ...k,
      rows: new Map(),
      hidden: 0,
      seen: new Map(),
      bad: new Map(),
    }));
  }
  /** One old record: values by their old names. */
  add(kind, id, title, values) {
    kind.rows.set(String(id), { title, values });
  }
  finish() {
    const records = {};
    const report = [];
    for (const k of this.kinds) {
      const out = [];
      const from = new Map(
        k.fields.filter((f) => f.from).map((f) => [f.from, f]),
      );
      for (const [id, { title, values }] of k.rows) {
        const record = {
          uuid: uuidFor(this.platform, k.from, id),
          title: String(title || "").trim() || `${k.label || k.from} ${id}`,
        };
        for (const [name, value] of Object.entries(values)) {
          const field = from.get(name);
          if (value === null || value === undefined || value === "") continue;
          if (name === "title" && value === title) continue;
          if (!field) {
            const seen = k.seen.get(name) || { name, uses: 0, samples: [] };
            seen.uses++;
            if (seen.samples.length < 200) seen.samples.push(value);
            k.seen.set(name, seen);
            continue;
          }
          if (field.name === "title") continue;
          const v = valueAs(field.type, value);
          if (v === undefined) k.bad.set(name, (k.bad.get(name) || 0) + 1);
          else record[field.name] = v;
        }
        out.push(record);
      }
      records[k.entity] = out;
      report.push({
        from: k.from,
        entity: k.entity,
        public: Boolean(k.public),
        fields: k.fields.map((f) => f.name),
        records: out.length,
        ...(k.hidden ? { notPublished: k.hidden } : {}),
        noField: [...k.seen.values()]
          .sort((a, b) => b.uses - a.uses || (a.name < b.name ? -1 : 1))
          .map(({ name, uses, samples }) => ({
            name,
            uses,
            type: typeOf(samples),
          })),
        notValid: Object.fromEntries(k.bad),
        ...(k.people ? { people: k.people } : {}),
        ...(k.missing ? { missing: k.missing } : {}),
      });
    }
    return { records, report };
  }
}

/** The type that holds every one of some values. Numbers that say yes or no stay numbers: nobody can tell. */
export function typeOf(values) {
  const all = (test) =>
    values.length > 0 && values.every((v) => test.test(String(v)));
  if (all(/^-?(?:0|[1-9]\d{0,14})$/)) return "integer";
  if (all(/^-?(?:0|[1-9]\d{0,14})(?:\.\d{1,10})?$/)) return "number";
  return "string";
}

/** Read what the kinds of a port.json need from a dump or an export. */
export async function recordsFrom(file, port) {
  const all = new Collection(port.platform, port.kinds);
  if (port.platform === "wordpress" && (await isExport(file))) {
    await readExport(file, (post) => {
      const kind = all.kinds.find(
        (k) => k.source === "postType" && k.from === post.post_type,
      );
      if (kind) addPost(all, kind, post, Object.fromEntries(post.meta));
    });
    for (const k of all.kinds)
      if (k.source === "table")
        k.missing = "not in an export; use a dump of the database";
    return all.finish();
  }
  if (port.platform === "grav") {
    readGrav(file, all);
    return all.finish();
  }
  const tables = await tablesOf(file);
  if (!tables.size) throw new Error("no tables");
  await (READERS[port.platform] || readTables)(file, tables, all);
  return all.finish();
}

function addPost(all, kind, post, meta) {
  if (PRIVATE_STATUS.test(post.post_status)) return;
  if (kind.public && (post.post_status !== "publish" || post.post_password)) {
    kind.hidden++;
    return;
  }
  const values = { post_content: post.post_content };
  if (post.post_date_gmt && !String(post.post_date_gmt).startsWith("0000"))
    values.post_date_gmt = post.post_date_gmt;
  for (const [key, value] of Object.entries(meta))
    if (!WP_OWN.test(key)) values[key] = value;
  all.add(kind, post.ID, post.post_title, values);
}

/** What a site put before its table names, told by a table every site has. */
function prefixOf(tables, anchor, beside) {
  return (
    [...tables.keys()]
      .filter((t) => t.endsWith(anchor))
      .map((t) => t.slice(0, -anchor.length))
      .filter((p) => tables.has(p + beside))
      .sort((a, b) => a.length - b.length)[0] ?? null
  );
}
const TITLES = ["title", "name", "label", "subject", "form_title", "key"];
/** Kinds that were tables of their own: a row is a record. `change` may set values, or say false to leave one out. */
async function readTables(file, tables, all, prefix = "", change = null) {
  const of = new Map();
  for (const k of all.kinds) {
    if (k.source !== "table") continue;
    const table = [prefix + k.from, k.from].find((t) => tables.has(t));
    if (table) of.set(table, k);
    else k.missing = "no such table";
  }
  const counts = new Map();
  await readRows(file, tables, new Set(of.keys()), (table, row) => {
    const kind = of.get(table);
    const n = (counts.get(table) || 0) + 1;
    counts.set(table, n);
    const key = tables.get(table).find((c) => /^(?:id|.*_id|.*id)$/i.test(c));
    // without a column that numbers them, a row is known by all it holds
    const id =
      key === tables.get(table)[0] && row[key] !== null
        ? row[key]
        : JSON.stringify(row);
    const title = TITLES.map((t) => row[t]).find(
      (v) => typeof v === "string" && v,
    );
    const values = { ...row };
    delete values.id;
    if (change && change(kind, values) === false) {
      kind.hidden++;
      return;
    }
    all.add(kind, kind.rows.has(String(id)) ? `${id}#${n}` : id, title, values);
  });
}

async function readWordPress(file, tables, all) {
  const prefix = prefixOf(tables, "postmeta", "posts") ?? "";
  const kinds = new Map(
    all.kinds.filter((k) => k.source === "postType").map((k) => [k.from, k]),
  );
  if (kinds.size) {
    const posts = new Map();
    const metas = new Map();
    // posts first: what is on them may stand before or after in a dump
    await readRows(file, tables, new Set([`${prefix}posts`]), (_, row) => {
      if (kinds.has(row.post_type)) posts.set(row.ID, row);
    });
    await readRows(file, tables, new Set([`${prefix}postmeta`]), (_, row) => {
      if (!posts.has(row.post_id)) return;
      const meta = metas.get(row.post_id) || Object.create(null);
      // more than one value under a name
      meta[row.meta_key] = Object.hasOwn(meta, row.meta_key)
        ? `${meta[row.meta_key]}, ${row.meta_value}`
        : row.meta_value;
      metas.set(row.post_id, meta);
    });
    for (const [id, post] of posts)
      addPost(all, kinds.get(post.post_type), post, metas.get(id) || {});
  }
  await readTables(file, tables, all, prefix);
}

async function readDrupal(file, tables, all) {
  const modern = prefixOf(tables, "users_field_data", "config");
  const prefix = modern ?? prefixOf(tables, "variable", "system") ?? "";
  const has = (t) => tables.has(prefix + t);
  const refs = { taxonomy_term: new Map(), file: new Map(), media: new Map() };
  const terms = refs.taxonomy_term;
  const files = refs.file;
  const names = {
    [`${prefix}taxonomy_term_field_data`]: (r) => terms.set(r.tid, r.name),
    [`${prefix}taxonomy_term_data`]: (r) => r.name && terms.set(r.tid, r.name),
    [`${prefix}file_managed`]: (r) => files.set(r.fid, r.uri),
    [`${prefix}media_field_data`]: (r) => refs.media.set(r.mid, r.name),
  };
  await readRows(
    file,
    tables,
    new Set(Object.keys(names).filter((t) => tables.has(t))),
    (table, row) => names[table](row),
  );
  // which nodes come along: a reference to one points at its new uuid
  const nodes = new Map();
  if (has("node_field_data") || has("node"))
    await readRows(
      file,
      tables,
      new Set([prefix + (has("node_field_data") ? "node_field_data" : "node")]),
      (_, r) => {
        if (all.kinds.some((k) => k.source === "postType" && k.from === r.type))
          nodes.set(r.nid, uuidFor(all.platform, r.type, String(r.nid)));
      },
    );
  refs.node = nodes;
  for (const k of all.kinds) {
    if (k.source === "configEntity") {
      k.missing = "kept with the site's settings, not as records";
      continue;
    }
    if (k.source === "table") continue;
    const isNode = k.source === "postType";
    const type = isNode ? "node" : k.from;
    const base = [`${type}_field_data`, type].find(has);
    if (!base) {
      k.missing = "no such table";
      continue;
    }
    const columns = tables.get(prefix + base);
    const key = isNode ? "nid" : columns[0];
    const rows = new Map();
    await readRows(file, tables, new Set([prefix + base]), (_, row) => {
      if (isNode && row.type !== k.from) return;
      if (row.default_langcode === 0) return;
      if (k.public && row.status !== undefined && Number(row.status) !== 1) {
        k.hidden++;
        return;
      }
      const title = TITLES.map((t) => row[t]).find(
        (v) => typeof v === "string" && v,
      );
      const values = {};
      if (!isNode)
        for (const [c, v] of Object.entries(row))
          if (
            c !== key &&
            !/^(?:uuid|langcode|default_langcode|revision_id|vid|uid)$/.test(c)
          )
            values[c] = v;
      rows.set(row[key], { title, values });
    });
    // each field is a table: node__field_x, or field_data_field_x in Drupal 7
    const start = modern === null ? "field_data_" : `${type}__`;
    const fields = [...tables.keys()].filter((t) =>
      t.startsWith(prefix + start),
    );
    await readRows(file, tables, new Set(fields), (table, row) => {
      const name = table.slice((prefix + start).length);
      const of = rows.get(row.entity_id);
      if (!of || Number(row.deleted) === 1) return;
      if (row.entity_type !== undefined && row.entity_type !== type) return;
      const known = k.fields.find((f) => f.from === name);
      const refers = known && known.refers;
      if (refers === "user") {
        k.people = (k.people || 0) + 1;
        return;
      }
      const value = fieldValue(name, row, refs, refers);
      if (value === null || value === "") return;
      of.values[name] = Object.hasOwn(of.values, name)
        ? `${of.values[name]}, ${value}`
        : value;
    });
    for (const [id, { title, values }] of rows) all.add(k, id, title, values);
  }
  await readTables(file, tables, all, prefix);
}
/**
 * What a field's row holds: its value; the name of a term or a media item; the address of a file; the new uuid of a page
 * that comes along; and for a reference to anything else its old number. Who a person is stays behind.
 */
function fieldValue(name, row, refs, refers) {
  const of = (part) => row[`${name}_${part}`];
  for (const part of ["value", "uri", "url", "email"])
    if (of(part) !== undefined && of(part) !== null) return of(part);
  for (const [part, kind] of [
    ["target_id", refers],
    ["tid", "taxonomy_term"],
    ["fid", "file"],
    ["nid", "node"],
  ]) {
    const id = of(part);
    if (id !== undefined && id !== null) return refs[kind]?.get(id) ?? id;
  }
  // an address or a price: every part of it
  const parts = Object.entries(row)
    .filter(([c, v]) => c.startsWith(`${name}_`) && v !== null && v !== "")
    .map(([, v]) => v);
  return parts.length ? parts.join(", ") : null;
}

/** What Joomla writes for no date. */
const NO_DATE = /^(?:0000|1000)-0[01]-0[01] /;
/** Whether visitors could read a row of Joomla's: published, for everyone, and within its dates. */
function isOpen(row, now = new Date().toISOString().replace("T", " ")) {
  const date = (v) => typeof v === "string" && v && !NO_DATE.test(v) && v;
  const { state = row.published, access, trash, approved } = row;
  return (
    (state === undefined || Number(state) === 1) &&
    // 1 is everybody; before Joomla 1.6 it was 0
    (access === undefined || Number(access) <= 1) &&
    !Number(trash || 0) &&
    (approved === undefined || Number(approved) === 1) &&
    !(date(row.publish_up) > now) &&
    !(date(row.publish_down) && date(row.publish_down) < now)
  );
}
async function readJoomla(file, tables, all) {
  const known = prefixOf(tables, "extensions", "assets");
  // a dump of only the extension's own tables
  const seen = all.kinds
    .map((k) => [...tables.keys()].find((t) => t.endsWith(`_${k.from}`)))
    .map((t, i) => t && t.slice(0, -all.kinds[i].from.length))
    .filter(Boolean)
    .sort((a, b) => a.length - b.length)[0];
  const prefix = known ?? seen ?? "";
  // an extension has categories of its own, or uses Joomla's
  const own = (k) => `${prefix}${k.from.split("_")[0]}_categories`;
  const names = new Map();
  const wanted = new Set(
    [`${prefix}categories`, ...all.kinds.map(own)].filter((t) => tables.has(t)),
  );
  await readRows(file, tables, wanted, (table, row) => {
    if (!names.has(table)) names.set(table, new Map());
    names.get(table).set(String(row.id), row.title ?? row.name);
  });
  await readTables(file, tables, all, prefix, (kind, values) => {
    if (kind.public && !isOpen(values)) return false;
    const list = names.get(own(kind)) || names.get(`${prefix}categories`);
    for (const f of kind.fields)
      if (f.refers === "category" && values[f.from] !== null)
        values[f.from] = (list && list.get(String(values[f.from]))) ?? null;
    for (const [name, value] of Object.entries(values))
      if (typeof value === "string" && NO_DATE.test(value)) values[name] = null;
    for (const name of JOOMLAS_OWN) delete values[name];
    return true;
  });
}

const isObject = (v) =>
  v !== null && typeof v === "object" && !Array.isArray(v);
/** A Grav site's Flex objects: one file with all of them, or a folder with a file for each. */
function readGrav(at, all) {
  const isFolder = fs.statSync(at).isDirectory();
  const parse = (file) => {
    const text = fs.readFileSync(file, "utf8");
    return file.endsWith(".json") ? JSON.parse(text) : yaml.load(text);
  };
  const listed = (dir) =>
    fs
      .readdirSync(dir, { withFileTypes: true })
      .sort((a, b) => (a.name < b.name ? -1 : 1));
  const isData = (name) => /\.(?:json|yaml)$/.test(name);
  const plainName = (name) => name.replace(/\.(?:json|yaml)$/, "");
  for (const kind of all.kinds) {
    let objects = null;
    if (!isFolder) {
      if (all.kinds.length === 1 || plainName(path.basename(at)) === kind.from)
        objects = parse(at);
    } else
      for (const e of listed(at)) {
        if (e.isFile() && isData(e.name) && plainName(e.name) === kind.from)
          objects = parse(path.join(at, e.name));
        else if (e.isDirectory() && e.name === kind.from) {
          objects = {};
          for (const one of listed(path.join(at, e.name))) {
            const inside = path.join(at, e.name, one.name);
            if (one.isFile() && isData(one.name))
              objects[plainName(one.name)] = parse(inside);
            else if (one.isDirectory()) {
              const item = listed(inside).find(
                (f) => f.isFile() && isData(f.name),
              );
              if (item) objects[one.name] = parse(path.join(inside, item.name));
            }
          }
        }
      }
    if (!isObject(objects)) {
      kind.missing = `no ${kind.from}.json or ${kind.from}.yaml`;
      continue;
    }
    for (const [key, object] of Object.entries(objects)) {
      if (!isObject(object)) continue;
      if (kind.public && object.published === false) {
        kind.hidden++;
        continue;
      }
      const values = {};
      const fields = new Set(kind.fields.map((f) => f.from));
      const walk = (of, inside) => {
        for (const [name, value] of Object.entries(of)) {
          const id = inside ? `${inside}.${name}` : name;
          if (isObject(value) && !fields.has(id)) walk(value, id);
          else values[id] = value;
        }
      };
      walk(object, "");
      const title = TITLES.map((t) => object[t]).find(
        (v) => typeof v === "string" && v,
      );
      all.add(kind, key, title, values);
    }
  }
}

const READERS = {
  wordpress: readWordPress,
  drupal: readDrupal,
  joomla: readJoomla,
};

/** The records in files small enough for the plugin's screen, each a whole file by itself. */
export function partsOf(plugin, records, most = 4 * 1024 * 1024) {
  const parts = [];
  let now = null;
  let size = 0;
  for (const [entity, list] of Object.entries(records))
    for (const record of list) {
      const bytes = Buffer.byteLength(JSON.stringify(record)) + 1;
      if (!now || size + bytes > most) {
        now = {};
        size = 200;
        parts.push({ plugin, records: now });
      }
      (now[entity] = now[entity] || []).push(record);
      size += bytes;
    }
  return parts;
}

/** Put the fields a site's own records have, and the old plugin's files do not say, on the kinds of a scan. */
export async function withFieldsSeen(file, report, port) {
  const { report: found } = await recordsFrom(file, port);
  for (const { from, public: open, records, noField } of found) {
    const of = report.content.find((c) => c.name === from);
    // one record in fifty, or it is something else's; and WordPress puts a _ before what visitors are not to see
    for (const { name, uses, type } of noField)
      if (uses * 50 >= records && !(open && name.startsWith("_")))
        of.fields.push({ name, type });
  }
  return report;
}
