import express, { type Express, type Request, type Response } from "express";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { applyOps, DeckError, normalizeDeck, renderDeck, renderEditorPage, type DeckOp } from "../../deck/src/index.js";
import type { ArtifactServerClient } from "./artifact-server.js";
import { loadDeck, publishDeck } from "./deck-tools.js";
import { publishContent } from "./chat-confirm.js";
import { readLive } from "./small-changes.js";
import { deckAssets, pageTheme, withPageTheme } from "./themes.js";

/**
 * Editing a deck's text in the browser.
 *
 * core owns the person's browser session: it serves /id/deck/<id> and /id/deck/<id>/save, checks who is
 * signed in, and forwards here over the private network with the internal secret and an artifact-server
 * token made for that person. So artifact-server checks their access and records them as the author.
 *
 *   GET  /internal/deck/:id/page?save_url=...   the editable page (HTML)
 *   POST /internal/deck/:id/save                 {base_version, edits} -> {version_number, version_id}
 *   POST /internal/deck/:id/theme                {base_version?, theme, theme_data?} -> {version_number}  the person's "Mettre à jour"
 *   POST /internal/deck/new                      {title?, lang?, theme?, theme_data?} -> {id, version_id, review_link}  a one-slide deck
 *                                                (core sends the theme that applies where the deck is made)
 *   POST /internal/item/:id/put-back             {kind, title, content, live} -> {version_number}  "Annuler ce changement" in the history
 */
export interface DeckEditorOptions {
  internalSecret: string;
  /** An artifact-server client acting as the person whose token core sent. */
  clientFor(personLibraryToken: string): ArtifactServerClient;
  /** Where people edit a deck, e.g. https://pages.example.com/id/deck/ (published pages link back to it). */
  editorBase?: string;
}

export function mountDeckEditor(app: Express, options: DeckEditorOptions): void {
  const guard = (req: Request, res: Response): ArtifactServerClient | null => {
    const secret = req.get("x-dada-internal-secret") ?? "";
    const a = Buffer.from(secret);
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
    return options.clientFor(auth.slice(7).trim());
  };

  /** core sends the language the person chose. */
  const langOf = (req: express.Request) => (req.get("x-dada-lang") === "fr" ? "fr" : "en");
  const say = (req: express.Request, en: string, fr: string) => (langOf(req) === "fr" ? fr : en);

  app.get("/internal/deck/:id/page", async (req, res) => {
    const client = guard(req, res);
    if (!client) return;
    const saveUrl = String(req.query.save_url ?? "");
    if (!saveUrl.startsWith("/")) return res.status(400).json({ error: "save_url must be a same-origin path" });
    try {
      const id = String(req.params.id);
      let { deck, versionId, reviewLink, current } = await loadDeck(client, id);
      // A deck made by an older viewer is re-rendered once, as the person opening it, so the published
      // page catches up with the editor (same content, new version). Failing that, the editor still opens.
      if (!current) {
        try {
          const r = await publishDeck(client, id, deck, options.editorBase);
          versionId = r.versionId;
          reviewLink = r.links.review ?? reviewLink;
        } catch (error) {
          console.warn(`deck ${id}: could not refresh the published page: ${message(error)}`);
        }
      }
      // core reads the deck's frozen theme to offer an update ("Mettre à jour").
      const td = deck.theme_data;
      res
        .type("html")
        .set("Cache-Control", "no-store")
        .set("x-dada-deck-theme", JSON.stringify(td ? { id: td.id, version: td.version, name: td.name } : { id: deck.theme, version: 1 }))
        .send(renderEditorPage({ deck, versionId, saveUrl, commentsUrl: reviewLink, commentUrl: saveUrl.replace(/\/save$/, "/comment"), ui: langOf(req) }));
    } catch (error) {
      res.status(notFound(error) ? 404 : 502).json({ error: message(error) });
    }
  });

  // A published page or deck, as HTML, for a frame on a Dada Canvas (core serves it sandboxed).
  app.get("/internal/page/:id/html", async (req, res) => {
    const client = guard(req, res);
    if (!client) return;
    try {
      const page = await client.readPage(String(req.params.id));
      res.type("html").set("Cache-Control", "no-store").send(page.text);
    } catch (error) {
      res.status(notFound(error) ? 404 : 502).json({ error: message(error) });
    }
  });

  app.post("/internal/deck/new", express.json({ limit: "64kb" }), async (req, res) => {
    const client = guard(req, res);
    if (!client) return;
    const lang = req.body?.lang === "fr" ? "fr" : "en";
    const title = String(req.body?.title ?? "").trim().slice(0, 200) || (lang === "en" ? "Untitled deck" : "Deck sans titre");
    try {
      const slides = [{ id: "titre", layout: "title" as const, title, subtitle: lang === "en" ? "Click to write" : "Cliquez pour écrire" }];
      let deck;
      try {
        deck = normalizeDeck({ title, lang, theme: req.body?.theme, theme_data: req.body?.theme_data, slides });
      } catch {
        deck = normalizeDeck({ title, lang, slides });
      }
      const r = await client.publishHtml({ title, html: renderDeck(deck, { assets: await deckAssets(deck) }) });
      // Second version, now that the id is known: the page links to its editor and carries the "deck" tag.
      const v = await publishDeck(client, r.pageId, deck, options.editorBase);
      res.json({ id: r.pageId, version_id: v.versionId, review_link: v.links.review ?? r.links.review, title });
    } catch (error) {
      if (error instanceof DeckError) return res.status(400).json({ error: error.message });
      res.status(502).json({ error: message(error) });
    }
  });

  app.post("/internal/deck/:id/save", express.json({ limit: "2mb" }), async (req, res) => {
    const client = guard(req, res);
    if (!client) return;
    const id = String(req.params.id);
    const base = String(req.body?.base_version ?? "");
    const edits = req.body?.edits;
    if (!Array.isArray(edits) || edits.length === 0) return res.status(400).json({ error: say(req, "No change received.", "Aucune modification reçue.") });
    // From the page: texts, and adding, removing or moving slides. Theme and whole-deck changes stay with the agent.
    const allowed = new Set(["update_slide", "insert_slide", "delete_slide", "move_slide"]);
    if (edits.some((e: any) => !allowed.has(e?.op))) {
      return res.status(400).json({ error: "Cette modification n'est pas possible depuis la page." });
    }
    try {
      const current = await loadDeck(client, id);
      if (base && base !== current.versionId) {
        return res.status(409).json({
          error: say(req, "The deck changed since you opened it (another person or the agent). Reload the page, then make the change again.", "Le deck a changé depuis que vous l'avez ouvert (une autre personne ou l'agent). Rechargez la page, puis refaites la modification."),
        });
      }
      const next = applyOps(current.deck, edits as DeckOp[]);
      const r = await publishDeck(client, id, next, options.editorBase);
      res.json({ version_number: r.versionNumber, version_id: r.versionId, review_link: r.links.review });
    } catch (error) {
      if (error instanceof DeckError) return res.status(400).json({ error: error.message });
      res.status(notFound(error) ? 404 : 502).json({ error: message(error) });
    }
  });
  // The person accepted "Mettre à jour": core sends the theme that now applies, whole.
  app.post("/internal/deck/:id/theme", express.json({ limit: "512kb" }), async (req, res) => {
    const client = guard(req, res);
    if (!client) return;
    const id = String(req.params.id);
    const theme = String(req.body?.theme ?? "");
    if (!theme) return res.status(400).json({ error: say(req, "The theme is missing.", "Thème manquant.") });
    try {
      const current = await loadDeck(client, id);
      const base = String(req.body?.base_version ?? "");
      if (base && base !== current.versionId) {
        return res.status(409).json({ error: say(req, "The deck changed since you opened it. Reload the page, then try again.", "Le deck a changé depuis que vous l'avez ouvert. Rechargez la page, puis recommencez.") });
      }
      const next = applyOps(current.deck, [{ op: "set_deck", theme, theme_data: req.body?.theme_data } as DeckOp]);
      const r = await publishDeck(client, id, next, options.editorBase);
      res.json({ version_number: r.versionNumber, version_id: r.versionId });
    } catch (error) {
      if (error instanceof DeckError) return res.status(400).json({ error: error.message });
      res.status(notFound(error) ? 404 : 502).json({ error: message(error) });
    }
  });
  // Web pages: which theme a page carries, and the person's "Mettre à jour" (core sends the theme as CSS).
  app.get("/internal/page/:id/theme", async (req, res) => {
    const client = guard(req, res);
    if (!client) return;
    try {
      const page = await client.readPage(String(req.params.id));
      res.json({ current: pageTheme(page.text), version_id: page.versionId, name: page.name });
    } catch (error) {
      res.status(notFound(error) ? 404 : 502).json({ error: message(error) });
    }
  });
  app.post("/internal/page/:id/theme", express.json({ limit: "512kb" }), async (req, res) => {
    const client = guard(req, res);
    if (!client) return;
    const id = String(req.params.id);
    const css = String(req.body?.css ?? "");
    const themeId = String(req.body?.id ?? "");
    if (!css || !themeId) return res.status(400).json({ error: say(req, "The theme is missing.", "Thème manquant.") });
    try {
      const page = await client.readPage(id);
      const base = String(req.body?.base_version ?? "");
      if (base && base !== page.versionId) return res.status(409).json({ error: say(req, "The page changed since you opened it. Reload, then try again.", "La page a changé depuis que vous l'avez ouverte. Rechargez, puis recommencez.") });
      if (!pageTheme(page.text)) return res.status(400).json({ error: say(req, "This page does not follow a theme.", "Cette page ne suit pas de thème.") });
      const html = await withPageTheme(page.text, { css, id: themeId, version: Number(req.body?.version) || 1 });
      const r = await client.publishHtml({ title: page.name, html, pageId: id });
      res.json({ version_number: r.versionNumber, version_id: r.versionId });
    } catch (error) {
      res.status(notFound(error) ? 404 : 502).json({ error: message(error) });
    }
  });
  // The person takes back an agent's last change: core sends the version before, and what it believes people see now.
  app.post("/internal/item/:id/put-back", express.json({ limit: "16mb" }), async (req, res) => {
    const client = guard(req, res);
    if (!client) return;
    const id = String(req.params.id);
    const { kind, title, content, live } = (req.body ?? {}) as Record<string, unknown>;
    if (typeof content !== "string" || typeof title !== "string" || (kind !== "page" && kind !== "deck")) return res.status(400).json({ error: say(req, "The version is missing.", "Version manquante.") });
    try {
      const now = await readLive(client, id);
      if (now.kind !== kind || now.live.sha256 !== live) return res.status(409).json({ error: say(req, "The page changed since.", "La page a changé depuis.") });
      const r = await publishContent(client, { kind, ref: id, title, content }, options.editorBase, now.live.version);
      res.json({ version_number: r.versionNumber, version_id: r.versionId });
    } catch (error) {
      res.status(notFound(error) ? 404 : 502).json({ error: message(error) });
    }
  });
  // A comment left from the editor (selection + "Commenter", or the C key), pinned like a review comment.
  app.post("/internal/deck/:id/comment", express.json({ limit: "64kb" }), async (req, res) => {
    const client = guard(req, res);
    if (!client) return;
    const id = String(req.params.id);
    const body = String(req.body?.body ?? "").trim().slice(0, 4000);
    const selector = String(req.body?.selector ?? "");
    const tag = String(req.body?.tag ?? "div").toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 20) || "div";
    const quote = String(req.body?.quote ?? "").slice(0, 300);
    if (!body) return res.status(400).json({ error: "Le commentaire est vide." });
    if (!/^#slide-[\w-]+( > section| \[data-f="[\w.-]+"\])?$/.test(selector)) return res.status(400).json({ error: "Emplacement du commentaire inconnu." });
    try {
      const cur = await client.callTool<any>("artifact_get", { artifactId: id });
      const versionId = cur?.artifact?.currentVersionId ?? cur?.currentVersionId;
      if (!versionId) throw new Error("not found");
      await client.callTool("comment_create", {
        artifactId: id,
        versionId,
        idempotencyKey: `dada-comment-${randomUUID()}`,
        body,
        anchor: { htmlAnchor: { selector, tagName: tag, text: quote }, originalText: quote },
      });
      res.json({ ok: true });
    } catch (error) {
      res.status(notFound(error) ? 404 : 502).json({ error: message(error) });
    }
  });
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function notFound(error: unknown): boolean {
  return /not.?found|404|not a Dada Deck/i.test(message(error));
}
