// Golden snapshots as a release shipped them. Each release tags this repo
// (v<x.y.z>), and the tag holds golden/snapshots/ as they were reviewed for
// that release, so `--golden-ref v26.12.0` (or just 26.12.0) compares
// today's backends against that release's snapshots without copying them.
// Use it to show a refactor keeps the output of the release before it.
const path = require("path");
const { execFileSync } = require("child_process");

const SAFE_REF = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;

function git(cwd, args) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function refExists(cwd, ref) {
  try {
    git(cwd, ["rev-parse", "--verify", "--quiet", ref + "^{commit}"]);
    return true;
  } catch (e) {
    return false;
  }
}

// a bare x.y.z means the release tag v<x.y.z> when that tag exists
function resolveGoldenRef(ref, cwd) {
  const given = String(ref || "").trim();
  if (!given) return null;
  if (!SAFE_REF.test(given) || given.includes(".."))
    throw new Error(`--golden-ref ${given} is not a tag, branch or commit`);
  const tries = /^\d+\.\d+\.\d+$/.test(given) ? ["v" + given, given] : [given];
  for (const t of tries) if (refExists(cwd, t)) return t;
  throw new Error(
    `--golden-ref ${given}: no such tag or commit here. Fetch the release tags first: git fetch --tags origin`,
  );
}

// snapshot <id> as committed at ref, or null when the case is newer than ref
function readGoldenAt(ref, snapshotDir, id) {
  const top = git(snapshotDir, ["rev-parse", "--show-toplevel"]).trim();
  const rel = path
    .relative(top, path.join(snapshotDir, id + ".json"))
    .split(path.sep)
    .join("/");
  let text;
  try {
    text = git(top, ["show", `${ref}:${rel}`]);
  } catch (e) {
    return null;
  }
  return JSON.parse(text);
}

module.exports = { resolveGoldenRef, readGoldenAt, SAFE_REF };
