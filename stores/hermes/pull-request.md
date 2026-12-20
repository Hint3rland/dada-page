# Pull request to NousResearch/hermes-agent

**Title**: plugin-catalog: add dada-page

**Body**:

Adds `plugin-catalog/dada-page.yaml`: Dada Page, an open source (AGPL-3.0) home where a team keeps what its agents
make: web pages, slide decks, documents, infinite boards and shared tables, with share links, comments and versions.

Submitted by the repository's owner (Hint3rland).

The plugin is a portable package (`plugin.json`, `mcp.json`, `skills/`) at `stores/dada-page`:
- one remote MCP server (streamable HTTP), `https://mcp.dadapage.com/mcp`, with OAuth sign-in;
- eight read-only skills (`dada-page:get-started`, `dada-page:dada-pages`, and one per brick).

Hermes surfaces used: MCP servers from a portable package, and skills. No Python, no hooks, no middleware, no Desktop UI.

**Disclosures (rule 13)**
- Network: one service, the Dada Page server at `mcp.dadapage.com` (or the person's own install, if they add it under the same name with `hermes mcp add dada-page --url … --auth oauth`).
- Credentials: OAuth only, through Hermes. The plugin stores no credential and reads no file.
- No shell commands, no background process, no telemetry, no self-update.
- The `report_bug` tool sends a short description of a failed tool to the organization's admins, and to the Dada Page team only on request.

`hermes plugins validate stores/dada-page --install-deps` passes at the pinned commit.
