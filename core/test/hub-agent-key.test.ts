import { describe, expect, it } from "vitest";
import type { ArtifactServerBridge } from "../src/artifact-server.ts";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { makeAgentTicket } from "../src/hub.ts";
import { LogMailer } from "../src/mail.ts";
import { fakeBridge, listen } from "./helpers.ts";

/** One connection for all organisations: the hub vouches for the person, the organisation makes the agent's key. */
describe("agent key from a hub ticket", () => {
  const hub = { url: "https://hub.example.com", cellId: "cell_test", cellToken: "cell-token-of-this-org-0123456789" };

  const start = async () => {
    const config = loadConfig({ DADA_PUBLIC_URL: "http://localhost:4000", DADA_DATA_DIR: ":memory:" });
    const store = new Store(":memory:");
    const ws = store.createWorkspace("Studio Camille", "free");
    const camille = store.createUser("camille@example.com", "Camille");
    store.addMember(ws.id, camille.id, "owner");
    const nora = store.createUser("nora@example.com", "Nora");
    store.addMember(ws.id, nora.id, "member");
    const { app } = await createApp(config, store, { mailer: new LogMailer(), social: [], bridge: fakeBridge() as unknown as ArtifactServerBridge, hub });
    return { s: await listen(app), store, ws, camille, nora };
  };
  const post = (url: string, ticket: string) =>
    fetch(`${url}/id/hub/agent-key`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ticket }) });

  it("gives a member's agent a key it can use, once per ticket", async () => {
    const { s, store, ws, camille } = await start();
    const ticket = await makeAgentTicket(hub.cellToken, hub.cellId, { email: "camille@example.com", name: "Camille", agent: "Claude", client: "dpg_abc" });
    const res = await post(s.url, ticket);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { key: string; agent: { name: string }; org: { name: string }; role: string };
    expect(body.key).toMatch(/^dada_ak_/);
    expect(body).toMatchObject({ agent: { name: "Claude" }, org: { name: "Studio Camille" }, role: "owner" });
    // The key works like one made in the Agents page.
    const found = store.useAgentKey(body.key);
    expect(found?.workspace_id).toBe(ws.id);
    expect(store.agentById(found!.agent_id)?.owner_user_id).toBe(camille.id);
    // A ticket is used once.
    expect((await post(s.url, ticket)).status).toBe(401);
    s.close();
  });

  it("refuses someone who is not in the organisation, a wrong signature, another organisation", async () => {
    const { s } = await start();
    const stranger = await makeAgentTicket(hub.cellToken, hub.cellId, { email: "sam@example.com", name: "Sam", agent: "Claude", client: "dpg_abc" });
    expect((await post(s.url, stranger)).status).toBe(403);
    const forged = await makeAgentTicket("another-token-entirely-0123456789", hub.cellId, { email: "camille@example.com", name: "", agent: "Claude", client: "x" });
    expect((await post(s.url, forged)).status).toBe(401);
    const elsewhere = await makeAgentTicket(hub.cellToken, "cell_other", { email: "camille@example.com", name: "", agent: "Claude", client: "x" });
    expect((await post(s.url, elsewhere)).status).toBe(401);
    s.close();
  });

  it("refuses a member who was turned off", async () => {
    const { s, store, ws, nora } = await start();
    store.db.prepare("UPDATE memberships SET status = 'disabled' WHERE workspace_id = ? AND user_id = ?").run(ws.id, nora.id);
    const ticket = await makeAgentTicket(hub.cellToken, hub.cellId, { email: "nora@example.com", name: "Nora", agent: "ChatGPT", client: "dpg_x" });
    expect((await post(s.url, ticket)).status).toBe(403);
    s.close();
  });
});
