import express, { type Express, type Request, type Response } from "express";
import { timingSafeEqual } from "node:crypto";
import type { ArtifactServerClient } from "./artifact-server.js";
import { loadDeck } from "./deck-tools.js";
import type { WriteBridge } from "./write-bridge.js";

/**
 * What core needs to export a deck, a Web page or a document (Word, PowerPoint, PDF…).
 * core holds the person's session and calls here over the private network with the internal
 * secret and a token made for that person, so artifact-server checks their access.
 *
 *   GET /internal/export/deck/:id    {deck, html}      the deck's data and its page
 *   GET /internal/export/page/:id    {html}            the page's current index.html
 *   GET /internal/export/write/:id   {title, markdown} the whole document, every page
 */
export interface ExportSourceOptions {
  internalSecret: string;
  clientFor(personLibraryToken: string): ArtifactServerClient;
  write?: WriteBridge;
}

export function mountExportSource(app: Express, options: ExportSourceOptions): void {
  const guard = (req: Request, res: Response): { client: ArtifactServerClient; token: string } | null => {
    const a = Buffer.from(req.get("x-dada-internal-secret") ?? "");
    const b = Buffer.from(options.internalSecret);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      res.status(401).json({ error: "unauthorized" });
      return null;
    }
    const auth = req.get("authorization") ?? "";
    if (!auth.startsWith("Bearer ")) {
      res.status(401).json({ error: "missing person token" });
      return null;
    }
    const token = auth.slice(7).trim();
    return { client: options.clientFor(token), token };
  };
  const fail = (res: Response, error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    res.status(/not found|404/i.test(message) ? 404 : 502).json({ error: message });
  };

  const router = express.Router();
  router.get("/deck/:id", async (req, res) => {
    const g = guard(req, res);
    if (!g) return;
    try {
      const id = String(req.params.id);
      const { deck } = await loadDeck(g.client, id);
      const page = await g.client.readPage(id).catch(() => null);
      res.set("Cache-Control", "no-store").json({ deck, html: page?.text });
    } catch (error) {
      fail(res, error);
    }
  });
  router.get("/page/:id", async (req, res) => {
    const g = guard(req, res);
    if (!g) return;
    try {
      const page = await g.client.readPage(String(req.params.id));
      res.set("Cache-Control", "no-store").json({ html: page.text, name: page.name });
    } catch (error) {
      fail(res, error);
    }
  });
  router.get("/write/:id", async (req, res) => {
    const g = guard(req, res);
    if (!g) return;
    if (!options.write) return res.status(404).json({ error: "Dada Doc is not set up on this server." });
    try {
      const snap = await options.write.snapshot(String(req.params.id), { userAgent: "Dada Page export" });
      if (!snap) return res.status(404).json({ error: "Document not found." });
      res.set("Cache-Control", "no-store").json(snap);
    } catch (error) {
      fail(res, error);
    }
  });
  app.use("/internal/export", router);
}
