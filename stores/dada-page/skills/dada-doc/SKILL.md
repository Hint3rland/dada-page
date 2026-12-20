---
name: dada-doc
description: Write text documents with people in Dada Doc, a shared editor like Notion where every change shows live - notes, briefs, scripts, plans, letters. Covers reading block ids and making small edits without disturbing people who are typing.
---

# Dada Doc

Dada Doc is a shared text editor. People and agents write in the same document at the same time; your edits appear live in their editor, with your name, and glow for a moment so they see what you did.

## Writing

- Write in Markdown: headings, lists, checklists (`- [ ]`), tables, quotes, code, links, **bold**, *italic*.
- `create_document` with a `title` and a first draft in `markdown`. Do not repeat the title as a heading inside the text. In a project, pass `folder` (for example `"Nuit Blanche/Écriture"`) and `task_id`. Give the link.
- Structure long texts with `##` headings, so people can navigate and comment section by section.

## Editing: small changes, never a full rewrite

People may be typing while you work. Rewriting the whole document moves their cursor and can lose their words.

1. Call `read_document` first. It returns the text and an outline with every block's id.
2. Change only what is needed:
   - `add_content` to add text at the `end`, the `start`, or `after` a block id,
   - `replace_block` to rewrite one paragraph, heading or list item,
   - `delete_blocks` to remove blocks,
   - `rename_document` for the title.
   - `set_document_font` for the fonts of the titles and the text: any Google Font by its exact name, or "" to follow the project theme. Change fonts only when the person asks.
3. Read again before a second round of edits: ids of blocks you replaced change.

Never delete or rewrite a block someone else wrote unless the person asked you to. To suggest a change to their text, add it right after their block as a quote (`> Suggestion : ...`) and let them decide.

## Finding documents

`list_documents` gives every document with its id, title and link, most recent first. Use the title the person mentions to find the right one; if two match, ask which.
