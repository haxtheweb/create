// Golden snapshot suite (haxtheweb/issues#3332). The parity sequences in
// run.cjs compare legs with each other, so a change that every leg makes the
// same wrong way goes unnoticed. Here each case in golden/cases.cjs starts from
// a fresh site, runs its steps on every leg it lists, and every leg's
// normalized result is compared to a reviewed snapshot committed in
// golden/snapshots/<id>.json.
//
// Started by parity.cjs with --golden (it boots the servers):
//   node test/parity/parity.cjs --golden                    compare, report-only
//   node test/parity/parity.cjs --golden --fail-on-diff     exit 1 on any mismatch
//   node test/parity/parity.cjs --golden --update-golden    rewrite snapshots
//   ... --cases 15-add-top-level-page,16-add-child-page     run some cases only
//   node test/parity/parity.cjs --golden-ref v26.12.0       compare against the
//       snapshots tagged with that release (cases newer than it are skipped)
//
// --update-golden writes each snapshot from the nodejs (reference) leg and
// still compares every other leg against it, so a leg that disagrees is
// reported instead of being written into the golden file.
const fs = require("fs");
const path = require("path");
const { ApiLeg, CliLeg } = require("./legs.cjs");
const { snapshot, compareSnapshots } = require("./snapshot.cjs");
const { CASES } = require("./golden/cases.cjs");
const { resolveGoldenRef, readGoldenAt } = require("./golden-ref.cjs");

const SNAPSHOT_DIR = path.join(__dirname, "golden", "snapshots");
// the fixture plugins a golden run can turn on: golden-noop (--noop-plugin,
// every hook hands its subject back) and golden-throw (--throwing-plugin,
// every hook throws)
const PLUGIN_FIXTURES = path.join(__dirname, "golden", "fixtures", "plugins");
function pluginFixtureDir(id) {
  return path.join(PLUGIN_FIXTURES, id);
}
const NOOP_PLUGIN_DIR = pluginFixtureDir("golden-noop");
// documents the import cases make their sites from
const FIXTURE_DIR = path.join(__dirname, "golden", "fixtures", "import");
const SITE_NAME = "SITE_NAME";
const CLONE_NAME = "CLONE_NAME";

// why a fixture plugin is not on for a site, from its plugins registry
// (GET /v1/plugins), or "" when it is enabled and active
function pluginProblem(r, id = "golden-noop") {
  if (!r || r.status !== 200)
    return "plugins registry answered " + (r ? r.status : "nothing");
  const list = r.json && Array.isArray(r.json.data) ? r.json.data : [];
  const entry = list.find((p) => p && p.id === id);
  if (!entry) return id + " is not installed";
  if (entry.enabled !== true || entry.status !== "active")
    return (
      id +
      " is " +
      (entry.status || "not active") +
      (entry.reason ? " (" + entry.reason + ")" : "")
    );
  return "";
}

function selectCases(filter) {
  if (!filter) return CASES;
  const wanted = String(filter)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const unknown = wanted.filter((w) => !CASES.some((c) => c.id === w));
  if (unknown.length)
    throw new Error("unknown golden case(s): " + unknown.join(", "));
  return CASES.filter((c) => wanted.includes(c.id));
}

// what gets committed: the normalized snapshot without the run-specific list
// of accepted normalizations (those are reported, not compared)
function toGolden(snap) {
  const g = {
    manifest: snap.manifest,
    sequence: snap.sequence,
    pages: snap.pages,
  };
  // only cases that ask for them carry these, so older snapshots keep their shape
  for (const k of ["files", "clone", "extra"])
    if (snap[k] !== undefined) g[k] = snap[k];
  return g;
}

// replace a run's site names inside recorded values
function renameIn(value, names) {
  if (typeof value === "string") {
    let out = value;
    for (const [literal, placeholder] of Object.entries(names))
      if (literal) out = out.split(literal).join(placeholder);
    return out;
  }
  if (Array.isArray(value)) return value.map((v) => renameIn(v, names));
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [
        renameIn(k, names),
        renameIn(v, names),
      ]),
    );
  return value;
}

// a leg's result for a case: its site (gone once archived), its clone,
// and what it recorded along the way
function legSnapshot(cfg, c, l) {
  const names = { [l.siteName]: SITE_NAME };
  if (l.cloneName) names[l.cloneName] = CLONE_NAME;
  const opts = { strict: cfg.strict, replace: names, files: !!c.captureFiles };
  const snap = l.archived
    ? { manifest: null, sequence: [], pages: {}, accepted: [] }
    : snapshot(l.siteDir, l.keyToId, opts);
  if (l.cloneDir) snap.clone = toGolden(snapshot(l.cloneDir, l.keyToId, opts));
  if (l.extra && Object.keys(l.extra).length) {
    // page folders in an export are named by page id
    const ids = Object.assign({}, names);
    for (const [k, id] of Object.entries(l.keyToId)) if (id) ids[id] = k;
    snap.extra = renameIn(l.extra, ids);
  }
  return snap;
}

function goldenPath(id) {
  return path.join(SNAPSHOT_DIR, id + ".json");
}

function readGolden(id, ref) {
  if (ref) return readGoldenAt(ref, SNAPSHOT_DIR, id);
  const p = goldenPath(id);
  return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, "utf8")) : null;
}

function writeGolden(id, golden) {
  fs.mkdirSync(SNAPSHOT_DIR, { recursive: true });
  fs.writeFileSync(goldenPath(id), JSON.stringify(golden, null, 2) + "\n");
}

function makeLegs(cfg, nodeInfo, which) {
  const legs = [
    new ApiLeg(
      "nodejs",
      nodeInfo.baseUrl,
      nodeInfo.username,
      nodeInfo.password,
      nodeInfo.sitesDir,
    ),
    new ApiLeg(
      "php",
      cfg["php-url"],
      cfg["php-user"],
      cfg["php-pass"],
      path.join(cfg.phpRoot || cfg.php, "_sites"),
    ),
  ];
  if (which === "all")
    legs.push(new CliLeg("cli", cfg.cli, path.join(cfg.work, "golden-sites")));
  return legs;
}

// a failed step is part of the result: it is recorded and the case carries on,
// so the snapshot shows what the leg left on disk. A step with `expect` (an
// HTTP status) is one that must be refused: it fails unless the leg answers
// exactly that status, and the snapshot then shows the site was left as it was.
function stepFailed(st, step = {}) {
  if (!st) return true;
  if (step.expect !== undefined) return st.status !== step.expect;
  if (st.status === "ok") return false;
  return !(typeof st.status === "number" && st.status < 400);
}

async function runCase(cfg, nodeInfo, c, runTag) {
  const siteName = ("golden" + c.id.split("-")[0] + runTag).toLowerCase();
  const legs = makeLegs(cfg, nodeInfo, c.legs);
  const result = { id: c.id, title: c.title, legs: {}, stepErrors: [] };
  const createOpts = c.importFile
    ? { importFile: path.join(FIXTURE_DIR, c.importFile) }
    : {};
  for (const l of legs) {
    await l.create(siteName, createOpts);
    const items = l.items();
    l.keyToId.L0 = items[0] && items[0].id;
    // an imported site's pages are L0, L1, ... in outline order
    if (c.importFile)
      items.forEach((it, i) => {
        l.keyToId["L" + i] = it.id;
      });
  }
  // with a fixture plugin on, the case only counts if the plugin really ran:
  // each API leg must list it as enabled and active for this site
  if (cfg.hookPlugin)
    for (const l of legs) {
      if (typeof l.call !== "function") continue;
      const problem = pluginProblem(
        await l.call("GET", "/v1/plugins"),
        cfg.hookPlugin,
      );
      if (problem)
        result.stepErrors.push({
          leg: l.name,
          step: 0,
          type: cfg.hookPlugin,
          status: "not-loaded",
          detail: problem,
        });
    }
  for (const [n, step] of c.steps.entries()) {
    for (const l of legs) {
      let st;
      try {
        st = await l.apply(step);
      } catch (e) {
        st = { status: "threw", detail: String(e && e.message).slice(0, 300) };
      }
      if (stepFailed(st, step))
        result.stepErrors.push({
          leg: l.name,
          step: n + 1,
          type: step.type,
          status: st.status,
          expected: step.expect,
          detail: st.detail,
        });
    }
  }
  const snaps = {};
  for (const l of legs) snaps[l.name] = legSnapshot(cfg, c, l);
  let golden = readGolden(c.id, cfg.goldenRef);
  if (cfg["update-golden"]) {
    golden = toGolden(snaps.nodejs);
    writeGolden(c.id, golden);
    result.updated = true;
  }
  if (!golden && cfg.goldenRef) {
    // the case was added after that release: nothing to hold it to
    result.skipped = true;
    return result;
  }
  if (!golden) {
    result.missing = true;
    return result;
  }
  for (const l of legs) {
    const diffs = compareSnapshots(golden, toGolden(snaps[l.name]));
    result.legs[l.name] = { diffs: diffs.length, examples: diffs.slice(0, 5) };
  }
  return result;
}

function passed(r) {
  return (
    !r.missing &&
    !r.skipped &&
    r.stepErrors.length === 0 &&
    Object.values(r.legs).every((l) => l.diffs === 0)
  );
}

function esc(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\|/g, "&#124;")
    .replace(/[\r\n]+/g, " ");
}

function short(v) {
  const s = typeof v === "string" ? v : JSON.stringify(v);
  return s === undefined
    ? "undefined"
    : s.length > 120
      ? s.slice(0, 117) + "..."
      : s;
}

function summarizeGolden(results, cfg) {
  const skipped = results.filter((r) => r.skipped);
  const failed = results.filter((r) => !passed(r) && !r.skipped);
  const ran = results.length - skipped.length;
  const lines = [];
  lines.push("### Golden snapshots");
  lines.push("");
  lines.push(
    `${ran - failed.length} of ${ran} case(s) match their golden snapshot on every leg` +
      (cfg.goldenRef ? ` (snapshots as of ${cfg.goldenRef})` : "") +
      (cfg["update-golden"]
        ? " (snapshots rewritten from the nodejs leg)"
        : "") +
      ".",
  );
  if (skipped.length)
    lines.push(
      "",
      `${skipped.length} case(s) skipped, added after ${cfg.goldenRef}: ${skipped.map((r) => "`" + r.id + "`").join(", ")}.`,
    );
  lines.push("");
  lines.push("| Case | nodejs | php | cli |");
  lines.push("| --- | --- | --- | --- |");
  for (const r of results) {
    const cell = (leg) => {
      if (r.skipped) return "skipped";
      if (r.missing) return "no snapshot";
      if (!r.legs[leg]) return "-";
      const errs = r.stepErrors.filter((e) => e.leg === leg).length;
      const d = r.legs[leg].diffs;
      if (!d && !errs) return "match";
      return [d ? `${d} diff(s)` : "", errs ? `${errs} failed step(s)` : ""]
        .filter(Boolean)
        .join(", ");
    };
    lines.push(
      `| \`${r.id}\` | ${cell("nodejs")} | ${cell("php")} | ${cell("cli")} |`,
    );
  }
  for (const r of failed) {
    lines.push("");
    lines.push(
      `<details><summary><code>${esc(r.id)}</code>: ${esc(r.title)}</summary>`,
    );
    lines.push("");
    if (r.missing)
      lines.push(
        "No committed snapshot. Run with `--update-golden --cases " +
          r.id +
          "`, review it, and commit it.",
      );
    for (const e of r.stepErrors)
      lines.push(
        `- ${e.leg}, step ${e.step} (${e.type}): ${esc(e.status)}${e.expected !== undefined ? " (expected " + esc(e.expected) + ")" : ""}${e.detail ? " " + esc(short(e.detail)) : ""}`,
      );
    for (const [leg, l] of Object.entries(r.legs))
      for (const d of l.examples)
        lines.push(
          `- ${leg} <code>${esc(d.path)}</code>: golden <code>${esc(short(d.ref))}</code>, got <code>${esc(short(d.other))}</code>`,
        );
    lines.push("");
    lines.push("</details>");
  }
  return { markdown: lines.join("\n"), failed: failed.length };
}

// What a failed golden run means, so the report can say what to do:
//   "agree": every failing case changed the same way on every leg it ran on
//     (the backends and the CLI still match each other; the snapshots are
//     what's out of date, e.g. a new default), so re-recording fixes it if
//     the change was meant
//   "split": some case came out differently on different legs: a parity
//     break to fix in the code, not in the snapshots
//   "other": missing snapshots or failed steps; read the details
// changes lists each distinct change with how many cases show it.
function diagnoseGolden(results) {
  const failing = results.filter((r) => !r.skipped && !passed(r));
  if (!failing.length) return { kind: "pass", changes: [], split: [] };
  if (failing.some((r) => r.missing || (r.stepErrors || []).length))
    return { kind: "other", changes: [], split: [] };
  const split = [];
  const changes = new Map();
  for (const r of failing) {
    const legs = Object.entries(r.legs || {});
    const sig = (l) => JSON.stringify([l.diffs, l.examples]);
    if (new Set(legs.map(([, l]) => sig(l))).size > 1) {
      split.push({
        id: r.id,
        legs: legs.map(([name, l]) => `${name}: ${l.diffs} diff(s)`),
      });
      continue;
    }
    for (const d of (legs[0] && legs[0][1].examples) || []) {
      const key = JSON.stringify([d.path, d.ref, d.other]);
      changes.set(key, (changes.get(key) || 0) + 1);
    }
  }
  return {
    kind: split.length ? "split" : "agree",
    split,
    changes: [...changes.entries()]
      .map(([k, cases]) => {
        const [p, ref, other] = JSON.parse(k);
        return { path: p, ref, other, cases };
      })
      .sort((a, b) => b.cases - a.cases),
  };
}

async function runGolden(cfg, nodeInfo, log = console.log) {
  cfg.goldenRef = resolveGoldenRef(cfg["golden-ref"], __dirname);
  if (cfg.goldenRef) log(`[golden] comparing against ${cfg.goldenRef}`);
  const cases = selectCases(cfg.cases);
  const out = path.join(cfg.out, "golden");
  fs.mkdirSync(out, { recursive: true });
  const runTag = Date.now().toString(36);
  const results = [];
  for (const c of cases) {
    const r = await runCase(cfg, nodeInfo, c, runTag);
    results.push(r);
    log(
      `[golden] ${c.id}: ${r.skipped ? "skipped (newer than " + cfg.goldenRef + ")" : passed(r) ? "match" : "MISMATCH"}`,
    );
  }
  fs.writeFileSync(
    path.join(out, "results.json"),
    JSON.stringify(results, null, 2),
  );
  const summary = summarizeGolden(results, cfg);
  fs.writeFileSync(path.join(out, "summary.md"), summary.markdown + "\n");
  return { results, ...summary };
}

module.exports = {
  diagnoseGolden,
  runGolden,
  NOOP_PLUGIN_DIR,
  pluginFixtureDir,
  pluginProblem,
  runCase,
  stepFailed,
  summarizeGolden,
  selectCases,
  passed,
  toGolden,
  renameIn,
  SNAPSHOT_DIR,
};
