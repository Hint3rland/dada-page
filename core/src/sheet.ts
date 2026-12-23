import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { live, tr, withLang } from "./lang/index.ts";

/**
 * Dada Sheet: a table shared by a team and its agents, where each column has a type and cells
 * hold chips (people, agents, tags, status, dates, links to other Dada items).
 *
 * A sheet is a set of items: columns, rows, views (table, kanban, timeline) and comments on cells.
 * Rows keep their cells in `cells: {columnId: value}`; one cell can be changed alone (op "cell"),
 * so two people editing two cells of the same row never overwrite each other.
 *
 * Tags live outside sheets, in team lists ("Départements", "Lieux", "Statut", "Contacts"…).
 * A list belongs to the team, or to a project (folder) and then shows in every sheet under it.
 * Cells hold tag ids, so renaming a tag renames it everywhere.
 *
 * Live: like the Canvas, every change gets a growing sequence number per sheet, and tags get one
 * per team; the browser asks "what changed since N" every second or two.
 * Versions: a snapshot of columns, rows and views, saved on demand, when an agent says it is done,
 * and on the first change after an hour without a version.
 */

export const ITEM_TYPES = ["column", "row", "view", "comment"] as const;
export type SheetItemType = (typeof ITEM_TYPES)[number];
export const COLUMN_KINDS = ["text", "number", "status", "tags", "people", "date", "link", "check"] as const;
export type ColumnKind = (typeof COLUMN_KINDS)[number];
export const LAYOUTS = ["table", "kanban", "timeline"] as const;
export const LIST_KINDS = ["tag", "status", "contacts"] as const;
export type ListKind = (typeof LIST_KINDS)[number];
export const TAG_COLORS = ["gray", "brown", "orange", "yellow", "green", "blue", "purple", "pink", "red"] as const;

export const SHEET_LIMITS = {
  idPattern: /^[A-Za-z0-9_\-]{1,64}$/,
  itemBytes: 64 * 1024,
  rows: 10000,
  columns: 100,
  views: 30,
  opsPerCall: 1000,
  titleChars: 200,
  textChars: 10000,
  chipsPerCell: 50,
  autoVersionMs: 60 * 60 * 1000,
};

export class SheetError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface SheetActor {
  userId: string;
  userName: string;
  workspaceId: string;
  agent: string | null;
}

export interface SheetItem {
  id: string;
  type: SheetItemType;
  [field: string]: unknown;
}

export interface ItemOut extends SheetItem {
  seq: number;
  updated_by: { id: string; name: string; agent: string | null };
  updated_at: string;
  deleted?: true;
}

export interface SheetInfo {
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
  rows: number;
}

export interface TagList {
  id: string;
  workspace_id: string;
  folder_id: string | null;
  name: string;
  kind: ListKind;
  seq: number;
  deleted?: true;
}

export interface Tag {
  id: string;
  list_id: string;
  name: string;
  color: string;
  /** Extra fields, for a contact: role, email, phone. */
  fields: Record<string, string>;
  order: number;
  seq: number;
  deleted?: true;
}

export type Op =
  | { op: "put"; item: SheetItem }
  | { op: "patch"; id: string; set: Record<string, unknown> }
  | { op: "cell"; row: string; col: string; value: unknown }
  | { op: "del"; id: string };

const SCHEMA = `
CREATE TABLE IF NOT EXISTS sheets (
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
CREATE TABLE IF NOT EXISTS sheet_items (
  sheet_id TEXT NOT NULL,
  id TEXT NOT NULL,
  type TEXT NOT NULL,
  data TEXT NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0,
  seq INTEGER NOT NULL,
  by_id TEXT NOT NULL,
  by_name TEXT NOT NULL,
  by_agent TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (sheet_id, id)
);
CREATE INDEX IF NOT EXISTS sheet_items_seq ON sheet_items (sheet_id, seq);
CREATE TABLE IF NOT EXISTS sheet_versions (
  sheet_id TEXT NOT NULL,
  n INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  label TEXT NOT NULL,
  snapshot TEXT NOT NULL,
  rows INTEGER NOT NULL,
  by_name TEXT NOT NULL,
  by_agent TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (sheet_id, n)
);
CREATE TABLE IF NOT EXISTS tag_seq (
  workspace_id TEXT PRIMARY KEY,
  seq INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS tag_lists (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  folder_id TEXT,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0,
  seq INTEGER NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS tag_lists_ws ON tag_lists (workspace_id);
CREATE TABLE IF NOT EXISTS tags (
  id TEXT PRIMARY KEY,
  list_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  name TEXT NOT NULL,
  color TEXT NOT NULL,
  fields TEXT NOT NULL DEFAULT '{}',
  ord INTEGER NOT NULL DEFAULT 0,
  deleted INTEGER NOT NULL DEFAULT 0,
  seq INTEGER NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS tags_list ON tags (list_id);
CREATE INDEX IF NOT EXISTS tags_ws_seq ON tags (workspace_id, seq);
`;

interface ItemRow {
  sheet_id: string;
  id: string;
  type: string;
  data: string;
  deleted: number;
  seq: number;
  by_id: string;
  by_name: string;
  by_agent: string | null;
  updated_at: string;
}
interface SheetRow extends SheetInfo {
  versioned_seq: number;
  versioned_at: string | null;
}
interface ListRow {
  id: string;
  workspace_id: string;
  folder_id: string | null;
  name: string;
  kind: string;
  deleted: number;
  seq: number;
}
interface TagRow {
  id: string;
  list_id: string;
  name: string;
  color: string;
  fields: string;
  ord: number;
  deleted: number;
  seq: number;
}

const RESERVED = new Set(["seq", "updated_by", "updated_at", "deleted"]);
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const PERSON_REF = /^(u|a|t):[A-Za-z0-9_\-]{1,80}$/;

/** Statuses every team starts with. */
const DEFAULT_STATUS: [string, string][] = live([
  ["À faire", "gray"],
  ["En cours", "blue"],
  ["En attente", "yellow"],
  ["Fait", "green"],
]);
/** The names Dada Page ships (statuses here and in Médias, columns, views): what was made in one language is also found with the names of the other. */
const SHIPPED = ["Nom", "Statut", "Qui", "Début", "Fin", "Tableau", "Frise", "À faire", "En cours", "En attente", "Fait", "Brouillon", "Référence", "Sélection", "Validé", "Livré"];
export const bothNames = (name: string): string[] => {
  const pair = SHIPPED.map((fr) => [norm(fr), norm(withLang("en", () => tr(fr)))]).find((p) => p.includes(norm(name)));
  return [norm(name), ...(pair ?? [])];
};

const shortId = (p: string) => `${p}${randomUUID().replace(/-/g, "").slice(0, 12)}`;

export class Sheets {
  constructor(
    readonly db: DatabaseSync,
    private readonly now: () => Date = () => new Date(),
  ) {
    db.exec(SCHEMA);
  }

  private stamp(): string {
    return this.now().toISOString();
  }

  // ---------- sheets ----------

  /**
   * A new sheet with a useful start: Nom, Statut, Qui, Début, Fin, three empty rows,
   * and the three views (Tableau, Kanban by status, Frise by person).
   */
  create(actor: SheetActor, input: { title?: string; columns?: { name: string; kind: ColumnKind; list?: string }[] }): { sheet: SheetInfo; items: ItemOut[] } {
    const title = clean(input.title) || tr("Sheet sans titre");
    const id = `sht_${randomUUID().replace(/-/g, "").slice(0, 20)}`;
    const now = this.stamp();
    this.db
      .prepare("INSERT INTO sheets (id, workspace_id, title, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(id, actor.workspaceId, title, actor.userId, now, now);
    const status = this.statusList(actor);
    const items: SheetItem[] = [];
    if (input.columns?.length) {
      input.columns.forEach((c, i) => {
        const col: SheetItem = { id: `c${i + 1}`, type: "column", name: clean(c.name) || tr`Colonne ${i + 1}`, kind: c.kind, order: i + 1 };
        if (c.kind === "status") col.list = c.list ?? status.id;
        if (c.kind === "tags") {
          if (!c.list) throw new SheetError(400, `Column "${String(col.name)}" (tags) needs a list.`);
          col.list = c.list;
        }
        items.push(col);
      });
    } else {
      items.push(
        { id: "name", type: "column", name: tr("Nom"), kind: "text", order: 1, width: 260 },
        { id: "status", type: "column", name: tr("Statut"), kind: "status", list: status.id, order: 2 },
        { id: "who", type: "column", name: tr("Qui"), kind: "people", order: 3 },
        { id: "start", type: "column", name: tr("Début"), kind: "date", order: 4 },
        { id: "end", type: "column", name: tr("Fin"), kind: "date", order: 5 },
      );
    }
    for (let i = 1; i <= (input.columns?.length ? 0 : 3); i++) items.push({ id: `r${i}`, type: "row", order: i, cells: {} });
    const cols = items.filter((x) => x.type === "column");
    const statusCol = cols.find((c) => c.kind === "status");
    const peopleCol = cols.find((c) => c.kind === "people");
    const dates = cols.filter((c) => c.kind === "date");
    items.push({ id: "v_table", type: "view", name: tr("Tableau"), layout: "table", order: 1 });
    items.push({ id: "v_kanban", type: "view", name: "Kanban", layout: "kanban", order: 2, ...(statusCol ? { group: statusCol.id } : {}) });
    if (dates.length) {
      items.push({
        id: "v_timeline",
        type: "view",
        name: tr("Frise"),
        layout: "timeline",
        order: 3,
        start: dates[0]!.id,
        end: (dates[1] ?? dates[0])!.id,
        ...(peopleCol ? { group: peopleCol.id } : {}),
      });
    }
    this.apply(actor, id, items.map((item) => ({ op: "put" as const, item })), { noAutoVersion: true });
    return this.read(actor, id);
  }

  info(actor: Pick<SheetActor, "workspaceId">, id: string): SheetInfo {
    const row = this.db.prepare("SELECT * FROM sheets WHERE id = ? AND workspace_id = ?").get(id, actor.workspaceId) as SheetRow | undefined;
    if (!row) throw new SheetError(404, "Sheet not found.");
    return publicInfo(row);
  }

  rename(actor: SheetActor, id: string, title: string): SheetInfo {
    this.info(actor, id);
    const t = clean(title);
    if (!t) throw new SheetError(400, "A title is needed.");
    this.db.prepare("UPDATE sheets SET title = ?, updated_at = ? WHERE id = ?").run(t, this.stamp(), id);
    return this.info(actor, id);
  }

  read(actor: Pick<SheetActor, "workspaceId">, id: string): { sheet: SheetInfo; items: ItemOut[] } {
    const sheet = this.info(actor, id);
    const rows = this.db.prepare("SELECT * FROM sheet_items WHERE sheet_id = ? AND deleted = 0 ORDER BY seq").all(id) as unknown as ItemRow[];
    return { sheet, items: rows.map(toItem) };
  }

  changes(actor: Pick<SheetActor, "workspaceId">, id: string, since: number): { sheet: SheetInfo; items: ItemOut[] } {
    const sheet = this.info(actor, id);
    const rows = this.db.prepare("SELECT * FROM sheet_items WHERE sheet_id = ? AND seq > ? ORDER BY seq").all(id, since) as unknown as ItemRow[];
    return { sheet, items: rows.map(toItem) };
  }

  /** Applies changes all at once (or none) and returns the items as they now stand. */
  apply(actor: SheetActor, id: string, ops: Op[], opts: { noAutoVersion?: boolean } = {}): { sheet: SheetInfo; items: ItemOut[] } {
    const row = this.db.prepare("SELECT * FROM sheets WHERE id = ? AND workspace_id = ?").get(id, actor.workspaceId) as SheetRow | undefined;
    if (!row) throw new SheetError(404, "Sheet not found.");
    if (!Array.isArray(ops) || ops.length === 0) throw new SheetError(400, "No change sent.");
    if (ops.length > SHEET_LIMITS.opsPerCall) throw new SheetError(400, `At most ${SHEET_LIMITS.opsPerCall} changes at once.`);

    const current = new Map<string, SheetItem>();
    for (const r of this.db.prepare("SELECT * FROM sheet_items WHERE sheet_id = ? AND deleted = 0").all(id) as unknown as ItemRow[]) current.set(r.id, strip(toItem(r)));
    const touched = new Map<string, SheetItem | null>();
    const get = (iid: string) => (touched.has(iid) ? touched.get(iid) ?? null : current.get(iid) ?? null);
    const column = (cid: string) => {
      const c = get(cid);
      return c && c.type === "column" ? c : null;
    };

    for (const raw of ops) {
      const op = raw as Op;
      if (op?.op === "put") {
        const item = validItem(op.item);
        const before = get(item.id);
        if (before && before.type !== item.type) throw new SheetError(400, `Item ${item.id} is a ${before.type}; it cannot become a ${item.type}.`);
        touched.set(item.id, item);
      } else if (op?.op === "patch") {
        const before = get(String(op.id));
        if (!before) throw new SheetError(404, `No item ${String(op.id)} in this sheet.`);
        if (!op.set || typeof op.set !== "object") throw new SheetError(400, "patch needs set: {field: value}.");
        const next: Record<string, unknown> = { ...before };
        for (const [k, v] of Object.entries(op.set)) {
          if (k === "id" || k === "type" || RESERVED.has(k)) continue;
          if (v === null) delete next[k];
          else next[k] = v;
        }
        touched.set(before.id, validItem(next));
      } else if (op?.op === "cell") {
        const r = get(String(op.row));
        if (!r || r.type !== "row") throw new SheetError(404, `No row ${String(op.row)} in this sheet.`);
        const c = get(String(op.col));
        if (!c || c.type !== "column") throw new SheetError(404, `No column ${String(op.col)} in this sheet.`);
        const cells = { ...((r.cells as Record<string, unknown>) ?? {}) };
        if (op.value === null || op.value === undefined || op.value === "" || (Array.isArray(op.value) && !op.value.length)) delete cells[String(op.col)];
        else cells[String(op.col)] = op.value;
        touched.set(r.id, validItem({ ...r, cells }));
      } else if (op?.op === "del") {
        const before = get(String(op.id));
        if (before) touched.set(before.id, null);
        // comments on a deleted row go with it
        if (before?.type === "row") for (const c of [...current.values(), ...touched.values()]) if (c && c.type === "comment" && c.row === before.id) touched.set(c.id, null);
      } else {
        throw new SheetError(400, 'Each change is {op:"put", item}, {op:"patch", id, set}, {op:"cell", row, col, value} or {op:"del", id}.');
      }
    }

    // Checks on the result: counts, and each touched cell against its column's type.
    const after = new Map(current);
    for (const [k, v] of touched) v ? after.set(k, v) : after.delete(k);
    const count = (t: SheetItemType) => [...after.values()].filter((x) => x.type === t).length;
    if (count("row") > SHEET_LIMITS.rows) throw new SheetError(400, `At most ${SHEET_LIMITS.rows} rows in a sheet.`);
    if (count("column") > SHEET_LIMITS.columns) throw new SheetError(400, `At most ${SHEET_LIMITS.columns} columns.`);
    if (count("view") > SHEET_LIMITS.views) throw new SheetError(400, `At most ${SHEET_LIMITS.views} views.`);
    if (count("column") === 0) throw new SheetError(400, "A sheet keeps at least one column.");
    for (const [iid, item] of touched) {
      if (!item) continue;
      if (item.type === "column") {
        if ((item.kind === "status" || item.kind === "tags") && !this.listExists(actor.workspaceId, String(item.list ?? ""))) {
          throw new SheetError(400, `Column ${iid} (${String(item.kind)}) needs a list of this team (list: ${String(item.list ?? "none")}).`);
        }
      }
      if (item.type === "row") {
        const cells = (item.cells ?? {}) as Record<string, unknown>;
        for (const [cid, v] of Object.entries(cells)) {
          const col = after.get(cid);
          if (!col || col.type !== "column") continue; // a deleted column: the value waits, unseen
          cells[cid] = cellValue(col, v, iid);
        }
      }
      if (item.type === "comment") {
        const r = after.get(String(item.row ?? ""));
        if (!r || r.type !== "row") throw new SheetError(400, `Comment ${iid} must sit on a row of this sheet.`);
        if (item.col && !column(String(item.col)) && !after.has(String(item.col))) throw new SheetError(400, `Comment ${iid}: no column ${String(item.col)}.`);
      }
      if (JSON.stringify(item).length > SHEET_LIMITS.itemBytes) throw new SheetError(413, `Item ${iid} is too large (64 KB at most).`);
    }

    const now = this.stamp();
    let seq = row.seq;
    const put = this.db.prepare(
      `INSERT INTO sheet_items (sheet_id, id, type, data, deleted, seq, by_id, by_name, by_agent, updated_at)
       VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, ?)
       ON CONFLICT (sheet_id, id) DO UPDATE SET type = excluded.type, data = excluded.data, deleted = 0, seq = excluded.seq,
         by_id = excluded.by_id, by_name = excluded.by_name, by_agent = excluded.by_agent, updated_at = excluded.updated_at`,
    );
    const del = this.db.prepare("UPDATE sheet_items SET deleted = 1, seq = ?, by_id = ?, by_name = ?, by_agent = ?, updated_at = ? WHERE sheet_id = ? AND id = ?");
    this.db.exec("BEGIN");
    try {
      for (const [iid, item] of touched) {
        seq++;
        if (item) put.run(id, iid, item.type, JSON.stringify(item), seq, actor.userId, actor.userName, actor.agent, now);
        else del.run(seq, actor.userId, actor.userName, actor.agent, now, id, iid);
      }
      this.db.prepare("UPDATE sheets SET seq = ?, updated_at = ? WHERE id = ?").run(seq, now, id);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    if (!opts.noAutoVersion && row.versioned_seq < row.seq) {
      const last = row.versioned_at ? Date.parse(row.versioned_at) : Date.parse(row.created_at);
      if (this.now().getTime() - last >= SHEET_LIMITS.autoVersionMs) this.saveVersion(actor, id, tr("Enregistrement automatique"), row.seq);
    }
    const ids = [...touched.keys()];
    const out = this.db
      .prepare(`SELECT * FROM sheet_items WHERE sheet_id = ? AND id IN (${ids.map(() => "?").join(",")})`)
      .all(id, ...ids) as unknown as ItemRow[];
    return { sheet: this.info(actor, id), items: out.map(toItem) };
  }

  /** Every row of the team's sheets that holds this tag (or person ref), for "where is it used". */
  uses(workspaceId: string, value: string): { sheet_id: string; title: string; row: string; name: string }[] {
    const rows = this.db
      .prepare(
        `SELECT i.sheet_id, i.id, i.data, s.title FROM sheet_items i JOIN sheets s ON s.id = i.sheet_id
         WHERE s.workspace_id = ? AND i.type = 'row' AND i.deleted = 0 AND instr(i.data, ?) > 0 LIMIT 500`,
      )
      .all(workspaceId, JSON.stringify(value)) as { sheet_id: string; id: string; data: string; title: string }[];
    const out: { sheet_id: string; title: string; row: string; name: string }[] = [];
    for (const r of rows) {
      const item = JSON.parse(r.data) as SheetItem;
      const cells = (item.cells ?? {}) as Record<string, unknown>;
      if (!Object.values(cells).some((v) => Array.isArray(v) && v.includes(value))) continue;
      const first = Object.values(cells).find((v) => typeof v === "string") as string | undefined;
      out.push({ sheet_id: r.sheet_id, title: r.title, row: r.id, name: first ?? "" });
    }
    return out;
  }

  // ---------- versions ----------

  saveVersion(actor: SheetActor, id: string, label: string, atSeq?: number): VersionInfo {
    const { sheet, items } = this.read(actor, id);
    const kept = items.filter((x) => x.type !== "comment").map(strip);
    const last = this.db.prepare("SELECT MAX(n) AS n FROM sheet_versions WHERE sheet_id = ?").get(id) as { n: number | null };
    const n = (last.n ?? 0) + 1;
    const now = this.stamp();
    const rows = kept.filter((x) => x.type === "row").length;
    this.db
      .prepare("INSERT INTO sheet_versions (sheet_id, n, seq, label, snapshot, rows, by_name, by_agent, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, n, atSeq ?? sheet.seq, label.slice(0, 200) || `Version ${n}`, JSON.stringify(kept), rows, actor.userName, actor.agent, now);
    this.db.prepare("UPDATE sheets SET versioned_seq = ?, versioned_at = ? WHERE id = ?").run(sheet.seq, now, id);
    return { n, seq: atSeq ?? sheet.seq, label, by: { name: actor.userName, agent: actor.agent }, created_at: now, rows };
  }

  /** Saves a version if anything changed since the last one (an agent says it is done). */
  versionIfChanged(actor: SheetActor, id: string, label: string): VersionInfo | null {
    const r = this.db.prepare("SELECT seq, versioned_seq FROM sheets WHERE id = ? AND workspace_id = ?").get(id, actor.workspaceId) as { seq: number; versioned_seq: number } | undefined;
    if (!r) throw new SheetError(404, "Sheet not found.");
    return r.versioned_seq < r.seq ? this.saveVersion(actor, id, label) : null;
  }

  versions(actor: Pick<SheetActor, "workspaceId">, id: string): VersionInfo[] {
    this.info(actor, id);
    const rows = this.db.prepare("SELECT n, seq, label, rows, by_name, by_agent, created_at FROM sheet_versions WHERE sheet_id = ? ORDER BY n DESC").all(id) as unknown as {
      n: number;
      seq: number;
      label: string;
      rows: number;
      by_name: string;
      by_agent: string | null;
      created_at: string;
    }[];
    return rows.map((r) => ({ n: r.n, seq: r.seq, label: r.label, by: { name: r.by_name, agent: r.by_agent }, created_at: r.created_at, rows: r.rows }));
  }

  version(actor: Pick<SheetActor, "workspaceId">, id: string, n: number): { version: VersionInfo; items: SheetItem[] } {
    this.info(actor, id);
    const r = this.db.prepare("SELECT * FROM sheet_versions WHERE sheet_id = ? AND n = ?").get(id, n) as
      | { n: number; seq: number; label: string; snapshot: string; rows: number; by_name: string; by_agent: string | null; created_at: string }
      | undefined;
    if (!r) throw new SheetError(404, "Version not found.");
    return {
      version: { n: r.n, seq: r.seq, label: r.label, by: { name: r.by_name, agent: r.by_agent }, created_at: r.created_at, rows: r.rows },
      items: JSON.parse(r.snapshot) as SheetItem[],
    };
  }

  /** Puts the sheet back as it was in version n (comments stay). The current state is saved first. */
  restore(actor: SheetActor, id: string, n: number): { sheet: SheetInfo; items: ItemOut[] } {
    const { items: old } = this.version(actor, id, n);
    this.saveVersion(actor, id, tr`Avant le retour à la version ${n}`);
    const now = this.read(actor, id).items.filter((x) => x.type !== "comment");
    const keep = new Set(old.map((x) => x.id));
    const ops: Op[] = [
      ...old.filter((x) => x.type === "column").map((item) => ({ op: "put" as const, item })),
      ...old.filter((x) => x.type !== "column").map((item) => ({ op: "put" as const, item })),
      ...now.filter((x) => !keep.has(x.id) && x.type !== "column").map((x) => ({ op: "del" as const, id: x.id })),
      ...now.filter((x) => !keep.has(x.id) && x.type === "column").map((x) => ({ op: "del" as const, id: x.id })),
    ];
    for (let i = 0; i < ops.length; i += SHEET_LIMITS.opsPerCall) this.apply(actor, id, ops.slice(i, i + SHEET_LIMITS.opsPerCall), { noAutoVersion: true });
    return this.read(actor, id);
  }

  // ---------- team lists and tags ----------

  private nextTagSeq(workspaceId: string): number {
    const r = this.db
      .prepare("INSERT INTO tag_seq (workspace_id, seq) VALUES (?, 1) ON CONFLICT (workspace_id) DO UPDATE SET seq = seq + 1 RETURNING seq")
      .get(workspaceId) as { seq: number };
    return r.seq;
  }

  tagSeq(workspaceId: string): number {
    return (this.db.prepare("SELECT seq FROM tag_seq WHERE workspace_id = ?").get(workspaceId) as { seq: number } | undefined)?.seq ?? 0;
  }

  private listExists(workspaceId: string, listId: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM tag_lists WHERE id = ? AND workspace_id = ? AND deleted = 0").get(listId, workspaceId);
  }

  list(workspaceId: string, listId: string): TagList | null {
    const r = this.db.prepare("SELECT * FROM tag_lists WHERE id = ? AND workspace_id = ?").get(listId, workspaceId) as ListRow | undefined;
    return r && !r.deleted ? toList(r) : null;
  }

  /** The team's status list, made on first use with the four usual statuses. */
  statusList(actor: SheetActor): TagList {
    const r = this.db.prepare("SELECT * FROM tag_lists WHERE workspace_id = ? AND kind = 'status' AND folder_id IS NULL AND deleted = 0 ORDER BY created_at LIMIT 1").get(actor.workspaceId) as
      | ListRow
      | undefined;
    if (r) return toList(r);
    const list = this.createList(actor, { name: tr("Statut"), kind: "status" });
    DEFAULT_STATUS.forEach(([name, color]) => this.saveTag(actor, list.id, { name, color }));
    return list;
  }

  /** The team's contacts (people outside Dada), made on first use. */
  contactsList(actor: SheetActor): TagList {
    const r = this.db.prepare("SELECT * FROM tag_lists WHERE workspace_id = ? AND kind = 'contacts' AND deleted = 0 ORDER BY created_at LIMIT 1").get(actor.workspaceId) as
      | ListRow
      | undefined;
    return r ? toList(r) : this.createList(actor, { name: "Contacts", kind: "contacts" });
  }

  createList(actor: SheetActor, input: { name: string; kind?: string; folder_id?: string | null }): TagList {
    const name = clean(input.name);
    if (!name) throw new SheetError(400, "A list needs a name.");
    const kind = (LIST_KINDS as readonly string[]).includes(String(input.kind ?? "tag")) ? (String(input.kind ?? "tag") as ListKind) : "tag";
    const id = shortId("lst_");
    this.db
      .prepare("INSERT INTO tag_lists (id, workspace_id, folder_id, name, kind, seq, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, actor.workspaceId, input.folder_id ?? null, name, kind, this.nextTagSeq(actor.workspaceId), actor.userId, this.stamp());
    return this.list(actor.workspaceId, id)!;
  }

  renameList(actor: SheetActor, listId: string, name: string): TagList {
    if (!this.list(actor.workspaceId, listId)) throw new SheetError(404, "List not found.");
    const n = clean(name);
    if (!n) throw new SheetError(400, "A list needs a name.");
    this.db.prepare("UPDATE tag_lists SET name = ?, seq = ? WHERE id = ?").run(n, this.nextTagSeq(actor.workspaceId), listId);
    return this.list(actor.workspaceId, listId)!;
  }

  deleteList(actor: SheetActor, listId: string): void {
    if (!this.list(actor.workspaceId, listId)) throw new SheetError(404, "List not found.");
    const inUse = this.db
      .prepare("SELECT 1 FROM sheet_items i JOIN sheets s ON s.id = i.sheet_id WHERE s.workspace_id = ? AND i.type = 'column' AND i.deleted = 0 AND instr(i.data, ?) > 0 LIMIT 1")
      .get(actor.workspaceId, JSON.stringify(listId));
    if (inUse) throw new SheetError(409, "This list is used by a column. Change or delete the column first.");
    this.db.prepare("UPDATE tag_lists SET deleted = 1, seq = ? WHERE id = ?").run(this.nextTagSeq(actor.workspaceId), listId);
  }

  /** Lists a sheet sees: the team's, and those of the projects (folders) above it. */
  lists(workspaceId: string, folderChain: string[]): { lists: TagList[]; tags: Tag[] } {
    const rows = this.db.prepare("SELECT * FROM tag_lists WHERE workspace_id = ? AND deleted = 0 ORDER BY created_at").all(workspaceId) as unknown as ListRow[];
    const chain = new Set(folderChain);
    const lists = rows.filter((l) => !l.folder_id || chain.has(l.folder_id)).map(toList);
    return { lists, tags: this.tagsOf(lists.map((l) => l.id)) };
  }

  /** Lists and tags changed after `since` in the team (deleted ones flagged). */
  listChanges(workspaceId: string, folderChain: string[], since: number): { lists: TagList[]; tags: Tag[]; seq: number } {
    const chain = new Set(folderChain);
    const lists = (this.db.prepare("SELECT * FROM tag_lists WHERE workspace_id = ? AND seq > ?").all(workspaceId, since) as unknown as ListRow[])
      .filter((l) => !l.folder_id || chain.has(l.folder_id))
      .map(toList);
    // Only the tags of the lists this sheet sees (a deleted list counts, so its tags go away too).
    const sees = new Set((this.db.prepare("SELECT id, folder_id FROM tag_lists WHERE workspace_id = ?").all(workspaceId) as { id: string; folder_id: string | null }[]).filter((l) => !l.folder_id || chain.has(l.folder_id)).map((l) => l.id));
    const tags = (this.db.prepare("SELECT * FROM tags WHERE workspace_id = ? AND seq > ? ORDER BY seq").all(workspaceId, since) as unknown as TagRow[]).filter((t) => sees.has(t.list_id)).map(toTag);
    return { lists, tags, seq: this.tagSeq(workspaceId) };
  }

  private tagsOf(listIds: string[]): Tag[] {
    if (!listIds.length) return [];
    const rows = this.db
      .prepare(`SELECT * FROM tags WHERE deleted = 0 AND list_id IN (${listIds.map(() => "?").join(",")}) ORDER BY ord, rowid`)
      .all(...listIds) as unknown as TagRow[];
    return rows.map(toTag);
  }

  tag(workspaceId: string, tagId: string): Tag | null {
    const r = this.db.prepare("SELECT * FROM tags WHERE id = ? AND workspace_id = ?").get(tagId, workspaceId) as TagRow | undefined;
    return r && !r.deleted ? toTag(r) : null;
  }

  /** Adds a tag to a list, or changes one (with tag_id). A name already in the list returns that tag. */
  saveTag(actor: SheetActor, listId: string, input: { tag_id?: string; name?: string; color?: string; fields?: Record<string, unknown> }): Tag {
    const list = this.list(actor.workspaceId, listId);
    if (!list) throw new SheetError(404, "List not found.");
    const seq = this.nextTagSeq(actor.workspaceId);
    const now = this.stamp();
    const fields = cleanFields(input.fields);
    if (input.tag_id) {
      const t = this.tag(actor.workspaceId, input.tag_id);
      if (!t || t.list_id !== listId) throw new SheetError(404, "Tag not found in this list.");
      const name = input.name !== undefined ? clean(input.name) : t.name;
      if (!name) throw new SheetError(400, "A tag needs a name.");
      const color = input.color && (TAG_COLORS as readonly string[]).includes(input.color) ? input.color : t.color;
      this.db
        .prepare("UPDATE tags SET name = ?, color = ?, fields = ?, seq = ?, updated_at = ? WHERE id = ?")
        .run(name, color, JSON.stringify(input.fields ? { ...t.fields, ...fields } : t.fields), seq, now, t.id);
      return this.tag(actor.workspaceId, t.id)!;
    }
    const name = clean(input.name);
    if (!name) throw new SheetError(400, "A tag needs a name.");
    const same = this.findTag(listId, name);
    if (same) return same;
    const count = (this.db.prepare("SELECT COUNT(*) AS n FROM tags WHERE list_id = ?").get(listId) as { n: number }).n;
    if (count >= 1000) throw new SheetError(400, "At most 1000 tags in a list.");
    const color = input.color && (TAG_COLORS as readonly string[]).includes(input.color) ? input.color : TAG_COLORS[(count + 4) % TAG_COLORS.length]!;
    const id = shortId("tag_");
    this.db
      .prepare("INSERT INTO tags (id, list_id, workspace_id, name, color, fields, ord, seq, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, listId, actor.workspaceId, name, color, JSON.stringify(fields), count + 1, seq, now);
    return this.tag(actor.workspaceId, id)!;
  }

  deleteTag(actor: SheetActor, tagId: string): void {
    const t = this.tag(actor.workspaceId, tagId);
    if (!t) throw new SheetError(404, "Tag not found.");
    this.db.prepare("UPDATE tags SET deleted = 1, seq = ?, updated_at = ? WHERE id = ?").run(this.nextTagSeq(actor.workspaceId), this.stamp(), tagId);
  }

  findTag(listId: string, name: string): Tag | null {
    const want = bothNames(name);
    const rows = this.db.prepare("SELECT * FROM tags WHERE list_id = ? AND deleted = 0").all(listId) as unknown as TagRow[];
    const r = want.map((w) => rows.find((t) => norm(t.name) === w)).find(Boolean);
    return r ? toTag(r) : null;
  }
}

// ---------- helpers ----------

export function norm(s: unknown): string {
  return String(s ?? "")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function clean(v: unknown): string {
  return String(v ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, SHEET_LIMITS.titleChars);
}

function cleanFields(v: unknown): Record<string, string> {
  if (!v || typeof v !== "object") return {};
  const out: Record<string, string> = {};
  for (const [k, val] of Object.entries(v as Record<string, unknown>).slice(0, 20)) {
    if (/^[a-z_]{1,30}$/.test(k) && val != null) out[k] = String(val).slice(0, 300);
  }
  return out;
}

function publicInfo(r: SheetRow): SheetInfo {
  return { id: r.id, workspace_id: r.workspace_id, title: r.title, seq: r.seq, created_by: r.created_by, created_at: r.created_at, updated_at: r.updated_at };
}

function toItem(r: ItemRow): ItemOut {
  const base = r.deleted ? { id: r.id, type: r.type as SheetItemType } : (JSON.parse(r.data) as SheetItem);
  return {
    ...base,
    seq: r.seq,
    updated_by: { id: r.by_id, name: r.by_name, agent: r.by_agent },
    updated_at: r.updated_at,
    ...(r.deleted ? { deleted: true as const } : {}),
  };
}

function toList(r: ListRow): TagList {
  return { id: r.id, workspace_id: r.workspace_id, folder_id: r.folder_id, name: r.name, kind: r.kind as ListKind, seq: r.seq, ...(r.deleted ? { deleted: true as const } : {}) };
}

function toTag(r: TagRow): Tag {
  return {
    id: r.id,
    list_id: r.list_id,
    name: r.name,
    color: r.color,
    fields: JSON.parse(r.fields || "{}") as Record<string, string>,
    order: r.ord,
    seq: r.seq,
    ...(r.deleted ? { deleted: true as const } : {}),
  };
}

function strip(n: ItemOut | SheetItem): SheetItem {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(n)) if (!RESERVED.has(k)) out[k] = v;
  return out as SheetItem;
}

/** Checks an item and keeps only what may be stored. */
function validItem(input: unknown): SheetItem {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new SheetError(400, "An item is an object {id, type, ...}.");
  const n = input as Record<string, unknown>;
  const id = String(n.id ?? "");
  if (!SHEET_LIMITS.idPattern.test(id)) throw new SheetError(400, `Item id "${id}" is not valid (letters, digits, _ and -, at most 64).`);
  const type = String(n.type ?? "") as SheetItemType;
  if (!(ITEM_TYPES as readonly string[]).includes(type)) throw new SheetError(400, `Item type "${type}" is unknown. Types: ${ITEM_TYPES.join(", ")}.`);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(n)) if (!RESERVED.has(k) && v !== undefined) out[k] = v;
  out.id = id;
  out.type = type;
  if (typeof out.order !== "number" || !Number.isFinite(out.order)) out.order = 0;
  if (type === "column") {
    out.name = clean(out.name) || tr("Colonne");
    if (!(COLUMN_KINDS as readonly string[]).includes(String(out.kind))) throw new SheetError(400, `Column kind "${String(out.kind)}" is unknown. Kinds: ${COLUMN_KINDS.join(", ")}.`);
    if (out.kind !== "status" && out.kind !== "tags") delete out.list;
    if (out.width !== undefined) out.width = Math.max(60, Math.min(800, Math.round(Number(out.width) || 160)));
  }
  if (type === "row") {
    if (!out.cells || typeof out.cells !== "object" || Array.isArray(out.cells)) out.cells = {};
  }
  if (type === "view") {
    out.name = clean(out.name) || tr("Vue");
    if (!(LAYOUTS as readonly string[]).includes(String(out.layout))) throw new SheetError(400, `View layout "${String(out.layout)}" is unknown. Layouts: ${LAYOUTS.join(", ")}.`);
  }
  if (type === "comment") {
    if (!Array.isArray(out.thread)) out.thread = [];
  }
  return out as SheetItem;
}

/** A cell's value checked against its column's kind. */
function cellValue(col: SheetItem, v: unknown, rowId: string): unknown {
  const where = `Row ${rowId}, column "${String(col.name)}"`;
  const chips = (pattern?: RegExp) => {
    const arr = Array.isArray(v) ? v : [v];
    const out = [...new Set(arr.map((x) => String(x)))].filter((x) => x && (!pattern || pattern.test(x)));
    if (out.length !== arr.length && arr.some((x) => pattern && !pattern.test(String(x)))) throw new SheetError(400, `${where}: values must be ids (got ${JSON.stringify(v).slice(0, 80)}).`);
    if (out.length > SHEET_LIMITS.chipsPerCell) throw new SheetError(400, `${where}: at most ${SHEET_LIMITS.chipsPerCell} chips.`);
    return out;
  };
  switch (col.kind as ColumnKind) {
    case "text":
      return String(v).slice(0, SHEET_LIMITS.textChars);
    case "number": {
      const x = typeof v === "number" ? v : Number(String(v).replace(",", ".").replace(/\s/g, ""));
      if (!Number.isFinite(x)) throw new SheetError(400, `${where}: a number is expected.`);
      return x;
    }
    case "check":
      return v === true || v === "true" || v === 1;
    case "date": {
      const s = String(v).slice(0, 10);
      if (!DATE.test(s) || Number.isNaN(Date.parse(`${s}T00:00:00Z`))) throw new SheetError(400, `${where}: a date YYYY-MM-DD is expected.`);
      return s;
    }
    case "status":
      return chips(/^tag_[A-Za-z0-9]{6,40}$/).slice(0, 1);
    case "tags":
      return chips(/^tag_[A-Za-z0-9]{6,40}$/);
    case "people":
      return chips(PERSON_REF);
    case "link":
      return chips(/^[A-Za-z0-9_\-]{1,80}$/);
    default:
      return v;
  }
}
