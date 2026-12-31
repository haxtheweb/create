import * as fs from "node:fs";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import * as p from "@clack/prompts";
import color from "picocolors";
import { writeData } from "../logging.js";
import { t } from "../i18n.js";
import { discoverSchemaTargets, runValidator } from "./audit-schema.js";
import {
  CLI_ROOT,
  checkKit,
  isPack,
  kitPasses,
  printKitSteps,
  skippedSkeleton,
} from "./kit.js";

// `hax plugin`: scaffold HAXcms plugins (spec: https://github.com/haxtheweb/haxcms-plugins, spec/09) and
// list the hooks a plugin can implement. The hook picker preselects the hooks most plugins use (`common: true` in the
// spec's hook contracts) and lists every other hook with what it is for, so people discover what is possible and
// agents can script the same choices (`--hooks`, `hax plugin hooks --format json`).

const requireHere = createRequire(__filename);

/**
 * @description Actions available for the plugin command
 * @returns Array of action objects
 */
export function pluginActions() {
  return [
    { value: "create", label: t("pluginActionCreate") },
    { value: "hooks", label: t("pluginActionHooks") },
    { value: "validate", label: t("pluginActionValidate") },
    { value: "list", label: t("pluginActionList") },
    { value: "enable", label: t("pluginActionEnable") },
    { value: "disable", label: t("pluginActionDisable") },
  ];
}

/**
 * @description Load a file from the installed spec package, or the snapshot bundled with the CLI.
 * @param name file under schema/ (hook-contracts.json, categories.json)
 * @returns {{data: any, source: string}}
 */
export function loadSpecFile(name) {
  try {
    const file = requireHere.resolve(
      `@haxtheweb/haxcms-plugin-spec/schema/${name}`,
    );
    return {
      data: JSON.parse(fs.readFileSync(file, "utf8")),
      source: "package",
    };
  } catch {
    const file = path.resolve(__dirname, "../plugin-spec", name);
    return {
      data: JSON.parse(fs.readFileSync(file, "utf8")),
      source: "snapshot",
    };
  }
}

/**
 * @description The hooks a plugin can subscribe to (plugin-defined hooks of the example excluded).
 * @returns Array of hook contracts
 */
export function hookContracts() {
  return loadSpecFile("hook-contracts.json").data;
}

/**
 * @description Resolve a --hooks value: comma separated names, where `common` means every common hook.
 * @param value e.g. "common,render.after.body"
 * @param contracts hook contracts
 * @returns string[] hook names in contract order
 * @throws on an unknown hook name
 */
export function resolveHooks(value, contracts = hookContracts()) {
  const want = new Set();
  for (const raw of String(value || "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean)) {
    if (raw === "common")
      contracts.filter((c) => c.common).forEach((c) => want.add(c.name));
    else if (raw === "none") continue;
    else if (contracts.some((c) => c.name === raw)) want.add(raw);
    else throw new Error(t("pluginUnknownHook", { hook: raw }));
  }
  return contracts.filter((c) => want.has(c.name)).map((c) => c.name);
}

/**
 * @description Options for the grouped hook picker: one group per area (page, render, config...), each hook labelled
 * with its name and hinted with what it is for.
 * @returns {{options: object, initialValues: string[]}}
 */
export function hookPickerOptions(contracts = hookContracts()) {
  const options = {};
  for (const c of contracts) {
    const area = c.name.split(".")[0];
    (options[area] = options[area] || []).push({
      value: c.name,
      label: c.common ? `${c.name} ${color.dim("(common)")}` : c.name,
      hint: plain(c.comment),
    });
  }
  return {
    options,
    initialValues: contracts.filter((c) => c.common).map((c) => c.name),
  };
}

export const plain = (s) =>
  String(s || "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/`/g, "")
    .replace(/\*\//g, "* /");
const cap = (s) => {
  const x = plain(s).trim();
  return x ? x[0].toUpperCase() + x.slice(1).replace(/\.$/, "") + "." : "";
};
// PHP method names (spec/13): camel case across "." and "-", so a hook a dashed plugin defines
// (fx-definer.after.ping) still names a valid method (fxDefinerAfterPing)
export const camelHook = (n) =>
  n
    .split(/[.-]/)
    .map((part, i) => (i ? part[0].toUpperCase() + part.slice(1) : part))
    .join("");
export const studly = (id) =>
  id
    .split("-")
    .map((x) => x[0].toUpperCase() + x.slice(1))
    .join("") + "Plugin";

/**
 * @description The docblock for one hook stub, in the spec's convention ("Implements hook <name>." first, spec/02).
 */
export function docblock(c, indent, php) {
  const lines = [
    `Implements hook ${c.name}.`,
    "",
    `TODO: say what this plugin does here and why (this sentence becomes the README's description of the hook).`,
    `Hook purpose: ${cap(c.comment)} Runs when ${plain(c.when)}.`,
    "",
    php
      ? `@param object $ctx  subject: ${plain(c.subject)}; previous: ${plain(c.previous || "none")}.`
      : `@param {object} ctx  ctx.subject: ${plain(c.subject)}; ctx.previous: ${plain(c.previous || "none")}.`,
    php
      ? `@return mixed  ${plain(c.returns || "nothing")}${c.veto ? "; or $ctx->veto(message)" : ""}.`
      : `@returns {Promise<*>}  ${plain(c.returns || "nothing")}${c.veto ? "; or ctx.veto(message)" : ""}.`,
  ];
  return `${indent}/**\n${lines.map((l) => `${indent} *${l ? ` ${l}` : ""}`).join("\n")}\n${indent} */\n`;
}

/**
 * @description Body of a hook stub: before hooks and render hooks pass the subject through.
 */
export function stubBody(c, php) {
  const passes =
    c.phase === "before" ||
    c.name.startsWith("render.") ||
    /^the /i.test(c.returns || "");
  if (php)
    return passes
      ? "    return $ctx->subject;\n"
      : "    // react here; after hooks return nothing\n";
  return passes
    ? "      return ctx.subject;\n"
    : "      // react here; after hooks return nothing\n";
}

/**
 * @description Build the files of a new plugin (nothing is written).
 * @param o {id, title, description, category, runtimes: string[], hooks: string[], kind: "plugin"|"pack", core: boolean}
 * @returns {Object<string,string>} path -> content
 */
export function scaffoldPlugin(o, contracts = hookContracts()) {
  if (!/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(o.id || ""))
    throw new Error(t("pluginBadId", { id: o.id || "" }));
  const files = {};
  const hooks = (o.hooks || [])
    .map((n) => contracts.find((c) => c.name === n))
    .filter(Boolean);
  const isPack = o.kind === "pack";
  const runtimes = isPack
    ? []
    : o.runtimes && o.runtimes.length
      ? o.runtimes
      : ["nodejs", "php"];
  const title = o.title || o.id;
  const yaml = [
    `# ${title}. Scaffolded by \`hax plugin create\`; see https://github.com/haxtheweb/haxcms-plugins for the spec.`,
    `specVersion: "0.1.0"`,
    `id: ${o.id}`,
    `uuid: ${randomUUID()}`,
    `title: ${JSON.stringify(title)}`,
    `description: ${JSON.stringify(o.description || `TODO: one sentence on what ${title} does.`)}`,
    `version: 0.1.0`,
    ...(isPack ? ["kind: pack"] : []),
    `category: ${o.category || "other"}`,
    `icon: icons:extension`,
    `tags: []`,
    `docs: { readme: README.md, agents: AGENTS.md }`,
    ...(o.core ? ["core: true"] : []),
    `license: Apache-2.0`,
  ];
  if (!isPack) {
    yaml.push(`runtimes: [${runtimes.join(", ")}]`, `entry:`);
    if (runtimes.includes("nodejs")) yaml.push(`  nodejs: src/nodejs/index.js`);
    if (runtimes.includes("php")) yaml.push(`  php: src/php/Plugin.php`);
    yaml.push(`staticCapable: true`, `capabilities: []`);
    if (hooks.length)
      yaml.push(`hooks:`, ...hooks.map((c) => `  - name: ${c.name}`));
  }
  files["plugin.yaml"] = yaml.join("\n") + "\n";
  if (runtimes.includes("nodejs")) {
    files["src/nodejs/index.js"] =
      `// ${title} (Node).${runtimes.includes("php") ? " Mirrored in src/php/Plugin.php; both must return the same results." : ""}\nexport default {\n  hooks: {\n${hooks.map((c) => `${docblock(c, "    ", false)}    "${c.name}": async (ctx) => {\n${stubBody(c, false)}    },\n`).join("")}  },\n};\n`;
  }
  if (runtimes.includes("php")) {
    files["src/php/Plugin.php"] =
      `<?php\n// ${title} (PHP).${runtimes.includes("nodejs") ? " Mirrors src/nodejs/index.js." : ""}\nclass ${studly(o.id)} {\n${hooks.map((c) => `\n${docblock(c, "  ", true)}  public function ${camelHook(c.name)}($ctx) {\n${stubBody(c, true)}  }\n`).join("")}}\n`;
  }
  if (runtimes.includes("php")) {
    // PHPUnit tests for the PHP side, the way haxcms-php tests itself; PluginTestCase and its in-memory ctx
    // come from the spec package (harness/php), and hax-plugin-check runs them
    const cls = studly(o.id);
    const first = hooks.find(
      (c) =>
        c.phase === "before" ||
        c.name.startsWith("render.") ||
        /^the /i.test(c.returns || ""),
    );
    files[`tests/php/${cls}Test.php`] = `<?php
// PHPUnit tests for ${title} (PHP). PluginTestCase and PluginTestCtx come from the plugin spec package
// (harness/php in @haxtheweb/haxcms-plugin-spec). Run with: hax-plugin-check --only php .
class ${cls}Test extends PluginTestCase {
  public function testTheClassLoads() {
    $this->assertInstanceOf(${cls}::class, $this->plugin());
  }
${
  first
    ? `
  public function test${camelHook(first.name).replace(/^./, (x) => x.toUpperCase())}PassesTheSubjectThrough() {
    // TODO: replace with what your ${first.name} does to the subject
    $ctx = $this->ctx(['subject' => ['id' => 'p1']]);
    $this->assertSame(['id' => 'p1'], $this->plugin()->${camelHook(first.name)}($ctx));
  }
`
    : ""
}}
`;
  }
  if (!isPack) {
    // one basic passing test so the plugin is not "untested" from day one, plus a commented example to adapt
    files[`tests/cases/${o.id}.yaml`] =
      `# Executable cases (schema/test-case.schema.json in the spec). Run with hax-plugin-test .\n- id: ${o.id}-001\n  title: "the plugin loads and is active"\n  given: "default settings"\n  when: "load"\n  then: "active, no errors"\n  run:\n    steps:\n      - rebuild: {}\n        expect: { status: 200, status_of: { ${o.id}: active } }\n${hooks.length ? `# - id: ${o.id}-002\n#   title: "TODO: what ${hooks[0].name} does"\n#   hook: ${hooks[0].name}\n#   given: "TODO"\n#   when: "TODO"\n#   then: "TODO"\n#   run:\n#     steps:\n#       - render: { page: { id: p1, content: "<p>x</p>" } }\n#         expect: { contains: ["TODO"] }\n` : ""}`;
  }
  files["README.md"] =
    `# ${title}\n\n${o.description || "TODO: what this plugin does, for the people who will enable it."}\n\nRun \`node scripts/plugin-docs.mjs <this folder>\` from the spec repo (or \`hax plugin docs\` once available) to add the generated **What it implements** table: every hook below, when it runs, and the first sentence of each docblock.\n${hooks.length ? `\nHooks: ${hooks.map((c) => `\`${c.name}\``).join(", ")}.\n` : ""}`;
  files["AGENTS.md"] =
    `# AGENTS.md (${o.id})\n\n## Purpose\nTODO\n\n## Rules\n- Every hook, operation and schedule keeps its "Implements ..." docblock (spec/02, 2.2).\n${runtimes.length > 1 ? "- Node and PHP must return identical results.\n" : ""}\n## Build, test, validate\n\`hax plugin validate\` (\`hax-plugin-validate .\`); \`hax-plugin-test .\`; every check (lint, PHPStan, PHPUnit, cases, browser): \`hax-plugin-check .\`.\n`;
  return files;
}

/**
 * @description Write scaffold files under dir, refusing to overwrite.
 */
export function writeScaffold(dir, files) {
  if (fs.existsSync(dir) && fs.readdirSync(dir).length)
    throw new Error(t("pluginDirNotEmpty", { dir }));
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
}

/**
 * @description `hax plugin hooks`: every hook with whether it is common, what it is for and when it runs.
 */
function listHooks(commandRun) {
  const contracts = hookContracts();
  const only = commandRun.options.common
    ? contracts.filter((c) => c.common)
    : contracts;
  if (
    commandRun.options.format === "json" ||
    commandRun.options.format === "yaml"
  ) {
    writeData(
      JSON.stringify(
        only.map((c) => ({
          name: c.name,
          common: !!c.common,
          phase: c.phase,
          definedBy: c.definedBy || "core",
          when: plain(c.when),
          purpose: plain(c.comment),
          veto: !!c.veto,
          example: plain(c.example),
        })),
        null,
        2,
      ),
    );
    return;
  }
  p.intro(
    color.bgBlack(
      color.white(` ${t("pluginHooksIntro", { count: only.length })} `),
    ),
  );
  for (const c of only)
    p.log.message(
      `${c.common ? color.green("●") : color.dim("○")} ${color.cyan(c.name)} ${color.dim(plain(c.when))}\n  ${plain(c.comment)}`,
    );
}

/**
 * @description `hax plugin create`: ask (or take from flags) the plugin's id, title, runtimes and hooks, then write it.
 */
async function createPlugin(commandRun) {
  const o = commandRun.options;
  const interactive = !o.y && !o.auto && o.i !== false && !process.env.haxquiet;
  const contracts = hookContracts();
  const categories = loadSpecFile("categories.json").data;
  let id = o.name || (commandRun.arguments && commandRun.arguments.name);
  if (!id && interactive)
    id = await p.text({
      message: t("pluginAskId"),
      placeholder: "my-plugin",
      validate: (v) =>
        /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(v || "")
          ? undefined
          : t("pluginBadId", { id: v || "" }),
    });
  if (p.isCancel(id) || !id) throw new Error(t("pluginBadId", { id: "" }));
  let title =
    o.title ||
    (interactive
      ? await p.text({
          message: t("pluginAskTitle"),
          initialValue: id
            .split("-")
            .map((x) => x[0].toUpperCase() + x.slice(1))
            .join(" "),
        })
      : id);
  let category =
    o.category ||
    (interactive
      ? await p.select({
          message: t("pluginAskCategory"),
          options: categories.map((c) => ({ value: c, label: c })),
          initialValue: "other",
        })
      : "other");
  let runtimes = o.runtimes
    ? String(o.runtimes)
        .split(",")
        .map((x) => x.trim())
    : interactive
      ? await p.multiselect({
          message: t("pluginAskRuntimes"),
          options: [
            { value: "nodejs", label: "Node.js" },
            { value: "php", label: "PHP" },
          ],
          initialValues: ["nodejs", "php"],
          required: true,
        })
      : ["nodejs", "php"];
  let hooks;
  if (o.hooks !== undefined) hooks = resolveHooks(o.hooks, contracts);
  else if (interactive) {
    const { options, initialValues } = hookPickerOptions(contracts);
    hooks = await p.groupMultiselect({
      message: t("pluginAskHooks"),
      options,
      initialValues,
      required: false,
    });
  } else hooks = resolveHooks("common", contracts);
  for (const v of [title, category, runtimes, hooks]) if (p.isCancel(v)) return;
  const files = scaffoldPlugin(
    { id, title, description: o.description, category, runtimes, hooks },
    contracts,
  );
  const dir = path.resolve(o.path || process.cwd(), id);
  writeScaffold(dir, files);
  if (o.format === "json")
    writeData(
      JSON.stringify({ id, dir, hooks, files: Object.keys(files) }, null, 2),
    );
  else p.outro(t("pluginCreated", { id, dir, count: hooks.length }));
}

/**
 * @description The plugin folders `hax plugin validate` checks: the given path (or the current folder) when it holds
 * a plugin.yaml, otherwise every plugin.yaml under it (fixtures under test/tests are skipped, as in hax audit schema).
 * @param target a plugin folder, a plugin.yaml, or a folder that contains plugins
 * @returns {string[]} paths to pass to hax-plugin-validate
 */
export function pluginValidateTargets(target) {
  const full = path.resolve(target || process.cwd());
  if (fs.existsSync(full) && fs.statSync(full).isFile()) return [full];
  if (fs.existsSync(path.join(full, "plugin.yaml"))) return [full];
  if (!fs.existsSync(full)) return [];
  return discoverSchemaTargets(full).plugin.map((f) => path.dirname(f));
}

/**
 * @description `hax plugin validate [path]`: is this a valid HAXcms plugin? Runs the spec's own validator
 * (hax-plugin-validate from @haxtheweb/haxcms-plugin-spec, the same one hax audit schema and the spec repository's
 * CI use) so people, agents and CI all get the same answer. A file Kit (kind: pack) also gets the Kit checks of
 * `hax kit validate` (see kit.js), reported under `kit`. Exit code 1 when a plugin is invalid (or, with
 * --strict, has warnings).
 * @param commandRun CLI state; arguments.name or options.path picks the folder, options.format json prints the report
 * @param deps injectable validator runner and Kit reference data (tests); like the real one it may return a promise
 * @returns {Promise<{valid: boolean, plugins: object[]}>}
 */
export async function validatePlugins(commandRun, deps = {}) {
  const run = deps.runValidator || runValidator;
  const o = commandRun.options || {};
  const target = (commandRun.arguments && commandRun.arguments.name) || o.path;
  const targets = pluginValidateTargets(target);
  if (!targets.length)
    throw new Error(
      t("pluginValidateNone", { path: path.resolve(target || process.cwd()) }),
    );
  // runValidator is async (it may ask before falling back to npx); --y answers that the same way hax audit schema does.
  // Security (checked-files-untrusted): the validator is found from the CLI's own install (or the pinned npx
  // fallback), never from the folder being checked, so a plugin can't bring the code that checks it
  const result = await run("plugin", targets, {
    root: CLI_ROOT,
    ownFolder: true,
    assumeYes: !!o.y,
  });
  if (!result.ok) throw new Error(result.error);
  const plugins = result.reports.map((r) => {
    // a file Kit is a plugin of kind pack: it also gets the Kit checks (hax kit validate), so both commands give
    // the same answer for it
    const dir =
      path.basename(r.file) === "plugin.yaml" ? path.dirname(r.file) : r.file;
    const pack = isPack(dir);
    // on a pack, a skeleton hax-plugin-validate skipped is checked by the Kit skeleton step, so it is not a warning
    const warnings = (r.warnings || []).filter(
      (w) => !pack || !skippedSkeleton(w),
    );
    const x = {
      file: r.file,
      valid: r.errors.length === 0 && (!o.strict || warnings.length === 0),
      errors: r.errors,
      warnings,
      tags: r.tags || r.derivedTags || [],
    };
    if (pack) {
      const kit = checkKit(dir, r, deps);
      // the plugin step is this report, already listed above
      const steps = kit.steps.filter((s) => s.id !== "plugin");
      x.kit = { valid: kitPasses({ steps }, !!o.strict), steps };
      if (!x.kit.valid) x.valid = false;
    }
    return x;
  });
  const valid = plugins.every((x) => x.valid);
  if (!valid) process.exitCode = 1;
  if (o.format === "json" || o.format === "yaml") {
    writeData(
      JSON.stringify(
        { valid, strict: !!o.strict, via: result.via, plugins },
        null,
        2,
      ),
    );
    return { valid, plugins };
  }
  const where = (x) => path.relative(process.cwd(), x.file) || x.file;
  const msg = (e) =>
    typeof e === "string"
      ? e
      : `${e.path && e.path !== "/" ? `${e.path}: ` : ""}${e.message}`;
  for (const x of plugins) {
    const line = `${where(x)}${x.tags.length ? color.dim(` [${x.tags.join(", ")}]`) : ""}`;
    if (x.valid && !x.warnings.length) p.log.success(line);
    else if (x.valid) p.log.warn(line);
    else p.log.error(line);
    for (const e of x.errors) p.log.message(color.red(`  ✖ ${msg(e)}`));
    for (const w of x.warnings) p.log.message(color.yellow(`  ⚠ ${msg(w)}`));
    if (x.kit) printKitSteps(x.kit);
  }
  const bad = plugins.filter((x) => !x.valid).length;
  if (bad)
    p.outro(
      color.red(
        t("pluginValidateInvalid", { count: bad, total: plugins.length }),
      ),
    );
  else p.outro(t("pluginValidateValid", { count: plugins.length }));
  return { valid, plugins };
}

// ---- the plugins this HAXcms has (haxtheweb/issues#3364) ----
// `hax plugin list|enable|disable` work on the installed haxcms-nodejs's plugin
// system, at system scope: the same records the dashboard's Plugins screen and
// `hax site` read, so an importer turned on here is offered by `hax site
// --import-structure`, the dashboard and haxcms-mcp alike.

/**
 * @description The installed haxcms-nodejs's plugin system, or null when it has none.
 */
export function loadPluginSystem() {
  try {
    return requireHere(
      "@haxtheweb/haxcms-nodejs/dist/lib/plugins/pluginSystem.js",
    );
  } catch {
    return null;
  }
}

/**
 * @description The enable choices given as `--option key=value` (repeatable), as the plugin declares them (spec/03,
 * Enable choices): a choice its entry says is boolean takes true or false; anything else stays text. The engine checks
 * them (unknown keys and wrong kinds are refused), so nothing else is checked here.
 * @param list the --option values
 * @param fields the plugin's enable choices (a registry entry's enableOptions, or the manifest's)
 * @returns {object|undefined}
 */
export function enableChoicesFrom(list, fields = []) {
  if (!Array.isArray(list) || !list.length) return undefined;
  const out = {};
  for (const item of list) {
    const at = String(item).indexOf("=");
    const key = at > 0 ? String(item).slice(0, at) : String(item);
    let value = at > 0 ? String(item).slice(at + 1) : "true";
    const field = (fields || []).find((f) => f && f.property === key);
    if (field && field.inputMethod === "boolean") {
      if (value === "true") value = true;
      else if (value === "false") value = false;
    }
    out[key] = value;
  }
  return out;
}

/**
 * @description Enable a plugin and, first, what it depends on (as the Plugins screen does).
 * @param system the plugin system (loadPluginSystem)
 * @param id plugin id
 * @param opts options (its enable choices) and everySite: passed for the plugin itself, not its dependencies
 * @returns {Promise<{status: number, enabled: string[], body: any}>}
 */
export async function enableWithDependencies(system, id, opts = {}) {
  const entries = await system.registry(null, {});
  const byId = new Map(entries.map((e) => [e.id, e]));
  const order = [];
  let last = null;
  const visit = (pid, seen) => {
    if (seen.has(pid)) return;
    seen.add(pid);
    const e = byId.get(pid);
    for (const dep of (e && e.dependencies) || []) visit(dep, seen);
    order.push(pid);
  };
  visit(id, new Set());
  const enabled = [];
  for (const pid of order) {
    const e = byId.get(pid);
    // turned on for every site, the plugin itself is never "enabled" for the system, so it always runs
    if (e && e.enabled && !(pid === id && opts.everySite)) continue;
    const r = await system.enable(null, pid, pid === id ? opts : {});
    if (r.status !== 200)
      return { status: r.status, enabled, body: r.body, id: pid };
    enabled.push(pid);
    if (pid === id) last = r.body;
  }
  return { status: 200, enabled, body: last, id };
}

async function pluginRegistryCommand(commandRun, action) {
  const system = loadPluginSystem();
  if (!system || process.env.HAXCMS_PLUGINS === "off") {
    throw new Error(t("pluginSystemMissing"));
  }
  const id = commandRun.arguments && commandRun.arguments.name;
  const structured =
    commandRun.options.format === "json" ||
    commandRun.options.format === "yaml";
  if (action === "list") {
    const entries = (await system.registry(null, {})).filter(
      (e) => commandRun.options.all || !e.hidden,
    );
    if (structured) {
      writeData(
        JSON.stringify(
          entries.map((e) => ({
            id: e.id,
            title: e.title,
            description: e.description,
            status: e.status,
            enabled: e.enabled,
            hidden: e.hidden === true,
            dependencies: e.dependencies || [],
          })),
          null,
          2,
        ),
      );
      return entries;
    }
    for (const e of entries)
      p.log.message(
        `${e.enabled ? color.green("●") : color.dim("○")} ${color.cyan(e.id)} ${e.title || ""}\n  ${color.dim(e.description || "")}`,
      );
    return entries;
  }
  if (!id) throw new Error(t("pluginNeedsId", { action }));
  // --all-sites turns it on site by site (spec/03, Every site); --option key=value are its enable choices
  let enableOpts = {};
  if (action === "enable") {
    const entry = (await system.registry(null, {})).find((e) => e.id === id);
    // the choices asked where it is turned on: each site's (the manifest's, scoped to site) with --all-sites, else
    // the system's (its registry entry)
    let fields = (entry && entry.enableOptions) || [];
    if (commandRun.options.allSites && system.systemHost) {
      const h = await system.systemHost({});
      const plugin = h && h.get(id);
      fields = ((plugin && plugin.manifest.enableOptions) || []).filter(
        (f) => !f.scopes || f.scopes.includes("site"),
      );
    }
    const options = enableChoicesFrom(commandRun.options.option, fields);
    enableOpts = {
      ...(options ? { options } : {}),
      ...(commandRun.options.allSites ? { everySite: true } : {}),
    };
  }
  const r =
    action === "enable"
      ? await enableWithDependencies(system, id, enableOpts)
      : await system.disable(null, id, {});
  if (r.status !== 200) {
    const reason =
      r.body && (r.body.error || r.body.message)
        ? r.body.error || r.body.message
        : String(r.status);
    throw new Error(
      t(action === "enable" ? "pluginEnableFailed" : "pluginDisableFailed", {
        id: r.id || id,
        reason,
      }),
    );
  }
  const siteResults =
    r.body && Array.isArray(r.body.siteResults) ? r.body.siteResults : null;
  if (structured) {
    writeData(
      JSON.stringify(
        {
          id,
          action,
          enabled: r.enabled || [],
          ...(siteResults ? { siteResults } : {}),
        },
        null,
        2,
      ),
    );
  } else if (siteResults) {
    for (const s of siteResults)
      p.log.message(
        `${s.status === 200 ? color.green("●") : color.red("✕")} ${color.cyan(s.site)}${s.error ? ` ${color.dim(s.error)}` : ""}`,
      );
    const on = siteResults.filter((s) => s.status === 200).length;
    p.log.success(
      t("pluginEnabledEverySite", { id, on, total: siteResults.length }),
    );
  } else if (action === "enable") {
    p.log.success(
      t("pluginEnabled", {
        id,
        also: (r.enabled || []).filter((x) => x !== id).join(", ") || "-",
      }),
    );
  } else {
    p.log.success(t("pluginDisabled", { id }));
  }
  return r;
}

/**
 * @description Entry point for `hax plugin [action]`.
 */
export async function pluginCommandDetected(commandRun) {
  const action =
    (commandRun.arguments && commandRun.arguments.action) || "create";
  if (action === "hooks") return listHooks(commandRun);
  if (action === "create") return createPlugin(commandRun);
  if (action === "validate") return validatePlugins(commandRun);
  if (action === "list" || action === "enable" || action === "disable")
    return pluginRegistryCommand(commandRun, action);
  throw new Error(t("pluginUnknownAction", { action }));
}
