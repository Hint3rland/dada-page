# Agent directories

Everything needed to list Dada Page in the agent directories. Nothing here is sent by itself: a person
submits each listing from the directory's own site.

| Directory | What is submitted | Where |
| --- | --- | --- |
| Claude (Connectors Directory) | The connector address `https://mcp.dadapage.com/mcp` and a listing | [claude.ai/directory/manage](https://claude.ai/directory/manage) |
| ChatGPT (plugin directory) | `dist/dada-page.zip`, built from `dada-page/` | OpenAI Platform dashboard, Plugins |
| Hermes Agent (plugin catalog) | `hermes/dada-page.yaml`, as a pull request to `NousResearch/hermes-agent` | GitHub |

- `dada-page/`: the plugin itself, in the [Agent Plugins](https://agent-plugins.org/specification) format
  (listing, MCP server, skills, icons). ChatGPT and Hermes read the same folder.
- `listings/`: the texts and answers for each directory's form, ready to paste.
- `hermes/`: the catalog entry and the pull request text for Hermes.
- `build.sh`: copies `skills/` into the plugin, checks the listing against the directories' limits, builds the ZIP.
  CI runs `build.sh --check`.

## Before any submission

1. The front door (`gateway/`) runs at `https://mcp.dadapage.com`, and a hosted organisation answers through it.
2. The privacy policy, terms and support pages are online: `https://dadapage.com/confidentialite.html`,
   `/conditions.html`, `/support.html`.
3. A demo organisation for reviewers, with a password sign-in (no e-mailed code, no 2FA) and sample content:
   see `listings/demo-account.md`.
4. Every tool works through the door, tested from Claude and ChatGPT as a custom connector.

The connector's tools all carry a title and the read-only, destructive and open-world hints
(`connector/src/tool-hints.ts`, checked by `connector/test/tool-hints.test.ts`).
