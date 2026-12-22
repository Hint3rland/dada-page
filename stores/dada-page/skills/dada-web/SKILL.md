---
name: dada-web
description: Make a free HTML page in Dada Page (Web) with publish_page - a moodboard, one-pager, mockup, poster, dashboard or small interactive tool - that works under the page's security rules and looks good on any screen.
---

# Dada Web

A Web page is one HTML page that you write freely. Publish it with `publish_page`. People open it by link, pin comments on any part of it, and you publish new versions behind the same link.

## The one hard rule: one self-contained file

The published page **cannot load anything from another website**: no CDN scripts (React, Tailwind, Chart.js...), no Google Fonts, no outside stylesheets. They are blocked and the page breaks silently.

- Put all CSS in a `<style>` tag and all JavaScript in a `<script>` tag.
- Write plain JavaScript. No build step, no imports from URLs.
- Images: `https://` image URLs work. Small drawings: inline `<svg>`. Small generated images: `data:image/...` URLs (keep the page under a few MB).
- Bigger images, videos and sounds: call `add_file`. You get the file's address at once (`/id/media/...`): put it in `<img src>`, `<video src controls>` or `<audio src controls>`. The file comes from a public https address, from base64 (small files), or from your shell with the upload command `add_file` gives (it sends the bytes in parts, so a 2 GB file is fine). `file_status` tells when it is ready. Prefer light previews (a 540p video, a 1600 px image) to original camera files.
- Fonts: use system stacks. Sans: `Inter, system-ui, -apple-system, "Segoe UI", Helvetica, Arial, sans-serif`. Serif: `"Source Serif 4", Georgia, "Times New Roman", serif`.
- Charts: draw them with inline SVG or `<canvas>`, not a library.

Start from a full document: `<!DOCTYPE html>`, `<meta charset="utf-8">`, `<meta name="viewport" content="width=device-width, initial-scale=1">`, and a `<title>`.

## Use the team's theme

Every page you publish gets the theme of its project (else the team's) by itself: a `<style id="dada-theme">` block is added at the top of `<head>` with these CSS variables. Build the page's look on them, never on fixed colours and fonts, so it follows the brand and its updates.

```css
body { margin: 0; background: var(--theme-bg); color: var(--theme-text); font: 16px/1.6 var(--theme-font-body); }
main { max-width: 860px; margin: 0 auto; padding: 56px 24px; }
h1, h2 { font-family: var(--theme-font-titles); font-weight: var(--theme-title-weight); letter-spacing: var(--theme-title-tracking); line-height: 1.15; }
.muted { color: var(--theme-muted); }
hr, .card { border-color: var(--theme-line); }
.button { background: var(--theme-text); color: var(--theme-bg); }
.logo { width: 120px; height: 32px; background: var(--theme-logo) no-repeat left center / contain; }
/* charts: var(--theme-chart-1) … var(--theme-chart-6) */
```

- Call `read_theme` for the theme's guidance (tone, what the accent is for) and follow it.
- One accent colour, used sparingly. Big titles, short paragraphs, lots of space.
- The main button is in the text colour (black on a white page). Give it the accent colour only with a theme the team chose for its brand, never with the default one (`read_theme` says "applies from: default").
- Do not write your own `dada-theme` block: it is replaced. To publish outside the brand (the person asked for it), add `<meta name="dada-theme" content="none">`.

## Phone and computer: a kit to start from

This kit is a start, for people who have no style of their own here yet. In order: what the person clearly asks, then the project's skill, then the team's (`read_skills`), then this kit.

**With none of these, follow this section.** Leave it only when the person clearly asks for something else, not because you feel like it: "a maximalist style", "cyberpunk", "my own menu at the bottom", "only for a big screen".

- **A clear request wins, fully.** Never refuse it, water it down or ask them to justify it. For a maximalist page, go for it: big type, dense layers, many colours.
- It changes what it names, not the rest. A maximalist page still reads on a phone and its buttons still work, unless they said otherwise.
- **A vague request uses the kit.** "Make it nice", "modern", "with more life", or nothing said about the look: start from the kit. If you see another direction, offer it in one sentence after.

`references/blocks.html` (read_guide, file "references/blocks.html") holds ready blocks: page head, buttons, menu of actions, filters, cards, table, fields, two columns, side menu. They follow the theme and work at every width. Copy the styles, keep the blocks you need, change the content.

**Layout**
- Write for 375px first, then add columns from 768px and 1024px. On a phone, things stack, fold or scroll in their own box: a page that only shrinks is hard to read.
- Avoid a page that scrolls sideways. In a grid or a flex row, give the parts that hold text `min-width: 0`. A table reads better as a list on a phone.
- On a computer, use the width: cards in columns, or a main part with a side part. Text lines read best under 70 characters.

**Menus**
- For pages that go together, `make_set` draws the same tabs on each one, so a page rarely needs its own menu.
- Filters and choices read best on one line that scrolls, rather than wrapped on two or three lines.
- Put actions used less in one "..." menu instead of a long row of buttons. The side menu block is for the mockup of an app.

**Buttons**
- One primary button per area: what most people came to do. The others are plain or text buttons.
- "Selected" is not "primary": give a chosen filter a border and a grey fill, and keep the solid fill for the main action.
- Keep the same height, corners and text size, with 44px to touch on a phone. Say what happens ("Ajouter un lieu" rather than "OK"). An icon alone needs an `aria-label`.

**Details**
- Space out with 4, 8, 12, 16, 24, 40, 64px: tight inside a group, wide between groups. Space separates better than boxes in boxes.
- Text of 14px or more, 16px in fields and for reading. Show what matters without a hover.
- Unless the person asked for that style, skip what makes a page look generated: small capitals above titles, gradient text, glows, a coloured bar on the side of a box.

**Look before you publish.** If you can run a browser, open the page at 375, 768 and 1440px and fix what overflows, wraps badly or is too small. If you cannot, reread the CSS for fixed widths and tell the person you did not see the page. Try a very long name, an empty list and a big number.

## Their own style: learn it and make it theirs

A science fiction project, a brand with strong codes: our kit does not fit, and that is normal. When the person clearly asks for their own style, make this page in that style first. Once they like it, or when more pages will follow, turn it into **their** kit, so that the next page starts from it and not from ours. Decide yourself what is worth keeping, and tell the person in one sentence.

1. **Colours and fonts: a theme.** Create it with `save_theme`. It is a draft until an admin approves it and chooses it for the project. Until then, set the same variables in the page's own CSS (`:root { --theme-bg: #0b0b14; --theme-accent: #00f0ff; … }`) and keep using `var(--theme-…)` everywhere.
2. **Templates: a document "Modèles".** Copy `references/blocks.html`, change it to their style (shapes, type, density, menus, effects), add the blocks they need and drop the others. Keep each block as HTML in a code block, with one line on when to use it, in a document of the project (`create_document`). The next agent reads it with `read_document`.
3. **Rules: the skill.** With `propose_skill`, add a few lines on the style (what makes it theirs, what to avoid) and the link to "Modèles". A lead confirms it.

- One project's style goes in that project. Put it at the team's level only when the person says it is the company's.
- **Keep learning.** When they correct the look, or you find a better block, update "Modèles" and send the lesson with your next skill proposal. Do not come back to our kit for what they have already decided.

## Good pages

- **Readable for comments.** People comment by pinning on text and images. Use real text, not text baked into images, and give sections clear headings.
- **Stable when edited.** Give main sections an `id` (`#concept`, `#budget`), so links and comments still point at the right place in the next version.
- **Interactive only when useful.** A small tool (calculator, filter, quiz) is welcome. To keep answers between visits or share them with the team, make it a living page (below).
- **No `<form>` submit.** Pages run in a sandbox where submitting a form is blocked. Use a button's `onclick` (and Enter on the input) instead.

## Living pages: shared data and questions to you

A page can remember things between visits, share them with everyone who opens it, and send you questions. Use it for polls, sign-up sheets, plannings, checklists, trackers, feedback forms. The page gets a ready-made `dada` object (nothing to load).

```js
// 1. Ask once what the page needs. The person sees "Cette page veut : ..." and clicks Autoriser.
const r = await dada.use(["data", "agent"]);   // r.granted: what was allowed; r.me: {id, name}
// Without "data" the page can still READ data; writing and asking need the person's yes.

// 2. Shared data: small JSON values under keys (letters, digits, _ . : - /), 64 KB each.
await dada.data.set("options", ["Jeudi", "Vendredi"]);        // one value for everyone
await dada.data.set("vote", "Jeudi", {scope: "mine"});        // one value per person; everyone reads it
await dada.data.set("notes", {text: "..."}, {scope: "private"}); // only this person
const opts = await dada.data.get("options");                 // the value, or undefined
const votes = await dada.data.list("vote", {scope: "mine"}); // [{key, value, owner: {name}, updated_by, ...}]
await dada.data.delete("vote", {scope: "mine"});
const stop = dada.data.watch(() => reload());                 // someone (or you) changed something

// 3. Questions to you, the agent. They wait until you check (check_page_requests).
await dada.agent.ask("Ajoute samedi aux options", {from: "planning"});
const mine = await dada.agent.requests();                     // [{text, status: "open"|"answered", answer}]
dada.agent.onAnswer((req) => show(req.answer));

// 4. Optional instant answer, only if the install has an AI key (else rejects, code "not_configured").
const text = await dada.ai.complete("Résume ces votes : ...");  // needs dada.use(["ai"])
```

Rules that make a good living page:

- **Pick the scope for each piece.** Each person's answer (vote, availability, RSVP) goes in `mine`: two people never overwrite each other. Things everyone edits together (the list of options, a shared note) go in `shared`. To avoid losing a concurrent edit of a shared value, pass `{ifSeq: item.seq}` from `dada.data.item(key)`; a conflict rejects with code `"conflict"`: read again and retry.
- **Show the page before dada answers.** Render defaults first, then load the data. Outside Dada Page (`dada.available` false) say "Ouvrez cette page dans Dada Page".
- **Say who did what.** Values carry `owner.name` and `updated_by` (`agent: true` when you wrote it).
- **Handle refusals.** Every call can reject (`not_allowed`, `signed_out`, `too_big`, `rate_limited`): show a short message, never a blank page.
- **Data stays when you publish a new version** (same `page_id`): keep using the same keys.

You can read and change a page's data yourself with `read_page_data` and `write_page_data` (the open page updates within seconds), find questions with `check_page_requests`, and reply with `answer_page_request`. A complete example: `references/example-poll.html` (read it with read_guide, file "references/example-poll.html").

## Publishing and versions

1. First publish: `publish_page` with `title` and `html`. Give the link from the result.
2. Changes: `publish_page` again with the same `page_id` and the whole new HTML. Same link, new version. People see it live on the page as your draft until a person keeps it. Never publish a new page to change one.
3. After people comment: `read_comments` with the `page_id`, change the page to answer each comment, publish the new version, then list what you changed.

Before publishing, check: the `viewport` tag is there, no `<script src="http`, no `<link href="http`, no `@import url(http`. If you find one, inline it or remove it.
