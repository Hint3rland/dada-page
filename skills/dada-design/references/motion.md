# Motion

Most pages need none. Add motion to answer a gesture, or to show where something comes from or goes.

## How long

| What | Time |
| --- | --- |
| A button answers | 100 to 150 ms |
| A menu, a fold, a change of state | 150 to 250 ms |
| A drawer, a sheet, a dialog | 250 to 400 ms |
| An opening scene, seen once | Up to 800 ms |

Going away is faster than coming in.

## How

- Move `transform` and `opacity` only. `width`, `height`, `top` make the page stutter.
- Name what moves: `transition: transform .2s, opacity .2s`. Never `transition: all`.
- Fast at the start, soft at the end: `cubic-bezier(.23, 1, .32, 1)`.
- `transition` for what people control, since it can turn back halfway. `@keyframes` only for a scene that plays once.
- From its origin: a menu grows from its button (`transform-origin`), a sheet comes from the edge.
- Small moves: 8px, or a scale of .97. A pressed button at `scale(.98)` is enough.

## Do not

- Make every part appear on scroll: people wait to read, and comments point at things that are not there yet.
- Move what people do ten times a day: filters, tabs, keyboard shortcuts.
- Loop anything next to a text. More than 5 seconds: a way to stop it.

## Always

```css
@media (prefers-reduced-motion: reduce) { * { animation: none !important; transition: none !important; } }
```

The page must be complete without motion. Nothing starts hidden and waits for a script to show it.
