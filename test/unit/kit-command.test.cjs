"use strict";

// Covers src/lib/programs/kit.js (`hax kit validate`) and the Kit checks `hax plugin validate` runs on a pack.
// The plugin validator (hax-plugin-validate) is injected, so no spec package needs to be installed. The good Kit is
// test/fixtures/kit/example-kit; each failing Kit is a copy of it with one thing broken.
const { installClackStub } = require("../_helpers/clack-stub.cjs");
installClackStub();
require("@babel/register");

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const assert = require("node:assert/strict");

const kit = require("../../src/lib/programs/kit.js");
const plugin = require("../../src/lib/programs/plugin.js");

const GOOD = path.join(__dirname, "..", "fixtures", "kit", "example-kit");

// a copy of the good Kit, changed by fn(dir)
function brokenKit(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hax-kit-"));
  const dir = path.join(root, "example-kit");
  fs.cpSync(GOOD, dir, { recursive: true });
  if (fn) fn(dir);
  return dir;
}
const readJson = (dir, f) =>
  JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
const writeJson = (dir, f, v) =>
  fs.writeFileSync(path.join(dir, f), JSON.stringify(v, null, 2));
const SKELETON = "registries/skeletons/example-kit.json";
const editSkeleton = (dir, fn) => {
  const sk = readJson(dir, SKELETON);
  fn(sk);
  writeJson(dir, SKELETON, sk);
};
const editYaml = (dir, fn) => {
  const f = path.join(dir, "plugin.yaml");
  fs.writeFileSync(f, fn(fs.readFileSync(f, "utf8")));
};

const cleanReport = (dir) => ({
  file: path.join(dir, "plugin.yaml"),
  errors: [],
  warnings: [],
  derivedTags: [],
});
const stepOf = (result, id) => result.steps.find((s) => s.id === id);
const run = (dir, report = cleanReport(dir)) => kit.checkKit(dir, report);

test("the example Kit passes every step; accessibility is marked todo, not pass", () => {
  const r = run(GOOD);
  assert.equal(r.ok, true);
  assert.deepEqual(
    r.steps.map((s) => s.id),
    Object.keys(kit.KIT_STEPS),
  );
  for (const s of r.steps) {
    assert.deepEqual(s.errors, [], `${s.id}: ${s.errors.join("; ")}`);
    assert.equal(s.status, s.id === "a11y" ? "todo" : "pass", s.id);
  }
});

test("the plugin step is the hax-plugin-validate report; no report fails it", () => {
  const dir = GOOD;
  let r = run(dir, {
    ...cleanReport(dir),
    errors: [{ path: "/id", message: "must equal the folder name" }],
  });
  assert.equal(stepOf(r, "plugin").status, "fail");
  assert.match(stepOf(r, "plugin").errors[0], /\/id: must equal/);
  r = run(dir, null);
  assert.equal(stepOf(r, "plugin").status, "fail");
  assert.equal(r.ok, false);
});

// hax-plugin-validate's warning when json-outline-schema-spec is not installed beside it
const SKIPPED = {
  path: SKELETON,
  message:
    "@haxtheweb/json-outline-schema-spec not installed; skeleton not validated",
};
const skippedReport = (dir) => ({ ...cleanReport(dir), warnings: [SKIPPED] });

test("a skeleton hax-plugin-validate skipped is checked by the CLI against json-outline-schema", () => {
  // a plain install: the plugin step only notes the skip, and the skeleton step checks it from the snapshot
  let r = run(GOOD, skippedReport(GOOD));
  assert.equal(r.ok, true);
  assert.equal(stepOf(r, "plugin").status, "pass");
  assert.match(stepOf(r, "plugin").notes.join(" "), /not installed/);
  assert.equal(stepOf(r, "skeleton").status, "pass");
  assert.match(stepOf(r, "skeleton").notes[0], /checked here/);
  assert.equal(kit.skeletonValidator().source, "snapshot");
  // a skeleton the schema rejects fails the step
  const bad = brokenKit((d) =>
    editSkeleton(d, (sk) => {
      sk.build.items[0].order = "first";
      delete sk.meta;
    }),
  );
  r = run(bad, skippedReport(bad));
  const sk = stepOf(r, "skeleton");
  assert.equal(sk.status, "fail");
  assert.ok(sk.errors.some((e) => /\/build\/items\/0\/order/.test(e)));
  assert.ok(sk.errors.some((e) => /required property 'meta'/.test(e)));
  // when hax-plugin-validate did check it, the CLI does not check it again
  r = run(bad, cleanReport(bad));
  assert.equal(stepOf(r, "skeleton").status, "pass");
});

test("declarative: code, code keys, code folders, links and code in pages all fail", () => {
  const cases = [
    (d) => editYaml(d, (y) => y.replace("kind: pack", "kind: plugin")),
    (d) => editYaml(d, (y) => `${y}runtimes: [nodejs]\n`),
    (d) => fs.mkdirSync(path.join(d, "src")),
    (d) => fs.mkdirSync(path.join(d, "node_modules", "x"), { recursive: true }),
    (d) => fs.writeFileSync(path.join(d, "helper.js"), "1"),
    (d) => fs.symlinkSync(path.join(d, "README.md"), path.join(d, "link.md")),
    (d) =>
      editSkeleton(d, (sk) => {
        sk.build.items[0].content += "<script>alert(1)</script>";
      }),
    (d) =>
      editSkeleton(d, (sk) => {
        sk.build.items[0].content += '<img src="x" onerror="alert(1)">';
      }),
    (d) =>
      editSkeleton(d, (sk) => {
        sk.build.items[0].content += '<a href=" JavaScript:alert(1)">x</a>';
      }),
    (d) =>
      editSkeleton(d, (sk) => {
        sk.build.siteFiles = { "custom/x.js": "1" };
      }),
    (d) => fs.writeFileSync(path.join(d, "extra.html"), "<embed src=x>"),
  ];
  for (const [i, change] of cases.entries()) {
    const r = run(brokenKit(change));
    assert.equal(stepOf(r, "declarative").status, "fail", `case ${i}`);
    assert.equal(r.ok, false, `case ${i}`);
  }
});

test("hax-shipped: an unknown plugin, theme or element fails; embeds are listed for the person reviewing", () => {
  let r = run(
    brokenKit((d) =>
      editSkeleton(d, (sk) => {
        sk.site.theme = "my-own-theme";
        sk.site.plugins = ["not-a-hax-plugin"];
        sk.build.items[0].content +=
          '<my-widget></my-widget><iframe-loader source="https://labs.example.org/a"></iframe-loader>';
      }),
    ),
  );
  const s = stepOf(r, "hax-shipped");
  assert.equal(s.status, "fail");
  assert.equal(s.errors.length, 3);
  assert.ok(s.notes.some((n) => n.includes("https://labs.example.org")));
  r = run(
    brokenKit((d) => editYaml(d, (y) => `${y}dependencies: [youtube]\n`)),
  );
  assert.equal(stepOf(r, "hax-shipped").status, "pass");
});

test("license: missing, closed or NoDerivatives fails; ShareAlike and unknown ids warn; it must match the lineage", () => {
  const withLicense = (id) =>
    brokenKit((d) =>
      editYaml(d, (y) =>
        id === null
          ? y.replace(/^license: .*\n/m, "")
          : y.replace(/^license: .*$/m, `license: ${id}`),
      ),
    );
  assert.equal(stepOf(run(withLicense(null)), "license").status, "fail");
  assert.equal(
    stepOf(run(withLicense("UNLICENSED")), "license").status,
    "fail",
  );
  assert.equal(
    stepOf(run(withLicense("CC-BY-ND-4.0")), "license").status,
    "fail",
  );
  // differs from the lineage's Apache-2.0, so fails too; the ShareAlike warning is still given
  const sa = stepOf(run(withLicense("CC-BY-SA-4.0")), "license");
  assert.equal(sa.status, "fail");
  assert.ok(sa.warnings.some((w) => /ShareAlike/.test(w)));
  const unknown = brokenKit((d) => {
    editYaml(d, (y) => y.replace(/^license: .*$/m, "license: Example-1.0"));
    const lin = readJson(d, "lineage.json");
    lin[0].license.id = "Example-1.0";
    writeJson(d, "lineage.json", lin);
  });
  assert.equal(stepOf(run(unknown), "license").status, "warn");
  const noFile = brokenKit((d) => fs.rmSync(path.join(d, "LICENSE")));
  assert.equal(stepOf(run(noFile), "license").status, "warn");
});

test("lineage: missing, invalid against kit-schema, or breaking its rules fails", () => {
  const cases = [
    (d) => fs.rmSync(path.join(d, "lineage.json")),
    (d) => fs.writeFileSync(path.join(d, "lineage.json"), "{not json"),
    (d) => writeJson(d, "lineage.json", []),
    (d) => {
      const lin = readJson(d, "lineage.json");
      delete lin[0].author;
      writeJson(d, "lineage.json", lin);
    },
    (d) => {
      const lin = readJson(d, "lineage.json");
      lin[0].modified = true;
      writeJson(d, "lineage.json", lin);
    },
    (d) => {
      const lin = readJson(d, "lineage.json");
      lin.unshift({
        ...lin[0],
        license: {
          id: "CC-BY-ND-4.0",
          url: "https://creativecommons.org/licenses/by-nd/4.0/",
        },
      });
      lin[1] = { ...lin[1], modified: true };
      writeJson(d, "lineage.json", lin);
    },
  ];
  for (const [i, change] of cases.entries())
    assert.equal(
      stepOf(run(brokenKit(change)), "lineage").status,
      "fail",
      `case ${i}`,
    );
});

test("secrets: keys, emails and phone numbers fail, the value is never printed, and example.org addresses are fine", () => {
  const key = "ghp_" + "a".repeat(36);
  const dir = brokenKit((d) =>
    fs.appendFileSync(
      path.join(d, "README.md"),
      `\nToken ${key}. Mail someone@realmail.edu or 814-555-0199.\nTest address: kit@example.org\n`,
    ),
  );
  const s = stepOf(run(dir), "secrets");
  assert.equal(s.status, "fail");
  assert.equal(s.errors.length, 3);
  assert.ok(!s.errors.join(" ").includes(key));
  assert.ok(!s.errors.join(" ").includes("someone@realmail.edu"));
  assert.deepEqual(kit.findSecrets("write to kit@example.org").emails, 0);
});

test("skeleton: none, empty, duplicate ids or slugs, reserved slugs, missing parents and unknown choices fail", () => {
  const cases = [
    (d) => fs.rmSync(path.join(d, SKELETON)),
    (d) => fs.writeFileSync(path.join(d, SKELETON), "{"),
    (d) => editSkeleton(d, (sk) => (sk.build.items = [])),
    (d) => editSkeleton(d, (sk) => (sk.build.items[1].id = "item-start")),
    (d) => editSkeleton(d, (sk) => (sk.build.items[1].slug = "start-here")),
    (d) => editSkeleton(d, (sk) => (sk.build.items[1].slug = "x/admin")),
    (d) => editSkeleton(d, (sk) => (sk.build.items[1].parent = "item-gone")),
    (d) =>
      editSkeleton(d, (sk) => {
        sk.build.items[0].title = "{{choices.courseName}}";
      }),
  ];
  for (const [i, change] of cases.entries())
    assert.equal(
      stepOf(run(brokenKit(change)), "skeleton").status,
      "fail",
      `case ${i}`,
    );
  const asked = brokenKit((d) =>
    editSkeleton(d, (sk) => {
      sk.choices = [{ id: "courseName", type: "text", default: "Course" }];
      sk.build.items[0].title = "{{choices.courseName}}";
    }),
  );
  assert.equal(stepOf(run(asked), "skeleton").status, "pass");
});

test("test site: unclosed custom elements fail; unknown links and empty pages warn; no hax-site-check fails", () => {
  let r = run(
    brokenKit((d) =>
      editSkeleton(d, (sk) => {
        sk.build.items[0].content = '<simple-cta link="nowhere">';
        sk.build.items[1].content = "";
      }),
    ),
  );
  const s = stepOf(r, "test-site");
  assert.equal(s.status, "fail");
  assert.ok(s.errors.some((e) => /simple-cta/.test(e)));
  assert.ok(s.warnings.some((w) => /nowhere/.test(w)));
  assert.ok(s.warnings.some((w) => /empty/.test(w)));
  r = kit.checkKit(GOOD, cleanReport(GOOD), { siteCheck: null });
  assert.equal(stepOf(r, "test-site").status, "fail");
});

test("choice defaults are filled in HTML-escaped, and pages a pages choice leaves out go with their children", () => {
  const list = kit.withDefaults({
    choices: [
      { id: "name", type: "text", default: '<img src=x onerror="1">' },
      {
        id: "extras",
        type: "pages",
        default: [],
        options: [{ value: "b" }],
      },
    ],
    build: {
      items: [
        { id: "a", slug: "a", content: "<p>{{choices.name}}</p>" },
        { id: "b", slug: "b", content: "" },
        { id: "c", slug: "c", parent: "b", content: "" },
      ],
    },
  });
  assert.deepEqual(
    list.map((x) => x.id),
    ["a"],
  );
  assert.equal(
    list[0].content,
    "<p>&lt;img src=x onerror=&quot;1&quot;&gt;</p>",
  );
});

test("docs: README.md, AGENTS.md and CHANGELOG.md are each required", () => {
  for (const f of ["README.md", "AGENTS.md", "CHANGELOG.md"])
    assert.equal(
      stepOf(run(brokenKit((d) => fs.rmSync(path.join(d, f)))), "docs").status,
      "fail",
      f,
    );
});

test("targets: a named folder whatever its kind, or only the packs under a folder", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hax-kit-targets-"));
  fs.cpSync(GOOD, path.join(root, "example-kit"), { recursive: true });
  plugin.writeScaffold(
    path.join(root, "a-plugin"),
    plugin.scaffoldPlugin({ id: "a-plugin", hooks: [] }),
  );
  assert.deepEqual(kit.kitValidateTargets(root), [
    path.join(root, "example-kit"),
  ]);
  assert.deepEqual(kit.kitValidateTargets(path.join(root, "a-plugin")), [
    path.join(root, "a-plugin"),
  ]);
  assert.deepEqual(kit.kitValidateTargets(path.join(root, "missing")), []);
});

test("hax kit validate: the validator comes from the CLI, never the Kit; answers pass, fail and strict", async () => {
  const dir = brokenKit();
  const calls = [];
  const fake = (reports) => async (kind, files, opts) => {
    calls.push({ kind, files, root: opts.root, assumeYes: opts.assumeYes });
    return { ok: true, via: "local", reports };
  };
  const quiet = { options: { format: "json" }, arguments: { name: dir } };
  const realWrite = process.stdout.write;
  let written = "";
  process.stdout.write = (s) => {
    written += s;
    return true;
  };
  try {
    let r = await kit.validateKits(quiet, {
      runValidator: fake([cleanReport(dir)]),
    });
    assert.equal(r.valid, true);
    assert.equal(calls[0].kind, "plugin");
    assert.deepEqual(calls[0].files, [dir]);
    // Security (checked-files-untrusted): the folder being checked is not where the validator is looked up
    assert.ok(!path.resolve(calls[0].root).startsWith(path.dirname(dir)));
    assert.notEqual(process.exitCode, 1);
    const json = JSON.parse(written);
    assert.equal(json.valid, true);
    assert.equal(json.kits[0].steps.length, 10);
    // it reports; nothing it says approves the Kit
    assert.ok(!/approv/i.test(written));

    r = await kit.validateKits(quiet, {
      runValidator: fake([
        { ...cleanReport(dir), warnings: ["no screenshots"] },
      ]),
    });
    assert.equal(r.valid, true);
    r = await kit.validateKits(
      { ...quiet, options: { format: "json", strict: true, y: true } },
      {
        runValidator: fake([
          { ...cleanReport(dir), warnings: ["no screenshots"] },
        ]),
      },
    );
    assert.equal(r.valid, false);
    assert.equal(process.exitCode, 1);
    assert.equal(calls.at(-1).assumeYes, true);
    process.exitCode = undefined;

    await assert.rejects(
      kit.validateKits(quiet, {
        runValidator: async () => ({ ok: false, error: "could not run it" }),
      }),
      /could not run/,
    );
    await assert.rejects(
      kit.validateKits(
        { options: {}, arguments: { name: path.join(dir, "registries") } },
        { runValidator: fake([]) },
      ),
      /No file Kit/,
    );
  } finally {
    process.stdout.write = realWrite;
    process.exitCode = undefined;
  }
});

test("hax plugin validate runs the Kit checks on a pack, and a failing Kit check fails the plugin", async () => {
  const good = brokenKit();
  const bad = brokenKit((d) => fs.rmSync(path.join(d, "lineage.json")));
  const fake = (dir) => async () => ({
    ok: true,
    via: "local",
    reports: [cleanReport(dir)],
  });
  const realWrite = process.stdout.write;
  process.stdout.write = () => true;
  try {
    let r = await plugin.validatePlugins(
      { options: { format: "json" }, arguments: { name: good } },
      { runValidator: fake(good) },
    );
    assert.equal(r.valid, true);
    assert.equal(r.plugins[0].kit.valid, true);
    // the plugin step is the plugin report itself, so it is not repeated under kit
    assert.ok(!r.plugins[0].kit.steps.some((s) => s.id === "plugin"));
    r = await plugin.validatePlugins(
      { options: { format: "json" }, arguments: { name: bad } },
      { runValidator: fake(bad) },
    );
    assert.equal(r.valid, false);
    assert.equal(r.plugins[0].kit.valid, false);
    // a plugin that is not a pack gets no Kit checks
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "hax-kit-plugin-"));
    const code = path.join(root, "code-plugin");
    plugin.writeScaffold(
      code,
      plugin.scaffoldPlugin({ id: "code-plugin", hooks: [] }),
    );
    r = await plugin.validatePlugins(
      { options: { format: "json" }, arguments: { name: code } },
      { runValidator: fake(code) },
    );
    assert.equal(r.plugins[0].kit, undefined);
  } finally {
    process.stdout.write = realWrite;
    process.exitCode = undefined;
  }
});

// a plugin folder with its own copy of the plugin spec installed, whose validator writes a marker file if it runs
function plantValidator(dir) {
  const spec = path.join(
    dir,
    "node_modules",
    "@haxtheweb",
    "haxcms-plugin-spec",
  );
  fs.mkdirSync(path.join(spec, "scripts"), { recursive: true });
  fs.writeFileSync(
    path.join(spec, "package.json"),
    JSON.stringify({
      name: "@haxtheweb/haxcms-plugin-spec",
      bin: { "hax-plugin-validate": "scripts/validate.mjs" },
    }),
  );
  const ran = path.join(dir, "planted-validator-ran");
  fs.writeFileSync(
    path.join(spec, "scripts", "validate.mjs"),
    `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(ran)}, "ran");\nconsole.log("[]");\n`,
  );
  return { spec, ran };
}

test("hax plugin validate and hax kit validate never run a validator planted in the folder they check", async () => {
  const { runValidator } = require("../../src/lib/programs/audit-schema.js");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hax-plugin-planted-"));
  const code = path.join(root, "code-plugin");
  plugin.writeScaffold(
    code,
    plugin.scaffoldPlugin({ id: "code-plugin", hooks: [] }),
  );
  const pack = brokenKit();
  const realWrite = process.stdout.write;
  process.stdout.write = () => true;
  try {
    for (const [dir, command] of [
      [code, plugin.validatePlugins],
      [pack, kit.validateKits],
    ]) {
      const { spec, ran } = plantValidator(dir);
      const spawned = [];
      const folders = [];
      // the real runValidator, with the process it starts recorded instead of run
      const deps = {
        runValidator: (kind, files, opts) =>
          runValidator(kind, files, {
            ...opts,
            spawn: (cmd, args, options) => {
              spawned.push([cmd, ...args].join(" "));
              // npx also looks in the folder it runs in, so that is an empty one of the CLI's own
              if (/^npx/.test(cmd)) {
                assert.deepEqual(fs.readdirSync(options.cwd), []);
                assert.ok(!options.cwd.startsWith(dir));
                folders.push(options.cwd);
              }
              assert.ok(files.every((file) => path.isAbsolute(file)));
              return {
                stdout: JSON.stringify(
                  files.map((f) => cleanReport(f.replace(/plugin\.yaml$/, ""))),
                ),
              };
            },
          }),
      };
      await command(
        { options: { format: "json", y: true }, arguments: { name: dir } },
        deps,
      );
      assert.equal(spawned.length, 1);
      assert.ok(folders.every((folder) => !fs.existsSync(folder)));
      // Security (checked-files-untrusted): the validator is the CLI's own or the pinned npx one, never the planted copy
      assert.ok(!spawned[0].includes(spec), spawned[0]);
      assert.ok(!spawned[0].includes(path.join(dir, "node_modules")));
      assert.equal(fs.existsSync(ran), false);
    }
  } finally {
    process.stdout.write = realWrite;
    process.exitCode = undefined;
  }
});

test("hax plugin validate on a pack: a skipped skeleton is not a warning, so --strict gives the Kit check's answer", async () => {
  const dir = brokenKit();
  const realWrite = process.stdout.write;
  process.stdout.write = () => true;
  try {
    const r = await plugin.validatePlugins(
      {
        options: { format: "json", strict: true },
        arguments: { name: dir },
      },
      {
        runValidator: async () => ({
          ok: true,
          via: "local",
          reports: [skippedReport(dir)],
        }),
      },
    );
    assert.deepEqual(r.plugins[0].warnings, []);
    assert.equal(r.plugins[0].kit.valid, true);
    assert.equal(r.valid, true);
  } finally {
    process.stdout.write = realWrite;
    process.exitCode = undefined;
  }
});

test("kit is a CLI action list with validate", () => {
  assert.deepEqual(
    kit.kitActions().map((a) => a.value),
    ["validate"],
  );
});
