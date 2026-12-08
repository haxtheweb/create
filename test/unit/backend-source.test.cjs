"use strict";

// haxtheweb/issues#3495: choosing and describing which haxcms-nodejs local
// launches run (src/lib/backend-source.js) and `hax backend`
// (src/lib/programs/backend.js).
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const ISOLATED_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hax-backend-"));
process.env.HOME = ISOLATED_HOME;
process.env.USERPROFILE = ISOLATED_HOME;
delete process.env.VERCEL_ENV;

require("@babel/register");

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  pickBackend,
  inspectBackendCheckout,
  readGitHead,
  resolveBackend,
  describeBackend,
  backendReport,
  bundledBackend,
  BackendError,
  BACKEND_ENV,
} = require("../../src/lib/backend-source.js");
const { runBackendCommand } = require("../../src/lib/programs/backend.js");

function tmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

// a fake haxcms-nodejs checkout; dist is written after src unless staleDist
function makeCheckout({
  name = "@haxtheweb/haxcms-nodejs",
  version = "26.12.1-dev",
  dist = true,
  staleDist = false,
} = {}) {
  const dir = tmp("hax-hn-");
  fs.writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({ name, version }),
  );
  fs.mkdirSync(path.join(dir, "src"));
  fs.writeFileSync(path.join(dir, "src", "local.js"), "// src\n");
  if (dist) {
    fs.mkdirSync(path.join(dir, "dist"));
    fs.writeFileSync(path.join(dir, "dist", "local.js"), "// dist\n");
  }
  const old = new Date(Date.now() - 60000);
  const recent = new Date();
  fs.utimesSync(path.join(dir, "src", "local.js"), old, old);
  if (dist) {
    fs.utimesSync(path.join(dir, "dist", "local.js"), recent, recent);
  }
  if (staleDist) {
    const later = new Date(Date.now() + 60000);
    fs.utimesSync(path.join(dir, "src", "local.js"), later, later);
  }
  return dir;
}

test("pickBackend: flag beats env beats saved config beats bundled", () => {
  const env = { [BACKEND_ENV]: "/from/env" };
  assert.deepEqual(pickBackend({ flag: "/from/flag", env, config: "/c" }), {
    via: "flag",
    path: path.resolve("/from/flag"),
  });
  assert.deepEqual(pickBackend({ env, config: "/c" }), {
    via: "env",
    path: path.resolve("/from/env"),
  });
  assert.deepEqual(pickBackend({ config: " /from/config \n" }), {
    via: "config",
    path: path.resolve("/from/config"),
  });
  assert.deepEqual(pickBackend({}), { via: "bundled", path: null });
  // blank values don't count
  assert.deepEqual(pickBackend({ flag: "  ", env: { [BACKEND_ENV]: "" } }), {
    via: "bundled",
    path: null,
  });
});

test("pickBackend: `bundled` forces the bundled copy over a saved path", () => {
  assert.deepEqual(pickBackend({ flag: "bundled", config: "/c" }), {
    via: "bundled",
    path: null,
  });
  assert.deepEqual(
    pickBackend({ env: { [BACKEND_ENV]: "Bundled" }, config: "/c" }),
    { via: "bundled", path: null },
  );
});

test("pickBackend expands ~ to the home folder", () => {
  const picked = pickBackend({ flag: "~/haxcms-nodejs" });
  assert.equal(picked.path, path.join(os.homedir(), "haxcms-nodejs"));
});

test("inspectBackendCheckout accepts a built checkout", () => {
  const dir = makeCheckout();
  const info = inspectBackendCheckout(dir);
  assert.equal(info.entry, path.join(dir, "dist", "local.js"));
  assert.equal(info.version, "26.12.1-dev");
  assert.equal(info.stale, false);
});

test("inspectBackendCheckout flags a dist/ older than src/", () => {
  const info = inspectBackendCheckout(makeCheckout({ staleDist: true }));
  assert.equal(info.stale, true);
});

test("inspectBackendCheckout refuses a missing folder, wrong package or no dist", () => {
  assert.throws(
    () => inspectBackendCheckout(path.join(os.tmpdir(), "no-such-hax-dir-x")),
    (e) => e instanceof BackendError && /does not exist/.test(e.message),
  );
  assert.throws(
    () => inspectBackendCheckout(makeCheckout({ name: "something-else" })),
    (e) =>
      e instanceof BackendError &&
      e.code === "HAX_BACKEND_INVALID" &&
      /something-else/.test(e.message),
  );
  assert.throws(
    () => inspectBackendCheckout(makeCheckout({ dist: false })),
    (e) => e instanceof BackendError && /npm run build/.test(e.message),
  );
  // a file, not a folder
  const file = path.join(makeCheckout(), "package.json");
  assert.throws(() => inspectBackendCheckout(file), BackendError);
});

test("readGitHead reads branch and commit from loose and packed refs", () => {
  const dir = makeCheckout();
  const git = path.join(dir, ".git");
  fs.mkdirSync(path.join(git, "refs", "heads"), { recursive: true });
  fs.writeFileSync(path.join(git, "HEAD"), "ref: refs/heads/main\n");
  fs.writeFileSync(
    path.join(git, "refs", "heads", "main"),
    "abc1234def5678900000000000000000000000000\n",
  );
  assert.deepEqual(readGitHead(dir), { branch: "main", commit: "abc1234" });
  // after gc the ref only lives in packed-refs
  fs.unlinkSync(path.join(git, "refs", "heads", "main"));
  fs.writeFileSync(
    path.join(git, "packed-refs"),
    "# pack-refs with: peeled\nfedcba9876543210000000000000000000000000 refs/heads/main\n",
  );
  assert.deepEqual(readGitHead(dir), { branch: "main", commit: "fedcba9" });
  // detached HEAD
  fs.writeFileSync(
    path.join(git, "HEAD"),
    "0123456789abcdef000000000000000000000000\n",
  );
  assert.deepEqual(readGitHead(dir), { branch: null, commit: "0123456" });
  // not a checkout
  assert.equal(readGitHead(makeCheckout()), null);
});

test("resolveBackend runs a chosen checkout and never falls back when it is broken", () => {
  const dir = makeCheckout();
  const backend = resolveBackend({ env: { [BACKEND_ENV]: dir } });
  assert.equal(backend.source, "checkout");
  assert.equal(backend.via, "env");
  assert.equal(backend.entry, path.join(dir, "dist", "local.js"));
  assert.throws(
    () => resolveBackend({ flag: makeCheckout({ dist: false }) }),
    BackendError,
  );
});

test("resolveBackend uses the bundled copy, or npx when nothing local loads", () => {
  const bundled = resolveBackend({});
  assert.equal(bundled.source, "bundled");
  assert.ok(bundled.entry.endsWith(path.join("dist", "local.js")));
  assert.match(bundled.version, /^\d+\./);
  const missing = () => {
    throw new Error("Cannot find module");
  };
  assert.equal(bundledBackend(missing), null);
  assert.equal(resolveBackend({}, missing).source, "npx");
});

test("describeBackend names version and source", () => {
  const dir = makeCheckout();
  const line = describeBackend({
    source: "checkout",
    via: "flag",
    root: dir,
    version: "26.12.1-dev",
    git: { branch: "main", commit: "abc1234" },
  });
  assert.match(line, /^haxcms-nodejs 26\.12\.1-dev \(local checkout: /);
  assert.ok(line.includes(`${dir}, main@abc1234`), line);
  assert.ok(line.includes("--backend"), line);
  const bundledLine = describeBackend(resolveBackend({}));
  assert.match(bundledLine, /^haxcms-nodejs \S+ \(bundled with the HAX CLI: /);
  assert.match(
    describeBackend({ source: "npx" }, "@haxtheweb/haxcms-nodejs@^26"),
    /@haxtheweb\/haxcms-nodejs@\^26 from npm via npx/,
  );
  const report = backendReport({
    source: "checkout",
    via: "config",
    root: dir,
    entry: "e",
    version: "1",
    git: null,
    stale: true,
  });
  assert.equal(report.via, "hax backend set");
  assert.equal(report.stale, true);
  assert.equal(report.branch, null);
});

test("hax backend set / show / clear round trip", () => {
  const dir = makeCheckout();
  const saved = runBackendCommand(
    { arguments: { action: "set", path: dir }, options: {} },
    {},
  );
  assert.equal(saved.ok, true);
  assert.equal(saved.data.saved, dir);
  const file = path.join(ISOLATED_HOME, ".haxtheweb", "haxcms-nodejs-path");
  assert.equal(fs.readFileSync(file, "utf8"), dir);

  const shown = runBackendCommand(
    { arguments: { action: "show" }, options: {} },
    {},
  );
  assert.equal(shown.ok, true);
  assert.equal(shown.data.source, "checkout");
  assert.equal(shown.data.via, "hax backend set");
  assert.equal(shown.data.saved, dir);

  // an env override wins for that run and says the saved path is overridden
  const overridden = runBackendCommand(
    { arguments: { action: "show" }, options: {} },
    { [BACKEND_ENV]: "bundled" },
  );
  assert.equal(overridden.data.source, "bundled");
  assert.ok(overridden.lines.some((line) => line.includes(dir)));

  const cleared = runBackendCommand(
    { arguments: { action: "clear" }, options: {} },
    {},
  );
  assert.equal(cleared.data.removed, true);
  assert.equal(fs.existsSync(file), false);
  const again = runBackendCommand(
    { arguments: { action: "clear" }, options: {} },
    {},
  );
  assert.equal(again.data.removed, false);
});

test("hax backend set refuses bad input and saves nothing", () => {
  const file = path.join(ISOLATED_HOME, ".haxtheweb", "haxcms-nodejs-path");
  for (const target of [
    undefined,
    "bundled",
    makeCheckout({ name: "nope" }),
    makeCheckout({ dist: false }),
  ]) {
    assert.throws(
      () =>
        runBackendCommand(
          { arguments: { action: "set", path: target }, options: {} },
          {},
        ),
      BackendError,
    );
  }
  assert.equal(fs.existsSync(file), false);
  assert.throws(
    () => runBackendCommand({ arguments: { action: "nope" }, options: {} }, {}),
    /Unknown backend action/,
  );
});

test("hax backend show reports a broken choice instead of throwing", () => {
  const shown = runBackendCommand(
    { arguments: { action: "show" }, options: {} },
    { [BACKEND_ENV]: makeCheckout({ dist: false }) },
  );
  assert.equal(shown.ok, false);
  assert.match(shown.data.error, /npm run build/);
});
