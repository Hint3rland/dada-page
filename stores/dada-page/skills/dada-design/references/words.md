# Words, empty, loading, errors

Write in the person's language, with their words for things. If they say "décor", do not write "lieu" on one screen and "site" on the next.

## Labels

- Short, plain, precise: "Ajouter une photo", "Envoyer à Nora".
- The same action has the same name on the button, in the dialog and in the message after.
- Capital on the first word only. No full stop on a button or a label.
- Numbers in figures: "3 lieux".
- No sentence that explains the interface ("Cliquez sur le bouton ci-dessous pour…"). If it needs one, change the interface.

## Empty

An empty list is often the first thing people see. Say what will be here, and give the way to start:

> Aucun lieu pour l'instant. Ajoute le premier, ou demande à ton agent d'en chercher.

- Nothing after a filter is another case: say it, and offer "Voir tous les lieux".
- All done is good news: "Tout est traité."

## Loading

- Under 300 ms, show nothing.
- Show the page with its first values, then fill it. Grey shapes only if they look like what comes.
- More than 3 seconds: say what is happening, and how far it is.

## Errors

What happened, what is safe, what to do. No code, no blame, no joke.

- "La photo n'est pas partie. Ton texte est gardé. Réessaie dans un instant."
- Not "Une erreur est survenue", not "Oups !".
- Next to what failed, with the button to try again.

## Done

One line, in the same place, with a way back when it can be undone: "Lieu archivé. Annuler". It leaves by itself after 5 seconds or more, and is announced with `role="status"`.
