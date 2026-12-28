import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { live } from "./lang/index.ts";

/**
 * One inbox for people and agents.
 *
 * Each time something needs someone's attention, one line is written for that person (usr_…) or that
 * agent (agt_…). People read theirs in the app (/id/inbox), agents through the connector (check_inbox).
 * The same lines are the history of what was asked of each one, and what became of it.
 *
 * Ideas taken from tried tools: each line says why it is there (GitHub's reasons), one open line per
 * subject that a new event brings back up (Linear), two gestures to triage: read and done (GitHub's Done),
 * done lines kept 3 months.
 */

export type Reason = "mention" | "reply" | "task" | "confirm" | "decided";
export const REASONS: Reason[] = ["mention", "reply", "task", "confirm", "decided"];
export const reasonLabel: Record<Reason, string> = live({
  mention: "Mention",
  reply: "Réponse",
  task: "Tâche",
  confirm: "À confirmer",
  decided: "Proposition",
});

/** What a line is about: a comment thread, a task, a proposal, a question on the rules or something deleted. */
export type SubjectKind = "thread" | "task" | "proposal" | "rule" | "removal";

export interface Notification {
  id: string;
  workspace_id: string;
  /** A person (usr_…) or an agent (agt_…). */
  recipient: string;
  reason: Reason;
  subject_kind: SubjectKind;
  subject_id: string;
  /** The page, task or proposal title. */
  title: string;
  /** One short sentence: "Léa t'a cité", "Marc t'a confié la tâche". */
  summary: string;
  /** The words of the comment or the request, if any. */
  excerpt: string;
  link: string;
  /** Where it sits: the project or folder name, for the breadcrumb. */
  place: string;
  /** The project it belongs to, so a project's inbox shows only its own lines (null: none, or an old line). */
  project_id: string | null;
  actor_id: string;
  actor_name: string;
  actor_role: "human" | "agent";
  /** How many events this line gathers (a thread with 3 new replies is one line, count 3). */
  count: number;
  created_at: string;
  updated_at: string;
  read_at: string | null;
  done_at: string | null;
}

export interface NotifyInput {
  workspaceId: string;
  recipient: string;
  reason: Reason;
  subject: { kind: SubjectKind; id: string };
  title: string;
  summary: string;
  excerpt?: string;
  link: string;
  place?: string;
  projectId?: string | null;
  actor: { id: string; name: string; role: "human" | "agent" };
}

export type InboxView = "todo" | "all" | "done";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  recipient TEXT NOT NULL,
  reason TEXT NOT NULL,
  subject_kind TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  excerpt TEXT NOT NULL DEFAULT '',
  link TEXT NOT NULL DEFAULT '',
  place TEXT NOT NULL DEFAULT '',
  actor_id TEXT NOT NULL,
  actor_name TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  read_at TEXT,
  done_at TEXT
);
CREATE INDEX IF NOT EXISTS notifications_box ON notifications (workspace_id, recipient, done_at, updated_at);
CREATE INDEX IF NOT EXISTS notifications_subject ON notifications (workspace_id, subject_kind, subject_id);
CREATE TABLE IF NOT EXISTS thread_people (
  workspace_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  who TEXT NOT NULL,
  PRIMARY KEY (workspace_id, thread_id, who)
);
`;

/** Done lines older than this are removed (unread or open lines stay). */
export const KEEP_DONE_DAYS = 90;

const now = () => new Date().toISOString();

export class Inbox {
  private lastPrune = 0;

  constructor(private readonly db: DatabaseSync) {
    db.exec(SCHEMA);
    const columns = (db.prepare("PRAGMA table_info(notifications)").all() as { name: string }[]).map((c) => c.name);
    if (!columns.includes("project_id")) db.exec("ALTER TABLE notifications ADD COLUMN project_id TEXT");
  }

  /**
   * Write a line for one person or agent. Never for the one who acted. When the recipient already has an
   * open line on the same subject, it comes back up instead (new reason, unread, count + 1).
   */
  notify(input: NotifyInput): Notification | null {
    if (!input.recipient || input.recipient === input.actor.id) return null;
    const at = now();
    const open = this.db
      .prepare("SELECT id FROM notifications WHERE workspace_id = ? AND recipient = ? AND subject_kind = ? AND subject_id = ? AND done_at IS NULL")
      .get(input.workspaceId, input.recipient, input.subject.kind, input.subject.id) as { id: string } | undefined;
    const excerpt = (input.excerpt ?? "").trim().slice(0, 600);
    if (open) {
      this.db
        .prepare(
          `UPDATE notifications SET reason = ?, title = ?, summary = ?, excerpt = CASE WHEN ? = '' THEN excerpt ELSE ? END, link = ?, place = COALESCE(NULLIF(?, ''), place),
           project_id = COALESCE(?, project_id), actor_id = ?, actor_name = ?, actor_role = ?, count = count + 1, updated_at = ?, read_at = NULL WHERE id = ?`,
        )
        .run(input.reason, input.title, input.summary, excerpt, excerpt, input.link, input.place ?? "", input.projectId ?? null, input.actor.id, input.actor.name, input.actor.role, at, open.id);
      return this.get(open.id);
    }
    const id = `ntf_${randomBytes(8).toString("hex")}`;
    this.db
      .prepare(
        `INSERT INTO notifications (id, workspace_id, recipient, reason, subject_kind, subject_id, title, summary, excerpt, link, place, project_id, actor_id, actor_name, actor_role, count, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      )
      .run(id, input.workspaceId, input.recipient, input.reason, input.subject.kind, input.subject.id, input.title.slice(0, 200), input.summary.slice(0, 300), excerpt, input.link, input.place ?? "", input.projectId ?? null, input.actor.id, input.actor.name, input.actor.role, at, at);
    return this.get(id);
  }

  get(id: string): Notification | null {
    return (this.db.prepare("SELECT * FROM notifications WHERE id = ?").get(id) as Notification | undefined) ?? null;
  }

  /** One inbox, newest first. todo: not done; done: done; all: both. */
  list(workspaceId: string, recipient: string, view: InboxView = "todo", limit = 100): Notification[] {
    this.prune();
    const where = view === "todo" ? "AND done_at IS NULL" : view === "done" ? "AND done_at IS NOT NULL" : "";
    const order = view === "done" ? "done_at DESC" : "updated_at DESC";
    return this.db
      .prepare(`SELECT * FROM notifications WHERE workspace_id = ? AND recipient = ? ${where} ORDER BY ${order} LIMIT ?`)
      .all(workspaceId, recipient, Math.min(Math.max(limit, 1), 500)) as unknown as Notification[];
  }

  counts(workspaceId: string, recipient: string): { unread: number; todo: number; done_week: number } {
    const row = this.db
      .prepare(
        `SELECT SUM(CASE WHEN done_at IS NULL AND read_at IS NULL THEN 1 ELSE 0 END) AS unread,
                SUM(CASE WHEN done_at IS NULL THEN 1 ELSE 0 END) AS todo,
                SUM(CASE WHEN done_at >= ? THEN 1 ELSE 0 END) AS done_week
         FROM notifications WHERE workspace_id = ? AND recipient = ?`,
      )
      .get(new Date(Date.now() - 7 * 86_400_000).toISOString(), workspaceId, recipient) as { unread: number | null; todo: number | null; done_week: number | null };
    return { unread: row.unread ?? 0, todo: row.todo ?? 0, done_week: row.done_week ?? 0 };
  }

  setRead(id: string, read: boolean): Notification | null {
    this.db.prepare("UPDATE notifications SET read_at = ? WHERE id = ?").run(read ? now() : null, id);
    return this.get(id);
  }
  setDone(id: string, done: boolean): Notification | null {
    this.db.prepare("UPDATE notifications SET done_at = ?, read_at = COALESCE(read_at, ?) WHERE id = ?").run(done ? now() : null, done ? now() : null, id);
    return this.get(id);
  }
  readAll(workspaceId: string, recipient: string): number {
    return Number(
      this.db.prepare("UPDATE notifications SET read_at = ? WHERE workspace_id = ? AND recipient = ? AND read_at IS NULL AND done_at IS NULL").run(now(), workspaceId, recipient).changes,
    );
  }

  /** Close the open lines on a subject: for one recipient (an agent answered), or for everyone (a proposal was decided). */
  doneFor(workspaceId: string, subject: { kind: SubjectKind; id: string }, recipient?: string): number {
    const at = now();
    const sql = `UPDATE notifications SET done_at = ?, read_at = COALESCE(read_at, ?) WHERE workspace_id = ? AND subject_kind = ? AND subject_id = ? AND done_at IS NULL${recipient ? " AND recipient = ?" : ""}`;
    return Number(this.db.prepare(sql).run(at, at, workspaceId, subject.kind, subject.id, ...(recipient ? [recipient] : [])).changes);
  }

  // ---------- who wrote in a thread (for "a reply in your thread") ----------
  joinThread(workspaceId: string, threadId: string, who: string): void {
    this.db.prepare("INSERT OR IGNORE INTO thread_people (workspace_id, thread_id, who) VALUES (?, ?, ?)").run(workspaceId, threadId, who);
  }
  threadPeople(workspaceId: string, threadId: string): string[] {
    return (this.db.prepare("SELECT who FROM thread_people WHERE workspace_id = ? AND thread_id = ?").all(workspaceId, threadId) as { who: string }[]).map((r) => r.who);
  }

  /** Remove done lines older than 3 months, at most once an hour. */
  prune(force = false): void {
    if (!force && Date.now() - this.lastPrune < 3_600_000) return;
    this.lastPrune = Date.now();
    this.db.prepare("DELETE FROM notifications WHERE done_at IS NOT NULL AND done_at < ?").run(new Date(Date.now() - KEEP_DONE_DAYS * 86_400_000).toISOString());
  }
}

/** The generic handles that ask any agent of the team: @Agent, @IA, @AI. @Claude and @ChatGPT ask the agents of that kind. */
const GENERIC = /(^|[\s(«"'])@(agent|ia|ai)\b/i;
const KIND_HANDLE: Record<string, RegExp> = {
  claude: /(^|[\s(«"'])@claude\b/i,
  chatgpt: /(^|[\s(«"'])@chatgpt\b/i,
};

/** The agents a comment asks: by their own name, by their kind (@Claude), or all of them (@Agent). */
export function agentsAsked(body: string, agents: readonly { id: string; name: string; kind: string }[]): string[] {
  if (GENERIC.test(body)) return agents.map((a) => a.id);
  const out = new Set<string>();
  for (const a of agents) {
    const clean = a.name.trim();
    if (clean) {
      const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (new RegExp(`(^|[\\s(«"'])@${escaped}(?![\\p{L}\\p{N}_])`, "iu").test(body)) out.add(a.id);
    }
    if (KIND_HANDLE[a.kind]?.test(body)) out.add(a.id);
  }
  return [...out];
}
