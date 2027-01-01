// hax port: what a site's plugins on another platform come to in HAX, from their files or their names. No model is
// called and nothing of the plugin is run. The answers are data, in src/lib/port.
import * as fs from "node:fs";
import * as path from "node:path";
import { t } from "../i18n.js";
import {
  gapsOf,
  PLATFORMS,
  portPlugin,
  titleOf,
  triageOf,
} from "../port/answer.js";
import {
  idFor,
  kindsOf,
  MOST_KINDS,
  portOf,
  scaffoldPort,
} from "../port/scaffold.js";
import { INTO, intoFor, readInto } from "../port/to/index.js";
import { partsOf, recordsFrom, withFieldsSeen } from "../port/records.js";
import { portTheme, wordsFor, withTheme } from "../port/theme.js";
import { themeIn } from "../port/scan-theme.js";
import { hasOwnCode, installTheme } from "../blueprint/install.js";
import { designLines, readDesignFile } from "./blueprint.js";
import { writeScaffold } from "./plugin.js";

export class PortError extends Error {}
export const PORT_ACTIONS = [
  "scan",
  "lookup",
  "gaps",
  "scaffold",
  "records",
  "theme",
];

const ID = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

const VERDICT_WORDS = {
  core: "portVerdictCore",
  plugin: "portVerdictPlugin",
  partial: "portVerdictPartial",
  gap: "portVerdictGap",
  none: "portVerdictNone",
};
// nothing left to port
const DONE = new Set(["core", "plugin", "none"]);
const KIND_WORDS = {
  postType: "portKindPostType",
  theme: "portKindTheme",
  pageKind: "portKindPageKind",
  editor: "portKindEditor",
  spamCheck: "portKindSpamCheck",
  signIn: "portKindSignIn",
  fileStore: "portKindFileStore",
  templateTag: "portKindTemplateTag",
  table: "portKindTable",
  taxonomy: "portKindTaxonomy",
  field: "portKindField",
  metaBox: "portKindMetaBox",
  shortcode: "portKindShortcode",
  block: "portKindBlock",
  blockPattern: "portKindBlockPattern",
  widget: "portKindWidget",
  region: "portKindRegion",
  menu: "portKindMenu",
  restRoute: "portKindRestRoute",
  ability: "portKindAbility",
  setting: "portKindSetting",
  schedule: "portKindSchedule",
  adminScreen: "portKindAdminScreen",
  dashboardWidget: "portKindDashboardWidget",
  cliCommand: "portKindCliCommand",
  feed: "portKindFeed",
  imageSize: "portKindImageSize",
  address: "portKindAddress",
  postStatus: "portKindPostStatus",
  role: "portKindRole",
  permission: "portKindPermission",
  contentEntity: "portKindContentEntity",
  configEntity: "portKindConfigEntity",
  formatter: "portKindFormatter",
  fieldType: "portKindFieldType",
  textFilter: "portKindTextFilter",
  fieldWidget: "portKindFieldWidget",
  queue: "portKindQueue",
  bulkAction: "portKindBulkAction",
  condition: "portKindCondition",
  check: "portKindCheck",
  editorButton: "portKindEditorButton",
  mail: "portKindMail",
  viewsPart: "portKindViewsPart",
  migration: "portKindMigration",
  mediaType: "portKindMediaType",
  view: "portKindView",
  searchIndex: "portKindSearchIndex",
  form: "portKindForm",
  pluginType: "portKindPluginType",
  otherConfig: "portKindOtherConfig",
};

// Security (scanned-plugins-untrusted): names come from a scanned plugin, so nothing in them may move the cursor or colour the terminal
const plain = (text) => String(text).replace(/[\p{Cc}\p{Cf}]/gu, " ");
const some = (names, most = 4) => {
  const more = names.length - most;
  return `${names.slice(0, most).map(plain).join(", ")}${more > 0 ? `, +${more}` : ""}`;
};

/** A row of the triage table in a line or two. */
export function triageLines(row) {
  const lines = [`  ${t(VERDICT_WORDS[row.verdict])}`];
  for (const name of row.uses) {
    const title = titleOf(name);
    const id = name.slice(name.indexOf(":") + 1);
    lines.push(`    ${name}${title === id ? "" : `  ${title}`}`);
  }
  if (row.missing.length)
    lines.push(
      `    ${t("portMissing", { what: row.missing.map((m) => titleOf(`gap:${m}`)).join("; ") })}`,
    );
  if (row.note) lines.push(`    ${row.note}`);
  return lines;
}

/** One plugin's report in words; `brief` leaves out how to port one that needs no porting. */
export function pluginLines(r, platform, { brief = false } = {}) {
  const lines = [
    `${plain(r.name)}${r.version ? ` ${plain(r.version)}` : ""} (${plain(r.slug)})`,
    ...(r.triage ? triageLines(r.triage) : [`  ${t("portNotListed")}`]),
  ];
  const into = r.triage && intoFor(r.platform, r.triage.id);
  if (into) lines.push(`  ${t("portToHint", { plugin: into })}`);
  if (brief && r.triage && DONE.has(r.triage.verdict)) return lines;
  if (r.declares.length) {
    lines.push("", `  ${t("portDeclares")}`);
    for (const d of r.declares) {
      const names = d.names.length ? `: ${some(d.names)}` : "";
      lines.push(
        `    ${t(KIND_WORDS[d.kind])} (${d.count})${names}`,
        `      -> ${d.to.join(", ")}`,
      );
    }
  }
  const { hooks } = r;
  lines.push("", `  ${t("portHooks", { ...hooks, platform: platform.label })}`);
  if (r.otherPlugins.length)
    lines.push(
      `    ${t("portOtherPlugins", { plugins: r.otherPlugins.map((p) => `${p.id} (${p.uses})`).join(", ") })}`,
    );
  for (const row of r.targets.slice(0, 8))
    lines.push(`    ${row.uses} -> ${row.to}  ${some(row.from, 3)}`);
  if (r.needs.length)
    lines.push(`  ${t("portNeeds", { needs: r.needs.join(", ") })}`);
  if (r.database) lines.push(`  ${t("portDatabase", { count: r.database })}`);
  if (r.left.length) {
    lines.push(`  ${t("portLeft", { count: r.left.length })}`);
    for (const l of r.left.slice(0, 10))
      lines.push(
        `    ${l.uses}  ${plain(l.hook)}${l.to ? `  (${l.to.join(", ")})` : ""}`,
      );
    if (r.left.length > 10)
      lines.push(`    ${t("portMore", { count: r.left.length - 10 })}`);
  }
  return lines;
}

const THEME_LISTS = {
  regions: "portThemeRegions",
  menus: "portThemeMenus",
  settings: "portThemeSettings",
  layouts: "portThemeLayouts",
};
const nameOf = (x) => x.title || x.label || x.id || x.key;
/** One theme's report in words: where each of its places, menus and settings goes, what goes nowhere and what is left. */
export function themeLines(theme) {
  const lines = [
    `${plain(theme.name)}${theme.version ? ` ${plain(theme.version)}` : ""} (${plain(theme.slug)})`,
  ];
  if (theme.missing)
    lines.push(`  ${t("portThemeNoParent", { parent: plain(theme.missing) })}`);
  if (theme.near.length)
    lines.push(`  ${t("portThemeNear", { themes: theme.near.join(", ") })}`);
  for (const [list, title] of Object.entries(THEME_LISTS)) {
    if (!theme[list].length) continue;
    lines.push("", `  ${t(title, { count: theme[list].length })}`);
    const went = new Map();
    for (const x of theme[list]) {
      const to = x.do === "map" ? x.to : x.do;
      went.set(to, [...(went.get(to) || []), x]);
    }
    for (const [to, all] of went) {
      if (to === "drop" || to === "review") continue;
      const words = wordsFor(to);
      lines.push(
        `    ${some(all.map(nameOf), 6)} -> ${to.slice(to.indexOf(":") + 1)}${words ? `  ${words}` : ""}`,
      );
    }
    if (went.has("drop"))
      lines.push(
        `    ${t("portThemeDrop", { names: some(went.get("drop").map(nameOf), 6) })}`,
      );
    for (const x of went.get("review") || [])
      lines.push(
        `    ${t("portThemeReview", { name: plain(nameOf(x)) })}${x.to ? `  ${wordsFor(x.to)}` : ""}`,
      );
  }
  const { regions, settings } = theme.unknown;
  if (regions + settings)
    lines.push("", `  ${t("portThemeUnknown", { count: regions + settings })}`);
  return lines;
}
const leftIn = (theme) =>
  Object.keys(THEME_LISTS).flatMap((l) =>
    theme[l].filter((x) => x.do === "review"),
  );
/** Many themes: how much of each is answered, and what is left of it. */
function themesLines(themes) {
  return themes.map((theme) => {
    const all = Object.keys(THEME_LISTS).reduce(
      (n, l) => n + theme[l].length,
      0,
    );
    const left = leftIn(theme);
    return `${plain(theme.name)}: ${t("portThemeBrief", { count: all - left.length, all })}${left.length ? `  ${some(left.map(nameOf))}` : ""}`;
  });
}
/** The themes in a folder: the one it is, or the ones in it. */
function themesIn(at, asked) {
  const dirs = themeIn(at, asked)
    ? [at]
    : fs
        .readdirSync(at, { withFileTypes: true })
        .filter((e) => e.isDirectory() && !e.name.startsWith("."))
        .map((e) => path.join(at, e.name))
        .sort((a, b) => (a < b ? -1 : 1));
  return dirs.map((dir) => portTheme(dir, asked)).filter(Boolean);
}

/** Put a theme's structure in a design file, in a HAX site, or both. */
function theme(at, options, cwd) {
  const [found, ...more] = themesIn(at, options.platform);
  if (!found) throw new PortError(t("portNoTheme", { folder: at }));
  if (more.length) throw new PortError(t("portThemeOneOnly", { folder: at }));
  const file = options.design ? path.resolve(cwd, options.design) : "";
  let given = null;
  if (file)
    try {
      given = readDesignFile(file);
    } catch (e) {
      throw new PortError(e.message);
    }
  const design = withTheme(given, found);
  const lines = themeLines(found);
  const data = { platform: found.platform, theme: found, design };
  // before anything is written, so that a refusal leaves both as they were
  const dir = options.into ? path.resolve(cwd, options.into) : "";
  const siteFile = path.join(dir, "site.json");
  if (dir) {
    if (!fs.existsSync(siteFile))
      throw new PortError(t("portThemeNoSite", { folder: dir }));
    if (hasOwnCode(dir) && !options.anyway)
      throw new PortError(t("portThemeOwnCode", { folder: dir }));
  }
  if (file) {
    fs.writeFileSync(file, `${JSON.stringify(design, null, 2)}\n`);
    data.file = file;
  }
  lines.push(...designLines(design, file, false));
  if (dir) {
    const manifest = JSON.parse(fs.readFileSync(siteFile, "utf8"));
    const name = `custom-${
      path
        .basename(dir)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "") || "site"
    }-theme`;
    const was = (manifest.metadata || {}).theme || {};
    manifest.metadata = {
      ...manifest.metadata,
      theme: {
        ...(was.variables ? { variables: was.variables } : {}),
        ...(was.regions ? { regions: was.regions } : {}),
        ...installTheme(dir, design, name, { title: manifest.title }),
      },
    };
    fs.writeFileSync(siteFile, `${JSON.stringify(manifest, null, 2)}\n`);
    Object.assign(data, { site: dir, element: name });
    lines.push("", t("portThemeInstalled", { name, folder: dir }));
  } else if (file) lines.push("", t("portThemeNext", { file }));
  else lines.push("", t("portThemeHow"));
  return { ok: true, data, lines };
}

/** How a list of plugins comes out: a line for each verdict, then what is missing, the most wanted first. */
export function summaryLines(rows, platform) {
  const lines = [];
  const known = rows.filter((r) => r.triage);
  for (const verdict of Object.keys(VERDICT_WORDS)) {
    const of = known.filter((r) => r.triage.verdict === verdict);
    if (of.length)
      lines.push(
        `${of.length}  ${t(VERDICT_WORDS[verdict])}: ${of.map((r) => plain(r.name)).join(", ")}`,
      );
  }
  const unknown = rows.filter((r) => !r.triage);
  if (unknown.length)
    lines.push(
      `${unknown.length}  ${t("portNotListed")}: ${unknown.map((r) => plain(r.name)).join(", ")}`,
    );
  const gaps = gapsOf(
    platform,
    known.map((r) => r.triage),
  );
  if (gaps.length) lines.push("", t("portGapsHere"), ...gapLines(gaps));
  return lines;
}
const gapLines = (gaps) =>
  gaps.map(
    (g) =>
      `  ${g.plugins.length}  ${g.title}: ${some(g.plugins, 6)}${g.issue ? `  ${g.issue}` : ""}`,
  );

/** The words of a file, or null when there is no file by that name. */
function listAt(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch (e) {
    if (["ENOENT", "EISDIR", "ENOTDIR"].includes(e.code)) return null;
    throw e;
  }
}
/** The names in a list: JSON as "wp plugin list --format=json" writes it, or a name on each line. */
export function namesIn(text) {
  const trimmed = text.trim();
  if (!trimmed.startsWith("["))
    return trimmed
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("#"));
  return JSON.parse(trimmed)
    .map((p) => (typeof p === "string" ? p : p && p.name))
    .filter((n) => typeof n === "string" && n);
}

/**
 * What there is to read in a folder: one plugin, or a folder of them such as wp-content/plugins or modules/contrib. The
 * platform is the one whose plugins are found there, unless one is asked for.
 */
function foldersIn(at, asked) {
  const names = asked ? [asked] : Object.keys(PLATFORMS);
  for (const name of names) {
    const folders = PLATFORMS[name].inside ? PLATFORMS[name].inside(at) : [];
    if (folders.length) return { name, folders };
  }
  for (const name of names)
    if (PLATFORMS[name].find(at)) return { name, folders: [at] };
  const inside = fs
    .readdirSync(at, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith("."))
    .map((e) => path.join(at, e.name))
    .sort((a, b) => (a < b ? -1 : 1));
  for (const name of names) {
    const folders = inside.filter((dir) => PLATFORMS[name].find(dir));
    if (folders.length) return { name, folders };
  }
  return { name: names[0], folders: [] };
}

/** Write a plugin to start from, unless there is nothing to port. */
async function scaffold(report, name, options, cwd) {
  const platform = PLATFORMS[name];
  if (report.triage && DONE.has(report.triage.verdict) && !options.anyway)
    return {
      ok: false,
      data: { platform: name, triage: report.triage, made: false },
      lines: [
        plain(report.name),
        ...triageLines(report.triage),
        "",
        t("portNotNeeded"),
      ],
    };
  const id = options.id || idFor(report);
  if (!ID.test(id)) throw new PortError(t("pluginBadId", { id }));
  const content = options.content
    ? options.content
        .split(",")
        .map((c) => c.trim())
        .filter(Boolean)
    : null;
  const unknown = (content || []).filter(
    (c) => !report.content.some((x) => x.name === c),
  );
  if (unknown.length)
    throw new PortError(
      t("portBadContent", {
        names: unknown.join(", "),
        content: report.content.map((c) => plain(c.name)).join(", "),
      }),
    );
  if (options.records)
    await reading(path.resolve(cwd, options.records), (file) =>
      withFieldsSeen(file, report, portOf(report, id, kindsOf(report, id))),
    );
  const folder = path.resolve(cwd, options.into || id);
  const made = scaffoldPort(report, platform, { id, content });
  try {
    writeScaffold(folder, made.files);
  } catch (e) {
    throw new PortError(e.message);
  }
  const lines = [
    t("portScaffolded", { folder }),
    `  ${t("portScaffoldedKinds", { count: made.kinds.length })}`,
    ...made.kinds.map(
      (k) =>
        `    ${plain(k.from)} -> ${k.entity} (${k.fields.length})${k.public ? "" : `  ${t("portPrivate")}`}`,
    ),
    `  ${t("portScaffoldedRest", { settings: made.settings.use.length, jobs: made.jobs.length, hooks: made.hooks.length })}`,
  ];
  if (!content && report.content.length > MOST_KINDS)
    lines.push(
      `  ${t("portScaffoldedSome", { count: report.content.length - MOST_KINDS })}`,
    );
  lines.push("", t("portScaffoldedNext"));
  return {
    ok: true,
    data: {
      platform: name,
      made: true,
      id,
      folder,
      files: Object.keys(made.files).sort(),
      kinds: made.kinds.map((k) => ({
        from: k.from,
        entity: k.entity,
        public: k.public,
        fields: k.fields.map((f) => f.name),
      })),
    },
    lines,
  };
}

/** Read a dump or an export, or say plainly that it cannot be. */
async function reading(file, read) {
  if (!fs.existsSync(file)) throw new PortError(t("portNoFile", { file }));
  try {
    return await read(file);
  } catch (e) {
    throw new PortError(t("portBadDump", { file, reason: e.message }));
  }
}

/** Write what an old site kept as files the new plugin's screen takes in. */
/** Write a file only whoever runs this may read: an old site's records can be about people. */
function writePrivate(file, text) {
  fs.rmSync(file, { force: true });
  fs.writeFileSync(file, text, { mode: 0o600 });
  return file;
}

/** What was left behind, in words. */
const LEFT_WORDS = {
  hidden: "portRecordsHidden",
  noDate: "portToNoDate",
  categories: "portToCategories",
  long: "portToLong",
  apart: "portToApart",
  places: "portToPlaces",
  spam: "portToSpam",
  lost: "portToLost",
  empty: "portToEmpty",
  questions: "portToQuestions",
  conditions: "portToConditions",
};
/** Write what an old site kept as files a plugin HAX has already takes in on its own screen. */
async function recordsInto(target, options, cwd) {
  const plugin = options.to;
  if (!Object.hasOwn(INTO, plugin))
    throw new PortError(
      t("portToUnknown", { plugin, plugins: Object.keys(INTO).join(", ") }),
    );
  const found = await reading(path.resolve(cwd, target), (file) =>
    readInto(plugin, file),
  );
  const into = path.resolve(cwd, options.into || ".");
  fs.mkdirSync(into, { recursive: true });
  const files = [];
  const lines = [];
  for (const r of found) {
    const count = r.count || {
      forms: r.records.form.length,
      submissions: r.records.submission.length,
    };
    lines.push(
      `${r.from}: ${r.count ? t("portToEvents", count) : t("portToForms", count)}`,
    );
    for (const [why, n] of Object.entries(r.left))
      if (typeof n === "number" && n)
        lines.push(`  ${t(LEFT_WORDS[why], { count: n })}`);
    if (r.left.kinds && r.left.kinds.size)
      lines.push(
        `  ${t("portToKinds", {
          kinds: some(
            [...r.left.kinds].map(([kind, n]) => `${kind} (${n})`),
            8,
          ),
        })}`,
      );
    const name = found.length > 1 ? `${plugin}-${r.from}` : plugin;
    const parts = r.files
      ? r.files
      : partsOf(plugin, r.records).map((part, i, all) => ({
          name: `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}${all.length > 1 ? `-${i + 1}` : ""}.json`,
          text: `${JSON.stringify(part)}\n`,
        }));
    for (const part of parts)
      files.push(writePrivate(path.join(into, part.name), part.text));
  }
  const people = found.some((r) => r.records && r.records.submission.length);
  lines.push(
    ...(lines.length ? [""] : []),
    ...(files.length
      ? [
          ...files.map((file) => t("portWrote", { file })),
          t(plugin === "events" ? "portToEventsNext" : "portToFormsNext"),
          ...(people ? [t("portRecordsSecret")] : []),
        ]
      : [
          t("portToNone", {
            from: Object.values(INTO[plugin])
              .flatMap((x) => x.names)
              .join(", "),
          }),
        ]),
  );
  return {
    ok: files.length > 0,
    data: {
      plugin,
      files,
      report: found.map(({ from, count, left, records: made }) => ({
        from,
        ...(count || {
          forms: made.form.length,
          submissions: made.submission.length,
        }),
        left: {
          ...left,
          ...(left.kinds ? { kinds: Object.fromEntries(left.kinds) } : {}),
        },
      })),
    },
    lines,
  };
}

async function records(target, options, cwd) {
  if (!target) throw new PortError(t("portNeedsDump"));
  if (options.to) return recordsInto(target, options, cwd);
  const folder = path.resolve(cwd, options.plugin || ".");
  let port;
  try {
    port = JSON.parse(fs.readFileSync(path.join(folder, "port.json"), "utf8"));
  } catch {
    port = null;
  }
  if (
    !port ||
    !Array.isArray(port.kinds) ||
    !Object.hasOwn(PLATFORMS, port.platform) ||
    !ID.test(port.plugin)
  )
    throw new PortError(t("portNoMap", { folder }));
  const { records: all, report } = await reading(
    path.resolve(cwd, target),
    (file) => recordsFrom(file, port),
  );
  const into = path.resolve(cwd, options.into || ".");
  fs.mkdirSync(into, { recursive: true });
  const parts = partsOf(port.plugin, all);
  const files = parts.map((part, i) => {
    const file = path.join(
      into,
      `${port.plugin}-records${parts.length > 1 ? `-${i + 1}` : ""}.json`,
    );
    return writePrivate(file, `${JSON.stringify(part)}\n`);
  });
  const lines = [];
  for (const r of report) {
    lines.push(
      `${plain(r.from)} -> ${r.entity}: ${t("portRecords", { count: r.records })}`,
    );
    if (r.missing)
      lines.push(`  ${t("portRecordsMissing", { why: r.missing })}`);
    if (r.notPublished)
      lines.push(`  ${t("portRecordsHidden", { count: r.notPublished })}`);
    if (r.people)
      lines.push(`  ${t("portRecordsPeople", { count: r.people })}`);
    for (const [name, count] of Object.entries(r.notValid))
      lines.push(
        `  ${t("portRecordsNotValid", { field: plain(name), count })}`,
      );
    if (r.noField.length)
      lines.push(
        `  ${t("portRecordsNoField", {
          fields: some(
            r.noField.map((f) => `${f.name} (${f.uses})`),
            8,
          ),
        })}`,
      );
  }
  const open = report.filter((r) => r.public && r.records);
  if (open.length)
    lines.push(
      "",
      t("portRecordsPublic"),
      ...open.map((r) => `  ${r.entity}: ${r.fields.join(", ")}`),
    );
  const secret = port.kinds.some((k) => !k.public && all[k.entity]?.length);
  lines.push(
    "",
    ...(files.length
      ? [
          ...files.map((file) => t("portWrote", { file })),
          t("portRecordsNext"),
          ...(secret ? [t("portRecordsSecret")] : []),
        ]
      : [t("portRecordsNone")]),
  );
  return {
    ok: files.length > 0,
    data: { platform: port.platform, plugin: port.plugin, files, report },
    lines,
  };
}

export async function runPort(commandRun, cwd) {
  const { action, target } = commandRun.arguments;
  if (!PORT_ACTIONS.includes(action))
    throw new PortError(
      t("portBadAction", { action, actions: PORT_ACTIONS.join(", ") }),
    );
  const { options } = commandRun;
  if (options.platform && !Object.hasOwn(PLATFORMS, options.platform))
    throw new PortError(
      t("portBadPlatform", {
        platform: options.platform,
        platforms: Object.keys(PLATFORMS).join(", "),
      }),
    );

  if (action === "records") return records(target, options, cwd);
  if (["scan", "scaffold", "theme"].includes(action)) {
    if (!target) throw new PortError(t("portNeedsFolder"));
    const at = path.resolve(cwd, target);
    if (!fs.existsSync(at) || !fs.statSync(at).isDirectory())
      throw new PortError(t("portNoFolder", { folder: at }));
    if (action === "theme") return theme(at, options, cwd);
    const { name, folders } = foldersIn(at, options.platform);
    if (action === "scan" && folders.every((d) => themeIn(d))) {
      const themes = themesIn(at, options.platform);
      if (themes.length)
        return {
          ok: true,
          data: { platform: themes[0].platform, themes },
          lines:
            themes.length > 1
              ? themesLines(themes)
              : [...themeLines(themes[0]), "", t("portThemeHow")],
        };
    }
    if (!folders.length) throw new PortError(t("portNoPlugin", { folder: at }));
    const platform = PLATFORMS[name];
    if (action === "scaffold") {
      if (folders.length > 1 || folders[0] !== at)
        throw new PortError(t("portOneOnly", { folder: at }));
      return scaffold(portPlugin(at, platform), name, options, cwd);
    }
    const plugins = folders.map((dir) => portPlugin(dir, platform));
    const lines = [];
    if (plugins.length > 1) lines.push(...summaryLines(plugins, platform), "");
    plugins.forEach((r, i) => {
      if (i) lines.push("");
      lines.push(...pluginLines(r, platform, { brief: plugins.length > 1 }));
    });
    return { ok: true, data: { platform: name, plugins }, lines };
  }

  const all = Object.keys(PLATFORMS);
  if (action === "gaps") {
    const plugins = (options.platform ? [options.platform] : all).flatMap(
      (name) => PLATFORMS[name].triage.plugins,
    );
    const gaps = gapsOf(null, plugins);
    return {
      ok: true,
      data: { platform: options.platform || "all", gaps },
      lines: [t("portGaps", { count: plugins.length }), ...gapLines(gaps)],
    };
  }
  if (!target) throw new PortError(t("portNeedsName"));
  const at = path.resolve(cwd, target);
  // a file with a list, or else a name
  const list = listAt(at);
  let names = [target];
  if (list !== null)
    try {
      names = namesIn(list);
    } catch {
      throw new PortError(t("portBadList", { file: at }));
    }
  // a list is from one site: the platform that knows most of the names
  const knows = (name) =>
    names.filter((n) => triageOf(n, PLATFORMS[name])).length;
  const name =
    options.platform ||
    all.reduce((best, x) => (knows(x) > knows(best) ? x : best));
  const platform = PLATFORMS[name];
  const rows = names.map((n) => {
    const triage = triageOf(n, platform);
    return { name: triage ? triage.name : n, triage };
  });
  return {
    ok: true,
    data: { platform: name, plugins: rows },
    lines:
      rows.length === 1
        ? [
            plain(rows[0].name),
            ...(rows[0].triage
              ? triageLines(rows[0].triage)
              : [`  ${t("portNotListed")}`, `  ${t("portScanInstead")}`]),
          ]
        : summaryLines(rows, platform),
  };
}
