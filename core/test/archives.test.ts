import express from "express";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.ts";
import type { ArtifactServerBridge } from "../src/artifact-server.ts";
import { loadConfig } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { Library } from "../src/library.ts";
import { LogMailer } from "../src/mail.ts";
import { Browser, connectAgent, fakeBridge, signInWithCode } from "./helpers.ts";

/**
 * Deleting puts in the archives, emptying them erases for good. The page server and Dada Doc are stand-ins that
 * write down what they are asked. Camille owns the team, Nora and Sam are members, Léa a guest who only looks.
 */
type Json = Record<string, any>;

describe("the archives", () => {
  const store = new Store(":memory:");
  const lib = new Library(store.db);
  const mailer = new LogMailer();
  const team = store.createWorkspace("Studio Nord", "selfhost");
  const camille = store.createUser("camille@studio.test", "Camille");
  const nora = store.createUser("nora@studio.test", "Nora");
  const sam = store.createUser("sam@studio.test", "Sam");
  const lea = store.createUser("lea@client.test", "Léa");
  const people: Record<string, Browser> = {};
  const asked: string[] = [];
  let down = false;
  let base = "";
  let agent = "";
  let project = "";
  let core: Server;
  let bricks: Server;

  const call = async (who: string, path: string, body?: unknown, method = body === undefined ? "GET" : "POST"): Promise<{ status: number; body: Json }> => {
    const headers: Record<string, string> = who === "agent" ? { authorization: `Bearer ${agent}` } : who === "" ? {} : { cookie: people[who]!.cookie };
    const r = await fetch(`${base}${path}`, { method, headers: { ...headers, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: r.status, body: (await r.json().catch(() => ({}))) as Json };
  };
  const L = "/id/api/library";
  const archives = async (who: string) => (await call(who, `${L}/deleted`)).body as { folders: Json[]; pages: Json[] };
  const refs = async (who: string) => ((await call(who, `${L}/tree`)).body.items as Json[]).map((i) => i.ref);
  const gone = async (...ids: string[]) =>
    ((await (await fetch(`${base}${L}/gone`, { method: "POST", headers: { "content-type": "application/json", "x-dada-internal-secret": "s3cret" }, body: JSON.stringify({ refs: ids }) })).json()) as { gone: string[] }).gone;
  const file = (kind: string, ref: string, title: string, folderId: string | null = project, who = camille.id) =>
    lib.upsertItem({ userId: who, workspaceId: team.id, role: who === camille.id ? "owner" : "member" }, { kind, ref, title, url: `/x/${ref}`, folderId });
  const count = (table: string, where: string, ...values: string[]) => (store.db.prepare(`SELECT COUNT(*) n FROM ${table} WHERE ${where}`).get(...values) as { n: number }).n;

  beforeAll(async () => {
    store.addMember(team.id, camille.id, "owner");
    store.addMember(team.id, nora.id, "member");
    store.addMember(team.id, sam.id, "member");
    store.addMember(team.id, lea.id, "guest");
    const stand = express();
    stand.use(express.json());
    stand.use((req, res) => {
      asked.push(`${req.method} ${req.path} ${JSON.stringify(req.body ?? {})}`);
      res.status(down ? 500 : 200).json({ ok: true });
    });
    bricks = createServer(stand);
    await new Promise<void>((done) => bricks.listen(0, () => done()));
    const bricksUrl = `http://127.0.0.1:${(bricks.address() as AddressInfo).port}`;
    let app: express.Express | null = null;
    core = createServer((req, res) => app!(req as never, res as never));
    await new Promise<void>((done) => core.listen(0, () => done()));
    base = `http://localhost:${(core.address() as AddressInfo).port}`;
    const resource = `${base}/connect/mcp`;
    const config = loadConfig({ DADA_PUBLIC_URL: base, DADA_DATA_DIR: ":memory:", DADA_INTERNAL_SECRET: "s3cret", CONNECTOR_RESOURCE_URL: resource, ARTIFACT_SERVER_INTERNAL_URL: bricksUrl, DADA_CONNECTOR_INTERNAL_URL: bricksUrl });
    ({ app } = await createApp(config, store, { mailer, bridge: fakeBridge() as unknown as ArtifactServerBridge, social: [] }));
    for (const u of [camille, nora, sam, lea]) {
      people[u.name] = new Browser(() => base);
      await signInWithCode(people[u.name]!, mailer, u.email);
    }
    agent = await connectAgent(base, people.Camille!, resource, "Aide");
    project = lib.createFolder({ userId: camille.id, workspaceId: team.id, role: "owner" }, { name: "Nuit Blanche" }).id;
    lib.access.setMember(project, lea.id, "viewer", camille.id);
  });
  afterAll(() => {
    core.close();
    bricks.close();
  });

  it("puts a page of any kind in the archives, for everybody and by its link, and brings it back", async () => {
    for (const kind of ["page", "deck", "write", "sheet", "board"]) {
      const ref = `any-${kind}`;
      file(kind, ref, `Un ${kind}`);
      expect((await call("Léa", `${L}/pages`, { kind, ref, title: "x" }, "DELETE")).status).toBe(403);
      expect((await call("Nora", `${L}/pages`, { kind, ref, title: "x" }, "DELETE")).status).toBe(200);
      for (const who of ["Camille", "Nora", "Léa"]) expect(await refs(who)).not.toContain(ref);
      expect(await gone(ref, "never-seen")).toEqual([ref]);
      expect((await archives("Léa")).pages).toEqual([]);
      const line = (await archives("Sam")).pages[0]!;
      expect(line).toMatchObject({ kind, title: `Un ${kind}`, path: ["Nuit Blanche"], can_erase: false });
      expect((await call("Sam", `${L}/items/${line.id}/restore`, {})).status).toBe(200);
      expect(await refs("Léa")).toContain(ref);
      expect(await gone(ref)).toEqual([]);
    }
    expect(asked).toEqual([]);
  });

  it("files a page the library did not know, to put it in the archives", async () => {
    expect((await call("Nora", `${L}/pages`, { kind: "page", ref: "loose", title: "Brouillon", url: "/x/loose" }, "DELETE")).status).toBe(200);
    expect((await archives("Nora")).pages[0]).toMatchObject({ ref: "loose", title: "Brouillon", path: [] });
    expect(await gone("loose")).toEqual(["loose"]);
  });

  it("leaves deleting, renaming and emptying to people", async () => {
    file("page", "kept", "Gardée");
    const folder = lib.ensurePath({ userId: camille.id, workspaceId: team.id, role: "owner" }, "Nuit Blanche/Scènes");
    file("page", "inside", "Dedans", folder.id);
    expect((await call("agent", `${L}/pages`, { kind: "page", ref: "kept", title: "x" }, "DELETE")).status).toBe(403);
    expect((await call("agent", `${L}/pages`, { kind: "page", ref: "kept", title: "x" }, "PATCH")).status).toBe(403);
    expect((await call("agent", `${L}/folders/${folder.id}`, { contents: true }, "DELETE")).status).toBe(403);
    expect((await call("agent", `${L}/deleted/empty`, { ids: ["x"] })).status).toBe(403);
    expect((await call("", `${L}/gone`, { refs: ["kept"] })).status).toBe(404);
    expect(await refs("Camille")).toEqual(expect.arrayContaining(["kept", "inside"]));
  });

  it("renames each kind where it is kept, for who may edit", async () => {
    const sheet = (await call("Camille", "/id/api/sheet", { title: "Budget", folder_id: project })).body.sheet.id as string;
    const board = (await call("Camille", "/id/api/canvas", { title: "Plan", folder_id: project })).body.canvas.id as string;
    file("write", "doc-1", "Note");
    asked.length = 0;
    const rename = async (who: string, kind: string, ref: string, title: string) => (await call(who, `${L}/pages`, { kind, ref, title }, "PATCH")).status;
    expect(await rename("Léa", "sheet", sheet, "Non")).toBe(403);
    expect(await rename("Nora", "sheet", sheet, "  ")).toBe(400);
    expect(await rename("Nora", "sheet", sheet, "Budget 2")).toBe(200);
    expect(await rename("Nora", "board", board, "Plan 2")).toBe(200);
    expect(await rename("Nora", "write", "doc-1", "Note 2")).toBe(200);
    expect(await rename("Nora", "page", "kept", "Gardée 2")).toBe(200);
    expect((await call("Camille", `/id/api/sheet/${sheet}`)).body.sheet.title).toBe("Budget 2");
    expect((await call("Camille", `/id/api/canvas/${board}`)).body.canvas.title).toBe("Plan 2");
    expect(asked).toEqual(['PUT /internal/doc/doc-1/title {"title":"Note 2"}', 'POST /api/v1/dada/pages/rename {"artifactId":"kept","name":"Gardée 2"}']);
    const titles = ((await call("Camille", `${L}/tree`)).body.items as Json[]).map((i) => i.title);
    expect(titles).toEqual(expect.arrayContaining(["Budget 2", "Plan 2", "Note 2", "Gardée 2"]));
    down = true;
    expect(await rename("Nora", "page", "kept", "Perdue")).toBe(502);
    down = false;
    expect(((await call("Camille", `${L}/tree`)).body.items as Json[]).find((i) => i.ref === "kept")!.title).toBe("Gardée 2");
  });

  it("closes the public link of a sheet in the archives, and opens it again", async () => {
    const id = (await call("Camille", "/id/api/sheet", { title: "Partagé", folder_id: project })).body.sheet.id as string;
    const made = await call("Camille", `/id/api/share/sheet/${id}`, { lock: "public" }, "PUT");
    const url = made.body.link?.url ?? made.body.url;
    const visit = async () => (await fetch(new URL(url as string, base), { redirect: "manual" })).status;
    expect(await visit()).toBe(200);
    await call("Camille", `${L}/pages`, { kind: "sheet", ref: id, title: "x" }, "DELETE");
    expect(await visit()).toBe(404);
    const line = (await archives("Camille")).pages.find((p) => p.ref === id)!;
    await call("Camille", `${L}/items/${line.id}/restore`, {});
    expect(await visit()).toBe(200);
  });

  it("erases for good only for a lead, or one's own page, and keeps what could not be erased", async () => {
    file("page", "mine", "À Nora", project, nora.id);
    file("page", "theirs", "À Camille");
    for (const ref of ["mine", "theirs"]) await call("Nora", `${L}/pages`, { kind: "page", ref, title: "x" }, "DELETE");
    const line = async (ref: string) => (await archives("Nora")).pages.find((p) => p.ref === ref)!;
    expect([(await line("mine")).can_erase, (await line("theirs")).can_erase]).toEqual([true, false]);
    const [mine, theirs] = [(await line("mine")).id as string, (await line("theirs")).id as string];
    asked.length = 0;
    // All or nothing before starting: one entry not allowed stops the call.
    expect((await call("Nora", `${L}/deleted/empty`, { ids: [mine, theirs] })).status).toBe(403);
    expect(asked).toEqual([]);
    down = true;
    expect((await call("Nora", `${L}/deleted/empty`, { ids: [mine] })).body).toEqual({ erased: [], failed: [mine] });
    down = false;
    expect(await line("mine")).toBeDefined();
    expect((await call("Nora", `${L}/deleted/empty`, { ids: [mine] })).body).toEqual({ erased: [mine], failed: [] });
    expect(asked.at(-1)).toBe('POST /api/v1/dada/pages/erase {"artifactId":"mine"}');
    expect(await line("mine")).toBeUndefined();
    expect((await call("Camille", `${L}/items/${mine}/restore`, {})).status).toBe(404);
    // Its address does not open again, even when something files it again.
    await call("agent", `${L}/items`, { kind: "page", ref: "mine", title: "Retour" });
    expect(await refs("Camille")).not.toContain("mine");
    expect(await gone("mine")).toEqual(["mine"]);
    expect((await call("Camille", `${L}/deleted/empty`, { ids: [theirs] })).body.erased).toEqual([theirs]);
  });

  it("empties a folder with all it holds, and nothing beside it", async () => {
    const owner = { userId: camille.id, workspaceId: team.id, role: "owner" as const };
    const scenes = lib.ensurePath(owner, "Nuit Blanche/Tournage");
    const deep = lib.ensurePath(owner, "Nuit Blanche/Tournage/Plan 12");
    const make = async (kind: "sheet" | "canvas", folder_id: string) => (await call("Camille", `/id/api/${kind}`, { title: "T", folder_id })).body[kind].id as string;
    const [sheet, other, board, otherBoard] = [await make("sheet", deep.id), await make("sheet", project), await make("canvas", scenes.id), await make("canvas", project)];
    file("write", "doc-deep", "Script", deep.id);
    file("deck", "deck-deep", "Deck", deep.id);
    await call("Camille", `/id/api/share/sheet/${sheet}`, { lock: "public" }, "PUT");
    // Already in the archives by itself: it goes with its folder.
    await call("Camille", `${L}/pages`, { kind: "deck", ref: "deck-deep", title: "x" }, "DELETE");
    expect((await call("Nora", `${L}/folders/${scenes.id}`, { contents: true }, "DELETE")).status).toBe(200);
    const entry = (await archives("Camille")).folders.find((f) => f.id === scenes.id)!;
    expect(entry).toMatchObject({ can_erase: true, pages: 4 });
    expect((await archives("Nora")).folders.find((f) => f.id === scenes.id)!.can_erase).toBe(false);
    asked.length = 0;
    expect((await call("Camille", `${L}/deleted/empty`, { ids: [scenes.id] })).body).toEqual({ erased: [scenes.id], failed: [] });
    expect(asked.sort()).toEqual(["DELETE /internal/doc/doc-deep {}", 'POST /api/v1/dada/pages/erase {"artifactId":"deck-deep"}']);
    expect(count("sheets", "id = ?", sheet) + count("sheet_items", "sheet_id = ?", sheet) + count("share_links", "ref = ?", sheet) + count("canvases", "id = ?", board)).toBe(0);
    expect(count("sheets", "id = ?", other) + count("canvases", "id = ?", otherBoard)).toBe(2);
    expect(count("lib_folders", "name = ?", "Plan 12")).toBe(0);
    expect((await archives("Camille")).folders.map((f) => f.id)).not.toContain(scenes.id);
    expect(await refs("Camille")).toEqual(expect.arrayContaining([other, otherBoard]));
  });
});
