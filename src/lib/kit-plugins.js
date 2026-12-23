/**
 * The plugins a Kit asks HAXcms to turn on for a site made from it
 * (haxtheweb/issues#3521). A Kit names them in its skeleton's site.plugins.
 *
 * - An installed Kit: createSite turns them on, all of them unless
 *   build.plugins narrows the list.
 * - A --skeleton-file Kit: createSite never turns on plugins named by a
 *   request, only by a Kit it resolved itself. The CLI runs as the site's
 *   owner on a file they picked, so it turns them on after the site is made,
 *   through the same haxcms-nodejs code and rules.
 */
import * as p from "@clack/prompts";
import { t } from "./i18n.js";

const ID = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

/** the plugin ids a skeleton names, in order, each once */
export function kitPluginIds(skeleton) {
  const list = skeleton?.site?.plugins;
  return Array.isArray(list)
    ? [...new Set(list.filter((id) => typeof id === "string" && ID.test(id)))]
    : [];
}

/**
 * --kit-plugins: a comma-separated list, or "none".
 * @returns {string[]|null} null when the option was not given
 */
export function parseKitPlugins(value) {
  if (typeof value !== "string") {
    return null;
  }
  const ids = value
    .split(",")
    .map((id) => id.trim())
    .filter((id) => id !== "");
  return ids.length === 1 && ids[0] === "none" ? [] : [...new Set(ids)];
}

/** ask which to turn on, all of them checked to start */
export async function promptKitPlugins(ids, registry = []) {
  const byId = new Map(registry.map((entry) => [entry.id, entry]));
  const picked = await p.multiselect({
    message: t("siteKitPluginsAsk"),
    initialValues: ids,
    required: false,
    options: ids.map((id) => ({
      value: id,
      label: byId.get(id)?.title || id,
      hint: byId.get(id)?.description || undefined,
    })),
  });
  if (p.isCancel(picked)) {
    throw new Error(t("siteChoicesCancelled"));
  }
  return picked;
}

/** why one was not turned on, in the user's language */
function skippedReason(skip) {
  if (Array.isArray(skip.dependencies) && skip.dependencies.length) {
    return t("siteKitPluginNeeds", { list: skip.dependencies.join(", ") });
  }
  switch (skip.reason) {
    case "not-in-kit":
    case "invalid-id":
      return t("siteKitPluginNotInKit");
    case "not-installed":
      return t("siteKitPluginNotInstalled");
    case "blocked":
      return t("siteKitPluginBlocked");
    case "plugins-unavailable":
      return t("siteKitPluginNoPlugins");
    default:
      return t("siteKitPluginRefused");
  }
}

/**
 * What to tell the person about a Kit's plugins.
 * @param {{enabled: string[], skipped: object[]}|null} result createSite's
 *   data.plugins, or the same from a Kit file
 * @returns {{on: string, off: string[]}} on is "" when none were turned on
 */
export function kitPluginReport(result) {
  const enabled = Array.isArray(result?.enabled) ? result.enabled : [];
  const skipped = Array.isArray(result?.skipped) ? result.skipped : [];
  return {
    on: enabled.length
      ? t("siteKitPluginsOn", { list: enabled.join(", ") })
      : "",
    off: skipped.map((skip) =>
      t("siteKitPluginOff", { id: skip.id, reason: skippedReason(skip) }),
    ),
  };
}

/** haxcms-nodejs's own enable code, or null on a release without it */
async function loadKitPlugins() {
  try {
    // optional: only in haxcms-nodejs releases after 26.12.0
    const optionalModule = "@haxtheweb/haxcms-nodejs/dist/lib/kitPlugins.js";
    const mod = await import(optionalModule);
    const lib = mod.enableKitPlugins ? mod : mod.default;
    return typeof lib?.enableKitPlugins === "function" ? lib : null;
  } catch {
    return null;
  }
}

/**
 * Turn on a Kit file's plugins for the site just made from it.
 * @param {object} site the new site
 * @param {object} skeleton the Kit file
 * @param {string[]|null} requested the ones kept, or null for all it names
 * @param {object} opts passed on to the plugin system ({ user })
 * @returns {Promise<{enabled: string[], skipped: object[]}|null>}
 */
export async function enableKitFilePlugins(site, skeleton, requested, opts) {
  const lib = await loadKitPlugins();
  if (lib) {
    return lib.enableKitPlugins(site, skeleton, requested, opts);
  }
  return {
    enabled: [],
    skipped: (requested || kitPluginIds(skeleton)).map((id) => ({
      id,
      reason: "plugins-unavailable",
    })),
  };
}
