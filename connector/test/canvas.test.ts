import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { existsSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ArtifactServerClient } from "../src/artifact-server.js";
import { LibraryClient } from "../src/library.js";
import { canvasCard } from "../src/canvas-tools.js";
import { createServer } from "../src/server.js";

const CORE = new URL("../../core/", import.meta.url);
const withCore = existsSync(new URL("node_modules/express", CORE));
const load = (file: string): Promise<any> => import(new URL(`src/${file}`, CORE).href);

describe.skipIf(!withCore)("canvas tools, against core", () => {
  let close: () => void;
  let mcp: Client;
  let base = "";
  let cookie = "";
  let library: LibraryClient;
  let canvasId = "";
  let pageId = "";

  beforeAll(async () => {
    const [{ createApp }, { loadConfig }, { Store }, { Library }] = await Promise.all([load("app.ts"), load("config.ts"), load("db.ts"), load("library.ts")]);
    const config = loadConfig({ DADA_PUBLIC_URL: "http://localhost:4996", DADA_DATA_DIR: ":memory:", DADA_INTERNAL_SECRET: "s3cret" });
    const store = new Store(":memory:");
    const ws = store.createWorkspace("Studio", "selfhost");
    const lea = store.createUser("lea@example.com", "Léa", "lea-password-1");
    store.addMember(ws.id, lea.id, "owner");
    cookie = `dada_session=${store.createSession(lea.id)}`;
    const lib = new Library(store.db);
    const viewer = { userId: lea.id, workspaceId: ws.id, role: "owner" };
    const f = lib.ensurePath(viewer, "Nuit Blanche");
    lib.upsertItem(viewer, { kind: "page", ref: "art_b2", title: "Piste B2", folderId: f.id });
    lib.upsertItem(viewer, { kind: "write", ref: "doc_1", title: "Notes du 9 déc.", url: "/id/write/d/doc_1", folderId: f.id });
    const { app } = await createApp(config, store, { ai: null });
    const server = app.listen(0);
    await new Promise((r) => server.once("listening", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    close = () => server.close();
    library = new LibraryClient(`${base}/id`, { internalSecret: "s3cret", user: "lea@example.com" });
    const mcpServer = createServer({ client: {} as ArtifactServerClient, library });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await mcpServer.connect(a);
    mcp = new Client({ name: "test", version: "0" });
    await mcp.connect(b);
  });
  afterAll(() => close());

  const call = async (name: string, args: Record<string, unknown>) => {
    const r = (await mcp.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean; structuredContent?: any };
    if (r.isError) throw new Error(r.content[0]!.text);
    return r;
  };

  it("creates a canvas in a project, with a named first page", async () => {
    const r = await call("create_canvas", { title: "Refonte de l'accueil", folder: "Nuit Blanche", first_page: "Rounds" });
    expect(r.content[0]!.text).toContain('in "Nuit Blanche"');
    canvasId = r.structuredContent.canvas_id;
    pageId = r.structuredContent.page_id;
    expect(r.structuredContent.link).toContain(`/id/canvas/${canvasId}`);
  });

  it("adds a section and notes, places a page with its lineage, and reads it back", async () => {
    await call("edit_canvas", {
      canvas_id: canvasId,
      changes: [
        { action: "add", id: "r1", type: "section", text: "Round 1", sub: "trois pistes", x: 0, y: 0, w: 1000, h: 1000 },
        { action: "add", id: "q1", type: "sticky", color: "pink", text: "« Trop sage »", x: 60, y: 120 },
      ],
    });
    const placed = await call("place_page", { canvas_id: canvasId, page_id: "art_b2", section: "r1", status: "new", lineage_from: "q1" });
    expect(placed.content[0]!.text).toContain('"Piste B2" placed as a phone frame');
    // No card in the chat for the work itself; the drawing of one stays ready:
    // the section, the note, the frame and the arrow between them.
    expect((placed as any)._meta?.["dada/card"]).toBeUndefined();
    const map = canvasCard(await library.core("GET", `/canvas/${canvasId}`), "https://dada.example");
    expect(map.kind).toBe("canvas");
    expect(map.page).toBe("Rounds");
    expect(map.nodes.map((n: any) => n.type).sort()).toEqual(["arrow", "frame", "section", "sticky"]);
    const card = await call("place_page", { canvas_id: canvasId, item_id: (await treeItem("Notes du 9 déc.")).id });
    expect(card.content[0]!.text).toContain("link card");
    const read = await call("read_canvas", { canvas_id: canvasId });
    const text = read.content[0]!.text;
    expect(text).toContain('Section [r1] "Round 1" (trois pistes)');
    expect(text).toMatch(/frame \[.+\] "Piste B2" shows page art_b2 status new/);
    expect(text).toContain('sticky [q1] pink "« Trop sage »"');
    expect(text).toMatch(/arrow \[.+\] q1 → .+ "vient de" dotted/);
    expect(text).toContain("Free ground");
    // the section grew to hold the frame
    const sec = read.structuredContent.nodes.find((n: any) => n.id === "r1");
    expect(sec.w).toBeGreaterThan(1000 - 1);
  });

  it("claims an area, refuses an overlapping one, then finishes with a version", async () => {
    const c = await call("claim_area", { canvas_id: canvasId, page: "Rounds", x: 2000, y: 0, w: 500, h: 900, note: "B3" });
    const claimId = c.structuredContent.claim_id;
    // a person sees it on the board
    const state = await (await fetch(`${base}/id/api/canvas/${canvasId}`, { headers: { cookie } })).json();
    expect(state.nodes.some((n: any) => n.type === "claim" && n.by_name === "Agent")).toBe(true);
    const done = await call("finish_area", { canvas_id: canvasId, claim_id: claimId, label: "Agent a ajouté B3" });
    expect(done.content[0]!.text).toContain('Version 1 saved: "Agent a ajouté B3"');
  });

  it("explains a mistake instead of breaking the board", async () => {
    const r = (await mcp.callTool({ name: "edit_canvas", arguments: { canvas_id: canvasId, changes: [{ action: "update", id: "nope", text: "x" }] } })) as { isError?: boolean; content: { text: string }[] };
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toContain("No element nope");
    const p = (await mcp.callTool({ name: "read_canvas", arguments: { canvas_id: canvasId, page: "Archives" } })) as { isError?: boolean; content: { text: string }[] };
    expect(p.content[0]!.text).toContain('No page "Archives"');
  });

  it("makes a workflow, places its steps, and says what is to redo", async () => {
    const made = await call("create_canvas", { title: "Affiche du film", kind: "workflow", folder: "Nuit Blanche" });
    expect(made.content[0]!.text).toContain('Workflow "Affiche du film" created in "Nuit Blanche"');
    const id = made.structuredContent.canvas_id;
    expect(id).toMatch(/^wfl_/);
    const added = await call("edit_canvas", {
      canvas_id: id,
      changes: [
        { action: "add", id: "poster", type: "step", title: "Affiche", output: "image", ai: true, text: "Une affiche sobre", model: "image-1", settings: { ratio: "4:3" } },
        { action: "add", id: "idea", type: "step", title: "Idée", output: "text", ai: false, text: "Un quai, la nuit" },
        { action: "add", id: "photo", type: "step", title: "Photo", output: "image", ai: false, src: "https://files.example.com/quai.png" },
        { action: "add", id: "a1", type: "arrow", from: "idea", to: "poster", port: "prompt" },
        { action: "add", id: "a2", type: "arrow", from: "photo", to: "poster", port: "image" },
      ],
    });
    expect(added.content[0]!.text).toContain("Steps to redo: poster.");
    const read = await call("read_canvas", { canvas_id: id });
    const at = Object.fromEntries(read.structuredContent.nodes.filter((n: any) => n.type === "step").map((n: any) => [n.id, [n.x, n.y]]));
    expect(at).toEqual({ idea: [0, 0], photo: [0, 240], poster: [440, 0] });
    const text = read.content[0]!.text;
    expect(text).toContain('Workflow "Affiche du film"');
    expect(text).toContain('Step [poster] "Affiche": AI makes image, model image-1 at (440, 0) · TO REDO\n  receives [idea] "Idée" as "prompt" (arrow a1)\n  receives [photo] "Photo" as "image" (arrow a2)\n  settings: {"ratio":"4:3"}\n  prompt: Une affiche sobre');
    expect(text.indexOf("Step [idea]")).toBeLessThan(text.indexOf("Step [poster]"));

    // Someone changes the idea during the run: the result says which state it was made from.
    const sig = read.structuredContent.steps.sig.poster;
    expect(text).toContain(`signature: ${sig}`);
    await call("edit_canvas", { canvas_id: id, changes: [{ action: "update", id: "idea", text: "Un quai, le jour" }] });
    const late = await call("edit_canvas", { canvas_id: id, changes: [{ action: "update", id: "poster", result: { src: "https://files.example.com/affiche.png", made: sig } }] });
    expect(late.content[0]!.text).toContain("Steps to redo: poster.");
    const again = (await call("read_canvas", { canvas_id: id })).structuredContent.steps.sig.poster;
    const done = await call("edit_canvas", { canvas_id: id, changes: [{ action: "update", id: "poster", result: { src: "https://files.example.com/affiche-2.png", made: again } }] });
    expect(done.content[0]!.text).not.toContain("to redo");
    // A step added later goes under those already in its column. A loop is refused, in words.
    await call("edit_canvas", { canvas_id: id, changes: [{ action: "add", id: "film", type: "step", output: "video", ai: true, model: "video-1" }, { action: "add", type: "arrow", from: "idea", to: "film" }] });
    const film = (await call("read_canvas", { canvas_id: id })).structuredContent.nodes.find((n: any) => n.id === "film");
    expect([film.x, film.y]).toEqual([440, 360]);
    await expect(call("edit_canvas", { canvas_id: id, changes: [{ action: "add", type: "arrow", from: "film", to: "film" }] })).rejects.toThrow(/loop/);
    await expect(call("edit_canvas", { canvas_id: id, changes: [{ action: "add", type: "sticky", text: "Note" }] })).rejects.toThrow(/Use a canvas/);
    // What people said on a step, who works there, and a file taken away.
    const said = { id: "c1", type: "pin", page: "p1", x: 440, y: 0, step_id: "poster", thread: [{ name: "Nora", text: "Plus sombre ?", at: "2027-01-02T09:00:00Z" }] };
    const sent = await fetch(`${base}/id/api/canvas/${id}/ops`, { method: "POST", headers: { cookie, origin: "http://localhost:4996", "content-type": "application/json" }, body: JSON.stringify({ ops: [{ op: "put", node: said }] }) });
    expect(sent.status).toBe(200);
    await call("claim_area", { canvas_id: id, x: 440, y: 0, w: 400, h: 400, note: "Affiche plus sombre" });
    await call("edit_canvas", { canvas_id: id, changes: [{ action: "update", id: "photo", src: null }] });
    const now = (await call("read_canvas", { canvas_id: id })).content[0]!.text;
    expect(now).toMatch(/Open comments:\n.*Nora.*Plus sombre \?.* on step \[poster\] "Affiche"/);
    expect(now).toMatch(/Areas being worked on.*\n.*Affiche plus sombre/);
    expect(now).not.toContain("quai.png");
  });

  async function treeItem(title: string) {
    const tree = await (await fetch(`${base}/id/api/library/tree`, { headers: { cookie } })).json();
    return tree.items.find((i: any) => i.title === title);
  }
});
