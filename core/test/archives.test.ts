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
  const agents: Record<string, string> = {};
  let project = "";
  let core: Server;
  let bricks: Server;

  const call = async (who: string, path: string, body?: unknown, method = body === undefined ? "GET" : "POST"): Promise<{ status: number; body: Json }> => {
    const headers: Record<string, string> = agents[who] ? { authorization: `Bearer ${agents[who]}` } : who === "" ? {} : { cookie: people[who]!.cookie };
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
    agents.agent = await connectAgent(base, people.Camille!, resource, "Aide");
    agents.noraAgent = await connectAgent(base, people.Nora!, resource, "Aide");
    agents.leaAgent = await connectAgent(base, people.Léa!, resource, "Aide");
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

  /** What the agent's card does: looks, gets a ticket, and sends it back when a button is pressed. */
  const press = async (id: string, answer: "yes" | "no", token = "agent") => call(token, `${L}/removals/${id}/answer`, { answer, ticket: (await call(token, `${L}/removals/${id}`, { ticket: true })).body.ticket });

  it("deletes what an agent asks for once its person said yes, and only that", async () => {
    const folder = lib.ensurePath({ userId: camille.id, workspaceId: team.id, role: "owner" }, "Nuit Blanche/Essais");
    file("page", "try-1", "Essai 1", folder.id);
    const loose = file("write", "try-2", "Essai 2");
    const inside = file("sheet", "try-3", "Essai 3", folder.id);
    const asking = await call("agent", `${L}/removals`, { kind: "delete", ids: [folder.id, loose.ref, inside.id] });
    // The sheet goes with its folder: it is not asked twice.
    expect(asking.body).toMatchObject({ kind: "delete", state: "waiting", pages: 3, entries: [{ kind: "folder", title: "Essais", pages: 2 }, { kind: "write", title: "Essai 2", pages: 1 }] });
    const id = asking.body.id as string;
    expect(asking.body.ticket).toBeUndefined();
    expect(await refs("Camille")).toEqual(expect.arrayContaining(["try-1", "try-2", "try-3"]));
    // No answer, a made-up button, somebody without an agent: nothing moves.
    expect((await call("agent", `${L}/removals/${id}/answer`, { answer: "yes" })).status).toBe(403);
    expect((await call("agent", `${L}/removals/${id}/answer`, { answer: "yes", ticket: "guess" })).status).toBe(403);
    expect((await call("Camille", `${L}/removals/${id}/answer`, { answer: "yes", said: "oui" })).status).toBe(403);
    // Another agent, of another person, does not even know the question.
    expect((await call("noraAgent", `${L}/removals/${id}/answer`, { answer: "yes", said: "oui" })).status).toBe(404);
    // Something new in the folder: the yes was not about it.
    file("page", "try-4", "Essai 4", folder.id);
    expect((await call("agent", `${L}/removals/${id}`, { ticket: true })).body).toMatchObject({ state: "changed" });
    expect((await call("agent", `${L}/removals/${id}/answer`, { answer: "yes", said: "oui" })).status).toBe(409);
    expect(await refs("Camille")).toContain("try-1");

    const again = (await call("agent", `${L}/removals`, { kind: "delete", ids: [folder.id, loose.id] })).body.id as string;
    expect((await call("agent", `${L}/removals/${again}/answer`, { answer: "yes", said: "oui  vas-y" })).body).toMatchObject({ state: "done", titles: ["Essais", "Essai 2"], failed: [] });
    for (const ref of ["try-1", "try-2", "try-3", "try-4"]) expect(await refs("Camille")).not.toContain(ref);
    expect((await call("agent", `${L}/removals/${again}/answer`, { answer: "yes", said: "oui" })).status).toBe(409);
    expect((await call("agent", `${L}/removals/${again}`, {})).body).toMatchObject({ state: "done" });
    // They wrote it: a line in the inbox keeps their words. Everything can come back.
    const line = store.db.prepare("SELECT title, summary, excerpt FROM notifications WHERE subject_kind = 'removal' AND recipient = ?").all(camille.id);
    expect(line).toEqual([{ title: "Essais, Essai 2", summary: expect.stringContaining("Aide"), excerpt: "« oui vas-y »" }]);
    expect((await call("Camille", "/id/inbox?view=all")).status).toBe(200);
    expect((await call("Camille", `${L}/folders/${folder.id}/restore`, {})).status).toBe(200);
    expect(await refs("Camille")).toContain("try-1");
  });

  it("lets a person say no to an agent, and gives it no more rights than theirs", async () => {
    const mine = file("page", "keep-me", "À garder");
    const asking = (await call("agent", `${L}/removals`, { kind: "delete", ids: [mine.id] })).body.id as string;
    expect((await press(asking, "no")).body).toMatchObject({ state: "refused", titles: [] });
    expect((await press(asking, "yes")).status).toBe(403);
    expect((await call("agent", `${L}/removals/${asking}/answer`, { answer: "yes", said: "oui" })).status).toBe(409);
    expect(await refs("Camille")).toContain("keep-me");
    // Léa only looks: her agent cannot even ask. A project is for whoever leads it.
    expect((await call("leaAgent", `${L}/removals`, { kind: "delete", ids: [mine.id] })).status).toBe(403);
    expect((await call("noraAgent", `${L}/removals`, { kind: "delete", ids: [project] })).status).toBe(403);
    expect((await call("agent", `${L}/removals`, { kind: "delete", ids: ["nothing"] })).status).toBe(404);
    expect((await call("agent", `${L}/removals`, { kind: "delete" })).status).toBe(400);
  });

  it("empties the archives for an agent only when the person presses the button", async () => {
    const page = file("page", "erase-1", "À effacer");
    await call("Camille", `${L}/pages`, { kind: "page", ref: "erase-1", title: "x" }, "DELETE");
    const one = (await call("agent", `${L}/removals`, { kind: "empty", ids: [page.id] })).body;
    expect(one).toMatchObject({ state: "waiting", pages: 1, entries: [{ title: "À effacer" }] });
    // Nobody can bring it back: words passed on by an agent are not enough.
    expect((await call("agent", `${L}/removals/${one.id}/answer`, { answer: "yes", said: "oui" })).status).toBe(403);
    // Nora did not make it and does not lead the project.
    expect((await call("noraAgent", `${L}/removals`, { kind: "empty", ids: [page.id] })).status).toBe(403);
    asked.length = 0;
    expect((await press(one.id, "yes")).body).toMatchObject({ state: "done", titles: ["À effacer"], failed: [] });
    expect(asked).toEqual(['POST /api/v1/dada/pages/erase {"artifactId":"erase-1"}']);
    expect((await archives("Camille")).pages.map((p) => p.ref)).not.toContain("erase-1");
    // Without ids: all this person may erase, as it was when asked. Something deleted since is not in the yes.
    file("page", "erase-2", "Après");
    file("page", "erase-3", "Encore après");
    await call("Camille", `${L}/pages`, { kind: "page", ref: "erase-2", title: "x" }, "DELETE");
    const all = (await call("agent", `${L}/removals`, { kind: "empty" })).body;
    await call("Camille", `${L}/pages`, { kind: "page", ref: "erase-3", title: "x" }, "DELETE");
    expect((await press(all.id, "yes")).body.titles).toContain("Après");
    expect((await archives("Camille")).pages.map((p) => p.ref)).toEqual(["erase-3"]);
    await call("Camille", `${L}/deleted/empty`, { ids: (await archives("Camille")).pages.map((p) => p.id) });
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
    expect((await call("Nora", `${L}/deleted/empty`, { ids: [mine] })).body).toEqual({ erased: [], failed: [mine], kept: [] });
    down = false;
    expect(await line("mine")).toBeDefined();
    expect((await call("Nora", `${L}/deleted/empty`, { ids: [mine] })).body).toEqual({ erased: [mine], failed: [], kept: [] });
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
    expect((await call("Camille", `${L}/deleted/empty`, { ids: [scenes.id] })).body).toEqual({ erased: [scenes.id], failed: [], kept: [] });
    expect(asked.sort()).toEqual(["DELETE /internal/doc/doc-deep {}", 'POST /api/v1/dada/pages/erase {"artifactId":"deck-deep"}']);
    expect(count("sheets", "id = ?", sheet) + count("sheet_items", "sheet_id = ?", sheet) + count("share_links", "ref = ?", sheet) + count("canvases", "id = ?", board)).toBe(0);
    expect(count("sheets", "id = ?", other) + count("canvases", "id = ?", otherBoard)).toBe(2);
    expect(count("lib_folders", "name = ?", "Plan 12")).toBe(0);
    expect((await archives("Camille")).folders.map((f) => f.id)).not.toContain(scenes.id);
    expect(await refs("Camille")).toEqual(expect.arrayContaining([other, otherBoard]));
  });

  describe("with photos and videos", () => {
    const owner = { userId: camille.id, workspaceId: team.id, role: "owner" as const };
    const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    const M = "/id/api/mediatheque/items";
    const send = async (folder_id: string, name = "plage.png") => {
      const file = (await call("Camille", "/id/api/media/files", { name, data_base64: PNG })).body.id as string;
      const r = await call("Camille", M, { file_id: file, folder_id });
      expect(r.status).toBe(201);
      return r.body.id as string;
    };
    const shown = async (folder: string) => ((await call("Camille", `${M}?folder=${folder}`)).body.items as Json[]).map((i) => i.id).sort();
    const inTree = async (who: string, id: string) => ((await call(who, `${L}/tree`)).body.folders as Json[]).find((f) => f.id === id);
    const inArchives = async (id: string) => (await archives("Camille")).folders.find((f) => f.id === id);

    it("counts them, so a folder of photos is never taken for an empty one", async () => {
      const album = lib.ensurePath(owner, "Nuit Blanche/Album");
      const deep = lib.ensurePath(owner, "Nuit Blanche/Album/Plage");
      const photos = [await send(album.id), await send(deep.id, "vague.png"), await send(deep.id, "film.mp4")].sort();
      expect(await inTree("Camille", album.id)).toMatchObject({ media: 1 });
      expect(await inTree("Camille", deep.id)).toMatchObject({ media: 2 });
      expect((await inTree("agent", deep.id))).toMatchObject({ media: 2 });
      expect(await inTree("agent", deep.id)).not.toHaveProperty("thumbs");

      // By a person: the folder says it is not empty, then goes, and comes back with everything.
      expect((await call("Camille", `${L}/folders/${deep.id}`, {}, "DELETE")).status).toBe(409);
      expect((await call("Camille", `${L}/folders/${album.id}`, { contents: true }, "DELETE")).status).toBe(200);
      expect(await inArchives(album.id)).toMatchObject({ pages: 0, media: 3 });
      expect((await call("Camille", `${L}/folders/${album.id}/restore`, {})).status).toBe(200);
      expect(await shown(album.id)).toEqual(photos);

      // By an agent: never on its own, and the question says what the folder holds.
      expect((await call("agent", `${L}/folders/${deep.id}`, {}, "DELETE")).status).toBe(409);
      expect((await call("agent", `${L}/folders/${deep.id}`, { contents: true }, "DELETE")).status).toBe(403);
      const asking = (await call("agent", `${L}/removals`, { kind: "delete", ids: [album.id] })).body;
      expect(asking).toMatchObject({ pages: 0, entries: [{ title: "Album", pages: 0, media: 3 }] });
      // One more photo: the yes was not about it.
      await send(deep.id, "tard.png");
      expect((await call("agent", `${L}/removals/${asking.id}/answer`, { answer: "yes", said: "oui" })).status).toBe(409);
      const again = (await call("agent", `${L}/removals`, { kind: "delete", ids: [album.id] })).body;
      expect((await call("agent", `${L}/removals/${again.id}/answer`, { answer: "yes", said: "oui" })).body).toMatchObject({ state: "done", titles: ["Album"] });

      // It holds nothing to erase: emptying leaves it there.
      expect((await call("agent", `${L}/removals`, { kind: "empty", ids: [album.id] })).status).toBe(409);
      expect((await call("Camille", `${L}/deleted/empty`, { ids: [album.id] })).body).toEqual({ erased: [], failed: [], kept: [album.id] });
      expect((await call("Camille", `${L}/folders/${album.id}/restore`, {})).status).toBe(200);
      expect(await shown(album.id)).toHaveLength(4);
    });

    for (const where of ["the folder", "a sub-folder"]) {
      it(`erases the pages and keeps the photos of ${where}, for a person and for an agent`, async () => {
        for (const who of ["Camille", "agent"]) {
          const name = `Voyage ${who} ${where}`;
          const trip = lib.ensurePath(owner, `Nuit Blanche/${name}`);
          const deep = lib.ensurePath(owner, `Nuit Blanche/${name}/Jour 1`);
          const holds = where === "the folder" ? trip : deep;
          const photos = [await send(holds.id), await send(holds.id, "film.mp4")].sort();
          file("page", `trip-${who}-${where}`, "Carnet", trip.id);
          expect((await call("Camille", `${L}/folders/${trip.id}`, { contents: true }, "DELETE")).status).toBe(200);
          if (who === "agent") {
            const one = (await call("agent", `${L}/removals`, { kind: "empty", ids: [trip.id] })).body;
            expect(one.entries).toMatchObject([{ pages: 1, media: 2 }]);
            expect((await press(one.id, "yes")).body).toMatchObject({ state: "done", titles: [], failed: [], kept: [name] });
          } else expect((await call("Camille", `${L}/deleted/empty`, { ids: [trip.id] })).body).toEqual({ erased: [], failed: [], kept: [trip.id] });
          expect(await inArchives(trip.id)).toMatchObject({ pages: 0, media: 2 });
          expect((await call("Camille", `${L}/folders/${trip.id}/restore`, {})).status).toBe(200);
          expect(await shown(trip.id)).toEqual(photos);
          expect(await refs("Camille")).not.toContain(`trip-${who}-${where}`);
        }
      });
    }

    it("keeps the photos of a project whose files are private, and leaves them private", async () => {
      const secret = lib.createFolder(owner, { name: "Famille" });
      const photo = await send(secret.id);
      file("page", "family-page", "Notes", secret.id);
      const set = await people.Camille!.post(`/id/projects/${secret.id}/members/files`, { private: "1" });
      expect(set.status).toBeLessThan(400);
      expect((await call("Camille", `${L}/folders/${secret.id}`, { contents: true }, "DELETE")).status).toBe(200);
      expect((await call("Camille", `${L}/deleted/empty`, { ids: [secret.id] })).body.kept).toEqual([secret.id]);
      expect((await call("Camille", `${L}/folders/${secret.id}/restore`, {})).status).toBe(200);
      expect(await shown(secret.id)).toEqual([photo]);
      expect(count("project_files_private", "project_id = ?", secret.id)).toBe(1);
    });
  });
});
