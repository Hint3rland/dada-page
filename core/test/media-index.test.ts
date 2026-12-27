import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { Canvases } from "../src/canvas.ts";
import { Store } from "../src/db.ts";
import { Library } from "../src/library.ts";
import { findMedia, MediaIndexer } from "../src/media-index.ts";
import { Media } from "../src/media.ts";
import { Mediatheque } from "../src/mediatheque.ts";
import { Sheets } from "../src/sheet.ts";
import { VersionStore } from "../src/versions.ts";

let hasFfmpeg = true;
try {
  execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
} catch {
  hasFfmpeg = false;
}
const dir = mkdtempSync(join(tmpdir(), "mix-"));
const fx = (name: string) => readFileSync(join(dir, name));

beforeAll(() => {
  if (!hasFfmpeg) return;
  const ff = (...args: string[]) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args]);
  ff("-f", "lavfi", "-i", "testsrc=size=1600x900:rate=1", "-frames:v", "1", join(dir, "ref.jpg"));
  ff("-f", "lavfi", "-i", "mandelbrot=size=800x450:rate=1", "-frames:v", "1", join(dir, "pasted.png"));
  ff("-f", "lavfi", "-i", "smptebars=size=640x360:rate=1", "-frames:v", "1", join(dir, "board.png"));
});

function setup(webFiles: Record<string, Buffer> = {}) {
  const store = new Store(":memory:");
  const ws = store.createWorkspace("Studio", "selfhost");
  const lea = store.createUser("lea@example.com", "Léa", "lea-password-1");
  store.addMember(ws.id, lea.id, "owner");
  const library = new Library(store.db);
  const media = new Media(store.db, ":memory:", "http://localhost:4000");
  const mtq = new Mediatheque(store.db, media, library, new Sheets(store.db), { autoProcess: false });
  const versions = new VersionStore(":memory:");
  const canvases = new Canvases(store.db);
  const fetched: string[] = [];
  const fakeFetch = (async (input: string | URL) => {
    const url = String(input);
    fetched.push(url);
    const body = webFiles[new URL(url).pathname];
    if (!body) return new Response("no", { status: 404 });
    return new Response(new Uint8Array(body), { headers: { "content-type": "image/jpeg", "content-length": String(body.byteLength) } });
  }) as typeof fetch;
  const indexer = new MediaIndexer({ db: store.db, media, mediatheque: mtq, library, versions, canvases, publicUrl: "http://localhost:4000", allowPrivateFetch: true, fetch: fakeFetch });
  const v = { userId: lea.id, workspaceId: ws.id, role: "owner" as const };
  const project = library.createFolder(v, { name: "Le Lac" });
  const person = { id: lea.id, name: "Léa", email: "lea@example.com" };
  const publish = async (ref: string, title: string, html: string) => {
    library.upsertItem(v, { kind: "page", ref, title, folderId: project.id });
    await versions.record({ workspaceId: ws.id, kind: "page", ref, title, content: html, file: "index.html", person });
    return indexer.indexItem(ws.id, "page", ref, lea.id);
  };
  return { store, ws, lea, library, media, mtq, versions, canvases, indexer, v, project, publish, fetched };
}

describe("findMedia", () => {
  it("finds our files, canvas images, web media and big pasted media, once each", () => {
    const big = "A".repeat(30_000);
    const html = `
      <img src="/id/media/med_${"a".repeat(32)}/plan.jpg"><img src="/id/media/med_${"a".repeat(32)}/plan-thumb.jpg">
      <img src="https://example.org/refs/lac.jpg?w=1200&amp;q=80">
      <a href="https://example.org/page.html">not a media</a>
      <img src="data:image/png;base64,${big}"><img src="data:image/png;base64,iVBORw0K">
      <video src="https://cdn.example.org/clip.mp4"></video>
      {"url":"/id/canvas-files/${"b".repeat(40)}.png"}`;
    const found = findMedia(html);
    expect(found.map((f) => f.type).sort()).toEqual(["canvas", "data", "own", "web", "web"]);
    expect(found.find((f) => f.type === "web")?.value).toBe("https://example.org/refs/lac.jpg?w=1200&q=80");
  });

  it("does not count our own full addresses twice", () => {
    const found = findMedia(`<img src="https://app.example.org/id/media/med_${"c".repeat(32)}/x.jpg">`, ["app.example.org"]);
    expect(found).toEqual([{ key: `media:med_${"c".repeat(32)}`, type: "own", value: `med_${"c".repeat(32)}` }]);
  });
});

describe.skipIf(!hasFfmpeg)("media of the pages", () => {
  it("a page that shows thumbnails and light versions uses the media itself, it adds nothing to the library", async () => {
    const { publish, mtq, media, v, project } = setup();
    const actor = { userId: v.userId, userName: "Léa", workspaceId: v.workspaceId, agent: null };
    const file = await media.put(v, { name: "Grande.jpg", bytes: new Uint8Array(fx("ref.jpg")) });
    const item = mtq.add(v, actor, { file_id: file.id, folder_id: project.id });
    await mtq.idle();
    const m = mtq.get(v, item.id);
    expect(m.thumb_url).not.toBe(m.preview_url);
    await publish("art_g", "Galerie", `<a href="${m.preview_url}"><img src="${m.thumb_url}"></a><a href="${m.original.download_url}">Original</a>`);
    const all = mtq.list(v, { folder: project.id });
    expect(all.items.map((x) => x.id)).toEqual([item.id]);
    expect(all.items[0]!.used_in).toEqual([expect.objectContaining({ ref: "art_g" })]);
  });

  it("says what a file of the server is: original, light version or thumbnail", async () => {
    const { mtq, media, v, project } = setup();
    const actor = { userId: v.userId, userName: "Léa", workspaceId: v.workspaceId, agent: null };
    const clip = join(dir, "clip.mov");
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=640x360:rate=10:duration=1", "-c:v", "mpeg4", "-q:v", "1", clip]);
    const film = await media.put(v, { name: "clip.mov", bytes: new Uint8Array(readFileSync(clip)) });
    const loose = await media.put(v, { name: "seul.jpg", bytes: new Uint8Array(fx("board.png")), mime: "image/png" });
    const item = mtq.add(v, actor, { file_id: film.id, folder_id: project.id });
    await mtq.idle();
    const m = mtq.get(v, item.id);
    const idIn = (url: string | null) => /med_[a-f0-9]{32}/.exec(url!)![0];
    expect(m.preview_bytes).toBe(media.file(idIn(m.preview_url), decodeURIComponent(m.preview_url!.split("/").pop()!))!.bytes);
    const files = mtq.filesOf(v, [film.id, idIn(m.preview_url), idIn(m.thumb_url), loose.id, `med_${"0".repeat(32)}`]);
    expect(files.map((f) => [f.role, f.media_id])).toEqual([["original", item.id], ["preview", item.id], ["thumb", item.id], ["original", null]]);
    expect(files[0]).toMatchObject({ kind: "video", preview_url: m.preview_url, bytes: film.bytes });
    expect(mtq.filesOf({ ...v, workspaceId: "ws_autre" }, [film.id, loose.id])).toEqual([]);
  });

  it("keeps the page a media was found in, also for media found before this was written down", async () => {
    const { store, library, publish, media, v } = setup();
    const file = await media.put(v, { name: "lac.jpg", bytes: new Uint8Array(fx("ref.jpg")) });
    const img = `<img src="/id/media/${file.id}/lac.jpg">`;
    await publish("art_first", "Première", img);
    await publish("art_second", "Seconde", img);
    const found = () => ({ ...store.db.prepare("SELECT found_kind, found_ref FROM mediatheque_items WHERE source_file = ?").get(file.id) });
    expect(found()).toEqual({ found_kind: "page", found_ref: "art_first" });
    store.db.exec("ALTER TABLE mediatheque_items DROP COLUMN found_ref; ALTER TABLE mediatheque_items DROP COLUMN found_kind");
    new Mediatheque(store.db, media, library, new Sheets(store.db), { autoProcess: false });
    expect(found()).toEqual({ found_kind: "page", found_ref: "art_first" });
  });

  it("lists chosen media in the order given", async () => {
    const { mtq, media, v, project } = setup();
    const actor = { userId: v.userId, userName: "Léa", workspaceId: v.workspaceId, agent: null };
    const ids: string[] = [];
    for (const name of ["ref.jpg", "pasted.png", "board.png"]) ids.push(mtq.add(v, actor, { file_id: (await media.put(v, { name, bytes: new Uint8Array(fx(name)) })).id, folder_id: project.id }).id);
    const asked = [ids[2]!, ids[0]!];
    expect(mtq.list(v, { ids: asked }).items.map((m) => m.id)).toEqual(asked);
  });

  it("makes the light version again at the next start when the disk, not the file, was at fault", async () => {
    const { store, library, mtq, media, v, project } = setup();
    const actor = { userId: v.userId, userName: "Léa", workspaceId: v.workspaceId, agent: null };
    const item = mtq.add(v, actor, { file_id: (await media.put(v, { name: "ref.jpg", bytes: new Uint8Array(fx("ref.jpg")) })).id, folder_id: project.id });
    const fail = (why: string) => store.db.prepare("UPDATE mediatheque_items SET preview_state = 'failed', preview_error = ? WHERE id = ?").run(why, item.id);
    const again = () => new Mediatheque(store.db, media, library, new Sheets(store.db), { autoProcess: false });
    fail("ffmpeg failed (1): Invalid data found when processing input");
    expect(again().get(v, item.id).preview_state).toBe("failed");
    fail("ffmpeg failed (1): av_interleaved_write_frame(): Input/output error");
    const next = again();
    await next.idle();
    expect(next.get(v, item.id)).toMatchObject({ preview_state: "ready", preview_error: null });
  });

  it("files the media a page uses in the page's folder, and says where it is used", async () => {
    const { publish, mtq, media, v, project } = setup({ "/refs/lac.jpg": fx("ref.jpg") });
    const own = await media.put(v, { name: "Repérage.jpg", bytes: new Uint8Array(fx("ref.jpg")) });
    const pasted = fx("pasted.png").toString("base64");
    const html = `<h1>Découpage</h1>
      <img src="/id/media/${own.id}/Rep%C3%A9rage.jpg">
      <img src="https://example.org/refs/lac.jpg">
      <img src="data:image/png;base64,${pasted}">`;
    expect(await publish("art_1", "Découpage", html)).toBe(3);
    await mtq.idle();
    const all = mtq.list(v, { folder: project.id });
    expect(all.total).toBe(3);
    for (const m of all.items) {
      expect(m.source).toBe("page");
      expect(m.folder_path).toEqual(["Le Lac"]);
      expect(m.used_in).toEqual([expect.objectContaining({ kind: "page", ref: "art_1", title: "Découpage" })]);
      expect(m.preview_state).toBe("ready");
    }
    const byWhere = Object.fromEntries(all.items.map((m) => [m.original.where, m]));
    // Our own file stays the original; the web image keeps its address; the pasted one stays in the page.
    expect(byWhere.here!.original.download_url).toContain(own.id);
    expect(byWhere.link!.original).toMatchObject({ label: "example.org", url: "https://example.org/refs/lac.jpg" });
    expect(byWhere.page!.original).toMatchObject({ label: "Découpage" });
    expect(mtq.list(v, { source: "upload" }).total).toBe(0);
    expect(mtq.overview(v, project.id).sources).toEqual({ upload: 0, page: 3 });
    // The own file is never deleted by the library: it belongs to the page.
    expect(media.localPath(v.workspaceId, own.id)).toBeTruthy();
  });

  it("a new version updates the uses; a media no page uses any more leaves, unless someone sorted it", async () => {
    const { publish, mtq, v, fetched } = setup({ "/a.jpg": fx("ref.jpg"), "/b.jpg": fx("pasted.png") });
    await publish("art_2", "Moodboard", `<img src="https://example.org/a.jpg"><img src="https://example.org/b.jpg">`);
    const [a, b] = ["a.jpg", "b.jpg"].map((n) => mtq.list(v, { q: n }).items[0]!);
    mtq.update(v, { userId: v.userId, userName: "Léa", workspaceId: v.workspaceId, agent: null }, b!.id, { status: "Sélection" });
    await publish("art_2", "Moodboard", `<p>vide</p>`);
    await mtq.idle();
    expect(mtq.list(v, {}).items.map((m) => m.name)).toEqual(["b.jpg"]);
    expect(mtq.get(v, b!.id).used_in).toEqual([]);
    expect(() => mtq.get(v, a!.id)).toThrow();
    // Back in the page: the same media comes back, it is not downloaded again.
    const before = fetched.length;
    await publish("art_2", "Moodboard", `<img src="https://example.org/a.jpg">`);
    expect(mtq.get(v, a!.id).used_in).toHaveLength(1);
    expect(fetched.length).toBe(before);
  });

  it("taking a media out of the library never brings it back, and never changes the page", async () => {
    const { publish, mtq, v, versions, ws } = setup({ "/a.jpg": fx("ref.jpg") });
    await publish("art_3", "Refs", `<img src="https://example.org/a.jpg">`);
    const id = mtq.list(v, {}).items[0]!.id;
    mtq.remove(v, id);
    await publish("art_3", "Refs", `<img src="https://example.org/a.jpg"><p>plus</p>`);
    expect(mtq.list(v, {}).total).toBe(0);
    expect(await versions.readAt(ws.id, "page", "art_3", "index.html", "main")).toContain("https://example.org/a.jpg");
  });

  it("images put on a canvas join the canvas's project", async () => {
    const { canvases, library, indexer, mtq, v, project, ws, lea } = setup();
    const actor = { userId: lea.id, userName: "Léa", workspaceId: ws.id, agent: null };
    const made = canvases.create(actor, { title: "Repérages" });
    library.upsertItem(v, { kind: "board", ref: made.canvas.id, title: "Repérages", folderId: project.id });
    const f = canvases.addFile(actor, "image/png", new Uint8Array(fx("board.png")));
    canvases.apply(actor, made.canvas.id, [{ op: "put", node: { id: "i1", type: "image", page: "p1", x: 0, y: 0, w: 640, h: 360, url: `/id/canvas-files/${f.name}` } }]);
    expect(await indexer.indexItem(ws.id, "board", made.canvas.id, lea.id)).toBe(1);
    await mtq.idle();
    const m = mtq.list(v, { folder: project.id }).items[0]!;
    expect(m).toMatchObject({ kind: "image", source: "page", preview_state: "ready" });
    expect(m.used_in[0]).toMatchObject({ kind: "board", title: "Repérages" });
  });

  it("indexes each team's pages once, in the background", async () => {
    const { indexer, library, versions, mtq, v, ws, lea, project } = setup({ "/a.jpg": fx("ref.jpg") });
    library.upsertItem(v, { kind: "page", ref: "art_old", title: "Ancienne page", folderId: project.id });
    await versions.record({ workspaceId: ws.id, kind: "page", ref: "art_old", title: "Ancienne page", content: `<img src="https://example.org/a.jpg">`, file: "index.html", person: { id: lea.id, name: "Léa", email: "lea@example.com" } });
    indexer.sweepAll();
    await indexer.idle();
    expect(mtq.list(v, {}).total).toBe(1);
    mtq.remove(v, mtq.list(v, {}).items[0]!.id);
    indexer.sweepAll();
    await indexer.idle();
    expect(mtq.list(v, {}).total).toBe(0);
  });
});
