"use strict";

// Saved templates from the CLI (haxtheweb/issues#3052): site:template-list,
// site:template-save and site:template-delete call the template entity
// routes in-process. The route answers themselves are covered by the
// json-outline-schema conformance cases in haxcms-nodejs; these cover what
// the CLI decides before it calls them.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const ISOLATED_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hax-templates-"));
process.env.HOME = ISOLATED_HOME;
process.env.USERPROFILE = ISOLATED_HOME;

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  available,
  skipReason,
  module: siteModule,
} = require("../_helpers/site-canary.cjs");

const { pageTemplateContent, listSiteTemplates, saveSiteTemplate } = available
  ? siteModule
  : {};

const opts = { skip: skipReason, timeout: 15000 };
const fakeSite = {
  name: "fakesite",
  loadNode: () => undefined,
  getPageContent: async () => "",
};

test("a page template keeps every block but Page details", opts, () => {
  assert.equal(
    pageTemplateContent(
      '<page-break title="Home" published></page-break><p>One</p><grid-plate><p slot="col-1">Two</p></grid-plate>',
    ),
    '<p>One</p><grid-plate><p slot="col-1">Two</p></grid-plate>',
  );
  assert.equal(pageTemplateContent(""), "");
});

test(
  "an unknown --template-scope is refused before any route runs",
  opts,
  async () => {
    await assert.rejects(
      listSiteTemplates(fakeSite, { templateScope: "everyone" }),
      /Unknown template scope everyone/,
    );
  },
);

test("site:template-save needs a title", opts, async () => {
  await assert.rejects(
    saveSiteTemplate(fakeSite, { options: { content: "<p>x</p>" } }),
    /--title is required/,
  );
});

test("site:template-save needs a page or content", opts, async () => {
  await assert.rejects(
    saveSiteTemplate(fakeSite, { options: { title: "Empty" } }),
    /--item-id/,
  );
});

test("site:template-save refuses a page that isn't there", opts, async () => {
  await assert.rejects(
    saveSiteTemplate(fakeSite, { options: { title: "X", itemId: "nope" } }),
    /No page with the id nope/,
  );
});

test(
  "site:template-save refuses an unknown --template-type",
  opts,
  async () => {
    await assert.rejects(
      saveSiteTemplate(fakeSite, {
        options: { title: "X", content: "<p>x</p>", templateType: "poster" },
      }),
      /Unknown template type poster/,
    );
  },
);
