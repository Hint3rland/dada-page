# Type, colour, images

The theme gives the colours and the fonts. This is how to use them.

## Type

| Role | Size | Notes |
| --- | --- | --- |
| Title of the page | 28px on a phone, 44px on a computer: `clamp(28px, 20px + 2.2vw, 44px)` | Line height 1.1 to 1.2 |
| Title of a part | 22px | |
| Title of a card | 16px, bold | |
| Text | 16px | Line height 1.5 to 1.6, 45 to 70 characters a line |
| Small text | 14px | Never under. Muted, not pale |

- Three sizes and two weights are enough for most pages. Make a difference with size or weight, not both at each step.
- `text-wrap: balance` on titles, `text-wrap: pretty` on paragraphs.
- Left aligned. Centre only a short title or an empty state.
- A page of their own style can carry its font: `@font-face` with a `data:` address, if its licence allows it. Never a link to Google Fonts.
- One font for titles, one for text. A third one only for code.
- Capitals only for a word or two, with a little space between letters.

## Colour

- Most of the page: background, text, grey. The accent marks one kind of thing.
- Text on its background: a contrast of 4.5 to 1, or 3 to 1 for a big title, an icon, the edge of a field. `--theme-muted` on the page's background is fine, whatever a checker says at 4.48. On a grey fill it is too pale.
- A colour means one thing on the whole page. Red is for an error, something late or refused. The theme has no red: use `var(--red)` of the kit, which fits light and dark themes. What goes well needs no colour, a word or a check is enough.
- Never the colour alone: add a word or a sign.
- Greys made from the theme's own colours fit any theme: `color-mix(in srgb, var(--theme-text) 5%, var(--theme-bg))`.

## Dark look

- Not pure black under pure white text: soften one of the two.
- Something above is lighter than what is under it. Shadows do not show, a thin light line does.
- `color-scheme: dark` on `html`, so that fields and scrollbars follow.
- Look again at the images and the logo (`--theme-logo-dark`).

## Shapes and depth

- One radius for the whole page, 8 to 12px. Something inside a rounded box: outer radius = inner radius + the space between them.
- A line or a shadow to separate, not both everywhere. A soft shadow has two layers: `0 0 0 1px rgb(0 0 0 / .06), 0 2px 8px rgb(0 0 0 / .06)`.
- A shadow is for what floats: a menu, a dialog.
- Icons: one family, one line weight, 20px beside 16px text. A play sign looks centred when it is moved slightly to the right.

## Images

- Give the ratio (`aspect-ratio`, or `width` and `height`), so that the page does not jump when they load.
- One ratio in a grid. Let a gallery of finished images keep their own: `<dada-gallery>` does it.
- A thin line on the edge for pale images: `outline: 1px solid rgb(0 0 0 / .1); outline-offset: -1px`.
- Text next to the image. Over it only with a dark layer under the words.
- `loading="lazy"` below the first screen, `alt` with what the image shows (`alt=""` if it only decorates).
- A video: `controls`, `playsinline`, a `poster`. By itself only when muted, short, and with a way to stop it.
- No image yet: a plain grey box with the right ratio, and say so to the person. Never a picture that looks real and is not theirs.
