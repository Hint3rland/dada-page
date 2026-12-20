# ChatGPT: plugin directory

Submitted from the OpenAI Platform dashboard, **Plugins**, by the organization owner (or a member with Apps Management Write).

## Before

1. **Verify the identity** in the dashboard's organization settings: business verification for Hint3rland Sàrl.
   The directory shows the verified name. Use a **global** data residency project (EU residency projects cannot submit MCP plugins).
2. **Record the demo video** (required for MCP review): ChatGPT with the custom connector, one page published, one deck,
   the comments read, about two minutes. Put it at a link reviewers can open (unlisted video).
3. **Build the ZIP**: `DEMO_URL=https://… stores/build.sh` → `stores/dist/dada-page.zip`.

## Upload

1. Plugins → **Upload new or existing plugin** → developer identity Hint3rland Sàrl → upload the ZIP.
2. **MCP setup**: the server URL and OAuth settings come from the ZIP (`mcp.json`: dynamic registration). No client secret.
3. **Domain verification**: the dashboard shows a token. Set it on the front door as `GATEWAY_OPENAI_CHALLENGE`,
   restart, check `https://mcp.dadapage.com/.well-known/openai-apps-challenge` shows the token alone, then verify.
4. **Scan tools**: wait for the scan; fix anything it flags on the server, then rescan.
5. **Review details**: reviewer credentials go here, not in the ZIP (see `demo-account.md`). They must work without
   an e-mailed code, SMS or 2FA.
6. **Submit for review** and tick the policy attestations. One review at a time. After approval: **Publish plugin**.

## What is already in the ZIP

- Listing: name "Dada Page", subtitle "Share what your agents make", long description (no prices or trials, as the rules ask),
  category Productivity, six capabilities, three example prompts, website/support/privacy/terms links, icons, brand colors.
- French translation of the subtitle and description.
- Five positive test cases and three negative ones (`plugin.json`, `review.test_cases`).
  They rely on the demo content: a page "Fiche presse Aube" with two open comments.
- Commerce: none.

## Rules to keep in mind

- No prices, plans, trials or upgrade links in ChatGPT: the tools never show them.
- Each tool sets `readOnlyHint`, `destructiveHint` and `openWorldHint` explicitly.
- The MCP server's origin (`https://mcp.dadapage.com`) cannot change between versions.
