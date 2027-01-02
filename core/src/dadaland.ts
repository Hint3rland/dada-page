import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { SecretBox } from "./connections.ts";
import { live, tr } from "./lang/index.ts";

/**
 * Dadaland (Réglages > Outils reliés): images, video, voice, 3D and heavy jobs for the team's agents,
 * paid in Dadaland credits.
 *
 * An admin links the organisation once with a Dadaland organisation key. The key is sealed here and is
 * never shown again, not to people and not to agents. Agents ask Dada Page to start a run; Dada Page
 * checks the team's limits, calls Dadaland with the key and writes one line per run in the history:
 * when, which project, which agent, what, how many credits. People read that history in the settings.
 *
 * Limits, set in the card:
 * - per task: a run estimated above it is refused, and the agent asks the person first;
 * - per month: the whole team's spending through this link (finished runs at their price, runs in
 *   flight at their high estimate).
 * Dadaland keeps its own limits too (the key's monthly cap, the organisation's balance).
 *
 * DADA_DADALAND_URL   optional: Dadaland's MCP address. Default https://mcp.dadaland.ai/api/mcp
 */

export const DADALAND_URL = "https://mcp.dadaland.ai/api/mcp";

/** Runs that spend credits. The ones with dry_run give their price first. */
const SPENDING = new Set(["generate", "run_technique", "run_workflow", "edit_image", "erase_objects", "remove_background"]);
const DRY_RUN = new Set(["generate", "run_workflow", "edit_image", "erase_objects", "remove_background"]);
/** Free reads an agent needs to choose and prepare a run. */
const READS = new Set([
  "list_techniques",
  "get_technique",
  "get_workflow",
  "list_models",
  "get_model_settings",
  "list_node_types",
  "read_guide",
  "select_objects",
  "upload_image",
  "create_upload_url",
  "complete_upload",
  "list_uploads",
  "list_generations",
  "get_balance",
]);
export const DADALAND_TOOLS = [...SPENDING, ...READS, "get_run", "cancel_run"];

export class DadalandError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}

export type Fetch = typeof fetch;

/**
 * A small MCP client: one session per call (initialize, then tools/call), JSON or event-stream answers.
 * Enough for a server-to-server call; no SDK needed in core.
 */
export class DadalandMcp {
  constructor(
    readonly url: string = DADALAND_URL,
    private readonly fetchImpl: Fetch = fetch,
  ) {}

  async call(key: string, tool: string, args: Record<string, unknown> = {}, timeoutMs = 60_000): Promise<Record<string, unknown>> {
    const signal = AbortSignal.timeout(timeoutMs);
    const headers: Record<string, string> = { authorization: `Bearer ${key}`, "content-type": "application/json", accept: "application/json, text/event-stream" };
    const post = async (body: unknown) => {
      const res = await this.fetchImpl(this.url, { method: "POST", headers, body: JSON.stringify(body), signal }).catch(() => {
        throw new DadalandError(502, tr("Dadaland ne répond pas. Réessayez dans un moment."));
      });
      if (res.status === 401 || res.status === 403) throw new DadalandError(401, tr("Dadaland refuse cette clé. Vérifiez-la ou créez-en une autre."), "KEY_REFUSED");
      if (!res.ok && res.status !== 202) throw new DadalandError(502, tr`Dadaland a répondu ${res.status}.`);
      return res;
    };
    const init = await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "dada-page", version: "1" } } });
    const session = init.headers.get("mcp-session-id");
    await readRpc(init);
    if (session) headers["mcp-session-id"] = session;
    await post({ jsonrpc: "2.0", method: "notifications/initialized" }).then((r) => r.body?.cancel());
    const res = await post({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: tool, arguments: args } });
    const msg = await readRpc(res);
    if (msg.error) throw new DadalandError(502, String((msg.error as { message?: string }).message ?? tr("Erreur Dadaland.")));
    const result = (msg.result ?? {}) as { isError?: boolean; content?: { type: string; text?: string }[]; structuredContent?: Record<string, unknown> };
    const text = (result.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "").join("\n");
    let data: Record<string, unknown> = result.structuredContent ?? {};
    if (!result.structuredContent && text) {
      try {
        data = JSON.parse(text) as Record<string, unknown>;
      } catch {
        data = { message: text };
      }
    }
    if (result.isError) {
      const code = typeof data.code === "string" ? data.code : undefined;
      throw new DadalandError(400, String(data.error ?? data.message ?? text ?? tr("Dadaland a refusé.")), code);
    }
    return data;
  }
}

/** The answer with id, from a JSON body or an event stream. */
async function readRpc(res: Response): Promise<Record<string, unknown>> {
  const type = res.headers.get("content-type") ?? "";
  const body = await res.text();
  if (!body.trim()) return {};
  if (type.includes("text/event-stream")) {
    let last: Record<string, unknown> = {};
    for (const line of body.split(/\r?\n/)) {
      if (!line.startsWith("data:")) continue;
      try {
        const m = JSON.parse(line.slice(5)) as Record<string, unknown>;
        if ("result" in m || "error" in m) last = m;
      } catch {
        /* not ours */
      }
    }
    return last;
  }
  try {
    return JSON.parse(body) as Record<string, unknown>;
  } catch {
    throw new DadalandError(502, tr("Réponse de Dadaland illisible."));
  }
}

export interface DadalandLink {
  workspace_id: string;
  name: string;
  linked_by: string;
  linked_at: string;
  per_task: number;
  per_month: number | null;
  status: "active" | "broken";
  error: string | null;
}

export interface DadalandBalance {
  credits: number;
  subscription_credits: number;
  key_cap: number | null;
  key_used: number;
  spendable_now: number;
  checked_at: string;
}

export interface DadalandRun {
  id: string;
  workspace_id: string;
  run_id: string | null;
  tool: string;
  what: string;
  project_id: string | null;
  project_name: string | null;
  who_kind: "agent" | "person";
  who_name: string;
  estimate: number;
  credits: number | null;
  status: string;
  created_at: string;
  settled_at: string | null;
}

export interface Starter {
  kind: "agent" | "person";
  name: string;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS dadaland_links (
  workspace_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  key_sealed TEXT NOT NULL,
  linked_by TEXT NOT NULL,
  linked_at TEXT NOT NULL,
  per_task INTEGER NOT NULL DEFAULT 200,
  per_month INTEGER,
  status TEXT NOT NULL DEFAULT 'active',
  error TEXT,
  balance TEXT
);
CREATE TABLE IF NOT EXISTS dadaland_runs (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  run_id TEXT,
  tool TEXT NOT NULL,
  what TEXT NOT NULL,
  project_id TEXT,
  project_name TEXT,
  who_kind TEXT NOT NULL,
  who_name TEXT NOT NULL,
  estimate INTEGER NOT NULL DEFAULT 0,
  credits INTEGER,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  settled_at TEXT
);
CREATE INDEX IF NOT EXISTS dadaland_runs_ws ON dadaland_runs(workspace_id, created_at);
CREATE INDEX IF NOT EXISTS dadaland_runs_run ON dadaland_runs(workspace_id, run_id);
`;

export const PER_TASK_CHOICES = [20, 50, 200, 1000];
export const PER_MONTH_CHOICES = [500, 2000, 5000, 20000];

const num = (v: unknown, fallback = 0) => (typeof v === "number" && Number.isFinite(v) ? v : fallback);
const monthStart = (now = new Date()) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
const SETTLED = new Set(["succeeded", "failed", "cancelled"]);

export class Dadaland {
  readonly mcp: DadalandMcp;
  constructor(
    private readonly db: DatabaseSync,
    private readonly box: SecretBox,
    mcp?: DadalandMcp,
  ) {
    db.exec(SCHEMA);
    this.mcp = mcp ?? new DadalandMcp(process.env.DADA_DADALAND_URL?.trim() || DADALAND_URL);
  }

  link(workspaceId: string): DadalandLink | null {
    const r = this.db.prepare("SELECT workspace_id, name, linked_by, linked_at, per_task, per_month, status, error FROM dadaland_links WHERE workspace_id = ?").get(workspaceId) as DadalandLink | undefined;
    return r ? { ...r } : null;
  }

  private key(workspaceId: string): string {
    const r = this.db.prepare("SELECT key_sealed FROM dadaland_links WHERE workspace_id = ?").get(workspaceId) as { key_sealed: string } | undefined;
    if (!r) throw new DadalandError(409, tr("Dadaland n'est pas relié à cette organisation. Une personne admin le relie dans Réglages > Outils reliés."), "NOT_LINKED");
    return this.box.open(r.key_sealed);
  }

  /** Checks the key with Dadaland before keeping it. */
  async connect(workspaceId: string, userName: string, name: string, key: string): Promise<DadalandLink> {
    key = key.trim();
    if (key.length < 8 || key.length > 500 || /\s/.test(key)) throw new DadalandError(400, tr("Cette clé n'a pas l'air complète. Copiez-la à nouveau depuis Dadaland."));
    const balance = toBalance(await this.mcp.call(key, "get_balance", {}, 20_000));
    const now = new Date().toISOString();
    const label = name.trim().slice(0, 80) || "Dadaland";
    this.db
      .prepare(
        `INSERT INTO dadaland_links (workspace_id, name, key_sealed, linked_by, linked_at, status, error, balance) VALUES (?, ?, ?, ?, ?, 'active', NULL, ?)
         ON CONFLICT(workspace_id) DO UPDATE SET name = excluded.name, key_sealed = excluded.key_sealed, linked_by = excluded.linked_by, linked_at = excluded.linked_at, status = 'active', error = NULL, balance = excluded.balance`,
      )
      .run(workspaceId, label, this.box.seal(key), userName, now, JSON.stringify(balance));
    return this.link(workspaceId)!;
  }

  disconnect(workspaceId: string): void {
    this.db.prepare("DELETE FROM dadaland_links WHERE workspace_id = ?").run(workspaceId);
  }

  setLimits(workspaceId: string, perTask: number, perMonth: number | null): void {
    if (!PER_TASK_CHOICES.includes(perTask)) throw new DadalandError(400, tr("Limite par tâche inconnue."));
    if (perMonth !== null && !PER_MONTH_CHOICES.includes(perMonth)) throw new DadalandError(400, tr("Limite par mois inconnue."));
    this.db.prepare("UPDATE dadaland_links SET per_task = ?, per_month = ? WHERE workspace_id = ?").run(perTask, perMonth, workspaceId);
  }

  /** The last balance seen, asked again when older than a minute. Never throws: the card shows the error. */
  async balance(workspaceId: string, maxAgeMs = 60_000): Promise<DadalandBalance | null> {
    const r = this.db.prepare("SELECT balance FROM dadaland_links WHERE workspace_id = ?").get(workspaceId) as { balance: string | null } | undefined;
    if (!r) return null;
    const cached = r.balance ? (JSON.parse(r.balance) as DadalandBalance) : null;
    if (cached && Date.now() - Date.parse(cached.checked_at) < maxAgeMs) return cached;
    try {
      const fresh = toBalance(await this.mcp.call(this.key(workspaceId), "get_balance", {}, 8_000));
      this.db.prepare("UPDATE dadaland_links SET balance = ?, status = 'active', error = NULL WHERE workspace_id = ?").run(JSON.stringify(fresh), workspaceId);
      return fresh;
    } catch (error) {
      if (error instanceof DadalandError && error.code === "KEY_REFUSED") this.db.prepare("UPDATE dadaland_links SET status = 'broken', error = ? WHERE workspace_id = ?").run(error.message, workspaceId);
      return cached;
    }
  }

  /** What the team spent through this link since the 1st of the month, runs in flight at their estimate. */
  spentThisMonth(workspaceId: string, now = new Date()): number {
    const r = this.db
      .prepare("SELECT COALESCE(SUM(CASE WHEN credits IS NOT NULL THEN credits WHEN status IN ('failed','cancelled') THEN 0 ELSE estimate END), 0) AS n FROM dadaland_runs WHERE workspace_id = ? AND created_at >= ?")
      .get(workspaceId, monthStart(now)) as { n: number };
    return r.n;
  }

  /**
   * Runs one Dadaland tool for an agent or a person. Spending tools go through the team's limits and
   * leave a line in the history; reads go straight through; anything else is refused.
   */
  async use(workspaceId: string, who: Starter, tool: string, args: Record<string, unknown>, project: { id: string; name: string } | null): Promise<Record<string, unknown>> {
    const link = this.link(workspaceId);
    if (!link) throw new DadalandError(409, tr("Dadaland n'est pas relié à cette organisation. Une personne admin le relie dans Réglages > Outils reliés."), "NOT_LINKED");
    const key = this.key(workspaceId);
    if (tool === "get_balance") {
      const out = await this.mcp.call(key, tool, {});
      return { ...out, team_limits: { per_task: link.per_task, per_month: link.per_month, spent_this_month: this.spentThisMonth(workspaceId), note: "Dada Page's own limits for this team. A run above per_task must be asked to the person first." } };
    }
    if (READS.has(tool)) return this.mcp.call(key, tool, args);
    if (tool === "get_run" || tool === "cancel_run") return this.follow(workspaceId, key, tool, args);
    if (!SPENDING.has(tool)) throw new DadalandError(400, tr`Outil Dadaland non disponible ici : ${tool}. Outils : ${DADALAND_TOOLS.join(", ")}.`);

    const estimate = await this.estimate(key, tool, args);
    if (args.dry_run === true) return { dry_run: true, estimated_credits: estimate, per_task_limit: link.per_task };
    if (who.kind === "agent" && estimate > link.per_task)
      throw new DadalandError(
        403,
        tr`Ce travail est estimé à ${estimate} crédits, au-dessus des ${link.per_task} crédits qu'un agent peut dépenser par tâche ici. Demandez d'abord à la personne : elle peut monter la limite (Réglages > Outils reliés > Dadaland) ou le lancer elle-même.`,
        "ASK_PERSON",
      );
    if (link.per_month !== null && this.spentThisMonth(workspaceId) + estimate > link.per_month)
      throw new DadalandError(403, tr`La limite de ${link.per_month} crédits par mois de l'équipe serait dépassée. Une personne admin peut la changer dans Réglages > Outils reliés > Dadaland.`, "MONTH_LIMIT");

    const id = `dlr_${randomUUID()}`;
    const now = new Date().toISOString();
    this.db
      .prepare("INSERT INTO dadaland_runs (id, workspace_id, tool, what, project_id, project_name, who_kind, who_name, estimate, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'starting', ?)")
      .run(id, workspaceId, tool, describe(tool, args), project?.id ?? null, project?.name ?? null, who.kind, who.name.slice(0, 120), estimate, now);
    try {
      const out = await this.mcp.call(key, tool, { ...args, dry_run: undefined });
      const runId = typeof out.run_id === "string" ? out.run_id : null;
      this.db.prepare("UPDATE dadaland_runs SET run_id = ?, status = 'running' WHERE id = ?").run(runId, id);
      return { ...out, estimated_credits: estimate };
    } catch (error) {
      this.db.prepare("UPDATE dadaland_runs SET status = 'failed', credits = 0, settled_at = ? WHERE id = ?").run(new Date().toISOString(), id);
      throw error;
    }
  }

  private async follow(workspaceId: string, key: string, tool: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const runId = String(args.run_id ?? "");
    const mine = this.db.prepare("SELECT id FROM dadaland_runs WHERE workspace_id = ? AND run_id = ?").get(workspaceId, runId) as { id: string } | undefined;
    if (!mine) throw new DadalandError(404, tr("Tâche Dadaland inconnue ici. Seules les tâches lancées par Dada Page se suivent par ce lien."));
    const out = await this.mcp.call(key, tool, tool === "get_run" ? { include_images: false, ...args } : args);
    const status = typeof out.status === "string" ? out.status : tool === "cancel_run" ? "cancelled" : null;
    if (status) this.settle(mine.id, status, out.credits_charged);
    return out;
  }

  private settle(id: string, status: string, credits: unknown): void {
    const done = SETTLED.has(status);
    this.db
      .prepare("UPDATE dadaland_runs SET status = ?, credits = COALESCE(?, credits), settled_at = CASE WHEN ? THEN COALESCE(settled_at, ?) ELSE settled_at END WHERE id = ?")
      .run(status, typeof credits === "number" ? credits : done && status !== "succeeded" ? 0 : null, done ? 1 : 0, new Date().toISOString(), id);
  }

  /** The high estimate: dry_run where Dadaland has one, the Technique's typical cost otherwise. */
  private async estimate(key: string, tool: string, args: Record<string, unknown>): Promise<number> {
    if (DRY_RUN.has(tool)) {
      const out = await this.mcp.call(key, tool, { ...args, dry_run: true });
      const e = out.estimated_credits;
      return Math.ceil(typeof e === "number" ? e : num((e as { high?: unknown } | undefined)?.high));
    }
    const slug = String(args.slug ?? "");
    const out = await this.mcp.call(key, "list_techniques", {});
    const t = ((out.techniques ?? []) as { slug?: string; estimated_credits?: unknown }[]).find((x) => x.slug === slug);
    if (!t) throw new DadalandError(400, tr`Technique Dadaland inconnue : ${slug}. Voir list_techniques.`);
    return Math.ceil(num(t.estimated_credits));
  }

  /** The history, newest first. */
  history(workspaceId: string, opts: { month?: string; project?: string; limit?: number } = {}): DadalandRun[] {
    const where = ["workspace_id = ?"];
    const params: (string | number)[] = [workspaceId];
    if (opts.month && /^\d{4}-\d{2}$/.test(opts.month)) {
      const [y, m] = opts.month.split("-").map(Number) as [number, number];
      where.push("created_at >= ? AND created_at < ?");
      params.push(new Date(Date.UTC(y, m - 1, 1)).toISOString(), new Date(Date.UTC(y, m, 1)).toISOString());
    }
    if (opts.project) {
      where.push("project_id = ?");
      params.push(opts.project);
    }
    params.push(opts.limit ?? 500);
    return this.db.prepare(`SELECT * FROM dadaland_runs WHERE ${where.join(" AND ")} ORDER BY created_at DESC LIMIT ?`).all(...params) as unknown as DadalandRun[];
  }

  /** Spending by kind of work and by project, for one month. */
  summary(workspaceId: string, month: string): { total: number; byKind: [string, number][]; byProject: [string, number][] } {
    const rows = this.history(workspaceId, { month, limit: 100_000 });
    const cost = (r: DadalandRun) => r.credits ?? (SETTLED.has(r.status) ? 0 : r.estimate);
    const add = (m: Map<string, number>, k: string, n: number) => m.set(k, (m.get(k) ?? 0) + n);
    const kinds = new Map<string, number>();
    const projects = new Map<string, number>();
    let total = 0;
    for (const r of rows) {
      const n = cost(r);
      total += n;
      add(kinds, KIND_LABEL[r.tool] ?? r.tool, n);
      add(projects, r.project_name ?? tr("Hors projet"), n);
    }
    const sort = (m: Map<string, number>) => [...m].sort((a, b) => b[1] - a[1]);
    return { total, byKind: sort(kinds), byProject: sort(projects) };
  }
}

export const KIND_LABEL: Record<string, string> = live({
  generate: "Modèle",
  run_technique: "Technique",
  run_workflow: "Workflow",
  edit_image: "Retouche",
  erase_objects: "Effacement",
  remove_background: "Détourage",
});

function toBalance(b: Record<string, unknown>): DadalandBalance {
  const org = (b.organisation ?? {}) as Record<string, unknown>;
  const key = (b.key ?? {}) as Record<string, unknown>;
  return {
    credits: num(org.credits ?? org.credit_balance),
    subscription_credits: num(org.subscription_credits),
    key_cap: typeof key.monthly_credit_cap === "number" ? key.monthly_credit_cap : null,
    key_used: num(key.used_this_month),
    spendable_now: num(b.spendable_now, num(org.credits)),
    checked_at: new Date().toISOString(),
  };
}

/** One short line for the history: the Technique, the model or the workflow, and the prompt's start. */
function describe(tool: string, args: Record<string, unknown>): string {
  const name = String(args.slug ?? args.model_id ?? args.workflow_id ?? "").slice(0, 80);
  const prompt = typeof args.prompt === "string" ? args.prompt.replace(/\s+/g, " ").slice(0, 80) : "";
  return [KIND_LABEL[tool] ?? tool, name, prompt && `« ${prompt}${(args.prompt as string).length > 80 ? "…" : ""} »`].filter(Boolean).join(" · ");
}
