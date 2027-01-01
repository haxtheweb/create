// What a theme of another platform becomes in HAX: each of its places, menus, settings and page templates answered
// from the rules in themes.json, and a design blueprint's theme can be made from.
//
// A HAX theme has seven regions and one menu, so this is a question of where each thing goes, not of a place for each
// thing: three columns in an old footer are three records in one region.
import * as fs from "node:fs";
import * as path from "node:path";
import { checkDesign, REGIONS, WIDTHS } from "../blueprint/theme.js";
import { PLATFORMS, titleOf } from "./answer.js";
import { scanTheme } from "./scan-theme.js";

const DATA = path.join(__dirname, "themes.json");
export const THEMES = JSON.parse(fs.readFileSync(DATA, "utf8"));
const HAX = JSON.parse(
  fs.readFileSync(path.join(__dirname, "hax.json"), "utf8"),
);

/** The words of a name: "headerTop_1" is header, top, 1. */
export const wordsOf = (text) =>
  String(text ?? "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Za-z])(\d)/g, "$1 $2")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
/** Whether a phrase is in a list of words. */
function says(words, phrase) {
  const wanted = phrase.split(" ");
  return words.some((_, i) =>
    wanted.every((w, j) => {
      const word = words[i + j];
      if (word === undefined) return false;
      return w.endsWith("*") ? word.startsWith(w.slice(0, -1)) : word === w;
    }),
  );
}
/** Whether a row fits a name. What it must not say is looked for in all the names a thing has. */
const fits = (row, words, all) =>
  row.words.some((p) => says(words, p)) &&
  !(row.not || []).some((p) => says(all, p));
const answerOf = (row) => ({
  do: row.do,
  ...(row.to ? { to: row.to } : {}),
  ...(row.note ? { note: row.note } : {}),
});
/** The first rule that fits what a thing is called, or else its id. */
function ruleFor(rules, ...names) {
  const all = names.flatMap(wordsOf);
  for (const name of names) {
    const row = rules.find((r) => fits(r, wordsOf(name), all));
    if (row) return answerOf(row);
  }
  return null;
}
const REVIEW = { do: "review" };

/** Where a place of the old theme goes. */
export function placeFor({ id, title, place, part }) {
  if (part && THEMES.byPart[place])
    return { do: "map", to: THEMES.byPart[place] };
  const at = THEMES.byPlace[place];
  const rule = ruleFor(THEMES.places, title, id);
  const region = Boolean(rule) && /^region:/.test(rule.to || "");
  // a piece of a page, kept apart to be used again
  if (part && (region || !rule))
    return region && /sidebar|footer/.test(rule.to)
      ? rule
      : { do: "map", to: "core:templates" };
  // some themes call everything a sidebar. Where it is on the page knows better
  if (
    region &&
    ((place === "footer" && !/:footer/.test(rule.to)) ||
      (place === "header" && /:sidebar/.test(rule.to)))
  )
    return { do: "map", to: at };
  // an area called "Main area" in a footer is not the page
  if (at && rule && rule.to === "part:content") return { do: "map", to: at };
  return rule || (at ? { do: "map", to: at } : REVIEW);
}
/** The first rule that fits either of a thing's two names: one of them can be as little as "Width" or "menu-1". */
function eitherFor(rules, ...names) {
  const all = names.flatMap(wordsOf);
  const row = rules.find((r) => names.some((n) => fits(r, wordsOf(n), all)));
  return row ? answerOf(row) : REVIEW;
}
/** Where each menu of a theme goes. A theme has a main one, so when no name says so it is the first over the page. */
export function menusFor(menus) {
  const all = menus.map((m) => ({
    ...m,
    ...eitherFor(THEMES.menus, m.title, m.id),
  }));
  const top = all.findIndex((m) => m.to === "region:header");
  if (top >= 0 && !all.some((m) => m.to === "part:menu"))
    all[top] = { ...menus[top], do: "map", to: "part:menu" };
  return all;
}
function choiceFor({ key, label, type }) {
  const kind = Object.keys(THEMES.byType).find((k) =>
    String(type || "")
      .replace("colour", "color")
      .startsWith(k),
  );
  return kind
    ? { do: "map", to: THEMES.byType[kind] }
    : eitherFor(THEMES.choices, label, key);
}
const layoutFor = ({ id, title }) =>
  ruleFor(THEMES.layouts, title, id) || REVIEW;

/** What a place, a setting or a name in the rules is, in words. */
export function wordsFor(to) {
  const [kind, name] = [
    to.slice(0, to.indexOf(":")),
    to.slice(to.indexOf(":") + 1),
  ];
  if (kind === "part") return THEMES.parts[name];
  if (kind === "setting") return THEMES.settings[name];
  if (kind === "region" || kind === "design") return "";
  return titleOf(to);
}
/** Names in the rules that are nowhere else: none, unless a rule was written wrong. */
export function namesUnknown() {
  const known = {
    region: REGIONS,
    part: Object.keys(THEMES.parts),
    setting: Object.keys(THEMES.settings),
    design: THEMES.design,
    core: Object.keys(HAX.core),
    gap: Object.keys(HAX.gaps),
    plugin: Object.values(PLATFORMS).flatMap((p) =>
      p.triage.plugins
        .flatMap((x) => x.uses)
        .filter((x) => x.startsWith("plugin:"))
        .map((x) => x.slice(7)),
    ),
  };
  const used = [
    ...["places", "menus", "choices", "layouts"].flatMap((k) =>
      THEMES[k].map((r) => r.to).filter(Boolean),
    ),
    ...Object.values(THEMES.byPlace),
    ...Object.values(THEMES.byPart),
    ...Object.values(THEMES.byType),
  ];
  return [...new Set(used)].filter((to) => {
    const [kind, name] = to.split(":");
    return !(known[kind] || []).includes(name);
  });
}

const ON = /^(?:1|true|yes|on|sticky|fixed|enabled?)$/i;
/** The value a setting of the made theme starts with, from the old one's. */
function startOf(name, value) {
  if (name === "stickyHeader") return ON.test(String(value));
  if (name === "contentWidth") {
    const px = /^(\d{3,4})(?:px)?$/.exec(String(value ?? "").trim());
    const width = px ? Number(px[1]) : 0;
    return width >= WIDTHS[0] && width <= WIDTHS[1] ? width : undefined;
  }
  // words with a placeholder or markup in them only mean something to the old theme
  const text = String(value ?? "").trim();
  return /[%<>{}[\]|]/.test(text) ? "" : [...text].slice(0, 200).join("");
}

/** A theme's folder read and answered: what it has, where each thing goes, and a design to make a theme from. */
export function portTheme(dir, platform) {
  const theme = scanTheme(dir, platform);
  if (!theme) return null;
  const answer = (list, rule) => list.map((x) => ({ ...x, ...rule(x) }));
  const regions = answer(theme.regions, placeFor);
  const menus = menusFor(theme.menus);
  const settings = answer(theme.settings, choiceFor);
  const layouts = answer(theme.layouts, layoutFor);
  const used = new Set(
    [...regions, ...menus]
      .map((x) => x.to || "")
      .filter((to) => to.startsWith("region:"))
      .map((to) => to.slice(7)),
  );
  const wide =
    theme.width && Math.min(WIDTHS[1], Math.max(WIDTHS[0], theme.width));
  const kept = {};
  for (const s of settings) {
    const [kind, name] = String(s.to || "").split(":");
    if (kind !== "setting" || Object.hasOwn(kept, name)) continue;
    const start = startOf(name, s.default);
    kept[name] = start === undefined ? wide || 1200 : start;
  }
  if (wide && kept.contentWidth === undefined) kept.contentWidth = wide;
  const { design, on, ...rest } = theme;
  return {
    ...rest,
    regions,
    menus,
    settings,
    layouts,
    near: on.map((name) => THEMES.near[name]).filter(Boolean),
    design: checkDesign({
      ...design,
      regions: REGIONS.filter((r) => used.has(r)),
      settings: kept,
    }),
  };
}
/**
 * A design with a theme's structure in it. What the design already says about how things look stays: it was read from
 * the site itself, and a theme's own files only know how it looks before anybody changed it.
 */
export function withTheme(design, theme) {
  const own = theme.design;
  if (!design) return own;
  return checkDesign({
    ...design,
    colors: { ...own.colors, ...design.colors },
    fonts: {
      ...own.fonts,
      ...Object.fromEntries(
        ["body", "heading"]
          .filter((n) => design.fonts[n])
          .flatMap((n) => [
            [n, design.fonts[n]],
            [`${n}Serif`, design.fonts[`${n}Serif`]],
          ]),
      ),
    },
    regions: REGIONS.filter((r) =>
      [own, design].some((d) => (d.regions || []).includes(r)),
    ),
    settings: { ...own.settings, ...design.settings },
  });
}
/** Platforms whose themes can be read. */
export const THEME_PLATFORMS = Object.keys(PLATFORMS).filter((p) =>
  ["wordpress", "drupal", "joomla", "grav"].includes(p),
);
