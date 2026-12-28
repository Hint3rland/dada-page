import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { live, tr } from "./lang/index.ts";

/**
 * How a team works together on a project: its rules, its task board and the proposals agents make.
 *
 * A project is a top-level folder of the library; it can hold many folders. On top of the folders it
 * carries: who confirms changes, a task board (rules taken from Hermes Agent's Kanban: a task is taken by
 * one worker at a time, a lease that runs out, dependencies, an idempotency key) and proposals
 * (each one a git branch, linked to its task).
 */

export type TaskStatus = "todo" | "doing" | "review" | "done";
export const TASK_STATUSES: TaskStatus[] = ["todo", "doing", "review", "done"];
export const taskStatusLabel: Record<TaskStatus, string> = live({ todo: "À faire", doing: "En cours", review: "À valider", done: "Fait" });

export interface ProjectRules {
  project_id: string;
  /** "direct": members publish their own changes; "proposal": everything goes through a proposal. Agents always propose. */
  publish: "direct" | "proposal";
  /**
   * "ask": an agent's change waits for a yes. "small": a small change its person asked for goes out at once
   * (see small-change.ts), and "undo" puts the page back. Off until a lead of the project turns it on.
   */
  agents: "ask" | "small";
  /** Who may confirm a proposal: any person in the project, or only its leads (team owners/admins + the project's creator). */
  confirm: "members" | "leads";
}

export interface Task {
  id: string;
  workspace_id: string;
  project_id: string;
  title: string;
  body: string;
  status: TaskStatus;
  /** Who holds it now: a person (usr_…) or an agent (agt_…). */
  holder: string | null;
  holder_name: string | null;
  /** The hold runs out unless renewed: a silent worker frees the task (Hermes' reclaim). */
  lease_until: string | null;
  /** Who should do it: a person (usr_…) or an agent (agt_…). Null: anyone in the project. */
  assignee: string | null;
  assignee_name: string | null;
  depends_on: string;
  idem_key: string | null;
  created_by: string;
  created_by_name: string;
  created_at: string;
  updated_at: string;
}

export type ProposalStatus = "open" | "confirmed" | "pushed" | "refused";
export const proposalStatusLabel: Record<ProposalStatus, string> = live({ open: "À confirmer", confirmed: "Confirmée", pushed: "Publiée", refused: "Refusée" });

/** How a person reviewed a proposal: each change kept ("ok"), sent back with a note ("fb") or refused ("no"). */
export interface ProposalReview {
  changes: { key: string; n: number; label: string; pick: "ok" | "fb" | "no"; note?: string }[];
  /** A note on the whole proposal. */
  note?: string;
  kept: number;
  total: number;
}

export function reviewOfProposal(p: Pick<Proposal, "review">): ProposalReview | null {
  if (!p.review) return null;
  try {
    return JSON.parse(p.review) as ProposalReview;
  } catch {
    return null;
  }
}

export interface Proposal {
  id: string;
  workspace_id: string;
  project_id: string | null;
  kind: string;
  ref: string;
  file: string;
  title: string;
  summary: string;
  branch: string;
  /** The last main commit for this item when the proposal was made: tells if the published version moved since. */
  base_sha: string | null;
  task_id: string | null;
  person_id: string;
  agent_id: string | null;
  status: ProposalStatus;
  decided_by: string | null;
  decided_at: string | null;
  pushed_sha: string | null;
  /** What the person kept, sent back and refused, with their notes to the agent (JSON, see ProposalReview). */
  review: string | null;
  /** The person's own words when they said yes or no in the agent's chat, as the agent passed them on. */
  said: string | null;
  /** The person's own words when they asked for this change in the chat, as the agent passed them on. */
  asked: string | null;
  /** 1: a small change they asked for, published without a question (the project allows it). */
  direct: number;
  /** Why a change they asked for still waits for a yes (a key of WHY_ASK). */
  why_ask: string | null;
  /** The version this one takes back ("undo"). */
  undoes: string | null;
  created_at: string;
  updated_at: string;
}

export interface TaskEvent {
  id: number;
  task_id: string;
  at: string;
  who: string;
  who_name: string;
  kind: string;
  detail: string;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS project_rules (
  project_id TEXT PRIMARY KEY,
  publish TEXT NOT NULL DEFAULT 'direct',
  confirm TEXT NOT NULL DEFAULT 'members'
);
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'todo',
  holder TEXT,
  holder_name TEXT,
  lease_until TEXT,
  depends_on TEXT NOT NULL DEFAULT '',
  idem_key TEXT,
  created_by TEXT NOT NULL,
  created_by_name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS tasks_project ON tasks(project_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS tasks_idem ON tasks(project_id, idem_key) WHERE idem_key IS NOT NULL;
CREATE TABLE IF NOT EXISTS task_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL,
  at TEXT NOT NULL,
  who TEXT NOT NULL,
  who_name TEXT NOT NULL,
  kind TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS task_events_task ON task_events(task_id, id);
CREATE TABLE IF NOT EXISTS proposals (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  project_id TEXT,
  kind TEXT NOT NULL,
  ref TEXT NOT NULL,
  file TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  branch TEXT NOT NULL,
  base_sha TEXT,
  task_id TEXT,
  person_id TEXT NOT NULL,
  agent_id TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  decided_by TEXT,
  decided_at TEXT,
  pushed_sha TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS proposals_item ON proposals(workspace_id, kind, ref, status);
`;

/** How long a taken task stays held without news from its holder. */
export const LEASE_MINUTES = 30;

export class WorkError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const now = () => new Date().toISOString();
const later = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();

export class Work {
  constructor(private readonly db: DatabaseSync) {
    db.exec(SCHEMA);
    const cols = (db.prepare("PRAGMA table_info(tasks)").all() as { name: string }[]).map((c) => c.name);
    if (!cols.includes("assignee")) db.exec("ALTER TABLE tasks ADD COLUMN assignee TEXT; ALTER TABLE tasks ADD COLUMN assignee_name TEXT;");
    const pcols = (db.prepare("PRAGMA table_info(proposals)").all() as { name: string }[]).map((c) => c.name);
    if (!pcols.includes("review")) db.exec("ALTER TABLE proposals ADD COLUMN review TEXT");
    if (!pcols.includes("said")) db.exec("ALTER TABLE proposals ADD COLUMN said TEXT");
    if (!pcols.includes("asked"))
      db.exec("ALTER TABLE proposals ADD COLUMN asked TEXT; ALTER TABLE proposals ADD COLUMN direct INTEGER NOT NULL DEFAULT 0; ALTER TABLE proposals ADD COLUMN why_ask TEXT; ALTER TABLE proposals ADD COLUMN undoes TEXT");
    const rcols = (db.prepare("PRAGMA table_info(project_rules)").all() as { name: string }[]).map((c) => c.name);
    if (!rcols.includes("agents")) db.exec("ALTER TABLE project_rules ADD COLUMN agents TEXT NOT NULL DEFAULT 'ask'");
  }

  // ---------- project rules ----------
  rules(projectId: string): ProjectRules {
    const row = this.db.prepare("SELECT * FROM project_rules WHERE project_id = ?").get(projectId) as ProjectRules | undefined;
    return row ?? { project_id: projectId, publish: "direct", confirm: "members", agents: "ask" };
  }
  setRules(projectId: string, patch: Partial<Pick<ProjectRules, "publish" | "confirm" | "agents">>): ProjectRules {
    const cur = this.rules(projectId);
    const next = {
      publish: patch.publish === "proposal" || patch.publish === "direct" ? patch.publish : cur.publish,
      confirm: patch.confirm === "leads" || patch.confirm === "members" ? patch.confirm : cur.confirm,
      agents: patch.agents === "small" || patch.agents === "ask" ? patch.agents : cur.agents,
    };
    this.db
      .prepare("INSERT INTO project_rules (project_id, publish, confirm, agents) VALUES (?, ?, ?, ?) ON CONFLICT(project_id) DO UPDATE SET publish = excluded.publish, confirm = excluded.confirm, agents = excluded.agents")
      .run(projectId, next.publish, next.confirm, next.agents);
    return this.rules(projectId);
  }

  // ---------- tasks ----------
  /** Frees tasks whose holder went silent (Hermes' reclaim), then returns the board. */
  tasks(projectId: string): Task[] {
    this.reclaim(projectId);
    return this.db.prepare("SELECT * FROM tasks WHERE project_id = ? ORDER BY created_at").all(projectId) as unknown as Task[];
  }
  task(id: string): Task | null {
    const t = (this.db.prepare("SELECT * FROM tasks WHERE id = ?").get(id) as Task | undefined) ?? null;
    if (t) this.reclaim(t.project_id);
    return t ? ((this.db.prepare("SELECT * FROM tasks WHERE id = ?").get(id) as unknown as Task) ?? null) : null;
  }
  private reclaim(projectId: string): void {
    const stale = this.db
      .prepare("SELECT id, holder_name FROM tasks WHERE project_id = ? AND status = 'doing' AND lease_until IS NOT NULL AND lease_until < ?")
      .all(projectId, now()) as { id: string; holder_name: string }[];
    for (const t of stale) {
      this.db.prepare("UPDATE tasks SET status = 'todo', holder = NULL, holder_name = NULL, lease_until = NULL, updated_at = ? WHERE id = ?").run(now(), t.id);
      this.event(t.id, "system", "Dada", "freed", tr`${t.holder_name ?? "?"} n'a plus donné de nouvelles : la tâche est de nouveau libre.`);
    }
  }
  deps(t: Task): string[] {
    return t.depends_on.split(",").filter(Boolean);
  }
  /** The tasks this one waits for that are not done yet. */
  waitingOn(t: Task): Task[] {
    return this.deps(t)
      .map((id) => this.db.prepare("SELECT * FROM tasks WHERE id = ?").get(id) as Task | undefined)
      .filter((d): d is Task => Boolean(d) && d!.status !== "done");
  }

  createTask(input: {
    workspaceId: string;
    projectId: string;
    title: string;
    body?: string;
    dependsOn?: string[];
    key?: string | null;
    assignee?: { id: string; name: string } | null;
    by: { id: string; name: string };
  }): { task: Task; existed: boolean } {
    const title = input.title.trim().slice(0, 200);
    if (!title) throw new WorkError(400, "Give the task a title.");
    const key = input.key?.trim().slice(0, 120) || null;
    if (key) {
      const found = this.db.prepare("SELECT * FROM tasks WHERE project_id = ? AND idem_key = ?").get(input.projectId, key) as Task | undefined;
      if (found) return { task: found, existed: true };
    }
    const deps = (input.dependsOn ?? []).filter((id) => {
      const d = this.db.prepare("SELECT project_id FROM tasks WHERE id = ?").get(id) as { project_id: string } | undefined;
      return d?.project_id === input.projectId;
    });
    const t = {
      id: `tsk_${randomBytes(6).toString("hex")}`,
      at: now(),
    };
    this.db
      .prepare(
        `INSERT INTO tasks (id, workspace_id, project_id, title, body, status, depends_on, idem_key, created_by, created_by_name, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'todo', ?, ?, ?, ?, ?, ?)`,
      )
      .run(t.id, input.workspaceId, input.projectId, title, (input.body ?? "").slice(0, 4000), deps.join(","), key, input.by.id, input.by.name, t.at, t.at);
    this.event(t.id, input.by.id, input.by.name, "created", title);
    if (input.assignee) this.assign(t.id, input.assignee, input.by);
    return { task: this.task(t.id)!, existed: false };
  }

  /**
   * Take a task. Only one holder at a time; refused while a task it depends on is not done.
   * The same holder taking it again renews the lease.
   */
  claim(taskId: string, who: { id: string; name: string; owner?: string }): Task {
    const t = this.task(taskId);
    if (!t) throw new WorkError(404, "No such task.");
    if (t.status === "done") throw new WorkError(409, "This task is already done.");
    // An assigned task is for its assignee: that agent, or that person and the agents acting for them.
    if (t.assignee && t.assignee !== who.id && t.assignee !== who.owner) throw new WorkError(409, `This task is assigned to ${t.assignee_name ?? "someone else"}.`);
    const waiting = this.waitingOn(t);
    if (waiting.length) throw new WorkError(409, `This task waits for: ${waiting.map((w) => `"${w.title}"`).join(", ")}.`);
    // Atomic: only succeeds when free, expired, or already ours.
    const r = this.db
      .prepare(
        `UPDATE tasks SET holder = ?, holder_name = ?, lease_until = ?, status = CASE WHEN status = 'review' THEN 'review' ELSE 'doing' END, updated_at = ?
         WHERE id = ? AND (holder IS NULL OR holder = ? OR lease_until < ?)`,
      )
      .run(who.id, who.name, later(LEASE_MINUTES), now(), taskId, who.id, now());
    if (!r.changes) throw new WorkError(409, `${t.holder_name ?? "Someone"} is already on this task.`);
    if (t.holder !== who.id) this.event(taskId, who.id, who.name, "claimed", "");
    return this.task(taskId)!;
  }

  /** Gives the task to a person or an agent (null: anyone). It does not take it for them: they take it when they start. */
  assign(taskId: string, assignee: { id: string; name: string } | null, by: { id: string; name: string }): Task {
    const t = this.task(taskId);
    if (!t) throw new WorkError(404, "No such task.");
    if ((t.assignee ?? null) === (assignee?.id ?? null)) return t;
    this.db.prepare("UPDATE tasks SET assignee = ?, assignee_name = ?, updated_at = ? WHERE id = ?").run(assignee?.id ?? null, assignee?.name ?? null, now(), taskId);
    this.event(taskId, by.id, by.name, "assigned", assignee ? tr`pour ${assignee.name}` : tr("pour toute l'équipe"));
    return this.task(taskId)!;
  }

  /** Renews the lease of a task its holder is still working on. */
  heartbeat(taskId: string, who: { id: string }): void {
    this.db.prepare("UPDATE tasks SET lease_until = ? WHERE id = ? AND holder = ?").run(later(LEASE_MINUTES), taskId, who.id);
  }

  release(taskId: string, who: { id: string; name: string }, force = false): Task {
    const t = this.task(taskId);
    if (!t) throw new WorkError(404, "No such task.");
    if (t.holder && t.holder !== who.id && !force) throw new WorkError(403, "Only its holder can let go of this task.");
    this.db
      .prepare("UPDATE tasks SET holder = NULL, holder_name = NULL, lease_until = NULL, status = CASE WHEN status = 'doing' THEN 'todo' ELSE status END, updated_at = ? WHERE id = ?")
      .run(now(), taskId);
    this.event(taskId, who.id, who.name, "released", "");
    return this.task(taskId)!;
  }

  setStatus(taskId: string, status: TaskStatus, who: { id: string; name: string }, note = ""): Task {
    if (!TASK_STATUSES.includes(status)) throw new WorkError(400, "Unknown status.");
    const t = this.task(taskId);
    if (!t) throw new WorkError(404, "No such task.");
    if (t.holder && t.holder !== who.id && who.id.startsWith("agt_")) throw new WorkError(403, `${t.holder_name} holds this task.`);
    const keep = status === "doing" || status === "review";
    this.db
      .prepare(`UPDATE tasks SET status = ?, ${keep ? "" : "holder = NULL, holder_name = NULL, lease_until = NULL, "}updated_at = ? WHERE id = ?`)
      .run(status, now(), taskId);
    this.event(taskId, who.id, who.name, "status", `${taskStatusLabel[status]}${note ? ` · ${note}` : ""}`);
    return this.task(taskId)!;
  }

  note(taskId: string, who: { id: string; name: string }, text: string): void {
    if (!this.task(taskId)) throw new WorkError(404, "No such task.");
    const clean = text.trim().slice(0, 2000);
    if (clean) this.event(taskId, who.id, who.name, "note", clean);
    this.heartbeat(taskId, who);
  }

  event(taskId: string, who: string, whoName: string, kind: string, detail: string): void {
    this.db.prepare("INSERT INTO task_events (task_id, at, who, who_name, kind, detail) VALUES (?, ?, ?, ?, ?, ?)").run(taskId, now(), who, whoName, kind, detail);
  }
  events(taskId: string): TaskEvent[] {
    return this.db.prepare("SELECT * FROM task_events WHERE task_id = ? ORDER BY id").all(taskId) as unknown as TaskEvent[];
  }

  // ---------- proposals ----------
  newProposalId(): string {
    return `prp_${randomBytes(6).toString("hex")}`;
  }
  /** The open proposal this agent (or person) already has on this item, to revise instead of piling up. */
  openProposalFor(workspaceId: string, kind: string, ref: string, actor: { person: string; agent: string | null }): Proposal | null {
    const row = this.db
      .prepare(
        `SELECT * FROM proposals WHERE workspace_id = ? AND kind = ? AND ref = ? AND status = 'open' AND person_id = ? AND ${actor.agent ? "agent_id = ?" : "agent_id IS NULL"}
         ORDER BY created_at DESC LIMIT 1`,
      )
      .get(...[workspaceId, kind, ref, actor.person, ...(actor.agent ? [actor.agent] : [])]) as Proposal | undefined;
    return row ?? null;
  }
  addProposal(p: Omit<Proposal, "status" | "decided_by" | "decided_at" | "pushed_sha" | "review" | "said" | "asked" | "direct" | "why_ask" | "undoes" | "created_at" | "updated_at">): Proposal {
    const at = now();
    this.db
      .prepare(
        `INSERT INTO proposals (id, workspace_id, project_id, kind, ref, file, title, summary, branch, base_sha, task_id, person_id, agent_id, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)`,
      )
      .run(p.id, p.workspace_id, p.project_id, p.kind, p.ref, p.file, p.title, p.summary, p.branch, p.base_sha, p.task_id, p.person_id, p.agent_id, at, at);
    return this.proposal(p.id)!;
  }
  touchProposal(id: string, summary: string, taskId: string | null): void {
    this.db.prepare("UPDATE proposals SET summary = COALESCE(NULLIF(?, ''), summary), task_id = COALESCE(?, task_id), updated_at = ? WHERE id = ?").run(summary, taskId, now(), id);
  }
  proposal(id: string): Proposal | null {
    return (this.db.prepare("SELECT * FROM proposals WHERE id = ?").get(id) as Proposal | undefined) ?? null;
  }
  proposals(workspaceId: string, filter: { kind?: string; ref?: string; projectId?: string; status?: ProposalStatus[]; agentId?: string } = {}): Proposal[] {
    const where = ["workspace_id = ?"];
    const args: string[] = [workspaceId];
    if (filter.kind) (where.push("kind = ?"), args.push(filter.kind));
    if (filter.ref) (where.push("ref = ?"), args.push(filter.ref));
    if (filter.projectId) (where.push("project_id = ?"), args.push(filter.projectId));
    if (filter.agentId) (where.push("agent_id = ?"), args.push(filter.agentId));
    if (filter.status?.length) (where.push(`status IN (${filter.status.map(() => "?").join(",")})`), args.push(...filter.status));
    return this.db.prepare(`SELECT * FROM proposals WHERE ${where.join(" AND ")} ORDER BY created_at DESC LIMIT 200`).all(...args) as unknown as Proposal[];
  }
  decide(id: string, status: "confirmed" | "refused", by: string): Proposal {
    const p = this.proposal(id);
    if (!p) throw new WorkError(404, "No such proposal.");
    if (p.status !== "open") throw new WorkError(409, `This proposal is already ${proposalStatusLabel[p.status].toLowerCase()}.`);
    this.db.prepare("UPDATE proposals SET status = ?, decided_by = ?, decided_at = ?, updated_at = ? WHERE id = ?").run(status, by, now(), now(), id);
    return this.proposal(id)!;
  }
  /** Records how a person reviewed a proposal, change by change. */
  setReview(id: string, review: ProposalReview): void {
    this.db.prepare("UPDATE proposals SET review = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(review), now(), id);
  }
  /** Keeps the words of a yes or a no given in the agent's chat. */
  setSaid(id: string, words: string): void {
    this.db.prepare("UPDATE proposals SET said = ? WHERE id = ?").run(words, id);
  }
  /** The person asked for this change in the chat: their words, and why it waits for a yes all the same (null: no reason to show). */
  setAsked(id: string, words: string | null, why: string | null): void {
    this.db.prepare("UPDATE proposals SET asked = ?, why_ask = ? WHERE id = ?").run(words, why, id);
  }
  /** It goes out at once: confirmed by the project's rule and the person's own request. */
  goDirect(id: string, by: string, words: string, undoes: string | null = null): Proposal {
    this.decide(id, "confirmed", by);
    this.db.prepare("UPDATE proposals SET asked = ?, direct = 1, undoes = ? WHERE id = ?").run(words, undoes, id);
    return this.proposal(id)!;
  }
  /** It could not go out at once after all (the page had just moved): nothing happened, so nothing stays. False: too late, or not that kind. */
  cancelDirect(id: string): boolean {
    return Number(this.db.prepare("DELETE FROM proposals WHERE id = ? AND status = 'confirmed' AND direct = 1").run(id).changes) > 0;
  }
  markPushed(id: string, sha: string | null): Proposal {
    this.db.prepare("UPDATE proposals SET status = 'pushed', pushed_sha = ?, updated_at = ? WHERE id = ?").run(sha, now(), id);
    return this.proposal(id)!;
  }
}
