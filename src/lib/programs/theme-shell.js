/**
 * Theme shells for static publishing (haxtheweb/issues#3431): draws the
 * site's theme into every static page so the page shows its theme before any
 * JavaScript runs. haxcms-nodejs's renderStaticPages takes the drawing as
 * options.renderShell; the drawing itself happens in theme-shell-worker.mjs,
 * a child process with Lit SSR and the theme's code.
 *
 * Drawing is best-effort: when the theme's code isn't installed (see the
 * worker for where it is looked for), the worker fails or a page takes too
 * long, the pages are written without a drawn theme, as before.
 *
 * The theme's code is looked for in HAX_SSR_ELEMENTS (a webcomponents
 * checkout or a folder with a node_modules that has the theme), then the
 * site's own folder (a build can `npm install --no-save` the theme there),
 * then next to the CLI. When none has it and the caller allows it
 * (options.install), the build installs the theme's code into a cache folder
 * and tries again (theme-shell-install.js). HAX_THEME_SHELL=0 turns it off.
 *
 * Security (site-code-untrusted): the worker runs code in Node with the
 * rights of whoever runs the build, so nothing the site's folder supplies is
 * run there unless they say they trust it (HAX_THEME_SHELL_CUSTOM=1): not
 * the site's own theme (custom/), and no folder holding a site.json is a
 * place to load elements from (a site can carry its own node_modules). Only
 * @haxtheweb packages from HAX_SSR_ELEMENTS, the build's install cache or
 * next to the CLI run otherwise. The worker gets only the environment it
 * needs (workerEnv), never tokens or keys the build has.
 */
import { spawn as nodeSpawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { prepareThemeCode } from "./theme-shell-install.js";

// starting loads Lit SSR, the store and the theme; one page takes ~100ms
const START_TIMEOUT = 60000;
const PAGE_TIMEOUT = 20000;

/**
 * Whether a site's theme can be drawn: a @haxtheweb package theme, with the
 * design system the site picks ("" for DDD; the worker draws it with that
 * system's styles when the theme takes one), or the site's own theme by its
 * path in the site folder (./custom/build/custom.es6.js) unless
 * HAX_THEME_SHELL_CUSTOM=0.
 * @param manifest site.json
 * @param env the environment (process.env when not given)
 * @returns {{element: string, path: string}|null}
 */
export function trustsSiteCode(env = process.env) {
  const value = String((env && env.HAX_THEME_SHELL_CUSTOM) || "")
    .trim()
    .toLowerCase();
  return value === "1" || value === "true";
}

// environment variables the worker is given: what Node, npm's module
// resolution and the HAX_* settings need; nothing else the build holds
const WORKER_ENV =
  /^(?:PATH|Path|HOME|USERPROFILE|TMPDIR|TEMP|TMP|SystemRoot|SYSTEMROOT|windir|LANG|LANGUAGE|LC_[A-Z]+|TZ|NODE_ENV|NODE_PATH|HAX_[A-Z0-9_]+)$/;

/**
 * The environment the theme-shell worker runs with: only the names in
 * WORKER_ENV, so a theme's code can't read the build's tokens or keys.
 * Security (site-code-untrusted).
 * @param env the build's environment
 * @returns {object}
 */
export function workerEnv(env = process.env) {
  const out = {};
  for (const name of Object.keys(env || {})) {
    if (WORKER_ENV.test(name) && typeof env[name] === "string") {
      out[name] = env[name];
    }
  }
  return out;
}

/**
 * Whether a folder is a site (has a site.json): its node_modules is the
 * site's to fill, so it is only searched when the site's code is trusted.
 * @param {string} folder
 */
function isSiteFolder(folder) {
  try {
    return fs.statSync(path.join(folder, "site.json")).isFile();
  } catch {
    return false;
  }
}

/**
 * A theme path that names a file in a @haxtheweb package. Security
 * (site-code-untrusted): a "." or ".." segment could climb out of the
 * package to a file the site ships (files/x.js) and run it as package code,
 * so such a path is not a package theme. Kept in step with
 * isPackageThemeSpecifier in ssr-resolve.mjs, which the worker uses.
 * @param {string} value
 * @returns {boolean}
 */
export function isPackageThemePath(value) {
  return (
    typeof value === "string" &&
    /^@haxtheweb\/[a-z0-9][a-z0-9._-]*\/[\w./-]+\.js$/.test(value) &&
    !value
      .split("/")
      .some((part) => part === "" || part === "." || part === "..")
  );
}

export function drawableTheme(manifest, env = process.env) {
  const theme =
    manifest && manifest.metadata && manifest.metadata.theme
      ? manifest.metadata.theme
      : null;
  if (
    !theme ||
    typeof theme.element !== "string" ||
    typeof theme.path !== "string" ||
    // a @haxtheweb package, or the site's own theme in its folder (the
    // worker checks the file is there and inside the site)
    !(
      isPackageThemePath(theme.path) ||
      (/^\.\/[\w-]+(?:\/[\w.-]+)*\.js$/.test(theme.path) &&
        !theme.path.includes("..") &&
        trustsSiteCode(env))
    )
  ) {
    return null;
  }
  const designSystem =
    typeof theme.designSystem === "string"
      ? theme.designSystem.trim().toLowerCase()
      : "";
  return {
    element: theme.element,
    path: theme.path,
    designSystem: designSystem === "ddd" ? "" : designSystem,
  };
}

/**
 * Start drawing a site's theme.
 * @param siteDirectory the site's folder (with site.json)
 * @param manifest the site's site.json
 * @param options { cdn, roots, install }: cdn is where the published pages
 *   load build/ from ("./" or a CDN URL ending in "/"; "" when the shell
 *   decides in the browser, then "./"); roots are more folders to find the
 *   theme's code in (with a node_modules, such as the site's own folder when
 *   the build installed the theme there); install lets the build install the
 *   theme's code when none of them has it: true, or a function that gets
 *   the packages and resolves true to go on (to ask first)
 * @param deps injectable { spawn, workerPath, env, startTimeout, pageTimeout,
 *   prepareThemeCode } for tests
 * @returns {Promise<{renderShell: Function, shellStyles: string, siteChrome: string, close: Function, stats: object}|{skipped: string}>}
 */
export async function startThemeShells(
  siteDirectory,
  manifest,
  options = {},
  deps = {},
) {
  const cdn = options && typeof options.cdn === "string" ? options.cdn : "";
  const env = deps.env || process.env;
  const trusted = trustsSiteCode(env);
  const roots =
    options && Array.isArray(options.roots)
      ? options.roots
          .filter((root) => typeof root === "string" && root !== "")
          .map((root) => path.resolve(root))
          // Security (site-code-untrusted): a site's own folder is not a
          // place to load code from unless its code is trusted
          .filter((root) => trusted || !isSiteFolder(root))
      : [];
  if (env.HAX_THEME_SHELL === "0") {
    return { skipped: "off" };
  }
  const theme = drawableTheme(manifest, env);
  if (!theme) {
    return { skipped: "theme" };
  }
  const spawn = deps.spawn || nodeSpawn;
  const workerPath =
    deps.workerPath || path.join(__dirname, "theme-shell-worker.mjs");
  const startTimeout = deps.startTimeout || START_TIMEOUT;
  const pageTimeout = deps.pageTimeout || PAGE_TIMEOUT;
  let child;
  try {
    child = spawn(process.execPath, [workerPath], {
      stdio: ["pipe", "pipe", "ignore"],
      env: workerEnv(env),
    });
  } catch {
    return { skipped: "spawn-failed" };
  }
  const waiting = new Map();
  let nextId = 1;
  let ready = null;
  let closed = false;
  let buffer = "";
  const stats = { drawn: 0, failed: 0 };
  const stop = () => {
    if (closed) {
      return;
    }
    closed = true;
    try {
      child.stdin.end();
    } catch {
      // already gone
    }
    child.kill();
    for (const settle of waiting.values()) {
      settle(null);
    }
    waiting.clear();
  };
  const started = new Promise((resolve) => {
    ready = resolve;
  });
  const onLine = (line) => {
    let doc;
    try {
      doc = JSON.parse(line);
    } catch {
      return;
    }
    if (doc.ready) {
      ready({
        ok: true,
        styles: typeof doc.styles === "string" ? doc.styles : "",
        designSystem:
          typeof doc.designSystem === "string" ? doc.designSystem : "",
        chrome: typeof doc.chrome === "string" ? doc.chrome : "",
      });
    } else if (doc.fatal) {
      ready({ ok: false, reason: doc.fatal, message: doc.message });
    } else if (doc.id !== undefined && waiting.has(doc.id)) {
      const settle = waiting.get(doc.id);
      waiting.delete(doc.id);
      settle(
        typeof doc.shadow === "string"
          ? {
              shadow: doc.shadow,
              palette: doc.palette || "",
              responsive: doc.responsive || null,
              content: typeof doc.content === "string" ? doc.content : null,
              reflected:
                doc.reflected &&
                typeof doc.reflected === "object" &&
                !Array.isArray(doc.reflected)
                  ? doc.reflected
                  : {},
            }
          : null,
      );
    }
  };
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    let newline;
    while ((newline = buffer.indexOf("\n")) !== -1) {
      onLine(buffer.slice(0, newline));
      buffer = buffer.slice(newline + 1);
    }
  });
  child.on("error", () => ready({ ok: false, reason: "spawn-failed" }));
  child.on("close", () => {
    ready({ ok: false, reason: "exit" });
    closed = true;
    for (const settle of waiting.values()) {
      settle(null);
    }
    waiting.clear();
  });
  child.stdin.on("error", () => {});
  child.stdin.write(
    JSON.stringify({
      init: {
        siteDirectory: path.resolve(siteDirectory),
        element: theme.element,
        path: theme.path,
        designSystem: theme.designSystem,
        publicBuild:
          (typeof cdn === "string" && cdn !== "" ? cdn : "./") +
          "build/es6/node_modules/",
        roots,
        elementsRoot: env.HAX_SSR_ELEMENTS
          ? path.resolve(env.HAX_SSR_ELEMENTS)
          : null,
      },
    }) + "\n",
  );
  let startTimer;
  const start = await Promise.race([
    started,
    new Promise((resolve) => {
      startTimer = setTimeout(
        () => resolve({ ok: false, reason: "timeout" }),
        startTimeout,
      );
    }),
  ]);
  clearTimeout(startTimer);
  if (!start.ok) {
    stop();
    // no theme code anywhere: install it once, then try again with it
    if (
      (start.reason === "missing-elements" ||
        start.reason === "missing-theme") &&
      options.install &&
      !options.installedRoot
    ) {
      const prepare = deps.prepareThemeCode || prepareThemeCode;
      const prepared = await prepare(siteDirectory, theme, options.install, {
        env,
      });
      if (prepared && prepared.root) {
        const again = await startThemeShells(
          siteDirectory,
          manifest,
          {
            ...options,
            roots: [...roots, prepared.root],
            installedRoot: prepared.root,
          },
          deps,
        );
        if (again.stats) {
          again.stats.installed = prepared.installed || [];
        }
        return again;
      }
      return {
        skipped: start.reason,
        message: (prepared && prepared.message) || start.message,
      };
    }
    return { skipped: start.reason, message: start.message };
  }
  const renderShell = ({ item, attributes, content }) => {
    if (closed) {
      return Promise.resolve(null);
    }
    const id = nextId++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        // a page that hangs takes the worker with it; the rest are plain
        waiting.delete(id);
        stats.failed++;
        stop();
        resolve(null);
      }, pageTimeout);
      waiting.set(id, (drawn) => {
        clearTimeout(timer);
        if (drawn === null) {
          stats.failed++;
        } else {
          stats.drawn++;
        }
        resolve(drawn);
      });
      child.stdin.write(
        JSON.stringify({
          id,
          item: { id: item && item.id ? String(item.id) : "" },
          attributes,
          // the page's content, for a theme that lays itself out from it
          // (the worker leaves anything over its size limit out)
          content: typeof content === "string" ? content : "",
        }) + "\n",
      );
    });
  };
  // each page answers which design system it was drawn on, so the page is
  // only written with a drawn theme that matches the site's
  const designSystem = start.designSystem;
  const answer = (drawn) =>
    drawn === null ? null : { ...drawn, designSystem };
  const draw = renderShell;
  return {
    renderShell: (context) => draw(context).then(answer),
    shellStyles: start.styles,
    // what the site keeps above its theme (the HAX network bar), drawn once
    siteChrome: start.chrome,
    close: stop,
    stats,
  };
}
