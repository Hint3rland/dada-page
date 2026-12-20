import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

/**
 * Living pages: what a published page (canvas) keeps between visits, and what it asks the agent.
 *
 * A page is addressed by its `ref` (the library's page id, the same `page_id` the connector uses).
 * Everything is scoped to one team (workspace).
 *
 * Shared data: small JSON values under keys, in three scopes.
 *   - shared   one value for everyone; anyone who can open the page reads and writes it.
 *   - mine     one value per person; everyone reads it (with the author's name), only its author writes it.
 *              For votes, sign-ups, "who comes": each person owns their answer, the page counts them all.
 *   - private  one value per person that only that person (and their own agent) reads and writes.
 *
 * Every write gets a growing sequence number per page, so a page can ask "what changed since N".
 * Deletions leave a tombstone (value null) so watchers learn about them too.
 *
 * Requests: a question or task the page sends to the agent ("demander à l'agent"). It waits in an
 * inbox until an agent reads it through the connector and answers; the page sees the answer.
 */

export const SCOPES = ["shared", "mine", "private"] as const;
export type Scope = (typeof SCOPES)[number];

export const LIMITS = {
  keyPattern: /^[A-Za-z0-9_.:\-/]{1,128}$/,
  valueBytes: 64 * 1024,
  keysPerPage: 2000,
  bytesPerPage: 5 * 1024 * 1024,
  requestChars: 4000,
  answerChars: 20000,
  openRequestsPerPage: 200,
};

export class LiveError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface LiveActor {
  userId: string;
  workspaceId: string;
  /** True when the call comes from an agent (the connector), false from a person in the browser. */
  agent: boolean;
}

export interface DataItem {
  key: string;
  scope: Scope;
  value: unknown;
  /** Who owns a "mine" or "private" value; null for shared. */
  owner: { id: string; name: string } | null;
  updated_by: { id: string; name: string; agent: boolean };
  updated_at: string;
  seq: number;
  deleted?: true;
}

export interface PageRequest {
  id: string;
  page: string;
  text: string;
  context: unknown;
  status: "open" | "answered";
  answer: string | null;
  from: { id: string; name: string };
  answered_by: { id: string; name: string } | null;
  created_at: string;
  answered_at: string | null;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS live_data (
  workspace_id TEXT NOT NULL,
  page TEXT NOT NULL,
  scope TEXT NOT NULL,
  owner_id TEXT NOT NULL DEFAULT '',
  key TEXT NOT NULL,
  value TEXT,
  size INTEGER NOT NULL DEFAULT 0,
  updated_by TEXT NOT NULL,
  updated_by_agent INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  seq INTEGER NOT NULL,
  PRIMARY KEY (workspace_id, page, scope, owner_id, key)
);
CREATE INDEX IF NOT EXISTS live_data_seq ON live_data (workspace_id, page, seq);
CREATE TABLE IF NOT EXISTS live_pages (
  workspace_id TEXT NOT NULL,
  page TEXT NOT NULL,
  seq INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (workspace_id, page)
);
CREATE TABLE IF NOT EXISTS live_consents (
  workspace_id TEXT NOT NULL,
  page TEXT NOT NULL,
  user_id TEXT NOT NULL,
  capabilities TEXT NOT NULL,
  decided_at TEXT NOT NULL,
  PRIMARY KEY (workspace_id, page, user_id)
);
CREATE TABLE IF NOT EXISTS live_requests (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  page TEXT NOT NULL,
  user_id TEXT NOT NULL,
  text TEXT NOT NULL,
  context TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  answer TEXT,
  answered_by TEXT,
  created_at TEXT NOT NULL,
  answered_at TEXT
);
CREATE INDEX IF NOT EXISTS live_requests_open ON live_requests (workspace_id, status, created_at);
`;

interface DataRow {
  workspace_id: string;
  page: string;
  scope: Scope;
  owner_id: string;
  key: string;
  value: string | null;
  size: number;
  updated_by: string;
  updated_by_agent: number;
  updated_at: string;
  seq: number;
}

interface RequestRow {
  id: string;
  workspace_id: string;
  page: string;
  user_id: string;
  text: string;
  context: string | null;
  status: "open" | "answered";
  answer: string | null;
  answered_by: string | null;
  created_at: string;
  answered_at: string | null;
}

export function checkKey(key: unknown): string {
  const k = String(key ?? "");
  if (!LIMITS.keyPattern.test(k)) throw new LiveError(400, "A key is 1 to 128 letters, digits or _ . : - /.");
  return k;
}

export function checkScope(scope: unknown): Scope {
  const s = scope === undefined || scope === null || scope === "" ? "shared" : String(scope);
  if (!(SCOPES as readonly string[]).includes(s)) throw new LiveError(400, 'scope is "shared", "mine" or "private".');
  return s as Scope;
}

export class Live {
  constructor(
    private readonly db: DatabaseSync,
    private readonly nameOf: (userId: string) => string,
  ) {
    db.exec(SCHEMA);
  }

  private person(id: string) {
    return { id, name: this.nameOf(id) };
  }

  private toItem(row: DataRow): DataItem {
    const item: DataItem = {
      key: row.key,
      scope: row.scope,
      value: row.value === null ? null : JSON.parse(row.value),
      owner: row.owner_id ? this.person(row.owner_id) : null,
      updated_by: { ...this.person(row.updated_by), agent: !!row.updated_by_agent },
      updated_at: row.updated_at,
      seq: row.seq,
    };
    if (row.value === null) item.deleted = true;
    return item;
  }

  /** Rows this actor may read: shared, everyone's "mine", their own "private". */
  private readonly readable = `(scope IN ('shared', 'mine') OR (scope = 'private' AND owner_id = ?))`;

  /** Current values (no tombstones), optionally only keys starting with `prefix`. */
  list(actor: LiveActor, page: string, opts: { prefix?: string; scope?: Scope } = {}): { items: DataItem[]; seq: number } {
    const params: (string | number)[] = [actor.workspaceId, page, actor.userId];
    let sql = `SELECT * FROM live_data WHERE workspace_id = ? AND page = ? AND ${this.readable} AND value IS NOT NULL`;
    if (opts.scope) {
      sql += " AND scope = ?";
      params.push(opts.scope);
    }
    if (opts.prefix) {
      sql += " AND substr(key, 1, ?) = ?";
      params.push(opts.prefix.length, opts.prefix);
    }
    sql += " ORDER BY key, owner_id";
    const rows = this.db.prepare(sql).all(...params) as unknown as DataRow[];
    return { items: rows.map((r) => this.toItem(r)), seq: this.pageSeq(actor.workspaceId, page) };
  }

  /** What changed after `since` (values and deletions), oldest first. */
  changes(actor: LiveActor, page: string, since: number): { items: DataItem[]; seq: number } {
    const rows = this.db
      .prepare(`SELECT * FROM live_data WHERE workspace_id = ? AND page = ? AND ${this.readable} AND seq > ? ORDER BY seq LIMIT 500`)
      .all(actor.workspaceId, page, actor.userId, since) as unknown as DataRow[];
    const seq = rows.length === 500 ? rows[rows.length - 1].seq : this.pageSeq(actor.workspaceId, page);
    return { items: rows.map((r) => this.toItem(r)), seq };
  }

  get(actor: LiveActor, page: string, key: string, scope: Scope = "shared", ownerId?: string): DataItem | null {
    const owner = scope === "shared" ? "" : (ownerId ?? actor.userId);
    if (scope === "private" && owner !== actor.userId) return null;
    const row = this.db
      .prepare("SELECT * FROM live_data WHERE workspace_id = ? AND page = ? AND scope = ? AND owner_id = ? AND key = ? AND value IS NOT NULL")
      .get(actor.workspaceId, page, scope, owner, checkKey(key)) as DataRow | undefined;
    return row ? this.toItem(row) : null;
  }

  /**
   * Writes one value. "mine" and "private" always write the actor's own value.
   * With `ifSeq`, the write only happens if the value has not changed since that sequence number
   * (0 = "only if it does not exist yet"); otherwise 409.
   */
  set(actor: LiveActor, page: string, input: { key: unknown; value: unknown; scope?: unknown; ifSeq?: number }): DataItem {
    const key = checkKey(input.key);
    const scope = checkScope(input.scope);
    if (input.value === undefined) throw new LiveError(400, "value is required (use delete to remove a value).");
    const text = JSON.stringify(input.value);
    const size = Buffer.byteLength(text);
    if (size > LIMITS.valueBytes) throw new LiveError(413, `A value is at most ${LIMITS.valueBytes / 1024} KB.`);
    const owner = scope === "shared" ? "" : actor.userId;
    return this.tx(() => {
      const current = this.db
        .prepare("SELECT * FROM live_data WHERE workspace_id = ? AND page = ? AND scope = ? AND owner_id = ? AND key = ?")
        .get(actor.workspaceId, page, scope, owner, key) as DataRow | undefined;
      const currentSeq = current && current.value !== null ? current.seq : 0;
      if (input.ifSeq !== undefined && input.ifSeq !== currentSeq) throw new LiveError(409, "The value changed in the meantime. Read it again.");
      const totals = this.db
        .prepare("SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS bytes FROM live_data WHERE workspace_id = ? AND page = ? AND value IS NOT NULL")
        .get(actor.workspaceId, page) as { n: number; bytes: number };
      const live = current && current.value !== null;
      if (!live && totals.n >= LIMITS.keysPerPage) throw new LiveError(413, `A page keeps at most ${LIMITS.keysPerPage} values.`);
      if (totals.bytes - (live ? current!.size : 0) + size > LIMITS.bytesPerPage) throw new LiveError(413, "This page's data is full (5 MB).");
      const seq = this.nextSeq(actor.workspaceId, page);
      const now = new Date().toISOString();
      this.db
        .prepare(
          `INSERT INTO live_data (workspace_id, page, scope, owner_id, key, value, size, updated_by, updated_by_agent, updated_at, seq)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (workspace_id, page, scope, owner_id, key) DO UPDATE SET
             value = excluded.value, size = excluded.size, updated_by = excluded.updated_by,
             updated_by_agent = excluded.updated_by_agent, updated_at = excluded.updated_at, seq = excluded.seq`,
        )
        .run(actor.workspaceId, page, scope, owner, key, text, size, actor.userId, actor.agent ? 1 : 0, now, seq);
      return this.toItem({
        workspace_id: actor.workspaceId,
        page,
        scope,
        owner_id: owner,
        key,
        value: text,
        size,
        updated_by: actor.userId,
        updated_by_agent: actor.agent ? 1 : 0,
        updated_at: now,
        seq,
      });
    });
  }

  /** Removes one value (the actor's own for "mine"/"private"). Returns false if there was none. */
  delete(actor: LiveActor, page: string, keyInput: unknown, scopeInput?: unknown): boolean {
    const key = checkKey(keyInput);
    const scope = checkScope(scopeInput);
    const owner = scope === "shared" ? "" : actor.userId;
    return this.tx(() => {
      const current = this.db
        .prepare("SELECT seq FROM live_data WHERE workspace_id = ? AND page = ? AND scope = ? AND owner_id = ? AND key = ? AND value IS NOT NULL")
        .get(actor.workspaceId, page, scope, owner, key);
      if (!current) return false;
      const seq = this.nextSeq(actor.workspaceId, page);
      this.db
        .prepare(
          `UPDATE live_data SET value = NULL, size = 0, updated_by = ?, updated_by_agent = ?, updated_at = ?, seq = ?
           WHERE workspace_id = ? AND page = ? AND scope = ? AND owner_id = ? AND key = ?`,
        )
        .run(actor.userId, actor.agent ? 1 : 0, new Date().toISOString(), seq, actor.workspaceId, page, scope, owner, key);
      return true;
    });
  }

  // ---------- consent ----------

  consent(actor: LiveActor, page: string): string[] | null {
    const row = this.db
      .prepare("SELECT capabilities FROM live_consents WHERE workspace_id = ? AND page = ? AND user_id = ?")
      .get(actor.workspaceId, page, actor.userId) as { capabilities: string } | undefined;
    return row ? (JSON.parse(row.capabilities) as string[]) : null;
  }

  setConsent(actor: LiveActor, page: string, capabilities: string[]): string[] {
    const caps = [...new Set(capabilities.filter((c) => CAPABILITIES.includes(c as Capability)))].sort();
    this.db
      .prepare(
        `INSERT INTO live_consents (workspace_id, page, user_id, capabilities, decided_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (workspace_id, page, user_id) DO UPDATE SET capabilities = excluded.capabilities, decided_at = excluded.decided_at`,
      )
      .run(actor.workspaceId, page, actor.userId, JSON.stringify(caps), new Date().toISOString());
    return caps;
  }

  // ---------- requests to the agent ----------

  private toRequest(row: RequestRow): PageRequest {
    return {
      id: row.id,
      page: row.page,
      text: row.text,
      context: row.context ? JSON.parse(row.context) : null,
      status: row.status,
      answer: row.answer,
      from: this.person(row.user_id),
      answered_by: row.answered_by ? this.person(row.answered_by) : null,
      created_at: row.created_at,
      answered_at: row.answered_at,
    };
  }

  ask(actor: LiveActor, page: string, input: { text: unknown; context?: unknown }): PageRequest {
    const text = String(input.text ?? "").trim();
    if (!text) throw new LiveError(400, "Write the question.");
    if (text.length > LIMITS.requestChars) throw new LiveError(413, `A question is at most ${LIMITS.requestChars} characters.`);
    const context = input.context === undefined ? null : JSON.stringify(input.context);
    if (context && Buffer.byteLength(context) > LIMITS.valueBytes) throw new LiveError(413, "The context is too big (64 KB).");
    const open = this.db
      .prepare("SELECT COUNT(*) AS n FROM live_requests WHERE workspace_id = ? AND page = ? AND status = 'open'")
      .get(actor.workspaceId, page) as { n: number };
    if (open.n >= LIMITS.openRequestsPerPage) throw new LiveError(429, "Too many questions are waiting on this page.");
    const id = `req_${randomUUID().replace(/-/g, "").slice(0, 20)}`;
    this.db
      .prepare("INSERT INTO live_requests (id, workspace_id, page, user_id, text, context, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(id, actor.workspaceId, page, actor.userId, text, context, new Date().toISOString());
    return this.request(actor, id)!;
  }

  request(actor: LiveActor, id: string): PageRequest | null {
    const row = this.db.prepare("SELECT * FROM live_requests WHERE id = ? AND workspace_id = ?").get(id, actor.workspaceId) as RequestRow | undefined;
    return row ? this.toRequest(row) : null;
  }

  /** Requests on one page (the person's own, or everyone's for `all`), newest first. */
  pageRequests(actor: LiveActor, page: string, opts: { all?: boolean; limit?: number } = {}): PageRequest[] {
    const limit = Math.min(100, opts.limit ?? 50);
    const rows = (
      opts.all
        ? this.db.prepare("SELECT * FROM live_requests WHERE workspace_id = ? AND page = ? ORDER BY created_at DESC LIMIT ?").all(actor.workspaceId, page, limit)
        : this.db
            .prepare("SELECT * FROM live_requests WHERE workspace_id = ? AND page = ? AND user_id = ? ORDER BY created_at DESC LIMIT ?")
            .all(actor.workspaceId, page, actor.userId, limit)
    ) as unknown as RequestRow[];
    return rows.map((r) => this.toRequest(r));
  }

  /** The agent's inbox: open requests across the team's pages, oldest first. */
  openRequests(actor: LiveActor, opts: { page?: string; limit?: number } = {}): PageRequest[] {
    const limit = Math.min(100, opts.limit ?? 50);
    const rows = (
      opts.page
        ? this.db
            .prepare("SELECT * FROM live_requests WHERE workspace_id = ? AND status = 'open' AND page = ? ORDER BY created_at LIMIT ?")
            .all(actor.workspaceId, opts.page, limit)
        : this.db.prepare("SELECT * FROM live_requests WHERE workspace_id = ? AND status = 'open' ORDER BY created_at LIMIT ?").all(actor.workspaceId, limit)
    ) as unknown as RequestRow[];
    return rows.map((r) => this.toRequest(r));
  }

  answer(actor: LiveActor, id: string, answerInput: unknown): PageRequest {
    const answer = String(answerInput ?? "").trim();
    if (!answer) throw new LiveError(400, "Write the answer.");
    if (answer.length > LIMITS.answerChars) throw new LiveError(413, `An answer is at most ${LIMITS.answerChars} characters.`);
    const existing = this.request(actor, id);
    if (!existing) throw new LiveError(404, "No such request.");
    this.db
      .prepare("UPDATE live_requests SET status = 'answered', answer = ?, answered_by = ?, answered_at = ? WHERE id = ?")
      .run(answer, actor.userId, new Date().toISOString(), id);
    return this.request(actor, id)!;
  }

  // ---------- helpers ----------

  pageSeq(workspaceId: string, page: string): number {
    const row = this.db.prepare("SELECT seq FROM live_pages WHERE workspace_id = ? AND page = ?").get(workspaceId, page) as { seq: number } | undefined;
    return row?.seq ?? 0;
  }

  private nextSeq(workspaceId: string, page: string): number {
    this.db
      .prepare("INSERT INTO live_pages (workspace_id, page, seq) VALUES (?, ?, 1) ON CONFLICT (workspace_id, page) DO UPDATE SET seq = seq + 1")
      .run(workspaceId, page);
    return this.pageSeq(workspaceId, page);
  }

  private tx<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const out = fn();
      this.db.exec("COMMIT");
      return out;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
}

/** What a page can ask for. "data" = shared data, "agent" = questions to the agent, "ai" = instant answers. */
export const CAPABILITIES = ["data", "agent", "ai"] as const;
export type Capability = (typeof CAPABILITIES)[number];
