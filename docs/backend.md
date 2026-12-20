# Backend: one base for self-hosted and hosted

Status: 11 Dec 2026. Self-hosted install built and tested end to end. Hosted offer: sign-up, several teams
and Stripe subscriptions built and tested against a fake Stripe; one library per team not built yet.

## The idea

Both offers run the same code and the same images. The hosted offer adds what only a service needs:
sign-up, many teams, subscriptions. Nothing in the self-hosted install is held back.

```
                     Claude / ChatGPT                 people (browser)
                            │                                │
                            ▼                                ▼
 ┌──────────────────────── Caddy (HTTPS, two domains) ────────────────────────┐
 │  /connect/*            /id/*                 /write/*         everything else │
 └────┬──────────────────────┬──────────────────────┬────────────────┬──────────┘
      ▼                      ▼                      ▼                ▼
  connector  ──token──▶     core      ◀──sign-in── write      artifact-server
  (MCP tools)             accounts, team,          (live docs)  (library: pages,
                          invitations, OpenID                    versions, comments,
                          Connect + OAuth server                 sharing)
                                 │  admits and removes members ──────────▲
                                 ▼
                         hosted only: billing (Stripe), many teams
```

## core

A small Node service (`core/`). It owns people and teams. Everything else trusts it.

- **Accounts:** email and password (scrypt). First visit creates the owner account. Only the email set
  in `DADA_OWNER_EMAIL` can do it.
- **Team:** owner, admin, member. Invitations are single-use links valid 14 days. Disabling someone ends
  their sessions, their agent access, and their library access.
- **Sign-in server:** OpenID Connect and OAuth 2.1 (`oidc-provider`, MIT). Issuer `https://<app>/id`.
  - artifact-server signs people in through it (generic OIDC, public client with PKCE). No password
    lives in artifact-server.
  - Claude and ChatGPT register themselves (dynamic client registration), the person signs in and
    approves once, and the agent receives a signed token (JWT) for the connector. Claims: `sub`,
    `email`, `name`, `ws` (team), `role`, `plan`.
- **Library sync:** artifact-server only admits people an administrator admitted, and only from a
  browser session. Core signs its owner in to artifact-server for a moment (a one-time internal
  ticket replaces the password), admits or removes the person, then signs out. Nobody copies a key.
- **Storage:** one SQLite file in a Docker volume. Back up by copying it.

## Self-hosted (free)

`deploy/selfhost/`: Docker Compose with Caddy, core, artifact-server, and optionally the connector and
Dada Write. One `./setup.sh`. Automatic certificates, including one per page subdomain (on demand,
only for names core confirms).

Tested on 11 Dec 2026 (`deploy/selfhost/test/`): setup, owner opens the library without a second
password, invite, member joins and opens the library, an agent registers, signs in, gets a token,
lists the tools and publishes a page that opens in the library.

### Updates (11 Dec 2026)

Releases are Git tags (`v1.2.0`). The workflow `.github/workflows/release.yml` publishes multi-arch images to
ghcr.io and a GitHub release with notes (`docs/releases/`). Core asks GitHub for the latest release every 6
hours and shows owners and admins a banner and a **Mises à jour** page (`core/src/updates.ts`). Core has no
access to Docker, on purpose: `deploy/selfhost/update.sh`, run by cron every 5 minutes, carries out the button
and the nightly option. They talk through files in core's volume (`/data/update/`). Every update: backup,
pull, restart, health check, automatic return to the previous version if it fails.

## Hosted (paid)

Same images, `DADA_MODE=hosted`.

Built (11 Dec 2026, `core/src/hosted.ts`, `core/src/billing.ts`):

- **Sign-up** at `/id/signup`: anyone creates an account and a team. A person can own or join several
  teams and switch between them on the home page.
- **Free plan limit:** a team on the free plan can have `DADA_FREE_MAX_MEMBERS` people (members plus open
  invitations). Paid teams have no limit.
- **Billing with Stripe** at `/id/billing` (owners and admins):
  - "S'abonner" opens Stripe Checkout for the price `STRIPE_PRICE_ID`;
  - "Gérer le paiement et les factures" opens the Stripe customer portal (card, invoices, cancel);
  - the webhook `/id/billing/webhook` (signature checked) writes `plan` and `plan_status` on the team for
    `checkout.session.completed` and `customer.subscription.*`. A late payment keeps the paid plan; a
    cancellation returns the team to the free plan.
  - Prices live in Stripe only. Settings: `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_ID`.
- Tested with a fake Stripe API (`core/test/hosted.test.ts`): sign-up, duplicate email, free limit,
  Checkout parameters, bad signature refused, subscription on and off, portal.

To build next:

1. **One library per team.** artifact-server is built so that one installation is one closed team.
   Keep that: a provisioner starts one artifact-server container per team (compact mode, its own
   volume) and records its address in `workspaces.library_origin`; core then keeps that team's members
   in step (it already skips teams without a library). Each library needs its own sign-in client in core
   (redirect to its origin) and its own content subdomains (on-demand certificates).
2. **Connector:** one public address for all teams. The token's `ws` claim tells it which team's
   library to use. Today the claim is the person's first team; it should follow the team they pick.
3. **Operations:** backups of every team volume to object storage, an admin page to see teams.
4. **Passwordless sign-in** (code by email, Google, Microsoft) and email sending, see the sign-in designs.

To go live, the owner needs a Stripe account, a product with a recurring price, a webhook endpoint
pointing at `https://<app>/id/billing/webhook`, and the three Stripe settings stored as secrets.

## Versions, proposals and approval ("like GitHub")

What exists: artifact-server keeps every version of a page (immutable), compares two versions, and
comments sit on a precise version. Dada Write keeps a live document (Yjs). That is a straight history.

What is missing: proposing a change without replacing the current version, reviewing it, and approving
it. Recommendation: build that as our own simple layer, not as Git.

- **Proposal** = a new version marked "proposed", made by a person or an agent, with a note.
- **Review** = comments on the proposal, compare with the current version, approve or reject.
- **Approve** = the proposal becomes the current version. History keeps everything.
- Who may approve: owner and admins by default, per page later.
- Same words for pages, decks and documents. For Write, a proposal is a snapshot of the document.

Why not Git underneath: Git branches and merges are made for code lines, not for HTML pages, slides
or live documents, and they would push developer words onto creative teams. Other stores looked at:
isomorphic-git (Git in JavaScript, same mismatch), Dolt (a versioned SQL database, wrong shape),
Automerge (good for live documents, we already use Yjs for that). artifact-server can also mirror each
page's history to a Git repository (off by default); we can turn it on later for export and backup.

## License (decided 11 Dec 2026)

Open source under AGPL-3.0, free for everyone, plus a commercial license for companies that cannot use
AGPL code, plus paid enterprise options (single sign-on, audit log, support). Same model as Cal.com or
GitLab. Embeddable parts (connector, deck format, skills) may stay MIT. artifact-server keeps its own
MIT/Apache-2.0 license. Outside contributors sign an agreement (CLA) so the commercial license stays
possible. The license files are not added yet.

## Open points

- Email sending for invitations (SMTP setting) and password reset.
- Sign-in with Google or Microsoft (core can delegate to them).
- Pages published by an agent record the person: the connector swaps the person's token for one
  artifact-server accepts (`POST /id/internal/exchange`, PR #6). Tested 11 Dec 2026.
- Translate core's pages (French today).
