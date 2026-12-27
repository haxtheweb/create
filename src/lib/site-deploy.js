/**
 * `hax site site:deploy` (haxtheweb/issues#3229): check, back up, rebuild and
 * publish, in that order, as one command. Every step is the command that
 * already does it; this only decides the order and when to stop.
 *
 * Invariants:
 * - a site with errors is never published, and nothing is changed first
 * - the backup is made before anything is rebuilt
 * - the first step that fails stops the rest, and the answer says which
 * - --dry-run runs no step at all
 */
import { PUBLISH_PROVIDERS } from "./programs/site-publish.js";
import { t } from "./i18n.js";

export const DEPLOY_STEPS = ["validate", "archive", "rebuild", "publish"];

/**
 * Where a deploy goes: { type: "rsync", destination } or { type: "provider",
 * provider }. Null when neither was given, so the caller can ask.
 */
export function deployTarget(options = {}) {
  if (options.destination && options.provider) {
    throw new Error(t("siteDeployOneTarget"));
  }
  if (options.destination) {
    return { type: "rsync", destination: options.destination };
  }
  if (!options.provider) {
    return null;
  }
  if (!PUBLISH_PROVIDERS.includes(options.provider)) {
    throw new Error(
      t("sitePublishProviderUnknown", {
        providers: PUBLISH_PROVIDERS.join(", "),
      }),
    );
  }
  return { type: "provider", provider: options.provider };
}

/**
 * rsync's arguments for a finished build. Security (no-leading-dash): "--"
 * ends the options, so a path is never read as one.
 */
export function deployRsyncArgs(built, destination, remove = false) {
  return [
    "-az",
    ...(remove ? ["--delete"] : []),
    "--",
    built.endsWith("/") ? built : built + "/",
    destination,
  ];
}

/**
 * Run the steps in order. `run` has a function per step; what each answers is
 * kept with its name. validate answers { errors } and stops the deploy when
 * there are any; publish may answer null for "the person said no".
 * @returns {Promise<{ok: boolean, target: object, steps: object[]}>}
 */
export async function runDeploy(target, run, onStep = () => {}) {
  const steps = [];
  const answer = (ok) => ({ ok, target, steps });
  for (const name of DEPLOY_STEPS) {
    onStep(name);
    let result;
    try {
      result = await run[name]();
    } catch (e) {
      steps.push({ step: name, status: "failed", error: e });
      return answer(false);
    }
    if (name === "validate" && result.errors > 0) {
      steps.push({ step: name, status: "failed", ...result });
      return answer(false);
    }
    if (result === null) {
      steps.push({ step: name, status: "cancelled" });
      return answer(false);
    }
    steps.push({ step: name, status: "done", ...result });
  }
  return answer(true);
}
