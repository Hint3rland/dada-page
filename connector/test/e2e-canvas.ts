/**
 * Dada Canvas end to end, in one process: the real core, the real connector tools, a browser.
 * Published pages come from a stand-in for the connector's /internal/page/:id/html (no artifact-server
 * needed). A person opens a board; an agent fills it through the MCP tools; the person sees each change
 * live, asks the agent for a new iteration from the board, and the agent claims an area, places the page,
 * finishes and answers.
 * Run: (cd ../core && npm ci) && PAGES_JSON=pages.json SHOTS=/tmp/shots npx tsx test/e2e-canvas.ts
 */
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { mkdirSync, readFileSync } from "node:fs";
import { createServer as httpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createRequire } from "node:module";
import type { ArtifactServerClient } from "../src/artifact-server.js";
import { LibraryClient } from "../src/library.js";
import { createServer } from "../src/server.js";
import { loadGuides } from "../src/skills.js";

const CORE = new URL("../../core/", import.meta.url);
const load = (file: string): Promise<any> => import(new URL(`src/${file}`, CORE).href);
const { chromium } = createRequire(import.meta.url)("playwright");
const SHOTS = process.env.SHOTS ?? "/tmp/canvas-shots";
mkdirSync(SHOTS, { recursive: true });
const log = (...a: unknown[]) => console.log("•", ...a);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Published pages: a stand-in for the connector's internal route (core asks it for a page's HTML).
const PAGES = JSON.parse(readFileSync(process.env.PAGES_JSON ?? "pages.json", "utf8")) as Record<string, string>;
const REFS: Record<string, string> = { art_a: "a", art_b: "b", art_c: "c", art_b2: "b2", art_b3: "b3", art_desk: "desk" };
const fake = httpServer((req, res) => {
  const m = /^\/internal\/page\/([^/]+)\/html$/.exec(req.url ?? "");
  const html = m && REFS[m[1]!] ? PAGES[REFS[m[1]!]!] : null;
  if (!html || req.headers["x-dada-internal-secret"] !== "s3cret" || !String(req.headers.authorization).startsWith("Bearer ")) {
    res.writeHead(404, { "content-type": "application/json" }).end('{"error":"not found"}');
    return;
  }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(`<!doctype html><meta charset="utf-8">${html}`);
});
fake.listen(0);
await new Promise((r) => fake.once("listening", r));
const fakeUrl = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;

// Core, with a team, a project and published pages in the library.
const PORT = 4781;
const [{ createApp }, { loadConfig }, { Store }, { Library }] = await Promise.all([load("app.ts"), load("config.ts"), load("db.ts"), load("library.ts")]);
const config = loadConfig({ DADA_PUBLIC_URL: `http://localhost:${PORT}`, DADA_DATA_DIR: ":memory:", DADA_INTERNAL_SECRET: "s3cret", DADA_CONNECTOR_INTERNAL_URL: fakeUrl });
const store = new Store(":memory:");
const ws = store.createWorkspace("Studio", "selfhost");
const owner = store.createUser("camille@studio.test", "Camille");
store.addMember(ws.id, owner.id, "owner");
const lib = new Library(store.db);
const viewer = { userId: owner.id, workspaceId: ws.id, role: "owner" };
const project = lib.ensurePath(viewer, "Nuit Blanche 2027");
const pages: [string, string][] = [["art_a", "Piste A · sobre"], ["art_b", "Piste B · la nuit"], ["art_c", "Piste C · grille"], ["art_b2", "B2 · billetterie en haut"], ["art_b3", "B3 · plus nocturne"]];
for (const [ref, title] of pages) lib.upsertItem(viewer, { kind: "page", ref, title, folderId: project.id });
lib.upsertItem(viewer, { kind: "write", ref: "doc_notes", title: "Notes de réunion du 9 déc.", url: "/id/write/d/doc_notes", folderId: project.id });
const { app } = await createApp(config, store, { ai: null });
const server = app.listen(PORT);
await new Promise((r) => server.once("listening", r));
const base = `http://localhost:${PORT}`;
const session = store.createSession(owner.id);

// The agent: the connector's tools, acting for Camille.
const library = new LibraryClient(`${base}/id`, { internalSecret: "s3cret", user: "camille@studio.test" });
const [ta, tb] = InMemoryTransport.createLinkedPair();
await createServer({ client: {} as ArtifactServerClient, library, guides: await loadGuides(new URL("../../skills", import.meta.url).pathname) }).connect(ta);
const agent = new Client({ name: "e2e", version: "0" });
await agent.connect(tb);
const tool = async (name: string, args: Record<string, unknown>) => {
  const r = (await agent.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean; structuredContent?: any };
  if (r.isError) throw new Error(`${name}: ${r.content[0]!.text}`);
  return r;
};

// The person, in a browser.
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
await ctx.addCookies([{ name: "dada_session", value: session, domain: "localhost", path: "/" }]);
const page = await ctx.newPage();
const errors: string[] = [];
page.on("pageerror", (e: Error) => errors.push(e.message));
const shot = async (name: string) => { await page.screenshot({ path: `${SHOTS}/${name}.png` }); log("screenshot", name); };

try {
  // 1. The person makes a canvas from the library's "Nouveau" menu (same call as the web app).
  await page.goto(`${base}/id/healthz`);
  const made = await page.evaluate(async (folder: string) => {
    const r = await fetch("/id/api/canvas", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "Refonte de l'accueil", folder_id: folder, page_name: "Rounds" }) });
    return r.json();
  }, project.id);
  const id = made.canvas.id as string;
  await page.goto(`${base}${made.link}`);
  await page.waitForSelector(".empty.on");
  await shot("1-canvas-vide");

  // 2. The agent lays out round 1 while the person watches.
  await tool("read_guide", { name: "dada-canvas" });
  await tool("edit_canvas", {
    canvas_id: id,
    changes: [
      { action: "add", id: "titre", type: "text", size: "h", text: "Refonte de l'accueil", x: 0, y: -330, w: 1500 },
      { action: "add", id: "intro", type: "text", size: "lead", text: "Trois pistes pour l'écran d'accueil de l'appli Nuit Blanche.", x: 0, y: -220, w: 1300 },
      { action: "add", id: "r1", type: "section", text: "Round 1", sub: "trois pistes · 9 déc.", x: 0, y: 0, w: 1530, h: 1040 },
    ],
  });
  await tool("place_page", { canvas_id: id, page_id: "art_a", section: "r1" });
  await tool("place_page", { canvas_id: id, page_id: "art_b", section: "r1" });
  await tool("place_page", { canvas_id: id, page_id: "art_c", section: "r1" });
  await tool("edit_canvas", { canvas_id: id, changes: [{ action: "add", id: "q1", type: "sticky", color: "pink", text: "« Trop sage, on ne sent pas la nuit. » (A)", x: 1700, y: 120 }] });
  await page.waitForFunction(() => document.querySelectorAll(".frame").length === 3, null, { timeout: 5000 });
  log("the person sees the agent's frames without reloading");
  await page.click("#zFit");
  await wait(1500);
  await shot("2-round-1-par-l-agent");

  // 3. The person marks B as retained (frame menu) and adds a note.
  const frames = (await tool("read_canvas", { canvas_id: id })).structuredContent.nodes.filter((n: any) => n.type === "frame");
  const fb = frames.find((f: any) => f.ref === "art_b");
  await page.click(`[data-id="${fb.id}"] .more`);
  await page.click("text=✓ Marquer comme retenue");
  await page.keyboard.press("n");
  const box = await page.locator(`[data-id="${fb.id}"]`).boundingBox();
  await page.mouse.click(box!.x + box!.width + 400, box!.y + 420);
  await page.keyboard.type("B : l'énergie est là. Le bouton doit rester plus haut.");
  await page.mouse.click(300, 300);
  await wait(800);

  // 4. The person asks the agent from the board.
  await page.click("#askBtn");
  await page.fill("#askText", "Fais une 2e version de la piste B, avec la billetterie tout en haut.");
  await page.click("#askSend");
  await page.waitForSelector(".ans.wait");
  await shot("3-demande-a-l-agent");

  // 5. The agent sees the request, claims free ground, places B2 with its lineage, notes it, finishes, answers.
  const inbox = await tool("check_page_requests", {});
  const reqId = /request_id (\S+?)\]/.exec(inbox.content[0]!.text)![1]!;
  log("agent got the request", reqId);
  const read = await tool("read_canvas", { canvas_id: id });
  if (!read.content[0]!.text.includes("Piste B · la nuit") || !read.content[0]!.text.includes("status ok")) throw new Error("the agent does not see the person's change");
  await tool("edit_canvas", { canvas_id: id, changes: [{ action: "add", id: "r2", type: "section", text: "Round 2", sub: "on creuse la piste B", x: 0, y: 1200, w: 1200, h: 1040 }] });
  const claim = await tool("claim_area", { canvas_id: id, x: 30, y: 1260, w: 460, h: 960, note: "B2 · billetterie en haut" });
  await page.waitForSelector(".claim", { timeout: 5000 });
  await page.click("#askCancel");
  await page.click("#zFit");
  await wait(900);
  await shot("4-l-agent-reserve-une-zone");
  await tool("place_page", { canvas_id: id, page_id: "art_b2", section: "r2", status: "new", lineage_from: fb.id });
  await tool("finish_area", { canvas_id: id, claim_id: claim.structuredContent.claim_id, label: "L'agent a ajouté B2" });
  await tool("answer_page_request", { request_id: reqId, answer: "C'est fait : « B2 · billetterie en haut » est dans le Round 2, reliée à la piste B." });
  await page.waitForFunction(() => document.querySelectorAll(".frame").length === 4 && !document.querySelector(".claim"), null, { timeout: 5000 });
  await page.click("#zFit");
  await wait(1500);
  await shot("5-b2-posee-par-l-agent");
  await page.click("#askBtn");
  await page.waitForSelector(".ans:not(.wait)", { timeout: 8000 });
  await shot("6-reponse-de-l-agent");
  await page.click("#askCancel");

  // 6. Versions, a second page, a comment, and everything still there after a reload.
  await page.click("#verBtn");
  await page.waitForSelector(".menu.open .ver");
  await shot("7-versions");
  await page.keyboard.press("Escape");
  await page.click("#addPage");
  await page.keyboard.type("Parcours billetterie");
  await page.keyboard.press("Enter");
  await wait(600);
  await page.click('#pageList [data-pg]:first-child');
  await wait(500);
  await page.keyboard.press("c");
  const b2 = await page.locator(".frame").nth(3).boundingBox();
  await page.mouse.click(b2!.x + b2!.width - 20, b2!.y + 40);
  await page.fill("#cmtIn", "Le bouton est parfait. On garde.");
  await page.keyboard.press("Enter");
  await wait(800);
  await shot("8-commentaire");
  await page.reload();
  await page.waitForFunction(() => document.querySelectorAll(".frame").length === 4 && document.querySelectorAll(".pin").length === 1 && document.querySelectorAll("#pageList [data-pg]").length === 2, null, { timeout: 5000 });
  log("after a reload: 4 frames, 1 comment, 2 pages");
  const final = await tool("read_canvas", { canvas_id: id });
  if (!final.content[0]!.text.includes('Le bouton est parfait')) throw new Error("the agent does not see the comment");
  console.log(final.content[0]!.text.split("\n").slice(0, 30).join("\n"));
  if (errors.length) throw new Error(`errors in the page: ${errors.join(" | ")}`);
  log("OK");
} finally {
  await browser.close();
  server.close();
  fake.close();
}
