import { randomBytes } from "node:crypto";
import express, { type NextFunction, type Request, type Response } from "express";
import type { Config } from "./config.ts";
import { hashToken, newToken, type Role, type Store, type User, type Workspace } from "./db.ts";
import { copyField, errorBox, esc, page } from "./views.ts";
import { live, locale, tr } from "./lang/index.ts";

/**
 * Support access, only with the team's written permission.
 *
 * Nobody from the Dada Page team has an account in an organisation's space. To get help, an owner or an
 * admin gives a time-limited access here: how long (1 hour, 1 day, 7 days), with which role, and why.
 * That makes a one-time link. The support person opens it and gets a session that ends with the access.
 *
 * - Every sign-in and every request the support session makes in core is written to a journal the team
 *   reads on this page. The team can cut the access at any moment.
 * - When the access ends (time or "Couper"), the account is disabled, its sessions and agent grants are
 *   deleted, and it leaves the library.
 * - Hosted organisations (DADA_SUPPORT_UPSTREAM + DADA_CELL_TOKEN) send the link to the Dada Page team's
 *   support inbox. Otherwise the admin copies the link and sends it themselves.
 *
 * DADA_SUPPORT_EMAIL  the support mailbox, e.g. support@example.com. Each access gets its own account,
 *                     support+<id>@<domain>, so the journal tells accesses apart.
 */

export const SUPPORT_SCHEMA = `
CREATE TABLE IF NOT EXISTS support_grants (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  ended_at TEXT,
  ended_by TEXT,
  user_id TEXT,
  sent_at TEXT,
  send_error TEXT
);
CREATE TABLE IF NOT EXISTS support_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  grant_id TEXT NOT NULL,
  at TEXT NOT NULL,
  what TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS support_log_grant ON support_log(grant_id, at);
`;

export interface SupportGrant {
  id: string;
  workspace_id: string;
  role: "member" | "admin";
  reason: string;
  created_by: string;
  created_at: string;
  expires_at: string;
  used_at: string | null;
  ended_at: string | null;
  ended_by: string | null;
  user_id: string | null;
  sent_at: string | null;
  send_error: string | null;
}

export const SUPPORT_HOURS = [1, 24, 168] as const;
const hoursLabel: Record<number, string> = live({ 1: "1 heure", 24: "1 jour", 168: "7 jours" });

export interface SupportBridge {
  admit(workspaceId: string, email: string, displayName: string, role: Role): Promise<void>;
  deactivate(workspaceId: string, email: string): Promise<void>;
  /** The library's members (its ids are the ones it sends when a page is opened). */
  listMembers?(workspaceId: string): Promise<{ id: string; email: string }[]>;
}

export class Support {
  readonly upstream: string | null;
  private readonly cellToken: string | null;
  private readonly cellId: string | null;
  readonly mailbox: string;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    readonly store: Store,
    private readonly config: Config,
    private readonly bridge: SupportBridge,
    env: NodeJS.ProcessEnv = process.env,
    private readonly fetcher: typeof fetch = fetch,
  ) {
    store.db.exec(SUPPORT_SCHEMA);
    this.cellToken = env.DADA_CELL_TOKEN?.trim() || null;
    this.cellId = env.DADA_CELL_ID?.trim() || null;
    const up = env.DADA_SUPPORT_UPSTREAM?.trim();
    this.upstream = up && up !== "off" && this.cellToken && this.cellId ? up : null;
    this.mailbox = (env.DADA_SUPPORT_EMAIL?.trim() || "support@dadapage.com").toLowerCase();
  }

  private emailFor(grantId: string): string {
    const [local, domain] = this.mailbox.split("@");
    return `${local}+${grantId.slice(4, 14).toLowerCase()}@${domain}`;
  }

  grants(workspaceId: string): SupportGrant[] {
    return this.store.db.prepare("SELECT * FROM support_grants WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 50").all(workspaceId) as unknown as SupportGrant[];
  }
  grant(id: string): SupportGrant | null {
    return (this.store.db.prepare("SELECT * FROM support_grants WHERE id = ?").get(id) as unknown as SupportGrant | undefined) ?? null;
  }
  log(grantId: string): { at: string; what: string }[] {
    return this.store.db.prepare("SELECT at, what FROM support_log WHERE grant_id = ? ORDER BY id DESC LIMIT 500").all(grantId) as { at: string; what: string }[];
  }
  note(grantId: string, what: string): void {
    this.store.db.prepare("INSERT INTO support_log (grant_id, at, what) VALUES (?, ?, ?)").run(grantId, new Date().toISOString(), what.slice(0, 300));
  }
  active(g: SupportGrant, now = Date.now()): boolean {
    return !g.ended_at && new Date(g.expires_at).getTime() > now;
  }
  private members = new Map<string, { at: number; byId: Map<string, string> }>();
  private lastOpen = new Map<string, number>();

  /**
   * The library says someone opened a page (see web patch 0118). Kept only when that someone is a support
   * account with an open access: then it goes into that access's journal. Everyone else's opens are dropped.
   */
  async opened(input: { principal?: unknown; artifact?: unknown; name?: unknown; project?: unknown }, now = Date.now()): Promise<boolean> {
    const principal = typeof input.principal === "string" ? input.principal : "";
    if (!principal || !this.bridge.listMembers) return false;
    const open = (this.store.db.prepare("SELECT * FROM support_grants WHERE ended_at IS NULL AND user_id IS NOT NULL").all() as unknown as SupportGrant[]).filter((g) =>
      this.active(g, now),
    );
    for (const g of open) {
      const user = this.store.userById(g.user_id!);
      if (!user) continue;
      let cached = this.members.get(g.workspace_id);
      if (!cached || now - cached.at > 60_000 || !cached.byId.has(principal)) {
        const list = await this.bridge.listMembers(g.workspace_id).catch(() => []);
        cached = { at: now, byId: new Map(list.map((m) => [m.id, m.email.toLowerCase()])) };
        this.members.set(g.workspace_id, cached);
      }
      if (cached.byId.get(principal) !== user.email.toLowerCase()) continue;
      const artifact = typeof input.artifact === "string" ? input.artifact.slice(0, 80) : "";
      const key = `${g.id}:${artifact}`;
      if (now - (this.lastOpen.get(key) ?? 0) < 60_000) return true;
      this.lastOpen.set(key, now);
      const name = typeof input.name === "string" && input.name.trim() ? input.name.trim().slice(0, 120) : artifact;
      const project = typeof input.project === "string" && input.project.trim() ? ` (${input.project.trim().slice(0, 80)})` : "";
      this.note(g.id, tr`Page ouverte : « ${name} »${project}`);
      return true;
    }
    return false;
  }

  /** The grant behind a support account, if this user is one. */
  grantOfUser(userId: string): SupportGrant | null {
    return (this.store.db.prepare("SELECT * FROM support_grants WHERE user_id = ?").get(userId) as unknown as SupportGrant | undefined) ?? null;
  }

  /** Gives access. Returns the one-time link. */
  async create(ws: Workspace, by: User, hours: number, role: "member" | "admin", reason: string): Promise<{ grant: SupportGrant; link: string }> {
    const token = newToken();
    const now = new Date();
    const grant: SupportGrant = {
      id: `sup_${randomBytes(9).toString("hex")}`,
      workspace_id: ws.id,
      role,
      reason: reason.trim().slice(0, 500),
      created_by: by.id,
      created_at: now.toISOString(),
      expires_at: new Date(now.getTime() + hours * 3600_000).toISOString(),
      used_at: null,
      ended_at: null,
      ended_by: null,
      user_id: null,
      sent_at: null,
      send_error: null,
    };
    this.store.db
      .prepare("INSERT INTO support_grants (id, workspace_id, token_hash, role, reason, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(grant.id, ws.id, hashToken(token), role, grant.reason, by.id, grant.created_at, grant.expires_at);
    this.note(grant.id, tr`Accès donné par ${by.name || by.email} : ${hoursLabel[hours] ?? `${hours} h`}, rôle ${role === "admin" ? tr("Admin") : tr("Membre")}`);
    const link = `${this.config.publicUrl}/id/support/enter/${token}`;
    if (this.upstream) {
      try {
        const res = await this.fetcher(this.upstream, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${this.cellToken}` },
          body: JSON.stringify({ cell: this.cellId, grant: grant.id, link, role, reason: grant.reason, expires_at: grant.expires_at }),
          signal: AbortSignal.timeout(15_000),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        this.store.db.prepare("UPDATE support_grants SET sent_at = ? WHERE id = ?").run(new Date().toISOString(), grant.id);
        grant.sent_at = new Date().toISOString();
        this.note(grant.id, tr("Lien envoyé à l'équipe support Dada Page"));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.store.db.prepare("UPDATE support_grants SET send_error = ? WHERE id = ?").run(message, grant.id);
        grant.send_error = message;
      }
    }
    return { grant, link };
  }

  /** The support person opens the link: a support account, a session that ends with the access. */
  async enter(token: string): Promise<{ user: User; grant: SupportGrant; sessionToken: string } | null> {
    const g = this.store.db.prepare("SELECT * FROM support_grants WHERE token_hash = ?").get(hashToken(token)) as unknown as SupportGrant | undefined;
    if (!g || !this.active(g) || g.used_at) return null;
    const email = this.emailFor(g.id);
    const user = this.store.userByEmail(email) ?? this.store.createUser(email, "Support Dada Page");
    if (this.store.membership(g.workspace_id, user.id)) {
      this.store.db.prepare("UPDATE memberships SET role = ?, status = 'active' WHERE workspace_id = ? AND user_id = ?").run(g.role, g.workspace_id, user.id);
    } else {
      this.store.addMember(g.workspace_id, user.id, g.role);
    }
    this.store.db.prepare("UPDATE support_grants SET used_at = ?, user_id = ? WHERE id = ?").run(new Date().toISOString(), user.id, g.id);
    const sessionToken = newToken();
    this.store.db.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)").run(hashToken(sessionToken), user.id, g.expires_at);
    this.note(g.id, tr("Le support est entré"));
    try {
      await this.bridge.admit(g.workspace_id, user.email, user.name, g.role);
    } catch (error) {
      this.note(g.id, tr("Bibliothèque : accès pas encore ouvert"));
      console.error("support admit:", error instanceof Error ? error.message : error);
    }
    return { user, grant: { ...g, used_at: new Date().toISOString(), user_id: user.id }, sessionToken };
  }

  /** Ends an access now: account disabled, sessions and agent grants deleted, out of the library. */
  async end(g: SupportGrant, by: string): Promise<void> {
    if (!g.ended_at) {
      this.store.db.prepare("UPDATE support_grants SET ended_at = ?, ended_by = ? WHERE id = ?").run(new Date().toISOString(), by, g.id);
      this.note(g.id, by === "time" ? tr("Accès terminé (durée écoulée)") : tr`Accès coupé par ${by}`);
    }
    if (!g.user_id) return;
    const user = this.store.userById(g.user_id);
    this.store.db.prepare("DELETE FROM sessions WHERE user_id = ?").run(g.user_id);
    this.store.db.prepare("UPDATE memberships SET status = 'disabled' WHERE workspace_id = ? AND user_id = ?").run(g.workspace_id, g.user_id);
    for (const row of this.store.db.prepare("SELECT model, id, payload FROM oidc_store").all() as { model: string; id: string; payload: string }[]) {
      try {
        if ((JSON.parse(row.payload) as { accountId?: string }).accountId === g.user_id) {
          this.store.db.prepare("DELETE FROM oidc_store WHERE model = ? AND id = ?").run(row.model, row.id);
        }
      } catch {
        /* ignore */
      }
    }
    if (user) await this.bridge.deactivate(g.workspace_id, user.email).catch((e) => console.error("support deactivate:", e instanceof Error ? e.message : e));
  }

  /** Closes accesses whose time is up. */
  async sweep(now = Date.now()): Promise<number> {
    const due = this.store.db
      .prepare("SELECT * FROM support_grants WHERE ended_at IS NULL AND expires_at <= ?")
      .all(new Date(now).toISOString()) as unknown as SupportGrant[];
    for (const g of due) await this.end(g, "time");
    return due.length;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.sweep().catch((e) => console.error("support sweep:", e)), 60_000);
    this.timer.unref();
  }
}

export interface SupportDeps {
  config: Config;
  store: Store;
  form: express.RequestHandler;
  sameOrigin: express.RequestHandler;
  currentUser: (req: Request) => User | null;
  requireUser: (req: Request, res: Response) => User | null;
  currentWorkspace: (req: Request, user: User) => { workspace: Workspace; role: Role } | null;
  setSessionToken: (res: Response, token: string, expires: Date) => void;
  internalOk?: (req: Request) => boolean;
  /** A page open to anyone with the link was opened (see page-views-routes.ts). */
  openedPublicly?: (input: Record<string, unknown>) => Promise<void>;
}

const when = (iso: string) => new Date(iso).toLocaleString(locale(), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Paris" });

/**
 * Journals every request of a support session, and ends the session as soon as its access ends.
 * Mounted before every other route.
 */
export function supportGuard(support: Support, currentUser: (req: Request) => User | null) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.headers.cookie?.includes("dada_session=")) return next();
    const user = currentUser(req);
    if (!user) return next();
    const g = support.grantOfUser(user.id);
    if (!g) return next();
    if (!support.active(g)) {
      void support.end(g, "time");
      res.clearCookie("dada_session", { path: "/id" });
      return res.status(403).send(page({ title: tr("Accès terminé"), narrow: true, body: tr`<h1>Accès terminé</h1><p class="lead">L'accès du support à cet espace est terminé.</p>` }));
    }
    if (!/^\/id\/assets\//.test(req.path)) support.note(g.id, `${req.method} ${req.path.slice(0, 200)}`);
    next();
  };
}

export function supportRoutes(deps: SupportDeps, support: Support): express.Router {
  const router = express.Router();

  // The library, on the private network: a page was opened (journaled only for a support access; by a public link: page-views-routes.ts).
  router.post("/id/internal/library/opened", express.json({ limit: "8kb" }), (req, res) => {
    if (!deps.internalOk?.(req)) return res.status(401).json({ error: "unauthorized" });
    res.status(202).json({ ok: true });
    const opened = (req.body ?? {}) as Record<string, unknown>;
    if (opened.public === true) return void deps.openedPublicly?.(opened).catch((e) => console.error("page views:", e instanceof Error ? e.message : e));
    void support.opened(opened).catch((e) => console.error("support opened:", e instanceof Error ? e.message : e));
  });
  const manager = (req: Request, res: Response) => {
    const user = deps.requireUser(req, res);
    if (!user) return null;
    const { workspace, role } = deps.currentWorkspace(req, user)!;
    if (role !== "owner" && role !== "admin") {
      res.status(403).send(page({ title: tr("Accès support"), user, body: tr`<h1>Accès support</h1><p class="lead">Réservé aux propriétaires et aux admins.</p>` }));
      return null;
    }
    // A support account never gives access to support.
    if (support.grantOfUser(user.id)) {
      res.status(403).send(page({ title: tr("Accès support"), user, body: tr`<h1>Accès support</h1><p class="lead">Le support ne peut pas gérer ses propres accès.</p>` }));
      return null;
    }
    return { user, workspace };
  };

  router.get("/id/support", (req, res) => {
    const who = manager(req, res);
    if (!who) return;
    res.send(supportPage(support, who.user, who.workspace, {}));
  });

  router.post("/id/support/grants", deps.form, deps.sameOrigin, async (req, res) => {
    const who = manager(req, res);
    if (!who) return;
    const hours = Number(req.body.hours);
    const role = req.body.role === "admin" ? "admin" : "member";
    const reason = String(req.body.reason ?? "").trim();
    if (!SUPPORT_HOURS.includes(hours as 1)) return res.status(400).send(supportPage(support, who.user, who.workspace, { error: tr("Choisis une durée.") }));
    if (reason.length < 3) return res.status(400).send(supportPage(support, who.user, who.workspace, { error: tr("Dis en une phrase pourquoi le support doit entrer.") }));
    const { grant, link } = await support.create(who.workspace, who.user, hours, role, reason);
    res.send(supportPage(support, who.user, who.workspace, { link, grant }));
  });

  router.post("/id/support/grants/:id/end", deps.form, deps.sameOrigin, async (req, res) => {
    const who = manager(req, res);
    if (!who) return;
    const g = support.grant(String(req.params.id));
    if (!g || g.workspace_id !== who.workspace.id) return res.status(404).end();
    await support.end(g, who.user.name || who.user.email);
    res.redirect(303, "/id/support");
  });

  router.get("/id/support/enter/:token", async (req, res) => {
    const entered = await support.enter(String(req.params.token));
    if (!entered) {
      return res.status(404).send(page({ title: tr("Lien expiré"), narrow: true, body: tr`<h1>Ce lien ne marche plus</h1><p class="lead">Il a déjà servi, ou l'accès est terminé. Demande un nouvel accès à l'équipe.</p>` }));
    }
    deps.setSessionToken(res, entered.sessionToken, new Date(entered.grant.expires_at));
    res.cookie("dada_ws", entered.grant.workspace_id, { httpOnly: true, secure: deps.config.publicUrl.startsWith("https://"), sameSite: "lax", path: "/id" });
    res.redirect(303, "/");
  });

  return router;
}

function supportPage(support: Support, user: User, ws: Workspace, opts: { link?: string; grant?: SupportGrant; error?: string }): string {
  const grants = support.grants(ws.id);
  const now = Date.now();
  const state = (g: SupportGrant) =>
    support.active(g, now)
      ? g.used_at
        ? tr`<span class="tag">En cours, jusqu'au ${esc(when(g.expires_at))}</span>`
        : tr`<span class="tag">Lien pas encore utilisé</span>`
      : tr`<span class="tag red">${tr("Terminé|support")}</span>`;
  const rows = grants
    .map((g) => {
      const by = support.store.userById(g.created_by);
      const journal = support.log(g.id);
      const cut = support.active(g, now)
        ? tr`<form method="post" action="/id/support/grants/${esc(g.id)}/end"><button class="btn inline">Couper l'accès</button></form>`
        : "";
      return tr`<div class="card" style="display:block;margin:0 0 12px"><div style="display:flex;justify-content:space-between;gap:12px;align-items:center"><div><b>${esc(g.reason)}</b><br><small>Donné par ${esc(by?.name || by?.email || "?")} le ${esc(when(g.created_at))} · ${g.role === "admin" ? tr("Admin") : tr("Membre")}</small></div><div style="display:flex;gap:8px;align-items:center">${state(g)}${cut}</div></div>
<details${opts.grant?.id === g.id ? " open" : ""}><summary>Journal (${journal.length})</summary><table>${journal.map((l) => `<tr><td style="white-space:nowrap">${esc(when(l.at))}</td><td><code>${esc(l.what)}</code></td></tr>`).join("")}</table></details></div>`;
    })
    .join("");
  const made = opts.link
    ? tr`<div class="note"><b>Accès créé.</b> ${
        opts.grant?.sent_at
          ? tr("Le lien a été envoyé à l'équipe support Dada Page. Le voici aussi, il ne sert qu'une fois :")
          : opts.grant?.send_error
            ? tr`L'envoi au support n'a pas marché (${esc(opts.grant.send_error)}). Envoie ce lien toi-même, il ne sert qu'une fois :`
            : tr("Envoie ce lien à la personne du support. Il ne sert qu'une fois :")
      }${copyField("support-link", opts.link)}</div>`
    : "";
  return page({
    title: tr("Accès support"),
    user,
    body: tr`<h1>Accès support</h1><p class="lead">Personne de l'équipe Dada Page ne peut entrer dans votre espace sans votre accord. Ici, vous donnez un accès limité dans le temps. Tout ce que fait le support est noté dans le journal, et vous pouvez couper l'accès à tout moment.</p>${errorBox(opts.error)}${made}
<h2>Donner un accès</h2><form method="post" action="/id/support/grants" class="inline-form">
<div><label>Pourquoi ?</label><input name="reason" required maxlength="500" placeholder="Ex. : un deck ne s'ouvre plus"></div>
<div class="shrink"><label>Durée</label><select name="hours">${SUPPORT_HOURS.map((h) => `<option value="${h}"${h === 24 ? " selected" : ""}>${hoursLabel[h]}</option>`).join("")}</select></div>
<div class="shrink"><label>Rôle</label><select name="role"><option value="member">Membre</option><option value="admin">Admin</option></select></div>
<div class="shrink"><button class="btn primary inline">Donner l'accès</button></div></form>
<h2>Accès donnés</h2>${rows || tr`<p class="lead">Aucun pour l'instant.</p>`}`,
  });
}
