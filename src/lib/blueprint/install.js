// Puts a theme made from a design into a HAX site's custom folder, and sets the site to use it.
import * as fs from "node:fs";
import * as path from "node:path";
import { MADE, settingsFor, themeFor } from "./theme.js";

const FORM = "custom/settings.schema.json";
const DEFAULTS = "custom/settings.defaults.json";
const textAt = (file) => {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
};
/** Whether the site's custom build holds work that putting a theme in its place would lose. */
export function hasOwnCode(dir) {
  const build = textAt(path.join(dir, "custom", "build", "custom.es6.js"));
  const code = build.split("\n").some((l) => l.trim() && !/^\s*\/\//.test(l));
  return code && !build.includes(MADE);
}
/** Writes the theme and its settings form; what the site's metadata.theme should now say comes back. */
export function installTheme(dir, design, name, { title, ...how } = {}) {
  const source = themeFor(design, name, how);
  const custom = path.join(dir, "custom");
  fs.mkdirSync(path.join(custom, "build"), { recursive: true });
  fs.mkdirSync(path.join(custom, "src"), { recursive: true });
  fs.writeFileSync(path.join(custom, "src", `${name}.js`), source);
  const main = path.join(custom, "src", "custom.js");
  const line = `import "./${name}.js";`;
  if (!textAt(main).includes(line)) fs.appendFileSync(main, `\n${line}\n`);
  // it imports nothing that needs bundling, so there is nothing to install before it works
  fs.writeFileSync(path.join(custom, "build", "custom.es6.js"), source);
  const settings = settingsFor(design);
  if (settings)
    for (const [file, data] of [
      [FORM, settings.form],
      [DEFAULTS, settings.defaults],
    ])
      fs.writeFileSync(
        path.join(dir, file),
        `${JSON.stringify(data, null, 2)}\n`,
      );
  return {
    element: name,
    path: "./custom/build/custom.es6.js",
    name: title || name,
    ...(settings ? { settings: FORM } : {}),
  };
}
