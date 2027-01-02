import { readFileSync } from "node:fs";
import express, { type Express, type Request, type Response } from "express";
import { Canvases, CanvasError, type CanvasActor, type Op } from "./canvas.ts";
import type { Library, Viewer } from "./library.ts";
import { errorBox, esc, page } from "./views.ts";
import type { Actor } from "./work-routes.ts";
import type { Here } from "./here.ts";
import { browserTr, tr, trPage } from "./lang/index.ts";
import { isWorkflow } from "./workflow.ts";

/**
 * HTTP for Dada Canvas. JSON under /id/api/canvas (the board in the browser and the connector use
 * the same calls), the board itself at /id/canvas/:id, images at /id/canvas-files/:name.
 *
 *   POST  /id/api/canvas                       {title?, folder_id?, kind?}  a new canvas (or kind "workflow"), filed in the library
 *   GET   /id/api/canvas/:id                   every element
 *   PATCH /id/api/canvas/:id                   {title}
 *   GET   /id/api/canvas/:id/changes?since=N   what changed after N (deleted ones as tombstones)
 *   POST  /id/api/canvas/:id/ops               {ops: [{op:"put",node} | {op:"patch",id,set} | {op:"del",id}]}
 *   POST  /id/api/canvas/:id/claims            {page,x,y,w,h,note?,minutes?}  an agent shows where it works
 *   POST  /id/api/canvas/:id/claims/:cid/finish {label?}  frees it and saves a version
 *   GET   /id/api/canvas/:id/versions          the saved versions
 *   POST  /id/api/canvas/:id/versions          {label?}  saves one now
 *   GET   /id/api/canvas/:id/versions/:n       one version's elements
 *   POST  /id/api/canvas/:id/versions/:n/restore
 *   POST  /id/api/canvas/:id/files             an image (raw body, Content-Type image/*) → {url}
 *
 * A canvas is seen by whoever sees its library item (kind "board"): restricted projects stay closed.
 */
export interface CanvasDeps {
  canvases: Canvases;
  library: Library;
  actor: (req: Request) => Promise<Actor | null>;
  /** The team's theme as CSS for a board in this folder (its project's, else the team's). */
  themeCss?: (a: Actor, folderId: string | null) => string;
  /** Who is on the board now (here.ts): an agent that changes it shows in the avatars. */
  here?: Here;
}

const themeStyle = (css: string) => (css ? `<style id="dada-theme">${css.replace(/<\//g, "<\\/")}</style>` : "");

const BOARD_DIR = new URL("./canvas-app/", import.meta.url);
const asset = (name: string) => readFileSync(new URL(name, BOARD_DIR), "utf8");

export function mountCanvas(app: Express, deps: CanvasDeps): void {
  const { canvases, library } = deps;
  const json = express.json({ limit: "4mb" });

  const who = (a: Actor, req: Request): CanvasActor => ({
    userId: a.user.id,
    userName: a.user.name || a.user.email,
    workspaceId: a.workspaceId,
    // The connector's token names its agent; a token without one is still an agent.
    agent: a.agent ? a.agent.name : req.get("authorization")?.startsWith("Bearer ") || req.get("x-dada-internal-secret") ? tr("Agent") : null,
  });
  const viewer = (a: Actor): Viewer => ({ userId: a.user.id, workspaceId: a.workspaceId, role: a.role });
  /** 404 when the canvas sits in a project this person cannot open. */
  const mayOpen = (a: Actor, id: string) => {
    const item = library.itemByRef(a.workspaceId, "board", id);
    const { rights } = library.rightsOn(viewer(a), id, ["board"]);
    if (!rights.has("view")) throw new CanvasError(404, "Canvas not found.");
    return { item, rights };
  };

  const api =
    (fn: (a: Actor, req: Request, res: Response) => unknown, opts: { open?: boolean } = { open: true }) =>
    async (req: Request, res: Response) => {
      const a = await deps.actor(req);
      if (!a) return res.status(401).json({ error: "Sign in first." });
      try {
        if (opts.open && req.params.id) {
          const { rights } = mayOpen(a, String(req.params.id));
          // Readers, commenters and clients of a project look at its canvases; they do not change them.
          if (req.method !== "GET" && !rights.has("edit"))
            throw new CanvasError(403, "Your role in this project lets you look at this canvas, not change it.");
        }
        const out = await fn(a, req, res);
        if (!res.headersSent) res.json(out);
      } catch (error) {
        if (error instanceof CanvasError) return res.status(error.status).json({ error: error.message });
        if (error instanceof Error && "status" in error && typeof (error as { status: unknown }).status === "number") {
          return res.status((error as unknown as { status: number }).status).json({ error: error.message });
        }
        throw error;
      }
    };

  const withLinks = (id: string) => ({ link: `/id/canvas/${id}` });

  app.post(
    "/id/api/canvas",
    json,
    api(
      (a, req, res) => {
        const folderId = req.body?.folder_id ? String(req.body.folder_id) : null;
        if (!library.allowed(viewer(a), folderId, "edit")) throw new CanvasError(403, "Your role in this project does not let you add a canvas here.");
        const made = canvases.create(who(a, req), { title: req.body?.title, pageName: req.body?.page_name, workflow: req.body?.kind === "workflow" });
        const item = library.upsertItem(viewer(a), { kind: "board", ref: made.canvas.id, title: made.canvas.title, url: `/id/canvas/${made.canvas.id}`, folderId });
        res.status(201);
        return { ...made, item_id: item.id, folder_id: item.folder_id, ...withLinks(made.canvas.id) };
      },
      { open: false },
    ),
  );
  app.get("/id/api/canvas/:id", api((a, req) => ({ ...canvases.read(a, String(req.params.id)), ...withLinks(String(req.params.id)) })));
  app.patch(
    "/id/api/canvas/:id",
    json,
    api((a, req) => {
      const id = String(req.params.id);
      const canvas = canvases.rename(who(a, req), id, String(req.body?.title ?? ""));
      const item = library.itemByRef(a.workspaceId, "board", id);
      if (item) library.upsertItem(viewer(a), { kind: "board", ref: id, title: canvas.title, url: item.url });
      return { canvas };
    }),
  );
  app.get("/id/api/canvas/:id/changes", api((a, req) => canvases.changes(a, String(req.params.id), Number(req.query.since) || 0)));
  /** An agent at work shows on the board's avatars (its zone is drawn by the board itself, from its claim). */
  const agentAt = (a: Actor, id: string) => {
    if (a.agent) deps.here?.agent(a.workspaceId, id, a.agent, "writing");
  };
  app.post("/id/api/canvas/:id/ops", json, api((a, req) => {
    agentAt(a, String(req.params.id));
    return canvases.apply(who(a, req), String(req.params.id), (req.body?.ops ?? []) as Op[]);
  }));
  app.post("/id/api/canvas/:id/claims", json, api((a, req) => {
    agentAt(a, String(req.params.id));
    return { claim: canvases.claim(who(a, req), String(req.params.id), req.body ?? {}) };
  }));
  app.post(
    "/id/api/canvas/:id/claims/:cid/finish",
    json,
    api((a, req) => ({ version: canvases.finishClaim(who(a, req), String(req.params.id), String(req.params.cid), req.body?.label) })),
  );
  app.get("/id/api/canvas/:id/versions", api((a, req) => ({ versions: canvases.versions(a, String(req.params.id)) })));
  app.post("/id/api/canvas/:id/versions", json, api((a, req) => ({ version: canvases.saveVersion(who(a, req), String(req.params.id), String(req.body?.label ?? "").trim() || tr("Version enregistrée")) })));
  app.get("/id/api/canvas/:id/versions/:n", api((a, req) => canvases.version(a, String(req.params.id), Number(req.params.n))));
  app.post("/id/api/canvas/:id/versions/:n/restore", json, api((a, req) => canvases.restore(who(a, req), String(req.params.id), Number(req.params.n))));
  app.post(
    "/id/api/canvas/:id/files",
    express.raw({ type: () => true, limit: "8mb" }),
    api((a, req) => {
      const body = req.body instanceof Buffer ? new Uint8Array(req.body) : new Uint8Array();
      const f = canvases.addFile(a, String(req.get("content-type") ?? ""), body);
      canvases.usesFile(String(req.params.id), f.hash);
      return { url: `/id/canvas-files/${f.name}` };
    }),
  );
  app.get("/id/canvas-files/:name", async (req, res) => {
    const a = await deps.actor(req);
    if (!a) return res.status(401).end();
    const hash = String(req.params.name).split(".")[0] ?? "";
    const f = canvases.file(a.workspaceId, hash);
    if (!f) return res.status(404).end();
    // An image follows the canvases it is on; one on no canvas belongs to the team.
    const on = canvases.fileCanvases(a.workspaceId, hash);
    const rightsOn = library.rightsReader(viewer(a));
    if (!(on.length ? on.some((id) => rightsOn(id, ["board"]).rights.has("view")) : a.role !== "guest")) return res.status(404).end();
    res.set("Cache-Control", "private, max-age=31536000, immutable").set("Content-Security-Policy", "sandbox").type(f.contentType).send(Buffer.from(f.bytes));
  });

  // The scripts and styles of the board and of a workflow (plain files, no build step).
  app.get("/id/canvas-app/:file", (req, res) => {
    const file = String(req.params.file);
    if (!/^(board|workflow)\.(js|css)$/.test(file)) return res.status(404).end();
    // The script reads its texts through tr, in the language of the person.
    const js = file.endsWith(".js");
    res.type(js ? "js" : "css").set("Cache-Control", "no-cache").send(js ? browserTr() + asset(file) : asset(file));
  });

  // The board, for a person in the browser.
  app.get("/id/canvas/:id", async (req, res) => {
    const a = await deps.actor(req);
    if (!a) return res.redirect(`/id/login?next=${encodeURIComponent(req.originalUrl)}`);
    const id = String(req.params.id);
    try {
      const { item, rights } = mayOpen(a, id);
      const canvas = canvases.info(a, id);
      const alone = item !== null && !library.seesPlace(viewer(a), item);
      const folder = item?.folder_id ? library.folder(item.folder_id) : null;
      const boot = {
        id,
        title: canvas.title,
        item_id: item?.id ?? null,
        can: rights.has("edit") ? "edit" : rights.has("comment") ? "comment" : "view",
        // Invited to this page only: nothing here names or opens the rest of the team.
        alone,
        can_take: item === null || library.mayTake(viewer(a), item),
        folder: folder && !alone ? { id: folder.id, name: folder.name } : null,
        me: { id: a.user.id, name: a.user.name || a.user.email },
        back: folder ? `/review?folder=${encodeURIComponent(folder.id)}` : "/review",
      };
      res
        .type("html")
        .set("Cache-Control", "no-store")
        .send(
          trPage(asset(isWorkflow(id) ? "workflow.html" : "board.html"))
            // Functions: in a name, "$'" and "$&" are text, not patterns.
            .replace("{{TITLE}}", () => esc(canvas.title))
            .replace("{{BOOT}}", () => JSON.stringify(boot).replace(/</g, "\\u003c"))
            .replace("<!--theme-->", () => (deps.themeCss ? themeStyle(deps.themeCss(a, folder?.id ?? null)) : "")),
        );
    } catch (error) {
      if (!(error instanceof CanvasError)) throw error;
      const gone = isWorkflow(id) ? tr("Ce workflow est introuvable, ou vous n'y avez pas accès.") : tr("Ce canvas est introuvable, ou vous n'y avez pas accès.");
      res.status(error.status).send(page({ title: isWorkflow(id) ? "Workflow" : "Canvas", user: a.user, body: errorBox(gone) }));
    }
  });
}
