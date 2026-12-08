// `hax backend [show|set <path>|clear]` (haxtheweb/issues#3495): see and
// choose which haxcms-nodejs local launches (hax start, hax serve,
// site:start, site:serve, launch-on-create) run. Resolution and checks live
// in ../backend-source.js.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { t } from "../i18n.js";
import {
  BACKEND_BUNDLED,
  BACKEND_CONFIG_FILE,
  BackendError,
  backendReport,
  describeBackend,
  expandHome,
  inspectBackendCheckout,
  resolveBackend,
} from "../backend-source.js";
import {
  ensurePrivateConfigDir,
  readConfigFile,
  writeConfigFile,
} from "../utils.js";

export const BACKEND_ACTIONS = ["show", "set", "clear"];

function configBaseDir() {
  return process.env.VERCEL_ENV ? "/tmp/" : os.homedir();
}

export function savedBackendFile() {
  return path.join(configBaseDir(), ".haxtheweb", BACKEND_CONFIG_FILE);
}

function staleNote(backend) {
  return backend.stale
    ? t("backendStaleDist", {
        path: backend.root,
        command: `cd ${backend.root} && npm run build`,
      })
    : null;
}

/**
 * Run one `hax backend` action.
 * @returns {{ ok: boolean, data: object, lines: string[] }} data is the
 *   --format json/yaml payload, lines are what people read
 */
export function runBackendCommand(commandRun, env = process.env) {
  const action =
    (commandRun.arguments && commandRun.arguments.action) || "show";
  const options = commandRun.options || {};
  if (action === "set") {
    const raw = commandRun.arguments.path;
    if (typeof raw !== "string" || raw.trim().length === 0) {
      throw new BackendError(t("backendSetNeedsPath"));
    }
    if (raw.trim().toLowerCase() === BACKEND_BUNDLED) {
      throw new BackendError(t("backendSetBundled"));
    }
    const target = path.resolve(expandHome(raw.trim()));
    // throws BackendError for a missing folder, wrong package or no dist/
    const info = inspectBackendCheckout(target);
    ensurePrivateConfigDir(configBaseDir());
    if (!writeConfigFile(BACKEND_CONFIG_FILE, target)) {
      throw new BackendError(
        t("backendSaveFailed", { file: savedBackendFile() }),
      );
    }
    const lines = [
      t("backendSaved", {
        path: target,
        version: info.version,
        command: "hax backend clear",
      }),
    ];
    const backend = { ...info, root: target, stale: info.stale };
    if (staleNote(backend)) {
      lines.push(staleNote(backend));
    }
    return {
      ok: true,
      data: { saved: target, file: savedBackendFile() },
      lines,
    };
  }
  if (action === "clear") {
    const file = savedBackendFile();
    let removed = false;
    try {
      fs.unlinkSync(file);
      removed = true;
    } catch {
      removed = false;
    }
    return {
      ok: true,
      data: { saved: null, removed },
      lines: [removed ? t("backendCleared") : t("backendNothingSaved")],
    };
  }
  if (action !== "show") {
    throw new BackendError(
      t("backendUnknownAction", {
        action,
        actions: BACKEND_ACTIONS.join(", "),
      }),
    );
  }
  const saved = readConfigFile(BACKEND_CONFIG_FILE);
  const savedPath =
    typeof saved === "string" && saved.trim() ? saved.trim() : null;
  try {
    const backend = resolveBackend({
      flag: options.backend,
      env,
      config: savedPath,
    });
    const lines = [describeBackend(backend)];
    if (staleNote(backend)) {
      lines.push(staleNote(backend));
    }
    if (savedPath && backend.via !== "config") {
      lines.push(t("backendSavedOverridden", { path: savedPath }));
    }
    return {
      ok: true,
      data: { ...backendReport(backend), saved: savedPath, error: null },
      lines,
    };
  } catch (e) {
    if (!(e instanceof BackendError)) {
      throw e;
    }
    return {
      ok: false,
      data: {
        source: "checkout",
        saved: savedPath,
        error: e.message,
      },
      lines: [e.message],
    };
  }
}
