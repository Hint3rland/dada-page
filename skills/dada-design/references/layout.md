# Layout: phone and computer

## Write for 375px, then add

```css
.area { display: grid; gap: 24px; }                                  /* phone: one column */
@media (min-width: 768px)  { .area { grid-template-columns: 1fr 1fr; } }              /* tablet */
@media (min-width: 1024px) { .area { grid-template-columns: minmax(0, 1fr) 320px; } } /* computer */
```

- Change the layout where the content gets tight, not for the name of a device. 768 and 1024px suit most pages.
- For a list of cards, no breakpoint: `grid-template-columns: repeat(auto-fill, minmax(min(100%, 256px), 1fr))`.
- For a block used in a narrow and in a wide place, use a container query (`container-type: inline-size`, then `@container (min-width: 480px)`).

## What becomes of each thing on a phone

| On a computer | On a phone |
| --- | --- |
| Two columns | One, the most useful first |
| Side menu | A bar at the bottom for 2 to 5 places, a drawer for more |
| List and detail side by side | The list, then the detail with a way back |
| Table of 4 columns or more | A list, each value with its name |
| Row of filters | One line that scrolls |
| Row of 4 buttons | The main one, and a "..." menu |
| Dialog in the middle | A sheet from the bottom |

Keep the same content. Hiding something on a phone means it is lost for half the people.

## Nothing sideways

The usual causes, and the fix:

- A fixed width: use `max-width`, `minmax(0, 1fr)`, `min(100%, 480px)`.
- A long word, a link, a file name: `min-width: 0` on the part of the grid or flex row, and `overflow-wrap: break-word` (`anywhere` for e-mails and codes).
- A wide table, a drawing, some code: its own box with `overflow-x: auto`. The page stays still.
- `100vw`: it counts the scrollbar. Use `100%`.
- An image: `max-width: 100%; height: auto`.

Do not hide the problem with `overflow-x: hidden` on the page: the content is still cut.

## Heights

- `100dvh` for a full screen, never `100vh`. Prefer `min-height`, so that long content can grow.
- Near the edges of a phone: `padding-bottom: max(16px, env(safe-area-inset-bottom))`.
- One part that scrolls inside the page is fine on a computer. On a phone, let the page scroll. In a drawer or a sheet, add `overscroll-behavior: contain`.

## Space and order

- 4, 8, 12, 16, 24, 40, 64px. Inside a group 4 to 12, between items 16 to 24, between parts 40 to 64.
- The space around a group is bigger than the space inside it. That alone shows what goes together.
- Line things up: one left edge for titles, texts and tables. Few different edges make a calm page.
- Side margins: 16px on a phone, 32px on a computer, and a page of 1200px at most, unless it is an app or a wall of images.
- The order on the screen is the order in the HTML: the keyboard and screen readers follow it.
