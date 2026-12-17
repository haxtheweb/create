"use strict";

// Covers src/lib/programs/waypoint-validate.js (`hax waypoint validate`). The good files are waypoint-schema's own
// examples (examples/definitions/sample-campus.json and examples/suppliers/sample-campus.json); each bad file is one
// of them with one thing broken, as in waypoint-schema's tests/invalid.
const { installClackStub } = require("../_helpers/clack-stub.cjs");
installClackStub();
require("@babel/register");

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const assert = require("node:assert/strict");

const wv = require("../../src/lib/programs/waypoint-validate.js");

const FIXTURES = path.join(__dirname, "..", "fixtures", "waypoint-validate");
const read = (f) => JSON.parse(fs.readFileSync(path.join(FIXTURES, f), "utf8"));
const definition = () => read("waypoint.json");
const supplier = () => read("waypoint-supplier.json");

test("waypoint-schema's own examples are valid: a definition and a supplier file", () => {
  let r = wv.checkWaypointFile(definition());
  assert.equal(r.kind, "definition");
  assert.deepEqual(r.errors, []);
  r = wv.checkWaypointFile(supplier());
  assert.equal(r.kind, "supplier");
  assert.deepEqual(r.errors, []);
});

test("schema: a definition missing what the schema requires, or with a field it does not know, is not valid", () => {
  const noCost = definition();
  delete noCost.cost;
  assert.match(wv.checkWaypointFile(noCost).errors[0], /cost/);
  const extra = definition();
  extra.price = 5;
  assert.ok(wv.checkWaypointFile(extra).errors.length);
  const launchNoEndpoint = definition();
  delete launchNoEndpoint.endpoints.broadcast;
  assert.match(
    wv.checkWaypointFile(launchNoEndpoint).errors.join(" "),
    /broadcast/,
  );
});

test("supplier rules a schema can't say: unique ids, one origin, one sign-in", () => {
  const twice = supplier();
  twice.waypoints.push(JSON.parse(JSON.stringify(twice.waypoints[0])));
  assert.match(wv.checkWaypointFile(twice).errors.join(" "), /listed twice/);

  const elsewhere = supplier();
  const copy = JSON.parse(JSON.stringify(elsewhere.waypoints[0]));
  copy.id = "elsewhere";
  copy.definition.endpoints.jobs = "https://other.example.org/jobs/{id}";
  elsewhere.waypoints.push(copy);
  assert.match(
    wv.checkWaypointFile(elsewhere).errors.join(" "),
    /more than one origin/,
  );

  const signIns = supplier();
  const c = signIns.waypoints[1].definition.connect;
  c.authorize = c.authorize.replace("/connect/", "/other/");
  assert.deepEqual(wv.checkWaypointFile(signIns).errors, [
    "/waypoints sign in at more than one place; a supplier is one sign-in",
  ]);
});

test("client: an address off the definition's origin, or plain http, is not valid; http on this computer needs the flag", () => {
  const off = definition();
  off.endpoints.jobs = "https://other.example.org/api/v1/jobs/{id}";
  assert.ok(wv.checkWaypointFile(off).errors.length);

  const local = definition();
  const swap = (u) =>
    u.replace("https://sites.example.edu", "http://localhost:8080");
  for (const group of ["status", "connect", "endpoints"])
    for (const [k, v] of Object.entries(local[group]))
      if (typeof v === "string") local[group][k] = swap(v);
  assert.ok(wv.checkWaypointFile(local).errors.length);
  assert.deepEqual(
    wv.checkWaypointFile(local, { allowLocal: true }).errors,
    [],
  );
});

test("a file that is neither a definition nor a supplier file says so", () => {
  for (const value of [null, [], "x", 1, { name: "x" }])
    assert.equal(wv.checkWaypointFile(value).kind, null);
});

test("targets: a file, or a folder's .well-known files", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hax-waypoint-"));
  fs.mkdirSync(path.join(root, ".well-known"));
  fs.copyFileSync(
    path.join(FIXTURES, "waypoint-supplier.json"),
    path.join(root, ".well-known", "waypoint-supplier.json"),
  );
  assert.deepEqual(wv.waypointValidateTargets(root), [
    path.join(root, ".well-known", "waypoint-supplier.json"),
  ]);
  const f = path.join(FIXTURES, "waypoint.json");
  assert.deepEqual(wv.waypointValidateTargets(f), [f]);
  assert.deepEqual(wv.waypointValidateTargets(path.join(root, "missing")), []);
});

test("hax waypoint validate answers valid or not valid, with exit code 1, and reads unreadable JSON as not valid", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hax-waypoint-cmd-"));
  const bad = path.join(root, "waypoint.json");
  fs.writeFileSync(bad, "{");
  const realWrite = process.stdout.write;
  let written = "";
  process.stdout.write = (s) => {
    written += s;
    return true;
  };
  try {
    let r = wv.validateWaypoints({
      options: { format: "json" },
      arguments: { name: path.join(FIXTURES, "waypoint.json") },
    });
    assert.equal(r.valid, true);
    assert.equal(JSON.parse(written).valid, true);
    assert.notEqual(process.exitCode, 1);
    r = wv.validateWaypoints({
      options: { format: "json" },
      arguments: { name: bad },
    });
    assert.equal(r.valid, false);
    assert.match(r.files[0].errors[0], /JSON/);
    assert.equal(process.exitCode, 1);
    assert.throws(
      () =>
        wv.validateWaypoints({
          options: {},
          arguments: { name: path.join(root, "nothing") },
        }),
      /No Waypoint/,
    );
  } finally {
    process.stdout.write = realWrite;
    process.exitCode = undefined;
  }
});
