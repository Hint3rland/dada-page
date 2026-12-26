# Dada Deck

Slides that an agent writes and a team reads, presents and comments on.

A deck is plain data: a title, a theme and a list of slides. Each slide has a layout and short text. The renderer turns that data into **one self-contained HTML page**: no outside scripts, styles or fonts, so artifact-server can host it under its security rules. The page carries its own data, so an agent can read a deck back later and change only what is needed.

![Reading view](docs/reading-view.png)

## What people get

- **Reading view** (default): one large slide at a time, like Claude's slides. Arrows on each side, arrow keys or swipe to move, a strip of thumbnails at the bottom, speaker notes folded under the slide. This is what reviewers see in the library's page view. They can pin a comment on any title, image or word.
- **Edit in place** (editor page `/id/deck/<id>` only, never inside the review frame): no edit mode. Click a text and type; it saves by itself a moment later, as a new version. A format bar floats above the text (bold, italic, link, clear). Enter in a bullet adds one, Backspace in an empty one removes it. `Annuler` brings back the text before the last save. The `…` on a thumbnail adds a slide after it (title, list, two columns, quote, section, key number), duplicates, moves or deletes it; thumbnails can be dragged to reorder; `+` at the end adds a slide. If someone else saved in between, the save is refused and the page asks to reload.
- **Present**: full screen. Arrow keys, space, click or swipe. `N` shows speaker notes, `Esc` leaves. `P` starts presenting.
- **PDF**: the browser's print, one slide per page.
- **Links to a slide**: `#chiffre` opens the reading view at that slide, `#present/chiffre` presents from it.
- Text that is too long shrinks to fit its slide.

## Layouts and themes

| Layout | For |
| --- | --- |
| `title` | Opening slide: kicker, big title, subtitle, author. |
| `section` | Chapter break, full accent colour. |
| `bullets` | A title and 3 to 5 points. |
| `columns` | 2 to 4 columns with a heading each. |
| `quote` | A quotation and who said it. |
| `stat` | One big number or word, and what it means. |
| `image` | A full-bleed image, optional title over it. |
| `image_text` | Image on one half, text on the other. |
| `html` | Free HTML for the whole slide. Sizes in `cqw` (100cqw = slide width). |

Themes: `clair` (default: white, soft black, one blue), `dada` (warm paper, black ink, vermilion, collage shapes), `nuit` (dark, acid green), `papier` (white, serif titles, cobalt).

The page around the slides keeps the same neutral look whatever the slides' theme. Its values (`--ui-*` in `src/style.ts`) copy the shared Dada Page tokens, because a published page cannot load an outside stylesheet.

Slide text accepts `**bold**`, `*italic*`, `` `code` ``, `[link](https://...)` and line breaks. Everything else is escaped.

![Three themes](docs/themes.png)

## Use it from Claude or ChatGPT

The [connector](../connector/README.md) adds three tools:

| Tool | What it does |
| --- | --- |
| `create_deck` | Takes a deck as data, publishes it, shows the card in the chat with the link. |
| `read_deck` | Returns the slides with their ids, and the open comments grouped by slide. |
| `edit_deck` | Applies a list of edits (`update_slide`, `insert_slide`, `delete_slide`, `move_slide`, `set_deck`), or a whole new deck. Publishes a new version behind the same link. |

The loop: the agent creates a deck, people comment in the review page, the agent calls `read_deck`, sees "slide [chiffre]: Plutôt 2 clics", and sends one `update_slide` edit.

A comment pinned on a slide is matched to it through the slide's anchor (`#slide-<id>`). Give slides short readable ids (`intro`, `budget`) so edits and comments stay stable across versions.

## Use it in code

```ts
import { renderDeck, extractDeck, applyOps } from "./src/index.js";

const html = renderDeck({ title: "Q1", slides: [{ id: "intro", layout: "title", title: "Hello" }] });
const deck = extractDeck(html); // the data back, or null for a page that is not a deck
const next = applyOps(deck!, [{ op: "update_slide", id: "intro", fields: { title: "Bonjour" } }]);

// The editor page: a trusted wrapper that runs the deck in a sandboxed frame (no access to the app's
// cookies, since slides can hold an agent's HTML) and relays "save" to saveUrl.
const page = renderEditorPage({ deck: next, versionId: "ver_…", saveUrl: "/id/deck/art_…/save" });
```

### How saving works

The browser posts the changed fields to core (`POST /id/deck/:id/save`, same origin, signed-in session). core
signs a token for that person and forwards to the connector's internal route (`/internal/deck/:id/save`,
guarded by `DADA_INTERNAL_SECRET`). The connector applies the `update_slide` edits to the current version,
publishes a new version as that person and tags the page `deck`. The agent always reads the latest version
before editing, so people's changes are kept.

## Run it

```sh
npm install
npm run example        # writes examples/demo.json and examples/demo.html
npm test
npm run typecheck
npm run screenshots -- examples/demo.html /tmp/shots   # needs Playwright
npm run check:free-html                               # edits a free HTML slide in a browser, needs Playwright
```

Open `examples/demo.html` in a browser to try it.

## Known limits

- In artifact-server's review page, "Annotate mode" turns clicks into comments. Turn it off (or press `P`) to present. Full screen depends on the host allowing it; otherwise presenting fills the review frame.
- By hand: texts (free HTML slides too) and slide order only. A free slide that its own script rewrites, and words inside a drawing (SVG), stay with the agent. Images, layouts of an existing slide, themes and colours are still changed by the agent.
- No export to PowerPoint or Google Slides yet. PDF works through print.
- Fonts are system fonts (Inter, Helvetica, Georgia...), because pages cannot load stylesheets from other websites. Embedding a font file in the page would fix this at the cost of size.
