import express from "express";
import type { Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { ArtifactServerBridge } from "../src/artifact-server.ts";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { Library } from "../src/library.ts";
import { LogMailer } from "../src/mail.ts";
import { emailAllowed, newPassword } from "../src/share-links.ts";
import { Browser, connectAgent, fakeBridge, listen, signInWithCode } from "./helpers.ts";

/**
 * A Doc, a Sheet and a Canvas shared by link with people who have no account.
 * Camille owns the team. Sam edits the project, Léa only looks at it, Nora is a member outside it.
 */
const PORT = 4971;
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
  const visitor = () => new Browser(() => base);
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
