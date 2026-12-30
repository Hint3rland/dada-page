import { Server } from "@hocuspocus/server";
import { createMcpExpressApp } from "@modelcontextprotocol/express";
import { NodeStreamableHTTPServerTransport } from "@modelcontextprotocol/node";
import cors from "cors";
import express, { type Request, type Response } from "express";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import { timingSafeEqual } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as Y from "yjs";
import { documentCover, getTitle, pmSchema, prepareInsert, setTitle } from "./doc-ops.js";
import { createMcpServer } from "./mcp.js";
import { FileStore, isValidId } from "./store.js";
import { Access, type Right } from "./access.js";
import { History } from "./history.js";
import { mayApply } from "./limits.js";
import { NOT_ALLOWED } from "../shared/limits.js";
import { FontStore, SUGGESTED, findFont, searchFonts } from "./fonts.js";
import { importedState, linkRewriter, unpackDoc } from "./transfer.js";

/**
 * Dada Write server: the editor, live collaboration and the agent connector, in one process.
 *
 * Settings (environment variables):
 *   PORT          default 3002
 *   PUBLIC_URL    the address people open, used in links (default http://localhost:PORT)
 *   DATA_DIR      where documents are kept (default ./data)
 *   WRITE_SECRET  optional: when set, the agent endpoint is /mcp/<secret> (a stopgap until sign-in)
 *   AGENT_NAME    name shown for the agent's edits (default "Claude"; "ChatGPT" is detected)
 *   CORE_URL      optional, e.g. http://core:4000: only members signed in to core may open documents
 *   DADA_INTERNAL_SECRET  optional: lets other Dada services reach the agent endpoint through the proxy
 */
const HERE = path.dirname(fileURLToPath(import.meta.url));
const port = parseInt(process.env.PORT ?? "3002", 10);
const publicUrl = (process.env.PUBLIC_URL ?? `http://localhost:${port}`).replace(/\/$/, "");
const secret = process.env.WRITE_SECRET?.trim();
const store = new FileStore(process.env.DATA_DIR ?? path.join(HERE, "..", "data"));
await store.init();
const internalSecret = process.env.DADA_INTERNAL_SECRET?.trim() || null;
const access = new Access(process.env.CORE_URL?.trim().replace(/\/$/, "") || null, internalSecret);
const libraryUrl = process.env.LIBRARY_URL?.trim().replace(/\/$/, "") || null;

/** Files a document the agent created in the library, as the person the connector names. */
async function registerForUser(user: string | undefined, id: string, title: string) {
  if (!libraryUrl || !internalSecret || !user) return;
  try {
    await fetch(`${libraryUrl}/api/library/items`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-dada-internal-secret": internalSecret, "x-dada-user": user },
      body: JSON.stringify({ kind: "write", ref: id, title: title || "Sans titre", url: `${publicUrl}/d/${id}` }),
    });
  } catch (e) {
    console.error("Could not file the document in the library:", (e as Error).message);
  }
}

const dataDir = process.env.DATA_DIR ?? path.join(HERE, "..", "data");
let collab: Server;
/** Documents erased for good since the start: a connection that closes late does not save them again. */
const erased = new Set<string>();

/** The live document when someone has it open, else its saved state. Nothing once it is being erased. */
async function currentDoc(id: string): Promise<Y.Doc | null> {
  if (erased.has(id)) return null;
  const live = collab.hocuspocus.documents.get(id);
  if (live) return live;
  const state = await store.load(id);
  if (!state || erased.has(id)) return null;
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  return doc;
}
const history = new History(dataDir, currentDoc);
const fonts = new FontStore(path.join(dataDir, "fonts"));

/** Names of whoever made this change: the agent of a direct connection, or the people whose editor sent it. */
function authorsOf(update: Uint8Array, doc: { awareness?: { getStates(): Map<number, Record<string, unknown>> } }) {
  const clients = new Set<number>();
  try {
    for (const s of Y.decodeUpdate(update).structs) clients.add(s.id.client);
  } catch {}
  const out: { name: string; agent: boolean }[] = [];
  for (const c of clients) {
    const user = doc.awareness?.getStates().get(c)?.user as { name?: string; agent?: string } | undefined;
    if (user?.name) out.push({ name: user.name, agent: user.agent === "true" });
  }
  return out;
}

/** Comments and suggestions live in the document too: whoever may write one keeps a writing connection. */
const readOnly = (rights: Set<Right>) => !rights.has("edit") && !rights.has("comment") && !rights.has("propose");

collab = new Server({
  quiet: true,
  // We stop ourselves, so the pending versions are written first.
  stopOnSignals: false,
  debounce: 1000,
  async onConnect({ requestHeaders, documentName, connectionConfig }) {
    const cookie = requestHeaders.get("cookie");
    const rights = await access.rights({ cookie }, documentName);
    if (!rights.has("view")) throw new Error("No such document.");
    connectionConfig.readOnly = readOnly(rights);
    return { cookie, rights };
  },
  /** Each change of someone who may not edit is checked before it reaches the document (see limits.ts). */
  async beforeSync({ type, payload, document, documentName, connection, context }) {
    if (type === 0 || connection.readOnly) return; // 0: they only say what they have
    const known = context as { cookie?: string; rights: Set<Right> };
    // Core not answering is not a refusal: what it said last still counts.
    const rights = (known.rights = await access.rights({ cookie: known.cookie }, documentName).catch(() => known.rights));
    if (rights.has("edit")) return;
    if (!mayApply(document, payload, rights, pmSchema())) throw Object.assign(new Error("Change refused."), { code: 4403, reason: NOT_ALLOWED });
  },
  async onLoadDocument({ documentName, document }) {
    if (!isValidId(documentName) || erased.has(documentName)) throw new Error("Invalid document id");
    const state = await store.load(documentName);
    if (state) Y.applyUpdate(document, state);
    if (state) await history.ensureStart(documentName, document).catch((e) => console.error("History:", e));
    return document;
  },
  async onChange({ documentName, document, update, context, transactionOrigin }) {
    if (erased.has(documentName)) return;
    if (transactionOrigin === "restore") return;
    const agent = (context as { agent?: string } | undefined)?.agent;
    if (agent) return history.noteChange(documentName, agent, true);
    const authors = authorsOf(update, document as never);
    if (!authors.length) history.noteChange(documentName, undefined, false);
    for (const a of authors) history.noteChange(documentName, a.name, a.agent);
  },
  async onDisconnect({ documentName, clientsCount }) {
    if (clientsCount === 0 && !erased.has(documentName)) history.noteQuiet(documentName);
  },
  async onStoreDocument({ documentName, document }) {
    if (erased.has(documentName)) return;
    await store.save(documentName, Y.encodeStateAsUpdate(document), getTitle(document));
  },
});

async function createDocument(title: string, folderId?: string, id = crypto.randomUUID().slice(0, 13)): Promise<string> {
  const doc = new Y.Doc();
  setTitle(doc, title);
  doc.getMap("meta").set("created_at", new Date().toISOString());
  // The editor files the document in this library folder the first time it registers it.
  if (folderId) doc.getMap("meta").set("folder_id", folderId);
  await store.save(id, Y.encodeStateAsUpdate(doc), title);
  return id;
}

// Long documents sent by an agent are well over Express's 100 kB default.
const bodyLimit = process.env.WRITE_BODY_LIMIT?.trim() || "16mb";
const app = createMcpExpressApp({ host: "0.0.0.0", jsonLimit: bodyLimit });
app.use(cors());
app.use(express.json({ limit: bodyLimit }));

app.get("/healthz", (_req, res) => res.json({ ok: true }));

// Sending a document to another organisation: other Dada services only (core, through the connector).
// GET gives the whole document; POST makes a new one from it, with its links rewritten (see transfer.ts).
const internalOk = (req: Request) => {
  const given = Buffer.from(String(req.headers["x-dada-internal-secret"] ?? ""));
  const want = Buffer.from(internalSecret ?? "");
  return !!internalSecret && given.length === want.length && timingSafeEqual(given, want);
};
app.get("/internal/docs/:id/state", async (req, res) => {
  if (!internalOk(req)) return res.status(404).json({ error: "Not found." });
  if (!isValidId(req.params.id) || !(await store.exists(req.params.id))) return res.status(404).json({ error: "No such document." });
  const doc = await currentDoc(req.params.id);
  if (!doc) return res.status(404).json({ error: "No such document." });
  res.set("cache-control", "no-store").json({ title: getTitle(doc) || "Sans titre", state: Buffer.from(Y.encodeStateAsUpdate(doc)).toString("base64") });
});
// The title of a document changed from its card, and a document erased for good (core has checked the person's rights).
app.put("/internal/docs/:id/title", async (req, res) => {
  if (!internalOk(req)) return res.status(404).json({ error: "Not found." });
  const id = String(req.params.id);
  const title = typeof req.body?.title === "string" ? req.body.title.trim().slice(0, 200) : "";
  if (!title) return res.status(400).json({ error: "Give a title." });
  if (!isValidId(id) || !(await store.exists(id))) return res.status(404).json({ error: "No such document." });
  const connection = await collab.hocuspocus.openDirectConnection(id, {});
  try {
    await connection.transact((doc) => setTitle(doc, title));
  } finally {
    await connection.disconnect();
  }
  res.json({ ok: true });
});
app.delete("/internal/docs/:id", async (req, res) => {
  if (!internalOk(req)) return res.status(404).json({ error: "Not found." });
  const id = String(req.params.id);
  if (!isValidId(id)) return res.status(400).json({ error: "Invalid document id." });
  // A screen still open on it must not write it back.
  erased.add(id);
  collab.hocuspocus.closeConnections(id);
  await history.remove(id);
  await store.remove(id);
  await fs.promises.rm(filesDir(id), { recursive: true, force: true });
  // Fine too when it was gone already.
  res.json({ ok: true });
});
// The body is a small JSON header (title, replace) then the document's state: see packDoc() in transfer.ts.
app.post("/internal/docs", express.raw({ type: "application/x-dada-doc", limit: "200mb" }), async (req, res) => {
  if (!internalOk(req)) return res.status(404).json({ error: "Not found." });
  const packed = unpackDoc(Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0));
  if (!packed) return res.status(400).json({ error: "Send the document as application/x-dada-doc." });
  const map = new Map<string, string>();
  for (const [k, v] of Object.entries(packed.meta.replace ?? {})) if (k && typeof v === "string") map.set(k, v);
  const wanted = typeof packed.meta.id === "string" ? packed.meta.id : "";
  if (wanted && (!isValidId(wanted) || erased.has(wanted) || (await store.exists(wanted)))) return res.status(409).json({ error: "This document id is taken." });
  try {
    let state: Uint8Array;
    let changed = 0;
    const rewrite = linkRewriter(map, packed.meta.rehost);
    if (packed.state.length) ({ state, changed } = importedState(packed.state, rewrite));
    else if (packed.meta.markdown?.trim()) {
      // Only the text could be read on the other side: a new document from its Markdown.
      const fresh = new Y.Doc();
      setTitle(fresh, packed.meta.title?.trim() || "Sans titre");
      (await prepareInsert(rewrite(packed.meta.markdown), { at: "end" })).apply(fresh);
      state = Y.encodeStateAsUpdate(fresh);
    } else return res.status(400).json({ error: "Give the document's state or its Markdown." });
    const id = wanted || crypto.randomUUID().slice(0, 13);
    const doc = new Y.Doc();
    Y.applyUpdate(doc, state);
    const title = (packed.meta.title?.trim() || getTitle(doc) || "Sans titre").slice(0, 200);
    await store.save(id, state, title);
    res.json({ id, url: `${publicUrl}/d/${id}`, title, links_changed: changed });
  } catch (error) {
    res.status(400).json({ error: `This document could not be read: ${(error as Error).message}` });
  }
});

app.use("/api", async (req, res, next) => {
  if (await access.allowed(req.headers.cookie)) return next();
  res.status(401).json({ error: "Sign in first." });
});
app.get("/api/docs", async (req, res) => {
  const docs = await store.list();
  if (!access.required) return res.json(docs);
  // In a full install: only the documents this person may see in the library, each with its project.
  const places = await access.visibleDocs({ cookie: req.headers.cookie });
  res.json(docs.filter((d) => places?.has(d.id)).map((d) => ({ ...d, projectId: places!.get(d.id)!.projectId })));
});
app.post("/api/docs", async (req, res) => {
  if (access.required && !req.is("application/json")) return res.status(415).json({ error: "Send JSON." });
  const title = typeof req.body?.title === "string" ? req.body.title.slice(0, 200) : "";
  const folderId = typeof req.body?.folder_id === "string" ? req.body.folder_id.slice(0, 80) : undefined;
  const id = crypto.randomUUID().slice(0, 13);
  const url = `${publicUrl}/d/${id}`;
  const filed = await access.file(req.headers.cookie, { id, title, url, folderId });
  if (filed >= 400) return res.status(filed).json({ error: "Your role does not let you add a document here." });
  await createDocument(title, folderId, id);
  res.json({ id, url });
});

// One document: the person's rights there. Without the right to see it, it does not exist.
app.use("/api/docs/:id", async (req, res, next) => {
  const caller = { cookie: req.headers.cookie };
  if (!(await access.may(caller, req.params.id, "view"))) return res.status(404).json({ error: "No such document." });
  if (req.method !== "GET" && !(await access.may(caller, req.params.id, "edit"))) {
    return res.status(403).json({ error: "Your role in this project lets you read this document, not change it." });
  }
  next();
});

// Pictures and files added to a document. They are kept with the document and follow its rights:
// the check above lets only people who may edit the document add one (POST), and only people who
// may read it see one (GET). Files of a document live in DATA_DIR/files/<document id>/.
const FILE_TYPES: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/avif": "avif",
  "image/svg+xml": "svg",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "video/quicktime": "mov",
  "audio/mpeg": "mp3",
  "audio/mp4": "m4a",
  "audio/wav": "wav",
  "application/pdf": "pdf",
};
const MIME_OF = Object.fromEntries(Object.entries(FILE_TYPES).map(([mime, ext]) => [ext, mime]));
const filesDir = (id: string) => path.join(dataDir, "files", id);
app.post("/api/docs/:id/files", express.raw({ type: () => true, limit: process.env.WRITE_FILE_LIMIT ?? "100mb" }), async (req, res) => {
  const id = String(req.params.id);
  if (!isValidId(id) || !(await store.exists(id))) return res.status(404).json({ error: "No such document." });
  const type = String(req.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
  const ext = FILE_TYPES[type];
  if (!ext) return res.status(415).json({ error: say(req, "Images (PNG, JPG, WebP, GIF, AVIF, SVG), videos (MP4, WebM, MOV), sounds and PDF only.", "Images (PNG, JPG, WebP, GIF, AVIF, SVG), vidéos (MP4, WebM, MOV), sons et PDF seulement.") });
  const body = req.body as Buffer;
  if (!Buffer.isBuffer(body) || body.length === 0) return res.status(400).json({ error: say(req, "The file is empty.", "Le fichier est vide.") });
  const head = body.subarray(0, 512).toString("latin1").trimStart().toLowerCase();
  const looksLikePage = head.startsWith("<!doctype") || head.startsWith("<html") || head.startsWith("<script");
  if (looksLikePage || (ext === "svg" && !(head.startsWith("<svg") || head.startsWith("<?xml")))) {
    return res.status(415).json({ error: say(req, "This file is not an image.", "Ce fichier n'est pas une image.") });
  }
  await fs.promises.mkdir(filesDir(id), { recursive: true });
  const name = `${randomBytes(16).toString("hex")}.${ext}`;
  await fs.promises.writeFile(path.join(filesDir(id), name), body);
  res.status(201).json({ url: `${publicUrl}/api/docs/${id}/files/${name}` });
});
const sendDocFile = (req: Request, res: Response) => {
  const id = String(req.params.id);
  const name = String(req.params.name);
  const ext = /^[a-f0-9]{32}\.([a-z0-9]{2,4})$/.exec(name)?.[1];
  if (!isValidId(id) || !ext || !MIME_OF[ext]) return res.status(404).end();
  res.set({
    // Private: the person's rights were checked, so no shared cache may keep it.
    "Cache-Control": "private, max-age=3600",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    "Content-Type": MIME_OF[ext]!,
  });
  res.sendFile(path.join(filesDir(id), name), { headers: { "Content-Type": MIME_OF[ext]! } }, (error) => {
    if (error && !res.headersSent) res.status(404).end();
  });
};
app.get("/api/docs/:id/files/:name", sendDocFile);
// For a document shared by link: core checks the link, then asks for the file through the connector.
app.get("/internal/docs/:id/files/:name", (req, res) => (internalOk(req) ? sendDocFile(req, res) : void res.status(404).json({ error: "Not found." })));

// Fonts: every Google Font, served from here (see server/fonts.ts).
app.get("/api/fonts/search", (req, res) => {
  const q = typeof req.query.q === "string" ? req.query.q.slice(0, 60) : "";
  res.json({ suggested: SUGGESTED, results: searchFonts(q) });
});
app.get("/api/fonts/css", async (req, res) => {
  const family = typeof req.query.family === "string" ? req.query.family.slice(0, 80) : "";
  const css = findFont(family) ? await fonts.css(family) : null;
  if (!css) return res.status(404).type("text/css").send("/* font not available */");
  res.set("cache-control", "private, max-age=86400").type("text/css").send(css);
});
app.get(/^\/api\/fonts\/file\/(.+)$/, async (req, res) => {
  const buf = await fonts.file((req.params as Record<string, string>)[0] ?? "");
  if (!buf) return res.status(404).end();
  res.set("cache-control", "private, max-age=31536000, immutable").type("font/woff2").send(buf);
});

// The library card of a document: its first picture, else its first words.
app.get("/api/docs/:id/cover", async (req, res) => {
  if (!(await store.exists(req.params.id))) return res.status(404).json({ error: "No such document." });
  const doc = await currentDoc(req.params.id);
  if (!doc) return res.status(404).json({ error: "No such document." });
  res.set("cache-control", "private, no-cache").json(documentCover(doc));
});

// Versions of a document: list, look at one, bring one back.
app.get("/api/docs/:id/history", async (req, res) => {
  if (!(await store.exists(req.params.id))) return res.status(404).json({ error: "No such document." });
  res.json({ versions: (await history.list(req.params.id)).reverse() });
});
app.get("/api/docs/:id/history/:vid", async (req, res) => {
  const view = await history.preview(req.params.id, req.params.vid).catch(() => null);
  if (!view) return res.status(404).json({ error: "No such version." });
  res.json(view);
});
app.post("/api/docs/:id/history/:vid/restore", async (req, res) => {
  if (!req.is("application/json")) return res.status(415).json({ error: "Send JSON." });
  if (!(await store.exists(req.params.id))) return res.status(404).json({ error: "No such document." });
  const who = typeof req.body?.name === "string" && req.body.name.trim() ? req.body.name.trim().slice(0, 80) : "Quelqu'un";
  const connection = await collab.hocuspocus.openDirectConnection(req.params.id, { restore: true });
  try {
    const version = await history.restore(req.params.id, req.params.vid, connection.document!, who);
    if (!version) return res.status(404).json({ error: "No such version." });
    res.json({ version });
  } finally {
    await connection.disconnect();
  }
});

const mcpPath = secret ? `/mcp/${secret}` : "/mcp";
app.all(mcpPath, async (req: Request, res: Response) => {
  // Through the public proxy, the agent endpoint is closed: agents reach Write through the connector,
  // which calls it directly on the private network.
  if (access.required && req.headers["x-forwarded-for"] && req.headers["x-dada-internal-secret"] !== internalSecret) {
    return res.status(404).json({ error: "Not found." });
  }
  const ua = String(req.headers["user-agent"] ?? "").toLowerCase();
  const agentName = process.env.AGENT_NAME ?? (ua.includes("openai") || ua.includes("chatgpt") ? "ChatGPT" : "Claude");
  const user = typeof req.headers["x-dada-user"] === "string" ? req.headers["x-dada-user"] : undefined;
  const agentId = /^agt_[a-f0-9]{16}$/.exec(String(req.headers["x-dada-agent-id"] ?? ""))?.[0];
  const server = createMcpServer({
    hocuspocus: collab.hocuspocus,
    store,
    currentDoc,
    publicUrl,
    agentName,
    agentId,
    // Without a person named, the call comes from another Dada service, which has checked by itself (exports).
    may: async (id, right) => (access.required && user ? access.may({ user }, id, right) : true),
    listDocuments: async () => {
      const docs = await store.list();
      if (!access.required) return docs;
      const places = await access.visibleDocs({ user });
      return docs.filter((d) => places?.has(d.id));
    },
    beforeAgentEdit: (id) => history.beforeAgentEdit(id),
    createDocument: async (title) => {
      const id = await createDocument(title);
      await registerForUser(user, id, title);
      return id;
    },
  });
  const transport = new NodeStreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  res.on("close", () => {
    transport.close().catch(() => {});
    server.close().catch(() => {});
  });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (error) {
    console.error("MCP error:", error);
    if (!res.headersSent) res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "Internal server error" }, id: null });
  }
});

/** What people read from this server: English, unless they picked French (the cookie the library keeps, see core/src/lang). */
const say = (req: express.Request, en: string, fr: string) => (/(?:^|;\s*)dada-lang=fr(?:;|$)/.test(req.headers.cookie ?? "") ? fr : en);
const notFound = (req: express.Request) => `<!doctype html><html lang="${say(req, "en", "fr")}"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${say(req, "Document not found", "Document introuvable")}</title>
<style>:root{color-scheme:light dark}body{font:15px/1.5 system-ui,sans-serif;display:grid;place-items:center;min-height:90vh;margin:0;padding:24px;text-align:center}h1{font-size:20px;font-weight:500;margin:0 0 6px}p{margin:0;opacity:.65}</style>
<div><h1>${say(req, "This document cannot be found", "Ce document est introuvable")}</h1><p>${say(req, "It does not exist, or it is in a project you do not have access to.", "Il n'existe pas, ou il est dans un projet auquel tu n'as pas accès.")}</p></div></html>`;

// The editor (built by `npm run build`).
const web = path.join(HERE, "..", "dist", "web");
if (fs.existsSync(web)) {
  // The page names its own base path, so links and assets work under a prefix like /write/.
  const basePath = new URL(publicUrl).pathname.replace(/\/$/, "");
  const indexHtml = fs
    .readFileSync(path.join(web, "index.html"), "utf8")
    .replace("<head>", `<head>\n    <base href="${basePath}/" />`)
    // The floating tab bar of sets (served by Dada core, same origin), the same in every brick.
    .replace("</head>", `    <link rel="stylesheet" href="/id/nav.css" />\n    <script src="/id/nav.js" defer></script>\n  </head>`);
  app.use(express.static(web, { index: false }));
  app.get(/^\/(d\/.*)?$/, async (req, res) => {
    if (!(await access.allowed(req.headers.cookie))) {
      return res.redirect(`/id/login?next=${encodeURIComponent(basePath + req.originalUrl)}`);
    }
    const id = /^\/d\/([^/?#]+)/.exec(req.path)?.[1];
    if (id && !(await access.may({ cookie: req.headers.cookie }, decodeURIComponent(id), "view"))) {
      return res.status(404).type("html").send(notFound(req));
    }
    res.type("html").send(indexHtml);
  });
}

// Same port for the editor, the agent endpoint and the live-collaboration websocket.
collab.httpServer.removeAllListeners("request");
collab.httpServer.on("request", app);
await collab.listen(port);
for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.once(sig, () => void history.flushAll().finally(() => collab.destroy().finally(() => process.exit(0))));
}
// Someone may lose their rights, or sign out, while a document is open: look again now and then.
if (access.required) {
  setInterval(async () => {
    for (const document of collab.hocuspocus.documents.values()) {
      for (const connection of document.getConnections()) {
        const cookie = (connection.context as { cookie?: string } | undefined)?.cookie;
        // Core not answering is not a refusal: people keep writing.
        const rights = await access.rights({ cookie }, document.name).catch(() => null);
        if (rights && !rights.has("view")) connection.close({ code: 4403, reason: "permission-denied" });
        else if (rights) connection.readOnly = readOnly(rights);
      }
    }
  }, 60_000).unref();
}
console.log(`Dada Write on ${publicUrl}  (agent endpoint: ${publicUrl}${secret ? "/mcp/<secret>" : "/mcp"})`);
