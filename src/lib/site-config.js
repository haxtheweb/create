/**
 * `hax site site:config get|set` (haxtheweb/issues#3229): a site's settings
 * by name or by their dotted address in site.json.
 *
 * Reading answers anything site.json holds. Writing is an allowlist: only the
 * settings below, and only through the backend's /x/api/v1/site/settings
 * route, which checks the value, keeps every other key and commits. Pages
 * (items) and theme values have their own commands, and are refused here.
 */
import { t } from "./i18n.js";

// setting name (what the route calls it) -> where site.json keeps it, and
// how the text typed in a terminal becomes the value the route takes
const SETTINGS = {
  title: ["title", "text"],
  description: ["description", "text"],
  license: ["license", "text"],
  attribution: ["metadata.site.settings.attribution", "flag"],
  authorName: ["metadata.author.name", "text"],
  authorImage: ["metadata.author.image", "text"],
  authorEmail: ["metadata.author.email", "text"],
  authorPhone: ["metadata.author.phone", "text"],
  authorLocation: ["metadata.author.location", "text"],
  authorWebsite: ["metadata.author.website", "text"],
  authorWebsite2: ["metadata.author.website2", "text"],
  authorSocialLink: ["metadata.author.socialLink", "text"],
  authorSocialLink2: ["metadata.author.socialLink2", "text"],
  logo: ["metadata.site.logo", "text"],
  domain: ["metadata.site.domain", "text"],
  sameAs: ["metadata.site.sameAs", "list"],
  keywords: ["metadata.site.keywords", "list"],
  mcp: ["metadata.site.mcp", "json"],
  homePageId: ["metadata.site.homePageId", "text"],
  lang: ["metadata.site.settings.lang", "text"],
  gaID: ["metadata.site.settings.gaID", "text"],
  private: ["metadata.site.settings.private", "flag"],
  canonical: ["metadata.site.settings.canonical", "flag"],
  pathauto: ["metadata.site.settings.pathauto", "flag"],
  publishPagesOn: ["metadata.site.settings.publishPagesOn", "flag"],
  recordRedirects: ["metadata.site.settings.recordRedirects", "flag"],
  sw: ["metadata.site.settings.sw", "flag"],
  forceUpgrade: ["metadata.site.settings.forceUpgrade", "flag"],
  pageCache: ["metadata.site.settings.pageCache", "flag"],
};

export function siteConfigNames() {
  return Object.keys(SETTINGS);
}

function hasOwn(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key);
}

// what site.json holds at a dotted address; undefined when nothing is there
function valueAt(manifest, address) {
  let value = manifest;
  for (const part of address.split(".")) {
    if (!value || typeof value !== "object" || !hasOwn(value, part)) {
      return undefined;
    }
    value = value[part];
  }
  return value;
}

/**
 * One value, or every setting when no key is given. A setting the site does
 * not have is null; an address that names nothing at all throws, so a typo
 * is not read as an empty setting.
 */
export function readSiteConfig(manifest, key = "") {
  if (!key) {
    const all = {};
    for (const name of siteConfigNames()) {
      const value = valueAt(manifest, SETTINGS[name][0]);
      all[name] = value === undefined ? null : value;
    }
    return all;
  }
  const name = hasOwn(SETTINGS, key) ? key : settingAt(key);
  const value = valueAt(manifest, name ? SETTINGS[name][0] : key);
  if (value === undefined && !name) {
    throw new Error(t("siteConfigUnknownKey", { key: key }));
  }
  return value === undefined ? null : value;
}

function settingAt(address) {
  return (
    siteConfigNames().find((name) => SETTINGS[name][0] === address) || null
  );
}

/** The setting a key writes; throws, naming the right command, for others. */
export function writableSetting(key) {
  if (!key) {
    throw new Error(t("siteConfigKeyRequired"));
  }
  const name = hasOwn(SETTINGS, key) ? key : settingAt(key);
  if (name) {
    return name;
  }
  if (/^items(\.|$)/.test(key)) {
    throw new Error(t("siteConfigUsePages", { key: key }));
  }
  if (/^metadata\.theme(\.|$)/.test(key)) {
    throw new Error(t("siteConfigUseTheme", { key: key }));
  }
  throw new Error(
    t("siteConfigNotWritable", {
      key: key,
      names: siteConfigNames().join(", "),
    }),
  );
}

/**
 * The value typed after the key, as the route takes it. "" removes a setting.
 * Whether the value is acceptable is the route's decision, not made here.
 */
export function siteConfigValue(name, raw) {
  if (typeof raw !== "string") {
    throw new Error(t("siteConfigValueRequired", { key: name }));
  }
  const kind = SETTINGS[name][1];
  const text = raw.trim();
  if (kind === "text") {
    return raw;
  }
  if (kind === "flag") {
    if (/^(on|true|yes|1)$/i.test(text)) {
      return true;
    }
    if (/^(off|false|no|0)$/i.test(text)) {
      return false;
    }
    if (text === "" && name !== "attribution") {
      return null;
    }
    throw new Error(t("siteConfigOnOff", { key: name }));
  }
  if (text === "") {
    return null;
  }
  if (kind === "list" && !text.startsWith("[")) {
    return text
      .split(",")
      .map((entry) => entry.trim())
      .filter((entry) => entry !== "");
  }
  let list = null;
  try {
    list = JSON.parse(text);
  } catch {
    list = null;
  }
  if (!Array.isArray(list)) {
    throw new Error(t("siteConfigList", { key: name }));
  }
  return list;
}

/** `get [key]` or `set <key> <value>`; nothing at all reads every setting. */
export function parseSiteConfigArgs(params = []) {
  const [verb = "get", key = "", ...rest] = params;
  if (verb === "get" && rest.length === 0) {
    return { verb, key };
  }
  if (verb === "set" && rest.length <= 1) {
    const name = writableSetting(key);
    return { verb, key: name, value: siteConfigValue(name, rest[0]) };
  }
  throw new Error(t("siteConfigUsage"));
}
