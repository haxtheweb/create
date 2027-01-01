// What stood around the pages of an old site (WordPress widgets, Drupal blocks, Joomla modules and the menus among
// them), from a dump of its database, as records for HAX's regions.
//
// Each reader gives a list of blocks in the order they were shown:
//   { id, title, place, kind?, html?, menu?, pages?, under?, held? }
// `place` is the old theme's name for where it was. `html` is its words, `menu` a list of { label, href, items }, and
// `kind` the ready-made thing it was, for blocks.json. `pages` are the addresses of the only pages it was shown on, and
// `held` why it cannot be brought along: "private" (not for every visitor), "sometimes" (shown by a rule HAX has no
// words for) or "code" (a program).
//
// Security (scanned-plugins-untrusted): serialized values and JSON are read as data. A block that was not for everybody
// never gets into a region, which everybody can read. What is brought over is rebuilt by blueprint's converter, which
// has no scripts, and cleaned once more by HAXcms when it is stored.
import * as fs from "node:fs";
import * as path from "node:path";
import { convertBody, slugOf } from "../../blueprint/convert.js";
import { parseHtml, selectOne, textOf } from "../../blueprint/html.js";
import { menusFor, placeFor } from "../theme.js";
import { readRows, unserialize } from "../dump.js";

const BLOCKS = JSON.parse(
  fs.readFileSync(path.join(__dirname, "..", "blocks.json"), "utf8"),
);
const MOST_BLOCKS = 200;
const MOST_LINKS = 300;
const MOST_PAGES = 12;
const isObject = (v) =>
  v !== null && typeof v === "object" && !Array.isArray(v);
const entriesOf = (v) => (v && typeof v === "object" ? Object.entries(v) : []);
const valuesOf = (v) => entriesOf(v).map(([, x]) => x);
const json = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};
const escape = (s) =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
/** The words of some markup, on one line. */
const wordsOf = (html) =>
  textOf(parseHtml(String(html ?? "")))
    .replace(/\s+/g, " ")
    .trim();

const BLOCK_TAG =
  /<(?:p|div|ul|ol|table|h[1-6]|section|figure|blockquote|form|pre|address|hr|nav|article|aside|header|footer|dl|details)\b/i;
/** Words typed with empty lines between them, as the old sites did to them when they were shown. */
function withParagraphs(text) {
  const said = String(text ?? "").replace(/\r\n?/g, "\n");
  return said
    .split("\n\n")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) =>
      BLOCK_TAG.test(part) ? part : `<p>${part.replaceAll("\n", "<br>")}</p>`,
    )
    .join("\n");
}

// ---- menus ----

/** A flat list of { id, parent, label, href, order } as levels of { label, href, items }. */
function levelsOf(flat) {
  const all = flat.slice(0, MOST_LINKS).map((x) => ({ ...x, items: [] }));
  const by = new Map(all.map((x) => [String(x.id), x]));
  const top = [];
  for (const x of [...all].sort((a, b) => a.order - b.order)) {
    const over = by.get(String(x.parent ?? ""));
    // a loop leads nowhere
    let y = over;
    for (let i = 0; y && y !== x && i < 20; i++)
      y = by.get(String(y.parent ?? ""));
    if (over && over !== x && y !== x) over.items.push(x);
    else top.push(x);
  }
  return top;
}
/** A menu as a list. `linkFor` gives the address a link should have, or nothing for one that leads nowhere. */
function listFor(items, linkFor, depth = 0) {
  if (!items.length || depth > 4) return "";
  return `<ul>${items
    .map((x) => {
      const href = x.href ? linkFor(x.href) : "";
      return `<li>${href ? `<a href="${escape(href)}">${escape(x.label)}</a>` : escape(x.label)}${listFor(x.items, linkFor, depth + 1)}</li>`;
    })
    .join("")}</ul>`;
}

// ---- WordPress ----

/**
 * Block markup without its comments, with what WordPress only makes when a page is shown taken out: { html, made }, `made`
 * being the names of those blocks.
 */
function withoutBlocks(text, navigation = () => "") {
  const made = [];
  const said = (comment) => {
    const words = comment.trim();
    const closes = words.startsWith("/wp:");
    if (closes || !words.startsWith("wp:")) return "";
    const alone = words.endsWith("/");
    const space = words.search(/\s/);
    const name = (space < 0 ? words : words.slice(0, space)).slice(3);
    const own = name.replace(/^core\//, "").replace(/\/$/, "");
    const more = space < 0 ? "" : words.slice(space);
    const o = json((alone ? more.slice(0, -1) : more).trim() || "{}") || {};
    if (own === "social-link" && typeof o.url === "string")
      return `<li><a href="${escape(o.url)}">${escape(o.label || named(o.service))}</a></li>`;
    if (own === "navigation" && o.ref) {
      const list = navigation(String(o.ref));
      if (list) return list;
    }
    if (own === "navigation-link" || own === "navigation-submenu")
      return o.label
        ? `<p><a href="${escape(o.url)}">${escape(wordsOf(o.label))}</a></p>`
        : "";
    // a block that is one comment is drawn by a program; one around markup is that markup, unless it is a program's too
    if (
      (alone || Object.hasOwn(BLOCKS.wordpress, own)) &&
      !(own === "navigation" && !alone) &&
      !["spacer", "separator", "more"].includes(own)
    )
      made.push(own);
    return "";
  };
  const html = String(text ?? "")
    .split("<!--")
    .map((part, i) => {
      const end = i ? part.indexOf("-->") : -1;
      return end < 0 ? part : said(part.slice(0, end)) + part.slice(end + 3);
    })
    .join("");
  return { html, made };
}
const named = (word) => {
  const s = String(word ?? "").replace(/[-_]+/g, " ");
  return s.charAt(0).toUpperCase() + s.slice(1);
};
const SHORTCODE = /\[\/?([a-z][a-z0-9]*(?:[-_][a-z0-9]+)*)(\s[^[\]]*)?\]/gi;
/** Words without [shortcodes], which are programs: a name in brackets is one when it is more than a plain word. */
function withoutCodes(html) {
  const made = [];
  const out = html.replace(SHORTCODE, (all, name, rest) => {
    if (!/[-_]/.test(name) && !/=/.test(rest || "")) return all;
    if (!all.startsWith("[/")) made.push(name.toLowerCase());
    return "";
  });
  // Joomla's own, {loadposition right}
  return {
    html: out.replace(/\{load(?:position|module\w*)\b[^{}]*\}/gi, () => {
      made.push("modules");
      return "";
    }),
    made,
  };
}

async function fromWordPress({ file, tables, prefix, themes }) {
  const options = new Map();
  const posts = new Map();
  const meta = new Map();
  const terms = new Map();
  const inTerm = new Map();
  const t = (name) => prefix + name;
  await readRows(
    file,
    tables,
    new Set(
      [
        "options",
        "posts",
        "postmeta",
        "terms",
        "term_taxonomy",
        "term_relationships",
      ].map(t),
    ),
    (table, row) => {
      const name = table.slice(prefix.length);
      if (name === "options") {
        const key = String(row.option_name);
        if (
          /^(?:sidebars_widgets|widget_.+|theme_mods_.+|stylesheet|template|home|siteurl|permalink_structure|category_base|tag_base|page_on_front|show_on_front)$/.test(
            key,
          )
        )
          options.set(key, row.option_value);
      } else if (name === "posts") {
        const kept = /^(?:wp_navigation|wp_template_part|nav_menu_item)$/.test(
          row.post_type,
        );
        posts.set(String(row.ID), {
          id: String(row.ID),
          type: row.post_type,
          status: row.post_status,
          name: row.post_name,
          parent: String(row.post_parent || 0),
          title: row.post_title,
          date: String(row.post_date || ""),
          order: Number(row.menu_order) || 0,
          ...(kept ? { content: row.post_content } : {}),
        });
      } else if (name === "postmeta") {
        if (!/^_menu_item_/.test(row.meta_key)) return;
        const id = String(row.post_id);
        if (!meta.has(id)) meta.set(id, {});
        meta.get(id)[row.meta_key.slice("_menu_item_".length)] = row.meta_value;
      } else if (name === "terms")
        terms.set(String(row.term_id), {
          ...(terms.get(String(row.term_id)) || {}),
          name: row.name,
          slug: row.slug,
        });
      else if (name === "term_taxonomy")
        terms.set(String(row.term_id), {
          ...(terms.get(String(row.term_id)) || {}),
          kind: row.taxonomy,
          group: String(row.term_taxonomy_id),
          parent: String(row.parent || 0),
        });
      else {
        const g = String(row.term_taxonomy_id);
        if (!inTerm.has(g)) inTerm.set(g, new Set());
        inTerm.get(g).add(String(row.object_id));
      }
    },
  );
  const option = (name) => {
    const v = options.get(name);
    return v === undefined ? undefined : unserialize(v) ?? v;
  };
  const address = [options.get("home"), options.get("siteurl")].find((x) =>
    /^https?:\/\//.test(x || ""),
  );
  const root = address ? new URL(address).pathname.replace(/\/$/, "") : "";
  const shape = options.get("permalink_structure") || "";
  const pathOf = (id) => {
    const p = posts.get(String(id));
    if (!p) return "";
    if (
      p.type === "page" &&
      options.get("show_on_front") === "page" &&
      String(options.get("page_on_front")) === p.id
    )
      return `${root}/`;
    if (!shape) return `${root}/?p=${p.id}`;
    if (p.type !== "post") {
      const names = [p.name];
      for (
        let up = posts.get(p.parent), i = 0;
        up && i < 20;
        up = posts.get(up.parent), i++
      )
        names.unshift(up.name);
      return `${root}/${p.type === "page" ? "" : `${p.type}/`}${names.join("/")}/`;
    }
    const [y, m, d] = p.date.slice(0, 10).split("-");
    const parts = {
      year: y,
      monthnum: m,
      day: d,
      postname: p.name,
      post_id: p.id,
    };
    return root + shape.replace(/%(\w+)%/g, (_, k) => parts[k] ?? k);
  };
  const termPath = (id) => {
    const x = terms.get(String(id));
    if (!x) return "";
    const base =
      x.kind === "category"
        ? options.get("category_base") || "category"
        : x.kind === "post_tag"
          ? options.get("tag_base") || "tag"
          : x.kind;
    const names = [x.slug];
    for (
      let up = terms.get(x.parent), i = 0;
      up && up.slug && i < 20;
      up = terms.get(up.parent), i++
    )
      names.unshift(up.slug);
    return `${root}/${base}/${names.join("/")}/`;
  };
  const menuOf = (term) => {
    const x = terms.get(String(term));
    if (!x || x.kind !== "nav_menu") return null;
    const flat = [];
    for (const id of inTerm.get(x.group) || []) {
      const p = posts.get(id);
      const m = meta.get(id) || {};
      if (!p || p.status !== "publish") continue;
      const isPost = m.type === "post_type";
      const to = isPost ? posts.get(String(m.object_id)) : null;
      // a link to a page only some could open says that there is one
      if (isPost && (!to || to.status !== "publish")) continue;
      const label =
        p.title ||
        (to
          ? to.title
          : m.type === "taxonomy"
            ? (terms.get(String(m.object_id)) || {}).name
            : "");
      if (!label) continue;
      flat.push({
        id,
        parent: m.menu_item_parent,
        label: wordsOf(label),
        order: p.order,
        href: isPost
          ? pathOf(m.object_id)
          : m.type === "taxonomy"
            ? termPath(m.object_id)
            : m.url === "#"
              ? ""
              : m.url,
      });
    }
    return levelsOf(flat);
  };
  const navigation = (ref) => {
    const p = posts.get(ref);
    if (!p || p.type !== "wp_navigation" || p.status !== "publish") return "";
    return withoutBlocks(p.content).html;
  };
  const stylesheet = String(options.get("stylesheet") || "");
  const theme = themes([stylesheet, String(options.get("template") || "")]);
  const mods = option(`theme_mods_${stylesheet}`);
  const blocks = [];
  const spot = (id) =>
    (theme && theme.regions.find((r) => r.id === id)) || { id };
  // what only shows by a rule of a plugin
  const ruled = (o) =>
    ["conditions", "widget_logic", "extended_widget_opts"].some((k) =>
      valuesOf(o[k]).some((v) => v && valuesOf(v).length),
    ) || Boolean(typeof o.widget_logic === "string" && o.widget_logic.trim());
  for (const [place, list] of entriesOf(option("sidebars_widgets"))) {
    if (
      /^(?:wp_inactive_widgets|array_version|orphaned_widgets.*)$/.test(place)
    )
      continue;
    for (const id of valuesOf(list)) {
      const at = String(id).lastIndexOf("-");
      const kind = String(id).slice(0, at);
      const o = (option(`widget_${kind}`) || {})[String(id).slice(at + 1)];
      if (at < 1 || !isObject(o)) continue;
      const b = { id: String(id), title: wordsOf(o.title), place: spot(place) };
      if (ruled(o)) b.held = "sometimes";
      if (kind === "block") {
        const { html, made } = withoutBlocks(o.content, navigation);
        Object.assign(b, { html, made });
      } else if (kind === "text")
        b.html = o.filter === false ? o.text : withParagraphs(o.text);
      else if (kind === "custom_html") b.html = o.content;
      else if (kind === "nav_menu") b.menu = menuOf(o.nav_menu) || [];
      else if (kind === "media_image" && o.url) {
        const img = `<img src="${escape(o.url)}" alt="${escape(o.alt)}">`;
        b.html = `${o.link_url ? `<a href="${escape(o.link_url)}">${img}</a>` : img}${o.caption ? `<p>${escape(wordsOf(o.caption))}</p>` : ""}`;
      } else b.kind = kind.replaceAll("_", "-");
      blocks.push(b);
    }
  }
  // menus that are not in a widget but in a place the theme has for one
  const assigned = entriesOf(isObject(mods) ? mods.nav_menu_locations : null);
  const spots = theme
    ? theme.menus
    : menusFor(assigned.map(([id]) => ({ id, title: "" })));
  for (const [id, term] of assigned) {
    const goes = spots.find((m) => m.id === id);
    const menu = goes && menuOf(term);
    if (menu && menu.length)
      blocks.push({
        id: `menu-${id}`,
        title: "",
        name: (terms.get(String(term)) || {}).name,
        place: { id, title: goes.title, goes },
        menu,
      });
  }
  // the parts of a block theme that somebody changed
  for (const p of posts.values()) {
    if (p.type !== "wp_template_part" || p.status !== "publish") continue;
    const groups = [...inTerm].filter(([, ids]) => ids.has(p.id));
    const kinds = groups.map(
      ([g]) => [...terms.values()].find((x) => x.group === g) || {},
    );
    const of = kinds.find((k) => k.kind === "wp_theme");
    if (of && of.slug !== stylesheet) continue;
    const area = (kinds.find((k) => k.kind === "wp_template_part_area") || {})
      .slug;
    if (area !== "footer" && area !== "sidebar") continue;
    const { html, made } = withoutBlocks(p.content, navigation);
    blocks.push({
      id: `part-${p.name}`,
      title: "",
      name: p.title,
      place: { id: area, place: area === "footer" ? "footer" : "aside" },
      html,
      made,
    });
  }
  return { platform: "wordpress", address, theme, slug: stylesheet, blocks };
}

// ---- Drupal ----

/** The pages of a block's rule: { pages } or { held }, from lines such as /about, /news/* and <front>. */
function pagesFrom(lines, except) {
  const pages = String(lines ?? "")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  if (!pages.length) return {};
  if (except || pages.length > MOST_PAGES) return { held: "sometimes" };
  if (pages.some((p) => p.replace(/\/\*$/, "").includes("*")))
    return { held: "sometimes" };
  return {
    pages: pages.map((p) => {
      const under = p.endsWith("/*");
      const at = under ? p.slice(0, -2) : p;
      return {
        path: at === "<front>" ? "/" : at.startsWith("/") ? at : `/${at}`,
        ...(under ? { under } : {}),
      };
    }),
  };
}
async function fromDrupal({ file, tables, prefix, themes }) {
  const t = (name) => prefix + name;
  const seven = !tables.has(t("config"));
  const config = new Map();
  const rows = {};
  const names = seven
    ? [
        "variable",
        "block",
        "block_custom",
        "block_role",
        "menu_links",
        "url_alias",
      ]
    : [
        "config",
        "block_content",
        "block_content_field_data",
        "block_content__body",
        "menu_tree",
        "path_alias",
      ];
  for (const n of names) rows[n] = [];
  await readRows(file, tables, new Set(names.map(t)), (table, row) => {
    const name = table.slice(prefix.length);
    if (name === "config") {
      // other collections are translations and overrides
      if (
        !row.collection &&
        /^(?:system\.(?:site|theme)|block\.block\.)/.test(row.name)
      )
        config.set(row.name, unserialize(row.data) || {});
    } else if (name === "variable") {
      if (["theme_default", "site_frontpage"].includes(row.name))
        config.set(row.name, unserialize(row.value));
    } else if (name !== "menu_links" || Number(row.hidden) === 0)
      rows[name].push(row);
  });
  const aliases = new Map();
  for (const r of [...(rows.path_alias || []), ...(rows.url_alias || [])]) {
    if (r.status !== undefined && Number(r.status) === 0) continue;
    const slash = (x) => `/${String(x ?? "").replace(/^\/+/, "")}`;
    aliases.set(slash(r.path ?? r.source), slash(r.alias));
  }
  const front = seven
    ? `/${config.get("site_frontpage") || "node"}`
    : ((config.get("system.site") || {}).page || {}).front || "/node";
  const pathOf = (p) =>
    !p || !p.startsWith("/") ? p : p === front ? "/" : aliases.get(p) || p;
  const slug = String(
    (seven
      ? config.get("theme_default")
      : (config.get("system.theme") || {}).default) || (seven ? "bartik" : ""),
  );
  const theme = themes([slug]);
  const spot = (id) =>
    (theme && theme.regions.find((r) => r.id === id)) || { id };
  const aliased = (rule) =>
    rule.pages
      ? { pages: rule.pages.map((p) => ({ ...p, path: pathOf(p.path) })) }
      : rule;
  const menuOf = (name) =>
    levelsOf(
      seven
        ? rows.menu_links
            .filter((r) => r.menu_name === name)
            .map((r) => ({
              id: r.mlid,
              parent: r.plid,
              label: String(r.link_title ?? ""),
              order: Number(r.weight) || 0,
              href: /^\w+:/.test(r.link_path)
                ? r.link_path
                : pathOf(
                    r.link_path === "<front>" ? "/" : `/${r.link_path || ""}`,
                  ),
            }))
        : rows.menu_tree
            .filter((r) => r.menu_name === name && Number(r.enabled) === 1)
            .map((r) => {
              const own = unserialize(r.title);
              return {
                id: r.id,
                parent: r.parent,
                label: typeof own === "string" ? own : "",
                order: Number(r.weight) || 0,
                href: pathOf(
                  r.url ||
                    (r.route_name === "<front>"
                      ? "/"
                      : /^entity\.(\w+)\.canonical$/.test(r.route_name || "")
                        ? `/${r.route_name.split(".")[1]}/${String(r.route_param_key || "").split("=")[1] || ""}`
                        : ""),
                ),
              };
            }),
    ).filter((x) => x.label);

  const blocks = [];
  if (seven) {
    const roles = new Map();
    for (const r of rows.block_role) {
      const key = `${r.module}:${r.delta}`;
      roles.set(key, [...(roles.get(key) || []), String(r.rid)]);
    }
    const own = new Map(rows.block_custom.map((r) => [String(r.bid), r]));
    for (const r of rows.block
      .filter(
        (x) => x.theme === slug && Number(x.status) === 1 && x.region !== "-1",
      )
      .sort((a, b) => a.weight - b.weight)) {
      const id = `${r.module}-${r.delta}`;
      const only = roles.get(`${r.module}:${r.delta}`);
      const b = {
        id,
        title: r.title === "<none>" ? "" : wordsOf(r.title),
        place: spot(r.region),
        weight: Number(r.weight) || 0,
        // 0: everywhere but there, 1: only there, 2: a program decides
        ...(Number(r.visibility) === 2
          ? { held: "sometimes" }
          : aliased(pagesFrom(r.pages, Number(r.visibility) === 0))),
      };
      // role 1 is a visitor who is not signed in
      if (only && !only.includes("1")) b.held = "private";
      const c = r.module === "block" && own.get(String(r.delta));
      if (c) {
        b.name = c.info;
        if (c.format === "php_code") b.held = b.held || "code";
        else b.html = withParagraphs(c.body);
      } else if (
        r.module === "menu" ||
        (r.module === "system" &&
          /^(?:navigation|management|user-menu|main-menu)$/.test(r.delta))
      ) {
        b.menuName = r.delta;
        b.menu = menuOf(r.delta);
      } else b.kind = id.replaceAll("_", "-");
      blocks.push(b);
    }
  } else {
    const uuids = new Map(
      rows.block_content.map((r) => [String(r.uuid), String(r.id)]),
    );
    const info = new Map(
      rows.block_content_field_data
        .filter((r) => Number(r.default_langcode ?? 1) === 1)
        .map((r) => [String(r.id), r]),
    );
    const bodies = new Map();
    for (const r of rows.block_content__body)
      if (Number(r.deleted) === 0 && !bodies.has(String(r.entity_id)))
        bodies.set(String(r.entity_id), r);
    for (const r of [...config]
      .filter(([k, v]) => k.startsWith("block.block.") && v.theme === slug)
      .map(([, v]) => v)
      .filter((v) => v.status && v.region)
      .sort((a, b) => a.weight - b.weight)) {
      const plugin = String(r.plugin || "");
      const settings = isObject(r.settings) ? r.settings : {};
      const shown = settings.label_display === "visible";
      const b = {
        id: String(r.id),
        title: shown ? wordsOf(settings.label) : "",
        name: wordsOf(settings.label),
        place: spot(r.region),
        weight: Number(r.weight) || 0,
      };
      for (const [id, rule] of entriesOf(r.visibility)) {
        if (!isObject(rule)) continue;
        if (id === "request_path")
          Object.assign(b, aliased(pagesFrom(rule.pages, rule.negate)));
        else if (id === "user_role") {
          const named = valuesOf(rule.roles);
          if (
            named.length &&
            named.includes("anonymous") === Boolean(rule.negate)
          )
            b.held = "private";
        } else b.held = b.held || "sometimes";
      }
      const [base, rest] = [
        plugin.slice(0, plugin.indexOf(":") + 1),
        plugin.slice(plugin.indexOf(":") + 1),
      ];
      if (base === "block_content:") {
        const id = uuids.get(rest);
        const body = bodies.get(id);
        const said = info.get(id);
        if (said && Number(said.status ?? 1) === 0) continue;
        if (said) b.name = said.info;
        if (body && body.body_format === "php_code") b.held = b.held || "code";
        else if (body) b.html = withParagraphs(body.body_value);
        else b.kind = "block-content";
      } else if (base === "system_menu_block:" || base === "menu_block:") {
        b.menuName = rest;
        b.menu = menuOf(rest);
      } else b.kind = plugin.replace(/[_:.]+/g, "-");
      blocks.push(b);
    }
  }
  // the site's own menu, and the ones only for people who are signed in
  for (const b of blocks)
    if (b.menuName) {
      if (/^main(?:-menu)?$/.test(b.menuName)) b.main = true;
      if (
        /^(?:account|user-menu|admin|management|tools|navigation)$/.test(
          b.menuName,
        )
      ) {
        b.kind = "user-login";
        delete b.menu;
      }
    }
  return { platform: "drupal", theme, slug, blocks, pathOf };
}

// ---- Joomla ----

async function fromJoomla({ file, tables, prefix, themes, now }) {
  const rows = { modules: [], modules_menu: [], menu: [], template_styles: [] };
  await readRows(
    file,
    tables,
    new Set(Object.keys(rows).map((n) => prefix + n)),
    (table, row) => rows[table.slice(prefix.length)].push(row),
  );
  const items = rows.menu.filter(
    (r) => Number(r.client_id) === 0 && Number(r.published) === 1,
  );
  const byId = new Map(items.map((r) => [String(r.id), r]));
  const home = items.find((r) => Number(r.home) === 1);
  const pathOf = (r) =>
    !r
      ? ""
      : r.type === "url"
        ? r.link === "#"
          ? ""
          : r.link
        : r.type === "alias"
          ? pathOf(byId.get(String((json(r.params) || {}).aliasoptions)))
          : r.type === "separator" || r.type === "heading"
            ? ""
            : Number(r.home) === 1
              ? "/"
              : `/${r.path}`;
  const style = rows.template_styles.find(
    (r) => Number(r.client_id) === 0 && String(r.home) === "1",
  );
  const slug = String((style || {}).template || "");
  const theme = themes([slug]);
  const on = new Map();
  for (const r of rows.modules_menu) {
    const id = String(r.moduleid);
    on.set(id, [...(on.get(id) || []), Number(r.menuid)]);
  }
  const moment = (v) => {
    const time = Date.parse(`${String(v ?? "").replace(" ", "T")}Z`);
    return time > 0 ? time : null;
  };
  const blocks = [];
  for (const r of rows.modules
    .filter((x) => Number(x.client_id) === 0 && Number(x.published) === 1)
    .filter((x) => x.position)
    .filter(
      (x) =>
        !(moment(x.publish_up) > now) &&
        !(moment(x.publish_down) && moment(x.publish_down) < now),
    )
    .sort((a, b) => a.ordering - b.ordering)) {
    const id = String(r.id);
    const params = json(r.params) || {};
    const kind = String(r.module).replace(/^mod_/, "").replaceAll("_", "-");
    const b = {
      id,
      title: Number(r.showtitle) === 1 ? wordsOf(r.title) : "",
      name: wordsOf(r.title),
      place: (theme && theme.regions.find((x) => x.id === r.position)) || {
        id: r.position,
      },
    };
    const where = on.get(id) || [];
    // on no page at all
    if (!where.length) continue;
    if (!where.includes(0)) {
      const pages = where
        .filter((x) => x > 0)
        .map((x) => pathOf(byId.get(String(x))))
        .filter((x) => x.startsWith("/"));
      if (
        where.some((x) => x < 0) ||
        !pages.length ||
        pages.length > MOST_PAGES
      )
        b.held = "sometimes";
      else b.pages = pages.map((path) => ({ path }));
    }
    if (r.language && r.language !== "*") b.held = "sometimes";
    // 1 is the level every visitor has
    if (Number(r.access) !== 1) b.held = "private";
    if (kind === "custom") b.html = r.content;
    else if (kind === "menu") {
      const type = params.menutype;
      b.main = Boolean(home) && home.menutype === type;
      b.menu = levelsOf(
        items
          .filter((x) => x.menutype === type && Number(x.access) === 1)
          .map((x) => ({
            id: x.id,
            parent: x.parent_id,
            label: String(x.title ?? ""),
            order: Number(x.lft) || 0,
            href: pathOf(x),
          })),
      );
    } else b.kind = kind;
    blocks.push(b);
  }
  return { platform: "joomla", theme, slug, blocks };
}

const READERS = {
  wordpress: fromWordPress,
  drupal: fromDrupal,
  joomla: fromJoomla,
};
/** Platforms whose blocks can be read. */
export const REGION_PLATFORMS = Object.keys(READERS);

// ---- what each becomes ----

/** What HAX has for a ready-made block, or null. */
function readyMade(platform, kind) {
  const all = BLOCKS[platform];
  const found = Object.keys(all)
    .filter((k) =>
      k.endsWith("*") ? kind.startsWith(k.slice(0, -1)) : k === kind,
    )
    .sort((a, b) => b.length - a.length)[0];
  return found ? all[found] : null;
}
// the region nearest to a part every theme has, for a block that stood beside it
const BESIDE = {
  header: "header",
  menu: "header",
  title: "header",
  search: "header",
  breadcrumb: "contentTop",
};
/** The region a block goes to, or "". `main` is where the page itself is among the blocks around it. */
function regionFor(block, main) {
  const { goes, ...place } = block.place;
  const to = (goes || placeFor({ title: "", ...place })).to || "";
  if (to.startsWith("region:")) return to.slice(7);
  const part = to.startsWith("part:") ? to.slice(5) : "";
  if (part === "content")
    return main !== undefined && block.weight < main
      ? "contentTop"
      : "contentBottom";
  return BESIDE[part] || "";
}
const safeId = (id) =>
  String(id)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 80);

const NOWHERE = "https://old-site.invalid";
/**
 * Read the blocks of an old site and answer each. `themes(slugs)` gives the scanned theme of one of these names, or null;
 * `items` are the pages of the HAX site they go to (site.json's), `from` the old site's address.
 * Returns { platform, slug, theme, address, records, done, left, unlinked }: region records, what HAX does itself, what is
 * left for a person with why, and links to pages that are not in the site.
 */
export async function regionsFrom(at, { themes, items, from, now }) {
  const read = await READERS[at.platform]({
    ...at,
    themes,
    now: now ?? Date.now(),
  });
  const address = from || read.address || "";
  const base = address ? new URL(address).href : `${NOWHERE}/`;
  const host = new URL(base).host.replace(/^www\./, "");
  const root = new URL(base).pathname.replace(/\/$/, "");
  // an old page is the one that kept its address, or the only one whose address ends the same
  const pages = (items || []).filter((i) => i && typeof i.slug === "string");
  const bySlug = new Map(pages.map((i) => [i.slug, i]));
  const byEnd = new Map();
  for (const i of pages) {
    const end = i.slug.split("/").pop();
    byEnd.set(end, byEnd.has(end) ? null : i);
  }
  const pageAt = (href) => {
    // no site to look in yet
    if (!items) return { slug: "", id: null };
    let url;
    try {
      url = new URL(href, base);
    } catch {
      return null;
    }
    if (url.host.replace(/^www\./, "") !== host || url.search) return null;
    if (root && url.pathname.startsWith(root))
      url.pathname = url.pathname.slice(root.length) || "/";
    if (url.pathname === "/") return bySlug.get("home") || pages[0] || null;
    const slug = slugOf(url.href);
    return bySlug.get(slug) || byEnd.get(slug.split("/").pop()) || null;
  };
  const unlinked = new Set();
  // /node/12 is a page that has a name
  const renamed = read.pathOf || ((x) => x);
  const linkTo = (given) => {
    const href = renamed(given);
    if (/^(?:#|mailto:|tel:|sms:)/i.test(href)) return "";
    const page = items && pageAt(href);
    const hash = href.indexOf("#");
    if (page) return page.slug + (hash >= 0 ? href.slice(hash) : "");
    try {
      const url = new URL(href, base);
      if (url.host.replace(/^www\./, "") === host)
        unlinked.add(url.pathname + url.search);
    } catch {
      // not an address
    }
    return "";
  };
  const absolute = (href) => {
    try {
      const url = new URL(renamed(href), base);
      return /^(?:https?|mailto|tel|sms):$/.test(url.protocol) ? url.href : "";
    } catch {
      return "";
    }
  };
  const contentOf = (block) => {
    const title = block.title ? `<h2>${escape(block.title)}</h2>` : "";
    if (block.menu)
      return `${title}${title ? "\n" : ""}${listFor(block.menu, (href) => linkTo(href) || absolute(href))}`;
    const page = parseHtml(
      `<html><body><div id="block">${title}${block.html}</div></body></html>`,
    );
    return convertBody(selectOne(page, "#block"), new Set(), {
      scheme: { names: [] },
      answers: {},
      url: base,
      title: "",
      altFor: () => "",
      linkTo,
    }).html;
  };
  const records = [];
  const done = [];
  const left = [];
  const order = {};
  const main = (
    read.blocks.find((b) => /^system-main/.test(b.kind || "")) || {}
  ).weight;
  const used = new Set();
  for (const block of read.blocks.slice(0, MOST_BLOCKS)) {
    const name =
      block.title ||
      block.name ||
      block.kind ||
      (block.html && [...wordsOf(block.html)].slice(0, 40).join("").trim()) ||
      block.place.title ||
      block.place.id;
    const was = { name, place: block.place.title || block.place.id };
    if (block.kind) {
      const ready = readyMade(read.platform, block.kind);
      if (ready && ready.do !== "review")
        done.push({ ...was, ...(ready.to ? { to: ready.to } : {}) });
      else
        left.push({ ...was, why: "made", ...(ready ? { to: ready.to } : {}) });
      continue;
    }
    const isMain =
      block.main || (block.place.goes && block.place.goes.to === "part:menu");
    if (block.menu && isMain) {
      done.push({ ...was, to: "part:menu" });
      continue;
    }
    if (block.held) {
      left.push({ ...was, why: block.held });
      continue;
    }
    if (block.html !== undefined) {
      const { html, made } = withoutCodes(String(block.html ?? ""));
      block.html = html;
      block.made = [...(block.made || []), ...made];
    }
    const region = regionFor(block, main);
    const html = block.menu && !block.menu.length ? "" : contentOf(block);
    // a heading over something a program made says nothing without it
    const words = wordsOf(
      html.replace(/<h[1-6](?:\s[^>]*)?>[^<]*<\/h[1-6]>/g, ""),
    );
    const some =
      words || /<(?:media-image|img|video-player|iframe)\b/.test(html);
    for (const kind of new Set(block.made || [])) {
      const ready = readyMade(read.platform, kind);
      const all = { ...was, name: some ? `${name}: ${kind}` : name };
      if (ready && ready.do !== "review") done.push({ ...all, to: ready.to });
      else
        left.push({ ...all, why: "made", ...(ready ? { to: ready.to } : {}) });
    }
    if (!some) {
      if (!(block.made || []).length) left.push({ ...was, why: "empty" });
      continue;
    }
    if (!region) {
      left.push({ ...was, why: "place" });
      continue;
    }
    // one record is for every page, for one, or for one and all under it
    const at = block.pages
      ? block.pages.map((p) => ({ ...p, page: pageAt(p.path) }))
      : [null];
    const missing = at.filter((p) => p && !p.page);
    if (missing.length)
      left.push({
        ...was,
        why: "pages",
        pages: missing.map((p) => p.path),
      });
    at.filter((p) => !p || p.page).forEach((p, i) => {
      let id = `port-${read.platform}-${safeId(block.id)}${i ? `-${i + 1}` : ""}`;
      while (used.has(id)) id += "-x";
      used.add(id);
      order[region] = (order[region] ?? -1) + 1;
      records.push({
        id,
        title: [...String(name)].slice(0, 120).join(""),
        order: order[region],
        metadata: {
          region,
          visibility: !p ? "everywhere" : p.under ? "pageAndChildren" : "page",
          page: p ? p.page.id : null,
        },
        content: html.replaceAll(`${NOWHERE}/`, "/"),
        was,
      });
    });
  }
  return {
    platform: read.platform,
    slug: read.slug,
    theme: read.theme ? read.theme.name : null,
    address,
    records,
    done,
    left,
    unlinked: [...unlinked],
  };
}
