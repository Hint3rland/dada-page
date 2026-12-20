# Claude: Connectors Directory

Submit at [claude.ai/directory/manage](https://claude.ai/directory/manage) → **Submit new** → **MCP connector**.
Any paid Claude plan can submit. Anthropic scans it and, by default, lists it as a Community connector.
Escalations: mcp-review@anthropic.com.

## 1. Connection

- Server URL: `https://mcp.dadapage.com/mcp`
- Users connect to different URLs: **no** (the front door serves every hosted organisation).

## 2. Tools

Synced from the server. Every tool has a title and its hints; nothing should be flagged.

## 3. Listing

- **Name**: Dada Page
- **One-liner** (≤ 200): Publish the pages, slide decks and documents you make with Claude to your team's Dada Page, with a stable link, comments and versions.
- **Description** (≤ 2,000):

  > Dada Page is an open source home where a team keeps what it makes with its agents: web pages, slide decks, documents, infinite boards (Canvas) and shared tables (Sheet).
  >
  > Ask Claude for a one-pager, a deck or a brief, and it publishes it to your team's Dada Page. You get a stable link to share. People open it, comment on a block or a slide, and Claude reads the comments and publishes a new version behind the same link. Changes to a published page or deck are sent as proposals that a person confirms first.
  >
  > With Dada Page, Claude can:
  > - publish a self-contained HTML page (a one-pager, a mockup, a small tool) and update it later;
  > - create and edit slide decks, one slide at a time;
  > - write documents with people: add, rewrite, suggest edits and answer comments;
  > - work on a shared board and a shared table with Kanban and timeline views;
  > - file work in projects and folders, follow the project's task board and the team's shared skills.
  >
  > Other agents (ChatGPT, Hermes, your own) can work on the same pages. Dada Page is hosted in Switzerland, or installed on your own server (AGPL-3.0).

- **Categories**: Productivity; Design; Documents (choose the closest of the portal's list)
- **Documentation URL**: https://dadapage.com/docs/
- **Privacy policy URL**: https://dadapage.com/confidentialite.html (English: https://dadapage.com/en/confidentialite.html)
- **Support contact**: contact@hint3rland.com (page: https://dadapage.com/support.html)
- **Icon**: `stores/dada-page/assets/logo.png` (512 × 512)
- **Slug** (permanent): `dada-page`

## 4. Use cases

- Primary use cases: publish a web page or one-pager and share its link; make a slide deck; write a document with the team; answer the team's comments with a new version; keep work in projects.
- What users need first: a Dada Page account and an organization (hosted on dadapage.com, with a 7-day trial; or self-hosted).
- Reads and writes data: **both**.

## 5. Company

- Company: Hint3rland Sàrl · https://dadapage.com
- Primary contact: (the owner's e-mail for review updates)

## 6. Authentication

- Authentication requirement: **Required**.
- Method: **OAuth 2.0**, with dynamic client registration (the front door registers Claude itself). No client ID or secret to enter.

## 7. Data handling

- The API is **our own** (the Dada Page server).
- Personal health data: **no**. Sponsored content: **no**.

## 8. Test & launch

Paste the text of `demo-account.md` (reviewer section), with the password filled in.
Confirm every tool was run, from Claude as a custom connector.

## 9. Compliance

Seven acknowledgments, all required. Our answers: no first-party API of someone else, no financial transactions,
no AI media generation, no prompt injection in tool descriptions, no collection of conversation data, public documentation online.

## 10. Review and submit

Read the quality warnings, then submit.
