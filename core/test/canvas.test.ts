import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ArtifactServerBridge } from "../src/artifact-server.ts";
import { createApp } from "../src/app.ts";
import { Canvases, type CanvasActor } from "../src/canvas.ts";
import { loadConfig } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { Library } from "../src/library.ts";
import { LogMailer } from "../src/mail.ts";
import { Browser, connectAgent, fakeBridge, signInWithCode } from "./helpers.ts";

const PORT = 4995;

describe("canvas model", () => {
  let clock = Date.parse("2026-12-14T09:00:00Z");
  const store = new Store(":memory:");
  const canvases = new Canvases(store.db, () => new Date(clock));
  const lea: CanvasActor = { userId: "u_lea", userName: "Léa", workspaceId: "ws", agent: null };
  const claude: CanvasActor = { ...lea, agent: "Claude" };
  const other: CanvasActor = { userId: "u_x", userName: "X", workspaceId: "ws2", agent: null };

  it("creates a canvas with a first page, and counts every change", () => {
    const { canvas, nodes } = canvases.create(lea, { title: "Refonte de l'accueil" });
    expect(canvas.title).toBe("Refonte de l'accueil");
    expect(nodes).toMatchObject([{ id: "p1", type: "page", name: "Page 1" }]);
    const out = canvases.apply(lea, canvas.id, [
      { op: "put", node: { id: "s1", type: "section", page: "p1", x: 0, y: 0, w: 800, h: 600, text: "Round 1" } },
      { op: "put", node: { id: "n1", type: "sticky", page: "p1", x: 40.04, y: 60, w: 240, h: 200, text: "Idée", color: "yellow" } },
    ]);
    expect(out.canvas.seq).toBe(3);
    expect(out.nodes.find((n) => n.id === "n1")).toMatchObject({ x: 40, updated_by: { name: "Léa", agent: null } });
    // Another team does not see it.
    expect(() => canvases.read(other, canvas.id)).toThrow(/not found/);
  });

  it("patches fields, deletes with tombstones, and removes arrows tied to a deleted note", () => {
    const { canvas } = canvases.create(lea, { title: "Board" });
    canvases.apply(lea, canvas.id, [
      { op: "put", node: { id: "a", type: "sticky", page: "p1", x: 0, y: 0, text: "A" } },
      { op: "put", node: { id: "b", type: "sticky", page: "p1", x: 300, y: 0, text: "B" } },
      { op: "put", node: { id: "ab", type: "arrow", page: "p1", from: "a", to: "b" } },
    ]);
    const seq = canvases.info(lea, canvas.id).seq;
    canvases.apply(claude, canvas.id, [{ op: "patch", id: "a", set: { text: "A, revu", color: "pink" } }]);
    expect(canvases.read(lea, canvas.id).nodes.find((n) => n.id === "a")).toMatchObject({ text: "A, revu", color: "pink", updated_by: { agent: "Claude" } });
    canvases.apply(lea, canvas.id, [{ op: "del", id: "b" }]);
    const changes = canvases.changes(lea, canvas.id, seq).nodes;
    expect(changes.filter((n) => n.deleted).map((n) => n.id).sort()).toEqual(["ab", "b"]);
    expect(canvases.read(lea, canvas.id).nodes.map((n) => n.id).sort()).toEqual(["a", "p1"]);
  });

  it("refuses what would break the canvas", () => {
    const { canvas } = canvases.create(lea, {});
    expect(() => canvases.apply(lea, canvas.id, [{ op: "put", node: { id: "x", type: "sticky", page: "nope" } }])).toThrow(/must lie on a page/);
    expect(() => canvases.apply(lea, canvas.id, [{ op: "put", node: { id: "x", type: "arrow", page: "p1", from: "p1", to: "zz" } }])).toThrow(/link two elements/);
    expect(() => canvases.apply(lea, canvas.id, [{ op: "del", id: "p1" }])).toThrow(/at least one page/);
    expect(() => canvases.apply(lea, canvas.id, [{ op: "put", node: { id: "bad id!", type: "sticky", page: "p1" } }])).toThrow(/not valid/);
    expect(() => canvases.apply(lea, canvas.id, [{ op: "put", node: { id: "x", type: "sticky", page: "p1", text: "x".repeat(70000) } }])).toThrow(/too large/);
  });

  it("removing a page removes what is on it", () => {
    const { canvas } = canvases.create(lea, {});
    canvases.apply(lea, canvas.id, [
      { op: "put", node: { id: "p2", type: "page", page: null, name: "Archives", order: 2 } },
      { op: "put", node: { id: "n", type: "sticky", page: "p2", x: 0, y: 0 } },
    ]);
    canvases.apply(lea, canvas.id, [{ op: "del", id: "p2" }]);
    expect(canvases.read(lea, canvas.id).nodes.map((n) => n.id)).toEqual(["p1"]);
  });

  it("lets an agent claim free ground, refuses an overlapping claim, and saves a version when it finishes", () => {
    const { canvas } = canvases.create(lea, {});
    const c = canvases.claim(claude, canvas.id, { page: "p1", x: 0, y: 0, w: 400, h: 400, note: "B3" });
    expect(c).toMatchObject({ type: "claim", by_name: "Claude", note: "B3" });
    const gpt = { ...lea, userId: "u_nora", userName: "Nora", agent: "ChatGPT" };
    expect(() => canvases.claim(gpt, canvas.id, { page: "p1", x: 200, y: 200, w: 400, h: 400 })).toThrow(/already working/);
    canvases.apply(claude, canvas.id, [{ op: "put", node: { id: "f", type: "frame", page: "p1", x: 10, y: 10, w: 390, h: 844, ref: "art_1", name: "B3" } }]);
    const v = canvases.finishClaim(claude, canvas.id, c.id);
    expect(v).toMatchObject({ n: 1, label: "Après le travail de Claude" });
    expect(canvases.read(lea, canvas.id).nodes.some((n) => n.type === "claim")).toBe(false);
    // Claims end by themselves.
    const c2 = canvases.claim(claude, canvas.id, { page: "p1", x: 0, y: 0, w: 100, h: 100, minutes: 1 });
    clock += 2 * 60000;
    expect(canvases.read(lea, canvas.id).nodes.some((n) => n.id === c2.id)).toBe(false);
  });

  it("saves versions, restores one, and saves one by itself after an hour", () => {
    const { canvas } = canvases.create(lea, {});
    canvases.apply(lea, canvas.id, [{ op: "put", node: { id: "n", type: "sticky", page: "p1", x: 0, y: 0, text: "v1" } }]);
    const v1 = canvases.saveVersion(lea, canvas.id, "Avant l'atelier");
    canvases.apply(lea, canvas.id, [
      { op: "patch", id: "n", set: { text: "v2" } },
      { op: "put", node: { id: "m", type: "sticky", page: "p1", x: 300, y: 0, text: "nouveau" } },
    ]);
    canvases.restore(lea, canvas.id, v1.n);
    const now = canvases.read(lea, canvas.id).nodes;
    expect(now.find((n) => n.id === "n")?.text).toBe("v1");
    expect(now.some((n) => n.id === "m")).toBe(false);
    expect(canvases.versions(lea, canvas.id).map((v) => v.label)).toEqual(["Avant le retour à la version 1", "Avant l'atelier"]);
    clock += 61 * 60000;
    canvases.apply(lea, canvas.id, [{ op: "patch", id: "n", set: { text: "plus tard" } }]);
    expect(canvases.versions(lea, canvas.id)[0]!.label).toBe("Enregistrement automatique");
  });

  it("keeps images as files of the team", () => {
    const png = new Uint8Array([137, 80, 78, 71, 1, 2, 3]);
    const f = canvases.addFile(lea, "image/png", png);
    expect(f.name).toMatch(/^[0-9a-f]{40}\.png$/);
    expect(canvases.file("ws", f.hash)?.contentType).toBe("image/png");
    expect(canvases.file("ws2", f.hash)).toBeNull();
    expect(() => canvases.addFile(lea, "text/html", png)).toThrow(/Only images/);
  });
});

describe("canvas over HTTP: the board, the agent and restricted projects", () => {
  const config = loadConfig({ DADA_PUBLIC_URL: `http://localhost:${PORT}`, DADA_DATA_DIR: ":memory:", DADA_INTERNAL_SECRET: "s3cret" });
  const store = new Store(":memory:");
  const mailer = new LogMailer();
  const base = `http://localhost:${PORT}`;
  const owner = new Browser(() => base);
  const partner = new Browser(() => base);
  let close: () => void;
  let token = "";
  let secretFolder = "";
  const call = (path: string, body?: unknown, method = body ? "POST" : "GET") =>
    fetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });

  beforeAll(async () => {
    const { app } = await createApp(config, store, { mailer, bridge: fakeBridge() as unknown as ArtifactServerBridge, social: [] });
    const server = app.listen(PORT);
    await new Promise((r) => server.once("listening", r));
    close = () => server.close();
    const ws = store.createWorkspace("Studio", "selfhost");
    const a = store.createUser("camille@studio.test", "Camille");
    const b = store.createUser("nora@studio.test", "Nora");
    store.addMember(ws.id, a.id, "owner");
    store.addMember(ws.id, b.id, "member");
    const lib = new Library(store.db);
    const viewer = { userId: a.id, workspaceId: ws.id, role: "owner" as const };
    const f = lib.createFolder(viewer, { name: "Secret" });
    lib.setAccess(viewer, f.id, { restricted: true, userIds: [] });
    secretFolder = f.id;
    await signInWithCode(owner, mailer, "camille@studio.test");
    await signInWithCode(partner, mailer, "nora@studio.test");
    token = await connectAgent(base, owner, config.connectorResource!, "Claude Studio");
  });
  afterAll(() => close());

  it("the agent makes a canvas, files it, and the person opens the board", async () => {
    const res = await call("/id/api/canvas", { title: "Atelier logo" });
    expect(res.status).toBe(201);
    const made = (await res.json()) as { canvas: { id: string; title: string }; link: string; item_id: string };
    expect(made.link).toBe(`/id/canvas/${made.canvas.id}`);
    const ops = await call(`/id/api/canvas/${made.canvas.id}/ops`, { ops: [{ op: "put", node: { id: "n1", type: "sticky", page: "p1", x: 0, y: 0, text: "Rouge ?" } }] });
    const after = (await ops.json()) as { nodes: { updated_by: { name: string; agent: string } }[] };
    expect(after.nodes[0]!.updated_by).toMatchObject({ name: "Camille", agent: "Claude Studio" });
    const page = await owner.get(made.link);
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("Atelier logo");
    expect(html).toContain("/id/canvas-app/board.js");
    const js = await owner.get("/id/canvas-app/board.js");
    expect(js.status).toBe(200);
    // The library knows it as a Canvas.
    const tree = (await (await call("/id/api/library/tree")).json()) as { items: { kind: string; title: string }[] };
    expect(tree.items.some((i) => i.kind === "board" && i.title === "Atelier logo")).toBe(true);
  });

  it("a canvas in a restricted project stays closed to others", async () => {
    const res = await call("/id/api/canvas", { title: "Confidentiel", folder_id: secretFolder });
    const made = (await res.json()) as { canvas: { id: string } };
    expect((await owner.get(`/id/canvas/${made.canvas.id}`)).status).toBe(200);
    expect((await partner.get(`/id/canvas/${made.canvas.id}`)).status).toBe(404);
    const api = await fetch(`${base}/id/api/canvas/${made.canvas.id}`, { headers: { cookie: partner.cookie } });
    expect(api.status).toBe(404);
  });

  it("refuses a write from another site", async () => {
    const res = await call("/id/api/canvas", { title: "Board" });
    const made = (await res.json()) as { canvas: { id: string } };
    const forged = await fetch(`${base}/id/api/canvas/${made.canvas.id}/ops`, {
      method: "POST",
      headers: { cookie: owner.cookie, origin: "https://evil.test", "content-type": "application/json" },
      body: JSON.stringify({ ops: [{ op: "del", id: "p1" }] }),
    });
    expect(forged.status).toBe(401);
  });
});
