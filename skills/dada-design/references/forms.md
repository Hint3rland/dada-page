# Fields and forms

Submitting a `<form>` is blocked in a published page. Use the click of a button, and Enter in the last field. To keep or share the answers, make a living page (guide `dada-web`).

## Ask less

- Only what you use. Guess the rest, or ask later.
- One column. Two short fields side by side only when they are one thing (city and postcode, start and end).
- More than 7 fields: groups with a title, or steps.

## Each field

- **Label above**, always visible. The example inside the field disappears when people write: it never replaces the label.
- Say which ones are optional: "Téléphone (facultatif)". The others are needed.
- Help below, before the error: "Une phrase suffit."
- 16px of text, or an iPhone zooms in. 44px high on a phone.
- The width says what is expected: short for a year, wide for a title.
- The right keyboard: `type="email"`, `type="tel"`, `type="url"`, `inputmode="numeric"`. `autocomplete` for a name or an e-mail.
- Never block pasting. Remove the spaces at both ends yourself.

## Which control

| Choice | Use |
| --- | --- |
| Yes or no, at once | Switch, or a checkbox |
| One of 2 to 5 | Radio buttons, all visible |
| One of 6 or more, or a state to change on each row of a list | `<select>` |
| Several | Checkboxes |
| A date | `<input type="date">` |
| A text of more than one line | `<textarea>`, 3 lines or more |

The label of a radio button or a checkbox can be clicked too, and the pair is 44px high.

## Errors

- Check when people click the button, or when they leave a field. Not at the first letter.
- Next to the field: what is wrong and how to fix it. "Écris une date après le 8 janvier", not "Date invalide".
- In red (`var(--red)` in the kit), with a sign or a word. Link it with `aria-describedby` and `role="alert"`.
- Go to the first error. Never erase what was written.

## Sending

- The button says what will happen: "Proposer ce lieu".
- While it works, no second click. If it fails, say so, keep the text, offer to try again.
- When it is done, say what happens next, in the same place: "Merci. Nora te répond demain."
