import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ArtifactServerClient } from "../src/artifact-server.js";
import { fillGalleries, galleryNames, heavyFilms, toGalleryMedia, weight } from "../src/gallery.js";
import { GALLERY_CSS, GALLERY_SCRIPT } from "../src/gallery-page.js";
import { LibraryClient } from "../src/library.js";
import { MediaClient } from "../src/media-tools.js";
import { createServer } from "../src/server.js";

const media = (id: string, more: Record<string, unknown> = {}) => ({
  id, name: `${id}.jpg`, kind: "image", bytes: 4_200_000, width: 1600, height: 900, duration: null,
  thumb_url: `/id/media/t_${id}/t.jpg`, preview_url: `/id/media/p_${id}/p.jpg`, preview_bytes: 310_000, preview_state: "ready",
  original: { where: "here", label: null, url: null, download_url: `/id/media/o_${id}/o.jpg` }, ...more,
});
/** A library that answers from a list, without core. */
const fake = (items: ReturnType<typeof media>[], files: unknown[] = []) =>
  ({
    link: (p: string) => `https://pages.example.com${p}`,
    tree: async () => ({ folders: [{ id: "fld_1", title: "Le Lac", parent_id: null }], items: [] }),
    core: async (_m: string, path: string) => {
      if (path === "/mediatheque/files") return { files };
      const ids = new URL(`http://x${path}`).searchParams.get("ids")?.split(",");
      return { items: ids ? ids.flatMap((id) => items.filter((m) => m.id === id)) : items, total: items.length };
    },
  }) as unknown as LibraryClient;

describe("the gallery tag", () => {
  it("is filled in order: thumbnail, light version, original, and the place each one takes", async () => {
    const lib = fake([media("mit_a"), media("mit_b", { kind: "video", name: "Plan 2.mov", width: 1080, height: 1920, duration: 65.4 })]);
    const { html, note } = await fillGalleries(`<html lang="fr"><h1>Essais</h1><dada-gallery media="mit_b, mit_a" class="wide"></dada-gallery><p>Fin</p>`, lib, 0);
    expect(html.indexOf('data-id="mit_b"')).toBeLessThan(html.indexOf('data-id="mit_a"'));
    expect(html).toContain('<img src="https://pages.example.com/id/media/t_mit_a/t.jpg" alt="" loading="lazy"');
    expect(html).toContain('href="https://pages.example.com/id/media/p_mit_b/p.jpg"');
    expect(html).toContain('href="https://pages.example.com/id/media/o_mit_a/o.jpg?download=1" target="_blank" rel="noopener">Pleine résolution<small>1600 × 900 · 4,2 Mo</small></a>');
    expect(html).toContain('style="--a:0.563"');
    expect(html).toContain(">1:05</span>");
    expect(html).toContain('<span class="dg-count">1 image · 1 film</span>');
    expect(html).toContain("Version légère<small>720p · 310 Ko</small>");
    expect(html).toMatch(/name="gallery" data-at="[^"]+" data-lang="fr" class="wide">/);
    expect(html).not.toContain("<video");
    expect(html).toMatch(/<h1>Essais<\/h1>[\s\S]*<p>Fin<\/p>$/);
    expect(note).toContain('Gallery "gallery": 2 media.');
  });

  it("has a download button: light version or full resolution, or the only file there is", async () => {
    const same = "/id/media/o_x/o.jpg";
    const lib = fake([
      media("mit_a"),
      media("mit_same", { preview_url: same, original: { where: "here", label: null, url: null, download_url: same } }),
      media("mit_drive", { original: { where: "drive", label: "Drive", url: null, download_url: "/id/api/mediatheque/items/mit_drive/original" } }),
      media("mit_link", { original: { where: "link", label: null, url: "https://files.example.org/o.jpg", download_url: null } }),
      media("mit_none", { preview_url: null, original: { where: "disk", label: "Disque 4 To", url: null, download_url: null } }),
    ]);
    const { html } = await fillGalleries('<html lang="fr"><dada-gallery folder="Le Lac"></dada-gallery>', lib, 0);
    const box = (id: string) => new RegExp(`<figure class="dg-item" data-id="${id}"[\\s\\S]*?</figure>`).exec(html)![0];
    expect(box("mit_a")).toContain('href="https://pages.example.com/id/media/p_mit_a/p.jpg?download=1" target="_blank" rel="noopener">Version légère<small>1600 × 900 · 310 Ko</small></a>');
    expect(box("mit_a")).toContain('href="https://pages.example.com/id/media/o_mit_a/o.jpg?download=1" target="_blank" rel="noopener">Pleine résolution<small>1600 × 900 · 4,2 Mo</small></a>');
    expect(box("mit_same")).toContain('<a class="dg-dl" data-v="full" data-bytes="4200000" href="https://pages.example.com/id/media/o_x/o.jpg?download=1"');
    expect(box("mit_same")).not.toContain("<details");
    expect(box("mit_drive")).toContain('href="https://pages.example.com/id/api/mediatheque/items/mit_drive/original" target="_blank" rel="noopener">Pleine résolution');
    expect(box("mit_link")).toContain('<a href="https://files.example.org/o.jpg" target="_blank" rel="noopener">Ouvrir l’original<small>files.example.org</small></a>');
    expect(box("mit_none")).toContain("<span>Pleine résolution<small>Sur Disque 4 To</small></span>");
    expect(box("mit_none")).not.toContain("data-v");
  });

  it("never keeps the key of a private file in the published page", async () => {
    const id = `med_${"a".repeat(32)}`;
    const keyed = `/id/media/${id}~mxyz.${"k".repeat(22)}/p.jpg`;
    const { html } = await fillGalleries(`<img src="https://pages.example.com${keyed}"><dada-gallery media="mit_a"></dada-gallery>`, fake([media("mit_a", { preview_url: keyed })]), 0);
    expect(html).not.toContain("~mxyz");
    expect(html.split(`https://pages.example.com/id/media/${id}/p.jpg`).length).toBeGreaterThan(2);
    expect((await fillGalleries(`<img src="${keyed}">`, undefined)).html).toBe(`<img src="/id/media/${id}/p.jpg">`);
  });

  it("can be filled again, keeps the names of several galleries, and speaks the page's language", async () => {
    const lib = fake([media("mit_a")]);
    const page = `<html lang="en"><dada-gallery folder="Le Lac" name="Été 1"></dada-gallery><dada-gallery media="mit_a"></dada-gallery><dada-gallery media="mit_a"></dada-gallery>`;
    const once = (await fillGalleries(page, lib, 0)).html;
    const twice = (await fillGalleries(once, lib, 0)).html;
    const still = (h: string) => h.replace(/data-at="[^"]+"/g, "");
    expect(still(twice)).toBe(still(once));
    expect(galleryNames(once)).toEqual(["ete-1", "gallery", "gallery-2"]);
    expect(once.split("<style>").length).toBe(2);
    expect(once).toContain("Full resolution<small>1600 × 900 · 4.2 MB");
  });

  it("leaves alone a tag shown in a comment or a script, and says what is wrong otherwise", async () => {
    const lib = fake([media("mit_a")]);
    const page = `<!-- <dada-gallery folder="x"></dada-gallery> --><script>"<dada-gallery media='mit_a'></dada-gallery>"</script>`;
    expect((await fillGalleries(page, lib, 0)).html).toBe(page);
    await expect(fillGalleries("<dada-gallery></dada-gallery>", lib, 0)).rejects.toThrow(/needs folder=/);
    await expect(fillGalleries('<dada-gallery media="mit_a">', lib, 0)).rejects.toThrow(/not closed/);
    await expect(fillGalleries('<dada-gallery media="mit_zz"></dada-gallery>', lib, 0)).rejects.toThrow(/No media mit_zz/);
    await expect(fillGalleries('<dada-gallery folder="Ailleurs"></dada-gallery>', lib, 0)).rejects.toThrow(/No folder/);
  });

  it("never puts a heavy original in place of a missing thumbnail, and keeps the media openable", async () => {
    const same = "/id/media/o_x/o.jpg";
    const lib = fake([
      media("mit_big", { thumb_url: same, preview_url: same, preview_state: "failed" }),
      media("mit_small", { thumb_url: same, preview_url: same, bytes: 234_175 }),
      media("mit_film", { kind: "video", name: "<b>A&B</b>.mov", thumb_url: null, preview_url: null, preview_state: "pending", width: null }),
      media("mit_disk", { original: { where: "disk", label: "Disque 4 To", url: "javascript:alert(1)", download_url: null } }),
    ]);
    const { html, note } = await fillGalleries('<html lang="fr"><dada-gallery folder="Le Lac"></dada-gallery>', lib, 0);
    const box = (id: string) => new RegExp(`<figure class="dg-item" data-id="${id}"[\\s\\S]*?</figure>`).exec(html)![0];
    expect(box("mit_big")).toContain('<span class="dg-none">mit_big</span>');
    expect(box("mit_big")).toContain('class="dg-box" href="https://pages.example.com/id/media/o_x/o.jpg"');
    expect(box("mit_small")).toContain("<img");
    expect(box("mit_film")).toContain("&lt;b&gt;A&amp;B&lt;/b&gt;");
    expect(box("mit_film")).not.toContain("data-plays");
    expect(box("mit_disk")).toContain("Sur Disque 4 To");
    expect(html).not.toContain("javascript:");
    expect(note).toMatch(/1 still have no thumbnail.*mit_film/);
    expect(note).toMatch(/1 have no thumbnail; .*mit_big/);
  });

  it("carries a style and a script that fit in a page", () => {
    expect(GALLERY_SCRIPT).not.toMatch(/<\/|<!--|\\/);
    expect(GALLERY_CSS).not.toContain("<");
    expect(() => new Function(GALLERY_SCRIPT)).not.toThrow();
    expect(weight(1_500_000_000, "fr")).toBe("1,5 Go");
    expect(toGalleryMedia(media("mit_a") as never, (u) => u).ratio).toBe(1.778);
  });
});

describe("heavy original films", () => {
  const med = (n: number) => `med_${String(n).padStart(32, "0")}`;
  const film = (n: number, more = {}) => ({ file_id: med(n), media_id: `mit_${n}`, name: `Plan ${n}`, kind: "video", bytes: 9_000_000, role: "original", preview_url: `/id/media/light_${n}/l.mp4`, preview_bytes: 900_000, ...more });
  const page = (tag: (n: number) => string) => [1, 2, 3].map(tag).join("");
  const src = (n: number) => `<video src="https://pages.example.com/id/media/${med(n)}/a.mov"></video>`;

  it("are named with their light version", async () => {
    const text = await heavyFilms(page(src), fake([], [film(1), film(2), film(3, { media_id: null, preview_url: null, preview_bytes: null })]));
    expect(text).toMatch(/Not published yet: this page shows 3 original films, 27 MB/);
    expect(text).toContain('<dada-gallery media="mit_1 mit_2">');
    expect(text).toContain("Plan 1 [mit_1] 9.0 MB: use https://pages.example.com/id/media/light_1/l.mp4");
    expect(text).toContain(`add_media with file_id ${med(3)}`);
  });

  it("say nothing for links, small films, photos, or a page that has the light version too", async () => {
    const quiet = async (html: string, files: unknown[]) => expect(await heavyFilms(html, fake([], files))).toBeNull();
    await quiet(page((n) => `<a href="/id/media/${med(n)}/a.mov">Original</a>`), [film(1), film(2), film(3)]);
    await quiet(page(src), [film(1), film(2), film(3)].map((f) => ({ ...f, bytes: 2_000_000 })));
    await quiet(page(src), [film(1), film(2), film(3)].map((f) => ({ ...f, kind: "image" })));
    await quiet(page(src) + src(4), [film(1), film(2), film(3), film(4, { media_id: "mit_1", role: "preview" })]);
  });
});

const CORE = new URL("../../core/", import.meta.url);
const hasFfmpeg = (() => { try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); return true; } catch { return false; } })();
const load = (file: string): Promise<any> => import(new URL(`src/${file}`, CORE).href);

describe.skipIf(!existsSync(new URL("node_modules/express", CORE)) || !hasFfmpeg)("gallery, against core", () => {
  let close: () => void;
  let mcp: Client;
  const dir = mkdtempSync(join(tmpdir(), "gal-"));
  const pages: string[] = [];

  beforeAll(async () => {
    const [{ createApp }, { loadConfig }, { Store }] = await Promise.all([load("app.ts"), load("config.ts"), load("db.ts")]);
    const config = loadConfig({ DADA_PUBLIC_URL: "http://localhost:4996", DADA_DATA_DIR: dir, DADA_INTERNAL_SECRET: "s3cret" });
    const store = new Store(":memory:");
    const ws = store.createWorkspace("Studio", "selfhost");
    store.addMember(ws.id, store.createUser("lea@example.com", "Léa", "lea-password-1").id, "owner");
    const { app } = await createApp(config, store, { ai: null });
    const server = app.listen(0);
    await new Promise((r) => server.once("listening", r));
    close = () => server.close();
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const client = {
      publishHtml: async (i: { title: string; html: string }) => (pages.push(i.html), { pageId: "art_1", versionId: "v1", versionNumber: 1, name: i.title, access: "members", links: { review: "https://x/r", artifact: "https://x/a" } }),
      listPages: async () => [],
      readPage: async () => ({ versionId: "v1", name: "Planche", text: pages.at(-1)!, tags: [] }),
    } as unknown as ArtifactServerClient;
    const [a, b] = InMemoryTransport.createLinkedPair();
    const auth = { internalSecret: "s3cret", user: "lea@example.com" };
    await createServer({ client, library: new LibraryClient(`${base}/id`, auth), media: new MediaClient(`${base}/id`, auth) }).connect(a);
    mcp = new Client({ name: "test", version: "0" });
    await mcp.connect(b);
  });
  afterAll(() => close());

  const call = async (name: string, args: Record<string, unknown>) => (await mcp.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean; structuredContent?: any };
  const file = async (name: string, ...ff: string[]) => {
    execFileSync("ffmpeg", ["-y", "-v", "error", "-f", "lavfi", ...ff, join(dir, name)]);
    return (await call("add_file", { name, data_base64: readFileSync(join(dir, name)).toString("base64") })).structuredContent.id as string;
  };

  it("publishes a folder as a gallery, then takes a media added later without publishing again", async () => {
    const photo = await file("Quai.jpg", "-i", "color=c=red:s=1200x800", "-frames:v", "1");
    const film = await file("Plan.mov", "-i", "testsrc=size=720x1280:rate=10:duration=2", "-c:v", "mpeg4");
    const added = await call("add_media", { folder: "Le Lac", items: [{ file_id: photo }, { file_id: film }] });
    const [p, f] = added.structuredContent.items.map((m: any) => m.id);
    const r = await call("publish_page", { title: "Planche", folder: "Le Lac", html: '<!DOCTYPE html><html lang="fr"><head><title>P</title></head><body><dada-gallery folder="Le Lac"></dada-gallery></body></html>' });
    expect(r.content[0]!.text).toContain('Gallery "gallery": 2 media.');
    expect(r.content[0]!.text).not.toContain("still have no thumbnail");
    expect(pages[0]).toMatch(new RegExp(`data-id="${f}" data-kind="video" data-plays style="--a:0.563"><a class="dg-box" href="[^"]+-preview.mp4"`));
    expect(pages[0]).toContain(`data-id="${p}"`);

    const late = await file("Nuit.jpg", "-i", "color=c=blue:s=600x900", "-frames:v", "1");
    const n = (await call("add_media", { folder: "Le Lac", items: [{ file_id: late }] })).structuredContent.items[0].id;
    const more = await call("add_to_gallery", { page_id: "art_1", media: [n], remove: [p] });
    expect(more.structuredContent).toMatchObject({ gallery: "gallery", added: [n], removed: [p] });
    expect(pages).toHaveLength(1);
    const data = (await call("read_page_data", { page_id: "art_1", prefix: "gallery:" })).structuredContent.items;
    expect(Object.fromEntries(data.map((i: any) => [i.key, i.value]))).toMatchObject({ [`gallery:gallery:${p}`]: { removed: true }, [`gallery:gallery:${n}`]: { name: "Nuit", ratio: 0.667, thumb: expect.stringContaining("-thumb.jpg") } });
    expect((await call("add_to_gallery", { page_id: "art_1", media: [n], gallery: "autre" })).content[0]!.text).toMatch(/This page has: gallery/);
  }, 40_000);

  it("warns once before publishing a grid of heavy originals, then lets the agent decide", async () => {
    const ids: string[] = [];
    for (const n of [1, 2, 3]) ids.push(await file(`Lourd ${n}.mov`, "-i", `testsrc2=size=640x360:rate=25:duration=2,noise=alls=60:allf=t`, "-c:v", "mjpeg", "-q:v", "2"));
    const stored = (await call("file_status", {})).structuredContent.files.filter((f: any) => ids.includes(f.id));
    const html = `<!DOCTYPE html><html><body>${stored.map((f: any) => `<video src="${f.url}" controls></video>`).join("")}</body></html>`;
    const before = pages.length;
    const held = await call("publish_page", { title: "Grille", html });
    expect(held.isError).toBe(true);
    expect(held.content[0]!.text).toMatch(/3 original films/);
    expect(pages).toHaveLength(before);
    expect((await call("publish_page", { title: "Grille", html, keep_heavy_films: true })).isError).toBeFalsy();
    expect(pages).toHaveLength(before + 1);
  }, 60_000);
});
