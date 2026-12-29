@AGENTS.md

# Dada Page

The open source home for what agents make with people: Web pages, Decks, Docs, Canvas and Sheets,
self-hosted under your own domain, with one connector for Claude, ChatGPT and other agents.
Start with `README.md` and `CONTRIBUTING.md`.

## Rules for agents working here

- This repository is (or will be) public. Never commit secrets, server addresses, client or project
  names, real people's names or e-mails, prices or strategy. Tests use fictional names (Camille, Nora, Léa, Sam).
- Each folder is its own Node package (`core`, `connector`, `deck`, `write`, `obsidian`): run `npm ci`, `npm run typecheck`
  and `npm test` in each one you change. CI runs the same on every pull request.
- The web interface is a series of patches on artifact-server (`web/patches`, base in `web/build.sh`).
  After changing one, check that the whole series still applies (`git am`) and builds.
- Product name in text: "Dada Page". Technical ids keep the old spelling (skill `dada-pages`,
  images `dada-pages/*`, the install folder, cookies) so running installs and agents keep working.
- Write in plain, short sentences, in code comments too. The interface is in French first.
