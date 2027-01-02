import { createHash, randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import express, { type Request, type Response, type Router } from "express";
import type { Archives } from "./archives.ts";
import type { Agent } from "./db.ts";
import { LibraryError, type Entry, type Folder, type Item, type Library, type Viewer } from "./library.ts";
import { brickOf, type Brick } from "./workflow.ts";
import { ChatTickets } from "./work-routes.ts";

/**
 * An agent never deletes by itself: it asks, and the person it works for says yes in its chat.
 *
 *   POST /removals              {kind: "delete" | "empty", ids?}  writes the question down, touches nothing
 *   POST /removals/:id          {ticket?: true}  where it stands; the card also gets a ticket for its buttons
 *   POST /removals/:id/answer   {answer: "yes" | "no", ticket? | said?}  the person's answer, done at once
 *
 * "delete" puts pages and folders in the archives. "empty" erases what the archives hold, for good.
 * The yes is worth what the person may do themselves, for exactly what the question named: when a folder holds
 * something else by then, the question is out of date. The server cannot check words the agent passes on
 * (`said`): enough for what can be brought back, never for emptying, which needs the press of a button.
 *
 * Mounted under /id/api/library, for agents only: people have their own menus.
 */
export type RemovalKind = "delete" | "empty";
export type RemovalState = "waiting" | "done" | "refused" | "changed";
/** `media`: the photos, videos and sounds a folder holds. Deleted with it, never erased (archives.ts). */
export type RemovalEntry = Omit<Entry, "kind"> & { kind: Entry["kind"] | Brick; pages: number; media: number };

export interface Removal {
  id: string;
  workspace_id: string;
  user_id: string;
  agent_id: string;
  kind: RemovalKind;
  /** The ids it is about (JSON), and a print of all that goes with them. */
  ids: string;
  print: string;
  status: "waiting" | "done" | "refused";
  /** What the person wrote, as the agent passed it on. */
  said: string | null;
  created_at: string;
  decided_at: string | null;
}

export interface RemovalDeps {
  library: Library;
  archives: Archives;
  viewer: (res: Response) => Viewer;
  agentOf: (req: Request) => Promise<Agent | null>;
  /** Tells the person what was deleted on words the agent passed on. */
  told?: (viewer: Viewer, removal: Removal, titles: string[], agent: Agent) => void;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS lib_removals (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  ids TEXT NOT NULL,
  print TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'waiting',
  said TEXT,
  created_at TEXT NOT NULL,
  decided_at TEXT
);
`;
const MOST = 200;
/** An older question is no longer what the person has in mind. */
const LIVES_MS = 7 * 24 * 3600 * 1000;

type FolderTarget = { folder: Folder; pages: Item[]; media: number };
type Target = FolderTarget | { page: Item };
const isFolder = (t: Target): t is FolderTarget => "folder" in t;
const idOf = (t: Target) => (isFolder(t) ? t.folder.id : t.page.id);
const refsOf = (t: Target) => [...new Set((isFolder(t) ? t.pages : [t.page]).map((i) => i.ref))].sort();
const mediaOf = (t: Target) => (isFolder(t) ? t.media : 0);
const printOf = (targets: Target[]) => createHash("sha256").update(JSON.stringify(targets.map((t) => [idOf(t), refsOf(t), ...(mediaOf(t) ? [mediaOf(t)] : [])]).sort())).digest("hex");

export class Removals {
  constructor(
    private readonly library: Library,
    private readonly archives: Archives,
  ) {
    this.db.exec(SCHEMA);
  }

  private get db(): DatabaseSync {
    return this.library.db;
  }

  ask(viewer: Viewer, agent: Agent, kind: RemovalKind, ids?: string[]): Removal {
    if (kind === "delete" && !ids?.length) throw new LibraryError(400, "Say what to delete.");
    const targets = this.targets(viewer, kind, ids);
    if (!targets.length) throw new LibraryError(404, "The archives hold nothing this person may erase.");
    const id = `rmv_${randomBytes(9).toString("hex")}`;
    this.db
      .prepare("INSERT INTO lib_removals (id, workspace_id, user_id, agent_id, kind, ids, print, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, viewer.workspaceId, viewer.userId, agent.id, kind, JSON.stringify(targets.map(idOf)), printOf(targets), new Date().toISOString());
    return this.of(viewer, agent, id);
  }

  /** Only for the agent that asked, and the person it works for. */
  of(viewer: Viewer, agent: Agent, id: string): Removal {
    const row = this.db.prepare("SELECT * FROM lib_removals WHERE id = ? AND workspace_id = ? AND user_id = ? AND agent_id = ?").get(id, viewer.workspaceId, viewer.userId, agent.id) as Removal | undefined;
    if (!row) throw new LibraryError(404, "No such question.");
    return row;
  }

  look(viewer: Viewer, r: Removal): { state: RemovalState; entries: RemovalEntry[]; pages: number } {
    if (r.status !== "waiting") return { state: r.status, entries: [], pages: 0 };
    const targets = this.current(viewer, r);
    if (!targets) return { state: "changed", entries: [], pages: 0 };
    const entries = targets.map((t) => ({ ...(isFolder(t) ? this.library.entryForFolder(t.folder) : { ...this.library.entryForItem(t.page), kind: brickOf(t.page.kind, t.page.ref) }), pages: refsOf(t).length, media: mediaOf(t) }));
    return { state: "waiting", entries, pages: new Set(targets.flatMap(refsOf)).size };
  }

  async answer(viewer: Viewer, r: Removal, yes: boolean, said: string | null): Promise<{ removal: Removal; titles: string[]; failed: string[]; kept: string[] }> {
    if (r.status !== "waiting") throw new LibraryError(409, r.status === "done" ? "Already done." : "The person already said no.");
    const targets = yes ? this.current(viewer, r) : [];
    if (!targets) throw new LibraryError(409, "What it was about has changed since. Ask again.");
    // Answered once and for all, before anything is touched: a second press finds it closed.
    const closed = this.db.prepare("UPDATE lib_removals SET status = ?, said = ?, decided_at = ? WHERE id = ? AND status = 'waiting'").run(yes ? "done" : "refused", said, new Date().toISOString(), r.id);
    if (Number(closed.changes) !== 1) throw new LibraryError(409, "Already answered.");
    const titles = new Map(targets.map((t) => [idOf(t), isFolder(t) ? t.folder.name : t.page.title]));
    const { failed, kept }: { failed: string[]; kept: string[] } = r.kind === "empty" && targets.length ? await this.archives.empty(viewer, [...titles.keys()]) : { failed: targets.flatMap((t) => (this.putAway(viewer, t) ? [] : [idOf(t)])), kept: [] };
    const names = (ids: string[]) => ids.map((id) => titles.get(id)!);
    const done = [...titles.keys()].filter((id) => !failed.includes(id) && !kept.includes(id));
    return { removal: { ...r, status: yes ? "done" : "refused", said }, titles: names(done), failed: names(failed), kept: names(kept) };
  }

  private putAway(viewer: Viewer, t: Target): boolean {
    try {
      if (isFolder(t)) this.library.deleteFolder(viewer, t.folder.id, { contents: true });
      else this.library.deletePage(viewer, t.page);
      return true;
    } catch (error) {
      console.error(`Removals: ${idOf(t)} could not be deleted:`, (error as Error).message);
      return false;
    }
  }

  /** What the question named, if it is still the same and the person may still do it. */
  private current(viewer: Viewer, r: Removal): Target[] | null {
    if (Date.now() - Date.parse(r.created_at) > LIVES_MS) return null;
    try {
      const targets = this.targets(viewer, r.kind, JSON.parse(r.ids) as string[]);
      return printOf(targets) === r.print ? targets : null;
    } catch (error) {
      if (error instanceof LibraryError) return null;
      throw error;
    }
  }

  private targets(viewer: Viewer, kind: RemovalKind, ids?: string[]): Target[] {
    return kind === "delete" ? this.toDelete(viewer, ids ?? []) : this.toErase(viewer, ids);
  }

  private toDelete(viewer: Viewer, ids: string[]): Target[] {
    const { library } = this;
    const { folders, items } = library.tree(viewer);
    const found = [...new Set(ids)].map((id): Target => {
      const folder = folders.find((f) => f.id === id);
      if (folder) {
        library.mayDeleteFolder(viewer, folder.id);
        const live = items.filter((i) => library.pathOf(i.folder_id).some((f) => f.id === folder.id));
        return { folder, pages: live, media: library.mediaBelow(folder) };
      }
      const page = items.find((i) => i.id === id) ?? items.find((i) => i.ref === id);
      if (!page) throw new LibraryError(404, `Nothing with the id "${id}" in the library.`);
      if (!library.rightsOn(viewer, page.ref).rights.has("edit")) throw new LibraryError(403, `This person may not delete "${page.title}": their role lets them read and comment.`);
      return { page };
    });
    // What a chosen folder already takes along is not asked twice.
    const chosen = new Set(found.filter(isFolder).map((t) => t.folder.id));
    const once = new Map(found.map((t) => [idOf(t), t]));
    return [...once.values()].filter((t) => !library.pathOf(isFolder(t) ? t.folder.parent_id : t.page.folder_id).some((f) => chosen.has(f.id)));
  }

  private toErase(viewer: Viewer, ids?: string[]): Target[] {
    const { library } = this;
    const all: Target[] = [...library.deletedFolders(viewer).map((folder) => ({ folder, pages: library.pagesToErase(folder), media: library.mediaBelow(folder) })), ...library.deletedPages(viewer).map((page) => ({ page }))];
    const mine = all.filter((t) => library.mayErase(viewer, t));
    // Photos are never erased: a folder with nothing else has nothing to lose.
    const onlyMedia = (t: Target) => isFolder(t) && t.media > 0 && !t.pages.length;
    if (!ids) return mine.filter((t) => !onlyMedia(t));
    return [...new Set(ids)].map((id) => {
      const t = mine.find((x) => idOf(x) === id);
      if (t && onlyMedia(t)) throw new LibraryError(409, "This folder holds only photos and videos: they are never erased. The person can restore it.");
      if (t) return t;
      if (all.some((x) => idOf(x) === id)) throw new LibraryError(403, "Only a lead of the project can erase this for good.");
      throw new LibraryError(404, `Nothing with the id "${id}" in the archives.`);
    });
  }
}

export function removalRoutes(deps: RemovalDeps): Router {
  const { library, viewer: v } = deps;
  const removals = new Removals(library, deps.archives);
  const tickets = new ChatTickets();
  const api = express.Router();
  const json = express.json({ limit: "64kb" });
  const handle = (fn: (viewer: Viewer, agent: Agent, req: Request) => unknown) => async (req: Request, res: Response) => {
    try {
      const agent = await deps.agentOf(req);
      if (!agent) throw new LibraryError(403, "Only an agent asks this way.");
      res.set("cache-control", "no-store").json(await fn(v(res), agent, req));
    } catch (error) {
      if (error instanceof LibraryError) return void res.status(error.status).json({ error: error.message });
      console.error(error);
      res.status(502).json({ error: "Something went wrong." });
    }
  };
  const seen = (viewer: Viewer, r: Removal) => ({ id: r.id, kind: r.kind, ...removals.look(viewer, r) });

  api.post(
    "/removals",
    json,
    handle((viewer, agent, req) => {
      const b = (req.body ?? {}) as { kind?: unknown; ids?: unknown };
      if (b.kind !== "delete" && b.kind !== "empty") throw new LibraryError(400, 'kind is "delete" or "empty".');
      if (b.ids !== undefined && (!Array.isArray(b.ids) || !b.ids.length || b.ids.length > MOST || !b.ids.every((x) => typeof x === "string"))) throw new LibraryError(400, `Send ids: 1 to ${MOST}.`);
      return seen(viewer, removals.ask(viewer, agent, b.kind, b.ids as string[] | undefined));
    }),
  );
  api.post(
    "/removals/:id",
    json,
    handle((viewer, agent, req) => {
      const r = removals.of(viewer, agent, String(req.params.id));
      const now = seen(viewer, r);
      return { ...now, ...(now.state === "waiting" && (req.body as { ticket?: unknown } | undefined)?.ticket === true ? { ticket: tickets.issue(r.id, agent.id) } : {}) };
    }),
  );
  api.post(
    "/removals/:id/answer",
    json,
    handle(async (viewer, agent, req) => {
      const r = removals.of(viewer, agent, String(req.params.id));
      const b = (req.body ?? {}) as { answer?: unknown; ticket?: unknown; said?: unknown };
      if (b.answer !== "yes" && b.answer !== "no") throw new LibraryError(400, 'answer is "yes" or "no".');
      const said = typeof b.said === "string" ? b.said.replace(/[\s\p{Cc}]+/gu, " ").trim().slice(0, 500) : "";
      const pressed = tickets.valid(r.id, agent.id, b.ticket);
      if (!pressed && !said) throw new LibraryError(403, "This button is no longer valid. Ask again.");
      if (!pressed && r.kind === "empty" && b.answer === "yes") throw new LibraryError(403, "Emptying the archives cannot be undone: the person presses the button themselves, on the card or in Dada Page.");
      const { removal, titles, failed, kept } = await removals.answer(viewer, r, b.answer === "yes", pressed ? null : said);
      tickets.drop(r.id);
      // They pressed it: they know. Otherwise, a line in their inbox says what was deleted on their word.
      if (!pressed && titles.length) deps.told?.(viewer, removal, titles, agent);
      return { id: r.id, kind: r.kind, state: removal.status, titles, failed, kept };
    }),
  );
  return api;
}
