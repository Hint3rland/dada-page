import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { tr } from "./lang/index.ts";
import { isWorkflow, parts, stamped, stepStates, wrongStep, wrongWorkflow, type StepStates } from "./workflow.ts";

/**
 * Dada Canvas: an infinite board shared by a team and its agents.
 *
 * A canvas holds pages (like Figma). Each page holds nodes: sections, Web pages in a frame,
 * sticky notes, text, shapes, arrows, link cards, images, comment pins, and the areas an agent
 * claimed before working. Everything is one table of nodes; a page is itself a node.
 *
 * Live: every change gets a growing sequence number per canvas. Someone with the canvas open asks
 * "what changed since N" every second or two and gets the new state of each changed node (deleted
 * ones as tombstones). Two people moving the same note: the last write wins, per node.
 *
 * Versions: a snapshot of every node, saved when someone asks, when an agent finishes a claimed
 * area, and on the first change after an hour without a version. A Web page placed on the board
 * is a link to that page (its ref), never a copy: it keeps its own versions.
 *
 * A workflow ("wfl_…") is a canvas that holds linked steps: its rules are in workflow.ts.
 */

export const NODE_TYPES = ["page", "section", "frame", "sticky", "text", "shape", "arrow", "card", "image", "pin", "claim", "step"] as const;
export type NodeType = (typeof NODE_TYPES)[number];

export const CANVAS_LIMITS = {
  idPattern: /^[A-Za-z0-9_\-]{1,64}$/,
  nodeBytes: 64 * 1024,
  nodesPerCanvas: 5000,
  opsPerCall: 500,
  pagesPerCanvas: 100,
  titleChars: 200,
  fileBytes: 8 * 1024 * 1024,
  /** A version is saved by itself on the first change after this long without one. */
  autoVersionMs: 60 * 60 * 1000,
  claimMinutesMax: 120,
};

export class CanvasError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface CanvasActor {
  userId: string;
  userName: string;
  workspaceId: string;
  /** The agent's name when an agent acts for the person ("Claude"), else null. */
  agent: string | null;
}

/** A node as stored and sent: its own fields plus who changed it last. */
export interface CanvasNode {
  id: string;
  type: NodeType;
  /** The page it lies on; null for a page node. */
  page: string | null;
  [field: string]: unknown;
}

export interface NodeOut extends CanvasNode {
  seq: number;
  updated_by: { id: string; name: string; agent: string | null };
  updated_at: string;
  deleted?: true;
}

export interface CanvasInfo {
  id: string;
  workspace_id: string;
  title: string;
  seq: number;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface VersionInfo {
  n: number;
  seq: number;
  label: string;
  by: { name: string; agent: string | null };
  created_at: string;
  nodes: number;
}

/** What is sent: the canvas, its nodes, and for a workflow the state of its steps. */
export interface CanvasOut {
  canvas: CanvasInfo;
  nodes: NodeOut[];
  steps?: StepStates;
}

export type Op =
  | { op: "put"; node: CanvasNode }
  | { op: "patch"; id: string; set: Record<string, unknown> }
  | { op: "del"; id: string };

const SCHEMA = `
CREATE TABLE IF NOT EXISTS canvases (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  title TEXT NOT NULL,
  seq INTEGER NOT NULL DEFAULT 0,
  versioned_seq INTEGER NOT NULL DEFAULT 0,
  versioned_at TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS canvas_nodes (
  canvas_id TEXT NOT NULL,
  id TEXT NOT NULL,
  type TEXT NOT NULL,
  page_id TEXT,
  data TEXT NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0,
  seq INTEGER NOT NULL,
  by_id TEXT NOT NULL,
  by_name TEXT NOT NULL,
  by_agent TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (canvas_id, id)
);
CREATE INDEX IF NOT EXISTS canvas_nodes_seq ON canvas_nodes (canvas_id, seq);
CREATE TABLE IF NOT EXISTS canvas_versions (
  canvas_id TEXT NOT NULL,
  n INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  label TEXT NOT NULL,
  snapshot TEXT NOT NULL,
  nodes INTEGER NOT NULL,
  by_name TEXT NOT NULL,
  by_agent TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (canvas_id, n)
);
CREATE TABLE IF NOT EXISTS canvas_files (
  hash TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  content_type TEXT NOT NULL,
  bytes BLOB NOT NULL,
  created_at TEXT NOT NULL
);
-- The canvases an image was pasted on (an image shows only to who may open one of them).
CREATE TABLE IF NOT EXISTS canvas_file_uses (
  hash TEXT NOT NULL,
  canvas_id TEXT NOT NULL,
  PRIMARY KEY (hash, canvas_id)
);
`;

interface NodeRow {
  canvas_id: string;
  id: string;
  type: string;
  page_id: string | null;
  data: string;
  deleted: number;
  seq: number;
  by_id: string;
  by_name: string;
  by_agent: string | null;
  updated_at: string;
}

interface CanvasRow extends CanvasInfo {
  versioned_seq: number;
  versioned_at: string | null;
}

const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/svg+xml"]);

/** Fields that belong to the store, not to the node. */
const RESERVED = new Set(["seq", "updated_by", "updated_at", "deleted"]);

export class Canvases {
  constructor(
    readonly db: DatabaseSync,
    private readonly now: () => Date = () => new Date(),
  ) {
    db.exec(SCHEMA);
  }

  /** Called after each change (the media library looks for new images). */
  private listeners: ((workspaceId: string, canvasId: string, userId: string) => void)[] = [];

  onChanged(fn: (workspaceId: string, canvasId: string, userId: string) => void): void {
    this.listeners.push(fn);
  }

  private stamp(): string {
    return this.now().toISOString();
  }

  // ---------- canvases ----------

  create(actor: CanvasActor, input: { title?: string; pageName?: string; workflow?: boolean }): CanvasOut {
    const title = cleanTitle(input.title) || (input.workflow ? tr("Workflow sans titre") : tr("Canvas sans titre"));
    const id = `${input.workflow ? "wfl" : "cnv"}_${randomUUID().replace(/-/g, "").slice(0, 20)}`;
    const now = this.stamp();
    this.db
      .prepare("INSERT INTO canvases (id, workspace_id, title, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(id, actor.workspaceId, title, actor.userId, now, now);
    this.apply(actor, id, [{ op: "put", node: { id: "p1", type: "page", page: null, name: cleanTitle(input.pageName) || "Page 1", order: 1 } }], { noAutoVersion: true });
    return this.read(actor, id);
  }

  info(actor: Pick<CanvasActor, "workspaceId">, id: string): CanvasInfo {
    const row = this.db.prepare("SELECT * FROM canvases WHERE id = ? AND workspace_id = ?").get(id, actor.workspaceId) as CanvasRow | undefined;
    if (!row) throw new CanvasError(404, "Canvas not found.");
    return publicInfo(row);
  }

  rename(actor: CanvasActor, id: string, title: string): CanvasInfo {
    this.info(actor, id);
    const t = cleanTitle(title);
    if (!t) throw new CanvasError(400, "A title is needed.");
    this.db.prepare("UPDATE canvases SET title = ?, updated_at = ? WHERE id = ?").run(t, this.stamp(), id);
    return this.info(actor, id);
  }

  /** The whole canvas: every live node. Expired claims are left out. */
  read(actor: Pick<CanvasActor, "workspaceId">, id: string): CanvasOut {
    const canvas = this.info(actor, id);
    const rows = this.db.prepare("SELECT * FROM canvas_nodes WHERE canvas_id = ? AND deleted = 0 ORDER BY seq").all(id) as unknown as NodeRow[];
    const now = this.now().getTime();
    const nodes = rows.map(toNode).filter((n) => !expired(n, now));
    if (!isWorkflow(id)) return { canvas, nodes };
    const own = parts(nodes);
    return { canvas, nodes: own, steps: stepStates(own) };
  }

  /** What changed after `since` (deleted nodes come as tombstones). */
  changes(actor: Pick<CanvasActor, "workspaceId">, id: string, since: number): CanvasOut {
    const canvas = this.info(actor, id);
    const rows = this.db.prepare("SELECT * FROM canvas_nodes WHERE canvas_id = ? AND seq > ? ORDER BY seq").all(id, since) as unknown as NodeRow[];
    return { canvas, nodes: rows.map(toNode), ...(rows.length && isWorkflow(id) ? { steps: this.read(actor, id).steps } : {}) };
  }

  /**
   * Applies a list of changes in one go (all or nothing) and returns the nodes as they now stand.
   * put: the whole node (creates or replaces). patch: some fields of an existing node (null removes a field).
   * del: removes a node; removing a page removes everything on it, removing a node removes the arrows tied to it
   * (and for a step, its comments).
   */
  apply(actor: CanvasActor, id: string, ops: Op[], opts: { noAutoVersion?: boolean; anyCount?: boolean } = {}): CanvasOut {
    const row = this.db.prepare("SELECT * FROM canvases WHERE id = ? AND workspace_id = ?").get(id, actor.workspaceId) as CanvasRow | undefined;
    if (!row) throw new CanvasError(404, "Canvas not found.");
    if (!Array.isArray(ops) || ops.length === 0) throw new CanvasError(400, "No change sent.");
    if (ops.length > CANVAS_LIMITS.opsPerCall && !opts.anyCount) throw new CanvasError(400, `At most ${CANVAS_LIMITS.opsPerCall} changes at once.`);

    const current = new Map<string, CanvasNode>();
    for (const r of this.db.prepare("SELECT * FROM canvas_nodes WHERE canvas_id = ? AND deleted = 0").all(id) as unknown as NodeRow[]) current.set(r.id, strip(toNode(r)));
    const touched = new Map<string, CanvasNode | null>();
    const get = (nid: string) => (touched.has(nid) ? touched.get(nid) ?? null : current.get(nid) ?? null);
    const remove = (nid: string) => {
      const node = get(nid);
      if (!node) return;
      touched.set(nid, null);
      const live = () => [...new Set([...current.keys(), ...touched.keys()])].map(get).filter((n): n is CanvasNode => !!n);
      if (node.type === "page") for (const n of live()) if (n.page === nid) remove(n.id);
      for (const n of live()) if (n.type === "arrow" && (n.from === nid || n.to === nid)) remove(n.id);
      if (node.type === "step") for (const n of live()) if (n.type === "pin" && n.step_id === nid) remove(n.id);
    };

    for (const raw of ops) {
      const op = raw as Op;
      if (op?.op === "put") {
        const node = validNode(op.node);
        const before = get(node.id);
        if (before && before.type !== node.type) throw new CanvasError(400, `Node ${node.id} is a ${before.type}; it cannot become a ${node.type}.`);
        touched.set(node.id, node);
      } else if (op?.op === "patch") {
        const before = get(String(op.id));
        if (!before) throw new CanvasError(404, `No node ${String(op.id)} on this canvas.`);
        if (!op.set || typeof op.set !== "object") throw new CanvasError(400, "patch needs set: {field: value}.");
        const next: Record<string, unknown> = { ...before };
        for (const [k, v] of Object.entries(op.set)) {
          if (k === "id" || k === "type" || RESERVED.has(k)) continue;
          if (v === null && k !== "page") delete next[k];
          else next[k] = v;
        }
        touched.set(before.id, validNode(next));
      } else if (op?.op === "del") {
        remove(String(op.id));
      } else {
        throw new CanvasError(400, 'Each change is {op: "put", node}, {op: "patch", id, set} or {op: "del", id}.');
      }
    }

    // Checks on the result: pages exist, arrows point at nodes, sizes stay within limits.
    const after = new Map(current);
    for (const [k, v] of touched) v ? after.set(k, v) : after.delete(k);
    const pages = [...after.values()].filter((n) => n.type === "page");
    if (pages.length === 0) throw new CanvasError(400, "A canvas keeps at least one page.");
    if (pages.length > CANVAS_LIMITS.pagesPerCanvas) throw new CanvasError(400, `At most ${CANVAS_LIMITS.pagesPerCanvas} pages.`);
    if (after.size > CANVAS_LIMITS.nodesPerCanvas) throw new CanvasError(400, `At most ${CANVAS_LIMITS.nodesPerCanvas} elements on a canvas.`);
    for (const [nid, node] of touched) {
      if (!node) continue;
      if (node.type !== "page") {
        const p = node.page ? after.get(node.page) : null;
        if (!p || p.type !== "page") throw new CanvasError(400, `Node ${nid} must lie on a page of this canvas (page: ${String(node.page)}).`);
      }
      if (node.type === "arrow") {
        for (const end of [node.from, node.to]) {
          if (typeof end !== "string" || !after.has(end)) throw new CanvasError(400, `Arrow ${nid} must link two elements of the canvas.`);
        }
      }
      if (node.type === "step" && !isWorkflow(id)) throw new CanvasError(400, "A step goes on a workflow, not on a canvas.");
    }
    let steps: StepStates | undefined;
    if (isWorkflow(id)) {
      const wrong = wrongWorkflow(after.values(), touched.keys());
      if (wrong) throw new CanvasError(400, wrong);
      for (const node of stamped(parts(after.values())) as CanvasNode[]) {
        after.set(node.id, node);
        touched.set(node.id, node);
      }
      steps = stepStates(parts(after.values()));
    }

    const now = this.stamp();
    let seq = row.seq;
    const put = this.db.prepare(
      `INSERT INTO canvas_nodes (canvas_id, id, type, page_id, data, deleted, seq, by_id, by_name, by_agent, updated_at)
       VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)
       ON CONFLICT (canvas_id, id) DO UPDATE SET type = excluded.type, page_id = excluded.page_id, data = excluded.data, deleted = 0,
         seq = excluded.seq, by_id = excluded.by_id, by_name = excluded.by_name, by_agent = excluded.by_agent, updated_at = excluded.updated_at`,
    );
    const del = this.db.prepare("UPDATE canvas_nodes SET deleted = 1, seq = ?, by_id = ?, by_name = ?, by_agent = ?, updated_at = ? WHERE canvas_id = ? AND id = ?");
    this.db.exec("BEGIN");
    try {
      for (const [nid, node] of touched) {
        seq++;
        if (node) put.run(id, nid, node.type, node.page, JSON.stringify(node), seq, actor.userId, actor.userName, actor.agent, now);
        else del.run(seq, actor.userId, actor.userName, actor.agent, now, id, nid);
      }
      this.db.prepare("UPDATE canvases SET seq = ?, updated_at = ? WHERE id = ?").run(seq, now, id);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    // A version by itself on the first change after an hour without one.
    if (!opts.noAutoVersion && row.versioned_seq < row.seq) {
      const last = row.versioned_at ? Date.parse(row.versioned_at) : Date.parse(row.created_at);
      if (this.now().getTime() - last >= CANVAS_LIMITS.autoVersionMs) this.saveVersion(actor, id, tr("Enregistrement automatique"), row.seq);
    }
    const ids = [...touched.keys()];
    const rows = this.db
      .prepare(`SELECT * FROM canvas_nodes WHERE canvas_id = ? AND id IN (${ids.map(() => "?").join(",")})`)
      .all(id, ...ids) as unknown as NodeRow[];
    for (const fn of this.listeners) {
      try {
        fn(actor.workspaceId, id, actor.userId);
      } catch {
        // A listener never breaks a change.
      }
    }
    return { canvas: this.info(actor, id), nodes: rows.map(toNode), ...(steps ? { steps } : {}) };
  }

  // ---------- claims: an agent shows where it works before it starts ----------

  claim(
    actor: CanvasActor,
    id: string,
    input: { page: string; x: number; y: number; w: number; h: number; note?: string; minutes?: number },
  ): NodeOut {
    const busy = this.read(actor, id).nodes.filter((n) => n.type === "claim" && n.page === input.page);
    const box = { x: num(input.x), y: num(input.y), w: Math.max(40, num(input.w)), h: Math.max(40, num(input.h)) };
    for (const c of busy) {
      if (overlap(box, c as unknown as Box) && c.by_id !== actor.userId + (actor.agent ?? "")) {
        throw new CanvasError(409, `${String(c.by_name)} is already working on this area (${String(c.note ?? "")}). Pick free ground or wait.`);
      }
    }
    const minutes = Math.min(CANVAS_LIMITS.claimMinutesMax, Math.max(1, Math.round(Number(input.minutes) || 20)));
    const node: CanvasNode = {
      id: `claim_${randomUUID().slice(0, 8)}`,
      type: "claim",
      page: input.page,
      ...box,
      note: String(input.note ?? "").slice(0, 200),
      by_id: actor.userId + (actor.agent ?? ""),
      by_name: actor.agent ?? actor.userName,
      expires_at: new Date(this.now().getTime() + minutes * 60000).toISOString(),
    };
    const out = this.apply(actor, id, [{ op: "put", node }], { noAutoVersion: true });
    return out.nodes[0]!;
  }

  /** Frees a claimed area and saves a version of what was done there. */
  finishClaim(actor: CanvasActor, id: string, claimId: string, label?: string): VersionInfo | null {
    const node = this.read(actor, id).nodes.find((n) => n.id === claimId && n.type === "claim");
    if (node) this.apply(actor, id, [{ op: "del", id: claimId }], { noAutoVersion: true });
    const info = this.info(actor, id);
    const row = this.db.prepare("SELECT versioned_seq FROM canvases WHERE id = ?").get(id) as { versioned_seq: number };
    if (row.versioned_seq >= info.seq) return null;
    return this.saveVersion(actor, id, label?.trim() || tr`Après le travail de ${actor.agent ?? actor.userName}`);
  }

  // ---------- versions ----------

  saveVersion(actor: CanvasActor, id: string, label: string, atSeq?: number): VersionInfo {
    const { canvas, nodes } = this.read(actor, id);
    const kept = nodes.filter((n) => n.type !== "claim").map(strip);
    const last = this.db.prepare("SELECT MAX(n) AS n FROM canvas_versions WHERE canvas_id = ?").get(id) as { n: number | null };
    const n = (last.n ?? 0) + 1;
    const now = this.stamp();
    const seq = atSeq ?? canvas.seq;
    this.db
      .prepare("INSERT INTO canvas_versions (canvas_id, n, seq, label, snapshot, nodes, by_name, by_agent, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, n, seq, label.slice(0, 200) || `Version ${n}`, JSON.stringify(kept), kept.length, actor.userName, actor.agent, now);
    this.db.prepare("UPDATE canvases SET versioned_seq = ?, versioned_at = ? WHERE id = ?").run(canvas.seq, now, id);
    return { n, seq, label, by: { name: actor.userName, agent: actor.agent }, created_at: now, nodes: kept.length };
  }

  versions(actor: Pick<CanvasActor, "workspaceId">, id: string): VersionInfo[] {
    this.info(actor, id);
    const rows = this.db.prepare("SELECT n, seq, label, nodes, by_name, by_agent, created_at FROM canvas_versions WHERE canvas_id = ? ORDER BY n DESC").all(id) as unknown as {
      n: number;
      seq: number;
      label: string;
      nodes: number;
      by_name: string;
      by_agent: string | null;
      created_at: string;
    }[];
    return rows.map((r) => ({ n: r.n, seq: r.seq, label: r.label, by: { name: r.by_name, agent: r.by_agent }, created_at: r.created_at, nodes: r.nodes }));
  }

  version(actor: Pick<CanvasActor, "workspaceId">, id: string, n: number): { version: VersionInfo; nodes: CanvasNode[]; steps?: StepStates } {
    this.info(actor, id);
    const r = this.db.prepare("SELECT * FROM canvas_versions WHERE canvas_id = ? AND n = ?").get(id, n) as
      | { n: number; seq: number; label: string; snapshot: string; nodes: number; by_name: string; by_agent: string | null; created_at: string }
      | undefined;
    if (!r) throw new CanvasError(404, "Version not found.");
    const saved = JSON.parse(r.snapshot) as CanvasNode[];
    const nodes = isWorkflow(id) ? parts(saved) : saved;
    return {
      version: { n: r.n, seq: r.seq, label: r.label, by: { name: r.by_name, agent: r.by_agent }, created_at: r.created_at, nodes: r.nodes },
      nodes,
      ...(isWorkflow(id) ? { steps: stepStates(nodes) } : {}),
    };
  }

  /** Puts the canvas back as it was in version n. The current state is saved as a version first. */
  restore(actor: CanvasActor, id: string, n: number): CanvasOut {
    const { nodes: old } = this.version(actor, id, n);
    this.saveVersion(actor, id, tr`Avant le retour à la version ${n}`);
    const now = this.read(actor, id).nodes.filter((x) => x.type !== "claim");
    const keep = new Set(old.map((x) => x.id));
    const ops: Op[] = [
      // pages first, so the other nodes find them
      ...old.filter((x) => x.type === "page").map((node) => ({ op: "put" as const, node })),
      ...old.filter((x) => x.type !== "page" && x.type !== "arrow").map((node) => ({ op: "put" as const, node })),
      ...old.filter((x) => x.type === "arrow").map((node) => ({ op: "put" as const, node })),
      ...now.filter((x) => !keep.has(x.id) && x.type !== "page").map((x) => ({ op: "del" as const, id: x.id })),
      ...now.filter((x) => !keep.has(x.id) && x.type === "page").map((x) => ({ op: "del" as const, id: x.id })),
    ];
    // A workflow is checked as a whole: half of an old version could hold a loop.
    if (isWorkflow(id)) this.apply(actor, id, ops, { noAutoVersion: true, anyCount: true });
    else for (let i = 0; i < ops.length; i += CANVAS_LIMITS.opsPerCall) this.apply(actor, id, ops.slice(i, i + CANVAS_LIMITS.opsPerCall), { noAutoVersion: true });
    return this.read(actor, id);
  }

  // ---------- images put on a canvas ----------

  addFile(actor: Pick<CanvasActor, "workspaceId">, contentType: string, bytes: Uint8Array): { hash: string; name: string } {
    const type = contentType.split(";")[0]!.trim().toLowerCase();
    if (!IMAGE_TYPES.has(type)) throw new CanvasError(415, "Only images (PNG, JPEG, GIF, WebP, SVG) can be put on a canvas.");
    if (bytes.byteLength === 0) throw new CanvasError(400, "Empty file.");
    if (bytes.byteLength > CANVAS_LIMITS.fileBytes) throw new CanvasError(413, "Image too large (8 MB at most).");
    const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 40);
    this.db
      .prepare("INSERT OR IGNORE INTO canvas_files (hash, workspace_id, content_type, bytes, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(hash, actor.workspaceId, type, bytes, this.stamp());
    const ext = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/svg+xml": "svg" }[type];
    return { hash, name: `${hash}.${ext}` };
  }

  /** Notes that an image was pasted on this canvas. */
  usesFile(canvasId: string, hash: string): void {
    this.db.prepare("INSERT OR IGNORE INTO canvas_file_uses (hash, canvas_id) VALUES (?, ?)").run(hash, canvasId);
  }

  /** The canvases that hold an image: pasted there, on the board now, or in a saved version. */
  fileCanvases(workspaceId: string, hash: string): string[] {
    const rows = this.db
      .prepare(
        `SELECT id FROM canvases WHERE workspace_id = ? AND (
           id IN (SELECT canvas_id FROM canvas_file_uses WHERE hash = ?)
           OR id IN (SELECT canvas_id FROM canvas_nodes WHERE instr(data, ?) > 0)
           OR id IN (SELECT canvas_id FROM canvas_versions WHERE instr(snapshot, ?) > 0))`,
      )
      .all(workspaceId, hash, hash, hash) as { id: string }[];
    return rows.map((r) => r.id);
  }

  file(workspaceId: string, hash: string): { contentType: string; bytes: Uint8Array } | null {
    const r = this.db.prepare("SELECT content_type, bytes FROM canvas_files WHERE hash = ? AND workspace_id = ?").get(hash, workspaceId) as
      | { content_type: string; bytes: Uint8Array }
      | undefined;
    return r ? { contentType: r.content_type, bytes: r.bytes } : null;
  }
}

// ---------- helpers ----------

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n * 10) / 10 : 0;
}

function overlap(a: Box, b: Box): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

function cleanTitle(v: unknown): string {
  return String(v ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, CANVAS_LIMITS.titleChars);
}

function publicInfo(r: CanvasRow): CanvasInfo {
  return { id: r.id, workspace_id: r.workspace_id, title: r.title, seq: r.seq, created_by: r.created_by, created_at: r.created_at, updated_at: r.updated_at };
}

function toNode(r: NodeRow): NodeOut {
  const base = r.deleted ? { id: r.id, type: r.type as NodeType, page: r.page_id } : (JSON.parse(r.data) as CanvasNode);
  return {
    ...base,
    seq: r.seq,
    updated_by: { id: r.by_id, name: r.by_name, agent: r.by_agent },
    updated_at: r.updated_at,
    ...(r.deleted ? { deleted: true as const } : {}),
  };
}

function strip(n: NodeOut | CanvasNode): CanvasNode {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(n)) if (!RESERVED.has(k)) out[k] = v;
  return out as CanvasNode;
}

function expired(n: NodeOut, now: number): boolean {
  return n.type === "claim" && typeof n.expires_at === "string" && Date.parse(n.expires_at) < now;
}

/** Checks a node and keeps only what may be stored. Numbers are rounded, strings bounded. */
function validNode(input: unknown): CanvasNode {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new CanvasError(400, "A node is an object {id, type, page, ...}.");
  const n = input as Record<string, unknown>;
  const id = String(n.id ?? "");
  if (!CANVAS_LIMITS.idPattern.test(id)) throw new CanvasError(400, `Node id "${id}" is not valid (letters, digits, _ and -, at most 64).`);
  const type = String(n.type ?? "") as NodeType;
  if (!(NODE_TYPES as readonly string[]).includes(type)) throw new CanvasError(400, `Node type "${type}" is unknown. Types: ${NODE_TYPES.join(", ")}.`);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(n)) {
    if (RESERVED.has(k) || v === undefined) continue;
    out[k] = typeof v === "number" ? (Number.isFinite(v) ? Math.round(v * 10) / 10 : 0) : v;
  }
  out.id = id;
  out.type = type;
  out.page = type === "page" ? null : n.page == null ? null : String(n.page);
  if (type !== "page" && type !== "arrow") for (const k of ["x", "y"]) out[k] = num(out[k]);
  if (type === "page") out.name = cleanTitle(out.name) || "Page";
  const wrong = type === "step" ? wrongStep(out as CanvasNode) : null;
  if (wrong) throw new CanvasError(400, wrong);
  if (JSON.stringify(out).length > CANVAS_LIMITS.nodeBytes) throw new CanvasError(413, `Node ${id} is too large (64 KB at most). Put images as files, not inside the node.`);
  return out as CanvasNode;
}
