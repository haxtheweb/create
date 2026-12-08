"use strict";

// Covers src/lib/waypoint.js and the site:waypoint / site:beam / site:preview /
// site:launch actions (runWaypointAction in src/lib/programs/site.js) against a
// stand-in Waypoint on this computer that answers the Waypoint spec's API
// (https://github.com/haxtheweb/waypoint-schema, version 1). The CLI's own
// transport is used, with plain http allowed only because the stand-in is on
// 127.0.0.1 (--allow-http-localhost).
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

// HOME is isolated before site.js loads (haxcms-nodejs writes its config there)
const ISOLATED_HOME = fs.mkdtempSync(
  path.join(os.tmpdir(), "hax-waypoint-home-"),
);
process.env.HOME = ISOLATED_HOME;
process.env.USERPROFILE = ISOLATED_HOME;

const { installClackStub } = require("../_helpers/clack-stub.cjs");
installClackStub();
require("@babel/register");
const zlib = require("node:zlib");
const { spawnSync } = require("node:child_process");
const test = require("node:test");
const assert = require("node:assert/strict");

const wp = require("../../src/lib/waypoint.js");
const site = require("../../src/lib/programs/site.js");

const TOKEN = "stand-in-pass";

// ---- the stand-in Waypoint -------------------------------------------------

function standIn(overrides = {}) {
  const seen = { requests: [], archives: [], beams: {} };
  let jobs = {};
  let counter = 0;
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const url = new URL(req.url, origin());
      const body = Buffer.concat(chunks);
      seen.requests.push({
        method: req.method,
        path: url.pathname,
        headers: req.headers,
      });
      const send = (status, value) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(value));
      };
      const authed = req.headers.authorization === `Bearer ${TOKEN}`;
      const job = (kind, result, extra = {}) => {
        const id = `job${++counter}`;
        jobs[id] = {
          id,
          kind,
          state: "done",
          step: null,
          progress: ["Checking", "Building"],
          result,
          error: null,
          ...extra,
        };
        // first answer is queued; the job address says done
        return {
          job: { ...jobs[id], state: "queued", result: undefined },
        };
      };
      if (url.pathname === "/.well-known/waypoint.json") {
        return send(200, overrides.definition || definition(origin()));
      }
      if (url.pathname === "/health") {
        return send(overrides.down ? 503 : 200, {
          status: "up",
          release: overrides.release || "26.12.0",
        });
      }
      if (url.pathname === "/oauth/authorize") {
        const back = new URL(url.searchParams.get("redirect_uri"));
        back.searchParams.set("code", "one-time-code");
        back.searchParams.set("state", url.searchParams.get("state"));
        seen.challenge = url.searchParams.get("code_challenge");
        res.writeHead(302, { location: back.href });
        return res.end();
      }
      if (url.pathname === "/oauth/token" && req.method === "POST") {
        const asked = JSON.parse(body.toString("utf8"));
        const ok =
          asked.code === "one-time-code" &&
          crypto
            .createHash("sha256")
            .update(asked.code_verifier)
            .digest("base64url") === seen.challenge;
        return ok
          ? send(200, {
              access_token: TOKEN,
              token_type: "Bearer",
              expires_in: 900,
            })
          : send(400, { error: "That approval is not valid." });
      }
      if (!authed) {
        return send(401, { error: "Sign in first." });
      }
      if (url.pathname === "/api/capabilities") {
        return send(200, {
          tier: "standard",
          limits: overrides.accountLimits || { siteBytes: 50000000 },
        });
      }
      if (url.pathname.startsWith("/api/jobs/")) {
        const found = jobs[decodeURIComponent(url.pathname.slice(10))];
        return found
          ? send(200, { job: found })
          : send(404, { error: "No such job." });
      }
      const name = decodeURIComponent(url.pathname.split("/")[3] || "");
      if (/^\/api\/sites\/[^/]+\/broadcast$/.test(url.pathname)) {
        if (req.headers["content-type"] === "application/gzip") {
          seen.archives.push({
            name,
            body,
            key: req.headers["idempotency-key"],
          });
        } else {
          seen.launchedBeam = JSON.parse(body.toString("utf8")).beam;
        }
        return send(
          202,
          job("broadcast", {
            site: name,
            url: `https://${name}.sites.example/`,
            live: true,
            ...(overrides.broadcastResult || {}),
          }),
        );
      }
      if (/^\/api\/sites\/[^/]+\/beams$/.test(url.pathname)) {
        seen.archives.push({ name, body, key: req.headers["idempotency-key"] });
        return send(
          202,
          job("beam", {
            site: name,
            beam: "b-1",
            ...(overrides.beamResult || {}),
          }),
        );
      }
      if (/^\/api\/sites\/[^/]+\/preview$/.test(url.pathname)) {
        seen.archives.push({ name, body });
        return send(
          202,
          job(overrides.previewKind || "preview", {
            site: name,
            url: `https://${name}.preview.example/x`,
            expires: "2026-12-31T00:00:00Z",
            live: !!overrides.previewLive,
          }),
        );
      }
      return send(404, { error: "Not here." });
    });
  });
  function origin() {
    return `http://127.0.0.1:${server.address().port}`;
  }
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () =>
      resolve({
        server,
        seen,
        origin,
        close: () => new Promise((r) => server.close(r)),
      }),
    ),
  );
}

function definition(origin) {
  return {
    waypoint: 1,
    identity: {
      name: "Stand-in host",
      machineName: "stand-in.example",
      owner: "HAX tests",
    },
    capabilities: {
      authenticate: { available: true, methods: ["oauth2-pkce"] },
      beam: { available: true, versioned: true },
      broadcast: { available: true },
      preview: { available: true },
      addresses: { available: true, modes: ["requested-name"] },
      takeDown: { available: true, level: "self-serve" },
    },
    limits: { siteBytes: 100000000 },
    dataLocation: ["US"],
    visitorTracking: { tracks: false },
    cost: "free",
    status: { health: `${origin}/health`, page: null },
    connect: {
      authorize: `${origin}/oauth/authorize`,
      token: `${origin}/oauth/token`,
      capabilities: `${origin}/api/capabilities`,
    },
    endpoints: {
      site: `${origin}/api/sites/{name}`,
      jobs: `${origin}/api/jobs/{id}`,
      beams: `${origin}/api/sites/{name}/beams`,
      broadcast: `${origin}/api/sites/{name}/broadcast`,
      preview: `${origin}/api/sites/{name}/preview`,
    },
  };
}

function deps(extra = {}) {
  return {
    request: wp.transportFor({
      safeFetch: () => {
        throw new Error("safeFetch is not used for this computer");
      },
      allowLocal: true,
    }),
    allowLocal: true,
    sleep: () => Promise.resolve(),
    onStep: () => {},
    openBrowser: (url) => fetch(url),
    // stands in for site:build-static: a one-page built site
    buildStatic: async (siteDir, out) => {
      fs.mkdirSync(out, { recursive: true });
      fs.writeFileSync(path.join(out, "site.json"), '{"items":[]}');
      fs.writeFileSync(path.join(out, "index.html"), "<p>hi</p>");
      fs.writeFileSync(path.join(out, ".hax-static-build"), "");
    },
    ...extra,
  };
}

function siteDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "hax-wp-site-"));
}

function tarNames(gz) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hax-wp-tar-"));
  const file = path.join(dir, "a.tar");
  fs.writeFileSync(file, zlib.gunzipSync(gz));
  const listed = spawnSync("tar", ["-tf", file], { encoding: "utf8" });
  fs.rmSync(dir, { recursive: true, force: true });
  return listed.stdout.trim().split("\n");
}

// ---- addresses and definitions ----------------------------------------------

test("addresses: https, or http only on this computer when allowed", () => {
  assert.equal(
    wp.definitionAddress("sites.example.edu"),
    "https://sites.example.edu/.well-known/waypoint.json",
  );
  assert.equal(
    wp.definitionAddress("https://make.example/api/waypoints/surge"),
    "https://make.example/api/waypoints/surge",
  );
  assert.equal(wp.definitionAddress("http://sites.example.edu"), null);
  assert.equal(wp.definitionAddress("http://localhost:8080"), null);
  assert.equal(
    wp.definitionAddress("http://localhost:8080", true),
    "http://localhost:8080/.well-known/waypoint.json",
  );
  assert.equal(wp.definitionAddress("http://10.0.0.5", true), null);
  assert.equal(wp.definitionAddress("https://u:p@sites.example.edu"), null);
  assert.equal(wp.definitionAddress("ftp://sites.example.edu"), null);
});

test("a definition naming an address off its own origin is refused", () => {
  const body = definition("https://sites.example.edu");
  body.endpoints.broadcast =
    "https://elsewhere.example/api/sites/{name}/broadcast";
  assert.throws(
    () =>
      wp.readDefinition(
        body,
        "https://sites.example.edu/.well-known/waypoint.json",
      ),
    (e) => e.code === "WAYPOINT_OFF_ORIGIN",
  );
  const insecure = definition("https://sites.example.edu");
  insecure.connect.token = "http://sites.example.edu/oauth/token";
  assert.throws(
    () =>
      wp.readDefinition(
        insecure,
        "https://sites.example.edu/.well-known/waypoint.json",
      ),
    (e) => e.code === "WAYPOINT_OFF_ORIGIN",
  );
});

test("adapters, other versions and preview-at-the-launch-address are refused", () => {
  const address = "https://sites.example.edu/.well-known/waypoint.json";
  assert.throws(
    () =>
      wp.readDefinition(
        { ...definition("https://sites.example.edu"), waypoint: 2 },
        address,
      ),
    (e) => e.code === "WAYPOINT_NOT_A_DEFINITION",
  );
  assert.throws(
    () =>
      wp.readDefinition(
        {
          ...definition("https://sites.example.edu"),
          kind: "adapter",
          adapter: "github",
        },
        address,
      ),
    (e) => e.code === "WAYPOINT_ADAPTER",
  );
  const same = definition("https://sites.example.edu");
  same.endpoints.preview = same.endpoints.broadcast;
  assert.throws(
    () => wp.readDefinition(same, address),
    (e) => e.code === "WAYPOINT_PREVIEW_IS_LIVE",
  );
});

test("site names follow Make's rule", () => {
  assert.equal(wp.cleanSiteName("my-course"), "my-course");
  assert.equal(wp.cleanSiteName("Bad Name"), null);
  assert.equal(wp.cleanSiteName("odl.aanda.psu.edu"), "odl.aanda.psu.edu");
  assert.equal(wp.suggestSiteName("My Course 101"), "my-course-101");
  assert.equal(
    wp.fillTemplate("/a/{name}/{id}", { name: "x y", id: "1" }),
    "/a/x%20y/1",
  );
});

// ---- trust lists ------------------------------------------------------------

function signedList(waypoint, { key, expires } = {}) {
  const pair = key || crypto.generateKeyPairSync("ed25519");
  const publicKey = pair.publicKey.export({ format: "jwk" }).x;
  const list = {
    trustList: 1,
    publisher: {
      name: "Example U",
      machineName: "example.edu",
      key: publicKey,
    },
    issued: "2026-12-01T00:00:00Z",
    expires: expires || "2099-01-01T00:00:00Z",
    entries: [
      {
        machineName: waypoint.machineName,
        definition: waypoint.source,
        sha256: wp.definitionHash(waypoint.definition),
      },
    ],
  };
  list.signature = crypto
    .sign(null, Buffer.from(wp.canonicalize(list), "utf8"), pair.privateKey)
    .toString("base64url");
  return { list, publicKey };
}

test("trust: certified only with the configured key, before expiry, for this exact definition", () => {
  const address = "https://sites.example.edu/.well-known/waypoint.json";
  const waypoint = wp.readDefinition(
    definition("https://sites.example.edu"),
    address,
  );
  const { list, publicKey } = signedList(waypoint);
  assert.deepEqual(wp.checkTrust(list, publicKey, waypoint), {
    certified: true,
    publisher: "Example U",
  });
  // a key only inside the list is not enough
  const other = crypto
    .generateKeyPairSync("ed25519")
    .publicKey.export({ format: "jwk" }).x;
  assert.equal(wp.checkTrust(list, other, waypoint).certified, false);
  assert.equal(wp.checkTrust(list, "", waypoint).certified, false);
  // a list signed by someone else, carrying that someone's key
  const forged = { ...list, publisher: { ...list.publisher, key: other } };
  assert.equal(wp.checkTrust(forged, publicKey, waypoint).certified, false);
  // expired
  const old = signedList(waypoint, { expires: "2020-01-01T00:00:00Z" });
  assert.equal(
    wp.checkTrust(old.list, old.publicKey, waypoint).certified,
    false,
  );
  // the definition changed after certification
  const changed = wp.readDefinition(
    { ...definition("https://sites.example.edu"), cost: "paid" },
    address,
  );
  assert.equal(wp.checkTrust(list, publicKey, changed).certified, false);
});

test("the spec's own signed example list certifies its example host", () => {
  // copies of waypoint-schema examples/trust-lists/example-org.json and
  // examples/definitions/sample-campus.json
  const fixtures = path.join(__dirname, "../fixtures/waypoint");
  const list = JSON.parse(
    fs.readFileSync(path.join(fixtures, "example-org.json"), "utf8"),
  );
  const body = JSON.parse(
    fs.readFileSync(path.join(fixtures, "sample-campus.json"), "utf8"),
  );
  const waypoint = wp.readDefinition(
    body,
    "https://sites.example.edu/.well-known/waypoint.json",
  );
  assert.deepEqual(
    wp.checkTrust(
      list,
      list.publisher.key,
      waypoint,
      Date.parse("2027-01-01T00:00:00Z"),
    ),
    { certified: true, publisher: "Example Organization" },
  );
  assert.equal(
    wp.checkTrust(
      list,
      list.publisher.key,
      waypoint,
      Date.parse("2028-01-01T00:00:00Z"),
    ).certified,
    false,
  );
});

test("trust hashing matches waypoint-schema's canonical JSON", () => {
  // RFC 8785: keys sorted by UTF-16 code units, $schema left out of the hash
  assert.equal(
    wp.canonicalize({ b: 1, a: [true, null, "x"] }),
    '{"a":[true,null,"x"],"b":1}',
  );
  assert.equal(
    wp.definitionHash({ $schema: "x", a: 1 }),
    crypto.createHash("sha256").update('{"a":1}').digest("hex"),
  );
});

// ---- the archive ------------------------------------------------------------

test("packFiles makes a gzipped tar with site.json at its root and skips the build marker", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hax-wp-pack-"));
  fs.writeFileSync(path.join(dir, "site.json"), "{}");
  fs.mkdirSync(path.join(dir, "pages", "a"), { recursive: true });
  fs.writeFileSync(path.join(dir, "pages", "a", "index.html"), "<p>a</p>");
  fs.writeFileSync(path.join(dir, ".hax-static-build"), "");
  fs.symlinkSync("/etc/passwd", path.join(dir, "link"));
  const packed = wp.packFiles(wp.collectFiles(dir));
  const names = tarNames(packed.body);
  assert.ok(names.includes("./site.json"));
  assert.ok(names.includes("./pages/a/index.html"));
  assert.ok(!names.some((n) => n.includes(".hax-static-build")));
  assert.ok(!names.some((n) => n.endsWith("link")));
  assert.equal(packed.files, 2);
  assert.throws(
    () => wp.packFiles([{ path: "index.html", bytes: Buffer.from("x") }]),
    (e) => e.code === "WAYPOINT_NO_SITE",
  );
  fs.rmSync(dir, { recursive: true, force: true });
});

// ---- the actions against the stand-in ---------------------------------------

test("site:waypoint reports what the place is and whether it answers", async () => {
  const host = await standIn();
  try {
    const report = await site.runWaypointAction(
      "site:waypoint",
      siteDir(),
      { waypoint: host.origin() },
      deps(),
    );
    assert.equal(report.name, "Stand-in host");
    assert.equal(report.up, true);
    assert.equal(report.hostRelease, "26.12.0");
    assert.equal(report.capabilities.broadcast, true);
    assert.equal(report.certified, false);
    assert.equal(report.waypoint, undefined);
    // nothing but the definition and health was asked
    assert.deepEqual(
      host.seen.requests.map((r) => r.path),
      ["/.well-known/waypoint.json", "/health"],
    );
  } finally {
    await host.close();
  }
});

test("site:launch sends the built site with a pass and an Idempotency-Key, and reports its address", async () => {
  const host = await standIn();
  try {
    const out = await site.runWaypointAction(
      "site:launch",
      siteDir(),
      { waypoint: host.origin(), token: TOKEN, waypointSite: "my-course" },
      deps(),
    );
    assert.equal(out.url, "https://my-course.sites.example/");
    assert.equal(out.site, "my-course");
    assert.equal(host.seen.archives.length, 1);
    assert.ok(
      host.seen.archives[0].key && host.seen.archives[0].key.length >= 20,
    );
    assert.ok(tarNames(host.seen.archives[0].body).includes("./site.json"));
    // the pass went only to calls that need it, never to the definition or health
    for (const r of host.seen.requests) {
      if (r.path === "/.well-known/waypoint.json" || r.path === "/health") {
        assert.equal(r.headers.authorization, undefined);
      }
    }
  } finally {
    await host.close();
  }
});

test("site:beam stores a copy and site:launch --beam launches it without sending the site again", async () => {
  const host = await standIn();
  try {
    const stored = await site.runWaypointAction(
      "site:beam",
      siteDir(),
      { waypoint: host.origin(), token: TOKEN, waypointSite: "my-course" },
      deps(),
    );
    assert.equal(stored.beam, "b-1");
    const launched = await site.runWaypointAction(
      "site:launch",
      siteDir(),
      {
        waypoint: host.origin(),
        token: TOKEN,
        waypointSite: "my-course",
        beam: "b-1",
      },
      deps({
        buildStatic: () => {
          throw new Error("must not build when launching a stored copy");
        },
      }),
    );
    assert.equal(host.seen.launchedBeam, "b-1");
    assert.equal(launched.files, null);
    assert.equal(host.seen.archives.length, 1);
  } finally {
    await host.close();
  }
});

test("storing a copy sets the name aside first where the host asks for that", async () => {
  const host = await standIn();
  try {
    const waypoint = await wp.describe(host.origin(), deps());
    const order = [];
    const request = async (url, options = {}) => {
      const where = new URL(url).pathname;
      order.push(`${options.method || "GET"} ${where}`);
      if (where === "/api/account") {
        return Response.json({ account: { sites: [] } });
      }
      if (where === "/api/sites" && options.method === "POST") {
        return Response.json(
          { job: { id: "r1", kind: "reserve", state: "done", result: {} } },
          { status: 202 },
        );
      }
      return deps().request(url, options);
    };
    waypoint.endpoints["connect.sites"] = `${host.origin()}/api/sites`;
    waypoint.endpoints["connect.account"] = `${host.origin()}/api/account`;
    const archive = wp.packFiles([
      { path: "site.json", bytes: Buffer.from("{}") },
    ]);
    const sent = await wp.sendSite(
      waypoint,
      TOKEN,
      {
        kind: "beam",
        name: "my-course",
        archive,
        sleep: () => Promise.resolve(),
      },
      { request },
    );
    assert.equal(sent.result.beam, "b-1");
    const reserved = order.indexOf("POST /api/sites");
    const stored = order.indexOf("POST /api/sites/my-course/beams");
    assert.ok(reserved !== -1 && stored > reserved, order.join("\n"));
  } finally {
    await host.close();
  }
});

test("site:preview refuses a job that went live or isn't a preview", async () => {
  for (const overrides of [
    { previewLive: true },
    { previewKind: "broadcast" },
  ]) {
    const host = await standIn(overrides);
    try {
      await assert.rejects(
        site.runWaypointAction(
          "site:preview",
          siteDir(),
          { waypoint: host.origin(), token: TOKEN, waypointSite: "my-course" },
          deps(),
        ),
        (e) => /WAYPOINT_(PREVIEW_WENT_LIVE|WRONG_KIND)/.test(e.code),
      );
    } finally {
      await host.close();
    }
  }
  const host = await standIn();
  try {
    const out = await site.runWaypointAction(
      "site:preview",
      siteDir(),
      { waypoint: host.origin(), token: TOKEN, waypointSite: "my-course" },
      deps(),
    );
    assert.equal(out.url, "https://my-course.preview.example/x");
    assert.equal(out.expires, "2026-12-31T00:00:00Z");
  } finally {
    await host.close();
  }
});

test("a site over the account's limit is not sent; a host that's down is not tried", async () => {
  const host = await standIn({ accountLimits: { siteBytes: 10 } });
  try {
    await assert.rejects(
      site.runWaypointAction(
        "site:launch",
        siteDir(),
        { waypoint: host.origin(), token: TOKEN, waypointSite: "my-course" },
        deps(),
      ),
      (e) => e.code === "WAYPOINT_TOO_BIG",
    );
    assert.equal(host.seen.archives.length, 0);
  } finally {
    await host.close();
  }
  const down = await standIn({ down: true });
  try {
    await assert.rejects(
      site.runWaypointAction(
        "site:launch",
        siteDir(),
        { waypoint: down.origin(), token: TOKEN },
        deps(),
      ),
      (e) => e.code === "WAYPOINT_DOWN",
    );
  } finally {
    await down.close();
  }
});

test("a trust list that doesn't vouch for the place stops a send, even with --y", async () => {
  const host = await standIn();
  try {
    const { publicKey } = signedList({
      machineName: "someone-else",
      source: "https://x.example/.well-known/waypoint.json",
      definition: {},
    });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hax-wp-list-"));
    const other = signedList({
      machineName: "someone-else",
      source: "https://x.example/.well-known/waypoint.json",
      definition: {},
    });
    fs.writeFileSync(path.join(dir, "list.json"), JSON.stringify(other.list));
    await assert.rejects(
      site.runWaypointAction(
        "site:launch",
        siteDir(),
        {
          waypoint: host.origin(),
          token: TOKEN,
          trustList: path.join(dir, "list.json"),
          trustKey: publicKey,
        },
        deps(),
      ),
      (e) => e.code === "WAYPOINT_NOT_CERTIFIED",
    );
    // --y (and --auto, which sets it) is yes to questions, not to trust
    await assert.rejects(
      site.runWaypointAction(
        "site:launch",
        siteDir(),
        {
          waypoint: host.origin(),
          token: TOKEN,
          trustList: path.join(dir, "list.json"),
          trustKey: publicKey,
          y: true,
          auto: true,
        },
        deps(),
      ),
      (e) => e.code === "WAYPOINT_NOT_CERTIFIED",
    );
    assert.equal(host.seen.archives.length, 0);
    // --allow-uncertified goes ahead, and always says why it isn't certified
    const warned = [];
    const out = await site.runWaypointAction(
      "site:launch",
      siteDir(),
      {
        waypoint: host.origin(),
        token: TOKEN,
        waypointSite: "my-course",
        trustList: path.join(dir, "list.json"),
        trustKey: publicKey,
        allowUncertified: true,
      },
      deps({ warn: (line) => warned.push(line) }),
    );
    assert.equal(host.seen.archives.length, 1);
    assert.equal(out.certified, false);
    assert.match(out.uncertifiedReason, /signature does not match/);
    assert.equal(warned.length, 1);
    assert.match(warned[0], /not certified/);
    assert.ok(warned[0].includes(out.uncertifiedReason));
    fs.rmSync(dir, { recursive: true, force: true });
  } finally {
    await host.close();
  }
});

test("without a pass and without a terminal, the CLI asks for --token instead of waiting", async () => {
  const host = await standIn();
  const saved = process.env.WAYPOINT_TOKEN;
  delete process.env.WAYPOINT_TOKEN;
  try {
    await assert.rejects(
      site.runWaypointAction(
        "site:launch",
        siteDir(),
        { waypoint: host.origin(), noInteraction: true },
        deps(),
      ),
      (e) => e.code === "WAYPOINT_NEEDS_TOKEN",
    );
  } finally {
    if (saved !== undefined) process.env.WAYPOINT_TOKEN = saved;
    await host.close();
  }
});

test("signing in: PKCE through a one-off 127.0.0.1 listener; a wrong state doesn't end the wait", async () => {
  const host = await standIn();
  try {
    const waypoint = await wp.describe(host.origin(), deps());
    let shown = "";
    const token = await wp.signIn(waypoint, {
      ...deps(),
      onWaiting: (url, port) => {
        shown = url;
        assert.equal(
          port,
          new URL(new URL(url).searchParams.get("redirect_uri")).port,
        );
      },
      openBrowser: async (url) => {
        const authorize = new URL(url);
        const back = new URL(authorize.searchParams.get("redirect_uri"));
        assert.equal(back.hostname, "127.0.0.1");
        // a stray request with another state is answered but ignored
        const stray = new URL(back.href);
        stray.searchParams.set("state", "not-ours");
        stray.searchParams.set("code", "x");
        assert.equal((await fetch(stray)).status, 400);
        // the real approval: the host redirects back with the code
        await fetch(url);
      },
    });
    assert.equal(token, TOKEN);
    assert.match(shown, /code_challenge_method=S256/);
  } finally {
    await host.close();
  }
});

test("--debug never logs a --token value", () => {
  const source = fs.readFileSync(
    path.join(__dirname, "../../src/create.js"),
    "utf8",
  );
  assert.match(source, /token: "\[redacted\]"/);
});

// ---- follow-up fixes to the client (after #223) -----------------------------

function withEnv(values, fn) {
  const saved = {};
  for (const key of Object.keys(values)) {
    saved[key] = process.env[key];
    if (values[key] === undefined) delete process.env[key];
    else process.env[key] = values[key];
  }
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const key of Object.keys(saved)) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
      }
    });
}

test("WAYPOINT_TOKEN is sent only to the origin WAYPOINT_TOKEN_ORIGIN names", async () => {
  const host = await standIn();
  try {
    for (const origin of [
      undefined,
      "https://elsewhere.example",
      `${host.origin()}/path`,
      `${host.origin()}?x=1`,
      "not an address",
    ]) {
      const warned = [];
      await withEnv(
        { WAYPOINT_TOKEN: TOKEN, WAYPOINT_TOKEN_ORIGIN: origin },
        () =>
          assert.rejects(
            site.runWaypointAction(
              "site:launch",
              siteDir(),
              {
                waypoint: host.origin(),
                waypointSite: "my-course",
                noInteraction: true,
              },
              deps({ warn: (line) => warned.push(line) }),
            ),
            (e) => e.code === "WAYPOINT_NEEDS_TOKEN",
          ),
      );
      assert.equal(warned.length, 1, String(origin));
      assert.match(warned[0], /WAYPOINT_TOKEN_ORIGIN/);
      assert.ok(!warned[0].includes(TOKEN));
    }
    assert.ok(host.seen.requests.every((r) => !r.headers.authorization));
    // the exact origin: used
    const warned = [];
    const out = await withEnv(
      { WAYPOINT_TOKEN: TOKEN, WAYPOINT_TOKEN_ORIGIN: host.origin() },
      () =>
        site.runWaypointAction(
          "site:launch",
          siteDir(),
          { waypoint: host.origin(), waypointSite: "my-course" },
          deps({ warn: (line) => warned.push(line) }),
        ),
    );
    assert.equal(out.url, "https://my-course.sites.example/");
    assert.equal(warned.length, 0);
    // written with a trailing slash or other case, it is the same origin
    for (const same of [`${host.origin()}/`, host.origin().toUpperCase()]) {
      const again = await withEnv(
        { WAYPOINT_TOKEN: TOKEN, WAYPOINT_TOKEN_ORIGIN: same },
        () =>
          site.runWaypointAction(
            "site:launch",
            siteDir(),
            { waypoint: host.origin(), waypointSite: "my-course" },
            deps({ warn: (line) => warned.push(line) }),
          ),
      );
      assert.equal(again.url, "https://my-course.sites.example/", same);
    }
    assert.equal(warned.length, 0);
    // an explicit --token is used as given, with no origin set
    const given = await withEnv(
      { WAYPOINT_TOKEN: "other", WAYPOINT_TOKEN_ORIGIN: undefined },
      () =>
        site.runWaypointAction(
          "site:launch",
          siteDir(),
          { waypoint: host.origin(), token: TOKEN, waypointSite: "my-course" },
          deps({ warn: (line) => warned.push(line) }),
        ),
    );
    assert.equal(given.url, "https://my-course.sites.example/");
    assert.equal(warned.length, 0);
  } finally {
    await host.close();
  }
});

const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const ADDRESS = "https://sites.example.edu/.well-known/waypoint.json";

test("control characters from the host are taken out before anything is shown", async () => {
  const evil = "\u001b]8;;https://x.example\u0007Evil\u001b[2J\tHost\u009b\r\n";
  assert.equal(wp.plainText(evil, 200), "]8;;https://x.exampleEvil[2J Host");
  assert.equal(
    wp.plainText("Ho\u202est\u200b\u2028Name\ufeff", 200),
    "HostName",
    "no invisible or direction-changing characters",
  );
  const body = definition("https://sites.example.edu");
  body.identity.name = evil;
  body.identity.owner = evil;
  body.bridge = { operator: evil };
  const waypoint = wp.readDefinition(body, ADDRESS);
  for (const value of [waypoint.name, waypoint.owner, waypoint.bridge]) {
    assert.ok(!CONTROL.test(value), JSON.stringify(value));
    assert.match(value, /Evil/);
  }
  // an error body
  await assert.rejects(
    wp.accountCapabilities(waypoint, TOKEN, {
      request: async () =>
        Response.json({ error: evil + "x".repeat(900) }, { status: 400 }),
    }),
    (e) =>
      !CONTROL.test(e.message) &&
      e.message.length <= 500 &&
      e.message.startsWith("]8;;"),
  );
  // the release health reports
  const up = await wp.health(waypoint, {
    request: async () => Response.json({ release: "26.12.0\u001b[2J" }),
  });
  assert.equal(up.release, "26.12.0[2J");
  // job steps, progress and the job's error
  const lines = [];
  const answers = [
    { job: { id: "j1", state: "working", progress: [evil + "p".repeat(300)] } },
    { job: { id: "j1", state: "failed", error: evil + "e".repeat(900) } },
  ];
  await assert.rejects(
    wp.followJob(
      waypoint,
      TOKEN,
      { id: "j1", state: "working", step: evil + "s".repeat(300) },
      {
        request: async () => Response.json(answers.shift()),
        onStep: (line) => lines.push(line),
        sleep: () => Promise.resolve(),
      },
    ),
    (e) =>
      e.code === "WAYPOINT_JOB_FAILED" &&
      !CONTROL.test(e.message) &&
      e.message.length <= 500,
  );
  assert.equal(lines.length, 2);
  for (const line of lines) {
    assert.ok(!CONTROL.test(line), JSON.stringify(line));
    assert.ok(line.length <= 140, String(line.length));
  }
  // the url and copy id a send reports
  const host = await standIn({
    broadcastResult: { url: "https://my-course.sites.example/\u001b[2J" },
    beamResult: { beam: "b-1\u001b[2J" },
  });
  try {
    const launched = await site.runWaypointAction(
      "site:launch",
      siteDir(),
      { waypoint: host.origin(), token: TOKEN, waypointSite: "my-course" },
      deps(),
    );
    assert.equal(launched.url, "https://my-course.sites.example/[2J");
    const stored = await site.runWaypointAction(
      "site:beam",
      siteDir(),
      { waypoint: host.origin(), token: TOKEN, waypointSite: "my-course" },
      deps(),
    );
    assert.equal(stored.beam, "b-1[2J");
  } finally {
    await host.close();
  }
});

test("https to this computer goes through safeFetch unless --allow-http-localhost", async () => {
  const called = [];
  const request = wp.transportFor({
    safeFetch: async (url, options) => {
      called.push([url, options.maxRedirects]);
      return Response.json({});
    },
  });
  await request("https://localhost:9/x");
  await request("https://site.localhost:9/x");
  await request("https://127.0.0.1:9/x");
  assert.deepEqual(called, [
    ["https://localhost:9/x", 0],
    ["https://site.localhost:9/x", 0],
    ["https://127.0.0.1:9/x", 0],
  ]);
});

test("the local path has safeFetch's timeout and size cap", async () => {
  const server = http.createServer((req, res) => {
    if (req.url === "/small") {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end('{"ok":true}');
    }
    if (req.url === "/length") {
      res.writeHead(200, { "content-length": "5000" });
      return res.end("x".repeat(5000));
    }
    if (req.url === "/chunked") {
      res.writeHead(200);
      res.write("x".repeat(800));
      return res.end("x".repeat(800));
    }
    if (req.url === "/empty") {
      res.writeHead(204);
      return res.end();
    }
    // /slow never answers
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const request = wp.transportFor({
    safeFetch: () => {
      throw new Error("not used here");
    },
    allowLocal: true,
    timeoutMs: 300,
    maxBytes: 1000,
  });
  try {
    assert.deepEqual(await (await request(`${origin}/small`)).json(), {
      ok: true,
    });
    assert.equal((await request(`${origin}/empty`)).status, 204);
    for (const where of ["/length", "/chunked"]) {
      await assert.rejects(
        request(`${origin}${where}`),
        (e) => e.code === "WAYPOINT_ANSWER_TOO_BIG",
      );
    }
    await assert.rejects(request(`${origin}/slow`));
  } finally {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
});

test("a filled address can't climb out of its path or leave the definition's origin", async () => {
  for (const value of [".", ".."]) {
    assert.throws(
      () => wp.fillTemplate("https://h.example/api/jobs/{id}", { id: value }),
      (e) => e.code === "WAYPOINT_BAD_VALUE",
    );
  }
  assert.equal(
    wp.fillTemplate("https://h.example/a/{id}", { id: "..." }),
    "https://h.example/a/...",
  );
  const waypoint = wp.readDefinition(
    definition("https://sites.example.edu"),
    ADDRESS,
  );
  const asked = [];
  const request = async (url) => {
    asked.push(url);
    return Response.json({ job: { id: "..", state: "working" } });
  };
  // a job id of ".." from the host is refused
  await assert.rejects(
    wp.followJob(
      waypoint,
      TOKEN,
      { id: "..", state: "working" },
      { request, sleep: () => Promise.resolve() },
    ),
    (e) => e.code === "WAYPOINT_BAD_VALUE",
  );
  // an address off the origin never reaches the transport
  waypoint.endpoints.jobs = "https://elsewhere.example/api/jobs/{id}";
  await assert.rejects(
    wp.followJob(
      waypoint,
      TOKEN,
      { id: "j1", state: "working" },
      { request, sleep: () => Promise.resolve() },
    ),
    (e) => e.code === "WAYPOINT_OFF_ORIGIN",
  );
  waypoint.endpoints["status.health"] = "https://elsewhere.example/health";
  assert.deepEqual(await wp.health(waypoint, { request }), { up: false });
  assert.deepEqual(asked, []);
});

test("the temp build is gone before the site is sent", async () => {
  const host = await standIn();
  try {
    let builtInto = "";
    let existedAtSend = null;
    const base = deps();
    await site.runWaypointAction(
      "site:launch",
      siteDir(),
      { waypoint: host.origin(), token: TOKEN, waypointSite: "my-course" },
      deps({
        buildStatic: async (dir, out) => {
          builtInto = path.dirname(out);
          return base.buildStatic(dir, out);
        },
        request: (url, options = {}) => {
          if (options.method === "POST" && /\/broadcast$/.test(url)) {
            existedAtSend = fs.existsSync(builtInto);
          }
          return base.request(url, options);
        },
      }),
    );
    assert.ok(builtInto);
    assert.equal(existedAtSend, false);
    assert.equal(fs.existsSync(builtInto), false);
  } finally {
    await host.close();
  }
});
