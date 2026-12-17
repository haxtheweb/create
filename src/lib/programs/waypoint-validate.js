import * as fs from "node:fs";
import * as path from "node:path";
import * as p from "@clack/prompts";
import color from "picocolors";
import { writeData } from "../logging.js";
import { t } from "../i18n.js";
import {
  loadSchemaSet,
  schemaValidator,
  schemaProblems,
} from "../json-schema.js";
import { readDefinition, WaypointError } from "../waypoint.js";

// `hax waypoint validate`: check a Waypoint definition (/.well-known/waypoint.json) or a Waypoint supplier file
// (/.well-known/waypoint-supplier.json) against waypoint-schema (https://github.com/haxtheweb/waypoint-schema,
// version 1). Three layers, each only when the one before passed:
//   schema    the JSON schema, as waypoint-schema's own scripts/validate.mjs runs it
//   supplier  the rules a schema can't say (SPEC.md, Waypoint suppliers): unique ids, every URL on one origin, one
//             sign-in for all its Waypoints
//   client    what the HAX CLI checks before it connects (src/lib/waypoint.js readDefinition, the same checks Make
//             makes): https (plain http only on this computer, with --allow-http-localhost), every address on the
//             definition's own origin, a health check and a jobs address, a preview address that isn't the launch one
// Files are read as data; nothing is fetched. It takes no URL and has no live mode: trust lists come once trust list v2
// (haxtheweb/kit-schema#8, haxtheweb/waypoint-schema#15) is merged.

const SCHEMA_FILES = ["waypoint.schema.json", "waypoint-supplier.schema.json"];

/**
 * @description Actions available for the waypoint command
 */
export function waypointActions() {
  return [{ value: "validate", label: t("waypointActionValidate") }];
}

let loaded = null;
function schemas() {
  if (!loaded) {
    const set = loadSchemaSet(
      "@haxtheweb/waypoint-schema",
      SCHEMA_FILES,
      "waypoint-schema",
    );
    loaded = { ...set, ajv: schemaValidator(set.schemas) };
  }
  return loaded;
}

// The URLs a definition says to call (connect, status, endpoints), which must all share one origin.
const calledUrls = (definition) =>
  ["connect", "status", "endpoints"].flatMap((key) =>
    Object.entries((definition && definition[key]) || {})
      // a status page is a link for people, never called
      .filter(
        ([k, v]) =>
          typeof v === "string" && !(key === "status" && k === "page"),
      )
      .map(([, v]) => v),
  );
const originOf = (url) => {
  try {
    return new URL(String(url).replace(/[{}]/g, "")).origin;
  } catch {
    return null;
  }
};

/**
 * @description Supplier rules a JSON schema can't express (waypoint-schema scripts/validate.mjs supplierProblems).
 * @returns {string[]}
 */
export function supplierProblems(supplier) {
  const problems = [];
  const ids = new Set();
  const origins = new Set();
  const signIns = new Set();
  for (const { id, definition } of supplier.waypoints) {
    if (ids.has(id)) problems.push(t("waypointValidateDuplicateId", { id }));
    ids.add(id);
    for (const url of calledUrls(definition)) origins.add(originOf(url));
    const methods =
      definition.capabilities &&
      definition.capabilities.authenticate &&
      definition.capabilities.authenticate.methods;
    if (Array.isArray(methods) && methods.includes("oauth2-pkce")) {
      const c = definition.connect || {};
      signIns.add(`${c.authorize} ${c.token}`);
    }
  }
  if (origins.size > 1)
    problems.push(
      t("waypointValidateOrigins", { origins: [...origins].join(", ") }),
    );
  if (signIns.size > 1) problems.push(t("waypointValidateSignIns"));
  return problems;
}

/**
 * @description What the HAX CLI would say before connecting to one native definition, or null when it would connect.
 */
function clientProblem(definition, allowLocal) {
  if (definition.kind === "adapter") return null;
  const origin = originOf(
    definition.status && definition.status.health
      ? definition.status.health
      : calledUrls(definition)[0],
  );
  if (!origin || origin === "null") return t("waypointValidateNoOrigin");
  try {
    readDefinition(
      definition,
      `${origin}/.well-known/waypoint.json`,
      allowLocal,
    );
    return null;
  } catch (e) {
    if (e instanceof WaypointError) return e.message;
    throw e;
  }
}

/**
 * @description Check one parsed file.
 * @param value the parsed JSON
 * @param options {allowLocal}
 * @returns {{kind: string|null, errors: string[]}}
 */
export function checkWaypointFile(value, { allowLocal = false } = {}) {
  const { ajv, schemas: set } = schemas();
  const isObject = value && typeof value === "object" && !Array.isArray(value);
  const kind = !isObject
    ? null
    : Object.hasOwn(value, "waypointSupplier")
      ? "supplier"
      : Object.hasOwn(value, "waypoint")
        ? "definition"
        : null;
  if (!kind) return { kind, errors: [t("waypointValidateUnknownKind")] };
  const schema =
    set[
      kind === "supplier"
        ? "waypoint-supplier.schema.json"
        : "waypoint.schema.json"
    ];
  const errors = schemaProblems(ajv, schema, value);
  if (errors.length) return { kind, errors };
  if (kind === "supplier") {
    errors.push(...supplierProblems(value));
    if (errors.length) return { kind, errors };
    for (const { id, definition } of value.waypoints) {
      const problem = clientProblem(definition, allowLocal);
      if (problem) errors.push(`${id}: ${problem}`);
    }
  } else {
    const problem = clientProblem(value, allowLocal);
    if (problem) errors.push(problem);
  }
  return { kind, errors };
}

/**
 * @description The files `hax waypoint validate` checks: the given file, or a folder's
 * .well-known/waypoint-supplier.json and .well-known/waypoint.json (and the same names at its top).
 */
export function waypointValidateTargets(target) {
  const full = path.resolve(target || process.cwd());
  if (!fs.existsSync(full)) return [];
  if (fs.statSync(full).isFile()) return [full];
  const found = [];
  for (const dir of [path.join(full, ".well-known"), full])
    for (const name of ["waypoint-supplier.json", "waypoint.json"]) {
      const f = path.join(dir, name);
      if (fs.existsSync(f) && fs.statSync(f).isFile()) found.push(f);
    }
  return found;
}

/**
 * @description `hax waypoint validate [path]`. Exit code 1 when a file is not valid. It only reports.
 * @returns {{valid: boolean, files: object[]}}
 */
export function validateWaypoints(commandRun) {
  const o = commandRun.options || {};
  const target = (commandRun.arguments && commandRun.arguments.name) || o.path;
  const targets = waypointValidateTargets(target);
  if (!targets.length)
    throw new Error(
      t("waypointValidateNone", {
        path: path.resolve(target || process.cwd()),
      }),
    );
  const files = targets.map((file) => {
    let value;
    try {
      value = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (e) {
      return {
        file,
        kind: null,
        valid: false,
        errors: [t("waypointValidateUnreadable", { message: e.message })],
      };
    }
    const r = checkWaypointFile(value, {
      allowLocal: !!o.allowHttpLocalhost,
    });
    return {
      file,
      kind: r.kind,
      valid: r.errors.length === 0,
      errors: r.errors,
    };
  });
  const valid = files.every((f) => f.valid);
  if (!valid) process.exitCode = 1;
  if (o.format === "json" || o.format === "yaml") {
    writeData(
      JSON.stringify({ valid, schemas: schemas().source, files }, null, 2),
    );
    return { valid, files };
  }
  for (const f of files) {
    const line = `${path.relative(process.cwd(), f.file) || f.file}${f.kind ? color.dim(` [${f.kind}]`) : ""}`;
    if (f.valid) p.log.success(line);
    else p.log.error(line);
    for (const e of f.errors) p.log.message(color.red(`  ✖ ${e}`));
  }
  const bad = files.filter((f) => !f.valid).length;
  if (bad)
    p.outro(
      color.red(
        t("waypointValidateInvalid", { count: bad, total: files.length }),
      ),
    );
  else p.outro(t("waypointValidateValid", { count: files.length }));
  return { valid, files };
}

/**
 * @description Entry point for `hax waypoint [action]`.
 */
export async function waypointCommandDetected(commandRun) {
  const action =
    (commandRun.arguments && commandRun.arguments.action) || "validate";
  if (action === "validate") return validateWaypoints(commandRun);
  throw new Error(t("waypointUnknownAction", { action }));
}
