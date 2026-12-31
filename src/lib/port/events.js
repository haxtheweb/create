// What the platforms that work by events (Joomla, Grav) have in common: a class says which events it listens to, and code
// fires them by name. Every event's name starts with "on".
import { callsIn, wordsOf } from "./php.js";
import { bump, listOf, sameHook } from "./scan.js";

const EVENT = /^on[A-Z]\w*$/;

/** The events a class says it listens to: 'onX' => 'method', or X::class => 'method'. */
export function subscribedIn(tokens) {
  const out = [];
  for (let i = 0; i < tokens.length - 1; i++) {
    if (tokens[i].t !== "p" || tokens[i].v !== "=>") continue;
    const key = tokens[i - 1];
    if (key && key.t === "s" && key.open < 0 && EVENT.test(key.v))
      out.push(key.v);
    else if (
      key &&
      key.v === "class" &&
      tokens[i - 2] &&
      tokens[i - 2].v === "::" &&
      tokens[i - 3] &&
      /Event$/.test(tokens[i - 3].v)
    )
      out.push(
        `event:${tokens[i - 3].v.slice(tokens[i - 3].v.lastIndexOf("\\") + 1)}`,
      );
  }
  return out;
}

/** The methods named after an event. */
export function methodsIn(tokens) {
  const out = [];
  for (let i = 0; i < tokens.length - 1; i++)
    if (
      tokens[i].t === "w" &&
      tokens[i].v.toLowerCase() === "function" &&
      tokens[i + 1].t === "w" &&
      EVENT.test(tokens[i + 1].v)
    )
      out.push(tokens[i + 1].v);
  return out;
}

/** The events a file fires. Each platform and many extensions have calls of their own for it; all begin with the name. */
export function firedIn(tokens, constantOf) {
  const out = [];
  const say = (arg) => {
    const name = wordsOf(arg, constantOf);
    if (name && /^on[A-Z][\w*]*$/.test(name)) out.push(name);
  };
  for (const { args } of callsIn(tokens)) say(args[0]);
  for (let i = 0; i < tokens.length - 3; i++)
    if (
      tokens[i].t === "w" &&
      tokens[i].v.toLowerCase() === "new" &&
      tokens[i + 2].v === "(" &&
      tokens[i + 3].t === "s"
    )
      say([tokens[i + 3]]);
  return out;
}

/** Collects what an extension adds, in the shape scan.js gives. */
export class Found {
  constructor() {
    this.declares = {};
    this.content = new Map();
    this.heard = new Map();
    this.fired = new Map();
    this.needs = new Set();
    this.sql = 0;
    this.large = 0;
    this.files = 0;
    this.own = 0;
  }
  add(kind, name) {
    const of = (this.declares[kind] = this.declares[kind] || {
      names: new Set(),
      unnamed: 0,
    });
    if (name) of.names.add(name);
    else of.unnamed++;
  }
  hear(name) {
    bump(this.heard, name);
  }
  /** An event the extension has with itself. */
  hearOwn() {
    this.own++;
  }
  fire(name) {
    bump(this.fired, name);
  }
  /** `common` are the words the platform's own events start with after "on", which say nothing about whose one is. */
  result(about, { isPlatforms, common }) {
    const fired = [...this.fired.keys()];
    const patterns = fired.filter((f) => /^on[^*]{4,}\*/.test(f));
    const starts = new Map();
    for (const name of fired) {
      const word = /^on([A-Z]+[a-z0-9]+)/.exec(name);
      if (word && !common.has(word[1])) bump(starts, word[0]);
    }
    const family = [...starts].filter(([, n]) => n >= 5).map(([w]) => w);
    const outside = new Map();
    let { own } = this;
    for (const [name, uses] of this.heard)
      if (
        !isPlatforms(name) &&
        (this.fired.has(name) ||
          family.some((w) => name.startsWith(w)) ||
          patterns.some((p) => sameHook(p, name)))
      )
        own += uses;
      else outside.set(name, uses);
    return {
      ...about,
      files: this.files,
      ...(this.large ? { tooLarge: this.large } : {}),
      declares: Object.fromEntries(
        Object.keys(this.declares)
          .sort()
          .map((kind) => {
            const { names, unnamed } = this.declares[kind];
            return [
              kind,
              { names: [...names].sort(), ...(unnamed ? { unnamed } : {}) },
            ];
          }),
      ),
      content: [...this.content.values()].sort((a, b) =>
        a.name < b.name ? -1 : 1,
      ),
      needs: [...this.needs].sort(),
      database: this.sql,
      hooks: { outside: listOf(outside), own, unknown: 0 },
    };
  }
}
