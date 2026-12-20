# Front door (mcp.dadapage.com)

One connector address for the agent directories (Claude, ChatGPT, Hermes): `https://mcp.dadapage.com/mcp`.
Hosted Dada Page has one connector per organisation (`https://<org>.dadapage.com/connect/mcp`), but a
directory listing takes a single address. The door gives it one, without becoming a place that sees or keeps content.

## How it works

1. The agent finds the door's sign-in (OAuth metadata) and registers (dynamic registration, or a client metadata document).
2. The person is asked which organisation: `studio` for `studio.dadapage.com`.
3. The door registers in that organisation under the agent's own name ("Claude", "ChatGPT"…), like any agent.
   The person signs in and agrees **in the organisation**, under its own rules (members, roles, cut agents).
4. The organisation gives the door a token for its connector. The door keeps it encrypted and gives the agent its own token.
5. Each MCP request is passed through to the organisation's connector, with the organisation's token. Streams pass as they come.

## What the door keeps

- The agents that registered, and the door's registration in each organisation.
- For each sign-in: the organisation's address and its tokens, encrypted with `GATEWAY_KEY` (AES-256-GCM).
- Its own tokens, as hashes only. Access tokens last 1 hour, refresh tokens 30 days.

It keeps no request or answer, no page, title or comment, and logs no body.
If the organisation cuts the agent or the person, the next request fails, the sign-in is dropped, and the agent asks again.

Self-hosted Dada Page does not need the door: add `https://<your address>/connect/mcp` directly.

## Run it

```
GATEWAY_PUBLIC_URL=https://mcp.dadapage.com \
GATEWAY_KEY=$(openssl rand -base64 32) \
npm start
```

Settings: see `src/main.ts`. Behind Caddy: `mcp.dadapage.com { reverse_proxy 127.0.0.1:4100 { flush_interval -1 } }`
(`flush_interval -1` keeps server-sent events flowing).

## Tests

`npm test` runs the whole sign-in and pass-through against a fake organisation.
