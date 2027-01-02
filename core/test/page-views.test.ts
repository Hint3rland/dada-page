import express from "express";
import { get, type Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ArtifactServerBridge } from "../src/artifact-server.ts";
import { createApp } from "../src/app.ts";
import { whenWords } from "../src/assets/when.js";
import { loadConfig } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { Library } from "../src/library.ts";
import { LogMailer } from "../src/mail.ts";
import { AGAIN_MS, isVisit, KEPT_DAYS, PageViews } from "../src/page-views.ts";
import { Browser, connectAgent, fakeBridge, listen, signInWithCode } from "./helpers.ts";

/**
 * Who opened a page from outside the team. Camille owns the team and Nora is in it. Sam is a guest of the project "Film",
 * Léa one who only reads it. Paul and Inès have no account.
 */
const PORT = 4954;
const base = `http://localhost:${PORT}`;
const RESOURCE = `${base}/connect/mcp`;
const CHROME = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
type Json = Record<string, any>;

describe("what counts as an opening", () => {
  const asks = (headers: Record<string, string>, method = "GET") => isVisit({ method, get: ((name: string) => headers[name]) as never });
  it("is a person opening the page in a tab", () => {
    expect(asks({ "user-agent": CHROME })).toBe(true);
    expect(asks({ "user-agent": CHROME, "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" })).toBe(true);
    expect(asks({ "user-agent": "Mozilla/5.0 (Linux; Android 13; CUBOT X70) AppleWebKit/537.36" })).toBe(true);
  });
  it("is not a robot, a link's preview card, a page loaded ahead or shown inside another", () => {
    for (const ua of ["", "curl/8.5", "WhatsApp/2.23.20", "Slackbot-LinkExpanding 1.0", "Mozilla/5.0 (compatible; Googlebot/2.1)", "Mozilla/5.0 (Macintosh) facebookexternalhit/1.1 Facebot Twitterbot/1.0", "Mozilla/5.0 SkypeUriPreview Preview/0.5", "Mozilla/5.0 HeadlessChrome/140"]) expect(asks({ "user-agent": ua }), ua).toBe(false);
    expect(asks({ "user-agent": CHROME }, "HEAD")).toBe(false);
    expect(asks({ "user-agent": CHROME, "sec-purpose": "prefetch;prerender" })).toBe(false);
    expect(asks({ "user-agent": CHROME, "sec-fetch-dest": "iframe", "sec-fetch-mode": "navigate" })).toBe(false);
  });
});

describe("the openings kept", () => {
  const NOW = Date.now();
  it("one per person and page each half hour, even while they stay", () => {
    const views = new PageViews(new Store(":memory:").db);
    const open = (who: string | null, now: number, visitor?: string) => views.record({ workspaceId: "ws", ref: "doc", who, via: who ? "account" : "public", visitor }, now);
    expect(open("Sam@Client.test", NOW)).toBe(true);
    expect(open("sam@client.test", NOW + 60_000)).toBe(false);
    // They come and go: the half hour starts again each time.
    views.stayed("ws", "doc", "sam@client.test", NOW + AGAIN_MS);
    expect(open("sam@client.test", NOW + AGAIN_MS + 60_000)).toBe(false);
    expect(open("sam@client.test", NOW + 3 * AGAIN_MS)).toBe(true);
    expect([open(null, NOW, "a"), open(null, NOW, "a"), open(null, NOW, "b")]).toEqual([true, false, true]);
    expect(views.of("ws", ["doc"])).toHaveLength(4);
    expect(views.of("ws", ["doc"])[0]).toMatchObject({ who: "sam@client.test", via: "account", version: null });
    expect(views.of("other", ["doc"])).toEqual([]);
  });

  it("for twelve months, with nothing about the device or the network", () => {
    const { db } = new Store(":memory:");
    const views = new PageViews(db);
    views.record({ workspaceId: "ws", ref: "doc", who: "sam@client.test", via: "account" }, NOW - (KEPT_DAYS + 1) * 86_400_000);
    views.record({ workspaceId: "ws", ref: "doc", who: null, via: "public", visitor: views.visitor("10.0.0.1", CHROME) }, NOW);
    views.purge();
    expect(views.of("ws", ["doc"])).toHaveLength(1);
    // Known since the first day, then for the last twelve months.
    const began = views.since(NOW);
    expect(new PageViews(db).since(NOW)).toBe(began);
    expect(Date.parse(views.since(NOW + 2 * KEPT_DAYS * 86_400_000))).toBe(NOW + KEPT_DAYS * 86_400_000);
    expect((db.prepare("SELECT * FROM pragma_table_info('page_views')").all() as { name: string }[]).map((c) => c.name)).toEqual(["id", "workspace_id", "ref", "who", "via", "version", "at"]);
    expect(JSON.stringify(db.prepare("SELECT * FROM page_views").all())).not.toMatch(/10\.0\.0\.1|Chrome/);
  });

  it("none for someone who refuses, and their past ones go", () => {
    const { db } = new Store(":memory:");
    const views = new PageViews(db);
    const open = () => views.record({ workspaceId: "ws", ref: "doc", who: "sam@client.test", via: "account" });
    open();
    views.refuse("Sam@client.test");
    expect([views.of("ws", ["doc"]), open(), views.refused("sam@client.test")]).toEqual([[], false, true]);
    expect(JSON.stringify(db.prepare("SELECT * FROM page_view_refusals").all())).not.toContain("sam");
    views.accept("sam@client.test");
    expect(views.refused("sam@client.test")).toBe(false);
  });

  it("are dated the way people say it", () => {
    const now = Date.parse("2026-12-28T17:00:00Z");
    const said = (iso: string, lang = "fr-FR") => whenWords(iso, lang, "Europe/Paris", now);
    expect(said("2026-12-28T10:26:00Z")).toBe("aujourd'hui à 11:26");
    expect(said("2026-12-27T23:30:00Z")).toBe("aujourd'hui à 00:30");
    expect(said("2026-12-27T13:02:00Z")).toBe("hier à 14:02");
    expect(said("2026-12-22T09:51:00Z")).toBe("le 22 déc. à 10:51");
    expect(said("2025-12-22T09:51:00Z")).toBe("le 22 déc. 2025 à 10:51");
    expect(said("2026-12-22T09:51:00Z", "en-GB")).toBe("on 22 Dec at 10:51");
  });
});

describe("the openings of a project", () => {
  const store = new Store(":memory:");
  const lib = new Library(store.db);
  const mailer = new LogMailer();
  const bridge = fakeBridge();
  const people: Record<string, Browser> = {};
  const id: Record<string, string> = {};
  let server: Server;
  let connector: { url: string; close: () => void };
  let visitors = 0;
  const visitor = () => new Browser(() => base, `10.2.0.${++visitors}`);

  /** Opens a page the way a browser does (Node's fetch says it is one of a script). */
  const visit = (b: Browser | null, path: string, headers: Record<string, string> = {}): Promise<{ status: number; html: string; to?: string }> =>
    new Promise((done, fail) =>
      get(`${base}${path}`, { headers: { "user-agent": CHROME, "sec-fetch-mode": "navigate", "sec-fetch-dest": "document", ...(b ? { cookie: b.cookie } : {}), ...headers } }, (res) => {
        let html = "";
        res.on("data", (c) => (html += c)).on("end", () => done({ status: res.statusCode!, html, to: res.headers.location }));
      }).on("error", fail),
    );
  const json = async (who: string, path: string, init: RequestInit = {}): Promise<{ status: number; body: Json }> => {
    const r = await fetch(`${base}${path}`, { ...init, headers: { cookie: people[who]?.cookie ?? "", origin: base, "content-type": "application/json", ...(init.headers as Record<string, string>) } });
    return { status: r.status, body: (await r.json().catch(() => ({}))) as Json };
  };
  const share = async (kind: string, change: Json): Promise<string> => {
    const r = await json("camille", `/id/api/share/${kind}/${id[kind]}`, { method: "PUT", body: JSON.stringify({ active: true, expires_at: null, ...change }) });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return new URL(r.body.link.url).pathname;
  };
  /** Opens the live stream of a page, as here.js does, and leaves. */
  const look = async (who: string, ref: string, query = "") => {
    const stop = new AbortController();
    const r = await fetch(`${base}/id/api/here/stream?ref=${ref}${query}`, { headers: { cookie: people[who]!.cookie }, signal: stop.signal });
    await r.body?.getReader().read();
    stop.abort();
    return r.status;
  };
  const openings = async (ref: string, who = "camille"): Promise<Json[]> => (await json(who, `/id/api/openings?ref=${ref}`)).body.pages?.[0]?.openings ?? [];
  const names = async (ref: string) => (await openings(ref)).map((o) => o.name);
  const code = () => /(\d{4}) (\d{4})/.exec(mailer.sent.at(-1)!.text)!.slice(1).join("");
  const settle = () => new Promise((r) => setTimeout(r, 30));
  /** A visitor proves their address on the link's page. */
  const prove = async (b: Browser, path: string, email: string) => {
    await b.post(`${path}/email`, { email });
    await settle();
    expect((await b.post(`${path}/code`, { code: code() })).status).toBe(303);
  };

  beforeAll(async () => {
    const c = express();
    c.get("/internal/export/write/:id", (_req, res) => void res.json({ title: "Note", markdown: "Le quai, la nuit." }));
    connector = await listen(c);
    const team = store.createWorkspace("Studio Nord", "selfhost");
    const camille = store.createUser("camille@studio.test", "Camille");
    store.addMember(team.id, camille.id, "owner");
    const owner = { userId: camille.id, workspaceId: team.id, role: "owner" as const };
    id.project = lib.createFolder(owner, { name: "Film" }).id;
    id.other = lib.createFolder(owner, { name: "Budget" }).id;
    for (const [email, name, role] of [["nora@studio.test", "Nora", "member"], ["sam@client.test", "Sam Okafor", "guest"], ["lea@client.test", "Léa", "guest"]] as const) store.addMember(team.id, store.createUser(email, name).id, role);
    lib.access.setMember(id.project, store.userByEmail("sam@client.test")!.id, "editor", camille.id);
    lib.access.setMember(id.project, store.userByEmail("lea@client.test")!.id, "viewer", camille.id);
    bridge.listMembers = async () => [{ id: "prn_nora", email: "nora@studio.test" }, { id: "prn_sam", email: "Sam@client.test" }] as never;
    const config = loadConfig({ DADA_PUBLIC_URL: base, DADA_DATA_DIR: ":memory:", DADA_INTERNAL_SECRET: "s3cret", CONNECTOR_RESOURCE_URL: RESOURCE, DADA_CONNECTOR_INTERNAL_URL: connector.url });
    const { app } = await createApp(config, store, { mailer, bridge: bridge as unknown as ArtifactServerBridge, social: [] });
    await new Promise<void>((done) => (server = app.listen(PORT, () => done())));
    for (const [name, email] of [["camille", "camille@studio.test"], ["nora", "nora@studio.test"], ["sam", "sam@client.test"], ["lea", "lea@client.test"]] as const) await signInWithCode((people[name] = visitor()), mailer, email);
    for (const [kind, ref, title, folderId] of [["write", "doc_note", "Note d'intention", id.project], ["page", "art_story", "Storyboard", id.project], ["deck", "art_casting", "Pistes de casting", id.project], ["page", "art_salaires", "Salaires", id.other]] as const) {
      lib.upsertItem(owner, { kind, ref, title, url: null, folderId });
      id[kind] ??= ref;
    }
    id.sheet = (await json("camille", "/id/api/sheet", { method: "POST", body: JSON.stringify({ title: "Devis", folder_id: id.project }) })).body.sheet.id;
    id.board = (await json("camille", "/id/api/canvas", { method: "POST", body: JSON.stringify({ title: "Présentation", folder_id: id.project }) })).body.canvas.id;
  }, 30_000);
  afterAll(() => {
    vi.useRealTimers();
    server?.close();
    connector?.close();
  });
  beforeEach(() => {
    // An hour later each time: nobody was there a moment ago.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 3_600_000 });
    mailer.sent.length = 0;
    store.db.exec("DELETE FROM page_views; DELETE FROM page_view_refusals; DELETE FROM share_guests; DELETE FROM share_links;");
  });

  it("count a guest who is signed in, never the team nor an agent", async () => {
    for (const who of ["camille", "nora", "sam"]) expect(await look(who, id.board!), who).toBe(200);
    const token = await connectAgent(base, people.sam!, RESOURCE, "Aide de Sam").catch(() => "");
    if (token) await fetch(`${base}/id/api/here`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ ref: id.board }) });
    expect(await names(id.board!)).toEqual(["Sam Okafor"]);
    // A Web page and a Deck say which version was on screen.
    expect(await look("lea", "art_story", "&v=3")).toBe(200);
    expect(await openings("art_story")).toMatchObject([{ name: "Léa", email: "lea@client.test", via: "account", version: 3 }]);
    // Not a page of theirs.
    expect(await look("sam", "art_salaires")).toBe(404);
    expect(await openings("art_salaires")).toEqual([]);
  });

  it("count a guest in a Doc, which says it by itself", async () => {
    const say = (who: string, ref: string) => json(who, "/id/api/opened", { method: "POST", body: JSON.stringify({ ref }) }).then((r) => r.status);
    expect([await say("sam", "doc_note"), await say("sam", "doc_note"), await say("nora", "doc_note"), await say("sam", "doc_autre"), await say("personne", "doc_note")]).toEqual([204, 204, 204, 204, 401]);
    expect(await names("doc_note")).toEqual(["Sam Okafor"]);
    expect(store.db.prepare("SELECT COUNT(*) AS n FROM page_views").get()).toMatchObject({ n: 1 });
  });

  it("count a visitor by link: by their proven address, else only how they came in", async () => {
    let path = await share("write", { lock: "email", allowed: ["ines@client.test"] });
    const ines = visitor();
    const door = await visit(ines, path);
    expect(door.status).toBe(401);
    expect(door.html).toContain("Studio Nord verra ton adresse et quand tu ouvres cette page.");
    expect(await openings("doc_note")).toEqual([]);
    await prove(ines, path, "ines@client.test");
    for (let i = 0; i < 2; i++) expect((await visit(ines, path)).html).toContain("Studio Nord voit quand tu ouvres cette page.");
    expect(await openings("doc_note")).toMatchObject([{ name: "ines@client.test", via: "email" }]);

    path = await share("sheet", { lock: "password", password: "quai-de-nuit" });
    const paul = visitor();
    expect((await visit(paul, path)).html).toContain("compte les ouvertures, sans ton nom");
    await paul.post(`${path}/password`, { password: "quai-de-nuit" });
    await visit(paul, path);
    expect(await openings(id.sheet!)).toMatchObject([{ name: "Avec le mot de passe", email: null }]);

    path = await share("board", { lock: "public" });
    await visit(null, path, { "x-forwarded-for": "10.9.0.1" });
    await visit(null, path, { "x-forwarded-for": "10.9.0.1" });
    expect((await visit(null, path, { "x-forwarded-for": "10.9.0.2" })).html).toContain("Ouvertures comptées");
    expect(await names(id.board!)).toEqual(["Avec le lien public", "Avec le lien public"]);
  });

  it("leave out robots, the team's preview, and the team behind a link", async () => {
    const path = await share("board", { lock: "public" });
    await visit(null, path, { "user-agent": "Mozilla/5.0 (compatible; Slackbot 1.0)" });
    expect((await visit(people.camille!, `${path}?view=1`)).status).toBe(200);
    expect((await visit(people.nora!, path)).status).toBe(302);
    // Nora proves her address in a browser where she is not signed in.
    const doc = await share("write", { lock: "email", allowed: ["@studio.test"] });
    const elsewhere = visitor();
    await prove(elsewhere, doc, "nora@studio.test");
    expect((await visit(elsewhere, doc)).status).toBe(200);
    expect(store.db.prepare("SELECT COUNT(*) AS n FROM page_views").get()).toMatchObject({ n: 0 });
  });

  it("count someone invited to one page to comment, once they are on the real page", async () => {
    const path = await share("sheet", { lock: "email", allowed: ["ines@client.test"], levels: { "ines@client.test": "comment" } });
    people.ines = visitor();
    await prove(people.ines, path, "ines@client.test");
    // The first time gives them their account, and sends them to the real page.
    await people.ines.get(path);
    expect(await openings(id.sheet!)).toEqual([]);
    expect(await look("ines", id.sheet!)).toBe(200);
    expect(await openings(id.sheet!)).toMatchObject([{ name: "ines@client.test", via: "account" }]);
    const page = await visit(people.ines, "/id/views");
    expect(page.html).toContain("Studio Nord voit ton adresse, la page que tu ouvres, et quand.");
  });

  it("count a page open to anyone, as the library reports it", async () => {
    const report = async (more: Json) => {
      const r = await fetch(`${base}/id/internal/library/opened`, { method: "POST", headers: { "content-type": "application/json", "x-dada-internal-secret": "s3cret" }, body: JSON.stringify({ public: true, artifact: "art_story", version: 4, headers: { "user-agent": CHROME, "x-forwarded-for": "10.8.0.1" }, ...more }) });
      expect(r.status).toBe(202);
      await settle();
    };
    await report({});
    await report({});
    await report({ headers: { "user-agent": "Mozilla/5.0 (compatible; bingbot/2.0)" } });
    await report({ headers: { "user-agent": CHROME, "x-forwarded-for": "10.8.0.2", cookie: "a=1; dada_no_views=1" } });
    await report({ principal: "prn_nora", headers: { "user-agent": CHROME, "x-forwarded-for": "10.8.0.3" } });
    await report({ principal: "prn_inconnu", headers: { "user-agent": CHROME, "x-forwarded-for": "10.8.0.4" } });
    await report({ principal: "prn_sam", headers: { "user-agent": CHROME, "x-forwarded-for": "10.8.0.5" } });
    await report({ artifact: "art_nulle_part" });
    expect((await openings("art_story")).map((o) => [o.name, o.version])).toEqual([["Sam Okafor", 4], ["Avec le lien public", 4]]);
    expect((await fetch(`${base}/id/internal/library/opened`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status).toBe(401);
  });

  it("are refused by a visitor, before or after the first one", async () => {
    const path = await share("write", { lock: "email", allowed: ["ines@client.test"] });
    const ines = visitor();
    // Before giving an address: the browser remembers, then the address once proven.
    expect((await visit(ines, `${path}/views`)).html).toContain("Ne pas enregistrer mes ouvertures");
    await ines.post(`${path}/views`, { count: "no" });
    expect((await visit(ines, `${path}/views`)).html).toContain("Tes ouvertures ne sont pas enregistrées.");
    await prove(ines, path, "ines@client.test");
    expect((await visit(ines, path)).status).toBe(200);
    expect(await openings("doc_note")).toEqual([]);
    const elsewhere = visitor();
    await prove(elsewhere, path, "ines@client.test");
    await visit(elsewhere, path);
    expect(await openings("doc_note")).toEqual([]);
    // And back.
    await elsewhere.post(`${path}/views`, { count: "yes" });
    await visit(elsewhere, path);
    expect(await names("doc_note")).toEqual(["ines@client.test"]);
    const evil = await fetch(`${base}${path}/views`, { method: "POST", redirect: "manual", headers: { origin: "https://evil.test", "content-type": "application/x-www-form-urlencoded" }, body: "count=no" });
    expect(evil.status).toBe(403);
  });

  it("are refused by a guest with an account, and the team reads it", async () => {
    await look("sam", id.board!);
    expect((await visit(people.sam!, "/id/views")).html).toContain("Ne pas enregistrer mes ouvertures");
    await people.sam!.post("/id/views", { count: "no" });
    await look("sam", id.board!);
    expect(await openings(id.board!)).toEqual([]);
    expect((await visit(people.camille!, `/id/projects/${id.project}/members?embed=1`)).html).toContain("sam@client.test · Ouvertures non enregistrées");
    await people.sam!.post("/id/views", { count: "yes" });
    expect((await visit(people.nora!, "/id/views")).html).toContain("Tu fais partie de l'équipe");
    expect((await visit(null, "/id/views")).to).toContain("/id/login");
  });

  it("show in the project's Members page, to the team only", async () => {
    await look("sam", id.board!);
    await share("sheet", { lock: "public" });
    const members = (who: string, tab = "") => visit(people[who]!, `/id/projects/${id.project}/members?embed=1${tab}`).then((r) => r.html);
    const list = await members("camille");
    expect(list).toMatch(/sam@client\.test · Vu <time datetime="[^"]+">aujourd&#39;hui à \d\d:\d\d<\/time>/);
    // Léa was in the project before the openings were counted: nobody can say that she never came.
    const lea = store.userByEmail("lea@client.test")!.id;
    expect(list).toContain("<small>lea@client.test</small>");
    lib.access.removeMember(id.project!, lea);
    lib.access.setMember(id.project!, lea, "viewer", store.userByEmail("camille@studio.test")!.id);
    expect(await members("camille")).toContain("lea@client.test · Pas encore ouvert");
    const tab = await members("nora", "&tab=views");
    expect(tab).toContain("<b>1 ouverture</b>, dont 1 cette semaine");
    expect(tab).toMatch(/<b>Présentation<\/b><small>Sam Okafor, <time/);
    // Shared by link and still awaited; the pages nobody shared are left out.
    expect(tab).toContain("<b>Devis</b><small>Pas encore ouvert</small>");
    expect(tab).not.toContain("Storyboard");
    expect(tab).toMatch(/Ouvertures comptées depuis le \d+ \S+ \d{4}\./);
    // Sam edits the project, but is a guest: they see neither the tab nor who came.
    for (const html of [await members("sam"), await members("sam", "&tab=views")]) {
      expect(html).toContain("sam@client.test");
      expect(html).not.toMatch(/tab=views|Pas encore ouvert|Vu <time/);
    }
    expect((await json("sam", `/id/api/openings?ref=${id.board}`)).status).toBe(403);
  });

  it("show beside someone invited to one page only", async () => {
    const path = await share("sheet", { lock: "email", allowed: ["ines@client.test", "paul@client.test"], levels: { "ines@client.test": "view", "paul@client.test": "view" } });
    const ines = visitor();
    await prove(ines, path, "ines@client.test");
    await visit(ines, path);
    const members = (who: string) => visit(people[who]!, `/id/projects/${id.project}/members?embed=1`).then((r) => r.html);
    const list = await members("camille");
    expect(list).toMatch(/ines@client\.test<\/b><small>Seulement « Devis » · Vu <time datetime="[^"]+">aujourd&#39;hui à \d\d:\d\d<\/time><\/small>/);
    expect(list).toContain("paul@client.test</b><small>Seulement « Devis » · en attente</small>");
    store.db.exec("DELETE FROM page_views");
    expect(await members("camille")).toContain("ines@client.test</b><small>Seulement « Devis »</small>");
    await ines.post(`${path}/views`, { count: "no" });
    expect(await members("camille")).toContain("Seulement « Devis » · Ouvertures non enregistrées");
  });

  it("show in the Share window once there is something to say", async () => {
    const views = async (who: string) => (await json(who, `/id/api/share/board/${id.board}`)).body.views;
    expect(await views("camille")).toBeNull();
    await share("board", { lock: "public" });
    expect(await views("camille")).toEqual({ count: 0, openings: [] });
    await look("sam", id.board!);
    expect(await views("camille")).toMatchObject({ count: 1, openings: [{ name: "Sam Okafor", email: "sam@client.test" }] });
    expect(await views("sam")).toBeNull();
  });

  it("are read by an agent for a person of the team", async () => {
    await look("sam", id.board!);
    const ask = async (who: string, path: string) => {
      const token = await connectAgent(base, people[who]!, RESOURCE, `Aide de ${who}`);
      const r = await fetch(`${base}${path}`, { headers: { authorization: `Bearer ${token}` } });
      return { status: r.status, body: (await r.json()) as Json };
    };
    const r = await ask("nora", `/id/api/openings?project=${id.project}&days=7`);
    expect(r.body).toMatchObject({ days: 7, pages: [{ title: "Présentation", kind: "board", count: 1, openings: [{ name: "Sam Okafor" }] }] });
    expect((await ask("nora", "/id/api/openings?ref=nulle_part")).status).toBe(404);
  });

  it("are said in the invitations", async () => {
    await share("write", { lock: "email", allowed: ["paul@client.test"] });
    await settle();
    expect(mailer.sent.at(-1)!.text).toMatch(/Studio Nord verra quand tu ouvres cette page\. En savoir plus ou refuser : http\S+\/id\/s\/[\w-]{22}\/views\?invited=1$/);
    await json("camille", `/id/api/projects/${id.project}/members`, { method: "POST", body: JSON.stringify({ email: "paul@client.test", role: "viewer" }) });
    expect(mailer.sent.at(-1)!.text).toMatch(/Studio Nord verra quand tu ouvres ses pages\. En savoir plus ou refuser : \S+\/id\/views$/);
  });
});
