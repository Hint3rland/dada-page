# Dada Page for Obsidian

A small Obsidian plugin that links your vault to [Dada Page](https://dadapage.com):

- **Your notes, found from Dada.** The notes of the folders you choose are sent to Dada Page. You and your agents
  (Claude, ChatGPT, others, through the Dada Page connector: `search_sources`, `read_source`) can find and read them.
  Nothing is changed in your notes. Notes you delete are taken out of Dada too.
- **A copy of Dada in your vault.** Your Docs, Sheets, Decks and Canvases arrive as Markdown in a folder of the vault
  (`Dada Page` by default), with a link back to Dada at the top. It is a copy: it is never sent back, and what you
  change there is replaced at the next round.

It works wherever your vault lives (your computer, a server, Obsidian Sync, a NAS, Syncthing, Git…), because Obsidian
calls Dada Page, never the other way round. It works with the hosted Dada Page and with a self-hosted one.

## Set up

1. In Dada Page: Réglages > Outils reliés > Obsidian > **Créer une clé**. Copy the key (`dpo_…`) and the address.
2. Install the plugin (see below), then open its settings in Obsidian and paste the address and the key. **Tester**.
3. Choose the folders to send (one per line; empty sends the whole vault).

The plugin then runs every 15 minutes, and on demand (command "Dada Page: Synchroniser maintenant", or the ribbon icon).
To cut it, use **Couper** next to the key in Dada Page: the key stops working and your notes leave Dada's index.

## Install

Until the plugin is in Obsidian's community list, install it by hand:

```sh
cd obsidian && npm ci && npm run build
mkdir -p <vault>/.obsidian/plugins/dada-page
cp main.js manifest.json <vault>/.obsidian/plugins/dada-page/
```

Then turn it on in Obsidian: Réglages > Modules complémentaires.

Obsidian's community list reads `manifest.json` at the root of a repository and takes `main.js` and `manifest.json`
from its releases. To list it there, this folder is published as its own public repository (one release per version).

## Code

- `src/sync.ts`: the work, without Obsidian (tested in `test/`, also against the real core of this repository).
- `src/main.ts`: Obsidian's side: settings, timer, status bar, how the vault is read and written.

The server side is in `core/src/connections-routes.ts` (`/id/api/obsidian/*`). MIT license.
