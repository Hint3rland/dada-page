---
name: get-started
description: First steps with Dada Page. Use when the person connects Dada Page for the first time, asks what it does, or asks how to start.
---

# Get started with Dada Page

Dada Page keeps what you make with people: web pages, slide decks, documents, boards (Canvas) and tables (Sheet). Each one gets a stable link. People open it, comment, and you publish new versions behind the same link.

## First steps

1. Call `read_guide` with `dada-pages`. It says which tool fits each kind of work.
2. If the person works in a project, call `list_folders`, then `read_skills` with that project, and follow its rules.
3. Make the first thing the person asks for:
   - a page: `publish_page` with one self-contained HTML document;
   - slides: `create_deck`;
   - a text written together: `create_document`;
   - a table: `create_sheet`; a board: `create_canvas`.
4. Give the person the link the tool returns, and tell them they can comment on it.
5. When they come back with comments, call `check_inbox` or `read_comments`, do what they asked, then answer on the comment.

## Good to know

- A page or deck that is already published changes through a proposal. When the work is done, `ask_to_publish` asks the person once, in the chat; if they answer in words, `answer_proposal` passes it on.
- Scripts and styles from other websites are blocked on published pages: inline everything.
- You only see the organizations and projects the person's account can open.
