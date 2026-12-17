// JSON schemas from the HAX spec repositories, for `hax kit validate` and
// `hax waypoint validate`. Each set of schemas comes from its npm package when
// that package is installed and has every file the check needs; otherwise from
// the snapshot bundled with the CLI (src/lib/kit-schema, src/lib/waypoint-schema,
// src/lib/json-outline-schema, each pinned to a commit in its README). Validation uses Ajv with the same
// draft (2020-12) and formats the spec repositories use in their own tests.
import * as fs from "node:fs";
import * as path from "node:path";
import { createRequire } from "node:module";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";

const requireHere = createRequire(__filename);

/**
 * @description Load a set of schema files from a package, or the bundled snapshot when the package is missing or
 * lacks any of them (so the set never mixes two versions).
 * @param pkg npm package name, e.g. "@haxtheweb/waypoint-schema"
 * @param files file names under the package's schema folder
 * @param snapshotDir folder under src/lib holding the snapshot
 * @param folder the package's schema folder ("schemas"; json-outline-schema-spec uses "schema")
 * @returns {{schemas: Object<string, object>, source: string}}
 */
export function loadSchemaSet(pkg, files, snapshotDir, folder = "schemas") {
  try {
    const found = files.map((f) =>
      requireHere.resolve(`${pkg}/${folder}/${f}`),
    );
    return {
      schemas: Object.fromEntries(
        files.map((f, i) => [f, JSON.parse(fs.readFileSync(found[i], "utf8"))]),
      ),
      source: "package",
    };
  } catch {
    const dir = path.resolve(__dirname, snapshotDir);
    return {
      schemas: Object.fromEntries(
        files.map((f) => [
          f,
          JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")),
        ]),
      ),
      source: "snapshot",
    };
  }
}

/**
 * @description An Ajv instance holding every schema of a set, as the waypoint-schema repository's own
 * scripts/validate.mjs sets it up.
 * @param options Ajv options that differ (the plugin spec's validator uses strict: false)
 */
export function schemaValidator(schemas, options = {}) {
  const ajv = new Ajv2020({
    allErrors: true,
    strict: true,
    strictTypes: false,
    strictRequired: false,
    ...options,
  });
  addFormats(ajv);
  for (const schema of Object.values(schemas)) ajv.addSchema(schema);
  return ajv;
}

/**
 * @description Validate a value; problems as "<path> <message>" lines, the way the spec repositories print them.
 * @returns {string[]}
 */
export function schemaProblems(ajv, schema, value) {
  const validate = ajv.getSchema(schema.$id);
  if (validate(value)) return [];
  return validate.errors.map((e) => `${e.instancePath || "/"} ${e.message}`);
}
