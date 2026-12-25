import * as fs from "node:fs";
import * as path from "node:path";

/**
 * What a static copy carries of the site's plugins, in the copy's own
 * site.json: metadata.pluginAssets, [{ id, version, assetsHash }]
 * (haxcms-plugins spec/07 8.2). metadata.plugins is something else, the data
 * plugins keep on the site, and stays as it is. A list that came along from
 * the site (made from another static copy) is replaced or dropped.
 */
export function recordPluginAssets(out, plugins) {
  const file = path.join(out, "site.json");
  const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
  const list =
    plugins && Array.isArray(plugins.metadata) ? plugins.metadata : [];
  const had = !!manifest.metadata && "pluginAssets" in manifest.metadata;
  if (!list.length && !had) {
    return;
  }
  manifest.metadata = manifest.metadata || {};
  delete manifest.metadata.pluginAssets;
  if (list.length) {
    manifest.metadata.pluginAssets = list;
  }
  fs.writeFileSync(file, JSON.stringify(manifest, null, 2));
}
