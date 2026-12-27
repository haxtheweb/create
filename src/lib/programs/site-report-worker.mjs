// Runs the analyzer behind Reports for `hax site site:report`
// (haxtheweb/issues#3574). A worker thread with plain ESM, because the
// analyzer is the browser's own module and babel's import() cannot load it.
//
// workerData: { folder, pages: [{ html, item }], manifest, settings, options }
//   folder: haxcms-elements/lib/core inside the installed haxcms-nodejs
// posts { results, settingsSkipped } or { error }
import { readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parentPort, workerData } from "node:worker_threads";

const { folder, pages, manifest, settings, options } = workerData;
const load = (file) => import(pathToFileURL(path.join(folder, file)).href);

try {
  const { analyzeSite } = await load("insights/insights-analyzer.js");
  let spec = JSON.parse(
    await readFile(path.join(folder, "insights/insights-spec.json"), "utf8"),
  );
  // a haxcms-nodejs whose front end is older than its settings has no module
  // to apply them: the report uses the default limits, and says so
  let settingsSkipped = false;
  if (settings && Object.keys(settings).length > 0) {
    try {
      const { applyInsightsSettings } = await load(
        "insights/insights-settings.js",
      );
      spec = applyInsightsSettings(spec, settings);
    } catch {
      settingsSkipped = true;
    }
  }
  parentPort.postMessage({
    results: analyzeSite(pages, manifest, spec, { ...options, parser: "lite" }),
    settingsSkipped,
  });
} catch (e) {
  parentPort.postMessage({ error: e && e.message ? e.message : String(e) });
}
