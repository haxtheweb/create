// spec/06 Traces, "Where it came from" (haxtheweb/haxcms-plugins): a HAXcms
// trace names the client a request came from. The CLI runs haxcms-nodejs
// in-process, with no HTTP request to carry an X-HAX-Client header, so it
// declares itself in HAX_CLIENT, as it declares an agent in HAX_ACTOR, and
// haxcms-nodejs's CLI bridge puts it on the request it builds. Like the
// header it is a claim, recorded only on traces: it never changes what the
// CLI or HAXcms does. A tool that runs the CLI for its own purposes and
// already set HAX_CLIENT keeps its own value.

/**
 * Set HAX_CLIENT to hax-cli/<version> unless something already set it.
 * @param {string} version the CLI's package version
 * @param {object} [env] the environment to set it in
 * @returns {string} the value in effect
 */
export function declareCliClient(version, env = process.env) {
  if (!env.HAX_CLIENT) {
    env.HAX_CLIENT = `hax-cli/${version}`;
  }
  return env.HAX_CLIENT;
}
