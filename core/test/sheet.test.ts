import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ArtifactServerBridge } from "../src/artifact-server.ts";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { Library } from "../src/library.ts";
import { LogMailer } from "../src/mail.ts";
import { Sheets, type SheetActor } from "../src/sheet.ts";
import { Browser, connectAgent, fakeBridge, signInWithCode } from "./helpers.ts";

const PORT = 4986;

describe("sheet model", () => {
  const clock = Date.parse("2026-12-17T09:00:00Z");
  const store = new Store(":memory:");
  const sheets = new Sheets(store.db, () => new Date(clock));
  const lea: SheetActor = { userId: "u_lea", userName: "Léa", workspaceId: "ws", agent: null };
  const claude: SheetActor = { ...lea, agent: "Claude" };
  const other: SheetActor = { userId: "u_x", userName: "X", workspaceId: "ws2", agent: null };

  it("creates a sheet with columns, rows and three views", () => {
    const { sheet, items } = sheets.create(lea, { title: "Planning" });
    expect(sheet.title).toBe("Planning");
    const types = items.map((i) => i.type);
    expect(types.filter((t) => t === "column").length).toBeGreaterThan(2);
    expect(items.filter((i) => i.type === "view").map((v) => v.layout)).toEqual(["table", "kanban", "timeline"]);
    expect(() => sheets.read(other, sheet.id)).toThrow(/not found/i);
  });

  it("writes typed cells and refuses values that do not fit the column", () => {
    const { sheet, items } = sheets.create(lea, { title: "Typed" });
    const row = items.find((i) => i.type === "row")!;
    sheets.apply(lea, sheet.id, [
      { op: "put", item: { id: "n", type: "column", name: "Budget", kind: "number" } },
      { op: "put", item: { id: "d", type: "column", name: "Jour", kind: "date" } },
      { op: "put", item: { id: "ok", type: "column", name: "Validé", kind: "check" } },
    ]);
    const out = sheets.apply(claude, sheet.id, [
      { op: "cell", row: row.id, col: "n", value: 1200 },
      { op: "cell", row: row.id, col: "d", value: "2026-12-20" },
      { op: "cell", row: row.id, col: "ok", value: true },
    ]);
    const r = out.items.find((i) => i.id === row.id)!;
    expect(r.cells).toMatchObject({ n: 1200, d: "2026-12-20", ok: true });
    expect(r.updated_by).toMatchObject({ agent: "Claude" });
    expect(() => sheets.apply(lea, sheet.id, [{ op: "cell", row: row.id, col: "d", value: "demain" }])).toThrow();
    expect(() => sheets.apply(lea, sheet.id, [{ op: "cell", row: row.id, col: "zz", value: 1 }])).toThrow();
  });

  it("shares tag lists across sheets: rename once, it changes everywhere", () => {
    const list = sheets.createList(lea, { name: "Lieux" });
    const a = sheets.saveTag(lea, list.id, { name: "Quai de Seine", color: "green" });
    expect(sheets.saveTag(lea, list.id, { name: "quai de seine" }).id).toBe(a.id);
    sheets.saveTag(lea, list.id, { tag_id: a.id, name: "Quai de la Seine" });
    expect(sheets.tag("ws", a.id)).toMatchObject({ name: "Quai de la Seine", color: "green" });
    expect(sheets.lists("ws", []).lists.some((l) => l.id === list.id)).toBe(true);
    expect(sheets.lists("ws2", []).lists.some((l) => l.id === list.id)).toBe(false);
    // A list still used by a column cannot be deleted.
    const { sheet } = sheets.create(lea, { title: "Uses" });
    sheets.apply(lea, sheet.id, [{ op: "put", item: { id: "lieu", type: "column", name: "Lieu", kind: "tags", list: list.id } }]);
    expect(() => sheets.deleteList(lea, list.id)).toThrow();
  });

  it("keeps versions and restores one", () => {
    const { sheet, items } = sheets.create(lea, { title: "Versions" });
    const row = items.find((i) => i.type === "row")!;
    const v1 = sheets.saveVersion(lea, sheet.id, "Avant");
    sheets.apply(lea, sheet.id, [{ op: "del", id: row.id }]);
    expect(sheets.read(lea, sheet.id).items.some((i) => i.id === row.id)).toBe(false);
    expect(sheets.versionIfChanged(lea, sheet.id, "Même")).not.toBeNull();
    expect(sheets.versionIfChanged(lea, sheet.id, "Encore")).toBeNull();
    sheets.restore(lea, sheet.id, v1.n);
    expect(sheets.read(lea, sheet.id).items.some((i) => i.id === row.id)).toBe(true);
  });
});

describe("sheet over HTTP: the agent edits by names, restricted projects stay closed", () => {
  const config = loadConfig({ DADA_PUBLIC_URL: `http://localhost:${PORT}`, DADA_DATA_DIR: ":memory:", DADA_INTERNAL_SECRET: "s3cret" });
  const store = new Store(":memory:");
  const mailer = new LogMailer();
  const base = `http://localhost:${PORT}`;
  const owner = new Browser(() => base);
  const partner = new Browser(() => base);
  let close: () => void;
  let token = "";
  let secretFolder = "";
  const call = (path: string, body?: unknown, method = body ? "POST" : "GET") =>
    fetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });

  beforeAll(async () => {
    const { app } = await createApp(config, store, { mailer, bridge: fakeBridge() as unknown as ArtifactServerBridge, social: [] });
    const server = app.listen(PORT);
    await new Promise((r) => server.once("listening", r));
    close = () => server.close();
    const ws = store.createWorkspace("Studio", "selfhost");
    const a = store.createUser("camille@studio.test", "Camille");
    const b = store.createUser("nora@studio.test", "Nora");
    store.addMember(ws.id, a.id, "owner");
    store.addMember(ws.id, b.id, "member");
    const lib = new Library(store.db);
    const viewer = { userId: a.id, workspaceId: ws.id, role: "owner" as const };
    const f = lib.createFolder(viewer, { name: "Secret" });
    lib.setAccess(viewer, f.id, { restricted: true, userIds: [] });
    secretFolder = f.id;
    await signInWithCode(owner, mailer, "camille@studio.test");
    await signInWithCode(partner, mailer, "nora@studio.test");
    token = await connectAgent(base, owner, config.connectorResource!, "Claude Studio");
  });
  afterAll(() => close());

  it("the agent makes a sheet, fills it with names, and the person opens it", async () => {
    const res = await call("/id/api/sheet", { title: "Casting" });
    expect(res.status).toBe(201);
    const made = (await res.json()) as { sheet: { id: string }; link: string };
    expect(made.link).toBe(`/id/sheet/${made.sheet.id}`);
    const edit = await call(`/id/api/sheet/${made.sheet.id}/edit`, {
      changes: [
        { action: "add_column", name: "Rôle", kind: "tags", list: "Rôles" },
        { action: "add_row", values: { Nom: "Essai lumière", Statut: "En cours", Qui: ["Nora", "Nina Roy"], Rôle: ["Chef op"], Début: "20/12/2026" } },
      ],
    });
    expect(edit.status).toBe(200);
    const out = (await edit.json()) as { created_tags: string[]; warnings: string[] };
    expect(out.created_tags).toEqual(expect.arrayContaining(["Chef op (Rôles)", "Nina Roy (Contacts)"]));
    const full = (await (await call(`/id/api/sheet/${made.sheet.id}`)).json()) as { items: { type: string; cells?: Record<string, unknown> }[]; people: { name: string; ref: string }[] };
    const row = full.items.find((i) => i.type === "row" && Object.values(i.cells ?? {}).includes("Essai lumière"))!;
    const who = Object.values(row.cells!).find((v) => Array.isArray(v) && (v as string[]).some((x) => x.startsWith("u:"))) as string[];
    expect(who.some((r) => full.people.find((p) => p.ref === r)?.name === "Nora")).toBe(true);
    expect(Object.values(row.cells!)).toContain("2026-12-20");
    const page = await owner.get(made.link);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("/id/sheet-app/sheet.js");
    const tree = (await (await call("/id/api/library/tree")).json()) as { items: { kind: string; title: string }[] };
    expect(tree.items.some((i) => i.kind === "sheet" && i.title === "Casting")).toBe(true);
  });

  it("a sheet in a restricted project stays closed to others", async () => {
    const res = await call("/id/api/sheet", { title: "Confidentiel", folder_id: secretFolder });
    const made = (await res.json()) as { sheet: { id: string } };
    expect((await owner.get(`/id/sheet/${made.sheet.id}`)).status).toBe(200);
    expect((await partner.get(`/id/sheet/${made.sheet.id}`)).status).toBe(404);
    const api = await fetch(`${base}/id/api/sheet/${made.sheet.id}`, { headers: { cookie: partner.cookie } });
    expect(api.status).toBe(404);
  });
});
