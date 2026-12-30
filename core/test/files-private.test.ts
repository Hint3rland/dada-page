import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ArtifactServerBridge } from "../src/artifact-server.ts";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { Library } from "../src/library.ts";
import { LogMailer } from "../src/mail.ts";
import { joinSignatures, MediaAccess, mediaKeySecret, writeKeys } from "../src/media-access.ts";
import { REFUSED_PER_MINUTE } from "../src/media-routes.ts";
import { Browser, connectAgent, fakeBridge, signInWithCode } from "./helpers.ts";

/**
 * A project whose files are private. Camille owns the team, Nora is a member outside the private project
 * "Famille", Léa is a guest added to it.
 */
const PORT = 4983;
const base = `http://localhost:${PORT}`;
const RESOURCE = `${base}/connect/mcp`;
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
type Json = Record<string, any>;

describe("private files of a project", () => {
  const store = new Store(":memory:");
  const lib = new Library(store.db);
  const mailer = new LogMailer();
  const team = store.createWorkspace("Studio Nord", "selfhost");
  const camille = store.createUser("camille@studio.test", "Camille");
  const nora = store.createUser("nora@studio.test", "Nora");
  const lea = store.createUser("lea@client.test", "Léa");
  const owner = { userId: camille.id, workspaceId: team.id, role: "owner" as const };
  const browsers: Record<string, Browser> = {};
  let server: Server;
  let agentToken = "";
  let family = "";
  let open = "";
  /** The photo filed in the project, and one only a page of the project shows (add_file). */
  let photo = "";
  let onPage = "";
  let access: MediaAccess;

  const call = async (who: string, path: string, body?: unknown, method = body === undefined ? "GET" : "POST"): Promise<{ status: number; body: Json; text: string }> => {
    const r = await fetch(`${base}${path}`, {
      method,
      headers: { "x-dada-internal-secret": "s3cret", ...(who ? { "x-dada-user": who } : {}), "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await r.text();
    return { status: r.status, text, body: text.startsWith("{") ? (JSON.parse(text) as Json) : {} };
  };
  const anyone = (url: string, headers: Record<string, string> = {}) => fetch(url.startsWith("http") ? url : `${base}${url}`, { redirect: "manual", headers });
  const as = async (name: string, url: string) => (await browsers[name]!.get(new URL(url, base).pathname)).status;
  const idOf = (url: string) => /med_[a-f0-9]{32}/.exec(url)![0];
  const setPrivate = (on: boolean) => browsers.camille!.post(`/id/projects/${family}/members/files`, { private: on ? "1" : "0" });

  beforeAll(async () => {
    store.addMember(team.id, camille.id, "owner");
    store.addMember(team.id, nora.id, "member");
    store.addMember(team.id, lea.id, "guest");
    family = lib.createFolder(owner, { name: "Famille" }).id;
    open = lib.createFolder(owner, { name: "Ouvert" }).id;
    lib.access.setOpen(family, false);
    lib.access.setMember(family, lea.id, "viewer", camille.id);
    lib.upsertItem(owner, { kind: "page", ref: "art_family", title: "Arbre", folderId: family });
    lib.upsertItem(owner, { kind: "page", ref: "art_open", title: "Autre", folderId: open });
    const config = loadConfig({ DADA_PUBLIC_URL: base, DADA_DATA_DIR: ":memory:", DADA_INTERNAL_SECRET: "s3cret", CONNECTOR_RESOURCE_URL: RESOURCE });
    const { app } = await createApp(config, store, { mailer, bridge: fakeBridge() as unknown as ArtifactServerBridge, social: [] });
    await new Promise<void>((done) => (server = app.listen(PORT, () => done())));
    access = new MediaAccess(store.db, lib, mediaKeySecret(store));
    for (const u of [camille, nora, lea]) {
      const b = (browsers[u.email.split("@")[0]!] = new Browser(() => base));
      await signInWithCode(b, mailer, u.email);
    }
    agentToken = await connectAgent(base, browsers.lea!, RESOURCE, "Aide de Léa");

    const add = async (name: string) => (await call(camille.email, "/id/api/media/files", { name, data_base64: PNG })).body.url as string;
    photo = await add("photo (1).png");
    onPage = await add("arbre.png");
    expect((await call(camille.email, "/id/api/mediatheque/items", { file_id: idOf(photo), folder_id: family })).status).toBe(201);
    // The other one is only shown by a page of the project, as the indexer records it.
    const item = (await call(camille.email, "/id/api/mediatheque/items", { file_id: idOf(onPage) })).body;
    store.db.prepare("INSERT INTO mediatheque_uses (item_id, workspace_id, src_kind, src_ref, seen_at) VALUES (?, ?, 'page', 'art_family', '')").run(item.id, team.id);
  });
  afterAll(() => void server?.close());

  it("leaves files open by their address as long as nobody asks otherwise", async () => {
    expect((await anyone(photo)).status).toBe(200);
    expect((await call("", "/id/internal/media/keys", { page: "art_family", ids: [idOf(photo)] })).body).toEqual({ keys: {} });
  });

  it("only lets a person who may change the project's settings close them", async () => {
    expect((await browsers.lea!.post(`/id/projects/${family}/members/files`, { private: "1" })).status).toBe(403);
    const byAgent = await fetch(`${base}/id/api/projects/${family}/members`, { method: "POST", headers: { authorization: `Bearer ${agentToken}`, "content-type": "application/json" }, body: JSON.stringify({ files_private: false }) });
    expect(byAgent.status).toBe(403);
    expect(await (await browsers.camille!.get(`/id/projects/${family}/members`)).text()).toContain("ouvre sans connexion");
    expect((await setPrivate(true)).status).toBe(302);
    expect((await call(camille.email, `/id/api/projects/${family}/members`)).body.files_private).toBe(true);
    expect(await (await browsers.camille!.get(`/id/projects/${family}/members`)).text()).toContain("demande de se connecter");
  });

  it("then opens a file for the people of the project only", async () => {
    for (const url of [photo, onPage]) {
      expect((await anyone(url)).status).toBe(401);
      expect(await as("camille", url)).toBe(200);
      expect(await as("lea", url)).toBe(200);
      expect(await as("nora", url)).toBe(404);
    }
    const own = await browsers.lea!.get(new URL(photo).pathname);
    expect(own.headers.get("cache-control")).toBe("private, no-cache");
    expect(own.headers.get("access-control-allow-origin")).toBeNull();
    // Someone who follows the link is sent to sign in, then back to the file.
    const visit = await anyone(photo, { "sec-fetch-dest": "document" });
    expect(visit.status).toBe(302);
    expect(visit.headers.get("location")).toBe(`${base}/id/login?next=${encodeURIComponent(new URL(photo).pathname)}`);
  });

  it("gives keys that open one file, for a while", async () => {
    const id = idOf(photo);
    const { keys } = (await call(lea.email, "/id/api/media/keys", { ids: [id, idOf(onPage)] })).body as { keys: Record<string, string> };
    expect(Object.keys(keys)).toHaveLength(2);
    const keyed = writeKeys(photo, keys);
    const r = await anyone(keyed);
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("private, max-age=21600");
    expect((await anyone(photo.replace(id, `${id}~${keys[idOf(onPage)]}`))).status).toBe(401);
    expect((await anyone(keyed.replace(/.(?=\/photo)/, (c) => (c === "A" ? "B" : "A")))).status).toBe(401);
    expect((await call(nora.email, "/id/api/media/keys", { ids: [id] })).body.keys).toEqual({});
    const now = Date.now();
    expect(access.validKey(id, access.key(id, now), now + 6 * 3600_000 - 1)).toBe(true);
    expect(access.validKey(id, access.key(id, now), now + 12 * 3600_000 + 1)).toBe(false);
  });

  it("shows them on the pages of the project, public or not, and not on another project's", async () => {
    const ids = [idOf(photo), idOf(onPage)];
    expect(Object.keys((await call("", "/id/internal/media/keys", { page: "art_family", ids })).body.keys)).toHaveLength(2);
    expect((await call("", "/id/internal/media/keys", { page: "art_open", ids })).body.keys).toEqual({});
    // A page of an open project that shows the file gives nobody a right on it.
    const item = store.db.prepare("SELECT id FROM mediatheque_items WHERE source_file = ?").get(idOf(onPage)) as { id: string };
    store.db.prepare("INSERT INTO mediatheque_uses (item_id, workspace_id, src_kind, src_ref, seen_at) VALUES (?, ?, 'page', 'art_open', '')").run(item.id, team.id);
    expect(await as("nora", onPage)).toBe(404);
    expect((await call("", "/id/internal/media/keys", { page: "art_open", ids })).body.keys).toEqual({});
    const noSecret = await fetch(`${base}/id/internal/media/keys`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ page: "art_family", ids }) });
    expect(noSecret.status).toBe(401);
  });

  it("gives an agent addresses that open, and a page's shared data too, without keeping the keys", async () => {
    const r = await fetch(`${base}/id/api/mediatheque/items?folder=${family}`, { headers: { authorization: `Bearer ${agentToken}` } });
    const url = ((await r.json()) as Json).items[0].preview_url ?? ((await (await fetch(`${base}/id/api/media/${idOf(photo)}`, { headers: { authorization: `Bearer ${agentToken}` } })).json()) as Json).url;
    expect(url).toContain("~");
    expect((await anyone(url)).status).toBe(200);

    await call(camille.email, "/id/api/live/pages/art_family/data", { key: "photos", value: [url] }, "PUT");
    const row = store.db.prepare("SELECT value FROM live_data WHERE key = 'photos'").get() as { value: string };
    expect(row.value).not.toContain("~");
    const read = (await call(lea.email, "/id/api/live/pages/art_family/data")).body.items[0].value[0] as string;
    expect((await anyone(read)).status).toBe(200);
  });

  it("shows the real page of a deck to confirm, with a private photo on it", async () => {
    const deck = (title: string) => JSON.stringify({ title: "Point", slides: [{ id: "a", layout: "image", title, image: photo }] });
    lib.upsertItem(owner, { kind: "deck", ref: "dck_family", title: "Point", folderId: family });
    await call(camille.email, "/id/api/versions", { kind: "deck", ref: "dck_family", title: "Point", content: deck("Avant") });
    const { proposal } = (await call(camille.email, "/id/api/proposals", { kind: "deck", ref: "dck_family", content: deck("Après"), render: `<p>Vraies slides</p><img src="${photo}">` })).body;
    const shown = await (await browsers.camille!.get(`/id/proposals/${proposal.id}`)).text();
    expect(shown).toContain("Vraies slides");
    expect(shown).toContain(`${idOf(photo)}~`);
    await browsers.camille!.post(`/id/proposals/${proposal.id}/refuse`, {});
  });

  it("puts private files in a .zip only with the key of each one, or the session of a person who sees them", async () => {
    const [a, b] = [idOf(photo), idOf(onPage)];
    const [until, signA] = access.key(a).split(".") as [string, string];
    const signB = access.key(b).split(".")[1]!;
    const short = (id: string) => id.slice(4);
    const zip = (f: string, k = "") => `/id/media/zip/Photos.zip?f=${f}${k ? `&k=${k}` : ""}`;
    const both = `${until}.${joinSignatures([signA, signB])}`;
    expect((await anyone(zip(`${short(a)}~0,${short(b)}~0`, both))).status).toBe(200);
    expect((await anyone(zip(`${short(a)}~0,${short(b)}~1`, `${until}.${signA},${until}.${signB}`))).status).toBe(200);
    for (const bad of [
      zip(`${short(a)},${short(b)}`),
      zip(`${short(a)}~0,${short(b)}~0`, `${until}.${signA}`),
      zip(`${short(a)}~0,${short(b)}`, `${until}.${signA}`),
      zip(`${short(a)}~0,${short(a)}~0`, `${until}.${"A".repeat(22)}`),
      zip(`${short(a)}~0`, `zzzzzzzz.${signA}`),
      zip(`${short(a)}~0,${short(b)}~0`, "constructor"),
    ])
      expect((await anyone(bad)).status, bad).toBe(401);
    expect(access.openedByJoined(new Map([[a, 0]]), [access.key(a, Date.now() - 24 * 3600_000)]).size).toBe(0);
    const plain = zip(`${short(a)},${short(b)}`);
    expect((await browsers.lea!.get(plain)).status).toBe(200);
    expect((await browsers.nora!.get(plain)).status).toBe(404);
  });

  it("gives a Doc shared by link the keys of its own project's files, and no other", () => {
    const notes = lib.upsertItem(owner, { kind: "write", ref: "doc_family", title: "Notes", folderId: family });
    const others = lib.upsertItem(owner, { kind: "write", ref: "doc_open", title: "Autres notes", folderId: open });
    expect(access.sealForLink(notes, `<img src="${photo}">`)).toContain(`${idOf(photo)}~`);
    expect(access.sealForLink(others, `<img src="${photo}">`)).toBe(`<img src="${photo}">`);
  });

  describe("when its address is pasted in another private project", () => {
    let trip = "";
    const noraIn = () => ({ userId: nora.id, workspaceId: team.id, role: "member" as const });
    const use = (file: string, kind: string, ref: string) => {
      const item = store.db.prepare("SELECT id FROM mediatheque_items WHERE source_file = ?").get(idOf(file)) as { id: string };
      store.db.prepare("INSERT INTO mediatheque_uses (item_id, workspace_id, src_kind, src_ref, seen_at) VALUES (?, ?, ?, ?, '')").run(item.id, team.id, kind, ref);
    };
    beforeAll(() => {
      trip = lib.createFolder(owner, { name: "Voyage" }).id;
      lib.access.setOpen(trip, false);
      lib.access.setMember(trip, nora.id, "editor", camille.id);
      lib.access.setFilesPrivate(trip, true);
      for (const [kind, ref] of [["page", "art_trip"], ["deck", "deck_trip"], ["write", "doc_trip"]] as const) {
        lib.upsertItem(owner, { kind, ref, title: ref, folderId: trip });
        for (const file of [photo, onPage]) use(file, kind, ref);
      }
    });

    it("stays closed there: page, deck, Doc by link, gallery and .zip", async () => {
      const ids = [idOf(photo), idOf(onPage)];
      for (const page of ["art_trip", "deck_trip"]) expect((await call("", "/id/internal/media/keys", { page, ids })).body, page).toEqual({ keys: {} });
      expect(access.sealForLink(lib.itemByRef(team.id, "write", "doc_trip")!, photo)).toBe(photo);
      expect((await call(nora.email, "/id/api/media/keys", { ids })).body).toEqual({ keys: {} });
      const gallery = ids.map((id) => `<a class="dg-dl" href="${base}/id/media/${id}/x.png?download=1">`).join("");
      expect(access.sealFor(noraIn(), gallery)).toBe(gallery);
      for (const url of [photo, onPage]) expect(await as("nora", url)).toBe(404);
      const zip = `/id/media/zip/x.zip?f=${ids.map((id) => id.slice(4)).join(",")}`;
      expect((await anyone(zip)).status).toBe(401);
      expect((await browsers.nora!.get(zip)).status).toBe(404);
      // Its own project still shows it.
      expect(Object.keys((await call("", "/id/internal/media/keys", { page: "art_family", ids })).body.keys).sort()).toEqual([...ids].sort());
    });

    it("cannot be filed there by someone who does not see it", async () => {
      const db = store.db;
      const item = db.prepare("SELECT id FROM mediatheque_items WHERE source_file = ?").get(idOf(photo)) as { id: string };
      db.prepare("UPDATE mediatheque_items SET deleted = 1 WHERE id = ?").run(item.id);
      expect((await call(nora.email, "/id/api/mediatheque/items", { file_id: idOf(photo), folder_id: trip })).status).toBe(404);
      db.prepare("UPDATE mediatheque_items SET deleted = 0 WHERE id = ?").run(item.id);
      const unfiled = db.prepare("SELECT id FROM mediatheque_items WHERE source_file = ?").get(idOf(onPage)) as { id: string };
      expect((await call(nora.email, `/id/api/mediatheque/items/${unfiled.id}`, { folder_id: trip }, "PATCH")).status).toBe(404);
      expect(await as("nora", onPage)).toBe(404);
    });

    it("follows the page it was found in, when that page moves", async () => {
      const found = (await call(camille.email, "/id/api/media/files", { name: "carte.png", data_base64: PNG })).body.url as string;
      lib.upsertItem(owner, { kind: "page", ref: "art_map", title: "Carte", folderId: family });
      const made = (await call(camille.email, "/id/api/mediatheque/items", { file_id: idOf(found), folder_id: family })).body;
      store.db.prepare("UPDATE mediatheque_items SET source_kind = 'page', found_kind = 'page', found_ref = 'art_map' WHERE id = ?").run(made.id);
      expect(await as("nora", found)).toBe(404);
      lib.updateItem(owner, lib.itemByRef(team.id, "page", "art_map")!.id, { folderId: trip });
      expect(await as("nora", found)).toBe(200);
      expect(access.keysForPage("art_map", [idOf(found)])).toHaveProperty(idOf(found));
    });
  });

  it("saves a private file with its key and ?download=1", async () => {
    const r = await anyone(`${photo.replace(idOf(photo), `${idOf(photo)}~${access.key(idOf(photo))}`)}?download=1`);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-disposition")).toContain("attachment");
  });

  it("slows down an address that is refused again and again, and never one that opens files", async () => {
    const keyed = photo.replace(idOf(photo), `${idOf(photo)}~${access.key(idOf(photo))}`);
    const from = async (ip: string, url: string) => {
      const r = await fetch(new URL(new URL(url, base).pathname, base), { headers: { "x-forwarded-for": ip } });
      await r.arrayBuffer();
      return r.status;
    };
    const many = async (ip: string, url: string) => {
      const seen = new Set<number>();
      for (let i = 0; i < REFUSED_PER_MINUTE + 50; i += 50) for (const s of await Promise.all(Array.from({ length: 50 }, () => from(ip, url)))) seen.add(s);
      return [...seen].sort();
    };
    expect(await many("192.0.2.1", photo)).toEqual([401, 429]);
    expect(await many("192.0.2.2", keyed)).toEqual([200]);
  }, 30_000);

  it("opens again with the plain address when the setting is taken off", async () => {
    const keyed = photo.replace(idOf(photo), `${idOf(photo)}~${access.key(idOf(photo))}`);
    await setPrivate(false);
    expect((await anyone(photo)).status).toBe(200);
    expect((await anyone(keyed)).status).toBe(200);
  });

  it("writes keys whatever the way the address is written, and takes old ones out", () => {
    const id = `med_${"a".repeat(32)}`;
    const key = "abc.0123456789012345678901";
    expect(writeKeys(`"/id/media/${id}/x (1).png" "\\/id\\/media\\/${id}\\/y.png"`, { [id]: key })).toBe(`"/id/media/${id}~${key}/x (1).png" "\\/id\\/media\\/${id}~${key}\\/y.png"`);
    expect(writeKeys(`/id/media/${id}~${key}/x.png`, {})).toBe(`/id/media/${id}/x.png`);
  });
});
