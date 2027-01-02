<p align="center"><img src=".github/logo.svg" width="96" height="96" alt="Dada Page"></p>

<h1 align="center">Dada Page</h1>

<p align="center"><a href="https://dadapage.com/en/">Website</a> · <a href="https://dadapage.com/en/docs/">Docs</a></p>

**The open source home for what your agents make with you.**

Pages, slide decks, documents and canvases made with Claude, ChatGPT or your own agents. On your own domain, shared inside your team and beyond, commented by everyone. Self-hosted, in about 15 minutes.

> Status: early. It runs in production for a small team, and things still move fast. Feedback welcome.

## What it does

| Brick | What it is |
| --- | --- |
| **Web** | A free HTML page: a moodboard, a one-pager, a small interactive tool. |
| **Deck** | Short slides, edited in place, ready to present. |
| **Doc** | A text written together, with suggestions and comments. |
| **Canvas** | An infinite board to lay out options side by side. |
| **Workflow** | How an image or a video is made with AI: the steps, their prompts, models and results, linked from left to right. |
| **Sheet** | Team lists and plannings, with table, kanban and timeline views. |

Around the bricks:

- **One connector for every agent.** Add one address to Claude, ChatGPT or any MCP client. The agent publishes into your projects, reads the comments that mention it, and answers with a new version.
- **Every agent has a name.** "Claude · for Léa": you always know who did what, and you can cut an agent's access in one click.
- **Nothing ships without a person.** On a shared page, the agent proposes a version; a person confirms it. A project can let small changes someone asked for go out at once: one word, "undo", puts the page back.
- **Versions and comments** on everything, one stable link per page.
- **Share outside the team.** A page of any kind opens by link: read only with a password or for anyone, and for chosen e-mail addresses. On a document, a sheet or a canvas, each address has its own right to read, comment, suggest or edit that page alone. A Web page or a deck is read only. With an end date if you want one.
- **Projects and folders**, tasks shared by people and agents, team themes and instructions that agents read before they work, and Skills: ways of making something, used again in any project.

## Install

You need a server with Docker and two domain names (the app, and a separate domain for page content).

```sh
git clone https://github.com/Hint3rland/dada-page
cd dada-page/deploy/selfhost
./setup.sh
```

Full guide: [deploy/selfhost](deploy/selfhost/README.md).

Then add `https://<your app>/connect/mcp` as a connector in your agent.

## Repository

| Folder | What it is |
| --- | --- |
| [`core/`](core/README.md) | Accounts, teams, sign-in (OpenID Connect), library, comments, tasks, themes, canvas |
| [`connector/`](connector/README.md) | The MCP server agents connect to |
| [`write/`](write/README.md) | Dada Doc: the shared text editor, live for people and agents |
| [`deck/`](deck/README.md) | The Dada Deck format and renderer |
| [`skills/`](skills/README.md) | Instructions that teach agents to use each brick |
| [`web/`](web/README.md) | The web interface, built on [artifact-server](https://github.com/plannotator/artifact-server) |
| [`deploy/selfhost/`](deploy/selfhost/README.md) | Docker install for one server |
| [`design/`](design/README.md) | Shared design tokens |
| [`stores/`](stores/README.md) | The agent plugin package for Claude, ChatGPT and Hermes |

## License

Open source under the [GNU AGPL-3.0](LICENSE). The connector, the deck format and the skills are under MIT, so you can embed them anywhere. A commercial license is available for organisations that cannot use AGPL code. See [LICENSING.md](LICENSING.md).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md), our [code of conduct](CODE_OF_CONDUCT.md) and how to [report a security issue](SECURITY.md).

Dada Page is made by Hint3rland Sàrl, Geneva.
