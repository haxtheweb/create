import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  pagesToShow,
  readList,
  reportPage,
  runBatch,
  siteName,
  cutSentences,
  farLonger,
  troubles,
  worse,
} from "../../dist/lib/programs/blueprint-batch.js";

const folder = () => fs.mkdtempSync(path.join(os.tmpdir(), "hax-batch-"));
const converted = (url) => ({
  url,
  platform: "wix",
  parts: { list: [] },
  converted: {
    pages: [
      { url, slug: "home", kept: 1 },
      { url: `${url}/a`, slug: "a", kept: 0.5 },
    ],
    items: [
      { slug: "home", content: "<p>One two</p>", metadata: {} },
      { slug: "a", content: "<p>One two three</p>", metadata: {} },
    ],
    notes: [{ what: "left out", kind: "decoration" }],
    skipped: [],
    footer: "<p>Foot</p>",
  },
});

test("batch: a list is a seed file, an array or lines of text", () => {
  const dir = folder();
  const file = path.join(dir, "list");
  const read = (text) => {
    fs.writeFileSync(file, text);
    return readList(file).map((s) => s.name);
  };
  assert.deepEqual(
    read("# mine\nhttps://www.a.example/ # one\n\nb.example/x"),
    ["a-example", "b-example-x"],
  );
  assert.deepEqual(read('["a.example","https://a.example/"]'), ["a-example"]);
  assert.deepEqual(
    read('{"sites":[{"url":"https://a.example","platform":"wix"}]}'),
    ["a-example"],
  );
  assert.throws(() => read("{}"));
  assert.throws(() => read("# nothing"));
  assert.throws(() => readList(path.join(dir, "missing")));
  assert.equal(siteName("https://4th.example/../x"), "site-4th-example-x");
});

test("batch: one site failing does not stop the others, and the next run does only what is left", async () => {
  const dir = folder();
  fs.writeFileSync(
    path.join(dir, "list.txt"),
    "a.example\nb.example\nc.example",
  );
  const asked = [];
  const seams = {
    say: () => {},
    openCamera: async () => ({ close: async () => {} }),
    takePictures: async (camera, site, pages) => {
      assert.equal(pages.length, 2);
      return [{ slug: "home", broken: 2, file: "x.jpg" }];
    },
    run: async (args) => {
      const url = args[2];
      asked.push(url);
      if (url === "b.example") throw new Error("no answer");
      fs.writeFileSync(
        args[args.indexOf("--out") + 1],
        JSON.stringify(converted(`https://${url}`)),
      );
      fs.writeFileSync(
        args[args.indexOf("--save") + 1],
        JSON.stringify([{ id: `id-${url}` }]),
      );
    },
  };
  const first = await runBatch("list.txt", dir, {}, seams);
  assert.deepEqual(first.data.totals.converted, 2);
  assert.equal(first.data.totals.blueprints, 2);
  assert.deepEqual(asked.sort(), ["a.example", "b.example", "c.example"]);
  const home = path.join(dir, "blueprint-batch");
  const rows = JSON.parse(fs.readFileSync(path.join(home, "results.json")));
  assert.equal(rows[1].error, "no answer");
  assert.deepEqual(troubles(rows[0]), ["words lost on 1", "2 broken pictures"]);
  fs.rmSync(path.join(home, "results", "c-example.json"));
  asked.length = 0;
  await runBatch("list.txt", dir, {}, seams);
  // the one that failed is tried again too
  assert.deepEqual(asked.sort(), ["b.example", "c.example"]);
  await runBatch("list.txt", dir, { redo: true }, seams);
  assert.equal(asked.length, 5);
});

test("batch: a site none of whose pages came over has failed", async () => {
  const dir = folder();
  fs.writeFileSync(path.join(dir, "list.txt"), "a.example");
  const { ok, data } = await runBatch(
    "list.txt",
    dir,
    { shots: false },
    {
      say: () => {},
      run: async (args) => {
        const none = converted("https://a.example");
        none.converted.pages = [];
        fs.writeFileSync(args[args.indexOf("--out") + 1], JSON.stringify(none));
      },
    },
  );
  assert.equal(ok, false);
  assert.equal(data.sites[0].ok, false);
  assert.match(data.sites[0].error, /no page/);
});

test("batch: the report shows what a site says as text", () => {
  const html = reportPage([
    { url: "a.example", name: "a", ok: false, error: "<script>x</script>" },
  ]);
  assert.ok(!html.includes("<script>"));
  assert.ok(html.includes("https://a.example"));
  assert.deepEqual(
    pagesToShow([
      { slug: "home", words: 1 },
      { slug: "a", words: 5 },
      { slug: "b", words: 9 },
      { slug: "c", words: 2 },
    ]).map((p) => p.slug),
    ["home", "b", "a"],
  );
});

test("batch: a sentence cut by a button, a page far longer than the old one, and what came out worse", async () => {
  assert.equal(
    cutSentences([
      {
        content:
          '<p>See the CIA</p><simple-cta label="Room"></simple-cta><p slot="col-1">.</p><p>Next</p>',
      },
      {
        content:
          '<p>See our</p>\n<simple-cta label="Careers"></simple-cta>\n<p>page for more</p>',
      },
      // a button under a line, and a paragraph after it, are three things
      {
        content:
          '<p>Open to all</p><simple-cta label="Go"></simple-cta><p>We are open</p>',
      },
    ]),
    2,
  );
  const shot = (slug, height, old) => ({ slug, height, old: { height: old } });
  assert.deepEqual(
    farLonger([
      shot("a", 90000, 2600),
      shot("b", 5000, 2600),
      shot("refused", 20000, 900),
      { slug: "none", height: 9000 },
    ]).map((s) => s.slug),
    ["a"],
  );
  const row = {
    ok: true,
    menu: 0,
    pages: 40,
    words: 80,
    shots: [shot("a", 9000, 5000)],
    was: {
      ok: true,
      menu: 11,
      pages: 40,
      words: 100,
      shots: [shot("a", 4000, 5000)],
    },
  };
  assert.deepEqual(worse(row), [
    "menu 11 to 0",
    "words 100 to 80",
    "twice as long: a",
  ]);
  assert.deepEqual(worse({ ...row, was: undefined }), []);
  assert.deepEqual(worse({ ...row, was: { ok: false } }), []);

  const dir = folder();
  fs.writeFileSync(path.join(dir, "list.txt"), "a.example");
  let text = "one two three four";
  const seams = {
    say: () => {},
    run: async (args) => {
      const now = converted("https://a.example");
      now.converted.items[0].content = `<p>${text}</p>`;
      fs.writeFileSync(args[args.indexOf("--out") + 1], JSON.stringify(now));
    },
  };
  await runBatch("list.txt", dir, { shots: false }, seams);
  text = "one";
  const { data } = await runBatch(
    "list.txt",
    dir,
    { shots: false, redo: true },
    seams,
  );
  assert.match(troubles(data.sites[0]).join(), /worse than last time: words/);
  // only the run before is kept, not all of them
  await runBatch("list.txt", dir, { shots: false, redo: true }, seams);
  const last = JSON.parse(
    fs.readFileSync(
      path.join(dir, "blueprint-batch", "results", "a-example.last.json"),
      "utf8",
    ),
  );
  assert.equal(last.was, undefined);
});
