import type { DatabaseSync } from "node:sqlite";
import type { Role } from "./db.ts";
import { live } from "./lang/index.ts";

/**
 * Who may do what in a project, and who belongs to it.
 *
 * - A role is data: a name, a short description and a list of rights (CAPS). Five templates ship
 *   (Responsable, Éditeur, Commentateur, Lecteur, Client); a team, or one project, can change them,
 *   remove them or add its own. People and agents write them; agents through a proposal a person confirms.
 * - "lead" is fixed: it always has every right, and team owners and admins hold it in every project,
 *   like the person who created the project.
 * - A project is open to the team (every team member holds the "team role", Éditeur by default) or
 *   private (only the people added).
 * - A guest of the team ("guest" team role) sees only the projects they were added to.
 * - An agent acts with its person's role, never more.
 */

/** The rights a role can hold. The code checks these words; a role is any set of them. */
export const CAPS = ["view", "comment", "propose", "edit", "tasks", "assign", "confirm", "members", "settings"] as const;
export type Cap = (typeof CAPS)[number];
export const capLabel: Record<Cap, string> = live({
  view: "Voir le projet",
  comment: "Commenter",
  propose: "Proposer des changements",
  edit: "Créer, modifier, ranger, publier",
  tasks: "Prendre n'importe quelle tâche",
  assign: "Créer et confier des tâches",
  confirm: "Confirmer les propositions",
  members: "Inviter, changer les rôles des personnes",
  settings: "Régler le projet : accès, règles, rôles, instructions",
});

export interface RoleDef {
  /** Short stable id ("editor", "monteur"): what members and invitations point at. */
  id: string;
  label: string;
  description: string;
  can: Cap[];
  /** Where it comes from: a shipped template, the team's roles, or this project's. */
  source?: "template" | "team" | "project";
}

export const LEAD = "lead";
/** The role every team member holds in a project open to the team, unless a role set says otherwise. */
export const DEFAULT_TEAM_ROLE = "editor";

export const TEMPLATES: RoleDef[] = live([
  { id: "lead", label: "Responsable", description: "Tout : inviter, changer les rôles et les règles, confirmer.", can: [...CAPS] },
  { id: "editor", label: "Éditeur", description: "Crée, modifie, publie, prend et confie des tâches, confirme.", can: ["view", "comment", "propose", "edit", "tasks", "assign", "confirm"] },
  { id: "commenter", label: "Commentateur", description: "Lit, commente, suggère, fait les tâches qu'on lui confie.", can: ["view", "comment", "propose"] },
  { id: "viewer", label: "Lecteur", description: "Lit seulement.", can: ["view"] },
  { id: "client", label: "Client", description: "Externe : lit et commente ce qu'on lui montre.", can: ["view", "comment"] },
]);

/** What a team or a project writes: roles to add or change, and template ids it removes. */
export interface RoleSet {
  roles: RoleDef[];
  removed?: string[];
  /** The role team members get in a project open to the team. */
  team_role?: string;
}

export class RoleError extends Error {
  constructor(message: string) {
    super(message);
  }
}

/** Checks and cleans a role set someone (or an agent) wrote. Throws with a plain message. */
export function cleanRoleSet(input: unknown): RoleSet {
  const raw = (typeof input === "string" ? JSON.parse(input) : input) as Partial<RoleSet> | RoleDef[] | null;
  const obj: Partial<RoleSet> = Array.isArray(raw) ? { roles: raw } : (raw ?? {});
  if (!Array.isArray(obj.roles)) throw new RoleError('Send { "roles": [ { "id", "label", "description", "can": [...] } ] }.');
  if (obj.roles.length > 40) throw new RoleError("At most 40 roles.");
  const seen = new Set<string>();
  const roles: RoleDef[] = obj.roles.map((r, i) => {
    const id = String(r?.id ?? "").trim().toLowerCase();
    if (!/^[a-z][a-z0-9-]{1,39}$/.test(id)) throw new RoleError(`Role ${i + 1}: id must be 2 to 40 lowercase letters, digits or "-", starting with a letter.`);
    if (seen.has(id)) throw new RoleError(`Role "${id}" appears twice.`);
    seen.add(id);
    const label = String(r?.label ?? "").replace(/\s+/g, " ").trim().slice(0, 40);
    if (!label) throw new RoleError(`Role "${id}": give it a label.`);
    const description = String(r?.description ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
    const can = [...new Set((Array.isArray(r?.can) ? r.can : []).map(String))];
    const unknown = can.filter((c) => !(CAPS as readonly string[]).includes(c));
    if (unknown.length) throw new RoleError(`Role "${id}": unknown rights ${unknown.join(", ")}. Rights are: ${CAPS.join(", ")}.`);
    if (id === LEAD && can.length !== CAPS.length) throw new RoleError(`"lead" always holds every right; you can only rename it.`);
    const caps = (CAPS as readonly string[]).filter((c) => can.includes(c)) as Cap[];
    if (caps.length && !caps.includes("view")) caps.unshift("view");
    if (!caps.length) throw new RoleError(`Role "${id}": give it at least "view".`);
    return { id, label, description, can: caps };
  });
  const removed = [...new Set((obj.removed ?? []).map((x) => String(x).trim().toLowerCase()))].filter(Boolean);
  if (removed.includes(LEAD)) throw new RoleError(`"lead" cannot be removed.`);
  const team_role = obj.team_role ? String(obj.team_role).trim().toLowerCase() : undefined;
  return { roles, ...(removed.length ? { removed } : {}), ...(team_role ? { team_role } : {}) };
}

/** Templates, then the team's set, then the project's: later ones change or remove earlier ones. */
export function mergeRoles(team: RoleSet | null, project: RoleSet | null): { roles: RoleDef[]; teamRole: string } {
  const out = new Map<string, RoleDef>(TEMPLATES.map((r) => [r.id, { ...r, source: "template" as const }]));
  let teamRole = DEFAULT_TEAM_ROLE;
  for (const [set, source] of [
    [team, "team"],
    [project, "project"],
  ] as const) {
    if (!set) continue;
    for (const id of set.removed ?? []) if (id !== LEAD) out.delete(id);
    for (const r of set.roles) out.set(r.id, { ...r, source });
    if (set.team_role) teamRole = set.team_role;
  }
  if (!out.has(teamRole)) teamRole = out.has(DEFAULT_TEAM_ROLE) ? DEFAULT_TEAM_ROLE : "viewer";
  if (!out.has("viewer") && teamRole === "viewer") out.set("viewer", { ...TEMPLATES.find((t) => t.id === "viewer")!, source: "template" });
  return { roles: [...out.values()], teamRole };
}

/**
 * Turns the full list someone wants (every role, as it should read) into what the scope stores:
 * only the roles that differ from the level below, and the ids it removes. Agents send the full
 * list (simpler to write); the store keeps the difference so later changes to templates still flow in.
 */
export function roleSetFrom(base: { roles: RoleDef[]; teamRole: string }, wanted: { roles: RoleDef[]; team_role?: string }): RoleSet {
  const clean = cleanRoleSet({ roles: wanted.roles, team_role: wanted.team_role });
  const ids = new Set(clean.roles.map((r) => r.id));
  if (!ids.has(LEAD)) clean.roles.unshift({ ...(base.roles.find((r) => r.id === LEAD) ?? TEMPLATES[0]!) });
  const same = (x: RoleDef, y: RoleDef) => x.label === y.label && x.description === y.description && x.can.join() === y.can.join();
  const changed = clean.roles.filter((r) => {
    const b = base.roles.find((x) => x.id === r.id);
    return !b || !same(b, r);
  }).map(({ id, label, description, can }) => ({ id, label, description, can }));
  const removed = base.roles.map((r) => r.id).filter((id) => id !== LEAD && !clean.roles.some((r) => r.id === id));
  const teamRole = clean.team_role ?? base.teamRole;
  if (!clean.roles.some((r) => r.id === teamRole)) throw new RoleError(`The team role "${teamRole}" is not in the list.`);
  return { roles: changed, ...(removed.length ? { removed } : {}), ...(teamRole !== base.teamRole ? { team_role: teamRole } : {}) };
}

/** A short id from a label: "Monteur vidéo" -> "monteur-video". */
export function roleIdFrom(label: string, taken: Set<string>): string {
  let id = label.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).join("-").slice(0, 34);
  if (!/^[a-z]/.test(id)) id = `role-${id}`.replace(/-$/, "");
  if (id.length < 2) id = "role";
  let out = id;
  for (let n = 2; taken.has(out); n++) out = `${id}-${n}`;
  return out;
}

export interface ProjectMember {
  project_id: string;
  user_id: string;
  role: string;
  added_by: string;
  added_at: string;
}

/** The fields of a project this needs (a top-level folder of the library). */
export interface ProjectLike {
  id: string;
  workspace_id: string;
  created_by: string;
  restricted: number;
}

export const TEAM_ROLES_SCOPE = "team";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS project_members (
  project_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  role TEXT NOT NULL,
  added_by TEXT NOT NULL,
  added_at TEXT NOT NULL,
  PRIMARY KEY (project_id, user_id)
);
CREATE INDEX IF NOT EXISTS project_members_user ON project_members(user_id);
CREATE TABLE IF NOT EXISTS project_open (
  project_id TEXT PRIMARY KEY,
  open INTEGER NOT NULL DEFAULT 1
);
-- Projects whose files open only for the people of the project (see media-access.ts).
CREATE TABLE IF NOT EXISTS project_files_private (
  project_id TEXT PRIMARY KEY
);
CREATE TABLE IF NOT EXISTS role_sets (
  workspace_id TEXT NOT NULL,
  scope TEXT NOT NULL,
  body TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (workspace_id, scope)
);
`;

export class ProjectAccess {
  constructor(private readonly db: DatabaseSync) {
    db.exec(SCHEMA);
  }

  // ---------- role definitions ----------

  /** What a team (scope "team") or a project (its id) wrote, or null. */
  roleSet(workspaceId: string, scope: string): RoleSet | null {
    const row = this.db.prepare("SELECT body FROM role_sets WHERE workspace_id = ? AND scope = ?").get(workspaceId, scope) as { body: string } | undefined;
    if (!row) return null;
    try {
      return cleanRoleSet(row.body);
    } catch {
      return null;
    }
  }
  saveRoleSet(workspaceId: string, scope: string, set: RoleSet, by: string): void {
    const clean = cleanRoleSet(set);
    this.db
      .prepare(
        "INSERT INTO role_sets (workspace_id, scope, body, updated_by, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(workspace_id, scope) DO UPDATE SET body = excluded.body, updated_by = excluded.updated_by, updated_at = excluded.updated_at",
      )
      .run(workspaceId, scope, JSON.stringify(clean), by, new Date().toISOString());
  }
  /** The roles that count in a project (or for the whole team when projectId is null). */
  rolesFor(workspaceId: string, projectId: string | null): { roles: RoleDef[]; teamRole: string } {
    return mergeRoles(this.roleSet(workspaceId, TEAM_ROLES_SCOPE), projectId ? this.roleSet(workspaceId, projectId) : null);
  }
  /** The level a scope builds on: templates for the team, templates plus the team's set for a project. */
  baseFor(workspaceId: string, scope: string): { roles: RoleDef[]; teamRole: string } {
    return scope === TEAM_ROLES_SCOPE ? mergeRoles(null, null) : mergeRoles(this.roleSet(workspaceId, TEAM_ROLES_SCOPE), null);
  }
  /** Removes what a scope wrote (back to the level below). */
  clearRoleSet(workspaceId: string, scope: string): void {
    this.db.prepare("DELETE FROM role_sets WHERE workspace_id = ? AND scope = ?").run(workspaceId, scope);
  }
  roleDef(workspaceId: string, projectId: string | null, id: string | null): RoleDef | null {
    if (!id) return null;
    if (id === LEAD) return this.rolesFor(workspaceId, projectId).roles.find((r) => r.id === LEAD) ?? { ...TEMPLATES[0]! };
    return this.rolesFor(workspaceId, projectId).roles.find((r) => r.id === id) ?? null;
  }
  /** The rights of a role in a project. A role that was removed since gives only "view". */
  capsOf(workspaceId: string, projectId: string | null, id: string | null): Set<Cap> {
    if (!id) return new Set();
    if (id === LEAD) return new Set(CAPS);
    const def = this.roleDef(workspaceId, projectId, id);
    return new Set(def ? def.can : ["view"]);
  }
  /** How many people hold each role in this project (to warn before removing one). */
  roleUse(projectId: string): Map<string, number> {
    const rows = this.db.prepare("SELECT role, COUNT(*) AS n FROM project_members WHERE project_id = ? GROUP BY role").all(projectId) as { role: string; n: number }[];
    return new Map(rows.map((r) => [r.role, r.n]));
  }
  /** The same across every project of the team. */
  roleUseInTeam(workspaceId: string): Map<string, number> {
    const rows = this.db
      .prepare("SELECT m.role AS role, COUNT(*) AS n FROM project_members m JOIN lib_folders f ON f.id = m.project_id WHERE f.workspace_id = ? GROUP BY m.role")
      .all(workspaceId) as { role: string; n: number }[];
    return new Map(rows.map((r) => [r.role, r.n]));
  }

  // ---------- access and members ----------

  /** Open to the whole team (default), or private. A project restricted the old way (folder access list) counts as private. */
  isOpen(project: ProjectLike): boolean {
    if (project.restricted) return false;
    const row = this.db.prepare("SELECT open FROM project_open WHERE project_id = ?").get(project.id) as { open: number } | undefined;
    return row ? row.open === 1 : true;
  }
  setOpen(projectId: string, open: boolean): void {
    this.db
      .prepare("INSERT INTO project_open (project_id, open) VALUES (?, ?) ON CONFLICT(project_id) DO UPDATE SET open = excluded.open")
      .run(projectId, open ? 1 : 0);
  }

  /** Whether the project's photos, videos and PDFs open only for its people, and no longer for whoever has their address. */
  filesPrivate(projectId: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM project_files_private WHERE project_id = ?").get(projectId);
  }
  anyFilesPrivate(): boolean {
    return !!this.db.prepare("SELECT 1 FROM project_files_private LIMIT 1").get();
  }
  setFilesPrivate(projectId: string, on: boolean): void {
    this.db.prepare(on ? "INSERT OR IGNORE INTO project_files_private (project_id) VALUES (?)" : "DELETE FROM project_files_private WHERE project_id = ?").run(projectId);
  }

  members(projectId: string): ProjectMember[] {
    return this.db.prepare("SELECT * FROM project_members WHERE project_id = ? ORDER BY added_at").all(projectId) as unknown as ProjectMember[];
  }
  member(projectId: string, userId: string): ProjectMember | null {
    return (this.db.prepare("SELECT * FROM project_members WHERE project_id = ? AND user_id = ?").get(projectId, userId) as ProjectMember | undefined) ?? null;
  }
  setMember(projectId: string, userId: string, role: string, addedBy: string): void {
    this.db
      .prepare(
        "INSERT INTO project_members (project_id, user_id, role, added_by, added_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(project_id, user_id) DO UPDATE SET role = excluded.role",
      )
      .run(projectId, userId, role, addedBy, new Date().toISOString());
  }
  removeMember(projectId: string, userId: string): void {
    this.db.prepare("DELETE FROM project_members WHERE project_id = ? AND user_id = ?").run(projectId, userId);
  }
  /** Takes someone out of every project of the team they were added to. */
  removeEverywhere(workspaceId: string, userId: string): void {
    this.db.prepare("DELETE FROM project_members WHERE user_id = ? AND project_id IN (SELECT id FROM lib_folders WHERE workspace_id = ?)").run(userId, workspaceId);
  }
  /**
   * The projects someone keeps as a guest: those they were added to, and those they made when they were a member.
   * One in the archives counts (it may come back), an erased one does not.
   */
  projectsKept(workspaceId: string, userId: string): { id: string; name: string; role: string; archived: boolean }[] {
    const rows = this.db
      .prepare(
        `SELECT f.id, f.name, f.deleted_at, f.created_by, m.role FROM lib_folders f LEFT JOIN project_members m ON m.project_id = f.id AND m.user_id = ?
         WHERE f.workspace_id = ? AND f.parent_id IS NULL AND f.erased_at IS NULL AND (m.user_id IS NOT NULL OR f.created_by = ?) ORDER BY f.name`,
      )
      .all(userId, workspaceId, userId) as { id: string; name: string; deleted_at: string | null; created_by: string; role: string | null }[];
    return rows.map((r) => ({ id: r.id, name: r.name, role: r.created_by === userId || !r.role ? LEAD : r.role, archived: r.deleted_at !== null }));
  }
  /** The projects a person was added to by name. */
  projectsOfUser(userId: string): ProjectMember[] {
    return this.db.prepare("SELECT * FROM project_members WHERE user_id = ?").all(userId) as unknown as ProjectMember[];
  }

  /**
   * A person's role id in a project, or null when they may not see it.
   * `listed` says whether the person is on the folder's old access list (restricted folders, PR 9).
   */
  roleOf(person: { userId: string; role: Role }, project: ProjectLike, listed = false): string | null {
    if (person.role === "owner" || person.role === "admin") return LEAD;
    if (project.created_by === person.userId) return LEAD;
    const named = this.member(project.id, person.userId);
    if (named) return named.role;
    if (person.role === "guest") return null;
    if (listed || this.isOpen(project)) return this.rolesFor(project.workspace_id, project.id).teamRole;
    return null;
  }
}

/** The team roles, from the least to the most. */
const TEAM_RANK: Record<Role, number> = { guest: 0, member: 1, admin: 2, owner: 3 };
export const teamRank = (r: Role): number => TEAM_RANK[r] ?? 0;
