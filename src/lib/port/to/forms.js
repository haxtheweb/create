// A site's forms, and what people sent with them, as the file the HAX forms plugin takes in (Import on its screen).
//
// Each old form is read as a list of questions, { key, label, type, … }, and each old submission as answers by those keys;
// `put` turns both into what the plugin keeps, so a new source only has to say what its forms look like.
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

/** Old forms and submissions as the plugin keeps them. `forms` is a Map by the old id. */
function put(platform, source, forms, sent, left) {
  const records = { form: [], submission: [] };
  const made = new Map();
  for (const [id, f] of forms) {
    // two old sites can both have a form 5, so when it was made is part of what it is known by
    const uuid = uuidFor(platform, source, String(id), String(f.made || ""));
    const all = f.questions.filter((q) => q.label || q.key);
    const named = (q) => `${q.key} ${q.label}`;
    const emails = all.filter((q) => q.type === "email" && q.required);
    const names = all.filter(
      (q) =>
        q.type === "text" &&
        q.required &&
        /(?:^|[\s_-])name\b/i.test(named(q)) &&
        !/company|organi[sz]ation|user|file|event|school|team/i.test(named(q)),
    );
    // both asked for and both needed: the plugin asks for them itself
    const contact = emails.length === 1 && names.length === 1;
    const fields = [];
    const answers = [];
    const add = (q, more, read) => {
      if (fields.length === MOST_QUESTIONS) {
        left.questions++;
        return;
      }
      const name = `f${fields.length + 1}`;
      fields.push({
        name,
        label: line(more.label ?? (q.label || inWords(q.key)), 300) || name,
        ...(q.help ? { help: line(q.help, 500) } : {}),
        required: q.required === true,
        ...more.field,
      });
      answers.push([name, (values) => read(values[q.key])]);
    };
    for (const q of all) {
      if (contact && (q === emails[0] || q === names[0])) continue;
      const options = [
        ...new Set((q.options || []).map((o) => line(o, 200)).filter(Boolean)),
      ];
      const label = q.label || inWords(q.key);
      if (q.multiple && options.length && options.length <= MOST_BOXES) {
        for (const option of options)
          add(
            { ...q, required: false },
            {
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
    if (!contact && !fields.length) {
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
const json = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};
const entriesOf = (v) =>
  Array.isArray(v)
    ? v.map((x, i) => [String(i), x])
    : Object.entries(isObject(v) ? v : {});
function wpformOf(post, left) {
  const said = json(post.post_content);
  if (!isObject(said)) return null;
  const settings = isObject(said.settings) ? said.settings : {};
  const questions = [];
  for (const [key, f] of entriesOf(said.fields)) {
    if (!isObject(f)) continue;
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
function elementsIn(elements, left, out = [], depth = 0) {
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
      elementsIn(e, left, out, depth + 1);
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
      required: e["#required"] === true || e["#required"] === "true",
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
          const questions = elementsIn(elements, left);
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
