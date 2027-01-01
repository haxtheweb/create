// `hax site .`: make the site in this folder instead of in a new one under it
// (haxtheweb/issues#2910). The folder is then a site at the root of wherever
// it is served, and can be a repository just cloned.
//
// The site is made in a hidden folder inside this one and moved up once it is
// whole, so a failure, or something in the way, leaves the folder as it was.
import * as fs from "node:fs";
import * as path from "node:path";
import { t } from "./i18n.js";

// what a folder can already have: a new repository's own files. They are
// kept, and the site's file of the same name is left out.
const KEPT =
  /^(\.git|\.github|\.gitignore|\.gitattributes|\.vscode|\.idea|\.DS_Store|README(\.md)?|LICEN[CS]E(\.md|\.txt)?)$/i;

/** A site name made from a folder's: "My Course" is my-course. */
export function nameFromFolder(folder) {
  return path
    .basename(folder)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

// what of these names the folder has, other than what is kept
function inTheWay(folder, names) {
  return names.filter(
    (name) =>
      !KEPT.test(name) &&
      // lstat: a link to nothing is in the way too
      fs.lstatSync(path.join(folder, name), { throwIfNoEntry: false }),
  );
}

function refuse(names) {
  throw new Error(t("siteHereInTheWay", { names: names.join(", ") }));
}

/**
 * Where to make the site first. The hidden folder goes away when the command
 * ends, however it ends.
 * @param {string} folder
 * @param {string} [name] the site's name; the folder's unless given
 * @param {string} [boilerplate] the folder every new site is copied from, so
 *   most of what is in the way is known before anything is made
 * @returns {{folder: string, stage: string, name: string}}
 */
export function startHere(folder, name, boilerplate) {
  const here = path.resolve(folder);
  const coming =
    boilerplate && fs.existsSync(boilerplate)
      ? fs.readdirSync(boilerplate)
      : [];
  const known = inTheWay(here, [...new Set(["site.json", ...coming])]);
  if (known.length > 0) {
    refuse(known);
  }
  const stage = fs.mkdtempSync(path.join(here, ".hax-new-"));
  process.on("exit", () => fs.rmSync(stage, { recursive: true, force: true }));
  return { folder: here, stage, name: name || nameFromFolder(here) };
}

/**
 * Move the finished site up into the folder.
 * @param {{folder: string, stage: string}} here
 * @param {string} siteFolder the site, inside the stage
 */
export function finishHere(here, siteFolder) {
  const entries = fs.readdirSync(siteFolder);
  const late = inTheWay(here.folder, entries);
  if (late.length > 0) {
    fs.rmSync(here.stage, { recursive: true, force: true });
    refuse(late);
  }
  for (const entry of entries) {
    const to = path.join(here.folder, entry);
    // what is still there is one of the files that are kept
    if (!fs.lstatSync(to, { throwIfNoEntry: false })) {
      fs.renameSync(path.join(siteFolder, entry), to);
    }
  }
  fs.rmSync(here.stage, { recursive: true, force: true });
}
