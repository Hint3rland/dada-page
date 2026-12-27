import type { AddressInfo } from "node:net";
import { importJWK, SignJWT, type JWK } from "jose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { Library, type Viewer } from "../src/library.ts";

function setup() {
  const store = new Store(":memory:");
  const ws = store.createWorkspace("Studio", "selfhost");
  const owner = store.createUser("owner@example.com", "Owner", "owner-password");
  const lea = store.createUser("lea@example.com", "Léa", "lea-password-1");
  const sam = store.createUser("sam@example.com", "Sam", "sam-password-1");
  store.addMember(ws.id, owner.id, "owner");
  store.addMember(ws.id, lea.id, "member");
  store.addMember(ws.id, sam.id, "member");
  const lib = new Library(store.db);
  const as = (userId: string, role: Viewer["role"] = "member"): Viewer => ({ userId, workspaceId: ws.id, role });
  return { store, ws, lib, owner: as(owner.id, "owner"), lea: as(lea.id), sam: as(sam.id) };
}

describe("library", () => {
  it("nests folders in projects and finds them by path", () => {
    const { lib, lea } = setup();
    const scouting = lib.ensurePath(lea, "Nuit Blanche/Repérages/Paris 11e");
    expect(lib.pathOf(scouting.id).map((f) => f.name)).toEqual(["Nuit Blanche", "Repérages", "Paris 11e"]);
    expect(lib.folderByPath(lea, "nuit blanche / repérages")?.name).toBe("Repérages");
    // Same path again reuses the folders.
    expect(lib.ensurePath(lea, "Nuit Blanche/Repérages/Paris 11e").id).toBe(scouting.id);
    expect(lib.tree(lea).folders).toHaveLength(3);
  });

  it("records items once per kind and ref, and moves them", () => {
    const { lib, lea } = setup();
    const f = lib.ensurePath(lea, "Nuit Blanche/Écriture");
    const a = lib.upsertItem(lea, { kind: "write", ref: "doc-1", title: "Note d'intention", url: "/write/d/doc-1" });
    expect(a.folder_id).toBeNull();
    const b = lib.upsertItem(lea, { kind: "write", ref: "doc-1", title: "Note d'intention v2", folderId: f.id });
    expect(b.id).toBe(a.id);
    expect(b.folder_id).toBe(f.id);
    expect(b.url).toBe("/write/d/doc-1");
    expect(lib.updateItem(lea, a.id, { folderId: null }).folder_id).toBeNull();
    expect(() => lib.upsertItem(lea, { kind: "video", ref: "x", title: "x" })).toThrow(/kind/);
    expect(() => lib.upsertItem(lea, { kind: "page", ref: "x", title: "x", url: "javascript:alert(1)" })).toThrow(/url/);
  });

  it("refuses to put a folder inside itself and deletes only empty folders", () => {
    const { lib, lea } = setup();
    const top = lib.ensurePath(lea, "A");
    const child = lib.ensurePath(lea, "A/B");
    expect(() => lib.updateFolder(lea, top.id, { parentId: child.id })).toThrow(/itself/);
    expect(() => lib.deleteFolder(lea, top.id)).toThrow(/not empty/);
    lib.deleteFolder(lea, child.id);
    lib.deleteFolder(lea, top.id);
    expect(lib.tree(lea).folders).toHaveLength(0);
  });

  it("puts a full folder in the trash for everybody, and brings it back as it was", () => {
    const { lib, owner, lea, sam } = setup();
    const film = lib.ensurePath(lea, "Nuit Blanche");
    const scenes = lib.ensurePath(lea, "Nuit Blanche/Scènes");
    const deep = lib.ensurePath(lea, "Nuit Blanche/Scènes/Plan 12");
    const page = lib.upsertItem(lea, { kind: "page", ref: "art_1", title: "Découpage", folderId: deep.id });
    lib.saveSet(lea, deep.id, [{ item_id: page.id }]);
    expect(() => lib.deleteFolder(sam, scenes.id)).toThrow(/not empty/);
    lib.deleteFolder(sam, scenes.id, { contents: true });
    for (const who of [owner, lea, sam]) {
      expect(lib.tree(who).folders.map((f) => f.name)).toEqual(["Nuit Blanche"]);
      expect(lib.tree(who).items).toHaveLength(0);
      expect(lib.canSeeFolder(who, deep.id)).toBe(false);
      expect([...lib.rightsOn(who, "art_1").rights]).toEqual([]);
    }
    // The name is free again, and the new folder is not the one in the trash.
    const again = lib.ensurePath(lea, "Nuit Blanche/Scènes");
    expect(again.id).not.toBe(scenes.id);
    expect(lib.ensurePath(lea, "Nuit Blanche/Scènes").id).toBe(again.id);
    lib.deleteFolder(lea, again.id);
    // A project's trash waits while the project itself is in the trash.
    expect(() => lib.deleteFolder(sam, film.id, { contents: true })).toThrow(/settings/);
    lib.deleteFolder(lea, film.id, { contents: true });
    expect(lib.deletedFolders(lea).map((f) => f.id)).toEqual([film.id]);
    expect(lib.deletedFolders(sam)).toEqual([]);
    expect(() => lib.restoreFolder(sam, film.id)).toThrow(/not found/i);
    lib.restoreFolder(owner, film.id);
    lib.restoreFolder(sam, scenes.id);
    expect(lib.resolve(sam, page.id)?.path).toEqual(["Nuit Blanche", "Scènes", "Plan 12"]);
    expect(lib.setOf(lea, deep.id)?.tabs).toHaveLength(1);
    expect(lib.rightsOn(sam, "art_1").rights.has("edit")).toBe(true);
  });

  it("does not delete, nor show in the trash, a restricted folder the person cannot see", () => {
    const { lib, lea, sam } = setup();
    const scenes = lib.ensurePath(lea, "Nuit Blanche/Scènes");
    const secret = lib.ensurePath(lea, "Nuit Blanche/Scènes/Contrats");
    lib.setAccess(lea, secret.id, { restricted: true, userIds: [] });
    expect(() => lib.deleteFolder(sam, scenes.id, { contents: true })).toThrow(/restricted/);
    lib.deleteFolder(lea, secret.id);
    expect(lib.deletedFolders(sam)).toEqual([]);
    expect(lib.deletedFolders(lea).map((f) => f.id)).toEqual([secret.id]);
  });

  it("keeps favourites for one person only", () => {
    const { lib, lea, sam } = setup();
    const film = lib.ensurePath(lea, "Nuit Blanche");
    const folder = lib.ensurePath(lea, "Nuit Blanche/Scènes");
    lib.setFavorite(lea, film.id, true);
    lib.setFavorite(lea, film.id, true);
    lib.setFavorite(lea, folder.id, true);
    expect([...lib.favorites(lea)].sort()).toEqual([film.id, folder.id].sort());
    expect(lib.favorites(sam).size).toBe(0);
    lib.setFavorite(lea, film.id, false);
    expect([...lib.favorites(lea)]).toEqual([folder.id]);
    lib.setAccess(lea, folder.id, { restricted: true, userIds: [] });
    expect(() => lib.setFavorite(sam, folder.id, true)).toThrow(/not found/i);
  });

  it("hides a restricted folder, what is below it and its items", () => {
    const { lib, owner, lea, sam } = setup();
    const prod = lib.ensurePath(lea, "Nuit Blanche/Production");
    const deep = lib.ensurePath(lea, "Nuit Blanche/Production/Contrats");
    const budget = lib.upsertItem(lea, { kind: "sheet", ref: "s1", title: "Budget", folderId: deep.id });
    lib.setAccess(lea, prod.id, { restricted: true, userIds: [] });
    expect(lib.tree(sam).folders.map((f) => f.name)).toEqual(["Nuit Blanche"]);
    expect(lib.tree(sam).items).toHaveLength(0);
    expect(lib.resolve(sam, budget.id)).toBeNull();
    expect(lib.search(sam, "budget")).toHaveLength(0);
    expect(lib.tree(lea).items).toHaveLength(1); // creator keeps access
    expect(lib.tree(owner).folders).toHaveLength(3); // owners see everything
    expect(() => lib.setAccess(sam, prod.id, { restricted: false, userIds: [] })).toThrow(/not found/i);
    lib.setAccess(lea, prod.id, { restricted: true, userIds: [sam.userId] });
    expect(lib.resolve(sam, budget.id)?.path).toEqual(["Nuit Blanche", "Production", "Contrats"]);
  });

  it("searches names without accents and keeps links both ways", () => {
    const { lib, lea, sam } = setup();
    const s2 = lib.ensurePath(lea, "Saison 2");
    const scouting = lib.ensurePath(lea, "Nuit Blanche/Repérages");
    const note = lib.upsertItem(lea, { kind: "write", ref: "d1", title: "Note d'intention", folderId: scouting.parent_id });
    const results = lib.search(lea, "repe");
    expect(results[0]).toMatchObject({ id: scouting.id, kind: "folder", path: ["Nuit Blanche"], url: `/id/library/f/${scouting.id}` });
    expect(lib.search(lea, "saison")[0]).toMatchObject({ kind: "project" });
    expect(lib.setLinks(lea, note.id, [s2.id, scouting.id, "missing", note.id])).toEqual([s2.id, scouting.id]);
    expect(lib.backlinks(sam, s2.id).map((e) => e.title)).toEqual(["Note d'intention"]);
    expect(lib.outlinks(lea, note.id)).toHaveLength(2);
    lib.setLinks(lea, note.id, [s2.id]);
    expect(lib.backlinks(lea, scouting.id)).toHaveLength(0);
  });
});

describe("sets", () => {
  it("ties pages of any kind into a set, in order, with short labels", () => {
    const { lib, lea } = setup();
    const set = lib.ensurePath(lea, "Film Nord/Scènes/Découpage");
    const reader = lib.upsertItem(lea, { kind: "page", ref: "art_reader", title: "Lecteur du film", url: "https://pages.example/review?artifact=art_reader&project=p&version=v1&view=focus", folderId: set.id });
    const doc = lib.upsertItem(lea, { kind: "write", ref: "doc_1", title: "Le parti pris (V2)", url: "/id/write/d/doc_1", folderId: set.id });
    const sheet = lib.upsertItem(lea, { kind: "sheet", ref: "sht_1", title: "Plans", url: "/id/sheet/sht_1", folderId: set.id });
    expect(lib.setForPage(lea, { ref: "doc_1" })).toBeNull();
    const saved = lib.saveSet(lea, set.id, [{ item_id: reader.id, label: "Lecteur" }, { item_id: doc.id, label: "Le parti pris" }, { item_id: sheet.id }]);
    expect(saved?.tabs.map((t) => t.label)).toEqual(["Lecteur", "Le parti pris", "Plans"]);
    expect(saved?.project?.title).toBe("Film Nord");
    // A page opens at its newest version, not the one its link was made for.
    expect(saved?.tabs[0]!.url).toBe("https://pages.example/review?artifact=art_reader&project=p&view=focus");
    const forDoc = lib.setForPage(lea, { ref: "doc_1", kind: "write" });
    expect(forDoc?.current).toBe(doc.id);
    expect(forDoc?.folder.title).toBe("Découpage");
    expect(lib.setForPage(lea, { ref: "sht_1" })?.current).toBe(sheet.id);
    expect(lib.setFolders(lea)).toEqual([set.id]);
    // Turning it off leaves the pages where they are.
    expect(lib.saveSet(lea, set.id, [])).toBeNull();
    expect(lib.setForPage(lea, { ref: "doc_1" })).toBeNull();
    expect(lib.item(doc.id)?.folder_id).toBe(set.id);
  });

  it("keeps a set inside its project and hides tabs a person may not see", () => {
    const { lib, lea, sam } = setup();
    const set = lib.ensurePath(lea, "Film Nord/Découpage");
    const secret = lib.ensurePath(lea, "Film Nord/Découpage/Privé");
    const other = lib.ensurePath(lea, "Autre projet");
    const a = lib.upsertItem(lea, { kind: "page", ref: "a", title: "A", folderId: set.id });
    const b = lib.upsertItem(lea, { kind: "page", ref: "b", title: "B", folderId: secret.id });
    const c = lib.upsertItem(lea, { kind: "page", ref: "c", title: "C", folderId: other.id });
    expect(() => lib.saveSet(lea, set.id, [{ item_id: a.id }, { item_id: c.id }])).toThrow(/another project/);
    lib.saveSet(lea, set.id, [{ item_id: a.id }, { item_id: b.id }]);
    lib.setAccess(lea, secret.id, { restricted: true, userIds: [] });
    expect(lib.setOf(lea, set.id)?.tabs).toHaveLength(2);
    expect(lib.setOf(sam, set.id)?.tabs.map((t) => t.label)).toEqual(["A"]);
    expect(lib.setForPage(sam, { ref: "b" })).toBeNull();
  });

  it("adds a tab from the project or a page just made, and detaches one without moving the page", () => {
    const { lib, lea } = setup();
    const set = lib.ensurePath(lea, "Film Nord/Découpage");
    const notes = lib.ensurePath(lea, "Film Nord/Notes");
    const other = lib.ensurePath(lea, "Autre projet");
    const a = lib.upsertItem(lea, { kind: "page", ref: "a", title: "Lecteur", folderId: set.id });
    const b = lib.upsertItem(lea, { kind: "sheet", ref: "s1", title: "Suivi des plans", folderId: notes.id });
    lib.upsertItem(lea, { kind: "page", ref: "c", title: "Suivi ailleurs", folderId: other.id });
    // Candidates: pages of the same project, not yet tabs.
    expect(lib.setCandidates(lea, set.id, "sui").map((p) => p.title)).toEqual(["Suivi des plans"]);
    expect(lib.addToSet(lea, set.id, { item_id: a.id })?.tabs.map((t) => t.label)).toEqual(["Lecteur"]);
    expect(lib.addToSet(lea, set.id, { item_id: b.id })?.tabs.map((t) => t.label)).toEqual(["Lecteur", "Suivi des plans"]);
    expect(lib.setCandidates(lea, set.id, "")).toEqual([]);
    // A Doc just made in the editor: filed in the set's folder, then added.
    const made = lib.addToSet(lea, set.id, { kind: "write", ref: "doc_9", title: "Le parti pris", url: "/id/write/d/doc_9" });
    expect(made?.tabs.at(-1)).toMatchObject({ label: "Le parti pris", kind: "write", url: "/id/write/d/doc_9" });
    expect(lib.itemByRef(lea.workspaceId, "write", "doc_9")?.folder_id).toBe(set.id);
    // Detach: the tab goes, the page stays in its folder.
    expect(lib.removeFromSet(lea, set.id, b.id)?.tabs.map((t) => t.label)).toEqual(["Lecteur", "Le parti pris"]);
    expect(lib.item(b.id)?.folder_id).toBe(notes.id);
  });

  it("puts the tabs in a new order and keeps their labels and the hidden ones", () => {
    const { lib, lea, sam } = setup();
    const set = lib.ensurePath(lea, "Film Nord/Découpage");
    const secret = lib.ensurePath(lea, "Film Nord/Découpage/Privé");
    const a = lib.upsertItem(lea, { kind: "page", ref: "a", title: "A", folderId: set.id });
    const b = lib.upsertItem(lea, { kind: "page", ref: "b", title: "B", folderId: set.id });
    const c = lib.upsertItem(lea, { kind: "page", ref: "c", title: "C", folderId: secret.id });
    lib.saveSet(lea, set.id, [{ item_id: a.id, label: "Lecteur" }, { item_id: b.id }, { item_id: c.id }]);
    lib.setAccess(lea, secret.id, { restricted: true, userIds: [lea.userId] });
    // Sam sees A and B only, and swaps them: C, hidden from him, stays in the set.
    expect(lib.reorderSet(sam, set.id, [b.id, a.id])?.tabs.map((t) => t.label)).toEqual(["B", "Lecteur"]);
    expect(lib.setOf(lea, set.id)?.tabs.map((t) => t.label)).toEqual(["B", "Lecteur", "C"]);
    expect(lib.reorderSet(lea, set.id, [c.id, "itm_nope"])?.tabs.map((t) => t.label)).toEqual(["C", "B", "Lecteur"]);
  });

  it("finds a page by its pasted link, and brings a page from elsewhere into the set's folder", () => {
    const { lib, lea } = setup();
    const set = lib.ensurePath(lea, "Film Nord/Découpage");
    const other = lib.ensurePath(lea, "Autre projet");
    const a = lib.upsertItem(lea, { kind: "page", ref: "art_aaaa1111", title: "Lecteur", folderId: set.id });
    const loose = lib.upsertItem(lea, { kind: "page", ref: "art_2476459b", title: "Fenêtre à Easton" });
    const far = lib.upsertItem(lea, { kind: "sheet", ref: "sht_far", title: "Budget", folderId: other.id });
    const doc = lib.upsertItem(lea, { kind: "write", ref: "doc_9", title: "Parti pris", folderId: set.id });
    lib.saveSet(lea, set.id, [{ item_id: a.id }]);
    const find = (q: string) => lib.setCandidates(lea, set.id, q);
    expect(find("https://dada.example/artifacts/art_2476459b")).toEqual([{ item_id: loose.id, title: "Fenêtre à Easton", kind: "page", folder: null, move: true }]);
    expect(find("https://dada.example/review?project=p&artifact=art_2476459b&view=focus")[0]?.item_id).toBe(loose.id);
    expect(find("https://dada.example/id/write/d/doc_9")[0]).toMatchObject({ item_id: doc.id, folder: "Découpage" });
    expect(find(`https://dada.example/id/library/go/${far.id}`)[0]).toMatchObject({ item_id: far.id, move: true, folder: "Autre projet" });
    expect(find("https://dada.example/artifacts/art_aaaa1111")[0]).toMatchObject({ in_set: true });
    expect(find("art_2476459b")[0]?.item_id).toBe(loose.id);
    expect(find("https://dada.example/artifacts/art_nope")).toEqual([]);
    // Without « move », a page of another project is still refused; with it, the page comes into the set's folder.
    expect(() => lib.addToSet(lea, set.id, { item_id: far.id })).toThrow(/another project/);
    expect(lib.addToSet(lea, set.id, { item_id: loose.id, move: true })?.tabs.map((t) => t.label)).toEqual(["Lecteur", "Fenêtre à Easton"]);
    expect(lib.item(loose.id)?.folder_id).toBe(set.id);
  });
});

describe("library http", () => {
  const config = loadConfig({ DADA_PUBLIC_URL: "http://localhost:4998", DADA_DATA_DIR: ":memory:", DADA_INTERNAL_SECRET: "s3cret" });
  let base = "";
  let close: () => void;
  const store = new Store(":memory:");

  beforeAll(async () => {
    const ws = store.createWorkspace("Studio", "selfhost");
    const owner = store.createUser("owner@example.com", "Owner", "owner-password");
    store.addMember(ws.id, owner.id, "owner");
    const { app } = await createApp(config, store);
    const server = app.listen(0);
    await new Promise((r) => server.once("listening", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    close = () => server.close();
  });
  afterAll(() => close());

  const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = { "x-dada-internal-secret": "s3cret" }) =>
    fetch(`${base}/id/api/library${path}`, { method, headers: { "content-type": "application/json", ...headers }, body: body ? JSON.stringify(body) : undefined }).then(
      async (r) => ({ status: r.status, body: (await r.json()) as any }),
    );

  it("refuses callers who are not signed in", async () => {
    expect((await call("GET", "/tree", undefined, {})).status).toBe(401);
    expect((await call("GET", "/tree", undefined, { "x-dada-internal-secret": "wrong" })).status).toBe(401);
    expect((await call("GET", "/tree", undefined, { authorization: "Bearer not-a-token" })).status).toBe(401);
  });

  it("creates folders, files an item by path, links and searches", async () => {
    const folder = await call("POST", "/folders", { path: "Nuit Blanche/Repérages" });
    expect(folder.status).toBe(201);
    expect(folder.body).toMatchObject({ kind: "folder", title: "Repérages", path: ["Nuit Blanche"] });
    const page = await call("POST", "/items", { kind: "page", ref: "art_1", title: "Moodboard", url: "https://pages.example.com/a/1", folder: "Nuit Blanche/Repérages" });
    expect(page.body).toMatchObject({ kind: "page", path: ["Nuit Blanche", "Repérages"] });
    const missing = await call("POST", "/items", { kind: "page", ref: "art_2", title: "X", folder: "Nope" });
    expect(missing.status).toBe(404);
    const doc = await call("POST", "/items", { kind: "write", ref: "doc_1", title: "Note" });
    expect((await call("PUT", "/links", { from: doc.body.id, to: [page.body.id] })).body.to).toEqual([page.body.id]);
    expect((await call("GET", `/links?to=${page.body.id}`)).body.links[0].title).toBe("Note");
    expect((await call("GET", "/search?q=mood")).body.results[0].id).toBe(page.body.id);
    const tree = await call("GET", "/tree");
    expect(tree.body.folders).toHaveLength(2);
    expect(tree.body.items).toHaveLength(2);
  });

  it("accepts the person's connector token", async () => {
    const jwks = JSON.parse(store.getSetting("oidc.jwks")!) as { keys: JWK[] };
    const owner = store.userByEmail("owner@example.com")!;
    const sign = (aud: string) =>
      importJWK(jwks.keys[0]!, "RS256").then((key) =>
        new SignJWT({ scope: "mcp" }).setProtectedHeader({ alg: "RS256", kid: jwks.keys[0]!.kid }).setIssuer(config.issuer).setSubject(owner.id).setAudience(aud).setIssuedAt().setExpirationTime("5m").sign(key),
      );
    const good = await call("GET", "/tree", undefined, { authorization: `Bearer ${await sign(config.connectorResource!)}` });
    expect(good.status).toBe(200);
    const wrongAudience = await call("GET", "/tree", undefined, { authorization: `Bearer ${await sign("https://elsewhere.example/mcp")}` });
    expect(wrongAudience.status).toBe(401);
  });

  it("makes a set and tells a page which set it is in", async () => {
    await call("POST", "/folders", { path: "Film Nord/Découpage" });
    const one = await call("POST", "/items", { kind: "page", ref: "art_set_1", title: "Lecteur", folder: "Film Nord/Découpage" });
    const two = await call("POST", "/items", { kind: "write", ref: "doc_set_2", title: "Parti pris", url: "/id/write/d/doc_set_2", folder: "Film Nord/Découpage" });
    const folder = (await call("GET", "/tree")).body.folders.find((f: any) => f.title === "Découpage");
    expect(folder.set).toBe(false);
    expect((await call("PUT", `/folders/${folder.id}/set`, { nope: 1 })).status).toBe(400);
    const put = await call("PUT", `/folders/${folder.id}/set`, { tabs: [{ item_id: one.body.id }, { item_id: two.body.id, label: "Le parti pris" }] });
    expect(put.body.set.tabs.map((t: any) => t.label)).toEqual(["Lecteur", "Le parti pris"]);
    const forPage = await call("GET", "/set-for?ref=doc_set_2&kind=write");
    expect(forPage.body.set).toMatchObject({ current: two.body.id, folder: { title: "Découpage" }, project: { title: "Film Nord" } });
    expect((await call("GET", "/set-for?ref=unknown")).body.set).toBeNull();
    expect((await call("GET", "/tree")).body.folders.find((f: any) => f.id === folder.id).set).toBe(true);
    const script = await fetch(`${base}/id/nav.js`);
    expect(script.headers.get("content-type")).toMatch(/javascript/);
    expect(await script.text()).toContain("set-for");
  });

  it("tells open tab bars when the tabs change, and opens a tab for its person", async () => {
    const folder = (await call("GET", "/tree")).body.folders.find((f: any) => f.title === "Découpage");
    const three = await call("POST", "/items", { kind: "page", ref: "art_set_3", title: "Budget", folder: "Film Nord/Découpage" });
    const stream = await fetch(`${base}/id/api/library/folders/${folder.id}/set/events`, { headers: { "x-dada-internal-secret": "s3cret", accept: "text/event-stream" } });
    expect(stream.headers.get("content-type")).toMatch(/event-stream/);
    const reader = stream.body!.getReader();
    let got = "";
    const until = async (word: string) => {
      while (!got.includes(word)) got += new TextDecoder().decode((await reader.read()).value);
    };
    await until("connected");
    await call("POST", `/folders/${folder.id}/set/tabs`, { item_id: three.body.id });
    await until("event: changed");
    const opened = await call("POST", `/folders/${folder.id}/set/open`, { item_id: three.body.id });
    expect(opened.body).toMatchObject({ ok: true, screens: 1, tab: { label: "Budget" } });
    await until("event: open");
    expect(got).toContain(`"item_id":"${three.body.id}"`);
    expect((await call("POST", `/folders/${folder.id}/set/open`, { item_id: "itm_nope" })).status).toBe(404);
    await reader.cancel();
  });

  it("asks the browser to sign in for the library pages", async () => {
    const res = await fetch(`${base}/id/library`, { redirect: "manual" });
    expect(res.headers.get("location")).toMatch(/^\/id\/login/);
  });
});
