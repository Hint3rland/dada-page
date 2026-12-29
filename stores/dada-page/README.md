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
- **Code on your machine**: none. The plugin is a server address and Markdown skills.
- **Local files**: only when you ask. The `dada-web` skill can send a big file you choose (a video, an image) from your computer to your Dada Page,
  with a fixed `curl` command written in the skill. Only two values come from the server (the upload address and the part size). The command keeps them
  as plain text, checks the address is your Dada Page over HTTPS, and sends parts of 16 MB at most.
  The agent asks you first, every time. Nothing else on your disk is read.
- **Text from other people**: team skills and comments are written by your colleagues or guests. The skills tell the agent to use them only for
  the work in Dada Page, and to ask you before any local file, command, other service, sharing, deletion or role change.
- **Background work**: none. No telemetry, no self-update.
- **Sent to other people**: bug reports (`report_bug`, to your Dada Page admins, and to the Dada Page team if you ask or if an admin turned on sharing), prompts, code or parts of
  the conversation that a team rule asks to write down, the prompt of an image, a video or a sound saved with it (`made_with`, or inside the file
  for Stable Diffusion pictures), shares and invitations.
  The skills tell the agent to show you what goes where and wait for your yes.
- **Seen by the people of a project, guests included**: the tasks the agent creates or takes, and the pages and files it puts there.
  The skills tell the agent to say so once per project. It does not ask each time.
- **Kept in the history of a page or deck**: the sentence in which you asked for a small change, when the agent passes it on.
  Everyone signed in who can open it, guests included, can read it.
- **Guides**: the skills in this package are the pinned guides. `read_guide` returns the server's copy and is used only when an app cannot load skills.

## Privacy

Hosted Dada Page: [privacy policy](https://dadapage.com/confidentialite.html) · [terms](https://dadapage.com/conditions.html).
A self-hosted Dada Page keeps everything on your own server, under your own rules.

Contact: contact@hint3rland.com

## License

MIT, like `connector/` and `skills/`. The Dada Page server is AGPL-3.0: see the repository's `LICENSING.md`.
