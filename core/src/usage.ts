import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import express, { type Request, type Response } from "express";
import type { Config } from "./config.ts";
import type { Role, Store, User, Workspace } from "./db.ts";
import { FREE_PLAN, PAID_PLAN } from "./plans.ts";
import { emailHash } from "./hub.ts";
import { esc, page } from "./views.ts";

/**
 * Usage, without content.
 *
 * - The connector counts each tool call (tool name, agent app, success or error, time taken) and sends
 *   the counts here every minute (private network, internal secret).
 * - Core adds a few totals: people, agents, number of pages by kind, disk used.
 * - Never titles, text, file names, page ids, e-mails or names. Agent apps are grouped
 *   ("Claude", "ChatGPT", "autre"), never the name a person gave their agent.
 * - Owners and admins see it at /id/usage, with exactly what leaves the install, if anything.
 * - Only a hosted organisation sends it on (DADA_USAGE_UPSTREAM + DADA_CELL_TOKEN). A self-hosted
 *   install sends nothing unless its operator sets those two.
 */

export const USAGE_SCHEMA = `
CREATE TABLE IF NOT EXISTS usage_daily (
  day TEXT NOT NULL,
  tool TEXT NOT NULL,
  client TEXT NOT NULL,
  calls INTEGER NOT NULL DEFAULT 0,
  errors INTEGER NOT NULL DEFAULT 0,
  refused INTEGER NOT NULL DEFAULT 0,
  ms_total INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, tool, client)
);
`;

export interface ToolCount {
  tool: string;
  client: string;
  calls: number;
  errors: number;
  /** Guided refusals: Dada Page stopped the agent on purpose (rules to answer, page that exists). Not errors. */
  refused: number;
  ms_total: number;
}

export interface Snapshot {
  version: string;
  people: number;
  agents: number;
  agents_active_7d: number;
  items: Record<string, number>;
  folders: number;
  storage_bytes: number;
  open_reports: number;
}

export interface UsagePayload {
  cell: string;
  day: string;
  tools: (ToolCount & { day: string })[];
  snapshot: Partial<Snapshot> & { version: string };
  /** SHA-256 of members' e-mails, so the hub can list a person's organisations. Never the e-mails. */
  members: string[];
  /** A linked self-host: false sends no counts at all (only the version and the members). */
  share?: boolean;
}

const CLIENTS = ["Claude", "ChatGPT", "Codex", "Cursor", "Hermes", "Grok", "Gemini", "Mistral"];
/** Agent apps are grouped under a few known names; anything else is "autre". */
export function clientFamily(raw: unknown): string {
  const s = typeof raw === "string" ? raw.toLowerCase() : "";
  for (const c of CLIENTS) if (s.includes(c.toLowerCase())) return c;
  if (s.includes("openai")) return "ChatGPT";
  if (s.includes("anthropic")) return "Claude";
  return "autre";
}

/** Tool names are short identifiers. Anything else is dropped, so no text can slip through this field. */
function toolName(raw: unknown): string | null {
  return typeof raw === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(raw) ? raw : null;
}

const today = (d = new Date()) => d.toISOString().slice(0, 10);

function dirBytes(dir: string, depth = 0): number {
  if (depth > 12) return 0;
  let total = 0;
  let entries: string[] = [];
  try {
    entries = readdirSync(dir);
  } catch {
    return 0;
  }
  for (const name of entries) {
    const p = join(dir, name);
    try {
      const st = statSync(p);
      total += st.isDirectory() ? dirBytes(p, depth + 1) : st.size;
    } catch {
      /* gone meanwhile */
    }
  }
  return total;
}

/** Setting: members allowed on the free plan, as the hosted site says (hosted organisations only). */
export const CELL_MAX_MEMBERS = "cell.max_members";
/** Setting: the organisation's paid options and credits, as the hosted site says. */
export const CELL_BILLING = "cell.billing";

export class Usage {
  readonly upstream: string | null;
  readonly cellId: string | null;
  private readonly cellToken: string | null;
  lastPush: { at: string; ok: boolean; error?: string } | null = null;
  private timer: NodeJS.Timeout | null = null;
  /**
   * A self-host its owner linked to a hub (hub-link.ts). Used only when no upstream is set by the server.
   * `share`: « Aider à améliorer Dada Page ». `revoked` is called when the hub no longer knows this install.
   */
  linked: { current: () => { url: string; cellId: string; cellToken: string; share: boolean } | null; revoked: () => void } | null = null;

  constructor(
    private readonly store: Store,
    private readonly config: Config,
    private readonly version: () => string,
    env: NodeJS.ProcessEnv = process.env,
    private readonly fetcher: typeof fetch = fetch,
  ) {
    store.db.exec(USAGE_SCHEMA);
    // Older installs: the table has no "refused" column yet.
    const cols = store.db.prepare("PRAGMA table_info(usage_daily)").all() as { name: string }[];
    if (!cols.some((c) => c.name === "refused")) store.db.exec("ALTER TABLE usage_daily ADD COLUMN refused INTEGER NOT NULL DEFAULT 0");
    const up = env.DADA_USAGE_UPSTREAM?.trim();
    this.cellToken = env.DADA_CELL_TOKEN?.trim() || null;
    this.cellId = env.DADA_CELL_ID?.trim() || null;
    this.upstream = up && up !== "off" && this.cellToken && this.cellId ? up : null;
  }

  /** Adds counts sent by the connector. Unknown or malformed entries are ignored. */
  record(entries: unknown[], day = today()): number {
    const add = this.store.db.prepare(
      `INSERT INTO usage_daily (day, tool, client, calls, errors, refused, ms_total) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(day, tool, client) DO UPDATE SET calls = calls + excluded.calls, errors = errors + excluded.errors, refused = refused + excluded.refused, ms_total = ms_total + excluded.ms_total`,
    );
    let kept = 0;
    for (const e of entries.slice(0, 500)) {
      if (!e || typeof e !== "object") continue;
      const o = e as Record<string, unknown>;
      const tool = toolName(o.tool);
      const calls = Math.max(0, Math.min(100_000, Math.floor(Number(o.calls) || 0)));
      if (!tool || !calls) continue;
      const errors = Math.max(0, Math.min(calls, Math.floor(Number(o.errors) || 0)));
      const refused = Math.max(0, Math.min(calls - errors, Math.floor(Number(o.refused) || 0)));
      const ms = Math.max(0, Math.min(calls * 600_000, Math.floor(Number(o.ms_total) || 0)));
      add.run(day, tool, clientFamily(o.client), calls, errors, refused, ms);
      kept++;
    }
    return kept;
  }

  counts(sinceDay: string): (ToolCount & { day: string })[] {
    return this.store.db
      .prepare("SELECT day, tool, client, calls, errors, refused, ms_total FROM usage_daily WHERE day >= ? ORDER BY day, tool, client")
      .all(sinceDay) as unknown as (ToolCount & { day: string })[];
  }

  snapshot(): Snapshot {
    const one = (sql: string, ...args: string[]) => Number((this.store.db.prepare(sql).get(...args) as { n: number } | undefined)?.n ?? 0);
    const has = (table: string) => one("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = ?", table) > 0;
    const weekAgo = new Date(Date.now() - 7 * 86400_000).toISOString();
    const items: Record<string, number> = {};
    if (has("lib_items")) {
      for (const r of this.store.db.prepare("SELECT kind, COUNT(*) AS n FROM lib_items GROUP BY kind").all() as { kind: string; n: number }[]) {
        if (/^[a-z]{1,20}$/.test(r.kind)) items[r.kind] = r.n;
      }
    }
    const dataDir = this.config.dataDir;
    return {
      version: this.version(),
      // Support accounts are not people of the team (and are never billed).
      people: has("support_grants")
        ? one("SELECT COUNT(*) AS n FROM memberships WHERE status = 'active' AND user_id NOT IN (SELECT user_id FROM support_grants WHERE user_id IS NOT NULL)")
        : one("SELECT COUNT(*) AS n FROM memberships WHERE status = 'active'"),
      agents: one("SELECT COUNT(*) AS n FROM agents WHERE status = 'active'"),
      agents_active_7d: one("SELECT COUNT(*) AS n FROM agents WHERE status = 'active' AND last_seen_at >= ?", weekAgo),
      items,
      folders: has("lib_folders") ? one("SELECT COUNT(*) AS n FROM lib_folders") : 0,
      storage_bytes: dataDir === ":memory:" ? 0 : dirBytes(dataDir),
      open_reports: has("reports") ? one("SELECT COUNT(*) AS n FROM reports WHERE status = 'open' AND source = 'agent'") : 0,
    };
  }

  /** Exactly what is sent upstream: the last two days of counts and the totals. */
  payload(now = new Date(), link?: { cellId: string; share: boolean }): UsagePayload {
    const since = today(new Date(now.getTime() - 86400_000));
    const emails = this.store.db.prepare("SELECT u.email FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.status = 'active'").all() as { email: string }[];
    const members = emails.map((e) => emailHash(e.email)).sort();
    // A linked self-host without sharing: its version and its members' hashes, nothing else.
    if (link && !link.share) return { cell: link.cellId, day: today(now), tools: [], snapshot: { version: this.version() }, members, share: false };
    return { cell: link?.cellId ?? this.cellId ?? "", day: today(now), tools: this.counts(since), snapshot: this.snapshot(), members, ...(link ? { share: true } : {}) };
  }

  /** Where counts go now: the server's upstream (hosted organisations), or the hub this self-host is linked to. */
  private target(): { url: string; token: string; link?: { cellId: string; share: boolean } } | null {
    if (this.upstream) return { url: this.upstream, token: this.cellToken! };
    const l = this.linked?.current();
    return l ? { url: `${l.url}/id/cells/usage`, token: l.cellToken, link: { cellId: l.cellId, share: l.share } } : null;
  }

  async push(): Promise<boolean> {
    const target = this.target();
    if (!target) return false;
    try {
      const res = await this.fetcher(target.url, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${target.token}` },
        body: JSON.stringify(this.payload(new Date(), target.link)),
        signal: AbortSignal.timeout(15_000),
      });
      this.lastPush = { at: new Date().toISOString(), ok: res.ok, error: res.ok ? undefined : `HTTP ${res.status}` };
      // The hub unlinked this self-host (from its side): forget the link here too.
      if (target.link && res.status === 401) this.linked?.revoked();
      // A linked self-host takes no plan or limits from the hub.
      if (res.ok && !target.link) this.applyPlan(((await res.json().catch(() => ({}))) as { plan?: unknown }).plan);
      return res.ok;
    } catch (error) {
      this.lastPush = { at: new Date().toISOString(), ok: false, error: error instanceof Error ? error.message : String(error) };
      return false;
    }
  }

  /**
   * The subscription lives on the hosted site (Stripe). Each answer to a push carries the organisation's
   * plan: it is copied onto this install's team, so free plan limits apply here too.
   */
  applyPlan(plan: unknown): boolean {
    if (!plan || typeof plan !== "object") return false;
    const p = plan as { name?: unknown; status?: unknown; max_members?: unknown };
    if (p.name !== PAID_PLAN && p.name !== FREE_PLAN) return false;
    const status = typeof p.status === "string" && /^[a-z_]{1,30}$/.test(p.status) ? p.status : null;
    const ws = this.store.firstWorkspace();
    if (!ws) return false;
    this.store.updateBilling(ws.id, { plan: p.name, plan_status: status });
    const max = Number(p.max_members);
    this.store.setSetting(CELL_MAX_MEMBERS, Number.isInteger(max) && max > 0 ? String(max) : "");
    // Paid options (backup, media library sizes) and remote-computer credits, for the features that use them.
    const options = Array.isArray((p as { options?: unknown }).options) ? ((p as { options: unknown[] }).options.filter((o) => typeof o === "string" && /^[a-z0-9_]{1,30}$/.test(o)) as string[]) : [];
    const credits = Math.max(0, Math.floor(Number((p as { credits_cents?: unknown }).credits_cents) || 0));
    this.store.setSetting(CELL_BILLING, JSON.stringify({ options, credits_cents: credits }));
    return true;
  }

  /** Sends every 15 minutes, first a minute after start. */
  start(): void {
    if ((!this.upstream && !this.linked) || this.timer) return;
    setTimeout(() => void this.push(), 60_000).unref();
    this.timer = setInterval(() => void this.push(), 15 * 60_000);
    this.timer.unref();
  }
}

export interface UsageDeps {
  store: Store;
  requireUser: (req: Request, res: Response) => User | null;
  currentWorkspace: (req: Request, user: User) => { workspace: Workspace; role: Role } | null;
  internalOk: (req: Request) => boolean;
}

export function usageRoutes(deps: UsageDeps, usage: Usage): express.Router {
  const router = express.Router();

  // The connector's counts. Private network only (Caddy refuses /id/internal/* from outside).
  router.post("/id/internal/usage", express.json({ limit: "256kb" }), (req, res) => {
    if (!deps.internalOk(req)) return res.status(401).json({ error: "unauthorized" });
    const entries = Array.isArray(req.body?.entries) ? (req.body.entries as unknown[]) : [];
    res.json({ ok: true, kept: usage.record(entries) });
  });

  router.get("/id/usage", (req, res) => {
    const user = deps.requireUser(req, res);
    if (!user) return;
    const { role } = deps.currentWorkspace(req, user)!;
    if (role !== "owner" && role !== "admin") return res.status(403).send(page({ title: "Utilisation", user, body: `<h1>Utilisation</h1><p class="lead">Réservé aux propriétaires et aux admins.</p>` }));
    res.send(usagePage(user, usage));
  });

  return router;
}

const fmtBytes = (n: number) =>
  n >= 1e9 ? `${(n / 1e9).toFixed(1).replace(".", ",")} Go` : n >= 1e6 ? `${Math.round(n / 1e6)} Mo` : `${Math.round(n / 1e3)} Ko`;

const kindLabel: Record<string, string> = { page: "Pages Web", deck: "Decks", doc: "Docs", write: "Docs", canvas: "Canvas", board: "Canvas", sheet: "Sheets", media: "Médias" };

export function usagePage(user: User, usage: Usage): string {
  const since = today(new Date(Date.now() - 29 * 86400_000));
  const rows = usage.counts(since);
  const byTool = new Map<string, { calls: number; errors: number; refused: number; ms: number }>();
  const byClient = new Map<string, number>();
  for (const r of rows) {
    const t = byTool.get(r.tool) ?? { calls: 0, errors: 0, refused: 0, ms: 0 };
    t.calls += r.calls;
    t.errors += r.errors;
    t.refused += r.refused ?? 0;
    t.ms += r.ms_total;
    byTool.set(r.tool, t);
    byClient.set(r.client, (byClient.get(r.client) ?? 0) + r.calls);
  }
  const total = [...byTool.values()].reduce((s, t) => s + t.calls, 0);
  const errors = [...byTool.values()].reduce((s, t) => s + t.errors, 0);
  const refused = [...byTool.values()].reduce((s, t) => s + t.refused, 0);
  const snap = usage.snapshot();
  const toolRows = [...byTool]
    .sort((a, b) => b[1].calls - a[1].calls)
    .map(
      ([tool, t]) =>
        `<tr><td><code>${esc(tool)}</code></td><td>${t.calls}</td><td>${t.errors ? `<span class="tag red">${t.errors}</span>` : "0"}</td><td>${t.refused}</td><td>${Math.round(t.ms / Math.max(1, t.calls))} ms</td></tr>`,
    )
    .join("");
  const clients = [...byClient].sort((a, b) => b[1] - a[1]).map(([c, n]) => `${esc(c)} ${n}`).join(" · ");
  const items = Object.entries(snap.items).map(([k, n]) => `${esc(kindLabel[k] ?? k)} ${n}`).join(" · ") || "aucune";
  const linked = usage.upstream ? null : usage.linked?.current();
  const sent = usage.upstream
    ? `<h2>Ce qui est envoyé à l'équipe Dada Page</h2><p class="lead">Tous les quarts d'heure. Seulement des chiffres : jamais un titre, un texte, un nom de fichier ou un nom de personne. Les membres sont envoyés brouillés (empreinte SHA-256 de l'e-mail), pour que chacun retrouve ses organisations.${
        usage.lastPush ? ` Dernier envoi : ${esc(usage.lastPush.at.slice(0, 16).replace("T", " "))} UTC, ${usage.lastPush.ok ? "reçu" : `échec (${esc(usage.lastPush.error ?? "")})`}.` : ""
      }</p><pre style="max-height:320px;overflow:auto;font-size:12px">${esc(JSON.stringify(usage.payload(), null, 2))}</pre>`
    : linked
      ? `<h2>Ce qui est envoyé à votre compte Dada Page</h2><p class="lead">Tous les quarts d'heure, vers ${esc(new URL(linked.url).host)}. ${
          linked.share
            ? "« Aider à améliorer Dada Page » est activé : les chiffres ci-dessous partent aussi."
            : "Seulement la version et les membres brouillés (empreinte SHA-256 de l'e-mail). Aucun compteur."
        } <a class="link" href="/id/hub/settings">Régler</a></p><pre style="max-height:320px;overflow:auto;font-size:12px">${esc(JSON.stringify(usage.payload(new Date(), { cellId: linked.cellId, share: linked.share }), null, 2))}</pre>`
      : `<h2>Envoi</h2><p class="lead">Rien n'est envoyé hors de ce serveur.</p>`;
  return page({
    title: "Utilisation",
    user,
    body: `<h1>Utilisation</h1><p class="lead">Ce que font les agents dans cet espace, sur 30 jours. Que des compteurs, jamais le contenu.</p>
<table>
<tr><td>Appels d'outils</td><td>${total}${total ? ` (${errors} en erreur, ${Math.round((errors / total) * 100)} %${refused ? ` ; ${refused} refus guidés : règles à cocher, page qui existe déjà` : ""})` : ""}</td></tr>
<tr><td>Par application</td><td>${clients || "—"}</td></tr>
<tr><td>Personnes</td><td>${snap.people}</td></tr>
<tr><td>Agents</td><td>${snap.agents} (${snap.agents_active_7d} actifs cette semaine)</td></tr>
<tr><td>Éléments</td><td>${items} · ${snap.folders} dossiers</td></tr>
<tr><td>Stockage</td><td>${fmtBytes(snap.storage_bytes)}</td></tr>
</table>
<h2>Outils</h2>${toolRows ? `<table><tr><th>Outil</th><th>Appels</th><th>Erreurs</th><th>Refus guidés</th><th>Temps moyen</th></tr>${toolRows}</table>` : `<p class="lead">Aucun appel pour l'instant.</p>`}
${sent}`,
  });
}
