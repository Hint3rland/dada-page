import express from "express";
import { createHash, randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createGateway, orgResolver } from "../src/app.ts";
import { Store } from "../src/store.ts";

// A fake organisation: the same discovery, registration, sign-in and connector shapes as Dada Page's core.
function fakeOrg() {
  const seen = { registrations: [] as Record<string, unknown>[], authorize: [] as URLSearchParams[], tokens: [] as Record<string, string>[], mcp: [] as { auth?: string; body: string; session?: string }[] };
  const state = { tokenCount: 0, expiresIn: 3600, refuseMcp: false };
  const app = express();
  let origin = "";
  app.get("/.well-known/oauth-protected-resource/connect/mcp", (_req, res) => {
    res.json({ resource: `${origin}/connect/mcp`, authorization_servers: [`${origin}/id`], scopes_supported: ["mcp"] });
  });
  app.get("/id/.well-known/openid-configuration", (_req, res) => {
    res.json({ issuer: `${origin}/id`, authorization_endpoint: `${origin}/id/auth`, token_endpoint: `${origin}/id/token`, registration_endpoint: `${origin}/id/reg` });
  });
  app.post("/id/reg", express.json(), (req, res) => {
    seen.registrations.push(req.body);
    res.status(201).json({ client_id: `org-client-${seen.registrations.length}` });
  });
  app.get("/id/auth", (req, res) => {
    const q = new URLSearchParams(req.query as Record<string, string>);
    seen.authorize.push(q);
    // The person signs in and agrees at once.
    const back = new URL(q.get("redirect_uri")!);
    back.searchParams.set("code", "org-code");
    back.searchParams.set("state", q.get("state")!);
    res.redirect(back.toString());
  });
  app.post("/id/token", express.urlencoded({ extended: false }), (req, res) => {
    seen.tokens.push(req.body);
    state.tokenCount++;
    res.json({ access_token: `org-at-${state.tokenCount}`, refresh_token: `org-rt-${state.tokenCount}`, expires_in: state.expiresIn, token_type: "Bearer" });
  });
  app.all("/connect/mcp", express.text({ type: () => true }), (req, res) => {
    seen.mcp.push({ auth: req.get("authorization"), body: typeof req.body === "string" ? req.body : "", session: req.get("mcp-session-id") });
    if (state.refuseMcp) return res.status(401).json({ error: "invalid_token" });
    res.set("mcp-session-id", "sess-1");
    if (req.get("accept")?.includes("text/event-stream") && req.method === "GET") {
      res.set("content-type", "text/event-stream");
      res.write("event: message\ndata: {\"one\":1}\n\n");
      setTimeout(() => res.end("event: message\ndata: {\"two\":2}\n\n"), 20);
      return;
    }
    res.json({ jsonrpc: "2.0", id: 1, result: { echoed: req.body } });
  });
  return { app, seen, state, setOrigin: (o: string) => (origin = o) };
}

const listen = (app: express.Express) =>
  new Promise<{ server: Server; url: string }>((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => resolve({ server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }));
  });

const DOOR = "https://door.test";
const AGENT_CB = "https://agent.test/cb";
let org: ReturnType<typeof fakeOrg>;
let orgUrl: string;
let doorUrl: string;
let store: Store;
const servers: Server[] = [];

beforeAll(async () => {
  org = fakeOrg();
  const o = await listen(org.app);
  orgUrl = o.url;
  org.setOrigin(orgUrl);
  store = new Store(":memory:", randomBytes(32));
  const door = createGateway(store, {
    publicUrl: DOOR,
    resolveOrg: (input) => (input.trim() === "studio" ? orgUrl : null),
    signupUrl: "https://app.test",
    openaiChallenge: "challenge-token",
  });
  const d = await listen(door);
  doorUrl = d.url;
  servers.push(o.server, d.server);
});
afterAll(() => servers.forEach((s) => s.close()));

const local = (location: string) => location.replace(DOOR, doorUrl);

async function signIn(name = "Claude") {
  const reg = await fetch(`${doorUrl}/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: name, redirect_uris: [AGENT_CB] }) });
  expect(reg.status).toBe(201);
  const { client_id } = (await reg.json()) as { client_id: string };
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const authorize = new URL(`${doorUrl}/authorize`);
  authorize.search = new URLSearchParams({ response_type: "code", client_id, redirect_uri: AGENT_CB, state: "agent-state", code_challenge: challenge, code_challenge_method: "S256", resource: `${DOOR}/mcp` }).toString();
  const page = await fetch(authorize);
  expect(page.status).toBe(200);
  const html = await page.text();
  expect(html).toContain(name);
  const id = html.match(/name="id" value="([^"]+)"/)![1];

  const chosen = await fetch(`${doorUrl}/authorize/org`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ id, org: "studio" }), redirect: "manual" });
  expect(chosen.status).toBe(302);
  const toOrg = chosen.headers.get("location")!;
  expect(toOrg.startsWith(`${orgUrl}/id/auth`)).toBe(true);

  const fromOrg = await fetch(toOrg, { redirect: "manual" });
  const back = await fetch(local(fromOrg.headers.get("location")!), { redirect: "manual" });
  expect(back.status).toBe(302);
  const toAgent = new URL(back.headers.get("location")!);
  expect(toAgent.origin + toAgent.pathname).toBe(AGENT_CB);
  expect(toAgent.searchParams.get("state")).toBe("agent-state");
  const code = toAgent.searchParams.get("code")!;
  return { client_id, verifier, code };
}

async function token(params: Record<string, string>) {
  const res = await fetch(`${doorUrl}/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(params) });
  return { status: res.status, body: (await res.json()) as Record<string, string> };
}

describe("front door", () => {
  it("publishes its OAuth and resource metadata", async () => {
    const as = (await (await fetch(`${doorUrl}/.well-known/oauth-authorization-server`)).json()) as Record<string, unknown>;
    expect(as.issuer).toBe(DOOR);
    expect(as.registration_endpoint).toBe(`${DOOR}/register`);
    expect(as.code_challenge_methods_supported).toEqual(["S256"]);
    const pr = (await (await fetch(`${doorUrl}/.well-known/oauth-protected-resource/mcp`)).json()) as Record<string, unknown>;
    expect(pr.resource).toBe(`${DOOR}/mcp`);
    expect(pr.authorization_servers).toEqual([DOOR]);
  });

  it("answers OpenAI's domain check with the token alone", async () => {
    const res = await fetch(`${doorUrl}/.well-known/openai-apps-challenge`);
    expect(res.headers.get("content-type")).toContain("text/plain");
    expect(await res.text()).toBe("challenge-token");
  });

  it("serves an icon for the agent directories", async () => {
    const res = await fetch(`${doorUrl}/favicon.ico`);
    expect(res.headers.get("content-type")).toContain("image/png");
    expect((await res.arrayBuffer()).byteLength).toBeGreaterThan(1000);
  });

  it("asks for a sign-in, with where to find the metadata", async () => {
    const res = await fetch(`${doorUrl}/mcp`, { method: "POST", body: "{}" });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain(`${DOOR}/.well-known/oauth-protected-resource/mcp`);
  });

  it("signs in through the organisation and passes MCP requests through with the organisation's token", async () => {
    const { client_id, verifier, code } = await signIn("Claude");
    // The door registered in the organisation under the agent's name, and asked for the organisation's connector.
    expect(org.seen.registrations.at(-1)).toMatchObject({ client_name: "Claude", redirect_uris: [`${DOOR}/callback`] });
    const auth = org.seen.authorize.at(-1)!;
    expect(auth.get("resource")).toBe(`${orgUrl}/connect/mcp`);
    expect(auth.get("code_challenge_method")).toBe("S256");
    expect(auth.get("scope")).toContain("mcp");
    expect(auth.get("scope")).toContain("offline_access");

    const t = await token({ grant_type: "authorization_code", code, code_verifier: verifier, client_id, redirect_uri: AGENT_CB });
    expect(t.status).toBe(200);
    expect(t.body.token_type).toBe("Bearer");
    // Used codes do not work twice.
    expect((await token({ grant_type: "authorization_code", code, code_verifier: verifier, client_id, redirect_uri: AGENT_CB })).status).toBe(400);

    const before = org.seen.mcp.length;
    const res = await fetch(`${doorUrl}/mcp`, {
      method: "POST",
      headers: { authorization: `Bearer ${t.body.access_token}`, "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-session-id": "sess-1" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("mcp-session-id")).toBe("sess-1");
    const body = (await res.json()) as { result: { echoed: string } };
    expect(body.result.echoed).toContain("tools/list");
    const sent = org.seen.mcp[before];
    expect(sent.auth).toMatch(/^Bearer org-at-\d+$/);
    expect(sent.session).toBe("sess-1");
    // The agent's own token never reaches the organisation.
    expect(sent.auth).not.toContain(t.body.access_token);

    // Streams (server-sent events) pass through as they come.
    const stream = await fetch(`${doorUrl}/mcp`, { headers: { authorization: `Bearer ${t.body.access_token}`, accept: "text/event-stream" } });
    expect(stream.headers.get("content-type")).toContain("text/event-stream");
    const text = await stream.text();
    expect(text).toContain('{"one":1}');
    expect(text).toContain('{"two":2}');

    // The agent's refresh token gives a new access token, and the old refresh token stops working.
    const r = await token({ grant_type: "refresh_token", refresh_token: t.body.refresh_token, client_id });
    expect(r.status).toBe(200);
    expect((await token({ grant_type: "refresh_token", refresh_token: t.body.refresh_token, client_id })).status).toBe(400);
  });

  it("refreshes the organisation's token when it runs out", async () => {
    org.state.expiresIn = 0;
    const { client_id, verifier, code } = await signIn("ChatGPT");
    org.state.expiresIn = 3600;
    const t = await token({ grant_type: "authorization_code", code, code_verifier: verifier, client_id, redirect_uri: AGENT_CB });
    const tokensBefore = org.seen.tokens.length;
    const res = await fetch(`${doorUrl}/mcp`, { method: "POST", headers: { authorization: `Bearer ${t.body.access_token}`, "content-type": "application/json" }, body: "{}" });
    expect(res.status).toBe(200);
    expect(org.seen.tokens[tokensBefore]).toMatchObject({ grant_type: "refresh_token" });
    expect(org.seen.tokens[tokensBefore].resource).toBe(`${orgUrl}/connect/mcp`);
  });

  it("refuses a code with the wrong verifier, and drops that sign-in", async () => {
    const { client_id, code } = await signIn();
    const bad = await token({ grant_type: "authorization_code", code, code_verifier: "wrong", client_id, redirect_uri: AGENT_CB });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe("invalid_grant");
  });

  it("ends the sign-in when the organisation cuts the agent", async () => {
    const { client_id, verifier, code } = await signIn();
    const t = await token({ grant_type: "authorization_code", code, code_verifier: verifier, client_id, redirect_uri: AGENT_CB });
    org.state.refuseMcp = true;
    const res = await fetch(`${doorUrl}/mcp`, { method: "POST", headers: { authorization: `Bearer ${t.body.access_token}` }, body: "{}" });
    org.state.refuseMcp = false;
    expect(res.status).toBe(401);
    const again = await fetch(`${doorUrl}/mcp`, { method: "POST", headers: { authorization: `Bearer ${t.body.access_token}` }, body: "{}" });
    expect(again.status).toBe(401);
  });

  it("refuses an organisation it does not serve, and unknown agents", async () => {
    const reg = await fetch(`${doorUrl}/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "X", redirect_uris: [AGENT_CB] }) });
    const { client_id } = (await reg.json()) as { client_id: string };
    const page = await fetch(`${doorUrl}/authorize?response_type=code&client_id=${client_id}&redirect_uri=${encodeURIComponent(AGENT_CB)}&code_challenge=x&code_challenge_method=S256`);
    const id = (await page.text()).match(/name="id" value="([^"]+)"/)![1];
    const res = await fetch(`${doorUrl}/authorize/org`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "accept-language": "fr" }, body: new URLSearchParams({ id, org: "evil.example.com" }) });
    expect(res.status).toBe(400);
    expect(await res.text()).toContain("pas une organisation Dada Page");
    expect((await fetch(`${doorUrl}/authorize?response_type=code&client_id=nope&redirect_uri=${encodeURIComponent(AGENT_CB)}`)).status).toBe(400);
    // Redirects must be https, or http on localhost.
    const plain = await fetch(`${doorUrl}/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ redirect_uris: ["http://agent.test/cb"] }) });
    expect(plain.status).toBe(400);
  });
});

describe("which organisations the door serves", () => {
  const resolve = orgResolver("dadapage.com", ["https://pages.studio-nord.ch"]);
  it("takes a name, a host or an address on the domain", () => {
    expect(resolve("studio")).toBe("https://studio.dadapage.com");
    expect(resolve(" Studio.dadapage.com ")).toBe("https://studio.dadapage.com");
    expect(resolve("https://studio.dadapage.com/id/library")).toBe("https://studio.dadapage.com");
    expect(resolve("https://pages.studio-nord.ch")).toBe("https://pages.studio-nord.ch");
  });
  it("refuses the domain's own services, other domains, ports and plain http", () => {
    for (const bad of ["app", "mcp", "www", "evil.com", "studio.dadapage.com.evil.com", "http://studio.dadapage.com", "https://studio.dadapage.com:8443", "a.b.dadapage.com", "", "https://user@studio.dadapage.com"]) {
      expect(resolve(bad), bad).toBeNull();
    }
  });
});

describe("store", () => {
  it("keeps the organisation's tokens encrypted", () => {
    const s = new Store(":memory:", randomBytes(32));
    s.saveGrant({ id: "g1", client_id: "c", org: "https://o", resource: "https://o/connect/mcp", token_endpoint: "https://o/id/token", org_client_id: "oc", access_token: "secret-at", refresh_token: "secret-rt", expires_at: 0 });
    const raw = s.db.prepare("SELECT data FROM grants").get() as { data: string };
    expect(raw.data).not.toContain("secret-at");
    expect(s.grant("g1")?.access_token).toBe("secret-at");
  });
});
