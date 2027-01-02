# core

Accounts, team, invitations, and the sign-in server (OpenID Connect and OAuth) shared by every
Dada Page brick. See `docs/backend.md` for how it fits.

## Run

Needs Node 22.13 or newer (it uses the built-in SQLite).

```sh
npm install
DADA_PUBLIC_URL=https://pages.example.com DADA_INTERNAL_SECRET=... npm start
```

| Setting | Meaning |
| --- | --- |
| `DADA_PUBLIC_URL` | Public HTTPS address of the app. The issuer is `<url>/id`. |
| `DADA_CONTENT_DOMAIN` | The separate domain for page content. Used to approve certificates. |
| `DADA_OWNER_EMAIL` | Only this email can create the first account. |
| `DADA_MODE` | `selfhost` (default) or `hosted`. |
| `DADA_DATA_DIR` | Folder for `core.sqlite`. Default `./data`. |
| `DADA_INTERNAL_SECRET` | Shared secret for calls between services on the private network. |
| `CONNECTOR_RESOURCE_URL` | The connector's public address. Default `<url>/connect/mcp`. |
| `ARTIFACT_SERVER_INTERNAL_URL` | How core reaches the library's public origin. Default `DADA_PUBLIC_URL`. |
| `DADA_PRODUCT_NAME` | Name on pages and e-mails. Default `Dada Page`. |
| `SMTP_URL` | Optional e-mail through any SMTP server, e.g. `smtp://user:pass@smtp.example.com:587`. |
| `RESEND_API_KEY` | Optional e-mail through Resend's API (our hosted offer). |
| `DADA_MAIL_TRANSPORT` | `smtp`, `resend`, `log` (prints e-mails, tests only) or `none`. Default: picked from the two above, else `none`. |
| `DADA_MAIL_FROM` | Sender. Default `<product> <connexion@<app host>>`. |
| `DADA_GOOGLE_CLIENT_ID`, `DADA_GOOGLE_CLIENT_SECRET` | Optional "Continuer avec Google". Redirect: `<url>/id/oauth/google/callback`. |
| `DADA_MICROSOFT_CLIENT_ID`, `DADA_MICROSOFT_CLIENT_SECRET` | Optional "Continuer avec Microsoft". Redirect: `<url>/id/oauth/microsoft/callback`. Add the optional claims `email` and `xms_edov` in Entra: only addresses Microsoft verified are accepted. |
| `DADA_FREE_MAX_MEMBERS` | Hosted: people allowed on the free plan. Default 3. |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_ID` | Hosted: subscriptions. Without them, `/id/billing` says payments are not set up. |

## Pages and endpoints

| Path | What |
| --- | --- |
| `/id/setup/<token>` | First run: the one-time link printed in the log ("Premier accès"). Only someone who can read the server's log can claim the install. |
| `/id/login`, `/id/logout` | Sign in and out. With e-mail: a 6-digit code and a one-click link (10 minutes, 5 tries, works only in the browser that asked). Without e-mail: a password. |
| `/id/oauth/<google\|microsoft>` | Optional sign-in with Google or Microsoft. |
| `/id/welcome`, `/id/space`, `/id/ready` | First time: your name, your team space (optionally open to everyone at your e-mail domain), then "C'est prêt". |
| `/id/team` | Members (they make the subscription), guests (free) with their projects, open invitations. Owners and admins change someone's place there. |
| `/id/invite/<token>` | Accept an invitation. |
| `/id/connect` | The address to add in Claude or ChatGPT. |
| `/id/switch/<team>` | Switch to another team you belong to. |
| `/id/signup` | Hosted: sign in, then create a team. |
| `/id/billing` | Hosted: plan, subscribe, manage payment. Webhook at `/id/billing/webhook`. |
| `/id/.well-known/openid-configuration` | Sign-in server discovery. Registration at `/id/reg`. |
| `/id/library` | Projects: a sidebar tree of projects, folders and sub-folders, and what each holds. `/id/library/f/<id>` a folder, `/id/library/i/<id>` an item, `/id/library/go/<id>` a stable link to anything. |
| `/id/api/library/*` | The library as JSON, for the connector, Dada Write and the web app. See `src/library-routes.ts`. |
| `/id/api/live/*` | Living pages: a page's shared data and the questions it sends to the agent. See below and `src/live-routes.ts`. |
| `/id/api/mentions/*` | @mentions in comments: `GET /people?q=` suggests the team and the agents, `POST /` e-mails the people a comment mentions. See `src/mentions.ts`. |
| `/id/api/comments/*` | Comment statuses (open, seen, doing, resolved, dismissed), intent, priority, who resolved, message roles, and the event feed (`GET /events?after=N`, or a live stream with `Accept: text/event-stream`). The comments stay in artifact-server. See `src/comments.ts`. |
| `/id/internal/*` | Service calls only. Caddy blocks them from outside. |

## Agents

Every agent a person connects (Claude, ChatGPT, their own agent) gets its own id, `agt_` + 16 hex characters, a name and a responsible person. One agent per person, team and OAuth client.

- The consent screen names the agent ("Claude veut rejoindre Studio comme ton agent") and lets the person rename it.
- Access tokens keep the person as `sub` and add the agent as the actor, in the RFC 8693 shape: `act: { sub: "agt_…", name, kind }`, plus `agent_id`. `/id/internal/exchange` carries `act` on, returns `agent.label` ("Claude · pour Camille") and refuses a cut agent.
- `/id/agents`: my agents and the team's. Rename, cut access. Cutting removes that agent's grants and tokens only. An admin can cut any agent of the team.
- `GET /id/api/agents`: the team's agents as JSON (for @mentions and author pills).
- Connections made before agents existed get their agent on their next token.

## Versions (git)

Every save is a version kept with git, on this server only: one repository per team in `<DADA_DATA_DIR>/git/<team id>`, one folder per item (`pages/<id>/index.html`, `decks/<id>/deck.json`). The commit author is the person; when an agent acted, the committer is the agent and the message carries `Agent: agt_… (name)`. The Docker image installs git.

- `POST /id/api/versions` `{ kind, ref, title, content, file? }` (bearer token from the connector, or a browser session): saves a version, `unchanged: true` when nothing changed.
- `GET /id/api/versions/:kind/:ref`: history, newest first, each with `label` ("Claude · pour Camille").
- The connector saves a version after `publish_page`, `create_deck` and `edit_deck`.

Design: the "Humains, agents et versions" proposal (12 Dec 2026).

## Projects, folders and links

A project is a folder with no parent; folders nest without limit. Items point at content stored
elsewhere (a page or deck in artifact-server, a Dada Write document) by `kind` + `ref`.
Everyone in the team sees a folder unless it, or a folder above it, is restricted to some people;
owners and admins see everything. Documents record what they mention (`PUT /id/api/library/links`)
and every project, folder or item shows what links to it.

API callers: the browser (session cookie, JSON only, same site), the connector (the person's bearer
token), or another Dada service with `x-dada-internal-secret` and `x-dada-user: <email>`.

## Living pages

A published page can keep data between visits and send questions to the agent. The page itself
cannot reach core (it runs in a sandbox on another domain): its `dada.*` calls go to the viewer
(the patched artifact-server interface, `web/patches/0100-*`), which asks the person once per page
and calls `/id/api/live` with the person's session.

- Data: JSON values under keys, per page and team, in three scopes. `shared` one value for everyone;
  `mine` one value per person that everyone reads and only its author writes (votes, sign-ups);
  `private` only its author (and their own agent) reads it. 64 KB a value, 2,000 values and 5 MB a page.
  Each write gets a sequence number; `GET /changes?since=N` returns what changed, deletions included.
- Questions to the agent: `POST /pages/:page/requests` files one; the agent lists open ones
  (`GET /requests`) and answers (`POST /requests/:id/answer`) through the connector.
- Consent: in the browser, writes and questions need the person's yes for that page (`PUT /consent`).
  The agent acts for its person and needs none.
- Instant answers (optional): with `DADA_AI_API_KEY` set, `POST /pages/:page/ai` sends one prompt to
  Claude (`DADA_AI_MODEL`, default `claude-opus-5-5`; `DADA_AI_EFFORT`, default `low`;
  `DADA_AI_PER_HOUR` per person, default 60). Off by default: it costs money on that key.
- A page filed in a project the person cannot see is refused (404), like the project itself.

## Private files

A media file (`/id/media/<id>/<name>`) opens for whoever has its address: pages live on another domain,
which has no session. A project can close them (Partager, at the top of the project > Photos, vidéos et PDF; `files_private` in
`/id/api/projects/:id/members`, changed by a person, never by an agent). See `src/media-access.ts`.

- A file belongs to the folder it is filed in and, when it was found in a page, to that first page's folder.
  It is private when one of them is in such a project. It then needs the session of someone who sees it
  there, or a key: `/id/media/<id>~<key>/<name>`, good for 6 to 12 hours. Pasting its address in a page of
  another project never opens it there: file a copy in that project.
- Keys are added when a page is shown, never saved: by core and the app for the person looking, by
  artifact-server for a page on the pages' domain (`POST /id/internal/media/keys`), public links included.
  A page only shows the private files of its own project. Agents get addresses with a key.
- A gallery's .zip (`/id/media/zip/<name>?f=<id>~0,…&k=…`) takes one key joined from the keys of its files. One
  file that may not be opened refuses the whole .zip. Any new route that serves media must ask `MediaAccess`.
- Files copied by a browser or a shared cache before the change are out of reach.
- An address built piece by piece in a page's script gets no key: write it whole.

## Skills (« techniques » in the code)

Ways of making something that work, kept once at the root of the organisation and used again in any project
(`src/techniques.ts`, routes in `src/techniques-routes.ts`, pages in `src/techniques-page.ts`). `/id/techniques`
shows the list, `/id/techniques/<id>` one skill. Agents write them (the connector's `save_technique`, guide
`dada-technique`); people look, take one with their choices, give stars and may remove.

- `GET /id/api/techniques?q=&result=`, `/count`, `/:id?version=`, `/:id/file?name=`; `POST /id/api/techniques`;
  `PATCH`, `DELETE /:id`; `POST /:id/restore`, `/:id/use {project_id?}`,
  `/:id/rate {stars?, words?, subject?, picture?, project_id?, stuck?}`.
- For the team only: a guest gets 403. Anyone in the team saves one; its author, an owner or an admin changes or
  removes it. Each change keeps the version before.
- It is written in stages (`src/technique-stages.ts`). Each one answers six questions: what comes out, why, how
  exactly, the trap, what to start from (scripts, files, a prompt), who says yes. It may show a refused and an accepted
  picture. The first skills have a flat list (`steps`, `watch`) instead: they still work and show as before.
- `PATCH` with `stages`: a stage is known by its `id`, or the same title. Only what is sent in it changes, and the
  stages that are not sent stay. A new stage or another order needs the whole list, `{id}` for one that stays.
  `{id, remove: true}` takes one out.
- Before a save, an answer that is missing stops it (422, `incomplete`), and so does a key or a password in any text or
  file (`src/technique-secrets.ts`; 422, `secret`). A vague one comes back too (422, `unclear`): `checked: true`
  saves it as it is. « Not noted » is an answer, kept as nothing and not shown.
- Its pictures and its files are copies: they stay when the first ones go, and as long as a version shows them. One that
  the whole team cannot see needs `share_picture` or `share_files`, once the person agreed (409, `closed_picture`,
  `closed_file`). A script is always served as a text.
- A use is one line: who, which agent, which project, on what, how many stars. The same person within 24 hours is one
  use. What was tried in a project shows only to those who see that project; the counts show to all.
- `stuck` notes what an agent was missing at a stage. The whole team reads it there, until a change names it in `solved`.
- To look at it: `npx tsx test/dev-techniques.ts [folder of pictures]`.

## Media library

Photos, videos and sounds filed in the projects' folders (`src/mediatheque.ts`), browsed at
`/id/mediatheque?folder=<project>`: cards by tag list (scenes, people, places), filters, "group by",
a viewer with where each file lives. The bytes go up through `/id/api/media/uploads` in parts, then
`POST /id/api/mediatheque/items` files them. The connector has `add_media`, `list_media`,
`read_media` and `tag_media`.

- Each media has a technical sheet (`src/media-sheet.ts`): `made_with`, how it was made (technique, model,
  prompt, who, free lines of context), written by agents or in the panel; and `file_info`, what the file
  says (camera, exposure, codec, colours), read with ffprobe. GPS positions are never kept.
- Previews are made on the server, one file at a time, with ffmpeg (in the Docker image): a 480 px
  thumbnail, a 2048 px photo, a 720p H.264 video, an MP3. `DADA_FFMPEG`, `DADA_FFPROBE` point at other
  binaries; `off`, or `DADA_MEDIATHEQUE_PREVIEWS=off`, turns previews off (web images then show as they are).
- The original stays here up to `DADA_MEDIATHEQUE_KEEP_MB` (default 200) when it has no other home.
  When it lives on a disk, a link or a project storage (`origin`), only the previews stay here, with
  that address. The library never moves or deletes an original elsewhere.
- Tags are the tag lists of Dada Sheet (team and project lists), plus a "Statut des médias" list.
  Same bytes twice are flagged as a duplicate, not refused.
- Media of the pages (`src/media-index.ts`): after each new version of a page, deck or doc, and a
  few seconds after a canvas changes, the media it uses join the library in its folder, with
  "Used in" links. Our own files are used as they are; a web image (https, ending in a media
  extension) is downloaded once for its previews and keeps its address; a big pasted `data:` media
  is cut out for its previews. Each team's existing pages are read once at startup. Taking a media
  out of the library never changes the page and it does not come back. `DADA_MEDIA_INDEX=off` turns
  this off.

## Check

```sh
npm run typecheck
npm test
```
