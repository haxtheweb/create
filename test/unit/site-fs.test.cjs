"use strict";

// Isolate HOME BEFORE requiring site.js (via the canary) so HAXCMS init and any
// config writes land in a temp dir, not the real ~/.haxtheweb.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const ISOLATED_HOME = fs.mkdtempSync(
  path.join(os.tmpdir(), "hax-sitefs-test-"),
);
process.env.HOME = ISOLATED_HOME;
process.env.USERPROFILE = ISOLATED_HOME;

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  available,
  skipReason,
  module: siteModule,
} = require("../_helpers/site-canary.cjs");

const {
  cleanupSiteForPublish,
  fixLegacyIgnoreFile,
  prepareSiteForStaticPublish,
  restoreSiteAfterStaticPublish,
  staticPublishStashDir,
  stashStaticPublishArtifacts,
  unstashStaticPublishArtifacts,
  buildStaticLlmsFull,
  htmlToPageText,
  writeStaticLlmsFull,
  removeStaticLlmsFull,
  readSurgeCnameDomain,
  surgeUsesNewGrammar,
  staticPublishDomain,
  writeStaticPublishPages,
  removeStaticPublishPages,
  buildStaticSite,
  unpublishedPageFolders,
  staticBuildCdn,
  staticBuildShipsOwnBuild,
  STATIC_DEFAULT_CDN,
  staticHostLiveOnlyFiles,
  STATIC_BUILD_MARKER,
} = available ? siteModule : {};

const opts = { skip: skipReason, timeout: 15000 };

// --- htmlToPageText: the page text llms-full.txt falls back to ---

test(
  "htmlToPageText keeps the text and drops markup, script and style",
  opts,
  () => {
    assert.equal(
      htmlToPageText(
        "<h2>Title</h2><p>One <b>bold</b> &amp; two</p><ul><li>a</li><li>b</li></ul>",
      ),
      "Title\n\nOne bold &amp; two\n\na\n\nb\n\n",
    );
    assert.equal(
      htmlToPageText(
        "<p>line<br>break</p><script>alert(1)</script><style>p{color:red}</style><div>after</div>",
      ),
      "line\nbreak\n\n after\n\n",
    );
    assert.equal(htmlToPageText("<p>a</p><!-- note --><p>b</p>"), "a\n\nb\n\n");
    assert.equal(htmlToPageText(""), "");
  },
);

test(
  "htmlToPageText never leaves a tag built from the pieces of another",
  opts,
  () => {
    const text = htmlToPageText(
      "<scr<script>x</script>ipt>alert(1)</script><p>ok</p>",
    );
    assert.equal(/<script/i.test(text), false);
    assert.ok(text.includes("ok"));
  },
);

// --- cleanupSiteForPublish: broken-symlink finder/unlinker ---

test(
  "cleanupSiteForPublish returns [] for a nonexistent directory",
  opts,
  () => {
    assert.deepEqual(
      cleanupSiteForPublish(path.join(ISOLATED_HOME, "no-such-dir")),
      [],
    );
  },
);

test(
  "cleanupSiteForPublish finds and unlinks broken symlinks, leaves valid ones",
  opts,
  () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "hax-cleanup-"));
    try {
      const broken = path.join(root, "broken-link");
      const valid = path.join(root, "valid-link");
      const realFile = path.join(root, "real.txt");
      fs.writeFileSync(realFile, "hi");
      fs.symlinkSync(path.join(root, "does-not-exist"), broken);
      fs.symlinkSync(realFile, valid);

      const found = cleanupSiteForPublish(root);

      assert.equal(found.length, 1, "only the broken symlink is reported");
      assert.equal(found[0], broken);
      assert.ok(!fs.existsSync(broken), "broken symlink was unlinked");
      assert.ok(fs.existsSync(valid), "valid symlink is untouched");
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  },
);

test(
  "cleanupSiteForPublish does not recurse into node_modules (broken links there are left)",
  opts,
  () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "hax-cleanup-nm-"));
    try {
      fs.mkdirSync(path.join(root, "node_modules"), { recursive: true });
      const nmBroken = path.join(root, "node_modules", "nm-broken");
      fs.symlinkSync(path.join(root, "nope"), nmBroken);

      const found = cleanupSiteForPublish(root);

      assert.ok(
        !found.includes(nmBroken),
        "broken symlink inside node_modules is NOT reported",
      );
      // existsSync follows the symlink and returns false for any broken symlink,
      // so use lstatSync to prove the symlink entry itself is still present
      // (i.e. it was NOT unlinked). lstatSync throws if the entry was removed.
      let stillPresent = false;
      try {
        stillPresent = fs.lstatSync(nmBroken).isSymbolicLink();
      } catch {
        stillPresent = false;
      }
      assert.ok(
        stillPresent,
        "broken symlink inside node_modules is left in place",
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  },
);

// --- fixLegacyIgnoreFile: rewrites legacy !node_modules/ ignore files ---

test(
  "fixLegacyIgnoreFile returns false when the file does not exist",
  opts,
  () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "hax-ignore-missing-"));
    try {
      assert.equal(fixLegacyIgnoreFile(root, ".surgeignore"), false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  },
);

test(
  "fixLegacyIgnoreFile rewrites a legacy .surgeignore and returns true",
  opts,
  () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "hax-ignore-surge-"));
    try {
      const file = path.join(root, ".surgeignore");
      fs.writeFileSync(file, "!node_modules/\nsome-other\n");
      assert.equal(fixLegacyIgnoreFile(root, ".surgeignore"), true);
      const after = fs.readFileSync(file, "utf8");
      assert.ok(
        after.startsWith("node_modules\ndist\n"),
        "rewritten with the modern header",
      );
      assert.ok(!after.includes("!node_modules/"), "legacy line is gone");
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  },
);

test(
  "fixLegacyIgnoreFile rewrites .netlifyignore and .vercelignore",
  opts,
  () => {
    for (const name of [".netlifyignore", ".vercelignore"]) {
      const root = fs.mkdtempSync(
        path.join(os.tmpdir(), "hax-ignore-" + name.slice(1) + "-"),
      );
      try {
        const file = path.join(root, name);
        fs.writeFileSync(file, "!node_modules/\nfoo\n");
        assert.equal(fixLegacyIgnoreFile(root, name), true);
        const after = fs.readFileSync(file, "utf8");
        assert.ok(
          after.startsWith("node_modules\ndist\n"),
          name + " rewritten with modern header",
        );
        assert.ok(
          !after.includes("!node_modules/"),
          name + " legacy line gone",
        );
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    }
  },
);

test(
  "fixLegacyIgnoreFile returns false when contents have no legacy line",
  opts,
  () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "hax-ignore-clean-"));
    try {
      const file = path.join(root, ".surgeignore");
      const original = "node_modules\ndist\n";
      fs.writeFileSync(file, original);
      assert.equal(fixLegacyIgnoreFile(root, ".surgeignore"), false);
      assert.equal(fs.readFileSync(file, "utf8"), original, "file unchanged");
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  },
);

// --- prepareSiteForStaticPublish / restoreSiteAfterStaticPublish round-trip ---

test(
  "prepareSiteForStaticPublish returns false for a nonexistent directory",
  opts,
  () => {
    assert.equal(
      prepareSiteForStaticPublish(path.join(os.tmpdir(), "hax-no-such-site")),
      false,
    );
  },
);

test(
  "prepareSiteForStaticPublish does not swap index when there is no ghpages.html",
  opts,
  () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "hax-prep-nogh-"));
    try {
      fs.writeFileSync(path.join(root, "index.html"), "original index");
      assert.equal(prepareSiteForStaticPublish(root).indexSwapped, false);
      assert.equal(
        fs.readFileSync(path.join(root, "index.html"), "utf8"),
        "original index",
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  },
);

test(
  "prepare/restore round-trip swaps ghpages.html in and restores the original index",
  opts,
  () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "hax-prep-rt-"));
    try {
      fs.writeFileSync(path.join(root, "index.html"), "ORIGINAL INDEX");
      fs.writeFileSync(path.join(root, "ghpages.html"), "GHPAGES ENTRY");

      // prepare: back up index, copy ghpages -> index
      assert.equal(prepareSiteForStaticPublish(root).indexSwapped, true);
      assert.equal(
        fs.readFileSync(path.join(root, "index.html"), "utf8"),
        "GHPAGES ENTRY",
      );
      assert.equal(
        fs.readFileSync(path.join(root, "index.html.bak"), "utf8"),
        "ORIGINAL INDEX",
      );

      // restore: copy bak back over index, remove bak
      assert.equal(restoreSiteAfterStaticPublish(root), true);
      assert.equal(
        fs.readFileSync(path.join(root, "index.html"), "utf8"),
        "ORIGINAL INDEX",
      );
      assert.ok(
        !fs.existsSync(path.join(root, "index.html.bak")),
        "backup removed after restore",
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  },
);

// Security / data loss: local artifacts are moved aside for the publish and
// moved back afterwards; a real build/ directory is never deleted.
test(
  "prepareSiteForStaticPublish moves build/, wc-registry.json and the retired assets/babel-*.js aside and restore brings them back byte-identical",
  opts,
  () => {
    const parent = fs.mkdtempSync(
      path.join(os.tmpdir(), "hax-prep-artifacts-"),
    );
    const root = path.join(parent, "site");
    fs.mkdirSync(root);
    try {
      fs.writeFileSync(path.join(root, "ghpages.html"), "entry");
      fs.mkdirSync(path.join(root, "build", "es6"), { recursive: true });
      fs.writeFileSync(path.join(root, "build", "x.js"), "x");
      fs.writeFileSync(path.join(root, "build", "es6", "y.js"), "yy");
      fs.writeFileSync(path.join(root, "wc-registry.json"), '{"a":"b"}');
      fs.mkdirSync(path.join(root, "assets"));
      fs.writeFileSync(path.join(root, "assets", "babel-top.js"), "babel");
      fs.writeFileSync(path.join(root, "assets", "logo.svg"), "<svg/>");
      // a site's own asset whose name happens to start with babel stays
      fs.writeFileSync(path.join(root, "assets", "babel-fish.svg"), "<svg/>");

      const state = prepareSiteForStaticPublish(root);
      assert.deepEqual(state.stash.moved.sort(), [
        path.join("assets", "babel-top.js"),
        "build",
        "wc-registry.json",
      ]);
      assert.deepEqual(state.stash.skipped, []);
      const stash = staticPublishStashDir(root);
      assert.equal(stash, state.stash.stashDir);
      assert.ok(
        !stash.startsWith(root + path.sep),
        "stash lives outside the site so it cannot be published",
      );

      // gone from the live site while publishing...
      assert.ok(!fs.existsSync(path.join(root, "build")), "build/ moved out");
      assert.ok(!fs.existsSync(path.join(root, "wc-registry.json")));
      assert.ok(!fs.existsSync(path.join(root, "assets", "babel-top.js")));
      assert.ok(
        fs.existsSync(path.join(root, "assets", "logo.svg")),
        "non-babel assets untouched",
      );
      assert.ok(
        fs.existsSync(path.join(root, "assets", "babel-fish.svg")),
        "only the retired shim names are moved, not every babel* asset",
      );
      // ...but preserved, not deleted
      assert.equal(
        fs.readFileSync(path.join(stash, "build", "es6", "y.js"), "utf8"),
        "yy",
      );

      assert.equal(restoreSiteAfterStaticPublish(root), true);
      assert.equal(
        fs.readFileSync(path.join(root, "build", "x.js"), "utf8"),
        "x",
      );
      assert.equal(
        fs.readFileSync(path.join(root, "build", "es6", "y.js"), "utf8"),
        "yy",
      );
      assert.equal(
        fs.readFileSync(path.join(root, "wc-registry.json"), "utf8"),
        '{"a":"b"}',
      );
      assert.equal(
        fs.readFileSync(path.join(root, "assets", "babel-top.js"), "utf8"),
        "babel",
      );
      assert.ok(!fs.existsSync(stash), "empty stash dir removed");
    } finally {
      fs.rmSync(parent, { recursive: true, force: true });
    }
  },
);

test(
  "static publish artifacts survive when the publish throws before restore",
  opts,
  () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), "hax-prep-throw-"));
    const root = path.join(parent, "site");
    fs.mkdirSync(root);
    try {
      fs.writeFileSync(path.join(root, "index.html"), "ORIGINAL");
      fs.writeFileSync(path.join(root, "ghpages.html"), "entry");
      fs.mkdirSync(path.join(root, "build"));
      fs.writeFileSync(path.join(root, "build", "x.js"), "x");
      // the publish flow: prepare in try, restore in finally
      let prepared = false;
      assert.throws(() => {
        try {
          prepared = prepareSiteForStaticPublish(root);
          throw new Error("publish CLI install declined");
        } finally {
          if (prepared) {
            restoreSiteAfterStaticPublish(root);
          }
        }
      }, /declined/);
      assert.equal(
        fs.readFileSync(path.join(root, "build", "x.js"), "utf8"),
        "x",
      );
      assert.equal(
        fs.readFileSync(path.join(root, "index.html"), "utf8"),
        "ORIGINAL",
      );
    } finally {
      fs.rmSync(parent, { recursive: true, force: true });
    }
  },
);

test(
  "a stash left by a crashed publish is restored by the next prepare and never overwrites live files",
  opts,
  () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), "hax-prep-crash-"));
    const root = path.join(parent, "site");
    fs.mkdirSync(root);
    try {
      fs.mkdirSync(path.join(root, "build"));
      fs.writeFileSync(path.join(root, "build", "x.js"), "x");
      fs.writeFileSync(path.join(root, "wc-registry.json"), "live");
      // simulate a crash: artifacts stashed, process died before restore
      stashStaticPublishArtifacts(root);
      assert.ok(!fs.existsSync(path.join(root, "build")));
      // user regenerated wc-registry.json in the meantime
      fs.writeFileSync(path.join(root, "wc-registry.json"), "regenerated");

      const restored = unstashStaticPublishArtifacts(root);
      assert.equal(restored, 1, "build/ moved back; registry left as is");
      assert.equal(
        fs.readFileSync(path.join(root, "build", "x.js"), "utf8"),
        "x",
      );
      assert.equal(
        fs.readFileSync(path.join(root, "wc-registry.json"), "utf8"),
        "regenerated",
        "live file never overwritten by a stale stash",
      );
      // the conflicting entry stays in the stash rather than being deleted
      const stash = staticPublishStashDir(root);
      assert.equal(
        fs.readFileSync(path.join(stash, "wc-registry.json"), "utf8"),
        "live",
      );
    } finally {
      fs.rmSync(parent, { recursive: true, force: true });
    }
  },
);

test(
  "staticHostLiveOnlyFiles lists only plain relative paths from haxcms-nodejs",
  opts,
  () => {
    const list = staticHostLiveOnlyFiles();
    assert.ok(Array.isArray(list));
    for (const relative of list) {
      assert.equal(typeof relative, "string");
      assert.ok(!path.isAbsolute(relative));
      assert.ok(!relative.split(/[\\/]/).includes(".."));
    }
  },
);

test(
  "live-only files go aside for a publish and come back on restore",
  opts,
  () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), "hax-prep-live-"));
    const root = path.join(parent, "site");
    fs.mkdirSync(path.join(root, ".well-known", "agent-skills"), {
      recursive: true,
    });
    try {
      fs.writeFileSync(path.join(root, "llms.txt"), "live llms");
      fs.writeFileSync(path.join(root, ".well-known", "api-catalog"), "api");
      fs.writeFileSync(
        path.join(root, ".well-known", "agent-skills", "index.json"),
        "{}",
      );
      const live = staticHostLiveOnlyFiles();
      // every live-only file the installed haxcms-nodejs names (its list
      // grows, e.g. .well-known/ard.json), so the test follows it
      for (const relative of live) {
        const full = path.join(root, relative);
        if (!fs.existsSync(full)) {
          fs.mkdirSync(path.dirname(full), { recursive: true });
          fs.writeFileSync(full, "live");
        }
      }
      const stash = stashStaticPublishArtifacts(root);
      assert.deepEqual([...stash.moved].sort(), [...live].sort());
      for (const relative of live) {
        assert.ok(!fs.existsSync(path.join(root, relative)), relative);
      }
      // the rest of .well-known stays published
      assert.ok(
        fs.existsSync(
          path.join(root, ".well-known", "agent-skills", "index.json"),
        ),
      );
      unstashStaticPublishArtifacts(root);
      assert.equal(
        fs.readFileSync(path.join(root, "llms.txt"), "utf8"),
        "live llms",
      );
      assert.equal(
        fs.readFileSync(path.join(root, ".well-known", "api-catalog"), "utf8"),
        "api",
      );
      assert.ok(!fs.existsSync(staticPublishStashDir(root)), "stash removed");
    } finally {
      fs.rmSync(parent, { recursive: true, force: true });
    }
  },
);

test(
  "a stashed .well-known file goes back into the site's own .well-known",
  opts,
  () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), "hax-prep-wk-"));
    const root = path.join(parent, "site");
    fs.mkdirSync(path.join(root, ".well-known"), { recursive: true });
    try {
      fs.writeFileSync(path.join(root, ".well-known", "security.txt"), "s");
      const stashDir = staticPublishStashDir(root);
      fs.mkdirSync(path.join(stashDir, ".well-known"), { recursive: true });
      fs.writeFileSync(
        path.join(stashDir, ".well-known", "api-catalog"),
        "api",
      );
      assert.equal(unstashStaticPublishArtifacts(root), 1);
      assert.equal(
        fs.readFileSync(path.join(root, ".well-known", "api-catalog"), "utf8"),
        "api",
      );
      assert.equal(
        fs.readFileSync(path.join(root, ".well-known", "security.txt"), "utf8"),
        "s",
      );
      assert.ok(!fs.existsSync(stashDir));
    } finally {
      fs.rmSync(parent, { recursive: true, force: true });
    }
  },
);

test(
  "prepareSiteForStaticPublish never rm's a real directory tree",
  opts,
  () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), "hax-prep-norm-"));
    const root = path.join(parent, "site");
    fs.mkdirSync(root);
    const realRm = fs.rmSync;
    const realRmdir = fs.rmdirSync;
    const removed = [];
    fs.rmSync = (target, ...rest) => {
      removed.push(target);
      return realRm(target, ...rest);
    };
    try {
      fs.mkdirSync(path.join(root, "build"));
      fs.writeFileSync(path.join(root, "build", "x.js"), "x");
      fs.writeFileSync(path.join(root, "ghpages.html"), "entry");
      prepareSiteForStaticPublish(root);
      restoreSiteAfterStaticPublish(root);
      assert.deepEqual(removed, [], "fs.rmSync never called by the flow");
      assert.ok(fs.existsSync(path.join(root, "build", "x.js")));
    } finally {
      fs.rmSync = realRm;
      fs.rmdirSync = realRmdir;
      fs.rmSync(parent, { recursive: true, force: true });
    }
  },
);

test(
  "restoreSiteAfterStaticPublish returns false when there is no backup",
  opts,
  () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "hax-restore-nobak-"));
    try {
      fs.writeFileSync(path.join(root, "index.html"), "x");
      assert.equal(restoreSiteAfterStaticPublish(root), false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  },
);

// --- readSurgeCnameDomain: surge's remembered publish target ---

test("readSurgeCnameDomain returns null when there is no CNAME", opts, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hax-cname-missing-"));
  try {
    assert.equal(readSurgeCnameDomain(root), null);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("readSurgeCnameDomain reads and trims the remembered domain", opts, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hax-cname-read-"));
  try {
    fs.writeFileSync(path.join(root, "CNAME"), "  my-site.surge.sh\n");
    assert.equal(readSurgeCnameDomain(root), "my-site.surge.sh");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("readSurgeCnameDomain returns null for a blank CNAME", opts, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hax-cname-blank-"));
  try {
    fs.writeFileSync(path.join(root, "CNAME"), "\n");
    assert.equal(readSurgeCnameDomain(root), null);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// --- surgeUsesNewGrammar: the surge 0.40 CLI grammar gate ---

test(
  "surgeUsesNewGrammar gates the publish verb on the 0.40 CLI reorganization",
  opts,
  () => {
    // legacy CLI: a bare `surge .` still prompted for a domain and published
    assert.equal(surgeUsesNewGrammar("0.23.1"), false);
    assert.equal(surgeUsesNewGrammar("0.39.9"), false);
    // 0.40 reorganized the grammar: a bare `surge .` only prints project info
    assert.equal(surgeUsesNewGrammar("0.40.0"), true);
    assert.equal(surgeUsesNewGrammar("0.44.3"), true);
    assert.equal(surgeUsesNewGrammar("1.0.0"), true);
    // unknown version (probe skipped/mocked, fresh global install): assume the
    // modern grammar, which is what `npm install --global surge` ships today
    assert.equal(surgeUsesNewGrammar(null), true);
    assert.equal(surgeUsesNewGrammar(undefined), true);
    assert.equal(surgeUsesNewGrammar("not-a-version"), true);
    // no argument reads the version captured by the module-load probe (null in
    // this suite because utils.exec is mocked before site.js is required)
    assert.equal(surgeUsesNewGrammar(), true);
  },
);

// --- llms-full.txt for static publishes (haxtheweb/issues#3104) ---

function makeLlmsSite(root, overrides) {
  const manifest = Object.assign(
    {
      title: "Intro to Biology",
      description: "An open\n course",
      metadata: { site: { name: "bio", settings: {} } },
      items: [
        {
          id: "a",
          title: "Getting Started",
          slug: "getting-started",
          parent: null,
          order: 0,
          location: "pages/a/index.html",
          metadata: {},
        },
        {
          id: "b",
          title: "Photosynthesis",
          slug: "week-1/photosynthesis",
          parent: "a",
          order: 0,
          location: "pages/b/index.html",
          metadata: {},
        },
        {
          id: "d",
          title: "Draft",
          slug: "draft",
          parent: null,
          order: 1,
          location: "pages/d/index.html",
          metadata: { published: false },
        },
        {
          id: "h",
          title: "Hidden",
          slug: "hidden",
          parent: null,
          order: 2,
          location: "pages/h/index.html",
          metadata: { hideInMenu: "true" },
        },
      ],
    },
    overrides || {},
  );
  fs.writeFileSync(path.join(root, "site.json"), JSON.stringify(manifest));
  for (const id of ["a", "b", "d", "h"]) {
    fs.mkdirSync(path.join(root, "pages", id), { recursive: true });
    fs.writeFileSync(
      path.join(root, "pages", id, "index.html"),
      `<p>html for ${id}</p>`,
    );
  }
  fs.writeFileSync(
    path.join(root, "pages", "a", "index.md"),
    "Welcome **learners**\n",
  );
}

test(
  "buildStaticLlmsFull matches the server markdown export format",
  opts,
  () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "hax-llmsfull-"));
    try {
      makeLlmsSite(root);
      const md = buildStaticLlmsFull(root);
      assert.ok(md.startsWith("# Intro to Biology\n\n> An open course\n"));
      // outline order: parent before child, sidecar markdown preferred
      assert.ok(
        md.indexOf(
          "## Getting Started\n\nSource: /getting-started\n\nWelcome **learners**",
        ) !== -1,
      );
      assert.ok(
        md.indexOf(
          "## Photosynthesis\n\nSource: /week-1/photosynthesis\n\nhtml for b",
        ) !== -1,
      );
      assert.ok(
        md.indexOf("## Getting Started") < md.indexOf("## Photosynthesis"),
      );
      // unpublished and hidden pages never reach agents
      assert.equal(md.indexOf("Draft"), -1);
      assert.equal(md.indexOf("Hidden"), -1);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  },
);

test(
  "buildStaticLlmsFull uses the site domain for Source URLs and skips private sites",
  opts,
  () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "hax-llmsfull-domain-"));
    try {
      makeLlmsSite(root, {
        metadata: {
          site: {
            name: "bio",
            domain: "https://bio.example.org/",
            settings: {},
          },
        },
      });
      assert.ok(
        buildStaticLlmsFull(root).indexOf(
          "Source: https://bio.example.org/getting-started",
        ) !== -1,
      );
      makeLlmsSite(root, {
        metadata: { site: { name: "bio", settings: { private: true } } },
      });
      assert.equal(buildStaticLlmsFull(root), null);
      assert.equal(writeStaticLlmsFull(root), false);
      assert.ok(!fs.existsSync(path.join(root, "llms-full.txt")));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  },
);

test("static publish writes llms-full.txt and restore removes it", opts, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hax-llmsfull-rt-"));
  try {
    makeLlmsSite(root);
    fs.writeFileSync(path.join(root, "index.html"), "ORIGINAL INDEX");
    fs.writeFileSync(path.join(root, "ghpages.html"), "GHPAGES ENTRY");
    prepareSiteForStaticPublish(root);
    assert.ok(
      fs
        .readFileSync(path.join(root, "llms-full.txt"), "utf8")
        .startsWith("# Intro to Biology"),
    );
    restoreSiteAfterStaticPublish(root);
    assert.ok(
      !fs.existsSync(path.join(root, "llms-full.txt")),
      "removed so HAXcms serves it live",
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test(
  "writeStaticLlmsFull never overwrites or removes a file it did not create",
  opts,
  () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "hax-llmsfull-own-"));
    try {
      makeLlmsSite(root);
      fs.writeFileSync(path.join(root, "llms-full.txt"), "hand written");
      assert.equal(writeStaticLlmsFull(root), false);
      assert.equal(removeStaticLlmsFull(root), false);
      assert.equal(
        fs.readFileSync(path.join(root, "llms-full.txt"), "utf8"),
        "hand written",
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  },
);

// --- rendered pages for static hosts (haxtheweb/issues#3327) ---

test("staticPublishDomain makes an absolute address or none", opts, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hax-pubdomain-"));
  try {
    assert.equal(staticPublishDomain(root, undefined), "");
    assert.equal(
      staticPublishDomain(root, "my-site.surge.sh"),
      "https://my-site.surge.sh/",
    );
    assert.equal(
      staticPublishDomain(root, "https://org.github.io/repo/"),
      "https://org.github.io/repo/",
    );
    assert.equal(staticPublishDomain(root, "bad domain"), "");
    fs.writeFileSync(path.join(root, "CNAME"), "remembered.surge.sh\n");
    assert.equal(staticPublishDomain(root, ""), "https://remembered.surge.sh/");
    // --domain wins over the remembered one
    assert.equal(
      staticPublishDomain(root, "other.surge.sh"),
      "https://other.surge.sh/",
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test(
  "removeStaticPublishPages removes only the recorded pages and empty folders it made",
  opts,
  () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), "hax-pubpages-"));
    const root = path.join(parent, "site");
    try {
      fs.mkdirSync(path.join(root, "about", "team"), { recursive: true });
      fs.writeFileSync(path.join(root, "about", "index.html"), "about");
      fs.writeFileSync(path.join(root, "about", "team", "index.html"), "team");
      // a file someone put in a recorded folder keeps that folder
      fs.mkdirSync(path.join(root, "kept"));
      fs.writeFileSync(path.join(root, "kept", "index.html"), "page");
      fs.writeFileSync(path.join(root, "kept", "mine.txt"), "mine");
      fs.writeFileSync(path.join(root, "site.json"), "{}");
      const stash = staticPublishStashDir(root);
      fs.mkdirSync(stash, { recursive: true });
      fs.writeFileSync(
        path.join(stash, "static-pages.json"),
        JSON.stringify({
          files: [
            "about/index.html",
            "about/team/index.html",
            "kept/index.html",
            // never outside the site, never the site's own files by name
            "../outside.txt",
          ],
          dirs: ["about", "about/team", "kept", ".."],
        }),
      );
      fs.writeFileSync(path.join(parent, "outside.txt"), "outside");
      assert.equal(removeStaticPublishPages(root), 3);
      assert.ok(!fs.existsSync(path.join(root, "about")));
      assert.ok(fs.existsSync(path.join(root, "kept", "mine.txt")));
      assert.ok(fs.existsSync(path.join(root, "site.json")));
      assert.ok(fs.existsSync(path.join(parent, "outside.txt")));
      assert.ok(!fs.existsSync(stash), "record and empty stash removed");
      // nothing recorded: nothing to do
      assert.equal(removeStaticPublishPages(root), 0);
    } finally {
      fs.rmSync(parent, { recursive: true, force: true });
    }
  },
);

test(
  "restoreSiteAfterStaticPublish removes recorded pages with the rest",
  opts,
  () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), "hax-pubrestore-"));
    const root = path.join(parent, "site");
    try {
      fs.mkdirSync(root);
      fs.writeFileSync(path.join(root, "index.html"), "ORIGINAL");
      fs.writeFileSync(path.join(root, "ghpages.html"), "GHPAGES");
      assert.equal(prepareSiteForStaticPublish(root).indexSwapped, true);
      fs.mkdirSync(path.join(root, "about"));
      fs.writeFileSync(path.join(root, "about", "index.html"), "about");
      const stash = staticPublishStashDir(root);
      fs.mkdirSync(stash, { recursive: true });
      fs.writeFileSync(
        path.join(stash, "static-pages.json"),
        JSON.stringify({ files: ["about/index.html"], dirs: ["about"] }),
      );
      assert.equal(restoreSiteAfterStaticPublish(root), true);
      assert.ok(!fs.existsSync(path.join(root, "about")));
      assert.equal(
        fs.readFileSync(path.join(root, "index.html"), "utf8"),
        "ORIGINAL",
      );
      // pages left by a crashed publish are cleared by the next prepare
      fs.mkdirSync(path.join(root, "late"));
      fs.writeFileSync(path.join(root, "late", "index.html"), "late");
      fs.mkdirSync(stash, { recursive: true });
      fs.writeFileSync(
        path.join(stash, "static-pages.json"),
        JSON.stringify({ files: ["late/index.html"], dirs: ["late"] }),
      );
      prepareSiteForStaticPublish(root);
      assert.ok(!fs.existsSync(path.join(root, "late")));
      restoreSiteAfterStaticPublish(root);
    } finally {
      fs.rmSync(parent, { recursive: true, force: true });
    }
  },
);

test(
  "writeStaticPublishPages never fails a publish and never touches a missing site",
  opts,
  async () => {
    assert.equal(
      await writeStaticPublishPages(path.join(os.tmpdir(), "hax-no-site")),
      0,
    );
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "hax-pubwrite-"));
    try {
      // not a HAXcms site: nothing written, no error
      fs.writeFileSync(path.join(root, "index.html"), "x");
      assert.equal(await writeStaticPublishPages(root, ""), 0);
      assert.deepEqual(fs.readdirSync(root), ["index.html"]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
      fs.rmSync(staticPublishStashDir(root), { recursive: true, force: true });
    }
  },
);

// --- site:build-static ---

// a HAXsite from the installed haxcms-nodejs boilerplate with one page
function makeBoilerplateSite(parent) {
  const boilerplate = path.join(
    path.dirname(require.resolve("@haxtheweb/haxcms-nodejs/package.json")),
    "dist",
    "boilerplate",
    "site",
  );
  const root = path.join(parent, "site");
  fs.cpSync(boilerplate, root, { recursive: true });
  fs.mkdirSync(path.join(root, "pages", "item-1"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "pages", "item-1", "index.html"),
    "<p>The first page, with words.</p>",
  );
  fs.writeFileSync(
    path.join(root, "site.json"),
    JSON.stringify({
      id: "site-1",
      title: "Static test",
      description: "A site built for a static host.",
      license: "by-sa",
      metadata: {
        author: {},
        site: { name: "static-test", settings: {} },
        theme: { element: "clean-one", variables: {} },
      },
      items: [
        {
          id: "item-1",
          indent: 0,
          location: "pages/item-1/index.html",
          order: 0,
          parent: null,
          slug: "first",
          title: "First",
          description: "",
          metadata: {},
        },
      ],
    }),
  );
  // what a site on a HAXcms server has: a repo and links to the shared build
  fs.mkdirSync(path.join(root, ".git"));
  fs.writeFileSync(path.join(root, ".git", "HEAD"), "ref");
  fs.symlinkSync("../../build", path.join(root, "build"));
  fs.symlinkSync("../../dist", path.join(root, "dist"));
  return root;
}

test(
  "buildStaticSite writes the page sidecars a never-saved page is missing",
  { ...opts, timeout: 60000 },
  async () => {
    const parent = fs.mkdtempSync(
      path.join(os.tmpdir(), "hax-buildstatic-md-"),
    );
    try {
      const root = makeBoilerplateSite(parent);
      const out = path.join(parent, "out");
      const sidecar = path.join("pages", "item-1", "index.md");
      assert.ok(!fs.existsSync(path.join(root, sidecar)));
      await buildStaticSite(root, out, "https://static.example/");
      assert.match(
        fs.readFileSync(path.join(out, sidecar), "utf8"),
        /The first page, with words/,
      );
      // only the output gets it; the site is left as it was
      assert.ok(!fs.existsSync(path.join(root, sidecar)));
    } finally {
      fs.rmSync(parent, { recursive: true, force: true });
    }
  },
);

// haxtheweb/issues#3447: the site _config/ is public and ships with the
// build; private leftovers (an early plugin engine's _config/plugins/,
// *.secrets.json) never do
test(
  "buildStaticSite copies the public site _config/ and leaves private leftovers out",
  { ...opts, timeout: 60000 },
  async () => {
    const parent = fs.mkdtempSync(
      path.join(os.tmpdir(), "hax-buildstatic-config-"),
    );
    try {
      const root = makeBoilerplateSite(parent);
      const write = (rel, body) => {
        fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
        fs.writeFileSync(path.join(root, rel), body);
      };
      write(
        "_config/entities/regions.json",
        JSON.stringify({
          items: [{ id: "footer", location: "regions/footer.html" }],
        }),
      );
      write("_config/regions/footer.html", "<p>footer</p>");
      write("_config/plugins/plugins.yaml", "plugins: []\n");
      write("_config/settings/stripe.secrets.json", "{}");
      const out = path.join(parent, "out");
      await buildStaticSite(root, out, "https://static.example/");
      assert.ok(
        fs.existsSync(path.join(out, "_config", "entities", "regions.json")),
      );
      assert.equal(
        fs.readFileSync(
          path.join(out, "_config", "regions", "footer.html"),
          "utf8",
        ),
        "<p>footer</p>",
      );
      assert.ok(!fs.existsSync(path.join(out, "_config", "plugins")));
      assert.ok(
        !fs.existsSync(
          path.join(out, "_config", "settings", "stripe.secrets.json"),
        ),
      );
      // the site itself is left as it was
      assert.ok(
        fs.existsSync(path.join(root, "_config", "plugins", "plugins.yaml")),
      );
    } finally {
      fs.rmSync(parent, { recursive: true, force: true });
    }
  },
);

// haxtheweb/issues#3535: the site's own plugin list (_config/plugins/
// enabled.json, the public site-plugins entity) travels with the build, so
// the pages are rendered with the static-capable plugins it names; every
// other plugin leftover still stays out
test(
  "buildStaticSite carries the site's plugin list and nothing else under _config/plugins",
  { ...opts, timeout: 60000 },
  async () => {
    const parent = fs.mkdtempSync(
      path.join(os.tmpdir(), "hax-buildstatic-plugins-"),
    );
    try {
      const root = makeBoilerplateSite(parent);
      const write = (rel, body) => {
        fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
        fs.writeFileSync(path.join(root, rel), body);
      };
      const list = JSON.stringify({ enabled: [], schemaVersion: 1 });
      write("_config/plugins/enabled.json", list);
      write("_config/plugins/plugins.yaml", "plugins: []\n");
      write("_config/plugins/settings/stripe.json", "{}");
      write("_config/plugins/stripe.secrets.json", "{}");
      const out = path.join(parent, "out");
      await buildStaticSite(root, out, "https://static.example/");
      assert.equal(
        fs.readFileSync(
          path.join(out, "_config", "plugins", "enabled.json"),
          "utf8",
        ),
        list,
      );
      assert.deepEqual(fs.readdirSync(path.join(out, "_config", "plugins")), [
        "enabled.json",
      ]);
    } finally {
      fs.rmSync(parent, { recursive: true, force: true });
    }
  },
);

// an unpublished page's sources (index.html and its .md/.json/... copies)
// are not downloadable from the static host; site.json is copied unchanged
test(
  "buildStaticSite leaves unpublished pages' sources out and site.json as it is",
  { ...opts, timeout: 60000 },
  async () => {
    const parent = fs.mkdtempSync(
      path.join(os.tmpdir(), "hax-buildstatic-draft-"),
    );
    try {
      const root = makeBoilerplateSite(parent);
      const manifest = JSON.parse(
        fs.readFileSync(path.join(root, "site.json"), "utf8"),
      );
      manifest.items.push({
        id: "item-draft",
        indent: 0,
        location: "pages/item-draft/index.html",
        order: 1,
        parent: null,
        slug: "holiday-hours",
        title: "Holiday hours",
        description: "",
        metadata: { published: false },
      });
      fs.writeFileSync(path.join(root, "site.json"), JSON.stringify(manifest));
      fs.mkdirSync(path.join(root, "pages", "item-draft"));
      fs.writeFileSync(
        path.join(root, "pages", "item-draft", "index.html"),
        "<p>Closed Thanksgiving.</p>",
      );
      fs.writeFileSync(
        path.join(root, "pages", "item-draft", "index.md"),
        "Closed Thanksgiving.\n",
      );
      const out = path.join(parent, "out");
      await buildStaticSite(root, out, "https://static.example/");
      assert.ok(!fs.existsSync(path.join(out, "pages", "item-draft")));
      // the published page is there
      assert.ok(fs.existsSync(path.join(out, "pages", "item-1", "index.html")));
      // nothing in the output carries the draft's words
      const walk = (dir) =>
        fs
          .readdirSync(dir, { withFileTypes: true })
          .flatMap((e) =>
            e.isDirectory()
              ? walk(path.join(dir, e.name))
              : [path.join(dir, e.name)],
          );
      for (const file of walk(out)) {
        if (/\.(html|md|json|xml|yaml|txt)$/.test(file)) {
          assert.equal(
            fs.readFileSync(file, "utf8").indexOf("Closed Thanksgiving"),
            -1,
            file,
          );
        }
      }
      // site.json is copied as it was, the draft's entry included
      assert.equal(
        fs.readFileSync(path.join(out, "site.json"), "utf8"),
        JSON.stringify(manifest),
      );
      // the site keeps its draft
      assert.ok(
        fs.existsSync(path.join(root, "pages", "item-draft", "index.html")),
      );
    } finally {
      fs.rmSync(parent, { recursive: true, force: true });
    }
  },
);

test("unpublishedPageFolders keeps a folder a published page also uses", () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "hax-draft-folders-"));
  try {
    fs.writeFileSync(
      path.join(parent, "site.json"),
      JSON.stringify({
        items: [
          {
            id: "a",
            location: "pages/a/index.html",
            metadata: { published: false },
          },
          {
            id: "b",
            location: "pages/shared/index.html",
            metadata: { published: false },
          },
          { id: "c", location: "pages/shared/index.html", metadata: {} },
          {
            id: "d",
            location: "../outside/index.html",
            metadata: { published: false },
          },
          {
            id: "e",
            location: "pages/index.html",
            metadata: { published: false },
          },
        ],
      }),
    );
    assert.deepEqual(Array.from(unpublishedPageFolders(parent)), [
      path.resolve(parent, "pages", "a"),
    ]);
    assert.deepEqual(
      Array.from(unpublishedPageFolders(path.join(parent, "missing"))),
      [],
    );
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("unpublishedPageFolders leaves out folders no page uses (deleted pages)", () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "hax-orphan-folders-"));
  try {
    for (const dir of ["home", "deleted-page", "group/child", "draft"]) {
      fs.mkdirSync(path.join(parent, "pages", dir), { recursive: true });
      fs.writeFileSync(
        path.join(parent, "pages", dir, "index.html"),
        "<p>x</p>",
      );
    }
    fs.writeFileSync(path.join(parent, "pages", "stray.html"), "<p>x</p>");
    fs.writeFileSync(
      path.join(parent, "site.json"),
      JSON.stringify({
        items: [
          { id: "home", location: "pages/home/index.html", metadata: {} },
          {
            id: "child",
            location: "pages/group/child/index.html",
            metadata: {},
          },
          {
            id: "draft",
            location: "pages/draft/index.html",
            metadata: { published: false },
          },
        ],
      }),
    );
    // a deleted page's folder and an unpublished one are left out; a folder
    // holding a published page's folder is kept; a loose file is not a folder
    assert.deepEqual(Array.from(unpublishedPageFolders(parent)).sort(), [
      path.join(parent, "pages", "deleted-page"),
      path.resolve(parent, "pages", "draft"),
    ]);
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test(
  "buildStaticSite copies the site for a static host and leaves the site alone",
  { ...opts, timeout: 60000 },
  async () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), "hax-buildstatic-"));
    try {
      const root = makeBoilerplateSite(parent);
      // the page's markdown sidecar, as a save writes it
      fs.writeFileSync(
        path.join(root, "pages", "item-1", "index.md"),
        "The first page, with words.\n",
      );
      fs.mkdirSync(path.join(root, ".well-known"), { recursive: true });
      fs.writeFileSync(
        path.join(root, ".well-known", "api-catalog"),
        '{"linkset":[]}',
      );
      const before = fs.readFileSync(path.join(root, "index.html"), "utf8");
      const out = path.join(parent, "out");
      const built = await buildStaticSite(root, out, "https://static.example/");
      assert.equal(built.out, out);
      // links, .git and the server's dist link are not copied
      assert.ok(!fs.existsSync(path.join(out, ".git")));
      assert.ok(!fs.existsSync(path.join(out, "build")));
      assert.ok(!fs.existsSync(path.join(out, "dist")));
      // agent discovery files are
      assert.ok(fs.existsSync(path.join(out, ".well-known")));
      assert.ok(fs.existsSync(path.join(out, STATIC_BUILD_MARKER)));
      // generated files exist and use the published address
      assert.match(
        fs.readFileSync(path.join(out, "robots.txt"), "utf8"),
        /https:\/\/static\.example\/sitemap\.xml/,
      );
      assert.ok(fs.existsSync(path.join(out, "llms.txt")));
      assert.ok(fs.existsSync(path.join(out, "sitemap.xml")));
      // nothing that only a HAX server answers ships to the static host
      for (const rel of [
        "index.php",
        "config.php",
        "Dockerfile",
        "docker",
        ".htaccess",
        "files/.htaccess",
      ]) {
        assert.ok(!fs.existsSync(path.join(out, rel)), `${rel} shipped`);
      }
      // nor does the site's own API catalog: newer haxcms-nodejs releases write
      // one for the static files instead, older ones write none
      const catalogFile = path.join(out, ".well-known", "api-catalog");
      if (fs.existsSync(catalogFile)) {
        const catalog = fs.readFileSync(catalogFile, "utf8");
        assert.doesNotMatch(catalog, /\/x\/api/);
        const [entry] = JSON.parse(catalog).linkset;
        assert.equal(
          entry["service-desc"][0].href,
          "https://static.example/openapi.json",
        );
        assert.ok(fs.existsSync(path.join(out, "openapi.json")));
      }
      assert.doesNotMatch(
        fs.readFileSync(path.join(out, "llms.txt"), "utf8"),
        /\/x\/api\//,
      );
      // Markdown at the root: llms.md is llms.txt, index.md is the front page
      // with front matter
      assert.equal(
        fs.readFileSync(path.join(out, "llms.md"), "utf8"),
        fs.readFileSync(path.join(out, "llms.txt"), "utf8"),
      );
      const indexMd = fs.readFileSync(path.join(out, "index.md"), "utf8");
      assert.match(indexMd, /^---\ntitle: "Static test"\n/);
      assert.match(
        indexMd,
        /\ndescription: "A site built for a static host."\n/,
      );
      assert.match(indexMd, /\ncanonical: "https:\/\/static\.example\/"\n/);
      assert.match(indexMd, /\n---\n\n[\s\S]*The first page, with words/);
      assert.match(
        fs.readFileSync(path.join(out, "llms-full.txt"), "utf8"),
        /The first page, with words/,
      );
      if (built.renderer) {
        // the home page and the one page; newer haxcms-nodejs releases also
        // render routes such as x/displays/search.html
        assert.ok(built.pages >= 2, String(built.pages));
        assert.match(
          fs.readFileSync(path.join(out, "first", "index.html"), "utf8"),
          /https:\/\/static\.example\/first/,
        );
        if (staticHostLiveOnlyFiles().length > 0) {
          // every address the output links is a file in it
          assert.equal(
            fs.readFileSync(path.join(out, "first.md"), "utf8"),
            "The first page, with words.\n",
          );
          const llms = fs.readFileSync(path.join(out, "llms.txt"), "utf8");
          assert.equal(llms.indexOf("x/api"), -1);
          assert.match(llms, /https:\/\/static\.example\/llms-full\.txt/);
          // the site keeps its own API catalog as it was
          assert.equal(
            fs.readFileSync(
              path.join(root, ".well-known", "api-catalog"),
              "utf8",
            ),
            '{"linkset":[]}',
          );
        }
      } else {
        // an older haxcms-nodejs: the shell is the entry point
        assert.equal(
          fs.readFileSync(path.join(out, "index.html"), "utf8"),
          fs.readFileSync(path.join(out, "ghpages.html"), "utf8"),
        );
      }
      // the site itself is unchanged
      assert.equal(
        fs.readFileSync(path.join(root, "index.html"), "utf8"),
        before,
      );
      assert.ok(!fs.existsSync(path.join(root, "llms-full.txt")));
      // a second build replaces the first
      fs.writeFileSync(path.join(out, "stale.txt"), "old");
      await buildStaticSite(root, out, "");
      assert.ok(!fs.existsSync(path.join(out, "stale.txt")));
    } finally {
      fs.rmSync(parent, { recursive: true, force: true });
    }
  },
);

// haxtheweb/issues#3427: the export says where the site lives. A renderer
// that knows (haxcms-nodejs with the base path meta) writes it into the home
// page and, with a known address, into 404.html, which replaces the site's
test(
  "buildStaticSite writes the renderer's 404.html with the site's base path",
  { ...opts, timeout: 60000 },
  async () => {
    const parent = fs.mkdtempSync(
      path.join(os.tmpdir(), "hax-buildstatic-404-"),
    );
    try {
      const root = makeBoilerplateSite(parent);
      const out = path.join(parent, "out");
      const built = await buildStaticSite(
        root,
        out,
        "https://intranet.example.edu/dept/handbook/",
      );
      const home = fs.readFileSync(path.join(out, "index.html"), "utf8");
      const meta = '<meta name="haxcms-base-path" content="/dept/handbook/">';
      if (!built.renderer || home.indexOf(meta) === -1) {
        // an older haxcms-nodejs renderer: nothing to check yet
        return;
      }
      assert.ok(
        fs.readFileSync(path.join(out, "404.html"), "utf8").indexOf(meta) !==
          -1,
      );
      // without an address the home page uses its own folder
      await buildStaticSite(root, out, "");
      assert.ok(
        fs
          .readFileSync(path.join(out, "index.html"), "utf8")
          .indexOf('<meta name="haxcms-base-path" content="./">') !== -1,
      );
    } finally {
      fs.rmSync(parent, { recursive: true, force: true });
    }
  },
);

// haxtheweb/issues#3580: the renderer returns a page at each address a page
// used to have; the published list of redirects leaves out those to pages
// that are not published, and the site keeps its own list
test(
  "buildStaticSite publishes old page addresses and leaves the site's list alone",
  { ...opts, timeout: 60000 },
  async () => {
    const parent = fs.mkdtempSync(
      path.join(os.tmpdir(), "hax-buildstatic-moved-"),
    );
    try {
      const root = makeBoilerplateSite(parent);
      const manifest = JSON.parse(
        fs.readFileSync(path.join(root, "site.json"), "utf8"),
      );
      const slug = manifest.items[0].slug;
      const list = path.join(root, "_config", "settings", "redirects.json");
      const own = JSON.stringify({
        redirects: [
          { from: "old/address", item: "item-1", source: "auto" },
          { from: "was-draft", item: "item-draft", source: "auto" },
        ],
      });
      fs.mkdirSync(path.dirname(list), { recursive: true });
      fs.writeFileSync(list, own);
      const plain = path.join(parent, "plain");
      const out = path.join(parent, "out");
      const built = await buildStaticSite(root, out, "https://static.example/");
      if (!fs.existsSync(path.join(out, "old", "address.html"))) {
        // an older haxcms-nodejs renderer: nothing to check yet
        return;
      }
      for (const file of ["old/address.html", "old/address/index.html"]) {
        assert.ok(
          fs
            .readFileSync(path.join(out, file), "utf8")
            .includes(`url=/${slug}"`),
          file,
        );
      }
      assert.ok(!fs.existsSync(path.join(out, "was-draft")));
      const published = path.join(out, "_config", "settings", "redirects.json");
      assert.ok(!fs.readFileSync(published, "utf8").includes("draft"));
      assert.equal(fs.readFileSync(list, "utf8"), own);
      // redirects are not counted as pages
      fs.rmSync(list);
      const without = await buildStaticSite(
        root,
        plain,
        "https://static.example/",
      );
      assert.equal(built.pages, without.pages);
    } finally {
      fs.rmSync(parent, { recursive: true, force: true });
    }
  },
);

test(
  "buildStaticSite only replaces a folder it made",
  { ...opts, timeout: 60000 },
  async () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), "hax-buildstatic-"));
    try {
      const root = makeBoilerplateSite(parent);
      const mine = path.join(parent, "mine");
      fs.mkdirSync(mine);
      fs.writeFileSync(path.join(mine, "keep.txt"), "keep");
      await assert.rejects(buildStaticSite(root, mine), /not empty/);
      assert.ok(fs.existsSync(path.join(mine, "keep.txt")));
      // the server's dist link is not a folder to replace
      await assert.rejects(
        buildStaticSite(root, path.join(root, "dist")),
        /not a folder/,
      );
      // a folder that holds the site is never the output
      await assert.rejects(buildStaticSite(root, parent), /can't contain/);
      // not a site at all
      await assert.rejects(
        buildStaticSite(mine, path.join(parent, "x")),
        /not a HAXsite/,
      );
    } finally {
      fs.rmSync(parent, { recursive: true, force: true });
    }
  },
);

// --- site:build-static: where the front-end build comes from (#3429) ---

// true when the installed haxcms-nodejs renderer takes the cdn option
function rendererTakesCdn() {
  try {
    const pkg = path.dirname(
      require.resolve("@haxtheweb/haxcms-nodejs/package.json"),
    );
    const staticPages = require(
      path.join(pkg, "dist", "lib", "staticPages.js"),
    );
    return typeof staticPages.validStaticCdn === "function";
  } catch {
    return false;
  }
}

test(
  "staticBuildCdn: the CDN unless the output ships its own build/",
  opts,
  () => {
    const parent = fs.mkdtempSync(
      path.join(os.tmpdir(), "hax-buildstatic-cdn-"),
    );
    try {
      const out = path.join(parent, "out");
      fs.mkdirSync(out);
      assert.equal(staticBuildShipsOwnBuild(out), false);
      assert.equal(staticBuildCdn(out), STATIC_DEFAULT_CDN);
      // a link to a server's shared build doesn't count: a static host has none
      const shared = path.join(parent, "shared");
      fs.mkdirSync(
        path.join(shared, "es6", "node_modules", "@haxtheweb", "wc-autoload"),
        { recursive: true },
      );
      fs.writeFileSync(
        path.join(
          shared,
          "es6",
          "node_modules",
          "@haxtheweb",
          "wc-autoload",
          "wc-autoload.js",
        ),
        "",
      );
      fs.symlinkSync(shared, path.join(out, "build"));
      assert.equal(staticBuildShipsOwnBuild(out), false);
      assert.equal(staticBuildCdn(out), STATIC_DEFAULT_CDN);
      // a real copy does
      fs.unlinkSync(path.join(out, "build"));
      fs.cpSync(shared, path.join(out, "build"), { recursive: true });
      assert.equal(staticBuildShipsOwnBuild(out), true);
      assert.equal(staticBuildCdn(out), "./");
      // --cdn wins, and only takes "./" or an https base
      assert.equal(
        staticBuildCdn(out, "https://mirror.example/cdn/"),
        "https://mirror.example/cdn/",
      );
      assert.equal(staticBuildCdn(out, "./"), "./");
      for (const bad of [
        "http://mirror.example/",
        "https://mirror.example/x",
        "javascript:alert(1)//",
        "//mirror.example/",
      ]) {
        assert.throws(() => staticBuildCdn(out, bad), /--cdn/, bad);
      }
    } finally {
      fs.rmSync(parent, { recursive: true, force: true });
    }
  },
);

test(
  "buildStaticSite writes the CDN into the pages instead of the shell's check",
  { ...opts, timeout: 60000 },
  async () => {
    const parent = fs.mkdtempSync(
      path.join(os.tmpdir(), "hax-buildstatic-cdn2-"),
    );
    try {
      const root = makeBoilerplateSite(parent);
      const out = path.join(parent, "out");
      const built = await buildStaticSite(root, out, "https://static.example/");
      // the site links a server's build, which isn't copied: the CDN
      assert.equal(built.cdn, STATIC_DEFAULT_CDN);
      if (!rendererTakesCdn()) {
        return;
      }
      for (const page of ["index.html", path.join("first", "index.html")]) {
        const html = fs.readFileSync(path.join(out, page), "utf8");
        const head = html.substring(0, html.indexOf("</head>"));
        assert.equal(head.indexOf("XMLHttpRequest"), -1, page);
        assert.ok(
          head.indexOf(
            `globalThis.__appCDN = ${JSON.stringify(STATIC_DEFAULT_CDN)};`,
          ) !== -1,
          page,
        );
      }
      // --cdn names another place
      const mirror = await buildStaticSite(
        root,
        out,
        "https://static.example/",
        "https://mirror.example/cdn/",
      );
      assert.equal(mirror.cdn, "https://mirror.example/cdn/");
      assert.ok(
        fs
          .readFileSync(path.join(out, "index.html"), "utf8")
          .indexOf('globalThis.__appCDN = "https://mirror.example/cdn/";') !==
          -1,
      );
    } finally {
      fs.rmSync(parent, { recursive: true, force: true });
    }
  },
);

// haxtheweb/issues#2743: a remixed site's attribution notice travels with
// its static build. The notice is stamped by haxcms-nodejs' static renderer
// from the lineage in the site _config, so this runs once the installed
// haxcms-nodejs carries the lineage library (26.12.1 and later).
let lineageLibrary = false;
try {
  require.resolve("@haxtheweb/haxcms-nodejs/dist/lib/lineage.js");
  lineageLibrary = true;
} catch {
  lineageLibrary = false;
}
test(
  "buildStaticSite stamps a remixed site's attribution notice on its pages",
  {
    ...opts,
    skip:
      skipReason ||
      (lineageLibrary
        ? false
        : "the installed haxcms-nodejs predates lineage (26.12.1)"),
    timeout: 60000,
  },
  async () => {
    const parent = fs.mkdtempSync(
      path.join(os.tmpdir(), "hax-buildstatic-lineage-"),
    );
    try {
      const root = makeBoilerplateSite(parent);
      const manifest = JSON.parse(
        fs.readFileSync(path.join(root, "site.json"), "utf8"),
      );
      manifest.metadata.site.settings.attribution = true;
      fs.writeFileSync(
        path.join(root, "site.json"),
        JSON.stringify(manifest, null, 2),
      );
      fs.mkdirSync(path.join(root, "_config"), { recursive: true });
      fs.writeFileSync(
        path.join(root, "_config", "lineage.json"),
        JSON.stringify({
          entries: [
            {
              title: "Original <site>",
              author: { name: "Ada", url: "https://ada.example/" },
              source: "https://original.example/",
              license: {
                id: "CC-BY-SA-4.0",
                url: "https://creativecommons.org/licenses/by-sa/4.0/",
              },
              date: "2026-12-01",
              modified: false,
            },
          ],
        }),
      );
      const out = path.join(parent, "out");
      await buildStaticSite(root, out, "https://static.example/");
      assert.ok(fs.existsSync(path.join(out, "_config", "lineage.json")));
      const drawn = [];
      const walk = (dir) => {
        for (const name of fs.readdirSync(dir)) {
          const full = path.join(dir, name);
          if (fs.statSync(full).isDirectory()) {
            walk(full);
          } else if (name === "index.html") {
            drawn.push(full);
          }
        }
      };
      walk(path.join(out, "first"));
      assert.ok(drawn.length > 0, "the page was drawn");
      for (const file of drawn) {
        const html = fs.readFileSync(file, "utf8");
        assert.match(html, /data-haxcms-attribution/);
        assert.match(html, /https:\/\/original\.example\//);
        // escaped, never markup from the lineage
        assert.doesNotMatch(html, /Original <site>/);
      }
    } finally {
      fs.rmSync(parent, { recursive: true, force: true });
    }
  },
);
