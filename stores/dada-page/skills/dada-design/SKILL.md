---
name: dada-design
description: Design a page, mockup, dashboard or small tool that looks right on a phone and on a computer - layout, menus, buttons, forms, tables, type, colour, motion, words, with ready blocks. Read it before you draw or restyle a Web page in Dada Page, when a page looks messy or breaks on a phone, or when the person wants a style of their own.
---

# Dada Design

A kit of blocks and one short file per subject. Read this page, then only the files your page needs, in this skill's folder: `references/layout.md`, for example. Only if your app cannot load skills, get the server's copy: `read_guide` with name "dada-design" and file "references/layout.md".

## Who decides the look

1. What the person clearly asks.
2. The project's instructions, then the team's (`read_skills`), and their document "Modèles" if they have one.
3. This guide, for everything they did not decide. It is a start, not a law.

- **A clear request wins, fully**: "a maximalist style", "cyberpunk", "my own menu at the bottom", "only for a big screen". Never refuse it, water it down or ask them to justify it. Read `references/own-style.md`.
- It changes what it names, not the rest. A maximalist page still reads on a phone and its buttons still work, unless they said otherwise.
- **A vague request uses this guide**: "make it nice", "modern", "with more life", or nothing said about the look. If you see another direction, offer it in one sentence after.

## Five steps

1. **Know the page.** Who opens it, on what screen, and the one thing they come to do. Take it from the request; ask only if the page would be wrong without it.
2. **Find their style.** `read_skills` with the project, `read_theme`, their "Modèles".
3. **Pick the kind of page** in `references/page-types.md`: it gives the order of the parts and the blocks to use.
4. **Build from the blocks**, phone first, with the real content. No filler text, no invented numbers.
5. **Look at it, then fix it**, with `references/check.md`.

## True on every page

- `<meta name="viewport" content="width=device-width, initial-scale=1">` is there.
- Nothing makes the page scroll sideways, from 320px up.
- On a phone, things stack, fold or scroll in their own box. They do not shrink.
- On a computer, the width is used: columns, or a main part with a side part.
- One main button per area. It is in the text colour (black on a white page), or in the brand's colour when the team chose a theme.
- 44px to touch on a phone, 16px of text in fields, 14px at least everywhere.
- Spaces come from one scale: 4, 8, 12, 16, 24, 40, 64px. Tight inside a group, wide between groups.
- Colours and fonts come from the theme (`var(--theme-…)`).
- What matters shows without a hover, and works with the keyboard.

## Which file to read

| Your page has | Read |
| --- | --- |
| Anything: start here | `references/page-types.md`, `references/blocks.html` |
| Columns, a grid, a side part, a full-height screen | `references/layout.md` |
| Tabs, filters, a side menu, a long page to move in | `references/navigation.md` |
| Buttons, a "..." menu, a dialog, something to delete | `references/actions.md` |
| Fields, a poll, a sign-up, something to send | `references/forms.md` |
| A table, key numbers, a chart | `references/data.md` |
| Choices of type, colour, images, a dark look | `references/look.md` |
| Something that moves | `references/motion.md` |
| Labels, empty lists, errors, loading | `references/words.md` |
| A style of its own, or a correction to remember | `references/own-style.md` |
| Key numbers, a gallery, a dialog, steps, bars, folding parts, the bottom bar of an app | `references/blocks-more.html` |
| Before every publication | `references/check.md` |

A simple page needs two or three of them. The mockup of an app needs most.

## Often wrong

- Columns in fixed pixels (`240px 1fr 380px`): the page is three times too wide on a phone.
- A long word or a file name pushes the page: give the parts of a grid or a flex row `min-width: 0`.
- Filters on three lines, or a row of eight buttons: one line that scrolls, and a "..." menu.
- Every button filled with colour: nothing stands out.
- "Selected" drawn like the main button (same shape, same size): people think it is an action. A chosen filter is a small pill in a row of pills, or a bolder word.
- Cards inside cards, everything in a box: space separates better.
- `100vh` on a phone hides the bottom of the page: use `100dvh`.
- The look of a page made in a hurry: small capitals above each title, gradient text, glows, a coloured bar on the side of a box, three identical cards with an icon. Skip them unless the person asked for that style.
