# Dada Write

A shared text editor, like Notion, where people and agents write in the same document at the same time. Every change shows live, with the writer's name and cursor. When the agent writes, the new blocks glow for a moment and a line says what it did.

![The agent adds a section while a person is writing](docs/agent-ecrit-en-direct.png)

## What is inside

One Node process serves three things on one port:

| Part | Built with | Path |
| --- | --- | --- |
| The editor (blocks, slash menu, tables, checklists, interface in English and French) | [BlockNote](https://www.blocknotejs.org) + React | `/`, `/d/<id>` |
| Live collaboration and presence | [Yjs](https://yjs.dev) + [Hocuspocus](https://tiptap.dev/docs/hocuspocus) | websocket `/collab` |
| The agent connector (remote MCP server, for Claude and ChatGPT) | MCP TypeScript SDK | `/mcp` |

A document can have several pages (tabs). Each page is its own part of the same Yjs document, so one link and one live connection cover all of them. Documents are kept as Yjs files in `DATA_DIR`. The agent's edits go through the same live channel as people's edits, so they merge with what people are typing instead of overwriting it.

## Links with "@"

Type `@` in the text to link a project, a folder, a page, a deck or another document. The link shows its name and opens the target on click. In a full install, Write talks to the library in core, on the same site under `/id/api/library`, with the person's own session. It registers each document there (`POST /items`), sends the list of links on every change (`PUT /links`), and shows "Liens vers cette page" from `GET /links?to=`. Without core, `@` finds this editor's own documents and the backlinks section stays hidden. The agent reads links as Markdown links, such as `[@Moodboard](/id/library/go/<id>)`.

Behind a path such as `/id/write/` (the full install puts it under `/id` so the sign-in cookie reaches it), set `PUBLIC_URL` to the full address (`https://example.com/id/write`). The server writes it into the page so links, assets and live editing follow.

## Pictures

Drop a picture anywhere on the document: in the text, on an empty image box, or in the margins. The
"Importer" tab of an image box and a paste work too. Formats every browser shows (PNG, JPG, WebP, GIF,
AVIF, SVG) are kept. Others are converted in the browser first: HEIC/HEIF from iPhones (with
[heic-to](https://github.com/hoppergee/heic-to), LGPL-3.0, loaded only when needed), TIFF (with UTIF, MIT),
BMP and ICO. Big converted pictures are made 4096 px on their longest side at most.

In a full install the file goes to the team's media in core (`/id/api/media`). Alone, the editor keeps it in
`DATA_DIR/uploads` and serves it at `/uploads/<name>`.

## Agent tools

| Tool | What it does |
| --- | --- |
| `list_documents` | Lists documents with their id and link. |
| `create_document` | Creates a document, optionally with a first draft in Markdown. |
| `read_document` | Returns the text as Markdown and an outline with each block's id. |
| `add_content` | Adds Markdown at the end, at the start, or after a block. |
| `replace_block` | Rewrites one block. |
| `delete_blocks` | Deletes blocks. |
| `rename_document` | Changes the title. |
| `add_page`, `rename_page`, `delete_page` | Manage a document's pages (tabs). The reading and editing tools take an optional `page_id`. |

## Run it

Needs Node 22 or newer.

```sh
npm install
npm start            # builds the editor, then serves everything on http://localhost:3002
```

For development, run `npm run dev:server` and `npm run dev:web` (editor with hot reload on port 5173).

| Setting | Meaning |
| --- | --- |
| `PORT` | Default 3002. |
| `PUBLIC_URL` | The address people open, used in the links the agent shares. |
| `DATA_DIR` | Where documents are kept. Default `./data`. |
| `WRITE_SECRET` | Optional. When set, the agent endpoint becomes `/mcp/<secret>`. A stopgap until sign-in. |
| `AGENT_NAME` | Name shown for the agent. Default "Claude"; ChatGPT is detected from its user agent. |

## Check it

```sh
npm run typecheck
npm test                                   # document edits
npx tsx test/e2e.ts                        # the agent tools, against a running server
```

## Known limits

- No sign-in: anyone who reaches the server can open and edit every document. Fine on a laptop, not on the internet yet.
- One server, files on disk. A database and several servers come later.
- No comments, versions or export yet.
- The agent writes whole blocks. It does not yet edit a few words inside a paragraph, nor suggest changes for people to accept.

## Look and tools (12 Dec 2026)

Modelled on Claude's documents, with Pond's UI principles (one surface per control family, short snappy motion), light and dark mode from the system:

- thin top bar, serif title, date and author under it, tabs pill, chapter rail on the left (titles on hover);
- floating bar at the bottom: table, media (image, video), lists, insert (quote, code, divider, toggle list, date, link to a page), more (word count, serif or sans font, undo, shortcuts), and a **Write / Comment** switch;
- bubble on selected text: block style, bold, italic, underline, strike, code, colour, alignment, link, comment;
- comments (BlockNote's YjsThreadStore, in the shared document) with a "Send to the agent" box. Agents use `list_comments` and `reply_comment`;
- keyboard shortcuts with ⌘/.

## Suggestions and footnotes (12 Dec 2026)

- Mode switch in the bottom bar: Écrire / Suggérer / Commenter. In Suggérer, changes are kept as suggestions (added text green, removed text struck red, new paragraphs marked ¶). A card on each suggestion shows who made it, with Accepter / Refuser; the bottom bar counts them and offers Tout accepter / Tout refuser. Built on `@handlewithcare/prosemirror-suggest-changes` (MIT); marks in `shared/suggestions.ts`, the author in the Y map `suggestions`.
- Agent tools: `list_suggestions`, `suggest_edit` (replace words in one block as a suggestion), `resolve_suggestion`. The server schema includes the suggestion marks, so server reads keep them.
- Footnotes: inline content `footnote` (note in its `text` prop), numbered by CSS counter, listed under the page, edited in a small card. Insert from "+" or ⌘⌥F. Markdown export writes them as "(note : …)"; the agent cannot add footnotes yet.

## Version history (13 Dec 2026)

`server/history.ts` keeps versions of each document in `DATA_DIR/history/<id>/` (one Yjs state file per version + `index.json`).
Changes are grouped: one version at most every 10 minutes (`WRITE_HISTORY_GROUP_MS`), and one 30 s after everyone leaves (`WRITE_HISTORY_QUIET_MS`).
Each version lists who wrote in it: people from the editors' awareness, agents from the MCP connection. Pending versions are written on shutdown.
API: `GET /api/docs/:id/history`, `GET /api/docs/:id/history/:vid` (pages as HTML), `POST /api/docs/:id/history/:vid/restore` (`{name}`).
A restore first keeps the current text as a version, then copies the old pages back (blocks keep their identity where they can), and is itself a version.
In the editor: "Historique des versions" in the document menu, or click "Enregistré".

## Fonts (14 Dec 2026)

Each document can pick a font for its titles and one for its text (meta `font_titles`, `font_body`), among all Google Fonts.
Without a choice it follows the project's theme (`/id/api/themes/resolve?format=css`, variables `--theme-font-titles`, `--theme-font-body`, `--theme-title-weight`), then Dada's defaults.
`server/fonts.ts` serves them: the catalogue ships in `shared/google-fonts.json` (from the google-font-metadata package, MIT); the first use fetches the CSS and files from Google once and keeps them in `DATA_DIR/fonts`. Browsers never contact Google.
The server needs outbound HTTPS to fonts.googleapis.com and fonts.gstatic.com the first time a font is used. Agent tool: `set_document_font`.
