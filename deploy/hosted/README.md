# Hosted offer: one separate Dada Page per organisation

The hosted offer runs the self-hosted package once per organisation, on the same machine, behind one front
web server. A small control plane does sign-up, subscriptions and the list of organisations. It never holds
an organisation's content.

```
                 front Caddy (HTTPS, on the machine)
   control.example.com          studio-nord.example.com, *.studio-nord.example-content.com
          │                                   │
   control plane (core, hosted)     org-studio-nord: caddy · core · library · connector · write
   sign-up, billing, list,                    │
   provisioner work, dashboard      /srv/dada-orgs/studio-nord/data  (gocryptfs, its own key)
          ▲
   provisioner (systemd) ── makes, unlocks, backs up, removes each organisation
```

## What each organisation gets

- Its own install: core and its database, the library (artifact-server), the connector and Dada Write.
  Nothing is shared with another organisation, not even a database file.
- Its own address, `<slug>.<DADA_ORG_DOMAIN>`, its own connector (`https://<slug>.<domain>/connect/mcp`),
  and its own content domain for pages, `*.<slug>.<DADA_ORG_CONTENT_DOMAIN>`.
- Its own key (32 random bytes). Its folder on disk is encrypted with it (gocryptfs), and so are its
  backups when they leave the server (rclone crypt). The control plane keeps the key wrapped with
  `DADA_MASTER_KEY` and gives it only to the provisioner. The key is never written to disk in clear.
- Deleting an organisation removes its install and its folder, then erases its key: copies left anywhere
  (backups) can no longer be read.

## Several organisations, one person

- One sign-in: each organisation shows "Continuer avec Dada Page". The hosted site checks who the person
  is and sends them back with a 60-second ticket for that organisation only. The organisation still
  decides who may enter (invitation, or the open domain).
- The switcher at the top of the menu lists the person's organisations (web patch 0112). Each organisation
  tells the hosted site its members as SHA-256 of their e-mail, never the e-mails themselves.
- One connector per organisation (`https://<slug>.<domain>/connect/mcp`), named "Dada Page · <name>". It
  tells the agent which organisation it is in, and to ask when a project name exists in several.

## What the Dada Page team can see

- Counts only, once an hour: tool calls by tool and agent app, errors, time taken, number of people,
  agents, pages by kind, disk used, version. Each organisation's admins see exactly what is sent on their
  "Utilisation" page. Never a title, a text, a file name, a page id, an e-mail or a person's name.
- Nobody from the team has an account in an organisation. To help, an admin opens an access on the
  organisation's "Accès support" page (1 hour, 1 day or 7 days, a role, a reason). The one-time link lands
  on the internal dashboard. Every request of that session is written to a journal the admins read, and they
  can cut it at any time. When it ends, the support account is disabled and its sessions are deleted.

What this does not protect against, said plainly: while an organisation runs, its folder is open on the
server, so someone with root on the machine could read it. That is the same for Notion or Figma. The
protections are the separate install, no account for us, the journaled support access, encryption at rest
and in backups, and the contract (DPA). Encryption that even the server cannot open (end to end) was not
chosen: agents and previews need to read the files.

## Install (one machine)

Needs: Docker, Caddy on the machine (ports 80/443), Node 22+, gocryptfs, rclone (for off-site backups).

1. DNS: two wildcard records pointing to the machine, `*.example.com` and `*.example-content.com`
   (plus `control.example.com` if it is under another domain). A DNS wildcard also answers deeper names
   such as `<token>.<slug>.example-content.com`. Certificates are made per address on first visit.
2. Clone this repository to `/opt/dada-page`.
3. Control plane: `cp control.env.example control.env`, fill it in, `chmod 600 control.env`,
   `docker compose -f compose.control.yaml up -d`.
4. Front: copy `Caddyfile.front` to `/etc/caddy/Caddyfile`, set the control plane's name,
   `mkdir -p /etc/caddy/dada-orgs`, `systemctl reload caddy`.
5. Provisioner: `cp provisioner.env.example /etc/dada-provisioner.env`, fill it in (same
   `PROVISIONER_SECRET` as the control plane), `chmod 600`, then install `dada-provisioner.service`
   and `systemctl enable --now dada-provisioner`.
6. Sign up on the control plane. The new organisation appears in `/srv/dada-orgs/` within a minute.

## Run by hand

```
node provisioner.mjs once     # do the waiting work once
node provisioner.mjs unlock   # reopen every organisation after a restart
node provisioner.mjs backup   # back up every organisation now
node provisioner.mjs update v1.3.0              # move every organisation to a release
node provisioner.mjs update v1.3.0 studio-nord  # or only the ones named (try one first)
```

An update goes one organisation at a time: backup, new version, pull, restart, health check. If one does
not come back, it goes back to its previous version and the update stops there. Then set the same
`DADA_VERSION` in `/etc/dada-provisioner.env` and restart the provisioner, so new organisations start on it.

## Tests

`node --test deploy/hosted/test/*.test.mjs` (the provisioner, with a fake shell and a fake control plane).
The control plane and the organisations' side are tested in `core/test/organisations.test.ts`.

## Three levels of trust

1. Everyone (this folder): each organisation is walled off, with its own data and key. The hosting team has
   no account inside it. Support enters only with the organisation's written permission, for a limited
   time, and every step is journaled and visible to the organisation. Root on the machine can still
   technically read an organisation while it runs: the contract covers that, not the code.
2. Later, for large companies: the key stays with the client (BYOK), in their own key vault. They can take
   it back at any time, which closes the organisation at once.
3. Zero trust: install Dada Page yourself (`deploy/selfhost`). The hosting team has nothing at all.

## Prices in Stripe

Prices never go in this repo. Write them in a file outside it (shape: `stripe-prices.example.json`,
amounts in cents per month), then:

```
STRIPE_SECRET_KEY=sk_... node stripe-setup.mjs ~/prices.json          # dry run: shows what it would do
STRIPE_SECRET_KEY=sk_... node stripe-setup.mjs ~/prices.json --apply  # creates products and prices
```

It gives each price a lookup key (`dada_seat_6m`, `dada_seat_month`, `dada_<option>_6m|month`,
`dada_credits_<n>`), which core looks for. Run it again after a price change: the new price takes the
key, and teams already subscribed keep their old price. Then add the webhook endpoint
`https://<control plane>/id/billing/webhook` in Stripe (events `checkout.session.completed` and
`customer.subscription.*`) and put its signing secret in `control.env`.

## Subscriptions and the support journal

- A subscription bills each person (every 6 months or every month) plus the options the organisation
  picks (storage: media library + backup, 500 GB or 1 TB), on the same rhythm. The number of people follows what the organisation
  reports; support accounts, agents and guests are not counted. Remote-computer credits are one-time top-ups.
- The subscription lives on the hosted site (Stripe). Each organisation sends its numbers every 15 minutes;
  the answer carries its plan, and the organisation applies the free plan's member limit itself.
- During a support access, the journal shows every request to core and every page opened in the library
  (the library tells core on the private network; only the support account's opens are kept).

## Not done yet

- One machine. More machines: one provisioner per machine and a machine column in the control plane.
