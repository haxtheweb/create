// A plugin to start from, made from what `hax port scan` read. What a plugin of another platform keeps (its kinds of
// content, their fields, its tables) is said in full by its files, so that part comes out working: records that can be
// listed, read, saved and deleted, in Node and PHP, with a test of each. What it does with them is not something a script
// can tell. That is listed in PORTING.md, with where to look.
//
// Security (scanned-plugins-untrusted): what is written is code, and names in it come from somebody else's plugin. They
// go in as identifiers made of letters and digits, or quoted for the language they are in, and never as they stand.
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import {
  camelHook,
  docblock,
  hookContracts,
  stubBody,
  studly,
} from "../programs/plugin.js";

// more kinds of record than this is several plugins, or parts of the old one HAX has no use for
export const MOST_KINDS = 10;
const MOST_FIELDS = 40;
// the most characters one value holds: a whole page's text, not a file
const LONGEST = 200000;
const MOST_SETTINGS = 30;
const MOST_JOBS = 8;

const words = (name) =>
  String(name)
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
const upper = (w) => w[0].toUpperCase() + w.slice(1);
/** A name as an identifier: "tide_station" is tideStation. Empty when there is nothing to make one of. */
export const camel = (name) => {
  const id = words(name)
    .map((w, i) => (i ? upper(w) : w))
    .join("");
  return /^[a-z]/.test(id) ? id : id && `x${id}`;
};
const dashed = (name) => words(name).join("-");
/** A name in words: "tide_station" is "Tide station". */
const inWords = (name) => upper(words(name).join(" "));

const js = (value) => JSON.stringify(value);
/** Words quoted for JavaScript, with nothing in them that could end the quotes, the line or a script element. */
const quoted = (value) =>
  JSON.stringify(String(value)).replace(
    /[<>/\u2028\u2029]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
/** The code every scaffolded plugin has as it stands, kept in a file of its own. */
const starter = (name) =>
  fs.readFileSync(path.join(__dirname, "starter", name), "utf8").trimEnd();
const php = (value) =>
  `'${String(value).replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
/** Words for a comment: on one line, and not ending it. */
const said = (text) =>
  String(text)
    .replace(/[\p{Cc}\p{Cf}]/gu, " ")
    .replace(/\*\//g, "* /")
    .replace(/\?>/g, "? >");
const code = (text) => `\`${said(text).replace(/`/g, "'")}\``;

/** The id a plugin gets when none is asked for. */
export const idFor = (report) => dashed(report.slug).replace(/^[^a-z]+/, "");

/** The start two names share: "localgov_event_date" on "localgov_event" is "date". */
function withoutStart(name, start) {
  const all = words(name);
  const from = words(start);
  return all.length > from.length && from.every((w, i) => all[i] === w)
    ? all.slice(from.length).join("_")
    : name;
}

/** The kinds of record to make: each with the entity's name, its label and its fields. */
export function kindsOf(report, id, only = null) {
  const taken = new Set();
  return report.content
    .filter((c) => !only || only.includes(c.name))
    .map((c) => {
      // entities of all plugins share one list, so the name starts with this plugin's
      const own = words(c.name)[0] === words(id)[0];
      let entity = own ? camel(c.name) : camel(`${id}_${c.name}`);
      while (taken.has(entity)) entity += "2";
      taken.add(entity);
      const fields = [
        { name: "title", type: "string", label: "Title", required: true },
      ];
      const names = new Set(["title", "uuid", "id"]);
      for (const f of c.fields) {
        const name = camel(
          f.as || withoutStart(withoutStart(f.name, "field"), c.name),
        );
        if (!name || names.has(name) || fields.length > MOST_FIELDS) continue;
        names.add(name);
        fields.push({
          name,
          type: f.type,
          label: said(f.label || inWords(name)),
          from: f.name,
          ...(f.refers ? { refers: f.refers } : {}),
          ...(f.required ? { required: true } : {}),
        });
      }
      return {
        from: c.name,
        source: c.source,
        public: c.public,
        entity,
        // operation ids start with the plugin's id (spec/05)
        operation: `${camel(id)}${upper(entity.startsWith(camel(id)) && entity !== camel(id) ? entity.slice(camel(id).length) : entity)}`,
        path: dashed(entity),
        label: said(c.label || inWords(withoutStart(c.name, id))),
        fields,
      };
    });
}

// what a plugin remembers about itself, which is no setting anybody chooses
const NOT_A_SETTING =
  /version|install|activat|notice|upgrad|updat|migrat|dismiss|flag$|timestamp|tracking|cache|_seen|onboarding|\*/i;
const SECRET =
  /secret|password|passwd|token|(?:^|_|\.)key$|api_?key|private_?key/i;
export function settingsOf(report, id) {
  const found = report.declares.find((d) => d.kind === "setting");
  const use = [];
  const leave = [];
  const names = new Set();
  for (const from of found ? found.names : []) {
    const last = from.slice(from.lastIndexOf(".") + 1);
    const name = camel(withoutStart(last, id));
    if (
      !name ||
      names.has(name) ||
      NOT_A_SETTING.test(last) ||
      use.length === MOST_SETTINGS
    )
      leave.push(from);
    else {
      names.add(name);
      use.push({ name, from, title: inWords(name), secret: SECRET.test(last) });
    }
  }
  return { use, leave };
}

function jobsOf(report) {
  const found = report.declares.filter((d) =>
    ["schedule", "queue"].includes(d.kind),
  );
  const names = new Set();
  const jobs = [];
  for (const from of found.flatMap((d) => d.names)) {
    const id = dashed(from);
    if (!/^[a-z]/.test(id) || names.has(id) || jobs.length === MOST_JOBS)
      continue;
    names.add(id);
    jobs.push({ id, from, handler: `${camel(id)}Job` });
  }
  return jobs;
}

/** The HAX hooks the scan came to, each with what it was on the old platform. */
function hooksOf(report, contracts) {
  return report.targets
    .filter((x) => x.to.startsWith("hook:"))
    .map((x) => ({
      contract: contracts.find((c) => c.name === x.to.slice("hook:".length)),
      from: x.from,
    }))
    .filter((x) => x.contract);
}

const OPERATIONS = ["List", "Get", "Save", "Delete"];
const SIGNED_IN = "[{ bearerAuth: [], siteTokenHeader: [] }]";
const ANYONE = "[{}, { bearerAuth: [] }]";

function openapi(kinds, title, id) {
  const lines = [
    "openapi: 3.1.0",
    `info: { title: ${js(title)}, version: 0.1.0 }`,
    "paths:",
  ];
  for (const k of kinds) {
    const properties = [
      "uuid: { type: string, maxLength: 64 }",
      ...k.fields.map(
        (f) =>
          `${f.name}: { type: ${f.type}${f.type === "string" ? `, maxLength: ${LONGEST}` : ""} }`,
      ),
    ].join(", ");
    const read = k.public ? ANYONE : SIGNED_IN;
    lines.push(
      `  /${k.path}:`,
      "    get:",
      `      operationId: ${k.operation}List`,
      `      summary: ${js(`Every record of ${k.label}, by title`)}`,
      `      security: ${read}`,
      '      responses: { "200": { description: OK } }',
      "    post:",
      `      operationId: ${k.operation}Save`,
      `      summary: ${js(`Add a record of ${k.label}, or change the one whose uuid is given`)}`,
      `      security: ${SIGNED_IN}`,
      `      requestBody: { content: { application/json: { schema: { type: object, properties: { ${properties} } } } } }`,
      '      responses: { "200": { description: OK }, "404": { description: No such record }, "422": { description: Not valid } }',
      `  /${k.path}/{uuid}:`,
      "    get:",
      `      operationId: ${k.operation}Get`,
      `      summary: ${js(`One record of ${k.label}`)}`,
      `      security: ${read}`,
      "      parameters: [{ name: uuid, in: path, required: true, schema: { type: string, maxLength: 64 } }]",
      '      responses: { "200": { description: OK }, "404": { description: No such record } }',
      "    delete:",
      `      operationId: ${k.operation}Delete`,
      `      summary: ${js(`Delete one record of ${k.label}`)}`,
      `      security: ${SIGNED_IN}`,
      "      parameters: [{ name: uuid, in: path, required: true, schema: { type: string, maxLength: 64 } }]",
      '      responses: { "200": { description: OK }, "404": { description: No such record } }',
    );
  }
  const own = camel(id);
  lines.push(
    "  /screen:",
    "    get:",
    `      operationId: ${own}Screen`,
    "      summary: The plugin's screen, every record by kind and title",
    `      security: ${SIGNED_IN}`,
    "      parameters:",
    "        - { name: page, in: query, schema: { type: integer, minimum: 1 } }",
    "        - { name: pageSize, in: query, schema: { type: integer, minimum: 1, maximum: 100 } }",
    "        - { name: kind, in: query, schema: { type: string, maxLength: 100 } }",
    '      responses: { "200": { description: The screen document } }',
    "  /screen/import:",
    "    post:",
    `      operationId: ${own}Import`,
    "      summary: Take in a file of records made by hax port records; one that is there already stays as it is",
    `      security: ${SIGNED_IN}`,
    "      requestBody: { content: { application/json: { schema: { type: object, required: [file], properties: { file: { type: object, required: [text], properties: { name: { type: string }, text: { type: string } } } } } } } }",
    '      responses: { "200": { description: OK }, "422": { description: Not a file of records of this plugin } }',
    "  /screen/delete:",
    "    post:",
    `      operationId: ${own}Remove`,
    "      summary: Delete the records checked on the screen",
    `      security: ${SIGNED_IN}`,
    "      requestBody: { content: { application/json: { schema: { type: object, required: [ids], properties: { ids: { type: array, items: { type: string } } } } } } }",
    '      responses: { "200": { description: OK } }',
  );
  return `${lines.join("\n")}\n`;
}

const VIEW_TYPES = { string: "text", integer: "number", number: "number" };
function entities(kinds) {
  const lines = ["entities:"];
  for (const k of kinds) {
    const shown = k.fields.filter(
      (f) =>
        VIEW_TYPES[f.type] &&
        /^(?!(?:id|search)$)[a-z][A-Za-z0-9]{0,39}$/.test(f.name),
    );
    lines.push(
      `  ${k.entity}:`,
      `    description: ${js(k.label)}`,
      "    primaryKey: uuid",
      "    scope: site",
      `    store: ${k.public ? "records" : "private-records"}`,
      `    requiredFields: [uuid, title]`,
      "    fields:",
      "      uuid: { type: string }",
      ...k.fields.map(
        (f) =>
          `      ${f.name}: { type: ${f.type}${f.from && f.from !== f.name ? `, note: ${js(`was ${said(f.from)}`)}` : ""} }`,
      ),
      "    views:",
      `      title: ${js(k.label)}`,
      ...(k.public ? [] : ["      private: true"]),
      "      fields:",
      ...shown.map(
        (f) =>
          `        ${f.name}: { title: ${js(f.label)}, type: ${VIEW_TYPES[f.type]} }`,
      ),
    );
  }
  return `${lines.join("\n")}\n`;
}

const DOCS = {
  List: (k) => [`Every record of ${k.label}, by title.`, "records"],
  Get: (k) => [`One record of ${k.label}.`, "the record, or a 404 response"],
  Save: (k) => [
    `Adds a record of ${k.label}, or changes the one whose uuid is given.`,
    "the stored record, or a 404 or 422 response",
  ],
  Delete: (k) => [
    `Deletes one record of ${k.label}.`,
    "whether it was deleted, or a 404 response",
  ],
};

function operationDoc(k, op, indent, isPhp) {
  const [what, gives] = DOCS[op](k);
  return [
    "/**",
    ` * Implements operation ${k.operation}${op}.`,
    " *",
    ` * ${what}`,
    " *",
    isPhp ? " * @param object $ctx" : " * @param {object} ctx",
    ...(op === "List"
      ? []
      : [isPhp ? " * @param array $req" : " * @param {object} req"]),
    isPhp
      ? ` * @return array  ${gives}.`
      : ` * @returns {Promise<object>}  ${gives}.`,
    " */",
  ]
    .map((l) => indent + l)
    .join("\n");
}
/** The operations of the plugin's screen: what each does and gives, and the function that does it. */
const SCREEN = {
  Screen: [
    "The plugin's screen: every record by kind and title, and a button that brings records in.",
    "the screen document (spec/07 7.1a)",
    "screen",
  ],
  Import: [
    "Takes in a file of records made by hax port records. One that is there already stays as it is, so a file can be sent twice.",
    "how many were added, were there and were refused, or a 422 response",
    "bringIn",
  ],
  Remove: [
    "Deletes the records checked on the screen.",
    "how many went",
    "removeMany",
  ],
};
const screenDoc = (id, op, indent, isPhp) =>
  [
    "/**",
    ` * Implements operation ${camel(id)}${op}.`,
    " *",
    ` * ${SCREEN[op][0]}`,
    " *",
    isPhp ? " * @param object $ctx" : " * @param {object} ctx",
    isPhp ? " * @param array $req" : " * @param {object} req",
    isPhp
      ? ` * @return array  ${SCREEN[op][1]}.`
      : ` * @returns {Promise<object>}  ${SCREEN[op][1]}.`,
    " */",
  ]
    .map((l) => indent + l)
    .join("\n");

const jobDoc = (job, indent, isPhp) =>
  [
    "/**",
    ` * Implements schedule ${job.id}.`,
    " *",
    ` * TODO: what this job does. It was ${said(job.from)}.`,
    " *",
    isPhp ? " * @param object $ctx" : " * @param {object} ctx",
    isPhp
      ? " * @return array  what was done."
      : " * @returns {Promise<object>}  what was done.",
    " */",
  ]
    .map((l) => indent + l)
    .join("\n");

function node({ id, title, kinds, jobs, hooks }) {
  const out = [
    `// ${said(title)} (Node). Mirrored in src/php/Plugin.php; both must return the same results.`,
  ];
  if (kinds.length)
    out.push(
      'import { randomUUID } from "node:crypto";',
      "",
      "// the most characters one value holds",
      `const MAX = ${LONGEST};`,
      "// the fields of each kind of record, and what each holds",
      "const KINDS = {",
      ...kinds.map(
        (k) =>
          `  ${k.entity}: { ${k.fields.map((f) => `${f.name}: "${f.type}"`).join(", ")} },`,
      ),
      "};",
      `const LABELS = { ${kinds.map((k) => `${k.entity}: ${quoted(k.label)}`).join(", ")} };`,
      `const TITLE = ${quoted(title)};`,
      `const OPERATION = "${camel(id)}";`,
      "const FILE_BYTES = 5 * 1024 * 1024;",
      "const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;",
      starter("records-node.txt"),
    );
  out.push("", "export default {");
  if (kinds.length) {
    const call = { List: "list", Get: "get", Save: "save", Delete: "remove" };
    out.push("  operations: {");
    for (const k of kinds)
      for (const op of OPERATIONS)
        out.push(
          operationDoc(k, op, "    ", false),
          `    async ${k.operation}${op}(ctx${op === "List" ? "" : ", req"}) {`,
          `      return ${call[op]}(ctx, "${k.entity}"${op === "List" ? "" : ", req"});`,
          "    },",
        );
    for (const op of Object.keys(SCREEN))
      out.push(
        screenDoc(id, op, "    ", false),
        `    async ${camel(id)}${op}(ctx, req) {`,
        `      return ${SCREEN[op][2]}(ctx, req);`,
        "    },",
      );
    out.push("  },");
  }
  for (const job of jobs)
    out.push(
      jobDoc(job, "  ", false),
      `  async ${job.handler}() {`,
      "    return {};",
      "  },",
    );
  if (hooks.length) {
    out.push("  hooks: {");
    for (const { contract } of hooks)
      out.push(
        `${docblock(contract, "    ", false)}    "${contract.name}": async (ctx) => {\n${stubBody(contract, false)}    },`,
      );
    out.push("  },");
  }
  out.push("};");
  return `${out.join("\n")}\n`;
}

function phpCode({ id, title, kinds, jobs, hooks }) {
  const out = [
    "<?php",
    `// ${said(title)} (PHP). Mirrors src/nodejs/index.js.`,
    `class ${studly(id)} {`,
  ];
  if (kinds.length)
    out.push(
      "  // the most characters one value holds",
      `  private const MAX = ${LONGEST};`,
      "  // the fields of each kind of record, and what each holds",
      "  private const KINDS = [",
      ...kinds.map(
        (k) =>
          `    ${php(k.entity)} => [${k.fields.map((f) => `${php(f.name)} => ${php(f.type)}`).join(", ")}],`,
      ),
      "  ];",
      `  private const LABELS = [${kinds.map((k) => `${php(k.entity)} => ${php(k.label)}`).join(", ")}];`,
      `  private const TITLE = ${php(title)};`,
      `  private const OPERATION = ${php(camel(id))};`,
      "  private const FILE_BYTES = 5242880;",
      "  private const UUID = '/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/D';",
      `\n${starter("records-php.txt").trimStart().replace(/^/, "  ")}`,
    );
  const call = { List: "all", Get: "one", Save: "save", Delete: "remove" };
  for (const k of kinds)
    for (const op of OPERATIONS)
      out.push(
        "",
        operationDoc(k, op, "  ", true),
        `  public function ${k.operation}${op}($ctx${op === "List" ? "" : ", $req"}) {`,
        `    return self::${call[op]}($ctx, ${php(k.entity)}${op === "List" ? "" : ", $req"});`,
        "  }",
      );
  if (kinds.length)
    for (const op of Object.keys(SCREEN))
      out.push(
        "",
        screenDoc(id, op, "  ", true),
        `  public function ${camel(id)}${op}($ctx, $req) {`,
        `    return self::${SCREEN[op][2]}($ctx, $req);`,
        "  }",
      );
  for (const job of jobs)
    out.push(
      "",
      jobDoc(job, "  ", true),
      `  public function ${job.handler}($ctx) {`,
      "    return [];",
      "  }",
    );
  for (const { contract } of hooks)
    out.push(
      "",
      `${docblock(contract, "  ", true)}  public function ${camelHook(contract.name)}($ctx) {\n${stubBody(contract, true)}  }`,
    );
  out.push("}");
  return `${out.join("\n")}\n`;
}

const SAMPLE = { integer: 3, number: 1.5, boolean: true, string: "words" };
const WRONG = { integer: "three", number: "much", boolean: "yes", string: 7 };
function cases(id, kinds) {
  const lines = [
    "# Executable cases (schema/test-case.schema.json in the spec). Run with hax-plugin-test .",
    `- id: ${id}-001`,
    '  title: "the plugin loads and is active"',
    '  given: "default settings"',
    '  when: "load"',
    '  then: "active, no errors"',
    "  run:",
    "    steps:",
    "      - rebuild: {}",
    `        expect: { status: 200, status_of: { ${id}: active } }`,
  ];
  let n = 1;
  const next = () => `${id}-${String(++n).padStart(3, "0")}`;
  for (const k of kinds) {
    const other = k.fields.find((f) => f.name !== "title");
    const more = other ? `, ${other.name}: ${js(SAMPLE[other.type])}` : "";
    lines.push(
      `- id: ${next()}`,
      `  title: ${js(`${k.label}: records are listed by title, read, changed and deleted`)}`,
      `  operation: ${k.operation}Save`,
      '  given: "two records"',
      '  when: "one is changed, then deleted"',
      '  then: "each call answers what is stored, and one that is gone is a 404"',
      "  run:",
      `    records: { ${k.entity}: [{ uuid: r2, title: B }, { uuid: r1, title: A }] }`,
      "    steps:",
      `      - call: { operation: ${k.operation}List }`,
      "        expect: { status: 200, body: [{ uuid: r1, title: A }, { uuid: r2, title: B }] }",
      `      - call: { operation: ${k.operation}Save, body: { uuid: r1, title: " C "${more} } }`,
      `        expect: { status: 200, body: { uuid: r1, title: C${more} } }`,
      `      - call: { operation: ${k.operation}Get, params: { uuid: r1 } }`,
      `        expect: { status: 200, body: { title: C${more} } }`,
      `      - call: { operation: ${k.operation}Delete, params: { uuid: r1 } }`,
      "        expect: { status: 200, body: { deleted: true } }",
      `      - call: { operation: ${k.operation}Get, params: { uuid: r1 } }`,
      "        expect: { status: 404 }",
      `- id: ${next()}`,
      `  title: ${js(`${k.label}: a record sent without a uuid is a new one`)}`,
      `  operation: ${k.operation}Save`,
      '  given: "nothing stored"',
      '  when: "a record is saved with only a title"',
      '  then: "it is stored under a uuid of its own"',
      "  parityIgnore: [uuid, id]",
      "  run:",
      "    steps:",
      `      - call: { operation: ${k.operation}Save, body: { title: New } }`,
      "        expect: { status: 200, body: { title: New } }",
      `      - call: { operation: ${k.operation}List }`,
      "        expect: { status: 200, body: [{ title: New }] }",
      `- id: ${next()}`,
      `  title: ${js(`${k.label}: what is not valid is refused`)}`,
      `  operation: ${k.operation}Save`,
      '  given: "nothing stored"',
      '  when: "a record comes without a title, for a uuid nobody has, or with a value of the wrong type"',
      '  then: "422, 404 and 422, and nothing is stored"',
      "  run:",
      "    steps:",
      `      - call: { operation: ${k.operation}Save, body: { title: "  " } }`,
      "        expect: { status: 422 }",
      `      - call: { operation: ${k.operation}Save, body: { uuid: nobody, title: A } }`,
      "        expect: { status: 404 }",
      `      - call: { operation: ${k.operation}Save, body: { ${other ? `title: A, ${other.name}: ${js(WRONG[other.type])}` : "title: 7"} } }`,
      "        expect: { status: 422 }",
      `      - call: { operation: ${k.operation}List }`,
      "        expect: { status: 200, body: [] }",
      `- id: ${next()}`,
      `  title: ${js(`${k.label}: ${k.public ? "visitors may read, and not write" : "visitors may neither read nor write"}`)}`,
      `  operation: ${k.operation}List`,
      '  given: "one record"',
      '  when: "someone who is not signed in lists, saves and deletes"',
      `  then: "${k.public ? "the list, then 401 twice" : "401 each time"}"`,
      "  run:",
      `    records: { ${k.entity}: [{ uuid: r1, title: A }] }`,
      "    steps:",
      `      - call: { operation: ${k.operation}List, credentials: none }`,
      `        expect: { status: ${k.public ? "200, body: [{ title: A }]" : "401"} }`,
      `      - call: { operation: ${k.operation}Save, credentials: none, body: { title: B } }`,
      "        expect: { status: 401 }",
      `      - call: { operation: ${k.operation}Delete, credentials: none, params: { uuid: r1 } }`,
      "        expect: { status: 401 }",
    );
  }
  if (kinds.length) {
    const own = camel(id);
    const { entity } = kinds[0];
    const uuid = (n) => `aaaaaaaa-0000-4000-8000-00000000000${n}`;
    const file = (records) =>
      js(JSON.stringify({ plugin: id, records: { [entity]: records } }));
    const send = (text) =>
      `      - call: { operation: ${own}Import, body: { file: { text: ${text} } } }`;
    lines.push(
      `- id: ${next()}`,
      '  title: "records are brought in once, and shown on the screen"',
      `  operation: ${own}Import`,
      '  given: "a file with two good records, one without a title and one without a uuid"',
      '  when: "it is sent, then sent again changed, one record is deleted, and a file of another plugin is sent"',
      '  then: "two are added, then none; two are refused; and the other file is a 422"',
      "  run:",
      "    steps:",
      send(
        file([
          { uuid: uuid(1), title: "A" },
          { uuid: uuid(2), title: "B" },
          { uuid: uuid(3), title: " " },
          { title: "C" },
        ]),
      ),
      "        expect: { status: 200, body: { added: 2, there: 0, refused: [{ error: title is needed }, { error: uuid is not valid }] } }",
      send(
        file([
          { uuid: uuid(1), title: "Z" },
          { uuid: uuid(2), title: "B" },
        ]),
      ),
      "        expect: { status: 200, body: { added: 0, there: 2, refused: [] } }",
      `      - call: { operation: ${own}Screen }`,
      `        expect: { status: 200, body: { blocks: [{ type: filters }, { type: table, rows: [{ id: "${entity}:${uuid(1)}", title: A }, { id: "${entity}:${uuid(2)}", title: B }] }, { type: actions }] } }`,
      `      - call: { operation: ${own}Remove, body: { ids: ["${entity}:${uuid(1)}", "nothing:x", "${entity}:gone"] } }`,
      "        expect: { status: 200, body: { deleted: 1 } }",
      send(js(JSON.stringify({ plugin: "another-plugin", records: {} }))),
      "        expect: { status: 422 }",
      send('"not json"'),
      "        expect: { status: 422 }",
      `      - call: { operation: ${own}Import, credentials: none, body: { file: { text: "{}" } } }`,
      "        expect: { status: 401 }",
    );
  }
  return `${lines.join("\n")}\n`;
}

const NAMES = 30;
/** What is left to do, as a list to tick off. */
function porting({ report, platform, kinds, settings, jobs, hooks }) {
  const lines = [
    `# Porting ${said(report.name)} from ${platform.label}`,
    "",
    `Written by \`hax port scaffold\` from a scan of ${said(report.name)}${report.version ? ` ${said(report.version)}` : ""}. Delete this file when everything in it is done or decided against.`,
    "",
    "Port what it does, not how it is written: copy no code from it.",
    "",
  ];
  const part = (title, about, items) => {
    if (!items.length) return;
    lines.push(`## ${title}`, "", ...(about ? [about, ""] : []));
    lines.push(...items.map((i) => `- [ ] ${i}`), "");
  };
  const many = (names) =>
    names.length > NAMES
      ? `${names.slice(0, NAMES).map(code).join(", ")} and ${names.length - NAMES} more`
      : names.map(code).join(", ");
  const { triage } = report;
  if (triage)
    part("Is it needed?", null, [
      `The table of known plugins says "${triage.verdict}"${triage.uses.length ? `, with ${triage.uses.map(code).join(", ")}` : ""}. ${triage.note || ""}`.trim() +
        " Keep only what that does not cover.",
    ]);
  part(
    "Records: made and working",
    "Each can be listed, read, saved and deleted, in Node and PHP, with tests.",
    kinds.map(
      (k) =>
        `${code(k.from)} is ${code(k.entity)}, with ${k.fields.length} fields. ${k.public ? "Visitors may read it, as they could before" : "Private: only people who can edit the site see it"}. Check that, drop the fields nobody uses, and say which are required.`,
    ),
  );
  const made = new Set(kinds.map((k) => k.from));
  const more = report.content.filter((c) => !made.has(c.name));
  part(
    "Records: not made",
    null,
    more.length
      ? [
          `${many(more.map((c) => c.name))}. Name the ones that are needed with \`--content\`, or leave them behind.`,
        ]
      : [],
  );
  part("Settings", null, [
    ...(settings.use.length
      ? [
          `${settings.use.length} are in \`config/settings.schema.json\`, all as text. Give each its real kind and a description, and drop the ones that no longer mean anything.`,
        ]
      : []),
    ...(settings.leave.length
      ? [
          `Left out, because they look like the old plugin's notes to itself: ${many(settings.leave)}.`,
        ]
      : []),
  ]);
  part(
    "Jobs",
    "Each is an empty function that runs once a night. Set the time it needs.",
    jobs.map((j) => `${code(j.from)} is ${code(j.id)}.`),
  );
  part(
    "Hooks",
    "Each is there and changes nothing yet. Remove the ones that turn out not to be needed.",
    hooks.map((h) => `${code(h.contract.name)}, from ${many(h.from)}.`),
  );
  const done = new Set([
    "postType",
    "contentEntity",
    "configEntity",
    "table",
    "field",
    "setting",
    "schedule",
    "queue",
  ]);
  part(
    "What else it adds",
    null,
    report.declares
      .filter((d) => !done.has(d.kind) && d.do !== "drop")
      .map((d) =>
        `${d.count} × ${code(d.kind)}${d.names.length ? `: ${many(d.names)}` : ""}. ${d.to.length ? `Becomes ${d.to.map(code).join(" or ")}.` : ""} ${d.note || ""}`.trim(),
      ),
  );
  // hooks left for the same reason stand together
  const reasons = new Map();
  for (const l of report.left) {
    const why = l.note || "Nothing is known of this one";
    reasons.set(why, [...(reasons.get(why) || []), l.hook]);
  }
  part(
    "To read in its code",
    "These hooks have no fixed answer. Find each, and work out what it was for.",
    [...reasons].map(
      ([why, names]) => `${many(names)}. ${why.replace(/\.$/, "")}.`,
    ),
  );
  part("Before it is done", null, [
    ...(kinds.length
      ? [
          `Bring the old records over. \`hax port records <file> --plugin <this folder>\` reads ${report.platform === "wordpress" ? "a dump of the old database, or a WordPress export," : "what the old site kept"} and writes a file. "Bring in records" on this plugin's screen takes it in, on either backend. \`port.json\` says which field came from where.`,
          "A text field may hold HTML from the old site. Clean it before it is put in a page.",
        ]
      : []),
    "`hax plugin validate --strict`, and `hax-plugin-check .` for both runtimes",
    "Answers that hold for other plugins go into the maps: https://github.com/haxtheweb/create/tree/main/src/lib/port",
  ]);
  return `${lines.join("\n").trimEnd()}\n`;
}

/** What hax port records needs to know: which old kind of record is which entity, and where each field came from. */
export const portOf = (report, id, kinds) => ({
  note: "Read by hax port records. Change it along with config/entities.yaml.",
  platform: report.platform,
  plugin: id,
  kinds: kinds.map((k) => ({
    from: k.from,
    source: k.source,
    public: k.public,
    entity: k.entity,
    label: k.label,
    fields: k.fields.map(({ name, type, from, refers }) => ({
      name,
      type,
      ...(from ? { from } : {}),
      ...(refers ? { refers } : {}),
    })),
  })),
});

/** The files of the plugin, path -> content. Nothing is written here. */
export function scaffoldPort(report, platform, { id, content = null } = {}) {
  const contracts = hookContracts();
  const title = said(report.name).trim() || id;
  // what visitors saw is what a site is about
  const kinds = kindsOf(report, id, content)
    .sort((a, b) => Number(b.public) - Number(a.public))
    .slice(0, MOST_KINDS);
  const settings = settingsOf(report, id);
  const jobs = jobsOf(report);
  const hooks = hooksOf(report, contracts);
  const needs = new Set(
    // records of its own need no capability; the rest is what the old one did, for whoever finishes it to look at
    hooks.some((h) => h.contract.name.startsWith("render."))
      ? ["output:inject"]
      : [],
  );
  if (settings.use.some((s) => s.secret)) needs.add("settings:secret");
  const all = { id, title, kinds, settings, jobs, hooks, report, platform };
  const files = {};
  const stores = [
    ...(kinds.some((k) => k.public)
      ? [
          "  - id: records          # public: it travels with the site",
          "    scope: site",
          "    file: records.json",
        ]
      : []),
    ...(kinds.some((k) => !k.public)
      ? [
          "  - id: private-records  # kept outside the site's folder, never published",
          "    scope: siteData",
          "    file: private-records.json",
        ]
      : []),
  ];
  files["plugin.yaml"] = `${[
    `# ${title}, started by \`hax port scaffold\`. PORTING.md lists what is left. Spec: https://github.com/haxtheweb/haxcms-plugins`,
    'specVersion: "0.1.0"',
    `id: ${id}`,
    `uuid: ${randomUUID()}`,
    `title: ${js(title)}`,
    `description: ${js(`TODO: one sentence on what ${title} does.`)}`,
    "version: 0.1.0",
    "enableScopes: [site]",
    "category: other",
    "icon: icons:extension",
    "tags: []",
    "docs: { readme: README.md, agents: AGENTS.md }",
    "license: Apache-2.0",
    "runtimes: [nodejs, php]",
    "entry:",
    "  nodejs: src/nodejs/index.js",
    "  php: src/php/Plugin.php",
    ...(kinds.length
      ? [
          "entities: config/entities.yaml",
          "datastores: config/datastores.yaml",
          "openapi: config/openapi.yaml",
          "admin: config/admin.yaml",
        ]
      : []),
    ...(settings.use.length
      ? ["settings: config/settings.schema.json", "settingsScope: site"]
      : []),
    // until somebody decides what a published copy shows
    "staticCapable: false",
    `capabilities: [${[...needs].map(js).join(", ")}]`,
    ...(jobs.length
      ? [
          "schedules:",
          ...jobs.flatMap((j, i) => [
            `  - id: ${j.id}`,
            `    title: ${js(inWords(j.id))}`,
            `    cron: "${(17 + i * 7) % 60} 3 * * *"`,
            `    handler: ${j.handler}`,
          ]),
        ]
      : []),
    ...(hooks.length
      ? [
          "hooks:",
          ...hooks.map((h) => {
            const own = h.contract.name.startsWith("entity.") && kinds.length;
            return `  - name: ${h.contract.name}${own ? `\n    entities: [${kinds.map((k) => k.entity).join(", ")}]` : ""}`;
          }),
        ]
      : []),
  ].join("\n")}\n`;
  if (kinds.length) {
    files["config/entities.yaml"] = entities(kinds);
    files["config/datastores.yaml"] = `stores:\n${stores.join("\n")}\n`;
    files["config/admin.yaml"] =
      `# Configure opens this screen: every record, and the button that brings the old ones in.\npanel:\n  title: ${js(title)}\n  group: Content\nscreen:\n  operation: ${camel(id)}Screen\n`;
    files["port.json"] =
      `${JSON.stringify(portOf(report, id, kinds), null, 2)}\n`;
    files["config/openapi.yaml"] = openapi(kinds, title, id);
  }
  if (settings.use.length) {
    files["config/settings.schema.json"] = `${JSON.stringify(
      {
        configure: settings.use.map((s) => ({
          property: s.name,
          title: s.title,
          description: `TODO: what this does. It was ${said(s.from)}`,
          inputMethod: "textfield",
          ...(s.secret ? { "x-secret": true } : {}),
        })),
      },
      null,
      2,
    )}\n`;
    files["config/settings.defaults.json"] = `${JSON.stringify(
      Object.fromEntries(
        settings.use.filter((s) => !s.secret).map((s) => [s.name, ""]),
      ),
      null,
      2,
    )}\n`;
  }
  files["src/nodejs/index.js"] = node(all);
  files["src/php/Plugin.php"] = phpCode(all);
  files[`tests/cases/${id}.yaml`] = cases(id, kinds);
  files["PORTING.md"] = porting(all);
  files["README.md"] =
    `# ${title}\n\nTODO: what this plugin does, for the people who will enable it.\n\nIt began as a port of a ${platform.label} plugin; what is left to do is in PORTING.md. Run \`node scripts/plugin-docs.mjs <this folder>\` from the spec repo to add the generated **What it implements** table.\n`;
  files["AGENTS.md"] =
    `# AGENTS.md (${id})\n\n## Purpose\nTODO\n\n## Rules\n- Every hook, operation and schedule keeps its "Implements ..." docblock (spec/02, 2.2).\n- Node and PHP must return identical results.\n- PORTING.md is the list of work. Copy no code from the plugin this began as.\n\n## Build, test, validate\n\`hax plugin validate --strict\`; \`hax-plugin-test .\`; every check: \`hax-plugin-check .\`.\n`;
  return { files, kinds, settings, jobs, hooks };
}
