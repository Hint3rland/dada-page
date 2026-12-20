import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { Covers } from "../src/covers.ts";
import { Store } from "../src/db.ts";
import { Library, type Viewer } from "../src/library.ts";

// A 1×1 JPEG.
const JPEG =
  "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=";

function setup() {
  const store = new Store(":memory:");
  const ws = store.createWorkspace("Studio", "selfhost");
  const owner = store.createUser("owner@example.com", "Owner", "owner-password");
  const lea = store.createUser("lea@example.com", "Léa", "lea-password-1");
  const sam = store.createUser("sam@example.com", "Sam", "sam-password-1");
  const gus = store.createUser("gus@example.com", "Gus", "gus-password-1");
  store.addMember(ws.id, owner.id, "owner");
  store.addMember(ws.id, lea.id, "member");
  store.addMember(ws.id, sam.id, "member");
  store.addMember(ws.id, gus.id, "guest");
  const lib = new Library(store.db);
  const covers = new Covers(store.db, lib);
  const as = (userId: string, role: Viewer["role"] = "member"): Viewer => ({ userId, workspaceId: ws.id, role });
  return { lib, covers, owner: as(owner.id, "owner"), lea: as(lea.id), sam: as(sam.id), gus: as(gus.id, "guest") };
}

describe("covers", () => {
  it("keeps a small picture, a text cover or an address, by ref", () => {
    const { covers, lea } = setup();
    const pic = covers.save(lea, "art_1", { kind: "image", version: "ver_1", image: JPEG });
    expect(pic).toMatchObject({ kind: "image", source: "auto", version: "ver_1" });
    expect(pic.url).toMatch(/^\/id\/api\/library\/covers\/art_1\/image\?t=\d+$/);
    expect(covers.image(lea, "art_1")?.mime).toBe("image/jpeg");
    const text = covers.save(lea, "doc_1", { kind: "text", text: { title: "Note", lines: ["Une ligne", "", "Deux"] } });
    expect(text.text).toEqual({ title: "Note", lines: ["Une ligne", "Deux"] });
    const own = covers.save(lea, "art_2", { kind: "video", url: "/api/v1/artifacts/art_2/versions/v/media?path=a.mp4" });
    expect(own.url).toBe("/api/v1/artifacts/art_2/versions/v/media?path=a.mp4");
    expect(Object.keys(covers.list(lea)).sort()).toEqual(["art_1", "art_2", "doc_1"]);
  });

  it("refuses what is not a picture or not https", () => {
    const { covers, lea } = setup();
    expect(() => covers.save(lea, "art_1", { image: "data:image/svg+xml;base64,PHN2Zz4=" })).toThrow(/JPEG, PNG or WebP/);
    expect(() => covers.save(lea, "art_1", { url: "http://example.com/a.jpg" })).toThrow(/https/);
    expect(() => covers.save(lea, "art_1", { url: "javascript:alert(1)" })).toThrow(/https/);
    expect(() => covers.save(lea, "art_1", { url: "/id/../etc" })).toThrow(/https/);
    expect(() => covers.save(lea, "art_1", { kind: "poster", url: "https://x.example/a.jpg" })).toThrow(/kind/);
    expect(() => covers.save(lea, "art_1", {})).toThrow(/Give image/);
    const huge = `data:image/jpeg;base64,${Buffer.alloc(1024 * 1024).toString("base64")}`;
    expect(() => covers.save(lea, "art_1", { image: huge })).toThrow(/too big/);
  });

  it("never lets an automatic cover replace a chosen one", () => {
    const { covers, lea, sam } = setup();
    covers.save(lea, "art_1", { source: "chosen", url: "https://img.example/chosen.jpg" });
    const after = covers.save(sam, "art_1", { source: "auto", version: "ver_9", image: JPEG });
    expect(after).toMatchObject({ source: "chosen", url: "https://img.example/chosen.jpg" });
    covers.remove(lea, "art_1");
    expect(covers.get(lea, "art_1")).toBeNull();
  });

  it("follows the rights of the folder the thing lives in", () => {
    const { lib, covers, owner, lea, sam, gus } = setup();
    const secret = lib.ensurePath(lea, "Projet/Contrats");
    lib.setAccess(lea, secret.id, { restricted: true, userIds: [] });
    lib.upsertItem(lea, { kind: "page", ref: "art_secret", title: "Contrat", folderId: secret.id });
    covers.save(lea, "art_secret", { image: JPEG });
    covers.save(lea, secret.id, { source: "chosen", image: JPEG });
    covers.save(lea, "art_loose", { image: JPEG });
    expect(Object.keys(covers.list(sam))).toEqual(["art_loose"]);
    expect(Object.keys(covers.list(owner)).sort()).toEqual(["art_loose", "art_secret", secret.id].sort());
    expect(covers.image(sam, "art_secret")).toBeNull();
    expect(() => covers.save(sam, "art_secret", { image: JPEG })).toThrow(/not found/i);
    // Guests see nothing outside any project.
    expect(covers.list(gus)).toEqual({});
    expect(() => covers.save(gus, "art_loose", { image: JPEG })).toThrow(/not found/i);
  });
});

describe("covers http", () => {
  const config = loadConfig({ DADA_PUBLIC_URL: "http://localhost:4997", DADA_DATA_DIR: ":memory:", DADA_INTERNAL_SECRET: "s3cret" });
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

  const headers = { "content-type": "application/json", "x-dada-internal-secret": "s3cret" };

  it("saves, lists, serves and forgets a cover", async () => {
    expect((await fetch(`${base}/id/api/library/covers`)).status).toBe(401);
    const put = await fetch(`${base}/id/api/library/covers/art_1`, { method: "PUT", headers, body: JSON.stringify({ kind: "image", source: "chosen", image: JPEG }) });
    expect(put.status).toBe(200);
    const saved = (await put.json()) as { url: string };
    const list = (await (await fetch(`${base}/id/api/library/covers`, { headers })).json()) as { covers: Record<string, { url: string }> };
    expect(list.covers.art_1?.url).toBe(saved.url);
    const image = await fetch(`${base}${saved.url}`, { headers });
    expect(image.status).toBe(200);
    expect(image.headers.get("content-type")).toBe("image/jpeg");
    expect((await image.arrayBuffer()).byteLength).toBeGreaterThan(50);
    const del = await fetch(`${base}/id/api/library/covers/art_1`, { method: "DELETE", headers, body: "{}" });
    expect(del.status).toBe(200);
    expect((await fetch(`${base}/id/api/library/covers/art_1`, { headers })).status).toBe(404);
  });
});
