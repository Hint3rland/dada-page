import express, { type Express, type Request, type Response } from "express";
import { timingSafeEqual } from "node:crypto";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ArtifactServerClient } from "./artifact-server.js";
import { loadDeck, publishDeck, tagAsDeck } from "./deck-tools.js";
import { normalizeDeck, renderDeck, type DeckInput } from "../../deck/src/index.js";
import { deckAssets } from "./themes.js";
import type { WriteBridge } from "./write-bridge.js";

/**
 * What core needs to export a deck, a Web page or a document (Word, PowerPoint, PDF…).
 * core holds the person's session and calls here over the private network with the internal
 * secret and a token made for that person, so artifact-server checks their access.
 *
 *   GET /internal/export/deck/:id    {deck, html}      the deck's data and its page
 *   GET /internal/export/page/:id    {html}            the page's current index.html
 *   GET /internal/export/write/:id   {title, markdown} the whole document, every page
 *   GET /internal/export/write/:id/files/:name  a picture or file of the document, for a page shared by link
 *
 * Sending a project to another organisation (core/src/transfer.ts) reads and makes them whole:
 *
 *   GET  /internal/export/write/:id/state  {title, state}   the document as Write keeps it (comments included)
 *   POST /internal/import/page   text/html, title in x-dada-title        → {ref, url, title}
 *   POST /internal/import/deck   application/x-dada-json {deck}          → {ref, url, title}
 *   POST /internal/import/write  application/x-dada-doc (Write's packing) → {ref, url, title}
 *
 * From the cards of the app, for a document (core has checked the person's rights):
 *
 *   PUT    /internal/doc/:id/title  {title}   another title
 *   DELETE /internal/doc/:id                  erased for good
 *
 * Bodies are not JSON on purpose: pages and documents can be far over the 100 kB the MCP app accepts.
 */
export interface ExportSourceOptions {
  internalSecret: string;
  clientFor(personLibraryToken: string): ArtifactServerClient;
  write?: WriteBridge;
  /** Where the deck editor lives, for decks made again after a transfer. */
  editorBase?: string;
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
  router.get("/write/:id/state", async (req, res) => {
    const g = guard(req, res);
    if (!g) return;
    if (!options.write) return res.status(404).json({ error: "Dada Doc is not set up on this server." });
    try {
      const out = await options.write.state(String(req.params.id), options.internalSecret);
      if (!out) return res.status(404).json({ error: "Document not found." });
      res.set("Cache-Control", "no-store").json(out);
    } catch (error) {
      fail(res, error);
    }
  });
  router.get("/write/:id/files/:name", async (req, res) => {
    const g = guard(req, res);
    if (!g) return;
    if (!options.write) return res.status(404).json({ error: "Dada Doc is not set up on this server." });
    try {
      const file = await options.write.file(String(req.params.id), String(req.params.name), options.internalSecret);
      if (!file?.body) return res.status(404).json({ error: "File not found." });
      res.set({ "Cache-Control": "no-store", "Content-Type": file.headers.get("content-type") ?? "application/octet-stream" });
      await pipeline(Readable.fromWeb(file.body as never), res).catch(() => res.destroy());
    } catch (error) {
      fail(res, error);
    }
  });

  const imports = express.Router();
  const big = (type: string) => express.raw({ type, limit: "200mb" });
  imports.post("/page", big("text/html"), async (req, res) => {
    const g = guard(req, res);
    if (!g) return;
    try {
      const html = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (!html.some((byte) => byte > 32)) return res.status(400).json({ error: "Send the page as text/html." });
      const title = decodeURIComponent(req.get("x-dada-title") ?? "") || "Sans titre";
      // With x-dada-page-id: a new version of a page made just before (its links fixed).
      const pageId = req.get("x-dada-page-id") || undefined;
      const r = await g.client.publishHtml({ title, html, pageId });
      res.json({ ref: r.pageId, url: r.links.review, title: r.name });
    } catch (error) {
      fail(res, error);
    }
  });
  imports.post("/deck", big("application/x-dada-json"), async (req, res) => {
    const g = guard(req, res);
    if (!g) return;
    try {
      const { deck, page_id } = JSON.parse(Buffer.isBuffer(req.body) ? req.body.toString("utf8") : "{}") as { deck?: DeckInput; page_id?: string };
      if (!deck) return res.status(400).json({ error: "Send {deck}." });
      const normalized = normalizeDeck(deck);
      const r = page_id
        ? await publishDeck(g.client, page_id, normalized, options.editorBase)
        : await g.client.publishHtml({ title: normalized.title, html: renderDeck(normalized, { assets: await deckAssets(normalized) }) });
      if (!page_id) await tagAsDeck(g.client, r.pageId);
      res.json({ ref: r.pageId, url: r.links.review, title: r.name });
    } catch (error) {
      fail(res, error);
    }
  });
  imports.post("/write", big("application/x-dada-doc"), async (req, res) => {
    const g = guard(req, res);
    if (!g) return;
    if (!options.write) return res.status(404).json({ error: "Dada Doc is not set up on this server." });
    try {
      const r = await options.write.importPacked(Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0), options.internalSecret);
      res.json({ ref: r.id, url: r.url, title: r.title, links_changed: r.links_changed });
    } catch (error) {
      fail(res, error);
    }
  });
  const change = (what: (req: Request) => { title: string } | "erase") => async (req: Request, res: Response) => {
    if (!guard(req, res)) return;
    if (!options.write) return res.status(404).json({ error: "Dada Doc is not set up on this server." });
    try {
      await options.write.change(String(req.params.id), what(req), options.internalSecret);
      res.json({ ok: true });
    } catch (error) {
      fail(res, error);
    }
  };
  app.put("/internal/doc/:id/title", express.json({ limit: "16kb" }), change((req) => ({ title: String((req.body as { title?: unknown } | undefined)?.title ?? "") })));
  app.delete("/internal/doc/:id", change(() => "erase"));
  app.use("/internal/import", imports);
  app.use("/internal/export", router);
}
