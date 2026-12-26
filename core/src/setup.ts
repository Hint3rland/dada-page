import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { tr } from "./lang/index.ts";

/**
 * A project's setup: where its things live and what is reachable now.
 *
 * - Machines: computers that report in (the Mac app later, an agent with a shell today).
 * - Places: disks, folders and drives a project uses, each on a machine or online, with what they hold.
 *
 * Each report says "I am here, and this is what I see". A place is online when its last report said so
 * and its machine was heard from recently. When nothing reports, the page says when it last heard,
 * rather than guess. Opening the page asks machines to check again (they see it in their next report).
 */

/** A machine heard from within this time counts as present. */
export const PRESENT_MS = 2 * 60_000;

export const PLACE_KINDS = ["disk", "folder", "drive", "server", "other"] as const;
export type PlaceKind = (typeof PLACE_KINDS)[number];

export interface Machine {
  id: string;
  name: string;
  app: string | null;
  last_seen_at: string;
  reported_by_name: string | null;
  present: boolean;
}

/** The app name the check script sends (setup-check.ts). */
export const CHECK_APP = "dada-check";

export interface Place {
  id: string;
  project_id: string;
  key: string;
  name: string;
  kind: PlaceKind;
  machine_id: string | null;
  machine_name: string | null;
  path: string | null;
  holds: string | null;
  online: boolean;
  /** What the last report said, before checking the machine is still there. */
  reported_online: boolean;
  last_seen_at: string | null;
  last_online_at: string | null;
  /** Why it is not reachable, in one sentence, when it is not. */
  why: string | null;
  /** Its machine went quiet, but nothing checks it on its own there: we only don't know. */
  stale: boolean;
  /** Its machine went quiet, and a check runs there: it is off, or away. */
  silent: boolean;
  /** Where its copy lives ("NAS de l'équipe", "Backblaze", "Copie Dropbox"); null: only one copy. */
  backup: string | null;
  backup_at: string | null;
  /** The project's main place: where new files go. */
  is_default: boolean;
}

/** A piece of software the project uses, said by an agent or a person. */
export interface Software {
  id: string;
  project_id: string;
  key: string;
  name: string;
  version: string | null;
  /** What it is used for here ("retouche des plans", "rendus"). */
  use: string | null;
  /** Who uses it, in words ("Sam", "Codex Léa"). */
  who: string | null;
  machine_id: string | null;
  machine_name: string | null;
  updated_at: string;
  reported_by_name: string | null;
}

export class SetupError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS setup_machines (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  key TEXT NOT NULL,
  name TEXT NOT NULL,
  app TEXT,
  last_seen_at TEXT NOT NULL,
  reported_by TEXT,
  reported_by_name TEXT,
  UNIQUE (workspace_id, key)
);
CREATE TABLE IF NOT EXISTS setup_places (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  key TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  machine_id TEXT,
  path TEXT,
  holds TEXT,
  online INTEGER NOT NULL DEFAULT 0,
  last_seen_at TEXT,
  last_online_at TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (project_id, key)
);
CREATE TABLE IF NOT EXISTS setup_software (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  key TEXT NOT NULL,
  name TEXT NOT NULL,
  version TEXT,
  use TEXT,
  who TEXT,
  machine_id TEXT,
  updated_at TEXT NOT NULL,
  reported_by_name TEXT,
  UNIQUE (project_id, key)
);
CREATE TABLE IF NOT EXISTS setup_checks (
  workspace_id TEXT PRIMARY KEY,
  requested_at TEXT NOT NULL
);
`;

const short = (v: unknown, max: number): string | null => {
  const s = typeof v === "string" ? v.replace(/[\u0000-\u001f]+/g, " ").trim() : "";
  return s ? s.slice(0, max) : null;
};
const keyOf = (v: unknown): string => {
  const s = short(v, 120);
  if (!s) throw new SetupError(400, "Each machine and place needs an id (a stable name, e.g. the disk's volume id).");
  return s;
};

export interface Report {
  machine?: { id: string; name?: string; app?: string };
  places?: {
    project?: string;
    id: string;
    name?: string;
    kind?: string;
    path?: string;
    holds?: string;
    online?: boolean;
    /** Where its copy lives; "" says it has none. */
    backup?: string | null;
    /** When the copy was last made (ISO date). */
    backup_at?: string | null;
    /** The project's main place. */
    default?: boolean;
  }[];
  software?: { project?: string; id?: string; name: string; version?: string; use?: string; who?: string }[];
}

const softKey = (s: { id?: string; name?: string }) => keyOf(s.id ?? (typeof s.name === "string" ? s.name.toLowerCase() : s.name));
const isoOrNull = (v: unknown): string | null => {
  const s = short(v, 40);
  return s && !Number.isNaN(Date.parse(s)) ? new Date(s).toISOString() : null;
};

export class Setup {
  constructor(readonly db: DatabaseSync) {
    db.exec(SCHEMA);
    // Columns added after the first release: a copy, and the project's main place.
    for (const col of ["backup TEXT", "backup_at TEXT", "is_default INTEGER NOT NULL DEFAULT 0"]) {
      try {
        db.exec(`ALTER TABLE setup_places ADD COLUMN ${col}`);
      } catch {
        /* already there */
      }
    }
  }

  /**
   * Records a report. `projectOf` turns a project name or id into a project the reporter can see.
   * Returns whether someone asked for a fresh check since this machine last reported.
   */
  report(
    workspaceId: string,
    who: { id: string; name: string },
    r: Report,
    projectOf: (ref: string) => { id: string },
    now = new Date(),
  ): { machine: string | null; places: number; software: number; check_requested: boolean } {
    const at = now.toISOString();
    let machineId: string | null = null;
    let lastSeen: string | null = null;
    if (r.machine) {
      const key = keyOf(r.machine.id);
      const found = this.db.prepare("SELECT id, name, app, last_seen_at FROM setup_machines WHERE workspace_id = ? AND key = ?").get(workspaceId, key) as { id: string; name: string; app: string | null; last_seen_at: string } | undefined;
      machineId = found?.id ?? `mch_${randomBytes(8).toString("hex")}`;
      lastSeen = found?.last_seen_at ?? null;
      const name = short(r.machine.name, 80) ?? found?.name ?? key;
      const app = short(r.machine.app, 80) ?? found?.app ?? null;
      if (found)
        this.db.prepare("UPDATE setup_machines SET name = ?, app = ?, last_seen_at = ?, reported_by = ?, reported_by_name = ? WHERE id = ?").run(name, app, at, who.id, who.name, machineId);
      else
        this.db
          .prepare("INSERT INTO setup_machines (id, workspace_id, key, name, app, last_seen_at, reported_by, reported_by_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
          .run(machineId, workspaceId, key, name, app, at, who.id, who.name);
    }
    const places = (r.places ?? []).slice(0, 200);
    for (const p of places) {
      if (!p.project) throw new SetupError(400, "Each place needs project (its name or id).");
      const proj = projectOf(String(p.project));
      const key = keyOf(p.id);
      const kind = (PLACE_KINDS as readonly string[]).includes(String(p.kind)) ? (p.kind as PlaceKind) : "other";
      const online = p.online === undefined ? null : p.online ? 1 : 0;
      const found = this.db.prepare("SELECT id FROM setup_places WHERE project_id = ? AND key = ?").get(proj.id, key) as { id: string } | undefined;
      if (found) {
        this.db
          .prepare(
            `UPDATE setup_places SET name = COALESCE(?, name), kind = CASE WHEN ? THEN ? ELSE kind END, machine_id = COALESCE(?, machine_id),
             path = COALESCE(?, path), holds = COALESCE(?, holds), online = COALESCE(?, online),
             last_seen_at = CASE WHEN ? IS NULL THEN last_seen_at ELSE ? END,
             last_online_at = CASE WHEN ? = 1 THEN ? ELSE last_online_at END WHERE id = ?`,
          )
          .run(short(p.name, 120), p.kind ? 1 : 0, kind, machineId, short(p.path, 400), short(p.holds, 300), online, online, at, online, at, found.id);
      } else {
        this.db
          .prepare(
            `INSERT INTO setup_places (id, workspace_id, project_id, key, name, kind, machine_id, path, holds, online, last_seen_at, last_online_at, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(`plc_${randomBytes(8).toString("hex")}`, workspaceId, proj.id, key, short(p.name, 120) ?? key, kind, machineId, short(p.path, 400), short(p.holds, 300), online ?? 0, online === null ? null : at, online === 1 ? at : null, at);
      }
      if (p.backup !== undefined) {
        const backup = short(p.backup, 200);
        this.db
          .prepare("UPDATE setup_places SET backup = ?, backup_at = ? WHERE project_id = ? AND key = ?")
          .run(backup, backup ? (isoOrNull(p.backup_at) ?? at) : null, proj.id, key);
      } else if (p.backup_at !== undefined) {
        this.db.prepare("UPDATE setup_places SET backup_at = ? WHERE project_id = ? AND key = ? AND backup IS NOT NULL").run(isoOrNull(p.backup_at), proj.id, key);
      }
      if (p.default !== undefined) {
        if (p.default) this.db.prepare("UPDATE setup_places SET is_default = 0 WHERE project_id = ?").run(proj.id);
        this.db.prepare("UPDATE setup_places SET is_default = ? WHERE project_id = ? AND key = ?").run(p.default ? 1 : 0, proj.id, key);
      }
    }
    const soft = (r.software ?? []).slice(0, 100);
    for (const sw of soft) {
      if (!sw.project) throw new SetupError(400, "Each piece of software needs project (its name or id).");
      if (!short(sw.name, 80)) throw new SetupError(400, "Each piece of software needs a name.");
      this.saveSoftware(workspaceId, projectOf(String(sw.project)).id, who, sw, machineId, now);
    }
    const asked = this.db.prepare("SELECT requested_at FROM setup_checks WHERE workspace_id = ?").get(workspaceId) as { requested_at: string } | undefined;
    return { machine: machineId, places: places.length, software: soft.length, check_requested: !!(asked && machineId && (!lastSeen || asked.requested_at > lastSeen)) };
  }

  /** Someone opened a setup page: machines should check again in their next report. */
  requestCheck(workspaceId: string, now = new Date()): string {
    const at = now.toISOString();
    this.db.prepare("INSERT INTO setup_checks (workspace_id, requested_at) VALUES (?, ?) ON CONFLICT (workspace_id) DO UPDATE SET requested_at = excluded.requested_at").run(workspaceId, at);
    return at;
  }

  machines(workspaceId: string, now = new Date()): Machine[] {
    const rows = this.db.prepare("SELECT * FROM setup_machines WHERE workspace_id = ? ORDER BY name COLLATE NOCASE").all(workspaceId) as unknown as (Machine & { present: never })[];
    return rows.map((m) => ({ id: m.id, name: m.name, app: m.app, last_seen_at: m.last_seen_at, reported_by_name: m.reported_by_name, present: now.getTime() - Date.parse(m.last_seen_at) < PRESENT_MS }));
  }

  places(workspaceId: string, projectId: string, now = new Date()): Place[] {
    const machines = new Map(this.machines(workspaceId, now).map((m) => [m.id, m]));
    const rows = this.db.prepare("SELECT * FROM setup_places WHERE workspace_id = ? AND project_id = ? ORDER BY name COLLATE NOCASE").all(workspaceId, projectId) as unknown as (Omit<Place, "online" | "reported_online" | "machine_name" | "why"> & { online: number })[];
    return rows.map((p) => {
      const m = p.machine_id ? machines.get(p.machine_id) : undefined;
      const reported = !!p.online;
      const online = reported && (!m || m.present);
      let why: string | null = null;
      // Only the check script reports on its own; a silent machine without it is not "off", just unchecked.
      const stale = reported && !!m && !m.present && m.app !== CHECK_APP;
      if (!online) {
        if (stale) why = tr`Personne n'a vérifié ${p.name} depuis ${ago(m!.last_seen_at, now)} : aucune vérification automatique ne tourne sur ${m!.name}.`;
        else if (m && !m.present) why = tr`${m.name} ne répond plus depuis ${ago(m.last_seen_at, now)}.`;
        else if (p.last_seen_at) why = tr`${p.name} n'est pas branché${m ? tr` sur ${m.name}` : ""}${p.last_online_at ? tr` (vu pour la dernière fois il y a ${ago(p.last_online_at, now)})` : ""}.`;
        else why = tr`Personne n'a encore dit si ${p.name} est joignable.`;
      }
      return { ...p, online, reported_online: reported, machine_name: m?.name ?? null, why, stale, silent: !online && !stale && !!m && !m.present, is_default: !!p.is_default };
    });
  }

  /** Adds or updates one piece of software (same id, or same name, updates it). */
  saveSoftware(
    workspaceId: string,
    projectId: string,
    who: { id: string; name: string },
    sw: { id?: string; name: string; version?: string; use?: string; who?: string },
    machineId: string | null = null,
    now = new Date(),
  ): Software {
    const key = softKey(sw);
    const at = now.toISOString();
    const found = this.db.prepare("SELECT id FROM setup_software WHERE project_id = ? AND key = ?").get(projectId, key) as { id: string } | undefined;
    const id = found?.id ?? `sw_${randomBytes(8).toString("hex")}`;
    if (found)
      this.db
        .prepare(
          `UPDATE setup_software SET name = COALESCE(?, name), version = COALESCE(?, version), use = COALESCE(?, use), who = COALESCE(?, who),
           machine_id = COALESCE(?, machine_id), updated_at = ?, reported_by_name = ? WHERE id = ?`,
        )
        .run(short(sw.name, 80), short(sw.version, 40), short(sw.use, 200), short(sw.who, 120), machineId, at, who.name, id);
    else
      this.db
        .prepare("INSERT INTO setup_software (id, workspace_id, project_id, key, name, version, use, who, machine_id, updated_at, reported_by_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(id, workspaceId, projectId, key, short(sw.name, 80) ?? key, short(sw.version, 40), short(sw.use, 200), short(sw.who, 120), machineId, at, who.name);
    return this.software(workspaceId, projectId).find((x) => x.id === id)!;
  }

  software(workspaceId: string, projectId: string): Software[] {
    const names = new Map(this.machines(workspaceId).map((m) => [m.id, m.name]));
    const rows = this.db.prepare("SELECT * FROM setup_software WHERE workspace_id = ? AND project_id = ? ORDER BY name COLLATE NOCASE").all(workspaceId, projectId) as unknown as Omit<Software, "machine_name">[];
    return rows.map((x) => ({ id: x.id, project_id: x.project_id, key: x.key, name: x.name, version: x.version, use: x.use, who: x.who, machine_id: x.machine_id, machine_name: x.machine_id ? (names.get(x.machine_id) ?? null) : null, updated_at: x.updated_at, reported_by_name: x.reported_by_name }));
  }

  removeSoftware(workspaceId: string, projectId: string, idOrKey: string): boolean {
    const r = this.db.prepare("DELETE FROM setup_software WHERE workspace_id = ? AND project_id = ? AND (id = ? OR key = ?)").run(workspaceId, projectId, idOrKey, idOrKey);
    return Number(r.changes) > 0;
  }

  removePlace(workspaceId: string, projectId: string, idOrKey: string): boolean {
    const r = this.db.prepare("DELETE FROM setup_places WHERE workspace_id = ? AND project_id = ? AND (id = ? OR key = ?)").run(workspaceId, projectId, idOrKey, idOrKey);
    return Number(r.changes) > 0;
  }
}

/** "il y a 5 min", "il y a 3 h", "il y a 2 jours". */
export function ago(iso: string, now = new Date()): string {
  const s = Math.max(0, Math.round((now.getTime() - Date.parse(iso)) / 1000));
  if (s < 60) return tr("moins d'une minute");
  if (s < 3600) return tr`${Math.round(s / 60)} min`;
  if (s < 86400) return `${Math.round(s / 3600)} h`;
  const d = Math.round(s / 86400);
  return tr`${d} jour${d > 1 ? "s" : ""}`;
}
