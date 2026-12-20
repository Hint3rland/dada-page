# End-to-end checks

Two browser scripts (Playwright) that run against a live install. They were run on 11 Dec 2026 against
`compose.yaml` with `DADA_CADDY_GLOBAL=local_certs`, `DADA_DOMAIN=app.dada.test`,
`DADA_CONTENT_DOMAIN=dadacontent.test`, `DADA_OWNER_EMAIL=owner@studio.test`, `DADA_MAIL_TRANSPORT=log`
(the scripts read codes and links from `docker compose logs core`) and the names mapped to 127.0.0.1.

- `team-flow.cjs`: first-access link, e-mail code, name, team space open to @studio.test, the owner opens the
  library, invites someone by e-mail, the guest joins with a code and opens the library, a colleague at
  @studio.test joins without an invitation. Start from an empty install.
- `agent-flow.cjs`: what Claude or ChatGPT does: finds the sign-in server from the connector's 401,
  registers itself, the person signs in and approves, the agent gets a token and publishes a page.
  Run after `team-flow.cjs`, with the `agents` profile on.

```sh
NODE_EXTRA_CA_CERTS=root.crt node team-flow.cjs     # root.crt: docker compose cp caddy:/local-ca/root.crt .
NODE_EXTRA_CA_CERTS=root.crt node agent-flow.cjs
```
