# Dada Page web interface

Our own interface for the hosted library, built on top of
[artifact-server](https://github.com/plannotator/artifact-server).
artifact-server keeps doing the hard parts (storage, versions, comments,
sharing, sign-in). We replace what people see.

It follows the shared design system in `design/tokens.css`: white, Notion-like,
serif titles, one red accent, French.

## What changes

- **Library**: all pages from every folder, gallery with live thumbnails or a
  list, search, folders and recent pages in a foldable sidebar
  (`Ctrl/Cmd + \`).
- **Page**: serif title, grey pills (version, date, access), the page itself,
  a floating dock (Comment, Present, Open alone, Download).
- **One side panel** for comments, versions (restore an old one) and info.
- **Sharing** is core's window, the same for every kind of page (patch 0154). artifact-server's own, restyled, stays for a library without core.
- **Sign-in**: no more "Sign in required" screen. With a team login (OIDC) the
  app sends people straight to the sign-in page. The "no access" page is
  restyled and in French.
- The old artifact-server interface stays reachable with `?classic=1`.

Screens: `screens/`.

## How it is kept

Two patches on artifact-server `main` at `3bc81d4` (v0.1.2 + 75 commits):

1. `0001` Dada theme and French for artifact-server's own screens.
2. `0002` The Dada shell: `apps/web/src/dada/` (shell, icons, thumbnails, CSS),
   French for the comments panel, thumbnails allowed by the CSP.

Build:

```sh
web/build.sh ~/Documents/GitHub/artifact-server-dada
```

It clones artifact-server if needed, creates a `dada-pages` branch, applies the
patches and builds `dist/web`. Then deploy the usual way from that folder.
Always rebuild `dist/web` before deploying.

## Known limits

- Page type (Canvas, Deck, Write, Sheet) is not stored yet. The connector
  should tag pages so the library can show it.
- Upstream browser tests still expect English text.
- Thumbnails load each page in a small sandboxed frame: fine for tens of pages,
  to revisit for hundreds.

## Patch 0008 (11 Dec)

- Comments panel is our own (`dada/comments.tsx`): one composer, Ouverts / Résolus, avatar, quote, small actions on hover.
- Hover to comment: a light red tint and hairline, no technical label ("Paragraph"), red comment markers (pnpm patch of `@plannotator/ui` bridge script).
- Page covers are drawn by the app's own review frame (no preview lease, so no new content subdomain or certificate per card), with a shimmer while loading.
- Nested folders from Dada core (`/id/api/library`): create, sub-folders, rename, delete when empty, drag a page or a folder onto a folder. Without core the sidebar falls back to artifact-server projects.
- Settings rebuilt: section list on the left, one column of grouped rows (Profil, Équipe or Membres, Pages publiques, Claude et ChatGPT, Clés d'accès).
- Motion and surface tokens in `dada/motion.css` are adapted from Pond (Copyright (c) 2026 Raphael Salaja, MIT License, https://github.com/raphaelsalaja/pond); the notice is kept in that file.

## Patch 0009 (11 Dec)

- « Nouvelle page » lets a person create without an agent: write a page (title, text, headings, lists, quote, link, image), import a file (HTML, image, PDF), or start an empty deck (core `POST /id/deck/new`, PR 13, then `/id/deck/<id>`). Publishing uses the same upload plan as the CLI, with the browser session.
- Pages written here carry the tag `note`; « Modifier » reopens them in the editor and publishes a new version behind the same link.

## Patch 0012 (11 Dec): Pond wave 1

- Sliding hover fill: one soft background glides between rows of the sidebar, menus, settings and share lists.
- Stacked toasts (bottom right): new ones stack, they fan out on hover, timers pause while hovered. Moving, renaming or deleting a folder or a page offers « Annuler ».
- Text and icons change in place (« Copier le lien » → « Lien copié », comment count, connector copy).
- Visible keys: N (new page), ⌘K / Ctrl+K (search), C (comment on a page), Échap to leave comment mode. Hidden on phones.
- Focus ring only when using the keyboard, not after a click.
- Settings > Profil > Apparence > Animations: « Comme le système », « Réduites » (fades only), « Complètes ». Stays on the device.
- Lists that scroll fade at their edges.
- Code in `dada/pond.tsx` and `dada/pond.css`, adapted from Pond (Copyright (c) 2026 Raphael Salaja, MIT License, https://github.com/raphaelsalaja/pond); the notice is kept in those files.
- Screens: `screens/32-*.png` to `screens/39-*.png`.

## Patch 0026 (13 Dec): Pond wave 2

- Changes waiting for a person: a small card at the bottom of the page (who proposes what, « Voir les changements », « Refuser », « Confirmer », several proposals one by one, can fold to a pill). The decision waits 5 seconds behind a toast with « Annuler » before it reaches core (`POST /id/api/proposals/:id/confirm|refuse`). Replaces the proposals pill in the page header.
- Pick several pages: a round tick in each card's corner (and in list rows), Shift picks a range, ⌘A / Ctrl+A picks all, Échap lets go. A dark bar floats at the bottom: « Ranger dans… » (every folder, with « Annuler »), « Copier les liens », « Tout ».
- Space: quick look at the page under the pointer, grown from its card; ← → for the next one, Entrée opens it.
- G then a letter: T all pages, B inbox, P projects and tasks, R settings; a chip shows the choices while it waits. « ? » opens the list of every key.
- Share in steps: « Plus d'options » slides to a second step and back, the dialog eases to the new height.
- Illustrated empty states: empty library, empty folder, no search result, no comments.
- One accent colour: soft tints, hover, focus ring and text on accent derive from `--d-accent` in oklch. Settings > Profil > Apparence > « Couleur d'accent » tries six colours on the device, ready for team themes to set it.
- Wave 1 on the newer screens: « Copier pour l'agent » and key copies change in place, the @ mention menu gets the sliding hover.
- All new texts go through `t()` with English.
- Code in `dada/pond2.tsx` and `dada/pond2.css`, adapted from Pond (Copyright (c) 2026 Raphael Salaja, MIT License, https://github.com/raphaelsalaja/pond); the notice is kept in those files.
- Screens: `screens/43-*.png` to `screens/56-*.png`.

## Patch 0038 (17 Dec): the sidebar of a project, sets

- Home lists the projects only, one row each (no tree). A click enters the project.
- Inside a project the sidebar is the project's: « ‹ » back to home, the project's name (a click lists the other projects), Rechercher, Boîte de réception, Nouvelle page, then Accueil du projet, Tâches, the project's folders, and Réglages du projet at the bottom.
- A folder that is a set (core `PUT /id/api/library/folders/:id/set`, connector `make_set`) shows its pages in the sidebar, in tab order, under their short labels.
- The tabs of a set are core's `/id/nav.js`, loaded by the shell, Doc (Write), Sheet and Canvas alike. It reads the page from the address and asks core which set holds it. Each brick's top bar has an empty `[data-dada-nav-slot]`: the tabs go there, on the bar's one line, and the page's own title (`[data-dada-nav-title]`) is hidden. A page with no slot gets a thin strip across its top (`--dada-nav-h`).
- The tabs look like a browser's: the icon of the page's kind and its short name, a thin line between them, the open one a filled block. People who may edit the set get « + » after the tabs (a panel to add a page of the project, or make a new Doc, Sheet or Canvas in the set's folder) and « Détacher » on a tab under the mouse (the tab goes, the page stays).
- Patch 0101 (after 0100, which brings the page's `dada` script): a Web page works like a Doc. On the left, its index from its headings (three or more): the Doc's dash rail, titles on hover, or pinned open as a panel (kept on the device); the page's `dada` script reports the headings and scrolls on request, since the page has no address of its own. At the bottom, the Doc's floating bar: Versions, all comments, Présenter, then Lire / Modifier / Commenter. The top bar keeps ←, the tabs, Partager and « … ». The rails (Doc and Web) are centred with `translate`, so their opening animation no longer makes them flicker.
- Back on a page goes to the folder that holds it (Doc: `/id/library/back`).
- The folder path in the top bar sits on one line, every step the same size. On a computer with the sidebar open it is hidden (the sidebar shows where you are); the search field sits beside Nouvelle page, and the page count on the line of Galerie and Liste.
- Screens: `tests/browser/dada-nav-capture.ts` with core's `test/dev-nav.ts`.

## Patch 0102 (17 Dec): card covers

- Covers are kept by Dada core (`/id/api/library/covers`, `core/src/covers.ts`), one per page, deck, Doc, Canvas, Sheet or folder, as a small JPEG (640 × 400). The whole team sees them at once.
- Found in the background, once per version (`dada/covers.ts`): the page's first picture in its HTML; else the page is drawn in a hidden review frame and a small script inside it (`review-frame/cover-probe.ts`) takes the biggest picture, video frame or canvas, or a snapshot of the top of the page. A deck shows its first slide. A Doc: its first picture, else its first words (Write: `GET /api/docs/:id/cover`). A Canvas: its biggest picture, else an overview. A Sheet: its first rows.
- Folders and projects keep their tilted sheets; each sheet shows a picture from inside when there is one (up to three). « Nouvelle page » also offers « Dossier » inside a project.
- « Changer la couverture » on every card (pictures of the page, a sent picture, a view of the page, back to automatic). Agents: `set_cover` in the connector.
- Numbered 0102 so it applies after 0100 (it changes review-frame.tsx after it). Styles in `dada/covers.css`.

## Patch 0142 (23 Dec): English by default

- The interface opens in English. French stays one click away: Settings > Profile > Appearance > Language. A choice already made on a device is kept.
- French is still written in the code and English comes from `dada/i18n.ts`. Every new text goes through `t()` and needs its English line there.
- The other screens (core, Médias, Sheet, Canvas, Docs, the Deck editor) follow the same choice. The interface keeps it on the device (`dada-lang` in localStorage) and in a cookie of the same name, which the server reads. No choice means English.
- In those screens too, French is written in the code, through `tr`, and English comes from `core/src/lang/en.json`, `en-apps.json`, `en-scripts.json` and `write/web/en.ts`. A new text without its English line fails `core/test/lang.test.ts`. Names, comments and content written by people are never translated.
- Agents read English: tool descriptions and the cards in Claude or ChatGPT (French when the agent app is in French).

## Patch 0144 (27 Dec): favourites in the side menu

- The side menu lists only the projects and folders the person keeps as favourites, then « À ranger ». Every project is on the home page. What was deleted is there too, at the bottom, under « Archives ».
- « Équipe » is the organisation's team, wherever one is; its title names the organisation (patch 0152). The people of a project are behind « Partager », at the top of the project: its page says « Film Nord / Partage », and the project stays the selected row. One row of the menu leads to one place, and one row at a time is selected. To ship: this server with core, or before it. Check: `tests/browser/dada-team-share.ts` with core's `test/dev-people.ts`.
- The star on a card (on hover) or « ⋯ » adds or removes a favourite. Favourites are personal and kept by core (`PUT /id/api/library/folders/:id/favorite`).
- One « ⋯ » menu for a project or a folder (`dada/folder-menu.tsx`): in the side menu, on a card, and beside the name of the open folder. « Changer la couverture » of a folder is in it.
- One « ⋯ » menu for a page of any kind (`dada/page-menu.tsx`): on its card, on its line in the list, and once open. « Renommer », « Changer la couverture », « Supprimer ». A Doc, a Sheet and a Canvas keep the « ⋯ » of their own bar: it asks the app with a message (`dada-page-menu`).
- « Supprimer » puts a page, a folder with all it holds or a project in the archives (`dada/archives.tsx`): nobody sees or opens it, its public link closes, and « Restaurer » brings everything back as it was. For the public link of a Web page or a Deck, this server asks core (`POST /id/api/library/gone`, remembered 5 seconds); if core does not answer, the last answer holds.
- « Vider les archives » erases for good, after a question. Only a lead of the project may, or someone for a page they made and deleted. Core (`core/src/archives.ts`) asks each brick to erase what it keeps; here `src/local/dada-pages.ts` (`POST /api/v1/dada/pages/erase` and `/rename`, with `DADA_INTERNAL_SECRET`). What fails stays in the archives. The photos and videos of the media library stay (with their folder, see 0145), and so do backups and the version history kept by core.
- « Archiver le projet » is gone from the menus: there is one place to put things away. The projects archived before are listed in the archives, can be opened and restored, and emptying leaves them alone.
- Deleting, emptying and renaming this way are for people in their browser: core refuses an agent. An agent asks its person first, in the chat (`core/src/removals.ts`, the connector's `ask_to_delete`).
- To ship: core, connector and write first or together, then this server.
- « Nouveau » on the home page also makes a project.
- Check: `tests/browser/dada-favorites.ts` with core's `test/dev-nav.ts`.

## Patch 0145 (28 Dec): folders that hold photos and videos

- A folder that held only photos and videos of the media library was shown as « Vide ». Its card now counts them, sub-folders included, and shows them as its cover when its pages give fewer than three pictures. A cover chosen by a person stays.
- The open folder has a « Médias » card that opens its photos in Médias. It no longer says « Ce dossier est vide ».
- Deleting such a folder asks first, and says how many photos go to the archives with it.
- « Vider les archives » never leaves photos without their folder: a folder that holds some, here or in a sub-folder, loses its pages and stays in the archives with them, to be restored. A folder with only photos has nothing to erase.
- Core gives the numbers and the thumbnails (`media`, `thumbs` in `/id/api/library/tree`; `media` in `/deleted`; `kept` in the answer of `/deleted/empty`). To ship: core and connector first or together, then this server.
- Check: `tests/browser/dada-folder-media.ts` with core's `test/dev-nav.ts` (needs ffmpeg).

## Patch 0148 (28 Dec): members and guests in the subscription

- « Réglages > Abonnement » counts the members, at their price, and shows the guests on their own line: free, no limit.
- Core gives the number (`guests` in `/id/api/plan`): guests of a project, and people who opened a page shared with their address. An older core does not send it, and the line stays out.
- Changing someone's place in the team (admin, member, guest) is on core's page, « Réglages > Équipe ». Core tells this server (`POST /api/v1/members/:id/role`).
- Check: core's `test/dev-people.ts` runs a team with members, guests and invitations.

## Patch 0149 (28 Dec): the agent's chat keeps its keys, its project and its conversation

- Letters typed in the agent's chat no longer trigger the one-key shortcuts (N, G, C, ?, Space). The chat lives in a shadow root, so `isTyping` now looks at the real field (`composedPath`), not at its container.
- « Accueil » in the menu leads to the home of the project one is in. A second click, from there, leads to all the projects.
- A Doc, Sheet or Canvas just made was not in the list yet, so the button on its left said « Accueil » and left the project. It now leads back to the project, and the list is read again.
- A Web page or a Deck just made by the agent was not in the list yet either: Dada took it for « À ranger » and the chat changed conversation. The list is now read again, and the project on screen stays until the answer. Check: `tests/browser/dada-new-page.ts` with core's `test/dev-nav.ts`.

## Patch 0150 (29 Dec): a newer chat shows the « Nouvelle version · recharger » button

- The agent's chat goes online on its own schedule, not with Dada Page. The dark button at the bottom of the menu now shows for it too.
- The agent's script names its build (`window.DadaAgentPanel.build`), and its service names the one online in `/dada-panel.json` (`{ "build": "…" }`). The menu compares them when the chat loads, then every 10 minutes while the tab is looked at. An agent that does not give its build changes nothing.
- The click fetches the script again before it reloads: the browser may still hold the old one.
- To ship: core first (it lets `/id/agent/dada-panel.json` through), then this server.
- Check: `tests/browser/dada-new-chat.ts` with core's `test/dev-nav.ts`.

## Patch 0151 (29 Dec): the selected row of the side menu

- Only the project or folder on screen is selected, or the one that holds the open page. In a folder that is not a favourite, no row is selected. Before, the closest favourite above it was, as if one were there.
- Check: `tests/browser/dada-favorites.ts`.

## Patch 0153 (29 Dec): the team's Skills in the side menu

- « Skills », under « Médias », opens core's page `/id/techniques`: the ways of doing things the team keeps, to use again in any project. It belongs to the organisation: inside a project the row is the same.
- Core says who sees it (`team` in `/id/api/techniques/count`). A guest has no row, and neither has a server whose core is older.
- The bar at the top says « Skills ». On one of them, the arrow goes back to the gallery. No chat beside these pages.
- To ship: core and connector first or together, then this server.
- Check: `tests/browser/dada-techniques.ts` with core's `test/dev-techniques.ts <folder of pictures>` (needs `logo.mp4` in the folder for the film).

## Patch 0154 (30 Dec): one « Partager » window for every kind of page

- « Partager » on a Web page and a Deck opens core's window (`/id/share.js`), the one of a Doc, a Sheet and a Canvas. First an e-mail address, and Send: that person gets a message with the link and opens the page with a code sent to them, whatever the link's own setting. Then who can open it, and the link: only the people invited, anyone who has the password, or anyone who has it. Under « Plus d'options »: an end date, downloads on or off, and who opened it. The people invited to a Web page or a Deck read it, nothing more.
- A visitor sees it in a frame without the site's origin: its code reaches no cookie, no account and no page around it.
- The public addresses already sent (`/artifacts/<id>`) keep working. The window says that such a page is open to anyone. Inviting someone leaves it open; choosing who may open it closes that address first.
- « Liens techniques », under « Plus d'options », keeps what only this screen has: the link of this version, the page alone, the text for an agent, the file. The old window shows on a library without core.
- « Réglages > Pages publiques », its text for an agent and the « Accès » of a page count both: the page's own address and the link of the window. Core gives the second one (`shared` in `/id/api/library/tree`).
- To ship: core first, then this server. With an older core, the old window shows.
- Check: `tests/browser/dada-share.ts` with core's `test/dev-nav.ts`.

## Patch 0155 (2 Jan): the Workflow, a kind of its own

- « Nouveau › Workflow » makes one and opens it in the pages column. Core files it as a Canvas: only its id (`wfl_`) tells them apart. Here it has its own name, icon and colour, in the gallery, the list, the feed, the archives and a folder's card.
- Its cover is the picture of its last AI step that has one. Without one, its icon.
- The « Nouveau » menu closes when a Canvas, a Workflow or a Sheet opens beside it. Before, it stayed open.
- To ship: core first, then this server. An older core makes a Canvas instead.
- Check: `tests/browser/dada-workflow.ts` with core's `test/dev-nav.ts`.
