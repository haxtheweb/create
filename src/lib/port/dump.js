// Reads the records an old site kept, from a dump of its database (mysqldump, phpMyAdmin or sqlite3's .dump, also as .gz)
// or from a WordPress export. Nothing is run and no database is needed: a dump is text, read from start to end.
//
// Security (scanned-plugins-untrusted): SQL in a dump is only taken apart into rows. PHP's serialized values are read for
// their lists and words; an object in one is left as it is and never made.
import * as fs from "node:fs";
import * as zlib from "node:zlib";

const STATEMENT = 256 * 1024 * 1024;

/** The words of a file a piece at a time, unpacked when it is a .gz. */
function open(file) {
  const raw = fs.createReadStream(file);
  if (!/\.gz$/i.test(file)) return raw.setEncoding("utf8");
  const text = raw.pipe(zlib.createGunzip());
  // a file that cannot be read or unpacked ends the loop with its reason
  raw.on("error", (e) => text.destroy(e));
  return text.setEncoding("utf8");
}

/**
 * The statements of a dump, one at a time. `wants` is asked with the first words of each, so a table nobody is after is
 * read past without being kept. `slashes` says whether a backslash in a string stands for more than itself.
 */
export async function* statementsIn(chunks, wants, dialect = {}) {
  let text = "";
  let kept = null; // null until enough is there to ask
  let quote = "";
  let comment = "";
  let escaped = false;
  let last = "";
  const START = 200;
  const ask = () => {
    if (kept === null && text.length >= START) {
      kept = wants(text);
      if (!kept) text = "";
    }
  };
  for await (const chunk of chunks) {
    let from = 0;
    if (dialect.slashes === undefined) {
      // sqlite3 begins its dumps so, and has no backslashes
      dialect.slashes = !/^\s*(?:--[^\n]*\n\s*)*PRAGMA/.test(chunk);
    }
    const keep = (to) => {
      if (kept !== false) {
        text += chunk.slice(from, to);
        if (text.length > STATEMENT) throw new Error("statement too long");
        ask();
      }
      from = to;
    };
    for (let i = 0; i < chunk.length; i++) {
      const c = chunk[i];
      if (comment) {
        if (
          (comment === "line" && c === "\n") ||
          (comment === "block" && c === "/" && last === "*")
        ) {
          comment = "";
          from = i + 1;
          last = "";
        } else last = c;
        continue;
      }
      if (quote) {
        if (escaped) escaped = false;
        else if (c === "\\" && dialect.slashes && quote !== "`") escaped = true;
        else if (c === quote) quote = "";
        continue;
      }
      if (c === "'" || c === '"' || c === "`") quote = c;
      else if (c === "-" && last === "-") {
        keep(i - 1 < from ? from : i - 1);
        if (kept !== false && text.endsWith("-")) text = text.slice(0, -1);
        comment = "line";
      } else if (c === "*" && last === "/") {
        keep(i - 1 < from ? from : i - 1);
        if (kept !== false && text.endsWith("/")) text = text.slice(0, -1);
        comment = "block";
        last = "";
        continue;
      } else if (c === ";") {
        keep(i);
        from = i + 1;
        if (kept === null) kept = wants(text);
        if (kept && text.trim()) yield text.trim();
        text = "";
        kept = null;
      }
      last = c;
    }
    if (!comment) keep(chunk.length);
  }
  if (kept !== false && text.trim() && wants(text)) yield text.trim();
}

const NAME = '(?:`([^`]+)`|"([^"]+)"|([\\w$]+))';
const CREATE = new RegExp(
  `^CREATE TABLE (?:IF NOT EXISTS )?(?:${NAME}\\.)?${NAME}\\s*\\(`,
  "i",
);
const INSERT = new RegExp(
  `^(?:INSERT|REPLACE)(?: IGNORE)? INTO (?:${NAME}\\.)?${NAME}`,
  "i",
);
const nameOf = (m) => m[4] || m[5] || m[6];

// a name in quotes may stand right before its type
const COLUMN = /^(?:`([^`]+)`|"([^"]+)"|([\w$]+)\s)/;
/** The columns a CREATE TABLE names. */
function columnsOf(statement, from) {
  const parts = [""];
  let depth = 1;
  let quote = "";
  for (let i = from; i < statement.length && depth; i++) {
    const c = statement[i];
    if (quote) {
      if (c === quote) quote = "";
    } else if (c === "'" || c === '"' || c === "`") quote = c;
    else if (c === "(") depth++;
    else if (c === ")") depth--;
    if (c === "," && depth === 1 && !quote) parts.push("");
    else if (depth) parts[parts.length - 1] += c;
  }
  const out = [];
  for (const part of parts) {
    const m = COLUMN.exec(`${part.trim()} `);
    if (!m) continue;
    const bare = m[3];
    if (
      bare &&
      /^(?:primary|unique|key|index|constraint|fulltext|foreign|spatial|check)$/i.test(
        bare,
      )
    )
      continue;
    out.push(m[1] || m[2] || m[3]);
  }
  return out;
}

const ESCAPES = { n: "\n", r: "\r", t: "\t", 0: "\0", b: "\b", Z: "\x1a" };
/** The rows after VALUES, each a list of strings, numbers and nulls. */
export function* rowsOf(statement, from, slashes = true) {
  let i = from;
  const n = statement.length;
  while (i < n) {
    if (statement[i] !== "(") {
      i++;
      continue;
    }
    i++;
    const row = [];
    while (i < n && statement[i] !== ")") {
      const c = statement[i];
      if (c === "'" || c === '"') {
        let value = "";
        let start = ++i;
        for (;;) {
          if (i >= n) break;
          const at = statement[i];
          if (at === "\\" && slashes) {
            const next = statement[i + 1];
            value += statement.slice(start, i) + (ESCAPES[next] ?? next ?? "");
            i += 2;
            start = i;
          } else if (at === c) {
            if (statement[i + 1] === c) {
              value += statement.slice(start, i + 1);
              i += 2;
              start = i;
            } else break;
          } else i++;
        }
        row.push(value + statement.slice(start, i));
        i++;
      } else if (c === "," || /\s/.test(c)) i++;
      else {
        const start = i;
        while (i < n && !/[\s,()']/.test(statement[i])) i++;
        const word = statement.slice(start, i);
        if (/^null$/i.test(word)) row.push(null);
        else if (/^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(word))
          // a number too long to hold keeps its digits
          row.push(
            Number.isSafeInteger(Number(word)) || word.includes(".")
              ? Number(word)
              : word,
          );
        else if (/^0x[0-9a-f]+$/i.test(word))
          row.push(Buffer.from(word.slice(2), "hex").toString("utf8"));
        // _binary '...' and X'...' are said before the string itself
        else if (statement[i] !== "'" && !word.startsWith("_")) row.push(word);
        if (i === start) i++;
      }
    }
    i++;
    yield row;
  }
}

/** The tables of a dump: name -> its columns. */
export async function tablesOf(file) {
  const tables = new Map();
  for await (const s of statementsIn(open(file), (t) =>
    /^\s*CREATE TABLE/i.test(t),
  )) {
    const m = CREATE.exec(s);
    if (m) tables.set(nameOf(m), columnsOf(s, m[0].length));
  }
  return tables;
}

/** Give each row of the tables asked for to `each(table, row)`, a row being an object by column. */
export async function readRows(file, tables, wanted, each) {
  const dialect = {};
  const name = (t) => {
    const m = INSERT.exec(t.trimStart());
    return m && wanted.has(nameOf(m)) ? m : null;
  };
  for await (const s of statementsIn(
    open(file),
    (t) => Boolean(name(t)),
    dialect,
  )) {
    const m = name(s);
    const table = nameOf(m);
    let columns = tables.get(table) || [];
    let at = m[0].length;
    const values = /\bVALUES\b/i.exec(s.slice(at));
    if (!values) continue;
    const before = s.slice(at, at + values.index).trim();
    if (before.startsWith("("))
      columns = [...before.matchAll(new RegExp(NAME, "g"))].map(
        (x) => x[1] || x[2] || x[3],
      );
    at += values.index + values[0].length;
    for (const row of rowsOf(s, at, dialect.slashes))
      each(
        table,
        Object.fromEntries(columns.map((c, i) => [c, row[i] ?? null])),
      );
  }
}

/** PHP's serialized lists and words as they are in JSON. Undefined for anything else, objects too. */
export function unserialize(text) {
  const bytes = Buffer.from(String(text), "utf8");
  let i = 0;
  const until = (c) => {
    const at = bytes.indexOf(c, i);
    if (at < 0) throw new Error("not serialized");
    const out = bytes.toString("utf8", i, at);
    i = at + 1;
    return out;
  };
  const value = (depth) => {
    if (depth > 20) throw new Error("too deep");
    const kind = String.fromCharCode(bytes[i]);
    i += 2;
    if (kind === "N") return null;
    if (kind === "i" || kind === "d") return Number(until(";"));
    if (kind === "b") return until(";") === "1";
    if (kind === "s") {
      const length = Number(until(":"));
      if (!Number.isInteger(length) || i + length + 3 > bytes.length)
        throw new Error("not serialized");
      const out = bytes.toString("utf8", i + 1, i + 1 + length);
      i += length + 3;
      return out;
    }
    if (kind === "a") {
      const count = Number(until(":"));
      if (!Number.isInteger(count) || count > bytes.length)
        throw new Error("not serialized");
      i++; // {
      const entries = [];
      for (let k = 0; k < count; k++)
        entries.push([value(depth + 1), value(depth + 1)]);
      i++; // }
      return entries.every(([key], k) => key === k)
        ? entries.map(([, v]) => v)
        : Object.fromEntries(entries.map(([key, v]) => [String(key), v]));
    }
    throw new Error("not serialized");
  };
  try {
    const out = value(0);
    return i >= bytes.length ? out : undefined;
  } catch {
    return undefined;
  }
}

const between = (text, open, close) => {
  const at = text.indexOf(open);
  if (at < 0) return "";
  const end = text.indexOf(close, at + open.length);
  return end < 0 ? "" : text.slice(at + open.length, end);
};
const ENTITIES = { lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" };
/** What an element holds: CDATA as it stands, or text with its entities read once. */
function heldBy(text, tag) {
  const inside = between(text, `<${tag}>`, `</${tag}>`).trim();
  if (!inside.startsWith("<![CDATA["))
    return inside.replace(/&(lt|gt|quot|apos|amp);/g, (_, e) => ENTITIES[e]);
  // a "]]>" in the text is written as two sections
  return inside
    .slice("<![CDATA[".length, -"]]>".length)
    .replaceAll("]]]]><![CDATA[>", "]]>");
}
/** The posts in a WordPress export, in the shape the database has them. */
export async function readExport(file, each) {
  let text = "";
  for await (const chunk of open(file)) {
    text += chunk;
    let end = text.indexOf("</item>");
    while (end >= 0) {
      const from = text.lastIndexOf("<item>", end);
      if (from >= 0) each(postIn(text.slice(from, end)));
      text = text.slice(end + "</item>".length);
      end = text.indexOf("</item>");
    }
    if (text.length > STATEMENT) throw new Error("item too long");
  }
}
function postIn(item) {
  const meta = [];
  for (const part of item.split("<wp:postmeta>").slice(1))
    meta.push([heldBy(part, "wp:meta_key"), heldBy(part, "wp:meta_value")]);
  const terms = [];
  for (const part of item.split("<category ").slice(1)) {
    const said = part.slice(0, part.indexOf("</category>"));
    const open = said.indexOf(">");
    const [, taxonomy] = /domain="([^"]*)"/.exec(said.slice(0, open)) || [];
    const [, slug] = /nicename="([^"]*)"/.exec(said.slice(0, open)) || [];
    if (taxonomy)
      terms.push({
        taxonomy,
        slug,
        name: heldBy(`<t>${said.slice(open + 1)}</t>`, "t"),
      });
  }
  return {
    ID: Number(heldBy(item, "wp:post_id")),
    post_type: heldBy(item, "wp:post_type"),
    post_status: heldBy(item, "wp:status"),
    post_password: heldBy(item, "wp:post_password"),
    post_title: heldBy(item, "title"),
    post_content: heldBy(item, "content:encoded"),
    post_date_gmt: heldBy(item, "wp:post_date_gmt"),
    post_name: heldBy(item, "wp:post_name"),
    terms,
    meta,
  };
}
export async function isExport(file) {
  for await (const chunk of open(file))
    return (
      /<rss\b/.test(chunk.slice(0, 5000)) &&
      chunk.includes("wordpress.org/export")
    );
  return false;
}
