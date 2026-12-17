// Accepted differences. Each entry is a difference that comes from how a
// backend is deployed or which HTML parser it uses, not from what it does with
// the operation, so it is normalized away before snapshots are compared.
// Everything not listed here is compared strictly. Adding an entry hides a
// class of difference from every future run, so keep each one as narrow as
// possible (one path, explicit values) and say why it is accepted.
const { MALFORMED_HTML } = require("./ops.cjs");

// Every form a supported parser repairs MALFORMED_HTML into. A new form shows
// up as a divergence until it is reviewed and added here.
const HTML_REPAIRS = [
  {
    input: MALFORMED_HTML,
    token: "<!-- parity:html-repair:unclosed-nesting -->",
    renditions: [
      MALFORMED_HTML,
      // haxcms-nodejs and the CLI (node-html-parser)
      "<div><p>Unclosed paragraph</p><div>bad nesting<p></p></div></div>",
      // haxcms-php (DOMDocument / libxml)
      "<div><p>Unclosed paragraph</p><div>bad nesting</div></div>",
    ],
  },
];

const SITES_PREFIXES = ["/_sites/", "/sites/"];

const ACCEPTED = [
  {
    id: "site-location",
    path: "site.json.location",
    why: "haxcms-nodejs serves sites from /_sites/, haxcms-php from /sites/ (a deployment path set by the server, not by the operation).",
    apply(snap) {
      const m = snap.manifest;
      if (!m || typeof m.location !== "string") return false;
      for (const prefix of SITES_PREFIXES) {
        if (m.location.startsWith(prefix)) {
          m.location = "<sites>/" + m.location.slice(prefix.length);
          return true;
        }
      }
      return false;
    },
  },
  {
    id: "html-repair",
    path: "pages.<item>",
    why: "Malformed markup the harness sends on purpose is repaired differently by each backend's HTML parser; only the listed repaired forms are accepted.",
    apply(snap) {
      let hit = false;
      for (const key of Object.keys(snap.pages || {})) {
        let html = snap.pages[key];
        if (typeof html !== "string") continue;
        for (const repair of HTML_REPAIRS) {
          // longest first so a rendition that contains another wins
          const forms = repair.renditions
            .slice()
            .sort((a, b) => b.length - a.length);
          for (const form of forms) {
            if (html.indexOf(form) !== -1) {
              html = html.split(form).join(repair.token);
              hit = true;
            }
          }
        }
        snap.pages[key] = html;
      }
      return hit;
    },
  },
];

// Accepted differences between two backends' answers to the same request
// (haxtheweb/issues#3542 V12). Each comes from the runtime a backend is built
// on, not from what it does with the request. A rule matches one difference
// ({ kind: "status" | "body", path, ref, other }) of one request
// ({ operationId, path, pathParams, body }) given both answers
// ({ status, json | text }); everything else stays strict.
const PLUGIN_OPENAPI_YAML_OPS = new Set([
  "getSitePluginsOpenApiYaml",
  "getSystemPluginsOpenApiYaml",
  "getSitePluginOpenApiYaml",
  "getSystemPluginOpenApiYaml",
]);
const MEDIA_SETTINGS_OPS = new Set([
  "getMediaSettings",
  "getMediaSettingsPost",
  "saveMediaSettingsPatch",
]);
function statusPair(ref, other, a, b) {
  return (
    (ref.status === a && other.status === b) ||
    (ref.status === b && other.status === a)
  );
}
function sameYaml(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const yaml = require("js-yaml");
  try {
    return JSON.stringify(yaml.load(a)) === JSON.stringify(yaml.load(b));
  } catch (e) {
    return false;
  }
}

const ACCEPTED_RESPONSES = [
  {
    id: "yaml-nul-byte",
    why: "js-yaml (haxcms-nodejs) refuses a NUL byte in YAML input with a 400; Symfony YAML (haxcms-php) reads it as a character and converts it.",
    matches(request, diff, ref, other) {
      const body = request && request.body;
      return (
        request.operationId === "yamlToJson" &&
        !!body &&
        typeof body.yaml === "string" &&
        body.yaml.indexOf("\u0000") !== -1 &&
        statusPair(ref, other, 400, 200)
      );
    },
  },
  {
    id: "plugin-empty-segment",
    why: "An empty path segment under /plugins/ is collapsed by Express (haxcms-nodejs answers 405 for the route it lands on) and kept by PHP (404, no such plugin route).",
    matches(request, diff, ref, other) {
      const params = (request && request.pathParams) || {};
      return (
        typeof request.path === "string" &&
        request.path.indexOf("/plugins/") !== -1 &&
        Object.keys(params).some((k) => params[k] === "") &&
        statusPair(ref, other, 405, 404)
      );
    },
  },
  {
    id: "plugins-openapi-yaml-quoting",
    why: "The plugins OpenAPI YAML is written by js-yaml on haxcms-nodejs and Symfony YAML on haxcms-php: quoting and {} spacing differ, the parsed document is the same.",
    matches(request, diff, ref, other) {
      return (
        PLUGIN_OPENAPI_YAML_OPS.has(request.operationId) &&
        diff.kind === "body" &&
        ref.status === other.status &&
        sameYaml(ref.text, other.text)
      );
    },
  },
  {
    id: "server-upload-limit",
    why: "serverMaxUploadSizeMb reports the server's own upload cap: haxcms-php reads it from php.ini (upload_max_filesize / post_max_size), haxcms-nodejs from its parser limit.",
    matches(request, diff) {
      return (
        MEDIA_SETTINGS_OPS.has(request.operationId) &&
        diff.kind === "body" &&
        diff.path === ".data.serverMaxUploadSizeMb"
      );
    },
  },
];

// The id of the accepted response difference `diff` is, or null.
function acceptedResponseDifference(request, diff, ref, other) {
  if (!request || !diff || !ref || !other) return null;
  for (const rule of ACCEPTED_RESPONSES)
    if (rule.matches(request, diff, ref, other)) return rule.id;
  return null;
}

// Mutates snap; returns the ids of the normalizations that changed something.
function applyAccepted(snap) {
  const applied = [];
  for (const rule of ACCEPTED) if (rule.apply(snap)) applied.push(rule.id);
  return applied;
}

module.exports = {
  ACCEPTED,
  ACCEPTED_RESPONSES,
  HTML_REPAIRS,
  applyAccepted,
  acceptedResponseDifference,
};
