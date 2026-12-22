# Menus and moving around

Choose by what the menu does:

| It takes people to | Use |
| --- | --- |
| Another page of the project | `make_set`: Dada Page draws the same tabs on each page |
| Another part of this page | A list of the parts |
| Another view of the same content (list, calendar) | A choice of 2 to 4 |
| Fewer items of a list | Filters |
| Another screen of an app you are drawing | The side menu |

If the person asks for a menu of their own, make it. Dada Page only gives advice about it, it does not hold the page.

## Rules for all

- Where people are is always visible, with more than a colour: a weight, a line, a light fill. A chosen filter is a full pill in the text colour, with its text in the background colour. The current row of a side menu or a list takes `--soft`, and bolder text. Never a mid grey: it looks dirty, and like something switched off. `--press` is only for the moment of the touch. Add `aria-current="page"` on a link, `aria-pressed="true"` on a filter.
- One or two words for each entry, the same kind of word everywhere (all nouns, or all verbs).
- Seven entries at most on one level. More: group them under small titles.
- One level at a time. A menu inside a menu gets lost on a phone.
- The order never changes from one page to the next.

## Filters

- One line that scrolls sideways, cut on the edge so that people see there is more. Never two or three lines.
- "Tous" first, with the number of items. Show the count of each filter when it helps to choose.
- A filter with nothing keeps its place, and the list says that it is empty.
- More than 7 filters, or several kinds: one "Filtrer" button that opens a menu, and the chosen ones shown beside it.

## A choice between views

Two to four options, side by side, one always chosen (block "choice"). It changes the view at once. If something must be confirmed first, use a list of radio buttons in a form instead.

## The parts of a long page

- On a computer, a list in a side part that stays in view (`position: sticky; top: 24px`). On a phone, the same list at the top of the page.
- Give each part an `id`, and `scroll-margin-top: 24px` so that its title is not stuck to the edge.

## Side menu, for the mockup of an app

- On a computer, always there, about 240px. On a phone, a bar at the bottom when there are 2 to 5 places (below), else a drawer behind a button with an `aria-label`.
- The drawer closes when people choose, touch outside, or press Escape. `popover` does all of it.
- An icon helps to find an entry again. It never replaces the word.

## A bar at the bottom of a phone

For an app with 2 to 5 places of the same importance (block "dock"). Icon and word, 48px high at least, with `padding-bottom: env(safe-area-inset-bottom)`. No action in it, only places. Leave room for it under the page, and put messages above it.

The current place: icon and word in the text colour, the word bolder, the icon with a thicker line (or its filled version). The others are muted. No grey or coloured block behind it: on a bar this small, it weighs more than the page.
