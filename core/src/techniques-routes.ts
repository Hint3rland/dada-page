import { readFileSync } from "node:fs";
import express, { type Express, type Request, type Response } from "express";
import type { Viewer } from "./library.ts";
import type { MediaAccess } from "./media-access.ts";
import { emptyBox, gallery, sheet } from "./techniques-page.ts";
import { TechniqueError, type Techniques } from "./techniques.ts";
import { errorBox, esc, page } from "./views.ts";
import type { Actor } from "./work-routes.ts";
import { shownName, tr } from "./lang/index.ts";

/**
 * HTTP for the team's techniques. JSON for the agents (connector) and the pages below:
 *
 *   GET    /id/api/techniques?q=&result=       the team's techniques, the most used first
 *   GET    /id/api/techniques/count            {count, team}: whether the menu shows them to this person
 *   GET    /id/api/techniques/:id?version=     one, whole
 *   GET    /id/api/techniques/:id/file?name=   one of its files, with its words when it is a text
 *   POST   /id/api/techniques                  save one
 *   PATCH  /id/api/techniques/:id              change it: only what is sent changes, the version before stays
 *   DELETE /id/api/techniques/:id              take it out; POST /:id/restore brings it back
 *   POST   /id/api/techniques/:id/use          {project_id?}
 *   POST   /id/api/techniques/:id/rate         {stars?, words?, subject?, picture?, project_id?, stuck?}
 *
 *   GET /id/techniques        the gallery
 *   GET /id/techniques/:id    one technique
 */
export interface TechniquesDeps {
  techniques: Techniques;
  actor: (req: Request) => Promise<Actor | null>;
  access: MediaAccess;
  publicUrl: string;
}

const APP_DIR = new URL("./techniques-app/", import.meta.url);
const asset = (name: string) => readFileSync(new URL(name, APP_DIR), "utf8");

export function mountTechniques(app: Express, deps: TechniquesDeps): void {
  const { techniques } = deps;
  // Scripts come as text, in the stages they belong to.
  const json = express.json({ limit: "4mb" });
  const viewer = (a: Actor): Viewer => ({ userId: a.user.id, workspaceId: a.workspaceId, role: a.role });
  const who = (a: Actor) => ({ agent: a.agent ? shownName(a.agent.name) : null });

  const api = (fn: (a: Actor, req: Request, res: Response) => unknown) => async (req: Request, res: Response) => {
    const a = await deps.actor(req);
    if (!a) return res.status(401).json({ error: "Sign in first." });
    try {
      const out = await fn(a, req, res);
      if (!res.headersSent) res.json(deps.access.sealJson(viewer(a), out));
    } catch (error) {
      if (error instanceof TechniqueError) return res.status(error.status).json({ error: error.message, ...(error.code ? { code: error.code } : {}) });
      if (error instanceof Error && typeof (error as { status?: unknown }).status === "number") return res.status((error as unknown as { status: number }).status).json({ error: error.message });
      throw error;
    }
  };
  const id = (req: Request) => String(req.params.id);

  app.get("/id/api/techniques/count", api((a) => ({ count: techniques.count(viewer(a)), team: a.role !== "guest" })));
  app.get("/id/api/techniques", api((a, req) => ({ techniques: techniques.list(viewer(a), { q: req.query.q as string | undefined, result: req.query.result as string | undefined }) })));
  app.get("/id/api/techniques/:id", api((a, req) => ({ technique: techniques.get(viewer(a), id(req), Number(req.query.version) || undefined) })));
  app.get("/id/api/techniques/:id/file", api((a, req) => ({ file: techniques.file(viewer(a), id(req), String(req.query.name ?? "")) })));
  app.post(
    "/id/api/techniques",
    json,
    api(async (a, req, res) => {
      const out = await techniques.create(viewer(a), who(a), req.body ?? {});
      res.status(201);
      return out;
    }),
  );
  app.patch("/id/api/techniques/:id", json, api((a, req) => techniques.change(viewer(a), who(a), id(req), req.body ?? {})));
  app.delete("/id/api/techniques/:id", api((a, req) => ({ removed: techniques.remove(viewer(a), id(req)) })));
  app.post("/id/api/techniques/:id/restore", api((a, req) => ({ technique: techniques.restore(viewer(a), id(req)) })));
  app.post("/id/api/techniques/:id/use", json, api((a, req) => ({ technique: techniques.use(viewer(a), who(a), id(req), req.body ?? {}) })));
  app.post("/id/api/techniques/:id/rate", json, api((a, req) => ({ technique: techniques.rate(viewer(a), who(a), id(req), req.body ?? {}) })));

  app.get("/id/techniques-app/:file", (req, res) => {
    const file = String(req.params.file);
    if (!/^techniques\.(js|css)$/.test(file)) return res.status(404).end();
    res.type(file.endsWith(".js") ? "js" : "css").set("Cache-Control", "no-cache").send(asset(file));
  });

  // ---------- the pages ----------

  const embedded = (req: Request) => req.query.embed === "1";
  const q = (req: Request) => (embedded(req) ? "?embed=1" : "");
  const html = (fn: (a: Actor, req: Request) => { title: string; body: string; up?: string }) => async (req: Request, res: Response) => {
    const a = await deps.actor(req);
    if (!a) return res.redirect(`/id/login?next=${encodeURIComponent(req.originalUrl)}`);
    const send = (status: number, out: { title: string; body: string; up?: string }) =>
      res
        .status(status)
        .type("html")
        .set("Cache-Control", "no-store")
        .send(deps.access.sealFor(viewer(a), page({ ...out, user: a.user, full: true, embed: embedded(req), body: `<link rel="stylesheet" href="/id/techniques-app/techniques.css">${out.body}<script src="/id/techniques-app/techniques.js"></script>` })));
    try {
      send(200, fn(a, req));
    } catch (error) {
      if (!(error instanceof TechniqueError)) throw error;
      const said = error.status === 403 ? tr("Les skills sont réservés à l'équipe.") : tr("Ce skill est introuvable. Il a peut-être été retiré.");
      send(error.status, { title: tr("Skills"), up: error.status === 404 ? "/id/techniques" : undefined, body: errorBox(said) });
    }
  };

  app.get(
    "/id/techniques",
    html((a, req) => {
      const v = viewer(a);
      const list = techniques.list(v);
      const title = tr("Skills");
      const gone = typeof req.query.removed === "string" ? techniques.removed(v, req.query.removed) : null;
      const undo = gone ? tr`<p class="tq-undo" role="status">« ${esc(gone.title)} » est retiré. <button type="button" class="tq-link" data-restore="${esc(gone.id)}">Annuler</button></p>` : "";
      const head = embedded(req) ? "" : `<h1 class="tq-h1">${title}</h1>`;
      if (!list.length) return { title, body: `<div class="tq">${head}${undo}${emptyBox()}</div>` };
      return { title, body: `<div class="tq">${head}${undo}${gallery(list, q(req))}</div>` };
    }),
  );
  app.get(
    "/id/techniques/:id",
    html((a, req) => {
      const t = techniques.get(viewer(a), id(req));
      return { title: t.title, up: "/id/techniques", body: sheet(t, `${deps.publicUrl}/id/techniques/${t.id}`, embedded(req)) };
    }),
  );
}
