import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ArtifactServerClient } from "../src/artifact-server.js";
import { LibraryClient } from "../src/library.js";
import { createServer } from "../src/server.js";

const CORE = new URL("../../core/", import.meta.url);
const withCore = existsSync(new URL("node_modules/express", CORE));
const hasFfmpeg = (() => { try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); return true; } catch { return false; } })();
const load = (file: string): Promise<any> => import(new URL(`src/${file}`, CORE).href);

describe.skipIf(!withCore || !hasFfmpeg)("media library tools, against core", () => {
  let close: () => void;
  let mcp: Client;
  let base = "";
  let cookie = "";
  let dir = "";

  beforeAll(async () => {
    const [{ createApp }, { loadConfig }, { Store }, { Library }] = await Promise.all([load("app.ts"), load("config.ts"), load("db.ts"), load("library.ts")]);
    const config = loadConfig({ DADA_PUBLIC_URL: "http://localhost:4996", DADA_DATA_DIR: (dir = mkdtempSync(join(tmpdir(), "mtq-"))), DADA_INTERNAL_SECRET: "s3cret" });
    const store = new Store(":memory:");
    const ws = store.createWorkspace("Studio", "selfhost");
    const lea = store.createUser("lea@example.com", "Léa", "lea-password-1");
    store.addMember(ws.id, lea.id, "owner");
    cookie = `dada_session=${store.createSession(lea.id)}`;
    const lib = new Library(store.db);
    const viewer = { userId: lea.id, workspaceId: ws.id, role: "owner" };
    const f = lib.ensurePath(viewer, "Nuit Blanche");
    lib.upsertItem(viewer, { kind: "page", ref: "art_b2", title: "Piste B2", folderId: f.id });
    store.addMember(ws.id, store.createUser("sam@example.com", "Sam Okafor").id, "member");
    lib.upsertItem(viewer, { kind: "write", ref: "doc_1", title: "Notes du 9 déc.", url: "/id/write/d/doc_1", folderId: f.id });
    const { app } = await createApp(config, store, { ai: null });
    const server = app.listen(0);
    await new Promise((r) => server.once("listening", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    close = () => server.close();
    const library = new LibraryClient(`${base}/id`, { internalSecret: "s3cret", user: "lea@example.com" });
    const mcpServer = createServer({ client: {} as ArtifactServerClient, library });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await mcpServer.connect(a);
    mcp = new Client({ name: "test", version: "0" });
    await mcp.connect(b);
  });
  afterAll(() => close());

  const call = async (name: string, args: Record<string, unknown>) => {
    const r = (await mcp.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean; structuredContent?: any };
    if (r.isError) throw new Error(r.content[0]!.text);
    return r;
  };

  const jpg = (color: string) => {
    const out = join(dir, `${color}.jpg`);
    execFileSync("ffmpeg", ["-y", "-v", "error", "-f", "lavfi", "-i", `color=c=${color}:s=800x600`, "-frames:v", "1", out]);
    return readFileSync(out).toString("base64");
  };
  const upload = async (name: string, color: string) => {
    const res = await fetch(`${base}/id/api/media/files`, { method: "POST", headers: { "x-dada-internal-secret": "s3cret", "x-dada-user": "lea@example.com", "content-type": "application/json" }, body: JSON.stringify({ name, data_base64: jpg(color) }) });
    return ((await res.json()) as { id: string }).id;
  };
  let ids: string[] = [];

  it("files media in a project, with tags, a status and an original on a disk", async () => {
    const a = await upload("IMG_1.jpg", "red");
    const b = await upload("IMG_2.jpg", "blue");
    const r = await call("add_media", {
      folder: "Nuit Blanche/Repérages",
      origin: { kind: "disk", label: "Disque repérages", path: "Repérages/Jour 1" },
      tags: ["Lieux/Quai de Seine"],
      made_with: { technique: "Image générée", context: [{ name: "Référence", value: "Plan 3" }] },
      items: [{ file_id: a, status: "Référence", tags: [{ list: "Personnes", name: "Inès" }], made_with: { model: "Modèle 2", prompt: "Un quai la nuit" } }, { file_id: b }],
    });
    expect(r.content[0]!.text).toMatch(/Filed 2 of 2 media/);
    ids = r.structuredContent.items.map((m: any) => m.id);
    expect(r.structuredContent.items[0]).toMatchObject({ folder_path: ["Nuit Blanche", "Repérages"], status: { name: "Référence" }, original: { where: "disk", label: "Disque repérages" } });
    expect(r.structuredContent.items[0].tags.map((t: any) => `${t.list}/${t.name}`).sort()).toEqual(["Lieux/Quai de Seine", "Personnes/Inès"]);
  });

  it("lists a project's media as cards, then filters by tag and reads one", async () => {
    const all = (await call("list_media", { folder: "Nuit Blanche" })).content[0]!.text;
    expect(all).toMatch(/2 media/);
    expect(all).toMatch(/Lieux: Quai de Seine \(2\)/);
    expect(all).toMatch(/Left to sort \(no tag\): 0/);
    const some = await call("list_media", { folder: "Nuit Blanche", tags: ["Inès"] });
    expect(some.structuredContent.items.map((m: any) => m.id)).toEqual([ids[0]]);
    const one = (await call("read_media", { id: ids[0]! })).content[0]!.text;
    expect(one).toMatch(/original on disk "Disque repérages"/);
    expect(one).toMatch(/Made with: Image générée; Modèle 2; prompt: Un quai la nuit; Référence: Plan 3/);
    expect(one).toMatch(/Added by: Léa with /);
    // Whole addresses: a page is shown from another domain, where /id/media/… alone finds nothing.
    let ready: any;
    await expect.poll(async () => (ready = (await call("read_media", { id: ids[0]! })).structuredContent).preview_state, { timeout: 15_000 }).toBe("ready");
    const listed = (await call("list_media", { folder: "Nuit Blanche", tags: ["Inès"] })).structuredContent.items[0];
    for (const m of [ready, listed]) {
      for (const url of [m.thumb_url, m.preview_url]) {
        expect(url.startsWith(`${base}/id/media/med_`)).toBe(true);
        expect((await fetch(url)).status).toBe(200);
      }
    }
    await call("tag_media", { ids: [ids[0]!], made_with: { by: "Nora" } });
    expect((await call("read_media", { id: ids[0]! })).structuredContent.made_with).toMatchObject({ by: "Nora", model: "Modèle 2" });
  }, 20_000);

  it("tags, sets the status and moves several at once", async () => {
    const r = await call("tag_media", { ids, add_tags: ["Lieux/Toit Pigalle"], remove_tags: ["Lieux/Quai de Seine"], status: "Sélection", folder: "Nuit Blanche/Sélection" });
    expect(r.content[0]!.text).toMatch(/Changed 2 of 2/);
    const sel = await call("list_media", { folder: "Nuit Blanche/Sélection", status: ["Sélection"] });
    expect(sel.structuredContent.total).toBe(2);
    expect(sel.structuredContent.items.every((m: any) => m.tags.some((t: any) => t.name === "Toit Pigalle") && !m.tags.some((t: any) => t.name === "Quai de Seine"))).toBe(true);
    const bad = (await mcp.callTool({ name: "list_media", arguments: { folder: "Nulle part" } })) as { isError?: boolean; content: { text: string }[] };
    expect(bad.isError).toBe(true);
  });
});
