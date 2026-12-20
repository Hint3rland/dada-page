import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.ts";
import type { ArtifactServerBridge } from "../src/artifact-server.ts";
import { Cells, slugFor, unwrap, wrap } from "../src/cells.ts";
import { freeMemberLimit, memberLimitMessage } from "../src/plans.ts";
import { loadConfig } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { LogMailer } from "../src/mail.ts";
import { Support } from "../src/support.ts";
import { Usage } from "../src/usage.ts";
import { Browser, fakeBridge, listen, signInWithCode } from "./helpers.ts";
import { hostedExtension } from "../src/hosted-extension.ts";

/**
 * The hosted offer with one separate install per organisation:
 * - the control plane (sign-up, list of organisations, provisioner API, internal dashboard),
 * - one organisation's own install (selfhost mode) that sends counts and support accesses to it.
 */
const masterKey = randomBytes(32);
const cellsCfg = { orgDomain: "dadapage.test", contentDomain: "dadapage-content.test", masterKey, provisionerSecret: "prov-s3cret", opsAdmins: ["ops@dadapage.test"] };

describe("organisations, each in its own install", () => {
  const mailer = new LogMailer();
  const controlConfig = loadConfig({ DADA_PUBLIC_URL: "http://localhost:4931", DADA_MODE: "hosted", DADA_DATA_DIR: ":memory:" });
  const controlStore = new Store(":memory:");
  const cells = new Cells(controlStore, cellsCfg, controlConfig.publicUrl);
  let control = { url: "", close: () => {} };
  const ana = new Browser(() => control.url);

  // The organisation's own install, set up later with what the provisioner received.
  let org: { url: string; close: () => void; store: Store; usage: Usage; support: Support; admitted: string[] };
  let job: Record<string, string>;

  const provisioner = (path: string, init: RequestInit = {}, secret = "prov-s3cret") =>
    fetch(`${control.url}${path}`, { ...init, headers: { "content-type": "application/json", "x-dada-provisioner-secret": secret, ...(init.headers ?? {}) } });

  beforeAll(async () => {
    const { app } = await createApp(controlConfig, controlStore, { mailer, social: [], extensions: [hostedExtension({ billing: null, cells })], bridge: fakeBridge() as unknown as ArtifactServerBridge });
    control = await listen(app);
  });
  afterAll(() => {
    control.close();
    org?.close();
  });

  it("keys: wrapped with the master key, unreadable with another", () => {
    const key = randomBytes(32);
    const w = wrap(masterKey, key);
    expect(unwrap(masterKey, w).equals(key)).toBe(true);
    expect(() => unwrap(randomBytes(32), w)).toThrow();
    expect(slugFor("Studio Nord", () => false)).toBe("studio-nord");
    expect(slugFor("Admin", () => false)).toBe("admin-equipe");
    expect(slugFor("Léa & Sam", (s) => s === "lea-sam")).toBe("lea-sam-2");
  });

  it("signing up makes an organisation waiting for its own install", async () => {
    const signed = await signInWithCode(ana, mailer, "ana@example.com", "/id/space");
    expect(signed.path).toBe("/id/welcome?next=%2Fid%2Fspace");
    await ana.post("/id/welcome", { name: "Ana", next: "/id/space" });
    const made = await ana.post("/id/space", { workspace: "Studio Nord", next: "/id/space" });
    const where = made.headers.get("location")!;
    expect(where).toMatch(/^\/id\/orgs\/ws_/);
    const status = await (await ana.get(where)).text();
    expect(status).toContain("Studio Nord");
    expect(status).toContain("En préparation");
    const list = await (await ana.get("/id/orgs")).text();
    expect(list).toContain("studio-nord.dadapage.test");
  });

  it("keeps the control plane free of content: the library and agents are elsewhere", async () => {
    expect((await ana.get("/id/library")).headers.get("location")).toBe("/id/orgs");
    expect((await ana.get("/id")).headers.get("location")).toBe("/id/orgs");
    expect((await ana.get("/id/projects")).headers.get("location")).toBe("/id/orgs");
  });

  it("gives jobs, with the organisation's key, only to the provisioner", async () => {
    expect((await provisioner("/id/internal/cells/jobs", {}, "wrong")).status).toBe(401);
    const { jobs } = (await (await provisioner("/id/internal/cells/jobs")).json()) as { jobs: Record<string, string>[] };
    expect(jobs).toHaveLength(1);
    job = jobs[0]!;
    expect(job).toMatchObject({ action: "create", slug: "studio-nord", app_host: "studio-nord.dadapage.test", content_domain: "studio-nord.dadapage-content.test", owner_email: "ana@example.com" });
    expect(Buffer.from(job.data_key!, "base64")).toHaveLength(32);
    // At rest in the control plane, the key is only stored wrapped.
    const row = controlStore.db.prepare("SELECT key_wrapped FROM org_cells").get() as { key_wrapped: string };
    expect(row.key_wrapped).not.toContain(job.data_key!);
    const again = (await (await provisioner(`/id/internal/cells/${job.id}/key`)).json()) as { data_key: string };
    expect(again.data_key).toBe(job.data_key);
  });

  it("certificates only for live organisations and page addresses", async () => {
    const ask = async (d: string) => (await fetch(`${control.url}/id/internal/cells/tls-ok?domain=${d}`)).status;
    expect(await ask("studio-nord.dadapage.test")).toBe(404);
    await provisioner(`/id/internal/cells/${job.id}/status`, { method: "POST", body: JSON.stringify({ status: "ready", version: "v1.1.0", disk_bytes: 5_000_000 }) });
    expect(await ask("studio-nord.dadapage.test")).toBe(200);
    expect(await ask(`${"a".repeat(36)}.studio-nord.dadapage-content.test`)).toBe(200);
    expect(await ask("evil.studio-nord.dadapage-content.test")).toBe(404);
    expect(await ask("other.dadapage.test")).toBe(404);
  });

  it("opens the organisation with this site's sign-in, the owner's first visit included", async () => {
    const wsId = controlStore.db.prepare("SELECT workspace_id FROM org_cells").get() as { workspace_id: string };
    const open = await ana.get(`/id/orgs/${wsId.workspace_id}/open`);
    expect(open.headers.get("location")).toBe("https://studio-nord.dadapage.test/id/hub/start");
    // Just created and ready: the waiting page goes straight in.
    expect((await ana.get(`/id/orgs/${wsId.workspace_id}?go=1`)).headers.get("location")).toBe(`/id/orgs/${wsId.workspace_id}/open`);
  });

  it("the organisation's install: counts tool calls, shows them, sends only numbers", async () => {
    const config = loadConfig({ DADA_PUBLIC_URL: "https://studio-nord.dadapage.test", DADA_DATA_DIR: ":memory:", DADA_INTERNAL_SECRET: "cell-internal" });
    const store = new Store(":memory:");
    const bridge = fakeBridge();
    const env = { DADA_USAGE_UPSTREAM: job.usage_url!.replace("http://localhost:4931", control.url), DADA_SUPPORT_UPSTREAM: job.support_url!.replace("http://localhost:4931", control.url), DADA_CELL_TOKEN: job.cell_token!, DADA_CELL_ID: job.id! };
    const usage = new Usage(store, config, () => "v1.1.0", env);
    const support = new Support(store, config, bridge as unknown as ArtifactServerBridge, env);
    const hub = { url: control.url, cellId: job.id!, cellToken: job.cell_token! };
    const { app } = await createApp(config, store, { mailer: null, social: [], bridge: bridge as unknown as ArtifactServerBridge, usage, support, hub });
    const server = await listen(app);
    org = { ...server, store, usage, support, admitted: bridge.admitted };

    const owner = store.createUser("ana@example.com", "Ana");
    const ws = store.createWorkspace("Studio Nord", "selfhost");
    store.addMember(ws.id, owner.id, "owner");
    store.db.prepare("INSERT INTO lib_items (id, workspace_id, kind, ref, title, created_by, created_at, updated_at) VALUES ('i1', ?, 'deck', 'art_1', 'Budget secret Projet Lune', ?, '2026-12-19', '2026-12-19')").run(ws.id, owner.id);

    const fromConnector = (body: unknown, secret = "cell-internal") =>
      fetch(`${org.url}/id/internal/usage`, { method: "POST", headers: { "content-type": "application/json", "x-dada-internal-secret": secret }, body: JSON.stringify(body) });
    expect((await fromConnector({ entries: [] }, "nope")).status).toBe(401);
    const kept = await (
      await fromConnector({
        entries: [
          { tool: "create_deck", client: "Claude", calls: 3, errors: 1, ms_total: 900 },
          { tool: "Budget secret Projet Lune", client: "Claude", calls: 1 },
          { tool: "list_pages", client: "Juliette (agent de Ana)", calls: 2, errors: 0, ms_total: 40 },
        ],
      })
    ).json();
    expect(kept.kept).toBe(2);

    const b = new Browser(() => org.url);
    b.cookie = `dada_session=${store.createSession(owner.id)}`;
    const pageHtml = await (await b.get("/id/usage?classic=1")).text();
    expect(pageHtml).toContain("create_deck");
    expect(pageHtml).toContain("Ce qui est envoyé");

    const payload = JSON.stringify(usage.payload());
    expect(payload).not.toContain("Budget secret");
    expect(payload).not.toContain("Juliette");
    expect(payload).not.toContain("ana@example.com");
    expect(usage.payload().snapshot.items).toEqual({ deck: 1 });

    expect(await usage.push()).toBe(true);
    const got = controlStore.db.prepare("SELECT tool, client, calls, errors FROM cell_usage ORDER BY tool").all();
    expect(got).toEqual([
      { tool: "create_deck", client: "Claude", calls: 3, errors: 1 },
      { tool: "list_pages", client: "autre", calls: 2, errors: 0 },
    ]);
    // Pushing again replaces the day's numbers, it does not add them twice.
    expect(await usage.push()).toBe(true);
    expect((controlStore.db.prepare("SELECT SUM(calls) AS n FROM cell_usage").get() as { n: number }).n).toBe(5);
    // Someone signed in to the organisation: the first-access link is gone.
    const wsId = (controlStore.db.prepare("SELECT workspace_id FROM org_cells").get() as { workspace_id: string }).workspace_id;
    expect((await ana.get(`/id/orgs/${wsId}/open`)).headers.get("location")).toBe("https://studio-nord.dadapage.test/id/hub/start");
  });

  it("the organisation follows its subscription, which lives on the hosted site", async () => {
    const config = loadConfig({ DADA_PUBLIC_URL: "https://studio-nord.dadapage.test", DADA_DATA_DIR: ":memory:" });
    const wsId = org.store.firstWorkspace()!.id;
    // The answer to the push above carried the plan: free, with the hosted site's member limit.
    expect(org.store.workspace(wsId)!.plan).toBe("free");
    expect(org.store.getSetting("cell.max_members")).toBe(String(freeMemberLimit()));
    org.usage.applyPlan({ name: "free", status: null, max_members: 1 });
    expect(memberLimitMessage(config, org.store, org.store.workspace(wsId)!)).toContain("Vos organisations");
    // Paid on the hosted site: the next push lifts the limit inside the organisation.
    const hubWs = (controlStore.db.prepare("SELECT workspace_id FROM org_cells").get() as { workspace_id: string }).workspace_id;
    controlStore.updateBilling(hubWs, { plan: "pro", plan_status: "active" });
    expect(await org.usage.push()).toBe(true);
    expect(org.store.workspace(wsId)!).toMatchObject({ plan: "pro", plan_status: "active" });
    expect(memberLimitMessage(config, org.store, org.store.workspace(wsId)!)).toBeNull();
    // Odd answers change nothing.
    expect(org.usage.applyPlan({ name: "selfhost" })).toBe(false);
    expect(org.usage.applyPlan("pro")).toBe(false);
    controlStore.updateBilling(hubWs, { plan: "free", plan_status: null });
    org.usage.applyPlan({ name: "free", status: null, max_members: 3 });
  });

  it("one sign-in for every organisation, and a list of the person's organisations", async () => {
    // A second person, invited into the organisation (not its owner), with no team on the hub.
    const nora = org.store.createUser("nora@example.com", "Nora");
    org.store.addMember(org.store.firstWorkspace()!.id, nora.id, "member");
    expect(await org.usage.push()).toBe(true);
    expect(JSON.stringify(org.usage.payload())).not.toContain("nora@example.com");

    // Nora signs in on the hub once.
    const noraHub = new Browser(() => control.url);
    await signInWithCode(noraHub, mailer, "nora@example.com", "/id/orgs");
    await noraHub.post("/id/welcome", { name: "Nora", next: "/id/orgs" });
    const list = await (await noraHub.get("/id/orgs")).text();
    expect(list).toContain("Studio Nord");
    expect(list).toContain("https://studio-nord.dadapage.test/id/hub/start");

    // In the organisation: "Continuer avec Dada Page" goes to the hub and comes back signed in.
    const noraOrg = new Browser(() => org.url);
    // One sign-in: the organisation's login page sends people to the hub. "?local=1" keeps its own form.
    expect((await noraOrg.get("/id/login?next=%2Fid%2Fteam")).headers.get("location")).toBe("/id/hub/start?next=%2Fid%2Fteam");
    const login = await (await noraOrg.get("/id/login?local=1")).text();
    expect(login).toContain("Continuer avec Dada Page");
    const start = await noraOrg.get("/id/hub/start?next=%2Fid%2Fteam");
    const toHub = new URL(start.headers.get("location")!);
    expect(toHub.pathname).toBe("/id/hub/sso");
    const back = await noraHub.get(`${toHub.pathname}${toHub.search}`);
    const callback = new URL(back.headers.get("location")!);
    expect(callback.origin).toBe("https://studio-nord.dadapage.test");
    // A ticket replayed in another browser (no state cookie) is refused.
    const thief = new Browser(() => org.url);
    expect((await thief.get(`${callback.pathname}${callback.search}`)).headers.get("location")).toBe("/id/login?hub=failed");
    const signed = await noraOrg.get(`${callback.pathname}${callback.search}`);
    expect(signed.status).toBe(303);
    expect(signed.headers.get("location")).toBe("/id/team");
    expect((await noraOrg.get("/id/team?classic=1")).status).toBe(200);

    // The switcher's list, asked by the organisation for Nora.
    const { orgs, all } = (await (await noraOrg.get("/id/api/orgs")).json()) as { orgs: { name: string; current: boolean }[]; all: { url: string } };
    expect(orgs).toEqual([{ name: "Studio Nord", url: "https://studio-nord.dadapage.test", current: true }]);
    expect(all.url).toBe(`${control.url}/id/orgs`);

    // Réglages > Abonnement: only owners and admins see the plan; Nora is a member.
    expect((await noraOrg.get("/id/api/plan")).status).toBe(403);
    // The hub tells the organisation its plan, with its token only. No card, no address.
    const plan = (await (await fetch(`${control.url}/id/cells/plan`, { headers: { authorization: `Bearer ${job.cell_token}` } })).json()) as { paid: boolean; manage_url: string };
    expect(plan.paid).toBe(false);
    expect(plan.manage_url).toMatch(new RegExp(`/id/orgs/cell/${job.id}/plan$`));
    expect((await fetch(`${control.url}/id/cells/plan`)).status).toBe(401);
  });

  it("the owner's first visit opens their account and the team space, named after the organisation", async () => {
    const config = loadConfig({ DADA_PUBLIC_URL: "https://studio-nord.dadapage.test", DADA_DATA_DIR: ":memory:", DADA_OWNER_EMAIL: "ana@example.com" });
    const store = new Store(":memory:");
    store.setSetting("setup.token", "setup123");
    const bridge = fakeBridge();
    process.env["DADA_ORG_NAME"] = "Studio Nord";
    const hub = { url: control.url, cellId: job.id!, cellToken: job.cell_token! };
    const { app } = await createApp(config, store, { mailer: null, social: [], bridge: bridge as unknown as ArtifactServerBridge, hub });
    delete process.env["DADA_ORG_NAME"];
    const fresh = await listen(app);
    try {
      const anaOrg = new Browser(() => fresh.url);
      // No "Presque prêt": straight to the hub.
      expect((await anaOrg.get("/id/login")).headers.get("location")).toBe("/id/hub/start?next=%2Fid");
      const start = await anaOrg.get("/id/hub/start?next=%2F");
      const toHub = new URL(start.headers.get("location")!);
      const back = await ana.get(`${toHub.pathname}${toHub.search}`);
      const callback = new URL(back.headers.get("location")!);
      const signed = await anaOrg.get(`${callback.pathname}${callback.search}`);
      expect(signed.status).toBe(303);
      expect(signed.headers.get("location")).toBe("/");
      const owner = store.userByEmail("ana@example.com")!;
      const ws = store.firstWorkspace()!;
      expect(ws.name).toBe("Studio Nord");
      expect(store.membership(ws.id, owner.id)!.role).toBe("owner");
      // For invited people only, and the first access is used up.
      expect(store.workspacesForDomain("example.com")).toEqual([]);
      expect(store.getSetting("setup.token")).toBeFalsy();
      // Someone else sent by the hub is not the owner: no account made for them.
      const sam = new Browser(() => fresh.url);
      const samHub = new Browser(() => control.url);
      await signInWithCode(samHub, mailer, "sam@example.com", "/id/orgs");
      await samHub.post("/id/welcome", { name: "Sam", next: "/id/orgs" });
      const s2 = new URL((await sam.get("/id/hub/start?next=%2F")).headers.get("location")!);
      const b2 = new URL((await samHub.get(`${s2.pathname}${s2.search}`)).headers.get("location")!);
      expect((await sam.get(`${b2.pathname}${b2.search}`)).status).toBe(403);
      expect(store.userByEmail("sam@example.com")).toBeFalsy();
    } finally {
      await fresh.close();
    }
  });

  it("an organisation cannot ask the hub with a bad token", async () => {
    const res = await fetch(`${control.url}/id/cells/orgs?email_hash=${"a".repeat(64)}`, { headers: { authorization: "Bearer dct_nope" } });
    expect(res.status).toBe(401);
  });

  it("refuses counts with another organisation's token", async () => {
    const res = await fetch(`${control.url}/id/cells/usage`, { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer dct_wrong" }, body: "{}" });
    expect(res.status).toBe(401);
  });

  it("support: only with an access the organisation gives, journaled, cut at any time", async () => {
    const owner = org.store.userByEmail("ana@example.com")!;
    const admin = new Browser(() => org.url);
    admin.cookie = `dada_session=${org.store.createSession(owner.id)}`;

    const created = await (await admin.post("/id/support/grants", { reason: "Un deck ne s'ouvre plus", hours: "24", role: "member" })).text();
    expect(created).toContain("envoyé à l'équipe support");
    const link = /(https:\/\/studio-nord\.dadapage\.test\/id\/support\/enter\/[A-Za-z0-9_-]+)/.exec(created)![1]!;

    // It reached the support inbox of the control plane, shown only to ops admins.
    const ops = new Browser(() => control.url);
    const opsUser = controlStore.createUser("ops@dadapage.test", "Ops");
    ops.cookie = `dada_session=${controlStore.createSession(opsUser.id)}`;
    const dashboard = await (await ops.get("/id/ops")).text();
    expect(dashboard).toContain("Un deck ne s&#39;ouvre plus");
    expect(dashboard).toContain("create_deck");
    expect(dashboard).not.toContain("Budget secret");
    expect((await ana.get("/id/ops")).status).toBe(404);

    // The support person opens the link once.
    const sup = new Browser(() => org.url);
    const entered = await sup.get(link.replace("https://studio-nord.dadapage.test", ""));
    expect(entered.status).toBe(303);
    expect(org.admitted).toContain(org.store.userById(org.support.grants(org.store.firstWorkspace()!.id)[0]!.user_id!)!.email);
    expect((await sup.get(link.replace("https://studio-nord.dadapage.test", ""))).status).toBe(404);
    expect((await sup.get("/id/team?classic=1")).status).toBe(200);
    // The support account cannot give itself more access.
    expect((await sup.get("/id/support?classic=1")).status).toBe(403);

    const journal = await (await admin.get("/id/support?classic=1")).text();
    expect(journal).toContain("Le support est entré");
    expect(journal).toContain("GET /id/team");

    // Pages opened in the library: the library tells core; only the support account's opens are kept.
    const grant = org.support.grants(org.store.firstWorkspace()!.id)[0]!;
    const supEmail = org.store.userById(grant.user_id!)!.email;
    (org.support as unknown as { bridge: { listMembers: () => Promise<{ id: string; email: string }[]> } }).bridge.listMembers = async () => [
      { id: "prn_ana", email: "ana@example.com" },
      { id: "prn_sup", email: supEmail },
    ];
    const opened = (principal: string, secret = "cell-internal") =>
      fetch(`${org.url}/id/internal/library/opened`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-dada-internal-secret": secret },
        body: JSON.stringify({ principal, artifact: "art_1", name: "Budget secret Projet Lune", project: "Projet Lune" }),
      });
    expect((await opened("prn_sup", "nope")).status).toBe(401);
    await opened("prn_ana");
    await opened("prn_sup");
    await opened("prn_sup");
    await new Promise((r) => setTimeout(r, 50));
    const lines = org.support.log(grant.id).map((l) => l.what).filter((w) => w.startsWith("Page ouverte"));
    expect(lines).toEqual(["Page ouverte : « Budget secret Projet Lune » (Projet Lune)"]);

    await admin.post(`/id/support/grants/${grant.id}/end`, {});
    expect((await sup.get("/id/team?classic=1")).status).not.toBe(200);
    expect(org.store.membership(grant.workspace_id, grant.user_id!)!.status).toBe("disabled");
  });

  it("ends an access when its time is up", async () => {
    const owner = org.store.userByEmail("ana@example.com")!;
    const ws = org.store.firstWorkspace()!;
    const { link } = await org.support.create(ws, owner, 1, "admin", "Vérifier un import");
    const token = link.split("/").pop()!;
    const entered = await org.support.enter(token);
    expect(entered).not.toBeNull();
    expect(await org.support.sweep(Date.now() + 2 * 3600_000)).toBe(1);
    const g = org.support.grant(entered!.grant.id)!;
    expect(g.ended_at).not.toBeNull();
    expect(org.store.sessionUser(entered!.sessionToken)).toBeNull();
  });

  it("a failed creation can be started again from the internal dashboard", async () => {
    const ops = new Browser(() => control.url);
    ops.cookie = `dada_session=${controlStore.createSession(controlStore.userByEmail("ops@dadapage.test")!.id)}`;
    await provisioner(`/id/internal/cells/${job.id}/status`, { method: "POST", body: JSON.stringify({ status: "failed", error: "library exited" }) });
    expect(await (await ops.get("/id/ops")).text()).toContain("Relancer");
    expect((await ops.post(`/id/ops/cells/${job.id}/retry`, {})).status).toBe(303);
    const { jobs } = (await (await provisioner("/id/internal/cells/jobs")).json()) as { jobs: Record<string, string>[] };
    expect(jobs.map((j) => [j.id, j.action])).toEqual([[job.id, "create"]]);
    await provisioner(`/id/internal/cells/${job.id}/status`, { method: "POST", body: JSON.stringify({ status: "ready" }) });
    expect(await (await ops.get("/id/ops")).text()).not.toContain("Relancer");
  });

  it("deleting an organisation erases its key", async () => {
    const ops = new Browser(() => control.url);
    ops.cookie = `dada_session=${controlStore.createSession(controlStore.userByEmail("ops@dadapage.test")!.id)}`;
    expect((await ops.post(`/id/ops/cells/${job.id}/delete`, { confirm: "wrong" })).status).toBe(400);
    expect((await ops.post(`/id/ops/cells/${job.id}/delete`, { confirm: "studio-nord" })).status).toBe(303);
    const { jobs } = (await (await provisioner("/id/internal/cells/jobs")).json()) as { jobs: Record<string, string>[] };
    expect(jobs).toEqual([{ id: job.id, action: "delete", slug: "studio-nord" }]);
    await provisioner(`/id/internal/cells/${job.id}/status`, { method: "POST", body: JSON.stringify({ status: "deleted" }) });
    const row = controlStore.db.prepare("SELECT key_wrapped, token_wrapped, status FROM org_cells").get();
    expect(row).toEqual({ key_wrapped: null, token_wrapped: null, status: "deleted" });
    expect((await provisioner(`/id/internal/cells/${job.id}/key`)).status).toBe(404);
    expect(await org.usage.push()).toBe(false);
  });
});
