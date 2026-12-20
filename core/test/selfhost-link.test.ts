import { randomBytes } from "node:crypto";
import { createServer } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.ts";
import type { ArtifactServerBridge } from "../src/artifact-server.ts";
import { Cells } from "../src/cells.ts";
import { loadConfig } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { emailHash } from "../src/hub.ts";
import { LINK_SETTING } from "../src/hub-link.ts";
import { LogMailer } from "../src/mail.ts";
import { Usage } from "../src/usage.ts";
import { Browser, fakeBridge, signInWithCode } from "./helpers.ts";
import { hostedExtension } from "../src/hosted-extension.ts";

/**
 * A Dada Page installed elsewhere (self-host), linked to a Dada Page account by its owner:
 * the hub lists it, its sign-in offers « Continuer avec Dada Page », and it sends only what its owner allows.
 */
const freePort = () =>
  new Promise<number>((resolve) => {
    const s = createServer().listen(0, "127.0.0.1", () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
  });

describe("linking a self-hosted Dada Page to an account", () => {
  const mailer = new LogMailer();
  const controlStore = new Store(":memory:");
  let cells: Cells;
  let control = { url: "", close: () => {} };
  const hubAna = new Browser(() => control.url);

  const selfStore = new Store(":memory:");
  let self = { url: "", close: () => {} };
  let usage: Usage;
  const selfAna = new Browser(() => self.url);

  beforeAll(async () => {
    const controlPort = await freePort();
    const controlConfig = loadConfig({ DADA_PUBLIC_URL: `http://127.0.0.1:${controlPort}`, DADA_MODE: "hosted", DADA_DATA_DIR: ":memory:" });
    cells = new Cells(controlStore, { orgDomain: "dadapage.test", contentDomain: "dadapage-content.test", masterKey: randomBytes(32), provisionerSecret: "p", opsAdmins: ["ops@dadapage.test"], allowHttpLinks: true }, controlConfig.publicUrl);
    const { app } = await createApp(controlConfig, controlStore, { mailer, social: [], extensions: [hostedExtension({ billing: null, cells })], bridge: fakeBridge() as unknown as ArtifactServerBridge });
    const controlServer = app.listen(controlPort, "127.0.0.1");
    await new Promise((r) => controlServer.once("listening", r));
    control = { url: controlConfig.publicUrl, close: () => controlServer.close() };

    // The self-host must know its own address before it starts (the hub calls it back there).
    const port = await freePort();
    const selfUrl = `http://localhost:${port}`;
    const config = loadConfig({ DADA_PUBLIC_URL: selfUrl, DADA_DATA_DIR: ":memory:" });
    usage = new Usage(selfStore, config, () => "v1.2.0", {});
    const owner = selfStore.createUser("ana@example.com", "Ana");
    const ws = selfStore.createWorkspace("Atelier Léa", "selfhost");
    selfStore.addMember(ws.id, owner.id, "owner");
    const made = await createApp(config, selfStore, { mailer, social: [], bridge: fakeBridge() as unknown as ArtifactServerBridge, usage, linkHub: control.url });
    selfStore.db.prepare("INSERT INTO lib_items (id, workspace_id, kind, ref, title, created_by, created_at, updated_at) VALUES ('i1', ?, 'deck', 'art_1', 'Budget secret Projet Lune', ?, '2026-12-20', '2026-12-20')").run(ws.id, owner.id);
    const server = made.app.listen(port, "localhost");
    await new Promise((r) => server.once("listening", r));
    self = { url: selfUrl, close: () => server.close() };
  });
  afterAll(() => {
    control.close();
    self.close();
  });

  it("before linking: no hub button, no switcher, and a way to link for the owner", async () => {
    await signInWithCode(selfAna, mailer, "ana@example.com", "/id");
    const login = await (await new Browser(() => self.url).get("/id/login")).text();
    expect(login).not.toContain("Continuer avec Dada Page");
    expect((await selfAna.get("/id/api/orgs")).status).toBe(404);
    const settings = await (await selfAna.get("/id/hub/settings")).text();
    expect(settings).toContain(`${control.url}/id/orgs/link?url=${encodeURIComponent(self.url)}`);
    expect(await usage.push()).toBe(false);
  });

  it("the hub refuses odd addresses (no IP, no port, https only)", async () => {
    await signInWithCode(hubAna, mailer, "ana@example.com", "/id/orgs");
    await hubAna.post("/id/welcome", { name: "Ana", next: "/id/orgs" });
    expect((await hubAna.get("/id/orgs")).status).toBe(200);
    const strict = new Cells(new Store(":memory:"), { ...cells.cfg, allowHttpLinks: false }, "https://app.dadapage.test");
    expect(strict.linkOrigin("dada.mon-studio.com")).toBe("https://dada.mon-studio.com");
    expect(strict.linkOrigin("https://dada.mon-studio.com/id/team")).toBe("https://dada.mon-studio.com");
    expect(strict.linkOrigin("http://dada.mon-studio.com")).toBeNull();
    expect(strict.linkOrigin("https://10.0.0.4")).toBeNull();
    expect(strict.linkOrigin("https://dada.mon-studio.com:8443")).toBeNull();
    expect(strict.linkOrigin("https://localhost")).toBeNull();
    expect(strict.linkOrigin("studio.dadapage.test")).toBeNull();
    const bad = await hubAna.post("/id/orgs/link", { url: "pas une adresse" });
    expect(bad.status).toBe(400);
  });

  it("links: the owner types the address on the hub, says yes on the self-host", async () => {
    const go = await hubAna.post("/id/orgs/link", { url: self.url });
    const to = new URL(go.headers.get("location")!);
    expect(to.origin).toBe(self.url);
    expect(to.pathname).toBe("/id/hub/link");
    const code = to.searchParams.get("code")!;

    // A member who is not an owner cannot say yes.
    const nora = selfStore.createUser("nora@example.com", "Nora");
    selfStore.addMember(selfStore.firstWorkspace()!.id, nora.id, "member");
    const selfNora = new Browser(() => self.url);
    await signInWithCode(selfNora, mailer, "nora@example.com", "/id");
    expect((await selfNora.get(`${to.pathname}${to.search}`)).status).toBe(403);

    // A code nobody is claiming does not pass the hub's check.
    expect((await fetch(`${self.url}/id/hub/link/check?code=${code}`)).status).toBe(404);

    const confirm = await (await selfAna.get(`${to.pathname}${to.search}`)).text();
    expect(confirm).toContain("Relier cette Dada Page à votre compte ?");
    expect(confirm).toContain("Aider à améliorer Dada Page");
    expect(confirm).not.toMatch(/name="share" checked/);
    const done = await selfAna.post("/id/hub/link", { code });
    expect(done.status).toBe(303);
    expect(done.headers.get("location")).toBe(`${control.url}/id/orgs?linked=1`);

    // The token is kept in the self-host's database. The code cannot be used twice.
    expect(JSON.parse(selfStore.getSetting(LINK_SETTING)!)).toMatchObject({ url: control.url });
    expect((await selfAna.post("/id/hub/link", { code })).status).toBe(502);

    const list = await (await hubAna.get("/id/orgs?linked=1")).text();
    expect(list).toContain("est relié");
    expect(list).toContain("Atelier Léa");
    expect(list).toContain("Installée ailleurs");
  });

  it("by default the hub receives only the name, the version and hashed members", async () => {
    const cell = controlStore.db.prepare("SELECT * FROM org_cells WHERE kind = 'selfhost'").get() as { id: string; shared: number };
    expect(cell.shared).toBe(0);
    const snap = JSON.parse((controlStore.db.prepare("SELECT snapshot FROM cell_snapshots WHERE cell_id = ?").get(cell.id) as { snapshot: string }).snapshot);
    expect(snap).toEqual({ version: "v1.2.0" });
    expect(controlStore.db.prepare("SELECT COUNT(*) AS n FROM cell_usage").get()).toEqual({ n: 0 });
    const members = (controlStore.db.prepare("SELECT email_hash FROM cell_members WHERE cell_id = ?").all(cell.id) as { email_hash: string }[]).map((m) => m.email_hash);
    expect(members).toContain(emailHash("nora@example.com"));
    // No plan, no limits come back to a self-host.
    expect(selfStore.getSetting("cell.max_members")).toBeNull();
    const body = JSON.stringify(usage.payload(new Date(), { cellId: cell.id, share: false }));
    expect(body).not.toContain("nora@example.com");
    expect(body).not.toContain("Budget");
    // No subscription page and no certificates for a self-host.
    const ws = controlStore.db.prepare("SELECT workspace_id FROM org_cells WHERE id = ?").get(cell.id) as { workspace_id: string };
    expect((await hubAna.get(`/id/orgs/${ws.workspace_id}/plan`)).headers.get("location")).toBe(`/id/orgs/${ws.workspace_id}`);
    expect((await fetch(`${control.url}/id/internal/cells/tls-ok?domain=localhost`)).status).toBe(404);
  });

  it("one sign-in: « Continuer avec Dada Page » on the self-host, and the switcher", async () => {
    const wsId = (controlStore.db.prepare("SELECT workspace_id FROM org_cells WHERE kind = 'selfhost'").get() as { workspace_id: string }).workspace_id;
    const open = await hubAna.get(`/id/orgs/${wsId}/open`);
    expect(open.headers.get("location")).toBe(`${self.url}/id/hub/start`);

    const fresh = new Browser(() => self.url);
    expect(await (await fresh.get("/id/login")).text()).toContain("Continuer avec Dada Page");
    const start = await fresh.get("/id/hub/start?next=%2Fid");
    const sso = new URL(start.headers.get("location")!);
    const back = new URL((await hubAna.get(`${sso.pathname}${sso.search}`)).headers.get("location")!);
    expect(back.origin).toBe(self.url);
    const signed = await fresh.get(`${back.pathname}${back.search}`);
    expect(signed.headers.get("location")).toBe("/id");

    const { orgs } = (await (await fresh.get("/id/api/orgs")).json()) as { orgs: { name: string; current: boolean }[] };
    expect(orgs).toEqual([{ name: "Atelier Léa", url: self.url, current: true }]);
    // No subscription in a self-host's settings.
    expect((await fresh.get("/id/api/plan")).status).toBe(404);
  });

  it("a self-host shows in someone's list only after they came in through the hub", async () => {
    const hubNora = new Browser(() => control.url);
    await signInWithCode(hubNora, mailer, "nora@example.com", "/id/orgs");
    await hubNora.post("/id/welcome", { name: "Nora", next: "/id/orgs" });
    // The self-host lists Nora as a member, but she never came in through the hub.
    expect(await (await hubNora.get("/id/orgs")).text()).not.toContain("Atelier Léa");

    const selfNora = new Browser(() => self.url);
    const start = await selfNora.get("/id/hub/start?next=%2Fid");
    const sso = new URL(start.headers.get("location")!);
    const back = new URL((await hubNora.get(`${sso.pathname}${sso.search}`)).headers.get("location")!);
    await selfNora.get(`${back.pathname}${back.search}`);
    expect(await (await hubNora.get("/id/orgs")).text()).toContain("Atelier Léa");
  });

  it("« Aider à améliorer Dada Page » sends counts and reports; turning it off removes them", async () => {
    expect((await selfAna.post("/id/hub/share", { share: "on" })).headers.get("location")).toBe("/id/hub/settings?saved=1");
    const cellId = (controlStore.db.prepare("SELECT id FROM org_cells WHERE kind = 'selfhost' AND status = 'ready'").get() as { id: string }).id;
    usage.record([{ tool: "create_deck", client: "claude-ai", calls: 3, errors: 1, ms_total: 900 }]);
    expect(await usage.push()).toBe(true);
    expect((controlStore.db.prepare("SELECT shared FROM org_cells WHERE id = ?").get(cellId) as { shared: number }).shared).toBe(1);
    expect(controlStore.db.prepare("SELECT SUM(calls) AS n FROM cell_usage WHERE cell_id = ?").get(cellId)).toEqual({ n: 3 });
    expect(selfStore.getSetting(`reports.share.${selfStore.firstWorkspace()!.id}`)).toBe("on");

    await selfAna.post("/id/hub/share", {});
    expect(controlStore.db.prepare("SELECT COUNT(*) AS n FROM cell_usage WHERE cell_id = ?").get(cellId)).toEqual({ n: 0 });
    const snap = JSON.parse((controlStore.db.prepare("SELECT snapshot FROM cell_snapshots WHERE cell_id = ?").get(cellId) as { snapshot: string }).snapshot);
    expect(snap).toEqual({ version: "v1.2.0" });
    expect(selfStore.getSetting(`reports.share.${selfStore.firstWorkspace()!.id}`)).toBe("off");
  });

  it("« Délier » from the self-host ends it on both sides", async () => {
    const done = await selfAna.post("/id/hub/unlink", {});
    expect(done.headers.get("location")).toBe("/id/hub/settings?unlinked=1");
    expect(selfStore.getSetting(LINK_SETTING)).toBe("");
    expect(controlStore.db.prepare("SELECT status FROM org_cells WHERE kind = 'selfhost'").all()).toEqual([{ status: "deleted" }]);
    expect(await (await hubAna.get("/id/orgs")).text()).not.toContain("Atelier Léa");
    expect(await (await new Browser(() => self.url).get("/id/login")).text()).not.toContain("Continuer avec Dada Page");
  });

  it("« Délier » from the hub: the self-host forgets the link at its next push", async () => {
    // Link again.
    const go = await hubAna.post("/id/orgs/link", { url: self.url });
    const code = new URL(go.headers.get("location")!).searchParams.get("code")!;
    await selfAna.post("/id/hub/link", { code });
    const wsId = (controlStore.db.prepare("SELECT workspace_id FROM org_cells WHERE kind = 'selfhost' AND status = 'ready'").get() as { workspace_id: string }).workspace_id;
    expect(await (await hubAna.get(`/id/orgs/${wsId}`)).text()).toContain("Délier Atelier Léa");
    await hubAna.post(`/id/orgs/${wsId}/unlink`, {});
    expect(await (await hubAna.get("/id/orgs")).text()).not.toContain("Atelier Léa");
    expect(await usage.push()).toBe(false);
    expect(selfStore.getSetting(LINK_SETTING)).toBe("");
  });

  it("« Réglages > Compte Dada Page » in the app: owners only, JSON only", async () => {
    const state = (await (await selfAna.get("/id/api/hub-link")).json()) as { linked: boolean; share: boolean; link_url: string };
    expect(state.linked).toBe(false);
    expect(state.link_url).toBe(`${control.url}/id/orgs/link?url=${encodeURIComponent(self.url)}`);
    const selfNora = new Browser(() => self.url);
    await signInWithCode(selfNora, mailer, "nora@example.com", "/id");
    expect((await selfNora.get("/id/api/hub-link")).status).toBe(403);
    // A form post (possible from another site) is refused: only JSON.
    expect((await selfAna.post("/id/api/hub-link/share", { share: "true" })).status).toBe(415);
    const on = await fetch(`${self.url}/id/api/hub-link/share`, { method: "POST", headers: { "content-type": "application/json", cookie: selfAna.cookie }, body: JSON.stringify({ share: true }) });
    expect(((await on.json()) as { share: boolean }).share).toBe(true);
  });
});
