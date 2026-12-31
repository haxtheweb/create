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
import { pluginIn } from "../port/scan.js";

export class PortError extends Error {}
export const PORT_ACTIONS = ["scan", "lookup", "gaps"];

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
export function pluginLines(r, { brief = false } = {}) {
  const lines = [
    `${plain(r.name)}${r.version ? ` ${plain(r.version)}` : ""} (${plain(r.slug)})`,
    ...(r.triage ? triageLines(r.triage) : [`  ${t("portNotListed")}`]),
  ];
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
  lines.push("", `  ${t("portHooks", hooks)}`);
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

export async function runPort(commandRun, cwd) {
  const { action, target } = commandRun.arguments;
  if (!PORT_ACTIONS.includes(action))
    throw new PortError(
      t("portBadAction", { action, actions: PORT_ACTIONS.join(", ") }),
    );
  const name = commandRun.options.platform || "wordpress";
  if (!Object.hasOwn(PLATFORMS, name))
    throw new PortError(
      t("portBadPlatform", {
        platform: name,
        platforms: Object.keys(PLATFORMS).join(", "),
      }),
    );
  const platform = PLATFORMS[name];

  if (action === "gaps") {
    const gaps = gapsOf(platform);
    return {
      ok: true,
      data: { platform: name, gaps },
      lines: [
        t("portGaps", { count: platform.triage.plugins.length }),
        ...gapLines(gaps),
      ],
    };
  }
  if (!target)
    throw new PortError(
      t(action === "scan" ? "portNeedsFolder" : "portNeedsName"),
    );
  const at = path.resolve(cwd, target);

  if (action === "lookup") {
    // a file with a list, or else a name
    const list = listAt(at);
    let names = [target];
    if (list !== null)
      try {
        names = namesIn(list);
      } catch {
        throw new PortError(t("portBadList", { file: at }));
      }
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

  if (!fs.existsSync(at) || !fs.statSync(at).isDirectory())
    throw new PortError(t("portNoFolder", { folder: at }));
  // one plugin, or a folder of them such as wp-content/plugins
  const folders = pluginIn(at)
    ? [at]
    : fs
        .readdirSync(at, { withFileTypes: true })
        .filter((e) => e.isDirectory() && !e.name.startsWith("."))
        .map((e) => path.join(at, e.name))
        .sort((a, b) => (a < b ? -1 : 1))
        .filter((dir) => pluginIn(dir));
  if (!folders.length) throw new PortError(t("portNoPlugin", { folder: at }));
  const plugins = folders.map((dir) => portPlugin(dir, platform));
  const lines = [];
  if (plugins.length > 1) lines.push(...summaryLines(plugins, platform), "");
  plugins.forEach((r, i) => {
    if (i) lines.push("");
    lines.push(...pluginLines(r, { brief: plugins.length > 1 }));
  });
  return { ok: true, data: { platform: name, plugins }, lines };
}
