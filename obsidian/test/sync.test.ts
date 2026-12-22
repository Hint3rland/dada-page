import { existsSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULTS, EMPTY_STATE, folderList, localPath, summary, syncOnce, wanted, type HttpLike, type Settings, type State, type VaultLike } from "../src/sync.ts";

/** A vault in memory. */
function memoryVault(files: Record<string, string>) {
  const f = new Map(Object.entries(files).map(([p, c]) => [p, { content: c, mtime: 1000 }]));
  let clock = 1000;
  const vault: VaultLike & { f: typeof f; edit: (p: string, c: string) => void; drop: (p: string) => void } = {
    name: "Coffre",
    f,
    notes: () => [...f].filter(([p]) => p.endsWith(".md")).map(([path, v]) => ({ path, mtime: v.mtime })),
    read: async (p) => f.get(p)?.content ?? "",
    write: async (p, c) => void f.set(p, { content: c, mtime: ++clock }),
    edit: (p, c) => void f.set(p, { content: c, mtime: ++clock }),
    drop: (p) => void f.delete(p),
  };
  return vault;
}

const settings = (over: Partial<Settings> = {}): Settings => ({ ...DEFAULTS, server: "https://dada.example/", key: "dpo_test", ...over });
const fresh = (): State => ({ ...EMPTY_STATE, sent: {} });

describe("which notes", () => {
  it("sends Markdown notes of the chosen folders, never the copy of Dada nor hidden files", () => {
    const s = settings({ folders: "Projets\n Tournage/ ,", dadaFolder: "Dada Page" });
    expect(folderList(s.folders)).toEqual(["Projets", "Tournage"]);
    expect(wanted("Projets/Lac.md", s)).toBe(true);
    expect(wanted("Tournage/J1/Notes.md", s)).toBe(true);
    expect(wanted("Perso/Liste.md", s)).toBe(false);
    expect(wanted("Projets/image.png", s)).toBe(false);
    expect(wanted("Dada Page/Le Lac/Plan.md", settings())).toBe(false);
    expect(wanted(".trash/old.md", settings())).toBe(false);
    expect(wanted("Perso/Liste.md", settings())).toBe(true);
  });

  it("puts Dada's copy under its folder, with names the vault accepts", () => {
    expect(localPath(settings(), "Le Lac/Plan: jour #1?.md")).toBe("Dada Page/Le Lac/Plan- jour -1-.md");
    expect(localPath(settings({ dadaFolder: "/Copie Dada/" }), "../x.md")).toBe("Copie Dada/x.md");
  });
});

describe("a round, with a fake Dada", () => {
  it("sends what changed and what is gone, and writes what Dada sends", async () => {
    const calls: { method: string; url: string; body?: any }[] = [];
    const http: HttpLike = async (req) => {
      calls.push({ method: req.method, url: req.url, body: req.body ? JSON.parse(req.body) : undefined });
      expect(req.headers.authorization).toBe("Bearer dpo_test");
      if (req.url.includes("/notes")) {
        const b = JSON.parse(req.body!);
        return { status: 200, json: { saved: b.notes.length, removed: b.deleted.length } };
      }
      const since = new URL(req.url).searchParams.get("since");
      return { status: 200, json: since === "t2" ? { items: [], errors: [], next_since: "t2", more: false } : { items: [{ path: "Le Lac/Plan.md", content: "# Plan" }], errors: [], next_since: "t2", more: false } };
    };
    const vault = memoryVault({ "Projets/Lac.md": "# Lac", "Projets/Aube.md": "# Aube", "Perso/x.md": "x" });
    const s = settings({ folders: "Projets" });
    const state = fresh();

    const r1 = await syncOnce(vault, http, s, state);
    expect(r1).toEqual({ sent: 2, removed: 0, received: 1, errors: [] });
    expect(calls[0]!.url).toBe("https://dada.example/id/api/obsidian/notes");
    expect(calls[0]!.body.notes.map((n: any) => n.path).sort()).toEqual(["Projets/Aube.md", "Projets/Lac.md"]);
    expect(vault.f.get("Dada Page/Le Lac/Plan.md")!.content).toBe("# Plan");
    expect(state.since).toBe("t2");

    // Nothing changed: no notes sent, the copy asks from where it was.
    calls.length = 0;
    expect(await syncOnce(vault, http, s, state)).toEqual({ sent: 0, removed: 0, received: 0, errors: [] });
    expect(calls.map((c) => c.method)).toEqual(["GET"]);
    expect(calls[0]!.url).toContain("since=t2");

    // One edited, one gone; the copy of Dada itself is never sent.
    vault.edit("Projets/Lac.md", "# Lac, à l'aube");
    vault.drop("Projets/Aube.md");
    calls.length = 0;
    const r3 = await syncOnce(vault, http, s, state);
    expect(r3).toMatchObject({ sent: 1, removed: 1 });
    expect(calls[0]!.body).toMatchObject({ vault: "Coffre", notes: [{ path: "Projets/Lac.md", content: "# Lac, à l'aube" }], deleted: ["Projets/Aube.md"] });
    expect(summary(r3)).toBe("Dada Page : 1 note envoyée, 1 retirée.");
  });

  it("says plainly when the key is refused or missing", async () => {
    const http: HttpLike = async () => ({ status: 401, json: { error: "Clé inconnue ou coupée." } });
    await expect(syncOnce(memoryVault({ "a.md": "a" }), http, settings(), fresh())).rejects.toThrow("Clé inconnue ou coupée.");
    await expect(syncOnce(memoryVault({}), http, settings({ key: "" }), fresh())).rejects.toThrow("Ajoutez l'adresse");
  });
});

// The same round against the real core, in this repository.
const CORE = new URL("../../core/", import.meta.url);
const withCore = existsSync(new URL("node_modules/express", CORE));
const load = (file: string): Promise<any> => import(new URL(`src/${file}`, CORE).href);

describe.skipIf(!withCore)("a round against core", () => {
  let close: () => void;
  let base = "";
  let key = "";
  let cookie = "";
  beforeAll(async () => {
    process.env.DADA_CLOUD_JOBS = "off";
    const [{ createApp }, { loadConfig }, { Store }, { Library }] = await Promise.all([load("app.ts"), load("config.ts"), load("db.ts"), load("library.ts")]);
    const config = loadConfig({ DADA_PUBLIC_URL: "http://localhost:4998", DADA_DATA_DIR: ":memory:", DADA_INTERNAL_SECRET: "s3cret" });
    const store = new Store(":memory:");
    const ws = store.createWorkspace("Studio", "selfhost");
    const nora = store.createUser("nora@example.com", "Nora", "nora-password-1");
    store.addMember(ws.id, nora.id, "owner");
    cookie = `dada_session=${store.createSession(nora.id)}`;
    const project = new Library(store.db).createFolder({ userId: nora.id, workspaceId: ws.id, role: "owner" }, { name: "Aube" });
    const { app } = await createApp(config, store, { ai: null, driveApp: null });
    const server = app.listen(0);
    await new Promise((r) => server.once("listening", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    close = () => server.close();
    const made = await (await fetch(`${base}/id/connections/obsidian`, { method: "POST", headers: { cookie, "content-type": "application/x-www-form-urlencoded" }, body: "name=Coffre" })).text();
    key = /value="(dpo_[^"]+)"/.exec(made)![1]!;
    const sheet = await fetch(`${base}/id/api/sheet`, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ title: "Casting", folder_id: project.id }) });
    expect(sheet.status).toBe(201);
  });
  afterAll(() => close());

  it("sends the notes, finds them in Dada, and receives the Sheet as Markdown", async () => {
    const http: HttpLike = async (req) => {
      const r = await fetch(req.url, { method: req.method, headers: req.headers, body: req.body });
      return { status: r.status, json: await r.json().catch(() => ({})) };
    };
    const vault = memoryVault({ "Idées/Plan B.md": "Tourner au #crépuscule si pluie." });
    const r = await syncOnce(vault, http, settings({ server: base, key }), fresh());
    expect(r).toMatchObject({ sent: 1, received: 1, errors: [] });
    expect(vault.f.get("Dada Page/Aube/Casting.md")!.content).toContain("dada: http://localhost:4998/id/library/go/");
    const found = await (await fetch(`${base}/id/api/sources/search?q=pluie`, { headers: { cookie } })).json();
    expect(found.results[0]).toMatchObject({ title: "Plan B", from: "Obsidian", tags: ["crépuscule"] });
  });
});
