import { randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.ts";
import type { CloudJobs } from "../src/cloud-jobs.ts";
import { loadConfig } from "../src/config.ts";
import { driveCallbackFromEnv, SecretBox, snippetOf } from "../src/connections.ts";
import { parseNote } from "../src/connections-routes.ts";
import { Store } from "../src/db.ts";
import { Library } from "../src/library.ts";
import { fakeGoogle } from "./fake-google.ts";

describe("secrets and notes", () => {
  it("seals and opens tokens, and refuses a changed one", () => {
    const box = new SecretBox(randomBytes(32));
    const sealed = box.seal("1//refresh-token");
    expect(sealed).not.toContain("refresh");
    expect(box.open(sealed)).toBe("1//refresh-token");
    const parts = sealed.split(".");
    parts[3] = Buffer.from("other").toString("base64url");
    expect(() => box.open(parts.join("."))).toThrow();
    expect(() => new SecretBox(randomBytes(32)).open(sealed)).toThrow();
  });

  it("reads a note's title and tags", () => {
    const n = parseNote("Tournage/Repérages lac.md", "---\ntags: [lieu, \"jour-1\"]\n---\n# Lac\nAube #brume et #Scène_3, pas `#code` ni # titre.\n```\n#dedans\n```\n");
    expect(n.title).toBe("Repérages lac");
    expect(n.tags.sort()).toEqual(["Scène_3", "brume", "jour-1", "lieu"]);
    expect(parseNote("a.md", "---\ntags:\n  - a\n  - b\n---\nx").tags).toEqual(["a", "b"]);
  });

  it("cuts a passage around the word found", () => {
    const text = `${"blabla ".repeat(60)}le lac à l'aube ${"suite ".repeat(60)}`;
    const s = snippetOf(text, ["aube"]);
    expect(s).toContain("l'aube");
    expect(s.startsWith("…")).toBe(true);
  });
});

describe("connections http", () => {
  const prev = { jobs: process.env.DADA_CLOUD_JOBS, index: process.env.DADA_MEDIA_INDEX };
  const config = loadConfig({ DADA_PUBLIC_URL: "http://localhost:4996", DADA_DATA_DIR: ":memory:", DADA_INTERNAL_SECRET: "s3cret" });
  const store = new Store(":memory:");
  let g: Awaited<ReturnType<typeof fakeGoogle>>;
  let base = "";
  let close: () => void;
  let jobs: CloudJobs;
  let camille = "";
  let sam = "";
  let projectId = "";
  let connectionId = "";

  beforeAll(async () => {
    process.env.DADA_CLOUD_JOBS = "off";
    process.env.DADA_MEDIA_INDEX = "off";
    g = await fakeGoogle();
    const ws = store.createWorkspace("Studio", "selfhost");
    const owner = store.createUser("camille@example.com", "Camille", "owner-password");
    const member = store.createUser("sam@example.com", "Sam", "member-password");
    store.addMember(ws.id, owner.id, "owner");
    store.addMember(ws.id, member.id, "member");
    camille = `dada_session=${store.createSession(owner.id)}`;
    sam = `dada_session=${store.createSession(member.id)}`;
    projectId = new Library(store.db).createFolder({ userId: owner.id, workspaceId: ws.id, role: "owner" }, { name: "Le Lac" }).id;
    const made = await createApp(config, store, { driveApp: { clientId: "cid", clientSecret: "csecret", apiKey: "key", appId: "123" }, googleUrls: g.urls });
    jobs = made.cloudJobs!;
    const server = made.app.listen(0);
    await new Promise((r) => server.once("listening", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    close = () => server.close();
  });
  afterAll(() => {
    close();
    g.close();
    process.env.DADA_CLOUD_JOBS = prev.jobs;
    process.env.DADA_MEDIA_INDEX = prev.index;
  });

  const get = (path: string, cookie = camille, headers: Record<string, string> = {}) => fetch(`${base}${path}`, { headers: { cookie, ...headers }, redirect: "manual" });
  const post = (path: string, form: Record<string, string>, cookie = camille) =>
    fetch(`${base}${path}`, { method: "POST", redirect: "manual", headers: { cookie, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(form) });
  const api = async (method: string, path: string, body?: unknown, cookie = camille, headers: Record<string, string> = {}) => {
    const r = await fetch(`${base}${path}`, { method, headers: { cookie, "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: (await r.json().catch(() => ({}))) as any };
  };

  it("links a Google Drive with the limited access, and makes the Dada Page folder", async () => {
    const page = await (await get("/id/connections")).text();
    expect(page).toContain("Relier Google Drive");
    expect(page).toContain("Obsidian");

    const start = await post("/id/connections/google-drive/start", { back: "app" });
    expect(start.status).toBe(302);
    const to = new URL(start.headers.get("location")!);
    expect(`${to.origin}${to.pathname}`).toBe(g.urls.auth);
    expect(to.searchParams.get("scope")).toBe("openid email https://www.googleapis.com/auth/drive.file");
    expect(to.searchParams.get("access_type")).toBe("offline");
    expect(to.searchParams.get("code_challenge_method")).toBe("S256");
    expect(to.searchParams.get("redirect_uri")).toBe("http://localhost:4996/id/connections/google-drive/callback");
    const state = to.searchParams.get("state")!;

    // A hosted organisation comes back through the account site, which reads the organisation in "state".
    expect(driveCallbackFromEnv({ DADA_DRIVE_CALLBACK_URL: "https://account.example.com/id/drive/callback", DADA_CELL_ID: "cell_1" })).toEqual({ url: "https://account.example.com/id/drive/callback", cell: "cell_1" });
    expect(driveCallbackFromEnv({ DADA_DRIVE_CALLBACK_URL: "https://account.example.com/id/drive/callback" })).toBeNull();

    // Someone else cannot finish it.
    const stolen = await get(`/id/connections/google-drive/callback?state=${state}&code=${g.code("camille@gmail.com")}`, sam);
    expect(stolen.headers.get("location")).toContain("error=");

    // A Google without Drive access is refused plainly.
    const again = new URL((await post("/id/connections/google-drive/start", {})).headers.get("location")!).searchParams.get("state")!;
    const noDrive = await get(`/id/connections/google-drive/callback?state=${again}&code=${g.code("camille@gmail.com", "openid email")}`);
    expect(decodeURIComponent(noDrive.headers.get("location")!)).toContain("L'accès aux fichiers Drive n'a pas été donné");

    const third = new URL((await post("/id/connections/google-drive/start", { back: "app" })).headers.get("location")!).searchParams.get("state")!;
    const back = await get(`/id/connections/google-drive/callback?state=${third}&code=${g.code("camille@gmail.com")}`);
    expect(back.headers.get("location")).toBe("/review/settings/connections?linked=1");
    expect(g.byName("Dada Page")).toBeTruthy();

    const list = await api("GET", "/id/api/connections");
    expect(list.body.connections).toEqual([expect.objectContaining({ provider: "google-drive", account: "camille@gmail.com", status: "active" })]);
    connectionId = list.body.connections[0].id;
    // The token is stored sealed, never in clear.
    const row = store.db.prepare("SELECT refresh_enc FROM connections WHERE id = ?").get(connectionId) as { refresh_enc: string };
    expect(row.refresh_enc.startsWith("v1.")).toBe(true);
    // Sam sees none of it.
    expect((await api("GET", "/id/api/connections", undefined, sam)).body.connections).toEqual([]);
    expect((await api("GET", `/id/api/connections/${connectionId}/picker`, undefined, sam)).status).toBe(404);
    const picker = await api("GET", `/id/api/connections/${connectionId}/picker`);
    expect(picker.body).toMatchObject({ apiKey: "key", appId: "123" });
    expect(picker.body.token).toMatch(/^at_/);
    // Google's window fits in the settings frame, and speaks the person's language.
    const framed = await (await get("/id/connections?embed=1")).text();
    expect(framed.match(/\.setSize\(\.\.\.size\(\)\)/g)).toHaveLength(2);
    expect(framed).toContain("Ouvrez un dossier, puis choisissez ses fichiers");
    const english = await (await fetch(`${base}/id/connections?embed=1`, { headers: { cookie: `${camille}; dada-lang=en` } })).text();
    expect(english).toContain('setLocale("en")');
    expect(english).toContain("Open a folder, then choose its files");
  });

  it("sends a project's heavy originals to the Drive and serves them back", async () => {
    // Réglages du projet > Stockage offers the Drive.
    const storage = await (await get(`/id/projects/${projectId}/storage`)).text();
    expect(storage).toContain("Utiliser ce Drive");
    const use = await post(`/id/projects/${projectId}/cloud`, { do: "use", connection_id: connectionId, originals: "1", backup: "1" });
    expect(use.status).toBe(302);
    // Sam cannot point the project at someone else's Drive.
    expect((await post(`/id/projects/${projectId}/cloud`, { do: "use", connection_id: "cnx_other", originals: "1" }, sam)).status).toBe(404);

    const bytes = randomBytes(40 * 1024 * 1024 + 123);
    const file = await api("POST", "/id/api/media/uploads", { name: "rush A001.mov", size: bytes.length, mime: "video/quicktime" });
    expect(file.status).toBeLessThan(300);
    const up = new URL(file.body.upload_url);
    const sentUp = await fetch(`${base}${up.pathname}${up.search}&offset=0`, { method: "PUT", body: bytes });
    expect((await sentUp.json()).state).toBe("complete");
    const item = await api("POST", "/id/api/mediatheque/items", { file_id: file.body.id, folder_id: projectId });
    expect(item.status).toBe(201);
    for (let i = 0; i < 100; i++) {
      const s = (await api("GET", `/id/api/mediatheque/items/${item.body.id}`)).body.preview_state;
      if (s !== "pending" && s !== "working") break;
      await new Promise((r) => setTimeout(r, 100));
    }
    // « Utiliser ce Drive » asked for a round a second later: it may be running already. Ours must still do its work.
    void jobs.tick();
    await jobs.tick();
    const on = g.byName("rush A001.mov")!;
    expect(on.bytes.equals(bytes)).toBe(true);
    // In pieces of 16 MiB.
    expect(g.puts.filter((p) => p.range?.endsWith(`/${bytes.length}`)).length).toBe(3);
    const media = g.files.get(on.parents[0]!)!;
    expect(media.name).toBe("Médias");
    expect(g.files.get(media.parents[0]!)!.name).toBe("Le Lac");

    const after = (await api("GET", `/id/api/mediatheque/items/${item.body.id}`)).body;
    expect(after.original).toMatchObject({ where: "place", label: "Google Drive", path: "Dada Page/Le Lac/Médias/rush A001.mov", download_url: `/id/api/mediatheque/items/${item.body.id}/original` });
    // The copy here is gone.
    expect((await get(`/id/media/${file.body.id}/x`)).status).toBe(404);
    // Anyone who sees the media gets the original, video players ask for parts.
    const part = await get(`/id/api/mediatheque/items/${item.body.id}/original`, sam, { range: "bytes=10-19" });
    expect(part.status).toBe(206);
    expect(Buffer.from(await part.arrayBuffer()).equals(bytes.subarray(10, 20))).toBe(true);
    expect(part.headers.get("content-disposition")).toContain("rush%20A001.mov");

    const page = await (await get(`/id/projects/${projectId}/storage`)).text();
    expect(page).toContain("1 sur le Drive");
  });

  it("copies the project to the Drive and keeps the last seven", async () => {
    await jobs.tick();
    const zips = () => [...g.files.values()].filter((f) => f.name.endsWith(".zip") && !f.trashed);
    expect(zips().length).toBe(1);
    expect(zips()[0]!.name).toMatch(/^Le Lac - \d{4}-\d{2}-\d{2}\.zip$/);
    expect(g.files.get(zips()[0]!.parents[0]!)!.name).toBe("Sauvegardes");
    // Not again before a day…
    await jobs.tick();
    expect(zips().length).toBe(1);
    // …unless someone asks.
    for (let i = 0; i < 8; i++) {
      await post(`/id/projects/${projectId}/cloud`, { do: "backup" });
      await jobs.tick();
    }
    expect(zips().length).toBe(7);
    const page = await (await get(`/id/projects/${projectId}/storage`)).text();
    expect(page).toContain("les 7 dernières sont gardées");
  });

  it("finds picked Drive files, follows their changes, and keeps them to their owner", async () => {
    const doc = g.picked("Note de tournage", "application/vnd.google-apps.document", "Plan séquence au lac à l'aube, brume légère.");
    const folder = g.picked("Rushes", "application/vnd.google-apps.folder", "");
    const r = await api("POST", `/id/api/connections/${connectionId}/sources`, { ids: [doc.id, folder.id] });
    expect(r.body.indexed).toBe(1);
    expect(r.body.errors[0]).toContain("« Rushes » est un dossier");
    const found = await api("GET", "/id/api/sources/search?q=aube");
    expect(found.body.results).toEqual([expect.objectContaining({ title: "Note de tournage", from: "Google Drive", url: `https://drive.example/${doc.id}` })]);
    expect(found.body.results[0].snippet).toContain("l'aube");
    expect((await api("GET", "/id/api/sources/search?q=aube", undefined, sam)).body.results).toEqual([]);
    expect((await api("GET", `/id/api/sources/${found.body.results[0].id}`, undefined, sam)).status).toBe(404);

    g.touch(doc.id, "Plan séquence au lac au crépuscule.");
    expect(await jobs.refreshSources(new Date(Date.now() + 2 * 3600_000))).toBe(1);
    expect((await api("GET", "/id/api/sources/search?q=crepuscule")).body.results).toHaveLength(1);
  });

  it("takes notes from the Obsidian plugin and gives back the Docs and Sheets as Markdown", async () => {
    const made = await (await post("/id/connections/obsidian", { name: "Notes perso" })).text();
    const key = /value="(dpo_[^"]+)"/.exec(made)![1]!;
    const auth = { authorization: `Bearer ${key}` };
    expect((await api("GET", "/id/api/obsidian/me", undefined, "", { authorization: "Bearer dpo_nopenopenopenopenopenope" })).status).toBe(401);
    expect((await api("GET", "/id/api/obsidian/me", undefined, "", auth)).body).toMatchObject({ name: "Notes perso", person: "Camille", team: "Studio" });

    const sent = await api("POST", "/id/api/obsidian/notes", { vault: "Coffre", notes: [{ path: "Tournage/Lac.md", content: "# Lac\nRepérage #brume", mtime: Date.now() }, { path: "image.png", content: "x" }] }, "", auth);
    expect(sent.body).toMatchObject({ saved: 1, total: 1 });
    const found = (await api("GET", "/id/api/sources/search?q=%23brume")).body.results;
    expect(found).toEqual([expect.objectContaining({ title: "Lac", from: "Obsidian", path: "Tournage/Lac.md", tags: ["brume"], url: "obsidian://open?vault=Coffre&file=Tournage%2FLac" })]);
    expect((await api("POST", "/id/api/obsidian/notes", { vault: "Coffre", deleted: ["Tournage/Lac.md"] }, "", auth)).body.removed).toBe(1);

    const sheet = await api("POST", "/id/api/sheet", { title: "Plan de travail", folder_id: projectId, columns: [{ name: "Plan", kind: "text" }] });
    expect(sheet.status).toBe(201);
    const out = await api("GET", "/id/api/obsidian/export", undefined, "", auth);
    expect(out.body.items).toEqual([expect.objectContaining({ path: "Le Lac/Plan de travail.md" })]);
    expect(out.body.items[0].content).toMatch(/^---\ndada: http:\/\/localhost:4996\/id\/library\/go\//);
    const later = await api("GET", `/id/api/obsidian/export?since=${encodeURIComponent(out.body.next_since)}`, undefined, "", auth);
    expect(later.body.items).toEqual([]);

    // Cut: the key stops working.
    const id = (await api("GET", "/id/api/connections")).body.connections.find((c: any) => c.provider === "obsidian").id;
    await post(`/id/connections/${id}/remove`, {});
    expect((await api("GET", "/id/api/obsidian/me", undefined, "", auth)).status).toBe(401);
  });

  it("disconnecting tells Google to forget, and the project stops using the Drive", async () => {
    await post(`/id/connections/${connectionId}/remove`, {});
    expect(g.revoked).toHaveLength(1);
    expect((await api("GET", "/id/api/connections")).body.connections).toEqual([]);
    const page = await (await get(`/id/projects/${projectId}/storage`)).text();
    expect(page).toContain("Reliez d'abord votre Drive");
    expect((await api("GET", "/id/api/sources/search?q=crepuscule")).body.results).toEqual([]);
  });
});
