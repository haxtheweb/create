// Reads XML as a list of tags, for the files a Joomla extension describes itself with.
//
// Security (scanned-plugins-untrusted): a document type and the entities it may declare are passed over, so nothing is
// fetched and nothing can grow; the text is gone through once.

const ENTITIES = { lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" };
const words = (text) =>
  text.replace(/&(lt|gt|quot|apos|amp);/g, (_, e) => ENTITIES[e]);

/** What a tag says about itself: name="value" pairs. */
function attributesIn(text) {
  const out = {};
  let i = 0;
  while (i < text.length) {
    const at = text.indexOf("=", i);
    if (at < 0) break;
    const name = text.slice(i, at).trim().split(/\s/).pop();
    let from = at + 1;
    while (from < text.length && /\s/.test(text[from])) from++;
    const quote = text[from];
    if (quote !== '"' && quote !== "'") {
      i = from;
      continue;
    }
    const end = text.indexOf(quote, from + 1);
    if (end < 0) break;
    if (/^[\w:.-]+$/.test(name)) out[name] = words(text.slice(from + 1, end));
    i = end + 1;
  }
  return out;
}

/** Where the ">" of a tag is, past any in its quoted values. */
function tagEnd(text, from) {
  let quote = "";
  for (let i = from; i < text.length; i++) {
    if (quote) {
      if (text[i] === quote) quote = "";
    } else if (text[i] === '"' || text[i] === "'") quote = text[i];
    else if (text[i] === ">") return i;
  }
  return -1;
}

/** The tags of a document in order, each { name, attrs, path, text }; `path` is the names it is inside of. */
export function tagsIn(text) {
  const out = [];
  const inside = [];
  let i = 0;
  while (i < text.length) {
    const at = text.indexOf("<", i);
    if (at < 0) break;
    const of = inside[inside.length - 1];
    if (of) of.text += words(text.slice(i, at));
    if (text.startsWith("<!--", at)) {
      const end = text.indexOf("-->", at);
      if (end < 0) break;
      i = end + 3;
    } else if (text.startsWith("<![CDATA[", at)) {
      const end = text.indexOf("]]>", at);
      if (end < 0) break;
      if (of) of.text += text.slice(at + 9, end);
      i = end + 3;
    } else {
      const end = tagEnd(text, at);
      if (end < 0) break;
      const said = text.slice(at + 1, end);
      i = end + 1;
      if (/^[?!]/.test(said)) continue;
      if (said.startsWith("/")) {
        const name = said.slice(1).trim();
        const open = inside.map((t) => t.name).lastIndexOf(name);
        if (open >= 0) inside.length = open;
        continue;
      }
      const name = /^[\w:.-]+/.exec(said);
      if (!name) continue;
      const alone = said.endsWith("/");
      const tag = {
        name: name[0],
        attrs: attributesIn(said.slice(name[0].length, alone ? -1 : undefined)),
        path: inside.map((t) => t.name),
        text: "",
      };
      out.push(tag);
      // nothing anybody writes by hand is this deep
      if (!alone && inside.length < 60) inside.push(tag);
    }
  }
  return out;
}
