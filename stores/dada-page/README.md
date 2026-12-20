# Dada Page plugin

The Dada Page connector and its skills, packaged as one [Agent Plugin](https://agent-plugins.org/specification).
The same folder is uploaded to the ChatGPT plugin directory and listed in the Hermes Agent plugin catalog.

- `plugin.json`: the listing (name, descriptions, links) and the ChatGPT review details.
- `mcp.json`: the Dada Page MCP server, `https://mcp.dadapage.com/mcp`, with OAuth sign-in.
- `skills/`: how to use Dada Page well. A copy of the repository's `skills/` folder plus `get-started`.
  Do not edit the copies here: edit `skills/` at the root, then run `stores/build.sh`.
- `assets/`: the icons.

## What it does

Your agent publishes web pages, slide decks, documents, boards and tables to your team's Dada Page,
reads the comments people leave, and publishes new versions behind the same link.

You need a Dada Page account and an organization: hosted on [dadapage.com](https://dadapage.com)
(in Switzerland), or installed on your own server ([install guide](https://dadapage.com/docs/)).

## Use your own address (self-hosted, or one organization)

The plugin points at `https://mcp.dadapage.com/mcp`, which asks you to sign in and choose an organization.
To use your own install instead, add the server under the same name with your address. In Hermes:

```
hermes mcp add dada-page --url https://pages.your-studio.com/connect/mcp --auth oauth
```

## What it sends and where (disclosure)

- **Network**: the plugin talks to one service, the Dada Page server it points at (`mcp.dadapage.com`, or your own address).
  It reads and writes only in the organizations your account can open.
- **Sign-in**: OAuth. Your agent gets an access token from Dada Page; the plugin stores no password and reads no other credential.
- **Local files**: none. The plugin has no code that runs on your machine: it is a server address and Markdown skills.
- **Background work**: none. No telemetry, no self-update.
- **Bug reports**: the `report_bug` tool sends a short description of a failed tool to your Dada Page admins, and to the Dada Page team only if you ask for it.

## Privacy

Hosted Dada Page: [privacy policy](https://dadapage.com/confidentialite.html) · [terms](https://dadapage.com/conditions.html).
A self-hosted Dada Page keeps everything on your own server, under your own rules.

Contact: contact@hint3rland.com

## License

MIT, like `connector/` and `skills/`. The Dada Page server is AGPL-3.0: see the repository's `LICENSING.md`.
