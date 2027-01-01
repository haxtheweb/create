// hax port records --to events|forms (haxtheweb/issues#3600). The dumps here are written by the test.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { INTO, intoFor, readInto } from "../../dist/lib/port/to/index.js";
import { ruleFor, textOf } from "../../dist/lib/port/to/events.js";
import { questionsIn } from "../../dist/lib/port/to/forms.js";
import { PLATFORMS } from "../../dist/lib/port/answer.js";
import { runPort } from "../../dist/lib/programs/port.js";

const dirs = [];
function dump(text, name = "a.sql") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hax-port-to-"));
  dirs.push(dir);
  fs.writeFileSync(path.join(dir, name), text);
  return path.join(dir, name);
}
test.after(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

const sql = (v) =>
  v === null || typeof v === "number"
    ? String(v)
    : `'${String(v).replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\r/g, "\\r").replace(/\n/g, "\\n")}'`;
/** A table and its rows as mysqldump writes them. */
const table = (name, columns, rows) =>
  `CREATE TABLE \`${name}\` (${columns.map((c) => `\`${c}\` text`).join(", ")});\n${rows.length ? `INSERT INTO \`${name}\` VALUES ${rows.map((r) => `(${columns.map((c) => sql(r[c] ?? null)).join(",")})`).join(",")};\n` : ""}`;
/** What PHP's serialize() makes of a value. */
const php = (v) =>
  Array.isArray(v) || (v && typeof v === "object")
    ? `a:${Object.keys(v).length}:{${Object.entries(v)
        .map(([k, x]) => `${/^\d+$/.test(k) ? `i:${k};` : php(k)}${php(x)}`)
        .join("")}}`
    : typeof v === "number"
      ? `i:${v};`
      : typeof v === "boolean"
        ? `b:${v ? 1 : 0};`
        : `s:${Buffer.byteLength(v)}:"${v}";`;

function wordpress(posts, more = "") {
  const metas = posts.flatMap((p) =>
    Object.entries(p.meta || {}).map(([meta_key, meta_value]) => ({
      post_id: p.ID,
      meta_key,
      meta_value,
    })),
  );
  return (
    table(
      "wp_posts",
      [
        "ID",
        "post_type",
        "post_status",
        "post_password",
        "post_title",
        "post_name",
        "post_content",
        "post_date_gmt",
      ],
      posts.map((p) => ({
        post_status: "publish",
        post_password: "",
        post_name: "",
        post_content: "",
        post_date_gmt: "2020-01-02 03:04:05",
        ...p,
      })),
    ) +
    table("wp_postmeta", ["post_id", "meta_key", "meta_value"], metas) +
    more
  );
}
const terms = (list) =>
  table("wp_terms", ["term_id", "name", "slug"], list) +
  table(
    "wp_term_taxonomy",
    ["term_taxonomy_id", "term_id", "taxonomy"],
    list.map((t) => ({ term_taxonomy_id: t.term_id + 100, ...t })),
  ) +
  table(
    "wp_term_relationships",
    ["object_id", "term_taxonomy_id"],
    list.flatMap((t) =>
      t.on.map((object_id) => ({
        object_id,
        term_taxonomy_id: t.term_id + 100,
      })),
    ),
  );

test("every source is a plugin the triage tables know, and is found from it", () => {
  for (const [plugin, platforms] of Object.entries(INTO))
    for (const [platform, { plugins }] of Object.entries(platforms))
      for (const id of plugins)
        assert.equal(
          PLATFORMS[platform].triage.plugins.some((p) => p.id === id) &&
            intoFor(platform, id),
          plugin,
          id,
        );
  assert.equal(intoFor("wordpress", "akismet"), null);
  assert.equal(intoFor("grav", "form"), null);
});

test("HTML becomes its words, a line for each paragraph", () => {
  assert.equal(
    textOf(
      "<!-- wp:x --><p>One <b>two</b><br>three &amp; 4 < 5</p><script>x()</script><ul><li>a</li><li>b</li></ul>",
    ),
    "One two\nthree & 4 < 5\na\nb",
  );
});

test("The Events Calendar: what was public, at its exact time, with its venue", async () => {
  const file = dump(
    wordpress(
      [
        {
          ID: 1,
          post_type: "tribe_events",
          post_title: 'Walk, "late"',
          post_content: "<p>Coat</p>",
          meta: {
            _EventStartDate: "2030-07-04 21:00:00",
            _EventEndDate: "2030-07-05 01:30:00",
            _EventStartDateUTC: "2030-07-05 01:00:00",
            _EventEndDateUTC: "2030-07-05 05:30:00",
            _EventTimezone: "America/New_York",
            _EventVenueID: "9",
            _EventCost: "5",
            _EventCurrencySymbol: "$",
          },
        },
        {
          ID: 2,
          post_type: "tribe_events",
          post_title: "Fair",
          meta: {
            _EventStartDate: "2030-08-01 00:00:00",
            _EventEndDate: "2030-08-03 23:59:59",
            _EventAllDay: "yes",
            _EventTimezone: "UTC-4",
            _tribe_events_status: "canceled",
          },
        },
        {
          ID: 3,
          post_type: "tribe_events",
          post_title: "SECRET",
          post_status: "draft",
          meta: { _EventStartDate: "2030-08-01 10:00:00" },
        },
        {
          ID: 4,
          post_type: "tribe_events",
          post_title: "SECRET",
          post_password: "x",
          meta: { _EventStartDate: "2030-08-01 10:00:00" },
        },
        { ID: 5, post_type: "tribe_events", post_title: "No date" },
        {
          ID: 6,
          post_type: "tribe_events",
          post_title: "Old",
          meta: { _EventStartDate: "2010-01-01 08:00:00", _EventVenueID: "10" },
        },
        {
          ID: 9,
          post_type: "tribe_venue",
          post_title: "Pier &amp; Hall",
          meta: {
            _VenueAddress: "1 Sea Rd",
            _VenueCity: "Rye",
            _VenueStateProvince: "NY",
            _VenueZip: "10580",
          },
        },
        {
          ID: 10,
          post_type: "tribe_venue",
          post_title: "SECRET",
          post_status: "private",
        },
      ],
      terms([
        {
          term_id: 1,
          name: "Walks &amp; talks",
          slug: "w",
          taxonomy: "tribe_events_cat",
          on: [1],
        },
        {
          term_id: 2,
          name: "Zoo",
          slug: "z",
          taxonomy: "tribe_events_cat",
          on: [1],
        },
      ]),
    ),
  );
  const [r] = await readInto("events", file);
  assert.equal(r.count.events, 3);
  assert.deepEqual(r.left, {
    hidden: 2,
    noDate: 1,
    categories: 1,
    long: 0,
    apart: 0,
  });
  assert.equal(r.files[0].name, "events.csv");
  assert.equal(
    r.files[0].text,
    [
      "Event,Start date,End,Time zone,Venue,Address,Category,Status,Description,ID",
      '"Walk, ""late""",2030-07-05T01:00:00Z,2030-07-05T05:30:00Z,America/New_York,Pier & Hall,"1 Sea Rd, Rye, NY 10580",Walks & talks,,"Coat\n\nCost: $5",the-events-calendar-1-20200102030405',
      "Fair,2030-08-01,2030-08-03,,,,,cancelled,,the-events-calendar-2-20200102030405",
      "Old,2010-01-01 08:00,,,,,,,,the-events-calendar-6-20200102030405",
      "",
    ].join("\r\n"),
  );
});

test("more events than one import takes go in more files", async () => {
  const posts = Array.from({ length: 501 }, (_, i) => ({
    ID: i + 1,
    post_type: "tribe_events",
    post_title: `E${i}`,
    meta: { _EventStartDate: "2030-01-01 10:00:00" },
  }));
  const [r] = await readInto("events", dump(wordpress(posts)));
  assert.deepEqual(
    r.files.map((f) => [f.name, f.text.trim().split("\r\n").length]),
    [
      ["events-1.csv", 501],
      ["events-2.csv", 2],
    ],
  );
});

const joomla = (rows) =>
  table("j_extensions", ["id"], []) +
  table("j_assets", ["id"], []) +
  table("j_categories", ["id", "title"], [{ id: 5, title: "Music; loud" }]) +
  table(
    "j_jevents_vevent",
    ["ev_id", "catid", "uid", "detail_id", "state", "access", "tzid"],
    rows.events,
  ) +
  table(
    "j_jevents_vevdetail",
    [
      "evdet_id",
      "summary",
      "description",
      "location",
      "state",
      "noendtime",
      "url",
      "status",
    ],
    rows.details,
  ) +
  table(
    "j_jevents_rrule",
    ["eventid", "freq", "rinterval", "byday", "bymonthday", "irregulardates"],
    rows.rules || [],
  ) +
  table(
    "j_jevents_repetition",
    ["rp_id", "eventid", "eventdetail_id", "startrepeat", "endrepeat"],
    rows.dates,
  ) +
  table(
    "j_jevents_exception",
    ["rp_id", "eventid", "exception_type", "startrepeat", "oldstartrepeat"],
    rows.changes || [],
  );

test("JEvents: a rule stays a rule, without the dates that were dropped or moved", async () => {
  const at = (rp_id, eventid, eventdetail_id, day, from, to) => ({
    rp_id,
    eventid,
    eventdetail_id,
    startrepeat: `${day} ${from}:00`,
    endrepeat: `${day} ${to}`,
  });
  const file = dump(
    joomla({
      events: [
        {
          ev_id: 1,
          catid: 5,
          uid: "weekly",
          detail_id: 1,
          state: 1,
          access: 1,
          tzid: "Europe/Paris",
        },
        {
          ev_id: 2,
          catid: 5,
          uid: "hidden",
          detail_id: 2,
          state: 0,
          access: 1,
          tzid: "",
        },
        {
          ev_id: 3,
          catid: 5,
          uid: "members",
          detail_id: 2,
          state: 1,
          access: 2,
          tzid: "",
        },
        {
          ev_id: 4,
          catid: 0,
          uid: "odd",
          detail_id: 4,
          state: 1,
          access: 1,
          tzid: "",
        },
      ],
      details: [
        {
          evdet_id: 1,
          summary: "Choir, weekly",
          description: "<p>Sing; loud</p>",
          location: "Hall",
          state: 1,
          noendtime: 0,
        },
        { evdet_id: 2, summary: "SECRET", state: 1 },
        {
          evdet_id: 3,
          summary: "Choir, moved",
          location: "Cellar",
          state: 1,
          noendtime: 0,
        },
        {
          evdet_id: 4,
          summary: "Odd",
          location: "77",
          state: 1,
          noendtime: 1,
          status: "CANCELLED",
        },
      ],
      rules: [
        {
          eventid: 1,
          freq: "WEEKLY",
          rinterval: 1,
          byday: "TU",
          irregulardates: "",
        },
        {
          eventid: 4,
          freq: "IRREGULAR",
          rinterval: 1,
          byday: "",
          irregulardates: "[1]",
        },
      ],
      dates: [
        at(1, 1, 1, "2030-10-15", "19:00", "20:30:00"),
        at(2, 1, 1, "2030-10-22", "19:00", "20:30:00"),
        at(4, 1, 3, "2030-11-06", "18:00", "19:00:00"),
        at(5, 1, 1, "2030-11-12", "19:00", "20:30:00"),
        at(6, 2, 2, "2030-11-12", "19:00", "20:30:00"),
        at(7, 3, 2, "2030-11-12", "19:00", "20:30:00"),
        at(8, 4, 4, "2030-12-01", "00:00", "23:59:59"),
        at(9, 4, 4, "2030-12-31", "00:00", "23:59:59"),
      ],
      changes: [
        {
          rp_id: 3,
          eventid: 1,
          exception_type: 0,
          startrepeat: "2030-10-29 19:00:00",
          oldstartrepeat: "0000-00-00 00:00:00",
        },
        {
          rp_id: 4,
          eventid: 1,
          exception_type: 1,
          startrepeat: "2030-11-06 18:00:00",
          oldstartrepeat: "2030-11-05 19:00:00",
        },
      ],
    }),
  );
  const [r] = await readInto("events", file);
  const { text } = r.files[0];
  assert.equal(r.files[0].name, "events.ics");
  assert.deepEqual(r.left, {
    hidden: 2,
    noDate: 0,
    long: 0,
    apart: 1,
    places: 2,
  });
  assert.match(
    text,
    /UID:weekly\r\nDTSTART;TZID=Europe\/Paris:20301015T190000\r\nDTEND;TZID=Europe\/Paris:20301015T203000\r\nSUMMARY:Choir\\, weekly\r\nLOCATION:Hall\r\nDESCRIPTION:Sing\\; loud\r\nCATEGORIES:Music\\; loud\r\nRRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20301112\r\nEXDATE;TZID=Europe\/Paris:20301029T190000\r\nEXDATE;TZID=Europe\/Paris:20301105T190000\r\nEND:VEVENT/,
  );
  assert.match(
    text,
    /UID:weekly\/2030-11-06\/moved\r\nDTSTART;TZID=Europe\/Paris:20301106T180000/,
  );
  // a day that lasts all day ends the day after, over the end of a year too
  assert.match(
    text,
    /UID:odd\/2030-12-31\r\nDTSTART;VALUE=DATE:20301231\r\nDTEND;VALUE=DATE:20310101\r\nSUMMARY:Odd\r\nSTATUS:CANCELLED/,
  );
  assert.doesNotMatch(text, /SECRET|77/);
});

test("only a rule the events plugin keeps is one", () => {
  const rule = (r, first = "2030-10-15") => ruleFor(r, first, "2030-12-31");
  assert.equal(
    rule({ freq: "daily", rinterval: 2 }),
    "FREQ=DAILY;INTERVAL=2;UNTIL=20301231",
  );
  assert.equal(
    rule({ freq: "MONTHLY", byday: "+3TU" }),
    "FREQ=MONTHLY;BYDAY=3TU;UNTIL=20301231",
  );
  assert.equal(
    rule({ freq: "MONTHLY", bymonthday: "+15" }),
    "FREQ=MONTHLY;UNTIL=20301231",
  );
  assert.equal(
    rule({ freq: "YEARLY", bymonth: "10" }),
    "FREQ=YEARLY;UNTIL=20301231",
  );
  for (const r of [
    { freq: "WEEKLY", byday: "MO" },
    { freq: "WEEKLY", byday: "+1TU" },
    { freq: "MONTHLY", byday: "+1TU,+3TU" },
    { freq: "MONTHLY", bymonthday: "1,15" },
    { freq: "YEARLY", byyearday: "200" },
    { freq: "DAILY", bysetpos: "1" },
    { freq: "IRREGULAR" },
    {},
  ])
    assert.equal(rule(r), "", JSON.stringify(r));
});

test("a Contact Form 7 template is read for its questions", () => {
  const { questions, submitLabel } = questionsIn(
    `<label> Your name *\n [text* your-name placeholder "Name"] </label>\n<p>Age:<br>[number age min:5 max:99]</p>[select bus first_as_label "Pick" "Early" "Late|l@x.test"] Food [checkbox food "Meat" "Fish"] [checkbox one exclusive "A" "B"] [file cv] [acceptance ok] I <b>agree</b> [/acceptance] [acceptance news optional] News [/acceptance] [submit "Go"]`,
  );
  assert.equal(submitLabel, "Go");
  assert.deepEqual(
    questions.map(({ key, label, type, required, options, multiple, min }) => [
      key,
      label,
      type,
      required,
      options,
      multiple,
      min,
    ]),
    [
      ["your-name", "Your name", "text", true, undefined, undefined, undefined],
      ["age", "Age", "number", false, undefined, undefined, "5"],
      ["bus", "", "select", false, ["Early", "Late"], undefined, undefined],
      ["food", "Food", "checkbox", false, ["Meat", "Fish"], true, undefined],
      ["one", "", "radio", false, ["A", "B"], undefined, undefined],
      ["ok", "I agree", "checkbox", true, undefined, undefined, undefined],
      ["news", "News", "checkbox", false, undefined, undefined, undefined],
    ],
  );
  const start = Date.now();
  questionsIn("[a ".repeat(100000));
  questionsIn(`[a${" ".repeat(100000)}`);
  assert.ok(Date.now() - start < 5000);
});

const CF7 = (at = "2020-01-02 03:04:05") =>
  wordpress(
    [
      {
        ID: 1,
        post_type: "wpcf7_contact_form",
        post_title: "Contact",
        post_name: "contact",
        post_date_gmt: at,
        meta: {
          _form:
            '<label>Your name [text* your-name]</label><label>Mail [email* your-email]</label><label>Say [textarea Message]</label>Topics [checkbox topics "Art" "Sea"]',
          _messages: php({ mail_sent_ok: "Thanks" }),
        },
      },
      {
        ID: 2,
        post_type: "flamingo_inbound",
        post_title: "Hi",
        post_date_gmt: "2021-02-03 04:05:06",
        meta: {
          "_field_your-name": "Ada",
          "_field_your-email": "ada@x.test",
          _field_message: "One\nTwo",
          _field_topics: php(["Sea"]),
          _meta: php({
            remote_ip: "203.0.113.9",
            user_agent: "SecretBrowser",
            user_login: "boss",
            post_title: "Reach us",
          }),
        },
      },
      {
        ID: 3,
        post_type: "flamingo_inbound",
        post_status: "flamingo-spam",
        meta: { "_field_your-name": "SPAM" },
      },
      {
        ID: 4,
        post_type: "flamingo_inbound",
        meta: { "_field_your-name": "No form" },
      },
    ],
    terms([
      {
        term_id: 7,
        name: "Contact",
        slug: "contact",
        taxonomy: "flamingo_inbound_channel",
        on: [2, 3],
      },
    ]) +
      table(
        "wp_db7_forms",
        ["form_id", "form_post_id", "form_value", "form_date"],
        [
          {
            form_id: 1,
            form_post_id: 1,
            form_value: php({
              "your-name": "Bo",
              "your-email": "bo@x.test",
              topics: ["Art"],
            }),
            form_date: "2021-02-04 04:05:06",
          },
        ],
      ),
  );

test("Contact Form 7: the form, and what was sent from Flamingo and CFDB7, without who sent it from where", async () => {
  const [r] = await readInto("forms", dump(CF7()));
  const { form, submission } = r.records;
  assert.equal(form.length, 1);
  assert.equal(form[0].from, "contact");
  assert.equal(form[0].confirmation, "Thanks");
  assert.deepEqual(
    form[0].fields.map((f) => [f.name, f.type, f.label]),
    [
      ["f1", "textarea", "Say"],
      ["f2", "checkbox", "Topics: Art"],
      ["f3", "checkbox", "Topics: Sea"],
    ],
  );
  assert.deepEqual(
    submission.map(({ id, form: of, ...s }) => s),
    [
      {
        at: "2021-02-03T04:05:06Z",
        name: "Ada",
        email: "ada@x.test",
        pageTitle: "Reach us",
        values: { f1: "One\nTwo", f2: false, f3: true },
      },
      {
        at: "2021-02-04T04:05:06Z",
        name: "Bo",
        email: "bo@x.test",
        values: { f2: true, f3: false },
      },
    ],
  );
  for (const s of submission) {
    assert.match(s.id, /^i[0-9a-f]{24}$/);
    assert.equal(s.form, form[0].uuid);
  }
  assert.equal(r.left.spam, 1);
  assert.equal(r.left.lost, 1);
  assert.doesNotMatch(
    JSON.stringify(r.records),
    /203\.0|SecretBrowser|boss|SPAM/,
  );
  // the same site again is the same; another site's form 1 is another form
  const [again] = await readInto("forms", dump(CF7()));
  assert.deepEqual(again.records, r.records);
  const [other] = await readInto("forms", dump(CF7("2022-01-01 00:00:00")));
  assert.notEqual(other.records.form[0].uuid, form[0].uuid);
  assert.notEqual(other.records.submission[0].id, submission[0].id);
});

test("WPForms: its form and entries", async () => {
  const content = {
    fields: {
      0: { id: "0", type: "name", label: "Name", required: "1" },
      1: { id: "1", type: "email", label: "Mail", required: "1" },
      2: {
        id: "2",
        type: "checkbox",
        label: "Topics",
        choices: { 1: { label: "Art" }, 2: { label: "Sea" } },
      },
      3: { id: "3", type: "file-upload", label: "CV" },
    },
    settings: {
      form_title: "Say hi",
      submit_text: "Go",
      confirmations: { 1: { type: "message", message: "<p>Ta</p>" } },
    },
  };
  const entry = (entry_id, status, name) => ({
    entry_id,
    form_id: 1,
    status,
    date: "2025-01-02 03:04:05",
    ip_address: "203.0.113.9",
    fields: JSON.stringify({
      0: { id: 0, value: name },
      1: { id: 1, value: "cy@x.test" },
      2: { id: 2, value: "Art\nSea" },
    }),
  });
  const file = dump(
    wordpress(
      [
        {
          ID: 1,
          post_type: "wpforms",
          post_title: "x",
          post_content: JSON.stringify(content),
        },
      ],
      table(
        "wp_wpforms_entries",
        ["entry_id", "form_id", "status", "date", "ip_address", "fields"],
        [entry(1, "", "Cy"), entry(2, "spam", "SPAM")],
      ),
    ),
  );
  const [r] = await readInto("forms", file);
  assert.equal(r.from, "WPForms");
  assert.equal(r.records.form[0].title, "Say hi");
  assert.equal(r.records.form[0].confirmation, "Ta");
  assert.deepEqual(
    r.records.submission.map((s) => [s.name, s.values]),
    [["Cy", { f1: true, f2: true }]],
  );
  assert.deepEqual([...r.left.kinds], [["file-upload", 1]]);
  assert.equal(r.left.spam, 1);
});

const drupal = (elements, extra = {}) =>
  table("users_field_data", ["uid"], []) +
  table(
    "config",
    ["collection", "name", "data"],
    [
      {
        collection: "",
        name: "webform.webform.contact",
        data: php({
          uuid: "u1",
          status: "open",
          id: "contact",
          title: "Contact",
          elements,
          settings: { confirmation_message: "<p>Ta</p>" },
          ...extra,
        }),
      },
      {
        collection: "language.fr",
        name: "webform.webform.contact",
        data: php({ title: "FR" }),
      },
    ],
  ) +
  table(
    "webform_submission",
    [
      "sid",
      "webform_id",
      "created",
      "completed",
      "in_draft",
      "remote_addr",
      "uid",
    ],
    [
      {
        sid: 1,
        webform_id: "contact",
        created: 1600000000,
        completed: 1600000005,
        in_draft: 0,
        remote_addr: "203.0.113.9",
        uid: 7,
      },
      {
        sid: 2,
        webform_id: "contact",
        created: 1600000000,
        completed: null,
        in_draft: 1,
      },
    ],
  ) +
  table(
    "webform_submission_data",
    ["webform_id", "sid", "name", "property", "delta", "value"],
    [
      { sid: 1, name: "name", property: "", value: "Ed" },
      { sid: 1, name: "color", property: "", value: "g" },
      { sid: 1, name: "days", property: "", value: "2" },
      { sid: 1, name: "address", property: "address", value: "1 Rd" },
      { sid: 1, name: "address", property: "city", value: "Rye" },
      { sid: 2, name: "name", property: "", value: "UNFINISHED" },
    ],
  );

test("Webform: what is inside of what, choices by their words, and only what was finished", async () => {
  const elements =
    "box:\n  '#type': details\n  name: { '#type': textfield, '#title': 'Your name', '#required': true }\ncolor: { '#type': radios, '#title': Color, '#options': { r: Red, g: 'Green, dark' } }\ndays: { '#type': checkboxes, '#title': Days, '#options': { 1: Mon, 2: Tue } }\naddress: { '#type': webform_address, '#title': Address }\ncv: { '#type': managed_file }\nactions: { '#type': webform_actions, '#submit__label': Send it }\n";
  const [r] = await readInto("forms", dump(drupal(elements)));
  const [form] = r.records.form;
  assert.equal(form.from, "anonymous");
  assert.equal(form.submitLabel, "Send it");
  assert.equal(form.open, true);
  assert.deepEqual(
    form.fields.map((f) => [f.type, f.label]),
    [
      ["text", "Your name"],
      ["radio", "Color"],
      ["checkbox", "Days: Mon"],
      ["checkbox", "Days: Tue"],
      ["textarea", "Address"],
    ],
  );
  assert.deepEqual(
    r.records.submission.map(({ at, values }) => ({ at, values })),
    [
      {
        at: "2020-09-13T12:26:45.000Z",
        values: {
          f1: "Ed",
          f2: "Green, dark",
          f3: false,
          f4: true,
          f5: "1 Rd, Rye",
        },
      },
    ],
  );
  assert.equal(r.left.spam, 1);
  // YAML that makes things makes nothing here
  const [bad] = await readInto(
    "forms",
    dump(drupal("x: !!js/function 'x'\n")),
  ).catch(() => [null]);
  assert.ok(!bad || !bad.records.form.length);
});

test("Webform in Drupal 7: questions in order, inside their boxes", async () => {
  const part = (cid, pid, type, name, weight, extra = {}, required = 0) => ({
    nid: 5,
    cid,
    pid,
    type,
    name,
    weight,
    extra: php(extra),
    required,
  });
  const file = dump(
    table(
      "d_node",
      ["nid", "title", "status", "created"],
      [
        { nid: 5, title: "Ask us", status: 1, created: 1400000000 },
        { nid: 6, title: "SECRET", status: 0, created: 1 },
      ],
    ) +
      table(
        "d_webform",
        ["nid", "confirmation", "status", "submit_text"],
        [
          {
            nid: 5,
            confirmation: "<p>Got it</p>",
            status: 0,
            submit_text: "Ask",
          },
          { nid: 6, status: 1 },
        ],
      ) +
      table(
        "d_webform_component",
        ["nid", "cid", "pid", "type", "name", "weight", "extra", "required"],
        [
          part(4, 0, "select", "Which?", 5, {
            items: "<Fruit>\r\na|Apple\r\nb|Banana",
            multiple: 1,
          }),
          part(1, 0, "fieldset", "Box", 0),
          part(3, 1, "email", "Mail", 2, {}, 1),
          part(2, 1, "textfield", "Name", 1, {}, 1),
          part(6, 0, "file", "CV", 9),
        ],
      ) +
      table(
        "d_webform_submissions",
        ["sid", "nid", "submitted", "is_draft", "remote_addr"],
        [
          {
            sid: 1,
            nid: 5,
            submitted: 1500000000,
            is_draft: 0,
            remote_addr: "203.0.113.9",
          },
          { sid: 2, nid: 5, submitted: 1, is_draft: 1 },
        ],
      ) +
      table(
        "d_webform_submitted_data",
        ["nid", "sid", "cid", "no", "data"],
        [
          { sid: 1, cid: 2, data: "Di" },
          { sid: 1, cid: 3, data: "di@x.test" },
          { sid: 1, cid: 4, no: 0, data: "b" },
        ],
      ),
  );
  const [r] = await readInto("forms", file);
  assert.equal(r.records.form.length, 1);
  assert.equal(r.records.form[0].open, false);
  assert.deepEqual(
    r.records.form[0].fields.map((f) => f.label),
    ["Which?: Apple", "Which?: Banana"],
  );
  assert.deepEqual(
    r.records.submission.map(({ name, email, values }) => ({
      name,
      email,
      values,
    })),
    [{ name: "Di", email: "di@x.test", values: { f1: false, f2: true } }],
  );
});

test("the command writes what each screen takes, and says what it can't", async () => {
  const file = dump(CF7());
  const cwd = path.dirname(file);
  const run = (target, options) =>
    runPort({ arguments: { action: "records", target }, options }, cwd);
  const out = await run("a.sql", { to: "forms", into: "out" });
  assert.equal(out.ok, true);
  assert.deepEqual(
    out.data.files.map((f) => path.basename(f)),
    ["forms.json"],
  );
  const made = JSON.parse(fs.readFileSync(out.data.files[0], "utf8"));
  assert.equal(made.plugin, "forms");
  assert.equal(made.records.submission.length, 2);
  if (process.platform !== "win32")
    assert.equal(fs.statSync(out.data.files[0]).mode & 0o777, 0o600);
  assert.match(
    out.lines.join("\n"),
    /1 forms, 2 submissions[\s\S]*choose Import[\s\S]*Delete the files/,
  );
  const none = await run("a.sql", { to: "events" });
  assert.equal(none.data.report[0].events, 0);
  assert.equal(none.ok, false);
  await assert.rejects(run("a.sql", { to: "shop" }), /events, forms/);
});

test("WPForms: pages, and when a question is shown", async () => {
  const rule = (field, operator, value) => ({ field, operator, value });
  const shown = (type, ...groups) => ({
    conditional_logic: "1",
    conditional_type: type,
    conditionals: groups,
  });
  const form = {
    settings: { form_title: "Camp" },
    fields: {
      9: { id: "9", type: "pagebreak", position: "top", title: "You" },
      1: {
        id: "1",
        type: "radio",
        label: "Stay?",
        choices: { 1: { label: "Yes" }, 2: { label: "No" } },
      },
      2: { id: "2", type: "pagebreak", title: "Nights" },
      3: {
        id: "3",
        type: "number",
        label: "How many",
        required: "1",
        ...shown("show", [rule("1", "==", "1")]),
      },
      4: {
        id: "4",
        type: "text",
        label: "Why",
        ...shown("hide", [rule("1", "==", "2")], [rule("3", "e", "")]),
      },
      5: {
        id: "5",
        type: "text",
        label: "Lost",
        required: "1",
        ...shown("show", [rule("4", "c", "x")]),
      },
      6: {
        id: "6",
        type: "text",
        label: "Mixed",
        ...shown(
          "show",
          [rule("1", "==", "1"), rule("3", ">", "2")],
          [rule("4", "!e", "")],
        ),
      },
      7: {
        id: "7",
        type: "text",
        label: "Empty rule",
        ...shown("show", [rule("", "==", "")]),
      },
      8: { id: "8", type: "pagebreak", position: "bottom" },
    },
  };
  const [r] = await readInto(
    "forms",
    dump(
      wordpress([
        {
          ID: 1,
          post_type: "wpforms",
          post_status: "publish",
          post_title: "Camp",
          post_content: JSON.stringify(form).replace(
            /"fields":\{(.*),("9":\{[^}]*\})\}\}$/,
            '"fields":{$2,$1}}',
          ),
        },
      ]),
    ),
  );
  const { fields } = r.records.form[0];
  assert.deepEqual(
    fields.map((f) => [f.type, f.label, f.showWhen]),
    [
      ["step", "You", undefined],
      ["radio", "Stay?", undefined],
      ["step", "Nights", undefined],
      [
        "number",
        "How many",
        { match: "all", rules: [{ field: "f2", test: "is", value: "Yes" }] },
      ],
      [
        "text",
        "Why",
        {
          match: "all",
          rules: [
            { field: "f2", test: "not", value: "No" },
            { field: "f4", test: "filled" },
          ],
        },
      ],
      ["text", "Lost", undefined],
      [
        "text",
        "Mixed",
        {
          match: "any",
          rules: [
            {
              match: "all",
              rules: [
                { field: "f2", test: "is", value: "Yes" },
                { field: "f4", test: "above", value: "2" },
              ],
            },
            { field: "f5", test: "filled" },
          ],
        },
      ],
      ["text", "Empty rule", undefined],
    ],
  );
  // asked of everyone now, so nobody has to answer it
  assert.equal(fields[5].required, false);
  assert.equal(r.left.conditions, 1);
});

test("Webform: wizard pages, #states and sums", async () => {
  const input = (name) => `:input[name="${name}"]`;
  const elements = {
    name: { "#type": "textfield", "#title": "Your name", "#required": true },
    stay: {
      "#type": "radios",
      "#title": "Stay",
      "#options": { y: "Yes", n: "No" },
    },
    likes: {
      "#type": "checkboxes",
      "#title": "Likes",
      "#options": { a: "Art", b: "Bees" },
    },
    page: {
      "#type": "webform_wizard_page",
      "#title": "Your stay",
      "#states": { visible: { [input("stay")]: { value: "y" } } },
      mail: { "#type": "email", "#title": "Email", "#required": true },
      room: {
        "#type": "select",
        "#title": "Room",
        "#options": { 10: "Shared", 25.5: "Own" },
      },
      nights: { "#type": "number", "#title": "Nights" },
      box: {
        "#type": "webform_section",
        "#states": {
          visible: [
            { [input("likes[a]")]: { checked: true } },
            "or",
            { [input("nights")]: { value: { greater: 3 } } },
          ],
        },
        why: {
          "#type": "textfield",
          "#title": "Why",
          "#states": { invisible: { [input("room")]: { value: "10" } } },
        },
      },
      total: {
        "#type": "webform_computed_twig",
        "#title": "Total",
        "#template": "{{ data.room * data.nights }}",
      },
      words: {
        "#type": "webform_computed_twig",
        "#title": "Words",
        "#template": "{% if data.room %}x{% endif %}",
      },
    },
    empty: {
      "#type": "webform_wizard_page",
      "#title": "Nothing",
      note: { "#type": "webform_markup" },
    },
    p: {
      "#type": "textfield",
      "#title": "Pattern",
      "#states": {
        visible: { [input("stay")]: { value: { pattern: "y|z" } } },
      },
    },
    c: {
      "#type": "textfield",
      "#title": "Both",
      "#states": {
        visible: {
          [input("likes[b]")]: { unchecked: true },
          [input("nights")]: { value: { less_equal: 5 } },
        },
      },
    },
    x: {
      "#type": "textfield",
      "#title": "Gone",
      "#required": true,
      "#states": { visible: { [input("map")]: { value: "1" } } },
    },
  };
  const [r] = await readInto("forms", dump(drupal(JSON.stringify(elements))));
  const [form] = r.records.form;
  // the address is only asked of those who stay, so the form can't ask everyone for it
  assert.equal(form.from, "anonymous");
  const by = Object.fromEntries(form.fields.map((f) => [f.label, f]));
  const name = (label) => by[label].name;
  const all = (...rules) => ({ match: "all", rules });
  const any = (...rules) => ({ match: "any", rules });
  const is = (label, value) => ({ field: name(label), test: "is", value });
  assert.deepEqual(by["Your stay"].showWhen, all(is("Stay", "Yes")));
  assert.equal(by["Your stay"].type, "step");
  assert.equal(by.Email.showWhen, undefined);
  assert.deepEqual(
    by.Why.showWhen,
    all(
      any(is("Likes: Art", "true"), {
        field: name("Nights"),
        test: "above",
        value: "3",
      }),
      { field: name("Room"), test: "not", value: "Shared" },
    ),
  );
  assert.equal(by.Total.formula, `{${name("Room")}} * {${name("Nights")}}`);
  assert.deepEqual(by.Room.worth, [10, 25.5]);
  assert.deepEqual(by.Pattern.showWhen, all(is("Stay", "Yes")));
  assert.deepEqual(
    by.Both.showWhen,
    all(
      is("Likes: Bees", "false"),
      any(
        { field: name("Nights"), test: "below", value: "5" },
        is("Nights", "5"),
      ),
    ),
  );
  assert.equal(by.Gone.showWhen, undefined);
  assert.equal(by.Gone.required, false);
  assert.ok(!by.Nothing && !by.Words);
  assert.equal(r.left.conditions, 1);
  assert.equal(r.left.kinds.get("webform_computed_twig"), 1);
});
