---
name: hax-site-building
description: >
  Build and maintain HAXcms sites with proper structure, themes, and JSON Outline Schema.
  Use when creating a new HAXsite, editing site.json, managing page content, or modifying themes
  in the HAXcms ecosystem. Use when the user says "create a site", "add pages", "edit site.json",
  or references HAXcms site structure.
version: 1.3.0
license: Apache-2.0
metadata:
  author: haxtheweb
  tags: [hax, haxcms, site, json-outline-schema, theme, jos]
  source: create
---

# HAX Site Building

Build and maintain HAXcms sites with proper structure, themes, and JSON Outline Schema.

## When to Use

- Creating a new HAXsite for testing or production
- Editing `site.json` structure or metadata
- Adding or modifying pages in the `pages/` directory
- Managing static assets in the `files/` directory
- Customizing HAXcms themes that inherit from HAXCMSLitElement
- Importing content from external sources (WordPress, Notion, HTML, etc.)

## How It Works

1. **Scaffold**: Always use `hax site mysite --y` instead of manual creation. Do not create site directories or files manually.
2. **Structure**: Keep all documentation in `docs/`, all files in `files/`, and all page HTML in `pages/`. Maintain `site.json` in JSON Outline Schema format.
3. **Metadata**: Ensure `metadata.site.name` aligns exactly with the folder name. Do not modify it to anything else. (PRAW Rule `rHQ7lLRZmZlnFveLrWslUN`)
4. **Routes**: Do not create pages or routes using the `x/` prefix — it is reserved for internal HAXcms paths (`x/displays/search`, `x/displays/tags`, `x/manifest`). (PRAW Rule `Q4D9hL9sFNORlMPt1z2ZEb`)
5. **Content**: Use HAX-capable web components for rich content. Apply DDD attributes for consistent spacing and typography. Include engaging visual elements (videos, tables, interactive components).
6. **Theme**: Use HAXCMSLitElement for custom theme components. Apply DDD design tokens consistently. Run `yarn run build` after theme changes.
7. **Import**: Use supported import methods (`pressbooksToSite`, `htmlToSite`, `notionToSite`, etc.) via `hax site --import-site <url> --import-structure <method>`. Documents are file imports: `hax site --import-site ./course.odt` picks the importer from the extension (.docx, .odt, .pdf, .pptx, .odp, .xlsx, .xls, .ods, .md, .markdown, .txt); `--import-structure` (`docxToSite`, `odtToSite`, `pdfToSite`, `pptxToSite`, `odpToSite`, `xlsxToSite`, `odsToSite`, `mdToSite`) can name it.

## Page creation (critical)

Always create pages through the `hax` CLI, never by manually creating page directories or hand-editing `site.json`. Manual page creation bypasses the CLI's page-id generation, slug/location management, and atomic `site.json` updates, which corrupts the JSON Outline Schema structure and breaks the site in production. The CLI owns page structure; you only own page content.

As an agent, add `--agent` to every `hax site` command below (or set `HAX_ACTOR=agent`) so the site's history records your changes as agent changes instead of a person's.

Two supported CLI paths, run from inside the site directory:

- Single page: `hax site node:add --title="<title>" --slug="<slug>" --parent=<parent-id-or-slug> --content=<file, URL or HTML> --description=<text> --tags=<a,b> --y --no-i`. Without `--order` the page is appended after its siblings. The output includes the new item id; add `--output-format json` to get the page (`id`, `title`, `slug`, `parent`, `order`, `changed`) as JSON on stdout. Don't use `--format json` for that here: on `node:add` / `node:edit` `--format` is the content format (legacy), so give the content's format with `--content-format`.
- Update an existing page: `hax site node:edit --item-id=<id-or-slug> --title="<title>" --content=<file, URL or HTML> --y --no-i` (`--output-format json` reports the page's `id`, `title` and the fields `changed`). See "Editing pages" below.
- Delete a page: `hax site node:delete --item-id=<id-or-slug> --y --no-i` (`--y` skips the confirmation).
- Bulk (preferred for a whole program): build a JOS items array (one object per page with `title`, `slug`, `parent`, `indent`, `order`, `metadata`, and `content`), then run `hax site site:items-import --items-import <items.json> --y --no-i`. The import remaps parent references to the newly generated ids automatically. Add `--keep-ids` to keep each item's own id when the site doesn't use it yet, so running the same import again gives the same pages. Imported sibling orders are renumbered 0..n-1, the same as every later page operation.

How `--content` is read (the same for `node:add` and `node:edit`), checked in this order:

1. A value that starts with `http://` or `https://` is a URL. The page at that URL is fetched (private, loopback and metadata addresses are refused) and its body is the content.
2. Otherwise, a value that is not empty, has no line break, is shorter than 4096 characters and names a file that exists (relative to the folder you run `hax` from) is a file path. The file is read. Without `--content-format`, its extension picks the format: `.md` or `.markdown` is Markdown, `.json` is JSON, `.yaml` or `.yml` is YAML, anything else is HTML.
3. Anything else is inline content: HTML, or Markdown/JSON/YAML when `--content-format` says so.

This can be ambiguous, and there is no flag that forces inline content:

- Inline text that starts with `http://` or `https://` is always fetched as a URL, even with a line break in it.
- A one-line value that matches the name of an existing file is read from that file instead of used as text.

To keep such text inline, wrap it in an element (`--content="<p>https://example.com</p>"`). A value with a line break is never read as a file. For long or tricky content, write it to a file and pass the file path.

Pass values as `--flag=value`. A value that starts with `-` (for example `--description="-1 is the answer"`) must use that form, or it is read as another flag.

## Editing pages

`node:edit` runs the same HAXcms operations as the site API (`PATCH /x/api/v1/items/:id` and the content save), so a CLI edit leaves `site.json` the way the same edit through the API or the HAX editor would. `--item-id` takes a page id or slug. Give any of these field flags; they are applied together:

| Flag                                       | What it changes                                                                                                                                                                                                                                                                                    |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--title=<text>`                           | Title. With pathauto on, the slug follows the title unless it was set by hand.                                                                                                                                                                                                                     |
| `--slug=<path>`                            | Slug, marked as set by hand. The reserved `x` becomes `x-x`.                                                                                                                                                                                                                                       |
| `--content=<file, URL or HTML>`            | Page body: a value starting with `http://` or `https://` is fetched, a one-line value naming an existing file is read, anything else is inline HTML (see "How `--content` is read" above; `--content-format=md` for Markdown). The description and reading time are regenerated from the new body. |
| `--description=<text>`                     | Description.                                                                                                                                                                                                                                                                                       |
| `--tags=<a,b>`                             | Tags.                                                                                                                                                                                                                                                                                              |
| `--published=true\|false`                  | Published state.                                                                                                                                                                                                                                                                                   |
| `--hide-in-menu=true\|false`               | Hidden from the menu.                                                                                                                                                                                                                                                                              |
| `--parent=<id-or-slug>` or `--parent=null` | Parent page. `null` moves the page to the top level.                                                                                                                                                                                                                                               |
| `--order=<number>`                         | Position among its siblings.                                                                                                                                                                                                                                                                       |
| `--move=up\|down\|indent\|outdent`         | One step up or down among its siblings, or one level in (under the page above it) or out.                                                                                                                                                                                                          |
| `--locked=true\|false`                     | Lock or unlock the page. A lock guards its title and content: renames, content saves, other page details and a single delete are refused until it is unlocked, but moves still work and its slug follows.                                                                                          |
| `--theme=<theme>`                          | Theme for this page only (empty removes it).                                                                                                                                                                                                                                                       |

Order rule: whenever `--parent` is given (even the current parent, or `null` for a page already at the top level) and no `--order` is given, the page goes after the last of its siblings (highest sibling order + 1), the same as the API's setParent. Its depth follows the parent and its slug is rebuilt from the path unless the slug was set by hand. Pass `--order` to place it yourself.

Interactive `--node-op` picks one field to edit: `title`, `content`, `slug`, `published`, `tags`, `parent`, `order`, `theme` or `hideInMenu`. Change a description with `--description`; it is not a node-op.

Change the whole site's theme with `hax site site:theme --theme=<theme> --y --no-i` (same as the site API's appearance settings).

Add images, PDFs and other assets to `files/` with `hax site site:files-upload --source ./menu.pdf --y --no-i --agent` (`--source` can also be a folder; its files are uploaded one by one). Add `--target-path menus` to put them in `files/menus/` (made if missing; plain folder names only, nothing under `haxcms-managed/`). Don't copy files into `files/` by hand: the upload records each file in `files.json` and runs the upload checks, which a copy skips. `hax site site:list-files --format json --y --no-i` lists them with their UUIDs, and `hax site site:files-delete --file-uuid <uuid> --y --no-i --agent` removes one. Reference an uploaded file from page content by the `path` the upload returns (`files/<name>`, or `files/menus/<name>` with `--target-path`).

Save reusable layouts as templates, the same ones editors pick from the Templates tab: `hax site site:template-save --title "Two columns" --content ./two-columns.html --y --no-i --agent` saves a group of blocks, and `--item-id <page id>` saves a whole page (everything but Page details). Templates go to this site's `_config` by default; `--template-scope user` keeps them in the HAXcms-level My templates instead. `hax site site:template-list --format json --y --no-i` lists both, and `hax site site:template-delete --template-id <id> --y --no-i --agent` removes one. Templates never go in `site.json`.

A theme can offer its own settings (a tagline, which flair to show): the same form editors see under Appearance. `hax site site:theme-settings --format json --y --no-i` shows the active theme's form and the values in effect (`--theme <element>` for another theme), and `hax site site:theme-settings-save --theme-settings '{"tagline":"Hello"}' --y --no-i --agent` saves values; `null` or `""` puts a setting back to its default. A setting the form doesn't have, or a value it refuses, is a 400 and nothing is written. Values are kept per theme in `_config/themes/<element>.json`, never in `site.json`.

Attribution is opt in, next to the license: `hax site site:attribution --attribution on --y --no-i` asks for credit when the site is remixed (remixes keep who made it and its license), `--attribution off` turns it off. A site that is itself a remix keeps it on (409 when turned off), so credit that came with it can't be dropped. It is stored as `metadata.site.settings.attribution` in `site.json`.

To mark a page draft/private (e.g. verbatim transcripts), set `metadata.published: false` in the import item. After creation, verify with `hax site site:items`.

## Safe bulk changes

Before any bulk change (an items import, many `node:edit` calls, `site:search-replace`, restructuring), snapshot and check the site, then check it again afterward:

1. `hax site site:archive --y --no-i --agent` writes a `.tar.gz` of the whole site to `~/.haxtheweb/archives/<site>/`. If the change goes wrong, `hax site site:restore --source <archive> --y --no-i --agent` puts it back (it archives the current state first).
2. `hax site site:validate --format json --y --no-i` before the change, so you know which problems were already there.
3. Make the change through the CLI.
4. `hax site site:validate --format json --y --no-i` again. It exits 1 on structural errors (duplicate ids or slugs, missing parents, parent cycles, missing page files); fix any errors your change introduced. Warnings (dead internal links, missing `files/` references, unknown elements) are worth fixing too.

Never hand-edit generated files (`llms.txt`, `sitemap.xml`, `rss.xml`, `atom.xml`, `lunrSearchIndex.json`, the managed `AGENTS.md` block). Regenerate them with `hax site site:rebuild --y --no-i --agent`, or only some with `--only rss,sitemap,search,llms,managed,skills,images` (`images` makes the `ddd-hero` framing cuts and `simple-img` sized copies each page's content asks for, for pages written by an import, a Kit or by hand).

For theme testing or a demo, `hax site node:generate --count 10 --parent <id-or-slug> --y --no-i --agent` adds placeholder pages through the same path as `node:add`. (PRAW Rule — see RULES.md "HAXcms page creation via CLI".)

## Educational Content Standards

When creating educational content:

- Apply OER Schema metadata parameters for semantic structure and interoperability
- Structure content to support pedagogical objectives
- Include proper learning resource identification
- Consider diverse learning styles in content presentation
- Maintain comprehensive ecosystem context in documentation

## Build Workflow

- Run `yarn run build` after theme modifications involving HAXCMSLitElement
- Do not manually edit `custom-elements.json` or generated manifest files
- Regenerate feeds, sitemap, search index and `llms.txt` with `hax site site:rebuild`, never by hand
- Read any `site.json` value with `hax site site:config get <key> --format json --y --no-i` (`metadata.site.settings.lang`, or just `lang`), and change a site setting with `hax site site:config set <key> <value> --y --no-i --agent`; never edit `site.json` for it
- Deploy with `hax site site:deploy --provider <surge|netlify|vercel|gh-pages> --y --no-i --agent` (or `--destination` for rsync): it validates, archives, rebuilds and publishes, and stops at the first failure. Run it with `--dry-run` first to see the steps
- Build a copy for a static host (each page as its own HTML file with its metadata and text, for search engines and AI agents) with `hax site site:build-static --out-dir <folder> --y --no-i`; the site itself is not changed. A site's own theme code (`custom/`) only runs during that build with `HAX_THEME_SHELL_CUSTOM=1`; set it for your own sites, never for a site someone else sent you
- Use HAX CLI tools for site operations rather than manual file edits
- Ensure `site.json` is valid JSON Outline Schema before committing

## References

- HAX CLI: `hax site --help`
- PRAW RULES.md: `https://github.com/haxtheweb/praw/blob/main/RULES.md` (canonical ecosystem rules referenced by Rule ID)
- DDD design system: see the `hax-design-system` skill
