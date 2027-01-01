// A site's events as files the HAX events plugin's own import takes (Import a schedule on its screen): a spreadsheet for
// The Events Calendar, whose venues have an address of their own, and a calendar for JEvents, whose events repeat.
// That screen shows every event before anything is kept, asks which venues are the same, and knows an event again by its id.
import { parse } from "node-html-parser";
import { readExport, readRows } from "../dump.js";

/** What the events plugin takes in one file. */
const MOST_ROWS = 500;
const MOST_BYTES = 900000;
const LONGEST = 5000;

/** What HTML says, a line for each paragraph, without the marks editors and short codes leave. */
export function textOf(html) {
  const broken = String(html || "").replace(
    /<\/(?:p|div|li|h[1-6]|tr|blockquote)>/gi,
    "$&\n",
  );
  const root = parse(broken, { comment: false });
  for (const el of root.querySelectorAll("script, style")) el.remove();
  return root.text
    .replace(/\u00a0/g, " ")
    .split("\n")
    .map((line) => line.trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Lines in files of no more than an import takes. `start` and `end` go around each. */
function inFiles(name, kind, lines, start = "", end = "") {
  const files = [];
  let now = null;
  for (const line of lines) {
    const bytes = Buffer.byteLength(line);
    if (!now || now.rows === MOST_ROWS || now.bytes + bytes > MOST_BYTES) {
      now = { rows: 0, bytes: 0, text: start };
      files.push(now);
    }
    now.rows++;
    now.bytes += bytes;
    now.text += line;
  }
  return files.map((f, i) => ({
    name: `${name}${files.length > 1 ? `-${i + 1}` : ""}.${kind}`,
    text: f.text + end,
  }));
}

/** A zone by the name of a place. An offset such as UTC+2 says nothing of its summers, so it is left for the site's own. */
const zoneOf = (said) => {
  const zone = String(said || "").trim();
  return /^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)+$/.test(zone) ? zone : "";
};
const isTime = (v) =>
  typeof v === "string" && /^[1-9]\d{3}-\d{2}-\d{2} \d{2}:\d{2}/.test(v);
const inUtc = (v) => `${v.slice(0, 10)}T${v.slice(11, 19).padEnd(8, ":00")}Z`;

// ---- The Events Calendar (WordPress) ----

const COLUMNS = [
  "Event",
  "Start date",
  "End",
  "Time zone",
  "Venue",
  "Address",
  "Category",
  "Status",
  "Description",
  "ID",
];
const cell = (v) => {
  const text = String(v ?? "");
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};
const csvLine = (cells) => `${cells.map(cell).join(",")}\r\n`;

/** The posts of some types with their meta and the names of their terms, from a dump or an export. */
export async function postsOf(file, tables, prefix, types, more = []) {
  const posts = new Map();
  const keep = (p, meta, terms) =>
    posts.set(String(p.ID), { ...p, meta, terms });
  if (!tables) {
    await readExport(file, (p) => {
      if (types.includes(p.post_type)) {
        const meta = Object.create(null);
        for (const [k, v] of p.meta) meta[k] = v;
        keep(p, meta, p.terms);
      }
    });
    return posts;
  }
  await readRows(file, tables, new Set([`${prefix}posts`]), (_, p) => {
    if (types.includes(p.post_type)) keep(p, Object.create(null), []);
  });
  const names = new Map();
  const kinds = new Map();
  const has = [];
  const t = (name) => `${prefix}${name}`;
  await readRows(
    file,
    tables,
    new Set([
      t("postmeta"),
      t("terms"),
      t("term_taxonomy"),
      t("term_relationships"),
      ...more.map(({ table }) => t(table)),
    ]),
    (table, row) => {
      if (table === t("postmeta")) {
        const post = posts.get(String(row.post_id));
        if (post) post.meta[row.meta_key] = row.meta_value;
      } else if (table === t("terms"))
        names.set(row.term_id, { name: row.name, slug: row.slug });
      else if (table === t("term_taxonomy"))
        kinds.set(row.term_taxonomy_id, row);
      else if (table === t("term_relationships")) {
        if (posts.has(String(row.object_id))) has.push(row);
      } else more.find((m) => t(m.table) === table).each(row);
    },
  );
  for (const { object_id: id, term_taxonomy_id: kind } of has) {
    const of = kinds.get(kind);
    const term = of && names.get(of.term_id);
    if (term)
      posts
        .get(String(id))
        .terms.push({ id: of.term_id, taxonomy: of.taxonomy, ...term });
  }
  return posts;
}

export async function fromEventsCalendar({ file, tables, prefix }) {
  const times = new Map();
  const posts = await postsOf(
    file,
    tables,
    prefix,
    ["tribe_events", "tribe_venue"],
    [
      {
        table: "tec_occurrences",
        each: (row) => {
          const id = String(row.post_id);
          if (!times.has(id)) times.set(id, []);
          times.get(id).push(row);
        },
      },
    ],
  );
  const left = { hidden: 0, noDate: 0, categories: 0, long: 0, apart: 0 };
  const open = (p) => p.post_status === "publish" && !p.post_password;
  const lines = [];
  let count = 0;
  for (const p of posts.values()) {
    if (p.post_type !== "tribe_events") continue;
    if (p.post_status === "auto-draft" || p.post_status === "inherit") continue;
    if (!open(p)) {
      left.hidden++;
      continue;
    }
    const m = p.meta;
    const all = /^(?:yes|1|true)$/i.test(String(m._EventAllDay || ""));
    const given = (times.get(String(p.ID)) || [])
      .filter((t) => isTime(t.start_date) && isTime(t.start_date_utc))
      .sort((a, b) => (a.start_date < b.start_date ? -1 : 1));
    const one = {
      start_date: m._EventStartDate,
      end_date: m._EventEndDate,
      start_date_utc: m._EventStartDateUTC,
      end_date_utc: m._EventEndDateUTC,
    };
    const each = given.length > 1 ? given : [one];
    if (!isTime(each[0].start_date)) {
      left.noDate++;
      continue;
    }
    if (given.length > 1) left.apart++;
    count++;
    const venue = posts.get(String(m._EventVenueID || ""));
    const at = venue && venue.post_type === "tribe_venue" && open(venue);
    const address = at
      ? [
          venue.meta._VenueAddress,
          venue.meta._VenueCity,
          [
            venue.meta._VenueStateProvince ||
              venue.meta._VenueState ||
              venue.meta._VenueProvince,
            venue.meta._VenueZip,
          ]
            .filter(Boolean)
            .join(" "),
          venue.meta._VenueCountry,
        ]
          .filter(Boolean)
          .join(", ")
      : "";
    const categories = p.terms.filter((t) => t.taxonomy === "tribe_events_cat");
    if (categories.length > 1) left.categories++;
    // what has no place of its own in an event here is said in its words
    const words = [
      textOf(p.post_content),
      m._EventCost
        ? `Cost: ${/^\d/.test(m._EventCost) ? m._EventCurrencySymbol || "" : ""}${m._EventCost}`
        : "",
      /^https?:\/\//i.test(m._EventURL || "") ? m._EventURL : "",
    ]
      .filter(Boolean)
      .join("\n\n");
    if (words.length > LONGEST) left.long++;
    const status = String(m._tribe_events_status || "");
    for (const t of each) {
      const utc = isTime(t.start_date_utc);
      const when = (local, exact) =>
        !isTime(local)
          ? ""
          : all
            ? local.slice(0, 10)
            : utc && isTime(exact)
              ? inUtc(exact)
              : local.slice(0, 16);
      const start = when(t.start_date, t.start_date_utc);
      const end = when(t.end_date, t.end_date_utc);
      lines.push(
        csvLine([
          textOf(p.post_title),
          start,
          end === start ? "" : end,
          zoneOf(m._EventTimezone),
          at ? textOf(venue.post_title) : "",
          address,
          categories[0] ? textOf(categories[0].name) : "",
          status === "canceled"
            ? "cancelled"
            : status === "postponed"
              ? status
              : "",
          words.slice(0, LONGEST),
          // two old sites can both have an event 5, so when it was made is part of its id
          `the-events-calendar-${p.ID}-${String(p.post_date_gmt || "").replace(/\D/g, "")}${each.length > 1 ? `/${t.start_date.slice(0, 10)}` : ""}`,
        ]),
      );
    }
  }
  return {
    from: "The Events Calendar",
    count: { events: count },
    left,
    files: inFiles("events", "csv", lines, csvLine(COLUMNS)),
  };
}

// ---- JEvents (Joomla) ----

const icsText = (v) =>
  String(v)
    .replace(/\\/g, "\\\\")
    .replace(/([;,])/g, "\\$1")
    .replace(/\r\n?|\n/g, "\\n");
const icsTime = (v) =>
  `${v.slice(0, 10).replaceAll("-", "")}T${v.slice(11, 19).replaceAll(":", "")}`;
const DAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

/** How an event repeats as a rule the events plugin keeps, or "" when it has to be told date by date. */
export function ruleFor(r, first, last) {
  const freq = String(r.freq || "").toUpperCase();
  const other = [
    "bysecond",
    "byminute",
    "byhour",
    "byyearday",
    "byweekno",
    "bysetpos",
    "irregulardates",
  ];
  const says = (k) => String(r[k] ?? "").trim() !== "";
  if (!/^(?:DAILY|WEEKLY|MONTHLY|YEARLY)$/.test(freq) || other.some(says))
    return "";
  const day = new Date(`${first}T00:00:00Z`);
  const byday = String(r.byday || "")
    .split(",")
    .map((d) => d.trim())
    .filter(Boolean);
  const own = DAYS[day.getUTCDay()];
  if (freq === "WEEKLY") {
    if (!byday.every((d) => DAYS.includes(d))) return "";
    if (byday.length && !byday.includes(own)) return "";
  } else if (freq === "MONTHLY" && byday.length) {
    const nth = Math.ceil(day.getUTCDate() / 7);
    if (byday.length > 1 || byday[0].replace("+", "") !== `${nth}${own}`)
      return "";
  } else if (byday.length) return "";
  const month = String(r.bymonthday || "").replace("+", "");
  if (
    month &&
    (!/^(?:MONTHLY|YEARLY)$/.test(freq) ||
      byday.length ||
      Number(month) !== day.getUTCDate())
  )
    return "";
  if (
    says("bymonth") &&
    (freq !== "YEARLY" || Number(r.bymonth) !== day.getUTCMonth() + 1)
  )
    return "";
  const every = Number(r.rinterval) || 1;
  if (every > 99) return "";
  // it ends with the last date the old site had
  return [
    `FREQ=${freq}`,
    ...(every > 1 ? [`INTERVAL=${every}`] : []),
    ...(byday.length ? [`BYDAY=${byday.join(",").replaceAll("+", "")}`] : []),
    `UNTIL=${last.replaceAll("-", "")}`,
  ].join(";");
}

export async function fromJEvents({ file, tables, prefix }) {
  const t = (name) => `${prefix}${name}`;
  const events = [];
  const details = new Map();
  const rules = new Map();
  const dates = new Map();
  const changes = new Map();
  const categories = new Map();
  const into = (map, row) => {
    if (!map.has(row.eventid)) map.set(row.eventid, []);
    map.get(row.eventid).push(row);
  };
  const each = {
    [t("jevents_vevent")]: (r) => events.push(r),
    [t("jevents_vevdetail")]: (r) => details.set(r.evdet_id, r),
    [t("jevents_rrule")]: (r) => rules.set(r.eventid, r),
    [t("jevents_repetition")]: (r) => into(dates, r),
    [t("jevents_exception")]: (r) => into(changes, r),
    [t("categories")]: (r) => categories.set(r.id, r.title),
  };
  await readRows(file, tables, new Set(Object.keys(each)), (table, row) =>
    each[table](row),
  );
  const left = { hidden: 0, noDate: 0, long: 0, apart: 0, places: 0 };
  const lines = [];
  let count = 0;
  for (const e of events) {
    const main = details.get(e.detail_id);
    const open = (d) => d && (d.state === undefined || Number(d.state) === 1);
    if (Number(e.state) !== 1 || Number(e.access) > 1 || !open(main)) {
      left.hidden++;
      continue;
    }
    const all = (dates.get(e.ev_id) || [])
      .filter((d) => isTime(d.startrepeat))
      .sort((a, b) => (a.startrepeat < b.startrepeat ? -1 : 1));
    if (!all.length) {
      left.noDate++;
      continue;
    }
    count++;
    const zone = zoneOf(e.tzid);
    const at = (v) => (zone ? `;TZID=${zone}:` : ":") + icsTime(v);
    const uid = String(e.uid || `jevents-${e.ev_id}`);
    const write = (d, detail, id, more = []) => {
      const words = [
        textOf(detail.description),
        textOf(detail.extra_info),
        detail.contact ? `Contact: ${textOf(detail.contact)}` : "",
        /^https?:\/\//i.test(detail.url || "") ? detail.url : "",
      ]
        .filter(Boolean)
        .join("\n\n");
      if (words.length > LONGEST) left.long++;
      const start = d.startrepeat;
      const end = isTime(d.endrepeat) ? d.endrepeat : start;
      const day = start.endsWith("00:00:00") && /23:59(?::\d\d)?$/.test(end);
      // the day after the last one
      const after = new Date(
        Date.parse(`${end.slice(0, 10)}T00:00:00Z`) + 86400000,
      )
        .toISOString()
        .slice(0, 10);
      // an add-on keeps a number here that stands for a place of its own
      const place = textOf(detail.location);
      const isNumber = /^\d+$/.test(place);
      if (isNumber) left.places++;
      const status = String(detail.status || "").toUpperCase();
      lines.push(
        `${[
          "BEGIN:VEVENT",
          `UID:${icsText(id)}`,
          ...(day
            ? [
                `DTSTART;VALUE=DATE:${start.slice(0, 10).replaceAll("-", "")}`,
                `DTEND;VALUE=DATE:${after.replaceAll("-", "")}`,
              ]
            : [
                `DTSTART${at(start)}`,
                ...(Number(detail.noendtime) || end <= start
                  ? []
                  : [`DTEND${at(end)}`]),
              ]),
          `SUMMARY:${icsText(textOf(detail.summary).replace(/\n/g, " "))}`,
          ...(place && !isNumber ? [`LOCATION:${icsText(place)}`] : []),
          ...(words ? [`DESCRIPTION:${icsText(words.slice(0, LONGEST))}`] : []),
          ...(categories.get(e.catid)
            ? [`CATEGORIES:${icsText(categories.get(e.catid))}`]
            : []),
          ...(/^(?:CANCELLED|TENTATIVE)$/.test(status)
            ? [`STATUS:${status}`]
            : []),
          ...more,
          "END:VEVENT",
        ].join("\r\n")}\r\n`,
      );
    };
    const changed = all.filter(
      (d) =>
        d.eventdetail_id !== e.detail_id && open(details.get(d.eventdetail_id)),
    );
    const same = all.filter((d) => !changed.includes(d));
    const gone = changes.get(e.ev_id) || [];
    const was = new Map(gone.map((x) => [x.rp_id, x.oldstartrepeat]));
    // a date that was moved leaves the day it was on
    const off = [
      ...gone
        .filter((x) => !Number(x.exception_type))
        .map((x) => x.startrepeat),
      ...changed.map((d) =>
        isTime(was.get(d.rp_id)) ? was.get(d.rp_id) : d.startrepeat,
      ),
    ].filter(isTime);
    const rule =
      rules.has(e.ev_id) &&
      same.length > 1 &&
      !off.some((d) => d < same[0].startrepeat)
        ? ruleFor(
            rules.get(e.ev_id),
            same[0].startrepeat.slice(0, 10),
            all[all.length - 1].startrepeat.slice(0, 10),
          )
        : "";
    if (rule)
      write(same[0], main, uid, [
        `RRULE:${rule}`,
        ...off.map((d) => `EXDATE${at(d)}`),
      ]);
    else {
      if (same.length > 1) left.apart++;
      for (const d of same)
        write(
          d,
          main,
          same.length > 1 ? `${uid}/${d.startrepeat.slice(0, 10)}` : uid,
        );
    }
    for (const d of changed)
      write(
        d,
        details.get(d.eventdetail_id),
        `${uid}/${d.startrepeat.slice(0, 10)}/moved`,
      );
  }
  return {
    from: "JEvents",
    count: { events: count },
    left,
    files: inFiles(
      "events",
      "ics",
      lines,
      "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//HAX//hax port//EN\r\n",
      "END:VCALENDAR\r\n",
    ),
  };
}
