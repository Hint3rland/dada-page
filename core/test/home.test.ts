import type { ArtifactServerBridge } from "../src/artifact-server.ts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { Library } from "../src/library.ts";
import { LogMailer } from "../src/mail.ts";
import { Browser, fakeBridge, listen, signInWithCode } from "./helpers.ts";

/** The app is the only home: core has no home page and no menu of its own. */
describe("home and older addresses", () => {
  let base = "";
  const closers: (() => void)[] = [];
  const store = new Store(":memory:");
  const lib = new Library(store.db);
  const camille = new Browser(() => base);
  const sam = new Browser(() => base);
  const ws = store.createWorkspace("Studio Nord", "selfhost");
  const camilleId = store.createUser("camille@studio.test", "Camille").id;
  const samId = store.createUser("sam@studio.test", "Sam").id;
  store.addMember(ws.id, camilleId, "owner");
  store.addMember(ws.id, samId, "member");
  const viewer = { userId: camilleId, workspaceId: ws.id, role: "owner" as const };
  const folder = lib.ensurePath(viewer, "Nuit Blanche/Repérages");
  const project = lib.folder(folder.parent_id!)!;
  const doc = lib.upsertItem(viewer, { kind: "write", ref: "d1", title: "Notes", url: "/id/write/d/d1", folderId: folder.id });

  beforeAll(async () => {
    const mailer = new LogMailer();
    const config = loadConfig({ DADA_PUBLIC_URL: "http://127.0.0.1", DADA_DATA_DIR: ":memory:", DADA_INTERNAL_SECRET: "s" });
    const { app } = await createApp(config, store, { mailer, social: [], bridge: fakeBridge() as unknown as ArtifactServerBridge });
    const server = await listen(app);
    base = server.url;
    closers.push(server.close);
    await signInWithCode(camille, mailer, "camille@studio.test");
    await signInWithCode(sam, mailer, "sam@studio.test");
  });
  afterAll(() => closers.forEach((c) => c()));

  const to = async (b: Browser, path: string) => (await b.get(path)).headers.get("location");
  const tab = async (path: string) =>
    (await fetch(`${base}${path}`, { redirect: "manual", headers: { cookie: camille.cookie, "sec-fetch-dest": "document" } })).headers.get("location");

  it("opens the app from /id, once signed in", async () => {
    expect(await to(new Browser(() => base), "/id")).toBe("/id/login?next=%2Fid");
    expect(await to(camille, "/id")).toBe("/");
    expect(await to(camille, `/id/switch/${ws.id}`)).toBe("/id");
  });

  it("sends the old library addresses to the same place in the app", async () => {
    expect(await to(camille, "/id/library")).toBe("/");
    expect(await to(camille, `/id/library/f/${folder.id}`)).toBe(`/review?folder=${folder.id}`);
    expect(await to(camille, `/id/library/i/${doc.id}`)).toBe("/id/write/d/d1");
    expect((await camille.get("/id/library/f/fld_nope")).status).toBe(404);
  });

  it("opens every page of the old grid in its place in the app", async () => {
    for (const s of ["team", "transfers", "reports", "usage", "support", "updates"]) expect(await tab(`/id/${s}`)).toBe(`/review/settings/${s}`);
    expect(await tab("/id/connect")).toBe("/review/settings/mcp");
    expect(await tab("/id/hub/settings")).toBe("/review/settings/account");
    for (const p of ["/id/projects", "/id/inbox", "/id/transfer/import", "/id/transfer/in/tri_1", `/id/transfer/send/${folder.id}`, `/id/folders/${folder.id}`, "/id/skills/team/edit"]) expect(await tab(p)).toBe(`/review/projets?p=${encodeURIComponent(p)}`);
  });

  it("draws no menu on a page opened alone, only the way to the app", async () => {
    const html = await (await camille.get("/id/team")).text();
    expect(html).toContain(`<header class="top"><a class="brand" href="/">`);
    expect(html).toContain(`<nav><a href="/">Ouvrir Dada Page</a></nav>`);
    expect(html).not.toContain("Se déconnecter");
  });

  it("keeps a folder's description and access, for the people who may change them", async () => {
    expect(await (await camille.get(`/id/folders/${folder.id}`)).text()).toContain("Seulement les personnes cochées");
    // A project's people are in its Membres page.
    expect(await (await camille.get(`/id/folders/${project.id}`)).text()).toContain(`/id/projects/${project.id}/members`);
    const saved = await camille.post(`/id/folders/${folder.id}?embed=1`, { description: "Lieux à visiter", restricted: "1" });
    expect(saved.headers.get("location")).toBe(`/id/folders/${folder.id}?saved=1&embed=1`);
    expect(lib.folder(folder.id)).toMatchObject({ description: "Lieux à visiter", restricted: 1 });
    expect((await sam.get(`/id/folders/${folder.id}`)).status).toBe(404);
    await camille.post(`/id/folders/${folder.id}`, { restricted: "1", members: samId });
    expect(lib.accessOf(folder.id).sort()).toEqual([camilleId, samId].sort());
    expect((await sam.get(`/id/folders/${folder.id}`)).status).toBe(200);
    // Sam sees it, but only its creator and the project's leads change who does.
    expect((await sam.post(`/id/folders/${folder.id}`, { restricted: "0" })).status).toBe(403);
    expect(lib.folder(folder.id)!.restricted).toBe(1);
  });
});
