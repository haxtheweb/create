/**
 * Scans the real plugins in test/port/<platform>.json with `hax port` and compares what comes out with what is written
 * there. Each is fetched from its public repository at the commit named, so this needs a network and git, and is run by
 * hand after a change to src/lib/port, not by CI. Only facts are kept: counts, and the names a plugin declares.
 *
 *   npm run build && node scripts/port-check.mjs             compare
 *   npm run build && node scripts/port-check.mjs --record    write what comes out now
 *   ... --into <folder>                                      keep the plugins there, to not fetch them again
 *
 * "seed" plugins are the ones the map was made from. "fresh" ones are not, so their share answered is the one to expect
 * from a plugin nobody has looked at. Do not fill the map in from a fresh one without moving it to seed.
 */
import { execFileSync } from "node:child_process";
import console from "node:console";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { PLATFORMS, portPlugin } from "../dist/lib/port/answer.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const at = args.indexOf("--into");
const into =
  at < 0
    ? fs.mkdtempSync(path.join(os.tmpdir(), "hax-port-check-"))
    : path.resolve(args[at + 1]);
const git = (dir, ...rest) =>
  execFileSync("git", ["-C", dir, ...rest], { stdio: "pipe" });

let wrong = 0;
for (const name of Object.keys(PLATFORMS)) {
  const file = path.join(root, `test/port/${name}.json`);
  const list = JSON.parse(fs.readFileSync(file, "utf8"));
  const sums = {};
  for (const p of list.plugins) {
    const dir = path.join(into, name, p.id);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
      git(dir, "init", "-q");
      git(dir, "fetch", "-q", "--depth", "1", p.repository, p.commit);
      git(dir, "checkout", "-q", "FETCH_HEAD");
    }
    const r = portPlugin(path.join(dir, p.folder || ""), PLATFORMS[name]);
    const { own, ...hooks } = r.hooks;
    const found = {
      declares: Object.fromEntries(r.declares.map((d) => [d.kind, d.count])),
      hooks: { ...hooks, own },
      left: r.left.length,
    };
    const same = JSON.stringify(found) === JSON.stringify(p.found);
    if (!same) wrong++;
    p.found = found;
    const sum = (sums[p.set] = sums[p.set] || { uses: 0, answered: 0 });
    sum.uses += hooks.uses;
    sum.answered += hooks.map + hooks.drop + hooks.others;
    console.log(
      `${same ? "same   " : "changed"} ${p.id}: ${hooks.answered}% of ${hooks.uses} hook uses answered, ${r.left.length} left`,
    );
  }
  for (const [set, s] of Object.entries(sums))
    console.log(`${name}, ${set}: ${Math.floor((100 * s.answered) / s.uses)}%`);
  if (args.includes("--record"))
    fs.writeFileSync(file, `${JSON.stringify(list, null, 2)}\n`);
}
if (wrong && !args.includes("--record")) process.exitCode = 1;
