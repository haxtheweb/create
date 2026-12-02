/**
 * The theme's code for server-drawn pages when the build has none
 * (haxtheweb/issues#3431). `npx @haxtheweb/create site:build-static` brings
 * no HAX elements with it, so on a host that installs nothing (Vercel with
 * no install step, a GitHub Pages workflow) every page used to build plain.
 * When the shell worker can't find the theme, the build installs what it
 * needs here and tries again:
 *
 * - @haxtheweb/haxcms-elements (the store the themes read), and
 * - the theme's own package, or for a theme in the site's custom/ folder,
 *   every @haxtheweb package its built file imports, and
 * - the package of the design system the site picked, when it has one.
 *
 * Security (confirmed-pinned-installs): only @haxtheweb package names are
 * installed, each pinned to this CLI's own version (HAX releases version the
 * CLI and the elements together), with install scripts off; the build asks
 * first unless --y or no TTY. Security (no-shell-strings): npm gets an
 * argument array through runCommand. The packages go in
 * ~/.haxtheweb/theme-shells/<version>/ (a private folder, reused by later
 * builds), or HAX_THEME_SHELL_CACHE when the user sets it.
 * HAX_THEME_SHELL_INSTALL=0 turns installing off.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { ensurePrivateConfigDir, runCommand } from "../utils.js";

const PACKAGE = /^@haxtheweb\/[a-z0-9][a-z0-9._-]*$/;
// an import of a @haxtheweb package in a built file: "@haxtheweb/name/..."
const IMPORTED = /["'`](@haxtheweb\/[a-z0-9][a-z0-9._-]*)\//g;
const SITE_THEME = /^\.\/[\w-]+(?:\/[\w.-]+)*\.js$/;
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const STORE_PACKAGE = "@haxtheweb/haxcms-elements";
// a built custom theme bigger than this isn't read for its imports
const MAX_THEME_FILE = 20 * 1024 * 1024;
export const INSTALL_TIMEOUT = 300000;

/**
 * The package a specifier like @haxtheweb/clean-two/clean-two.js is in
 * @param {string} specifier
 * @returns {string|null}
 */
export function packageOf(specifier) {
  const parts = String(specifier || "").split("/");
  const name = parts.length >= 2 ? `${parts[0]}/${parts[1]}` : "";
  return PACKAGE.test(name) ? name : null;
}

/**
 * The packages a site's theme needs on the server, sorted, the store first
 * @param {{path: string}} theme from drawableTheme
 * @param {string} siteDirectory
 * @returns {string[]}
 */
export function themePackages(theme, siteDirectory) {
  const found = new Set();
  const specifier = theme && typeof theme.path === "string" ? theme.path : "";
  const own = packageOf(specifier);
  if (own) {
    found.add(own);
  } else if (SITE_THEME.test(specifier) && !specifier.includes("..")) {
    // the site's own built theme: whatever @haxtheweb packages it imports
    try {
      const site = fs.realpathSync(siteDirectory);
      const file = fs.realpathSync(path.join(site, specifier));
      if (
        file.startsWith(site + path.sep) &&
        fs.statSync(file).size <= MAX_THEME_FILE
      ) {
        const text = fs.readFileSync(file, "utf8");
        for (const match of text.matchAll(IMPORTED)) {
          found.add(match[1]);
        }
      }
    } catch {
      // no file: the store alone, and the worker says what is missing
    }
  }
  found.delete(STORE_PACKAGE);
  return [STORE_PACKAGE, ...Array.from(found).sort()];
}

/**
 * The package a registered design system loads from, once the store's
 * package is installed in root, or null
 * @param {string} root a folder with node_modules
 * @param {string} name the site's design system ("" for DDD)
 * @returns {string|null}
 */
export function designSystemPackage(root, name) {
  if (!name) {
    return null;
  }
  try {
    const registry = JSON.parse(
      fs.readFileSync(
        path.join(
          root,
          "node_modules",
          STORE_PACKAGE,
          "lib",
          "designSystems.json",
        ),
        "utf8",
      ),
    );
    const entry = registry[name];
    return entry && typeof entry.path === "string"
      ? packageOf(entry.path)
      : null;
  } catch {
    return null;
  }
}

/**
 * This CLI's version (what the packages are pinned to)
 * @returns {string|null}
 */
export function cliVersion() {
  try {
    const version = JSON.parse(
      fs.readFileSync(path.join(__dirname, "../../../package.json"), "utf8"),
    ).version;
    return VERSION.test(version) ? version : null;
  } catch {
    return null;
  }
}

/**
 * Where the packages go for one CLI version
 * @param {string} version
 * @param {object} env
 * @returns {string}
 */
export function themeShellCacheDir(version, env = process.env) {
  if (env.HAX_THEME_SHELL_CACHE) {
    return path.resolve(env.HAX_THEME_SHELL_CACHE, version);
  }
  return path.join(
    ensurePrivateConfigDir(os.homedir()),
    "theme-shells",
    version,
  );
}

/**
 * The packages not installed in a cache folder yet
 * @param {string} cacheDir
 * @param {string[]} packages
 * @returns {string[]}
 */
export function missingPackages(cacheDir, packages) {
  return packages.filter(
    (name) =>
      !fs.existsSync(path.join(cacheDir, "node_modules", name, "package.json")),
  );
}

/**
 * Install packages into the cache folder, pinned to version. Earlier ones
 * stay: the folder's package.json lists everything installed there.
 * @param {string[]} packages
 * @param {{version: string, cacheDir: string, run?: Function, timeout?: number}} options
 * @returns {Promise<{ok: boolean, installed: string[], message?: string}>}
 */
export async function installThemePackages(packages, options) {
  const { version, cacheDir } = options;
  const run = options.run || runCommand;
  if (!VERSION.test(String(version))) {
    return { ok: false, installed: [], message: "no CLI version to pin to" };
  }
  const names = packages.filter((name) => PACKAGE.test(name));
  if (names.length !== packages.length) {
    return { ok: false, installed: [], message: "not a @haxtheweb package" };
  }
  const missing = missingPackages(cacheDir, names);
  if (!missing.length) {
    return { ok: true, installed: [] };
  }
  fs.mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
  const manifest = path.join(cacheDir, "package.json");
  if (!fs.existsSync(manifest)) {
    fs.writeFileSync(
      manifest,
      JSON.stringify({ name: "hax-theme-shells", private: true }, null, 2),
    );
  }
  try {
    await run(
      "npm",
      [
        "install",
        "--save-exact",
        "--no-package-lock",
        "--no-audit",
        "--no-fund",
        "--ignore-scripts",
        "--loglevel=error",
        ...missing.map((name) => `${name}@${version}`),
      ],
      { cwd: cacheDir, timeout: options.timeout || INSTALL_TIMEOUT },
    );
  } catch (e) {
    return {
      ok: false,
      installed: [],
      message: String((e && (e.stderr || e.message)) || e)
        .trim()
        .split("\n")
        .slice(-3)
        .join(" "),
    };
  }
  const still = missingPackages(cacheDir, names);
  return still.length
    ? {
        ok: false,
        installed: [],
        message: `not installed: ${still.join(", ")}`,
      }
    : { ok: true, installed: missing };
}

/**
 * Get a site's theme code into the cache folder: asks first when install
 * is a function (it gets the package list, and resolves true to go on)
 * @param {string} siteDirectory
 * @param {{path: string, designSystem: string}} theme
 * @param {boolean|Function} install
 * @param {object} deps { env, run, version, cacheDir }
 * @returns {Promise<{root?: string, installed?: string[], message?: string}>}
 */
export async function prepareThemeCode(
  siteDirectory,
  theme,
  install,
  deps = {},
) {
  const env = deps.env || process.env;
  if (!install || env.HAX_THEME_SHELL_INSTALL === "0") {
    return { message: "installing the theme's code is off" };
  }
  const version = deps.version || cliVersion();
  if (!version) {
    return { message: "no CLI version to pin to" };
  }
  let cacheDir;
  try {
    cacheDir = deps.cacheDir || themeShellCacheDir(version, env);
  } catch (e) {
    return { message: String(e && e.message ? e.message : e) };
  }
  const packages = themePackages(theme, siteDirectory);
  const ask = async (list) =>
    typeof install === "function" ? !!(await install(list)) : true;
  const installed = [];
  const step = async (list) => {
    const missing = missingPackages(cacheDir, list);
    if (!missing.length) {
      return { ok: true };
    }
    if (!(await ask(missing.map((name) => `${name}@${version}`)))) {
      return { ok: false, message: "declined" };
    }
    const done = await installThemePackages(list, {
      version,
      cacheDir,
      run: deps.run,
    });
    installed.push(...done.installed);
    return done;
  };
  let done = await step(packages);
  if (!done.ok) {
    return { message: done.message };
  }
  // the design system the site picked, once the store says where it is
  const system = designSystemPackage(cacheDir, theme.designSystem);
  if (system) {
    done = await step([system]);
    if (!done.ok) {
      return { message: done.message };
    }
  }
  return { root: cacheDir, installed };
}
