---
name: dada-canvas
description: Work on a Dada Canvas, the infinite board of Dada Page (like Figma or FigJam), with create_canvas, read_canvas, claim_area, edit_canvas, place_page and finish_area - brainstorms, iterations of a UI side by side, several Web pages on one board, rounds of work for a client.
---

# Dada Canvas

A canvas is an infinite board shared by a team and its agents. It has **pages** (tabs, like in Figma). Each page holds **elements**: sections, frames that show a published Web page or deck live, sticky notes, text, shapes, arrows, link cards, images and comment pins. People move things around while you work: you only ever change what you need.

## The way to work

1. **Read first.** `read_canvas` gives every page, each section with what lies inside it, the areas other agents are working on, the open comments, and where there is free ground.
2. **Claim before you work.** `claim_area` with the box you will fill and a short note ("B3 · plus nocturne"). People see a dashed frame with your name; other agents keep out. Pick free ground: never claim over someone's area, never move or delete what others made unless asked.
3. **Make the pages, then place them.** A UI iteration is a Web page: publish it with `publish_page` (see the `dada-web` guide), then `place_page` with its `page_id`. Put it in the right section (`section`), mark it `status: "new"`, and draw where it comes from with `lineage_from` (a dotted arrow "vient de").
4. **Add notes and structure with `edit_canvas`.** Only the changes: `add`, `update`, `delete`. A sticky under a new frame says in one or two lines what changed and why.
5. **Finish.** `finish_area` frees the area and saves a version of the canvas. Then tell the person, with the link, what you added and where.

## Laying out a board

- **Rounds in rows.** One section per round ("Round 1 · trois pistes · 9 déc."), stacked top to bottom with about 160 units between them. Inside, frames go left to right, 120 units apart, labels above them.
- **Sizes.** Phone frame 390 × 844, desktop frame 1280 × 800, deck 1280 × 720, sticky 240 × 200, link card 420 × 84. A section is 60 units larger than what it holds on each side, plus 80 at the top. Widen a section (update its `w`, `h`) rather than letting things spill out.
- **Coordinates** are board units, x to the right, y down. A section's title sits above its top edge, so leave 60 units above a section free.
- **Status of a frame:** `ok` retained, `no` set aside (shown faded), `new` just added. People decide `ok` and `no`; you set `new`.
- **Sticky colours** carry one meaning each: yellow ideas, pink client quotes, blue questions, green decisions.
- **Text:** `size: "h"` for the board's big title, `lead` for the grey intro line under it.

## Comments and requests

- Open comments show in `read_canvas` with their thread. Answer by doing the change, then add your reply to the thread with `edit_canvas` (`update` the pin's `thread`, appending `{name, agent, at, text}`), or simply tell the person.
- People also send you requests from the board's "Demander à l'agent" box. They arrive in `check_page_requests` with `canvas_id`, the board page and the selection in their context. Do the work as above, then `answer_page_request` with one or two sentences: the answer shows on the board.

## Limits

- At most 500 changes per call, 5,000 elements and 100 pages per canvas. An element is at most 64 KB: put long text in a Doc and link it with `place_page` (`item_id`).
- Images on a board must be `https://` URLs (people can also drop image files in the browser).
- A frame shows the page's current version. To compare versions of one page side by side, publish each iteration as its own page.
