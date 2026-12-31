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
  troubles,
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
