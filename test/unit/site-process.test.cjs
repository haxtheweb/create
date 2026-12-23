"use strict";

// Covers siteProcess() in src/lib/programs/site.js (the exported site-creation
// orchestration) including the private customSiteTheme() flow it triggers:
// plain creation, launch extra, git init extra, custom theme creation, the
// skeleton machine-name/file request building, the conflicting-sources
// errors, and the --import-site platform/docx import flows.
//
// Mocking: the system `sites` and import route handlers are replaced on the
// raw haxcms-nodejs allRoutes module BEFORE site.js is required (site.js binds
// via babel namespace snapshots at load); systemStructureContext is patched
// to a fake activeHaxsite (customSiteTheme re-reads it at its end);
// utils.exec/utils.spawn are monkey-patched so nothing shells out;
// @clack/prompts is patched via the shared clack stub; log() is silenced.
// siteProcess never calls process.exit, so no exit sentinel is needed.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const ISOLATED_HOME = fs.mkdtempSync(
  path.join(os.tmpdir(), "hax-site-process-"),
);
process.env.HOME = ISOLATED_HOME;
process.env.USERPROFILE = ISOLATED_HOME;
fs.mkdirSync(path.join(ISOLATED_HOME, ".haxtheweb"), { recursive: true });

const { installClackStub } = require("../_helpers/clack-stub.cjs");
const stub = installClackStub();

require("@babel/register");

const test = require("node:test");
const assert = require("node:assert/strict");

stub.intro = () => {
  /* quiet */
};
const notes = [];
stub.note = (msg) => {
  notes.push(String(msg));
};
const outros = [];
stub.outro = (msg) => {
  outros.push(String(msg));
};
stub.spinner = () => ({ start() {}, stop() {} });

// silence structured logging output
const logging = require("../../src/lib/logging.js");
logging.log = () => {};

// patch route handlers BEFORE the canary requires site.js
const allRoutesModule = require("@haxtheweb/haxcms-nodejs/dist/lib/allRoutes.js");
const allRoutes = allRoutesModule.allRoutes;
const sitesHandlerCalls = [];
let sitesHandlerResponse = { status: 200, data: { name: "created" } };
let sitesHandlerStatus = 200;
allRoutes.system.map.post["sites"] = (req, res) => {
  sitesHandlerCalls.push(JSON.parse(JSON.stringify(req.body)));
  res.status(sitesHandlerStatus);
  res.json(sitesHandlerResponse);
};
// an installed Kit with questions (haxtheweb/issues#3434)
let installedSkeleton = null;
allRoutes.system.map.get["skeletons/:skeletonName"] = (req, res) => {
  if (!installedSkeleton) {
    res.status(404);
    res.json({ status: 404, data: { message: "skeleton not found" } });
    return;
  }
  res.status(200);
  res.json({ status: 200, data: installedSkeleton });
};
const importHandlerCalls = [];
allRoutes.system.map.post["site/import/:platform"] = (req, res) => {
  importHandlerCalls.push({ body: req.body, params: req.params });
  res.status(200);
  res.json({
    status: 200,
    data: {
      items: [
        {
          id: "imp-1",
          title: "Imported Page",
          order: 1,
          indent: 0,
          parent: null,
        },
      ],
      files: ["files/imported.png"],
      site: { license: "CC-BY-4.0" },
    },
  });
};
allRoutes.system.map.post["actions/import-docx"] = (req, res) => {
  importHandlerCalls.push({
    body: req.body,
    params: req.params,
    files: req.files,
  });
  res.status(200);
  res.json({
    status: 200,
    data: {
      items: [
        { id: "docx-1", title: "Docx Page", order: 1, indent: 0, parent: null },
      ],
    },
  });
};

// fake activeHaxsite for customSiteTheme's systemStructureContext() call
const manifestSaves = [];
const fakeHaxsite = {
  name: "fakesite",
  directory: "/tmp/fakesite",
  manifest: {
    metadata: { site: {}, theme: {} },
    save() {
      manifestSaves.push(true);
    },
  },
};
const haxcmsLib = require("@haxtheweb/haxcms-nodejs/dist/lib/HAXCMS.js");
haxcmsLib.systemStructureContext = async () => fakeHaxsite;

// no real subprocesses
const utils = require("../../src/lib/utils.js");
const execCalls = [];
utils.exec = async (cmd, cmdOpts) => {
  execCalls.push({ cmd, opts: cmdOpts });
  return { stdout: "git-user", stderr: "" };
};
// Security (R2-L-1): argument-array commands + git init helper
utils.runCommand = async (cmd, args = [], cmdOpts = {}) => {
  execCalls.push({ cmd: `${cmd} ${args.join(" ")}`, args, opts: cmdOpts });
  return { stdout: "", stderr: "" };
};
const gitInitCalls = [];
utils.initGitRepo = async (dir, gitRepo) => {
  gitInitCalls.push({ dir, gitRepo });
};
const spawnCalls = [];
utils.spawn = (cmd, args, spawnOpts) => {
  const record = { cmd, args, opts: spawnOpts, handlers: {} };
  spawnCalls.push(record);
  return {
    on(event, cb) {
      record.handlers[event] = cb;
      if (event === "exit") {
        setTimeout(() => cb(0, null), 0);
      }
      return this;
    },
  };
};

const {
  available,
  skipReason,
  module: siteModule,
} = require("../_helpers/site-canary.cjs");
const { siteProcess, newSiteRequest, collectChoice, coerceChoiceAnswers } =
  available ? siteModule : {};

execCalls.length = 0;

const opts = { skip: skipReason, timeout: 30000 };

// creates the site directory skeleton so the dotfile/theme copies succeed
function makeSiteDir(root, name) {
  const siteDir = path.join(root, name);
  fs.mkdirSync(path.join(siteDir, "custom", "src"), { recursive: true });
  return siteDir;
}

function resetMocks() {
  sitesHandlerCalls.length = 0;
  importHandlerCalls.length = 0;
  execCalls.length = 0;
  gitInitCalls.length = 0;
  spawnCalls.length = 0;
  manifestSaves.length = 0;
  notes.length = 0;
  outros.length = 0;
  sitesHandlerResponse = { status: 200, data: { name: "created" } };
  sitesHandlerStatus = 200;
  installedSkeleton = null;
}

test(
  "plain site creation posts the site request and writes the dotfiles",
  opts,
  async () => {
    resetMocks();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "hax-site-proc-plain-"));
    try {
      const siteDir = makeSiteDir(root, "plain-site");
      await siteProcess(
        {
          command: "site",
          arguments: {},
          options: { quiet: true, npmClient: "npm", i: false },
        },
        {
          name: "plain-site",
          type: "site",
          path: root,
          theme: "clean-one",
          extras: [],
        },
      );
      assert.equal(sitesHandlerCalls.length, 1);
      const siteRequest = sitesHandlerCalls[0];
      assert.equal(siteRequest.site.name, "plain-site");
      assert.equal(siteRequest.site.theme, "clean-one", "chosen theme wins");
      // haxtheweb/issues#3292: the createSite request the dashboard sends,
      // so the API's own defaults apply (no "own course", no build block)
      assert.equal(siteRequest.site.description, undefined);
      assert.equal(siteRequest.build, undefined);
      assert.equal(siteRequest.theme, undefined);
      // dotfiles are ensured for the new site
      for (const dotfile of [
        ".gitignore",
        ".npmignore",
        ".surgeignore",
        ".netlifyignore",
        ".vercelignore",
      ]) {
        assert.ok(
          fs.existsSync(path.join(siteDir, dotfile)),
          `${dotfile} copied`,
        );
      }
      // no extras and quiet: no launch, no git, no next-steps outro
      assert.equal(spawnCalls.length, 0);
      assert.equal(execCalls.length, 0);
      assert.equal(outros.length, 0);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  },
);

// haxtheweb/issues#3292: a CLI site is created with the API's createSite
// defaults; only flags the user gave are sent
test("newSiteRequest sends only what the user chose", opts, () => {
  assert.deepEqual(newSiteRequest({}, { name: "plain" }), {
    site: { name: "plain" },
  });
  assert.deepEqual(
    newSiteRequest(
      { theme: "polaris-flex-theme", description: "My course" },
      { name: "flagged", theme: "clean-one" },
    ),
    {
      site: {
        name: "flagged",
        theme: "polaris-flex-theme",
        description: "My course",
      },
    },
    "--theme wins over the prompt's theme",
  );
  assert.equal(
    newSiteRequest({}, { name: "p", theme: "clean-one" }).site.theme,
    "clean-one",
  );
  // --title names the site; blank is left to createSite (machine name)
  assert.equal(
    newSiteRequest({ title: "Night Draft" }, { name: "night-draft" }).site
      .title,
    "Night Draft",
  );
  assert.equal(
    Object.prototype.hasOwnProperty.call(
      newSiteRequest({ title: "  " }, { name: "n" }).site,
      "title",
    ),
    false,
  );
});

test("launch extra summons the local haxcms-nodejs server", opts, async () => {
  resetMocks();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hax-site-proc-launch-"));
  try {
    makeSiteDir(root, "launch-site");
    await siteProcess(
      {
        command: "site",
        arguments: {},
        options: { quiet: true, npmClient: "npm", i: false },
      },
      {
        name: "launch-site",
        type: "site",
        path: root,
        theme: "clean-one",
        extras: ["launch"],
      },
    );
    assert.equal(spawnCalls.length, 1);
    assert.equal(spawnCalls[0].opts.cwd, path.join(root, "launch-site"));
    // R2-H-1: no-login mode is always pinned to loopback by the CLI
    assert.equal(spawnCalls[0].opts.env.HAXCMS_DISABLE_JWT_CHECKS, "true");
    assert.equal(spawnCalls[0].opts.env.HAXCMS_HOST, "127.0.0.1");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("gitRepo extra initializes the repo with a remote", opts, async () => {
  resetMocks();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hax-site-proc-git-"));
  try {
    makeSiteDir(root, "git-site");
    await siteProcess(
      {
        command: "site",
        arguments: {},
        options: { quiet: true, npmClient: "npm", i: false },
      },
      {
        name: "git-site",
        type: "site",
        path: root,
        theme: "clean-one",
        extras: [],
        gitRepo: "https://github.com/tester/git-site.git",
      },
    );
    // Security (R2-H-2): git runs via initGitRepo (no shell string)
    assert.equal(gitInitCalls.length, 1, "git init executed");
    assert.equal(gitInitCalls[0].dir, path.join(root, "git-site"));
    assert.equal(
      gitInitCalls[0].gitRepo,
      "https://github.com/tester/git-site.git",
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test(
  "custom theme request renders the theme template and updates the manifest",
  opts,
  async () => {
    resetMocks();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "hax-site-proc-theme-"));
    try {
      makeSiteDir(root, "themed-site");
      await siteProcess(
        {
          command: "site",
          arguments: {},
          options: { quiet: true, npmClient: "npm", i: false },
        },
        {
          name: "themed-site",
          type: "site",
          path: root,
          theme: "custom-theme",
          customThemeName: "custom-cool-theme",
          customThemeTemplate: "base",
          extras: [],
        },
      );
      const siteDir = path.join(root, "themed-site");
      const themeFile = path.join(
        siteDir,
        "custom",
        "src",
        "custom-cool-theme.js",
      );
      assert.ok(fs.existsSync(themeFile), "theme file written");
      // custom.js gains the import of the new theme
      assert.ok(
        fs
          .readFileSync(
            path.join(siteDir, "custom", "src", "custom.js"),
            "utf8",
          )
          .includes('import "./custom-cool-theme.js";'),
        "custom.js import appended",
      );
      // manifest theme swapped to the custom theme and saved
      assert.equal(
        fakeHaxsite.manifest.metadata.theme.element,
        "custom-cool-theme",
      );
      assert.ok(manifestSaves.length >= 1, "manifest saved");
      // install/build command issued for the theme
      // Security (R2-L-1): each step runs with custom/ as cwd
      const customDir = path.join(siteDir, "custom");
      for (const step of ["npm install", "npm run build", "npm run analyze"]) {
        assert.ok(
          execCalls.some((c) => c.cmd === step && c.opts.cwd === customDir),
          `theme step executed: ${step}`,
        );
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  },
);

// Security (R2-M-2): a theme name with traversal / quotes never reaches the fs
test(
  "custom theme names with path or quote characters are rejected",
  opts,
  async () => {
    resetMocks();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "hax-site-proc-bad-"));
    try {
      makeSiteDir(root, "bad-theme-site");
      for (const badName of ["../../escape", 'x";alert(1)//']) {
        await assert.rejects(() =>
          siteProcess(
            {
              command: "site",
              arguments: {},
              options: { quiet: true, npmClient: "npm", i: false },
            },
            {
              name: "bad-theme-site",
              type: "site",
              path: root,
              theme: "custom-theme",
              customThemeName: badName,
              customThemeTemplate: "base",
              extras: [],
            },
          ),
        );
      }
      assert.ok(!fs.existsSync(path.join(root, "escape-theme.js")));
      assert.equal(execCalls.length, 0, "no install ran for a rejected name");
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  },
);

test(
  "skeleton machine name builds a from-skeleton site request",
  opts,
  async () => {
    resetMocks();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "hax-site-proc-skel-"));
    try {
      makeSiteDir(root, "skeleton-site");
      await siteProcess(
        {
          command: "site",
          arguments: {},
          options: {
            quiet: true,
            npmClient: "npm",
            i: false,
            skeletonMachineName: "My Course Template",
          },
        },
        {
          name: "skeleton-site",
          type: "site",
          path: root,
          theme: "clean-one",
          extras: [],
        },
      );
      const siteRequest = sitesHandlerCalls[0];
      assert.equal(siteRequest.build.structure, "from-skeleton");
      assert.equal(siteRequest.build.type, "skeleton");
      assert.deepEqual(siteRequest.build.items, []);
      assert.deepEqual(siteRequest.build.files, []);
      assert.ok(
        siteRequest.build.skeletonMachineName.length > 0,
        "machine name normalized",
      );
      assert.ok(/^[a-z0-9-]+$/.test(siteRequest.build.skeletonMachineName));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  },
);

test("skeleton file data is applied to the site request", opts, async () => {
  resetMocks();
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "hax-site-proc-skelfile-"),
  );
  const skeletonPath = path.join(root, "template.json");
  fs.writeFileSync(
    skeletonPath,
    JSON.stringify({
      meta: { name: "Test Skeleton", machineName: "test-skeleton" },
      site: {
        theme: "clean-two",
        description: "A skeleton based site",
        license: "MIT",
      },
      build: {
        structure: "from-skeleton",
        type: "skeleton",
        items: [
          {
            id: "sk-1",
            title: "Skeleton Page",
            order: 1,
            indent: 0,
            parent: null,
            slug: "skeleton-page",
            location: "pages/sk-1/index.html",
          },
        ],
        files: ["files/img.png"],
      },
    }),
  );
  try {
    makeSiteDir(root, "skelfile-site");
    await siteProcess(
      {
        command: "site",
        arguments: {},
        options: {
          quiet: true,
          npmClient: "npm",
          i: false,
          skeletonFile: skeletonPath,
        },
      },
      {
        name: "skelfile-site",
        type: "site",
        path: root,
        theme: "clean-one",
        extras: [],
      },
    );
    const siteRequest = sitesHandlerCalls[0];
    assert.equal(siteRequest.build.structure, "from-skeleton");
    assert.equal(siteRequest.site.theme, "clean-two", "skeleton theme applied");
    assert.equal(
      siteRequest.site.description,
      "A skeleton based site",
      "skeleton description applied",
    );
    assert.equal(
      siteRequest.site.license,
      "MIT",
      "skeleton license applied via applyImportedSiteMetadata",
    );
    assert.equal(siteRequest.build.items[0].title, "Skeleton Page");
    assert.deepEqual(siteRequest.build.files, ["files/img.png"]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test(
  "conflicting skeleton sources and skeleton+import both reject",
  opts,
  async () => {
    resetMocks();
    const root = fs.mkdtempSync(
      path.join(os.tmpdir(), "hax-site-proc-conflict-"),
    );
    try {
      makeSiteDir(root, "conflict-site");
      await assert.rejects(
        () =>
          siteProcess(
            {
              command: "site",
              arguments: {},
              options: {
                quiet: true,
                npmClient: "npm",
                skeletonFile: "template.json",
                skeletonMachineName: "template",
              },
            },
            { name: "conflict-site", type: "site", path: root, extras: [] },
          ),
        /only pass one Kit source/,
      );
      await assert.rejects(
        () =>
          siteProcess(
            {
              command: "site",
              arguments: {},
              options: {
                quiet: true,
                npmClient: "npm",
                skeletonFile: "template.json",
                importSite: "https://x.example",
              },
            },
            { name: "conflict-site", type: "site", path: root, extras: [] },
          ),
        /cannot be combined with --import-site/,
      );
      assert.equal(sitesHandlerCalls.length, 0);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  },
);

test(
  "--import-site with a platform structure imports items, files and site metadata",
  opts,
  async () => {
    resetMocks();
    const root = fs.mkdtempSync(
      path.join(os.tmpdir(), "hax-site-proc-import-"),
    );
    try {
      makeSiteDir(root, "import-site");
      await siteProcess(
        {
          command: "site",
          arguments: {},
          options: {
            quiet: true,
            npmClient: "npm",
            importSite: "https://source.example/course",
            importStructure: "htmlToSite",
          },
        },
        {
          name: "import-site",
          type: "site",
          path: root,
          theme: "clean-one",
          extras: [],
        },
      );
      // platform converter route received the repo url + platform param
      assert.equal(importHandlerCalls.length, 1);
      assert.equal(
        importHandlerCalls[0].body.repoUrl,
        "https://source.example/course",
      );
      assert.equal(importHandlerCalls[0].params.platform, "html");
      // the sites request got the imported items/files and license metadata
      const siteRequest = sitesHandlerCalls[0];
      assert.equal(siteRequest.build.structure, "import");
      assert.equal(siteRequest.build.items[0].title, "Imported Page");
      assert.deepEqual(siteRequest.build.files, ["files/imported.png"]);
      assert.equal(siteRequest.site.license, "CC-BY-4.0");
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  },
);

test(
  "--import-site with docxToSite routes through the actions import route",
  opts,
  async () => {
    resetMocks();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "hax-site-proc-docx-"));
    try {
      makeSiteDir(root, "docx-site");
      // file importers take a local file and hand it to the route as its
      // upload (req.files), as the backends' upload routes expect
      const docPath = path.join(root, "Course doc.docx");
      fs.writeFileSync(docPath, "x");
      await siteProcess(
        {
          command: "site",
          arguments: {},
          options: {
            quiet: true,
            npmClient: "npm",
            importSite: docPath,
            importStructure: "docxToSite",
          },
        },
        {
          name: "docx-site",
          type: "site",
          path: root,
          theme: "clean-one",
          extras: [],
        },
      );
      assert.equal(importHandlerCalls.length, 1);
      assert.deepEqual(importHandlerCalls[0].files, [
        { originalname: "Course doc.docx", path: docPath },
      ]);
      assert.equal(importHandlerCalls[0].body.method, "site");
      assert.equal(sitesHandlerCalls[0].build.items[0].title, "Docx Page");
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  },
);

test(
  "a file importer refuses a URL without calling its route",
  opts,
  async () => {
    resetMocks();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "hax-site-proc-url-"));
    try {
      makeSiteDir(root, "url-site");
      await siteProcess(
        {
          command: "site",
          arguments: {},
          options: {
            quiet: true,
            npmClient: "npm",
            importSite: "https://source.example/doc.docx",
            importStructure: "docxToSite",
          },
        },
        {
          name: "url-site",
          type: "site",
          path: root,
          theme: "clean-one",
          extras: [],
        },
      );
      assert.equal(importHandlerCalls.length, 0);
      // nothing imported: the site is made without import items
      assert.ok(
        !sitesHandlerCalls[0].build ||
          sitesHandlerCalls[0].build.structure !== "import",
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  },
);

test(
  "an unknown import structure falls through to plain creation",
  opts,
  async () => {
    resetMocks();
    const root = fs.mkdtempSync(
      path.join(os.tmpdir(), "hax-site-proc-unknown-"),
    );
    try {
      makeSiteDir(root, "unknown-site");
      await siteProcess(
        {
          command: "site",
          arguments: {},
          options: {
            quiet: true,
            npmClient: "npm",
            importSite: "https://source.example/whatever",
            importStructure: "evolutionToSite",
          },
        },
        {
          name: "unknown-site",
          type: "site",
          path: root,
          theme: "clean-one",
          extras: [],
        },
      );
      assert.equal(importHandlerCalls.length, 0, "no converter invoked");
      assert.equal(
        sitesHandlerCalls.length,
        1,
        "plain sites request still issued",
      );
      assert.equal(sitesHandlerCalls[0].build, undefined);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  },
);

// Kit answers (haxtheweb/issues#3434)
const KIT = {
  meta: { name: "kit", machineName: "kit" },
  site: { theme: "clean-one", description: "For {{choices.team}}" },
  build: {
    structure: "from-skeleton",
    type: "skeleton",
    items: [
      {
        id: "home",
        title: "{{choices.team}} home",
        order: 0,
        indent: 0,
        parent: null,
        slug: "home",
        content: "<p>{{choices.team}}</p>",
      },
      {
        id: "news",
        title: "News",
        order: 1,
        indent: 0,
        parent: null,
        slug: "news",
        content: "<p>News</p>",
      },
    ],
    files: [],
  },
  choices: [
    { id: "team", label: "Team", type: "text", required: true },
    { id: "labs", label: "Labs", type: "boolean", default: false },
    {
      id: "pages",
      label: "Pages",
      type: "pages",
      options: [{ value: "news", label: "News" }],
      default: ["news"],
    },
  ],
};

function siteCommand(options) {
  return {
    command: "site",
    arguments: {},
    options: { quiet: true, npmClient: "npm", i: false, ...options },
  };
}

test("--choice collects id=value pairs and refuses anything else", opts, () => {
  let answers = collectChoice("team=R&D = Lab", {});
  answers = collectChoice("labs=yes", answers);
  assert.deepEqual(answers, { team: "R&D = Lab", labs: "yes" });
  assert.throws(() => collectChoice("team", {}), /--choice takes id=value/);
  assert.throws(() => collectChoice("=x", {}), /--choice takes id=value/);
});

test("answers are read by each question's type", opts, () => {
  assert.deepEqual(
    coerceChoiceAnswers(KIT.choices, {
      team: "Bio",
      labs: "No",
      pages: " news, ",
      other: "kept",
    }),
    { team: "Bio", labs: false, pages: ["news"], other: "kept" },
  );
});

test(
  "a Kit by machine name sends its answers with the build",
  opts,
  async () => {
    resetMocks();
    installedSkeleton = KIT;
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "hax-site-proc-kit-"));
    try {
      makeSiteDir(root, "kit-site");
      await siteProcess(
        siteCommand({
          skeletonMachineName: "kit",
          choice: { team: "Bio", labs: "yes", pages: "" },
        }),
        { name: "kit-site", type: "site", path: root, extras: [] },
      );
      assert.deepEqual(sitesHandlerCalls[0].build.choices, {
        team: "Bio",
        labs: true,
        pages: [],
      });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  },
);

test(
  "a Kit with questions sends choices even with no --choice",
  opts,
  async () => {
    resetMocks();
    installedSkeleton = KIT;
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "hax-site-proc-kit-"));
    try {
      makeSiteDir(root, "kit-none");
      sitesHandlerStatus = 400;
      sitesHandlerResponse = {
        status: 400,
        data: { message: 'Choice "team" is required', choice: "team" },
      };
      await assert.rejects(
        siteProcess(siteCommand({ skeletonMachineName: "kit" }), {
          name: "kit-none",
          type: "site",
          path: root,
          extras: [],
        }),
        /team/,
      );
      assert.deepEqual(sitesHandlerCalls[0].build.choices, {});
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  },
);

test("--choice without a Kit is refused", opts, async () => {
  resetMocks();
  await assert.rejects(
    siteProcess(siteCommand({ choice: { team: "Bio" } }), {
      name: "no-kit",
      type: "site",
      path: os.tmpdir(),
      extras: [],
    }),
    /--skeleton-machine-name/,
  );
  assert.equal(sitesHandlerCalls.length, 0);
});

test(
  "a Kit file is answered locally before the build is sent",
  opts,
  async () => {
    resetMocks();
    const root = fs.mkdtempSync(
      path.join(os.tmpdir(), "hax-site-proc-kitfile-"),
    );
    const kitPath = path.join(root, "kit.json");
    fs.writeFileSync(kitPath, JSON.stringify(KIT));
    let hasResolver = true;
    try {
      require.resolve("@haxtheweb/haxcms-nodejs/dist/lib/skeletonChoices.js");
    } catch (e) {
      hasResolver = false;
    }
    try {
      makeSiteDir(root, "kitfile-site");
      const run = siteProcess(
        siteCommand({
          skeletonFile: kitPath,
          choice: { team: "R&D", pages: "" },
        }),
        { name: "kitfile-site", type: "site", path: root, extras: [] },
      );
      if (!hasResolver) {
        // a haxcms-nodejs from before Kits cannot answer them
        await assert.rejects(run, /too old to answer them/);
        assert.equal(sitesHandlerCalls.length, 0);
        return;
      }
      await run;
      const siteRequest = sitesHandlerCalls[0];
      assert.equal(siteRequest.build.choices, undefined);
      assert.deepEqual(
        siteRequest.build.items.map((i) => i.title),
        ["R&D home"],
      );
      assert.equal(siteRequest.build.items[0].content, "<p>R&amp;D</p>");
      assert.equal(siteRequest.site.description, "For R&D");
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  },
);

// A Kit's plugins (haxtheweb/issues#3521)
const PLUGIN_KIT = {
  meta: { name: "plugin-kit", machineName: "plugin-kit" },
  site: { theme: "clean-one", plugins: ["feeds", "glossary"] },
  build: {
    structure: "from-skeleton",
    type: "skeleton",
    items: [KIT.build.items[1]],
    files: [],
  },
};

async function runKit(name, options, kit = PLUGIN_KIT) {
  resetMocks();
  installedSkeleton = kit;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hax-site-proc-plug-"));
  try {
    makeSiteDir(root, name);
    if (options.skeletonFile) {
      options.skeletonFile = path.join(root, "kit.json");
      fs.writeFileSync(options.skeletonFile, JSON.stringify(kit));
    }
    await siteProcess(siteCommand(options), {
      name,
      type: "site",
      path: root,
      extras: [],
    });
    return sitesHandlerCalls[0].build;
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test("an installed Kit's plugins are left to createSite", opts, async () => {
  const build = await runKit("plug-all", { skeletonMachineName: "plugin-kit" });
  assert.equal(build.plugins, undefined);
});

test("--kit-plugins narrows an installed Kit's plugins", opts, async () => {
  let build = await runKit("plug-pick", {
    skeletonMachineName: "plugin-kit",
    kitPlugins: "feeds",
  });
  assert.deepEqual(build.plugins, ["feeds"]);
  build = await runKit("plug-none", {
    skeletonMachineName: "plugin-kit",
    kitPlugins: "none",
  });
  assert.deepEqual(build.plugins, []);
});

test("an interactive run asks which plugins to turn on", opts, async () => {
  stub.multiselect = async () => ["glossary"];
  const build = await runKit("plug-ask", {
    skeletonMachineName: "plugin-kit",
    i: true,
  });
  assert.deepEqual(build.plugins, ["glossary"]);
});

test("a Kit file's plugins never go in the request", opts, async () => {
  // createSite ignores plugins a request names; the CLI turns them on after
  const build = await runKit("plug-file", {
    skeletonFile: true,
    kitPlugins: "feeds",
  });
  assert.equal(build.plugins, undefined);
  assert.equal(build.items.length, 1);
});

test("--kit-plugins without a Kit is refused", opts, async () => {
  resetMocks();
  await assert.rejects(
    siteProcess(siteCommand({ kitPlugins: "feeds" }), {
      name: "no-kit",
      type: "site",
      path: os.tmpdir(),
      extras: [],
    }),
    /--skeleton-machine-name/,
  );
  assert.equal(sitesHandlerCalls.length, 0);
});
