import { randomBytes, randomUUID } from "node:crypto";
import express, { type Request, type Response } from "express";
import type { Config } from "./config.ts";
import type { Role, Store, User, Workspace } from "./db.ts";
import { esc, page } from "./views.ts";
import { live, locale, tr } from "./lang/index.ts";

/**
 * Bug reports from agents ("Signalements").
 *
 * - The connector's report_bug tool sends each report here (private network, internal secret).
 *   Owners and admins read them at /id/reports and mark them fixed.
 * - Sharing with the Dada Page team is off by default. An admin can tick a box on that page, or the
 *   person can ask their agent explicitly ("send it to the Dada team"), which sends that one report.
 *   Only the description travels (summary, what happened, expected, steps, tool, severity, agent),
 *   with a random install id: never who, which team, which page, or page content.
 * - An instance that receives reports from other installs turns on DADA_REPORTS_INBOX=on.
 *   They land at POST /id/reports/inbox (public, size and rate limited) and show on the same page.
 *
 * DADA_REPORTS_UPSTREAM  where shared reports go (default the Dada Page team's instance). "off" hides sharing.
 * DADA_REPORTS_INBOX     "on" to accept reports from other installs.
 * DADA_REPORTS_INBOX_ADMINS  comma-separated emails who see received reports (default: owners and admins).
 */

export const DEFAULT_UPSTREAM = "https://dada.hint3rland.com/id/reports/inbox";
const VERSION = "0.1";

export const REPORTS_SCHEMA = `
CREATE TABLE IF NOT EXISTS reports (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,            -- 'agent' (this install) or 'install' (received from another install)
  workspace_id TEXT,
  created_at TEXT NOT NULL,
  summary TEXT NOT NULL,
  what_happened TEXT NOT NULL,
  expected TEXT,
  steps TEXT,
  tool TEXT,
  item_id TEXT,
  severity TEXT NOT NULL,
  agent TEXT,
  user_email TEXT,
  install_id TEXT,
  version TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  shared_at TEXT,
  share_error TEXT
);
CREATE INDEX IF NOT EXISTS reports_ws ON reports(workspace_id, created_at);
`;

export interface Report {
  id: string;
  source: "agent" | "install";
  workspace_id: string | null;
  created_at: string;
  summary: string;
  what_happened: string;
  expected: string | null;
  steps: string | null;
  tool: string | null;
  item_id: string | null;
  severity: "blocking" | "annoying" | "minor";
  agent: string | null;
  user_email: string | null;
  install_id: string | null;
  version: string | null;
  status: "open" | "fixed";
  shared_at: string | null;
  share_error: string | null;
}

const SEVERITIES = ["blocking", "annoying", "minor"] as const;
const severityLabel: Record<string, string> = live({ blocking: "Bloquant", annoying: "Gênant", minor: "Mineur" });

function text(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim().slice(0, max);
  return t || null;
}

/** The fields that may leave this install. */
function shareable(r: Report, installId: string) {
  return {
    summary: r.summary,
    what_happened: r.what_happened,
    expected: r.expected,
    steps: r.steps,
    tool: r.tool,
    severity: r.severity,
    agent: r.agent,
    created_at: r.created_at,
    install_id: installId,
    version: VERSION,
  };
}

export interface ReportDeps {
  config: Config;
  store: Store;
  form: express.RequestHandler;
  sameOrigin: express.RequestHandler;
  requireUser: (req: Request, res: Response) => User | null;
  currentWorkspace: (req: Request, user: User) => { workspace: Workspace; role: Role } | null;
  internalOk: (req: Request) => boolean;
  /** Tests replace the network call. */
  fetch?: typeof fetch;
  env?: NodeJS.ProcessEnv;
}

export class Reports {
  readonly upstream: string | null;
  readonly inbox: boolean;
  private readonly inboxAdmins: string[];
  private readonly fetcher: typeof fetch;

  constructor(private readonly store: Store, config: Config, env: NodeJS.ProcessEnv = process.env, fetcher: typeof fetch = fetch) {
    store.db.exec(REPORTS_SCHEMA);
    const up = env.DADA_REPORTS_UPSTREAM?.trim() || DEFAULT_UPSTREAM;
    // Never send to ourselves.
    this.upstream = up === "off" || up.startsWith(`${config.publicUrl}/`) ? null : up;
    this.inbox = (env.DADA_REPORTS_INBOX ?? "").trim() === "on";
    this.inboxAdmins = (env.DADA_REPORTS_INBOX_ADMINS ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
    this.fetcher = fetcher;
  }

  get installId(): string {
    let id = this.store.getSetting("install.id");
    if (!id) this.store.setSetting("install.id", (id = `inst_${randomBytes(9).toString("base64url")}`));
    return id;
  }
  sharing(workspaceId: string): boolean {
    return !!this.upstream && this.store.getSetting(`reports.share.${workspaceId}`) === "on";
  }
  setSharing(workspaceId: string, on: boolean): void {
    this.store.setSetting(`reports.share.${workspaceId}`, on ? "on" : "off");
  }
  canSeeInbox(user: User, role: Role): boolean {
    if (!this.inbox) return false;
    return this.inboxAdmins.length ? this.inboxAdmins.includes(user.email.toLowerCase()) : role === "owner" || role === "admin";
  }

  add(input: Record<string, unknown>, meta: { source: Report["source"]; workspaceId?: string | null; userEmail?: string | null; installId?: string | null; version?: string | null }): Report | null {
    const summary = text(input.summary, 140);
    const what = text(input.what_happened, 4000);
    if (!summary || !what) return null;
    const severity = SEVERITIES.includes(input.severity as never) ? (input.severity as Report["severity"]) : "annoying";
    const r: Report = {
      id: `rep_${randomUUID()}`,
      source: meta.source,
      workspace_id: meta.workspaceId ?? null,
      created_at: new Date().toISOString(),
      summary,
      what_happened: what,
      expected: text(input.expected, 2000),
      steps: text(input.steps, 2000),
      tool: text(input.tool, 60),
      item_id: meta.source === "agent" ? text(input.item_id, 120) : null,
      severity,
      agent: text(input.agent, 40),
      user_email: meta.userEmail ?? null,
      install_id: meta.installId ?? null,
      version: meta.version ?? null,
      status: "open",
      shared_at: null,
      share_error: null,
    };
    this.store.db
      .prepare(
        `INSERT INTO reports (id, source, workspace_id, created_at, summary, what_happened, expected, steps, tool, item_id, severity, agent, user_email, install_id, version, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open')`,
      )
      .run(r.id, r.source, r.workspace_id, r.created_at, r.summary, r.what_happened, r.expected, r.steps, r.tool, r.item_id, r.severity, r.agent, r.user_email, r.install_id, r.version);
    return r;
  }

  get(id: string): Report | null {
    return (this.store.db.prepare("SELECT * FROM reports WHERE id = ?").get(id) as unknown as Report | undefined) ?? null;
  }
  forWorkspace(workspaceId: string, limit = 200): Report[] {
    return this.store.db.prepare("SELECT * FROM reports WHERE source = 'agent' AND workspace_id = ? ORDER BY created_at DESC LIMIT ?").all(workspaceId, limit) as unknown as Report[];
  }
  received(limit = 200): Report[] {
    return this.store.db.prepare("SELECT * FROM reports WHERE source = 'install' ORDER BY created_at DESC LIMIT ?").all(limit) as unknown as Report[];
  }
  setStatus(id: string, status: Report["status"]): void {
    this.store.db.prepare("UPDATE reports SET status = ? WHERE id = ?").run(status, id);
  }

  /** Sends one report's description to the Dada Page team. Returns true when it arrived. */
  async share(r: Report): Promise<boolean> {
    if (!this.upstream) return false;
    try {
      const res = await this.fetcher(this.upstream, {
        method: "POST",
        headers: { "content-type": "application/json", "user-agent": `dada-pages/${VERSION}` },
        body: JSON.stringify(shareable(r, this.installId)),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      this.store.db.prepare("UPDATE reports SET shared_at = ?, share_error = NULL WHERE id = ?").run(new Date().toISOString(), r.id);
      return true;
    } catch (error) {
      this.store.db.prepare("UPDATE reports SET share_error = ? WHERE id = ?").run(error instanceof Error ? error.message : String(error), r.id);
      return false;
    }
  }
}

/** Simple sliding-window counters, in memory. */
class Limiter {
  private hits = new Map<string, number[]>();
  constructor(private readonly max: number, private readonly windowMs: number) {}
  allow(key: string): boolean {
    const now = Date.now();
    const list = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (list.length >= this.max) {
      this.hits.set(key, list);
      return false;
    }
    list.push(now);
    this.hits.set(key, list);
    if (this.hits.size > 10_000) this.hits.clear();
    return true;
  }
}

export function reportRoutes(deps: ReportDeps, reports: Reports): express.Router {
  const { store, form, sameOrigin, requireUser, currentWorkspace, internalOk } = deps;
  const router = express.Router();
  const json = express.json({ limit: "32kb" });
  const perIp = new Limiter(20, 3600_000);
  const overall = new Limiter(300, 3600_000);

  // From the connector, on the private network.
  router.post("/id/internal/reports", json, async (req, res) => {
    if (!internalOk(req)) return res.status(401).json({ error: "unauthorized" });
    const who = req.get("x-dada-user");
    const user = who ? (who.includes("@") ? store.userByEmail(who) : store.userById(who)) : null;
    const ws = user ? store.membershipsOf(user.id)[0]?.workspace_id : store.firstWorkspace()?.id;
    const r = reports.add(req.body ?? {}, { source: "agent", workspaceId: ws ?? null, userEmail: user?.email ?? null });
    if (!r) return res.status(400).json({ error: "summary and what_happened are required" });
    const asked = req.body?.send_to_team === true;
    const shared = (asked || (r.workspace_id ? reports.sharing(r.workspace_id) : false)) ? await reports.share(r) : false;
    res.json({ id: r.id, shared, sharing_available: !!reports.upstream, page: `${deps.config.publicUrl}/id/reports` });
  });

  // From other installs, when this instance is the team's inbox.
  router.post("/id/reports/inbox", json, (req, res) => {
    if (!reports.inbox) return res.status(404).json({ error: "not_found" });
    if (!overall.allow("all") || !perIp.allow(req.ip ?? "?")) return res.status(429).json({ error: "too_many" });
    const b = req.body ?? {};
    const installId = text(b.install_id, 40);
    const r = reports.add(b, { source: "install", installId, version: text(b.version, 20) });
    if (!r) return res.status(400).json({ error: "invalid" });
    res.status(201).json({ ok: true });
  });

  const manager = (req: Request, res: Response) => {
    const user = requireUser(req, res);
    if (!user) return null;
    const { workspace, role } = currentWorkspace(req, user)!;
    if (role !== "owner" && role !== "admin") {
      res.status(403).send(page({ title: tr("Signalements"), user, body: tr`<h1>Signalements</h1><p class="lead">Seuls les propriétaires et les admins de l'espace voient les signalements.</p>` }));
      return null;
    }
    return { user, workspace, role };
  };

  router.get("/id/reports", (req, res) => {
    const m = manager(req, res);
    if (!m) return;
    res.send(reportsPage(reports, m.user, m.workspace, m.role, String(req.query.tab ?? ""), String(req.query.done ?? "")));
  });

  router.post("/id/reports/settings", form, sameOrigin, (req, res) => {
    const m = manager(req, res);
    if (!m) return;
    reports.setSharing(m.workspace.id, req.body.share === "on");
    res.redirect("/id/reports?done=settings");
  });

  const own = (r: Report | null, m: { workspace: Workspace; user: User; role: Role }) =>
    !!r && ((r.source === "agent" && r.workspace_id === m.workspace.id) || (r.source === "install" && reports.canSeeInbox(m.user, m.role)));

  router.post("/id/reports/:id/status", form, sameOrigin, (req, res) => {
    const m = manager(req, res);
    if (!m) return;
    const r = reports.get(String(req.params.id));
    if (own(r, m)) reports.setStatus(r!.id, req.body.status === "fixed" ? "fixed" : "open");
    res.redirect(r?.source === "install" ? "/id/reports?tab=received" : "/id/reports");
  });

  router.post("/id/reports/:id/share", form, sameOrigin, async (req, res) => {
    const m = manager(req, res);
    if (!m) return;
    const r = reports.get(String(req.params.id));
    if (!r || r.source !== "agent" || r.workspace_id !== m.workspace.id) return res.redirect("/id/reports");
    const ok = await reports.share(r);
    res.redirect(`/id/reports?done=${ok ? "shared" : "share-failed"}`);
  });

  return router;
}

function reportCard(r: Report, opts: { canShare: boolean; received: boolean }): string {
  const when = new Date(r.created_at).toLocaleString(locale(), { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Paris" });
  const sev = `<span class="tag${r.severity === "blocking" ? " red" : ""}">${esc(severityLabel[r.severity] ?? r.severity)}</span>`;
  const status = r.status === "fixed" ? tr` <span class="tag">Réglé</span>` : "";
  const shared = r.shared_at ? tr` <span class="tag">Envoyé à l'équipe Dada</span>` : "";
  const meta = [r.agent ? esc(r.agent) : "", r.tool ? tr`outil <code>${esc(r.tool)}</code>` : "", r.item_id ? tr`élément <code>${esc(r.item_id)}</code>` : "", r.user_email && !opts.received ? esc(r.user_email) : "", opts.received && r.install_id ? tr`installation <code>${esc(r.install_id)}</code>` : "", when]
    .filter(Boolean)
    .join(" · ");
  const detail = (label: string, v: string | null) => (v ? `<p><b>${label}</b><br>${esc(v).replace(/\n/g, "<br>")}</p>` : "");
  const actions = [
    `<form method="post" action="/id/reports/${esc(r.id)}/status"><input type="hidden" name="status" value="${r.status === "fixed" ? "open" : "fixed"}"><button class="ghost">${r.status === "fixed" ? tr("Rouvrir") : tr("Marquer réglé")}</button></form>`,
    opts.canShare && !r.shared_at
      ? tr`<form method="post" action="/id/reports/${esc(r.id)}/share"><button class="ghost">Envoyer à l'équipe Dada</button></form>`
      : "",
  ].join("");
  return `<details class="report${r.status === "fixed" ? " fixed" : ""}"><summary><span class="sum">${esc(r.summary)}</span>${sev}${status}${shared}</summary>
<div class="meta">${meta}</div>${detail(tr("Ce qui s'est passé"), r.what_happened)}${detail(tr("Attendu"), r.expected)}${detail(tr("Étapes"), r.steps)}
${r.share_error && !r.shared_at ? tr`<p class="error">L'envoi à l'équipe a échoué (${esc(r.share_error)}). Réessaie plus tard.</p>` : ""}
<div class="actions">${actions}</div></details>`;
}

const STYLE = `<style>
details.report{border:1px solid var(--d-line);border-radius:var(--d-radius-lg);padding:12px 14px;margin:10px 0}
details.report.fixed{opacity:.6}
details.report summary{cursor:pointer;display:flex;gap:8px;align-items:center;flex-wrap:wrap;list-style:none}
details.report summary .sum{font-weight:500;margin-right:auto}
details.report .meta{color:var(--d-ink-2);font-size:13px;margin:8px 0}
details.report p{font-size:14px;margin:8px 0}
details.report .actions{display:flex;gap:4px}
.share{display:flex;gap:12px;align-items:flex-start;border:1px solid var(--d-line);border-radius:var(--d-radius-lg);padding:14px;margin:16px 0}
.share input{width:18px;height:18px;margin-top:2px;flex:none}
.share small{display:block;color:var(--d-ink-2);margin-top:4px}
.tabs{display:flex;gap:4px;margin:8px 0 0}.tabs a{padding:6px 10px;border-radius:var(--d-radius-sm);text-decoration:none;color:var(--d-ink-2)}.tabs a.on{background:var(--d-hover);color:var(--d-ink)}
</style>`;

function reportsPage(reports: Reports, user: User, workspace: Workspace, role: Role, tab: string, done: string): string {
  const inbox = reports.canSeeInbox(user, role);
  const received = inbox && tab === "received";
  const list = received ? reports.received() : reports.forWorkspace(workspace.id);
  const open = list.filter((r) => r.status === "open").length;
  const tabs = inbox
    ? tr`<div class="tabs"><a href="/id/reports" class="${received ? "" : "on"}">De nos agents</a><a href="/id/reports?tab=received" class="${received ? "on" : ""}">Reçus des installations</a></div>`
    : "";
  const sharing = reports.sharing(workspace.id);
  const shareBox =
    !received && reports.upstream
      ? tr`<form method="post" action="/id/reports/settings" class="share"><input type="checkbox" id="share" name="share" ${sharing ? "checked" : ""} onchange="this.form.requestSubmit()">
<label for="share" style="margin:0;font-weight:400"><b>Envoyer les signalements à l'équipe Dada Page</b>
<small>Pour nous aider à corriger les bugs. Seule la description part (résumé, ce qui s'est passé, l'outil, l'agent). Jamais le contenu de tes pages, ni qui l'a signalé, ni le nom de ton espace. Sans cette case, rien ne part, sauf si tu demandes explicitement à ton agent de nous envoyer un signalement.</small></label>
<noscript><button class="btn inline">Enregistrer</button></noscript></form>`
      : "";
  const notes: Record<string, string> = {
    settings: sharing ? tr("C'est noté : les prochains signalements seront envoyés à l'équipe Dada Page.") : tr("C'est noté : les signalements restent ici."),
    shared: tr("Envoyé à l'équipe Dada Page. Merci."),
    "share-failed": tr("L'envoi n'a pas marché. Réessaie plus tard."),
  };
  const note = notes[done] ? `<div class="note">${esc(notes[done]!)}</div>` : "";
  const empty = received
    ? tr`<p class="lead">Aucun signalement reçu pour l'instant.</p>`
    : tr`<p class="lead">Aucun signalement pour l'instant. Quand un agent (Claude, ChatGPT…) rencontre un bug avec Dada Page, il le note ici.</p>`;
  const cards = list.map((r) => reportCard(r, { canShare: !received && !!reports.upstream, received })).join("");
  const lead = received
    ? tr`Les signalements que d'autres installations ont choisi de nous envoyer. ${open} à traiter.`
    : tr`Les bugs que les agents de l'espace ont rencontrés. ${open} à traiter.`;
  return page({
    title: tr("Signalements"),
    user,
    body: tr`${STYLE}<h1>Signalements</h1>${tabs}<p class="lead">${list.length ? lead : ""}</p>${note}${shareBox}${list.length ? cards : empty}`,
  });
}
