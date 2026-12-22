# Tables, numbers, charts

## Table

- Text on the left, numbers on the right with `font-variant-numeric: tabular-nums`, so that units line up under units.
- The first column names the row, and it is the link.
- Thin lines between rows. No vertical lines, no grey on every other row.
- The unit in the title of the column ("Coût, €"), or after each number. Not both.
- On a phone, a list: each value with its name (`data-label` in the kit). When people compare columns, keep the table in a box that scrolls, with the first column fixed (`position: sticky; left: 0`).
- More than 30 rows, or people will change the values: make a Sheet and link to it.

## Key numbers

- Three to five. The number is big, its name is small and just below or above.
- Always with a period or a comparison: "12 lieux, 4 de plus que lundi".
- Round: "1,4 M€" on a dashboard, the exact figure in the table.
- A rise is not always good. Say it in words, not only with a green arrow.

## Numbers and dates

- In the reader's language: `new Intl.NumberFormat("fr-FR")`, `new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "long" })`.
- A space that does not break between a number and its unit: `120&nbsp;€`.
- Plurals: "1 lieu", "2 lieux", "Aucun lieu".

## Chart: first, is it needed?

| To show | Use |
| --- | --- |
| One value | A big number |
| A comparison | Horizontal bars, sorted |
| A change over time | A line |
| Parts of a whole | One bar in pieces, 5 at most |
| Exact values | A table |

- Draw it with HTML, inline SVG or `<canvas>`. No library: outside scripts are blocked.
- The title says what to see: "Le son prend un tiers du budget".
- Write the names on the chart itself rather than in a legend on the side.
- Bars start at zero. Few lines behind, in `var(--theme-line)`.
- One strong colour for what matters, grey for the rest. `var(--theme-chart-1)` to `-6` when there are several series, always the same colour for the same thing.
- Never the colour alone: a name, a value, a pattern.
- On a phone, fewer marks on the axis, and horizontal bars rather than vertical ones. An SVG with a `viewBox` shrinks its text too: check that it stays at 12px or more, or draw the labels in HTML.
- A sentence with the main values in `aria-label`, or the table below.
