import type { DatabaseSync } from "node:sqlite";
import express, { type Express, type Request, type Response } from "express";
import type { Library } from "./library.ts";
import type { Actor } from "./work-routes.ts";
import { whoOf, type Notifier } from "./inbox-routes.ts";

/**
 * What artifact-server does not keep about a comment thread, kept here per team:
 * - a status that says where the work is: open, seen (an agent read it), doing (being worked on),
 *   resolved or dismissed, and who changed it last;
 * - an intent (fix, change, question, approve) and a priority (blocking, important, suggestion);
 * - who resolved it: a person or an agent;
 * - the role of each message (person or agent), so the app does not guess from the text;
 * - a richer anchor for agents (element path, text around it, page address);
 * - an event log with a sequence number, readable as a feed (?after=) or a live stream (SSE),
 *   for agents that stay on.
 * The comments themselves (text, replies, anchor) stay in artifact-server. Ideas from Agentation's
 * annotation schema (agentation.com/schema).
 */

export const STATUSES = ["open", "seen", "doing", "resolved", "dismissed"] as const;
export const INTENTS = ["fix", "change", "question", "approve"] as const;
export const PRIORITIES = ["blocking", "important", "suggestion"] as const;
export type CommentStatus = (typeof STATUSES)[number];
export type Intent = (typeof INTENTS)[number];
export type Priority = (typeof PRIORITIES)[number];
export type Role = "human" | "agent";

export interface ThreadMeta {
  thread_id: string;
  page_id: string;
  status: CommentStatus;
  intent: Intent | null;
  priority: Priority | null;
  /** Who set the status last (a person or an agent), shown as "Vu par Claude", "En cours · Claude". */
  status_by: string | null;
  status_by_role: Role | null;
  resolved_by: string | null;
  resolved_by_role: Role | null;
  anchor: Record<string, unknown> | null;
  updated_at: string;
}

export interface CommentEvent {
  seq: number;
  type: string;
  page_id: string;
  thread_id: string;
  actor: string;
  role: Role;
  data: Record<string, unknown>;
  at: string;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS comment_meta (
  workspace_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  page_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  intent TEXT,
  priority TEXT,
  status_by TEXT,
  status_by_role TEXT,
  resolved_by TEXT,
  resolved_by_role TEXT,
  anchor_json TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (workspace_id, thread_id)
);
CREATE INDEX IF NOT EXISTS comment_meta_page ON comment_meta (workspace_id, page_id);
CREATE TABLE IF NOT EXISTS comment_roles (
  workspace_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  role TEXT NOT NULL,
  name TEXT NOT NULL,
  PRIMARY KEY (workspace_id, message_id)
);
CREATE INDEX IF NOT EXISTS comment_roles_thread ON comment_roles (workspace_id, thread_id);
CREATE TABLE IF NOT EXISTS comment_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id TEXT NOT NULL,
  type TEXT NOT NULL,
  page_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  actor TEXT NOT NULL,
  role TEXT NOT NULL,
  data_json TEXT NOT NULL,
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS comment_events_ws ON comment_events (workspace_id, seq);
`;

const ID = /^[A-Za-z0-9_.:-]{1,120}$/;
const now = () => new Date().toISOString();

export class CommentError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

type Listener = (event: CommentEvent) => void;

export class Comments {
  private readonly listeners = new Map<string, Set<Listener>>();

  constructor(private readonly db: DatabaseSync) {
    db.exec(SCHEMA);
  }

  meta(workspaceId: string, threadId: string): ThreadMeta | null {
    const row = this.db.prepare("SELECT * FROM comment_meta WHERE workspace_id = ? AND thread_id = ?").get(workspaceId, threadId) as Row | undefined;
    return row ? toMeta(row) : null;
  }

  /** Everything known about the threads of one page, and the role of their messages. */
  page(workspaceId: string, pageId: string): { threads: Record<string, ThreadMeta>; messages: Record<string, { role: Role; name: string }> } {
    const rows = this.db.prepare("SELECT * FROM comment_meta WHERE workspace_id = ? AND page_id = ?").all(workspaceId, pageId) as unknown as Row[];
    const threads: Record<string, ThreadMeta> = {};
    for (const row of rows) threads[row.thread_id] = toMeta(row);
    const messages: Record<string, { role: Role; name: string }> = {};
    if (rows.length) {
      const ids = rows.map((r) => r.thread_id);
      const roles = this.db
        .prepare(`SELECT message_id, role, name FROM comment_roles WHERE workspace_id = ? AND thread_id IN (${ids.map(() => "?").join(",")})`)
        .all(workspaceId, ...ids) as { message_id: string; role: Role; name: string }[];
      for (const r of roles) messages[r.message_id] = { role: r.role, name: r.name };
    }
    return { threads, messages };
  }

  /** Several threads at once (the connector's inbox). */
  many(workspaceId: string, threadIds: string[]): Record<string, ThreadMeta> {
    const out: Record<string, ThreadMeta> = {};
    const ids = threadIds.filter((id) => ID.test(id)).slice(0, 500);
    if (!ids.length) return out;
    const rows = this.db
      .prepare(`SELECT * FROM comment_meta WHERE workspace_id = ? AND thread_id IN (${ids.map(() => "?").join(",")})`)
      .all(workspaceId, ...ids) as unknown as Row[];
    for (const row of rows) out[row.thread_id] = toMeta(row);
    return out;
  }

  /**
   * Record what happened on a thread: a new comment or reply (with its message id and role), a status,
   * an intent or priority, a richer anchor. Writes one event per call.
   */
  record(
    workspaceId: string,
    who: { name: string; role: Role },
    input: {
      page_id: string;
      thread_id: string;
      type?: "created" | "reply" | "update";
      message_id?: string;
      status?: string;
      intent?: string | null;
      priority?: string | null;
      anchor?: Record<string, unknown> | null;
    },
  ): ThreadMeta {
    const { page_id, thread_id } = input;
    if (!ID.test(page_id) || !ID.test(thread_id)) throw new CommentError(400, "page_id and thread_id are required.");
    if (input.status !== undefined && !STATUSES.includes(input.status as CommentStatus)) throw new CommentError(400, `status must be one of ${STATUSES.join(", ")}.`);
    if (input.intent != null && !INTENTS.includes(input.intent as Intent)) throw new CommentError(400, `intent must be one of ${INTENTS.join(", ")}.`);
    if (input.priority != null && !PRIORITIES.includes(input.priority as Priority)) throw new CommentError(400, `priority must be one of ${PRIORITIES.join(", ")}.`);
    if (who.role === "human" && (input.status === "seen" || input.status === "doing")) {
      // "Seen" and "in progress" belong to agents; a person reopens, resolves or dismisses.
      throw new CommentError(400, "Only an agent marks a comment seen or in progress.");
    }
    const anchorJson = input.anchor ? JSON.stringify(input.anchor) : null;
    if (anchorJson && anchorJson.length > 8000) throw new CommentError(400, "anchor is too large.");

    const cur = this.meta(workspaceId, thread_id);
    if (cur && cur.page_id !== page_id) throw new CommentError(400, "This thread belongs to another page.");
    const next: ThreadMeta = cur ?? {
      thread_id,
      page_id,
      status: "open",
      intent: null,
      priority: null,
      status_by: null,
      status_by_role: null,
      resolved_by: null,
      resolved_by_role: null,
      anchor: null,
      updated_at: now(),
    };
    const changes: Record<string, unknown> = {};
    if (input.status !== undefined && input.status !== next.status) {
      next.status = input.status as CommentStatus;
      next.status_by = who.name;
      next.status_by_role = who.role;
      changes.status = next.status;
      if (next.status === "resolved" || next.status === "dismissed") {
        next.resolved_by = who.name;
        next.resolved_by_role = who.role;
      } else {
        next.resolved_by = null;
        next.resolved_by_role = null;
      }
    }
    // A new message from a person reopens work the agent had marked seen or in progress.
    if (input.type === "reply" && who.role === "human" && (next.status === "seen" || next.status === "doing")) {
      next.status = "open";
      changes.status = "open";
    }
    if (input.intent !== undefined && input.intent !== next.intent) {
      next.intent = input.intent as Intent | null;
      changes.intent = next.intent;
    }
    if (input.priority !== undefined && input.priority !== next.priority) {
      next.priority = input.priority as Priority | null;
      changes.priority = next.priority;
    }
    if (input.anchor !== undefined && anchorJson !== (next.anchor ? JSON.stringify(next.anchor) : null)) {
      next.anchor = input.anchor;
      changes.anchor = true;
    }
    next.updated_at = now();
    this.db
      .prepare(
        `INSERT INTO comment_meta (workspace_id, thread_id, page_id, status, intent, priority, status_by, status_by_role, resolved_by, resolved_by_role, anchor_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(workspace_id, thread_id) DO UPDATE SET status = excluded.status, intent = excluded.intent, priority = excluded.priority,
           status_by = excluded.status_by, status_by_role = excluded.status_by_role, resolved_by = excluded.resolved_by,
           resolved_by_role = excluded.resolved_by_role, anchor_json = excluded.anchor_json, updated_at = excluded.updated_at`,
      )
      .run(workspaceId, thread_id, page_id, next.status, next.intent, next.priority, next.status_by, next.status_by_role, next.resolved_by, next.resolved_by_role, next.anchor ? JSON.stringify(next.anchor) : null, next.updated_at);

    if (input.message_id) {
      if (!ID.test(input.message_id)) throw new CommentError(400, "Bad message_id.");
      this.db
        .prepare("INSERT INTO comment_roles (workspace_id, message_id, thread_id, role, name) VALUES (?, ?, ?, ?, ?) ON CONFLICT(workspace_id, message_id) DO NOTHING")
        .run(workspaceId, input.message_id, thread_id, who.role, who.name);
    }

    const type = input.type ?? (changes.status ? `status.${String(changes.status)}` : "update");
    if (type !== "update" || Object.keys(changes).length) {
      this.emit(workspaceId, {
        type: type === "update" ? "update" : type,
        page_id,
        thread_id,
        actor: who.name,
        role: who.role,
        data: { ...changes, ...(input.message_id ? { message_id: input.message_id } : {}) },
      });
    }
    return next;
  }

  /** Events after a sequence number, oldest first. */
  events(workspaceId: string, after: number, limit = 100): CommentEvent[] {
    const rows = this.db
      .prepare("SELECT * FROM comment_events WHERE workspace_id = ? AND seq > ? ORDER BY seq LIMIT ?")
      .all(workspaceId, after, Math.min(Math.max(limit, 1), 500)) as unknown as EventRow[];
    return rows.map(toEvent);
  }

  lastSeq(workspaceId: string): number {
    const row = this.db.prepare("SELECT MAX(seq) AS seq FROM comment_events WHERE workspace_id = ?").get(workspaceId) as { seq: number | null };
    return row.seq ?? 0;
  }

  subscribe(workspaceId: string, fn: Listener): () => void {
    let set = this.listeners.get(workspaceId);
    if (!set) this.listeners.set(workspaceId, (set = new Set()));
    set.add(fn);
    return () => set!.delete(fn);
  }

  private emit(workspaceId: string, e: Omit<CommentEvent, "seq" | "at">): void {
    const at = now();
    const res = this.db
      .prepare("INSERT INTO comment_events (workspace_id, type, page_id, thread_id, actor, role, data_json, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(workspaceId, e.type, e.page_id, e.thread_id, e.actor, e.role, JSON.stringify(e.data), at);
    const event: CommentEvent = { ...e, seq: Number(res.lastInsertRowid), at };
    for (const fn of this.listeners.get(workspaceId) ?? []) {
      try {
        fn(event);
      } catch {
        // a closed stream
      }
    }
  }
}

interface Row {
  thread_id: string;
  page_id: string;
  status: CommentStatus;
  intent: Intent | null;
  priority: Priority | null;
  status_by: string | null;
  status_by_role: Role | null;
  resolved_by: string | null;
  resolved_by_role: Role | null;
  anchor_json: string | null;
  updated_at: string;
}
interface EventRow {
  seq: number;
  type: string;
  page_id: string;
  thread_id: string;
  actor: string;
  role: Role;
  data_json: string;
  at: string;
}

function toMeta(row: Row): ThreadMeta {
  const { anchor_json, ...rest } = row;
  return { ...rest, anchor: anchor_json ? (JSON.parse(anchor_json) as Record<string, unknown>) : null };
}
function toEvent(row: EventRow): CommentEvent {
  const { data_json, ...rest } = row;
  return { ...rest, seq: Number(rest.seq), data: JSON.parse(data_json) as Record<string, unknown> };
}

/** The name and role of whoever acts: "Claude" (agent) or the person's name. */
export function actorOf(a: Actor): { name: string; role: Role } {
  return a.agent ? { name: a.agent.name, role: "agent" } : { name: a.user.name || a.user.email, role: "human" };
}

/**
 * Routes, for the app (session cookie) and the connector (bearer token, person + agent):
 *   GET  /id/api/comments/page/:pageId          statuses, intents, priorities, roles of one page
 *   POST /id/api/comments/threads/batch          { thread_ids } → statuses (inbox)
 *   POST /id/api/comments/threads/:threadId      { page_id, type?, message_id?, status?, intent?, priority?, anchor? }
 *   GET  /id/api/comments/events?after=N         the event feed; with Accept: text/event-stream, a live stream
 */
export function mountComments(app: Express, deps: { comments: Comments; library: Library; actor: (req: Request) => Promise<Actor | null>; notifier?: Notifier }): void {
  const { comments, library } = deps;
  /** What the person may do with a page: comments follow the page's project. */
  const rightsOf = (a: Actor) => library.rightsReader({ userId: a.user.id, workspaceId: a.workspaceId, role: a.role });
  const json = express.json({ limit: "64kb" });
  const api =
    (fn: (a: Actor, req: Request, res: Response) => unknown) =>
    async (req: Request, res: Response) => {
      try {
        const a = await deps.actor(req);
        if (!a) return res.status(401).json({ error: "Sign in first." });
        const out = await fn(a, req, res);
        if (!res.headersSent && out !== undefined) res.json(out);
      } catch (error) {
        if (error instanceof CommentError) return res.status(error.status).json({ error: error.message });
        console.error(error);
        if (!res.headersSent) res.status(500).json({ error: "Something went wrong." });
      }
    };

  app.get("/id/api/comments/page/:pageId", api((a, req) => {
    const pageId = String(req.params.pageId);
    if (!ID.test(pageId)) throw new CommentError(400, "Bad page id.");
    if (!rightsOf(a)(pageId).rights.has("view")) throw new CommentError(404, "No such page.");
    return comments.page(a.workspaceId, pageId);
  }));

  app.post("/id/api/comments/threads/batch", json, api((a, req) => {
    const ids = Array.isArray(req.body?.thread_ids) ? (req.body.thread_ids as unknown[]).filter((x): x is string => typeof x === "string") : [];
    const rightsOn = rightsOf(a);
    return { threads: Object.fromEntries(Object.entries(comments.many(a.workspaceId, ids)).filter(([, t]) => rightsOn(t.page_id).rights.has("view"))) };
  }));

  app.post("/id/api/comments/threads/:threadId", json, api((a, req) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const type = b.type === "created" || b.type === "reply" ? b.type : undefined;
    const threadId = String(req.params.threadId);
    // The page named, and the page the thread is really on.
    const rightsOn = rightsOf(a);
    for (const pageId of new Set([String(b.page_id ?? ""), comments.many(a.workspaceId, [threadId])[threadId]?.page_id])) {
      if (!pageId) continue;
      const { rights } = rightsOn(pageId);
      if (!rights.has("view")) throw new CommentError(404, "No such page.");
      if (!rights.has("comment")) throw new CommentError(403, "Your role in this project lets you read, not comment.");
    }
    const meta = comments.record(a.workspaceId, actorOf(a), {
      page_id: String(b.page_id ?? ""),
      thread_id: threadId,
      ...(type ? { type } : {}),
      ...(typeof b.message_id === "string" ? { message_id: b.message_id } : {}),
      ...(typeof b.status === "string" ? { status: b.status } : {}),
      ...("intent" in b ? { intent: (b.intent as string | null) ?? null } : {}),
      ...("priority" in b ? { priority: (b.priority as string | null) ?? null } : {}),
      ...(b.anchor && typeof b.anchor === "object" ? { anchor: b.anchor as Record<string, unknown> } : {}),
    });
    // Inbox: who wrote in the thread hears about replies; closing a thread closes what agents were asked there.
    if (deps.notifier) {
      if (type) deps.notifier.threadWritten(a.workspaceId, whoOf(a), { page_id: meta.page_id, thread_id: meta.thread_id, type });
      if (b.status === "resolved" || b.status === "dismissed") deps.notifier.threadClosed(a.workspaceId, meta.thread_id);
    }
    return { thread: meta };
  }));

  app.get("/id/api/comments/events", api((a, req, res) => {
    const after = Math.max(0, Number(req.query.after ?? 0) || 0);
    if (!String(req.get("accept") ?? "").includes("text/event-stream")) {
      const all = comments.events(a.workspaceId, after, Number(req.query.limit ?? 100) || 100);
      const rightsOn = rightsOf(a);
      // `next` counts the events left out too, so the reader goes on after them.
      return { events: all.filter((e) => rightsOn(e.page_id).rights.has("view")), next: all.at(-1)?.seq ?? Math.max(after, 0), last: comments.lastSeq(a.workspaceId) };
    }
    // Live stream: replays what was missed after ?after= (or Last-Event-ID), then follows.
    const from = Math.max(after, Number(req.get("last-event-id") ?? 0) || 0);
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive", "x-accel-buffering": "no" });
    res.flushHeaders();
    res.write(": connected\n\n");
    const write = (e: CommentEvent) => res.write(`id: ${e.seq}\nevent: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
    const missed = rightsOf(a);
    for (const e of comments.events(a.workspaceId, from, 500)) if (missed(e.page_id).rights.has("view")) write(e);
    let last = Promise.resolve();
    // Read again at each event, one after the other: a role can change while the stream is open.
    const follow = async (e: CommentEvent) => {
      const now = await deps.actor(req).catch(() => null);
      if (now && rightsOf(now)(e.page_id).rights.has("view")) write(e);
    };
    const off = comments.subscribe(a.workspaceId, (e) => void (last = last.then(() => follow(e))));
    const ping = setInterval(() => res.write(": ping\n\n"), 25_000);
    req.on("close", () => {
      clearInterval(ping);
      off();
    });
    return undefined;
  }));
}
