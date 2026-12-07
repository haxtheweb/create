// The HAX CLI's side of the Waypoint spec (https://github.com/haxtheweb/waypoint-schema,
// version 1; haxtheweb/issues#3422, #3465 Phase 5): read a Waypoint's
// definition, check it, connect, and send a site to store (beam), to preview
// or to launch. Make (haxcms-browser src/site/publish-waypoint.js) is the
// other client; the checks here are the same ones it makes, so a place that
// works from Make works from a terminal and the other way round.
//
// Nothing here is stored. A pass (access token) comes from --token,
// WAYPOINT_TOKEN, or a sign-in in the browser for this one command, and is
// gone when the command ends.
//
// Every network call goes through the `request` function a caller passes in
// (see transportFor): the CLI's own uses haxcms-nodejs safeFetch, so a test
// can stand in a fake Waypoint without touching the network.

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as http from "node:http";
import * as path from "node:path";
import * as zlib from "node:zlib";
import { t } from "./i18n.js";

export const WAYPOINT_SPEC = 1;
export const WELL_KNOWN = "/.well-known/waypoint.json";
// how long a host has to check and build a site, and a person to sign in
export const JOB_MS = 10 * 60 * 1000;
export const APPROVAL_MS = 10 * 60 * 1000;

export class WaypointError extends Error {
  constructor(message, code = "WAYPOINT") {
    super(message);
    this.code = code;
  }
}

// ---- addresses ------------------------------------------------------------

export function isLocalHostName(hostname) {
  const name = String(hostname || "").toLowerCase();
  return (
    name === "localhost" || name === "127.0.0.1" || /\.localhost$/.test(name)
  );
}

// Security (waypoint-client): https, or plain http only on this computer when
// the person asked for it (--allow-http-localhost); never a user name or
// password in the address.
export function usableUrl(value, allowLocal = false) {
  let url;
  try {
    url = new URL(String(value));
  } catch {
    return null;
  }
  if (url.username || url.password) {
    return null;
  }
  if (url.protocol === "https:") {
    return url;
  }
  if (url.protocol === "http:" && allowLocal && isLocalHostName(url.hostname)) {
    return url;
  }
  return null;
}

// Where a definition is read from: a host's bare address means its
// /.well-known/waypoint.json; an address with a path is the definition's own
// (a bridge serving several, like Make's /api/waypoints/surge).
export function definitionAddress(source, allowLocal = false) {
  let text = String(source || "").trim();
  if (!text) {
    return null;
  }
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    text = "https://" + text;
  }
  const url = usableUrl(text, allowLocal);
  if (!url) {
    return null;
  }
  if ((url.pathname === "/" || url.pathname === "") && !url.search) {
    return url.origin + WELL_KNOWN;
  }
  return url.origin + url.pathname;
}

// fill a spec endpoint template ({name}, {id}, {beam}); values are encoded
export function fillTemplate(template, values = {}) {
  return String(template).replace(/\{(name|id|beam)\}/g, (match, key) =>
    values[key] === undefined ? match : encodeURIComponent(String(values[key])),
  );
}

// a site name the way Make suggests one: lower case letters, digits, dashes
export function cleanSiteName(value) {
  const name = String(value || "")
    .trim()
    .toLowerCase();
  if (/^[a-z][a-z0-9-]{1,38}[a-z0-9]$/.test(name)) {
    return name;
  }
  // or a whole domain the person pointed at the host themselves
  if (name.length < 4 || name.length > 253) {
    return null;
  }
  const labels = name.split(".");
  if (labels.length < 2 || !/^[a-z]{2,63}$/.test(labels[labels.length - 1])) {
    return null;
  }
  return labels.every((label) =>
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label),
  )
    ? name
    : null;
}

export function suggestSiteName(value) {
  const suggested = String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^[^a-z]+/, "")
    .slice(0, 40)
    .replace(/-+$/, "");
  return cleanSiteName(suggested) || "my-site";
}

// ---- the definition -------------------------------------------------------

export function available(value) {
  return value === true || (!!value && value.available === true);
}

// Read a parsed definition into what the CLI uses. Throws when it isn't a
// native version 1 Waypoint, or when any address it names is off its origin
// or not https (plain http only on this computer, when allowed).
export function readDefinition(body, address, allowLocal = false) {
  const origin = new URL(address).origin;
  if (!body || typeof body !== "object" || body.waypoint !== WAYPOINT_SPEC) {
    throw new WaypointError(
      t("waypointNotDefinition", { origin, spec: WAYPOINT_SPEC }),
      "WAYPOINT_NOT_A_DEFINITION",
    );
  }
  if (body.kind === "adapter") {
    throw new WaypointError(
      t("waypointAdapter", { origin }),
      "WAYPOINT_ADAPTER",
    );
  }
  const identity = body.identity || {};
  const text = (value, max) =>
    typeof value === "string" ? value.trim().slice(0, max) : "";
  const name = text(identity.name, 60) || new URL(origin).hostname;
  const can = body.capabilities || {};
  const endpoints = {};
  const groups = [
    ["connect", body.connect],
    ["status", body.status],
    ["endpoints", body.endpoints],
  ];
  // Security (waypoint-client): every address a definition lists is on the
  // definition's own origin, so a pass or a site is never sent elsewhere.
  for (const [group, values] of groups) {
    if (!values || typeof values !== "object") {
      continue;
    }
    for (const [key, value] of Object.entries(values)) {
      if (value === null || value === undefined) {
        continue;
      }
      if (group === "status" && key === "page") {
        continue; // a status page is a link for people, never called
      }
      const url = usableUrl(
        fillTemplate(value, { name: "name", id: "id", beam: "beam" }),
        allowLocal,
      );
      if (!url || url.origin !== origin) {
        throw new WaypointError(
          t("waypointOffOrigin", { name, field: `${group}.${key}` }),
          "WAYPOINT_OFF_ORIGIN",
        );
      }
      endpoints[group === "endpoints" ? key : `${group}.${key}`] =
        String(value);
    }
  }
  if (!endpoints["status.health"]) {
    throw new WaypointError(
      t("waypointNoHealth", { name }),
      "WAYPOINT_NO_HEALTH",
    );
  }
  if (!endpoints.jobs) {
    throw new WaypointError(t("waypointNoJobs", { name }), "WAYPOINT_NO_JOBS");
  }
  const capabilities = {
    authenticate: available(can.authenticate),
    methods:
      can.authenticate && Array.isArray(can.authenticate.methods)
        ? can.authenticate.methods.map(String)
        : [],
    beam: available(can.beam),
    beamVersioned: !!(can.beam && can.beam.versioned),
    broadcast: available(can.broadcast),
    preview: available(can.preview) && !!endpoints.preview,
    privateBroadcast: available(can.privateBroadcast),
    liveRuntime: available(can.liveRuntime),
    runtimes:
      can.liveRuntime && Array.isArray(can.liveRuntime.runtimes)
        ? can.liveRuntime.runtimes.map(String)
        : [],
    addresses:
      can.addresses && Array.isArray(can.addresses.modes)
        ? can.addresses.modes.map(String)
        : [],
    takeDown:
      can.takeDown && typeof can.takeDown === "object"
        ? text(can.takeDown.level, 20)
        : "",
  };
  // a preview address that is the launch address would put a preview live
  if (
    endpoints.preview &&
    endpoints.broadcast &&
    new URL(fillTemplate(endpoints.preview, { name: "n" })).href ===
      new URL(fillTemplate(endpoints.broadcast, { name: "n" })).href
  ) {
    throw new WaypointError(
      t("waypointPreviewIsLaunch", { name }),
      "WAYPOINT_PREVIEW_IS_LIVE",
    );
  }
  return {
    name,
    machineName: text(identity.machineName, 253),
    owner: text(identity.owner, 120),
    bridge:
      body.bridge && typeof body.bridge === "object"
        ? text(body.bridge.operator, 120)
        : "",
    source: address,
    origin,
    definition: body,
    endpoints,
    capabilities,
    limits: body.limits && typeof body.limits === "object" ? body.limits : {},
    cost: text(body.cost, 30),
    dataLocation: Array.isArray(body.dataLocation)
      ? body.dataLocation.map(String)
      : [],
    tracks: !!(body.visitorTracking && body.visitorTracking.tracks),
    isolated:
      body.build && typeof body.build.isolated === "boolean"
        ? body.build.isolated
        : null,
  };
}

// ---- trust lists (RFC 8785 canonical JSON, Ed25519) -----------------------
// Same canonicalization and hashing as waypoint-schema scripts/canonical.mjs.

export function canonicalize(value) {
  if (value === null || typeof value !== "object") {
    if (typeof value === "number" && !Number.isFinite(value)) {
      throw new TypeError("JSON numbers must be finite");
    }
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return "[" + value.map(canonicalize).join(",") + "]";
  }
  const keys = Object.keys(value).sort();
  return (
    "{" +
    keys
      .map((key) => JSON.stringify(key) + ":" + canonicalize(value[key]))
      .join(",") +
    "}"
  );
}

export function definitionHash(definition) {
  // eslint-disable-next-line no-unused-vars
  const { $schema, ...rest } = definition;
  return crypto
    .createHash("sha256")
    .update(canonicalize(rest), "utf8")
    .digest("hex");
}

// Security (waypoint-client): a trust list counts only when its signature
// checks out with the key the person gave (--trust-key), never only the key
// inside the list, and not after it expires; a definition is certified only
// when the list names its machine name, its address and its exact hash.
// Returns { certified: true, publisher } or { certified: false, reason }.
export function checkTrust(list, configuredKey, waypoint, now = Date.now()) {
  if (
    !list ||
    typeof list !== "object" ||
    list.trustList !== 1 ||
    !list.publisher ||
    !Array.isArray(list.entries)
  ) {
    return { certified: false, reason: t("waypointTrustUnreadable") };
  }
  const key = String(configuredKey || "").trim();
  if (!key) {
    return {
      certified: false,
      reason: t("waypointTrustNeedsKey"),
    };
  }
  let verified = false;
  try {
    // eslint-disable-next-line no-unused-vars
    const { signature, $schema, ...rest } = list;
    const publicKey = crypto.createPublicKey({
      key: { kty: "OKP", crv: "Ed25519", x: key },
      format: "jwk",
    });
    verified = crypto.verify(
      null,
      Buffer.from(canonicalize(rest), "utf8"),
      publicKey,
      Buffer.from(String(list.signature || ""), "base64url"),
    );
  } catch {
    verified = false;
  }
  if (!verified) {
    return {
      certified: false,
      reason: t("waypointTrustBadSignature"),
    };
  }
  // expires is optional in the trust list schema; when given, it ends trust
  if (list.expires !== undefined) {
    const expires = Date.parse(list.expires);
    if (!Number.isFinite(expires) || expires <= now) {
      return { certified: false, reason: t("waypointTrustExpired") };
    }
  }
  const publisher = String(list.publisher.name || "the list's publisher");
  const entry = list.entries.find(
    (item) => item && item.machineName === waypoint.machineName,
  );
  if (!entry) {
    return {
      certified: false,
      reason: t("waypointTrustNotListed", {
        publisher,
        waypoint: waypoint.machineName || waypoint.origin,
      }),
    };
  }
  if (entry.definition !== waypoint.source) {
    return {
      certified: false,
      reason: t("waypointTrustOtherAddress", {
        publisher,
        address: String(entry.definition),
      }),
    };
  }
  if (entry.sha256 !== definitionHash(waypoint.definition)) {
    return {
      certified: false,
      reason: t("waypointTrustChanged", { name: waypoint.name, publisher }),
    };
  }
  return { certified: true, publisher };
}

// ---- releases ------------------------------------------------------------

// year.month.patch releases (26.12.0); negative when a is older than b
export function compareRelease(a, b) {
  const parts = (value) =>
    String(value || "")
      .split(".")
      .map((part) => parseInt(part, 10) || 0);
  const left = parts(a);
  const right = parts(b);
  for (let i = 0; i < 3; i++) {
    if ((left[i] || 0) !== (right[i] || 0)) {
      return (left[i] || 0) - (right[i] || 0);
    }
  }
  return 0;
}

// ---- the site archive -----------------------------------------------------

const encoder = new TextEncoder();

function writeField(block, offset, length, value) {
  const bytes = encoder.encode(value);
  if (bytes.length > length) {
    throw new WaypointError(t("waypointPathTooLong", { path: value }));
  }
  block.set(bytes, offset);
}

function writeOctal(block, offset, length, value) {
  writeField(
    block,
    offset,
    length - 1,
    Math.floor(value)
      .toString(8)
      .padStart(length - 1, "0"),
  );
}

// ustar keeps names up to 100 bytes, or 255 split as prefix (155) / name (100)
function splitName(name) {
  if (encoder.encode(name).length <= 100) {
    return { prefix: "", name };
  }
  for (let i = name.length - 1; i > 0; i--) {
    if (name.charAt(i) !== "/") {
      continue;
    }
    const prefix = name.slice(0, i);
    const rest = name.slice(i + 1);
    if (
      rest.length > 0 &&
      encoder.encode(prefix).length <= 155 &&
      encoder.encode(rest).length <= 100
    ) {
      return { prefix, name: rest };
    }
  }
  throw new WaypointError(t("waypointPathTooLong", { path: name }));
}

function tarHeader(name, size, type, mtime) {
  const block = new Uint8Array(512);
  const split = splitName(name);
  writeField(block, 0, 100, split.name);
  writeOctal(block, 100, 8, type === "5" ? 0o755 : 0o644);
  writeOctal(block, 108, 8, 0);
  writeOctal(block, 116, 8, 0);
  writeOctal(block, 124, 12, size);
  writeOctal(block, 136, 12, mtime);
  block.fill(0x20, 148, 156);
  block[156] = type.charCodeAt(0);
  writeField(block, 257, 6, "ustar");
  writeField(block, 263, 2, "00");
  writeField(block, 345, 155, split.prefix);
  let sum = 0;
  for (let i = 0; i < 512; i++) {
    sum += block[i];
  }
  writeField(block, 148, 7, sum.toString(8).padStart(6, "0") + "\0");
  return block;
}

// the regular files under dir (symlinks and the static build's marker left
// out), sorted, as [{ path, bytes }]
export function collectFiles(dir) {
  const files = [];
  function walk(folder, prefix) {
    for (const entry of fs.readdirSync(folder).sort()) {
      const relative = prefix ? `${prefix}/${entry}` : entry;
      if (relative === ".hax-static-build") {
        continue;
      }
      const full = path.join(folder, entry);
      const stat = fs.lstatSync(full);
      if (stat.isDirectory()) {
        walk(full, relative);
      } else if (stat.isFile()) {
        files.push({ path: relative, bytes: fs.readFileSync(full) });
      }
    }
  }
  walk(dir, "");
  return files;
}

// A site archive (gzipped ustar, entries under "./", the layout
// `tar czf - -C <site> .` makes) of files [{ path, bytes }]. The spec needs
// site.json at its root.
export function packFiles(files, mtimeSeconds) {
  if (!files.some((file) => file.path === "site.json")) {
    throw new WaypointError(t("waypointNoSiteJson"), "WAYPOINT_NO_SITE");
  }
  const mtime =
    typeof mtimeSeconds === "number"
      ? mtimeSeconds
      : Math.floor(Date.now() / 1000);
  const chunks = [tarHeader("./", 0, "5", mtime)];
  const folders = new Set();
  for (const file of files) {
    const parts = file.path.split("/");
    for (let i = 1; i < parts.length; i++) {
      const folder = parts.slice(0, i).join("/");
      if (!folders.has(folder)) {
        folders.add(folder);
        chunks.push(tarHeader(`./${folder}/`, 0, "5", mtime));
      }
    }
    const bytes = new Uint8Array(file.bytes);
    chunks.push(tarHeader(`./${file.path}`, bytes.length, "0", mtime));
    chunks.push(bytes);
    const padding = (512 - (bytes.length % 512)) % 512;
    if (padding) {
      chunks.push(new Uint8Array(padding));
    }
  }
  chunks.push(new Uint8Array(1024));
  return {
    files: files.length,
    body: zlib.gzipSync(Buffer.concat(chunks.map((c) => Buffer.from(c)))),
  };
}

// ---- talking to a Waypoint ------------------------------------------------

// Security (waypoint-client): the CLI's own transport. Every call goes through
// haxcms-nodejs safeFetch (ssrf-guarded-fetch) with redirects off, so a pass is
// never carried to another address; plain fetch only for an address on this
// computer when the person allowed it.
export function transportFor({ safeFetch, allowLocal = false, timeoutMs }) {
  return async function request(url, options = {}) {
    const parsed = usableUrl(url, allowLocal);
    if (!parsed) {
      throw new WaypointError(
        t("waypointHttpsOnly", { url: String(url) }),
        "WAYPOINT_INSECURE",
      );
    }
    const settings = {
      method: options.method || "GET",
      headers: options.headers || {},
      body: options.body,
    };
    if (parsed.protocol === "http:" || isLocalHostName(parsed.hostname)) {
      // only reachable when allowLocal (usableUrl refused it otherwise)
      return fetch(parsed.href, { ...settings, redirect: "manual" });
    }
    return safeFetch(parsed.href, {
      ...settings,
      maxRedirects: 0,
      timeoutMs: timeoutMs || 60000,
    });
  };
}

async function readJson(response, fallback) {
  let body = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  if (!response.ok) {
    const reason =
      body && typeof body.error === "string" && body.error.trim()
        ? body.error.trim().slice(0, 300)
        : `${fallback} (${response.status})`;
    const error = new WaypointError(reason, "WAYPOINT_HTTP");
    error.status = response.status;
    throw error;
  }
  if (body === null || typeof body !== "object") {
    throw new WaypointError(t("waypointNotJson", { what: fallback }));
  }
  return body;
}

export async function describe(source, { request, allowLocal = false }) {
  const address = definitionAddress(source, allowLocal);
  if (!address) {
    throw new WaypointError(
      t(allowLocal ? "waypointBadAddress" : "waypointBadAddressLocalHint", {
        source: String(source),
      }),
      "WAYPOINT_BAD_ADDRESS",
    );
  }
  let response;
  try {
    response = await request(address);
  } catch (e) {
    if (e instanceof WaypointError) {
      throw e;
    }
    throw new WaypointError(
      t("waypointUnreachable", {
        origin: new URL(address).origin,
        reason: e.message,
      }),
      "WAYPOINT_UNREACHABLE",
    );
  }
  const body = await readJson(
    response,
    t("waypointNoDefinitionAnswer", { origin: new URL(address).origin }),
  );
  return readDefinition(body, address, allowLocal);
}

// { up, release }: up is false when the health address isn't answering 200
export async function health(waypoint, { request }) {
  try {
    const response = await request(waypoint.endpoints["status.health"]);
    let body = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    return {
      up: response.ok,
      release:
        body && typeof body.release === "string" ? body.release : undefined,
    };
  } catch {
    return { up: false };
  }
}

function bearer(token) {
  return { authorization: `Bearer ${token}` };
}

// what this account can do now; fields left out keep the definition's
export async function accountCapabilities(waypoint, token, { request }) {
  if (!waypoint.endpoints["connect.capabilities"]) {
    return null;
  }
  return readJson(
    await request(waypoint.endpoints["connect.capabilities"], {
      headers: bearer(token),
    }),
    t("waypointNoAccountCapabilities", { name: waypoint.name }),
  );
}

// Follow a job until it is done, failed or cancelled. onStep gets each new
// plain-language line the host reports.
export async function followJob(
  waypoint,
  token,
  job,
  { request, onStep = () => {}, sleep, timeoutMs = JOB_MS },
) {
  const wait = sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const until = Date.now() + timeoutMs;
  let current = job;
  let said = "";
  const stateOf = (item) => String((item && item.state) || "");
  while (/^(queued|working)$/.test(stateOf(current))) {
    const progress = Array.isArray(current.progress) ? current.progress : [];
    const line =
      (typeof current.step === "string" && current.step) ||
      (progress.length ? String(progress[progress.length - 1]) : "") ||
      (stateOf(current) === "queued" ? t("waypointJobQueued") : "");
    if (line && line !== said) {
      said = line;
      onStep(line, current);
    }
    if (Date.now() > until) {
      throw new WaypointError(
        t("waypointJobTimeout", {
          name: waypoint.name,
          id: String(current.id),
        }),
        "WAYPOINT_JOB_TIMEOUT",
      );
    }
    await wait(1500);
    const told = await readJson(
      await request(fillTemplate(waypoint.endpoints.jobs, { id: current.id }), {
        headers: bearer(token),
      }),
      t("waypointJobUnknown", { name: waypoint.name, id: String(current.id) }),
    );
    current = told.job;
  }
  if (stateOf(current) === "cancelled") {
    throw new WaypointError(t("waypointJobCancelled"), "WAYPOINT_CANCELLED");
  }
  if (stateOf(current) !== "done") {
    throw new WaypointError(
      String(
        (current && current.error) ||
          t("waypointJobFailed", { name: waypoint.name }),
      ),
      "WAYPOINT_JOB_FAILED",
    );
  }
  return current;
}

function idempotencyKey() {
  return crypto.randomBytes(18).toString("base64url");
}

// The kinds a site can be sent as, and what each needs from the definition.
export const SEND_KINDS = {
  beam: { capability: "beam", endpoint: "beams", cannot: "waypointCannotBeam" },
  preview: {
    capability: "preview",
    endpoint: "preview",
    cannot: "waypointCannotPreview",
  },
  broadcast: {
    capability: "broadcast",
    endpoint: "broadcast",
    cannot: "waypointCannotLaunch",
  },
};

/**
 * Send a site to a Waypoint: kind is beam (store a copy), preview or
 * broadcast (launch). Either archive ({ files, body }) or beamId (launch or
 * preview a copy already stored there) is given.
 * Returns { job, result }.
 */
export async function sendSite(
  waypoint,
  token,
  { kind, name, archive, beamId, onStep, sleep, timeoutMs },
  { request },
) {
  const plan = SEND_KINDS[kind];
  if (!plan) {
    throw new WaypointError(t("waypointUnknownKind", { kind: String(kind) }));
  }
  if (!waypoint.capabilities[plan.capability]) {
    throw new WaypointError(
      t(plan.cannot, { name: waypoint.name }),
      "WAYPOINT_CANNOT",
    );
  }
  if (!waypoint.endpoints[plan.endpoint]) {
    throw new WaypointError(
      t(plan.cannot, { name: waypoint.name }),
      "WAYPOINT_CANNOT",
    );
  }
  if (beamId && kind === "beam") {
    throw new WaypointError(t("waypointBeamTwice"));
  }
  const up = await health(waypoint, { request });
  if (!up.up) {
    throw new WaypointError(
      t("waypointDown", { name: waypoint.name }),
      "WAYPOINT_DOWN",
    );
  }
  // the account's own limits replace the baseline anyone gets
  const account = await accountCapabilities(waypoint, token, { request });
  const limits = {
    ...waypoint.limits,
    ...((account && account.limits) || {}),
  };
  if (archive) {
    const siteBytes = Number(limits.siteBytes);
    if (siteBytes && archive.body.length > siteBytes) {
      throw new WaypointError(
        t(account ? "waypointTooBigAccount" : "waypointTooBig", {
          size: archive.body.length,
          limit: siteBytes,
          name: waypoint.name,
        }),
        "WAYPOINT_TOO_BIG",
      );
    }
  }
  // set the name aside first where the host asks for that and the account
  // doesn't have it yet (account and sites are both optional in the spec);
  // storing a copy under a name needs it as much as launching does
  if (waypoint.endpoints["connect.sites"]) {
    let have = [];
    if (waypoint.endpoints["connect.account"]) {
      const mine = await readJson(
        await request(waypoint.endpoints["connect.account"], {
          headers: bearer(token),
        }),
        t("waypointNoAccount", { name: waypoint.name }),
      );
      have =
        mine.account && Array.isArray(mine.account.sites)
          ? mine.account.sites
          : [];
    }
    if (!have.some((item) => item && item.name === name)) {
      const reserving = await readJson(
        await request(waypoint.endpoints["connect.sites"], {
          method: "POST",
          headers: { ...bearer(token), "content-type": "application/json" },
          body: JSON.stringify({ name }),
        }),
        t("waypointCouldNotReserve", { name: waypoint.name, site: name }),
      );
      await followJob(waypoint, token, reserving.job, {
        request,
        onStep,
        sleep,
        timeoutMs,
      });
    }
  }
  const headers = { ...bearer(token), "idempotency-key": idempotencyKey() };
  let body;
  if (beamId) {
    headers["content-type"] = "application/json";
    body = JSON.stringify({ beam: String(beamId) });
  } else {
    headers["content-type"] = "application/gzip";
    body = archive.body;
  }
  const sent = await readJson(
    await request(fillTemplate(waypoint.endpoints[plan.endpoint], { name }), {
      method: "POST",
      headers,
      body,
    }),
    t("waypointNotTaken", { name: waypoint.name }),
  );
  const done = await followJob(waypoint, token, sent.job, {
    request,
    onStep,
    sleep,
    timeoutMs,
  });
  // a job of another kind than asked for is not taken as this one
  if (typeof done.kind === "string" && done.kind !== kind) {
    throw new WaypointError(
      t("waypointWrongKind", {
        name: waypoint.name,
        got: done.kind,
        kind,
      }),
      "WAYPOINT_WRONG_KIND",
    );
  }
  const result =
    done.result && typeof done.result === "object" ? done.result : {};
  if (kind === "preview") {
    if (done.kind !== "preview") {
      throw new WaypointError(
        t("waypointNotPreview", { name: waypoint.name }),
        "WAYPOINT_WRONG_KIND",
      );
    }
    if (result.live === true) {
      throw new WaypointError(
        t("waypointPreviewWentLive", { name: waypoint.name }),
        "WAYPOINT_PREVIEW_WENT_LIVE",
      );
    }
  }
  return { job: done, result, release: up.release };
}

// the live address of a launched site, from the job or the site's own answer
export async function siteAddress(waypoint, token, name, result, { request }) {
  if (result && typeof result.url === "string" && result.url) {
    return result.url;
  }
  if (!waypoint.endpoints.site) {
    return "";
  }
  const live = await readJson(
    await request(fillTemplate(waypoint.endpoints.site, { name }), {
      headers: bearer(token),
    }),
    t("waypointNoSiteAddress", { name: waypoint.name }),
  );
  return String((live.site && live.site.url) || "");
}

// ---- signing in from a terminal (authorization code + PKCE) --------------

// Security (waypoint-client): the sign-in comes back to a one-off listener on
// 127.0.0.1 (never another interface), which takes one request on its own
// path whose state matches, then closes. The code is exchanged once and the
// pass returned to the caller, never written anywhere.
export async function signIn(
  waypoint,
  { request, openBrowser, onWaiting = () => {}, timeoutMs = APPROVAL_MS },
) {
  const methods = waypoint.capabilities.methods;
  if (
    !waypoint.capabilities.authenticate ||
    methods.indexOf("oauth2-pkce") === -1 ||
    !waypoint.endpoints["connect.authorize"] ||
    !waypoint.endpoints["connect.token"]
  ) {
    throw new WaypointError(
      t("waypointNoSignIn", { name: waypoint.name }),
      "WAYPOINT_NO_SIGN_IN",
    );
  }
  const state = crypto.randomBytes(18).toString("base64url");
  const verifier = crypto.randomBytes(36).toString("base64url");
  const challenge = crypto
    .createHash("sha256")
    .update(verifier)
    .digest("base64url");
  const callbackPath = `/hax-waypoint-${crypto.randomBytes(8).toString("hex")}`;
  let redirectUri = "";
  const code = await new Promise((resolve, reject) => {
    let settled = false;
    const server = http.createServer((req, res) => {
      const url = new URL(req.url, "http://127.0.0.1");
      if (req.method !== "GET" || url.pathname !== callbackPath) {
        res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
        res.end(t("waypointCallbackNotFound"));
        return;
      }
      const ok = url.searchParams.get("state") === state;
      const error = url.searchParams.get("error");
      const given = url.searchParams.get("code");
      res.writeHead(ok && given && !error ? 200 : 400, {
        "content-type": "text/plain; charset=utf-8",
        "cache-control": "no-store",
      });
      res.end(
        ok && given && !error
          ? t("waypointCallbackConnected")
          : t("waypointCallbackNotConnected"),
      );
      if (!ok) {
        return; // a request without our state doesn't end the wait
      }
      finish(
        error || !given
          ? new WaypointError(
              error === "access_denied"
                ? t("waypointDeclined", { name: waypoint.name })
                : t("waypointNotAllowed", {
                    name: waypoint.name,
                    reason: error || "no code",
                  }),
              "WAYPOINT_DECLINED",
            )
          : null,
        given,
      );
    });
    const timer = setTimeout(
      () =>
        finish(
          new WaypointError(
            t("waypointSignInTimeout", { name: waypoint.name }),
            "WAYPOINT_SIGN_IN_TIMEOUT",
          ),
        ),
      timeoutMs,
    );
    function finish(error, value) {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      server.close();
      if (error) {
        reject(error);
      } else {
        resolve(value);
      }
    }
    server.on("error", (e) => finish(e));
    server.listen(0, "127.0.0.1", async () => {
      redirectUri = `http://127.0.0.1:${server.address().port}${callbackPath}`;
      const authorize = new URL(waypoint.endpoints["connect.authorize"]);
      authorize.searchParams.set("response_type", "code");
      authorize.searchParams.set("redirect_uri", redirectUri);
      authorize.searchParams.set("code_challenge", challenge);
      authorize.searchParams.set("code_challenge_method", "S256");
      authorize.searchParams.set("state", state);
      onWaiting(authorize.href);
      try {
        await openBrowser(authorize.href);
      } catch {
        // the address was shown; they can open it by hand
      }
    });
  });
  const granted = await readJson(
    await request(waypoint.endpoints["connect.token"], {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        grant_type: "authorization_code",
        code,
        code_verifier: verifier,
        redirect_uri: redirectUri,
      }),
    }),
    t("waypointSignInRefused", { name: waypoint.name }),
  );
  if (typeof granted.access_token !== "string" || !granted.access_token) {
    throw new WaypointError(
      t("waypointSignInRefused", { name: waypoint.name }),
      "WAYPOINT_DECLINED",
    );
  }
  return granted.access_token;
}
