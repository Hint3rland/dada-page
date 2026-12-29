import type { DatabaseSync } from "node:sqlite";
import express, { type Request, type Response, type Router } from "express";
import type { Canvases } from "./canvas.ts";
import { ITEM_KINDS, Library, LibraryError, type Folder, type Item, type ItemKind, type Viewer } from "./library.ts";
import type { Sheets } from "./sheet.ts";

/**
 * The archives: where a deleted project, folder or page goes, until someone brings it back or empties them.
 *
 *   GET    /deleted                {folders, pages}  what the caller may bring back; can_erase says what they may erase
 *   DELETE /pages                  {kind, ref, title, url?}  puts a page of any kind in the archives
 *   PATCH  /pages                  {kind, ref, title}  gives a page another name
 *   POST   /items/:id/restore      brings a page back where it was
 *   POST   /deleted/empty          {ids}  erases these for good → {erased, failed, kept}
 *
 * Mounted under /id/api/library. The changes are for people in their browser only: an agent asks them first
 * (removals.ts).
 */

/** The bricks that keep the content: what core cannot rename or erase by itself. */
export interface PageKeepers {
  sheets: Sheets;
  canvases: Canvases;
  /** Web pages and decks: artifact-server. */
  artifacts: { rename(ref: string, title: string): Promise<void>; erase(ref: string): Promise<void> };
  /** Docs: Dada Write. */
  docs: { rename(viewer: Viewer, ref: string, title: string): Promise<void>; erase(viewer: Viewer, ref: string): Promise<void> };
}

export interface ArchiveDeps {
  library: Library;
  archives: Archives;
  viewer: (res: Response) => Viewer;
  /** The caller is a person in their browser. */
  inBrowser: (res: Response) => boolean;
}

export class Archives {
  constructor(private readonly deps: { library: Library; keepers: () => PageKeepers; nameOf: (userId: string) => string }) {}

  private get db(): DatabaseSync {
    return this.deps.library.db;
  }

  async rename(viewer: Viewer, input: { kind: ItemKind; ref: string; title: string; url?: string | null }): Promise<Item> {
    const { library } = this.deps;
    const { kind, ref } = input;
    const title = input.title.replace(/\s+/g, " ").trim().slice(0, 200);
    if (!title) throw new LibraryError(400, "Give a name.");
    const { rights } = library.rightsOn(viewer, ref);
    if (!rights.has("view")) throw new LibraryError(404, "Item not found.");
    if (!rights.has("edit")) throw new LibraryError(403, "Your role in this project lets you read and comment, not change things.");
    const keepers = this.deps.keepers();
    const actor = { userId: viewer.userId, userName: this.deps.nameOf(viewer.userId), workspaceId: viewer.workspaceId, agent: null };
    if (kind === "sheet") keepers.sheets.rename(actor, ref, title);
    else if (kind === "board") keepers.canvases.rename(actor, ref, title);
    else if (kind === "write") await keepers.docs.rename(viewer, ref, title);
    else await keepers.artifacts.rename(ref, title);
    const known = library.itemByRef(viewer.workspaceId, kind, ref) ?? (kind === "page" || kind === "deck" ? library.itemByRef(viewer.workspaceId, kind === "page" ? "deck" : "page", ref) : null);
    return library.upsertItem(viewer, { kind: known?.kind ?? kind, ref, title, url: known?.url ?? input.url ?? null });
  }

  /**
   * Erases for good, one entry after the other. What a brick could not erase stays in the archives, to try again.
   * Photos and videos are never erased here: a folder that holds some loses its pages and stays in the archives
   * with them (`kept`). Without their folder nobody would find them again.
   */
  async empty(viewer: Viewer, ids: string[]): Promise<{ erased: string[]; failed: string[]; kept: string[] }> {
    const { library } = this.deps;
    const folders = new Map(library.deletedFolders(viewer).map((f) => [f.id, f]));
    const pages = new Map(library.deletedPages(viewer).map((i) => [i.id, i]));
    const todo = [...new Set(ids)].map((id): { id: string; folder?: Folder; pages: Item[] } => {
      const folder = folders.get(id);
      const page = pages.get(id);
      if (!folder && !page) throw new LibraryError(404, "Not in the archives.");
      if (!library.mayErase(viewer, folder ? { folder } : { page: page! })) throw new LibraryError(403, "Only a lead of the project can erase this for good.");
      return folder ? { id, folder, pages: library.pagesToErase(folder) } : { id, pages: [page!] };
    });
    const erased: string[] = [];
    const failed: string[] = [];
    const kept: string[] = [];
    for (const entry of todo) {
      let whole = true;
      for (const page of entry.pages) {
        try {
          await this.erasePage(viewer, page);
        } catch (error) {
          whole = false;
          console.error(`Archives: ${page.kind} ${page.ref} could not be erased:`, (error as Error).message);
        }
      }
      const holdsMedia = !!entry.folder && library.mediaBelow(entry.folder) > 0;
      if (whole && entry.folder && !holdsMedia) library.forgetFolder(entry.folder);
      (!whole ? failed : holdsMedia ? kept : erased).push(entry.id);
    }
    return { erased, failed, kept };
  }

  private async erasePage(viewer: Viewer, page: Item): Promise<void> {
    const { library } = this.deps;
    // Restored meanwhile, or still in use in another team of the same install: its content is not ours to erase.
    const now = library.item(page.id);
    if (!now || now.erased_at) return;
    if (!library.isGone(page.ref)) throw new Error("it is in use");
    const keepers = this.deps.keepers();
    if (page.kind === "write") await keepers.docs.erase(viewer, page.ref);
    else if (page.kind === "sheet") this.eraseSheet(page.ref);
    else if (page.kind === "board") this.eraseCanvas(page.workspace_id, page.ref);
    else await keepers.artifacts.erase(page.ref);
    this.eraseTraces(page);
    library.forgetPage(page);
  }

  private eraseSheet(id: string): void {
    for (const table of ["sheet_items", "sheet_versions"]) this.db.prepare(`DELETE FROM ${table} WHERE sheet_id = ?`).run(id);
    this.db.prepare("DELETE FROM sheets WHERE id = ?").run(id);
  }

  private eraseCanvas(workspaceId: string, id: string): void {
    const { canvases } = this.deps.keepers();
    const files = (this.db.prepare("SELECT hash FROM canvas_files WHERE workspace_id = ?").all(workspaceId) as { hash: string }[]).map((f) => f.hash);
    const held = files.filter((hash) => canvases.fileCanvases(workspaceId, hash).includes(id));
    for (const table of ["canvas_nodes", "canvas_versions", "canvas_file_uses"]) this.db.prepare(`DELETE FROM ${table} WHERE canvas_id = ?`).run(id);
    this.db.prepare("DELETE FROM canvases WHERE id = ?").run(id);
    // Its images go too, unless another canvas shows them.
    for (const hash of held) if (!canvases.fileCanvases(workspaceId, hash).length) this.db.prepare("DELETE FROM canvas_files WHERE hash = ? AND workspace_id = ?").run(hash, workspaceId);
  }

  /** What core keeps about a page: its comments, shared data, link, openings and cover. */
  private eraseTraces({ workspace_id: team, ref }: Item): void {
    const run = (sql: string) => this.db.prepare(sql).run(team, ref);
    run("DELETE FROM comment_roles WHERE thread_id IN (SELECT thread_id FROM comment_meta WHERE workspace_id = ? AND page_id = ?)");
    for (const table of ["comment_meta", "comment_events"]) run(`DELETE FROM ${table} WHERE workspace_id = ? AND page_id = ?`);
    for (const table of ["live_data", "live_pages", "live_consents", "live_requests"]) run(`DELETE FROM ${table} WHERE workspace_id = ? AND page = ?`);
    for (const table of ["share_codes", "share_guests"]) run(`DELETE FROM ${table} WHERE link_id IN (SELECT id FROM share_links WHERE workspace_id = ? AND ref = ?)`);
    run("DELETE FROM share_links WHERE workspace_id = ? AND ref = ?");
    run("DELETE FROM page_views WHERE workspace_id = ? AND ref = ?");
    run("DELETE FROM lib_covers WHERE workspace_id = ? AND ref = ?");
  }
}

export function archiveRoutes(deps: ArchiveDeps): Router {
  const { library, archives } = deps;
  const api = express.Router();
  const json = express.json({ limit: "256kb" });
  const handle = (fn: (viewer: Viewer, req: Request) => unknown, opts: { people?: boolean } = {}) => async (req: Request, res: Response) => {
    try {
      if (opts.people && !deps.inBrowser(res)) throw new LibraryError(403, "Only a person can do this, in Dada Page.");
      res.set("cache-control", "no-store").json(await fn(deps.viewer(res), req));
    } catch (error) {
      if (error instanceof LibraryError) return void res.status(error.status).json({ error: error.message });
      console.error(error);
      res.status(502).json({ error: "Something went wrong." });
    }
  };
  const pageOf = (req: Request) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const kind = String(b.kind ?? "") as ItemKind;
    const ref = String(b.ref ?? "").trim();
    if (!(ITEM_KINDS as readonly string[]).includes(kind) || !ref || ref.length > 200) throw new LibraryError(400, "Give kind and ref.");
    return { kind, ref, title: String(b.title ?? "").trim(), url: typeof b.url === "string" ? b.url : null };
  };

  api.get(
    "/deleted",
    handle((viewer) => ({
      folders: library.deletedFolders(viewer).map((f) => ({ ...library.entryForFolder(f), parent_id: f.parent_id, icon: f.icon, deleted_at: f.deleted_at, pages: new Set(library.pagesToErase(f).map((i) => i.ref)).size, media: library.mediaBelow(f), can_erase: library.mayErase(viewer, { folder: f }) })),
      pages: library.deletedPages(viewer).map((i) => ({ ...library.entryForItem(i), ref: i.ref, deleted_at: i.deleted_at, can_erase: library.mayErase(viewer, { page: i }) })),
    })),
  );
  api.delete(
    "/pages",
    json,
    handle((viewer, req) => {
      const page = pageOf(req);
      return { id: library.deletePage(viewer, { ...page, title: page.title || page.ref }).id };
    }, { people: true }),
  );
  api.patch("/pages", json, handle(async (viewer, req) => library.entryForItem(await archives.rename(viewer, pageOf(req)), library.visibleFolders(viewer)), { people: true }));
  api.post("/items/:id/restore", json, handle((viewer, req) => library.entryForItem(library.restorePage(viewer, String(req.params.id))), { people: true }));
  api.post(
    "/deleted/empty",
    json,
    handle((viewer, req) => {
      const ids = (req.body as { ids?: unknown } | undefined)?.ids;
      if (!Array.isArray(ids) || !ids.length || ids.length > 1000 || !ids.every((x) => typeof x === "string")) throw new LibraryError(400, "Send ids: what to erase.");
      return archives.empty(viewer, ids);
    }, { people: true }),
  );
  return api;
}
