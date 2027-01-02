import { readFileSync } from "node:fs";
import express, { type Express, type Request, type Response } from "express";
import type { Library, Viewer } from "./library.ts";
import type { MediaAccess } from "./media-access.ts";
import { Mediatheque, MediathequeError, KEEP_ORIGINAL_BYTES, type ListQuery } from "./mediatheque.ts";
import { PART_BYTES } from "./media.ts";
import type { SheetActor } from "./sheet.ts";
import { errorBox, esc, page } from "./views.ts";
import type { Actor } from "./work-routes.ts";
import { browserTr, tr, trPage } from "./lang/index.ts";

/**
 * HTTP for the media library. JSON under /id/api/mediatheque (the browser and the connector use the
 * same calls), the app at /id/mediatheque.
 *
 *   GET    /id/api/mediatheque/items?folder=&deep=&q=&kind=&status=&tags=&untagged=&sort=&offset=&limit=
 *          with ids=<mit_…,mit_…>: these media, in this order
 *   GET    /id/api/mediatheque/items/:id
 *   POST   /id/api/mediatheque/files           {ids: [med_…]}  what these files are: original, light version or thumbnail
 *   POST   /id/api/mediatheque/items           {file_id, folder_id?, name?, tags?, status?, keep_original?, origin?, taken_at?, made_with?}
 *   PATCH  /id/api/mediatheque/items/:id       {name?, folder_id?, status?, tags?, add_tags?, remove_tags?, origin?, made_with?}
 *   POST   /id/api/mediatheque/batch           {ids, ...same as PATCH}
 *   DELETE /id/api/mediatheque/items/:id
 *   GET    /id/api/mediatheque/overview?folder=   cards per tag list, statuses, untagged, latest
 *   GET    /id/api/mediatheque/groups?list=&folder=&…   items in rows by the tags of one list ("Regrouper par")
 *   GET    /id/api/mediatheque/lists?folder=      lists and tags an item there can use, and the status list
 *
 * The bytes travel through /id/api/media (uploads in parts), then become an item here.
 *
 *   GET /id/mediatheque                   the team's media
 *   GET /id/mediatheque?folder=<id>       a project's or a folder's media
 *   GET /id/mediatheque/m/<id>            one media, open in the viewer
 */
export interface MediathequeDeps {
  mediatheque: Mediatheque;
  library: Library;
  actor: (req: Request) => Promise<Actor | null>;
  /** Adds the keys of private files to the addresses an agent gets (see media-access.ts). */
  access?: MediaAccess;
  /** Room used and allowed for files (hosted organisations), shown as a gauge. */
  storage?: () => { used: number; limit: number | null; more?: string };
  /** The team or project theme as CSS, empty for the default look. */
  themeCss?: (a: Actor, folderId: string | null) => string;
}

const APP_DIR = new URL("./mediatheque-app/", import.meta.url);
const asset = (name: string) => readFileSync(new URL(name, APP_DIR), "utf8");
const themeStyle = (css: string) => (css ? `<style id="dada-theme">${css.replace(/<\//g, "<\\/")}</style>` : "");

export function mountMediatheque(app: Express, deps: MediathequeDeps): void {
  const { mediatheque, library } = deps;
  const json = express.json({ limit: "1mb" });
  const viewer = (a: Actor): Viewer => ({ userId: a.user.id, workspaceId: a.workspaceId, role: a.role });
  const who = (a: Actor, req: Request): SheetActor => ({
    userId: a.user.id,
    userName: a.user.name || a.user.email,
    workspaceId: a.workspaceId,
    agent: a.agent ? a.agent.name : req.get("authorization")?.startsWith("Bearer ") || req.get("x-dada-internal-secret") ? tr("Agent") : null,
  });

  const api = (fn: (a: Actor, req: Request, res: Response) => unknown) => async (req: Request, res: Response) => {
    const a = await deps.actor(req);
    if (!a) return res.status(401).json({ error: "Sign in first." });
    try {
      const out = await fn(a, req, res);
      const session = !req.get("authorization") && !req.get("x-dada-internal-secret");
      if (!res.headersSent) res.json(session || !deps.access ? out : deps.access.sealJson(viewer(a), out));
    } catch (error) {
      if (error instanceof MediathequeError) return res.status(error.status).json({ error: error.message });
      if (error instanceof Error && "status" in error && typeof (error as { status: unknown }).status === "number") {
        return res.status((error as unknown as { status: number }).status).json({ error: error.message });
      }
      throw error;
    }
  };

  const listQuery = (req: Request): ListQuery => {
    const q = req.query as Record<string, string | undefined>;
    const many = (v?: string) => (v ? v.split(",").map((s) => s.trim()).filter(Boolean) : undefined);
    return {
      ids: many(q.ids)?.slice(0, 500),
      folder: q.folder || null,
      deep: q.deep !== "0",
      where: q.where === "unfiled" ? "unfiled" : "all",
      q: q.q,
      kind: q.kind,
      status: many(q.status),
      tags: many(q.tags),
      untagged: q.untagged === "1",
      by: q.by,
      source: q.source,
      sort: (["new", "old", "taken", "name"] as const).find((s) => s === q.sort),
      offset: Number(q.offset) || 0,
      limit: Number(q.limit) || 100,
    };
  };

  app.get("/id/api/mediatheque/items", api((a, req) => mediatheque.list(viewer(a), listQuery(req))));
  app.get("/id/api/mediatheque/items/:id", api((a, req) => mediatheque.sheet(viewer(a), String(req.params.id))));
  app.post(
    "/id/api/mediatheque/items",
    json,
    api((a, req, res) => {
      res.status(201);
      return mediatheque.add(viewer(a), who(a, req), req.body ?? {});
    }),
  );
  app.patch("/id/api/mediatheque/items/:id", json, api((a, req) => mediatheque.update(viewer(a), who(a, req), String(req.params.id), req.body ?? {})));
  app.delete(
    "/id/api/mediatheque/items/:id",
    api((a, req) => {
      mediatheque.remove(viewer(a), String(req.params.id));
      return { ok: true };
    }),
  );
  app.post(
    "/id/api/mediatheque/batch",
    json,
    api((a, req) => {
      const { ids, delete: del, ...patch } = (req.body ?? {}) as { ids: string[]; delete?: boolean } & Record<string, unknown>;
      if (del) {
        const errors: { id: string; error: string }[] = [];
        for (const id of ids ?? []) {
          try {
            mediatheque.remove(viewer(a), String(id));
          } catch (e) {
            errors.push({ id: String(id), error: e instanceof Error ? e.message : String(e) });
          }
        }
        return { deleted: (ids ?? []).length - errors.length, errors };
      }
      return mediatheque.batch(viewer(a), who(a, req), ids, patch);
    }),
  );
  app.post(
    "/id/api/mediatheque/files",
    json,
    api((a, req) => ({ files: mediatheque.filesOf(viewer(a), Array.isArray(req.body?.ids) ? (req.body.ids as unknown[]).map(String) : []) })),
  );
  app.get("/id/api/mediatheque/overview", api((a, req) => ({ ...mediatheque.overview(viewer(a), (req.query.folder as string) || null), storage: deps.storage?.() ?? null })));
  app.get(
    "/id/api/mediatheque/groups",
    api((a, req) => mediatheque.groups(viewer(a), { ...listQuery(req), list: String(req.query.list ?? ""), per: Number(req.query.per) || 12 })),
  );
  app.get("/id/api/mediatheque/lists", api((a, req) => mediatheque.lists(viewer(a), who(a, req), (req.query.folder as string) || null)));

  // ---------- the app ----------

  app.get("/id/mediatheque-app/:file", (req, res) => {
    const file = String(req.params.file);
    if (!/^mediatheque\.(js|css)$/.test(file)) return res.status(404).end();
    // The script reads its texts through tr, in the language of the person.
    const js = file.endsWith(".js");
    res.type(js ? "js" : "css").set("Cache-Control", "no-cache").send(js ? browserTr() + asset(file) : asset(file));
  });

  const open = async (req: Request, res: Response, itemId: string | null) => {
    const a = await deps.actor(req);
    if (!a) return res.redirect(`/id/login?next=${encodeURIComponent(req.originalUrl)}`);
    const v = viewer(a);
    const folderId = typeof req.query.folder === "string" && req.query.folder ? req.query.folder : null;
    let itemFolder: string | null = null;
    if (itemId) {
      try {
        itemFolder = mediatheque.get(v, itemId).folder_id;
      } catch (error) {
        if (!(error instanceof MediathequeError)) throw error;
        return res.status(404).send(page({ title: tr("Médiathèque"), user: a.user, body: errorBox(tr("Ce média est introuvable, ou vous n'y avez pas accès.")) }));
      }
    }
    if (folderId && !library.canSeeFolder(v, folderId)) {
      return res.status(404).send(page({ title: tr("Médiathèque"), user: a.user, body: errorBox(tr("Ce dossier est introuvable, ou vous n'y avez pas accès.")) }));
    }
    const path = folderId ? library.pathOf(folderId).map((f) => ({ id: f.id, name: f.name })) : [];
    const projects = [...library.visibleFolders(v).values()].filter((f) => !f.parent_id && (!f.archived_at || f.id === path[0]?.id)).map((f) => ({ id: f.id, name: f.name }));
    // Inside the app's frame, the app names the page ("Médias") over the left of our bar.
    const embed = req.query.embed === "1" || req.get("sec-fetch-dest") === "iframe";
    const boot = {
      embed,
      folder: folderId,
      path,
      open: itemId,
      me: { id: a.user.id, name: a.user.name || a.user.email },
      can_edit: library.allowed(v, folderId ?? itemFolder, "edit"),
      projects,
      folders: [...library.visibleFolders(v).values()].map((f) => ({ id: f.id, name: f.name, parent_id: f.parent_id })),
      keep_original_bytes: KEEP_ORIGINAL_BYTES,
      part_bytes: PART_BYTES,
      back: folderId ? `/review?folder=${encodeURIComponent(path[0]?.id ?? folderId)}` : "/review",
    };
    const title = path.length ? tr`${path[0]!.name} · Médias` : tr("Médiathèque");
    res
      .type("html")
      .set("Cache-Control", "no-store")
      .send(
        trPage(asset("mediatheque.html"))
          .replace("{{TITLE}}", () => esc(title))
          .replace("{{BOOT}}", () => JSON.stringify(boot).replace(/</g, "\\u003c"))
          .replace("<!--theme-->", () => (deps.themeCss ? themeStyle(deps.themeCss(a, folderId)) : "")),
      );
  };
  app.get("/id/mediatheque", (req, res) => open(req, res, null));
  app.get("/id/mediatheque/m/:id", (req, res) => open(req, res, String(req.params.id)));
}
