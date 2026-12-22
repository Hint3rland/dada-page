# Buttons, menus of actions, dialogs

## Which button

| | Use it for | How many |
| --- | --- | --- |
| Main (`.btn.primary`) | What most people came to do | One per area |
| Plain (`.btn`) | The other useful actions | Two or three |
| Text (`.btn.text`) | What is there just in case: "Annuler", "Tout voir" | A few |
| Icon (`.btn.icon`) | Known signs only: close, more, search | With an `aria-label` |
| "..." menu | Everything used less | One per area |

- The main button is in the text colour: black on white, light on dark. In the brand's colour only when the team chose a theme for its brand (`read_theme` does not say "applies from: default").
- Same height, corners and text size for all. Only the fill changes.
- A verb and its object: "Ajouter un lieu", not "OK" or "Valider". Keep it on one line.
- An address is a link (`<a>`), an action is a button (`<button>`). Never a `<div>`.

## Where

- The main action sits where the eye ends: at the right of the title on a computer, under it on a phone, after the last field in a form.
- In a dialog, the main button is on the right, "Annuler" on its left. On a phone, the main button is on top, as wide as the sheet.
- Actions on a row of a list: visible, or in a "..." menu at the end of the row. Never only on hover.

## Every state

- **Hover**: a slight change of the fill, inside `@media (hover: hover)`, or it stays stuck after a touch.
- **Pressed**: a clearer change, at once.
- **Keyboard**: `:focus-visible` with a 2px line, 2px away.
- **Working**: the button keeps its words and its width, shows that it works, and refuses a second click.
- **Not possible yet**: keep it active and say what is missing on click. A grey button does not explain itself.
- To touch: 44px on a phone. A smaller sign gets a larger invisible area.

## Menu of actions

- `popover` and `popovertarget`: it closes on Escape and outside by itself. A sheet from the bottom on a phone, next to its button on a computer.
- Three to seven actions, the most used first, the one that removes last, after a line.
- An action that opens something else to fill in ends with "…": "Renommer…".

## Dialog

- For a short question or 1 to 4 fields. More than that: a page, or a side part.
- `<dialog>` with `showModal()`: it keeps the keyboard inside, and gives the focus back when it closes.
- The title is the question ("Archiver ce lieu ?"), the buttons are the answers ("Archiver", "Annuler").

## Removing something

- Easy to undo: do it at once, and show "Lieu archivé. Annuler" for some seconds.
- Impossible to undo: a dialog that names the thing and what is lost, with a button that says it: "Supprimer 12 photos".
- The message sits above the buttons or the bar at the bottom of a phone, never over them.
- Do not ask to confirm what is harmless: people stop reading.
