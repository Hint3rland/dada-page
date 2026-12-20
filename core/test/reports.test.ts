import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { Reports } from "../src/reports.ts";
import { Browser, fakeBridge, listen } from "./helpers.ts";
import type { ArtifactServerBridge } from "../src/artifact-server.ts";

/** Two installs: a client's, and the Dada Page team's, which receives shared reports. */
async function install(port: number, env: Record<string, string>) {
  const config = loadConfig({ DADA_PUBLIC_URL: `http://localhost:${port}`, DADA_DATA_DIR: ":memory:", DADA_INTERNAL_SECRET: "s3cret" });
  const store = new Store(":memory:");
  const reports = new Reports(store, config, env);
  const { app } = await createApp(config, store, { mailer: null, social: [], bridge: fakeBridge() as unknown as ArtifactServerBridge, reports });
  const server = await listen(app);
  const owner = store.createUser("owner@studio.test", "Owner");
  const ws = store.createWorkspace("Studio", "selfhost");
  store.addMember(ws.id, owner.id, "owner");
  const member = store.createUser("member@studio.test", "Member");
  store.addMember(ws.id, member.id, "member");
  const browser = (userId: string) => {
    const b = new Browser(() => server.url);
    b.cookie = `dada_session=${store.createSession(userId)}`;
    return b;
  };
  return { server, store, reports, ws, owner: browser(owner.id), member: browser(member.id) };
}

const report = (extra: Record<string, unknown> = {}) => ({
  summary: "edit_deck ignores the new layout",
  what_happened: "Called edit_deck with layout stat; the slide stayed bullets.",
  tool: "edit_deck",
  item_id: "art_secret_page",
  severity: "annoying",
  agent: "Claude",
  ...extra,
});

describe("bug reports (Signalements)", () => {
  let team: Awaited<ReturnType<typeof install>>;
  let client: Awaited<ReturnType<typeof install>>;
  const post = (body: unknown, secret = "s3cret") =>
    fetch(`${client.server.url}/id/internal/reports`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-dada-internal-secret": secret, "x-dada-user": "owner@studio.test" },
      body: JSON.stringify(body),
    });

  beforeAll(async () => {
    team = await install(4801, { DADA_REPORTS_INBOX: "on", DADA_REPORTS_UPSTREAM: "off" });
    client = await install(4802, { DADA_REPORTS_UPSTREAM: `${team.server.url}/id/reports/inbox` });
  });
  afterAll(() => {
    team.server.close();
    client.server.close();
  });

  it("refuses reports without the internal secret", async () => {
    expect((await post(report(), "nope")).status).toBe(401);
  });

  it("keeps reports on the install by default and shows them to admins only", async () => {
    const res = await post(report());
    expect(await res.json()).toMatchObject({ shared: false, sharing_available: true });
    const page = await (await client.owner.get("/id/reports")).text();
    expect(page).toContain("edit_deck ignores the new layout");
    expect(page).toContain("Envoyer les signalements");
    expect(page).not.toContain(`name="share" checked`);
    expect((await client.member.get("/id/reports")).status).toBe(403);
    expect(team.reports.received()).toHaveLength(0);
  });

  it("sends one report when the person asked their agent, description only", async () => {
    const res = await post(report({ summary: "Asked to send this one", send_to_team: true }));
    expect((await res.json()).shared).toBe(true);
    const got = team.reports.received();
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ summary: "Asked to send this one", tool: "edit_deck", item_id: null, user_email: null, workspace_id: null });
    expect(got[0]!.install_id).toMatch(/^inst_/);
  });

  it("shares every new report once the admin ticks the box", async () => {
    expect((await client.owner.post("/id/reports/settings", { share: "on" })).status).toBe(302);
    expect(await (await client.owner.get("/id/reports")).text()).toContain(`name="share" checked`);
    await post(report({ summary: "Shared automatically" }));
    expect(team.reports.received().map((r) => r.summary)).toContain("Shared automatically");
    await client.owner.post("/id/reports/settings", {});
    await post(report({ summary: "Stays here" }));
    expect(team.reports.received().map((r) => r.summary)).not.toContain("Stays here");
  });

  it("lets an admin send one report by hand and mark it fixed", async () => {
    const r = client.reports.forWorkspace(client.ws.id).find((x) => x.summary === "Stays here")!;
    await client.owner.post(`/id/reports/${r.id}/share`, {});
    expect(team.reports.received().map((x) => x.summary)).toContain("Stays here");
    await client.owner.post(`/id/reports/${r.id}/status`, { status: "fixed" });
    expect(client.reports.get(r.id)!.status).toBe("fixed");
  });

  it("shows received reports to the team's admins, and rate-limits the inbox", async () => {
    const page = await (await team.owner.get("/id/reports?tab=received")).text();
    expect(page).toContain("Reçus des installations");
    expect(page).toContain("Asked to send this one");
    expect((await fetch(`${client.server.url}/id/reports/inbox`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status).toBe(404);
    let last = 0;
    for (let i = 0; i < 25; i++) {
      last = (await fetch(`${team.server.url}/id/reports/inbox`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(report()) })).status;
    }
    expect(last).toBe(429);
  });
});
