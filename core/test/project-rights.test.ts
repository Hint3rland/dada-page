import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ArtifactServerBridge } from "../src/artifact-server.ts";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { Library } from "../src/library.ts";
import { LogMailer } from "../src/mail.ts";
import { Browser, connectAgent, fakeBridge, signInWithCode } from "./helpers.ts";

/**
 * Every brick follows the person's role in the project.
 * Camille owns the team. Nora is a member, outside the private project. Léa and Sam are guests:
 * Léa looks at the project "Ouvert", Sam edits the project "Atelier". Nobody but Camille is in "Privé".
 */
const PORT = 4977;
const base = `http://localhost:${PORT}`;
const RESOURCE = `${base}/connect/mcp`;
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
type Json = Record<string, any>;

describe("each brick follows the person's role in the project", () => {
  const store = new Store(":memory:");
  const lib = new Library(store.db);
  const mailer = new LogMailer();
  const team = store.createWorkspace("Studio Nord", "selfhost");
  const camille = store.createUser("camille@studio.test", "Camille");
  const nora = store.createUser("nora@studio.test", "Nora");
  const lea = store.createUser("lea@client.test", "Léa");
  const sam = store.createUser("sam@client.test", "Sam");
  const agents = new Map<string, string>();
  const id: Record<string, string> = {};
  let server: Server;

  /** One call as a person (what their browser may do) or as their agent. */
  const call = async (who: string, path: string, body?: unknown, method = body === undefined ? "GET" : "POST"): Promise<{ status: number; body: Json; text: string }> => {
    const token = agents.get(who);
    const headers: Record<string, string> = token ? { authorization: `Bearer ${token}` } : { "x-dada-internal-secret": "s3cret", "x-dada-user": who };
    const raw = Buffer.isBuffer(body);
    const r = await fetch(`${base}${path}`, { method, headers: { ...headers, "content-type": raw ? "image/png" : "application/json" }, ...(body === undefined ? {} : { body: raw ? new Uint8Array(body) : JSON.stringify(body) }) });
    const text = await r.text();
    let json: Json = {};
    try {
      json = JSON.parse(text) as Json;
    } catch {
      /* a file or a page */
    }
    return { status: r.status, body: json, text };
  };
  const status = async (who: string, path: string, body?: unknown, method?: string) => (await call(who, path, body, method)).status;

  beforeAll(async () => {
    store.addMember(team.id, camille.id, "owner");
    store.addMember(team.id, nora.id, "member");
    store.addMember(team.id, lea.id, "guest");
    store.addMember(team.id, sam.id, "guest");
    const owner = { userId: camille.id, workspaceId: team.id, role: "owner" as const };
    const folder = (name: string) => lib.createFolder(owner, { name }).id;
    Object.assign(id, { closed: folder("Privé"), open: folder("Ouvert"), other: folder("Atelier") });
    lib.access.setOpen(id.closed!, false);
    lib.access.setMember(id.open!, lea.id, "viewer", camille.id);
    lib.access.setMember(id.other!, sam.id, "editor", camille.id);
    for (const [ref, folderId] of [["art-closed", id.closed], ["art-open", id.open]] as const) lib.upsertItem(owner, { kind: "page", ref, title: `Page ${ref}`, folderId });
    const config = loadConfig({ DADA_PUBLIC_URL: base, DADA_DATA_DIR: ":memory:", DADA_INTERNAL_SECRET: "s3cret", CONNECTOR_RESOURCE_URL: RESOURCE });
    const { app } = await createApp(config, store, { mailer, bridge: fakeBridge() as unknown as ArtifactServerBridge, social: [] });
    await new Promise<void>((done) => (server = app.listen(PORT, () => done())));

    for (const u of [nora, lea, sam]) {
      const b = new Browser(() => base);
      await signInWithCode(b, mailer, u.email);
      agents.set(`agent of ${u.name}`, await connectAgent(base, b, RESOURCE, `Aide de ${u.name}`));
    }
    const board = await call(camille.email, "/id/api/canvas", { title: "Plan", folder_id: id.closed });
    const openBoard = await call(camille.email, "/id/api/canvas", { title: "Croquis", folder_id: id.open });
    id.board = board.body.canvas.id;
    id.openBoard = openBoard.body.canvas.id;
    for (const [name, folder_id] of [["closedSheet", id.closed], ["sheet", id.open], ["samSheet", id.other]] as const) {
      const r = await call(camille.email, "/id/api/sheet", { title: name, folder_id });
      expect(r.status).toBe(201);
      id[name] = r.body.sheet.id;
      id[`${name}Row`] = r.body.items.find((x: Json) => x.type === "row").id;
    }
  });
  afterAll(() => server.close());

  const outside = [nora.email, "agent of Nora", lea.email, "agent of Léa", sam.email, "agent of Sam"];

  it("answers for many pages at once", async () => {
    const ask = async (who: string) => (await call(who, "/id/api/library/rights", { refs: ["art-closed", "art-open", "art-new"] })).body.pages as Json;
    const [c, n, l] = [await ask(camille.email), await ask(nora.email), await ask("agent of Léa")];
    expect(c["art-closed"].rights).toContain("edit");
    expect(n["art-closed"].rights).toEqual([]);
    expect(n["art-new"]).toMatchObject({ filed: false, rights: expect.arrayContaining(["view", "edit"]) });
    expect(l["art-open"].rights).toEqual(["view"]);
    expect(l["art-new"].rights).toEqual([]);
  });

  it("keeps a filed page where it is for whoever cannot edit it", async () => {
    for (const who of [...outside, lea.email]) {
      await call(who, "/id/api/library/items", { kind: "page", ref: "art-closed", title: "Autre" });
      await call(who, "/id/api/library/items", { kind: "deck", ref: "art-closed", title: "Autre", folder_id: id.other });
    }
    const rows = store.db.prepare("SELECT title, folder_id FROM lib_items WHERE ref = 'art-closed'").all();
    expect(rows).toEqual([{ title: "Page art-closed", folder_id: id.closed }]);
  });

  it("comments: statuses are read with the page, written with the right to comment", async () => {
    const put = (who: string, page_id: string, thread: string) => status(who, `/id/api/comments/threads/${thread}`, { page_id, type: "created" });
    expect(await put(camille.email, "art-closed", "th-closed")).toBe(200);
    expect(await put(nora.email, "art-open", "th-open")).toBe(200);
    for (const who of outside) {
      expect(await status(who, "/id/api/comments/page/art-closed")).toBe(404);
      expect(await put(who, "art-closed", "th-closed")).toBe(404);
      expect((await call(who, "/id/api/comments/threads/batch", { thread_ids: ["th-closed"] })).body.threads).toEqual({});
      expect((await call(who, "/id/api/comments/events?after=0")).text).not.toContain("th-closed");
    }
    expect(await status(lea.email, "/id/api/comments/page/art-open")).toBe(200);
    expect(await put(lea.email, "art-open", "th-open")).toBe(403);
    // Naming another page does not open the thread.
    expect(await put(nora.email, "art-open", "th-closed")).toBe(404);
  });

  it("history: read with the page, written by editors", async () => {
    const save = (who: string, ref: string, content: string) => status(who, "/id/api/versions", { kind: "page", ref, title: "Page", content });
    expect(await save(camille.email, "art-closed", "<p>un</p>")).toBe(201);
    expect(await save(camille.email, "art-open", "<p>un</p>")).toBe(201);
    for (const who of outside) {
      expect(await status(who, "/id/api/versions/page/art-closed")).toBe(404);
      expect(await save(who, "art-closed", "<p>deux</p>")).toBe(404);
    }
    expect((await call(lea.email, "/id/api/versions/page/art-open")).body.versions).toHaveLength(1);
    expect(await save(lea.email, "art-open", "<p>deux</p>")).toBe(403);
    // Not filed yet: the team's, as before.
    expect(await save(nora.email, "art-new", "<p>un</p>")).toBe(201);
    expect(await status(nora.email, "/id/api/versions/page/art-new")).toBe(200);
    expect(await status(lea.email, "/id/api/versions/page/art-new")).toBe(404);
  });

  it("sheets: a reader reads, an editor writes, others see nothing", async () => {
    const rename = (who: string, sheet: string) => status(who, `/id/api/sheet/${id[sheet]}`, { title: "Budget" }, "PATCH");
    const drop = (who: string, sheet: string) => status(who, `/id/api/sheet/${id[sheet]}/ops`, { ops: [{ op: "del", id: id[`${sheet}Row`] }] });
    for (const who of outside) {
      expect(await status(who, `/id/api/sheet/${id.closedSheet}`)).toBe(404);
      expect(await rename(who, "closedSheet")).toBe(404);
    }
    for (const who of [lea.email, "agent of Léa"]) {
      expect(await status(who, `/id/api/sheet/${id.sheet}`)).toBe(200);
      expect(await rename(who, "sheet")).toBe(403);
      expect(await drop(who, "sheet")).toBe(403);
      expect(await status(who, `/id/api/sheet/${id.sheet}/versions`, { label: "Moi" })).toBe(403);
      expect(await status(who, `/id/api/sheet/${id.sheet}/ops`, { ops: [{ op: "put", item: { id: "c1", type: "comment", thread: [] } }] })).toBe(403);
      expect(await status(who, "/id/api/sheet", { title: "À moi" })).toBe(403);
    }
    expect(await rename(nora.email, "sheet")).toBe(200);
    expect(await rename("agent of Sam", "samSheet")).toBe(200);
  });

  it("sheets: whoever comments writes comments and nothing else", async () => {
    lib.access.setMember(id.open!, lea.id, "commenter", camille.id);
    const ops = (list: unknown[]) => status(lea.email, `/id/api/sheet/${id.sheet}/ops`, { ops: list });
    const comment = { op: "put", item: { id: "c2", type: "comment", row: id.sheetRow, thread: [{ text: "Bonjour" }] } };
    expect(await ops([comment])).toBe(200);
    expect(await ops([{ op: "patch", id: "c2", set: { resolved: true } }])).toBe(200);
    expect(await ops([comment, { op: "del", id: id.sheetRow }])).toBe(403);
    expect(await ops([{ op: "put", item: { ...comment.item, id: id.sheetRow } }])).toBe(403);
    lib.access.setMember(id.open!, lea.id, "viewer", camille.id);
  });

  it("sheets: a guest sees the people of their project, by name", async () => {
    const lists = (await call(camille.email, "/id/api/tags")).body.lists as Json[];
    const contacts = lists.find((l) => l.kind === "contacts")!.id;
    const add = (name: string, email: string) => call(camille.email, `/id/api/tags/lists/${contacts}/tags`, { name, fields: { email, phone: "0600000000" } });
    const used = (await add("Atelier Bleu", "bleu@contact.test")).body.tag.id;
    await add("Atelier Vert", "vert@contact.test");
    const edit = await call(camille.email, `/id/api/sheet/${id.sheet}/ops`, {
      ops: [
        { op: "put", item: { id: "who", type: "column", name: "Qui", kind: "people" } },
        { op: "cell", row: id.sheetRow, col: "who", value: [`t:${used}`] },
      ],
    });
    expect(edit.status).toBe(200);

    const mine = await call(nora.email, `/id/api/sheet/${id.sheet}`);
    expect(mine.text).toContain("vert@contact.test");
    for (const who of [lea.email, "agent of Léa"]) {
      for (const path of [`/id/api/sheet/${id.sheet}`, `/id/api/sheet/${id.sheet}/changes?since=0&tags_since=0`, `/id/api/tags?sheet=${id.sheet}`]) {
        const r = await call(who, path);
        expect(r.status).toBe(200);
        expect(r.text).toContain("Atelier Bleu");
        for (const kept of ["Atelier Vert", "@contact.test", "@studio.test", "0600000000", '"Nora"', '"Sam"']) expect(r.text).not.toContain(kept);
      }
      expect((await call(who, "/id/api/tags")).text).not.toContain("Atelier");
      const folder = await call(who, `/id/api/mediatheque/lists?folder=${id.open}`);
      expect(folder.text).not.toContain("@contact.test");
    }
  });

  it("lists: a project's lists stay in it, the team's are changed by the team", async () => {
    const list = (await call(camille.email, "/id/api/tags/lists", { name: "Phases", folder_id: id.closed })).body.list.id as string;
    await call(camille.email, `/id/api/tags/lists/${list}/tags`, { name: "Repérage secret" });
    for (const who of outside) {
      expect(await status(who, `/id/api/tags/lists/${list}/tags`, { name: "Autre" })).toBe(404);
      expect(await status(who, `/id/api/tags/lists/${list}`, { name: "Autre" }, "PATCH")).toBe(404);
    }
    expect((await call(nora.email, `/id/api/sheet/${id.sheet}/changes?since=0&tags_since=0`)).text).not.toContain("Repérage secret");
    const shared = (await call(camille.email, "/id/api/tags/lists", { name: "Lieux" })).body.list.id as string;
    const quay = (await call(nora.email, `/id/api/tags/lists/${shared}/tags`, { name: "Quai", color: "green" })).body.tag;
    expect(await status(lea.email, `/id/api/tags/lists/${shared}/tags`, { name: "Pont" })).toBe(403);
    expect(await status(sam.email, `/id/api/tags/lists/${shared}/tags`, { name: "Pont" })).toBeLessThan(300);
    expect((await call(sam.email, `/id/api/tags/lists/${shared}/tags`, { name: "Quai", color: "red" })).body.tag).toMatchObject({ id: quay.id, color: "green" });
    expect(await status(sam.email, `/id/api/tags/lists/${shared}`, {}, "DELETE")).toBe(403);
  });

  it("canvas: its images follow it", async () => {
    const drop = async (board: string, extra: number) => (await call(camille.email, `/id/api/canvas/${board}/files`, Buffer.concat([PNG, Buffer.from([extra])]))).body.url as string;
    const [closed, open] = [await drop(id.board!, 1), await drop(id.openBoard!, 2)];
    expect(await status(camille.email, closed)).toBe(200);
    for (const who of outside) {
      expect(await status(who, closed)).toBe(404);
      expect(await status(who, `/id/api/canvas/${id.board}`)).toBe(404);
    }
    expect(await status(nora.email, open)).toBe(200);
    expect(await status("agent of Léa", open)).toBe(200);
    expect(await status(sam.email, open)).toBe(404);
  });

  it("media: the list follows the projects, a file's own address stays open", async () => {
    const send = async (who: string, name: string, n: number, folder_id?: string | null) => {
      const f = (await call(who, "/id/api/media/files", { name, mime: "image/png", data_base64: Buffer.concat([PNG, Buffer.from([n])]).toString("base64") })).body;
      if (folder_id) expect(await status(who, "/id/api/mediatheque/items", { file_id: f.id, folder_id })).toBeLessThan(300);
      return f as Json;
    };
    const closed = await send(camille.email, "prive.png", 3, id.closed);
    const open = await send(camille.email, "ouvert.png", 4, id.open);
    const loose = await send(camille.email, "libre.png", 5);
    const own = await send(sam.email, "sam.png", 6);
    const names = async (who: string) => ((await call(who, "/id/api/media")).body.files as Json[]).map((f) => f.id);
    expect(await names(camille.email)).toEqual(expect.arrayContaining([closed.id, open.id, loose.id, own.id]));
    expect(await names(nora.email)).toEqual(expect.arrayContaining([open.id, loose.id]));
    expect(await names("agent of Nora")).not.toContain(closed.id);
    expect(await names("agent of Léa")).toEqual([open.id]);
    expect(await names(sam.email)).toEqual([own.id]);
    for (const who of outside) expect(await status(who, `/id/api/media/${closed.id}`)).toBe(404);
    // Shared pages show their images to people without an account.
    expect((await fetch(new URL(new URL(closed.url, base).pathname, base))).status).toBe(200);
  });

  it("mentions: a guest finds the people of their projects, without their e-mail", async () => {
    const people = async (who: string, q = "") => (await call(who, `/id/api/mentions/people?q=${q}`)).body.people as Json[];
    expect((await people(nora.email)).map((p) => p.email)).toContain(sam.email);
    const found = await people(lea.email);
    expect(found.map((p) => p.id).sort()).toEqual([camille.id, lea.id].sort());
    expect(found.find((p) => p.id === camille.id)!.email).toBe("");
    expect(await people(lea.email, "studio.test")).toEqual([]);
  });

  it("living pages: shared data follows the page", async () => {
    const write = (who: string, page: string) => status(who, `/id/api/live/pages/${page}/data`, { key: "votes", value: 1, scope: "shared" }, "PUT");
    expect(await write("agent of Nora", "art-open")).toBe(200);
    for (const who of outside) {
      expect(await status(who, "/id/api/live/pages/art-closed/data")).toBe(404);
      expect(await write(who, "art-closed")).toBe(404);
    }
    expect((await call(lea.email, "/id/api/live/pages/art-open/data")).text).toContain("votes");
    expect(await write("agent of Léa", "art-open")).toBe(403);
  });
});
