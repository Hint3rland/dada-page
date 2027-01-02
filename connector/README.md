# Dada Page connector

One connector for Claude, ChatGPT and other agents: one address to add, and the agent can make pages (Web), slide decks (Deck) and documents (Doc), read people's comments, learn how to use each brick (skills), and report bugs.

It is a remote MCP server built on the [MCP Apps](https://github.com/modelcontextprotocol/ext-apps) standard, which both Claude and ChatGPT support. Behind it, an [artifact-server](https://github.com/plannotator/artifact-server) instance stores the pages, their versions and comments. The connector only uses artifact-server's public MCP endpoint and never changes its code.

## Tools

| Tool | What it does |
| --- | --- |
| `publish_page` | Publishes one self-contained HTML page, or a new version of an existing page (`page_id`). |
| `list_pages` | Lists recent pages with their `page_id`. |
| `read_comments` | Reads the open comments on a page, so the assistant can publish a version that answers them. |
| `create_deck` | Creates a slide deck (Dada Deck) from structured slides and publishes it. |
| `read_deck` | Reads a deck's slides and its open comments, grouped by slide. |
| `edit_deck` | Changes a deck with small edits, or replaces it whole. New version, same link. |
| `ask_to_publish` | Changes to published pages and decks wait for a person. This asks them once, at the end of the work: one question, two answers (publish, refuse), with the page drawn above it only when there is something to see. With several changes, each has its line: the person can untick the ones that are not ready, and open the detail of any. The only card of the connector (MCP Apps): a card means "Dada Page needs you", so no other tool shows one. The card asks the server where its question stands, so a "yes" written in the chat or a chat opened again never leaves dead buttons. Apps without cards ask with their own question (elicitation) or in words. |
| `edit_page` | Changes a word, a price, an image or a line in a page, without sending it whole. When the person asked for it in the chat and the project allows it, a small change is published at once; otherwise it waits for a yes. |
| `undo_change` | The person wrote "undo" ("annule"): puts back the version before the agent's last change. |
| `answer_proposal` | The person answered in words: passes them on, then publishes or drops the changes. |
| `ask_to_delete` | Asks the person to delete pages or folders, or to empty the archives, on the same card: what goes, "Keep" or "Delete". Core says what goes and does it only on their yes, with their rights. |
| `answer_deletion` | The person answered in words: passes them on. Enough for the archives, where everything can come back; emptying them needs the press of a button. |
| `list_documents`, `create_document`, `read_document`, `add_content`, `replace_block`, `delete_blocks`, `rename_document` | Dada Doc, forwarded to the Doc (Write) server when `WRITE_MCP_URL` is set. Edits show live in people's editors. |
| `read_page_data`, `write_page_data`, `check_page_requests`, `answer_page_request` | Living pages (core's `/id/api/live`), with the library: read and change what a page saved, and answer the questions people sent from a page. |
| `list_folders`, `search_library`, `create_folder`, `move_to_folder` | Projects and folders (core's library), when `LIBRARY_URL` or `OAUTH_ISSUER` is set. `publish_page` and `create_deck` also take `folder` (a path such as `Nuit Blanche/Repérages`) and file what they publish. |
| `list_techniques`, `use_technique`, `save_technique`, `rate_technique` | The team's Skills, called techniques in the code (core's `/id/api/techniques`), with the library: find one, read it stage by stage with its files and prompts, take it up in another project, save a way of doing things from the conversation. A save that leaves a question without an answer comes back with the list. Scripts, settings and prompts are saved only after the person's yes. `rate_technique` passes on the person's stars, and where an agent got stuck. Guide: `dada-technique`. |
| `check_inbox` | Lists open comments that ask the agent (@Claude, @ChatGPT, @Agent, @IA) and have no agent answer yet, across recent pages and decks. |
| `answer_comment` | Replies in a thread as the agent (marked 🤖) and resolves it, or leaves it open to ask a question back. |
| `read_guide` | Returns one of the [skills](../skills/README.md), for hosts that do not load skills themselves. |
| `report_bug` | Records a bug the agent hit: in `DATA_DIR/bug-reports.jsonl`, and as a GitHub issue when `BUG_GITHUB_REPO` is set. |

## Comments for the agent

A comment cannot wake a Claude or ChatGPT conversation. So a comment with @Claude (or @ChatGPT, @Agent, @IA) waits in its thread. The next time the person works with the agent, `check_inbox` finds it: an open thread whose last agent mention comes after the last agent reply. Nothing is stored apart from the comments themselves. The agent does the work, then `answer_comment` replies (starting with 🤖) and resolves the thread. A new @mention in the same thread asks again.

Mentions of people (@Léa) are e-mailed by core (`/id/api/mentions`), not by the connector.

## Skills

The skills in [`../skills`](../skills/README.md) are served with the official Skills over MCP extension (`skills/list`, `skills/get`, `skill://` resources), so hosts that support it (Claude Code, Claude in beta) load them on their own. Other hosts (ChatGPT) see the `read_guide` tool, and the server instructions tell the agent to read `dada-pages` first.

## Bug reports

Agents call `report_bug` when a tool keeps failing or does something clearly wrong. Each report keeps the problem, the tool, the item id, the agent's name and, with sign-in on, who was signed in; the tool asks agents not to paste people's content. Reports go to `DATA_DIR/bug-reports.jsonl`. With `BUG_GITHUB_REPO` and `BUG_GITHUB_TOKEN`, each also opens an issue labelled `agent-report`. At most 30 reports an hour are accepted.

## Sign-in

With `OAUTH_ISSUER` set, the connector is an OAuth protected resource, as the MCP authorization spec asks: it publishes `/.well-known/oauth-protected-resource/mcp`, answers 401 with a `WWW-Authenticate` pointer when there is no token, and checks each token's signature (the issuer's JWKS), issuer and audience (`CONNECTOR_RESOURCE_URL`). Claude and ChatGPT then sign the person in through the Dada Page core service. The person's id and workspace go with each bug report and to Dada Write (`X-Dada-User`).

The deck tools use the renderer in [`../deck`](../deck/README.md). They tag every deck `deck` (the library shows a "Modifier" button for those) and return `edit_link`, the page where people edit the text in place.

With `DADA_INTERNAL_SECRET` set, the connector also serves two routes for core only: `GET /internal/deck/:id/page` (the editor page) and `POST /internal/deck/:id/save` (text edits from people, published as a new version in their name). `DECK_EDITOR_BASE` sets the editor address (default `<OAUTH_ISSUER>/deck/`).

## Run it

Needs Node 22 or newer and a running artifact-server.

```sh
npm install
npm run build:ui
ARTIFACT_SERVER_URL=http://127.0.0.1:8787 \
ARTIFACT_SERVER_TOKEN=... \
FRAME_DOMAINS=http://127.0.0.1:8787 \
npm run dev
```

| Setting | Meaning |
| --- | --- |
| `ARTIFACT_SERVER_URL` | The artifact-server instance, by its public URL (behind the self-host proxy, the internal address answers 403). |
| `ARTIFACT_SERVER_TOKEN` | A service token for it. Keep it out of the repo. |
| `ARTIFACT_PROJECT_ID` | Optional project to publish into. |
| `WRITE_MCP_URL` | Optional. Dada Write's agent endpoint, e.g. `http://write:3002/mcp`. |
| `SKILLS_DIR` | Folder of skills. Default: the repository's `skills/`. |
| `DATA_DIR` | Where bug reports are kept. Default `./data`. |
| `BUG_GITHUB_REPO`, `BUG_GITHUB_TOKEN` | Optional. Open a GitHub issue for each bug report. Reports go public if the repository is public. |
| `OAUTH_ISSUER` | Optional. The sign-in server (Dada Page core). Turns sign-in on. |
| `CONNECTOR_RESOURCE_URL` | With `OAUTH_ISSUER`: this endpoint's public URL, the audience tokens must carry. |
| `DADA_INTERNAL_SECRET` | Optional, with `OAUTH_ISSUER`. Trades the person's token for a 10-minute artifact-server token (core's `/internal/exchange`), so pages show who made them. Falls back to the service token if refused. |
| `CONNECTOR_SECRET` | Optional, without sign-in. The endpoint becomes `/mcp/<secret>`. |
| `CONNECTOR_BODY_LIMIT` | Optional. The biggest request an agent may send. Default `16mb` (Express alone stops at 100 kB). |
| `DADA_WEBSITE_URL` | Optional. The website shown next to the connector in the agent's list. Default `https://dadapage.com` (or the organisation's address). |
| `FRAME_DOMAINS` | Optional, comma-separated origins the card may frame. |
| `PORT` | Default 3001. |

## Check it

```sh
npm run typecheck
npm test
CONNECTOR_URL=http://localhost:3001/mcp npx tsx test/e2e.ts   # needs both servers running
CONNECTOR_URL=http://localhost:3001/mcp ARTIFACT_SERVER_URL=... ARTIFACT_SERVER_TOKEN=... npx tsx test/e2e-deck.ts
CONNECTOR_URL=http://localhost:3001/mcp npx tsx test/e2e-all.ts   # skills, Write (needs WRITE_MCP_URL), report_bug
```

To see the card as a chat would show it, run the `basic-host` example from the ext-apps repo against `http://localhost:3001/mcp`.

## Known limits

- Without `DADA_INTERNAL_SECRET`, artifact-server gets one service token and records the connector, not the person, as the author. Write gets the person in a header only.
- Dada Sheet has no tools yet.
- Pages cannot load scripts or stylesheets from other websites (artifact-server's security rules). The tool description tells the assistant to inline everything.
