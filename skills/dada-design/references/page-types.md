# Kinds of page

Find the closest kind, take its order, then adapt it. The blocks named here are in `blocks.html` (kit) and `blocks-more.html` (more).

## A page to read: one-pager, brief, note, proposal

- **Order**: title, one sentence that says it all, the decision or the date expected, the parts, what comes next.
- **Phone**: one column, 16px text.
- **Computer**: text in a column of 70 characters at most (`.read`). Facts (date, budget, contacts) in a side part (`.split`), not lost in the text.
- **Blocks**: head, split, key numbers, steps.
- **Avoid**: every paragraph in its own card. If people will rewrite the text together, make a Doc instead.

## A dashboard: follow a state

- **Order**: what needs someone now, then 3 to 5 key numbers, then the details.
- **Phone**: the numbers two by two, the table as a list.
- **Computer**: numbers on one line, then a main part and a side part. Dense is fine, if it lines up.
- **Blocks**: key numbers, filters, table, bars.
- **Avoid**: a chart for two values, a number without its period or its unit, ten numbers of the same size.

## A moodboard or a gallery: look and compare

- **Order**: the intent in one sentence, then the images, in groups with a name.
- **Phone**: one or two columns, captions under the images.
- **Computer**: rows of the same height, each image with its own proportions. `--row` makes them bigger or smaller.
- **Blocks**: gallery (`<dada-gallery>`, one for each group, filled from the media library), cards.
- **Avoid**: text over images, captions that show only on hover, cropping a frame that matters (use `object-fit: contain`).

## The mockup of an app

- **Order**: draw the screen people use most first, with believable content.
- **Phone**: one thing at a time: the list, then the item with a way back. Two to five places: a bar at the bottom (block "dock"). More: the side menu becomes a drawer.
- **Computer**: side menu, list, detail. The detail takes the space that is left.
- **Blocks**: side menu, dock, filters, menu of actions, empty state.
- **What it does is played**: it reacts, nothing is kept. Say so in one line on the page. Use living data only when people will really use it.
- **Avoid**: three columns squeezed on a phone, buttons that do nothing without saying so. Several screens: one page each, placed on a Canvas or linked with `make_set`.

## A small tool or a form: do one thing

- **Order**: what it does, the fields, the button, the result right below.
- **Phone**: one column, the button as wide as the fields.
- **Computer**: fields on one side, the result on the other, when the result changes live.
- **Blocks**: fields, split, message.
- **Avoid**: asking what you do not use. To keep the answers, make it a living page (guide `dada-web`).

## An event or an announcement: come, or book

- **Order**: what, when, where, the price and the button, all in the first screen. Then the programme, the practical details, and the button again.
- **Phone**: the date and the button without scrolling. The programme in one column, each hour beside its title.
- **Computer**: the whole programme in one look, not one screen for each line.
- **Blocks**: head, steps, fields, folding parts. The look comes from the event: often `own-style.md`.
- **Booking**: a living page works for people who have an account on this Dada Page. For the others, a link or an e-mail. Ask which one if they did not say. A page does not take payments.

## A poster or a cover: one strong image

- Freest of all. One idea, one very big element, few words.
- Sizes in `clamp()` with `vw`, so that it holds on a phone. Check that no word is cut in two.
- Set the ratio with `aspect-ratio` when it must look the same everywhere.
- The kit's blocks do not help here. The theme's colours and fonts do.

## A long page

- More than five parts: put the list of the parts at the top (on a computer, in a side part that stays in view). See `navigation.md`.
- More than about ten screens on a phone: make several pages and link them with `make_set`.
