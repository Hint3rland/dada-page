# Self-host Dada Page

One server, Docker, two domain names. About 15 minutes.

## What runs

| Service | Role |
| --- | --- |
| `caddy` | The only public entry. HTTPS certificates are automatic. |
| `core` | Accounts, team, invitations, and sign-in for everything else (OpenID Connect). |
| `artifact-server` | The library: pages, versions, comments, sharing. Upstream image, unchanged. |
| `connector` | The address you add to Claude or ChatGPT. Optional (`agents` profile). |
| `write` | Live editing for Dada Write. Optional (`agents` profile). |

People sign in once, on core. The library and the agents use that sign-in. Nobody copies a key.

## You need

- A server with Docker and ports 80 and 443 open. 2 GB of memory is enough for a small team.
- Two domain names you control:
  - the app, for example `pages.example.com`: an `A` record to the server;
  - page content on a **separate** domain, for example `example-pages.com`: a wildcard `*.example-pages.com`
    `A` record to the server. Pages run on their own domain so a page can never read your session.

## Install

```sh
git clone <this repository> dada-page
cd dada-page/deploy/selfhost
./setup.sh                    # asks for the two domains and the owner email, then starts everything
```

`setup.sh` then prints your **first-access link** (also in `docker compose logs core | grep "Premier accès"`).
Open it to create the owner account with the email you gave, then name your team space.

**E-mail is optional.** With an SMTP server (`SMTP_URL` in `.env`), people sign in with a 6-digit code or a
one-click link, and invitations go out by e-mail. Without it, people use a password and you pass invitation
links on yourself. Google and Microsoft sign-in are optional too (see `.env.example`).

**Certificates.** By default each page address gets its certificate on first visit. Let's Encrypt allows about
50 a week per domain, so if your content domain's DNS is at Cloudflare, switch to one wildcard certificate:
see `compose.cloudflare.yaml`.

**Show pages in another site.** By default no other site can show Dada pages in a frame. To let one
site do it (a client portal, for example), set `DADA_EMBED=on` and `DADA_EMBED_ORIGINS=https://portal.example.com`
in `.env` (several addresses: separated by spaces), then `docker compose up -d caddy`. People still need to be
signed in to Dada to see private pages. If that site shares your parent domain, the sign-in comes along by itself.
That site (and its agent) can also drive the tab bar of a set shown in the frame: list the tabs, open one, add
or remove one, with `postMessage` (`{type: "dada-tabs", action: "list" | "open" | "add" | "remove"}`). The
messages are described at the top of the tab bar's code, in `core/src/nav-script.ts`. Restart core after a change:
`docker compose up -d core caddy`.

**Backups.** `./backup.sh` takes a consistent copy of accounts and library while running (keeps 14). Media are read
straight from the volumes, so the disk only needs free space for one new archive. It stops
before writing when the disk is too full. If several installs share a server, each saves the one started from its folder.

*To Google Drive, from the settings.* Once, on the server: `./update.sh --install-cron` (`setup.sh` offers it) and a
Google access in `.env` (`DADA_DRIVE_*`, see `.env.example`). Then an admin opens Réglages > Outils reliés, links
their Drive and ticks « Sauvegarde complète ». Each night (`DADA_BACKUP_HOUR`, 3 by default) the server makes an
archive and Dada Page sends it encrypted, then checks that Google holds exactly the same file. The copies go to
"Dada Page/Sauvegardes du serveur", or to a folder you pick, also in a shared drive. With « Libérer la place sur le
serveur », the archive here is removed once its copy is checked, so the disk needs room for one archive only.
Keep the recovery key shown there: nothing is removed here before you have opened it. `./decrypt-backup.sh
file.dadaenc` opens a copy with openssl alone.

*Without Google Drive.* Run `./backup.sh` nightly with cron, and set `BACKUP_RCLONE_REMOTE` to copy it off the
server (e.g. Cloudflare R2). If such a line is in place, the settings use its archives and do not make a second one.

Open the library once, then invite your team from **Équipe**.

To connect Claude or ChatGPT, start the agents too:

```sh
docker compose --profile agents up -d --build
```

and add `https://<your app domain>/connect/mcp` as a custom connector. The page **Connecter Claude** shows it.

## Every day

| Task | Command |
| --- | --- |
| See status | `docker compose ps` |
| Read logs | `docker compose logs -f core` |
| Update | `./update.sh` (backup first, see "Updates" below) |
| Stop | `docker compose down` (data stays in Docker volumes) |
| Back up | `./backup.sh` |
| Restore | `./restore.sh <archive>` |

## Updates

Each release is a version number (v1.4.0) with ready-made images for amd64 and arm64 on `ghcr.io`, and
release notes. Owners and admins see **Nouvelle version disponible** on the home page; the page
**Mises à jour** shows what is new.

```sh
./update.sh --install-cron   # once: lets you update from the admin page, and turns on the nightly option
./update.sh                  # or update now, by hand
```

Every update does the same four steps: a backup (`./backup.sh`), download the new images, restart, check
that core and the library are healthy. If they are not, the previous version is started again by itself and
the admin page says so. `./update.sh --rollback` goes back to the version that ran before.

**Nightly updates** are off by default. Turn them on in **Mises à jour** (or `DADA_AUTO_UPDATE=on` in
`.env`). They run around 4 a.m. server time (`DADA_AUTO_UPDATE_HOUR`), only when there is a new release.

The version in use is `DADA_VERSION` in `.env`. Without it, the images are built from this folder
(`docker compose up -d --build`), and the admin page does not offer updates. Core asks GitHub for the latest
release a few times a day; `DADA_UPDATE_CHECK=off` stops that.

Going back to an older version does not undo changes the newer one made to the data. For that, restore the
backup the update made (newest file in `backups/`).

## Restore a backup

`./restore.sh backups/dada-20261222-0330.tar.gz` puts a backup back. It makes a safety backup first, checks the
archive, and brings back what was there if the restored Dada Page does not answer. The settings (`.env`) of this
server are kept. The backup may come from another address: links, page addresses and sign-ins are rewritten for
the one in `.env`. This server's version must be the same or newer.

If several installs share a server, `./restore.sh` and `./move.sh` act on the one started from their folder.

## Move the whole Dada Page

Everything moves: projects, pages, versions, comments, media and people. The place it leaves is not changed.
An owner does it in Réglages > Avancé, or asks their agent (`check_move`, `start_move`), which prepares it and
gives the link to confirm.

**To the hosted offer.** In the new, empty organisation, Réglages > Avancé gives a code. Paste it in Réglages >
Avancé here, check, confirm. Then run `./move.sh send` on this server (nothing to run if
`./update.sh --install-cron` is in place). The send goes on where it stopped if the connection is cut.
It needs free disk space for one more backup.

**From the hosted offer.** Install Dada Page here with `./setup.sh`. In the hosted organisation, Réglages >
Avancé prepares an archive and shows the command to run here: `./move.sh receive '<code>'`. Without e-mail
set up, it prints a link for each owner to choose a password; `./move.sh access person@example.com` makes one
for anyone else.

**After.** Each agent connects once more, at the new address. Permanent keys keep working there. Google Drive
and Obsidian are linked again. When all is well, `./move.sh redirect` (or the button in Réglages > Avancé) sends
old links to the new address; `./move.sh redirect off` undoes it. Changes made in the old place after the move
started do not follow.

## Try it on a machine without a public address

Put `DADA_CADDY_GLOBAL=local_certs` in `.env`, map both names to `127.0.0.1` in your hosts file
(wildcards are not possible there, so open pages through the library), and accept the self-signed
certificate in the browser. Agents in the cloud (Claude, ChatGPT) cannot reach such a machine.

## Limits today

- One team per install. The hosted offer runs many (see `docs/backend.md`).
- No email sending yet: invitations are links you copy and send yourself.
- Password sign-in only. Google or Microsoft sign-in can be added to core later.

## On a server that already has a web server

If ports 80/443 are taken (an existing Caddy or nginx), run our stack behind it:

1. In `.env`: `COMPOSE_FILE=compose.yaml:compose.behind-proxy.yaml` and `DADA_CONTENT_TLS=none`.
   Our Caddy then listens on `127.0.0.1:8080` in plain HTTP.
2. In the existing Caddy (it needs the Cloudflare DNS module for the wildcard certificate:
   `caddy add-package github.com/caddy-dns/cloudflare`, or an image built like `caddy.Dockerfile`):

   ```
   pages.example.com, *.example-pages.com {
   	tls {
   		dns cloudflare {env.CLOUDFLARE_API_TOKEN}
   	}
   	@internal path /id/internal/*
   	respond @internal 404
   	reverse_proxy 127.0.0.1:8080
   }
   ```
   (If that Caddy runs in Docker, point it at the host instead of 127.0.0.1, e.g. `host.docker.internal:8080`.)

   Without the Cloudflare module, use certificates on demand instead (about 50 new pages a week with
   Let's Encrypt): in its global options `on_demand_tls { ask http://127.0.0.1:4010/id/internal/tls-ok }`,
   and in the block `tls { on_demand }` instead of the `dns cloudflare` lines. Core answers on
   127.0.0.1:4010 only, and approves only this install's names.

   The sign-in limits count per visitor, so the server in front must say who the visitor is: their address comes last
   in the `X-Forwarded-For` it sends. The Caddy block above does it; in nginx, write
   `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`. If a CDN or a load balancer stands before that
   server, tell the server to trust it, then to send the visitor's address alone. In Caddy: `trusted_proxies` and
   `trusted_proxies_strict` in the global options, and `header_up X-Forwarded-For {client_ip}` in `reverse_proxy`.
   In nginx: the real IP module, and `$remote_addr` instead of `$proxy_add_x_forwarded_for`.
   Without it, everyone who comes through the CDN counts as a few visitors.

   When our own Caddy holds ports 80/443, nothing stands in front: at Cloudflare, keep both names "DNS only".
3. To use the Dada Page interface rather than the upstream one, build the library image on the server
   (works on amd64 and arm64): `./build-library.sh`, then `ARTIFACT_SERVER_IMAGE=dada-pages/artifact-server:dada` in `.env`.
