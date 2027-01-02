import { readFileSync } from "node:fs";
import express, { type Express, type Request, type Response } from "express";
import type { Store } from "./db.ts";
import type { Item, Library, Viewer } from "./library.ts";
import type { Cap } from "./project-access.ts";
import { bothNames, norm, Sheets, SheetError, type ColumnKind, type ItemOut, type Op, type SheetActor, type SheetItem, type Tag, type TagList } from "./sheet.ts";
import { errorBox, esc, page } from "./views.ts";
import type { Actor } from "./work-routes.ts";
import type { Here } from "./here.ts";
import { browserTr, live, tr, trPage } from "./lang/index.ts";
import { brickOf } from "./workflow.ts";

/**
 * HTTP for Dada Sheet. JSON under /id/api/sheet (the browser and the connector use the same calls),
 * team lists under /id/api/tags, the sheet itself at /id/sheet/:id.
 *
 *   POST  /id/api/sheet                        {title?, folder_id?, columns?}  a new sheet, filed in the library
 *   GET   /id/api/sheet/:id                    items + lists, tags, people and linked items it needs
 *   PATCH /id/api/sheet/:id                    {title}
 *   GET   /id/api/sheet/:id/changes?since=N&tags_since=M
 *   POST  /id/api/sheet/:id/ops                {ops: [put | patch | cell | del]}  (ids, as the browser sends)
 *   POST  /id/api/sheet/:id/edit               {changes: [...]}  readable changes for agents (names, not ids)
 *   GET   /id/api/sheet/:id/versions           the saved versions;  POST {label?} saves one now
 *   GET   /id/api/sheet/:id/versions/:n        one version;  POST …/:n/restore
 *   GET   /id/api/tags?sheet=<id>|folder=<id>  the lists a sheet sees and their tags
 *   POST  /id/api/tags/lists                   {name, kind?, folder_id?}
 *   PATCH /id/api/tags/lists/:id               {name}       DELETE /id/api/tags/lists/:id
 *   POST  /id/api/tags/lists/:id/tags          {name, color?, fields?}  (same name returns the tag)
 *   PATCH /id/api/tags/:tag                    {name?, color?, fields?}  DELETE /id/api/tags/:tag
 *   GET   /id/api/tags/uses?value=tag_…|u:…    the rows of the team's sheets that hold it
 *
 * A sheet is seen by whoever sees its library item (kind "sheet"): restricted projects stay closed.
 */
export interface SheetDeps {
  sheets: Sheets;
  library: Library;
  store: Store;
  actor: (req: Request) => Promise<Actor | null>;
  themeCss?: (a: Actor, folderId: string | null) => string;
  /** Who is on the sheet now (here.ts): an agent that changes cells shows where. */
  here?: Here;
}

export interface Person {
  ref: string;
  name: string;
  kind: "member" | "agent" | "contact";
  role?: string;
  email?: string;
  phone?: string;
}

const APP_DIR = new URL("./sheet-app/", import.meta.url);
const asset = (name: string) => readFileSync(new URL(name, APP_DIR), "utf8");
const themeStyle = (css: string) => (css ? `<style id="dada-theme">${css.replace(/<\//g, "<\\/")}</style>` : "");
const READ_ONLY = "Your role in this project lets you look at its sheets, not change them.";
const ROLE_FR: Record<string, string> = live({ owner: "Propriétaire", admin: "Admin", member: "Membre" });

export function mountSheets(app: Express, deps: SheetDeps): void {
  const { sheets, library, store } = deps;
  const json = express.json({ limit: "4mb" });

  const who = (a: Actor, req: Request): SheetActor => ({
    userId: a.user.id,
    userName: a.user.name || a.user.email,
    workspaceId: a.workspaceId,
    agent: a.agent ? a.agent.name : req.get("authorization")?.startsWith("Bearer ") || req.get("x-dada-internal-secret") ? tr("Agent") : null,
  });
  /** For records that do not need to say who acted (making the team's contacts list). */
  const plain = (a: Actor): SheetActor => ({ userId: a.user.id, userName: a.user.name || a.user.email, workspaceId: a.workspaceId, agent: a.agent?.name ?? null });
  const viewer = (a: Actor): Viewer => ({ userId: a.user.id, workspaceId: a.workspaceId, role: a.role });
  const mayOpen = (a: Actor, id: string): { item: Item | null; rights: Set<Cap> } => {
    const item = library.itemByRef(a.workspaceId, "sheet", id);
    const { rights } = library.rightsOn(viewer(a), id, ["sheet"]);
    if (!rights.has("view")) throw new SheetError(404, "Sheet not found.");
    return { item, rights };
  };
  const chainOf = (folderId: string | null) => (folderId ? library.pathOf(folderId).map((f) => f.id) : []);
  const folderOfSheet = (a: Actor, id: string) => library.itemByRef(a.workspaceId, "sheet", id)?.folder_id ?? null;

  /**
   * What a guest sees of the team in a sheet: the people of their projects and whoever is already in its cells,
   * by name. No e-mail, no phone, no other contact. Null for a team member.
   */
  const guestView = (a: Actor, id: string | null) => {
    const known = library.companions(viewer(a));
    if (!known) return null;
    const inCells = new Set<string>();
    if (id) {
      for (const it of sheets.read(a, id).items) {
        if (it.type !== "row") continue;
        for (const v of Object.values((it.cells ?? {}) as Record<string, unknown>)) if (Array.isArray(v)) for (const x of v) inCells.add(String(x));
      }
    }
    const contacts = sheets.contactsList(plain(a)).id;
    const mine = (p: Person) => p.ref === `u:${a.user.id}`;
    return {
      people: (all: Person[]): Person[] =>
        all
          .filter((p) => inCells.has(p.ref) || (p.kind === "member" && known.has(p.ref.slice(2))) || (p.kind === "agent" && known.has(store.agentById(p.ref.slice(2))?.owner_user_id ?? "")))
          .map((p) => (mine(p) ? p : { ref: p.ref, name: p.name, kind: p.kind, ...(p.kind === "contact" ? {} : { role: p.kind === "agent" ? tr("Agent") : tr("Équipe") }) })),
      tags: (all: Tag[]): Tag[] => all.filter((t) => t.list_id !== contacts || inCells.has(`t:${t.id}`)).map((t) => (t.list_id === contacts ? { ...t, fields: {} } : t)),
    };
  };
  /** A list belongs to the team or to a project: changing it asks for the right to edit there. */
  const mayChangeList = (a: Actor, listId: string): TagList => {
    const list = sheets.list(a.workspaceId, listId);
    if (!list || (list.folder_id && !library.canSeeFolder(viewer(a), list.folder_id))) throw new SheetError(404, "List not found.");
    if (!library.allowed(viewer(a), list.folder_id, "edit")) throw new SheetError(403, READ_ONLY);
    return list;
  };

  /** Everyone a people cell can hold: the team, its agents, and its contacts. */
  const people = (a: Actor, id: string | null = null): Person[] => {
    const all = everyone(a);
    return guestView(a, id)?.people(all) ?? all;
  };
  const everyone = (a: Actor): Person[] => {
    const out: Person[] = [];
    for (const m of store.members(a.workspaceId)) {
      if ((m as { status?: string }).status && (m as { status?: string }).status !== "active") continue;
      out.push({ ref: `u:${m.id}`, name: m.name || m.email.split("@")[0]!, kind: "member", role: ROLE_FR[m.role] ?? m.role, email: m.email });
    }
    for (const g of store.agentsOf(a.workspaceId)) {
      if (g.status !== "active") continue;
      out.push({ ref: `a:${g.id}`, name: g.name, kind: "agent", role: tr`Agent de ${g.owner_name || g.owner_email}` });
    }
    const contacts = sheets.contactsList(plain(a));
    for (const t of sheets.lists(a.workspaceId, []).tags.filter((t) => t.list_id === contacts.id)) {
      out.push({ ref: `t:${t.id}`, name: t.name, kind: "contact", role: t.fields.role, email: t.fields.email, phone: t.fields.phone });
    }
    return out;
  };

  /** Titles and links of the library items the sheet's link cells point at. */
  const linked = (a: Actor, items: ItemOut[]) => {
    const ids = new Set<string>();
    for (const it of items) if (it.type === "row") for (const v of Object.values((it.cells ?? {}) as Record<string, unknown>)) if (Array.isArray(v)) v.forEach((x) => typeof x === "string" && !x.includes(":") && !x.startsWith("tag_") && ids.add(x));
    const out: Record<string, { title: string; kind: string; url: string }> = {};
    for (const id of ids) {
      const it = library.item(id);
      if (it && library.canSeeItem(viewer(a), it)) out[id] = { title: it.title, kind: brickOf(it.kind, it.ref), url: `/id/library/go/${it.id}` };
    }
    return out;
  };

  const full = (a: Actor, id: string) => {
    const data = sheets.read(a, id);
    const chain = chainOf(folderOfSheet(a, id));
    // make sure the team's contacts list exists before listing
    sheets.contactsList(plain(a));
    const { lists, tags } = sheets.lists(a.workspaceId, chain);
    const guest = guestView(a, id);
    return { ...data, lists, tags: guest ? guest.tags(tags) : tags, tags_seq: sheets.tagSeq(a.workspaceId), people: guest ? guest.people(everyone(a)) : everyone(a), links: linked(a, data.items), link: `/id/sheet/${id}` };
  };

  /** Whether a request only adds comments or answers to them (what a commenter may write in a sheet). */
  const onlyComments = (a: Actor, id: string, req: Request): boolean => {
    if (req.path.endsWith("/edit")) return Array.isArray(req.body?.changes) && req.body.changes.length > 0 && (req.body.changes as Record<string, unknown>[]).every((c) => c?.action === "comment");
    if (!req.path.endsWith("/ops") || !Array.isArray(req.body?.ops) || !req.body.ops.length) return false;
    const items = new Map(sheets.read(a, id).items.map((x) => [x.id, x]));
    const isComment = (x: unknown) => (items.get(String(x)) as { type?: string } | undefined)?.type === "comment";
    return (req.body.ops as Op[]).every((op) => {
      if (op?.op === "put") return op.item?.type === "comment" && !items.has(op.item.id);
      if (op?.op === "patch") return isComment(op.id) && Object.keys(op.set ?? {}).every((k) => k === "thread" || k === "resolved");
      return false;
    });
  };

  const api =
    (fn: (a: Actor, req: Request, res: Response) => unknown, opts: { open?: boolean } = { open: true }) =>
    async (req: Request, res: Response) => {
      const a = await deps.actor(req);
      if (!a) return res.status(401).json({ error: "Sign in first." });
      try {
        if (opts.open && req.params.id) {
          const id = String(req.params.id);
          const { rights } = mayOpen(a, id);
          // Readers and clients of a project look at its sheets; whoever may comment writes comments, nothing else.
          if (req.method !== "GET" && !rights.has("edit") && !(rights.has("comment") && onlyComments(a, id, req))) throw new SheetError(403, READ_ONLY);
        }
        const out = await fn(a, req, res);
        if (!res.headersSent) res.json(out);
      } catch (error) {
        if (error instanceof SheetError) return res.status(error.status).json({ error: error.message });
        if (error instanceof Error && "status" in error && typeof (error as { status: unknown }).status === "number") {
          return res.status((error as unknown as { status: number }).status).json({ error: error.message });
        }
        throw error;
      }
    };

  // ---------- sheets ----------

  app.post(
    "/id/api/sheet",
    json,
    api(
      (a, req, res) => {
        const folderId = req.body?.folder_id ? String(req.body.folder_id) : null;
        if (folderId && !library.canSeeFolder(viewer(a), folderId)) throw new SheetError(404, "Folder not found.");
        if (!library.allowed(viewer(a), folderId, "edit")) throw new SheetError(403, READ_ONLY);
        const actor = who(a, req);
        const columns = Array.isArray(req.body?.columns) ? resolveNewColumns(actor, req.body.columns, chainOf(folderId)) : undefined;
        const made = sheets.create(actor, { title: req.body?.title, columns });
        const item = library.upsertItem(viewer(a), { kind: "sheet", ref: made.sheet.id, title: made.sheet.title, url: `/id/sheet/${made.sheet.id}`, folderId });
        res.status(201);
        return { ...full(a, made.sheet.id), item_id: item.id, folder_id: item.folder_id };
      },
      { open: false },
    ),
  );
  app.get("/id/api/sheet/:id", api((a, req) => full(a, String(req.params.id))));
  app.patch(
    "/id/api/sheet/:id",
    json,
    api((a, req) => {
      const id = String(req.params.id);
      const sheet = sheets.rename(who(a, req), id, String(req.body?.title ?? ""));
      const item = library.itemByRef(a.workspaceId, "sheet", id);
      if (item) library.upsertItem(viewer(a), { kind: "sheet", ref: id, title: sheet.title, url: item.url });
      return { sheet };
    }),
  );
  app.get(
    "/id/api/sheet/:id/changes",
    api((a, req) => {
      const id = String(req.params.id);
      const out = sheets.changes(a, id, Number(req.query.since) || 0);
      const tagsSince = Number(req.query.tags_since) || 0;
      const t = sheets.listChanges(a.workspaceId, chainOf(folderOfSheet(a, id)), tagsSince);
      const newRefs = out.items.some((x) => x.type === "row");
      const guest = t.tags.length || newRefs ? guestView(a, id) : null;
      const tags = guest ? guest.tags(t.tags) : t.tags;
      return { ...out, lists: t.lists, tags, tags_seq: t.seq, ...(newRefs ? { links: linked(a, out.items) } : {}), ...(t.tags.length || (guest && newRefs) ? { people: people(a, id) } : {}) };
    }),
  );
  /** An agent's changes: everyone on the sheet sees the cell (or line) it changed last. */
  const agentAt = (a: Actor, id: string, ops: Op[]) => {
    if (!a.agent || !deps.here) return;
    deps.here.agent(a.workspaceId, id, a.agent, "writing", agentSpot(ops));
  };
  app.post("/id/api/sheet/:id/ops", json, api((a, req) => {
    const ops = (req.body?.ops ?? []) as Op[];
    agentAt(a, String(req.params.id), ops);
    return sheets.apply(who(a, req), String(req.params.id), ops);
  }));
  app.post(
    "/id/api/sheet/:id/edit",
    json,
    api((a, req) => {
      const id = String(req.params.id);
      const actor = who(a, req);
      const { ops, created, warnings } = readableOps(a, actor, id, req.body?.changes);
      if (ops.length) agentAt(a, id, ops);
      const out = ops.length ? sheets.apply(actor, id, ops) : sheets.read(a, id);
      return { ...out, created_tags: created, warnings, link: `/id/sheet/${id}` };
    }),
  );
  app.get("/id/api/sheet/:id/versions", api((a, req) => ({ versions: sheets.versions(a, String(req.params.id)) })));
  app.post(
    "/id/api/sheet/:id/versions",
    json,
    api((a, req) => {
      const label = String(req.body?.label ?? "").trim();
      const id = String(req.params.id);
      if (req.body?.if_changed) return { version: sheets.versionIfChanged(who(a, req), id, label || tr("Après le travail de l'agent")) };
      return { version: sheets.saveVersion(who(a, req), id, label || tr("Version enregistrée")) };
    }),
  );
  app.get("/id/api/sheet/:id/versions/:n", api((a, req) => sheets.version(a, String(req.params.id), Number(req.params.n))));
  app.post("/id/api/sheet/:id/versions/:n/restore", json, api((a, req) => sheets.restore(who(a, req), String(req.params.id), Number(req.params.n))));

  // ---------- team lists ----------

  app.get(
    "/id/api/tags",
    api(
      (a, req) => {
        let chain: string[] = [];
        const sheet = req.query.sheet ? String(req.query.sheet) : null;
        if (req.query.sheet) {
          mayOpen(a, String(req.query.sheet));
          chain = chainOf(folderOfSheet(a, String(req.query.sheet)));
        } else if (req.query.folder) {
          const f = String(req.query.folder);
          if (!library.canSeeFolder(viewer(a), f)) throw new SheetError(404, "Folder not found.");
          chain = chainOf(f);
        }
        sheets.statusList(who(a, req));
        sheets.contactsList(who(a, req));
        const { lists, tags } = sheets.lists(a.workspaceId, chain);
        return { lists, tags: guestView(a, sheet)?.tags(tags) ?? tags, tags_seq: sheets.tagSeq(a.workspaceId) };
      },
      { open: false },
    ),
  );
  app.get(
    "/id/api/tags/uses",
    api(
      (a, req) => {
        const value = String(req.query.value ?? "");
        const rightsOn = library.rightsReader(viewer(a));
        const rows = sheets.uses(a.workspaceId, value).filter((r) => rightsOn(r.sheet_id, ["sheet"]).rights.has("view"));
        return { uses: rows };
      },
      { open: false },
    ),
  );
  app.post(
    "/id/api/tags/lists",
    json,
    api(
      (a, req, res) => {
        const folderId = req.body?.folder_id ? String(req.body.folder_id) : null;
        if (folderId && !library.canSeeFolder(viewer(a), folderId)) throw new SheetError(404, "Folder not found.");
        if (!library.allowed(viewer(a), folderId, "edit")) throw new SheetError(403, READ_ONLY);
        res.status(201);
        return { list: sheets.createList(who(a, req), { name: req.body?.name, kind: req.body?.kind, folder_id: folderId }) };
      },
      { open: false },
    ),
  );
  app.patch("/id/api/tags/lists/:list", json, api((a, req) => ({ list: sheets.renameList(who(a, req), mayChangeList(a, String(req.params.list)).id, String(req.body?.name ?? "")) }), { open: false }));
  app.delete(
    "/id/api/tags/lists/:list",
    api(
      (a, req) => {
        sheets.deleteList(who(a, req), mayChangeList(a, String(req.params.list)).id);
        return { ok: true };
      },
      { open: false },
    ),
  );
  app.post(
    "/id/api/tags/lists/:list/tags",
    json,
    api(
      (a, req) => {
        const listId = String(req.params.list);
        const list = sheets.list(a.workspaceId, listId);
        const input = { name: req.body?.name, color: req.body?.color, fields: req.body?.fields };
        // A guest who edits a project's sheets adds words to the team's lists, without changing or reading the others.
        const addsOnly = list && !list.folder_id && a.role === "guest" && [...library.visibleFolders(viewer(a)).keys()].some((f) => library.allowed(viewer(a), f, "edit"));
        if (!addsOnly) return { tag: sheets.saveTag(who(a, req), mayChangeList(a, listId).id, input) };
        const existed = sheets.findTag(listId, String(input.name ?? ""));
        const tag = existed ?? sheets.saveTag(who(a, req), listId, input);
        return { tag: existed && list.kind === "contacts" ? { ...tag, fields: {} } : tag };
      },
      { open: false },
    ),
  );
  app.patch(
    "/id/api/tags/:tag",
    json,
    api(
      (a, req) => {
        const t = sheets.tag(a.workspaceId, String(req.params.tag));
        if (!t) throw new SheetError(404, "Tag not found.");
        mayChangeList(a, t.list_id);
        return { tag: sheets.saveTag(who(a, req), t.list_id, { tag_id: t.id, name: req.body?.name, color: req.body?.color, fields: req.body?.fields }) };
      },
      { open: false },
    ),
  );
  app.delete(
    "/id/api/tags/:tag",
    api(
      (a, req) => {
        const t = sheets.tag(a.workspaceId, String(req.params.tag));
        if (!t) throw new SheetError(404, "Tag not found.");
        mayChangeList(a, t.list_id);
        sheets.deleteTag(who(a, req), t.id);
        return { ok: true };
      },
      { open: false },
    ),
  );

  // ---------- the app ----------

  app.get("/id/sheet-app/:file", (req, res) => {
    const file = String(req.params.file);
    if (!/^sheet\.(js|css)$/.test(file)) return res.status(404).end();
    // The script reads its texts through tr, in the language of the person.
    const js = file.endsWith(".js");
    res.type(js ? "js" : "css").set("Cache-Control", "no-cache").send(js ? browserTr() + asset(file) : asset(file));
  });

  app.get("/id/sheet/:id", async (req, res) => {
    const a = await deps.actor(req);
    if (!a) return res.redirect(`/id/login?next=${encodeURIComponent(req.originalUrl)}`);
    const id = String(req.params.id);
    try {
      const { item, rights } = mayOpen(a, id);
      const sheet = sheets.info(a, id);
      const alone = item !== null && !library.seesPlace(viewer(a), item);
      const folder = item?.folder_id ? library.folder(item.folder_id) : null;
      const boot = {
        id,
        title: sheet.title,
        item_id: item?.id ?? null,
        can: rights.has("edit") ? "edit" : rights.has("comment") ? "comment" : "view",
        // Invited to this page only: nothing here names or opens the rest of the team.
        alone,
        can_take: item === null || library.mayTake(viewer(a), item),
        folder: folder && !alone ? { id: folder.id, name: folder.name } : null,
        me: { id: a.user.id, ref: `u:${a.user.id}`, name: a.user.name || a.user.email },
        back: folder ? `/review?folder=${encodeURIComponent(folder.id)}` : "/review",
      };
      res
        .type("html")
        .set("Cache-Control", "no-store")
        .send(
          trPage(asset("sheet.html"))
            .replace("{{TITLE}}", () => esc(sheet.title))
            .replace("{{BOOT}}", () => JSON.stringify(boot).replace(/</g, "\\u003c"))
            .replace("<!--theme-->", () => (deps.themeCss ? themeStyle(deps.themeCss(a, folder?.id ?? null)) : "")),
        );
    } catch (error) {
      if (!(error instanceof SheetError)) throw error;
      res.status(error.status).send(page({ title: "Sheet", user: a.user, body: errorBox(tr("Ce Sheet est introuvable, ou vous n'y avez pas accès.")) }));
    }
  });

  // ---------- readable changes (agents write names, not ids) ----------

  /** Columns for a new sheet: a tags column names its list; a missing list is made in the sheet's project, else the team. */
  function resolveNewColumns(actor: SheetActor, input: unknown[], chain: string[]): { name: string; kind: ColumnKind; list?: string }[] {
    const { lists } = sheets.lists(actor.workspaceId, chain);
    return input.slice(0, 100).map((raw) => {
      const c = (raw ?? {}) as Record<string, unknown>;
      const kind = String(c.kind ?? "text") as ColumnKind;
      const out: { name: string; kind: ColumnKind; list?: string } = { name: String(c.name ?? ""), kind };
      if (kind === "tags") out.list = findOrMakeList(actor, lists, String(c.list ?? c.name ?? ""), chain[chain.length - 1] ?? null, c.options).id;
      if (kind === "status" && c.list) out.list = findOrMakeList(actor, lists, String(c.list), null, c.options, "status").id;
      return out;
    });
  }

  function findOrMakeList(actor: SheetActor, lists: TagList[], ref: string, folderId: string | null, options?: unknown, kind: "tag" | "status" = "tag"): TagList {
    const found = lists.find((l) => l.id === ref) ?? lists.find((l) => norm(l.name) === norm(ref) && l.kind !== "contacts");
    const list = found ?? sheets.createList(actor, { name: ref || tr("Étiquettes"), kind, folder_id: folderId });
    if (!found) lists.push(list);
    if (Array.isArray(options)) for (const o of options.slice(0, 100)) if (String(o).trim()) sheets.saveTag(actor, list.id, { name: String(o) });
    return list;
  }

  function readableOps(a: Actor, actor: SheetActor, id: string, changes: unknown): { ops: Op[]; created: string[]; warnings: string[] } {
    if (!Array.isArray(changes) || !changes.length) throw new SheetError(400, "Send changes: [{action, ...}].");
    if (changes.length > 1000) throw new SheetError(400, "At most 1000 changes at once.");
    const data = sheets.read(a, id);
    const chain = chainOf(folderOfSheet(a, id));
    const folderId = chain[chain.length - 1] ?? null;
    const lists = sheets.lists(a.workspaceId, chain).lists;
    const items = new Map<string, SheetItem>(data.items.map((x) => [x.id, x]));
    const cols = () => [...items.values()].filter((x) => x.type === "column").sort((x, y) => Number(x.order) - Number(y.order));
    const rows = () => [...items.values()].filter((x) => x.type === "row");
    const views = () => [...items.values()].filter((x) => x.type === "view");
    const ops: Op[] = [];
    const created: string[] = [];
    const warnings: string[] = [];
    let dir: Person[] | null = null;
    const directory = () => (dir ??= people(a, id));
    let n = 0;
    const newId = (p: string) => `${p}${Date.now().toString(36)}${(n++).toString(36)}${Math.random().toString(36).slice(2, 5)}`;

    const colRef = (ref: unknown): SheetItem => {
      const r = String(ref ?? "");
      const c = items.get(r);
      if (c && c.type === "column") return c;
      const byName = bothNames(r).map((n) => cols().find((x) => norm(x.name) === n)).find(Boolean);
      if (!byName) throw new SheetError(400, `No column "${r}". Columns: ${cols().map((x) => `"${String(x.name)}"`).join(", ")}.`);
      return byName;
    };
    const rowRef = (ref: unknown): SheetItem => {
      const r = String(ref ?? "");
      const row = items.get(r);
      if (row && row.type === "row") return row;
      // or by the text of the first column
      const first = cols().find((c) => c.kind === "text");
      const byText = first ? rows().filter((x) => norm((x.cells as Record<string, unknown>)?.[first.id]) === norm(r)) : [];
      if (byText.length === 1) return byText[0]!;
      throw new SheetError(400, byText.length > 1 ? `Several rows are called "${r}": use the row id.` : `No row "${r}". read_sheet gives row ids.`);
    };
    const viewRef = (ref: unknown): SheetItem => {
      const r = String(ref ?? "");
      const v = items.get(r) ?? bothNames(r).map((n) => views().find((x) => norm(x.name) === n)).find(Boolean);
      if (!v || v.type !== "view") throw new SheetError(400, `No view "${r}".`);
      return v;
    };
    const tagFor = (listId: string, name: string): string => {
      const existing = sheets.findTag(listId, name);
      if (existing) return existing.id;
      const t = sheets.saveTag(actor, listId, { name });
      created.push(`${t.name} (${lists.find((l) => l.id === listId)?.name ?? "liste"})`);
      return t.id;
    };
    const personFor = (raw: string): string => {
      if (/^(u|a|t):/.test(raw)) return raw;
      const want = norm(raw);
      const all = directory();
      const hit =
        all.find((p) => norm(p.email) === want) ??
        all.find((p) => norm(p.name) === want) ??
        all.find((p) => norm(p.name).split(" ")[0] === want) ??
        null;
      if (hit) return hit.ref;
      const contacts = sheets.contactsList(actor);
      const t = sheets.saveTag(actor, contacts.id, raw.includes("@") ? { name: raw.split("@")[0]!, fields: { email: raw } } : { name: raw });
      created.push(`${t.name} (Contacts)`);
      dir = null;
      return `t:${t.id}`;
    };
    const linkFor = (raw: string): string | null => {
      const direct = library.item(raw);
      if (direct && library.canSeeItem(viewer(a), direct)) return direct.id;
      const hit = library.search(viewer(a), raw, 5).find((e) => e.kind !== "project" && e.kind !== "folder");
      if (hit) return hit.id;
      warnings.push(`No Dada item called "${raw}": left out.`);
      return null;
    };
    const value = (col: SheetItem, v: unknown): unknown => {
      if (v === null || v === undefined || v === "") return null;
      const many = (x: unknown) => (Array.isArray(x) ? x : typeof x === "string" && col.kind !== "status" ? x.split(/\s*[,;]\s*/) : [x]).map((s) => String(s).trim()).filter(Boolean);
      switch (col.kind as ColumnKind) {
        case "status":
        case "tags":
          return many(v).map((name) => (/^tag_/.test(name) ? name : tagFor(String(col.list), name)));
        case "people":
          return many(v).map(personFor);
        case "link":
          return many(v).map(linkFor).filter((x): x is string => !!x);
        case "date": {
          const s = String(v).trim();
          const fr = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
          return fr ? `${fr[3]}-${fr[2]!.padStart(2, "0")}-${fr[1]!.padStart(2, "0")}` : s.slice(0, 10);
        }
        default:
          return v;
      }
    };
    const cellsOf = (values: unknown): Record<string, unknown> => {
      if (!values || typeof values !== "object") return {};
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(values as Record<string, unknown>)) {
        const col = colRef(k);
        out[col.id] = value(col, v);
      }
      return out;
    };

    for (const raw of changes) {
      const c = (raw ?? {}) as Record<string, unknown>;
      switch (String(c.action)) {
        case "add_row": {
          const id = typeof c.id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(c.id) && !items.has(c.id) ? c.id : newId("r");
          const all = rows().map((x) => Number(x.order) || 0);
          let order = (all.length ? Math.max(...all) : 0) + 1;
          if (c.after) {
            const after = rowRef(c.after);
            const next = rows().filter((x) => Number(x.order) > Number(after.order)).sort((x, y) => Number(x.order) - Number(y.order))[0];
            order = next ? (Number(after.order) + Number(next.order)) / 2 : Number(after.order) + 1;
          }
          const cells = Object.fromEntries(Object.entries(cellsOf(c.values)).filter(([, v]) => v !== null && !(Array.isArray(v) && !v.length)));
          const item: SheetItem = { id, type: "row", order, cells };
          items.set(id, item);
          ops.push({ op: "put", item });
          break;
        }
        case "update_row": {
          const row = rowRef(c.row);
          for (const [col, v] of Object.entries(cellsOf(c.values))) ops.push({ op: "cell", row: row.id, col, value: v });
          break;
        }
        case "delete_row":
          ops.push({ op: "del", id: rowRef(c.row).id });
          items.delete(rowRef(c.row).id);
          break;
        case "add_column": {
          const kind = String(c.kind ?? "text") as ColumnKind;
          const id = newId("c");
          const order = Math.max(0, ...cols().map((x) => Number(x.order) || 0)) + 1;
          const item: SheetItem = { id, type: "column", name: String(c.name ?? tr("Colonne")), kind, order };
          if (kind === "tags") item.list = findOrMakeList(actor, lists, String(c.list ?? c.name ?? ""), folderId, c.options).id;
          if (kind === "status") item.list = c.list ? findOrMakeList(actor, lists, String(c.list), null, c.options, "status").id : sheets.statusList(actor).id;
          items.set(id, item);
          ops.push({ op: "put", item });
          break;
        }
        case "update_column": {
          const col = colRef(c.column);
          const set: Record<string, unknown> = {};
          if (c.name) set.name = String(c.name);
          if (c.width) set.width = Number(c.width);
          if (Array.isArray(c.options) && col.list) for (const o of c.options) tagFor(String(col.list), String(o));
          if (Object.keys(set).length) ops.push({ op: "patch", id: col.id, set });
          break;
        }
        case "delete_column":
          ops.push({ op: "del", id: colRef(c.column).id });
          break;
        case "add_view":
        case "update_view": {
          const set: Record<string, unknown> = {};
          if (c.name) set.name = String(c.name);
          if (c.layout) set.layout = String(c.layout);
          for (const k of ["group", "start", "end", "sort"] as const) if (c[k]) set[k] = colRef(c[k]).id;
          if (c.sort_desc !== undefined) set.desc = !!c.sort_desc;
          if (c.filter !== undefined) {
            const f = (c.filter ?? {}) as Record<string, unknown>;
            if (!c.filter) set.filter = null;
            else {
              const col = colRef(f.column);
              const v = value(col, f.value);
              set.filter = { col: col.id, value: Array.isArray(v) ? v[0] : v };
            }
          }
          if (String(c.action) === "add_view") {
            const item: SheetItem = { id: newId("v"), type: "view", name: tr("Vue"), layout: "table", order: views().length + 1, ...set };
            items.set(item.id, item);
            ops.push({ op: "put", item });
          } else ops.push({ op: "patch", id: viewRef(c.view).id, set });
          break;
        }
        case "delete_view":
          ops.push({ op: "del", id: viewRef(c.view).id });
          break;
        case "comment": {
          const row = rowRef(c.row);
          const col = c.column ? colRef(c.column) : null;
          const text = String(c.text ?? "").trim().slice(0, 4000);
          if (!text) throw new SheetError(400, "A comment needs text.");
          const existing = [...items.values()].find((x) => x.type === "comment" && x.row === row.id && (x.col ?? null) === (col?.id ?? null) && !x.resolved);
          const msg = { name: actor.userName, agent: actor.agent, text, at: new Date().toISOString() };
          if (existing) ops.push({ op: "patch", id: existing.id, set: { thread: [...((existing.thread as unknown[]) ?? []), msg] } });
          else ops.push({ op: "put", item: { id: newId("m"), type: "comment", row: row.id, ...(col ? { col: col.id } : {}), thread: [msg] } });
          break;
        }
        default:
          throw new SheetError(400, `Unknown action "${String(c.action)}". Actions: add_row, update_row, delete_row, add_column, update_column, delete_column, add_view, update_view, delete_view, comment.`);
      }
    }
    return { ops, created, warnings };
  }
}

export type { Tag };

/** Where an agent's changes land: the last cell it wrote, else the last line it added or changed. */
export function agentSpot(ops: readonly Op[]): { cell: { row: string; col?: string } } | undefined {
  for (let i = ops.length - 1; i >= 0; i--) {
    const op = ops[i]!;
    if (op.op === "cell") return { cell: { row: op.row, col: op.col } };
    if (op.op === "put" && (op.item as { type?: string }).type === "row") return { cell: { row: op.item.id } };
    if (op.op === "patch") return { cell: { row: op.id } };
  }
  return undefined;
}
