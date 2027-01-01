// A site's forms, and what people sent with them, as the file the HAX forms plugin takes in (Import on its screen).
//
// Each old form is read as a list of questions, { key, label, type, … }, and each old submission as answers by those keys;
// `put` turns both into what the plugin keeps, so a new source only has to say what its forms look like. An entry can also
// be a page break (type "step") or a sum (type "calculation", with `sum` naming questions as {key}), and any entry can say
// when it is shown: `when` is one rule, { key, option?, test, value? }, or { match: "all"|"any", of: [ … ] } of them.
//
// Security (scanned-plugins-untrusted): PHP's serialized values and YAML are read as data. What people sent is private: an
// address of a computer, a browser or an account is never read from it.
import { createHash } from "node:crypto";
import yaml from "js-yaml";
import { readRows, unserialize } from "../dump.js";
import { uuidFor } from "../records.js";
import { postsOf, textOf } from "./events.js";

const MOST_QUESTIONS = 60;
const MOST_CHOICES = 100;
/** More boxes than this to tick are one long answer. */
const MOST_BOXES = 12;
const LINES = /\r\n|\r|\n/;
const isObject = (v) =>
  v !== null && typeof v === "object" && !Array.isArray(v);
const listOf = (v) =>
  v === undefined || v === null || v === "" || v === false
    ? []
    : Array.isArray(v)
      ? v.map(String)
      : isObject(v)
        ? Object.values(v).map(String)
        : [String(v)];
const one = (v) =>
  listOf(v)
    .filter((x) => x !== "")
    .join(", ");
const line = (v, most) =>
  [...textOf(v).replace(/\s+/g, " ")].slice(0, most).join("");
const inWords = (key) => {
  const s = String(key).replace(/[-_]+/g, " ").trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
};
/** A moment of a database that says no zone: taken as it stands. */
const momentOf = (v) => {
  const m = /^([1-9]\d{3}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})/.exec(String(v));
  return m ? `${m[1]}T${m[2]}Z` : "";
};
const momentAt = (seconds) =>
  Number(seconds) > 0 ? new Date(Number(seconds) * 1000).toISOString() : "";

// ---- when an entry is shown ----
const MOST_RULES = 20;
const OPPOSITE = { is: "not", not: "is", filled: "empty", empty: "filled" };
const allOf = (of) => ({ match: "all", of });
const anyOf = (of) => ({ match: "any", of });
/** "Hide when" said as "show when", or null when the plugin has no words for it. */
function opposite(when) {
  if (!when) return when;
  if (!when.of)
    return OPPOSITE[when.test] ? { ...when, test: OPPOSITE[when.test] } : null;
  const of = when.of.map(opposite);
  return of.includes(null)
    ? null
    : { match: when.match === "all" ? "any" : "all", of };
}
/** What a box is shown for, and what is in it: both have to hold. */
const both = (outer, inner) =>
  outer === undefined || inner === undefined
    ? outer === undefined
      ? inner
      : outer
    : outer === null || inner === null
      ? null
      : allOf([outer, inner]);
const NUMBER = /^-?\d{1,12}(?:\.\d{1,6})?$/;
/** One old rule about a question that is already there, as the plugin says it, or null. */
function ruleFor({ key, option, test, value }, places) {
  const at = places.get(String(key));
  if (!at) return null;
  const on = (field, yes) => ({ field, test: "is", value: String(yes) });
  const yes = test === "is" || test === "filled";
  if (at.boxes) {
    if (!OPPOSITE[test]) return null;
    const box = at.boxes.get(option ?? line(value ?? "", 200));
    if (box) return on(box, yes);
    // the whole list: any box, or none
    return option === undefined && (test === "filled" || test === "empty")
      ? {
          match: yes ? "any" : "all",
          rules: [...at.boxes.values()].map((b) => on(b, yes)),
        }
      : null;
  }
  const { name, type, options } = at;
  if (type === "checkbox") {
    const said =
      value === undefined || /^(?:1|true|yes|on)$/i.test(String(value));
    return ["above", "below"].includes(test) ? null : on(name, yes === said);
  }
  if (test === "filled" || test === "empty") return { field: name, test };
  if (!["is", "not", "above", "below"].includes(test)) return null;
  const wanted = line(value ?? "", 200);
  const counted = type === "number" || type === "calculation";
  if (
    wanted === "" ||
    (options && !options.includes(wanted)) ||
    (counted && !NUMBER.test(wanted)) ||
    (["above", "below"].includes(test) && !counted)
  )
    return null;
  return { field: name, test, value: wanted };
}
/** Conditions as the plugin keeps them, each list in one of the other kind joined with it. Null when a rule can't be said. */
function kept(when, places) {
  if (!when) return null;
  if (!when.of) return ruleFor(when, places);
  const rules = [];
  for (const w of when.of) {
    const r = kept(w, places);
    if (!r) return null;
    const list =
      r.rules && (r.match === when.match || r.rules.length === 1)
        ? r.rules
        : [r];
    for (const x of list)
      if (!rules.some((y) => JSON.stringify(y) === JSON.stringify(x)))
        rules.push(x);
  }
  return { match: when.match, rules };
}
/** When an entry is shown: undefined for always, null when it can't be said. A group can be in a list, and nothing in a group. */
function shownWhen(when, places) {
  if (when === undefined) return undefined;
  const said = kept(when, places);
  if (!said) return null;
  let top = said.rules ? said : { match: "all", rules: [said] };
  // one alone: a group is the list itself, and a rule is all there is
  if (top.rules.length === 1)
    top = top.rules[0].rules ? top.rules[0] : { ...top, match: "all" };
  const lists = [top, ...top.rules.filter((r) => r.rules)];
  return lists.some((l) => !l.rules.length || l.rules.length > MOST_RULES) ||
    lists.slice(1).some((l) => l.rules.some((r) => r.rules))
    ? null
    : top;
}

/** Old forms and submissions as the plugin keeps them. `forms` is a Map by the old id. */
function put(platform, source, forms, sent, left) {
  const records = { form: [], submission: [] };
  const made = new Map();
  for (const [id, f] of forms) {
    // two old sites can both have a form 5, so when it was made is part of what it is known by
    const uuid = uuidFor(platform, source, String(id), String(f.made || ""));
    const all = f.questions.filter((q) => q.label || q.key);
    const named = (q) => `${q.key} ${q.label}`;
    // one that is only sometimes asked can't be what the form always asks for
    let sometimes = false;
    const always = new Set();
    for (const q of all) {
      if (q.type === "step") sometimes = q.when !== undefined;
      if (!sometimes && q.when === undefined) always.add(q);
    }
    const emails = all.filter(
      (q) => q.type === "email" && q.required && always.has(q),
    );
    const names = all.filter(
      (q) =>
        q.type === "text" &&
        q.required &&
        always.has(q) &&
        /(?:^|[\s_-])name\b/i.test(named(q)) &&
        !/company|organi[sz]ation|user|file|event|school|team/i.test(named(q)),
    );
    // both asked for and both needed: the plugin asks for them itself
    const contact = emails.length === 1 && names.length === 1;
    const fields = [];
    const answers = [];
    const places = new Map();
    const add = (q, more, read) => {
      if (fields.length === MOST_QUESTIONS) {
        left.questions++;
        return "";
      }
      const name = `f${fields.length + 1}`;
      const showWhen = shownWhen(q.when, places);
      // better asked of everyone than lost; but then nobody has to answer what was not meant for them
      if (showWhen === null) left.conditions++;
      fields.push({
        name,
        label: line(more.label ?? (q.label || inWords(q.key)), 300) || name,
        ...(q.help ? { help: line(q.help, 500) } : {}),
        required: q.required === true && showWhen !== null,
        ...more.field,
        ...(showWhen ? { showWhen } : {}),
      });
      if (read) answers.push([name, (values) => read(values[q.key])]);
      if (!more.box && q.type !== "step")
        places.set(String(q.key), {
          name,
          type: more.field.type,
          options: more.field.options,
        });
      return name;
    };
    /** A sum with its questions by their new names, or "" when it counts with something that is not there. */
    const sumOf = (q) => {
      let whole = true;
      const formula = q.sum.replace(/\{([^{}]+)\}/g, (_, key) => {
        const at = places.get(key);
        if (
          !at ||
          !["number", "checkbox", "select", "radio", "calculation"].includes(
            at.type,
          )
        )
          whole = false;
        return whole ? `{${at.name}}` : "";
      });
      return whole ? formula : "";
    };
    for (const q of all) {
      if (contact && (q === emails[0] || q === names[0])) continue;
      if (q.type === "step") {
        add(q, { label: q.label || "Page", field: { type: "step" } });
        continue;
      }
      if (q.type === "calculation") {
        const formula = sumOf(q);
        if (!formula) {
          pass(left, "calculation");
          continue;
        }
        add(q, { field: { type: "calculation", formula } }, (v) => one(v));
        // what a choice counted as was its key
        for (const f of fields)
          if (formula.includes(`{${f.name}}`) && f.options && !f.worth) {
            const from = all.find(
              (x) => (places.get(String(x.key)) || {}).name === f.name,
            );
            const keys = new Map(
              [...((from && from.says) || [])].map(([k, v]) => [
                line(v, 200),
                k,
              ]),
            );
            const worth = f.options.map((o) =>
              NUMBER.test(String(keys.get(o) ?? ""))
                ? Number(keys.get(o))
                : null,
            );
            if (worth.some((n) => n !== null)) f.worth = worth;
          }
        continue;
      }
      const options = [
        ...new Set((q.options || []).map((o) => line(o, 200)).filter(Boolean)),
      ];
      const label = q.label || inWords(q.key);
      if (q.multiple && options.length && options.length <= MOST_BOXES) {
        const boxes = new Map();
        for (const option of options) {
          const name = add(
            { ...q, required: false },
            {
              box: true,
              label:
                options.length === 1 && q.label ? label : `${label}: ${option}`,
              field: { type: "checkbox" },
            },
            (v) =>
              v === undefined
                ? undefined
                : listOf(v)
                    .map((x) => line(x, 200))
                    .includes(option),
          );
          if (name) boxes.set(option, name);
        }
        places.set(String(q.key), { boxes });
      } else if (q.multiple)
        add(q, { field: { type: "textarea" } }, (v) => one(v));
      else if (q.type === "checkbox")
        add(q, { field: { type: "checkbox" } }, (v) =>
          v === undefined ? undefined : !/^(?:|0|no|false|off)$/i.test(one(v)),
        );
      else if (
        (q.type === "select" || q.type === "radio") &&
        options.length &&
        options.length <= MOST_CHOICES
      )
        add(q, { field: { type: q.type, options } }, (v) => line(one(v), 1000));
      else {
        const type = ["email", "textarea", "number", "date"].includes(q.type)
          ? q.type
          : "text";
        const limits = {};
        if (type === "number")
          for (const k of ["min", "max"])
            if (/^-?\d{1,12}(?:\.\d{1,6})?$/.test(String(q[k] ?? "")))
              limits[k] = Number(q[k]);
        add(q, { field: { type, ...limits } }, (v) => one(v));
      }
    }
    if (
      !contact &&
      !fields.some((f) => !["step", "calculation"].includes(f.type))
    ) {
      left.empty++;
      continue;
    }
    records.form.push({
      uuid,
      title: line(f.title, 200) || `${source} ${id}`,
      description: textOf(f.description || "").slice(0, 2000),
      from: contact ? "contact" : "anonymous",
      fields,
      submitLabel: line(f.submitLabel || "", 60),
      confirmation: textOf(f.confirmation || "").slice(0, 2000),
      open: f.open !== false,
      keepDays: 0,
    });
    made.set(String(id), {
      uuid,
      answers,
      name: contact ? names[0].key : "",
      email: contact ? emails[0].key : "",
    });
  }
  for (const s of sent) {
    const form = made.get(String(s.form));
    if (!form || !s.at) {
      left.lost++;
      continue;
    }
    const values = {};
    for (const [name, read] of form.answers) {
      const v = read(s.values);
      if (v !== undefined && v !== "") values[name] = v;
    }
    records.submission.push({
      id: `i${createHash("sha256")
        .update(JSON.stringify([form.uuid, s.source || source, s.id, s.at]))
        .digest("hex")
        .slice(0, 24)}`,
      form: form.uuid,
      at: s.at,
      ...(form.name
        ? { name: one(s.values[form.name]), email: one(s.values[form.email]) }
        : {}),
      ...(s.pageTitle ? { pageTitle: line(s.pageTitle, 200) } : {}),
      values,
    });
  }
  return records;
}
const nothingLeft = () => ({
  hidden: 0,
  spam: 0,
  lost: 0,
  empty: 0,
  questions: 0,
  conditions: 0,
  kinds: new Map(),
});
const pass = (left, kind) =>
  left.kinds.set(kind, (left.kinds.get(kind) || 0) + 1);

// ---- Contact Form 7, with Flamingo or CFDB7 for what was sent (WordPress) ----

const CF7_TYPES = {
  text: "text",
  textarea: "textarea",
  email: "email",
  url: "text",
  tel: "text",
  number: "number",
  range: "number",
  date: "date",
  select: "select",
  checkbox: "checkbox",
  radio: "radio",
  acceptance: "checkbox",
};
/** The questions in a Contact Form 7 template: HTML with a tag in brackets for each. */
export function questionsIn(template, left = nothingLeft()) {
  const text = String(template || "");
  const questions = [];
  let submitLabel = "";
  let from = 0;
  const TAG =
    /\[(\/?)([a-z][\w-]*)(\*?)((?:\s+(?:"[^"\][]*"|'[^'\][]*'|[^\s"'\][]+))*)\s*\/?\]/gi;
  for (const m of text.matchAll(TAG)) {
    const before = text.slice(from, m.index);
    from = m.index + m[0].length;
    const [, closes, type, star, rest] = m;
    if (closes) continue;
    const quoted = [...rest.matchAll(/"([^"]*)"|'([^']*)'/g)].map(
      (x) => x[1] ?? x[2],
    );
    const words = rest
      .replace(/"[^"]*"|'[^']*'/g, " ")
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    if (type === "submit") {
      submitLabel = quoted[0] || "";
      continue;
    }
    const kind = CF7_TYPES[type];
    const key = words[0];
    if (!kind || !key) {
      if (!/^(?:response|count)$/.test(type)) pass(left, type);
      continue;
    }
    const has = (word) => words.includes(word);
    const valueOf = (start) =>
      (words.find((w) => w.startsWith(`${start}:`)) || "").slice(
        start.length + 1,
      );
    // the words right before it, on the last line that has any
    const said =
      textOf(before)
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean)
        .pop() || "";
    const inside = text.slice(from).split(`[/${type}]`);
    const agreed =
      type === "acceptance" && inside.length > 1 ? textOf(inside[0]) : "";
    const options = quoted
      .map((o) => o.split("|")[0].trim())
      .slice(kind === "select" && has("first_as_label") ? 1 : 0);
    const isList = ["select", "checkbox", "radio"].includes(type);
    questions.push({
      key,
      label: (agreed || said).replace(/[\s:*]+$/, ""),
      type: type === "checkbox" && has("exclusive") ? "radio" : kind,
      required:
        type === "acceptance"
          ? !has("optional")
          : star === "*" || type === "radio",
      ...(isList ? { options } : {}),
      ...((type === "checkbox" && !has("exclusive")) ||
      (type === "select" && has("multiple"))
        ? { multiple: true }
        : {}),
      ...(kind === "number"
        ? { min: valueOf("min"), max: valueOf("max") }
        : {}),
    });
    if (agreed) from += inside[0].length;
  }
  return { questions, submitLabel };
}
/** A name as WordPress makes a key of it. */
const keyed = (name) =>
  String(name)
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "");
const unpacked = (v) => {
  const read = typeof v === "string" ? unserialize(v) : undefined;
  return read === undefined ? v : read;
};

const WPFORMS_TYPES = {
  text: "text",
  name: "text",
  email: "email",
  textarea: "textarea",
  phone: "text",
  url: "text",
  address: "textarea",
  number: "number",
  "number-slider": "number",
  rating: "number",
  "date-time": "text",
  select: "select",
  radio: "radio",
  checkbox: "checkbox",
  "gdpr-checkbox": "checkbox",
};
/**
 * JSON with its numbered keys in the order they were written: that order is the form's, and JavaScript would sort them.
 * They get a # in front, which entriesOf takes off again. A quote inside a text is written \\", so only keys match.
 */
const json = (text) => {
  try {
    return JSON.parse(String(text).replace(/([{,]\s*")(\d+"\s*:)/g, "$1#$2"));
  } catch {
    return null;
  }
};
const entriesOf = (v) =>
  Array.isArray(v)
    ? v.map((x, i) => [String(i), x])
    : Object.entries(isObject(v) ? v : {}).map(([k, x]) => [
        k.replace(/^#(?=\d+$)/, ""),
        x,
      ]);
const WPFORMS_TESTS = {
  "==": "is",
  "!=": "not",
  e: "empty",
  "!e": "filled",
  ">": "above",
  "<": "below",
};
/** Smart Conditional Logic: groups of rules, where any one group is enough. A choice is named by its number. */
function wpformsWhen(f, fields) {
  if (String(f.conditional_logic || "") !== "1") return undefined;
  const groups = [];
  for (const [, g] of entriesOf(f.conditionals)) {
    const group = [];
    for (const [, r] of entriesOf(g)) {
      // one that was never filled in
      if (!isObject(r) || String(r.field ?? "") === "") continue;
      const on = fields.find((x) => String(x.id) === String(r.field));
      const choices = new Map(entriesOf(on && on.choices));
      const choice = choices.get(String(r.value));
      group.push({
        key: String(r.field),
        test: WPFORMS_TESTS[r.operator],
        value: isObject(choice) ? textOf(choice.label) : String(r.value ?? ""),
      });
    }
    if (group.length) groups.push(group);
  }
  if (!groups.length) return undefined;
  if (groups.flat().some((r) => !r.test)) return null;
  const when = anyOf(groups.map(allOf));
  return f.conditional_type === "hide" ? opposite(when) : when;
}
function wpformOf(post, left) {
  const said = json(post.post_content);
  if (!isObject(said)) return null;
  const settings = isObject(said.settings) ? said.settings : {};
  const questions = [];
  const fields = entriesOf(said.fields).map(([key, f]) =>
    isObject(f) ? { ...f, id: f.id ?? key } : f,
  );
  for (const [key, f] of entriesOf(said.fields)) {
    if (!isObject(f)) continue;
    if (f.type === "pagebreak") {
      // the first names the first page, and the last closes the form
      if (f.position !== "bottom" && (f.position !== "top" || f.title))
        questions.push({
          key: `page ${f.id ?? key}`,
          label: textOf(f.title),
          type: "step",
        });
      continue;
    }
    const type = WPFORMS_TYPES[f.type];
    if (!type) {
      pass(left, String(f.type));
      continue;
    }
    const isList = ["select", "radio", "checkbox"].includes(f.type);
    questions.push({
      key: String(f.id ?? key),
      label: textOf(f.label),
      help: textOf(f.description),
      type,
      when: wpformsWhen(f, fields),
      required: String(f.required || "") === "1",
      ...(isList
        ? {
            options: entriesOf(f.choices).map(([, c]) =>
              textOf(isObject(c) ? c.label : ""),
            ),
          }
        : {}),
      ...(f.type === "checkbox" ||
      (f.type === "select" && String(f.multiple || "") === "1")
        ? { multiple: true }
        : {}),
    });
  }
  const [, confirmation] = entriesOf(settings.confirmations)[0] || [];
  return {
    title: settings.form_title || post.post_title,
    description: settings.form_desc,
    questions,
    submitLabel: settings.submit_text,
    confirmation:
      isObject(confirmation) && (confirmation.type || "message") === "message"
        ? confirmation.message
        : "",
  };
}

export async function fromWordPressForms({ file, tables, prefix }) {
  const rows = { cfdb7: [], entries: [] };
  const posts = await postsOf(
    file,
    tables,
    prefix,
    ["wpcf7_contact_form", "flamingo_inbound", "wpforms"],
    [
      { table: "db7_forms", each: (r) => rows.cfdb7.push(r) },
      { table: "wpforms_entries", each: (r) => rows.entries.push(r) },
    ],
  );
  const out = [];
  const all = [...posts.values()];
  const open = (p) => p.post_status === "publish";

  const contact = { left: nothingLeft(), forms: new Map(), sent: [] };
  const channels = new Map();
  for (const p of all.filter((x) => x.post_type === "wpcf7_contact_form")) {
    if (!open(p)) {
      contact.left.hidden++;
      continue;
    }
    const { questions, submitLabel } = questionsIn(p.meta._form, contact.left);
    const messages = unpacked(p.meta._messages);
    contact.forms.set(String(p.ID), {
      made: p.post_date_gmt,
      title: p.post_title,
      questions,
      submitLabel,
      confirmation: isObject(messages) ? messages.mail_sent_ok : "",
    });
    const own = unpacked(p.meta._flamingo);
    if (isObject(own) && own.channel) channels.set(`#${own.channel}`, p.ID);
    for (const name of [p.post_name, p.post_title])
      if (name && !channels.has(name)) channels.set(name, p.ID);
  }
  for (const p of all.filter((x) => x.post_type === "flamingo_inbound")) {
    if (!open(p)) {
      contact.left.spam++;
      continue;
    }
    const term = p.terms.find((t) => t.taxonomy === "flamingo_inbound_channel");
    const id =
      term &&
      (channels.get(`#${term.id}`) ??
        channels.get(term.slug) ??
        channels.get(term.name));
    const form = contact.forms.get(String(id));
    const values = {};
    for (const q of form ? form.questions : [])
      values[q.key] = unpacked(p.meta[`_field_${keyed(q.key)}`]);
    const meta = unpacked(p.meta._meta);
    contact.sent.push({
      source: "flamingo",
      id: p.ID,
      form: id,
      at: momentOf(p.post_date_gmt) || momentOf(p.post_date),
      pageTitle: isObject(meta) ? meta.post_title : "",
      values,
    });
  }
  for (const r of rows.cfdb7) {
    const values = unpacked(r.form_value);
    contact.sent.push({
      source: "cfdb7",
      id: r.form_id,
      form: r.form_post_id,
      at: momentOf(r.form_date),
      values: isObject(values) ? values : {},
    });
  }
  if (contact.forms.size || contact.sent.length || contact.left.hidden)
    out.push({
      from: "Contact Form 7",
      left: contact.left,
      records: put(
        "wordpress",
        "wpcf7",
        contact.forms,
        contact.sent,
        contact.left,
      ),
    });

  const wpf = { left: nothingLeft(), forms: new Map(), sent: [] };
  for (const p of all.filter((x) => x.post_type === "wpforms")) {
    const form = open(p) ? wpformOf(p, wpf.left) : null;
    if (form) wpf.forms.set(String(p.ID), { ...form, made: p.post_date_gmt });
    else wpf.left.hidden++;
  }
  for (const r of rows.entries) {
    if (/^(?:spam|trash|partial|abandoned)$/.test(String(r.status || ""))) {
      wpf.left.spam++;
      continue;
    }
    const form = wpf.forms.get(String(r.form_id));
    const values = {};
    for (const [key, f] of entriesOf(json(r.fields)))
      if (isObject(f)) {
        const id = String(f.id ?? key);
        const q = form && form.questions.find((x) => x.key === id);
        values[id] =
          q && q.multiple
            ? String(f.value ?? "")
                .split(LINES)
                .filter(Boolean)
            : f.value;
      }
    wpf.sent.push({
      id: r.entry_id,
      form: r.form_id,
      at: momentOf(r.date),
      values,
    });
  }
  if (wpf.forms.size || wpf.sent.length || wpf.left.hidden)
    out.push({
      from: "WPForms",
      left: wpf.left,
      records: put("wordpress", "wpforms", wpf.forms, wpf.sent, wpf.left),
    });
  return out;
}

// ---- Webform (Drupal) ----

const WEBFORM_TYPES = {
  textfield: "text",
  textarea: "textarea",
  text_format: "textarea",
  webform_document_file: null,
  email: "email",
  webform_email_confirm: "email",
  tel: "text",
  url: "text",
  number: "number",
  range: "number",
  webform_rating: "number",
  date: "date",
  datetime: "text",
  datelist: "text",
  webform_time: "text",
  checkbox: "checkbox",
  webform_terms_of_service: "checkbox",
  checkboxes: "checkbox",
  webform_checkboxes_other: "checkbox",
  radios: "radio",
  webform_radios_other: "radio",
  select: "select",
  webform_select_other: "select",
  webform_autocomplete: "text",
  webform_name: "text",
  webform_address: "textarea",
  webform_contact: "textarea",
  webform_likert: "textarea",
};
const HOLDERS =
  /^(?:container|fieldset|details|item|webform_section|webform_wizard_page|webform_flexbox|webform_card|webform_table|webform_table_row|form_element)$/;
const PAGES = /^(?:webform_wizard_page|webform_card)$/;
/** One condition of Drupal's #states, { ':input[name="key"]': { value: "x" } }, as groups of rules, or null. */
function stateOf(name, said) {
  const m =
    /^:input\[name="([^"[\]]+)(?:\[([^"\]]*)\])?(?:\[[^"\]]*\])*"\]$/.exec(
      name,
    );
  if (!m) return null;
  if (Array.isArray(said)) {
    // any of these, for the same question
    const all = said.filter((x) => x !== "or").map((x) => stateOf(name, x));
    return said.includes("xor") || all.includes(null) ? null : anyOf(all);
  }
  if (!isObject(said)) return null;
  const part = m[2];
  const at = {
    key: m[1],
    // `topics[art]` is one box of a list; `size[radios]` is the list that has an "other" beside it
    ...(part && !/^(?:radios|select|checkboxes)$/.test(part)
      ? { option: part }
      : {}),
  };
  const rules = [];
  for (const [k, v] of Object.entries(said)) {
    if (k === "checked" || k === "filled")
      rules.push({ ...at, test: v === false ? "empty" : "filled" });
    else if (k === "unchecked" || k === "empty")
      rules.push({ ...at, test: v === false ? "filled" : "empty" });
    else if (k === "value" && isObject(v)) {
      for (const [how, n] of Object.entries(v)) {
        if (how === "greater") rules.push({ ...at, test: "above", value: n });
        else if (how === "less") rules.push({ ...at, test: "below", value: n });
        else if (how === "greater_equal" || how === "less_equal")
          rules.push(
            anyOf([
              {
                ...at,
                test: how === "less_equal" ? "below" : "above",
                value: n,
              },
              { ...at, test: "is", value: n },
            ]),
          );
        // words with | between them; any other pattern is more than a rule can say
        else if (how === "pattern" && /^\^?\(?[\w |-]+\)?\$?$/.test(String(n)))
          rules.push({ ...at, test: "pattern", value: String(n) });
        else return null;
      }
    } else if (k === "value" || k === "!value") {
      const is = k === "value";
      rules.push(
        v === "" || v === null
          ? { ...at, test: is ? "empty" : "filled" }
          : { ...at, test: is ? "is" : "not", value: String(v) },
      );
    } else return null;
  }
  return rules.length ? allOf(rules) : null;
}
function statesOf(said) {
  if (Array.isArray(said)) {
    if (said.includes("xor") || said.includes("and")) return null;
    const all = said.filter((x) => x !== "or").map(statesOf);
    return all.length && !all.includes(null) ? anyOf(all) : null;
  }
  const all = Object.entries(isObject(said) ? said : {}).map(([k, v]) =>
    stateOf(k, v),
  );
  return all.length && !all.includes(null) ? allOf(all) : null;
}
/** When an element is shown: undefined for always, null for what can't be said. */
function webformWhen(e) {
  const states = isObject(e["#states"]) ? e["#states"] : {};
  const show = states.visible ?? states["visible-slide"];
  const hide = states.invisible ?? states["invisible-slide"];
  const shown = show === undefined ? undefined : statesOf(show);
  const hidden = hide === undefined ? undefined : statesOf(hide);
  return both(shown, opposite(hidden));
}
/** A computed field that only does sums: "{{ data.a * data.b }}", with the questions as {a}. "" for any other. */
function sumIn(e) {
  const said = String(e["#template"] ?? e["#value"] ?? "").trim();
  if (!said.startsWith("{{") || !said.endsWith("}}")) return "";
  const inside = said.slice(2, -2).trim();
  const rest = inside.replace(/\bdata\.\w+/g, "");
  return rest !== inside &&
    /^[-+*/().\d\s]*$/.test(rest) &&
    e["#display_on"] !== "none"
    ? inside.replace(/\bdata\.(\w+)/g, "{$1}")
    : "";
}
function elementsIn(elements, left, out = [], depth = 0, box = undefined) {
  for (const [key, e] of Object.entries(isObject(elements) ? elements : {})) {
    if (key.startsWith("#") || !isObject(e) || depth > 20) continue;
    const kind = String(e["#type"] || "");
    if (kind === "webform_actions") {
      out.submitLabel = e["#submit__label"] || out.submitLabel;
      continue;
    }
    if (
      HOLDERS.test(kind) ||
      (!kind && Object.keys(e).some((k) => !k.startsWith("#")))
    ) {
      const page = PAGES.test(kind);
      const at = out.length;
      const shown = both(box, webformWhen(e));
      // a page carries its own condition; any other box gives it to what is inside
      elementsIn(e, left, out, depth + 1, page ? undefined : shown);
      if (page && out.length > at)
        out.splice(at, 0, {
          key,
          label: textOf(e["#title"] || ""),
          type: "step",
          when: shown,
        });
      continue;
    }
    const sum = kind === "webform_computed_twig" ? sumIn(e) : "";
    if (sum) {
      out.push({
        key,
        label: textOf(e["#title"] || ""),
        type: "calculation",
        sum,
        when: both(box, webformWhen(e)),
      });
      continue;
    }
    const type = WEBFORM_TYPES[kind];
    if (!type) {
      pass(left, kind || key);
      continue;
    }
    const options = isObject(e["#options"]) ? e["#options"] : null;
    const isList =
      /^(?:checkboxes|radios|select|webform_(?:checkboxes|radios|select)_other)$/.test(
        kind,
      );
    out.push({
      key,
      label: textOf(e["#title"] || ""),
      help: textOf(e["#description"] || ""),
      type: isList && !options ? "text" : type,
      when: both(box, webformWhen(e)),
      // needed whenever it is shown is needed
      required:
        e["#required"] === true ||
        e["#required"] === "true" ||
        (isObject(e["#states"]) &&
          e["#states"].required !== undefined &&
          JSON.stringify(e["#states"].required) ===
            JSON.stringify(e["#states"].visible)),
      ...(isList && options
        ? {
            options: Object.values(options).map((o) => textOf(o)),
            says: new Map(
              Object.entries(options).map(([k, v]) => [k, textOf(v)]),
            ),
          }
        : {}),
      ...(/checkboxes/.test(kind) || e["#multiple"] ? { multiple: true } : {}),
      min: e["#min"],
      max: e["#max"],
    });
  }
  return out;
}
/** Rules that name a choice by its key, in its words. */
function rulesInWords(questions) {
  const byKey = new Map(questions.map((q) => [q.key, q]));
  const words = (r) => {
    const q = byKey.get(r.key);
    const says = (v) => (v === undefined ? v : String(inItsWords(q, v)));
    // told of every choice at once: said choice by choice
    const fits = {
      above: (k) => NUMBER.test(k) && Number(k) > Number(r.value),
      below: (k) => NUMBER.test(k) && Number(k) < Number(r.value),
      pattern: (k) => {
        const whole = /^\^.*\$$/.test(r.value);
        const parts = String(r.value)
          .replace(/[\^$()]/g, "")
          .split("|");
        return parts.some((p) => (whole ? k === p : k.includes(p)));
      },
    }[r.test];
    if (fits && q && q.says && !q.multiple) {
      const some = [...q.says].filter(([k]) => fits(String(k)));
      return some.length
        ? anyOf(some.map(([, v]) => ({ key: r.key, test: "is", value: v })))
        : { key: r.key, test: "none" };
    }
    return {
      ...r,
      ...(r.option === undefined ? {} : { option: line(says(r.option), 200) }),
      ...(r.value === undefined ? {} : { value: says(r.value) }),
    };
  };
  const each = (w) => (w.of ? { ...w, of: w.of.map(each) } : words(w));
  for (const q of questions) if (q.when) q.when = each(q.when);
  return questions;
}
/** Answers kept by the key of a choice, in its words. */
const inItsWords = (q, v) => (q && q.says ? q.says.get(String(v)) ?? v : v);

export async function fromWebform({ file, tables, prefix }) {
  const t = (name) => `${prefix}${name}`;
  const left = nothingLeft();
  const forms = new Map();
  const sent = new Map();
  const answers = [];
  if (tables.has(t("webform_component"))) {
    // Drupal 7: a form is a page, and each question a row
    const nodes = new Map();
    const parts = [];
    const pages = new Map();
    await readRows(
      file,
      tables,
      new Set([
        t("node"),
        t("webform"),
        t("webform_component"),
        t("webform_submissions"),
        t("webform_submitted_data"),
      ]),
      (table, r) => {
        if (table === t("node")) nodes.set(r.nid, r);
        else if (table === t("webform")) pages.set(r.nid, r);
        else if (table === t("webform_component")) parts.push(r);
        else if (table === t("webform_submissions")) {
          if (Number(r.is_draft)) left.spam++;
          else
            sent.set(r.sid, {
              id: r.sid,
              form: r.nid,
              at: momentAt(r.submitted),
              values: {},
            });
        } else
          answers.push({
            sid: r.sid,
            key: String(r.cid),
            part: "",
            value: r.data,
          });
      },
    );
    const D7 = {
      textfield: "text",
      textarea: "textarea",
      email: "email",
      number: "number",
      date: "text",
      time: "text",
      select: "select",
      grid: "textarea",
    };
    for (const [nid, page] of pages) {
      const node = nodes.get(nid);
      if (!node || Number(node.status) !== 1) {
        left.hidden++;
        continue;
      }
      const inside = (pid) =>
        parts
          .filter((c) => c.nid === nid && c.pid === pid)
          .sort((a, b) => a.weight - b.weight || a.cid - b.cid)
          .flatMap((c) => (c.type === "fieldset" ? inside(c.cid) : [c]));
      const questions = [];
      for (const c of inside(0)) {
        if (c.type === "pagebreak") {
          questions.push({
            key: String(c.cid),
            label: textOf(c.name),
            type: "step",
          });
          continue;
        }
        const type = D7[c.type];
        if (!type) {
          pass(left, String(c.type));
          continue;
        }
        const extra = unpacked(c.extra) || {};
        const says = new Map(
          String(extra.items || "")
            .split(LINES)
            .map((x) => x.trim())
            .filter((x) => x && !/^<.*>$/.test(x))
            .map((x) =>
              x.includes("|")
                ? [x.slice(0, x.indexOf("|")), x.slice(x.indexOf("|") + 1)]
                : [x, x],
            ),
        );
        questions.push({
          key: String(c.cid),
          label: textOf(c.name),
          help: textOf(extra.description || ""),
          type:
            c.type === "select" && !Number(extra.aslist || 0) ? "radio" : type,
          required: Number(c.required) === 1,
          ...(c.type === "select" ? { options: [...says.values()], says } : {}),
          ...(Number(extra.multiple || 0) ? { multiple: true } : {}),
          min: extra.min,
          max: extra.max,
        });
      }
      forms.set(String(nid), {
        made: node.created,
        title: node.title,
        questions,
        submitLabel: page.submit_text,
        confirmation: page.confirmation,
        open: Number(page.status) === 1,
      });
    }
  } else {
    await readRows(
      file,
      tables,
      new Set([
        t("config"),
        t("webform_submission"),
        t("webform_submission_data"),
      ]),
      (table, r) => {
        if (table === t("config")) {
          if (!String(r.name).startsWith("webform.webform.") || r.collection)
            return;
          const said = unpacked(r.data);
          if (!isObject(said)) return;
          let elements = {};
          try {
            elements = yaml.load(String(said.elements || "")) || {};
          } catch {
            // a form that cannot be read has no questions, which is said
          }
          const questions = rulesInWords(elementsIn(elements, left));
          const settings = isObject(said.settings) ? said.settings : {};
          forms.set(String(said.id), {
            made: said.uuid,
            title: said.title,
            description: said.description,
            questions,
            submitLabel: questions.submitLabel,
            confirmation: settings.confirmation_message,
            open: said.status !== "closed",
          });
        } else if (table === t("webform_submission")) {
          if (Number(r.in_draft)) left.spam++;
          else
            sent.set(r.sid, {
              id: r.sid,
              form: r.webform_id,
              at: momentAt(r.completed || r.created),
              values: {},
            });
        } else
          answers.push({
            sid: r.sid,
            key: String(r.name),
            part: String(r.property || ""),
            value: r.value,
          });
      },
    );
    // the ones Webform comes with
    for (const [id, f] of forms)
      if (!f.questions.length || /^template_|^example_|^test_/.test(id))
        forms.delete(id);
  }
  for (const a of answers) {
    const s = sent.get(a.sid);
    if (!s || a.value === null || a.value === "") continue;
    const form = forms.get(String(s.form));
    const q = form && form.questions.find((x) => x.key === a.key);
    const value = inItsWords(q, a.value);
    s.values[a.key] = Object.hasOwn(s.values, a.key)
      ? [...listOf(s.values[a.key]), value]
      : value;
  }
  if (!forms.size && !sent.size) return [];
  return [
    {
      from: "Webform",
      left,
      records: put("drupal", "webform", forms, [...sent.values()], left),
    },
  ];
}
