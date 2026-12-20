# Dada design system

One look for every Dada brick: Pages (library and canvas), Deck, Write, Sheet. The references are Notion and the Docs and Slides of Claude's Artifacts: calm, white, made for reading.

`tokens.css` holds every value as a CSS variable (`--d-*`). Components use only these variables. A brick that cannot load an outside stylesheet (for example a page served by the hosting layer) copies the values and says so in a comment.

## Rules

- **White ground, near-black ink.** Sidebar and panels in a warm light grey. Lines are thin and pale.
- **Serif titles, sans text.** Page titles in Source Serif 4 (44px), headings in serif, interface and body text in Inter (14 and 16px).
- **One accent.** Dada red, only for the logo, comment pins, focus and selection. Never a big area. The main button is black ink; every other button is a quiet "ghost" button that shows on hover.
- **Meta as grey pills** under the title: type, date, author, agent, access.
- **Chrome that stays out of the way.** A 44px top bar: breadcrumb on the left; versions, comments, share on the right. Page actions float in a small toolbar at the bottom.
- **Panels slide in, then go away.** Comments, versions and info open in one 380px panel on the right. The left sidebar folds away (button or Ctrl/Cmd + \).
- **Brick colours are quiet tints,** only for small icons: Canvas red, Deck blue, Write ochre, Sheet green.
- **Space in 4px steps,** radii 4, 6, 10px. Light and dark both come from the same tokens.

The web interface in `web/` and every brick use these tokens.
