import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Role } from "./db.ts";
import { CAPS, LEAD, ProjectAccess, type Cap } from "./project-access.ts";
import { brickOf, type Brick } from "./workflow.ts";
import { tr } from "./lang/index.ts";

/**
 * The library tree: projects, folders inside them, and the things people and agents make
 * (pages, decks, Write documents, sheets), plus the links between them.
 *
 * - A project is a folder with no parent. Folders nest without limit.
 * - Items point at content that lives elsewhere (artifact-server, Dada Write…) by kind + ref.
 *   An item with no folder is "outside any project".
 * - Access: each project gives a role to each person (project-access.ts). A project open to the team
 *   lets every team member in as an editor; a private one, only the people invited. Guests of the team
 *   see only their projects, and nothing outside any project.
 *   Inside a project, a restricted folder is open to its listed people, its creator, and owners and admins.
 * - Links: a document or page records the items and folders it mentions (@). The other side
 *   reads them back as "links to this page".
 */

export const ITEM_KINDS = ["page", "deck", "write", "sheet", "board"] as const;
export type ItemKind = (typeof ITEM_KINDS)[number];

export interface Folder {
  id: string;
  workspace_id: string;
  parent_id: string | null;
  name: string;
  icon: string | null;
  description: string | null;
  restricted: number;
  created_by: string;
  created_at: string;
  /** When a project was archived: hidden from the project list, nothing is deleted. */
  archived_at?: string | null;
  /** When the folder was deleted, which puts it in the archives: hidden from everybody with all it holds, until someone restores it. */
  deleted_at?: string | null;
  deleted_by?: string | null;
  /** When the archives were emptied: the row stays so that the folder never opens again, what it held is gone. */
  erased_at?: string | null;
}

export interface Item {
  id: string;
  workspace_id: string;
  folder_id: string | null;
  kind: ItemKind;
  ref: string;
  title: string;
  url: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  /** Put in the archives, by whom, then erased for good: the same as for a folder. */
  deleted_at?: string | null;
  deleted_by?: string | null;
  erased_at?: string | null;
}

export interface Viewer {
  userId: string;
  workspaceId: string;
  role: Role;
}

/** Something a link or a search result can point at. */
export interface Entry {
  id: string;
  kind: "project" | "folder" | ItemKind;
  title: string;
  /** Names of the folders above it, from the project down. */
  path: string[];
  folder_id: string | null;
  url: string;
}

export class LibraryError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS lib_folders (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  parent_id TEXT REFERENCES lib_folders(id),
  name TEXT NOT NULL,
  icon TEXT,
  description TEXT,
  restricted INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS lib_folders_parent ON lib_folders(workspace_id, parent_id);
CREATE TABLE IF NOT EXISTS lib_folder_access (
  folder_id TEXT NOT NULL REFERENCES lib_folders(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id),
  PRIMARY KEY (folder_id, user_id)
);
CREATE TABLE IF NOT EXISTS lib_items (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  folder_id TEXT REFERENCES lib_folders(id),
  kind TEXT NOT NULL,
  ref TEXT NOT NULL,
  title TEXT NOT NULL,
  url TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (workspace_id, kind, ref)
);
CREATE INDEX IF NOT EXISTS lib_items_folder ON lib_items(workspace_id, folder_id);
CREATE INDEX IF NOT EXISTS lib_items_ref ON lib_items(ref);
CREATE TABLE IF NOT EXISTS lib_links (
  workspace_id TEXT NOT NULL,
  from_id TEXT NOT NULL,
  to_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (from_id, to_id)
);
CREATE INDEX IF NOT EXISTS lib_links_to ON lib_links(to_id);
CREATE TABLE IF NOT EXISTS lib_sets (
  folder_id TEXT PRIMARY KEY REFERENCES lib_folders(id) ON DELETE CASCADE,
  entries TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS lib_favorites (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  folder_id TEXT NOT NULL REFERENCES lib_folders(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, folder_id)
);
`;

/** One tab of a set: an item of the library and the short name shown on its tab. */
export interface SetEntry {
  item_id: string;
  label: string;
}

/** What the floating tab bar shows: the set, the project around it, and its tabs (pages the person may see). */
export interface PageSet {
  folder: { id: string; title: string };
  project: { id: string; title: string; icon: string | null } | null;
  tabs: { item_id: string; label: string; kind: ItemKind; ref: string; url: string }[];
}

const MAX_NAME = 200;

/** What a person may do with a page. */
export interface PageRights {
  /** Whether it is in a library yet (in a folder or not). */
  filed: boolean;
  rights: Set<Cap>;
}

/** One page where someone may do more than their place in the team allows, because they were invited to it (share-links.ts). */
export interface PageGrant {
  workspace_id: string;
  kind: ItemKind;
  ref: string;
  caps: readonly Cap[];
  /** Whether they may take a copy away. */
  download: boolean;
}

/** A Deck is published as a page: the same id can be listed under both kinds. */
const sameThing = (kind: ItemKind): readonly ItemKind[] => (kind === "page" || kind === "deck" ? ["page", "deck"] : [kind]);
const isFor = (g: PageGrant, i: Item): boolean => g.workspace_id === i.workspace_id && g.kind === i.kind && g.ref === i.ref;

export class Library {
  readonly access: ProjectAccess;
  /** The pages someone was invited to. Set by the app; it adds rights on those pages only, never on a folder. */
  pageGrants: (userId: string) => PageGrant[] = () => [];
  /** The team's pages open to people outside by a link, with its lock. Set by the app (share-links.ts). */
  openLinks: (workspaceId: string) => ReadonlyMap<string, string> = () => new Map();
  constructor(readonly db: DatabaseSync) {
    db.exec(SCHEMA);
    const cols = (db.prepare("PRAGMA table_info(lib_folders)").all() as { name: string }[]).map((c) => c.name);
    if (!cols.includes("archived_at")) db.exec("ALTER TABLE lib_folders ADD COLUMN archived_at TEXT");
    if (!cols.includes("deleted_at")) db.exec("ALTER TABLE lib_folders ADD COLUMN deleted_at TEXT");
    if (!cols.includes("deleted_by")) db.exec("ALTER TABLE lib_folders ADD COLUMN deleted_by TEXT");
    if (!cols.includes("erased_at")) db.exec("ALTER TABLE lib_folders ADD COLUMN erased_at TEXT");
    const itemCols = (db.prepare("PRAGMA table_info(lib_items)").all() as { name: string }[]).map((c) => c.name);
    for (const c of ["deleted_at", "deleted_by", "erased_at"]) if (!itemCols.includes(c)) db.exec(`ALTER TABLE lib_items ADD COLUMN ${c} TEXT`);
    this.access = new ProjectAccess(db);
  }

  // ---------- reading ----------

  folder(id: string): Folder | null {
    return (this.db.prepare("SELECT * FROM lib_folders WHERE id = ?").get(id) as Folder | undefined) ?? null;
  }
  item(id: string): Item | null {
    return (this.db.prepare("SELECT * FROM lib_items WHERE id = ?").get(id) as Item | undefined) ?? null;
  }
  itemByRef(workspaceId: string, kind: ItemKind, ref: string): Item | null {
    return (
      (this.db.prepare("SELECT * FROM lib_items WHERE workspace_id = ? AND kind = ? AND ref = ?").get(workspaceId, kind, ref) as Item | undefined) ?? null
    );
  }

  /**
   * What a person may do with a page, by its own id (art_…, sht_…, cnv_…, a Doc's id): every brick asks here.
   * - Filed in a folder: their rights there. No rights: they may not know it exists.
   * - Not filed, or not known yet: it belongs to the team, and guests have nothing.
   * - Filed in another team of the same install: their place in that team counts.
   * Returns a function that remembers what it read, to ask about many pages in one request.
   */
  rightsReader(viewer: Viewer): (ref: string, kinds?: readonly ItemKind[]) => PageRights {
    const teams = new Map<string, Viewer | null>([[viewer.workspaceId, viewer]]);
    const inTeam = (workspaceId: string): Viewer | null => {
      if (!teams.has(workspaceId)) {
        const m = this.db.prepare("SELECT role FROM memberships WHERE workspace_id = ? AND user_id = ? AND status = 'active'").get(workspaceId, viewer.userId) as { role: Viewer["role"] } | undefined;
        teams.set(workspaceId, m ? { userId: viewer.userId, workspaceId, role: m.role } : null);
      }
      return teams.get(workspaceId)!;
    };
    const known = new Map<string, Set<Cap>>();
    const capsIn = (workspaceId: string, folderId: string | null): Set<Cap> => {
      const key = `${workspaceId} ${folderId ?? ""}`;
      if (!known.has(key)) {
        const at = inTeam(workspaceId);
        known.set(key, at ? this.capsAt(at, folderId) : new Set());
      }
      return known.get(key)!;
    };
    let grants: PageGrant[] | null = null;
    return (ref, kinds = ITEM_KINDS) => {
      const rows = this.itemsByRef(ref, kinds);
      if (!rows.length) return { filed: false, rights: capsIn(viewer.workspaceId, null) };
      const rights = new Set<Cap>();
      for (const row of rows) {
        // In the archives: nobody opens it, whatever their role.
        if (row.deleted_at) continue;
        // A page can be listed twice (as a page and as a deck): the place where it is filed wins.
        if (!row.folder_id && rows.some((r) => r.workspace_id === row.workspace_id && r.folder_id)) continue;
        for (const cap of capsIn(row.workspace_id, row.folder_id)) rights.add(cap);
        for (const g of (grants ??= this.pageGrants(viewer.userId))) if (isFor(g, row)) for (const cap of g.caps) rights.add(cap);
      }
      return { filed: true, rights };
    };
  }

  /** The same, for one page. */
  rightsOn(viewer: Viewer, ref: string, kinds?: readonly ItemKind[]): PageRights {
    return this.rightsReader(viewer)(ref, kinds);
  }

  /**
   * The people a guest works with: themselves, and those added to the projects they see.
   * Null for a team member, who knows the whole team.
   */
  companions(viewer: Viewer): Set<string> | null {
    if (viewer.role !== "guest") return null;
    const out = new Set([viewer.userId]);
    for (const f of this.visibleFolders(viewer).values()) {
      if (f.parent_id) continue;
      out.add(f.created_by);
      for (const m of this.access.members(f.id)) out.add(m.user_id);
    }
    return out;
  }

  /** Where a page is filed, in any team, archives aside. */
  placesOf(ref: string, kinds: readonly ItemKind[]): Item[] {
    return this.isGone(ref, kinds) ? [] : this.itemsByRef(ref, kinds);
  }

  /** Every line of the library about a page, in any team. */
  private itemsByRef(ref: string, kinds: readonly ItemKind[]): Item[] {
    return this.db.prepare(`SELECT * FROM lib_items WHERE ref = ? AND kind IN (${kinds.map(() => "?").join(", ")})`).all(ref, ...kinds) as unknown as Item[];
  }

  /** The line of a page in this team. For a Deck listed twice (as a page and as a deck): the filed one, then the deck's. */
  lineOf(workspaceId: string, kind: ItemKind, ref: string): Item | null {
    const rows = this.itemsByRef(ref, sameThing(kind)).filter((i) => i.workspace_id === workspaceId);
    const rank = (i: Item) => (i.folder_id ? 0 : 2) + (i.kind === "page" ? 1 : 0);
    return rows.sort((a, b) => rank(a) - rank(b))[0] ?? null;
  }

  /** Filing or moving a page changes who sees it: the person must already be able to change it where it is. */
  private mustHold(viewer: Viewer, kind: ItemKind, ref: string): void {
    const kinds = sameThing(kind);
    if (!this.itemsByRef(ref, kinds).length) return;
    const { rights } = this.rightsOn(viewer, ref, kinds);
    if (!rights.has("view")) throw new LibraryError(404, "Item not found.");
    if (!rights.has("edit")) throw new LibraryError(403, "Your role in this project lets you read and comment, not change things.");
  }

  /** Every folder of the team, without those in the archives (nor what they hold). */
  allFolders(workspaceId: string): Folder[] {
    const every = this.db.prepare("SELECT * FROM lib_folders WHERE workspace_id = ?").all(workspaceId) as unknown as Folder[];
    const gone = every.some((f) => f.deleted_at) ? below(every, every.filter((f) => f.deleted_at).map((f) => f.id)) : new Set<string>();
    const rows = every.filter((f) => !gone.has(f.id));
    return rows.sort((a, b) => a.name.localeCompare(b.name, "fr", { sensitivity: "base", numeric: true }));
  }
  private accessSet(): Map<string, Set<string>> {
    const map = new Map<string, Set<string>>();
    for (const row of this.db.prepare("SELECT folder_id, user_id FROM lib_folder_access").all() as { folder_id: string; user_id: string }[]) {
      if (!map.has(row.folder_id)) map.set(row.folder_id, new Set());
      map.get(row.folder_id)!.add(row.user_id);
    }
    return map;
  }

  /** The folders this person may see, keyed by id. */
  visibleFolders(viewer: Viewer): Map<string, Folder> {
    const all = this.allFolders(viewer.workspaceId);
    const byId = new Map(all.map((f) => [f.id, f]));
    if (viewer.role === "owner" || viewer.role === "admin") return byId;
    const access = this.accessSet();
    const memo = new Map<string, boolean>();
    const visible = (f: Folder): boolean => {
      if (memo.has(f.id)) return memo.get(f.id)!;
      const listed = access.get(f.id)?.has(viewer.userId) ?? false;
      let ok = !f.parent_id
        ? this.access.roleOf(viewer, f, listed) !== null
        : !f.restricted || f.created_by === viewer.userId || listed || this.projectRoleIn(viewer, f, byId) === LEAD;
      if (ok && f.parent_id) {
        const parent = byId.get(f.parent_id);
        ok = parent ? visible(parent) : true;
      }
      memo.set(f.id, ok);
      return ok;
    };
    return new Map(all.filter(visible).map((f) => [f.id, f]));
  }

  canSeeFolder(viewer: Viewer, folderId: string | null): boolean {
    if (!folderId) return true;
    return this.visibleFolders(viewer).has(folderId);
  }

  canSeeItem(viewer: Viewer, item: Item): boolean {
    return this.seesPlace(viewer, item) || (item.workspace_id === viewer.workspaceId && this.grantOn(viewer, item) !== undefined);
  }
  /** Sees where the page is filed. False for someone invited to the page only: they learn nothing of its folder. */
  seesPlace(viewer: Viewer, item: Item): boolean {
    if (item.workspace_id !== viewer.workspaceId || item.deleted_at) return false;
    if (!item.folder_id) return viewer.role !== "guest";
    return this.canSeeFolder(viewer, item.folder_id);
  }
  private grantOn(viewer: Viewer, item: Item): PageGrant | undefined {
    return this.pageGrants(viewer.userId).find((g) => isFor(g, item));
  }
  /** Whether they may download a page they see: the link of an invitation can forbid it. */
  mayTake(viewer: Viewer, item: Item): boolean {
    return this.seesPlace(viewer, item) || this.grantOn(viewer, item)?.download === true;
  }
  private mustEdit(viewer: Viewer, item: Item): void {
    if (!this.grantOn(viewer, item)?.caps.includes("edit")) this.mustBeAllowed(viewer, item.folder_id, "edit");
  }

  /** The person's role in the project that holds this folder (the folder itself when it is a project). */
  private projectRoleIn(viewer: Viewer, folder: Folder, byId?: Map<string, Folder>): string | null {
    const root = this.pathOf(folder.id, byId)[0] ?? folder;
    return this.access.roleOf(viewer, root, this.accessOf(root.id).includes(viewer.userId));
  }

  /**
   * The person's role where a thing lives: in the project of this folder, or outside any project
   * (team members are editors there, guests have nothing). Null: they may not see it.
   */
  roleAt(viewer: Viewer, folderId: string | null): string | null {
    if (!folderId) return viewer.role === "guest" ? null : viewer.role === "owner" || viewer.role === "admin" ? LEAD : this.access.rolesFor(viewer.workspaceId, null).teamRole;
    const f = this.folder(folderId);
    if (!f || f.workspace_id !== viewer.workspaceId || !this.canSeeFolder(viewer, f.id)) return null;
    return this.projectRoleIn(viewer, f);
  }

  /** The project id where a folder lives (null outside any project). */
  projectIdOf(folderId: string | null): string | null {
    return folderId ? (this.pathOf(folderId)[0]?.id ?? null) : null;
  }

  /** The person's rights where the folder lives. */
  capsAt(viewer: Viewer, folderId: string | null): Set<Cap> {
    const role = this.roleAt(viewer, folderId);
    if (role === LEAD) return new Set(CAPS);
    return this.access.capsOf(viewer.workspaceId, this.projectIdOf(folderId), role);
  }

  /** Whether the person may do this where the folder lives. */
  allowed(viewer: Viewer, folderId: string | null, cap: Cap): boolean {
    return this.capsAt(viewer, folderId).has(cap);
  }

  private mustBeAllowed(viewer: Viewer, folderId: string | null, cap: Cap): void {
    if (this.allowed(viewer, folderId, cap)) return;
    const what =
      cap === "settings" || cap === "members" ? "Your role in this project does not let you change its settings." : cap === "edit" ? "Your role in this project lets you read and comment, not change things." : "Not allowed here.";
    throw new LibraryError(403, what);
  }

  /** Folder names from the project down to this folder (included). */
  pathOf(folderId: string | null, folders?: Map<string, Folder>): Folder[] {
    const out: Folder[] = [];
    const seen = new Set<string>();
    let id = folderId;
    while (id && !seen.has(id)) {
      seen.add(id);
      const f = folders?.get(id) ?? this.folder(id);
      if (!f) break;
      out.unshift(f);
      id = f.parent_id;
    }
    return out;
  }

  /** Everything the person may see: folders and items, for the sidebar tree. */
  tree(viewer: Viewer): { folders: Folder[]; items: Item[] } {
    const folders = this.visibleFolders(viewer);
    const items = (
      this.db.prepare("SELECT * FROM lib_items WHERE workspace_id = ? AND deleted_at IS NULL ORDER BY updated_at DESC").all(viewer.workspaceId) as unknown as Item[]
    ).filter((i) => (i.folder_id ? folders.has(i.folder_id) : viewer.role !== "guest"));
    return { folders: [...folders.values()], items };
  }

  children(viewer: Viewer, folderId: string | null): { folders: Folder[]; items: Item[] } {
    const { folders, items } = this.tree(viewer);
    return {
      folders: folders.filter((f) => f.parent_id === folderId),
      items: items.filter((i) => i.folder_id === folderId),
    };
  }

  /** Counts every item below a folder, sub-folders included. */
  countBelow(viewer: Viewer, folderId: string): number {
    const { folders, items } = this.tree(viewer);
    const below = new Set([folderId]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const f of folders) if (f.parent_id && below.has(f.parent_id) && !below.has(f.id)) (below.add(f.id), (grew = true));
    }
    return items.filter((i) => i.folder_id && below.has(i.folder_id)).length;
  }

  entryForFolder(f: Folder, folders?: Map<string, Folder>): Entry {
    return {
      id: f.id,
      kind: f.parent_id ? "folder" : "project",
      title: f.name,
      path: this.pathOf(f.parent_id, folders).map((p) => p.name),
      folder_id: f.parent_id,
      url: `/id/library/f/${f.id}`,
    };
  }
  entryForItem(i: Item, folders?: Map<string, Folder>): Entry {
    // Invited to the page only: not a word of the folder it is in.
    if (folders && i.folder_id && !folders.has(i.folder_id)) return this.entryForItem({ ...i, folder_id: null });
    return {
      id: i.id,
      kind: i.kind,
      title: i.title,
      path: this.pathOf(i.folder_id, folders).map((p) => p.name),
      folder_id: i.folder_id,
      url: i.url ?? `/id/library/i/${i.id}`,
    };
  }

  /** Projects, folders and items whose name contains the words typed, best matches first. */
  search(viewer: Viewer, query: string, limit = 20): Entry[] {
    const q = fold(query.trim());
    const { folders, items } = this.tree(viewer);
    const byId = new Map(folders.map((f) => [f.id, f]));
    const score = (title: string) => {
      const t = fold(title);
      if (!q) return 1;
      if (t.startsWith(q)) return 3;
      if (t.split(/\s+/).some((w) => w.startsWith(q))) return 2;
      return t.includes(q) ? 1 : 0;
    };
    const scored: { e: Entry; s: number }[] = [];
    for (const f of folders) {
      const s = score(f.name);
      if (s) scored.push({ e: this.entryForFolder(f, byId), s: s + (f.parent_id ? 0 : 0.5) });
    }
    for (const i of items) {
      const s = score(i.title);
      if (s) scored.push({ e: this.entryForItem(i, byId), s });
    }
    return scored
      .sort((a, b) => b.s - a.s || a.e.title.localeCompare(b.e.title))
      .slice(0, limit)
      .map((x) => x.e);
  }

  /** A project, folder or item by id, if this person may see it. */
  resolve(viewer: Viewer, id: string): Entry | null {
    const folders = this.visibleFolders(viewer);
    const f = folders.get(id);
    if (f) return this.entryForFolder(f, folders);
    const i = this.item(id);
    if (i && this.canSeeItem(viewer, i)) return this.entryForItem(i, folders);
    return null;
  }

  /** Finds a folder by a path such as "Nuit Blanche/Repérages" (names, any case). */
  folderByPath(viewer: Viewer, path: string): Folder | null {
    const names = splitPath(path);
    if (!names.length) return null;
    const folders = [...this.visibleFolders(viewer).values()];
    let parent: string | null = null;
    let found: Folder | null = null;
    for (const name of names) {
      found = folders.find((f) => f.parent_id === parent && fold(f.name) === fold(name)) ?? null;
      if (!found) return null;
      parent = found.id;
    }
    return found;
  }

  /** A folder id, or a path of names. */
  findFolder(viewer: Viewer, idOrPath: string): Folder | null {
    const byId = this.visibleFolders(viewer).get(idOrPath);
    return byId ?? this.folderByPath(viewer, idOrPath);
  }

  // ---------- writing ----------

  createFolder(viewer: Viewer, input: { name: string; parentId?: string | null; icon?: string | null; description?: string | null }): Folder {
    const name = cleanName(input.name);
    const parentId = input.parentId || null;
    if (parentId && !this.canSeeFolder(viewer, parentId)) throw new LibraryError(404, "Folder not found.");
    if (parentId) this.mustBeAllowed(viewer, parentId, "edit");
    else if (viewer.role === "guest") throw new LibraryError(403, "Guests work inside the projects they were invited to.");
    const existing = this.allFolders(viewer.workspaceId).find((f) => f.parent_id === parentId && fold(f.name) === fold(name));
    if (existing && this.canSeeFolder(viewer, existing.id)) return existing;
    const folder: Folder = {
      id: `fld_${randomUUID()}`,
      workspace_id: viewer.workspaceId,
      parent_id: parentId,
      name,
      icon: input.icon?.trim() || null,
      description: input.description?.trim() || null,
      restricted: 0,
      created_by: viewer.userId,
      created_at: new Date().toISOString(),
    };
    this.db
      .prepare("INSERT INTO lib_folders (id, workspace_id, parent_id, name, icon, description, restricted, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)")
      .run(folder.id, folder.workspace_id, folder.parent_id, folder.name, folder.icon, folder.description, folder.created_by, folder.created_at);
    return folder;
  }

  /** Creates every missing folder along a path ("Projet/Dossier/Sous-dossier") and returns the last one. */
  ensurePath(viewer: Viewer, path: string): Folder {
    const names = splitPath(path);
    if (!names.length) throw new LibraryError(400, "Give a folder name.");
    let parent: Folder | null = null;
    for (const name of names) parent = this.createFolder(viewer, { name, parentId: parent?.id ?? null });
    return parent!;
  }

  updateFolder(viewer: Viewer, id: string, patch: { name?: string; parentId?: string | null; icon?: string | null; description?: string | null }): Folder {
    const folder = this.mustSeeFolder(viewer, id);
    this.mustBeAllowed(viewer, id, folder.parent_id ? "edit" : "settings");
    const name = patch.name !== undefined ? cleanName(patch.name) : folder.name;
    let parentId = folder.parent_id;
    if (patch.parentId !== undefined) {
      parentId = patch.parentId || null;
      if (parentId) {
        this.mustSeeFolder(viewer, parentId);
        this.mustBeAllowed(viewer, parentId, "edit");
        if (this.pathOf(parentId).some((f) => f.id === id)) throw new LibraryError(400, "A folder cannot go inside itself.");
      }
    }
    const icon = patch.icon !== undefined ? patch.icon?.trim() || null : folder.icon;
    const description = patch.description !== undefined ? patch.description?.trim() || null : folder.description;
    this.db.prepare("UPDATE lib_folders SET name = ?, parent_id = ?, icon = ?, description = ? WHERE id = ?").run(name, parentId, icon, description, id);
    return this.folder(id)!;
  }

  /** Archives a project (hidden from the list, nothing deleted) or brings it back. */
  archiveProject(viewer: Viewer, id: string, archived: boolean): Folder {
    const folder = this.mustSeeFolder(viewer, id);
    if (folder.parent_id) throw new LibraryError(400, "Only a project can be archived.");
    this.mustBeAllowed(viewer, id, "settings");
    this.db.prepare("UPDATE lib_folders SET archived_at = ? WHERE id = ?").run(archived ? new Date().toISOString() : null, id);
    return this.folder(id)!;
  }

  /**
   * Puts a folder in the archives. Everything it holds goes with it: nobody sees or opens it any more, and
   * restoreFolder brings all of it back as it was. A folder that holds something needs `contents: true`.
   */
  deleteFolder(viewer: Viewer, id: string, opts: { contents?: boolean } = {}): void {
    const inside = this.mayDeleteFolder(viewer, id);
    const items = this.db.prepare("SELECT folder_id FROM lib_items WHERE workspace_id = ? AND folder_id IS NOT NULL AND deleted_at IS NULL").all(viewer.workspaceId) as { folder_id: string }[];
    const media = this.mediaCounts(viewer.workspaceId);
    const empty = inside.size === 1 && !items.some((i) => inside.has(i.folder_id)) && !media.has(id);
    if (!empty && !opts.contents) throw new LibraryError(409, "This folder is not empty. Move what it holds first.");
    this.db.prepare("UPDATE lib_folders SET deleted_at = ?, deleted_by = ? WHERE id = ?").run(new Date().toISOString(), viewer.userId, id);
  }

  /** The media library keeps its own table; it is not there when the library runs alone. */
  private hasMedia(): boolean {
    return !!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'mediatheque_items'").get();
  }

  /** How many photos, videos and sounds were sent to each folder (not those of its sub-folders). */
  mediaCounts(workspaceId: string): Map<string, number> {
    if (!this.hasMedia()) return new Map();
    const rows = this.db.prepare("SELECT folder_id, COUNT(*) AS n FROM mediatheque_items WHERE workspace_id = ? AND folder_id IS NOT NULL AND deleted = 0 AND source_kind = 'upload' GROUP BY folder_id").all(workspaceId) as { folder_id: string; n: number }[];
    return new Map(rows.map((r) => [r.folder_id, r.n]));
  }

  /** The thumbnails of the last three of them, for the folder's card. */
  mediaThumbs(workspaceId: string): Map<string, string[]> {
    const out = new Map<string, string[]>();
    if (!this.hasMedia()) return out;
    const rows = this.db
      .prepare(
        `SELECT folder_id, file_id, file_name FROM (
           SELECT m.folder_id, f.id AS file_id, f.name AS file_name, ROW_NUMBER() OVER (PARTITION BY m.folder_id ORDER BY m.created_at DESC, m.id) AS place
           FROM mediatheque_items m JOIN media_files f ON f.id = COALESCE(m.thumb_file, CASE WHEN m.kind = 'image' THEN m.preview_file END) AND f.state = 'complete'
           WHERE m.workspace_id = ? AND m.folder_id IS NOT NULL AND m.deleted = 0 AND m.source_kind = 'upload'
         ) WHERE place <= 3 ORDER BY folder_id, place`,
      )
      .all(workspaceId) as { folder_id: string; file_id: string; file_name: string }[];
    for (const r of rows) out.set(r.folder_id, [...(out.get(r.folder_id) ?? []), `/id/media/${r.file_id}/${encodeURIComponent(r.file_name)}`]);
    return out;
  }

  /** How many photos, videos and sounds a folder holds, sub-folders included, in the archives or not. */
  mediaBelow(folder: Folder): number {
    const counts = this.mediaCounts(folder.workspace_id);
    if (!counts.size) return 0;
    const every = this.db.prepare("SELECT * FROM lib_folders WHERE workspace_id = ?").all(folder.workspace_id) as unknown as Folder[];
    return [...below(every, [folder.id])].reduce((sum, id) => sum + (counts.get(id) ?? 0), 0);
  }

  /** Refuses what this person may not delete. Gives the folder and those inside. */
  mayDeleteFolder(viewer: Viewer, id: string): Set<string> {
    const folder = this.mustSeeFolder(viewer, id);
    this.mustBeAllowed(viewer, id, folder.parent_id ? "edit" : "settings");
    const inside = below(this.allFolders(viewer.workspaceId), [id]);
    const seen = this.visibleFolders(viewer);
    if ([...inside].some((f) => !seen.has(f))) throw new LibraryError(403, "This folder holds a restricted folder you do not see. Ask a project lead to delete it.");
    return inside;
  }

  /** The folders in the archives that this person may bring back, the last deleted first. */
  deletedFolders(viewer: Viewer): Folder[] {
    const rows = this.db.prepare("SELECT * FROM lib_folders WHERE workspace_id = ? AND deleted_at IS NOT NULL AND erased_at IS NULL ORDER BY deleted_at DESC").all(viewer.workspaceId) as unknown as Folder[];
    const seen = this.visibleFolders(viewer);
    return rows.filter((f) => (!f.parent_id || seen.has(f.parent_id)) && this.capsInArchives(viewer, f).has(f.parent_id ? "edit" : "settings"));
  }

  /** Brings a folder back from the archives, with everything it held, to the place it had. */
  restoreFolder(viewer: Viewer, id: string): Folder {
    const folder = this.deletedFolders(viewer).find((f) => f.id === id);
    if (!folder) throw new LibraryError(404, "Folder not found.");
    this.db.prepare("UPDATE lib_folders SET deleted_at = NULL, deleted_by = NULL WHERE id = ?").run(id);
    return this.folder(id)!;
  }

  /** The person's rights on a folder of the archives. A restricted folder stays unknown to others. */
  private capsInArchives(viewer: Viewer, f: Folder): Set<Cap> {
    const role = this.projectRoleIn(viewer, f);
    if (!role) return new Set();
    if (role === LEAD) return new Set(CAPS);
    if (f.parent_id && f.restricted && f.created_by !== viewer.userId && !this.accessOf(f.id).includes(viewer.userId)) return new Set();
    return this.access.capsOf(viewer.workspaceId, this.projectIdOf(f.id), role);
  }

  /**
   * Puts a page of any kind in the archives: nobody opens it any more, a link to it included. A page the library
   * does not know yet (published and never filed) gets its line here.
   */
  deletePage(viewer: Viewer, input: { kind: string; ref: string; title: string; url?: string | null }): Item {
    if (!(ITEM_KINDS as readonly string[]).includes(input.kind)) throw new LibraryError(400, `kind must be one of ${ITEM_KINDS.join(", ")}.`);
    const kind = input.kind as ItemKind;
    this.mustHold(viewer, kind, input.ref);
    let rows = this.itemsByRef(input.ref, sameThing(kind)).filter((i) => i.workspace_id === viewer.workspaceId);
    if (!rows.length) rows = [this.upsertItem(viewer, input)];
    // Editing a page one was invited to is not enough to take it away from the team.
    for (const row of rows) this.mustBeAllowed(viewer, row.folder_id, "edit");
    const put = this.db.prepare("UPDATE lib_items SET deleted_at = ?, deleted_by = ? WHERE id = ?");
    const now = new Date().toISOString();
    for (const row of rows) put.run(now, viewer.userId, row.id);
    return this.item((rows.find((i) => i.folder_id) ?? rows[0]!).id)!;
  }

  /** The pages in the archives that this person may bring back, the last deleted first. Those of a deleted folder wait for it. */
  deletedPages(viewer: Viewer): Item[] {
    const rows = this.db.prepare("SELECT * FROM lib_items WHERE workspace_id = ? AND deleted_at IS NOT NULL AND erased_at IS NULL ORDER BY deleted_at DESC, folder_id IS NULL").all(viewer.workspaceId) as unknown as Item[];
    const once = new Set<string>();
    return rows.filter((i) => {
      if (once.has(i.ref) || !this.allowed(viewer, i.folder_id, "edit")) return false;
      once.add(i.ref);
      return true;
    });
  }

  /** Brings a page back from the archives, where it was. */
  restorePage(viewer: Viewer, id: string): Item {
    const item = this.deletedPages(viewer).find((i) => i.id === id);
    if (!item) throw new LibraryError(404, "Item not found.");
    for (const row of this.itemsByRef(item.ref, sameThing(item.kind))) {
      if (row.workspace_id === viewer.workspaceId) this.db.prepare("UPDATE lib_items SET deleted_at = NULL, deleted_by = NULL WHERE id = ?").run(row.id);
    }
    return this.item(id)!;
  }

  /**
   * Who may erase for good: whoever leads the project (the team's owner and admins outside any project), and
   * someone who deleted a page they had made.
   */
  mayErase(viewer: Viewer, at: { folder: Folder } | { page: Item }): boolean {
    if ("folder" in at) return this.capsInArchives(viewer, at.folder).has("settings");
    const { page } = at;
    return this.allowed(viewer, page.folder_id, "settings") || (page.created_by === viewer.userId && page.deleted_by === viewer.userId);
  }

  /** Every page of a folder and below it, in the archives or not, that is still to erase. */
  pagesToErase(folder: Folder): Item[] {
    const every = this.db.prepare("SELECT * FROM lib_folders WHERE workspace_id = ?").all(folder.workspace_id) as unknown as Folder[];
    const inside = below(every, [folder.id]);
    const rows = this.db.prepare("SELECT * FROM lib_items WHERE workspace_id = ? AND folder_id IS NOT NULL AND erased_at IS NULL").all(folder.workspace_id) as unknown as Item[];
    return rows.filter((i) => inside.has(i.folder_id!));
  }

  /**
   * Whether nobody may open this page any more, from any side (its public link too): it is in the archives, or in a
   * folder that is. A page listed twice counts where it is filed; one the library does not know is not gone.
   */
  isGone(ref: string, kinds: readonly ItemKind[] = ITEM_KINDS): boolean {
    const rows = this.itemsByRef(ref, kinds);
    const live = rows.filter((row) => {
      if (row.deleted_at || this.pathOf(row.folder_id).some((f) => f.deleted_at)) return false;
      return row.folder_id !== null || !rows.some((r) => r.workspace_id === row.workspace_id && r.folder_id);
    });
    return rows.length > 0 && !live.length;
  }

  /** The archives forget a page: its line stays, empty, so that it never opens again. */
  forgetPage(item: Item): void {
    const now = new Date().toISOString();
    for (const row of this.itemsByRef(item.ref, sameThing(item.kind))) {
      if (row.workspace_id !== item.workspace_id) continue;
      this.db.prepare("UPDATE lib_items SET title = '', url = NULL, deleted_at = COALESCE(deleted_at, ?), erased_at = ? WHERE id = ?").run(now, now, row.id);
      this.db.prepare("DELETE FROM lib_links WHERE from_id = ? OR to_id = ?").run(row.id, row.id);
    }
  }

  /** The same for a folder and those inside, once all their pages are erased. */
  forgetFolder(folder: Folder): void {
    const every = this.db.prepare("SELECT * FROM lib_folders WHERE workspace_id = ?").all(folder.workspace_id) as unknown as Folder[];
    const now = new Date().toISOString();
    for (const id of below(every, [folder.id])) {
      this.db.prepare("UPDATE lib_folders SET name = '', description = NULL, deleted_at = COALESCE(deleted_at, ?), erased_at = ? WHERE id = ?").run(now, now, id);
      for (const table of ["lib_favorites", "lib_sets"]) this.db.prepare(`DELETE FROM ${table} WHERE folder_id = ?`).run(id);
    }
  }

  // ---------- favourites: the projects and folders each person keeps in their side menu ----------

  favorites(viewer: Viewer): Set<string> {
    return new Set((this.db.prepare("SELECT folder_id FROM lib_favorites WHERE user_id = ?").all(viewer.userId) as { folder_id: string }[]).map((r) => r.folder_id));
  }

  /** Only for this person: seeing the folder is enough. */
  setFavorite(viewer: Viewer, id: string, on: boolean): void {
    this.mustSeeFolder(viewer, id);
    if (on) this.db.prepare("INSERT OR IGNORE INTO lib_favorites (user_id, folder_id, created_at) VALUES (?, ?, ?)").run(viewer.userId, id, new Date().toISOString());
    else this.db.prepare("DELETE FROM lib_favorites WHERE user_id = ? AND folder_id = ?").run(viewer.userId, id);
  }

  /** Opens a folder to the whole team, or restricts it to some people (owners and admins always see it). */
  setAccess(viewer: Viewer, id: string, input: { restricted: boolean; userIds: string[] }): void {
    const folder = this.mustSeeFolder(viewer, id);
    const manager = folder.created_by === viewer.userId || this.allowed(viewer, id, "members");
    if (!manager) throw new LibraryError(403, "Only its creator and the project's leads can change who sees this folder.");
    this.db.prepare("UPDATE lib_folders SET restricted = ? WHERE id = ?").run(input.restricted ? 1 : 0, id);
    this.db.prepare("DELETE FROM lib_folder_access WHERE folder_id = ?").run(id);
    if (input.restricted) {
      const add = this.db.prepare("INSERT OR IGNORE INTO lib_folder_access (folder_id, user_id) VALUES (?, ?)");
      for (const userId of new Set([...input.userIds, viewer.userId])) add.run(id, userId);
    }
  }

  accessOf(id: string): string[] {
    return (this.db.prepare("SELECT user_id FROM lib_folder_access WHERE folder_id = ?").all(id) as { user_id: string }[]).map((r) => r.user_id);
  }

  /** Records a page, deck, document or sheet. Same kind + ref again updates it (and moves it when a folder is given). */
  upsertItem(viewer: Viewer, input: { kind: string; ref: string; title: string; url?: string | null; folderId?: string | null }): Item {
    if (!(ITEM_KINDS as readonly string[]).includes(input.kind)) throw new LibraryError(400, `kind must be one of ${ITEM_KINDS.join(", ")}.`);
    const kind = input.kind as ItemKind;
    const ref = String(input.ref ?? "").trim();
    if (!ref) throw new LibraryError(400, "ref is required.");
    const title = cleanName(input.title);
    const url = cleanUrl(input.url);
    if (input.folderId) this.mustSeeFolder(viewer, input.folderId);
    if (input.folderId !== undefined) this.mustBeAllowed(viewer, input.folderId || null, "edit");
    this.mustHold(viewer, kind, ref);
    const now = new Date().toISOString();
    const existing = this.itemByRef(viewer.workspaceId, kind, ref);
    if (existing) {
      if (!this.canSeeItem(viewer, existing)) throw new LibraryError(404, "Item not found.");
      this.mustEdit(viewer, existing);
      if (input.folderId !== undefined && (input.folderId || null) !== existing.folder_id) this.mustBeAllowed(viewer, existing.folder_id, "edit");
      const folderId = input.folderId !== undefined ? input.folderId || null : existing.folder_id;
      this.db
        .prepare("UPDATE lib_items SET title = ?, url = COALESCE(?, url), folder_id = ?, updated_at = ? WHERE id = ?")
        .run(title, url, folderId, now, existing.id);
      return this.item(existing.id)!;
    }
    if (input.folderId === undefined) this.mustBeAllowed(viewer, null, "edit");
    const id = `itm_${randomUUID()}`;
    this.db
      .prepare("INSERT INTO lib_items (id, workspace_id, folder_id, kind, ref, title, url, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, viewer.workspaceId, input.folderId || null, kind, ref, title, url, viewer.userId, now, now);
    return this.item(id)!;
  }

  updateItem(viewer: Viewer, id: string, patch: { folderId?: string | null; title?: string }): Item {
    const item = this.item(id);
    if (!item || !this.canSeeItem(viewer, item)) throw new LibraryError(404, "Item not found.");
    this.mustEdit(viewer, item);
    this.mustHold(viewer, item.kind, item.ref);
    const folderId = patch.folderId !== undefined ? patch.folderId || null : item.folder_id;
    if (folderId !== item.folder_id) this.mustBeAllowed(viewer, item.folder_id, "edit");
    if (folderId) this.mustSeeFolder(viewer, folderId);
    if (folderId !== item.folder_id) this.mustBeAllowed(viewer, folderId, "edit");
    const title = patch.title !== undefined ? cleanName(patch.title) : item.title;
    this.db.prepare("UPDATE lib_items SET folder_id = ?, title = ?, updated_at = ? WHERE id = ?").run(folderId, title, new Date().toISOString(), id);
    return this.item(id)!;
  }

  /** Replaces what one document or page links to. Unknown or hidden targets are dropped. */
  setLinks(viewer: Viewer, fromId: string, toIds: string[]): string[] {
    if (!this.resolve(viewer, fromId)) throw new LibraryError(404, "Source not found.");
    const kept = [...new Set(toIds.map(String))].filter((to) => to !== fromId && this.resolve(viewer, to));
    this.db.prepare("DELETE FROM lib_links WHERE from_id = ?").run(fromId);
    const add = this.db.prepare("INSERT INTO lib_links (workspace_id, from_id, to_id, created_at) VALUES (?, ?, ?, ?)");
    const now = new Date().toISOString();
    for (const to of kept) add.run(viewer.workspaceId, fromId, to, now);
    return kept;
  }

  /** What links to this project, folder or item ("links to this page"). */
  backlinks(viewer: Viewer, toId: string): Entry[] {
    const rows = this.db.prepare("SELECT from_id FROM lib_links WHERE to_id = ? AND workspace_id = ?").all(toId, viewer.workspaceId) as { from_id: string }[];
    return rows.map((r) => this.resolve(viewer, r.from_id)).filter((e): e is Entry => !!e);
  }

  /** What this document or page links to. */
  outlinks(viewer: Viewer, fromId: string): Entry[] {
    const rows = this.db.prepare("SELECT to_id FROM lib_links WHERE from_id = ? AND workspace_id = ?").all(fromId, viewer.workspaceId) as { to_id: string }[];
    return rows.map((r) => this.resolve(viewer, r.to_id)).filter((e): e is Entry => !!e);
  }

  // ---------- sets: pages of any kind tied together by a floating tab bar ----------

  private setRow(folderId: string): SetEntry[] | null {
    const row = this.db.prepare("SELECT entries FROM lib_sets WHERE folder_id = ?").get(folderId) as { entries: string } | undefined;
    if (!row) return null;
    try {
      const parsed = JSON.parse(row.entries) as SetEntry[];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  /** The set made from this folder, with only the tabs this person may see. Null when the folder is not a set. */
  setOf(viewer: Viewer, folderId: string): PageSet | null {
    const folders = this.visibleFolders(viewer);
    const folder = folders.get(folderId);
    if (!folder) return null;
    const entries = this.setRow(folderId);
    if (!entries) return null;
    const tabs: PageSet["tabs"] = [];
    for (const entry of entries) {
      const item = this.item(entry.item_id);
      if (!item || !this.canSeeItem(viewer, item)) continue;
      tabs.push({ item_id: item.id, label: entry.label || item.title, kind: item.kind, ref: item.ref, url: latestUrl(this.entryForItem(item, folders).url) });
    }
    const root = this.pathOf(folder.id, folders)[0] ?? null;
    return {
      folder: { id: folder.id, title: folder.name },
      project: root ? { id: root.id, title: root.name, icon: root.icon } : null,
      tabs,
    };
  }

  /**
   * Makes a folder a set: its tabs, in order, each with a short label (the page's title when empty).
   * Pages must sit in the same project. An empty list turns the set off; the pages stay where they are.
   */
  saveSet(viewer: Viewer, folderId: string, entries: { item_id: string; label?: string }[]): PageSet | null {
    const folder = this.mustSeeFolder(viewer, folderId);
    this.mustBeAllowed(viewer, folderId, "edit");
    if (!entries.length) {
      this.db.prepare("DELETE FROM lib_sets WHERE folder_id = ?").run(folderId);
      return null;
    }
    const project = this.projectIdOf(folder.id);
    const seen = new Set<string>();
    const clean: SetEntry[] = [];
    for (const entry of entries) {
      const item = this.item(String(entry.item_id ?? ""));
      if (!item || !this.canSeeItem(viewer, item)) throw new LibraryError(404, `Item not found: ${entry.item_id}.`);
      if (this.projectIdOf(item.folder_id) !== project) throw new LibraryError(400, `"${item.title}" is in another project. A set only holds pages of its own project.`);
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      const label = String(entry.label ?? "").replace(/\s+/g, " ").trim();
      if (label.length > 60) throw new LibraryError(400, "Tab labels are at most 60 characters.");
      clean.push({ item_id: item.id, label });
    }
    if (clean.length > 30) throw new LibraryError(400, "A set holds at most 30 pages.");
    this.db
      .prepare("INSERT INTO lib_sets (folder_id, entries, updated_by, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(folder_id) DO UPDATE SET entries = excluded.entries, updated_by = excluded.updated_by, updated_at = excluded.updated_at")
      .run(folderId, JSON.stringify(clean), viewer.userId, new Date().toISOString());
    return this.setOf(viewer, folderId);
  }

  /**
   * Puts the tabs of a set in a new order (drag and drop in the tab bar). Labels stay as they are. Tabs the
   * caller does not list (one they may not see, or one added meanwhile) keep their place after the others.
   */
  reorderSet(viewer: Viewer, folderId: string, itemIds: string[]): PageSet | null {
    this.mustSeeFolder(viewer, folderId);
    this.mustBeAllowed(viewer, folderId, "edit");
    const entries = this.setRow(folderId);
    if (!entries) throw new LibraryError(404, "This folder is not a set.");
    const byId = new Map(entries.map((e) => [e.item_id, e]));
    const listed = [...new Set(itemIds.map(String))].filter((id) => byId.has(id));
    const rest = entries.filter((e) => !listed.includes(e.item_id));
    const next = [...listed.map((id) => byId.get(id)!), ...rest];
    this.db.prepare("UPDATE lib_sets SET entries = ?, updated_by = ?, updated_at = ? WHERE folder_id = ?").run(JSON.stringify(next), viewer.userId, new Date().toISOString(), folderId);
    return this.setOf(viewer, folderId);
  }

  /**
   * Adds a page as the last tab of a set (the « + » of the tab bar). The page is an item already filed
   * ({item_id}) or one a brick just made ({kind, ref, title, url}): it is filed in the set's folder first.
   * Starts the set if the folder was not one yet.
   */
  addToSet(viewer: Viewer, folderId: string, page: { item_id?: string; kind?: string; ref?: string; title?: string; url?: string | null; move?: boolean }): PageSet | null {
    this.mustSeeFolder(viewer, folderId);
    this.mustBeAllowed(viewer, folderId, "edit");
    let itemId = String(page.item_id ?? "");
    // A page found by its pasted link that lives outside the project (or outside any folder) comes into the set's folder.
    if (itemId && page.move) {
      const item = this.item(itemId);
      if (item && this.projectIdOf(item.folder_id) !== this.projectIdOf(folderId)) this.updateItem(viewer, itemId, { folderId });
    }
    if (!itemId) {
      if (!page.kind || !(ITEM_KINDS as readonly string[]).includes(page.kind) || !page.ref) throw new LibraryError(400, "Give item_id, or kind and ref of the page to add.");
      itemId = this.upsertItem(viewer, { kind: page.kind, ref: String(page.ref), title: String(page.title ?? "") || tr("Sans titre"), url: page.url ?? null, folderId }).id;
    }
    const entries = this.setRow(folderId) ?? [];
    return this.saveSet(viewer, folderId, [...entries.filter((e) => e.item_id !== itemId), { item_id: itemId, label: "" }]);
  }

  /** Takes a page out of a set (« Détacher »). The page itself stays where it is. */
  removeFromSet(viewer: Viewer, folderId: string, itemId: string): PageSet | null {
    this.mustSeeFolder(viewer, folderId);
    this.mustBeAllowed(viewer, folderId, "edit");
    const entries = this.setRow(folderId) ?? [];
    return this.saveSet(viewer, folderId, entries.filter((e) => e.item_id !== itemId));
  }

  /** Pages of the set's project that could become a tab, best matches first (the « + » of the tab bar). */
  setCandidates(viewer: Viewer, folderId: string, query: string, limit = 8): { item_id: string; title: string; kind: Brick; folder: string | null; move?: boolean; in_set?: boolean }[] {
    this.mustSeeFolder(viewer, folderId);
    const project = this.projectIdOf(folderId);
    const inSet = new Set((this.setRow(folderId) ?? []).map((e) => e.item_id));
    const { folders, items } = this.tree(viewer);
    const names = new Map(folders.map((f) => [f.id, f.name]));
    // A pasted link or id: that page, wherever it is. Outside the project, adding it moves it into the set's folder.
    const pasted = this.itemFromLink(viewer, query);
    if (pasted) {
      const elsewhere = this.projectIdOf(pasted.folder_id) !== project;
      const where = pasted.folder_id ? names.get(pasted.folder_id) ?? null : null;
      return [{ item_id: pasted.id, title: pasted.title, kind: brickOf(pasted.kind, pasted.ref), folder: where, ...(elsewhere ? { move: true } : {}), ...(inSet.has(pasted.id) ? { in_set: true } : {}) }];
    }
    const q = fold(query.trim());
    const scored: { i: Item; s: number }[] = [];
    for (const i of items) {
      if (inSet.has(i.id) || this.projectIdOf(i.folder_id) !== project) continue;
      const t = fold(i.title);
      const s = !q ? (i.folder_id === folderId ? 2 : 1) : t.startsWith(q) ? 3 : t.split(/\s+/).some((w) => w.startsWith(q)) ? 2 : t.includes(q) ? 1 : 0;
      if (s) scored.push({ i, s });
    }
    return scored
      .sort((a, b) => b.s - a.s || a.i.title.localeCompare(b.i.title))
      .slice(0, limit)
      .map(({ i }) => ({ item_id: i.id, title: i.title, kind: brickOf(i.kind, i.ref), folder: i.folder_id ? names.get(i.folder_id) ?? null : null }));
  }

  /**
   * The page a pasted link or id points to: …/artifacts/<id>, /review?artifact=<id>, /id/write/d/<id>,
   * /id/sheet/<id>, /id/canvas/<id>, /id/deck/<id>, /id/library/go/<id> or /id/library/i/<id>, or a bare id.
   */
  itemFromLink(viewer: Viewer, text: string): Item | null {
    const raw = text.trim();
    if (!raw || /\s/.test(raw)) return null;
    let path = raw, artifact: string | null = null;
    try {
      const u = new URL(raw);
      path = u.pathname;
      artifact = u.searchParams.get("artifact");
    } catch {
      // not an address: a bare id
    }
    const ids: { kind?: ItemKind; ref: string }[] = [];
    const m = path.match(/\/(?:artifacts|id\/deck)\/([^/?#]+)/) ?? null;
    if (artifact) ids.push({ ref: artifact });
    if (m) ids.push({ ref: decodeURIComponent(m[1]!) });
    let k: RegExpMatchArray | null;
    if ((k = path.match(/\/id\/write\/d\/([^/?#]+)/))) ids.push({ kind: "write", ref: decodeURIComponent(k[1]!) });
    if ((k = path.match(/\/id\/sheet\/([^/?#]+)/))) ids.push({ kind: "sheet", ref: decodeURIComponent(k[1]!) });
    if ((k = path.match(/\/id\/canvas\/([^/?#]+)/))) ids.push({ kind: "board", ref: decodeURIComponent(k[1]!) });
    if ((k = path.match(/\/id\/library\/(?:go|i)\/([^/?#]+)/))) ids.push({ ref: decodeURIComponent(k[1]!) });
    if (!ids.length && /^[A-Za-z0-9_-]{6,}$/.test(raw)) ids.push({ ref: raw });
    for (const { kind, ref } of ids) {
      const byId = this.item(ref);
      if (byId && this.canSeeItem(viewer, byId)) return byId;
      for (const k2 of kind ? [kind] : [...ITEM_KINDS]) {
        const found = this.itemByRef(viewer.workspaceId, k2, ref);
        if (found && this.canSeeItem(viewer, found)) return found;
      }
    }
    return null;
  }

  /**
   * The set to show on a page: the closest folder above the page that is a set and lists it.
   * The page is found by its item id, or by the id its brick knows (ref: an artifact, a document, a sheet…).
   */
  setForPage(viewer: Viewer, page: { itemId?: string; ref?: string; kind?: string }): (PageSet & { current: string }) | null {
    let item: Item | null = null;
    if (page.itemId) item = this.item(page.itemId);
    else if (page.ref) {
      const kinds = page.kind && (ITEM_KINDS as readonly string[]).includes(page.kind) ? [page.kind as ItemKind] : [...ITEM_KINDS];
      for (const kind of kinds) if ((item = this.itemByRef(viewer.workspaceId, kind, page.ref))) break;
    }
    if (!item || !this.canSeeItem(viewer, item)) return null;
    for (const folder of this.pathOf(item.folder_id).reverse()) {
      const entries = this.setRow(folder.id);
      if (!entries?.some((e) => e.item_id === item!.id)) continue;
      const set = this.setOf(viewer, folder.id);
      if (set) return { ...set, current: item.id };
    }
    return null;
  }

  /**
   * A page that is in no set yet: a set of one tab (the page itself) in its folder, not saved, so the tab bar can
   * offer « + » to group it with other pages (18 Dec: there was no way in from a lone page). Null when the person
   * may not change that folder, or the page is not filed.
   */
  setStarter(viewer: Viewer, page: { itemId?: string; ref?: string; kind?: string }): (PageSet & { current: string; starting: true }) | null {
    let item: Item | null = null;
    if (page.itemId) item = this.item(page.itemId);
    else if (page.ref) {
      const kinds = page.kind && (ITEM_KINDS as readonly string[]).includes(page.kind) ? [page.kind as ItemKind] : [...ITEM_KINDS];
      for (const kind of kinds) if ((item = this.itemByRef(viewer.workspaceId, kind, page.ref))) break;
    }
    if (!item || !item.folder_id || !this.canSeeItem(viewer, item) || !this.allowed(viewer, item.folder_id, "edit")) return null;
    const folders = this.visibleFolders(viewer);
    const folder = folders.get(item.folder_id);
    if (!folder) return null;
    const root = this.pathOf(folder.id, folders)[0] ?? null;
    return {
      folder: { id: folder.id, title: folder.name },
      project: root ? { id: root.id, title: root.name, icon: root.icon } : null,
      tabs: [{ item_id: item.id, label: item.title, kind: item.kind, ref: item.ref, url: latestUrl(this.entryForItem(item, folders).url) }],
      current: item.id,
      starting: true,
    };
  }

  /** Every set the person may see, by folder id (for the sidebar). */
  setFolders(viewer: Viewer): string[] {
    const folders = this.visibleFolders(viewer);
    return (this.db.prepare("SELECT folder_id FROM lib_sets").all() as { folder_id: string }[]).map((r) => r.folder_id).filter((id) => folders.has(id));
  }

  private mustSeeFolder(viewer: Viewer, id: string): Folder {
    const f = this.visibleFolders(viewer).get(id);
    if (!f) throw new LibraryError(404, "Folder not found.");
    return f;
  }
}

/**
 * A page's link always opens its newest version. Review links that artifact-server hands out
 * name the version they were made for (?version=…); without it the page follows the newest one.
 */
export function latestUrl(url: string): string {
  if (!url.includes("version=")) return url;
  try {
    const absolute = !url.startsWith("/");
    const u = new URL(url, "http://local");
    if (u.pathname !== "/review" || !u.searchParams.has("artifact")) return url;
    u.searchParams.delete("version");
    return absolute ? u.href : `${u.pathname}${u.search}${u.hash}`;
  } catch {
    return url;
  }
}

/** These folders and every folder under them. */
function below(folders: readonly Folder[], ids: readonly string[]): Set<string> {
  const kids = new Map<string, string[]>();
  for (const f of folders) if (f.parent_id) kids.set(f.parent_id, [...(kids.get(f.parent_id) ?? []), f.id]);
  const out = new Set<string>();
  const todo = [...ids];
  for (let id = todo.pop(); id !== undefined; id = todo.pop()) {
    if (out.has(id)) continue;
    out.add(id);
    todo.push(...(kids.get(id) ?? []));
  }
  return out;
}

function fold(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

function splitPath(path: string): string[] {
  return String(path ?? "")
    .split("/")
    .map((s) => s.trim())
    .filter(Boolean);
}

function cleanName(name: unknown): string {
  const s = String(name ?? "").replace(/\s+/g, " ").trim();
  if (!s) throw new LibraryError(400, "A name is required.");
  if (s.length > MAX_NAME) throw new LibraryError(400, `Names are at most ${MAX_NAME} characters.`);
  if (s.includes("/")) throw new LibraryError(400, 'Names cannot contain "/".');
  return s;
}

function cleanUrl(url: unknown): string | null {
  if (url === undefined || url === null || url === "") return null;
  const s = String(url).trim();
  if (s.startsWith("/") && !s.startsWith("//")) return s;
  try {
    const u = new URL(s);
    if (u.protocol === "https:" || u.protocol === "http:") return u.href;
  } catch {}
  throw new LibraryError(400, "url must be an http(s) address or a path.");
}
