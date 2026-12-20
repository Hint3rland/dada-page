# Contributing

Thank you for helping. Issues, ideas, translations and pull requests are all welcome.

## Before you start

- For a bug, open an issue with the steps to reproduce it.
- For a new feature, open an issue first so we can agree on the approach.
- For a security problem, read [SECURITY.md](SECURITY.md) and do not open a public issue.

## Work on the code

Each part is its own Node package. You need Node 22.13 or newer.

```sh
cd core        # or connector, deck, write
npm ci
npm run typecheck
npm test
```

To run the whole product locally with Docker, see [deploy/selfhost](deploy/selfhost/README.md).

| Folder | What it is |
| --- | --- |
| `core/` | Accounts, teams, sign-in (OpenID Connect), library, comments, tasks, themes, canvas |
| `connector/` | The MCP server that Claude, ChatGPT and other agents connect to |
| `write/` | Dada Doc, the shared text editor |
| `deck/` | The Dada Deck slide format and its renderer |
| `skills/` | Instructions that teach agents to use each brick |
| `web/` | The web interface, as patches on top of artifact-server |
| `deploy/selfhost/` | Docker install for one server |
| `design/` | Shared design tokens |
| `site/` | The project website |

## Pull requests

- Keep a pull request small and about one thing.
- Add or update tests for what you change. CI runs typecheck, tests and `npm audit` on every pull request.
- Write in plain, short sentences, in code comments too.

## License and CLA

Before your first pull request is merged, please sign the [Contributor License Agreement](CLA.md).
It lets the project keep offering a commercial license; you keep the copyright on your work.
See [LICENSING.md](LICENSING.md) for which license covers which part.
