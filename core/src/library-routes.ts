import { EventEmitter } from "node:events";
import { CAPS } from "./project-access.ts";
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import type { Role, Store, User } from "./db.ts";
import { ITEM_KINDS, latestUrl, Library, LibraryError, type Entry, type Folder, type Item, type ItemKind, type Viewer } from "./library.ts";
import { errorBox, esc, page } from "./views.ts";
import { mentionsRouter, type MentionDeps } from "./mentions.ts";
import { NAV_CSS, navScript } from "./nav-script.ts";
import { embedAnnotateScript } from "./embed-annotate.ts";
import { archiveRoutes, Archives, type PageKeepers } from "./archives.ts";
import { removalRoutes, type RemovalDeps } from "./removals.ts";
import { Covers, coversRouter } from "./covers.ts";
import { SCRIPT_CACHE, live, tr, trScript } from "./lang/index.ts";

/**
 * HTTP for the library tree.
 *
 * JSON API under /id/api/library, for the web app, the connector and Dada Write:
 *   GET    /tree                         every folder and item the caller may see
 *   GET    /rights?kind=&ref=            what the caller may do with one page
 *   POST   /rights                       {refs: [ids]}  the same for many pages, of any kind
 *   GET    /search?q=                    projects, folders and items by name (the @ menu)
 *   GET    /resolve/:id                  one project, folder or item
 *   POST   /folders                      {name, parent_id?} or {path: "Projet/Dossier"} (creates missing parents)
 *   PATCH  /folders/:id                  {name?, parent_id?, icon?, description?}
 *   DELETE /folders/:id                  {contents?}  to the archives; a folder that holds something needs contents: true, from a browser
 *   GET    /deleted, DELETE /pages, …    the archives: archives.ts
 *   POST   /folders/:id/restore          brings a folder back with everything it held
 *   PUT    /folders/:id/favorite         {on}  keeps the folder in the caller's own side menu
 *   PUT    /folders/:id/access           {restricted, members: [email or user id]}
 *   POST   /items                        {kind, ref, title, url?, folder_id? | folder?} (same kind+ref updates it)
 *   PATCH  /items/:id                    {folder_id?, folder?, title?}
 *   PUT    /links                        {from, to: [ids]}  replaces what `from` links to
 *   GET    /links?to=<id>                what links to it;  ?from=<id> what it links to
 *   GET    /folders/:id/set              the set made from this folder (its tabs), or {set: null}
 *   PUT    /folders/:id/set              {tabs: [{item_id, label?}]}  makes the folder a set; [] turns it off
 *   GET    /set-for?ref=&kind=  or ?item=  the set to show on a page (the tab bar), or {set: null}; can_edit
 *   POST   /folders/:id/set/tabs  {item_id} or {kind, ref, title, url}: adds a tab (« + »)
 *   PUT    /folders/:id/set/order  {item_ids}: the tabs in a new order (drag and drop); labels stay
 *   DELETE /folders/:id/set/tabs/:item  detaches a tab (the page stays)
 *   GET    /folders/:id/set/candidates?q=  pages of the project that could become a tab
 *   POST   /folders/:id/set/open  {item_id}  opens that tab on the screens of the caller (their agent shows them a page)
 *   GET    /folders/:id/set/events  a live stream (text/event-stream): "changed" when the tabs change, "open" for the caller
 *   GET    /covers                       every card cover the caller may see, by ref (covers.ts)
 *   GET    /covers/:ref/image            the small copy of a cover
 *   PUT    /covers/:ref                  {kind, source: auto|chosen, version?, image (data: URL) | url | text}
 *   DELETE /covers/:ref                  back to automatic
 *
 * Callers: a signed-in browser (session cookie), the connector (the person's bearer token),
 * or another Dada service on the private network (x-dada-internal-secret, acting for x-dada-user).
 *
 * Pages: /id/library/go/:id (a stable link that opens anything by id), /id/folders/:id (a folder's description and access).
 * /id/library, /id/library/f/:id and /id/library/i/:id lead to the same place in the app.
 */

export interface LibraryDeps {
  store: Store;
  library: Library;
  /** The person in the browser, from the session cookie. */
  currentUser: (req: Request) => User | null;
  /** The team the person is working in, and their role in it. */
  currentWorkspace: (user: User, req: Request) => { workspace: { id: string; name: string }; role: Role } | null;
  /** The person behind a bearer token or an internal call, if valid. */
  bearerUser: (req: Request) => Promise<User | null>;
  /** Sends the browser to sign in when needed. */
  requireUser: (req: Request, res: Response) => User | null;
  sameOrigin: (req: Request, res: Response, next: NextFunction) => void;
  /** @mentions in comments: who to suggest, and the e-mails. */
  mentions?: Omit<MentionDeps, "store" | "library">;
  /** The bricks that keep the pages' content: without them, no archives of pages. */
  keepers?: () => PageKeepers;
  /** The agent behind a request: it may ask the person it works for to delete something (removals.ts). */
  agentOf?: RemovalDeps["agentOf"];
  onRemoval?: RemovalDeps["told"];
  /** Answers the page server: which of these pages nobody may open any more, by their public link either. */
  internalCall: (req: Request) => boolean;
  /** Sites that show Dada pages in a frame and may ask for annotations (DADA_EMBED_ORIGINS). */
  embedOrigins?: readonly string[];
}

export function mountLibrary(app: Express, deps: LibraryDeps): void {
  const { store, library } = deps;
  const json = express.json({ limit: "256kb" });
  const form = express.urlencoded({ extended: false });

  const viewerFor = (user: User | null, req: Request): Viewer | null => {
    if (!user) return null;
    const ws = deps.currentWorkspace(user, req);
    return ws ? { userId: user.id, workspaceId: ws.workspace.id, role: ws.role } : null;
  };

  const api = express.Router();
  const authenticate = async (req: Request, res: Response, next: NextFunction) => {
    try {
      let user = await deps.bearerUser(req);
      const browser = !user;
      if (!user) {
        user = deps.currentUser(req);
        // Browser writes must come from this site.
        if (user && req.method !== "GET") {
          const origin = req.get("origin");
          const host = `${req.protocol}://${req.get("host")}`;
          if (origin && origin !== host && !origin.startsWith(host)) return res.status(403).json({ error: "Cross-site request refused." });
          if (!req.is("application/json")) return res.status(415).json({ error: "Send JSON." });
        }
      }
      const viewer = viewerFor(user, req);
      if (!viewer) return res.status(401).json({ error: "Sign in first." });
      res.locals.viewer = viewer;
      res.locals.browser = browser;
      next();
    } catch (error) {
      next(error);
    }
  };
  api.use(authenticate);
  if (deps.mentions) app.use("/id/api/mentions", authenticate, mentionsRouter({ store, library, ...deps.mentions }));
  const v = (res: Response) => res.locals.viewer as Viewer;
  const covers = new Covers(library.db, library);
  api.use("/covers", coversRouter(covers, v));
  if (deps.keepers) {
    const archives = new Archives({ library, keepers: deps.keepers, nameOf: (id) => store.userById(id)?.name ?? "" });
    api.use(archiveRoutes({ library, archives, viewer: v, inBrowser: (res) => res.locals.browser === true }));
    if (deps.agentOf) api.use(removalRoutes({ library, archives, viewer: v, agentOf: deps.agentOf, told: deps.onRemoval }));
  }
  const handle = (fn: (req: Request, res: Response) => unknown) => (req: Request, res: Response) => {
    try {
      const out = fn(req, res);
      if (!res.headersSent) res.json(out);
    } catch (error) {
      if (error instanceof LibraryError) return res.status(error.status).json({ error: error.message });
      console.error(error);
      res.status(500).json({ error: "Something went wrong." });
    }
  };
  const setNews = new EventEmitter();
  setNews.setMaxListeners(0);
  const changed = <T,>(folder: string, out: T): T => {
    setNews.emit(folder, { type: "changed" });
    return out;
  };
  const folderParam = (viewer: Viewer, body: Record<string, unknown>): string | null | undefined => {
    if (body.folder_id !== undefined) return body.folder_id ? String(body.folder_id) : null;
    if (body.folder !== undefined) {
      if (!body.folder) return null;
      const f = library.findFolder(viewer, String(body.folder));
      if (!f) throw new LibraryError(404, `No folder "${body.folder}". Create it first.`);
      return f.id;
    }
    return undefined;
  };

  api.get(
    "/tree",
    handle((_req, res) => {
      const viewer = v(res);
      const { folders, items } = library.tree(viewer);
      const byId = new Map(folders.map((f) => [f.id, f]));
      const sets = new Set(library.setFolders(viewer));
      const favorites = library.favorites(viewer);
      const media = library.mediaCounts(viewer.workspaceId);
      const links = library.openLinks(viewer.workspaceId);
      // Pictures for the folders' cards: an agent has no use for them.
      const thumbs = res.locals.browser ? library.mediaThumbs(viewer.workspaceId) : new Map<string, string[]>();
      return {
        folders: folders.map((f) => ({
          ...library.entryForFolder(f, byId),
          parent_id: f.parent_id,
          set: sets.has(f.id),
          ...(sets.has(f.id) ? { tabs: (library.setOf(viewer, f.id)?.tabs ?? []).map((t) => ({ item_id: t.item_id, label: t.label })) } : {}),
          icon: f.icon,
          restricted: !!f.restricted,
          favorite: favorites.has(f.id),
          media: media.get(f.id) ?? 0,
          ...(thumbs.has(f.id) ? { thumbs: thumbs.get(f.id) } : {}),
          ...(f.parent_id ? {} : { role: library.roleAt(viewer, f.id), open: library.access.isOpen(f), archived: !!f.archived_at }),
        })),
        items: items.map((i) => ({ ...library.entryForItem(i, byId), ref: i.ref, updated_at: i.updated_at, ...(links.has(i.ref) ? { shared: links.get(i.ref) } : {}) })),
      };
    }),
  );
  /** The person's role where something would be published: in a project (by path or id), or outside any project. */
  api.get(
    "/role",
    handle((req, res) => {
      const viewer = v(res);
      const raw = String(req.query.folder ?? "").trim();
      // An unknown path would be created: what counts is the project at its start (or making a new one).
      const folder = raw ? (library.findFolder(viewer, raw) ?? library.findFolder(viewer, raw.split("/")[0]!.trim())) : null;
      // A new project would be the person's own (they would lead it); guests cannot make one.
      const at = folder ? folder.id : null;
      const role = folder ? library.roleAt(viewer, at) : raw ? (viewer.role === "guest" ? null : "lead") : library.roleAt(viewer, null);
      const caps = folder || !raw ? library.capsAt(viewer, at) : new Set(role ? CAPS : []);
      return { role, rights: [...caps], can: Object.fromEntries(CAPS.map((c) => [c, caps.has(c)])) };
    }),
  );
  /**
   * What the person may do with one page, by kind and ref: { filed, rights }. No rights: they may not open it.
   * A page not filed anywhere yet belongs to the team. Dada Write asks before it opens a document.
   */
  api.get(
    "/rights",
    handle((req, res) => {
      res.set("cache-control", "no-store");
      const viewer = v(res);
      const kind = String(req.query.kind ?? "") as ItemKind;
      const ref = String(req.query.ref ?? "");
      if (!(ITEM_KINDS as readonly string[]).includes(kind) || !ref) throw new LibraryError(400, "Give kind and ref.");
      const { filed, rights } = library.rightsOn(viewer, ref, [kind]);
      const item = library.itemByRef(viewer.workspaceId, kind, ref);
      // Invited to this page only: its screen shows nothing that leads elsewhere.
      const alone = rights.size > 0 && item !== null && !library.seesPlace(viewer, item);
      return { filed, rights: [...rights], ...(alone ? { alone, download: library.mayTake(viewer, item) } : {}) };
    }),
  );
  /** The same for many pages at once (at most 500): { pages: { <ref>: { filed, rights } } }. The page server asks before it shows one. */
  api.post(
    "/rights",
    json,
    handle((req, res) => {
      res.set("cache-control", "no-store");
      const refs: unknown[] = Array.isArray(req.body?.refs) ? req.body.refs : [];
      if (!refs.length || refs.length > 500 || !refs.every((r) => typeof r === "string" && r.length > 0 && r.length <= 200)) throw new LibraryError(400, "Send refs: 1 to 500 page ids.");
      const rightsOn = library.rightsReader(v(res));
      return {
        pages: Object.fromEntries(
          (refs as string[]).map((ref) => {
            const { filed, rights } = rightsOn(ref);
            return [ref, { filed, rights: [...rights] }];
          }),
        ),
      };
    }),
  );
  api.get(
    "/search",
    handle((req, res) => ({ results: library.search(v(res), String(req.query.q ?? ""), Math.min(50, Number(req.query.limit) || 20)) })),
  );
  api.get(
    "/resolve/:id",
    handle((req, res) => {
      const entry = library.resolve(v(res), String(req.params.id));
      if (!entry) throw new LibraryError(404, "Not found.");
      return entry;
    }),
  );
  api.post(
    "/folders",
    json,
    handle((req, res) => {
      const viewer = v(res);
      const body = (req.body ?? {}) as Record<string, unknown>;
      const folder = body.path
        ? library.ensurePath(viewer, String(body.path))
        : library.createFolder(viewer, {
            name: String(body.name ?? ""),
            parentId: folderParam(viewer, { folder_id: body.parent_id, folder: body.parent }) ?? null,
            icon: body.icon as string | undefined,
            description: body.description as string | undefined,
          });
      res.status(201);
      return library.entryForFolder(folder);
    }),
  );
  api.patch(
    "/folders/:id",
    json,
    handle((req, res) => {
      const viewer = v(res);
      const body = (req.body ?? {}) as Record<string, unknown>;
      const parentId = body.parent_id !== undefined || body.parent !== undefined ? folderParam(viewer, { folder_id: body.parent_id, folder: body.parent }) : undefined;
      let f = library.updateFolder(viewer, String(req.params.id), {
        name: body.name as string | undefined,
        parentId,
        icon: body.icon as string | undefined,
        description: body.description as string | undefined,
      });
      if (typeof body.archived === "boolean") f = library.archiveProject(viewer, f.id, body.archived);
      return { ...library.entryForFolder(f), archived: !!f.archived_at };
    }),
  );
  api.delete(
    "/folders/:id",
    json,
    handle((req, res) => {
      const contents = (req.body as { contents?: unknown } | undefined)?.contents === true;
      // An agent may take away an empty folder. For what holds pages, it asks the person first (removals.ts).
      if (contents && !res.locals.browser) throw new LibraryError(403, "This folder holds something: ask the person first, with ask_to_delete.");
      library.deleteFolder(v(res), String(req.params.id), { contents });
      return { ok: true };
    }),
  );
  api.post(
    "/folders/:id/restore",
    json,
    handle((req, res) => library.entryForFolder(library.restoreFolder(v(res), String(req.params.id)))),
  );
  api.put(
    "/folders/:id/favorite",
    json,
    handle((req, res) => {
      const on = (req.body as { on?: unknown } | undefined)?.on;
      if (typeof on !== "boolean") throw new LibraryError(400, "Send on: true or false.");
      library.setFavorite(v(res), String(req.params.id), on);
      return { ok: true, favorite: on };
    }),
  );
  api.put(
    "/folders/:id/access",
    json,
    handle((req, res) => {
      const body = (req.body ?? {}) as { restricted?: boolean; members?: string[] };
      const userIds = (body.members ?? []).map((m) => (String(m).includes("@") ? store.userByEmail(String(m))?.id : store.userById(String(m))?.id)).filter(Boolean) as string[];
      library.setAccess(v(res), String(req.params.id), { restricted: !!body.restricted, userIds });
      return { ok: true, restricted: !!body.restricted, members: library.accessOf(String(req.params.id)) };
    }),
  );
  api.post(
    "/items",
    json,
    handle((req, res) => {
      const viewer = v(res);
      const body = (req.body ?? {}) as Record<string, unknown>;
      const item = library.upsertItem(viewer, {
        kind: String(body.kind ?? ""),
        ref: String(body.ref ?? ""),
        title: String(body.title ?? ""),
        url: body.url as string | undefined,
        folderId: folderParam(viewer, body),
      });
      return library.entryForItem(item, library.visibleFolders(viewer));
    }),
  );
  api.patch(
    "/items/:id",
    json,
    handle((req, res) => {
      const viewer = v(res);
      const body = (req.body ?? {}) as Record<string, unknown>;
      const item = library.updateItem(viewer, String(req.params.id), { folderId: folderParam(viewer, body), title: body.title as string | undefined });
      return library.entryForItem(item, library.visibleFolders(viewer));
    }),
  );
  api.put(
    "/links",
    json,
    handle((req, res) => {
      const body = (req.body ?? {}) as { from?: string; to?: string[] };
      const to = library.setLinks(v(res), String(body.from ?? ""), Array.isArray(body.to) ? body.to : []);
      return { from: body.from, to };
    }),
  );
  api.get(
    "/links",
    handle((req, res) => {
      if (req.query.to) return { links: library.backlinks(v(res), String(req.query.to)) };
      if (req.query.from) return { links: library.outlinks(v(res), String(req.query.from)) };
      throw new LibraryError(400, "Give ?to=<id> or ?from=<id>.");
    }),
  );
  api.get(
    "/folders/:id/set",
    handle((req, res) => {
      const viewer = v(res);
      if (!library.canSeeFolder(viewer, String(req.params.id))) throw new LibraryError(404, "Folder not found.");
      return { set: library.setOf(viewer, String(req.params.id)) };
    }),
  );
  api.put(
    "/folders/:id/set",
    json,
    handle((req, res) => {
      const body = (req.body ?? {}) as { tabs?: { item_id?: string; label?: string }[] };
      if (!Array.isArray(body.tabs)) throw new LibraryError(400, "Give tabs: [{item_id, label?}], in order. An empty list turns the set off.");
      const tabs = body.tabs.map((tab) => ({ item_id: String(tab?.item_id ?? ""), label: tab?.label === undefined ? undefined : String(tab.label) }));
      return changed(String(req.params.id), { set: library.saveSet(v(res), String(req.params.id), tabs) });
    }),
  );
  api.post(
    "/folders/:id/set/tabs",
    json,
    handle((req, res) => {
      const b = (req.body ?? {}) as Record<string, unknown>;
      const str2 = (x: unknown) => (typeof x === "string" ? x : undefined);
      return changed(String(req.params.id), { set: library.addToSet(v(res), String(req.params.id), { item_id: str2(b.item_id), kind: str2(b.kind), ref: str2(b.ref), title: str2(b.title), url: str2(b.url) ?? null, move: b.move === true }) });
    }),
  );
  api.put(
    "/folders/:id/set/order",
    json,
    handle((req, res) => {
      const ids = ((req.body ?? {}) as { item_ids?: unknown }).item_ids;
      if (!Array.isArray(ids)) throw new LibraryError(400, "Give item_ids: the tabs in their new order.");
      return changed(String(req.params.id), { set: library.reorderSet(v(res), String(req.params.id), ids.map(String)) });
    }),
  );
  api.delete(
    "/folders/:id/set/tabs/:item",
    handle((req, res) => changed(String(req.params.id), { set: library.removeFromSet(v(res), String(req.params.id), String(req.params.item)) })),
  );
  // Live news of a set, for the tab bars open on its pages: the tabs changed (anyone), or a tab to open (only on
  // the screens of the person it is for: an agent shows its own person a page, never someone else).
  api.post(
    "/folders/:id/set/open",
    json,
    handle((req, res) => {
      const viewer = v(res);
      const folder = String(req.params.id);
      const set = library.canSeeFolder(viewer, folder) ? library.setOf(viewer, folder) : null;
      if (!set) throw new LibraryError(404, "This folder is not a set.");
      const itemId = String(((req.body ?? {}) as Record<string, unknown>).item_id ?? "");
      const tab = set.tabs.find((t) => t.item_id === itemId);
      if (!tab) throw new LibraryError(404, "No such tab in this set.");
      const screens = setNews.listenerCount(`${folder}:${viewer.userId}`);
      setNews.emit(`${folder}:${viewer.userId}`, { type: "open", item_id: tab.item_id, url: tab.url });
      return { ok: true, tab, screens };
    }),
  );
  api.get("/folders/:id/set/events", (req, res) => {
    const viewer = v(res);
    const folder = String(req.params.id);
    if (!library.canSeeFolder(viewer, folder)) return res.status(404).json({ error: "Folder not found." });
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive", "x-accel-buffering": "no" });
    res.flushHeaders();
    res.write(": connected\n\n");
    const send = (e: { type: string }) => res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
    const keys = [folder, `${folder}:${viewer.userId}`];
    for (const k of keys) setNews.on(k, send);
    const ping = setInterval(() => res.write(": ping\n\n"), 25_000);
    req.on("close", () => {
      clearInterval(ping);
      for (const k of keys) setNews.off(k, send);
    });
  });
  api.get(
    "/folders/:id/set/candidates",
    handle((req, res) => {
      res.set("cache-control", "no-store");
      return { pages: library.setCandidates(v(res), String(req.params.id), String(req.query.q ?? "")) };
    }),
  );
  api.get(
    "/set-for",
    handle((req, res) => {
      res.set("cache-control", "no-store");
      const viewer = v(res);
      const page = { itemId: str(req.query.item), ref: str(req.query.ref), kind: str(req.query.kind) };
      const set = library.setForPage(viewer, page);
      // can_edit: the tab bar shows « + » and « Détacher » only to people who may change the set.
      if (set && set.tabs.length >= 2) return { set: { ...set, can_edit: library.allowed(viewer, set.folder.id, "edit") } };
      // A page alone: one tab and « + », to start grouping it with other pages.
      const start = library.setStarter(viewer, page);
      return { set: start ? { ...start, can_edit: true } : null };
    }),
  );
  // Asked by the page server before it shows a page by its public link: no person is behind that visit.
  app.post("/id/api/library/gone", json, (req, res) => {
    if (!deps.internalCall(req)) return res.status(404).json({ error: "Not found." });
    const refs: unknown[] = Array.isArray(req.body?.refs) ? req.body.refs.slice(0, 500) : [];
    res.set("cache-control", "no-store").json({ gone: refs.filter((ref) => typeof ref === "string" && library.isGone(ref)) });
  });
  app.use("/id/api/library", api);

  // The floating tab bar of sets, the same in every brick: <script src="/id/nav.js" data-ref="…" data-kind="…" defer>.
  const navJs = navScript(deps.embedOrigins ?? []);
  app.get("/id/nav.js", (_req, res) => {
    res.type("application/javascript").set(SCRIPT_CACHE).send(trScript(navJs));
  });

  // « Annoter pour l'agent » inside another site: nav.js loads it when the page's parent is not Dada.
  // Without DADA_EMBED_ORIGINS the script does nothing.
  const embedScript = embedAnnotateScript(deps.embedOrigins ?? []);
  app.get("/id/embed-annotate.js", (_req, res) => {
    res.type("application/javascript").set(SCRIPT_CACHE).send(trScript(embedScript));
  });

  // Pages that carry the tab bar ask the browser to cross-fade from one tab to the next instead of flashing a
  // blank page (cross-document view transitions; browsers without them just load the page as before).
  app.get("/id/nav.css", (_req, res) => {
    res.type("text/css").set("cache-control", "public, max-age=300").send(NAV_CSS);
  });

  // ---------- pages ----------
  const browserViewer = (req: Request, res: Response): { user: User; viewer: Viewer; teamName: string } | null => {
    const user = deps.requireUser(req, res);
    if (!user) return null;
    const ws = deps.currentWorkspace(user, req)!;
    return { user, viewer: { userId: user.id, workspaceId: ws.workspace.id, role: ws.role }, teamName: ws.workspace.name };
  };
  const missing = (res: Response, user: User) =>
    res.status(404).send(page({ title: tr("Introuvable"), user, body: tr`<h1>Introuvable</h1><p class="lead">Cet élément n'existe pas, ou vous n'y avez pas accès.</p>` }));

  // The library is the app's own. These older addresses (links kept in documents and by agents) lead to the same place there.
  app.get("/id/library", (req, res) => {
    if (browserViewer(req, res)) res.redirect("/");
  });
  app.get("/id/library/f/:id", (req, res) => {
    const who = browserViewer(req, res);
    if (!who) return;
    const id = String(req.params.id);
    if (!library.canSeeFolder(who.viewer, id)) return missing(res, who.user);
    res.redirect(`/review?folder=${encodeURIComponent(id)}`);
  });
  app.get("/id/library/i/:id", (req, res) => {
    const who = browserViewer(req, res);
    if (!who) return;
    const item = library.item(String(req.params.id));
    if (!item || !library.canSeeItem(who.viewer, item)) return missing(res, who.user);
    res.redirect(item.url ? latestUrl(item.url) : item.folder_id ? `/review?folder=${encodeURIComponent(item.folder_id)}` : "/review");
  });
  // Back from a page to the folder that holds it (any brick: ?ref=<the id the brick knows>&kind=write…).
  app.get("/id/library/back", (req, res) => {
    const who = browserViewer(req, res);
    if (!who) return;
    const ref = str(req.query.ref);
    const kinds = ["write", "sheet", "board", "deck", "page"] as const;
    const wanted = str(req.query.kind);
    let item: Item | null = null;
    if (ref) for (const kind of kinds) if ((!wanted || wanted === kind) && (item = library.itemByRef(who.viewer.workspaceId, kind, ref))) break;
    const folderId = item && library.seesPlace(who.viewer, item) ? item.folder_id : null;
    res.redirect(folderId ? `/review?folder=${encodeURIComponent(folderId)}` : "/review");
  });
  app.get("/id/library/go/:id", (req, res) => {
    const who = browserViewer(req, res);
    if (!who) return;
    const entry = library.resolve(who.viewer, String(req.params.id));
    if (!entry) return missing(res, who.user);
    res.redirect(latestUrl(entry.url));
  });

  // A folder's description and who sees it (the app opens this page from the folder's « … » menu).
  // A project's people are in its Partage page; an older access list on a project can still be changed here.
  const folderPage = (req: Request, who: { user: User; viewer: Viewer }, f: Folder, opts: { error?: string; saved?: boolean } = {}) => {
    const edit = library.allowed(who.viewer, f.id, f.parent_id ? "edit" : "settings");
    const manage = f.created_by === who.viewer.userId || library.allowed(who.viewer, f.id, "members");
    const what = f.parent_id ? tr("dossier") : tr("projet");
    const on = new Set(library.accessOf(f.id));
    const people = store
      .members(who.viewer.workspaceId)
      .filter((m) => m.status === "active")
      .map((m) => `<label class="fp-check"><input type="checkbox" name="members" value="${esc(m.user_id)}"${on.has(m.user_id) || m.user_id === who.viewer.userId ? " checked" : ""}><span>${esc(m.name)} <small>${esc(m.email)}</small></span></label>`)
      .join("");
    const access = !f.parent_id && !f.restricted
      ? tr`<h2>Qui voit ce projet</h2><p class="hint"><a class="link" href="/id/projects/${esc(f.id)}/members">Ouvrir le partage du projet</a></p>`
      : manage
        ? tr`<h2>Qui voit ce ${what}</h2>
<label class="fp-check"><input type="radio" name="restricted" value="0"${f.restricted ? "" : " checked"}><span>${f.parent_id ? tr("Toutes les personnes du projet") : tr("Toute l'équipe")}</span></label>
<label class="fp-check"><input type="radio" name="restricted" value="1"${f.restricted ? " checked" : ""}><span>Seulement les personnes cochées <small>Les admins voient tout.</small></span></label>
<div class="fp-people">${people}</div>`
        : tr`<h2>Qui voit ce ${what}</h2><p class="hint">${f.restricted ? tr("Seulement certaines personnes.") : tr("Toutes les personnes du projet.")}</p>`;
    const mayAccess = manage && (!!f.parent_id || !!f.restricted);
    return page({
      title: tr("Description et accès"),
      user: who.user,
      embed: req.query.embed === "1",
      body: `<style>.fp-check{display:flex;gap:10px;align-items:flex-start;margin:8px 0;color:inherit;font-size:14px;font-weight:400;cursor:pointer}.fp-check input{width:16px;height:16px;margin:2px 0 0;flex:none}.fp-check small{color:var(--d-ink-2)}.fp-people{padding-left:26px}form:has([name=restricted][value="0"]:checked) .fp-people{display:none}</style>
<h1>${esc(f.name)}</h1>${opts.saved ? tr`<div class="note">C'est enregistré.</div>` : ""}${errorBox(opts.error)}
<form method="post" action="/id/folders/${esc(f.id)}${req.query.embed === "1" ? "?embed=1" : ""}">
<label for="description">Description</label><input class="in" id="description" name="description" maxlength="500" value="${esc(f.description ?? "")}"${edit ? "" : " readonly"}>
${access}${edit || mayAccess ? tr`<p style="margin-top:20px"><button class="btn primary inline">Enregistrer</button></p>` : ""}</form>`,
    });
  };
  app.get("/id/folders/:id", (req, res) => {
    const who = browserViewer(req, res);
    if (!who) return;
    const f = library.visibleFolders(who.viewer).get(String(req.params.id));
    if (!f) return missing(res, who.user);
    res.send(folderPage(req, who, f, { saved: req.query.saved === "1" }));
  });
  app.post("/id/folders/:id", form, deps.sameOrigin, (req, res) => {
    const who = browserViewer(req, res);
    if (!who) return;
    const f = library.visibleFolders(who.viewer).get(String(req.params.id));
    if (!f) return missing(res, who.user);
    const b = (req.body ?? {}) as Record<string, string | string[] | undefined>;
    try {
      if (typeof b.description === "string" && b.description !== (f.description ?? "")) library.updateFolder(who.viewer, f.id, { description: b.description });
      if (typeof b.restricted === "string") {
        // Only people of this team can be on the list.
        const team = new Set(store.members(who.viewer.workspaceId).map((m) => m.user_id));
        library.setAccess(who.viewer, f.id, { restricted: b.restricted === "1", userIds: ([] as string[]).concat(b.members ?? []).filter((id) => team.has(id)) });
      }
      res.redirect(303, `/id/folders/${f.id}?saved=1${req.query.embed === "1" ? "&embed=1" : ""}`);
    } catch (error) {
      if (!(error instanceof LibraryError)) throw error;
      res.status(error.status).send(folderPage(req, who, f, { error: FRENCH[error.message] ?? error.message }));
    }
  });
}

function str(v: unknown): string | undefined {
  return typeof v === "string" && v ? v.slice(0, 300) : undefined;
}

const FRENCH: Record<string, string> = live({
  "Only its creator and the project's leads can change who sees this folder.": "Seuls son créateur et les responsables du projet peuvent changer qui voit ce dossier.",
  "Folder not found.": "Dossier introuvable.",
});

export type { Entry, Folder, Item };
