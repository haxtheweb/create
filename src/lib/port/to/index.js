// The HAX plugins that take in records another system kept, and who from. The plugin that answers for an old one in the
// triage tables is where its records go.
import { isExport, tablesOf } from "../dump.js";
import { fromEventsCalendar, fromJEvents } from "./events.js";
import { fromWebform, fromWordPressForms } from "./forms.js";

/** By HAX plugin, then platform: the old plugins by their id in the triage tables, and what reads them. */
export const INTO = {
  events: {
    wordpress: {
      plugins: ["the-events-calendar"],
      names: ["The Events Calendar"],
      read: async (at) => [await fromEventsCalendar(at)],
    },
    joomla: {
      plugins: ["jevents"],
      names: ["JEvents"],
      read: async (at) => [await fromJEvents(at)],
    },
  },
  forms: {
    wordpress: {
      plugins: ["contact-form-7", "wpforms-lite", "flamingo"],
      names: ["Contact Form 7", "WPForms"],
      read: fromWordPressForms,
    },
    drupal: { plugins: ["webform"], names: ["Webform"], read: fromWebform },
  },
};

/** What a site put before its table names, by a table it has and one beside it. */
const prefixBy = (tables, anchor, beside) =>
  [...tables.keys()]
    .filter((t) => t.endsWith(anchor))
    .map((t) => t.slice(0, -anchor.length))
    .filter((p) => tables.has(p + beside))
    .sort((a, b) => a.length - b.length)[0] ?? null;
const MARKS = [
  ["wordpress", "postmeta", "posts"],
  ["joomla", "extensions", "assets"],
  ["drupal", "users_field_data", "config"],
  ["drupal", "webform_component", "node"],
  ["drupal", "block_custom", "node"],
];

/** Which platform's database a dump is, { platform, file, tables, prefix }, or null for none of these. */
export async function databaseIn(file) {
  const tables = await tablesOf(file);
  if (!tables.size) throw new Error("no tables");
  for (const [platform, anchor, beside] of MARKS) {
    const prefix = prefixBy(tables, anchor, beside);
    if (prefix !== null) return { platform, file, tables, prefix };
  }
  return null;
}

/** Read what a file has for a HAX plugin. Empty when it has nothing of the kind. */
export async function readInto(plugin, file) {
  const sources = INTO[plugin];
  if (await isExport(file))
    return sources.wordpress
      ? sources.wordpress.read({ file, tables: null, prefix: "" })
      : [];
  const tables = await tablesOf(file);
  if (!tables.size) throw new Error("no tables");
  for (const [platform, anchor, beside] of MARKS) {
    const prefix = prefixBy(tables, anchor, beside);
    if (prefix !== null && sources[platform])
      return sources[platform].read({ file, tables, prefix });
  }
  return [];
}

/** The HAX plugin an old one's records can go to, or null. */
export function intoFor(platform, id) {
  const found = Object.entries(INTO).find(
    ([, of]) => of[platform] && of[platform].plugins.includes(id),
  );
  return found ? found[0] : null;
}
