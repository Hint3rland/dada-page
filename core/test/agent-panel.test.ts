import type { AddressInfo } from "node:net";
import express from "express";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { agentPanelConfig, agentPanelRoutes, agentPanelSignature, usesTeamAgent } from "../src/agent-panel.ts";
import { Store, type User } from "../src/db.ts";

const camille = { id: "u1", email: "Camille@Example.com", name: "Camille" } as User;

describe("agent panel", () => {
  const seen: { url: string; method: string; headers: Headers; body: string }[] = [];
  let guest = false;
  let base = "";
  let close: () => void;

  beforeAll(async () => {
    const app = express();
    const fakeFetch = (async (url: string, init: RequestInit & { headers: Record<string, string> }) => {
      const body = init.body ? await new Response(init.body as ReadableStream).text() : "";
      seen.push({ url, method: String(init.method), headers: new Headers(init.headers), body });
      return new Response(`data: hello\n\n`, { status: 200, headers: { "content-type": "text/event-stream", "set-cookie": "x=1" } });
    }) as unknown as typeof fetch;
    app.use(
      agentPanelRoutes({
        config: { url: "https://agent.example", secret: "s3cret", name: "Studio" },
        currentUser: (req) => (req.get("x-test-user") ? camille : null),
        allowed: () => !guest,
        sameOrigin: (_req, _res, next) => next(),
        fetchImpl: fakeFetch,
      }),
    );
    const server = app.listen(0);
    await new Promise((r) => server.once("listening", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    close = () => server.close();
  });
  afterAll(() => close());

  it("is off without its two settings", () => {
    expect(agentPanelConfig({})).toBeNull();
    expect(agentPanelConfig({ DADA_AGENT_PANEL_URL: "https://a.example" })).toBeNull();
    expect(agentPanelConfig({ DADA_AGENT_PANEL_URL: "https://a.example/", DADA_AGENT_PANEL_SECRET: "x" })).toEqual({ url: "https://a.example", secret: "x", name: "Agent" });
  });

  it("tells a signed-in person that the panel is on", async () => {
    expect(await (await fetch(`${base}/id/agent/config`)).json()).toEqual({ enabled: false });
    expect(await (await fetch(`${base}/id/agent/config`, { headers: { "x-test-user": "1" } })).json()).toEqual({ enabled: true, name: "Studio" });
  });

  it("stays closed to a guest, who sees a few projects only", async () => {
    guest = true;
    const headers = { "x-test-user": "1" };
    expect(await (await fetch(`${base}/id/agent/config`, { headers })).json()).toEqual({ enabled: false });
    const res = await fetch(`${base}/id/agent/api/billing`, { headers });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "NO_ACCESS", email: "camille@example.com" });
    expect(seen).toHaveLength(0);
    guest = false;
  });

  it("refuses someone signed out, and paths outside the contract", async () => {
    expect((await fetch(`${base}/id/agent/api/chat`, { method: "POST", body: "{}" })).status).toBe(401);
    expect((await fetch(`${base}/id/agent/api/settings`, { headers: { "x-test-user": "1" } })).status).toBe(404);
    expect((await fetch(`${base}/id/agent/api/billing/refund`, { method: "POST", headers: { "x-test-user": "1" } })).status).toBe(404);
    expect(seen).toHaveLength(0);
  });

  it("lets the subscription screen read the agent's plans and open a payment", async () => {
    expect((await fetch(`${base}/id/agent/api/billing`, { headers: { "x-test-user": "1" } })).status).toBe(200);
    expect(seen.at(-1)!.url).toBe("https://agent.example/api/billing");
    const res = await fetch(`${base}/id/agent/api/billing/checkout`, {
      method: "POST",
      headers: { "x-test-user": "1", "content-type": "application/json" },
      body: '{"kind":"pack","id":"p1"}',
    });
    expect(res.status).toBe(200);
    expect(seen.at(-1)!.body).toBe('{"kind":"pack","id":"p1"}');
    expect((await fetch(`${base}/id/agent/api/billing/portal`, { method: "POST", headers: { "x-test-user": "1" } })).status).toBe(200);
    // « Changer » opens the agent's own plan page.
    expect((await fetch(`${base}/id/agent/plans`, { headers: { "x-test-user": "1" } })).status).toBe(200);
    expect(seen.at(-1)!.url).toBe("https://agent.example/plans");
    expect((await fetch(`${base}/id/agent/plansx`, { headers: { "x-test-user": "1" } })).status).toBe(404);
  });

  it("lets the menu ask which build of the chat is in service", async () => {
    expect((await fetch(`${base}/id/agent/dada-panel.json`, { headers: { "x-test-user": "1" } })).status).toBe(200);
    expect(seen.at(-1)!.url).toBe("https://agent.example/dada-panel.json");
    expect((await fetch(`${base}/id/agent/dada-panel.jso`, { headers: { "x-test-user": "1" } })).status).toBe(404);
  });

  it("passes the request on, signed for the person, and streams the answer back without cookies", async () => {
    const res = await fetch(`${base}/id/agent/api/chat`, {
      method: "POST",
      headers: { "x-test-user": "1", "content-type": "application/json", cookie: "dada=secret" },
      body: '{"id":"c1"}',
    });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("data: hello\n\n");
    expect(res.headers.get("set-cookie")).toBeNull();
    const call = seen.at(-1)!;
    expect(call.url).toBe("https://agent.example/api/chat");
    expect(call.body).toBe('{"id":"c1"}');
    expect(call.headers.get("cookie")).toBeNull();
    expect(call.headers.get("x-dada-email")).toBe("camille@example.com");
    const ts = call.headers.get("x-dada-ts")!;
    expect(call.headers.get("x-dada-sig")).toBe(agentPanelSignature("s3cret", ts, "camille@example.com", "POST", "/api/chat"));
  });

  it("keeps the query in what it signs", async () => {
    await fetch(`${base}/id/agent/api/dada/session?c=abc&langue=zh`, { headers: { "x-test-user": "1" } });
    const call = seen.at(-1)!;
    expect(call.url).toBe("https://agent.example/api/dada/session?c=abc&langue=zh");
    const ts = call.headers.get("x-dada-ts")!;
    expect(call.headers.get("x-dada-sig")).toBe(agentPanelSignature("s3cret", ts, "camille@example.com", "GET", "/api/dada/session?c=abc&langue=zh"));
  });
});

describe("who may use the team's agent", () => {
  it("the team's active people, not guests nor people turned off", () => {
    const store = new Store(":memory:");
    const ws = store.createWorkspace("Studio", "selfhost");
    const [nora, sam, lea] = ["nora", "sam", "lea"].map((n) => store.createUser(`${n}@example.com`, n));
    store.addMember(ws.id, nora!.id, "admin");
    store.addMember(ws.id, sam!.id, "member");
    store.addMember(ws.id, lea!.id, "guest");
    expect([nora!, sam!, lea!].map((u) => usesTeamAgent(store, u))).toEqual([true, true, false]);
    store.setMemberStatus(ws.id, sam!.id, "disabled");
    expect(usesTeamAgent(store, sam!)).toBe(false);
  });
});
