/**
 * Local assets for a static build (haxtheweb/issues#3407): the part of the
 * HAX front-end build a site uses, traced and copied into the output, so the
 * published site loads HAX from its own host instead of the CDN.
 *
 * The trace starts at what every page loads (the autoloader, the site
 * builder), the site's theme and the tags in its content, then follows what
 * each file names: imports, tags in its templates, icons, fonts, translations
 * for the site's languages and other files it refers to.
 *
 * Invariants:
 * - only files of the installed front-end build are copied, and only into
 *   build/ of the output. What a site says selects names from that build; it
 *   is never used as a path of its own;
 * - the editor stays out: nobody edits a static site;
 * - the registry in the output lists only the tags whose code is there.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { createRequire } from "node:module";
import { parse } from "acorn";
import { simple } from "acorn-walk";

const MODULES = "build/es6/node_modules/";
const posix = path.posix;

// what every page asks for, whatever the site holds
const ALWAYS = [
  "@haxtheweb/wc-autoload/wc-autoload.js",
  "@haxtheweb/haxcms-elements/lib/core/haxcms-site-builder.js",
  "@haxtheweb/haxcms-elements/lib/base.css",
];
// loaded only when a site is being edited
const EDITOR_ONLY = new Set([
  "@haxtheweb/haxcms-elements/lib/core/haxcms-editor-builder.js",
  "@haxtheweb/haxcms-elements/lib/core/haxcms-site-editor.js",
  "@haxtheweb/haxcms-elements/lib/core/micros/site-region-editor.js",
]);
// files whose import() calls run only while editing: the list of site
// administration screens, and blocks that swap in an editor for themselves
const IMPORTS_WHILE_EDITING = new Set([
  "@haxtheweb/haxcms-elements/lib/core/admin/site-admin-sections.js",
  "@haxtheweb/code-sample/code-sample.js",
  "@haxtheweb/haxcms-elements/lib/core/micros/haxcms-in-place.js",
]);
// describe an element to the editor or to people reading the package
const NOT_LOADED = /\.(haxProperties|docs|motion)\.json$|\/package\.json$/;
const ASSET =
  /\.(?:js|mjs|css|json|svg|png|jpe?g|gif|webp|avif|woff2?|ttf|otf|wasm|mp3|ogg|wav|mp4|webm|glb|html)$/i;
const DESIGN_SYSTEMS = "@haxtheweb/haxcms-elements/lib/designSystems.json";
const FONT_REGISTRY = "@haxtheweb/d-d-d/lib/fonts/registry.js";
const FONT_FILES = new Set([FONT_REGISTRY, "@haxtheweb/d-d-d/lib/fonts.js"]);
const TAG = /<([a-z][a-z0-9]*(?:-[a-z0-9]+)+)/g;
// site.json names its theme by path; the registry need not list it
const QUOTED_PATH = /["'](@haxtheweb\/[\w./-]+\.js)["']/g;
const QUOTED_TAG = /["']([a-z][a-z0-9]*(?:-[a-z0-9]+)+)["']/g;
// an icon without a set name is one of the "icons" set
const PLAIN_ICON = /\bicon=\\?["']([a-z0-9][\w-]*)\\?["']/g;
const ICON = /([a-z][a-z0-9-]*):([a-zA-Z0-9][\w-]*)/g;

/** The front-end build the CLI's own haxcms-nodejs ships, or "". */
export function installedFrontEnd() {
  try {
    const load = createRequire(path.join(__dirname, "local-assets.js"));
    const main = load.resolve("@haxtheweb/haxcms-nodejs/package.json");
    const root = path.join(path.dirname(main), "dist", "public");
    return fs.existsSync(path.join(root, MODULES, ALWAYS[0])) ? root : "";
  } catch {
    return "";
  }
}

function readText(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

function walkFiles(dir, visit, skip = () => false) {
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (skip(full, entry.name)) {
      continue;
    }
    if (entry.isDirectory()) {
      walkFiles(full, visit, skip);
    } else if (entry.isFile()) {
      visit(full);
    }
  }
}

/** What one script names: imports, text, and patterns such as `./a/${b}.svg` */
export function namesInScript(code) {
  const imports = [];
  const strings = [];
  const patterns = [];
  const lazy = [];
  const icons = [];
  const options = { ecmaVersion: "latest", allowHashBang: true };
  let tree;
  try {
    tree = parse(code, { ...options, sourceType: "module" });
  } catch {
    try {
      tree = parse(code, { ...options, sourceType: "script" });
    } catch {
      return { imports, lazy, strings, patterns, icons };
    }
  }
  // icon: "a", icon: open ? "a" : "b"
  const iconValue = (node) => {
    if (node.type === "Literal" && typeof node.value === "string") {
      icons.push(node.value);
    } else if (node.type === "ConditionalExpression") {
      iconValue(node.consequent);
      iconValue(node.alternate);
    } else if (node.type === "LogicalExpression") {
      iconValue(node.left);
      iconValue(node.right);
    }
  };
  const from = (node) => {
    if (node.source && typeof node.source.value === "string") {
      imports.push(node.source.value);
    }
  };
  simple(tree, {
    ImportDeclaration: from,
    ExportNamedDeclaration: from,
    ExportAllDeclaration: from,
    ImportExpression(node) {
      if (typeof node.source.value === "string") {
        lazy.push(node.source.value);
      }
    },
    Property(node) {
      if (node.key.name === "icon" || node.key.value === "icon") {
        iconValue(node.value);
      }
    },
    AssignmentExpression(node) {
      if (
        node.left.type === "MemberExpression" &&
        /icon$/i.test(node.left.property.name || "")
      ) {
        iconValue(node.right);
      }
    },
    Literal(node) {
      if (typeof node.value === "string") {
        strings.push(node.value);
      }
    },
    TemplateLiteral(node) {
      const parts = node.quasis.map((q) => q.value.cooked || "");
      strings.push(...parts);
      if (parts.length > 1 && /^\.\.?\//.test(parts[0])) {
        patterns.push([parts[0], parts[parts.length - 1]]);
      }
    },
  });
  return { imports, lazy, strings, patterns, icons };
}

class Tracer {
  constructor(source, languages) {
    this.source = source;
    this.root = path.join(source, MODULES);
    this.registry = JSON.parse(
      readText(path.join(source, "wc-registry.json")) || "{}",
    );
    this.languages = languages;
    this.files = new Set();
    this.queue = [];
    this.strings = new Set();
    this.iconFolders = this.findIconFolders();
    this.fontText = "";
    this.folders = new Set();
    this.folderFiles = new Set();
  }

  isFile(relative) {
    try {
      return fs.statSync(path.join(this.root, relative)).isFile();
    } catch {
      return false;
    }
  }

  isFolder(relative) {
    try {
      return fs.statSync(path.join(this.root, relative)).isDirectory();
    } catch {
      return false;
    }
  }

  // a folder of data a script names ("./lib/soundfont") and reads from by
  // names it works out: no code, icons or translations, which are traced
  addDataFolder(folder) {
    if (
      /(?:^|\/)(?:icons|svgs|locales)(?:\/|$)/.test(folder) ||
      folder.split("/").length < 3 ||
      !this.isFolder(folder)
    ) {
      return;
    }
    let data = true;
    walkFiles(path.join(this.root, folder), (file) => {
      data = data && !/\.(?:m?js|html)$/i.test(file) && !NOT_LOADED.test(file);
    });
    if (data) {
      this.addFolder(folder);
    }
  }

  // the site names its design system ("carbon"); a list says where it is
  addDesignSystem(name) {
    const list = JSON.parse(
      readText(path.join(this.root, DESIGN_SYSTEMS)) || "{}",
    );
    const entry = Object.hasOwn(list, name) ? list[name] : null;
    const file = entry && typeof entry === "object" ? entry.path : entry;
    if (typeof file === "string") {
      this.add(file);
    }
  }

  /** Take a file of the build along, and look inside it later. */
  add(name) {
    const file = posix.normalize(name);
    if (
      file.startsWith("../") ||
      posix.isAbsolute(file) ||
      EDITOR_ONLY.has(file) ||
      NOT_LOADED.test(file) ||
      this.files.has(file) ||
      !this.isFile(file)
    ) {
      return this.files.has(file);
    }
    this.files.add(file);
    this.queue.push(file);
    return true;
  }

  addTag(tag) {
    if (Object.hasOwn(this.registry, tag)) {
      this.add(String(this.registry[tag]));
    }
  }

  addFolder(folder) {
    if (this.folders.has(folder)) {
      return;
    }
    this.folders.add(folder);
    walkFiles(path.join(this.root, folder), (file) => {
      // apart from this.files: a file in here that a script imports is still
      // looked into when that import is met
      this.folderFiles.add(
        path.relative(this.root, file).split(path.sep).join("/"),
      );
    });
  }

  // icon set name -> the folders that hold its SVGs (lib/svgs/<set>/)
  findIconFolders() {
    const sets = new Map();
    const scope = path.join(this.root, "@haxtheweb");
    for (const name of fs.readdirSync(scope)) {
      const svgs = path.join(scope, name, "lib", "svgs");
      if (!fs.existsSync(svgs)) {
        continue;
      }
      for (const set of fs.readdirSync(svgs, { withFileTypes: true })) {
        if (set.isDirectory()) {
          const at = `@haxtheweb/${name}/lib/svgs/${set.name}`;
          sets.set(set.name, [...(sets.get(set.name) || []), at]);
        }
      }
    }
    return sets;
  }

  addIcons(text, ownFolders = []) {
    for (const [, set, icon] of text.matchAll(ICON)) {
      for (const folder of [
        ...(this.iconFolders.get(set) || []),
        ...ownFolders,
      ]) {
        this.add(`${folder}/${icon}.svg`);
      }
    }
    for (const [, icon] of text.matchAll(PLAIN_ICON)) {
      this.addPlainIcon(icon);
    }
  }

  addPlainIcon(name) {
    if (/^[\w-]+$/.test(name)) {
      this.addIcons(`icons:${name}`);
    }
  }

  /** Content of the site: pages, regions, site.json, its own scripts. */
  addContent(text, isData = false) {
    for (const [, tag] of text.matchAll(TAG)) {
      this.addTag(tag);
    }
    if (isData) {
      for (const [, name] of text.matchAll(
        /"designSystem"\s*:\s*"([a-z0-9-]+)"/g,
      )) {
        this.addDesignSystem(name);
      }
      for (const [, file] of text.matchAll(QUOTED_PATH)) {
        this.add(file);
      }
      for (const [, tag] of text.matchAll(QUOTED_TAG)) {
        this.addTag(tag);
      }
    }
    this.addIcons(text);
    this.fontText += text;
  }

  // a script of the site's own (custom theme, plugin): package imports
  addSiteScript(code) {
    this.addContent(code);
    const found = namesInScript(code);
    for (const name of [...found.imports, ...found.lazy]) {
      if (/^@?[a-z]/i.test(name) && !name.includes(":")) {
        this.add(name);
      }
    }
  }

  // a file named in text, relative to the script or to its package
  addNamedFile(file, text) {
    // `${new URL("./me.js", import.meta.url).href}/../x` is ./x
    const name = text.replace(/^\/\.\.\//, "./").replace(/[?#].*$/, "");
    if (name.length > 200 || /[\s:<>]/.test(name) || name.startsWith("/")) {
      return;
    }
    const here = posix.dirname(file);
    if (ASSET.test(name)) {
      if (!this.add(posix.join(here, name))) {
        const own = file
          .split("/")
          .slice(0, file[0] === "@" ? 2 : 1)
          .join("/");
        this.add(posix.join(own, name));
      }
    }
    // another package named as text rather than imported is a program that
    // picks its own files while it runs (MathJax, Monaco, H5P): the folder
    const other = name.match(
      /^(?:\.\.\/)*(?:node_modules\/)?((?!@haxtheweb\/)(?:@[a-z][\w.-]*\/)?[a-z][\w.-]*\/[\w./@-]*)$/,
    );
    if (other && !other[1].includes("..")) {
      const target = posix.normalize(other[1]).replace(/\/$/, "");
      if (this.isFolder(target) && target.includes("/")) {
        this.addFolder(target);
      } else if (this.isFile(target)) {
        this.addFolder(posix.dirname(target));
      }
    }
  }

  lookInto(file) {
    if (file.endsWith(".css")) {
      const css = readText(path.join(this.root, file));
      for (const [, name] of css.matchAll(
        /url\(\s*["']?([^"')]+)["']?\s*\)/g,
      )) {
        if (!/^(?:[a-z]+:|\/|#)/i.test(name)) {
          this.add(
            posix.join(posix.dirname(file), name.replace(/[?#].*$/, "")),
          );
        }
      }
      return;
    }
    if (!/\.m?js$/.test(file)) {
      return;
    }
    const code = readText(path.join(this.root, file));
    const here = posix.dirname(file);
    const found = namesInScript(code);
    const imports = IMPORTS_WHILE_EDITING.has(file)
      ? found.imports
      : [...found.imports, ...found.lazy];
    found.icons.forEach((name) => this.addPlainIcon(name));
    for (const name of imports) {
      this.add(/^\.\.?\//.test(name) ? posix.join(here, name) : name);
    }
    if (FONT_FILES.has(file)) {
      return;
    }
    // icon folders a design system brings itself (new URL("../icons/", …))
    const own = found.strings
      .filter((text) => /^\.\.?\/[\w./-]*\/$/.test(text))
      .map((text) => posix.join(here, text))
      .filter((folder) => !folder.startsWith("../") && this.isFolder(folder));
    for (const text of found.strings) {
      this.strings.add(text);
      if (!found.lazy.includes(text)) {
        this.addNamedFile(file, text);
        if (/^\.\.?\/[\w./-]+$/.test(text) && !ASSET.test(text)) {
          this.addDataFolder(posix.join(here, text).replace(/\/$/, ""));
        }
      }
      this.addIcons(text, own);
      this.fontText += ` ${text}`;
    }
    for (const [, tag] of code.matchAll(
      /createElement\(["'`]([a-z][\w-]*-[\w-]*)["'`]\)/g,
    )) {
      this.addTag(tag);
    }
    for (const [start, end] of found.patterns) {
      this.addPattern(here, start, end);
    }
  }

  // `./lib/pet/${name}.svg`: any of them can be asked for
  addPattern(here, start, end) {
    const at = posix.join(
      here,
      start.endsWith("/") ? start : posix.dirname(start),
    );
    const prefix = start.endsWith("/") ? "" : posix.basename(start);
    if (at.startsWith("../") || !ASSET.test(end) || end.includes("/")) {
      return;
    }
    let names = [];
    try {
      names = fs.readdirSync(path.join(this.root, at));
    } catch {
      return;
    }
    for (const name of names) {
      if (name.startsWith(prefix) && name.endsWith(end)) {
        this.add(`${at}/${name}`);
      }
    }
  }

  addFonts() {
    if (!this.files.has(FONT_REGISTRY)) {
      return;
    }
    const code = readText(path.join(this.root, FONT_REGISTRY));
    for (const [, quoted, bare, css] of code.matchAll(
      /(?:["']([^"']+)["']|([A-Za-z][\w$]*))\s*:\s*\{\s*css\s*:\s*["']([^"']+)["']/g,
    )) {
      if (this.fontText.includes(quoted || bare)) {
        this.add(posix.join(posix.dirname(FONT_REGISTRY), css));
      }
    }
  }

  // <package>/locales/<name>.<language>.json for names the code uses
  addTranslations() {
    const packages = new Set();
    for (const file of this.files) {
      if (file.startsWith("@haxtheweb/")) {
        packages.add(file.split("/").slice(0, 2).join("/"));
      }
    }
    for (const name of packages) {
      for (const folder of [`${name}/locales`, `${name}/lib/locales`]) {
        if (!this.isFolder(folder)) {
          continue;
        }
        for (const file of fs.readdirSync(path.join(this.root, folder))) {
          const match = file.match(/^(.+)\.([A-Za-z-]+)\.json$/);
          if (
            match &&
            this.languages.has(match[2].toLowerCase()) &&
            this.strings.has(match[1])
          ) {
            this.add(`${folder}/${file}`);
          }
        }
      }
    }
  }

  run() {
    let before = -1;
    while (before !== this.files.size) {
      before = this.files.size;
      while (this.queue.length) {
        this.lookInto(this.queue.pop());
      }
      this.addFonts();
      this.addTranslations();
    }
  }

  shippedRegistry() {
    return Object.fromEntries(
      Object.entries(this.registry).filter(([, file]) => this.files.has(file)),
    );
  }
}

// "pt-BR" is looked up as pt-BR, then pt
function languagesOf(texts) {
  const languages = new Set();
  const take = (value) => {
    const lang = String(value || "")
      .trim()
      .toLowerCase();
    if (lang) {
      languages.add(lang);
      languages.add(lang.split("-")[0]);
    }
  };
  for (const text of texts) {
    for (const [, lang] of text.matchAll(/\blang=\\?["']([A-Za-z-]+)/g)) {
      take(lang);
    }
    for (const [, lang] of text.matchAll(/"lang"\s*:\s*"([A-Za-z-]+)"/g)) {
      take(lang);
    }
  }
  return languages;
}

/**
 * Copy the front-end files a built site uses into its build/ folder. Run
 * again after pages were drawn, it adds what they brought in.
 * @param {string} out the static build
 * @param {string} source a folder with build/ and wc-registry.json
 * @returns {{files: number, bytes: number}} what build/ then holds
 */
export function shipLocalAssets(out, source = installedFrontEnd()) {
  if (!source) {
    throw new Error("The HAX front-end build isn't installed with the CLI");
  }
  const target = path.join(out, "build");
  if (fs.lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new Error(`${target} is a link; not writing through it`);
  }
  const content = [];
  walkFiles(
    out,
    (file) => {
      if (/\.(?:html|json|m?js)$/i.test(file)) {
        content.push({ file, text: readText(file) });
      }
    },
    (full, name) =>
      name === "node_modules" ||
      full === target ||
      full === path.join(out, "files") ||
      full === path.join(out, "assets") ||
      full === path.join(out, "wc-registry.json"),
  );
  // the scripts of the plugins the copy carries: their icons and imports come
  // from the front-end build too
  walkFiles(path.join(out, "files", "haxcms-managed", "plugins"), (file) => {
    if (/\.m?js$/i.test(file)) {
      content.push({ file, text: readText(file) });
    }
  });
  const tracer = new Tracer(
    source,
    languagesOf(
      content.filter((c) => !/\.m?js$/i.test(c.file)).map((c) => c.text),
    ),
  );
  for (const file of ALWAYS) {
    tracer.add(file);
  }
  for (const { file, text } of content) {
    if (/\.m?js$/i.test(file)) {
      tracer.addSiteScript(text);
    } else {
      tracer.addContent(text, /\.json$/i.test(file));
    }
  }
  tracer.run();
  let bytes = 0;
  const copy = (from, to) => {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
    bytes += fs.statSync(to).size;
  };
  const shipped = new Set([...tracer.files, ...tracer.folderFiles]);
  for (const file of shipped) {
    copy(path.join(tracer.root, file), path.join(out, MODULES, file));
  }
  let files = shipped.size;
  // the licenses of what is redistributed travel with it
  const licenses = path.join(source, "build", "THIRD_PARTY_LICENSES.md");
  if (fs.existsSync(licenses)) {
    copy(licenses, path.join(target, "THIRD_PARTY_LICENSES.md"));
    files++;
  }
  fs.writeFileSync(
    path.join(out, "wc-registry.json"),
    JSON.stringify(tracer.shippedRegistry()),
  );
  return { files, bytes };
}
