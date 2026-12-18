// `hax site setup:vercel`: an opt in for sites Vercel builds from their git
// repository (haxtheweb/issues#3550). It writes a small Vercel Function and
// the vercel.json rewrites that send it requests for paths the site doesn't
// have, so an agent that asked for JSON or markdown gets a 404 it can read
// instead of the HTML 404 page. Vercel finds functions and reads vercel.json
// before the build runs, so these are files committed to the site, not
// something site:build-static can add.
//
// Invariants:
// - only rewrites are added, and they come after the site's own: Vercel
//   serves a page or file that exists before any rewrite, so nothing the
//   site publishes changes, and a browser (Accept: text/html) still gets the
//   site's 404 page
// - the site's own vercel.json settings, headers, redirects and rewrites are
//   kept as they are; running it again replaces only the rewrites it wrote
//   (those whose destination is FUNCTION_ROUTE)
// - a vercel.json that uses the legacy "routes" can't be combined with
//   rewrites, and one that isn't valid JSON is never rewritten: both stop
//   with nothing written
// - the function file is only replaced when it is one this command wrote
import * as fs from "node:fs";
import * as path from "node:path";

export const FUNCTION_FILE = path.join("api", "haxcms-not-found.js");
export const FUNCTION_ROUTE = "/api/haxcms-not-found";
// first line of the template: a function file that starts with it was
// written by this command
export const FUNCTION_MARK = "// Written by `hax site setup:vercel`";

/**
 * The rewrites that send missing paths to the function: a request that asks
 * for JSON or markdown, and a request for a .json or .md file that isn't
 * there (an agent following the site's OpenAPI description).
 */
export function vercelRewrites() {
  return [
    {
      source: "/:path*",
      has: [
        {
          type: "header",
          key: "accept",
          value: { re: ".*(json|markdown).*" },
        },
      ],
      destination: `${FUNCTION_ROUTE}?missing=/:path*`,
    },
    {
      source: "/:file(.*\\.(?:json|md))",
      destination: `${FUNCTION_ROUTE}?missing=/:file`,
    },
  ];
}

function isOurs(rewrite) {
  return (
    !!rewrite &&
    typeof rewrite === "object" &&
    typeof rewrite.destination === "string" &&
    (rewrite.destination === FUNCTION_ROUTE ||
      rewrite.destination.startsWith(`${FUNCTION_ROUTE}?`))
  );
}

/**
 * vercel.json with the rewrites added after the site's own.
 * @param {string|null} text the current vercel.json, or null when there is none
 * @returns {{ text?: string, changed?: boolean, error?: "invalid"|"routes" }}
 */
export function mergeVercelConfig(text) {
  let config = { $schema: "https://openapi.vercel.sh/vercel.json" };
  if (typeof text === "string" && text.trim() !== "") {
    try {
      config = JSON.parse(text);
    } catch {
      return { error: "invalid" };
    }
    if (!config || typeof config !== "object" || Array.isArray(config)) {
      return { error: "invalid" };
    }
    if (Array.isArray(config.routes) && config.routes.length > 0) {
      return { error: "routes" };
    }
    if ("rewrites" in config && !Array.isArray(config.rewrites)) {
      return { error: "invalid" };
    }
  }
  const own = (config.rewrites || []).filter((rewrite) => !isOurs(rewrite));
  config.rewrites = own.concat(vercelRewrites());
  const out = `${JSON.stringify(config, null, 2)}\n`;
  return { text: out, changed: out !== text };
}

/**
 * The function's source: the template as written (CommonJS), or as an ES
 * module when the site's package.json says "type": "module".
 */
export function functionSource(template, esm) {
  if (!esm) {
    return template;
  }
  return template
    .replace('"use strict";\n', "")
    .replace(/module\.exports = handler;\s*$/, "export default handler;\n");
}

/** whether the site's package.json makes .js files ES modules */
export function siteUsesEsm(siteDirectory) {
  try {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(siteDirectory, "package.json"), "utf8"),
    );
    return !!pkg && pkg.type === "module";
  } catch {
    return false;
  }
}

/**
 * Pages whose address starts with api/: on a site whose output is its own
 * folder they would share /api/ with Vercel Functions.
 */
export function apiSlugs(manifest) {
  const items = manifest && Array.isArray(manifest.items) ? manifest.items : [];
  return items
    .map((item) => (item && typeof item.slug === "string" ? item.slug : ""))
    .filter((slug) => /^\/?api(\/|$)/.test(slug));
}

/**
 * Write the function and merge vercel.json. Nothing is written when
 * vercel.json can't be merged, or when the function file is one this command
 * did not write and `overwrite` is false.
 * @returns {{ error?: string, functionWritten?: boolean,
 *   configChanged?: boolean, kept?: boolean }}
 */
export function setupVercel(
  siteDirectory,
  template,
  { overwrite = false } = {},
) {
  const configFile = path.join(siteDirectory, "vercel.json");
  const current = fs.existsSync(configFile)
    ? fs.readFileSync(configFile, "utf8")
    : null;
  const merged = mergeVercelConfig(current);
  if (merged.error) {
    return { error: merged.error };
  }
  const functionFile = path.join(siteDirectory, FUNCTION_FILE);
  const source = functionSource(template, siteUsesEsm(siteDirectory));
  let functionWritten = false;
  let kept = false;
  if (fs.existsSync(functionFile)) {
    const existing = fs.readFileSync(functionFile, "utf8");
    if (!existing.startsWith(FUNCTION_MARK) && !overwrite) {
      return { error: "function-exists" };
    }
    if (existing !== source) {
      fs.writeFileSync(functionFile, source);
      functionWritten = true;
    } else {
      kept = true;
    }
  } else {
    fs.mkdirSync(path.dirname(functionFile), { recursive: true });
    fs.writeFileSync(functionFile, source);
    functionWritten = true;
  }
  if (merged.changed) {
    fs.writeFileSync(configFile, merged.text);
  }
  return { functionWritten, configChanged: merged.changed, kept };
}
