---
name: dada-deck
description: Make and edit slide decks in Dada Page (Dada Deck) with create_deck, read_deck and edit_deck - pitches, presentations, workshop decks - written as short structured slides that people present and comment on.
---

# Dada Deck

A deck is data, not HTML: a title, a theme and a list of slides, each with a layout and short text. Dada Deck turns it into a page people read, present full screen, print to PDF and comment on, slide by slide.

## Writing a deck

1. **Plan before you call.** Decide the story in one line, then the slides: usually a `title` slide, 1 slide per idea, a `section` between parts, and a closing slide. 6 to 15 slides is typical.
2. **Short slides, full notes.** A title of one sentence that says the point ("Nos clients reviennent 2x plus", not "Résultats"). 3 to 5 bullets of a few words. Everything you would say out loud goes in `notes`.
3. **Pick the layout for the content**, not for variety. See [references/layouts.md](references/layouts.md).
4. **Give every slide a short id** (`intro`, `probleme`, `budget`). Edits and comments point at it, so keep it stable.
5. **Theme**: leave `theme` out and the project's theme, else the team's, applies (`list_themes` shows them). Pass one only when the person asks: a team theme's name, or a built-in one (`clair`, `dada` for bold creative work, `nuit` for a dark stage, `papier` for an editorial feel). A deck keeps the theme version it was made with; `set_deck` with a theme moves it to that theme's latest version. Set `lang` to the deck's language (`fr` or `en`) for the page's buttons.
6. Call `create_deck` once, with the whole deck. Give the link.

Images must be `https://` or `data:image/` URLs. Use `image_alt` to describe them.

## Changing a deck

1. Call `read_deck` with the `deck_id` first. It gives every slide with its id and the open comments, grouped by slide.
2. Call `edit_deck` with only the edits needed:
   - `update_slide` with `id` and only the `fields` that change (an empty string removes a field),
   - `insert_slide` with `after` (a slide id, `null` for the start),
   - `delete_slide`, `move_slide`, `set_deck` (title, theme, lang, author).
3. Send the whole deck again only for a full rewrite.
4. The change waits for the person's yes, behind the same link; more edits add to it. A small one they asked for in this chat can go out at once: pass `asked_for` with their words (see "Small changes" in dada-pages).

When a comment says something general ("too long", "more punch"), apply it to the slide it is pinned on. When it is pinned on the whole deck, apply it everywhere it fits.

## Free slides

The `html` layout takes free HTML for one slide, when no layout fits (a diagram, a custom grid). Inline styles only, and sizes in `cqw` (100cqw is the slide's width) so it scales. Same rule as Web pages: nothing loaded from other websites. Use it rarely: structured slides stay easier to edit.
