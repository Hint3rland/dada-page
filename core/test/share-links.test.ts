import express from "express";
import type { Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ArtifactServerBridge } from "../src/artifact-server.ts";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { Library } from "../src/library.ts";
import { LogMailer } from "../src/mail.ts";
import { emailAllowed, newPassword, ShareLinks } from "../src/share-links.ts";
import { Browser, connectAgent, fakeBridge, listen, signInWithCode } from "./helpers.ts";

/**
 * A Doc, a Sheet, a Canvas, a Web page and a Deck shared by link with people who have no account.
 * Camille owns the team. Sam edits the project, Léa only looks at it, Nora is a member outside it.
 */
const PORT = 4951;
const base = `http://localhost:${PORT}`;
const RESOURCE = `${base}/connect/mcp`;
const FILE = `${"ab".repeat(16)}.png`;
type Json = Record<string, any>;

it("lets in the addresses of the list, and a whole domain without its subdomains", () => {
  const list = ["camille@client.test", "@studio.test"];
  expect(emailAllowed(list, " Camille@Client.test ")).toBe(true);
  expect(emailAllowed(list, "sam@studio.test")).toBe(true);
  for (const no of ["nora@client.test", "sam@a.studio.test", "sam@studio.test.evil.test", "sam@evil.test@studio.test", "@studio.test", "sam@\u017ftudio.test", ""]) expect(emailAllowed(list, no), no).toBe(false);
  expect(newPassword()).toMatch(/^[a-z]+-[a-z]+-[a-z]+-\d\d$/);
});

describe("a page shared by link", () => {
  const store = new Store(":memory:");
  const lib = new Library(store.db);
  const mailer = new LogMailer();
  const people: Record<string, Browser> = {};
  const id: Record<string, string> = {};
  /** The accounts a Web page was read as, the last one at the end. */
  const readAs: string[] = [];
  let deckHtml = true;
  let server: Server;
  let connector: { url: string; close: () => void };

  const api = async (who: string, kind: string, change?: unknown, headers: Record<string, string> = { origin: base }): Promise<{ status: number; body: Json }> => {
    const r = await fetch(`${base}/id/api/share/${kind}/${id[kind]}`, {
      method: change === undefined ? "GET" : "PUT",
      headers: { cookie: people[who]?.cookie ?? "", "content-type": "application/json", ...headers },
      ...(change === undefined ? {} : { body: JSON.stringify(change) }),
    });
    return { status: r.status, body: (await r.json().catch(() => ({}))) as Json };
  };
  /** Changes the link as Camille and gives its path. */
  const share = async (kind: string, change: Json): Promise<string> => {
    const r = await api("camille", kind, { active: true, expires_at: null, allow_download: true, ...change });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return new URL(r.body.link.url).pathname;
  };
  let visitors = 0;
  const visitor = () => new Browser(() => base, `10.1.0.${++visitors}`);
  const lastCode = () => /(\d{4}) (\d{4})/.exec(mailer.sent.at(-1)!.text)!.slice(1).join("");
  const settle = () => new Promise((r) => setTimeout(r, 20));

  beforeAll(async () => {
    const c = express();
    c.get("/internal/export/write/:id", (req, res) =>
      void res.json({
        title: "Note",
        markdown: `# Le lieu\n\nLe quai, la nuit. <script>x</script>\n\n![Quai](${base}/id/write/api/docs/${req.params.id}/files/${FILE})\n\n![Autre](${base}/id/write/api/docs/autre/files/${FILE})\n\n[piège](javascript:alert(1))`,
      }),
    );
    // A Web page and a Deck are both published as a page: the same address gives their HTML.
    c.get("/internal/export/page/:id", (req, res) => {
      readAs.push(String(JSON.parse(Buffer.from(req.get("authorization")!.split(".")[1]!, "base64url").toString()).sub));
      res.json({ name: "Page", html: `<!doctype html><title>${req.params.id}</title><h1>Nuit blanche</h1><script>document.title = "ok"</script>` });
    });
    c.get("/internal/export/deck/:id", (req, res) => void res.json({ deck: { title: "Pitch", slides: [] }, ...(deckHtml ? { html: `<!doctype html><title>${req.params.id}</title>` } : {}) }));
    c.get("/internal/export/write/:id/files/:name", (_req, res) => void res.type("png").send(Buffer.from("PNG")));
    connector = await listen(c);

    const team = store.createWorkspace("Studio Nord", "selfhost");
    const camille = store.createUser("camille@studio.test", "Camille");
    store.addMember(team.id, camille.id, "owner");
    const owner = { userId: camille.id, workspaceId: team.id, role: "owner" as const };
    const project = lib.createFolder(owner, { name: "Film" }).id;
    const other = lib.createFolder(owner, { name: "Budget secret" }).id;
    lib.access.setOpen(project, false);
    for (const [name, role] of [["sam", "guest"], ["lea", "guest"], ["nora", "member"]] as const) store.addMember(team.id, (people[name] = visitor(), store.createUser(`${name}@studio.test`, name)).id, role);
    lib.access.setMember(project, store.userByEmail("sam@studio.test")!.id, "editor", camille.id);
    lib.access.setMember(project, store.userByEmail("lea@studio.test")!.id, "viewer", camille.id);
    const config = loadConfig({ DADA_PUBLIC_URL: base, DADA_DATA_DIR: ":memory:", DADA_INTERNAL_SECRET: "s3cret", CONNECTOR_RESOURCE_URL: RESOURCE, DADA_CONNECTOR_INTERNAL_URL: connector.url });
    const { app } = await createApp(config, store, { mailer, bridge: fakeBridge() as unknown as ArtifactServerBridge, social: [] });
    await new Promise<void>((done) => (server = app.listen(PORT, () => done())));
    people.camille = visitor();
    for (const [name, b] of Object.entries(people)) await signInWithCode(b, mailer, `${name}@studio.test`);

    lib.upsertItem(owner, { kind: "write", ref: "doc_note", title: "Note d'intention", url: "/id/write/d/doc_note", folderId: project });
    const near = lib.upsertItem(owner, { kind: "write", ref: "doc_near", title: "Repérages", url: "/id/write/d/doc_near", folderId: project });
    const far = lib.upsertItem(owner, { kind: "write", ref: "doc_far", title: "Salaires", url: "/id/write/d/doc_far", folderId: other });
    const make = async (path: string, body: unknown): Promise<Json> => {
      const r = await fetch(`${base}${path}`, { method: "POST", headers: { cookie: people.camille!.cookie, origin: base, "content-type": "application/json" }, body: JSON.stringify(body) });
      expect(r.ok, path).toBe(true);
      return (await r.json()) as Json;
    };
    id.write = "doc_note";
    id.page = "art_site";
    id.deck = "art_deck";
    lib.upsertItem(owner, { kind: "page", ref: "art_site", title: "Site du film", folderId: project });
    // Listed twice, as a page that nobody filed and as a deck in the project.
    lib.upsertItem(owner, { kind: "page", ref: "art_deck", title: "Pitch" });
    lib.upsertItem(owner, { kind: "deck", ref: "art_deck", title: "Pitch", folderId: project });
    id.sheet = (await make("/id/api/sheet", { title: "Planning", folder_id: project })).sheet.id;
    await make(`/id/api/sheet/${id.sheet}/edit`, {
      changes: [
        { action: "add_column", name: "Lien", kind: "link" },
        { action: "add_row", values: { Nom: "Quai <b>nord</b>", Lien: near.id } },
        { action: "add_row", values: { Nom: "Compta", Lien: far.id } },
      ],
    });
    id.board = (await make("/id/api/canvas", { title: "Croquis", folder_id: project })).canvas.id;
  }, 30_000);
  afterAll(() => {
    server?.close();
    connector?.close();
  });
  beforeEach(() => void (mailer.sent.length = 0));

  it("is set by the people who edit the project, from their browser only", async () => {
    expect((await api("camille", "write")).body).toMatchObject({ title: "Note d'intention", can_link: true, can_mail: true, link: null, project: { name: "Film" } });
    expect((await api("sam", "write", { active: true, lock: "password" })).status).toBe(200);
    // Léa looks: she neither changes the link nor sees its address and password.
    expect((await api("lea", "write", { lock: "public" })).status).toBe(403);
    expect((await api("lea", "write")).body).toMatchObject({ can_link: false, link: null });
    expect((await api("nora", "write")).status).toBe(404);
    expect((await api("nobody", "write")).status).toBe(401);
    expect((await api("camille", "write", { lock: "public" }, { origin: "https://evil.test" })).status).toBe(403);
    // An agent, or another service, cannot open a page to the outside.
    const token = await connectAgent(base, people.camille!, RESOURCE, "Aide de Camille");
    expect((await api("nobody", "write", { lock: "public" }, { origin: base, authorization: `Bearer ${token}` })).status).toBe(401);
    expect((await api("nobody", "write", { lock: "public" }, { origin: base, "x-dada-internal-secret": "s3cret", "x-dada-user": "camille@studio.test" })).status).toBe(401);
    expect((await api("camille", "write")).body.link.lock).toBe("password");
  });

  it("refuses settings that make no sense", async () => {
    for (const bad of [{ lock: "none" }, { allowed: ["pas une adresse"] }, { allowed: "x" }, { password: "abc" }, { expires_at: "2020-01-01" }, { expires_at: "demain" }]) expect((await api("camille", "write", bad)).status, JSON.stringify(bad)).toBe(400);
  });

  it("shows a Doc read only to whoever has the public link, with its own pictures and no script", async () => {
    const path = await share("write", { lock: "public" });
    const r = await visitor().get(path);
    const html = await r.text();
    expect(r.status).toBe(200);
    expect(html).toContain("Le quai, la nuit.");
    expect(html).not.toMatch(/<script|href="javascript:/i);
    expect(html).toContain(`src="${path}/file/${FILE}"`);
    expect(html).not.toContain(`docs/doc_note/files`);
    expect(r.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(r.headers.get("x-robots-tag")).toContain("noindex");
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(await (await visitor().get(`${path}/file/${FILE}`)).text()).toBe("PNG");
    expect((await visitor().get(`${path}/file/..%2Fstate`)).status).toBe(404);
    expect((await visitor().get(`${path}/get/docx`)).headers.get("content-disposition")).toContain("Note");
  });

  it("shows a Sheet without the names of pages from other projects, and a Canvas", async () => {
    const path = await share("sheet", { lock: "public" });
    for (const p of [path, `${path}/get/csv`, `${path}/get/md`]) {
      const text = await (await visitor().get(p)).text();
      expect(text, p).toContain("Repérages");
      expect(text, p).not.toContain("Salaires");
      expect(text, p).not.toContain("doc_near");
    }
    expect(await (await visitor().get(path)).text()).toContain("Quai &lt;b&gt;nord");
    const board = await (await visitor().get(await share("board", { lock: "public" }))).text();
    expect(board).toContain("<svg");
    expect(board).not.toContain("<script");
  });

  describe("for a Web page and a Deck, which run their own code", () => {
    const frame = (b: Browser, path: string, headers: Record<string, string> = {}) => fetch(`${base}${path}/page`, { redirect: "manual", headers: { cookie: b.cookie, ...headers } });
    /** The address of the frame, as the page gives it. */
    const frameOf = async (b: Browser, path: string) => /<iframe src="([^"]+)"/.exec(await (await b.get(path)).text())![1]!;

    it("shows them in a closed frame, under the same bar as the others", async () => {
      for (const kind of ["page", "deck"]) {
        const path = await share(kind, { lock: "public" });
        const r = await visitor().get(path);
        const html = await r.text();
        expect(r.status, kind).toBe(200);
        expect(html).toContain(`src="${path}/page"`);
        expect(html).not.toContain("allow-same-origin");
        expect(html).not.toContain("Nuit blanche");
        expect(r.headers.get("content-security-policy")).toMatch(/default-src 'none'.*frame-src 'self'/);
        const inside = await frame(visitor(), path, { "sec-fetch-dest": "iframe" });
        expect(inside.status).toBe(200);
        expect(await inside.text()).toContain("Nuit blanche");
        // Without our origin, even if its address is opened some other way, and in no one else's page.
        const policy = inside.headers.get("content-security-policy")!;
        expect(policy).toMatch(/^sandbox allow-scripts/);
        expect(policy).not.toContain("allow-same-origin");
        expect(policy).toContain("frame-ancestors 'self'");
        expect(inside.headers.get("cache-control")).toBe("no-store");
        expect(inside.headers.get("referrer-policy")).toBe("no-referrer");
        expect((await frame(visitor(), path, { "sec-fetch-dest": "document" })).headers.get("location")).toBe(path);
      }
      // The frame is for these two only.
      const doc = await share("write", { lock: "public" });
      expect((await visitor().get(doc)).headers.get("content-security-policy")).not.toContain("frame-src");
      expect((await frame(visitor(), doc)).status).toBe(404);
    });

    it("keeps the frame behind the same lock", async () => {
      for (const kind of ["page", "deck"]) {
        const path = await share(kind, { lock: "password", password: "tulip-canoe-lamp-42" });
        const v = visitor();
        expect((await v.get(path)).status).toBe(401);
        expect((await frame(v, path)).status).toBe(401);
        await v.post(`${path}/password`, { password: "tulip-canoe-lamp-42" });
        expect((await frame(v, path)).status).toBe(200);
        // A browser may keep the cookie from a page without an origin: the frame's address is enough, for this lock only.
        const src = await frameOf(v, path);
        const bare = async (address: string) => (await visitor().get(address)).status;
        expect(await bare(src)).toBe(200);
        expect(await bare(`${path}/page?k=x`)).toBe(401);
        expect(await bare(src.replace("/page?", "?"))).toBe(401);
        expect(await bare(src.replace(path, await share(kind === "page" ? "deck" : "page", { lock: "password" })))).toBe(401);
        vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 61 * 60_000 });
        expect(await bare(src)).toBe(401);
        // The page reloads itself in a tab left open: the visitor's own pass still counts.
        expect((await v.get(src)).status).toBe(200);
        vi.useRealTimers();
        await share(kind, { lock: "email", allowed: ["ines@client.test"] });
        expect(await bare(src)).toBe(401);
        await settle();
        expect((await frame(v, path)).status).toBe(401);
        await v.post(`${path}/email`, { email: "ines@client.test" });
        await settle();
        expect((await v.post(`${path}/code`, { code: "00000000" })).status).toBe(401);
        await v.post(`${path}/code`, { code: lastCode() });
        expect((await v.get(path)).status).toBe(200);
        expect((await frame(v, path)).status).toBe(200);
        const invited = await frameOf(v, path);
        await share(kind, { allowed: ["@partner.test"] });
        expect((await frame(v, path)).status).toBe(401);
        expect((await visitor().get(invited)).status).toBe(401);
        await share(kind, { active: false });
        expect((await frame(v, path)).status).toBe(410);
      }
    });

    it("is read only for people invited to it, and makes them no account", async () => {
      for (const kind of ["page", "deck"]) {
        for (const level of ["edit", "suggest", "comment"]) expect((await api("camille", kind, { lock: "email", allowed: ["max@client.test"], levels: { "max@client.test": level } })).status, `${kind} ${level}`).toBe(400);
        const path = await share(kind, { lock: "email", allowed: ["max@client.test"], levels: { "max@client.test": "view" } });
        const v = visitor();
        await settle();
        await v.post(`${path}/email`, { email: "max@client.test" });
        await settle();
        await v.post(`${path}/code`, { code: lastCode() });
        expect((await v.get(path)).status).toBe(200);
        expect(store.userByEmail("max@client.test")).toBeFalsy();
        expect((await api("camille", kind)).body.link.guests).toEqual(["max@client.test"]);
      }
      const team = await (await people.camille!.get("/id/team")).text();
      expect(team).toContain("max@client.test");
      expect(team).toContain("Site du film");
      expect(team).toContain("Pitch");
    });

    it("has one link when it is listed both as a page and as a deck", async () => {
      const path = await share("deck", { lock: "public" });
      const asPage = async (change?: Json) => {
        const r = await fetch(`${base}/id/api/share/page/art_deck`, { method: change ? "PUT" : "GET", headers: { cookie: people.camille!.cookie, origin: base, "content-type": "application/json" }, ...(change ? { body: JSON.stringify(change) } : {}) });
        return (await r.json()) as Json;
      };
      expect(await asPage()).toMatchObject({ project: { name: "Film" }, link: { url: `${base}${path}` } });
      await asPage({ active: false });
      expect((await api("camille", "deck")).body.link.active).toBe(false);
      expect((await visitor().get(path)).status).toBe(410);
      expect(store.db.prepare("SELECT COUNT(*) AS n FROM share_links WHERE ref = 'art_deck'").get()).toEqual({ n: 1 });
    });

    it("is shared by the people who edit the project, and closes with the page in the archives", async () => {
      for (const kind of ["page", "deck"]) {
        const path = await share(kind, { lock: "public" });
        expect((await api("lea", kind, { lock: "public" })).status).toBe(403);
        expect((await api("lea", kind)).body).toMatchObject({ can_link: false, link: null });
        expect((await api("nora", kind)).status).toBe(404);
        // The Deck is listed a second time outside the project: the archives of the project still close it.
        const put = store.db.prepare("UPDATE lib_folders SET deleted_at = ? WHERE name = 'Film'");
        put.run(new Date().toISOString());
        expect((await visitor().get(path)).status).toBe(404);
        expect((await frame(visitor(), path)).status).toBe(404);
        expect((await api("camille", kind)).status).toBe(404);
        put.run(null);
        expect((await visitor().get(path)).status).toBe(200);
      }
    });

    it("gives its files to take away, unless they are closed", async () => {
      const page = await share("page", { lock: "public" });
      expect(await (await visitor().get(page)).text()).toContain(`${page}/get/html`);
      expect((await visitor().get(`${page}/get/html`)).headers.get("content-disposition")).toContain("Site");
      const deck = await share("deck", { lock: "public" });
      expect(await (await visitor().get(deck)).text()).toMatch(/\/get\/pptx.*\/get\/md.*\/get\/html/);
      await share("page", { allow_download: false });
      expect((await visitor().get(`${page}/get/html`)).status).toBe(403);
      // A Deck read from its saved copy has no HTML.
      deckHtml = false;
      expect((await visitor().get(`${deck}/get/html`)).status).toBe(502);
      deckHtml = true;
    });

    it("still opens when the person who made the link left the project", async () => {
      const sam = store.userByEmail("sam@studio.test")!.id;
      const film = lib.itemByRef(store.membershipsOf(sam)[0]!.workspace_id, "page", "art_site")!.folder_id!;
      store.db.prepare("DELETE FROM share_links WHERE ref = 'art_site'").run();
      const path = new URL((await api("sam", "page", { active: true, lock: "public" })).body.link.url).pathname;
      expect((await frame(visitor(), path)).status).toBe(200);
      expect(readAs.at(-1)).toBe(sam);
      store.db.prepare("DELETE FROM project_members WHERE user_id = ?").run(sam);
      expect((await frame(visitor(), path)).status).toBe(200);
      expect(readAs.at(-1)).toBe(store.userByEmail("camille@studio.test")!.id);
      lib.access.setMember(film, sam, "editor", store.userByEmail("camille@studio.test")!.id);
    });

    it("says in the library which pages are open, and how", async () => {
      const shared = async () => {
        const { items } = (await (await people.camille!.get("/id/api/library/tree")).json()) as Json;
        return Object.fromEntries(items.map((i: Json) => [i.ref, i.shared]));
      };
      await share("page", { lock: "public" });
      await share("deck", { lock: "password" });
      await share("write", { active: false });
      expect(await shared()).toMatchObject({ art_site: "public", art_deck: "password", doc_note: undefined });
      await share("page", { active: false });
      expect((await shared()).art_site).toBeUndefined();
    });
  });

  it("opens with the password, and closes again when it changes", async () => {
    const path = await share("write", { lock: "password", password: "tulip-canoe-lamp-42" });
    const v = visitor();
    expect((await v.get(path)).status).toBe(401);
    expect((await v.get(`${path}/file/${FILE}`)).status).toBe(401);
    expect((await v.get(`${path}/get/md`)).status).toBe(401);
    expect((await v.post(`${path}/password`, { password: "faux" })).status).toBe(401);
    expect((await v.post(`${path}/password`, { password: "" })).status).toBe(401);
    expect((await v.post(`${path}/password`, { password: " tulip-canoe-lamp-42 " })).status).toBe(303);
    expect((await v.get(path)).status).toBe(200);
    // The pass is for this page only.
    const other = await share("sheet", { lock: "password", password: "tulip-canoe-lamp-42" });
    expect((await v.get(other)).status).toBe(401);
    await share("write", { password: "tulip-canoe-lamp-43" });
    expect((await v.get(path)).status).toBe(401);
    // The password is never kept in clear.
    expect(JSON.stringify(store.db.prepare("SELECT * FROM share_links").all())).not.toContain("tulip");
  });

  it("opens with a code sent to an address of the list, and never tells who is on it", async () => {
    const path = await share("write", { lock: "email", allowed: ["client@client.test", "@partner.test"] });
    await settle();
    mailer.sent.length = 0;
    const v = visitor();
    const stranger = visitor();
    const answers = [];
    for (const [b, email] of [[stranger, "inconnu@ailleurs.test"], [v, "Client@client.test"]] as const) {
      const r = await b.post(`${path}/email`, { email });
      answers.push([r.status, (await (await b.get(path)).text()).replace(/[\w.]+@[\w.]+/g, "")]);
    }
    await settle();
    expect(answers[0]).toEqual(answers[1]);
    expect(mailer.sent.map((m) => m.to)).toEqual(["client@client.test"]);
    const code = lastCode();
    // Someone else's code does not work with another address.
    expect((await stranger.post(`${path}/code`, { code })).status).toBe(401);
    expect((await v.post(`${path}/code`, { code })).status).toBe(303);
    expect((await v.get(path)).status).toBe(200);
    // Once only.
    const again = visitor();
    await again.post(`${path}/email`, { email: "stop@ailleurs.test" });
    expect((await again.post(`${path}/code`, { code })).status).toBe(401);
    // Taken off the list: out at once.
    await share("write", { allowed: ["@partner.test"] });
    expect((await v.get(path)).status).toBe(401);
  });

  it("writes to the people added, who wait until they open the page", async () => {
    await share("sheet", { lock: "email", allowed: ["ines@client.test", "@partner.test"] });
    await settle();
    // Once each, never to a whole domain, and not again at the next change.
    expect(mailer.sent.map((m) => m.to)).toEqual(["ines@client.test"]);
    const path = await share("sheet", { allow_download: false });
    await settle();
    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0]!.text).toContain(path);
    expect((await api("camille", "sheet")).body.link.guests).toEqual([]);
    const v = visitor();
    await v.post(`${path}/email`, { email: "ines@client.test" });
    await settle();
    await v.post(`${path}/code`, { code: lastCode() });
    expect((await api("camille", "sheet")).body.link.guests).toEqual(["ines@client.test"]);
    await share("sheet", { allowed: ["@partner.test"] });
    expect((await api("camille", "sheet")).body.link.guests).toEqual([]);
    // Someone of the project is there already.
    expect((await api("camille", "sheet", { allowed: ["lea@studio.test"] })).status).toBe(400);
  });

  describe("with a level for each address", () => {
    const EVERY = { write: ["edit", "suggest", "comment", "view"], sheet: ["edit", "comment", "view"], board: ["edit", "view"] };
    /** Opens the link with a code, as this address, and follows it. */
    const enter = async (path: string, email: string, b = visitor()) => {
      await b.post(`${path}/email`, { email });
      await settle();
      await b.post(`${path}/code`, { code: lastCode() });
      return { b, ...(await b.follow(await b.get(path))) };
    };
    const read = async (b: Browser, path: string) => {
      const r = await b.get(path);
      return { status: r.status, body: (await r.json().catch(() => ({}))) as Json };
    };
    const send = async (b: Browser, path: string, body: unknown, method = "POST") => (await fetch(`${base}${path}`, { method, headers: { cookie: b.cookie, origin: base, "content-type": "application/json" }, body: JSON.stringify(body) })).status;
    const rightsOf = async (b: Browser, ref: string) => (await read(b, `/id/api/library/rights?kind=write&ref=${ref}`)).body.rights ?? [];
    const invite = async (kind: string, email: string, level: string, more: Json = {}) => {
      const path = await share(kind, { lock: "email", allowed: [email], levels: { [email]: level }, ...more });
      await settle();
      return path;
    };

    it("takes only the levels the thing has, for one person at a time", async () => {
      for (const [kind, levels] of Object.entries(EVERY)) {
        for (const level of ["edit", "suggest", "comment", "view", "owner"]) {
          const r = await api("camille", kind, { lock: "email", allowed: ["ines@client.test"], levels: { "ines@client.test": level } });
          expect(r.status, `${kind} ${level}`).toBe(levels.includes(level) ? 200 : 400);
        }
      }
      expect((await api("camille", "write", { allowed: ["@partner.test"], levels: { "@partner.test": "edit" } })).status).toBe(400);
      // Taken off the list, then put back: they read, as anyone new.
      await invite("write", "ines@client.test", "edit");
      await share("write", { allowed: [] });
      expect((await share("write", { allowed: ["ines@client.test"] }), (await api("camille", "write")).body.link.levels)).toEqual({});
    });

    it("opens the real page to comment, suggest or edit, and the page to read otherwise", async () => {
      const want: Record<string, string[]> = { edit: ["view", "comment", "propose", "edit"], suggest: ["view", "comment", "propose"], comment: ["view", "comment"] };
      for (const level of EVERY.write) {
        const path = await invite("write", `${level}@client.test`, level);
        const { b, path: at } = await enter(path, `${level}@client.test`);
        expect(at, level).toBe(level === "view" ? "" : "/id/write/d/doc_note");
        const got = await read(b, "/id/api/library/rights?kind=write&ref=doc_note");
        if (level === "view") expect(got.status).toBe(401);
        else expect(got.body).toMatchObject({ rights: want[level], alone: true, download: true });
        // The page to read stays there for them.
        expect((await b.get(`${path}?view=1`)).status).toBe(200);
      }
    });

    it("counts each level on a Sheet and a Canvas", async () => {
      const cell = { ops: [{ op: "put", item: { id: "r_new", type: "row", cells: {} } }] };
      const talk = (row: string) => ({ ops: [{ op: "put", item: { id: "m_new", type: "comment", row, thread: [{ name: "x", text: "Bien" }] } }] });
      const at = `/id/api/sheet/${id.sheet}`;
      const commenter = await enter(await invite("sheet", "comment@client.test", "comment"), "comment@client.test");
      expect(commenter.path).toBe(`/id/sheet/${id.sheet}`);
      const row = (await read(commenter.b, at)).body.items.find((x: Json) => x.type === "row").id;
      expect(await send(commenter.b, `${at}/ops`, talk(row))).toBe(200);
      expect(await send(commenter.b, `${at}/ops`, cell)).toBe(403);
      const editor = await enter(await invite("sheet", "edit@client.test", "edit"), "edit@client.test");
      expect(await send(editor.b, `${at}/ops`, cell)).toBe(200);
      const note = { ops: [{ op: "put", node: { id: "n_new", type: "sticky", page: "p1", x: 0, y: 0, w: 100, h: 100, text: "Vu" } }] };
      const drawer = await enter(await invite("board", "edit@client.test", "edit"), "edit@client.test");
      expect(drawer.path).toBe(`/id/canvas/${id.board}`);
      expect(await send(drawer.b, `/id/api/canvas/${id.board}/ops`, note)).toBe(200);
      await share("board", { levels: { "edit@client.test": "view" } });
      expect(await send(drawer.b, `/id/api/canvas/${id.board}/ops`, note)).not.toBe(200);
    });

    it("shows nothing else of the team", async () => {
      const members = store.members(store.membershipsOf(store.userByEmail("camille@studio.test")!.id)[0]!.workspace_id).length;
      const { b, res } = await enter(await invite("sheet", "ines@client.test", "edit"), "ines@client.test");
      expect(await res.text()).not.toMatch(/"Film"|Budget secret|Salaires/);
      const seen = await Promise.all(["/id/api/library/search?q=", "/id/api/mentions/people", "/id/api/tags", `/id/api/sheet/${id.sheet}`, `/id/api/share/sheet/${id.sheet}`, "/id/api/library/rights?kind=write&ref=doc_far"].map(async (p) => JSON.stringify((await read(b, p)).body)));
      for (const text of seen) expect(text).not.toMatch(/"Film"|Budget secret|Salaires|studio\.test/);
      expect((await read(b, "/id/api/mentions/people")).body).toMatchObject({ people: [{ email: "ines@client.test", me: true }], agents: [] });
      for (const ref of ["doc_note", "doc_near", "doc_far"]) expect(await rightsOf(b, ref)).toEqual([]);
      for (const p of [`/id/api/canvas/${id.board}`, "/id/api/library/tree", "/id/api/agents", "/id/api/inbox"]) expect((await b.get(p)).status, p).not.toBe(200);
      for (const p of ["/id", "/id/team", "/id/library", "/id/settings"]) expect(await (await b.follow(await b.get(p))).res.text(), p).not.toMatch(/Budget secret|Note d'intention|Camille/);
      // They add nothing to the team, move nothing, and do not open the page to others.
      expect(await send(b, "/id/api/sheet", { title: "Le mien" })).toBeGreaterThanOrEqual(400);
      expect(await send(b, "/id/api/canvas", { title: "Le mien" })).toBeGreaterThanOrEqual(400);
      expect(await send(b, `/id/api/share/sheet/${id.sheet}`, { lock: "public" }, "PUT")).toBe(403);
      expect((await read(b, `/id/api/share/sheet/${id.sheet}`)).body).toMatchObject({ can_link: false, link: null });
      const item = store.db.prepare("SELECT id, folder_id FROM lib_items WHERE ref = ?").get(id.sheet!) as { id: string; folder_id: string };
      expect(await send(b, `/id/api/library/items/${item.id}`, { folder_id: null }, "PATCH")).toBeGreaterThanOrEqual(400);
      expect(store.db.prepare("SELECT folder_id FROM lib_items WHERE id = ?").get(item.id)).toEqual({ folder_id: item.folder_id });
      // Not one of the members, so not counted as one.
      const guest = store.userByEmail("ines@client.test")!;
      expect(store.membershipsOf(guest.id)).toEqual([]);
      expect(store.members(store.membershipsOf(store.userByEmail("camille@studio.test")!.id)[0]!.workspace_id)).toHaveLength(members);
      // No other service acts in their name.
      expect((await fetch(`${base}/id/api/library/rights?kind=sheet&ref=${id.sheet}`, { headers: { "x-dada-internal-secret": "s3cret", "x-dada-user": "ines@client.test" } })).status).not.toBe(200);
    });

    it("stops at once when they are taken off, when the link closes, or at its end date", async () => {
      const email = "ines@client.test";
      const all = ["view", "comment", "propose", "edit"];
      const { b } = await enter(await invite("write", email, "edit"), email);
      const now = () => rightsOf(b, "doc_note");
      expect(await now()).toEqual(all);
      await share("write", { levels: { [email]: "comment" } });
      expect(await now()).toEqual(["view", "comment"]);
      await share("write", { active: false });
      expect(await now()).toEqual([]);
      // Turned on again, it starts with nobody.
      await share("write", { lock: "public" });
      expect((await api("camille", "write")).body.link).toMatchObject({ allowed: [], people: [] });
      expect(await now()).toEqual([]);
      const back = await enter(await invite("write", email, "edit"), email);
      expect(await rightsOf(back.b, "doc_note")).toEqual(all);
      store.db.prepare("UPDATE share_links SET expires_at = ? WHERE kind = 'write'").run(new Date(Date.now() - 1000).toISOString());
      expect(await now()).toEqual([]);
      await share("write", { allowed: [], expires_at: null });
      expect(await now()).toEqual([]);
      // Back on the list: the address is proved again. What the link lets others do changes nothing for them.
      await share("write", { allowed: [email], levels: { [email]: "edit" } });
      expect(await now()).toEqual([]);
      const last = await enter(await share("write", {}), email);
      for (const lock of ["public", "password", "email"]) {
        await share("write", { lock });
        expect(await rightsOf(last.b, "doc_note"), lock).toEqual(all);
      }
    });

    it("keeps downloads closed for them too", async () => {
      const { b } = await enter(await invite("sheet", "ines@client.test", "edit", { allow_download: false }), "ines@client.test");
      const item = store.db.prepare("SELECT id FROM lib_items WHERE ref = ?").get(id.sheet!) as { id: string };
      expect((await b.get(`/id/export/${item.id}/csv`)).status).toBe(403);
      await share("sheet", { allow_download: true });
      expect((await b.get(`/id/export/${item.id}/csv`)).status).toBe(200);
    });

    it("never opens someone's team account with the code of a link", async () => {
      // Nora is in the team, not in this project: she signs in as usual, then has the page and her own place.
      const path = await invite("write", "nora@studio.test", "comment");
      const b = visitor();
      const first = await enter(path, "nora@studio.test", b);
      expect(first.path).toMatch(/^\/id\/login\?next=/);
      expect((await b.get("/id/api/library/search?q=")).status).toBe(401);
      expect((await signInWithCode(b, mailer, "nora@studio.test", new URL(first.path, base).searchParams.get("next")!)).path).toContain("/id/library/go/");
      expect(await rightsOf(b, "doc_note")).toEqual(["view", "comment"]);
      // Editing the page is not enough to take it away from the project, nor to see it once it is in the archives.
      await share("write", { levels: { "nora@studio.test": "edit" } });
      expect(await rightsOf(b, "doc_note")).toContain("edit");
      expect(await send(b, "/id/api/library/pages", { kind: "write", ref: "doc_note" }, "DELETE")).toBeGreaterThanOrEqual(400);
      expect(await rightsOf(b, "doc_note")).toContain("edit");
      const film = store.db.prepare("UPDATE lib_folders SET deleted_at = ? WHERE name = 'Film'");
      film.run(new Date().toISOString());
      expect(await rightsOf(b, "doc_note")).toEqual([]);
      film.run(null);
      // Put out of the team: the invitation gives nothing more than the page to read.
      const nora = store.userByEmail("nora@studio.test")!;
      store.db.prepare("UPDATE memberships SET status = 'deactivated' WHERE user_id = ?").run(nora.id);
      expect(await rightsOf(b, "doc_note")).toEqual([]);
      store.db.prepare("UPDATE memberships SET status = 'active' WHERE user_id = ?").run(nora.id);
    });
  });

  describe("with an invitation", () => {
    const invite = async (who: string, kind: string, body: unknown, headers: Record<string, string> = { origin: base }) => {
      const r = await fetch(`${base}/id/api/share/${kind}/${id[kind]}/invite`, { method: "POST", headers: { cookie: people[who]?.cookie ?? "", "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
      return { status: r.status, body: (await r.json().catch(() => ({}))) as Json };
    };
    const pathOf = (r: { body: Json }) => new URL(r.body.link.url).pathname;
    const linkIn = (text: string) => /\S+\/id\/s\/[\w-]{22}(\?invited=1)?(?=\s)/.exec(text)![0].replace(base, "");
    const prove = async (b: Browser, path: string, email: string) => {
      await b.post(`${path}/email`, { email });
      await settle();
      return b.post(`${path}/code`, { code: lastCode() });
    };
    beforeEach(() => {
      store.db.exec("DELETE FROM share_guests; DELETE FROM share_links;");
      mailer.sent.length = 0;
    });

    it("writes to each address, with the words of the person, and says what became of it", async () => {
      const r = await invite("camille", "write", { to: ["Ines@client.test", "paul@client.test", "@partner.test"], level: "comment", message: "Dis-moi <b>tout</b>.\nMerci" });
      expect(r.status).toBe(200);
      expect(mailer.sent.map((m) => m.to)).toEqual(["ines@client.test", "paul@client.test"]);
      expect(mailer.sent[0]!.text).toContain("Dis-moi <b>tout</b>.\nMerci\n\nOuvre la page");
      expect(mailer.sent[0]!.html).toContain("Dis-moi &lt;b&gt;tout&lt;/b&gt;.");
      expect(r.body).toMatchObject({ unsent: [], link: { active: true, lock: "email", levels: { "ines@client.test": "comment", "paul@client.test": "comment" } } });
      expect(r.body.link.people).toMatchObject([
        { entry: "ines@client.test", level: "comment", sent_at: expect.stringMatching(/^20/), opened_at: null },
        { entry: "paul@client.test", level: "comment", opened_at: null },
        { entry: "@partner.test", level: "view", sent_at: null },
      ]);
      const v = visitor();
      await prove(v, pathOf(r), "ines@client.test");
      const nora = visitor();
      await prove(nora, pathOf(r), "nora@partner.test");
      expect((await api("camille", "write")).body.link.people).toMatchObject([{ opened_at: expect.stringMatching(/^20/) }, { opened_at: null }, {}, { entry: "nora@partner.test", level: "view", opened_at: expect.any(String) }]);
      // Sent again, with another level. The third time that day is the last.
      expect((await invite("camille", "write", { to: ["paul@client.test"], level: "suggest" })).body.link.levels["paul@client.test"]).toBe("suggest");
      expect((await invite("camille", "write", { to: ["paul@client.test"] })).body.unsent).toEqual([]);
      expect((await invite("camille", "write", { to: ["paul@client.test"] })).body.unsent).toEqual(["paul@client.test"]);
    });

    it("says so when an e-mail did not leave", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const fails = vi.spyOn(mailer, "send").mockRejectedValue(new Error("no server"));
      const r = await invite("camille", "sheet", { to: ["ines@client.test"] });
      fails.mockRestore();
      expect(r.body).toMatchObject({ unsent: ["ines@client.test"], link: { people: [{ entry: "ines@client.test", sent_at: null }] } });
    });

    it("is for the people who edit the project, from their browser only, and refuses what makes no sense", async () => {
      expect((await invite("lea", "write", { to: ["ines@client.test"] })).status).toBe(403);
      expect((await invite("nora", "write", { to: ["ines@client.test"] })).status).toBe(404);
      expect((await invite("camille", "write", { to: ["ines@client.test"] }, { origin: "https://evil.test" })).status).toBe(403);
      for (const bad of [{}, { to: [] }, { to: ["ines"] }, { to: ["lea@studio.test"] }, { to: ["ines@client.test"], level: "owner" }, { to: ["ines@client.test"], message: "x".repeat(1001) }, { to: Array.from({ length: 31 }, (_, i) => `n${i}@client.test`) }])
        expect((await invite("camille", "write", bad)).status, JSON.stringify(bad).slice(0, 80)).toBe(400);
      expect(mailer.sent).toEqual([]);
      expect((await api("camille", "write")).body.link).toBeNull();
    });

    it("works next to a password, which they do not need", async () => {
      await share("write", { lock: "password", password: "tulip-canoe-lamp-42" });
      const r = await invite("camille", "write", { to: ["ines@client.test"], level: "comment" });
      expect(r.body.link.lock).toBe("password");
      const at = linkIn(mailer.sent[0]!.text);
      const path = pathOf(r);
      expect(at).toBe(`${path}?invited=1`);
      const v = visitor();
      const first = await (await v.get(at)).text();
      expect(first).toContain('name="email"');
      expect(first).toContain("J'ai le mot de passe");
      expect(await (await v.get(path)).text()).toContain("Invité par e-mail");
      // The code's page comes back at the same address, then the real page opens.
      expect((await v.post(`${path}/email`, { email: "ines@client.test" })).headers.get("location")).toBe(at);
      await settle();
      expect(await (await v.get(at)).text()).toContain('name="code"');
      expect((await v.post(`${path}/code`, { code: lastCode() })).status).toBe(303);
      expect((await v.follow(await v.get(path))).path).toBe("/id/write/d/doc_note");
      // The password still works for the others, and they read only.
      const other = visitor();
      await other.post(`${path}/password`, { password: "tulip-canoe-lamp-42" });
      const page = await (await other.get(path)).text();
      expect(page).toContain("sans ton nom");
      expect(page).toContain("?invited=1");
      // Another password: the invited person stays in, the others do not.
      await share("write", { password: "tulip-canoe-lamp-43" });
      expect((await other.get(path)).status).toBe(401);
      expect((await v.get(`${path}?view=1`)).status).toBe(200);
      // Taken off alone, whatever this window believed of the list.
      await invite("camille", "write", { to: ["paul@client.test"] });
      expect((await api("camille", "write", { remove: "ines@client.test" })).body.link.allowed).toEqual(["paul@client.test"]);
      expect((await v.get(`${path}?view=1`)).status).toBe(401);
    });

    it("asks for no code when the link already gives as much to anyone", async () => {
      await share("write", { lock: "public" });
      const r = await invite("camille", "write", { to: ["ines@client.test"] });
      expect(linkIn(mailer.sent[0]!.text)).toBe(pathOf(r));
      expect(mailer.sent[0]!.text).toContain("sans ton nom");
      // More than reading: the address is asked first, and can be skipped.
      await invite("camille", "write", { to: ["paul@client.test"], level: "edit" });
      const at = linkIn(mailer.sent[1]!.text);
      expect(at).toBe(`${pathOf(r)}?invited=1`);
      const v = visitor();
      expect(await (await v.get(at)).text()).toContain("Lire sans donner mon adresse");
      expect((await v.get(pathOf(r))).status).toBe(200);
      await prove(v, pathOf(r), "paul@client.test");
      expect((await v.follow(await v.get(pathOf(r)))).path).toBe("/id/write/d/doc_note");
    });

    it("opens a closed link for the people invited now, and nobody else", async () => {
      const path = await share("write", { lock: "public" });
      await share("write", { allowed: ["old@client.test"] });
      await share("write", { active: false });
      const r = await invite("camille", "write", { to: ["ines@client.test"] });
      expect(r.body.link).toMatchObject({ active: true, lock: "email", allowed: ["ines@client.test"] });
      expect((await visitor().get(path)).status).toBe(401);
      // A link past its end date is not opened again by an invitation.
      store.db.prepare("UPDATE share_links SET expires_at = ?").run(new Date(Date.now() - 1000).toISOString());
      expect((await invite("camille", "write", { to: ["paul@client.test"] })).status).toBe(400);
    });

    it("asks for a new code once someone was taken off, or the link turned off, even in the same browser", async () => {
      const email = "ines@client.test";
      const again = { to: [email], level: "edit" };
      const path = pathOf(await invite("camille", "write", again));
      const v = visitor();
      const opens = async () => (await v.get(`${path}?view=1`)).status;
      const rights = async () => ((await (await v.get("/id/api/library/rights?kind=write&ref=doc_note")).json()) as Json).rights ?? [];
      const wayOut: Record<string, () => Promise<unknown>> = {
        "taken off": () => api("camille", "write", { remove: email }),
        "turned off": () => api("camille", "write", { active: false }),
      };
      for (const [how, out] of Object.entries(wayOut)) {
        await prove(v, path, email);
        await v.follow(await v.get(path));
        expect([await opens(), (await rights()).includes("edit")], how).toEqual([200, true]);
        await out();
        mailer.sent.length = 0;
        const r = how === "taken off" ? await invite("camille", "write", again) : await api("camille", "write", { active: true, lock: "email", allowed: [email], levels: { [email]: "edit" } });
        await settle();
        expect(mailer.sent.map((m) => m.to), how).toEqual([email]);
        expect(r.body.link.people, how).toMatchObject([{ entry: email, opened_at: null }]);
        expect([await opens(), await rights()], how).toEqual([401, []]);
      }
      // A code asked before being taken off is worth nothing after.
      await v.post(`${path}/email`, { email });
      await settle();
      const code = lastCode();
      await api("camille", "write", { remove: email });
      expect((await v.post(`${path}/code`, { code })).status).toBe(401);
      await invite("camille", "write", again);
      expect((await v.post(`${path}/code`, { code })).status).toBe(401);
    });

    it("keeps the people who were in before the update", async () => {
      const path = pathOf(await invite("camille", "write", { to: ["ines@client.test"] }));
      // As it was: an invitation without a proof, and a cookie that holds none.
      store.db.exec("UPDATE share_guests SET proof = NULL");
      const v = visitor();
      await prove(v, path, "ines@client.test");
      expect((await v.get(path)).status).toBe(200);
      // Their cookie keeps the rule of before: another lock asks for a code again, even once the first one is back.
      await api("camille", "write", { lock: "public" });
      await api("camille", "write", { lock: "email" });
      expect((await v.get(path)).status).toBe(401);
      await prove(v, path, "ines@client.test");
      expect((await v.get(path)).status).toBe(200);
      await api("camille", "write", { remove: "ines@client.test" });
      await invite("camille", "write", { to: ["ines@client.test"] });
      expect((await v.get(path)).status).toBe(401);
    });

    it("asks for the password again once the link was turned off", async () => {
      const password = "tulip-canoe-lamp-42";
      const path = await share("write", { lock: "password", password });
      const v = visitor();
      await v.post(`${path}/password`, { password });
      expect((await v.get(path)).status).toBe(200);
      await share("write", { active: false });
      await share("write", { lock: "password" });
      expect((await v.get(path)).status).toBe(401);
      await v.post(`${path}/password`, { password });
      expect((await v.get(path)).status).toBe(200);
    });

    it("does not take the cookie of another link", async () => {
      const email = "ines@client.test";
      const mine = pathOf(await invite("camille", "sheet", { to: [email] }));
      const v = visitor();
      await prove(v, mine, email);
      await share("write", { lock: "public" });
      const other = pathOf(await invite("camille", "write", { to: [email], level: "edit" }));
      const ids = Object.fromEntries((store.db.prepare("SELECT kind, id FROM share_links").all() as { kind: string; id: string }[]).map((l) => [l.kind, l.id.slice(4)]));
      v.cookie = v.cookie.replace(ids.sheet!, ids.write!);
      expect(v.cookie).toContain(`dada_s_${ids.write}`);
      expect((await v.follow(await v.get(other))).path).toBe("");
      expect(await (await v.get("/id/api/library/rights?kind=write&ref=doc_note")).json()).not.toHaveProperty("rights");
    });

    it("never says that someone came when they refused to be counted", async () => {
      const path = pathOf(await invite("camille", "write", { to: ["ines@client.test", "@partner.test"] }));
      for (const email of ["ines@client.test", "nora@partner.test"]) {
        const v = visitor();
        await prove(v, path, email);
        await v.post(`${path}/views`, { count: "no" });
        expect((await v.get(path)).status).toBe(200);
      }
      const { link } = (await api("camille", "write")).body;
      expect(link.people).toMatchObject([{ entry: "ines@client.test", opened_at: null, refused: true }, { entry: "@partner.test" }]);
      expect(link.people).toHaveLength(2);
      expect(link.guests).toEqual([]);
      store.db.exec("DELETE FROM page_view_refusals");
    });

    it("is refused on a server that sends no e-mail", async () => {
      const config = loadConfig({ DADA_PUBLIC_URL: base, DADA_DATA_DIR: ":memory:", DADA_INTERNAL_SECRET: "s3cret" });
      const { app } = await createApp(config, store, { mailer: null, bridge: fakeBridge() as unknown as ArtifactServerBridge, social: [] });
      const mute = await new Promise<Server>((done) => { const s = app.listen(0, () => done(s)); });
      const { port } = mute.address() as { port: number };
      const r = await fetch(`http://localhost:${port}/id/api/share/write/doc_note/invite`, { method: "POST", headers: { cookie: people.camille!.cookie, origin: base, "content-type": "application/json" }, body: JSON.stringify({ to: ["ines@client.test"] }) });
      expect([r.status, ((await r.json()) as Json).error]).toEqual([400, expect.stringContaining("n'envoie pas d'e-mails")]);
      expect((await api("camille", "write")).body.link).toBeNull();
      mute.close();
    });

    it("does not wake up the lists that were asleep before", async () => {
      await invite("camille", "write", { to: ["ines@client.test"], level: "edit" });
      await invite("camille", "sheet", { to: ["ines@client.test"] });
      await invite("camille", "board", { to: ["ines@client.test"] });
      // Someone taken off a list before the update left a line behind, whatever the lock.
      const left = store.db.prepare("INSERT INTO share_guests (link_id, email, opened_at) SELECT id, ?, '2026-01-01' FROM share_links WHERE kind = ?");
      for (const kind of ["write", "sheet"]) left.run("paul@client.test", kind);
      store.db.exec("UPDATE share_links SET lock = 'password' WHERE kind = 'sheet'; UPDATE share_links SET active = 0 WHERE kind = 'board'; ALTER TABLE share_links DROP COLUMN allowed_before");
      new ShareLinks(store.db, {} as never);
      const rows = store.db.prepare("SELECT kind, allowed, allowed_before FROM share_links ORDER BY kind").all();
      const list = '["ines@client.test"]';
      expect(rows).toMatchObject([{ kind: "board", allowed: "[]", allowed_before: list }, { kind: "sheet", allowed: "[]", allowed_before: list }, { kind: "write", allowed: list, allowed_before: null }]);
      // Nothing is left of these invitations either: invited again, they are new.
      expect(store.db.prepare("SELECT l.kind, g.email FROM share_guests g JOIN share_links l ON l.id = g.link_id").all()).toMatchObject([{ kind: "write", email: "ines@client.test" }]);
      // Once only.
      store.db.exec("UPDATE share_links SET allowed = '[\"paul@client.test\"]' WHERE kind = 'sheet'");
      new ShareLinks(store.db, {} as never);
      expect(store.db.prepare("SELECT allowed FROM share_links WHERE kind = 'sheet'").get()).toMatchObject({ allowed: '["paul@client.test"]' });
      store.db.exec("DELETE FROM share_guests; DELETE FROM share_links;");
    });
  });

  it("gives five tries for a code", async () => {
    const path = await share("write", { lock: "email", allowed: ["@partner.test"] });
    const v = visitor();
    await v.post(`${path}/email`, { email: "nora@partner.test" });
    await settle();
    const code = lastCode();
    const wrong = code === "00000000" ? "00000001" : "00000000";
    for (let i = 0; i < 5; i++) expect((await v.post(`${path}/code`, { code: wrong })).status).toBe(401);
    expect((await v.post(`${path}/code`, { code })).status).toBe(401);
  });

  it("closes at its end date, when turned off, and when the page leaves the library", async () => {
    const path = await share("write", { lock: "public", expires_at: new Date(Date.now() + 86400_000).toISOString() });
    expect((await visitor().get(path)).status).toBe(200);
    store.db.prepare("UPDATE share_links SET expires_at = ? WHERE kind = 'write'").run(new Date(Date.now() - 1000).toISOString());
    expect((await visitor().get(path)).status).toBe(410);
    expect((await api("camille", "write")).body.link.ended).toBe(true);
    await share("write", {});
    expect((await visitor().get(path)).status).toBe(200);
    await share("write", { active: false });
    expect((await visitor().get(path)).status).toBe(410);
    expect((await visitor().get(`${path}/file/${FILE}`)).status).toBe(410);
    expect((await visitor().get("/id/s/AAAAAAAAAAAAAAAAAAAAAA")).status).toBe(404);
  });

  it("keeps downloads closed when asked", async () => {
    const path = await share("write", { lock: "public", allow_download: false });
    expect(await (await visitor().get(path)).text()).not.toContain("/get/");
    expect((await visitor().get(`${path}/get/docx`)).status).toBe(403);
  });

  it("sends the team to the real page, and keeps others at the lock", async () => {
    const path = await share("write", { lock: "password", password: "tulip-canoe-lamp-42" });
    expect((await people.lea!.get(path)).headers.get("location")).toContain("/id/library/go/");
    // Nora is in the team, not in this closed project.
    expect((await people.nora!.get(path)).status).toBe(401);
    expect((await people.camille!.get(`${path}?view=1`)).status).toBe(401);
  });

  it("stops a flood of passwords, whatever the address it comes from", async () => {
    const path = await share("board", { lock: "password", password: "tulip-canoe-lamp-42" });
    let status = 0;
    for (let i = 0; i < 52; i++) status = (await fetch(`${base}${path}/password`, { method: "POST", headers: { "x-forwarded-for": `10.0.0.${i}`, "content-type": "application/x-www-form-urlencoded" }, body: "password=faux" })).status;
    expect(status).toBe(429);
  });
});
