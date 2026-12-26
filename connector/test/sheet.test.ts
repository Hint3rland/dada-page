import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { existsSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ArtifactServerClient } from "../src/artifact-server.js";
import { LibraryClient } from "../src/library.js";
import { createServer } from "../src/server.js";
import { sheetCard } from "../src/sheet-tools.js";

const CORE = new URL("../../core/", import.meta.url);
const withCore = existsSync(new URL("node_modules/express", CORE));
const load = (file: string): Promise<any> => import(new URL(`src/${file}`, CORE).href);

describe.skipIf(!withCore)("sheet tools, against core", () => {
  let close: () => void;
  let mcp: Client;
  let base = "";
  let cookie = "";
  let library: LibraryClient;
  let sheetId = "";

  beforeAll(async () => {
    const [{ createApp }, { loadConfig }, { Store }, { Library }] = await Promise.all([load("app.ts"), load("config.ts"), load("db.ts"), load("library.ts")]);
    const config = loadConfig({ DADA_PUBLIC_URL: "http://localhost:4997", DADA_DATA_DIR: ":memory:", DADA_INTERNAL_SECRET: "s3cret" });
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
    library = new LibraryClient(`${base}/id`, { internalSecret: "s3cret", user: "lea@example.com" });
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

  it("creates a sheet in a project, with typed columns and first rows", async () => {
    const r = await call("create_sheet", {
      title: "Planning tournage",
      folder: "Nuit Blanche",
      columns: [
        { name: "Tâche", kind: "text" },
        { name: "Statut", kind: "status" },
        { name: "Qui", kind: "people" },
        { name: "Lieu", kind: "tags", list: "Lieux", options: ["Quai de Seine"] },
        { name: "Début", kind: "date" },
        { name: "Fin", kind: "date" },
        { name: "Doc", kind: "link" },
      ],
      rows: [
        { Tâche: "Repérages", Statut: "En cours", Qui: ["Léa"], Lieu: "Quai de Seine, Toit Pigalle", Début: "09/12/2026", Fin: "2026-12-18", Doc: "Notes du 9 déc." },
        { Tâche: "Essais caméra", Statut: "À faire", Qui: "Tom Berger" },
      ],
    });
    const text = r.content[0]!.text;
    expect(text).toContain('in "Nuit Blanche"');
    expect(text).toContain("Toit Pigalle (Lieux)");
    expect(text).toContain("Tom Berger (Contacts)");
    expect(text).toMatch(/\| Repérages \| En cours \| Léa \| Quai de Seine, Toit Pigalle \| 2026-12-09 \| 2026-12-18 \| Notes du 9 déc\. \|/);
    expect(text).toContain('"Lieu" [c4] tags from list "Lieux" (project)');
    sheetId = r.structuredContent.sheet_id;
    // No card in the chat for the work itself; the drawing of one stays ready.
    expect((r as any)._meta?.["dada/card"]).toBeUndefined();
    const card = sheetCard(await library.core("GET", `/sheet/${sheetId}`), "https://dada.example");
    expect(card.kind).toBe("sheet");
    expect(card.columns.map((c: any) => c.name).slice(0, 3)).toEqual(["Tâche", "Statut", "Qui"]);
    expect(card.rows[0].cells.slice(0, 3)).toEqual(["Repérages", "En cours", "Léa"]);
    expect(card.rows[0].colors[1]).toMatch(/^[a-z]+$/);
    expect(card.total).toBe(2);
    // a person sees it in the library, in the project
    const tree = await (await fetch(`${base}/id/api/library/tree`, { headers: { cookie } })).json();
    const item = tree.items.find((i: any) => i.kind === "sheet" && i.title === "Planning tournage");
    expect(tree.folders.find((f: any) => f.id === item.folder_id).title).toBe("Nuit Blanche");
  });

  it("edits by names, adds a kanban view and a comment, then saves a version", async () => {
    const r = await call("edit_sheet", {
      sheet_id: sheetId,
      changes: [
        { action: "update_row", row: "Essais caméra", values: { Statut: "En cours", Début: "2026-12-23" } },
        { action: "add_column", name: "Budget", kind: "number" },
        { action: "add_row", id: "son", after: "Repérages", values: { Tâche: "Prise de son", Budget: 300 } },
        { action: "add_view", name: "Par lieu", layout: "kanban", group: "Lieu" },
        { action: "comment", row: "son", text: "Qui a le Zoom ?" },
      ],
      version_label: "Planning revu",
    });
    expect(r.content[0]!.text).toContain('Version 1 saved: "Planning revu"');
    const read = (await call("read_sheet", { sheet_id: sheetId })).content[0]!.text;
    expect(read).toMatch(/\| son \| Prise de son \|/);
    expect(read).toContain('"Par lieu" [');
    expect(read).toContain('grouped by "Lieu"');
    expect(read).toMatch(/row son: .*"Qui a le Zoom \?"/);
    // the order: Prise de son right after Repérages
    expect(read.indexOf("Prise de son")).toBeLessThan(read.indexOf("Essais caméra"));
  });

  it("keeps tags shared: list_tags shows them, save_tag renames everywhere", async () => {
    const lists = (await call("list_tags", { sheet_id: sheetId })).content[0]!.text;
    expect(lists).toMatch(/List "Lieux" \[lst_.+\] project: Quai de Seine \[tag_.+\], Toit Pigalle/);
    expect(lists).toMatch(/Contacts "Contacts".*Tom Berger/);
    const id = /Toit Pigalle \[(tag_[^\]]+)\]/.exec(lists)![1];
    await call("save_tag", { list: "Lieux", tag_id: id, name: "Toit de Pigalle", color: "blue" });
    const contact = await call("save_tag", { list: "Contacts", name: "Nina Roy", fields: { role: "Productrice", email: "nina@prod.test" } });
    expect(contact.content[0]!.text).toContain('in "Contacts"');
    const read = (await call("read_sheet", { sheet_id: sheetId })).content[0]!.text;
    expect(read).toContain("Toit de Pigalle");
    expect(read).toContain("contacts: Tom Berger, Nina Roy");
  });

  it("explains a mistake instead of breaking the sheet", async () => {
    const r = (await mcp.callTool({ name: "edit_sheet", arguments: { sheet_id: sheetId, changes: [{ action: "update_row", row: "nope", values: { Tâche: "x" } }] } })) as { isError?: boolean; content: { text: string }[] };
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toContain('No row "nope"');
    const c = (await mcp.callTool({ name: "edit_sheet", arguments: { sheet_id: sheetId, changes: [{ action: "update_row", row: "son", values: { Couleur: "x" } }] } })) as { isError?: boolean; content: { text: string }[] };
    expect(c.content[0]!.text).toContain('No column "Couleur"');
  });
});
