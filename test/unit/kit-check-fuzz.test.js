// Property-based fuzzing (fast-check) of the `hax kit validate` and `hax waypoint validate` checks. Both read files
// someone else wrote (a Kit offered to HAX Commons, a Waypoint supplier file), so the properties are "never throws",
// "never lets the dangerous thing through" and "never prints the value it found".
//
// This file is deliberately `.js` (still CommonJS), so OpenSSF Scorecard's Fuzzing check sees it.
// Seed and run count follow the HAX fuzz convention (test/_helpers/fuzz-config.cjs, haxtheweb/issues#3272).
"use strict";

const { installClackStub } = require("../_helpers/clack-stub.cjs");
installClackStub();
require("@babel/register");

const test = require("node:test");
const assert = require("node:assert/strict");
const fc = require("fast-check");
const kit = require("../../src/lib/programs/kit.js");
const wv = require("../../src/lib/programs/waypoint-validate.js");
const { fuzzConfig } = require("../_helpers/fuzz-config.cjs");

const RUNS = fuzzConfig({ defaultSeed: 20261217 });

// text biased toward the shapes that matter: tags, handlers, schemes, quotes and comment markers
const pieces = fc.constantFrom(
  "<",
  ">",
  "</",
  "/>",
  "<!--",
  "-->",
  "<script",
  "<SCRIPT ",
  " onclick=",
  " ONLOAD =",
  'href="',
  "src='",
  "javascript:",
  "JaVaScRiPt:",
  " vbscript:",
  "data:text/html",
  " srcdoc=",
  "<embed",
  "<object",
  "<base",
  "<simple-cta",
  "</simple-cta>",
  "<p>",
  "</p>",
  "{{choices.x}}",
  '"',
  "'",
  "=",
  " ",
  "\n",
  "a",
  "-",
);
const markup = fc.oneof(
  fc.string({ maxLength: 200 }),
  fc.array(pieces, { maxLength: 60 }).map((a) => a.join("")),
);

test("tagBalance and codeInContent never throw on any markup", () => {
  fc.assert(
    fc.property(markup, (html) => {
      const r = kit.tagBalance(html);
      assert.ok(Array.isArray(r.custom) && Array.isArray(r.plain));
      assert.ok(Array.isArray(kit.codeInContent(html)));
    }),
    RUNS,
  );
});

test("a nested comment can't hide a tag, and an unclosed comment is reported", () => {
  assert.ok(
    kit.tagBalance("<!-<!---->-<my-el>").custom.length > 0 ||
      kit.tagBalance("<!-<!---->-<my-el>").plain.length > 0,
  );
  assert.ok(kit.tagBalance("<p>a</p><!-- open").plain.length > 0);
  assert.deepEqual(kit.tagBalance("<p>a<!-- x --></p>"), {
    custom: [],
    plain: [],
  });
});

test("any <script>, inline handler or javascript: link is always found", () => {
  const dangerous = fc.constantFrom(
    "<script>x</script>",
    "<ScRiPt src=x>",
    '<img src=x onerror="y">',
    "<a href=javascript:x>",
    "<a HREF = ' JavaScript:x'>",
    '<iframe srcdoc="x">',
    "<embed src=x>",
  );
  fc.assert(
    fc.property(markup, dangerous, markup, (before, bad, after) => {
      assert.ok(kit.codeInContent(before + bad + after).length > 0);
    }),
    RUNS,
  );
});

test("findSecrets never throws and never returns the value it found", () => {
  const key = fc.oneof(
    fc.stringMatching(/^[A-Za-z0-9]{36,40}$/).map((s) => `ghp_${s}`),
    fc.stringMatching(/^[0-9A-Z]{16}$/).map((s) => `AKIA${s}`),
  );
  fc.assert(
    fc.property(fc.string({ maxLength: 200 }), key, (text, secret) => {
      const r = kit.findSecrets(`${text} ${secret} ${text}`);
      assert.ok(r.secrets.length > 0);
      assert.ok(!JSON.stringify(r).includes(secret));
    }),
    RUNS,
  );
});

test("choice defaults never put markup into page content", () => {
  fc.assert(
    fc.property(markup, (value) => {
      const [page] = kit.withDefaults({
        choices: [{ id: "x", type: "text", default: value }],
        build: { items: [{ id: "a", slug: "a", content: "{{choices.x}}" }] },
      });
      assert.ok(!/[<>"']/.test(page.content));
    }),
    RUNS,
  );
});

test("checkWaypointFile never throws on any JSON value", () => {
  const near = fc.record(
    {
      waypoint: fc.oneof(fc.constant(1), fc.anything()),
      waypointSupplier: fc.oneof(fc.constant(1), fc.anything()),
      kind: fc.constantFrom("native", "adapter", 3),
      status: fc.record({ health: fc.webUrl() }, { requiredKeys: [] }),
      endpoints: fc.dictionary(fc.string(), fc.oneof(fc.webUrl(), fc.string())),
      waypoints: fc.array(fc.anything(), { maxLength: 3 }),
    },
    { requiredKeys: [] },
  );
  fc.assert(
    fc.property(fc.oneof(fc.jsonValue(), near), (value) => {
      const r = wv.checkWaypointFile(value);
      assert.ok(Array.isArray(r.errors));
    }),
    RUNS,
  );
});

test("the skeleton schema check never throws on any JSON value and only returns problem lines", () => {
  const { check } = kit.skeletonValidator();
  const item = fc.record(
    {
      id: fc.oneof(fc.string(), fc.integer()),
      title: fc.string(),
      slug: fc.oneof(fc.string(), fc.constant("x/admin")),
      order: fc.oneof(fc.integer(), fc.string(), fc.constant(null)),
      parent: fc.oneof(fc.constant(null), fc.string()),
      indent: fc.oneof(fc.integer(), fc.string()),
      content: fc.string(),
    },
    { requiredKeys: [] },
  );
  const near = fc.record(
    {
      meta: fc.oneof(fc.object(), fc.anything()),
      site: fc.oneof(fc.object(), fc.anything()),
      build: fc.oneof(
        fc.record({ items: fc.array(item, { maxLength: 4 }) }),
        fc.anything(),
      ),
      choices: fc.anything(),
    },
    { requiredKeys: [] },
  );
  fc.assert(
    fc.property(fc.oneof(near, fc.jsonValue()), (value) => {
      const problems = check(value);
      assert.ok(Array.isArray(problems));
      for (const p of problems) assert.equal(typeof p, "string");
    }),
    RUNS,
  );
});

// The time these take grows with the length of the text, not with its square. Each took from seconds to minutes when
// it did, so the limit is generous for a slow machine and still far below that.
test("a long hostile text does not stall the Kit checks", () => {
  const n = 80000;
  const texts = {
    "an address that never comes": "a.".repeat(n),
    "a name with no domain": "a.".repeat(n) + "@",
    "a domain that never ends": "a@" + "b.".repeat(n),
    "tags that never close": "<a ".repeat(n),
    "comments that never close": "<!--".repeat(n),
    "nested comments": "<!-".repeat(n) + "<!---->" + "-->".repeat(n),
  };
  for (const [name, text] of Object.entries(texts)) {
    const start = performance.now();
    kit.findSecrets(text);
    kit.codeInContent(text);
    kit.tagBalance(text);
    assert.ok(performance.now() - start < 3000, name);
  }
});

test("email addresses are counted once each, reserved ones not at all", () => {
  const emails = (text) => kit.findSecrets(text).emails;
  assert.equal(emails("Write to a.b+c@school.edu, or a.b+c@school.edu."), 1);
  assert.equal(emails("<a href='mailto:x@one.org'>y@two.co.uk</a>"), 2);
  assert.equal(emails("a@example.com b@localhost @handle a@b"), 0);
});
