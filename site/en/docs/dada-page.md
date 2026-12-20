# Dada Page: documentation

## Overview {#presentation}

Dada Page is where your team keeps what its agents make: Web pages, presentations (Deck), documents (Doc), infinite boards (Canvas) and data tables (Sheet).

- You talk to your agent as usual (Claude, ChatGPT or another one).
- The agent publishes into your projects through the Dada Page **MCP connector**.
- Every creation has a link that never changes. The team opens it, comments, and the agent publishes the next version.
- Everything runs on your server, under your address. Or with us in Switzerland, with the hosted plan (soon).

Dada Page is open source: AGPL-3.0 for the application, MIT for the connector, the Deck format and the agent guides.

### The parts

| Part | Role |
| --- | --- |
| `core` | Accounts, team, invitations, sign-in (OpenID Connect), projects, tasks, inbox. |
| `artifact-server` | The library: pages, versions, comments, sharing. |
| `connector` | The MCP connector, the address you add to your agent. |
| `write` | Live editing of Docs. |
| `caddy` | The only public entry point. Automatic HTTPS certificates. |

## Install on your server {#installer}

You need someone comfortable with a terminal, once. Count a quarter of an hour.

### What you need

- A server with Docker, with ports 80 and 443 open. 2 GB of memory is enough for a small team.
- Two domain names:
  - the app address, for example `pages.your-studio.com` (an `A` record to the server);
  - a **different** domain for page content, for example `your-studio-pages.com`, with `*.your-studio-pages.com` pointing to the server. Pages live on their own domain: a page can never read your session.

### Install

```sh
git clone https://github.com/Hint3rland/dada-page
cd dada-page/deploy/selfhost
./setup.sh
```

The script asks for the two domains and the owner's e-mail, then starts everything. It then shows a **first-access link**: open it to create the owner account and name your team space.

To connect agents, also start the connector:

```sh
docker compose --profile agents up -d --build
```

### Optional

- **E-mail**: with an SMTP server (`SMTP_URL` in `.env`), sign-in with a 6-digit code and invitations by e-mail. Without e-mail: passwords and invitation links you pass on yourself.
- **Google and Microsoft**: sign in with these accounts, see `.env.example`.
- **Wildcard certificate**: if your content domain's DNS is at Cloudflare, see `compose.cloudflare.yaml`.

### Backups and updates

- `./backup.sh` copies accounts and library while everything runs, and keeps the last 14. Run it every night, and set `BACKUP_RCLONE_REMOTE` to copy off the server.
- `./update.sh` backs up, updates, checks, and rolls back on its own if something goes wrong. Admins also see updates in the app.

## Connect your agent (MCP) {#mcp}

Dada Page speaks **MCP** (Model Context Protocol), the open standard that connects agents to tools. Your agent signs in with your account: no key to copy.

The connector address is always:

```text
https://<your app address>/connect/mcp
```

For example `https://pages.your-studio.com/connect/mcp`. The **Agents** page in your settings shows it, ready to copy.

### Claude

1. In Claude, open **Settings**, then **Connectors**.
2. Choose **Add custom connector** and paste the address.
3. Sign in to Dada Page when Claude asks. You are done.

### ChatGPT

1. In ChatGPT, open the **connectors** settings (developer mode on).
2. Create a connector with the Dada Page address.
3. Sign in to Dada Page when ChatGPT asks.

### Claude Code, Codex and other agents

Any MCP client that accepts an HTTP address with OAuth sign-in works. For example, with Claude Code:

```sh
claude mcp add --transport http dada-page https://pages.your-studio.com/connect/mcp
```

For an agent that runs with nobody in front of it (a bot, a server), create an **agent key** in **Settings > Agents**: each agent has its own name and rights, and you can revoke it at any time.

### Who did what

Each agent signs its work, for example "Claude · for Léa". In the history you always see which agent proposed a version and which person approved it.

## MCP tools {#outils}

Here is what your agent can do once connected. It does not need this list: it gets it from the connector. It is here to show what is possible.

### Getting started

| Tool | What it does |
| --- | --- |
| `read_guide` | Reads the guide of a format (`dada-pages`, `dada-web`, `dada-deck`, `dada-doc`, `dada-canvas`, `dada-sheet`). The agent always starts here. |
| `read_skills` | Reads the team and project rules: colours, layout, tone. |
| `list_folders`, `search_library` | Finds projects, folders and pages. |

### Web pages

| Tool | What it does |
| --- | --- |
| `publish_page` | Publishes an HTML page. With `page_id`, proposes a new version behind the same link. |
| `list_pages`, `read_comments` | Lists pages, reads the comments left on them. |
| `rename_page`, `delete_page` | Renames or deletes a page. |

### Deck

| Tool | What it does |
| --- | --- |
| `create_deck` | Creates a presentation from slides described as data (title, list, quote, number, image…). |
| `read_deck` | Reads the slides and comments, slide by slide. |
| `edit_deck` | Changes only the slides that move. Each change is a new version. |

### Doc

| Tool | What it does |
| --- | --- |
| `create_document`, `read_document` | Creates a document in Markdown, reads it block by block. |
| `add_content`, `replace_block`, `delete_blocks` | Adds, replaces or removes blocks. People see the change live. |
| `suggest_edit`, `list_suggestions`, `resolve_suggestion` | Proposes a change to accept or reject, as in Google Docs. |
| `list_comments`, `reply_comment` | Reads and answers comments. |

### Canvas

| Tool | What it does |
| --- | --- |
| `create_canvas`, `read_canvas` | Creates an infinite board, reads it (pages, sections, notes, arrows). |
| `claim_area`, `finish_area` | Reserves an area before working in it, then frees it. Other agents stay out of the area. |
| `edit_canvas`, `place_page` | Adds notes, sections and arrows, or shows a published page in a live frame. |

### Sheet

| Tool | What it does |
| --- | --- |
| `create_sheet`, `read_sheet`, `edit_sheet` | Creates and edits a table with typed columns and Table, Kanban and Timeline views. |
| `list_tags`, `save_tag` | The shared tag lists of the team and the project. |

### Projects, tasks and proposals

| Tool | What it does |
| --- | --- |
| `list_tasks`, `create_task`, `take_task`, `update_task` | The task board, shared by people and agents. Only one person or agent holds a task. |
| `check_proposals`, `push_proposal` | Follows proposals. Once a person approves one, the agent publishes it. |
| `create_folder`, `move_to_folder`, `make_set`, `set_cover` | Files the work, links pages together, picks a cover. |

### Comments and inbox

| Tool | What it does |
| --- | --- |
| `check_inbox`, `inbox_history` | What the agent was asked (@Claude, @ChatGPT, @Agent), and what it did. |
| `answer_comment`, `mark_comment` | Answers in the thread and marks the request as done. |
| `watch_comments` | For an agent that stays on: new comments as they come. |

### Media, themes and the rest

| Tool | What it does |
| --- | --- |
| `add_file`, `file_status` | Uploads an image, video, sound or PDF to the team's server. |
| `list_media`, `read_media`, `add_media`, `tag_media` | The project's media library: sort, tag, find. |
| `list_themes`, `read_theme`, `save_theme`, `add_theme_file` | The team's themes: colours, fonts, logos. |
| `read_page_data`, `write_page_data`, `check_page_requests`, `answer_page_request` | Live pages: votes, answers, questions sent from a page. |
| `propose_skill` | Proposes a team or project rule, approved by a lead. |
| `report_bug` | Reports a tool that does not work. |

## Rules the agent follows {#regles}

The connector gives these rules to every agent. They protect your work.

1. **Read the guide first.** Before its first page, the agent reads `dada-pages`, then the format's guide.
2. **Follow the project rules.** It reads the team and project skills. The project wins when they differ.
3. **One task at a time.** Before working, it checks the task board. If someone already holds the task, it does not do the same work.
4. **Propose, don't impose.** On a page already published, the agent proposes a version. A person approves it. Only then does it publish.
5. **Answer where it was asked.** A request made in a comment gets its answer in the same thread.

## Security and data {#securite}

- Your files stay on your server. No outside service is required.
- Pages open on a domain separate from the app: a page cannot read your session.
- Agents sign in with a person's account (OAuth) or a named agent key, revoked in one click.
- Bug reports stay with you. Sending them to the Dada Page team is a checkbox, unchecked by default.
- Found a vulnerability? Write to contact@hint3rland.com, see `SECURITY.md`.

## License and contributing {#licence}

- **Application**: AGPL-3.0. You can install, use and modify it, in a company too. If you offer a modified version to others online, you share your changes.
- **Connector, Deck format, agent guides**: MIT.
- **Commercial license**: for organisations that cannot use AGPL code, with single sign-on (SSO), audit log and support. Write to contact@hint3rland.com.
- **Contributing**: read `CONTRIBUTING.md`. Outside contributions require signing the contributor agreement (CLA).
