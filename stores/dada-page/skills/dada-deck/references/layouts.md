# Dada Deck layouts

| Layout | Use it for | Fields |
| --- | --- | --- |
| `title` | The opening slide | `kicker`, `title`, `subtitle` (author comes from the deck) |
| `section` | A chapter break, full accent colour | `kicker`, `title`, `subtitle` |
| `bullets` | A point and its 3 to 5 supports | `kicker`, `title`, `bullets` |
| `columns` | 2 to 4 options, steps or pillars side by side | `title`, `columns` (each `heading`, `body`) |
| `quote` | A customer's or expert's words | `quote`, `author` |
| `stat` | One number that carries the message | `value` ("72%"), `label`, `title` (optional context) |
| `image` | A full-bleed visual | `image`, `image_alt`, `title` (optional), `caption` |
| `image_text` | A visual and its explanation | `image`, `image_alt`, `image_side`, `title`, `body` |
| `html` | Anything else (diagram, custom grid) | `html`, sizes in `cqw` |

Text fields accept `**bold**`, `*italic*`, `` `code` `` and `[link](https://...)`. Text that is too long shrinks to fit, but it is a sign the slide says too much: move the rest to `notes`.

A rhythm that works: title, problem (`stat` or `quote`), idea (`bullets`), how (`columns`), proof (`image_text` or `stat`), ask (`bullets`), end (`section` with a thank-you line).
