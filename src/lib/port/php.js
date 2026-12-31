// Reads PHP as words, without running it.
//
// A plugin says what it adds to a site by calling functions with names in them: register_post_type("event"). Looking for
// those with a pattern also finds the ones in comments and in text, so the file is cut into tokens first. This is no
// parser: it knows strings, comments, heredocs and brackets, which is what it takes to read a call and what is given to it.
//
// Security (scanned-plugins-untrusted):
// - nothing in it is run, included or evaluated;
// - every step moves forward through the text once, so no file can make reading it slow.

const WORD = /[A-Za-z0-9_\\\u0080-\uffff]/;
const START = /[A-Za-z_\\\u0080-\uffff]/;
const SPACE = /\s/;

/** Where a run of characters that pass `test` ends. */
function runEnd(text, from, test) {
  let i = from;
  while (i < text.length && test.test(text[i])) i++;
  return i;
}
const lineEnd = (text, from) => {
  const n = text.indexOf("\n", from);
  return n < 0 ? text.length : n;
};
const after = (text, what, from) => {
  const n = text.indexOf(what, from);
  return n < 0 ? text.length : n + what.length;
};

/** A quoted string from its opening quote: its value, and where text only known when it runs begins (-1 without any). */
function quoted(text, from) {
  const quote = text[from];
  let value = "";
  let open = -1;
  let i = from + 1;
  while (i < text.length && text[i] !== quote) {
    if (text[i] === "\\" && i + 1 < text.length) {
      const next = text[i + 1];
      // "\$" and "\"" stand for the sign itself; in single quotes only the quote and the backslash do
      value +=
        next === quote || next === "\\" || (quote === '"' && next === "$")
          ? next
          : `\\${next}`;
      i += 2;
      continue;
    }
    if (
      quote === '"' &&
      open < 0 &&
      ((text[i] === "$" && /[A-Za-z_{]/.test(text[i + 1] || "")) ||
        (text[i] === "{" && text[i + 1] === "$"))
    )
      open = value.length;
    value += text[i];
    i++;
  }
  return { value, open, end: i + 1 };
}

/** A heredoc from its "<<<": its words, and where it ends. Null when it is not one. */
function heredoc(text, from) {
  let i = runEnd(text, from + 3, /[ \t]/);
  const quote = text[i] === "'" || text[i] === '"' ? text[i] : "";
  if (quote) i++;
  const nameEnd = runEnd(text, i, WORD);
  const name = text.slice(i, nameEnd);
  if (!name) return null;
  const start = lineEnd(text, nameEnd) + 1;
  // it ends at the first line that starts with its name
  let line = start;
  while (line < text.length) {
    const word = runEnd(text, line, /[ \t]/);
    if (
      text.startsWith(name, word) &&
      !WORD.test(text[word + name.length] || " ")
    )
      return {
        value: text.slice(start, line),
        open: quote === "'" ? -1 : text.slice(start, line).indexOf("$"),
        end: word + name.length,
      };
    line = lineEnd(text, line) + 1;
  }
  return { value: text.slice(start), open: -1, end: text.length };
}

/**
 * The tokens of a PHP file. `t` is what one is: w(ord), v(ariable), s(tring), n(umber) or p(unctuation). A string has
 * `open`, the place its words stop being known before it runs, or -1.
 */
export function tokensOf(text) {
  const out = [];
  let i = 0;
  while (i < text.length) {
    // outside <?php the file is HTML
    const tag = text.indexOf("<?", i);
    if (tag < 0) break;
    i = tag + 2;
    if (text.slice(i, i + 3).toLowerCase() === "xml") continue;
    if (text.slice(i, i + 3).toLowerCase() === "php") i += 3;
    else if (text[i] === "=") i++;
    while (i < text.length) {
      const c = text[i];
      const two = text.slice(i, i + 2);
      if (two === "?>") {
        i += 2;
        out.push({ t: "p", v: ";" });
        break;
      }
      if (SPACE.test(c)) i++;
      else if (two === "//" || (c === "#" && text[i + 1] !== "[")) {
        // a line comment also ends where the PHP does
        const end = lineEnd(text, i);
        const close = text.slice(i, end).indexOf("?>");
        i = close < 0 ? end : i + close;
      } else if (two === "/*") i = after(text, "*/", i + 2);
      else if (c === "'" || c === '"') {
        const s = quoted(text, i);
        out.push({ t: "s", v: s.value, open: s.open });
        i = s.end;
      } else if (text.startsWith("<<<", i)) {
        const s = heredoc(text, i);
        if (s) {
          out.push({ t: "s", v: s.value, open: s.open });
          i = s.end;
        } else i += 3;
      } else if (c === "$") {
        const end = runEnd(text, i + 1, WORD);
        out.push({ t: "v", v: text.slice(i + 1, end) });
        i = end;
      } else if (START.test(c)) {
        const end = runEnd(text, i, WORD);
        out.push({ t: "w", v: text.slice(i, end) });
        i = end;
      } else if (/[0-9]/.test(c)) {
        const end = runEnd(text, i, WORD);
        out.push({ t: "n", v: text.slice(i, end) });
        i = end;
      } else {
        const v = two === "->" || two === "::" || two === "=>" ? two : c;
        out.push({ t: "p", v });
        i += v.length;
      }
    }
  }
  return out;
}

const OPEN = new Set(["(", "[", "{"]);
const CLOSE = new Set([")", "]", "}"]);
const is = (token, v) => Boolean(token) && token.t === "p" && token.v === v;

/** The token that closes the bracket at `from`, or the end. */
export function closeOf(tokens, from) {
  let depth = 0;
  for (let i = from; i < tokens.length; i++) {
    if (tokens[i].t !== "p") continue;
    if (OPEN.has(tokens[i].v)) depth++;
    else if (CLOSE.has(tokens[i].v) && --depth <= 0) return i;
  }
  return tokens.length;
}

/** What is given to a call whose "(" is at `from`: a list of tokens for each of the first `most` places. */
export function argumentsAt(tokens, from, most = 4) {
  const args = [[]];
  let depth = 0;
  for (let i = from; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.t === "p" && OPEN.has(token.v)) {
      depth++;
      if (depth === 1) continue;
    } else if (token.t === "p" && CLOSE.has(token.v)) {
      depth--;
      if (depth === 0) break;
    } else if (depth === 1 && is(token, ",")) {
      if (args.length === most) break;
      args.push([]);
      continue;
    }
    args[args.length - 1].push(token);
  }
  return args[args.length - 1].length ? args : args.slice(0, -1);
}

/**
 * Every call, as { name, args, at }, where `at` is the token it is at. A method comes with what it is called on when that
 * is a class ("Node::create") or $wpdb ("$wpdb->query"), and as "->name" when it is anything else.
 */
export function* callsIn(tokens) {
  for (let i = 0; i < tokens.length - 1; i++) {
    const token = tokens[i];
    if (token.t !== "w" || !is(tokens[i + 1], "(")) continue;
    const before = tokens[i - 1];
    if (is(before, "->")) {
      const of = tokens[i - 2];
      const on = of && of.t === "v" && of.v === "wpdb" ? "$wpdb" : "";
      yield {
        name: `${on}->${token.v}`,
        args: argumentsAt(tokens, i + 1),
        at: i,
      };
      continue;
    }
    if (is(before, "::")) {
      const of = tokens[i - 2];
      if (of && of.t === "w")
        yield {
          name: `${bare(of.v)}::${token.v}`,
          args: argumentsAt(tokens, i + 1),
          at: i,
        };
      continue;
    }
    if (
      before &&
      before.t === "w" &&
      /^(?:function|new|fn|class)$/i.test(before.v)
    )
      continue;
    yield { name: bare(token.v), args: argumentsAt(tokens, i + 1), at: i };
  }
}
/** A name without its namespace. */
const bare = (name) => name.slice(name.lastIndexOf("\\") + 1);

/** The functions a file declares outside a class, as { name, old }; `old` for one marked #[LegacyHook]. */
export function functionsIn(tokens) {
  const out = [];
  let old = false;
  for (let i = 0; i < tokens.length - 1; i++) {
    const token = tokens[i];
    if (token.t !== "w") continue;
    const word = token.v.toLowerCase();
    if (bare(token.v) === "LegacyHook") old = true;
    else if (
      /^(?:class|trait|interface|enum)$/.test(word) &&
      tokens[i + 1].t === "w" &&
      !is(tokens[i - 1], "::")
    ) {
      // on past its body
      while (i < tokens.length && !is(tokens[i], "{")) i++;
      i = closeOf(tokens, i);
      old = false;
    } else if (word === "function") {
      const at = is(tokens[i + 1], "&") ? i + 2 : i + 1;
      if (tokens[at] && tokens[at].t === "w") {
        out.push({ name: tokens[at].v, old });
        old = false;
      }
    }
  }
  return out;
}

/** The constants a file sets to plain words: `const NAME = "x"` and `define("NAME", "x")`. */
export function constantsIn(tokens) {
  const out = [];
  let inClass = "";
  for (let i = 0; i < tokens.length; i++) {
    const [a, b, c, d] = [
      tokens[i],
      tokens[i + 1],
      tokens[i + 2],
      tokens[i + 3],
    ];
    if (a.t !== "w") continue;
    const word = a.v.toLowerCase();
    if (
      (word === "class" || word === "trait" || word === "interface") &&
      b &&
      b.t === "w" &&
      !is(tokens[i - 1], "::")
    )
      inClass = b.v;
    // const NAME = "x", and const string NAME = "x"
    if (word === "const" && b && b.t === "w") {
      const at = is(c, "=") ? i + 1 : is(d, "=") ? i + 2 : -1;
      const value = at < 0 ? null : tokens[at + 2];
      if (value && value.t === "s" && value.open < 0)
        out.push({ of: inClass, name: tokens[at].v, value: value.v });
    }
    // public static $post_type = "x"
    if (
      word === "static" &&
      b &&
      b.t === "v" &&
      is(c, "=") &&
      d &&
      d.t === "s" &&
      d.open < 0
    )
      out.push({ of: inClass, name: `$${b.v}`, value: d.v });
    if (word === "define" && is(b, "(") && !is(tokens[i - 1], "->")) {
      const [name, value] = argumentsAt(tokens, i + 1, 2);
      if (
        name &&
        value &&
        name.length === 1 &&
        value.length === 1 &&
        name[0].t === "s" &&
        value[0].t === "s" &&
        value[0].open < 0
      )
        out.push({ of: "", name: name[0].v, value: value[0].v });
    }
  }
  return out;
}

/**
 * The words an argument stands for. A part only known when it runs is written "*", so "manage_{$type}_columns" is
 * "manage_*_columns". Null when none of it is known.
 */
export function wordsOf(arg, constantOf = () => undefined) {
  if (!arg || !arg.length) return null;
  let out = "";
  let i = 0;
  const unknown = () => {
    if (!out.endsWith("*")) out += "*";
  };
  while (i < arg.length) {
    // one part, up to the next "." that joins two
    let depth = 0;
    let end = i;
    while (end < arg.length && !(depth === 0 && is(arg[end], "."))) {
      if (arg[end].t === "p" && OPEN.has(arg[end].v)) depth++;
      if (arg[end].t === "p" && CLOSE.has(arg[end].v)) depth--;
      end++;
    }
    const part = arg.slice(i, end);
    const [a, b, c] = part;
    if (part.length === 1 && a.t === "s") {
      out +=
        a.open < 0
          ? a.v
          : a.v
              .replace(/\{\$[^{}]*\}|\$\{[^{}]*\}/g, "*")
              .replace(
                /\$[A-Za-z_][A-Za-z0-9_]*(?:->[A-Za-z_][A-Za-z0-9_]*)?/g,
                "*",
              );
    } else if (part.length === 1 && a.t === "w") {
      const value = constantOf("", bare(a.v));
      if (value === undefined) unknown();
      else out += value;
    } else if (
      part.length === 3 &&
      a.t === "w" &&
      is(b, "::") &&
      (c.t === "w" || c.t === "v")
    ) {
      const value = constantOf(bare(a.v), c.t === "v" ? `$${c.v}` : c.v);
      if (value === undefined) unknown();
      else out += value;
    } else unknown();
    i = end + 1;
  }
  return /[^*]/.test(out) ? out : null;
}
