import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { cleanName, Media, mediaType } from "../src/media.ts";

const PUBLIC = "http://localhost:4996";
const MP4_HEAD = Buffer.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]); // ....ftypisom

function setup() {
  const store = new Store(":memory:");
  const ws = store.createWorkspace("Studio", "selfhost");
  const u = store.createUser("lea@example.com", "Léa", "lea-password-1");
  store.addMember(ws.id, u.id, "member");
  const media = new Media(store.db, ":memory:", PUBLIC, 1000);
  return { media, lea: { userId: u.id, workspaceId: ws.id, role: "member" as const } };
}
const parts = (...chunks: Buffer[]) =>
  (async function* () {
    for (const c of chunks) yield new Uint8Array(c);
  })();
const tokenOf = (url: string) => new URL(url).searchParams.get("t")!;

describe("media", () => {
  it("gives the address first, then takes the bytes in parts, in order", async () => {
    const { media, lea } = setup();
    const body = Buffer.concat([MP4_HEAD, Buffer.alloc(88, 7)]);
    const up = media.start(lea, { name: "../rushs/Clip 04.MP4", size: body.length });
    expect(up).toMatchObject({ name: "Clip 04.MP4", mime: "video/mp4", state: "uploading", received: 0 });
    expect(up.url).toBe(`${PUBLIC}/id/media/${up.id}/Clip%2004.MP4`);
    expect(media.file(up.id, "Clip 04.MP4")).toBeNull();
    expect(media.uploading(up.id)).toBe(true);

    const t = tokenOf(up.upload_url);
    await expect(media.receive(up.id, "wrong", 0, parts(body))).rejects.toThrow(/No upload/);
    await expect(media.receive(up.id, t, 40, parts(body.subarray(40)))).rejects.toThrow(/byte 0/);
    expect((await media.receive(up.id, t, 0, parts(body.subarray(0, 40)))).received).toBe(40);
    // The same part again (a retry): nothing written twice.
    expect((await media.receive(up.id, t, 0, parts(body.subarray(0, 40)))).received).toBe(40);
    const done = await media.receive(up.id, t, 40, parts(body.subarray(40, 70), body.subarray(70)));
    expect(done).toMatchObject({ state: "complete", received: 100 });
    expect(done.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(media.file(up.id, "Clip 04.MP4")?.bytes).toBe(100);
    expect(media.file(up.id, "other.mp4")).toBeNull();
    // The upload address is closed once the file is complete.
    await expect(media.receive(up.id, t, 100, parts(Buffer.alloc(1)))).rejects.toThrow(/No upload/);
    expect(media.list(lea).map((f) => f.id)).toEqual([up.id]);
  });

  it("refuses what is not a media file, too big, or more than announced", async () => {
    const { media, lea } = setup();
    expect(() => media.start(lea, { name: "page.html", size: 10 })).toThrow(/only/);
    expect(() => media.start(lea, { name: "a.mp4", size: 5000 })).toThrow(/too big/);
    expect(() => media.start(lea, { name: "", size: 5 })).toThrow(/name/);
    const up = media.start(lea, { name: "a.png", size: 40 });
    await expect(media.receive(up.id, tokenOf(up.upload_url), 0, parts(Buffer.from("<!DOCTYPE html><script>")))).rejects.toThrow(/does not look like/);
    const up2 = media.start(lea, { name: "b.png", size: 4 });
    await expect(media.receive(up2.id, tokenOf(up2.upload_url), 0, parts(Buffer.from("12345")))).rejects.toThrow(/More bytes/);
    await expect(media.put(lea, { name: "c.svg", bytes: new Uint8Array(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>")) })).resolves.toMatchObject({ state: "complete", mime: "image/svg+xml" });
  });

  it("forgets unfinished uploads once they expire", () => {
    const { media, lea } = setup();
    media.start(lea, { name: "a.wav", size: 10 });
    expect(media.sweep(new Date(Date.now() + 25 * 3600_000))).toBe(1);
    expect(media.list(lea)).toEqual([]);
  });

  it("names and types", () => {
    expect(cleanName("C:\\x\\y\\take<1>.mov")).toBe("take1.mov");
    expect(mediaType("x.bin", "video/webm")).toBe("video/webm");
    expect(mediaType("x.JPEG")).toBe("image/jpeg");
    expect(mediaType("IMG_0245.HEIC", "")).toBe("image/heic");
    expect(mediaType("scan.tiff")).toBe("image/tiff");
    expect(() => mediaType("x.exe", "application/octet-stream")).toThrow();
  });
});

describe("media http", () => {
  const config = loadConfig({ DADA_PUBLIC_URL: PUBLIC, DADA_DATA_DIR: ":memory:", DADA_INTERNAL_SECRET: "s3cret" });
  const store = new Store(":memory:");
  let base = "";
  let close: () => void;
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
  const api = (method: string, path: string, body?: unknown, headers: Record<string, string> = { "x-dada-internal-secret": "s3cret" }) =>
    fetch(`${base}/id/api/media${path}`, { method, headers: { "content-type": "application/json", ...headers }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({
      status: r.status,
      body: (await r.json()) as any,
    }));
  const local = (url: string) => url.replace(PUBLIC, base);

  it("uploads a video in two parts and serves it with ranges", async () => {
    expect((await api("GET", "/", undefined, {})).status).toBe(401);
    const video = Buffer.concat([MP4_HEAD, Buffer.alloc(1000, 3)]);
    const up = await api("POST", "/uploads", { name: "rush.mp4", size: video.length });
    expect(up.status).toBe(201);
    expect(up.body.part_bytes).toBeGreaterThan(0);

    const early = await fetch(local(up.body.url));
    expect(early.status).toBe(404);
    expect(early.headers.get("retry-after")).toBe("30");

    const put = (from: number, to: number) => fetch(`${local(up.body.upload_url)}&offset=${from}`, { method: "PUT", body: video.subarray(from, to) });
    const first = (await (await put(0, 600)).json()) as any;
    expect(first).toMatchObject({ state: "uploading", next_offset: 600 });
    expect((await put(0, 600)).status).toBe(200); // a retry is harmless
    expect((await put(900, 1012)).status).toBe(409);
    const last = (await (await put(600, 1012)).json()) as any;
    expect(last).toMatchObject({ state: "complete", next_offset: null });

    const whole = await fetch(local(up.body.url));
    expect(whole.status).toBe(200);
    expect(whole.headers.get("content-type")).toBe("video/mp4");
    expect(whole.headers.get("access-control-allow-origin")).toBe("*");
    expect(Buffer.from(await whole.arrayBuffer()).equals(video)).toBe(true);
    const range = await fetch(local(up.body.url), { headers: { range: "bytes=4-7" } });
    expect(range.status).toBe(206);
    expect(Buffer.from(await range.arrayBuffer()).toString()).toBe("ftyp");

    expect((await api("GET", `/${up.body.id}`)).body.state).toBe("complete");
    expect((await api("GET", "/")).body.files[0].id).toBe(up.body.id);
  });

  it("stores a small file sent at once, and refuses private addresses", async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]);
    const f = await api("POST", "/files", { name: "vignette.png", data_base64: png.toString("base64") });
    expect(f.status).toBe(201);
    expect((await fetch(local(f.body.url))).headers.get("content-type")).toBe("image/png");
    expect((await api("POST", "/files", { name: "x.png", url: "https://127.0.0.1/x.png" })).body.error).toMatch(/private/);
  });
});
