import express from "express";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ArtifactServerBridge } from "../src/artifact-server.ts";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { Library } from "../src/library.ts";
import { LogMailer } from "../src/mail.ts";
import { Browser, fakeBridge, listen, signInWithCode } from "./helpers.ts";

/**
 * A Doc, a Canvas and a Web page shared by link, in a project whose files are private ("Film"). They show a photo of the
 * project, one that only this project's pages show, and one of another private project ("Famille").
 */
const PORT = 4972;
const base = `http://localhost:${PORT}`;
/** Canvases take https addresses only: the public address of this server in these tests. */
const site = "https://dada.test";
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
type Json = Record<string, any>;

describe("private files in a page shared by link", () => {
  const store = new Store(":memory:");
  const lib = new Library(store.db);
  const mailer = new LogMailer();
  const camille = new Browser(() => base);
  const file: Record<"ours" | "shown" | "theirs" | "both", string> = { ours: "", shown: "", theirs: "", both: "" };
  const link: Record<string, string> = {};
  let teamId = "";
  let film = "";
  let family = "";
  let server: Server;
  let connector: { url: string; close: () => void };

  const make = async (path: string, body: unknown, method = "POST"): Promise<Json> => {
    const r = await fetch(`${base}${path}`, { method, headers: { cookie: camille.cookie, origin: base, "content-type": "application/json" }, body: JSON.stringify(body) });
    const text = await r.text();
    expect(r.ok, `${path} ${text}`).toBe(true);
    return JSON.parse(text) as Json;
  };
  const setPrivate = (project: string, on: boolean) => lib.access.setFilesPrivate(project, on);
  const idOf = (url: string) => /med_[a-f0-9]{32}/.exec(url)![0];
  const visit = async (path: string) => {
    const r = await fetch(`${base}${path}`);
    return { status: r.status, html: await r.text() };
  };
  /** The address a page gives for a file, as a visitor without an account opens it. */
  const opens = async (html: string, url: string) => {
    const at = new RegExp(`/id/media/${idOf(url)}[^"')\\s]*`).exec(html);
    expect(at, "the page shows the file").not.toBeNull();
    return (await fetch(`${base}${at![0]}`)).status;
  };
  const shows = (url: string, ref: string) => {
    const item = store.db.prepare("SELECT id FROM mediatheque_items WHERE source_file = ?").get(idOf(url)) as { id: string };
    store.db.prepare("INSERT INTO mediatheque_uses (item_id, workspace_id, src_kind, src_ref, seen_at) VALUES (?, ?, 'write', ?, '')").run(item.id, teamId, ref);
  };
  const pictures = () => Object.entries(file).map(([name, url]) => `![${name}](${url})`);

  beforeAll(async () => {
    const c = express();
    c.get("/internal/export/write/:id", (_req, res) => void res.json({ title: "Note", markdown: pictures().join("\n\n") }));
    c.get("/internal/export/page/:id", (_req, res) => void res.json({ html: Object.values(file).map((url) => `<img src="${url}">`).join("") }));
    connector = await listen(c);
    const team = store.createWorkspace("Studio Nord", "selfhost");
    teamId = team.id;
    const user = store.createUser("camille@studio.test", "Camille");
    store.addMember(team.id, user.id, "owner");
    const owner = { userId: user.id, workspaceId: team.id, role: "owner" as const };
    film = lib.createFolder(owner, { name: "Film" }).id;
    family = lib.createFolder(owner, { name: "Famille" }).id;
    lib.upsertItem(owner, { kind: "write", ref: "doc_film", title: "Note", folderId: film });
    lib.upsertItem(owner, { kind: "write", ref: "doc_family", title: "Arbre", folderId: family });
    lib.upsertItem(owner, { kind: "write", ref: "doc_loose", title: "Vrac" });
    lib.upsertItem(owner, { kind: "page", ref: "art_film", title: "Site", folderId: film });
    const config = loadConfig({ DADA_PUBLIC_URL: base, DADA_DATA_DIR: ":memory:", DADA_INTERNAL_SECRET: "s3cret", DADA_CONNECTOR_INTERNAL_URL: connector.url });
    const { app } = await createApp(config, store, { mailer, bridge: fakeBridge() as unknown as ArtifactServerBridge, social: [] });
    await new Promise<void>((done) => (server = app.listen(PORT, () => done())));
    await signInWithCode(camille, mailer, "camille@studio.test");

    const add = async (name: string, folder_id?: string) => {
      const r = await fetch(`${base}/id/api/media/files`, { method: "POST", headers: { "x-dada-internal-secret": "s3cret", "x-dada-user": "camille@studio.test", "content-type": "application/json" }, body: JSON.stringify({ name, data_base64: PNG }) });
      const { url } = (await r.json()) as { url: string };
      await make("/id/api/mediatheque/items", { file_id: idOf(url), ...(folder_id ? { folder_id } : {}) });
      return url;
    };
    file.ours = await add("quai.png", film);
    file.shown = await add("toit.png");
    file.theirs = await add("arbre.png", family);
    file.both = await add("deux.png");
    // As the indexer records them: two files are shown by Famille first, then every one by the Doc of Film.
    for (const url of [file.theirs, file.both]) shows(url, "doc_family");
    for (const url of Object.values(file)) shows(url, "doc_film");
    setPrivate(film, true);
    setPrivate(family, true);

    const canvas = (await make("/id/api/canvas", { title: "Croquis", folder_id: film })).canvas.id as string;
    const image = (id: string, url: string, page: string) => ({ op: "put", node: { id, type: "image", page, x: 0, y: 0, w: 200, h: 200, src: site + new URL(url).pathname } });
    await make(`/id/api/canvas/${canvas}/ops`, { ops: [image("a", file.ours, "p1"), image("b", file.theirs, "p1")] });
    for (const [name, kind, ref] of [["doc", "write", "doc_film"], ["loose", "write", "doc_loose"], ["board", "board", canvas], ["page", "page", "art_film"]] as const)
      link[name] = new URL((await make(`/id/api/share/${kind}/${ref}`, { active: true, lock: "public", allow_download: true }, "PUT")).link.url).pathname;
  }, 30_000);
  afterAll(() => {
    server?.close();
    connector?.close();
  });

  it("shows a visitor the Doc's pictures of its own project", async () => {
    expect((await fetch(file.ours)).status).toBe(401);
    const { html } = await visit(link.doc!);
    expect(await opens(html, file.ours)).toBe(200);
    expect(await opens(html, file.shown)).toBe(200);
  });

  it("does the same in the frame of a Web page", async () => {
    const { html } = await visit(`${link.page!}/page`);
    expect(await opens(html, file.ours)).toBe(200);
    expect(await opens(html, file.theirs)).toBe(401);
  });

  it("keeps the pictures of another private project closed, even pasted in the Doc", async () => {
    const { html } = await visit(link.doc!);
    expect(await opens(html, file.theirs)).toBe(401);
    // Filed nowhere: it belongs to the first page that showed it, in the other project.
    expect(await opens(html, file.both)).toBe(401);
    // The other project opens its files again: nothing to protect there any more, Film still shows it.
    setPrivate(family, false);
    expect(await opens((await visit(link.doc!)).html, file.theirs)).toBe(200);
    setPrivate(family, true);
  });

  it("gives no key from a Doc filed in no project", async () => {
    const { status, html } = await visit(link.loose!);
    expect(status).toBe(200);
    for (const url of Object.values(file)) expect(await opens(html, url)).toBe(401);
  });

  it("does the same on a Canvas", async () => {
    const { html } = await visit(link.board!);
    expect(await opens(html, file.ours)).toBe(200);
    expect(await opens(html, file.theirs)).toBe(401);
  });

  it("gives nothing before the lock is open, nor once the link is closed", async () => {
    await make("/id/api/share/write/doc_film", { lock: "password", password: "quai-lune-nord-42" }, "PUT");
    const shut = await visit(link.doc!);
    expect(shut.status).toBe(401);
    expect(shut.html).not.toContain("/id/media/");
    const guest = new Browser(() => base);
    await guest.post(`${link.doc}/password`, { password: "quai-lune-nord-42" });
    expect(await opens(await (await guest.get(link.doc!)).text(), file.ours)).toBe(200);
    await make("/id/api/share/write/doc_film", { active: false }, "PUT");
    const closed = await guest.get(link.doc!);
    expect(closed.status).toBe(410);
    expect(await closed.text()).not.toContain("/id/media/");
    await make("/id/api/share/write/doc_film", { active: true, lock: "public" }, "PUT");
  });

  it("never writes a key in a file taken away", async () => {
    const { unzipSync, strFromU8 } = await import("fflate");
    const get = async (path: string) => {
      const r = await fetch(`${base}${path}`);
      expect(r.status, path).toBe(200);
      return Buffer.from(await r.arrayBuffer());
    };
    const word = unzipSync(await get(`${link.doc}/get/docx`));
    const board = await get(`${link.board}/get/svg`);
    const texts = [(await get(`${link.doc}/get/md`)).toString(), ...Object.entries(word).filter(([n]) => /\.(xml|rels)$/.test(n)).map(([, b]) => strFromU8(b)), ...(board.subarray(0, 2).toString() === "PK" ? Object.values(unzipSync(board)).map((b) => strFromU8(b)) : [board.toString()])];
    expect(texts.join("\n")).toContain(idOf(file.ours));
    expect(texts.join("\n")).not.toMatch(/med_[a-f0-9]{32}~/);
  });
});
