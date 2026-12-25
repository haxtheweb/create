/**
 * Publishing a static build to a host (haxtheweb/issues#3407). One path for
 * every provider: site:build-static's output goes out, never the site folder.
 *
 * Invariants:
 * - the site folder is not changed, except for the file a host's own tool
 *   keeps to remember which project a site is (CNAME, .vercel/, .netlify/);
 * - the host is told the files are already built, so it runs nothing;
 * - a push to gh-pages adds a commit to that branch, never replaces it.
 *
 * Security (no-shell-strings, no-leading-dash): every command gets an
 * argument array, and a value is passed as --option=<value>.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { runCommand } from "../utils.js";

export const PUBLISH_PROVIDERS = ["surge", "netlify", "vercel", "gh-pages"];

// settings that tell Vercel the folder is finished: no install, no build
const VERCEL_BUILT = {
  framework: null,
  installCommand: "",
  buildCommand: "",
  outputDirectory: ".",
};

/**
 * Get the built folder ready for Vercel: its vercel.json (headers, rewrites
 * and the rest are kept) says it is built, and the project it was linked to
 * before comes along.
 */
export function prepareVercelBuild(site, built) {
  const file = path.join(built, "vercel.json");
  let config = {};
  if (fs.existsSync(file)) {
    // one that does not parse stops the publish, as it would on Vercel
    config = JSON.parse(fs.readFileSync(file, "utf8"));
  }
  delete config.devCommand;
  delete config.ignoreCommand;
  fs.writeFileSync(
    file,
    JSON.stringify({ ...config, ...VERCEL_BUILT }, null, 2) + "\n",
  );
  const link = path.join(site, ".vercel", "project.json");
  if (fs.existsSync(link)) {
    fs.mkdirSync(path.join(built, ".vercel"), { recursive: true });
    fs.copyFileSync(link, path.join(built, ".vercel", "project.json"));
  }
}

/** Keep what a host's tool wrote into the built folder to know it again. */
export function rememberPublish(provider, site, built) {
  const file = {
    surge: "CNAME",
    vercel: path.join(".vercel", "project.json"),
  }[provider];
  if (!file || !fs.existsSync(path.join(built, file))) {
    return;
  }
  const target = path.join(site, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(path.join(built, file), target);
}

/** The arguments and folder for `netlify deploy`, run from the site. */
export function netlifyPublishArgs(built, domain = "", version = null) {
  const args = ["deploy", "--prod", `--dir=${built}`];
  // from 21 on the CLI builds first unless told not to; before that the
  // option does not exist
  if (!version || Number(String(version).split(".")[0]) >= 21) {
    args.push("--no-build");
  }
  if (domain) {
    args.push(`--site=${domain}`);
  }
  return args;
}

/** The address GitHub Pages gives a repository, or "" for another remote. */
export function githubPagesAddress(remote) {
  const match = String(remote || "")
    .trim()
    .match(
      /^(?:https:\/\/(?:[^/@]+@)?github\.com\/|(?:ssh:\/\/)?git@github\.com[:/])([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/,
    );
  if (!match) {
    return "";
  }
  const owner = match[1].toLowerCase();
  const host = `${owner}.github.io`;
  return match[2].toLowerCase() === host
    ? `https://${host}/`
    : `https://${host}/${match[2]}/`;
}

async function git(site, args, env = {}) {
  const out = await runCommand("git", args, {
    cwd: site,
    env: { ...process.env, ...env },
  });
  return String(out.stdout || "").trim();
}

/**
 * Where a gh-pages publish goes: the site's own repository, its origin and
 * what is on the branch now. Throws when the site folder is not the top of a
 * repository with an origin: a site inside another repository would publish
 * over that repository's Pages.
 */
export async function ghPagesTarget(site) {
  let top = "";
  let remote = "";
  try {
    top = await git(site, ["rev-parse", "--show-toplevel"]);
    remote = await git(site, ["remote", "get-url", "origin"]);
  } catch {
    top = "";
  }
  if (!top || !remote || fs.realpathSync(top) !== fs.realpathSync(site)) {
    return null;
  }
  const listed = await git(site, [
    "ls-remote",
    "origin",
    "refs/heads/gh-pages",
  ]);
  const parent = listed.split(/\s/)[0] || "";
  let cname = "";
  if (parent) {
    await git(site, ["fetch", "--quiet", "origin", "refs/heads/gh-pages"]);
    try {
      cname = await git(site, ["show", `${parent}:CNAME`]);
    } catch {
      cname = "";
    }
  }
  return { remote, parent, cname };
}

/**
 * Commit the built folder onto gh-pages and push it. Uses an index of its
 * own, so the site's branch, index and files stay as they are. A push that
 * lost a race is refused by git rather than forced.
 */
export async function publishGhPages(site, built, target) {
  // Pages must serve the files as they are, _folders included
  fs.writeFileSync(path.join(built, ".nojekyll"), "");
  // the custom domain set for the site lives in this file. A new HAX site has
  // an empty one, and one naming surge.sh is where a surge publish went
  const file = path.join(built, "CNAME");
  const own = fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim() : "";
  if (!own || /\.surge\.sh$/i.test(own)) {
    if (target.cname) {
      fs.writeFileSync(file, target.cname + "\n");
    } else {
      fs.rmSync(file, { force: true });
    }
  }
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "hax-gh-pages-"));
  try {
    const env = { GIT_INDEX_FILE: path.join(scratch, "index") };
    await git(site, [`--work-tree=${built}`, "add", "--all", "--force"], env);
    const tree = await git(site, ["write-tree"], env);
    if (target.parent) {
      const before = await git(site, ["rev-parse", `${target.parent}^{tree}`]);
      if (before === tree) {
        return { pushed: false };
      }
    }
    const commit = await git(site, [
      "commit-tree",
      tree,
      ...(target.parent ? ["-p", target.parent] : []),
      "-m",
      "Publish site",
    ]);
    await git(site, [
      "push",
      "--quiet",
      "origin",
      `${commit}:refs/heads/gh-pages`,
    ]);
    return { pushed: true, commit };
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}
