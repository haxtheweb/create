// `hax site site:rename`: change the folder and address of the site the CLI
// is run in (haxtheweb/issues#3548). The rules and the rename itself are
// haxcms-nodejs's lib/siteAddress.js, the same code the server's renameSite
// operation runs, so the checks can't differ from the workbench's.
import fs from "node:fs";
import path from "node:path";
import { t } from "./i18n.js";

// Dynamic so that a CLI paired with an older @haxtheweb/haxcms-nodejs still
// starts, and this one command explains what to upgrade.
export async function loadSiteAddress() {
  try {
    const mod = await import(
      // eslint-disable-next-line n/no-missing-import -- absent until haxcms-nodejs ships it
      "@haxtheweb/haxcms-nodejs/dist/lib/siteAddress.js"
    );
    const lib = mod && mod.default ? mod.default : mod;
    if (lib && typeof lib.renameSite === "function") {
      return lib;
    }
  } catch {
    // fall through to the upgrade message
  }
  const err = new Error(t("siteRenameUnsupported"));
  err.code = "SITE_RENAME_UNSUPPORTED";
  throw err;
}

/**
 * What a rename of this site works with.
 * served: the site is one of the sites of the HAXcms whose _config the CLI
 * found, so that server's siteRename setting applies and it can redirect the
 * old address. A site folder on its own has no server to ask and no old
 * address to keep.
 * basePath: the web path the site is under now, read from its manifest.json
 * (the CLI does not know the server's), so the new address stays beside it.
 */
export function renameContext(haxcms, site) {
  const siteDirectory = path.resolve(site.siteDirectory);
  const root = path.dirname(siteDirectory);
  const name = path.basename(siteDirectory);
  const served =
    !!haxcms.configDirectory &&
    path.dirname(path.resolve(haxcms.configDirectory)) === path.dirname(root);
  let basePath = served ? `/${path.basename(root)}/` : "/";
  try {
    const { scope } = JSON.parse(
      fs.readFileSync(path.join(siteDirectory, "manifest.json"), "utf8"),
    );
    if (typeof scope === "string" && scope.endsWith(`/${name}/`)) {
      basePath = scope.substring(0, scope.length - name.length - 1);
    }
  } catch {
    // no manifest.json yet: the rename writes one
  }
  // the CLI's HAXCMS runs one site; the rename needs the server's view
  const view = Object.create(haxcms, {
    runtimeServerMode: { value: "multisite" },
    sitesDirectory: { value: path.basename(root) },
  });
  return { haxcms: view, served, name, root, basePath };
}

/**
 * Rename the site. The process stands in the site's folder, which some
 * systems won't move, so it steps out first and ends in the site's folder
 * wherever that is then.
 */
export async function renameSiteFolder(lib, context, site, newName, options) {
  const from = path.join(context.root, context.name);
  process.chdir(context.root);
  let folder = from;
  try {
    const result = await lib.renameSite(context.haxcms, site, newName, {
      basePath: context.basePath,
      redirect: context.served && options.redirect !== false,
    });
    folder = path.join(context.root, result.name);
    return {
      name: result.name,
      previousName: result.previousName,
      siteDirectory: folder,
      redirect: result.redirect,
      notices: result.notices,
    };
  } finally {
    process.chdir(folder);
  }
}

/** One line for each thing that still points at the old address. */
export function noticeLines(notices) {
  const keys = {
    domain: "siteRenameNoticeDomain",
    gitRemote: "siteRenameNoticeGitRemote",
    publishTarget: "siteRenameNoticePublishTarget",
  };
  return (notices || [])
    .filter((notice) => keys[notice.type])
    .map((notice) => t(keys[notice.type], { value: notice.value }));
}
