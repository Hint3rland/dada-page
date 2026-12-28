import { fileURLToPath } from "node:url";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createRequire } from "node:module";
import express, { type NextFunction, type Request, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import { importJWK, jwtVerify, createLocalJWKSet, SignJWT, type JWK } from "jose";
import type Provider from "oidc-provider";
import { ArtifactServerBridge } from "./artifact-server.ts";
import type { Config } from "./config.ts";
import { normalizeEmail, type Agent, type Role, type Store, type User, type Workspace } from "./db.ts";
import type { CoreExtension } from "./extensions.ts";
import { agentPanelConfig, agentPanelRoutes, usesTeamAgent, type AgentPanelConfig } from "./agent-panel.ts";
import { memberLimitMessage } from "./plans.ts";
import { ARTIFACT_SERVER_CLIENT_ID, createProvider, MCP_SCOPE } from "./oidc.ts";
import { inviteMail, mailerFromEnv, projectInviteMail, type Mailer } from "./mail.ts";
import { teamRank } from "./project-access.ts";
import { signInRoutes } from "./signin.ts";
import { socialFromEnv, type SocialProvider } from "./social.ts";
import { Library, type Folder } from "./library.ts";
import { mountLibrary } from "./library-routes.ts";
import type { PageKeepers } from "./archives.ts";
import { agentLabel, mountAgents } from "./agents.ts";
import { mountVersions, VersionStore } from "./versions.ts";
import { Work, WorkError } from "./work.ts";
import { mountWork, type Actor, type ProjectInviteResult } from "./work-routes.ts";
import { Comments, mountComments } from "./comments.ts";
import { Inbox } from "./inbox.ts";
import { mountInbox, Notifier } from "./inbox-routes.ts";
import { Canvases } from "./canvas.ts";
import { mountCanvas } from "./canvas-routes.ts";
import { Here, mountHere } from "./here.ts";
import { Sheets } from "./sheet.ts";
import { mountSheets } from "./sheet-routes.ts";
import { Exporter } from "./export.ts";
import { mountExport } from "./export-routes.ts";
import { ShareLinks } from "./share-links.ts";
import { PageViews } from "./page-views.ts";
import { mountPageViews, ViewsDesk } from "./page-views-routes.ts";
import { mountShare } from "./share-routes.ts";
import { packDoc, Transfers } from "./transfer.ts";
import { mountTransfers } from "./transfer-routes.ts";
import { agentFaceSvg, avatar } from "./viewer.ts";
import { Themes, themeCss } from "./themes.ts";
import { mountThemes, parseDeckTheme, themeBanner, themePayload } from "./themes-routes.ts";
import { Media } from "./media.ts";
import { Setup } from "./setup.ts";
import { MediaAccess, mediaKeySecret } from "./media-access.ts";
import { mountMedia } from "./media-routes.ts";
import { StorageQuota } from "./storage-quota.ts";
import { Mediatheque } from "./mediatheque.ts";
import { mountMediatheque } from "./mediatheque-routes.ts";
import { MediaIndexer } from "./media-index.ts";
import { mountSkills } from "./skills.ts";
import { mountRuleChecks, RuleChecks } from "./rule-checks.ts";
import { aiConfigFromEnv, anthropicComplete, mountLive, type AiComplete } from "./live-routes.ts";
import { reportRoutes, Reports } from "./reports.ts";
import { updateRoutes, Updates } from "./updates.ts";
import { Support, supportGuard, supportRoutes } from "./support.ts";
import { Usage, usageRoutes } from "./usage.ts";
import { accessRoutes } from "./access-links.ts";
import { mountMove } from "./move-routes.ts";
import { hubButton, hubCellRoutes, hubFromEnv, type HubSide } from "./hub.ts";
import { HubLink, hubLinkRoutes, linkHubUrl } from "./hub-link.ts";
import { CloudJobs } from "./cloud-jobs.ts";
import { Connections, driveAppFromEnv, driveCallbackFromEnv, SecretBox, type DriveApp } from "./connections.ts";
import { mountConnections } from "./connections-routes.ts";
import { Dadaland, type DadalandMcp } from "./dadaland.ts";
import { mountDadaland } from "./dadaland-routes.ts";
import { Drive, googleUrls, type GoogleUrls } from "./drive.ts";
import { InstallBackup } from "./install-backup.ts";
import { finishOnDadaPage } from "./agent-done.ts";
import { authPage, copyField, errorBox, esc, icons, logoSvg, page, pageScope, PRODUCT, roleLabel } from "./views.ts";
import { lang, langOf, locale, tr, withLang } from "./lang/index.ts";

const SESSION_COOKIE = "dada_session";
/** Which team the person is looking at, when they belong to several (hosted). */
const WORKSPACE_COOKIE = "dada_ws";

/** One-time tickets that let core sign its owner in to artifact-server for team sync. In memory, 60 s. */
class Tickets {
  private tickets = new Map<string, { userId: string; expires: number }>();
  issue(userId: string): string {
    const ticket = randomBytes(32).toString("base64url");
    this.tickets.set(ticket, { userId, expires: Date.now() + 60_000 });
    return ticket;
  }
  /** Tickets can be presented on several redirects of one sign-in; they expire quickly. */
  check(ticket: string | undefined): string | null {
    if (!ticket) return null;
    const found = this.tickets.get(ticket);
    if (!found || found.expires < Date.now()) return null;
    return found.userId;
  }
}

function cookies(req: Request): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const eq = part.indexOf("=");
    if (eq > 0) out[part.slice(0, eq).trim()] = decodeURIComponent(part.slice(eq + 1).trim());
  }
  return out;
}

function secretsEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export interface CoreApp {
  app: express.Express;
  provider: Provider;
  bridge: ArtifactServerBridge;
  mailer: Mailer | null;
  updates: Updates;
  /** Null when DADA_MEDIA_INDEX=off. */
  mediaIndex: MediaIndexer | null;
  /** Null when no Google client is set (no Drive). */
  cloudJobs: CloudJobs | null;
}

/** What core's page routes share; extensions use it too. */
export interface PageContext {
  config: Config;
  store: Store;
  form: express.RequestHandler;
  sameOrigin: express.RequestHandler;
  setSession: (res: Response, user: User) => void;
  currentUser: (req: Request) => User | null;
  currentWorkspace: (req: Request, user: User) => { workspace: Workspace; role: Role } | null;
  requireUser: (req: Request, res: Response) => User | null;
}

export async function createApp(
  config: Config,
  store: Store,
  opts: { bridge?: ArtifactServerBridge; extensions?: CoreExtension[]; mailer?: Mailer | null; social?: SocialProvider[]; versions?: VersionStore; ai?: AiComplete | null; reports?: Reports; updates?: Updates; support?: Support; usage?: Usage; hub?: HubSide | null; linkHub?: string | null; agentPanel?: AgentPanelConfig | null; driveApp?: DriveApp | null; googleUrls?: GoogleUrls; dadalandMcp?: DadalandMcp } = {},
): Promise<CoreApp> {
  const provider = await createProvider(config, store);
  // Agents on the person's computer: end their sign-in on a Dada Page screen, not on a bare local page.
  finishOnDadaPage(provider, store);
  const tickets = new Tickets();
  const bridge = opts.bridge ?? new ArtifactServerBridge(config, store, tickets);
  const secure = config.publicUrl.startsWith("https://");
  const mailer = opts.mailer !== undefined ? opts.mailer : mailerFromEnv(process.env, config.publicUrl);
  const social = opts.social ?? socialFromEnv(process.env);

  const app = express();
  app.set("trust proxy", true);
  app.disable("x-powered-by");
  const form = express.urlencoded({ extended: false });

  const setSession = (res: Response, user: User) => {
    res.cookie(SESSION_COOKIE, store.createSession(user.id), {
      httpOnly: true,
      secure,
      sameSite: "lax",
      path: "/id",
      maxAge: 30 * 86400_000,
    });
  };
  const chooseWorkspace = (res: Response, id: string) => res.cookie(WORKSPACE_COOKIE, id, { httpOnly: true, secure, sameSite: "lax", path: "/id", maxAge: 365 * 86400_000 });
  const currentUser = (req: Request): User | null => store.sessionUser(cookies(req)[SESSION_COOKIE]);
  /** The team in view: the one chosen with the team switcher, else the first. */
  const workspaceFor = (user: User, chosen: string | undefined) => {
    const memberships = store.membershipsOf(user.id);
    const pick = memberships.find((m) => m.workspace_id === chosen) ?? memberships[0];
    return pick ? { workspace: store.workspace(pick.workspace_id)!, role: pick.role } : null;
  };
  const currentWorkspace = (req: Request, user: User) => workspaceFor(user, cookies(req)[WORKSPACE_COOKIE]);
  /**
   * The same, and for someone who was only invited to a page (share-links.ts), that page's team: as a guest who sees
   * no project. They are not a member: they reach the addresses their page is made of, and no agent acts for them.
   */
  let invitedTo: (userId: string) => string[] = () => [];
  const PAGE_PATHS = /^\/id\/(library\/go|sheet|canvas|canvas-files|export|views|api\/(sheet|canvas|tags|here|opened|share|mentions|themes\/resolve|library\/(rights|search|items|links|set-for|resolve)))(\/|$)/;
  const placeOf = (req: Request, user: User) => {
    const own = currentWorkspace(req, user);
    const chosen = cookies(req)[WORKSPACE_COOKIE];
    if ((own && (!chosen || own.workspace.id === chosen)) || !PAGE_PATHS.test(req.originalUrl.split("?")[0]!)) return own;
    const ids = invitedTo(user.id).filter((id) => !store.membership(id, user.id));
    const id = ids.find((x) => x === chosen) ?? (own ? undefined : ids[0]);
    return id ? { workspace: store.workspace(id)!, role: "guest" as Role } : own;
  };
  const requireUser = (req: Request, res: Response): User | null => {
    const user = currentUser(req);
    if (!user) {
      res.redirect(`/id/login?next=${encodeURIComponent(req.originalUrl)}`);
      return null;
    }
    if (!placeOf(req, user)) {
      res.redirect(signIn.afterSignIn(user, req.originalUrl));
      return null;
    }
    return user;
  };
  const canManage = (role: Role) => role === "owner" || role === "admin";

  // A same-origin check for form posts (cookies are SameSite=Lax; this closes the rest).
  const sameOrigin = (req: Request, res: Response, next: NextFunction) => {
    const origin = req.get("origin");
    if (origin && origin !== config.publicUrl) {
      res.status(403).send("Cross-site request refused");
      return;
    }
    next();
  };

  const fonts: Record<string, string> = {
    "inter.woff2": "@fontsource-variable/inter/files/inter-latin-wght-normal.woff2",
    "serif.woff2": "@fontsource-variable/source-serif-4/files/source-serif-4-latin-wght-normal.woff2",
    // Instrument Serif, Copyright 2022 The Instrument Serif Project Authors, SIL Open Font License 1.1. One weight: never bold it.
    "display.woff2": "./assets/instrument-serif-latin-400.woff2",
    // Captures of the app, for the subscription page (fictional demo content).
    "showcase-deck.webp": "./assets/showcase-deck.webp",
    "showcase-kanban.webp": "./assets/showcase-kanban.webp",
    "showcase-web.webp": "./assets/showcase-web.webp",
    // The logo as an image, for e-mails (mail apps do not show inline SVG).
    "logo.png": "./assets/logo.png",
  };
  app.get("/id/assets/:file", (req, res) => {
    const file = fonts[String(req.params.file)];
    if (!file) return res.status(404).end();
    const path = file.startsWith("./") ? fileURLToPath(new URL(file, import.meta.url)) : createRequire(import.meta.url).resolve(file);
    res.sendFile(path, { maxAge: "365d", immutable: true });
  });

  app.get("/id/healthz", (_req, res) => {
    res.json({ ok: true, mode: config.mode, setup: store.userCount() > 0, version: updates.current });
  });

  // Caddy asks before getting a certificate for a new page subdomain (on-demand TLS). Private network only.
  // Page addresses are "<36 hex characters>.<content domain>" (artifact-server's content tokens). Anything else
  // is refused, and a burst of new names is capped, so nobody can make the server request certificates in bulk.
  const tlsSeen = new Map<string, number>();
  const TLS_NEW_PER_HOUR = Number(process.env.DADA_TLS_NEW_PER_HOUR ?? 60);
  app.get("/id/internal/tls-ok", (req, res) => {
    const domain = String(req.query.domain ?? "").toLowerCase();
    const appHost = new URL(config.publicUrl).hostname;
    const content = config.contentDomain;
    if (domain === appHost) return res.status(200).end();
    if (!content || !domain.endsWith(`.${content}`)) return res.status(404).end();
    const label = domain.slice(0, -content.length - 1);
    if (!/^[0-9a-f]{32,64}$/.test(label)) return res.status(404).end();
    const now = Date.now();
    for (const [name, at] of tlsSeen) if (now - at > 3600_000) tlsSeen.delete(name);
    if (!tlsSeen.has(domain)) {
      if (tlsSeen.size >= TLS_NEW_PER_HOUR) return res.status(429).end();
      tlsSeen.set(domain, now);
    }
    res.status(200).end();
  });

  // Core pages shown inside the app (a frame, or ?embed=1) draw no header of their own.
  // And in the language the person chose (see lang/index.ts).
  app.use((req, _res, next) => withLang(langOf(req), () => pageScope.run({ embed: req.query.embed === "1" || req.get("sec-fetch-dest") === "iframe" }, next)));
  // Opened on their own in a browser tab (often from a link an agent gave), these pages go to their place inside the app, so nobody
  // lands on an older-looking page without the app's sidebar. ?classic=1 keeps the page alone (a core without the app).
  app.get(/^\/id\/(team|connect|connections|roles|reports|updates|usage|support|inbox|transfers|move|transfer\/(import|(send|in)\/[\w-]+)|folders\/[\w-]+|hub\/settings|settings\/themes|settings\/skills|skills\/[\w-]+\/edit|agents\/agt_[a-f0-9]+|proposals\/[\w-]+|tasks\/[\w-]+|rules\/questions\/[\w-]+|projects(\/[\w-]+(\/[\w-]+)?)?|versions\/[\w-]+\/[\w.:-]+)$/i, (req, res, next) => {
    if (req.get("sec-fetch-dest") !== "document" || req.query.embed === "1" || req.query.classic === "1") return next();
    const query = new URLSearchParams(req.query as Record<string, string>).toString();
    const path = `${req.path}${query ? `?${query}` : ""}`;
    const section: Record<string, string> = {
      "/id/team": "team",
      "/id/connect": "mcp",
      "/id/settings/themes": "themes",
      "/id/hub/settings": "account",
      "/id/connections": "connections",
      "/id/transfers": "transfers",
      "/id/move": "advanced",
      "/id/reports": "reports",
      "/id/usage": "usage",
      "/id/support": "support",
      "/id/updates": "updates",
    };
    const to = section[req.path] ? `/review/settings/${section[req.path]}${req.path === "/id/connections" && query ? `?${query}` : ""}` : `/review/projets?p=${encodeURIComponent(path)}`;
    res.redirect(to);
  });

  const ctx: PageContext = { config, store, form, sameOrigin, setSession, currentUser, currentWorkspace, requireUser };
  // Support access: journal every request of a support session, and end it with its access.
  const support = opts.support ?? new Support(store, config, bridge);
  support.start();
  app.use(supportGuard(support, currentUser));
  // Extensions (the hosted site's subscriptions and organisations, for example). A self-hosted install has none.
  const hooks = [];
  for (const ext of opts.extensions ?? []) hooks.push(await ext.setup({ config, store, mailer, ctx }));
  for (const h of hooks) if (h.early) app.use(h.early);
  const spaceHooks = hooks.flatMap((h) => (h.afterSpace ? [h.afterSpace] : []));
  const afterSpace = spaceHooks.length
    ? (ws: Workspace, user: User) => {
        for (const f of spaceHooks) {
          const to = f(ws, user);
          if (to) return to;
        }
        return null;
      }
    : undefined;
  // A hosted organisation: one sign-in for all organisations, through the hub (the hosted site).
  const hub = config.mode === "selfhost" ? (opts.hub !== undefined ? opts.hub : hubFromEnv(process.env)) : null;
  // A self-host its owner may link to a Dada Page account (the hub), while it runs. Hosted organisations already are.
  const hubLink = config.mode === "selfhost" && !hub ? new HubLink(store, opts.linkHub !== undefined ? opts.linkHub : linkHubUrl(process.env)) : null;
  const linkedButton = hubLink ? (next: string) => (hubLink.get() ? hubButton(next) : "") : undefined;
  const signIn = signInRoutes({ ...ctx, mayStay: (user, next) => PAGE_PATHS.test(next.split("?")[0]!) && invitedTo(user.id).length > 0, bridge, mailer, social, afterSpace, extraButtons: hub ? hubButton : linkedButton, hubSignIn: hub ? { orgName: process.env["DADA_ORG_NAME"]?.trim() || tr("Mon équipe") } : undefined });
  app.use(signIn.router);
  // Hosted organisations have a storage limit (base + the "Stockage" option); self-hosted installs do not.
  const quota = new StorageQuota(store, config.dataDir, Boolean(hub));
  if (hub) app.use(hubCellRoutes({ config, store, currentUser, finish: signIn.finish, storage: () => quota.state() }, hub));
  if (hubLink) {
    app.use(hubCellRoutes({ config, store, currentUser, finish: signIn.finish }, () => hubLink.side()));
    app.use(hubLinkRoutes({ config, store, form, sameOrigin, requireUser, pushNow: () => usage.push() }, hubLink));
  }
  for (const h of hooks) if (h.routes) app.use(h.routes);
  // The chat with the team's own agent, next to the pages (agent-panel.ts). Off without its settings.
  app.use(agentPanelRoutes({ config: opts.agentPanel !== undefined ? opts.agentPanel : agentPanelConfig(process.env), currentUser, allowed: (user) => usesTeamAgent(store, user), sameOrigin }));
  // New versions for self-hosted installs (banner, notes, one-click update through deploy/selfhost/update.sh).
  const updates = opts.updates ?? Updates.fromEnv(process.env, config.dataDir);
  if (config.mode === "selfhost") app.use(updateRoutes({ ...ctx, currentUser }, updates, Boolean(hub)));

  app.get("/id/switch/:ws", (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    if (store.membership(String(req.params.ws), user.id)?.status === "active") {
      chooseWorkspace(res, String(req.params.ws));
    }
    res.redirect("/id");
  });

  app.get("/id/logout", (req, res) => {
    const token = cookies(req)[SESSION_COOKIE];
    if (token) store.deleteSession(token);
    res.clearCookie(SESSION_COOKIE, { path: "/id" });
    // Also end the sign-in session used by the library and agents.
    res.redirect("/id/session/end");
  });

  // ---------- home ----------
  // Home is the app. /id stays as the place sign-in, invitations and team changes come back to: it checks the person
  // is signed in and has a team, then opens the app.
  app.get("/id", (req, res) => {
    if (requireUser(req, res)) res.redirect("/");
  });

  app.get("/id/connect", (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    res.send(
      page({
        title: tr("Relier un agent"),
        user,
        body: tr`<h1>Relier Claude ou ChatGPT</h1><p class="lead">Ajoute cette adresse comme connecteur. La première fois, l'agent te demandera de te connecter ici.</p>
<label>Adresse du connecteur</label>${copyField("mcp", config.connectorResource ?? `${config.publicUrl}/connect/mcp`)}
<h2 id="claude">Claude</h2><p>Paramètres → Connecteurs → Ajouter un connecteur personnalisé, puis colle l'adresse.</p>
<h2 id="chatgpt">ChatGPT</h2><p>Paramètres → Applications → Créer (mode développeur), puis colle l'adresse.</p>
<h2>Claude Code</h2><p><code>claude mcp add --transport http dada ${esc(config.connectorResource ?? "")}</code></p>`,
      }),
    );
  });

  // ---------- team ----------
  // An agent's robot face. Public: it is drawn from the id alone and shows nothing else.
  app.get("/id/avatars/:file", (req, res) => {
    const m = /^(agt_[a-f0-9]{16})\.svg$/.exec(String(req.params.file));
    if (!m) return void res.status(404).end();
    res.type("image/svg+xml").set("cache-control", "public, max-age=604800, immutable").send(agentFaceSvg(m[1]!));
  });

  app.get("/id/team", (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    const { workspace, role } = currentWorkspace(req, user)!;
    if (role === "guest") {
      // A guest sees only the projects they were invited to, not the team.
      const mine = library.access
        .projectsOfUser(user.id)
        .map((m) => ({ m, f: library.folder(m.project_id) }))
        .filter((x) => x.f && x.f.workspace_id === workspace.id && !x.f.deleted_at);
      const cards = mine.map((x) => `<a class="card" href="/id/projects/${esc(x.f!.id)}"><b>${esc(x.f!.name)}</b><span>${esc(library.access.roleDef(workspace.id, x.f!.id, x.m.role)?.label ?? "")}</span></a>`).join("");
      return res.send(
        page({
          title: tr("Mes projets"),
          user,
          body: tr`<h1>${esc(workspace.name)}</h1><p class="lead">Tu es invité dans ${mine.length > 1 ? tr("ces projets") : tr("ce projet")}.</p>${cards ? `<div class="cards">${cards}</div>` : tr`<p class="lead">Aucun projet pour l'instant.</p>`}${teamSwitcher(store, user, workspace.id, config.mode === "hosted")}`,
        }),
      );
    }
    res.send(teamPage(store, config, user, workspace.id, role, {}));
  });

  app.post("/id/team/invite", form, sameOrigin, async (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    const { workspace, role } = currentWorkspace(req, user)!;
    if (!canManage(role)) return res.status(403).send(tr("Seuls les propriétaires et admins peuvent inviter."));
    const email = String(req.body.email ?? "");
    const newRole = (String(req.body.role ?? "member") === "admin" ? "admin" : "member") as Role;
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim())) {
      return res.status(400).send(teamPage(store, config, user, workspace.id, role, { error: "Adresse email invalide." }));
    }
    const existing = store.userByEmail(email);
    if (existing && store.membership(workspace.id, existing.id)?.status === "active") {
      return res.status(400).send(teamPage(store, config, user, workspace.id, role, { error: tr("Cette personne fait déjà partie de l'équipe.") }));
    }
    const limit = memberLimitMessage(config, store, workspace);
    if (limit) return res.status(402).send(teamPage(store, config, user, workspace.id, role, { error: limit }));
    const { token } = store.createInvite(workspace.id, email, newRole, user.id);
    const inviteLink = `${config.publicUrl}/id/invite/${token}`;
    let mailed = false;
    if (mailer) {
      try {
        await mailer.send(inviteMail(PRODUCT, normalizeEmail(email), user.name, workspace.name, inviteLink));
        mailed = true;
      } catch (error) {
        console.error("mail:", error);
      }
    }
    res.send(teamPage(store, config, user, workspace.id, role, { inviteLink, invitedEmail: normalizeEmail(email), mailed }));
  });

  app.post("/id/team/revoke-invite", form, sameOrigin, (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    const { workspace, role } = currentWorkspace(req, user)!;
    if (!canManage(role)) return res.status(403).end();
    store.revokeInvite(workspace.id, String(req.body.id ?? ""));
    res.redirect("/id/team");
  });

  app.post("/id/team/member", form, sameOrigin, async (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    const { workspace, role } = currentWorkspace(req, user)!;
    if (!canManage(role)) return res.status(403).end();
    const target = store.userById(String(req.body.user ?? ""));
    const membership = target && store.membership(workspace.id, target.id);
    if (!target || !membership || membership.role === "owner") return res.redirect("/id/team");
    const action = String(req.body.action ?? "");
    try {
      if (action === "disable") {
        store.setMemberStatus(workspace.id, target.id, "disabled");
        await revokeGrants(provider, store, target.id);
        await bridge.deactivate(workspace.id, target.email);
      } else if (action === "enable") {
        store.setMemberStatus(workspace.id, target.id, "active");
        await bridge.admit(workspace.id, target.email, target.name, membership.role);
      }
      res.redirect("/id/team");
    } catch (error) {
      console.error("team sync:", error);
      res.status(502).send(teamPage(store, config, user, workspace.id, role, { error: syncError() }));
    }
  });

  // ---------- accept an invitation ----------
  /**
   * A link that can't be accepted any more. Signing in already takes an invitation sent to that address, so people
   * come back to a used link right after joining: members go to their team (or the project), a used link asks a
   * signed-out person to sign in. Anyone else sees the same page as for an unknown link, which says nothing about the team.
   */
  const closedInvite = (req: Request, res: Response) => {
    const invite = store.anyInviteByToken(String(req.params.token));
    const user = currentUser(req);
    if (invite?.accepted_at && !user) return res.redirect(303, `/id/login?next=${encodeURIComponent(req.originalUrl)}`);
    const membership = invite && user ? store.membership(invite.workspace_id, user.id) : null;
    if (invite && user && membership?.status === "active") {
      const viewer = { userId: user.id, workspaceId: invite.workspace_id, role: membership.role };
      const project = invite.project_id && library.canSeeFolder(viewer, invite.project_id) ? invite.project_id : null;
      res.cookie(WORKSPACE_COOKIE, invite.workspace_id, { httpOnly: true, secure, sameSite: "lax", path: "/id", maxAge: 365 * 86400_000 });
      return res.redirect(303, signIn.afterSignIn(user, project ? `/id/projects/${project}` : "/id"));
    }
    res.status(404).send(authPage({ title: tr("Invitation"), body: tr`<h1>Invitation expirée</h1><p class="lead">Ce lien n'est plus valable. Demande-en un nouveau à ton équipe.</p>` }));
  };
  // Slows down anyone trying links one after the other.
  const inviteLimit = rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: "draft-8", legacyHeaders: false, validate: { trustProxy: false } });
  app.get("/id/invite/:token", inviteLimit, (req, res) => {
    const invite = store.inviteByToken(req.params.token);
    if (!invite) return closedInvite(req, res);
    res.send(invitePage(req, invite));
  });
  app.post("/id/invite/:token", inviteLimit, form, sameOrigin, async (req, res) => {
    const invite = store.inviteByToken(req.params.token);
    if (!invite) return closedInvite(req, res);
    let user = currentUser(req);
    if (!user && signIn.passwords && !store.userByEmail(invite.email)) {
      // No e-mail service: the invitation link is the proof. Make the account here.
      const name = String(req.body.name ?? "").trim().slice(0, 80);
      const password = String(req.body.password ?? "");
      if (!name) return res.status(400).send(invitePage(req, invite, tr("Indique ton nom.")));
      if (password.length < 10) return res.status(400).send(invitePage(req, invite, tr("Le mot de passe doit faire au moins 10 caractères.")));
      user = store.createUser(invite.email, name, password);
      setSession(res, user);
    }
    if (!user || user.email !== invite.email) return res.redirect(303, req.originalUrl);
    // Never lower someone's place in the team: a member invited into a project stays a member.
    const already = store.membership(invite.workspace_id, user.id);
    const teamRole = already && already.status === "active" && teamRank(already.role) >= teamRank(invite.role) ? already.role : invite.role;
    try {
      await bridge.admit(invite.workspace_id, user.email, user.name || user.email, teamRole);
    } catch (error) {
      console.error("team sync:", error);
      return res.status(502).send(invitePage(req, invite, syncError()));
    }
    store.addMember(invite.workspace_id, user.id, teamRole);
    const project = invite.project_id ? library.folder(invite.project_id) : null;
    if (project && project.workspace_id === invite.workspace_id && invite.project_role) {
      library.access.setMember(project.id, user.id, invite.project_role, store.inviteCreator(invite.id)?.id ?? user.id);
    }
    store.markInviteAccepted(invite.id);
    res.cookie(WORKSPACE_COOKIE, invite.workspace_id, { httpOnly: true, secure, sameSite: "lax", path: "/id", maxAge: 365 * 86400_000 });
    res.redirect(303, signIn.afterSignIn(user, project ? `/id/projects/${project.id}` : "/id"));
  });

  const invitePage = (req: Request, invite: NonNullable<ReturnType<Store["inviteByToken"]>>, error?: string) => {
    const ws = store.workspace(invite.workspace_id);
    const inviter = store.inviteCreator(invite.id);
    const user = currentUser(req);
    const here = `/id/invite/${encodeURIComponent(String(req.params.token))}`;
    const initials = (inviter?.name || "?").split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
    const proj = invite.project_id ? library.folder(invite.project_id) : null;
    const roleWord = proj ? (library.access.roleDef(invite.workspace_id, proj.id, invite.project_role ?? null)?.label ?? "") : "";
    const who = proj
      ? tr`<div class="who"><span class="av">${esc(initials)}</span><div><b style="font-weight:500">${esc(inviter?.name ?? tr("Ton équipe"))}</b> t'invite dans le projet <b style="font-weight:500">${esc(proj.name)}</b> (${esc(ws?.name ?? "")})${roleWord ? `, comme ${esc(roleWord.toLowerCase())}` : ""}</div></div>`
      : tr`<div class="who"><span class="av">${esc(initials)}</span><div><b style="font-weight:500">${esc(inviter?.name ?? tr("Ton équipe"))}</b> t'invite dans l'espace <b style="font-weight:500">${esc(ws?.name ?? "")}</b></div></div>`;
    const join = proj ? tr("Rejoins le projet") : tr("Rejoins l'équipe");
    let action: string;
    if (user && user.email === invite.email) {
      action = tr`<h1 style="font-size:28px">${join}</h1><p class="lead">Tu es connecté avec <b>${esc(user.email)}</b>.</p>${errorBox(error)}
<form method="post" action="${esc(here)}"><button class="btn primary">Rejoindre ${esc(proj?.name ?? ws?.name ?? tr("l'espace"))}</button></form>`;
    } else if (user) {
      action = tr`<h1 style="font-size:28px">Mauvaise adresse</h1><p class="lead">Cette invitation est pour <b>${esc(invite.email)}</b>, et tu es connecté avec <b>${esc(user.email)}</b>.</p>
<a class="btn" href="/id/logout">Changer d'adresse</a>`;
    } else if (signIn.passwords && !store.userByEmail(invite.email)) {
      action = tr`<h1 style="font-size:28px">${join}</h1><p class="lead">Crée ton compte pour <b>${esc(invite.email)}</b>.</p>${errorBox(error)}
<form method="post" action="${esc(here)}">
<label for="name">Ton nom</label><input class="in" id="name" name="name" autocomplete="name" required>
<label for="password">Choisis un mot de passe (10 caractères minimum)</label><input class="in" id="password" name="password" type="password" autocomplete="new-password" minlength="10" required>
<button class="btn primary">Rejoindre</button></form>`;
    } else {
      const buttons = social.map((p) => tr`<a class="btn" href="/id/oauth/${p.id}?next=${encodeURIComponent(here)}">${icons[p.id]}Continuer avec ${esc(p.label)}</a>`).join("");
      const form = signIn.passwords
        ? tr`<form method="post" action="/id/login/password"><input type="hidden" name="next" value="${esc(here)}"><input type="hidden" name="email" value="${esc(invite.email)}">
<label for="password">Ton mot de passe</label><input class="in" id="password" name="password" type="password" autocomplete="current-password" required>
<button class="btn primary">Se connecter</button></form>`
        : tr`<form method="post" action="/id/login/email"><input type="hidden" name="next" value="${esc(here)}"><input type="hidden" name="email" value="${esc(invite.email)}">
<button class="btn primary">Recevoir un code par e-mail</button></form>`;
      action = tr`<h1 style="font-size:28px">${join}</h1><p class="lead">Connecte-toi avec <b>${esc(invite.email)}</b>, l'adresse invitée.</p>${errorBox(error)}${buttons}${form}
<p class="legal">Pas besoin de compte pour lire une page partagée par lien public.</p>`;
    }
    return authPage({ title: tr("Invitation"), signedIn: Boolean(user), body: who + action });
  };

  // ---------- OpenID Connect sign-in for the library and for agents ----------
  app.get("/id/interaction/:uid", async (req, res, next) => {
    try {
      const details = await provider.interactionDetails(req, res);
      const client = await provider.Client.find(details.params.client_id as string);
      const serviceUser = tickets.check(req.get("x-dada-service-ticket"));
      const user = serviceUser ? store.userById(serviceUser) : currentUser(req);
      const active = user && currentWorkspace(req, user);

      if (details.prompt.name === "login") {
        if (user && active) {
          return await provider.interactionFinished(req, res, { login: { accountId: user.id } }, { mergeWithLastSubmission: false });
        }
        const here = `/id/interaction/${details.uid}`;
        if (user) return res.redirect(signIn.afterSignIn(user, here));
        return res.send(signIn.page(req, { next: here, clientName: client?.clientName as string | undefined }));
      }
      if (details.prompt.name === "consent") {
        const firstParty = client?.clientId === ARTIFACT_SERVER_CLIENT_ID || Boolean(serviceUser);
        if (firstParty) return await grantConsent(provider, req, res, details);
        const clientName = (client?.clientName as string | undefined) ?? tr("Une application");
        const known = user && active && client ? store.agentFor(active.workspace.id, user.id, client.clientId, true) : null;
        const mine = user && active && !known ? store.agentsOf(active.workspace.id, user.id) : [];
        const guess = known ?? (mine.length ? store.sameAgent(mine, clientName, clientName) : undefined);
        const sameApp = store.sameApp(mine, clientName);
        // The very app the person already allowed (same registration): it comes back without a screen.
        if (known && known.status === "active" && user && active && client) return await grantConsent(provider, req, res, details);
        // A new window of an app the person already allowed (Codex opens one per conversation), that runs on
        // their own computer: its sign-in can only come back to that computer, so no other site can use it.
        // It joins the same agent without a screen.
        if (!known && sameApp.length === 1 && user && active && client && onThisComputer(client.redirectUris)) {
          store.ensureAgent(active.workspace.id, user.id, client.clientId, clientName, "", sameApp[0]!.id);
          return await grantConsent(provider, req, res, details);
        }
        // A new registration from the same app (Codex on another window): one click, no name to confirm.
        // A click stays: any site could register under the name "Codex" and send the person a link.
        const sure = sameApp.length === 1 ? sameApp[0] : undefined;
        return res.send(consentPage(details.uid, clientName, user, active?.workspace.name ?? "", known?.name ?? clientName, known || sure ? [] : mine, guess?.id, sure, clientOrigin(client)));
      }
      res.status(400).send(tr("Étape de connexion inconnue"));
    } catch (error) {
      next(error);
    }
  });

  app.post("/id/interaction/:uid/consent", form, sameOrigin, async (req, res, next) => {
    try {
      const details = await provider.interactionDetails(req, res);
      if (req.body.decision !== "allow" && req.body.decision !== "other") {
        return await provider.interactionFinished(req, res, { error: "access_denied", error_description: tr("Refusé par la personne") }, { mergeWithLastSubmission: false });
      }
      const user = details.session?.accountId ? store.userById(details.session.accountId) : null;
      const team = user ? store.membershipsOf(user.id)[0] : undefined;
      const client = await provider.Client.find(details.params.client_id as string);
      if (user && team && client && client.clientId !== ARTIFACT_SERVER_CLIENT_ID) {
        const reuse = req.body.decision === "other" ? "new" : typeof req.body.agent === "string" && req.body.agent ? String(req.body.agent) : undefined;
        store.ensureAgent(team.workspace_id, user.id, client.clientId, (client.clientName as string | undefined) ?? tr("Agent"), reuse && reuse !== "new" ? "" : String(req.body.agent_name ?? ""), reuse);
      }
      await grantConsent(provider, req, res, details);
    } catch (error) {
      next(error);
    }
  });

  /** A short token that artifact-server accepts as this person (its MCP endpoint trusts core's sign-in). */
  const libraryToken = async (user: User, clientId: string, extra: Record<string, unknown> = {}) => {
    const jwks = JSON.parse(store.getSetting("oidc.jwks")!) as { keys: JWK[] };
    const key = await importJWK(jwks.keys[0]!, "RS256");
    const audience = `${config.publicUrl}/mcp`;
    const token = await new SignJWT({
      scope: `openid email profile ${MCP_SCOPE}`,
      client_id: clientId,
      email: user.email,
      email_verified: true,
      name: user.name,
      ...extra,
    })
      .setProtectedHeader({ alg: "RS256", kid: jwks.keys[0]!.kid, typ: "at+jwt" })
      .setIssuer(config.issuer)
      .setSubject(user.id)
      .setAudience(audience)
      .setIssuedAt()
      .setJti(randomBytes(16).toString("base64url"))
      .setExpirationTime("10m")
      .sign(key);
    return { token, audience };
  };

  // ---------- deck editor: change a deck's text in the browser ----------
  // The deck itself runs in a sandboxed frame (it may hold free HTML); the connector renders it and saves.
  const library = new Library(store.db);
  // One inbox for people and agents: mentions, replies, tasks, proposals to confirm.
  const notifier = new Notifier(new Inbox(store.db), store, library);
  // Projects whose files open only for their people.
  const mediaAccess = new MediaAccess(store.db, library, mediaKeySecret(store));
  const sealFor = (user: User, ws: { workspace: { id: string }; role: Role }, html: string) => mediaAccess.sealFor({ userId: user.id, workspaceId: ws.workspace.id, role: ws.role }, html);
  const seal = (a: Actor, html: string) => mediaAccess.sealFor({ userId: a.user.id, workspaceId: a.workspaceId, role: a.role }, html);
  const themes = new Themes(store.db, `${config.publicUrl}/id/theme-files`);
  const deckId = (req: Request) => {
    const id = String(req.params.id ?? "");
    return /^art_[A-Za-z0-9-]{8,80}$/.test(id) ? id : null;
  };
  const toConnector = async (path: string, user: User, init: RequestInit = {}) => {
    if (!config.internalSecret) throw new Error("DADA_INTERNAL_SECRET is not set");
    const { token } = await libraryToken(user, "dada-deck-editor");
    return fetch(`${config.connectorInternalUrl}${path}`, {
      ...init,
      headers: { ...(init.headers ?? {}), "x-dada-internal-secret": config.internalSecret, "x-dada-lang": lang(), authorization: `Bearer ${token}` },
    });
  };
  app.get("/id/deck/:id", async (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    const id = deckId(req);
    if (!id) return res.status(404).send(page({ title: tr("Deck introuvable"), body: errorBox(tr("Ce deck n'existe pas.")), user }));
    try {
      const upstream = await toConnector(`/internal/deck/${id}/page?save_url=${encodeURIComponent(`/id/deck/${id}/save`)}`, user);
      if (!upstream.ok) {
        const body = (await upstream.json().catch(() => ({}))) as { error?: string };
        const status = upstream.status === 404 ? 404 : 502;
        return res.status(status).send(page({ title: "Deck", user, body: errorBox(status === 404 ? tr("Ce deck est introuvable, ou vous n'y avez pas accès.") : tr`Le deck n'a pas pu s'ouvrir : ${body.error ?? upstream.status}`) }));
      }
      let html = await upstream.text();
      const ws = currentWorkspace(req, user);
      if (ws) {
        const viewer = { userId: user.id, workspaceId: ws.workspace.id, role: ws.role };
        // The deck's "Exporter" button opens Dada Page' export menu (PowerPoint, PDF, Markdown).
        const filed = library.itemByRef(ws.workspace.id, "deck", id);
        html = html.replace(
          "<!--dada:banner-->",
          `<!--dada:banner--><meta name="dada-export" content="${esc(filed?.id ?? id)}" data-project="${esc(filed?.folder_id ? (library.pathOf(filed.folder_id)[0]?.id ?? "") : "")}"><script src="/id/export-menu.js" defer></script><script src="/id/here.js"></script><script src="/id/deck-here.js" data-ref="${esc(id)}" defer></script>`,
        );
        const current = parseDeckTheme(upstream.headers.get("x-dada-deck-theme"));
        const offer = current && !themes.isDismissed(viewer, id) ? themes.offer(viewer, current, deckFolderChain(viewer, id)) : null;
        if (offer) html = html.replace("<!--dada:banner-->", themeBanner(offer, current!.id));
        html = sealFor(user, ws, html);
      }
      res.set("Cache-Control", "no-store").set("X-Frame-Options", "SAMEORIGIN").type("html").send(html);
    } catch (error) {
      res.status(502).send(page({ title: "Deck", user, body: errorBox(tr`Le deck n'a pas pu s'ouvrir : ${error instanceof Error ? error.message : error}`) }));
    }
  });

  // ---------- theme update offer on a deck ("Mettre à jour" / "Ne plus me le proposer") ----------
  const deckFolderChain = (viewer: { workspaceId: string }, artifactId: string, kind: "deck" | "page" = "deck") => {
    const item = library.itemByRef(viewer.workspaceId, kind, artifactId);
    return item?.folder_id ? library.pathOf(item.folder_id).map((f) => f.id).reverse() : [];
  };
  const themeViewer = (req: Request, res: Response) => {
    const user = currentUser(req);
    const ws = user ? currentWorkspace(req, user) : null;
    if (!user || !ws) {
      res.status(401).json({ error: tr("Votre session a expiré. Reconnectez-vous.") });
      return null;
    }
    const origin = req.get("origin");
    if (req.method !== "GET" && (origin ? origin !== config.publicUrl : req.get("sec-fetch-site") !== "same-origin")) {
      res.status(403).json({ error: tr("Requête refusée.") });
      return null;
    }
    const id = deckId(req);
    if (!id) {
      res.status(404).json({ error: "Deck introuvable." });
      return null;
    }
    return { user, id, viewer: { userId: user.id, workspaceId: ws.workspace.id, role: ws.role } };
  };
  // For the document's menu in the app: is there an update, and was it hidden?
  app.get("/id/deck/:id/theme", async (req, res) => {
    const who = themeViewer(req, res);
    if (!who) return;
    try {
      const upstream = await toConnector(`/internal/deck/${who.id}/page?save_url=${encodeURIComponent(`/id/deck/${who.id}/save`)}`, who.user);
      if (!upstream.ok) return res.status(upstream.status === 404 ? 404 : 502).json({ error: "Deck introuvable." });
      const current = parseDeckTheme(upstream.headers.get("x-dada-deck-theme"));
      const offer = current ? themes.offer(who.viewer, current, deckFolderChain(who.viewer, who.id)) : null;
      res.json({ current, offer: offer ? { kind: offer.kind, from: offer.from, to: offer.to } : null, dismissed: themes.isDismissed(who.viewer, who.id) });
    } catch (error) {
      res.status(502).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });
  app.post("/id/deck/:id/theme", express.json({ limit: "16kb" }), sameOrigin, async (req, res) => {
    const who = themeViewer(req, res);
    if (!who) return;
    const from = String(req.body?.from ?? "");
    // version 0: whatever applies now, the latest version of the same theme included.
    const offer = from ? themes.offer(who.viewer, { id: from, version: 0 }, deckFolderChain(who.viewer, who.id)) : null;
    if (!offer) return res.status(400).json({ error: tr("Ce deck a déjà le bon thème.") });
    try {
      const upstream = await toConnector(`/internal/deck/${who.id}/theme`, who.user, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ base_version: req.body?.base_version, ...themePayload(offer.theme) }),
      });
      if (upstream.ok) themes.restoreOffer(who.viewer, who.id);
      res.status(upstream.status).type("json").send(await upstream.text());
    } catch (error) {
      res.status(502).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });
  // Web pages: the same offer, shown by the app around the page (the page itself runs elsewhere).
  app.get("/id/page/:id/theme", async (req, res) => {
    const who = themeViewer(req, res);
    if (!who) return;
    try {
      const upstream = await toConnector(`/internal/page/${who.id}/theme`, who.user);
      const body = (await upstream.json().catch(() => ({}))) as { current?: { id: string; version: number } | null; version_id?: string; error?: string };
      if (!upstream.ok) return res.status(upstream.status === 404 ? 404 : 502).json({ error: body.error ?? "Page introuvable." });
      const current = body.current ?? null;
      const offer = current ? themes.offer(who.viewer, current, deckFolderChain(who.viewer, who.id, "page")) : null;
      res.json({ current, version_id: body.version_id, offer: offer ? { kind: offer.kind, scope: offer.scope, from: offer.from, to: offer.to } : null, dismissed: themes.isDismissed(who.viewer, who.id) });
    } catch (error) {
      res.status(502).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });
  app.post("/id/page/:id/theme", express.json({ limit: "16kb" }), sameOrigin, async (req, res) => {
    const who = themeViewer(req, res);
    if (!who) return;
    const from = String(req.body?.from ?? "");
    const offer = from ? themes.offer(who.viewer, { id: from, version: 0 }, deckFolderChain(who.viewer, who.id, "page")) : null;
    if (!offer) return res.status(400).json({ error: tr("Cette page a déjà le bon thème.") });
    try {
      const upstream = await toConnector(`/internal/page/${who.id}/theme`, who.user, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ base_version: req.body?.base_version, id: offer.theme.id, version: offer.theme.version, css: themeCss(offer.theme) }),
      });
      if (upstream.ok) themes.restoreOffer(who.viewer, who.id);
      res.status(upstream.status).type("json").send(await upstream.text());
    } catch (error) {
      res.status(502).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });
  app.post("/id/page/:id/theme/dismiss", sameOrigin, (req, res) => {
    const who = themeViewer(req, res);
    if (!who) return;
    themes.dismissOffer(who.viewer, who.id);
    res.json({ dismissed: true });
  });
  app.post("/id/page/:id/theme/restore", sameOrigin, (req, res) => {
    const who = themeViewer(req, res);
    if (!who) return;
    themes.restoreOffer(who.viewer, who.id);
    res.json({ dismissed: false });
  });
  app.post("/id/deck/:id/theme/dismiss", sameOrigin, (req, res) => {
    const who = themeViewer(req, res);
    if (!who) return;
    themes.dismissOffer(who.viewer, who.id);
    res.json({ dismissed: true });
  });
  app.post("/id/deck/:id/theme/restore", sameOrigin, (req, res) => {
    const who = themeViewer(req, res);
    if (!who) return;
    themes.restoreOffer(who.viewer, who.id);
    res.json({ dismissed: false });
  });
  // A new, empty deck made by hand from the library ("Nouvelle page" → "Deck vide"). It is filed in the library
  // (folder_id, optional) and the web app then opens /id/deck/<id>.
  /** The theme a new deck gets where it is made: the folder's, else the team's. Frozen at its current version. */
  const deckTheme = (viewer: { userId: string; workspaceId: string; role: Role }, folderId: string | null) => {
    const chain = folderId ? library.pathOf(folderId).map((f) => f.id).reverse() : [];
    return themePayload(themes.resolve(viewer, { folderChain: chain }));
  };
  app.post("/id/deck/new", express.json({ limit: "64kb" }), sameOrigin, async (req, res) => {
    const user = currentUser(req);
    const ws = user ? currentWorkspace(req, user) : null;
    if (!user || !ws) return res.status(401).json({ error: tr("Votre session a expiré. Reconnectez-vous.") });
    if (req.get("origin") === undefined && req.get("sec-fetch-site") !== "same-origin") return res.status(403).json({ error: tr("Requête refusée.") });
    const viewer = { userId: user.id, workspaceId: ws.workspace.id, role: ws.role };
    const folderId = req.body?.folder_id ? String(req.body.folder_id) : null;
    if (folderId && !library.canSeeFolder(viewer, folderId)) return res.status(404).json({ error: tr("Dossier introuvable.") });
    if (!library.allowed(viewer, folderId, "edit")) return res.status(403).json({ error: tr("Votre rôle dans ce projet ne permet pas d'y ajouter un deck.") });
    try {
      const upstream = await toConnector("/internal/deck/new", user, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: req.body?.title, lang: req.body?.lang ?? lang(), ...deckTheme(viewer, folderId) }),
      });
      const made = (await upstream.json().catch(() => ({}))) as { id?: string; review_link?: string; title?: string; error?: string };
      if (!upstream.ok || !made.id) return res.status(upstream.ok ? 502 : upstream.status).json({ error: made.error ?? tr("Le deck n'a pas pu être créé.") });
      const item = library.upsertItem(viewer, { kind: "deck", ref: made.id, title: made.title ?? "Deck", url: made.review_link, folderId });
      res.status(201).json({ id: made.id, item_id: item.id, folder_id: item.folder_id, edit_url: `/id/deck/${made.id}`, review_link: made.review_link });
    } catch (error) {
      res.status(502).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  app.post("/id/deck/:id/save", express.json({ limit: "2mb" }), sameOrigin, async (req, res) => {
    const user = currentUser(req);
    if (!user || !currentWorkspace(req, user)) return res.status(401).json({ error: tr("Votre session a expiré. Reconnectez-vous.") });
    if (req.get("origin") === undefined && req.get("sec-fetch-site") !== "same-origin") return res.status(403).json({ error: tr("Requête refusée.") });
    const id = deckId(req);
    if (!id) return res.status(404).json({ error: "Deck introuvable." });
    try {
      const upstream = await toConnector(`/internal/deck/${id}/save`, user, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ base_version: req.body?.base_version, edits: req.body?.edits }),
      });
      res.status(upstream.status).type("json").send(await upstream.text());
    } catch (error) {
      res.status(502).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  app.post("/id/deck/:id/comment", express.json({ limit: "64kb" }), sameOrigin, async (req, res) => {
    const user = currentUser(req);
    if (!user || !currentWorkspace(req, user)) return res.status(401).json({ error: tr("Votre session a expiré. Reconnectez-vous.") });
    if (req.get("origin") === undefined && req.get("sec-fetch-site") !== "same-origin") return res.status(403).json({ error: tr("Requête refusée.") });
    const id = deckId(req);
    if (!id) return res.status(404).json({ error: "Deck introuvable." });
    try {
      const { selector, tag, quote, body } = req.body ?? {};
      const upstream = await toConnector(`/internal/deck/${id}/comment`, user, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ selector, tag, quote, body }),
      });
      res.status(upstream.status).type("json").send(await upstream.text());
    } catch (error) {
      res.status(502).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  // ---------- canvas: a Web page (or deck) shown inside a frame of the board ----------
  // The page's HTML comes through the connector as the person; the browser runs it in a sandbox
  // without our origin (CSP sandbox here, and the board's iframe has no allow-same-origin).
  app.get("/id/canvas-frame/:ref", async (req, res) => {
    const user = currentUser(req);
    const ws = user && currentWorkspace(req, user);
    if (!user || !ws) return res.status(401).send(tr("Reconnectez-vous."));
    const ref = String(req.params.ref);
    if (!/^[A-Za-z0-9_\-]{1,80}$/.test(ref)) return res.status(404).end();
    const frameShell = (msg: string) =>
      `<!doctype html><meta charset="utf-8"><style>body{margin:0;display:grid;place-items:center;height:100vh;font:14px system-ui;color:#8a8984;background:#fafaf9;text-align:center;padding:20px}</style><div>${esc(msg)}</div>`;
    const sandbox = "sandbox allow-scripts allow-forms allow-popups allow-modals";
    try {
      const upstream = await toConnector(`/internal/page/${encodeURIComponent(ref)}/html`, user);
      res.set("Content-Security-Policy", sandbox).set("Cache-Control", "private, no-cache").type("html");
      if (!upstream.ok) return res.status(upstream.status).send(frameShell(upstream.status === 404 ? tr("Cette page est introuvable, ou vous n'y avez pas accès.") : tr("Cette page n'a pas pu s'ouvrir.")));
      res.send(sealFor(user, ws, await upstream.text()));
    } catch {
      res.status(502).set("Content-Security-Policy", sandbox).type("html").send(frameShell(tr("Cette page n'a pas pu s'ouvrir.")));
    }
  });

  // ---------- service-to-service: swap a connector token for one artifact-server accepts ----------
  app.post("/id/internal/exchange", express.json(), async (req, res) => {
    const secret = req.get("x-dada-internal-secret");
    if (!config.internalSecret || !secret || !secretsEqual(secret, config.internalSecret)) return res.status(401).json({ error: "unauthorized" });
    try {
      const jwks = JSON.parse(store.getSetting("oidc.jwks")!) as { keys: JWK[] };
      const publicKeys = { keys: jwks.keys.map(({ d, p, q, dp, dq, qi, ...pub }) => pub) };
      const { payload } = await jwtVerify(String(req.body.token ?? ""), createLocalJWKSet(publicKeys), {
        issuer: config.issuer,
        audience: config.connectorResource ?? undefined,
      });
      const user = payload.sub ? store.userById(payload.sub) : null;
      if (!user || !currentWorkspace(req, user)) return res.status(403).json({ error: "inactive" });
      const agent = typeof payload.agent_id === "string" ? store.agentById(payload.agent_id) : null;
      if (agent && (agent.status !== "active" || agent.owner_user_id !== user.id)) return res.status(403).json({ error: "agent_revoked" });
      if (keyCut(payload)) return res.status(403).json({ error: "key_revoked" });
      if (agent) store.touchAgent(agent.id);
      const { token, audience } = await libraryToken(user, String(payload.client_id ?? "dada-connector"), agent ? { act: { sub: agent.id, name: agent.name, kind: agent.kind }, agent_id: agent.id } : {});
      res.json({
        access_token: token,
        token_type: "Bearer",
        expires_in: 600,
        audience,
        ...(agent ? { agent: { id: agent.id, name: agent.name, kind: agent.kind, label: agentLabel(agent, user.name) } } : {}),
      });
    } catch {
      res.status(401).json({ error: "invalid_token" });
    }
  });

  /** A token made from an agent key that was cut since: refused at once, not when it expires. */
  const keyCut = (payload: Record<string, unknown>) => {
    const id = typeof payload.client_id === "string" && payload.client_id.startsWith("agent-key:") ? payload.client_id.slice(10) : null;
    return id !== null && !store.db.prepare("SELECT 1 FROM agent_keys WHERE id = ? AND revoked_at IS NULL").get(id);
  };
  // An agent's permanent key, traded by the connector for the same access token a sign-in gives
  // (1 hour, renewed by the connector as needed). Cut the agent or the key and it stops at once.
  app.post("/id/internal/agent-key", express.json(), async (req, res) => {
    const secret = req.get("x-dada-internal-secret");
    if (!config.internalSecret || !secret || !secretsEqual(secret, config.internalSecret)) return res.status(401).json({ error: "unauthorized" });
    const found = store.useAgentKey(String(req.body.key ?? ""));
    const agent = found ? store.agentById(found.agent_id) : null;
    const user = agent ? store.userById(agent.owner_user_id) : null;
    const member = agent && user ? store.membershipsOf(user.id).find((m) => m.workspace_id === agent.workspace_id) : undefined;
    if (!found || !agent || !user || !member || agent.status !== "active") return res.status(401).json({ error: "invalid_key" });
    store.touchAgent(agent.id);
    const workspace = store.workspace(agent.workspace_id);
    const jwks = JSON.parse(store.getSetting("oidc.jwks")!) as { keys: JWK[] };
    const key = await importJWK(jwks.keys[0]!, "RS256");
    const token = await new SignJWT({
      scope: `openid email profile ${MCP_SCOPE}`,
      client_id: `agent-key:${found.id}`,
      email: user.email,
      email_verified: true,
      name: user.name,
      ws: agent.workspace_id,
      role: member.role,
      plan: workspace?.plan,
      act: { sub: agent.id, name: agent.name, kind: agent.kind },
      agent_id: agent.id,
    })
      .setProtectedHeader({ alg: "RS256", kid: jwks.keys[0]!.kid, typ: "at+jwt" })
      .setIssuer(config.issuer)
      .setSubject(user.id)
      .setAudience(config.connectorResource ?? `${config.publicUrl}/mcp`)
      .setIssuedAt()
      .setJti(randomBytes(16).toString("base64url"))
      .setExpirationTime("1h")
      .sign(key);
    res.json({ access_token: token, token_type: "Bearer", expires_in: 3600, agent: { id: agent.id, name: agent.name } });
  });

  // ---------- library: projects, folders, links ----------
  const verifyPersonToken = async (token: string) => {
    const jwks = JSON.parse(store.getSetting("oidc.jwks")!) as { keys: JWK[] };
    const publicKeys = { keys: jwks.keys.map(({ d, p, q, dp, dq, qi, ...pub }) => pub) };
    const { payload } = await jwtVerify(token, createLocalJWKSet(publicKeys), {
      issuer: config.issuer,
      audience: config.connectorResource ?? undefined,
    });
    if (keyCut(payload)) return null;
    return payload.sub ? store.userById(payload.sub) : null;
  };
  const bearerUser = async (req: Request): Promise<User | null> => {
      // Another Dada service on the private network, acting for a person (or the owner).
      const secret = req.get("x-dada-internal-secret");
      if (secret) {
        if (!config.internalSecret || !secretsEqual(secret, config.internalSecret)) return null;
        const who = req.get("x-dada-user");
        if (who) return who.includes("@") ? store.userByEmail(who) : store.userById(who);
        const ws = store.firstWorkspace();
        const owner = ws ? store.members(ws.id).find((m) => m.role === "owner" && m.status === "active") : undefined;
        return owner ? store.userById(owner.id) : null;
      }
      const auth = req.get("authorization");
      if (!auth?.startsWith("Bearer ")) return null;
      try {
        const user = await verifyPersonToken(auth.slice(7).trim());
        return user && currentWorkspace(req, user) ? user : null;
      } catch {
        return null;
      }
    };
  // Renaming or erasing a page, where it is kept. Core has checked the person's rights.
  const told = async (r: globalThis.Response, who: string): Promise<void> => {
    if (!r.ok) throw new Error(`${who} answered ${r.status}`);
  };
  const tellPageServer = async (action: "rename" | "erase", body: object): Promise<void> => {
    if (!config.internalSecret) throw new Error("DADA_INTERNAL_SECRET is not set");
    const r = await fetch(`${config.artifactServerUrl}/api/v1/dada/pages/${action}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-dada-internal-secret": config.internalSecret },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
    if (!r.ok) throw new Error(`the page server answered ${r.status}`);
  };
  const pageServer: PageKeepers["artifacts"] = {
    rename: (ref, title) => tellPageServer("rename", { artifactId: ref, name: title }),
    erase: (ref) => tellPageServer("erase", { artifactId: ref }),
  };
  const docServer: PageKeepers["docs"] = {
    rename: async (viewer, ref, title) =>
      told(await toConnector(`/internal/doc/${encodeURIComponent(ref)}/title`, store.userById(viewer.userId)!, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ title }), signal: AbortSignal.timeout(20_000) }), "Dada Doc"),
    erase: async (viewer, ref) => told(await toConnector(`/internal/doc/${encodeURIComponent(ref)}`, store.userById(viewer.userId)!, { method: "DELETE", signal: AbortSignal.timeout(20_000) }), "Dada Doc"),
  };
  mountLibrary(app, {
    store,
    library,
    currentUser,
    currentWorkspace: (user, req) => (req.get("authorization") || req.get("x-dada-internal-secret") ? currentWorkspace(req, user) : placeOf(req, user)),
    requireUser,
    sameOrigin,
    bearerUser,
    mentions: { mailer, product: PRODUCT, publicUrl: config.publicUrl, notifier },
    embedOrigins: config.embedOrigins,
    internalCall: (req) => Boolean(config.internalSecret) && secretsEqual(req.get("x-dada-internal-secret") ?? "", config.internalSecret!),
    keepers: () => ({ sheets, canvases, artifacts: pageServer, docs: docServer }),
    agentOf: async (req) => (await actor(req))?.agent ?? null,
    onRemoval: (viewer, removal, titles, agent) => notifier.removed(removal, titles, viewer.userId, { id: agent.id, name: agent.name, role: "agent" }),
  });
  // Living pages: shared data and questions to the agent, for published pages.
  const aiConfig = aiConfigFromEnv(process.env);
  const live = mountLive(app, {
    store,
    library,
    currentUser,
    currentWorkspace: (user, req) => currentWorkspace(req, user),
    bearerUser,
    ai: opts.ai !== undefined ? opts.ai : aiConfig ? anthropicComplete(aiConfig) : null,
    aiPerHour: aiConfig?.perHour ?? 60,
    access: mediaAccess,
  });
  mountThemes(app, {
    themes,
    library,
    currentUser,
    currentWorkspace: (user, req) => placeOf(req, user),
    requireUser,
    sameOrigin,
    bearerUser,
    publicUrl: config.publicUrl,
    allowPrivateFetch: process.env.DADA_THEMES_ALLOW_PRIVATE_FETCH === "1",
  });

  // Images, videos and sounds pages show, sent on the side in parts (see media.ts).
  const media = new Media(store.db, config.dataDir, config.publicUrl, Number(process.env.DADA_MEDIA_MAX_BYTES) || undefined);
  mountMedia(app, {
    media,
    access: mediaAccess,
    publicUrl: config.publicUrl,
    internalOk: (req) => {
      const secret = req.get("x-dada-internal-secret");
      return !!config.internalSecret && !!secret && secretsEqual(secret, config.internalSecret);
    },
    checkRoom: (bytes) => quota.check(bytes),
    currentUser,
    currentWorkspace: (user, req) => currentWorkspace(req, user),
    bearerUser,
    allowPrivateFetch: process.env.DADA_THEMES_ALLOW_PRIVATE_FETCH === "1",
  });

  mountAgents(app, { store, provider, form, sameOrigin, requireUser, currentWorkspace, connectorUrl: config.connectorResource ?? `${config.publicUrl}/connect/mcp` });

  // ---------- versions (git), projects, tasks and proposals ----------
  const versions = opts.versions ?? new VersionStore(config.dataDir);
  /** The person, their team and role, and the agent acting for them (bearer token from the connector, or the browser). */
  const actor = async (req: Request): Promise<Actor | null> => {
    // Another Dada service on the private network, acting for a person: a person, no agent.
    if (req.get("x-dada-internal-secret")) {
      const user = await bearerUser(req);
      const ws = user && currentWorkspace(req, user);
      return user && ws ? { user, workspaceId: ws.workspace.id, role: ws.role, agent: null } : null;
    }
    const auth = req.get("authorization");
    if (auth?.startsWith("Bearer ")) {
      try {
        const jwks = JSON.parse(store.getSetting("oidc.jwks")!) as { keys: JWK[] };
        const publicKeys = { keys: jwks.keys.map(({ d, p, q, dp, dq, qi, ...pub }) => pub) };
        const { payload } = await jwtVerify(auth.slice(7).trim(), createLocalJWKSet(publicKeys), {
          issuer: config.issuer,
          audience: config.connectorResource ?? undefined,
        });
        const user = payload.sub ? store.userById(payload.sub) : null;
        const ws = user && currentWorkspace(req, user);
        if (!user || !ws) return null;
        const agent = typeof payload.agent_id === "string" ? store.agentById(payload.agent_id) : null;
        if (agent && (agent.status !== "active" || agent.owner_user_id !== user.id)) return null;
        if (agent) store.touchAgent(agent.id);
        return { user, workspaceId: ws.workspace.id, role: ws.role, agent };
      } catch {
        return null;
      }
    }
    const user = currentUser(req);
    const ws = user && placeOf(req, user);
    if (!user || !ws) return null;
    if (req.method !== "GET" && req.get("origin") && req.get("origin") !== config.publicUrl) return null;
    return { user, workspaceId: ws.workspace.id, role: ws.role, agent: null };
  };
  mountVersions(app, { versions, library, actor });
  const work = new Work(store.db);
  mountSkills(app, { store, library, work, versions, actor, form, sameOrigin, notifier });
  mountRuleChecks(app, { store, library, work, versions, checks: new RuleChecks(store.db), actor, form, sameOrigin, notifier });
  /** Into one project: a team member is added at once; anyone else gets a link and joins as a guest of the team. */
  const inviteToProject = async (a: Actor, project: { id: string; name: string }, rawEmail: string, role: string): Promise<ProjectInviteResult> => {
    const email = normalizeEmail(rawEmail);
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return { kind: "error", email, error: "Adresse e-mail invalide." };
    const workspace = store.workspace(a.workspaceId)!;
    const existing = store.userByEmail(email);
    const membership = existing && store.membership(workspace.id, existing.id);
    if (existing && membership) {
      if (membership.status !== "active") return { kind: "error", email, error: tr("Cette personne est désactivée dans l'équipe. Réactive-la d'abord dans Équipe.") };
      library.access.setMember(project.id, existing.id, role, a.user.id);
      return { kind: "added", email, name: existing.name || email };
    }
    const limit = memberLimitMessage(config, store, workspace);
    if (limit) return { kind: "error", email, error: limit };
    const { token } = store.createInvite(workspace.id, email, "guest", a.user.id, { id: project.id, role });
    const link = `${config.publicUrl}/id/invite/${token}`;
    let mailed = false;
    if (mailer) {
      try {
        await mailer.send(projectInviteMail(PRODUCT, email, a.user.name || a.user.email, project.name, workspace.name, (library.access.roleDef(a.workspaceId, project.id, role)?.label ?? role).toLowerCase(), link, `${config.publicUrl}/id/views`));
        mailed = true;
      } catch (error) {
        console.error("mail:", error);
      }
    }
    return { kind: "invited", email, link, mailed };
  };
  /** A small check script on a machine (no connector, no sign-in): it sends its agent's permanent key. Used only for setup reports. */
  const keyActor = (req: Request): Actor | null => {
    const auth = req.get("authorization");
    const found = auth?.startsWith("Key ") ? store.useAgentKey(auth.slice(4).trim()) : null;
    const agent = found ? store.agentById(found.agent_id) : null;
    const user = agent ? store.userById(agent.owner_user_id) : null;
    const member = agent && user ? store.membershipsOf(user.id).find((m) => m.workspace_id === agent.workspace_id && m.status === "active") : undefined;
    if (!agent || !user || !member || agent.status !== "active") return null;
    store.touchAgent(agent.id);
    return { user, workspaceId: agent.workspace_id, role: member.role, agent };
  };
  // A project's Google Drive block in Réglages du projet > Stockage (set below, once connections exist).
  let cloudBlock: ((a: Actor, p: Folder, req: Request) => string) | null = null;
  // Who is on a page now, and where: avatars and cursors of people and agents (here.ts).
  const here = new Here();
  // Who opened a page from outside the team: guests, and visitors by link (page-views.ts).
  const desk = new ViewsDesk(new PageViews(store.db), { store, library, shared: (ws) => links.openRefs(ws), members: (ws) => bridge.listMembers(ws) });
  mountHere(app, { here, library, actor, arrived: (req, a, ref, version) => desk.arrived(req, a, ref, version) });
  mountPageViews(app, { desk, store, library, actor, currentUser, form, sameOrigin, secure, invitedTo: (userId) => invitedTo(userId) });
  /** Publishes a page's or a deck's content as this person, unless the page people see has changed since. */
  const putBack = async (a: Actor, item: { kind: string; ref: string; title: string; content: string; live: string }) => {
    const r = await toConnector(`/internal/item/${encodeURIComponent(item.ref)}/put-back`, a.user, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(item) });
    const out = (await r.json().catch(() => ({}))) as { error?: string };
    if (!r.ok) throw new WorkError(r.status === 409 ? 409 : 502, r.status === 409 ? tr("Quelqu'un a changé la page depuis. Ouvre ses versions pour choisir laquelle rétablir.") : tr`Rien n'a changé : ${out.error ?? tr`erreur ${r.status}`}`);
  };
  mountWork(app, { here, desk, live, seal, ...(config.internalSecret ? { putBack } : {}), store, library, work, versions, actor, keyActor, publicUrl: config.publicUrl, form, sameOrigin, notifier, setup: new Setup(store.db), themes, invite: inviteToProject, cloud: (a, p, req) => cloudBlock?.(a, p, req) ?? "" });
  // Comment statuses, intents, priorities, roles and the event feed (artifact-server keeps the comments).
  mountComments(app, { comments: new Comments(store.db), library, actor, notifier });
  mountInbox(app, { store, notifier, actor, form, sameOrigin });
  // Dada Canvas: the infinite board (pages, sections, Web pages in frames, notes), live and versioned.
  const canvases = new Canvases(store.db);
  const sheets = new Sheets(store.db);
  mountCanvas(app, {
    here,
    canvases,
    library,
    actor,
    // Only a theme someone chose: with none, the board keeps its own look.
    themeCss: (a, folderId) => {
      const t = themes.resolve({ userId: a.user.id, workspaceId: a.workspaceId, role: a.role }, { folderChain: folderId ? library.pathOf(folderId).map((f) => f.id).reverse() : [] });
      return t.applied_from === "default" ? "" : themeCss(t);
    },
  });
  // The media library: photos, videos and sounds in the projects' folders, with light previews (see mediatheque.ts).
  const mediatheque = new Mediatheque(store.db, media, library, sheets, { autoProcess: process.env.DADA_MEDIATHEQUE_PREVIEWS !== "off" });
  mediatheque.mayTake = (viewer, fileId) => mediaAccess.mayTake(viewer, fileId);
  // The media in pages, decks, documents and canvases join the media library by themselves (see media-index.ts).
  const mediaIndex = process.env.DADA_MEDIA_INDEX === "off" ? null : new MediaIndexer({ db: store.db, media, mediatheque, library, versions, canvases, publicUrl: config.publicUrl });
  if (mediaIndex) {
    versions.onRecord((v) => mediaIndex.schedule(v.workspaceId, v.kind, v.ref, v.person.id ?? null, 2000, v.agent?.name ?? null));
    canvases.onChanged((ws, id, userId) => mediaIndex.schedule(ws, "board", id, userId, 15_000));
    // Once per team: the pages made before this existed.
    const t = setTimeout(() => mediaIndex.sweepAll(), 20_000);
    t.unref?.();
  }
  mountMediatheque(app, {
    mediatheque,
    access: mediaAccess,
    library,
    actor,
    storage: () => ({ ...quota.state(), more: hub ? `${hub.url}/id/orgs/cell/${encodeURIComponent(hub.cellId)}/plan` : undefined }),
    themeCss: (a, folderId) => {
      const t = themes.resolve({ userId: a.user.id, workspaceId: a.workspaceId, role: a.role }, { folderChain: folderId ? library.pathOf(folderId).map((f) => f.id).reverse() : [] });
      return t.applied_from === "default" ? "" : themeCss(t);
    },
  });
  mountSheets(app, {
    here,
    sheets,
    library,
    store,
    actor,
    themeCss: (a, folderId) => {
      const t = themes.resolve({ userId: a.user.id, workspaceId: a.workspaceId, role: a.role }, { folderChain: folderId ? library.pathOf(folderId).map((f) => f.id).reverse() : [] });
      return t.applied_from === "default" ? "" : themeCss(t);
    },
  });
  // Exports: Word, Excel, PowerPoint, PDF, Markdown, and a whole project as a .zip.
  // Decks, Web pages and Docs live outside core: the connector reads them for the person.
  const fromConnector = async <T>(a: Actor, path: string): Promise<T | null> => {
    if (!config.internalSecret) return null;
    const r = await toConnector(path, a.user, { signal: AbortSignal.timeout(20_000) });
    return r.ok ? ((await r.json()) as T) : null;
  };
  const exporter = new Exporter({
      library,
      store,
      sheets,
      canvases,
      versions,
      publicUrl: config.publicUrl,
      source: {
        deck: (a, ref) => fromConnector(a, `/internal/export/deck/${encodeURIComponent(ref)}`),
        page: (a, ref) => fromConnector(a, `/internal/export/page/${encodeURIComponent(ref)}`),
        write: (a, ref) => fromConnector(a, `/internal/export/write/${encodeURIComponent(ref)}`),
      },
  });
  mountExport(app, { actor, exporter, seal });

  // ---------- connections: Google Drive and Obsidian (Réglages > Outils reliés) ----------
  const secretBox = SecretBox.fromEnv(config.dataDir);
  const connections = new Connections(store.db, secretBox);
  // Docs, Sheets and Canvases shared by link with people who have no account.
  const links = new ShareLinks(store.db, secretBox);
  // A page in the archives opens for nobody.
  library.pageGrants = (userId) => links.grantsOf(userId).filter((g) => !library.isGone(g.ref, [g.kind]));
  invitedTo = (userId) => [...new Set(library.pageGrants(userId).map((g) => g.workspace_id))];
  mountShare(app, {
    links,
    desk,
    store,
    library,
    exporter,
    mailer,
    publicUrl: config.publicUrl,
    sameOrigin,
    form,
    currentUser,
    currentWorkspace: (user, req) => placeOf(req, user),
    enter: (res, user, workspaceId) => {
      if (user) setSession(res, user);
      chooseWorkspace(res, workspaceId);
    },
    docFile: async (user, ref, name) => {
      const r = await toConnector(`/internal/export/write/${encodeURIComponent(ref)}/files/${encodeURIComponent(name)}`, user, { signal: AbortSignal.timeout(60_000) });
      return r.ok ? r : null;
    },
    seal: (item, html) => mediaAccess.sealForLink(item, html),
  });
  const driveApp = opts.driveApp !== undefined ? opts.driveApp : driveAppFromEnv(process.env);
  const drive = driveApp ? new Drive(driveApp, connections, opts.googleUrls ?? googleUrls()) : null;
  // The whole install's backup: backup.sh's folder, read-only (deploy/selfhost mounts it on /backups).
  const installBackup = new InstallBackup(store.db, secretBox, connections, drive, process.env.DADA_INSTALL_BACKUPS?.trim() || null, updates.dir, new URL(config.publicUrl).host, process.env.DADA_BACKUP_MANAGED === "1");
  const cloudJobs = drive ? new CloudJobs({ store, library, connections, drive, mediatheque, exporter, installBackup }) : null;
  if (cloudJobs && process.env.DADA_CLOUD_JOBS !== "off") cloudJobs.start();
  const dadaland = new Dadaland(store.db, secretBox, opts.dadalandMcp);
  const dadalandCard = mountDadaland(app, { dadaland, library, actor, form, sameOrigin }).card;
  cloudBlock = mountConnections(app, { dadalandCard, store, library, connections, drive, jobs: cloudJobs, installBackup, updaterOnline: () => updates.updaterOnline(), mediatheque, exporter, actor, form, sameOrigin, publicUrl: config.publicUrl, driveCallback: driveCallbackFromEnv(process.env) }).cloudBlock;
  // Sending a project or folder to another organisation, whole (copy or move), or as a .dada file.
  const toConnectorBody = async <T>(a: Actor, path: string, body: Uint8Array | string, headers: Record<string, string>): Promise<T> => {
    const r = await toConnector(path, a.user, { method: "POST", headers, body: typeof body === "string" ? body : new Blob([body as Uint8Array<ArrayBuffer>]), signal: AbortSignal.timeout(10 * 60_000) });
    const out = (await r.json().catch(() => ({}))) as T & { error?: string };
    if (!r.ok) throw new Error(out.error ?? `HTTP ${r.status}`);
    return out;
  };
  mountTransfers(app, {
    db: store.db,
    store,
    library,
    transfers: new Transfers({
      library,
      store,
      sheets,
      canvases,
      versions,
      work,
      themes,
      media,
      mediatheque,
      publicUrl: config.publicUrl,
      source: config.internalSecret
        ? {
            page: (a, ref) => fromConnector(a, `/internal/export/page/${encodeURIComponent(ref)}`),
            deck: (a, ref) => fromConnector(a, `/internal/export/deck/${encodeURIComponent(ref)}`),
            writeState: (a, ref) => fromConnector(a, `/internal/export/write/${encodeURIComponent(ref)}/state`),
            writeMarkdown: (a, ref) => fromConnector(a, `/internal/export/write/${encodeURIComponent(ref)}`),
          }
        : undefined,
      sink: config.internalSecret
        ? {
            page: (a, p) =>
              toConnectorBody(a, "/internal/import/page", p.html, {
                "content-type": "text/html",
                "x-dada-title": encodeURIComponent(p.title),
                ...(p.pageId ? { "x-dada-page-id": p.pageId } : {}),
              }),
            deck: (a, d) => toConnectorBody(a, "/internal/import/deck", JSON.stringify({ deck: d.deck, page_id: d.pageId }), { "content-type": "application/x-dada-json" }),
            write: (a, w) =>
              toConnectorBody(a, "/internal/import/write", packDoc({ id: w.id, title: w.title, markdown: w.markdown, replace: w.replace, rehost: w.rehost }, w.state ?? new Uint8Array()), {
                "content-type": "application/x-dada-doc",
              }),
          }
        : undefined,
    }),
    actor,
    form,
    sameOrigin,
    publicUrl: config.publicUrl,
    dataDir: config.dataDir,
    hub: () => hub ?? hubLink?.side() ?? null,
    orgName: () => store.firstWorkspace()?.name ?? "",
  });
  // The whole Dada Page, to the hosted offer or to one's own server.
  if (config.mode === "selfhost") {
    mountMove(app, { config, store, db: store.db, version: updates.current, actor, requireUser, currentWorkspace, form, sameOrigin, hub, storage: () => quota.state(), scriptOnline: () => updates.updaterOnline() });
    app.use(accessRoutes({ store, form, sameOrigin, enabled: !hub, signIn: setSession }));
  }
  // Agents that came back under a new sign-in before reconnections were recognised: fold them into one.
  for (const m of store.mergeDuplicateAgents()) console.log(`[agents] merged ${m.merged.join(", ")} into ${m.kept}`);

  // ---------- agent bug reports ("Signalements") ----------
  const reports = opts.reports ?? new Reports(store, config);
  const internalOk = (req: Request) => {
    const secret = req.get("x-dada-internal-secret");
    return !!config.internalSecret && !!secret && secretsEqual(secret, config.internalSecret);
  };
  app.use(reportRoutes({ config, store, form, sameOrigin, requireUser, currentWorkspace, internalOk }, reports));

  // ---------- usage counts (no content) and support access ----------
  const usage = opts.usage ?? new Usage(store, config, () => updates.current);
  if (hubLink && !usage.upstream) {
    usage.linked = {
      current: () => {
        const l = hubLink.get();
        return l ? { url: l.url, cellId: l.cellId, cellToken: l.cellToken, share: hubLink.sharing() } : null;
      },
      revoked: () => hubLink.forget(),
    };
  }
  usage.start();
  store.onMembersChanged = () => usage.pushSoon();
  app.use(usageRoutes({ store, requireUser, currentWorkspace, internalOk }, usage));
  app.use(
    supportRoutes(
      {
        config,
        store,
        form,
        sameOrigin,
        currentUser,
        requireUser,
        currentWorkspace,
        setSessionToken: (res, token, expires) =>
          res.cookie(SESSION_COOKIE, token, { httpOnly: true, secure, sameSite: "lax", path: "/id", expires }),
        internalOk,
        openedPublicly: (input) => desk.openedPublicly(input),
      },
      support,
    ),
  );

  // Everything else under /id is the OpenID Connect provider (discovery, authorize, token, jwks, registration…).
  app.use("/id", provider.callback());

  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error(error);
    if (res.headersSent) return;
    res.status(500).send(page({ title: tr("Erreur"), narrow: true, body: tr`<h1>Un problème est survenu</h1><p class="lead">Réessaie. Si ça continue, regarde les journaux du serveur.</p>` }));
  });

  return { app, provider, bridge, mailer, updates, mediaIndex, cloudJobs };
}

function teamSwitcher(store: Store, user: User, currentId: string, hosted: boolean): string {
  const others = store.membershipsOf(user.id).filter((m) => m.workspace_id !== currentId);
  if (!others.length && !hosted) return "";
  const links = others.map((m) => `<a class="card" href="/id/switch/${esc(m.workspace_id)}"><b>${esc(m.name)}</b><span>${esc(roleLabel[m.role])}</span></a>`).join("");
  const create = hosted ? tr`<a class="card" href="/id/space"><b>+ Nouvel espace</b><span>Pour une autre équipe ou un autre client.</span></a>` : "";
  return tr`<h2>Tes autres espaces</h2><div class="cards">${links}${create}</div>`;
}

const syncError = () => tr("La bibliothèque n'a pas pu être mise à jour. Le propriétaire doit l’ouvrir une fois, puis réessaie.");

/** True when every return address of an app is on the person's own computer (127.0.0.1, ::1 or localhost). */
export function onThisComputer(uris: readonly string[] | undefined): boolean {
  if (!uris?.length) return false;
  return uris.every((u) => {
    try {
      const url = new URL(u);
      return url.protocol === "http:" && ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname);
    } catch {
      return false;
    }
  });
}

async function grantConsent(provider: Provider, req: Request, res: Response, details: Awaited<ReturnType<Provider["interactionDetails"]>>) {
  const { prompt, params, session } = details;
  const accountId = session!.accountId;
  let grant = details.grantId ? await provider.Grant.find(details.grantId) : undefined;
  if (!grant) grant = new provider.Grant({ accountId, clientId: params.client_id as string });
  const missing = prompt.details as { missingOIDCScope?: string[]; missingOIDCClaims?: string[]; missingResourceScopes?: Record<string, string[]> };
  if (missing.missingOIDCScope) grant.addOIDCScope(missing.missingOIDCScope.join(" "));
  if (missing.missingOIDCClaims) grant.addOIDCClaims(missing.missingOIDCClaims);
  for (const [indicator, scopes] of Object.entries(missing.missingResourceScopes ?? {})) grant.addResourceScope(indicator, scopes.join(" "));
  const grantId = await grant.save();
  await provider.interactionFinished(req, res, { consent: { grantId } }, { mergeWithLastSubmission: true });
}

async function revokeGrants(_provider: Provider, store: Store, userId: string) {
  // Remove every oidc record tied to this person (sessions, grants, refresh tokens).
  for (const row of store.db.prepare("SELECT model, id, payload FROM oidc_store").all() as { model: string; id: string; payload: string }[]) {
    try {
      const payload = JSON.parse(row.payload) as { accountId?: string };
      if (payload.accountId === userId) store.db.prepare("DELETE FROM oidc_store WHERE model = ? AND id = ?").run(row.model, row.id);
    } catch {
      /* ignore */
    }
  }
}






/**
 * Where an agent comes from, for the consent screen. Its name is whatever it says it is; this is not:
 * - an agent signed in by metadata document: the host of its https client_id (that site published it);
 * - another agent: where the sign-in goes back to (the person's computer, or a site).
 */
function clientOrigin(client: { clientId: string; redirectUris?: readonly string[] } | undefined): { host: string; verified: boolean } | undefined {
  if (!client) return undefined;
  if (/^https:\/\//.test(client.clientId) && (client as { clientIdMetadataDocument?: boolean }).clientIdMetadataDocument) {
    try {
      return { host: new URL(client.clientId).host, verified: true };
    } catch {
      return undefined;
    }
  }
  const first = client.redirectUris?.[0];
  if (!first) return undefined;
  try {
    const u = new URL(first);
    if (["127.0.0.1", "[::1]", "localhost"].includes(u.hostname)) return { host: tr("ton ordinateur"), verified: false };
    return { host: u.host, verified: false };
  } catch {
    return undefined;
  }
}

function consentPage(uid: string, clientName: string, user: User | null, team: string, agentName: string, mine: Agent[] = [], guess?: string, sure?: Agent, origin?: { host: string; verified: boolean }) {
  const from = origin
    ? `<p class="lead" style="text-align:center;margin-top:-6px;font-size:14px">${origin.verified ? tr`Vient de <b>${esc(origin.host)}</b> (adresse vérifiée)` : tr`Revient vers <b>${esc(origin.host)}</b>`}</p>`
    : "";
  const perm = (text: string) => `<li>${icons.check}${esc(text)}</li>`;
  if (sure) {
    return authPage({
      title: tr("Reconnecter"),
      signedIn: true,
      body: tr`<div style="display:flex;justify-content:center;margin-bottom:14px">${avatar({ key: sure.id, name: sure.name, owner: user?.name ?? "" }, 48)}</div>
<h1 style="text-align:center;font-size:28px">${esc(sure.name)} se reconnecte</h1>
${from}<p class="lead" style="text-align:center">C'est le même agent, avec le même identifiant${team ? tr` dans ${esc(team)}` : ""}. Connecté en tant que <b>${esc(user?.name ?? "")}</b>.</p>
<form method="post" action="/id/interaction/${esc(uid)}/consent" style="display:flex;flex-direction:column;gap:12px"><input type="hidden" name="agent" value="${esc(sure.id)}">
<button class="btn primary" name="decision" value="allow" autofocus>Continuer</button>
<button class="btn quiet" name="decision" value="other">C'est un autre agent</button>
<button class="btn quiet" name="decision" value="deny">Refuser</button></form>
<p class="legal">Tu peux couper son accès à tout moment dans Agents.</p>`,
    });
  }
  // A reconnection (or the same app on another computer) is the same agent: offer the person's agents first.
  const choice = mine.length
    ? tr`<fieldset class="pick"><legend>C'est lequel de tes agents ?</legend>${mine
        .map(
          (a) =>
            `<label><input type="radio" name="agent" value="${esc(a.id)}"${a.id === guess ? " checked" : ""}>${avatar({ key: a.id, name: a.name, owner: user?.name ?? "" }, 24)}<span><b>${esc(a.name)}</b><small>${a.status === "active" ? tr("le même, qui se reconnecte") : tr("accès coupé, il revient")}</small></span></label>`,
        )
        .join("")}<label><input type="radio" name="agent" value="new"${guess ? "" : " checked"}><span class="av-new">+</span><span><b>Un nouvel agent</b><small>avec son propre identifiant</small></span></label></fieldset>
<label for="agent_name" style="margin:0 0 -6px">Nom du nouvel agent</label><input id="agent_name" type="text" name="agent_name" value="${esc(agentName)}" maxlength="60">`
    : tr`<label for="agent_name" style="margin:0 0 -6px">Nom de l'agent</label><input id="agent_name" type="text" name="agent_name" value="${esc(agentName)}" maxlength="60">`;
  return authPage({
    title: tr("Autoriser"),
    signedIn: true,
    body: tr`<div class="apps"><span class="ic">${/claude/i.test(clientName) ? icons.claude : `<b>${esc(clientName.slice(0, 1).toUpperCase())}</b>`}</span><span class="dots">· · ·</span><span class="ic">${logoSvg("width:30px;height:30px")}</span></div>
<h1 style="text-align:center;font-size:28px">${esc(clientName)} veut rejoindre ${team ? esc(team) : esc(PRODUCT)} comme ton agent</h1>
${from}<p class="lead" style="text-align:center">Connecté en tant que <b>${esc(user?.name ?? "")}</b>. ${mine.length ? tr("Une reconnexion garde le même agent, avec le même identifiant.") : tr`Ce que fera l'agent s'affichera « ${esc(agentName)} · pour ${esc(user?.name ?? "toi")} ».`}</p>
<ul class="perm">${perm(tr("Publier et mettre à jour des pages en ton nom"))}${perm(tr("Lire les pages et les commentaires de ton espace"))}${perm(tr("Jamais supprimer une page sans ton accord, ni changer qui y a accès"))}</ul>
<form method="post" action="/id/interaction/${esc(uid)}/consent" style="display:flex;flex-direction:column;gap:12px">
${choice}
<button class="btn primary" name="decision" value="allow">Autoriser</button>
<button class="btn quiet" name="decision" value="deny">Refuser</button></form>
<p class="legal">Il aura son propre identifiant. Tu peux couper son accès à tout moment dans Agents, sans toucher à tes autres agents.</p>`,
  });
}

function teamPage(
  store: Store,
  config: Config,
  user: User,
  workspaceId: string,
  role: Role,
  opts: { error?: string; inviteLink?: string; invitedEmail?: string; mailed?: boolean },
) {
  const manage = role === "owner" || role === "admin";
  const domain = store.workspace(workspaceId)?.allowed_domain;
  const openNote = domain ? tr` Toute personne avec une adresse @${esc(domain)} peut aussi entrer.` : "";
  const members = store.members(workspaceId);
  const invites = store.pendingInvites(workspaceId);
  const rows = members
    .map((m) => {
      const status = m.status === "disabled" ? tr` <span class="tag red">Désactivé</span>` : "";
      const action =
        manage && m.role !== "owner" && m.user_id !== user.id
          ? `<form method="post" action="/id/team/member"><input type="hidden" name="user" value="${esc(m.user_id)}">
<button class="ghost" name="action" value="${m.status === "disabled" ? "enable" : "disable"}">${m.status === "disabled" ? tr("Réactiver") : tr("Désactiver")}</button></form>`
          : "";
      return `<tr><td>${esc(m.name)}${status}</td><td>${esc(m.email)}</td><td><span class="tag">${esc(roleLabel[m.role])}</span></td><td>${action}</td></tr>`;
    })
    .join("");
  // Agents: each one acts for one person, never with more rights than that person.
  const agents = store.agentsOf(workspaceId).filter((a) => a.status === "active");
  const cut = store.agentsOf(workspaceId).length - agents.length;
  const seen = (iso: string | null) => {
    if (!iso) return tr("jamais");
    const min = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
    if (min < 2) return tr("à l'instant");
    if (min < 60) return tr`il y a ${min} min`;
    if (min < 24 * 60) return tr`il y a ${Math.round(min / 60)} h`;
    return tr`le ${new Date(iso).toLocaleDateString(locale(), { day: "numeric", month: "short" })}`;
  };
  const agentRows = agents
    .map(
      (a) =>
        `<tr><td><span class="who-cell">${avatar({ key: a.id, name: a.name, owner: a.owner_name }, 22)}${esc(a.name)}</span></td><td><span class="who-cell">${avatar({ key: a.owner_email, name: a.owner_name, owner: null }, 22)}${esc(a.owner_name)}</span></td><td>${esc(seen(a.last_seen_at))}</td><td>${
          manage || a.owner_user_id === user.id ? tr`<a class="ghost" href="/review/settings/agents" target="_top">Gérer</a>` : ""
        }</td></tr>`,
    )
    .join("");
  const agentsTable = tr`<h2>Agents</h2>${
    agents.length
      ? tr`<table><tr><th>Agent</th><th>Agit pour</th><th>Dernière activité</th><th></th></tr>${agentRows}</table>`
      : tr`<p class="lead">Aucun agent pour l'instant. Un agent apparaît ici quand quelqu'un relie Claude, ChatGPT ou son propre agent.</p>`
  }<p class="hint">Chaque agent a son propre identifiant et agit pour une seule personne, jamais avec plus de droits qu'elle.${cut ? tr` ${cut} accès coupé${cut > 1 ? "s" : ""} ne ${cut > 1 ? tr("sont") : tr("est")} pas affiché${cut > 1 ? "s" : ""}.` : ""}</p>`;
  const pending = invites.length
    ? tr`<h2>Invitations en attente</h2><table>${invites
        .map(
          (i) =>
            tr`<tr><td>${esc(i.email)}</td><td><span class="tag">${esc(roleLabel[i.role])}</span></td><td>expire le ${esc(i.expires_at.slice(0, 10))}</td><td>${
              manage
                ? tr`<form method="post" action="/id/team/revoke-invite"><input type="hidden" name="id" value="${esc(i.id)}"><button class="ghost">Annuler</button></form>`
                : ""
            }</td></tr>`,
        )
        .join("")}</table>`
    : "";
  const link = opts.inviteLink
    ? tr`<div class="note"><b>${opts.mailed ? tr`Invitation envoyée par e-mail à ${esc(opts.invitedEmail)}.` : tr`Invitation créée pour ${esc(opts.invitedEmail)}.`}</b> ${opts.mailed ? tr("Tu peux aussi lui passer ce lien") : tr("Envoie-lui ce lien")} (valable 14 jours) :${copyField("invite", opts.inviteLink)}</div>`
    : "";
  const inviteForm = manage
    ? tr`<h2>Inviter quelqu'un</h2>${link}<form method="post" action="/id/team/invite" class="inline-form">
<div><label>Adresse e-mail</label><input name="email" type="email" required></div>
<div class="shrink"><label>Rôle</label><select name="role"><option value="member">Membre</option><option value="admin">Admin</option></select></div>
<div class="shrink"><button class="btn primary inline">Inviter</button></div></form>`
    : "";
  return page({
    title: tr("Équipe"),
    user,
    body: tr`<h1>Équipe</h1><p class="lead">Les personnes qui ont accès à cet espace.${openNote} <a class="link" href="/id/roles">Rôles de l'équipe</a></p>${errorBox(opts.error)}${inviteForm}
<h2>Membres</h2><table><tr><th>Nom</th><th>Email</th><th>Rôle</th><th></th></tr>${rows}</table>${agentsTable}${pending}${teamSwitcher(store, user, workspaceId, config.mode === "hosted")}`,
  });
}
