// haxtheweb/issues#3495: which haxcms-nodejs a local launch runs.
//
// `hax start` / `hax serve` / site:start / site:serve / launch-on-create spawn
// a haxcms-nodejs server. By default that is the copy bundled with this CLI
// (create's own node_modules). A backend developer can point the CLI at a
// checkout instead, deliberately, never by folder layout:
//
//   --backend <path>                one run
//   HAXCMS_NODEJS_PATH=<path>       one shell
//   hax backend set <path>          saved in ~/.haxtheweb/haxcms-nodejs-path
//
// First match wins in that order. `bundled` as the value (flag or env) forces
// the bundled copy even when a path is saved. A chosen checkout must be
// @haxtheweb/haxcms-nodejs with a built dist/local.js; a dist/ older than
// src/ is run with a warning. Every launch says which backend it runs.
//
// Only the spawned server changes. The CLI's own site operations
// (hax site page:add, site:rebuild, ...) keep using the bundled libraries.

import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { t } from "./i18n.js";

export const HAXCMS_NODEJS_PACKAGE = "@haxtheweb/haxcms-nodejs";
export const BACKEND_ENV = "HAXCMS_NODEJS_PATH";
export const BACKEND_CONFIG_FILE = "haxcms-nodejs-path";
export const BACKEND_BUNDLED = "bundled";

// where a choice came from, in precedence order
export const BACKEND_VIA = {
  flag: "--backend",
  env: BACKEND_ENV,
  config: "hax backend set",
  bundled: "bundled",
};

// Error raised when a chosen checkout can't be run. Launches report it and
// stop; they never fall back to the bundled copy behind the developer's back.
export class BackendError extends Error {
  constructor(message) {
    super(message);
    this.name = "BackendError";
    this.code = "HAX_BACKEND_INVALID";
  }
}

function clean(value) {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : null;
}

export function expandHome(value, homeDir = os.homedir()) {
  if (value === "~") {
    return homeDir;
  }
  if (value.startsWith("~/") || value.startsWith("~\\")) {
    return path.join(homeDir, value.substring(2));
  }
  return value;
}

/**
 * Which backend to run. Pure: the caller passes the flag value, the
 * environment and the saved config text.
 * @returns {{ via: string, path: string|null }} path null means bundled
 */
export function pickBackend({ flag, env = {}, config } = {}) {
  const candidates = [
    ["flag", clean(flag)],
    ["env", clean(env[BACKEND_ENV])],
    ["config", clean(config)],
  ];
  for (const [via, value] of candidates) {
    if (!value) {
      continue;
    }
    // `bundled` forces the bundled copy; a saved config can't say it (set
    // refuses it), so this only matters for the flag and the env var
    if (value.toLowerCase() === BACKEND_BUNDLED) {
      return { via: "bundled", path: null };
    }
    return { via, path: path.resolve(expandHome(value)) };
  }
  return { via: "bundled", path: null };
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

// newest mtime of a file under dir (skips node_modules and dot folders);
// capped so a huge tree can't stall a launch
export function newestMtime(dir, limit = 20000) {
  let newest = 0;
  let seen = 0;
  const stack = [dir];
  while (stack.length > 0 && seen < limit) {
    const current = stack.pop();
    let entries = [];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.name === "node_modules" || entry.name.startsWith(".")) {
        continue;
      }
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile()) {
        seen++;
        try {
          const mtime = fs.statSync(full).mtimeMs;
          if (mtime > newest) {
            newest = mtime;
          }
        } catch {
          // vanished mid-walk; ignore
        }
      }
    }
  }
  return newest;
}

/**
 * Branch and short commit of a git checkout, read from .git without running
 * git. Best effort: null when it isn't a checkout or can't be read.
 */
export function readGitHead(dir) {
  try {
    let gitDir = path.join(dir, ".git");
    const stat = fs.statSync(gitDir);
    if (stat.isFile()) {
      // worktree / submodule: "gitdir: <path>"
      const pointer = fs.readFileSync(gitDir, "utf8").trim();
      const match = /^gitdir:\s*(.+)$/.exec(pointer);
      if (!match) {
        return null;
      }
      gitDir = path.resolve(dir, match[1]);
    }
    const head = fs.readFileSync(path.join(gitDir, "HEAD"), "utf8").trim();
    const ref = /^ref:\s*(.+)$/.exec(head);
    if (!ref) {
      return /^[0-9a-f]{7,}$/i.test(head)
        ? { branch: null, commit: head.substring(0, 7) }
        : null;
    }
    const refName = ref[1];
    const branch = refName.replace(/^refs\/heads\//, "");
    // the ref lives in its own file or, after gc, in packed-refs; a linked
    // worktree keeps them in the common dir
    const dirs = [gitDir];
    const commonFile = path.join(gitDir, "commondir");
    if (fs.existsSync(commonFile)) {
      dirs.push(
        path.resolve(gitDir, fs.readFileSync(commonFile, "utf8").trim()),
      );
    }
    for (const base of dirs) {
      const refFile = path.join(base, refName);
      if (fs.existsSync(refFile)) {
        return {
          branch,
          commit: fs.readFileSync(refFile, "utf8").trim().substring(0, 7),
        };
      }
      const packed = path.join(base, "packed-refs");
      if (fs.existsSync(packed)) {
        for (const line of fs.readFileSync(packed, "utf8").split("\n")) {
          const [sha, name] = line.trim().split(" ");
          if (name === refName) {
            return { branch, commit: sha.substring(0, 7) };
          }
        }
      }
    }
    return { branch, commit: null };
  } catch {
    return null;
  }
}

/**
 * Check a haxcms-nodejs checkout. Throws BackendError when it can't run.
 * @returns {{ entry, version, git, stale }}
 */
export function inspectBackendCheckout(dir) {
  let stat = null;
  try {
    stat = fs.statSync(dir);
  } catch {
    stat = null;
  }
  if (!stat || !stat.isDirectory()) {
    throw new BackendError(t("backendPathMissing", { path: dir }));
  }
  const pkg = readJson(path.join(dir, "package.json"));
  if (!pkg || pkg.name !== HAXCMS_NODEJS_PACKAGE) {
    throw new BackendError(
      t("backendNotHaxcmsNodejs", {
        path: dir,
        name: pkg && pkg.name ? pkg.name : "-",
        expected: HAXCMS_NODEJS_PACKAGE,
      }),
    );
  }
  const entry = path.join(dir, "dist", "local.js");
  if (!fs.existsSync(entry)) {
    throw new BackendError(
      t("backendNoDist", {
        path: dir,
        command: `cd ${dir} && npm run build`,
      }),
    );
  }
  const srcDir = path.join(dir, "src");
  const distDir = path.join(dir, "dist");
  const stale =
    fs.existsSync(srcDir) && newestMtime(srcDir) > newestMtime(distDir);
  return {
    entry,
    version: typeof pkg.version === "string" ? pkg.version : "?",
    git: readGitHead(dir),
    stale,
  };
}

/**
 * The bundled copy: create's own node_modules.
 * @param resolve require.resolve-like function (injectable for tests)
 * @returns {{ entry, version, root }|null}
 */
export function bundledBackend(resolve = require.resolve) {
  try {
    const entry = resolve(`${HAXCMS_NODEJS_PACKAGE}/dist/local.js`);
    const root = path.dirname(path.dirname(entry));
    const pkg = readJson(path.join(root, "package.json"));
    return {
      entry,
      root,
      version: pkg && typeof pkg.version === "string" ? pkg.version : "?",
    };
  } catch {
    return null;
  }
}

/**
 * Decide and check which haxcms-nodejs a local launch runs.
 * @returns {{ source: 'checkout'|'bundled'|'npx', via, entry, root, version, git, stale }}
 * @throws BackendError when the chosen checkout can't be run
 */
export function resolveBackend(
  { flag, env = {}, config } = {},
  resolve = require.resolve,
) {
  const choice = pickBackend({ flag, env, config });
  if (choice.path) {
    const info = inspectBackendCheckout(choice.path);
    return {
      source: "checkout",
      via: choice.via,
      root: choice.path,
      entry: info.entry,
      version: info.version,
      git: info.git,
      stale: info.stale,
    };
  }
  const bundled = bundledBackend(resolve);
  if (bundled) {
    return {
      source: "bundled",
      via: choice.via,
      root: bundled.root,
      entry: bundled.entry,
      version: bundled.version,
      git: null,
      stale: false,
    };
  }
  return {
    source: "npx",
    via: choice.via,
    root: null,
    entry: null,
    version: null,
    git: null,
    stale: false,
  };
}

function homeShort(value, homeDir = os.homedir()) {
  if (value && homeDir && value.startsWith(homeDir + path.sep)) {
    return `~${value.substring(homeDir.length)}`;
  }
  return value;
}

/**
 * The startup line: which haxcms-nodejs runs and where it came from.
 * npxSpec is the pinned npx spec used when nothing local could be loaded.
 */
export function describeBackend(backend, npxSpec = HAXCMS_NODEJS_PACKAGE) {
  if (backend.source === "checkout") {
    let git = "";
    if (backend.git && (backend.git.branch || backend.git.commit)) {
      git = `, ${[backend.git.branch, backend.git.commit].filter(Boolean).join("@")}`;
    }
    return t("backendLineCheckout", {
      version: backend.version,
      path: `${homeShort(backend.root)}${git}`,
      via: BACKEND_VIA[backend.via] || backend.via,
    });
  }
  if (backend.source === "bundled") {
    return t("backendLineBundled", {
      version: backend.version,
      path: homeShort(backend.root),
    });
  }
  return t("backendLineNpx", { spec: npxSpec });
}

// machine-readable form for `hax backend --format json`
export function backendReport(backend) {
  return {
    source: backend.source,
    via: BACKEND_VIA[backend.via] || backend.via,
    version: backend.version,
    path: backend.root,
    entry: backend.entry,
    branch: backend.git ? backend.git.branch : null,
    commit: backend.git ? backend.git.commit : null,
    stale: !!backend.stale,
  };
}
