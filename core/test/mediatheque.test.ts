import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { Store } from "../src/db.ts";
import { Library } from "../src/library.ts";
import { Media } from "../src/media.ts";
import { Mediatheque } from "../src/mediatheque.ts";
import { Sheets } from "../src/sheet.ts";

let hasHeif = true;
try {
  execFileSync("heif-convert", ["--version"], { stdio: "ignore" });
} catch {
  hasHeif = false;
}
let hasFfmpeg = true;
try {
  execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
} catch {
  hasFfmpeg = false;
}
const dir = mkdtempSync(join(tmpdir(), "mtq-"));
const fx = (name: string) => readFileSync(join(dir, name));

beforeAll(() => {
  if (!hasFfmpeg) return;
  const ff = (...args: string[]) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args]);
  ff("-f", "lavfi", "-i", "testsrc=size=3000x2000:rate=1", "-frames:v", "1", join(dir, "big.jpg"));
  ff("-f", "lavfi", "-i", "testsrc=size=640x360:rate=1", "-frames:v", "1", join(dir, "small.png"));
  ff("-f", "lavfi", "-i", "testsrc=size=2600x1800:rate=1", "-frames:v", "1", "-compression_algo", "lzw", join(dir, "scan.tif"));
  try {
    execFileSync("tiffcp", ["-t", "-w", "256", "-l", "256", join(dir, "scan.tif"), join(dir, "tiled.tif")], { stdio: "ignore" });
  } catch {
    /* no libtiff-tools: the tiled test is skipped */
  }
  // An HEIC needs an HEVC encoder (libheif-plugin-x265); without one, the HEIC test is skipped.
  try {
    execFileSync("heif-enc", ["-q", "60", "-o", join(dir, "iphone.heic"), join(dir, "big.jpg")], { stdio: "ignore" });
  } catch {
    hasHeif = false;
  }
  ff("-f", "lavfi", "-i", "testsrc=size=1280x720:rate=25", "-f", "lavfi", "-i", "sine=frequency=440", "-t", "2", "-c:v", "mpeg4", "-c:a", "aac", join(dir, "clip.mov"));
});

function setup() {
  const store = new Store(":memory:");
  const ws = store.createWorkspace("Studio", "selfhost");
  const lea = store.createUser("lea@example.com", "Léa", "lea-password-1");
  const max = store.createUser("max@example.com", "Max", "max-password-1");
  store.addMember(ws.id, lea.id, "owner");
  store.addMember(ws.id, max.id, "member");
  const library = new Library(store.db);
  const sheets = new Sheets(store.db);
  const media = new Media(store.db, ":memory:", "http://localhost:4000");
  const mtq = new Mediatheque(store.db, media, library, sheets, { autoProcess: false });
  const v = { userId: lea.id, workspaceId: ws.id, role: "owner" as const };
  const vMax = { userId: max.id, workspaceId: ws.id, role: "member" as const };
  const actor = { userId: lea.id, userName: "Léa", workspaceId: ws.id, agent: null };
  const aube = library.createFolder(v, { name: "Le Lac" });
  const scenes = library.createFolder(v, { name: "3 · Scènes", parentId: aube.id });
  const send = (name: string, bytes: Buffer) => media.put(v, { name, bytes: new Uint8Array(bytes) });
  return { store, library, sheets, media, mtq, v, vMax, actor, aube, scenes, send };
}

describe.skipIf(!hasFfmpeg)("mediatheque", () => {
  it("files a photo in a project, makes a thumbnail and a light preview, keeps a small original", async () => {
    const { mtq, v, actor, scenes, aube, send } = setup();
    const f = await send("Plan large.jpg", fx("big.jpg"));
    const item = mtq.add(v, actor, { file_id: f.id, folder_id: scenes.id, tags: ["Scènes/Scène 3", "Personnages/Inès"], status: "Sélection" });
    expect(item).toMatchObject({ name: "Plan large.jpg", kind: "image", preview_state: "pending", folder_path: ["Le Lac", "3 · Scènes"] });
    expect(item.status?.name).toBe("Sélection");
    expect(item.tags.map((t) => `${t.list}/${t.name}`)).toEqual(["Scènes/Scène 3", "Personnages/Inès"]);
    await mtq.idle();
    const done = mtq.get(v, item.id);
    expect(done).toMatchObject({ preview_state: "ready", width: 3000, height: 2000 });
    expect(done.thumb_url).toMatch(/^\/id\/media\/med_\w+\/Plan%20large-thumb\.jpg$/);
    expect(done.preview_url).toMatch(/Plan%20large-preview\.jpg$/);
    expect(done.original).toMatchObject({ where: "here" });
    expect(done.original.download_url).toMatch(/Plan%20large\.jpg$/);
    // The project sees it, its sub-folder too, another project does not.
    expect(mtq.list(v, { folder: aube.id }).total).toBe(1);
    expect(mtq.list(v, { folder: aube.id, deep: false }).total).toBe(0);
  });

  it("a folder that holds only photos is not empty: deleting it needs a yes, and it comes back with them", async () => {
    const { mtq, library, v, actor, scenes, send } = setup();
    const f = await send("Plan large.jpg", fx("big.jpg"));
    const item = mtq.add(v, actor, { file_id: f.id, folder_id: scenes.id });
    await mtq.idle();
    expect(library.mediaCounts(v.workspaceId).get(scenes.id)).toBe(1);
    expect(() => library.deleteFolder(v, scenes.id)).toThrow(/not empty/);
    library.deleteFolder(v, scenes.id, { contents: true });
    expect(mtq.list(v, {}).total).toBe(0);
    library.restoreFolder(v, scenes.id);
    expect(mtq.get(v, item.id).folder_path).toEqual(["Le Lac", "3 · Scènes"]);
  });

  it("an iPhone photo (HEIC) gets a JPEG thumbnail and preview; its original stays as it is", async () => {
    if (!hasHeif) return;
    const { mtq, v, actor, scenes, send } = setup();
    const f = await send("IMG_0245.HEIC", fx("iphone.heic"));
    expect(f.mime).toBe("image/heic");
    const item = mtq.add(v, actor, { file_id: f.id, folder_id: scenes.id });
    await mtq.idle();
    const done = mtq.get(v, item.id);
    expect(done).toMatchObject({ preview_state: "ready", width: 3000, height: 2000 });
    expect(done.thumb_url).toMatch(/IMG_0245-thumb\.jpg$/);
    expect(done.preview_url).toMatch(/IMG_0245-preview\.jpg$/);
    expect(done.original.download_url).toMatch(/IMG_0245\.HEIC$/);
  });

  it("a TIFF scan gets a JPEG preview", async () => {
    const { mtq, v, actor, scenes, send } = setup();
    const f = await send("Plan 1870.tif", fx("scan.tif"));
    expect(f.mime).toBe("image/tiff");
    const item = mtq.add(v, actor, { file_id: f.id, folder_id: scenes.id });
    await mtq.idle();
    expect(mtq.get(v, item.id)).toMatchObject({ preview_state: "ready", width: 2600, height: 1800 });
    expect(mtq.get(v, item.id).preview_url).toMatch(/Plan%201870-preview\.jpg$/);
  });

  it("a tiled TIFF (as macOS writes them) gets a preview that is not black", async () => {
    if (!existsSync(join(dir, "tiled.tif"))) return;
    const { mtq, media, v, actor, scenes, send } = setup();
    const f = await send("Mac.tiff", fx("tiled.tif"));
    const item = mtq.add(v, actor, { file_id: f.id, folder_id: scenes.id });
    await mtq.idle();
    const done = mtq.get(v, item.id);
    expect(done.preview_state).toBe("ready");
    // ffmpeg alone gives a black picture here, with no error: look at the pixels.
    const thumbId = done.thumb_url!.split("/")[3];
    const jpg = readFileSync(media.localPath(v.workspaceId, thumbId)!);
    const mean = Number(execFileSync("ffmpeg", ["-v", "error", "-i", "pipe:0", "-vf", "scale=1:1,format=gray", "-f", "rawvideo", "pipe:1"], { input: jpg })[0]);
    expect(mean).toBeGreaterThan(40);
  });

  it("a small web image is its own preview; a video gets a poster and a 720p H.264 copy", async () => {
    const { mtq, v, actor, scenes, send } = setup();
    const png = mtq.add(v, actor, { file_id: (await send("ref.png", fx("small.png"))).id, folder_id: scenes.id });
    const mov = mtq.add(v, actor, { file_id: (await send("S03_P07.mov", fx("clip.mov"))).id, folder_id: scenes.id });
    await mtq.idle();
    const p = mtq.get(v, png.id);
    expect(p.preview_url).toMatch(/ref\.png$/);
    expect(p.thumb_url).toMatch(/ref-thumb\.jpg$/);
    const m = mtq.get(v, mov.id);
    expect(m).toMatchObject({ kind: "video", preview_state: "ready", width: 1280, height: 720 });
    expect(m.duration).toBeGreaterThan(1.5);
    expect(m.preview_url).toMatch(/S03_P07-preview\.mp4$/);
    expect(m.thumb_url).toMatch(/S03_P07-thumb\.jpg$/);
  });

  it("an original that stays on a disk is dropped once the preview is made, and the item says where it is", async () => {
    const { mtq, media, v, actor, scenes, send } = setup();
    const f = await send("S03_P07.mov", fx("clip.mov"));
    const item = mtq.add(v, actor, { file_id: f.id, folder_id: scenes.id, keep_original: false, origin: { kind: "disk", label: "Disque rushes", path: "03_Scenes/S03_P07.mov" } });
    await mtq.idle();
    const done = mtq.get(v, item.id);
    expect(done.original).toEqual({ where: "disk", label: "Disque rushes", path: "03_Scenes/S03_P07.mov", url: null, download_url: null });
    expect(done.preview_url).toMatch(/preview\.mp4$/);
    expect(media.localPath(v.workspaceId, f.id)).toBeNull();
  });

  it("the same file twice is marked as a duplicate of the first", async () => {
    const { mtq, v, actor, send } = setup();
    const a = mtq.add(v, actor, { file_id: (await send("a.png", fx("small.png"))).id });
    const b = mtq.add(v, actor, { file_id: (await send("copie de a.png", fx("small.png"))).id });
    expect(a.dup_of).toBeNull();
    expect(b.dup_of).toBe(a.id);
  });

  it("tags are the lists shared with Sheet; filters, search, overview and groups", async () => {
    const { mtq, sheets, v, actor, aube, scenes, send } = setup();
    const one = mtq.add(v, actor, { file_id: (await send("a.png", fx("small.png"))).id, folder_id: scenes.id, tags: ["Scènes/Scène 3", "Personnages/Inès"], status: "Brouillon" });
    const two = mtq.add(v, actor, { file_id: (await send("b.jpg", fx("big.jpg"))).id, folder_id: scenes.id, tags: ["Scènes/Scène 4"], status: "Sélection" });
    mtq.add(v, actor, { file_id: (await send("c.png", Buffer.concat([fx("small.png"), Buffer.from([0])]))).id, folder_id: aube.id });
    await mtq.idle();
    // The lists were made in the project and a sheet of the project sees them.
    const lists = sheets.lists(v.workspaceId, [aube.id]).lists.map((l) => l.name);
    expect(lists).toEqual(expect.arrayContaining(["Scènes", "Personnages", "Statut des médias"]));
    // A name alone finds the tag in the project's lists.
    mtq.update(v, actor, two.id, { add_tags: ["Inès"] });
    const ines = mtq.get(v, one.id).tags.find((t) => t.name === "Inès")!;
    expect(mtq.list(v, { tags: [ines.id] }).items.map((i) => i.name).sort()).toEqual(["a.png", "b.jpg"]);
    expect(mtq.list(v, { q: "scene 4" }).items.map((i) => i.name)).toEqual(["b.jpg"]);
    expect(mtq.list(v, { untagged: true }).items.map((i) => i.name)).toEqual(["c.png"]);
    const sel = mtq.get(v, two.id).status!;
    expect(mtq.list(v, { status: [sel.id] }).total).toBe(1);

    const ov = mtq.overview(v, aube.id);
    expect(ov.total).toBe(3);
    expect(ov.untagged).toBe(1);
    // One album per project in the whole library only.
    expect(ov.projects).toEqual([]);
    expect(mtq.overview(v, null).projects.find((p) => p.id === aube.id)).toMatchObject({ name: aube.name, count: 3 });
    const scenesList = ov.lists.find((l) => l.name === "Scènes")!;
    expect(scenesList.tags.map((t) => [t.name, t.count])).toEqual([
      ["Scène 3", 1],
      ["Scène 4", 1],
    ]);
    expect(ov.lists.find((l) => l.name === "Personnages")!.tags[0]).toMatchObject({ name: "Inès", count: 2 });
    expect(ov.statuses.find((s) => s.name === "Sélection")!.count).toBe(1);
    expect(ov.lists.some((l) => l.name === "Statut des médias")).toBe(false);

    const g = mtq.groups(v, { folder: aube.id, list: "Scènes" });
    expect(g.groups.map((x) => [x.tag?.name ?? null, x.count])).toEqual([
      ["Scène 3", 1],
      ["Scène 4", 1],
      [null, 1],
    ]);
  });

  it("restricted folders stay closed; a batch tags many at once; a reader cannot change", async () => {
    const { mtq, library, v, vMax, actor, aube, send } = setup();
    const secret = library.createFolder(v, { name: "Casting privé" });
    library.setAccess(v, secret.id, { restricted: true, userIds: [] });
    const hidden = mtq.add(v, actor, { file_id: (await send("x.png", fx("small.png"))).id, folder_id: secret.id });
    const a = mtq.add(v, actor, { file_id: (await send("a.png", fx("small.png"))).id, folder_id: aube.id });
    const b = mtq.add(v, actor, { file_id: (await send("b.png", Buffer.concat([fx("small.png"), Buffer.from([1])]))).id, folder_id: aube.id });
    expect(() => mtq.get(vMax, hidden.id)).toThrow(/No media/);
    expect(mtq.list(vMax, {}).items.map((i) => i.id)).not.toContain(hidden.id);
    const out = mtq.batch(v, actor, [a.id, b.id], { add_tags: ["Lieux/Cabane"], status: "Référence" });
    expect(out.errors).toEqual([]);
    expect(out.items.every((i) => i.tags.some((t) => t.name === "Cabane") && i.status?.name === "Référence")).toBe(true);
    mtq.remove(v, a.id);
    expect(() => mtq.get(v, a.id)).toThrow(/No media/);
  });

  it("keeps how a media was made and which agent added it, and reads old files once", async () => {
    const { store, mtq, v, vMax, actor, aube, library, send } = setup();
    const agent = { ...actor, agent: "Claude" };
    const it1 = mtq.add(v, agent, { file_id: (await send("a.png", fx("small.png"))).id, folder_id: aube.id, made_with: { technique: "Image générée", model: "Modèle 2", prompt: "Un lac" } });
    expect(it1).toMatchObject({ created_by_name: "Léa", created_by_agent: "Claude", made_with: { model: "Modèle 2" }, file_info: null });
    await mtq.idle();
    expect(mtq.get(v, it1.id).file_info).toMatchObject({ color: "8 bits" });
    expect(mtq.list(v, {}).items[0]).not.toHaveProperty("made_with");
    expect(mtq.update(v, actor, it1.id, { made_with: { model: "", by: "Nora" } }).made_with).toEqual({ technique: "Image générée", prompt: "Un lac", by: "Nora" });
    // Sent before sheets existed: read when someone opens it.
    store.db.prepare("UPDATE mediatheque_items SET file_info = NULL WHERE id = ?").run(it1.id);
    expect((await mtq.sheet(v, it1.id)).file_info).toMatchObject({ color: "8 bits" });
    expect((await mtq.sheet(v, it1.id)).made_with?.by).toBe("Nora");
    const secret = library.createFolder(v, { name: "Casting privé" });
    library.setAccess(v, secret.id, { restricted: true, userIds: [] });
    mtq.update(v, actor, it1.id, { folder_id: secret.id });
    await expect(mtq.sheet(vMax, it1.id)).rejects.toThrow(/No media/);
    expect(() => mtq.update(vMax, actor, it1.id, { made_with: { by: "Sam" } })).toThrow(/No media/);
  });
});
