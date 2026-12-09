/**
 * Shared by the SSR workers (audit-ssr-worker.mjs, theme-shell-worker.mjs):
 * finding installed packages and element files without going through
 * exports maps, the resolver fallback for extensionless imports, and the
 * SSR render kit kept in @haxtheweb/haxcms-nodejs.
 *
 * Plain ESM, excluded from babel like the workers (babel.config.js).
 */
/* eslint-disable n/no-unsupported-features/node-builtins --
   module.register is the only way to add a resolver fallback */
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { register } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { MessageChannel } from "node:worker_threads";

/**
 * Find an installed package directory without going through its exports map.
 * Looks in the audited project first (so the elements and the renderer share
 * one copy of lit), then next to this CLI.
 */
export function findPackageDir(name, roots) {
  for (const start of roots) {
    let dir = start;
    for (;;) {
      const candidate = path.join(dir, "node_modules", ...name.split("/"));
      if (existsSync(path.join(candidate, "package.json"))) {
        return realpathSync(candidate);
      }
      const parent = path.dirname(dir);
      if (parent === dir) {
        break;
      }
      dir = parent;
    }
  }
  return null;
}

// "@scope/name/sub/path.js" -> { name: "@scope/name", sub: "sub/path.js" }
export function splitSpecifier(specifier) {
  const parts = specifier.split("/");
  const nameLength = specifier.startsWith("@") ? 2 : 1;
  return {
    name: parts.slice(0, nameLength).join("/"),
    sub: parts.slice(nameLength).join("/"),
  };
}

// monorepo checkout: elements/<name>/package.json declares the package
export function monorepoPackageDir(root, name) {
  const short = name.split("/").pop();
  const dir = path.join(root, "elements", short);
  try {
    const pkg = JSON.parse(
      readFileSync(path.join(dir, "package.json"), "utf8"),
    );
    return pkg.name === name ? dir : null;
  } catch {
    return null;
  }
}

export function resolveElementFile(root, specifier) {
  // Security (site-code-untrusted): a specifier names a file inside one
  // package. A "." or ".." segment (or an empty one) could climb out of the
  // package folder to any file on disk, such as one a site ships in files/,
  // so it resolves to nothing, and the result must stay inside the package.
  if (
    typeof specifier !== "string" ||
    specifier.split("/").some((part) => part === "." || part === "..") ||
    specifier.includes("\\")
  ) {
    return null;
  }
  const { name, sub } = splitSpecifier(specifier);
  const dir = monorepoPackageDir(root, name) || findPackageDir(name, [root]);
  if (!dir) {
    return null;
  }
  if (!sub) {
    return dir;
  }
  const file = path.resolve(dir, sub);
  return file.startsWith(path.resolve(dir) + path.sep) ? file : null;
}

/**
 * A theme path in site.json that names a file in a @haxtheweb package
 * ("@haxtheweb/clean-one/clean-one.js"). Security (site-code-untrusted):
 * no "." or ".." segment, so it can't climb out of the package to a file
 * the site itself ships; only then is it treated as package code rather
 * than the site's own.
 * @param {string} specifier
 * @returns {boolean}
 */
export function isPackageThemeSpecifier(specifier) {
  return (
    typeof specifier === "string" &&
    /^@haxtheweb\/[a-z0-9][a-z0-9._-]*\/[\w./-]+\.js$/.test(specifier) &&
    !specifier
      .split("/")
      .some((part) => part === "" || part === "." || part === "..")
  );
}

/**
 * Elements are written for bundler-style resolution (the dev server adds
 * ".js" and "/index.js"); node's ESM resolver does not. Without this fallback
 * every element that has an extensionless import would fail for a reason that
 * has nothing to do with SSR. Each use is reported so the count stays visible.
 */
const RESOLVER_HOOKS = `
let port;
export async function initialize(data) {
  port = data.port;
}
export async function resolve(specifier, context, nextResolve) {
  try {
    return await nextResolve(specifier, context);
  } catch (error) {
    const missing =
      error &&
      (error.code === "ERR_MODULE_NOT_FOUND" ||
        error.code === "ERR_UNSUPPORTED_DIR_IMPORT");
    if (missing) {
      for (const suffix of [".js", ".mjs", "/index.js"]) {
        try {
          const result = await nextResolve(specifier + suffix, context);
          if (port) {
            port.postMessage({ specifier, parent: context.parentURL });
          }
          return result;
        } catch (e) {
          // try the next suffix
        }
      }
    }
    throw error;
  }
}
`;

export function installResolverFallback(report) {
  const { port1, port2 } = new MessageChannel();
  port1.on("message", (fallback) => report(fallback));
  // must not keep the process alive after the work is done
  port1.unref();
  register("data:text/javascript," + encodeURIComponent(RESOLVER_HOOKS), {
    parentURL: import.meta.url,
    data: { port: port2 },
    transferList: [port2],
  });
}

// a site's own theme module (custom/build/custom.es6.js) imports the
// elements by package name (@haxtheweb/...), which the site folder doesn't
// install; those resolve as if imported from the elements root
const SITE_HOOKS = `
let site;
let anchor;
export async function initialize(data) {
  site = data.site;
  anchor = data.anchor;
}
export async function resolve(specifier, context, nextResolve) {
  if (
    context.parentURL &&
    context.parentURL.startsWith(site) &&
    /^@haxtheweb\\/[\\w./-]+$/.test(specifier) &&
    specifier.indexOf("..") === -1
  ) {
    return nextResolve(specifier, { ...context, parentURL: anchor });
  }
  return nextResolve(specifier, context);
}
`;

/**
 * Let modules in a site's folder import @haxtheweb packages from the
 * elements root (haxtheweb/issues#3431: a site's own theme). Only
 * @haxtheweb/ names are redirected, and only for importers inside the site
 * folder; anything else resolves as Node would.
 * @param {string} siteDirectory
 * @param {string} root the elements root (has node_modules/@haxtheweb)
 */
export function installSiteResolver(siteDirectory, root) {
  const site = pathToFileURL(realpathSync(siteDirectory) + path.sep).href;
  // any file in the root resolves its packages from root/node_modules
  const anchor = pathToFileURL(path.join(root, "package.json")).href;
  register("data:text/javascript," + encodeURIComponent(SITE_HOOKS), {
    parentURL: import.meta.url,
    data: { site, anchor },
  });
}

/**
 * The SSR render kit (inert DOM, skip list, template builder, page styles) is
 * one copy, kept in @haxtheweb/haxcms-nodejs. Looked for, in order:
 *   1. HAX_SSR_KIT: a haxcms-nodejs checkout or the kit folder itself, for a
 *      CLI paired with a haxcms-nodejs release from before the kit
 *   2. the haxcms-nodejs installed next to this CLI, then the audited
 *      project's; dist/lib/ssr first, then src/lib/ssr for a linked checkout
 *      that has not been built
 * @returns {string|null} path of the kit's index.mjs
 */
export function findSsrKit(cliDir, root) {
  const first = (files) => files.find((file) => existsSync(file)) || null;
  const inPackage = (dir) => [
    path.join(dir, "dist", "lib", "ssr", "index.mjs"),
    path.join(dir, "src", "lib", "ssr", "index.mjs"),
  ];
  if (process.env.HAX_SSR_KIT) {
    const dir = path.resolve(process.env.HAX_SSR_KIT);
    return first([path.join(dir, "index.mjs"), ...inPackage(dir)]);
  }
  for (const start of [cliDir, root]) {
    const dir = findPackageDir("@haxtheweb/haxcms-nodejs", [start]);
    const file = dir && first(inPackage(dir));
    if (file) {
      return file;
    }
  }
  return null;
}
