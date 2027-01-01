// What a scanned plugin comes to in HAX: the maps applied to what scan.js read.
//
// Three files hold what is known, so that a new answer is a line of data and nobody has to work it out again:
// - <platform>.triage.json: what each well known plugin does, and what in HAX does the same;
// - <platform>.map.json: what each kind of declaration and each hook becomes;
// - hax.json: the names the other two may use for what HAX has, and for what it does not have yet.
import { pluginIn, sameHook, scanPlugin } from "./scan.js";
import { moduleIn, scanModule } from "./scan-drupal.js";
import { gravIn, scanGrav } from "./scan-grav.js";
import { extensionIn, extensionsOf, scanJoomla } from "./scan-joomla.js";
import hax from "./hax.json" with { type: "json" };
import drupalMap from "./drupal.map.json" with { type: "json" };
import drupalTriage from "./drupal.triage.json" with { type: "json" };
import gravMap from "./grav.map.json" with { type: "json" };
import gravTriage from "./grav.triage.json" with { type: "json" };
import joomlaMap from "./joomla.map.json" with { type: "json" };
import joomlaTriage from "./joomla.triage.json" with { type: "json" };
import wordpressMap from "./wordpress.map.json" with { type: "json" };
import wordpressTriage from "./wordpress.triage.json" with { type: "json" };

/** What is known of each platform, how to read what it is extended with, and how to tell that a folder holds one. */
export const PLATFORMS = {
  wordpress: {
    label: "WordPress",
    map: wordpressMap,
    triage: wordpressTriage,
    scan: scanPlugin,
    find: pluginIn,
  },
  drupal: {
    label: "Drupal",
    map: drupalMap,
    triage: drupalTriage,
    scan: scanModule,
    find: moduleIn,
  },
  grav: {
    label: "Grav",
    map: gravMap,
    triage: gravTriage,
    scan: scanGrav,
    find: gravIn,
  },
  joomla: {
    label: "Joomla",
    map: joomlaMap,
    triage: joomlaTriage,
    scan: scanJoomla,
    find: extensionIn,
    // a whole site: what was added to it
    inside: extensionsOf,
  },
};
export const VERDICTS = ["core", "plugin", "partial", "gap", "none"];
export const WAYS = ["map", "drop", "review"];

/** The hooks of a map as two lookups: the ones written out, and the patterns, the longest first. */
function hookIndex(map) {
  const exact = new Map();
  const patterns = [];
  for (const entry of map.hooks)
    for (const hook of entry.hooks)
      if (hook.includes("*")) patterns.push([hook, entry]);
      else exact.set(hook, entry);
  patterns.sort((a, b) => b[0].length - a[0].length || (a[0] < b[0] ? -1 : 1));
  return {
    find(hook, { named = false } = {}) {
      const found = exact.get(hook);
      if (found) return found;
      // a hook only known in part ("load-*") is looked up as it stands
      const near = patterns.find(
        ([p]) => !(named && p.startsWith("*")) && sameHook(p, hook),
      );
      return near ? near[1] : null;
    },
  };
}

/** The plugin a name stands for in the triage table: its folder's name, a short name, or its title. */
export function triageOf(name, { triage } = PLATFORMS.wordpress) {
  // Joomla lists its extensions as com_k2 and plg_system_x
  const slug = String(name)
    .trim()
    .toLowerCase()
    .replace(/^(?:com|mod|pkg|tpl|plg_[a-z-]+)_/, "");
  const id = Object.hasOwn(triage.aliases, slug) ? triage.aliases[slug] : slug;
  return (
    triage.plugins.find((p) => p.id === id) ||
    triage.plugins.find((p) => p.name.toLowerCase() === slug) ||
    null
  );
}

/**
 * Scan the plugin in a folder and say what each part of it becomes. `hooks` counts uses, not names. `left` is what no
 * entry answers: only that needs a person or a model.
 */
export function portPlugin(dir, platform = PLATFORMS.wordpress) {
  const { map } = platform;
  const index = hookIndex(map);
  const scan = platform.scan(dir, {
    isPlatforms: (hook, how) => index.find(hook, how) !== null,
  });
  const triage =
    triageOf(scan.slug, platform) ||
    (scan.domain ? triageOf(scan.domain, platform) : null) ||
    triageOf(scan.name, platform);
  const isOwn = ([, id]) =>
    id === scan.slug || id === scan.domain || (triage && id === triage.id);
  const others = Object.entries(map.others).filter((o) => !isOwn(o));
  const own = Object.entries(map.others)
    .filter(isOwn)
    .map(([prefix]) => prefix);
  const jobs = new Set((scan.declares.schedule || { names: [] }).names);

  const hooks = { uses: 0, map: 0, drop: 0, review: 0, others: 0, unknown: 0 };
  const targets = new Map();
  const left = [];
  const needsPlugins = new Map();
  let ownHooks = scan.hooks.own;
  for (const { name, uses } of scan.hooks.outside) {
    const answer = index.find(name);
    // its own scheduled jobs, and names it starts its own hooks with
    if (!answer && (jobs.has(name) || own.some((p) => name.startsWith(p)))) {
      ownHooks += uses;
      continue;
    }
    hooks.uses += uses;
    const other = answer ? null : others.find(([p]) => name.startsWith(p));
    if (other) {
      hooks.others += uses;
      needsPlugins.set(other[1], (needsPlugins.get(other[1]) || 0) + uses);
      continue;
    }
    const way = answer ? answer.do : "unknown";
    hooks[way] += uses;
    if (way === "map")
      for (const to of answer.to) {
        const row = targets.get(to) || { to, uses: 0, from: [] };
        row.uses += uses;
        row.from.push(name);
        targets.set(to, row);
      }
    if (way === "review" || way === "unknown")
      left.push({
        hook: name,
        uses,
        way,
        ...(answer ? { to: answer.to, note: answer.note } : {}),
      });
  }
  hooks.unknown += scan.hooks.unknown;
  hooks.uses += scan.hooks.unknown;

  const declares = Object.entries(scan.declares).map(([kind, found]) => {
    const answer = map.declares[kind];
    return {
      kind,
      count: found.names.length + (found.unnamed || 0),
      names: found.names,
      ...(found.unnamed ? { unnamed: found.unnamed } : {}),
      do: answer.do,
      to: answer.to,
      ...(answer.note ? { note: answer.note } : {}),
    };
  });
  const answered = hooks.map + hooks.drop + hooks.others;
  return {
    platform: map.platform,
    slug: scan.slug,
    name: scan.name,
    ...(scan.version ? { version: scan.version } : {}),
    ...(scan.license ? { license: scan.license } : {}),
    ...(scan.requires ? { requires: scan.requires } : {}),
    files: scan.files,
    ...(scan.tooLarge ? { tooLarge: scan.tooLarge } : {}),
    triage,
    declares,
    content: scan.content,
    needs: scan.needs,
    database: scan.database,
    hooks: {
      ...hooks,
      own: ownHooks,
      answered: hooks.uses ? Math.floor((100 * answered) / hooks.uses) : 100,
    },
    targets: [...targets.values()].sort(
      (a, b) => b.uses - a.uses || (a.to < b.to ? -1 : 1),
    ),
    otherPlugins: [...needsPlugins.entries()].map(([id, uses]) => ({
      id,
      uses,
    })),
    left,
  };
}

/** What HAX does not have yet, by how many of the listed plugins are after it. `plugins` narrows it to those. */
export function gapsOf(platform = PLATFORMS.wordpress, plugins = null) {
  const rows = new Map();
  for (const p of plugins || platform.triage.plugins)
    for (const id of p.missing) {
      const row = rows.get(id) || {
        id,
        title: hax.gaps[id].title,
        ...(hax.gaps[id].issue ? { issue: hax.gaps[id].issue } : {}),
        plugins: [],
        installs: 0,
      };
      row.plugins.push(p.id);
      row.installs += p.installs || 0;
      rows.set(id, row);
    }
  return [...rows.values()].sort(
    (a, b) =>
      b.plugins.length - a.plugins.length ||
      b.installs - a.installs ||
      (a.id < b.id ? -1 : 1),
  );
}

/**
 * What is wrong in a platform's data: a name HAX does not have, a hook answered twice, a verdict without what it takes.
 * `known` is what exists: { hooks, plugins, elements }, each a Set.
 */
export function checkPlatform({ map, triage }, known) {
  const wrong = [];
  const say = (where, what) => wrong.push(`${where}: ${what}`);
  const has = {
    hook: (id) => known.hooks.has(id),
    plugin: (id) => known.plugins.has(id),
    element: (id) => known.elements.has(id),
    core: (id) => Object.hasOwn(hax.core, id),
    part: (id) => Object.hasOwn(hax.parts, id),
    gap: (id) => Object.hasOwn(hax.gaps, id),
  };
  const checkNames = (where, names) => {
    for (const name of names) {
      const at = name.indexOf(":");
      const kind = name.slice(0, at);
      if (!Object.hasOwn(has, kind)) say(where, `"${name}" is no kind of name`);
      else if (!has[kind](name.slice(at + 1))) say(where, `HAX has no ${name}`);
    }
  };
  for (const [kind, entry] of Object.entries(map.declares)) {
    if (!WAYS.includes(entry.do)) say(kind, `"${entry.do}" is no answer`);
    if (entry.do === "map" && !entry.to.length) say(kind, "maps to nothing");
    checkNames(kind, entry.to);
  }
  const seen = new Set();
  for (const entry of map.hooks) {
    const where = entry.hooks[0];
    if (!WAYS.includes(entry.do)) say(where, `"${entry.do}" is no answer`);
    if (entry.do === "map" && !entry.to.length) say(where, "maps to nothing");
    checkNames(where, entry.to);
    for (const hook of entry.hooks) {
      if (seen.has(hook)) say(hook, "is answered twice");
      seen.add(hook);
    }
  }
  const ids = new Set();
  for (const p of triage.plugins) {
    if (ids.has(p.id)) say(p.id, "is listed twice");
    ids.add(p.id);
    if (!VERDICTS.includes(p.verdict))
      say(p.id, `"${p.verdict}" is no verdict`);
    if (["core", "plugin", "partial"].includes(p.verdict) && !p.uses.length)
      say(p.id, "does not say what covers it");
    if (p.verdict === "gap" && !p.missing.length)
      say(p.id, "does not say what is missing");
    if (p.verdict === "partial" && !p.missing.length && !p.note)
      say(p.id, "does not say what is not covered");
    if (p.verdict === "core" && p.missing.length)
      say(p.id, "is covered, and still misses something");
    checkNames(p.id, [...p.uses, ...p.missing.map((id) => `gap:${id}`)]);
  }
  for (const [name, id] of Object.entries(triage.aliases))
    if (!ids.has(id)) say(name, `stands for ${id}, which is not listed`);
  return wrong;
}

/** A name such as "core:redirects" in words. */
export function titleOf(name) {
  const [kind, id] = [
    name.slice(0, name.indexOf(":")),
    name.slice(name.indexOf(":") + 1),
  ];
  if (kind === "core") return hax.core[id].title;
  if (kind === "gap") return hax.gaps[id].title;
  if (kind === "part") return `${hax.parts[id].title} (${hax.parts[id].file})`;
  return id;
}
