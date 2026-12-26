---
name: dada-sheet
description: Work on a Dada Sheet, the shared table of Dada Page (like Airtable or Notion databases), with create_sheet, read_sheet, edit_sheet, list_tags and save_tag - plannings, castings, lists of places, people, tasks, budgets, shown as a table, a kanban or a timeline.
---

# Dada Sheet

A sheet is a table shared by a team and its agents. Each **column has a type**: text, number, status, tags, people, date, link (to a Dada page, deck, doc or canvas) or check. Rows show in **views**: Table (with filter, sort, groups), Kanban (lanes by status or tag) and Timeline (a timeline between two date columns). People edit it live while you work: send only what changes.

## Tags are shared, not typed

Status, tags and people are **smart chips**, not free text. A tags column draws from a **list** ("Lieux", "Département", "Clients"). Lists belong to the team or to a project, and every sheet of that team or project uses the same tags: rename "Toit Pigalle" once and it changes everywhere.

- Write chips by name: `"Lieu": ["Quai de Seine", "Toit Pigalle"]`. A missing tag is added to the list (the result tells you which ones were new). Check spelling against `read_sheet` or `list_tags` first so you do not create near-duplicates.
- Statuses come from the team's status list: To do, In progress, Waiting, Done (À faire, En cours, En attente, Fait in a French team). Use these unless the person asks for others.
- People cells hold team members, agents and **contacts** (people outside the team, in the team's "Contacts" list). Write a first name, a full name or an e-mail. An unknown name becomes a new contact: add their role or e-mail with `save_tag` (list "Contacts", `fields`).
- A list for one project only ("Lieux" of a shoot) is made in that project: create the sheet with `folder`, or pass `folder` to `save_tag`.

## The way to work

1. **Read first.** `read_sheet` gives the columns (with their lists and tags), the views, every row with its id, the open comments and who can go in people cells.
2. **Change by names.** `edit_sheet` with only the changes: `add_row` (`values` by column name, `after` to place it), `update_row` (only the cells you give change), `delete_row`, `add_column` / `update_column` / `delete_column`, `add_view` / `update_view` / `delete_view`, `comment`. Point at a row by its id or by its first text.
3. **Dates** as `2026-12-20` or `20/12/2026`. A task with a start and an end shows as a bar on the Frise.
4. **Save a version** at the end of a piece of work: pass `version_label` ("Planning revu après la réunion") on the last `edit_sheet`.
5. **Tell the person**, with the link, what you changed in one short list.

## Shaping a new sheet

- The first text column names each row: keep it short ("Repérages de nuit", not a sentence). Long text goes in a Doc, linked in a link column.
- A planning: Name, Status, Who, Start, End, in the team's language, then what the team needs (department, place…). The Kanban groups by status and the Timeline uses start → end, lines by who.
- Prefer a tags column over a text column whenever values repeat (places, departments, clients, rooms): that is what makes filters, kanban lanes and the timeline useful.
- 5 to 9 columns is easy to read. Hide nothing the person asked for.

## Comments and requests

- Open comments show in `read_sheet` with their row and column. Do the change, then answer with a `comment` change on the same row (and column).
- People also send requests from the sheet's "Demander à l'agent" box or a row's menu. They arrive in `check_page_requests` with `sheet_id`, the view and the row in their context. Do the work, then `answer_page_request` in one or two sentences.

## Limits

- At most 1,000 changes per call. A cell is at most 20,000 characters.
- No formulas yet: compute totals yourself and say so, or put them in a Doc.
