"use strict";

// Covers the remaining testable siteCommandDetected() branches in
// src/lib/programs/site.js that site-command-simple.test.cjs does not:
// the site-scoped GET routes (list-files/search/tags/blocks/analytics),
// skeleton export/install, sync/rsync, theme switching, site:element,
// the surge/netlify/vercel publish flows (with their static-publish
// prepare/restore cycle), the setup:github-actions/gitlab-ci scaffolds,
// site:html/md/schema output, node:edit/add/delete, revisions, export,
// files upload/delete and search-replace. The rest of the giant switch
// stays covered by the smoke tests per the plan's out-of-scope section.
//
// Mocking follows the same conventions as site-command-simple.test.cjs,
// plus: the haxcms-nodejs route handlers are replaced on the raw allRoutes
// module BEFORE site.js is required, and the cliBridge export of the
// haxcms-nodejs dist cli.js (dynamically imported by site.js) is replaced
// with a recorder BEFORE site.js is required (babel's dynamic-import
// transform snapshots it into the interop copy on first call).
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const ISOLATED_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hax-site-more-"));
process.env.HOME = ISOLATED_HOME;
process.env.USERPROFILE = ISOLATED_HOME;
fs.mkdirSync(path.join(ISOLATED_HOME, ".haxtheweb"), { recursive: true });

const { installClackStub } = require("../_helpers/clack-stub.cjs");
const stub = installClackStub();

require("@babel/register");

const test = require("node:test");
const assert = require("node:assert/strict");

const intros = [];
stub.intro = (msg) => {
  intros.push(String(msg));
};
const notes = [];
stub.note = (msg) => {
  notes.push(String(msg));
};
const outros = [];
stub.outro = (msg) => {
  outros.push(String(msg));
};
stub.cancel = () => {
  /* quiet */
};
stub.spinner = () => ({ start() {}, stop() {} });
let groupResponse = { action: "quit" };
stub.group = async () => groupResponse;
stub.select = async () => null;
stub.text = async () => "placeholder";
stub.confirm = async () => true;

// silence structured logging output
const logging = require("../../src/lib/logging.js");
logging.log = () => {};

// --- patched haxcms-nodejs route handlers (BEFORE site.js is required) ---
const allRoutesModule = require("@haxtheweb/haxcms-nodejs/dist/lib/allRoutes.js");
const allRoutes = allRoutesModule.allRoutes;
const routeHandlerCalls = [];
function recordAndRespond(name, payloadFactory) {
  return (req, res) => {
    routeHandlerCalls.push({
      name,
      body: req.body,
      query: req.query,
      params: req.params,
    });
    res.status(200);
    res.json(payloadFactory());
  };
}
allRoutes.site.map.get["v1/files"] = recordAndRespond("v1/files", () => ({
  status: 200,
  data: { files: ["a.png", "b.jpg"] },
}));
allRoutes.site.map.get["v1/search"] = recordAndRespond("v1/search", () => ({
  status: 200,
  data: { items: [{ title: "result" }] },
}));
allRoutes.site.map.get["v1/tags"] = recordAndRespond("v1/tags", () => ({
  status: 200,
  data: { tags: ["intro", "lesson"] },
}));
allRoutes.site.map.get["v1/blocks"] = recordAndRespond("v1/blocks", () => ({
  status: 200,
  data: { blocks: ["video"] },
}));
allRoutes.site.map.get["v1/analytics"] = recordAndRespond(
  "v1/analytics",
  () => ({
    status: 200,
    data: { analytics: { pages: 2 } },
  }),
);
// mutable so the failure path can be driven per test; the route response
// envelope is {status, data: {skeleton, filename}} as read by the branch
let skeletonExportPayload = {
  status: 200,
  data: {
    skeleton: { meta: { name: "exported" }, site: {}, build: { items: [] } },
    filename: "exported-skeleton.json",
  },
};
allRoutes.system.map.post["sites/:siteName/download-skeleton"] =
  recordAndRespond("download-skeleton", () => skeletonExportPayload);
allRoutes.system.map.post["sites/:siteName/save-as-template"] =
  recordAndRespond("save-as-template", () => ({
    status: 200,
    data: { name: "saved-template", machineName: "saved-template" },
  }));
allRoutes.system.map.post["actions/html-to-md"] = recordAndRespond(
  "html-to-md",
  () => ({
    status: 200,
    data: { contents: "# markdown output" },
  }),
);

// --- patched cliBridge (BEFORE site.js is required) ---
const cliModule = require("@haxtheweb/haxcms-nodejs/dist/cli.js");
const cliBridgeCalls = [];
let cliBridgeResponse = {
  res: { statusCode: 200, status: 200, data: { status: 200 } },
};
cliModule.cliBridge = async (route, body, method, fileObj) => {
  cliBridgeCalls.push({ route, body, method, fileObj });
  return cliBridgeResponse;
};

// --- fake active HAXsite served by the patched systemStructureContext ---
const SITE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "hax-more-site-"));
// static-publish fixtures: ghpages.html swap + build/ + wc-registry cleanup
fs.writeFileSync(path.join(SITE_DIR, "index.html"), "original index");
fs.writeFileSync(path.join(SITE_DIR, "ghpages.html"), "ghpages entry");
fs.mkdirSync(path.join(SITE_DIR, "build"), { recursive: true });
fs.writeFileSync(path.join(SITE_DIR, "build", "artifact.js"), "x");
fs.writeFileSync(path.join(SITE_DIR, "wc-registry.json"), "{}");
fs.writeFileSync(
  path.join(SITE_DIR, "site.json"),
  JSON.stringify({
    id: "fake-site-id",
    title: "Fake Site",
    description: "A fake site",
    metadata: {
      author: {},
      site: { name: "fakesite", created: 1717000000, updated: 1717000000 },
      theme: { name: "clean-one", element: "clean-one" },
    },
    items: [
      {
        id: "item-1",
        title: "Page One",
        indent: 0,
        parent: null,
        order: 0,
        slug: "page-one",
        location: "pages/page-1/index.html",
        metadata: { published: true },
      },
    ],
  }),
);
fs.mkdirSync(path.join(SITE_DIR, "pages", "page-1"), { recursive: true });
fs.writeFileSync(
  path.join(SITE_DIR, "pages", "page-1", "index.html"),
  "<p>hello world</p>",
);
fs.mkdirSync(path.join(SITE_DIR, "assets"), { recursive: true });
fs.writeFileSync(path.join(SITE_DIR, "assets", "babel-polyfill.js"), "x");
// site:element + theme flows write into custom/src
fs.mkdirSync(path.join(SITE_DIR, "custom", "src"), { recursive: true });

const updateNodeCalls = [];
const writeLocationCalls = [];
const addPageCalls = [];
const manifestSaves = [];
const fakeItems = [
  {
    id: "item-1",
    title: "Page One",
    indent: 0,
    parent: null,
    order: 1,
    slug: "page-one",
    location: "pages/page-1/index.html",
    metadata: {},
  },
  {
    id: "item-2",
    title: "Page Two",
    indent: 1,
    parent: "item-1",
    order: 2,
    slug: "page-two",
    location: "pages/page-2/index.html",
    metadata: {},
  },
];
const fakeHaxsite = {
  name: "fakesite",
  directory: SITE_DIR,
  manifest: {
    title: "Fake Site",
    description: "A fake site",
    items: fakeItems,
    metadata: {
      site: { updated: 1717000000 },
      theme: { name: "clean-one", element: "clean-one" },
    },
    findBranch(id) {
      return fakeItems.filter((item) => item.id === id);
    },
    orderTree(items) {
      return items;
    },
    save() {},
  },
  loadNode(id) {
    const item = fakeItems.find((entry) => entry.id === id);
    if (!item) {
      return undefined;
    }
    return {
      ...item,
      writeLocation: async (content) => {
        writeLocationCalls.push(content);
        return true;
      },
    };
  },
  async getPageContent() {
    return '<p>hello world</p><my-widget title="w">deep content</my-widget>';
  },
  async updateNode(page) {
    updateNodeCalls.push(JSON.parse(JSON.stringify(page)));
    return { res: { statusCode: 200, data: { status: 200 } } };
  },
  // site:items-import calls addPage(parent, title, "html", slug, null,
  // indent, content, order, metadata) per imported item
  async addPage(...args) {
    addPageCalls.push({
      parent: args[0],
      title: args[1],
      slug: args[3],
      id: args[4],
      indent: args[5],
      content: args[6],
      order: args[7],
      metadata: args[8],
    });
    return { id: `imported-${addPageCalls.length}` };
  },
};
const haxcmsLib = require("@haxtheweb/haxcms-nodejs/dist/lib/HAXCMS.js");
haxcmsLib.systemStructureContext = async () => fakeHaxsite;
haxcmsLib.HAXCMS.getThemes = async () => ({
  "clean-one": {
    element: "clean-one",
    path: "./themes/clean-one.js",
    name: "CleanOne",
  },
});

// --- no real subprocesses (module-load version probes included) ---
const utils = require("../../src/lib/utils.js");
const execCalls = [];
let publishError = null;
utils.exec = async (cmd, cmdOpts) => {
  execCalls.push({ cmd, opts: cmdOpts });
  return { stdout: "", stderr: "" };
};
// what a host was handed: the folder is gone once the publish is over
function handedOver(args, cmdOpts) {
  const dir =
    (args.find((arg) => arg.startsWith("--dir=")) || "").slice(6) ||
    (cmdOpts && cmdOpts.cwd) ||
    "";
  const read = (file) =>
    fs.existsSync(path.join(dir, file))
      ? fs.readFileSync(path.join(dir, file), "utf8")
      : null;
  return {
    dir,
    page: read("page-one.html") || read("page-one/index.html"),
    vercel: read("vercel.json"),
    link: read(".vercel/project.json"),
  };
}
utils.interactiveExec = async (cmd, args, cmdOpts) => {
  execCalls.push({
    cmd: `${cmd} ${args.join(" ")}`,
    opts: cmdOpts,
    handed: handedOver(args, cmdOpts),
  });
};
// Security (R2-L-1): non-interactive commands run as argument arrays
utils.runCommand = async (cmd, args = [], cmdOpts = {}) => {
  execCalls.push({
    cmd: `${cmd} ${args.join(" ")}`,
    args,
    opts: cmdOpts,
    handed: handedOver(args, cmdOpts),
  });
  if (publishError && ["surge", "netlify", "vercel"].includes(cmd)) {
    throw publishError;
  }
  return { stdout: "", stderr: "" };
};

const {
  available,
  skipReason,
  module: siteModule,
} = require("../_helpers/site-canary.cjs");
const { siteCommandDetected } = available ? siteModule : {};

execCalls.length = 0;

const opts = { skip: skipReason, timeout: 30000 };

async function runSite(commandRun) {
  const originalExit = process.exit;
  let exitCode = null;
  process.exit = (code) => {
    exitCode = code;
    throw new Error("__process_exit__");
  };
  try {
    await assert.rejects(
      () => siteCommandDetected(commandRun),
      /__process_exit__/,
    );
    return exitCode;
  } finally {
    process.exit = originalExit;
    // failure paths set process.exitCode; never let it leak into the runner
    process.exitCode = 0;
  }
}

function resetMocks() {
  execCalls.length = 0;
  intros.length = 0;
  notes.length = 0;
  outros.length = 0;
  routeHandlerCalls.length = 0;
  cliBridgeCalls.length = 0;
  updateNodeCalls.length = 0;
  writeLocationCalls.length = 0;
  addPageCalls.length = 0;
  manifestSaves.length = 0;
  fakeItems[0].order = 1;
  fakeItems[1].order = 2;
  groupResponse = { action: "quit" };
  skeletonExportPayload = {
    status: 200,
    data: {
      skeleton: { meta: { name: "exported" }, site: {}, build: { items: [] } },
      filename: "exported-skeleton.json",
    },
  };
  cliBridgeResponse = {
    res: { statusCode: 200, status: 200, data: { status: 200 } },
  };
}

const calledRoute = (name) =>
  routeHandlerCalls.find((call) => call.name === name);

// --- site-scoped GET routes ---

test(
  "site:list-files and site:file-list hit the v1/files route for the active site",
  opts,
  async () => {
    resetMocks();
    const exitCode = await runSite({
      command: "site",
      arguments: { action: "site:list-files" },
      options: { quiet: true, i: true },
    });
    assert.equal(exitCode, 0);
    assert.ok(calledRoute("v1/files"), "v1/files route invoked");
    assert.equal(calledRoute("v1/files").query.siteName, "fakesite");
    // the alias case label drives the same route
    resetMocks();
    await runSite({
      command: "site",
      arguments: { action: "site:file-list" },
      options: { quiet: true, i: true },
    });
    assert.ok(calledRoute("v1/files"), "alias also invokes v1/files");
  },
);

test(
  "site:search forwards the query, fields, and limit to the v1/search route",
  opts,
  async () => {
    resetMocks();
    await runSite({
      command: "site",
      arguments: { action: "site:search" },
      options: {
        quiet: true,
        i: true,
        search: "lesson",
        searchField: "title,slug",
        searchLimit: "10",
      },
    });
    const call = calledRoute("v1/search");
    assert.ok(call, "v1/search route invoked");
    assert.equal(call.query.q, "lesson");
    assert.equal(call.query.fields, "title,slug");
    assert.equal(call.query["page.limit"], "10");
    assert.equal(call.query.siteName, "fakesite");
  },
);

test(
  "site:tags, site:blocks, and site:analytics hit their routes",
  opts,
  async () => {
    resetMocks();
    for (const action of ["site:tags", "site:blocks", "site:analytics"]) {
      routeHandlerCalls.length = 0;
      await runSite({
        command: "site",
        arguments: { action },
        options: { quiet: true, i: true },
      });
      assert.ok(routeHandlerCalls.length >= 1, `${action} invoked a route`);
      assert.equal(routeHandlerCalls[0].query.siteName, "fakesite");
    }
  },
);

// --- skeleton export / install ---

test(
  "site:skeleton-export writes the exported skeleton to --to-file",
  opts,
  async () => {
    resetMocks();
    const target = path.join(os.tmpdir(), "hax-skel-export-test.json");
    const exitCode = await runSite({
      command: "site",
      arguments: { action: "site:skeleton-export" },
      options: { quiet: false, i: true, toFile: target },
    });
    assert.equal(exitCode, 0);
    assert.ok(
      calledRoute("download-skeleton"),
      "download-skeleton route invoked",
    );
    const written = JSON.parse(fs.readFileSync(target, "utf8"));
    assert.equal(written.meta.name, "exported");
    assert.ok(
      outros.some((m) => m.includes("Kit exported to")),
      "success outro recorded",
    );
    fs.rmSync(target, { force: true });
  },
);

test(
  "site:skeleton-export reports the failure when the route errors",
  opts,
  async () => {
    resetMocks();
    skeletonExportPayload = { status: 500, data: { message: "nope" } };
    const exitCode = await runSite({
      command: "site",
      arguments: { action: "site:skeleton-export" },
      options: { quiet: false, i: true },
    });
    assert.equal(exitCode, 0);
    assert.ok(
      outros.some((m) => m.includes("Failed to export this site as a Kit")),
      "failure outro recorded",
    );
  },
);

test(
  "site:skeleton-install with --skeleton-file installs it for the user",
  opts,
  async () => {
    resetMocks();
    const skeletonDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "hax-skel-install-"),
    );
    const skeletonPath = path.join(skeletonDir, "installable.json");
    fs.writeFileSync(
      skeletonPath,
      JSON.stringify({
        meta: { name: "Installable Template" },
        site: {},
        build: {
          structure: "from-skeleton",
          type: "skeleton",
          items: [],
          files: [],
        },
      }),
    );
    // HAXCMS.configDirectory points into node_modules by default; redirect it
    // to a temp dir (snapshot + restore) so the install writes nowhere else —
    // the same pattern as site-skeleton.test.cjs
    const configRoot = fs.mkdtempSync(
      path.join(os.tmpdir(), "hax-skel-install-cfg-"),
    );
    const origConfigDir = haxcmsLib.HAXCMS.configDirectory;
    haxcmsLib.HAXCMS.configDirectory = configRoot;
    try {
      const exitCode = await runSite({
        command: "site",
        arguments: { action: "site:skeleton-install" },
        options: { quiet: true, i: true, skeletonFile: skeletonPath },
      });
      assert.equal(exitCode, 0);
      const skeletonsDir = path.join(configRoot, "user", "skeletons");
      const installed = fs.readdirSync(skeletonsDir);
      assert.equal(
        installed.length,
        1,
        "skeleton installed into user skeletons dir",
      );
      assert.ok(installed[0].endsWith(".json"));
    } finally {
      haxcmsLib.HAXCMS.configDirectory = origConfigDir;
      fs.rmSync(skeletonDir, { recursive: true, force: true });
      fs.rmSync(configRoot, { recursive: true, force: true });
    }
  },
);

test(
  "site:skeleton-install without a file saves the active site as a template",
  opts,
  async () => {
    resetMocks();
    const exitCode = await runSite({
      command: "site",
      arguments: { action: "site:skeleton-install" },
      options: { quiet: false, i: true },
    });
    assert.equal(exitCode, 0);
    assert.ok(
      calledRoute("save-as-template"),
      "save-as-template route invoked",
    );
    assert.ok(
      outros.some((m) => m.includes("Kit installed as saved-template")),
      "install outro recorded",
    );
  },
);

// --- sync / rsync ---

test("site:sync pulls and pushes the site repo", opts, async () => {
  resetMocks();
  await runSite({
    command: "site",
    arguments: { action: "site:sync" },
    options: { quiet: true, i: true },
  });
  const pull = execCalls.find((c) => c.cmd === "git pull");
  const push = execCalls.find((c) => c.cmd === "git push");
  assert.ok(pull && push, "git pull/push executed");
  assert.equal(pull.opts.cwd, SITE_DIR, "site dir passed as cwd");
  assert.equal(push.opts.cwd, SITE_DIR, "site dir passed as cwd");
});

test(
  "site:rsync builds the rsync command from the CLI options",
  opts,
  async () => {
    resetMocks();
    const destination = fs.mkdtempSync(
      path.join(os.tmpdir(), "hax-rsync-dest-"),
    );
    try {
      const exitCode = await runSite({
        command: "site",
        arguments: { action: "site:rsync" },
        options: {
          quiet: true,
          i: false,
          y: true,
          source: SITE_DIR,
          destination,
          exclude: "node_modules,dist",
          dryRun: true,
        },
      });
      assert.equal(exitCode, 0);
      const rsync = execCalls.find((c) => c.cmd.includes("rsync -avz"));
      assert.ok(rsync, "rsync executed");
      assert.ok(rsync.cmd.includes("--dry-run"), "dry run flag included");
      assert.ok(
        rsync.cmd.includes("--exclude=node_modules --exclude=dist"),
        "exclude patterns included",
      );
      // Security (R2-M-1): "--" ends option parsing before the paths and the
      // paths are separate argv entries (no shell)
      assert.deepEqual(rsync.args.slice(-3), [
        "--",
        `${SITE_DIR}/`,
        destination,
      ]);
    } finally {
      fs.rmSync(destination, { recursive: true, force: true });
    }
  },
);

// Security (R2-M-1): an option-looking --destination is refused before rsync
test(
  "site:rsync prompt validation rejects an option-looking destination",
  opts,
  async () => {
    const { rsyncArgError } = siteModule;
    assert.match(
      rsyncArgError("-e touch /tmp/x", "destination"),
      /cannot start with/,
    );
    assert.match(rsyncArgError("a;b", "destination"), /shell metacharacters/);
    assert.equal(rsyncArgError("user@host:/var/www", "destination"), undefined);
  },
);

// --- theme / element ---

test(
  "site:theme switches a core theme through the appearance operation",
  opts,
  async () => {
    resetMocks();
    fakeHaxsite.manifest.__saved = false;
    fakeHaxsite.manifest.save = () => {
      fakeHaxsite.manifest.__saved = true;
    };
    await runSite({
      command: "site",
      arguments: { action: "site:theme" },
      options: { quiet: true, i: true, theme: "clean-one" },
    });
    // haxtheweb/issues#3292: PATCH /v1/site/appearance, as the API does
    assert.equal(cliBridgeCalls.length, 1);
    assert.equal(cliBridgeCalls[0].route, "v1/site/appearance");
    assert.equal(cliBridgeCalls[0].method, "patch");
    assert.deepEqual(cliBridgeCalls[0].body, {
      site: { name: "fakesite" },
      manifest: {
        theme: { "manifest-metadata-theme-element": "clean-one" },
      },
    });
    assert.equal(fakeHaxsite.manifest.__saved, false, "CLI does not write");
  },
);

test(
  "site:theme records an unknown theme as a custom entry",
  opts,
  async () => {
    resetMocks();
    fakeHaxsite.manifest.__saved = false;
    await runSite({
      command: "site",
      arguments: { action: "site:theme" },
      options: { quiet: true, i: true, theme: "brand-new-theme" },
    });
    assert.equal(
      fakeHaxsite.manifest.metadata.theme.element,
      "brand-new-theme",
    );
    assert.equal(fakeHaxsite.manifest.metadata.theme.name, "BrandNewTheme");
    assert.ok(fakeHaxsite.manifest.__saved, "manifest saved");
  },
);

test(
  "site:theme sends no theme variables of its own for a core theme",
  opts,
  async () => {
    resetMocks();
    fakeHaxsite.manifest.metadata.theme = {
      name: "clean-one",
      element: "clean-one",
      variables: { icon: "icons:record-voice-over", hexCode: "#3f51b5" },
    };
    await runSite({
      command: "site",
      arguments: { action: "site:theme" },
      options: { quiet: true, i: true, theme: "clean-one" },
    });
    assert.deepEqual(
      Object.keys(cliBridgeCalls[0].body.manifest.theme),
      ["manifest-metadata-theme-element"],
      "only the theme element, like the API's appearance form",
    );
  },
);

test(
  "site:theme keeps the site theme variables for an unregistered theme",
  opts,
  async () => {
    resetMocks();
    fakeHaxsite.manifest.metadata.theme = {
      name: "clean-one",
      element: "clean-one",
      variables: { hexCode: "#aa8833" },
    };
    await runSite({
      command: "site",
      arguments: { action: "site:theme" },
      options: { quiet: true, i: true, theme: "another-new-theme" },
    });
    assert.equal(
      fakeHaxsite.manifest.metadata.theme.element,
      "another-new-theme",
    );
    assert.deepEqual(fakeHaxsite.manifest.metadata.theme.variables, {
      hexCode: "#aa8833",
    });
  },
);

test(
  "site:theme always writes a variables object for an unregistered theme",
  opts,
  async () => {
    resetMocks();
    fakeHaxsite.manifest.metadata.theme = {
      name: "clean-one",
      element: "clean-one",
    };
    await runSite({
      command: "site",
      arguments: { action: "site:theme" },
      options: { quiet: true, i: true, theme: "yet-another-theme" },
    });
    const theme = fakeHaxsite.manifest.metadata.theme;
    assert.equal(typeof theme.variables, "object");
    assert.ok(theme.variables !== null && !Array.isArray(theme.variables));
  },
);

test(
  "site:element writes the rendered element into custom/src",
  opts,
  async () => {
    resetMocks();
    const exitCode = await runSite({
      command: "site",
      arguments: { action: "site:element" },
      options: { quiet: true, i: true, name: "brand-new-el" },
    });
    assert.equal(exitCode, 0);
    const elementPath = path.join(SITE_DIR, "custom", "src", "brand-new-el.js");
    assert.ok(fs.existsSync(elementPath), "element file written");
    assert.ok(
      fs.readFileSync(elementPath, "utf8").includes("brand-new-el"),
      "rendered into the file",
    );
    assert.ok(
      notes.some((n) => n.includes("Add to another web component")),
      "usage note recorded",
    );
  },
);

// --- surge / netlify / vercel publish flows ---

// haxtheweb/issues#3407: the static build goes out, never the site folder
function siteFiles() {
  return fs
    .readdirSync(SITE_DIR, { recursive: true })
    .map((file) => {
      const full = path.join(SITE_DIR, file);
      return fs.statSync(full).isFile()
        ? `${file}:${fs.readFileSync(full, "utf8")}`
        : file;
    })
    .sort();
}

const hostArgs = {
  surge: "surge . my-site.example.com",
  netlify: "--site=my-site.example.com",
  vercel: "--name=my-site.example.com",
};
for (const publisher of Object.keys(hostArgs)) {
  for (const action of [`site:${publisher}`, "site:publish"]) {
    test(
      `${action} sends the static build to ${publisher} and leaves the site alone`,
      opts,
      async () => {
        resetMocks();
        const before = siteFiles();
        const exitCode = await runSite({
          command: "site",
          arguments: { action },
          options: {
            quiet: true,
            i: false,
            y: true,
            domain: "my-site.example.com",
            ...(action === "site:publish" ? { provider: publisher } : {}),
          },
        });
        assert.equal(exitCode, 0);
        const calls = execCalls.filter(
          (c) => c.cmd.startsWith(`${publisher} `) && c.args,
        );
        const publish = calls[calls.length - 1];
        assert.ok(publish, `${publisher} publish executed`);
        // Security (R2-M-1): the domain is --opt=<value>, never an option
        assert.ok(publish.cmd.includes(hostArgs[publisher]), publish.cmd);
        assert.ok(
          publish.handed.page && publish.handed.page.includes("hello world"),
          "the page is its own file with its text",
        );
        assert.ok(!publish.handed.dir.startsWith(SITE_DIR));
        assert.ok(!fs.existsSync(publish.handed.dir), "cleaned up after");
        assert.deepEqual(siteFiles(), before);
        if (publisher === "netlify") {
          assert.equal(publish.opts.cwd, fs.realpathSync(SITE_DIR));
        }
      },
    );
  }
}

test(
  "site:publish to vercel says the folder is built and keeps the site's own settings and link",
  opts,
  async () => {
    resetMocks();
    const config = path.join(SITE_DIR, "vercel.json");
    const link = path.join(SITE_DIR, ".vercel", "project.json");
    const own = JSON.stringify({
      buildCommand: "npm run build",
      ignoreCommand: "exit 0",
      headers: [{ source: "/(.*)", headers: [] }],
    });
    fs.writeFileSync(config, own);
    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.writeFileSync(link, '{"projectId":"p"}');
    try {
      const exitCode = await runSite({
        command: "site",
        arguments: { action: "site:publish" },
        options: { quiet: true, i: false, y: true, provider: "vercel" },
      });
      assert.equal(exitCode, 0);
      const { handed } = execCalls.find((c) => c.cmd === "vercel --prod");
      assert.deepEqual(JSON.parse(handed.vercel), {
        headers: [{ source: "/(.*)", headers: [] }],
        framework: null,
        installCommand: "",
        buildCommand: "",
        outputDirectory: ".",
      });
      assert.equal(handed.link, '{"projectId":"p"}');
      assert.equal(fs.readFileSync(config, "utf8"), own);
    } finally {
      fs.rmSync(config, { force: true });
      fs.rmSync(path.dirname(link), { recursive: true, force: true });
    }
  },
);

test("site:publish keeps the build in --out-dir", opts, async () => {
  resetMocks();
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "out-")), "dist");
  try {
    const exitCode = await runSite({
      command: "site",
      arguments: { action: "site:publish" },
      options: {
        quiet: true,
        i: false,
        y: true,
        provider: "surge",
        outDir: out,
      },
    });
    assert.equal(exitCode, 0);
    assert.ok(fs.existsSync(path.join(out, "index.html")));
  } finally {
    fs.rmSync(path.dirname(out), { recursive: true, force: true });
  }
});

test(
  "site:publish fails with an exit code: no host named, an unknown one, or the host refused",
  opts,
  async () => {
    const publish = (options) =>
      runSite({
        command: "site",
        arguments: { action: "site:publish" },
        options: { quiet: true, i: false, y: true, ...options },
      });
    resetMocks();
    assert.equal(await publish({}), 1);
    assert.equal(await publish({ provider: "ftp" }), 1);
    assert.ok(!execCalls.some((c) => /^(surge|netlify|vercel) /.test(c.cmd)));
    publishError = new Error("not signed in");
    try {
      assert.equal(await publish({ provider: "surge" }), 1);
    } finally {
      publishError = null;
    }
  },
);

// --- surge 0.40+ grammar: scripted / interactive publish targeting ---
// surge 0.40 stopped publishing on a bare `surge .` (it only prints project
// info now), so the publish flow must always resolve a target: --domain,
// then the domain surge remembered in the project's CNAME, then (with --y)
// the deterministic haxcli-<name>.surge.sh default for scripted first publishes

test(
  "site:surge --y without --domain or CNAME publishes to the haxcli- default domain",
  opts,
  async () => {
    resetMocks();
    const exitCode = await runSite({
      command: "site",
      arguments: { action: "site:surge" },
      options: { quiet: true, i: true, y: true },
    });
    assert.equal(exitCode, 0);
    const publish = execCalls.find((c) => c.cmd.includes("surge ."));
    assert.ok(publish, "surge publish executed");
    assert.ok(
      publish.cmd.endsWith("surge . haxcli-fakesite.surge.sh"),
      "deterministic haxcli-<name>.surge.sh default used for the scripted first publish",
    );
  },
);

test(
  "site:surge --y republishes to the domain remembered in the project CNAME",
  opts,
  async () => {
    resetMocks();
    fs.writeFileSync(
      path.join(SITE_DIR, "CNAME"),
      "previous-domain.surge.sh\n",
    );
    try {
      const exitCode = await runSite({
        command: "site",
        arguments: { action: "site:surge" },
        options: { quiet: true, i: true, y: true },
      });
      assert.equal(exitCode, 0);
      const publish = execCalls.find((c) => c.cmd.includes("surge ."));
      assert.ok(publish, "surge publish executed");
      assert.ok(
        publish.cmd.endsWith("surge . previous-domain.surge.sh"),
        "CNAME-remembered domain wins over the haxcli- default",
      );
    } finally {
      fs.rmSync(path.join(SITE_DIR, "CNAME"), { force: true });
    }
  },
);

test(
  "site:surge interactive first publish uses the surge 0.40 publish verb, not a bare surge .",
  opts,
  async () => {
    resetMocks();
    const exitCode = await runSite({
      command: "site",
      arguments: { action: "site:surge" },
      options: { quiet: true, i: true },
    });
    assert.equal(exitCode, 0);
    // the interactiveExec mock records `${cmd} ${args.join(' ')}`; on
    // surge >= 0.40 a bare `surge .` only prints project info instead of
    // publishing, so the first interactive publish needs the publish verb
    assert.ok(
      execCalls.some((c) => c.cmd === "surge . publish"),
      "surge . publish invoked for the interactive no-domain publish",
    );
  },
);

test(
  "site:surge interactive republish passes the CNAME domain through without prompting",
  opts,
  async () => {
    resetMocks();
    fs.writeFileSync(path.join(SITE_DIR, "CNAME"), "previous-domain.surge.sh");
    try {
      const exitCode = await runSite({
        command: "site",
        arguments: { action: "site:surge" },
        options: { quiet: true, i: true },
      });
      assert.equal(exitCode, 0);
      assert.ok(
        execCalls.some((c) => c.cmd === "surge . previous-domain.surge.sh"),
        "CNAME domain passed as the publish target (path + domain publishes unprompted)",
      );
    } finally {
      fs.rmSync(path.join(SITE_DIR, "CNAME"), { force: true });
    }
  },
);

// --- setup scaffolds ---

test(
  "setup:github-actions copies the workflow into the site",
  opts,
  async () => {
    resetMocks();
    const exitCode = await runSite({
      command: "site",
      arguments: { action: "setup:github-actions" },
      options: { quiet: true, i: true, y: true },
    });
    assert.equal(exitCode, 0);
    const workflow = path.join(SITE_DIR, ".github", "workflows", "deploy.yml");
    assert.ok(fs.existsSync(workflow), "workflow file created");
  },
);

test("setup:gitlab-ci copies the CI file into the site", opts, async () => {
  resetMocks();
  const exitCode = await runSite({
    command: "site",
    arguments: { action: "setup:gitlab-ci" },
    options: { quiet: true, i: true, y: true },
  });
  assert.equal(exitCode, 0);
  assert.ok(
    fs.existsSync(path.join(SITE_DIR, ".gitlab-ci.yml")),
    "CI file created",
  );
});

test("setup:replit copies the .replit config into the site", opts, async () => {
  resetMocks();
  const exitCode = await runSite({
    command: "site",
    arguments: { action: "setup:replit" },
    options: { quiet: true, i: true, y: true },
  });
  assert.equal(exitCode, 0);
  assert.ok(
    fs.existsSync(path.join(SITE_DIR, ".replit")),
    ".replit file created",
  );
});

test(
  "setup:vercel writes the 404 function and adds its rewrites after the site's own",
  opts,
  async () => {
    resetMocks();
    const config = path.join(SITE_DIR, "vercel.json");
    const fn = path.join(SITE_DIR, "api", "haxcms-not-found.js");
    fs.writeFileSync(
      config,
      JSON.stringify({
        outputDirectory: "_static",
        rewrites: [{ source: "/old", destination: "/new" }],
      }),
    );
    try {
      let exitCode = await runSite({
        command: "site",
        arguments: { action: "setup:vercel" },
        options: { quiet: true, i: true, y: true },
      });
      assert.equal(exitCode, 0);
      assert.ok(fs.existsSync(fn), "function written");
      const written = JSON.parse(fs.readFileSync(config, "utf8"));
      assert.equal(written.outputDirectory, "_static");
      assert.equal(written.rewrites.length, 3);
      assert.deepEqual(written.rewrites[0], {
        source: "/old",
        destination: "/new",
      });
      // again: nothing added twice
      exitCode = await runSite({
        command: "site",
        arguments: { action: "setup:vercel" },
        options: { quiet: true, i: true, y: true },
      });
      assert.equal(exitCode, 0);
      assert.equal(
        JSON.parse(fs.readFileSync(config, "utf8")).rewrites.length,
        3,
      );
    } finally {
      fs.rmSync(config, { force: true });
      fs.rmSync(path.join(SITE_DIR, "api"), { recursive: true, force: true });
    }
  },
);

// --- site:html / site:md / site:schema ---

test("site:html writes the whole site as HTML to --to-file", opts, async () => {
  resetMocks();
  const target = path.join(os.tmpdir(), "hax-site-html-test.html");
  await runSite({
    command: "site",
    arguments: { action: "site:html" },
    options: { quiet: true, i: true, toFile: target },
  });
  const contents = fs.readFileSync(target, "utf8");
  assert.ok(
    contents.includes("<h1>Page One</h1>"),
    "first page title included",
  );
  assert.ok(contents.includes("hello world"), "page content included");
  fs.rmSync(target, { force: true });
});

test(
  "site:md converts the site HTML through the html-to-md route",
  opts,
  async () => {
    resetMocks();
    const target = path.join(os.tmpdir(), "hax-site-md-test.md");
    await runSite({
      command: "site",
      arguments: { action: "site:md" },
      options: { quiet: true, i: true, toFile: target },
    });
    assert.ok(calledRoute("html-to-md"), "html-to-md route invoked");
    assert.equal(fs.readFileSync(target, "utf8"), "# markdown output");
    fs.rmSync(target, { force: true });
  },
);

test(
  "site:schema converts the site into HAX element schema",
  opts,
  async () => {
    resetMocks();
    const target = path.join(os.tmpdir(), "hax-site-schema-test.json");
    await runSite({
      command: "site",
      arguments: { action: "site:schema" },
      options: { quiet: true, i: true, toFile: target },
    });
    const els = JSON.parse(fs.readFileSync(target, "utf8"));
    assert.ok(
      els.some((el) => el.tag === "h1" && el.content === "Page One"),
      "page headings included",
    );
    assert.ok(
      els.some((el) => el.tag === "my-widget"),
      "content elements converted",
    );
    fs.rmSync(target, { force: true });
  },
);

// --- node operations ---

test(
  "node:edit sets the title through the setTitle item operation",
  opts,
  async () => {
    resetMocks();
    await runSite({
      command: "site",
      arguments: { action: "node:edit" },
      options: {
        quiet: true,
        i: true,
        itemId: "item-1",
        nodeOp: "title",
        title: "Renamed Page",
      },
    });
    // haxtheweb/issues#3292: the API's PATCH /v1/items/:id operation, not a
    // direct site.json write
    assert.equal(updateNodeCalls.length, 0);
    assert.equal(cliBridgeCalls.length, 1);
    assert.equal(cliBridgeCalls[0].route, "v1/items/item-1");
    assert.equal(cliBridgeCalls[0].method, "patch");
    assert.equal(cliBridgeCalls[0].body.operation, "setTitle");
    assert.equal(cliBridgeCalls[0].body.title, "Renamed Page");
    assert.deepEqual(cliBridgeCalls[0].body.site, { name: "fakesite" });
  },
);

test(
  "node:edit sets tags through the setTags item operation",
  opts,
  async () => {
    resetMocks();
    await runSite({
      command: "site",
      arguments: { action: "node:edit" },
      options: {
        quiet: true,
        i: true,
        itemId: "item-1",
        nodeOp: "tags",
        tags: "intro,lesson",
      },
    });
    assert.equal(updateNodeCalls.length, 0);
    assert.equal(cliBridgeCalls.length, 1);
    assert.equal(cliBridgeCalls[0].body.operation, "setTags");
    assert.equal(cliBridgeCalls[0].body.tags, "intro,lesson");
  },
);

test(
  "node:edit saves page content through the content route",
  opts,
  async () => {
    resetMocks();
    await runSite({
      command: "site",
      arguments: { action: "node:edit" },
      options: {
        quiet: true,
        i: true,
        itemId: "item-1",
        nodeOp: "content",
        content: "<p>updated</p>",
      },
    });
    // saveNode writes the page; the CLI no longer writes it itself
    assert.equal(writeLocationCalls.length, 0);
    assert.equal(cliBridgeCalls.length, 1);
    assert.equal(cliBridgeCalls[0].route, "v1/content/item-1");
    assert.equal(cliBridgeCalls[0].method, "patch");
    const content = cliBridgeCalls[0].body.content;
    assert.match(content, /^<page-break [^>]*item-id="item-1"/);
    assert.ok(content.endsWith("</page-break><p>updated</p>"));
  },
);

test("node:add posts a new item through the cliBridge", opts, async () => {
  resetMocks();
  await runSite({
    command: "site",
    arguments: { action: "node:add" },
    options: {
      quiet: true,
      i: true,
      title: "A New Page",
      slug: "a-new-page",
      order: "3",
    },
  });
  const call = cliBridgeCalls[0];
  assert.equal(call.route, "v1/items");
  assert.equal(call.method, "post");
  assert.equal(call.body.node.title, "A New Page");
  assert.equal(call.body.node.location, "a-new-page");
  assert.equal(call.body.order, 3);
});

test(
  "node:add applies --published, --hide-in-menu and --locked after the create",
  opts,
  async () => {
    resetMocks();
    cliBridgeResponse = {
      res: {
        statusCode: 200,
        status: 200,
        data: { status: 200, data: { id: "item-new" } },
      },
    };
    await runSite({
      command: "site",
      arguments: { action: "node:add" },
      options: {
        quiet: true,
        i: false,
        y: true,
        title: "Privacy",
        slug: "privacy",
        published: "true",
        hideInMenu: "true",
        locked: "true",
      },
    });
    assert.deepEqual(
      cliBridgeCalls.map((call) => [call.route, call.body.operation || null]),
      [
        ["v1/items", null],
        ["v1/items/item-new", "setPublished"],
        ["v1/items/item-new", "setHideInMenu"],
        ["v1/items/item-new", "setLocked"],
      ],
    );
    assert.equal(cliBridgeCalls[1].body.published, true);
    assert.equal(cliBridgeCalls[2].body.hideInMenu, true);
    assert.equal(cliBridgeCalls[3].body.locked, true);
  },
);

// --- haxtheweb/issues#3125 / #3126 / #3127 ---

test(
  "node:edit applies several fields at once without prompting (by slug)",
  opts,
  async () => {
    resetMocks();
    const exitCode = await runSite({
      command: "site",
      arguments: { action: "node:edit" },
      options: {
        quiet: true,
        i: false,
        y: true,
        itemId: "page-one",
        title: "Edited Title",
        description: "Edited description",
        order: "5",
        hideInMenu: "false",
        content: "<p>edited body</p>",
      },
    });
    assert.equal(exitCode, 0);
    assert.equal(writeLocationCalls.length, 0);
    assert.equal(updateNodeCalls.length, 0);
    // content first (saveNode), then one item operation per field
    assert.deepEqual(
      cliBridgeCalls.map((call) => [call.route, call.body.operation || null]),
      [
        ["v1/content/item-1", null],
        ["v1/items/item-1", "setTitle"],
        ["v1/items/item-1", "setDescription"],
        ["v1/items/item-1", "setHideInMenu"],
        ["v1/items/item-1", "setParent"],
      ],
    );
    assert.ok(cliBridgeCalls[0].body.content.endsWith("<p>edited body</p>"));
    assert.equal(cliBridgeCalls[1].body.title, "Edited Title");
    assert.equal(cliBridgeCalls[2].body.description, "Edited description");
    assert.equal(cliBridgeCalls[3].body.hideInMenu, false);
    // --order alone keeps the current parent
    assert.equal(cliBridgeCalls[4].body.parent, null);
    assert.equal(cliBridgeCalls[4].body.order, 5);
  },
);

test(
  "node:edit fails when the backend refuses an operation",
  opts,
  async () => {
    resetMocks();
    cliBridgeResponse = {
      res: {
        statusCode: 403,
        data: { status: 403, data: { message: "Outline operations off" } },
      },
    };
    const exitCode = await runSite({
      command: "site",
      arguments: { action: "node:edit" },
      options: { quiet: true, i: false, y: true, itemId: "item-1", order: "2" },
    });
    assert.equal(exitCode, 1);
  },
);

test(
  "node:edit non-interactive without --item-id fails instead of prompting",
  opts,
  async () => {
    resetMocks();
    const exitCode = await runSite({
      command: "site",
      arguments: { action: "node:edit" },
      options: { quiet: true, i: false, y: true, title: "Anything" },
    });
    assert.equal(exitCode, 1);
    assert.equal(cliBridgeCalls.length, 0);
  },
);

test(
  "node:edit non-interactive with nothing to change fails (default title is not an edit)",
  opts,
  async () => {
    resetMocks();
    const exitCode = await runSite({
      command: "site",
      arguments: { action: "node:edit" },
      options: { quiet: true, i: false, y: true, itemId: "item-1" },
    });
    assert.equal(exitCode, 1);
    assert.equal(cliBridgeCalls.length, 0);
  },
);

test("node:edit reports an unknown item id or slug", opts, async () => {
  resetMocks();
  const exitCode = await runSite({
    command: "site",
    arguments: { action: "node:edit" },
    options: { quiet: true, i: false, y: true, itemId: "nope", slug: "x" },
  });
  assert.equal(exitCode, 1);
  assert.equal(cliBridgeCalls.length, 0);
});

test(
  "node:add without --order appends after the last sibling",
  opts,
  async () => {
    resetMocks();
    await runSite({
      command: "site",
      arguments: { action: "node:add" },
      options: { quiet: true, i: true, title: "Top Level" },
    });
    // top-level siblings: item-1 (order 1)
    assert.equal(cliBridgeCalls[0].body.order, 2);
    resetMocks();
    await runSite({
      command: "site",
      arguments: { action: "node:add" },
      options: { quiet: true, i: true, title: "Child", parent: "page-one" },
    });
    // parent given by slug resolves to item-1; its children: item-2 (order 2)
    assert.equal(cliBridgeCalls[0].body.parent, "item-1");
    assert.equal(cliBridgeCalls[0].body.order, 3);
  },
);

test(
  "node:add reads --content files as text (not a Buffer)",
  opts,
  async () => {
    resetMocks();
    const file = path.join(SITE_DIR, "probe.html");
    fs.writeFileSync(file, "<h2>From a file</h2>");
    try {
      await runSite({
        command: "site",
        arguments: { action: "node:add" },
        options: {
          quiet: true,
          i: true,
          title: "Probe",
          content: file,
          format: "html",
        },
      });
      assert.equal(typeof cliBridgeCalls[0].body.node.contents, "string");
      assert.equal(
        cliBridgeCalls[0].body.node.contents,
        "<h2>From a file</h2>",
      );
    } finally {
      fs.rmSync(file, { force: true });
    }
  },
);

test(
  "node:add keeps inline --content when a format is given",
  opts,
  async () => {
    resetMocks();
    await runSite({
      command: "site",
      arguments: { action: "node:add" },
      options: {
        quiet: true,
        i: true,
        title: "Inline",
        content: "<h2>inline</h2>",
        contentFormat: "html",
      },
    });
    assert.equal(cliBridgeCalls[0].body.node.contents, "<h2>inline</h2>");
  },
);

test("node:add exits 1 when the site API reports a failure", opts, async () => {
  resetMocks();
  const previous = cliBridgeResponse;
  cliBridgeResponse = {
    res: { statusCode: 500, data: { status: 500, data: { message: "nope" } } },
  };
  try {
    const exitCode = await runSite({
      command: "site",
      arguments: { action: "node:add" },
      options: { quiet: true, i: false, y: true, title: "Fails" },
    });
    assert.equal(exitCode, 1);
  } finally {
    cliBridgeResponse = previous;
  }
});

test(
  "node:delete confirms and deletes through the cliBridge",
  opts,
  async () => {
    resetMocks();
    await runSite({
      command: "site",
      arguments: { action: "node:delete" },
      options: { quiet: true, i: true, y: true, itemId: "item-2" },
    });
    const call = cliBridgeCalls[0];
    assert.equal(call.route, "v1/items/item-2");
    assert.equal(call.method, "delete");
    assert.equal(call.body.node.id, "item-2");
  },
);

test(
  "node:delete says why the backend refused: a locked page, not a missing one",
  opts,
  async () => {
    resetMocks();
    cliBridgeResponse = {
      res: {
        statusCode: 423,
        status: 423,
        data: { status: 423, data: { message: "Page is locked" } },
      },
    };
    const errors = [];
    const realError = console.error;
    console.error = (msg) => errors.push(String(msg));
    try {
      await runSite({
        command: "site",
        arguments: { action: "node:delete" },
        options: { quiet: true, i: true, y: true, itemId: "item-2" },
      });
    } finally {
      console.error = realError;
    }
    // runSite resets process.exitCode, so the refusal shows in the message
    assert.equal(errors.length, 1);
    assert.match(errors[0], /locked/i);
    assert.doesNotMatch(errors[0], /not found/i);
  },
);

test(
  "node:delete still says not found when the backend answers 404",
  opts,
  async () => {
    resetMocks();
    cliBridgeResponse = {
      res: {
        statusCode: 404,
        status: 404,
        data: { status: 404, data: { message: "Not found" } },
      },
    };
    const errors = [];
    const realError = console.error;
    console.error = (msg) => errors.push(String(msg));
    try {
      await runSite({
        command: "site",
        arguments: { action: "node:delete" },
        options: { quiet: true, i: true, y: true, itemId: "item-2" },
      });
    } finally {
      console.error = realError;
    }
    assert.equal(errors.length, 1);
    assert.match(errors[0], /node:delete failed "item-2" not found/);
  },
);

// --- revisions / export / files / search-replace (cliBridge based) ---

test("site:revisions lists revisions for an item", opts, async () => {
  resetMocks();
  await runSite({
    command: "site",
    arguments: { action: "site:revisions" },
    options: { quiet: true, i: true, itemId: "item-1" },
  });
  assert.equal(cliBridgeCalls[0].route, "v1/items/item-1/revisions");
  assert.equal(cliBridgeCalls[0].method, "get");
});

test("site:revisions restores a revision non-interactively", opts, async () => {
  resetMocks();
  await runSite({
    command: "site",
    arguments: { action: "site:revisions" },
    options: {
      quiet: true,
      i: true,
      y: true,
      itemId: "item-1",
      restore: true,
      revisionId: "abc123",
    },
  });
  assert.equal(
    cliBridgeCalls[0].route,
    "v1/items/item-1/revisions/abc123/restore",
  );
  assert.equal(cliBridgeCalls[0].method, "post");
});

test(
  "site:export html writes the downloaded document to --to-file",
  opts,
  async () => {
    resetMocks();
    cliBridgeResponse = {
      res: { statusCode: 200, status: 200, data: "<html>exported site</html>" },
    };
    const target = path.join(os.tmpdir(), "hax-site-export-test.html");
    await runSite({
      command: "site",
      arguments: { action: "site:export" },
      options: {
        quiet: false,
        i: true,
        y: true,
        exportFormat: "html",
        toFile: target,
      },
    });
    assert.equal(cliBridgeCalls[0].route, "v1/site/export/html");
    assert.equal(fs.readFileSync(target, "utf8"), "<html>exported site</html>");
    assert.ok(
      outros.some((m) => m.includes("Exported to")),
      "export outro recorded",
    );
    fs.rmSync(target, { force: true });
  },
);

test(
  "site:export markdown writes the JSON descriptor to --to-file",
  opts,
  async () => {
    resetMocks();
    cliBridgeResponse = {
      res: {
        statusCode: 200,
        status: 200,
        data: { export: { href: "/download/x.md" } },
      },
    };
    const target = path.join(os.tmpdir(), "hax-site-export-test.json");
    await runSite({
      command: "site",
      arguments: { action: "site:export" },
      options: {
        quiet: true,
        i: true,
        y: true,
        exportFormat: "markdown",
        toFile: target,
      },
    });
    assert.equal(cliBridgeCalls[0].route, "v1/site/export/markdown");
    const descriptor = JSON.parse(fs.readFileSync(target, "utf8"));
    assert.equal(descriptor.export.href, "/download/x.md");
    fs.rmSync(target, { force: true });
  },
);

test(
  "site:search-replace patches content with confirmed replacements",
  opts,
  async () => {
    resetMocks();
    await runSite({
      command: "site",
      arguments: { action: "site:search-replace" },
      options: {
        quiet: true,
        i: true,
        y: true,
        search: "old text",
        replace: "new text",
      },
    });
    const call = cliBridgeCalls[0];
    assert.equal(call.route, "v1/content");
    assert.equal(call.method, "patch");
    assert.equal(call.body.search, "old text");
    assert.equal(call.body.replace, "new text");
    assert.equal(call.body.replaceConfirm, true);
  },
);

test(
  "site:files-delete removes a file through the cliBridge",
  opts,
  async () => {
    resetMocks();
    await runSite({
      command: "site",
      arguments: { action: "site:files-delete" },
      options: { quiet: true, i: true, y: true, fileUuid: "uuid-1234" },
    });
    assert.equal(cliBridgeCalls[0].route, "v1/files/uuid-1234");
    assert.equal(cliBridgeCalls[0].method, "delete");
  },
);

test(
  "site:files-upload uploads a single file through the cliBridge",
  opts,
  async () => {
    resetMocks();
    const uploadDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "hax-files-upload-"),
    );
    const source = path.join(uploadDir, "diagram.png");
    fs.writeFileSync(source, "not-really-a-png");
    try {
      await runSite({
        command: "site",
        arguments: { action: "site:files-upload" },
        options: { quiet: true, i: true, source },
      });
      const call = cliBridgeCalls[0];
      assert.equal(call.route, "v1/files");
      assert.equal(call.method, "post");
      assert.equal(call.fileObj.originalname, "diagram.png");
      assert.equal(call.fileObj.size, fs.statSync(source).size);
    } finally {
      fs.rmSync(uploadDir, { recursive: true, force: true });
    }
  },
);

test(
  "site:files-upload hands a .h5p package to the cliBridge untouched",
  opts,
  async () => {
    resetMocks();
    const uploadDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "hax-files-upload-h5p-"),
    );
    const source = path.join(uploadDir, "quiz.h5p");
    // the CLI does not inspect the archive: the haxcms-nodejs v1/files route
    // owns the extension and content checks (see the .h5p allowlist there)
    fs.writeFileSync(source, "PK-not-really-a-zip");
    try {
      await runSite({
        command: "site",
        arguments: { action: "site:files-upload" },
        options: { quiet: true, i: true, source },
      });
      const call = cliBridgeCalls[0];
      assert.equal(call.route, "v1/files");
      assert.equal(call.method, "post");
      assert.equal(call.fileObj.originalname, "quiz.h5p");
      assert.equal(call.fileObj.size, fs.statSync(source).size);
    } finally {
      fs.rmSync(uploadDir, { recursive: true, force: true });
    }
  },
);

// --- node:stats md / export prompts / items-import / directory upload / rsync ---

test(
  "node:stats md converts the page through the html-to-md route",
  opts,
  async () => {
    resetMocks();
    const target = path.join(os.tmpdir(), "hax-node-stats-md-test.md");
    const exitCode = await runSite({
      command: "site",
      arguments: { action: "node:stats" },
      options: {
        quiet: true,
        i: true,
        itemId: "item-1",
        nodeOp: "md",
        toFile: target,
      },
    });
    assert.equal(exitCode, 0);
    const routeCall = calledRoute("html-to-md");
    assert.ok(routeCall, "html-to-md route invoked");
    assert.ok(routeCall.body.html.includes("hello world"));
    assert.equal(fs.readFileSync(target, "utf8"), "# markdown output");
    fs.rmSync(target, { force: true });
  },
);

test(
  "site:export prompts for the format and follows the descriptor branch",
  opts,
  async () => {
    resetMocks();
    const previousSelect = stub.select;
    let selectCalls = 0;
    stub.select = async () => {
      selectCalls += 1;
      return "markdown";
    };
    try {
      const exitCode = await runSite({
        command: "site",
        arguments: { action: "site:export" },
        options: { quiet: true, i: true },
      });
      assert.equal(exitCode, 0);
      assert.ok(selectCalls >= 1, "format prompt shown");
      assert.equal(cliBridgeCalls[0].route, "v1/site/export/markdown");
      assert.equal(cliBridgeCalls[0].method, "get");
    } finally {
      stub.select = previousSelect;
    }
  },
);

test(
  "site:export with --y but no format exits without calling the backend",
  opts,
  async () => {
    resetMocks();
    const exitCode = await runSite({
      command: "site",
      arguments: { action: "site:export" },
      options: { quiet: true, i: true, y: true },
    });
    assert.equal(exitCode, 0);
    assert.equal(cliBridgeCalls.length, 0);
  },
);

test(
  "site:items-import merges a local JSON export into the active site",
  opts,
  async () => {
    resetMocks();
    const importDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "hax-items-import-"),
    );
    const importFile = path.join(importDir, "items.json");
    fs.writeFileSync(
      importFile,
      JSON.stringify([
        {
          id: "new-1",
          title: "Imported One",
          slug: "imported-one",
          parent: null,
          indent: 0,
          order: 1,
          content: "<p>one</p>",
          metadata: {},
        },
        {
          id: "new-2",
          title: "Imported Two",
          slug: "imported-two",
          parent: "new-1",
          indent: 1,
          order: 2,
          content: "<p>two</p>",
          metadata: {},
        },
      ]),
    );
    try {
      const exitCode = await runSite({
        command: "site",
        arguments: { action: "site:items-import" },
        options: {
          quiet: true,
          i: true,
          itemsImport: importFile,
          parentId: "item-1",
        },
      });
      assert.equal(exitCode, 0);
      assert.equal(addPageCalls.length, 2);
      // top-level item is re-parented onto --parent-id
      assert.equal(addPageCalls[0].parent, "item-1");
      assert.equal(addPageCalls[0].title, "Imported One");
      assert.equal(addPageCalls[0].content, "<p>one</p>");
      // the child is re-parented through the itemIdMap to the new id
      assert.equal(addPageCalls[1].parent, "imported-1");
      assert.equal(addPageCalls[1].title, "Imported Two");
    } finally {
      fs.rmSync(importDir, { recursive: true, force: true });
    }
  },
);

// Security (safe-local-paths)
test(
  "site:items-import reads a page file only from inside the folder of its site.json, links included",
  opts,
  async () => {
    resetMocks();
    const root = fs.mkdtempSync(
      path.join(os.tmpdir(), "hax-items-import-links-"),
    );
    const site = path.join(root, "site");
    fs.mkdirSync(path.join(site, "pages"), { recursive: true });
    fs.writeFileSync(path.join(root, "private.txt"), "not part of the site");
    fs.writeFileSync(path.join(site, "pages", "own.html"), "<p>own page</p>");
    fs.symlinkSync(
      path.join(root, "private.txt"),
      path.join(site, "pages", "link-out.html"),
    );
    fs.symlinkSync(
      path.join(site, "pages", "own.html"),
      path.join(site, "pages", "link-in.html"),
    );
    fs.writeFileSync(
      path.join(site, "site.json"),
      JSON.stringify({
        items: ["own", "link-out", "link-in", "missing"].map((id, order) => ({
          id,
          title: id,
          slug: id,
          order,
          parent: null,
          location: "pages/" + id + ".html",
        })),
      }),
    );
    try {
      await runSite({
        command: "site",
        arguments: { action: "site:items-import" },
        options: {
          quiet: true,
          y: true,
          i: true,
          itemsImport: path.join(site, "site.json"),
        },
      });
      const content = Object.fromEntries(
        addPageCalls.map((call) => [call.title, String(call.content || "")]),
      );
      assert.match(content.own, /own page/);
      assert.match(content["link-in"], /own page/);
      assert.doesNotMatch(content["link-out"], /not part of the site/);
      assert.equal(content.missing.includes("own page"), false);
      assert.equal(addPageCalls.length, 4);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  },
);

test(
  "site:items-import numbers siblings 0..n-1 and --keep-ids keeps free ids",
  opts,
  async () => {
    resetMocks();
    const importDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "hax-items-import-"),
    );
    const importFile = path.join(importDir, "items.json");
    fs.writeFileSync(
      importFile,
      JSON.stringify([
        { id: "about", title: "About", parent: null, order: 7, content: "" },
        // item-1 is already in the site, so it gets a new id
        { id: "item-1", title: "Again", parent: null, order: 8, content: "" },
      ]),
    );
    // an earlier test swaps save out, so set the one this test reads
    fakeHaxsite.manifest.save = () => {
      manifestSaves.push(fakeItems.map((item) => [item.id, item.order]));
    };
    try {
      const exitCode = await runSite({
        command: "site",
        arguments: { action: "site:items-import" },
        options: {
          quiet: true,
          i: true,
          itemsImport: importFile,
          keepIds: true,
        },
      });
      assert.equal(exitCode, 0);
      assert.equal(addPageCalls[0].id, "about");
      assert.equal(addPageCalls[1].id, null);
      // the site's own 1-based orders are renumbered and saved once
      assert.deepEqual(manifestSaves, [
        [
          ["item-1", 0],
          ["item-2", 0],
        ],
      ]);
    } finally {
      fs.rmSync(importDir, { recursive: true, force: true });
    }
  },
);

// Security (kept-import-ids): the backend stores an id lower-cased with only
// [a-z0-9_-], so these would all be written to a page that is already there
test(
  "site:items-import --keep-ids gives a new id when the stored form is taken",
  opts,
  async () => {
    resetMocks();
    const importDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "hax-items-import-"),
    );
    const importFile = path.join(importDir, "items.json");
    fs.writeFileSync(
      importFile,
      JSON.stringify([
        // the site's item-1, spelled two other ways
        { id: "ITEM-1", title: "Upper", parent: null, content: "" },
        { id: "item.1", title: "Dotted", parent: null, content: "" },
        // free, and kept in its stored form
        { id: "About Us", title: "About", parent: null, content: "" },
        // the same page as the one just kept
        { id: "about-us", title: "About again", parent: null, content: "" },
      ]),
    );
    try {
      const exitCode = await runSite({
        command: "site",
        arguments: { action: "site:items-import" },
        options: {
          quiet: true,
          i: true,
          itemsImport: importFile,
          keepIds: true,
        },
      });
      assert.equal(exitCode, 0);
      assert.deepEqual(
        addPageCalls.map((call) => call.id),
        [null, null, "about-us", null],
      );
    } finally {
      fs.rmSync(importDir, { recursive: true, force: true });
    }
  },
);

test(
  "site:items-import keeps each item's description as plain text",
  opts,
  async () => {
    resetMocks();
    const importDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "hax-items-import-"),
    );
    const importFile = path.join(importDir, "items.json");
    fs.writeFileSync(
      importFile,
      JSON.stringify([
        {
          id: "about",
          title: "About",
          parent: null,
          order: 2,
          description: "What <b>this</b> site is.",
        },
      ]),
    );
    // this test's addPage puts the page in the outline, as the real one does
    const realAddPage = fakeHaxsite.addPage;
    fakeHaxsite.addPage = async (parent, title) => {
      fakeItems.push({ id: "imported-desc", title, parent, order: 2 });
      return { id: "imported-desc" };
    };
    fakeHaxsite.manifest.save = () => {
      manifestSaves.push(fakeItems.map((item) => [item.id, item.order]));
    };
    try {
      await runSite({
        command: "site",
        arguments: { action: "site:items-import" },
        options: { quiet: true, i: true, itemsImport: importFile },
      });
      const added = fakeItems.find((item) => item.id === "imported-desc");
      assert.equal(added.description, "What this site is.");
      assert.equal(manifestSaves.length, 1);
    } finally {
      fakeHaxsite.addPage = realAddPage;
      const index = fakeItems.findIndex((item) => item.id === "imported-desc");
      if (index !== -1) {
        fakeItems.splice(index, 1);
      }
      fs.rmSync(importDir, { recursive: true, force: true });
    }
  },
);

test("parentsFirst puts each parent before its children", () => {
  const { parentsFirst } = siteModule;
  const order = (items) => parentsFirst(items).map((item) => item.id);
  assert.deepEqual(
    order([
      { id: "c", parent: "b" },
      { id: "a", parent: null },
      { id: "b", parent: "a" },
      { id: "x", parent: "elsewhere" },
    ]),
    ["a", "b", "x", "c"],
  );
  // a loop can't be ordered; those items keep their place at the end
  assert.deepEqual(
    order([
      { id: "p", parent: "q" },
      { id: "q", parent: "p" },
      { id: "r", parent: null },
    ]),
    ["r", "p", "q"],
  );
});

test(
  "site:items-import without --keep-ids gives every item a new id",
  opts,
  async () => {
    resetMocks();
    const importDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "hax-items-import-"),
    );
    const importFile = path.join(importDir, "items.json");
    fs.writeFileSync(
      importFile,
      JSON.stringify([{ id: "about", title: "About", parent: null }]),
    );
    try {
      await runSite({
        command: "site",
        arguments: { action: "site:items-import" },
        options: { quiet: true, i: true, itemsImport: importFile },
      });
      assert.equal(addPageCalls[0].id, null);
    } finally {
      fs.rmSync(importDir, { recursive: true, force: true });
    }
  },
);

test(
  "site:files-upload uploads every file in a directory source",
  opts,
  async () => {
    resetMocks();
    const uploadDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "hax-files-updir-"),
    );
    fs.writeFileSync(path.join(uploadDir, "one.png"), "one");
    fs.writeFileSync(path.join(uploadDir, "two.jpg"), "two");
    fs.mkdirSync(path.join(uploadDir, "nested"));
    fs.writeFileSync(path.join(uploadDir, "nested", "skip.txt"), "nested");
    try {
      const exitCode = await runSite({
        command: "site",
        arguments: { action: "site:files-upload" },
        options: { quiet: false, i: true, source: uploadDir },
      });
      assert.equal(exitCode, 0);
      assert.equal(cliBridgeCalls.length, 2);
      assert.ok(
        cliBridgeCalls.every(
          (call) => call.route === "v1/files" && call.method === "post",
        ),
      );
      assert.deepEqual(
        cliBridgeCalls.map((call) => call.fileObj.originalname).sort(),
        ["one.png", "two.jpg"],
      );
      // subdirectories are skipped and temp copies are cleaned up
      assert.ok(
        cliBridgeCalls.every((call) => !fs.existsSync(call.fileObj.path)),
      );
      assert.ok(outros.length >= 1, "upload count outro recorded");
    } finally {
      fs.rmSync(uploadDir, { recursive: true, force: true });
    }
  },
);

test(
  "site:rsync prompts for destination and runs with the recorded arguments",
  opts,
  async () => {
    resetMocks();
    const exitCode = await runSite({
      command: "site",
      arguments: { action: "site:rsync" },
      options: { quiet: true, i: true },
    });
    assert.equal(exitCode, 0);
    // stub.text answers the destination and exclude prompts with "placeholder"
    const rsyncCall = execCalls.find((call) => call.cmd.startsWith("rsync "));
    assert.ok(rsyncCall, "rsync executed");
    assert.ok(rsyncCall.cmd.includes("--dry-run"));
    assert.ok(rsyncCall.cmd.includes("--exclude=placeholder"));
    assert.ok(rsyncCall.cmd.endsWith(" placeholder"));
  },
);

// --- site:login-link ---

test(
  "site:login-link without a terminal prints the link to stdout and never logs it",
  opts,
  async () => {
    resetMocks();
    // the paired haxcms-nodejs may not ship magicLinks yet; stand in for it
    const loginLink = require("../../src/lib/login-link.js");
    const originalLoad = loginLink.loadMagicLinkStore;
    loginLink.loadMagicLinkStore = async () => ({
      issueMagicLink: () => ({
        token: "SECRET-TOKEN-VALUE",
        user: "admin",
        expiresAt: 1900000000,
        ttlSeconds: 600,
      }),
    });
    // log() is what appends to ~/.haxtheweb/create.log
    const logged = [];
    const originalLog = logging.log;
    logging.log = (msg) => {
      logged.push(String(msg));
    };
    const written = [];
    const originalWrite = process.stdout.write;
    process.stdout.write = (chunk) => {
      written.push(String(chunk));
      return true;
    };
    let exitCode;
    try {
      exitCode = await runSite({
        command: "site",
        arguments: { action: "site:login-link" },
        options: { quiet: true, i: false, y: true, domain: "example.com" },
      });
    } finally {
      process.stdout.write = originalWrite;
      logging.log = originalLog;
      loginLink.loadMagicLinkStore = originalLoad;
    }
    assert.equal(exitCode, 0);
    assert.match(
      written.join(""),
      /https:\/\/example\.com\/system\/api\/v1\/session\/magic-link\?token=SECRET-TOKEN-VALUE/,
    );
    assert.ok(
      !logged.join("\n").includes("SECRET-TOKEN-VALUE"),
      "the sign-in token must not go through log()",
    );
  },
);
