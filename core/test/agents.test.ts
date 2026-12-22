import { createHash, randomBytes } from "node:crypto";
import { decodeJwt } from "jose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ArtifactServerBridge } from "../src/artifact-server.ts";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { agentKind, Store } from "../src/db.ts";
import { LogMailer } from "../src/mail.ts";
import { Work } from "../src/work.ts";
import { Browser, connectAgentFull, fakeBridge, signInWithCode } from "./helpers.ts";

describe("agents in the store", () => {
  it("gives each person, team and client one agent with a unique id", () => {
    const store = new Store(":memory:");
    const a = store.createUser("a@studio.test", "Camille");
    const b = store.createUser("b@studio.test", "Nora");
    const ws = store.createWorkspace("Studio", "selfhost");
    store.addMember(ws.id, a.id, "owner");
    store.addMember(ws.id, b.id, "member");
    const claude = store.ensureAgent(ws.id, a.id, "client-claude", "Claude");
    const gpt = store.ensureAgent(ws.id, a.id, "client-gpt", "ChatGPT");
    const noraClaude = store.ensureAgent(ws.id, b.id, "client-claude-2", "Claude");
    expect(claude.id).toMatch(/^agt_[0-9a-f]{16}$/);
    expect(new Set([claude.id, gpt.id, noraClaude.id]).size).toBe(3);
    expect(store.ensureAgent(ws.id, a.id, "client-claude", "Claude").id).toBe(claude.id);
    expect(claude.kind).toBe("claude");
    expect(gpt.kind).toBe("chatgpt");
    expect(agentKind("Mon agent")).toBe("other");
    expect(store.agentsOf(ws.id, a.id)).toHaveLength(2);
    expect(store.agentsOf(ws.id)).toHaveLength(3);

    store.setAgentStatus(claude.id, "revoked");
    expect(store.agentFor(ws.id, a.id, "client-claude")).toBeNull();
    // Connecting again brings the same agent back, with the same id.
    const back = store.ensureAgent(ws.id, a.id, "client-claude", "Claude", "Claude Studio");
    expect(back.id).toBe(claude.id);
    expect(back.status).toBe("active");
    expect(back.name).toBe("Claude Studio");
  });

  it("finds the same agent again when its app signs in with a new client", () => {
    const store = new Store(":memory:");
    const a = store.createUser("a@studio.test", "Camille");
    const ws = store.createWorkspace("Studio", "selfhost");
    store.addMember(ws.id, a.id, "owner");
    const codex = store.ensureAgent(ws.id, a.id, "client-1", "Codex", "Codex Léa");
    // Reconnection: a new client, no name typed (token path), or the same name typed.
    expect(store.ensureAgent(ws.id, a.id, "client-2", "Codex").id).toBe(codex.id);
    expect(store.ensureAgent(ws.id, a.id, "client-3", "Codex", "codex  léa").id).toBe(codex.id);
    expect(store.agentFor(ws.id, a.id, "client-3")!.id).toBe(codex.id);
    // A different name typed, or "new" picked, is a new agent.
    expect(store.ensureAgent(ws.id, a.id, "client-4", "Codex", "Codex bureau").id).not.toBe(codex.id);
    expect(store.ensureAgent(ws.id, a.id, "client-5", "Codex", "", "new").id).not.toBe(codex.id);
    expect(store.clientsOf(codex).sort()).toEqual(["client-1", "client-2", "client-3"]);
  });

  it("folds agents that came back as duplicates into the oldest one", () => {
    const store = new Store(":memory:");
    const work = new Work(store.db);
    const a = store.createUser("a@studio.test", "Camille");
    const ws = store.createWorkspace("Studio", "selfhost");
    store.addMember(ws.id, a.id, "owner");
    // Before the fix: each reconnection made a new agent with the same name.
    const insert = (id: string, client: string, created: string) =>
      store.db
        .prepare("INSERT INTO agents (id, workspace_id, owner_user_id, client_id, kind, name, status, created_at) VALUES (?, ?, ?, ?, 'other', 'Codex Léa', 'active', ?)")
        .run(id, ws.id, a.id, client, created);
    insert("agt_1111111111111111", "c1", "2026-12-12T10:00:00Z");
    insert("agt_2222222222222222", "c2", "2026-12-13T10:00:00Z");
    const t = work.createTask({ workspaceId: ws.id, projectId: "p", title: "Relire", by: { id: a.id, name: "Camille" } }).task;
    work.claim(t.id, { id: "agt_2222222222222222", name: "Codex Léa · pour Camille" });
    expect(store.mergeDuplicateAgents()).toEqual([{ kept: "agt_1111111111111111", merged: ["agt_2222222222222222"] }]);
    expect(store.agentsOf(ws.id).map((x) => x.id)).toEqual(["agt_1111111111111111"]);
    expect(store.agentFor(ws.id, a.id, "c2")!.id).toBe("agt_1111111111111111");
    expect(store.agentById("agt_2222222222222222")!.id).toBe("agt_1111111111111111");
    expect(work.task(t.id)!.holder).toBe("agt_1111111111111111");
    expect(store.mergeDuplicateAgents()).toEqual([]);
  });
});

const PORT = 4993;
const pkce = () => {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
};

describe("an agent connects, acts and is cut", () => {
  const config = loadConfig({ DADA_PUBLIC_URL: `http://localhost:${PORT}`, DADA_DATA_DIR: ":memory:", DADA_INTERNAL_SECRET: "s3cret" });
  const store = new Store(":memory:");
  const mailer = new LogMailer();
  const base = `http://localhost:${PORT}`;
  const owner = new Browser(() => base);
  const partner = new Browser(() => base);
  let close: () => void;
  let clientId = "";
  const redirect = "https://claude.example/callback";

  beforeAll(async () => {
    const { app } = await createApp(config, store, { mailer, bridge: fakeBridge() as unknown as ArtifactServerBridge, social: [] });
    const server = app.listen(PORT);
    await new Promise((r) => server.once("listening", r));
    close = () => server.close();
    const ws = store.createWorkspace("Studio", "selfhost");
    const a = store.createUser("camille@studio.test", "Camille");
    const b = store.createUser("nora@studio.test", "Nora");
    store.addMember(ws.id, a.id, "owner");
    store.addMember(ws.id, b.id, "member");
    await signInWithCode(owner, mailer, "camille@studio.test");
    await signInWithCode(partner, mailer, "nora@studio.test");
  });
  afterAll(() => close());

  async function connect(name: string) {
    const reg = await fetch(`${base}/id/reg`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "Claude", redirect_uris: [redirect], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"] }),
    });
    expect(reg.status).toBe(201);
    clientId = ((await reg.json()) as { client_id: string }).client_id;
    const { verifier, challenge } = pkce();
    const q = new URLSearchParams({
      client_id: clientId,
      response_type: "code",
      redirect_uri: redirect,
      scope: "openid email profile mcp",
      code_challenge: challenge,
      code_challenge_method: "S256",
      resource: config.connectorResource!,
      state: "s",
    });
    let res = await owner.get(`/id/auth?${q}`);
    let consentPath = "";
    for (let i = 0; i < 6 && res.status >= 300 && res.status < 400; i++) {
      const loc = res.headers.get("location")!;
      if (loc.startsWith(redirect)) break;
      if (loc.includes("/interaction/")) consentPath = new URL(loc, base).pathname;
      res = await owner.get(loc);
    }
    const page = await res.text();
    // First time: the full screen with a name; once the person has a Claude, the short "se reconnecte" one.
    expect(page).toMatch(/comme ton agent|se reconnecte/);
    res = await owner.post(`${consentPath}/consent`, { decision: "allow", agent_name: name });
    let loc = res.headers.get("location")!;
    for (let i = 0; i < 6 && !loc.startsWith(redirect); i++) {
      res = await owner.get(loc);
      loc = res.headers.get("location")!;
    }
    const code = new URL(loc).searchParams.get("code")!;
    const tok = await fetch(`${base}/id/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirect, client_id: clientId, code_verifier: verifier, resource: config.connectorResource! }),
    });
    expect(tok.status).toBe(200);
    return ((await tok.json()) as { access_token: string }).access_token;
  }

  it("names the agent on the consent screen and puts it in the token as the actor", async () => {
    const token = await connect("Claude Studio");
    const claims = decodeJwt(token) as Record<string, any>;
    const [agent] = store.agentsOf(store.firstWorkspace()!.id, claims.sub);
    expect(agent!.name).toBe("Claude Studio");
    expect(claims.act).toEqual({ sub: agent!.id, name: "Claude Studio", kind: "claude" });
    expect(claims.agent_id).toBe(agent!.id);

    const ex = await fetch(`${base}/id/internal/exchange`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-dada-internal-secret": "s3cret" },
      body: JSON.stringify({ token }),
    });
    const body = (await ex.json()) as { access_token: string; agent: { id: string; label: string } };
    expect(body.agent).toMatchObject({ id: agent!.id, label: "Claude Studio · pour Camille" });
    expect((decodeJwt(body.access_token) as any).act.sub).toBe(agent!.id);
    expect(store.agentById(agent!.id)!.last_seen_at).not.toBeNull();
  });

  it("signs versions saved by the agent: Claude Studio · pour Camille", async () => {
    const token = await connect("Claude Studio");
    const save = await fetch(`${base}/id/api/versions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ kind: "page", ref: "art_note", title: "Note de projet", content: "<h1>Note</h1>" }),
    });
    expect(save.status).toBe(201);
    const list = (await (await owner.get("/id/api/versions/page/art_note")).json()) as { versions: { label: string }[] };
    expect(list.versions[0]!.label).toBe("Claude Studio · pour Camille");
    expect((await fetch(`${base}/id/api/versions/page/art_note`)).status).toBe(401);
  });

  it("lists agents for the team and lets only the person or an admin manage them", async () => {
    // The page now lives in the app's settings; ?classic=1 keeps core's own page.
    expect((await owner.get("/id/agents")).headers.get("location")).toBe("/review/settings/agents");
    const page = await (await owner.get("/id/agents?classic=1")).text();
    expect(page).toContain("Mes agents");
    expect(page).toContain("Claude Studio");
    const list = (await (await partner.get("/id/api/agents")).json()) as { agents: { id: string; label: string; mine: boolean }[] };
    expect(list.agents[0]).toMatchObject({ label: "Claude Studio · pour Camille", mine: false });
    const id = list.agents[0]!.id;
    expect((await partner.post(`/id/agents/${id}`, { action: "revoke" })).status).toBe(403);
    expect((await owner.post(`/id/agents/${id}`, { action: "rename", name: "Claude Studio" })).status).toBe(302);
    expect(store.agentById(id)!.name).toBe("Claude Studio");
  });

  it("manages agents from Réglages > Agents through the JSON API", async () => {
    const json = (who: Browser, path: string, body: unknown) =>
      fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json", cookie: who.cookie }, body: JSON.stringify(body) });
    const made = await json(owner, "/id/api/agents", { name: "Bot perso" });
    expect(made.status).toBe(200);
    const fresh = (await made.json()) as { agent: { id: string }; key: string; connector_url: string };
    expect(fresh.key).toMatch(/^dada_ak_/);
    expect(fresh.connector_url).toContain("/connect/mcp");
    const id = fresh.agent.id;
    const mineList = (await (await owner.get("/id/api/agents")).json()) as { admin: boolean; agents: { id: string; can_manage: boolean; keys: { hint: string }[] }[] };
    const row = mineList.agents.find((a) => a.id === id)!;
    expect(row.can_manage).toBe(true);
    expect(row.keys).toEqual([expect.objectContaining({ hint: fresh.key.slice(-4) })]);
    // Someone else in the team sees the agent but not its keys, and cannot touch it.
    const seen = (await (await partner.get("/id/api/agents")).json()) as { agents: { id: string; can_manage: boolean; keys: unknown[] }[] };
    expect(seen.agents.find((a) => a.id === id)).toMatchObject({ can_manage: false, keys: [] });
    expect((await json(partner, `/id/api/agents/${id}`, { action: "rename", name: "X" })).status).toBe(403);
    expect((await json(owner, `/id/api/agents/${id}`, { action: "rename", name: "Bot de Camille" })).status).toBe(200);
    expect(store.agentById(id)!.name).toBe("Bot de Camille");
    const second = (await (await json(owner, `/id/api/agents/${id}`, { action: "key" })).json()) as { key: string; key_id: string };
    expect(second.key).not.toBe(fresh.key);
    expect(store.agentKeysOf(id)).toHaveLength(2);
    expect((await json(owner, `/id/api/agents/${id}`, { action: "unkey", key_id: second.key_id })).status).toBe(200);
    expect(store.agentKeysOf(id)).toHaveLength(1);
    expect((await json(owner, `/id/api/agents/${id}`, { action: "revoke" })).status).toBe(200);
    expect(store.agentById(id)!.status).toBe("revoked");
    expect(store.agentKeysOf(id)).toHaveLength(0);
    // Another site cannot do it for the person.
    const cross = await fetch(`${base}/id/api/agents/${id}`, { method: "POST", headers: { "content-type": "application/json", cookie: owner.cookie, origin: "https://evil.example" }, body: JSON.stringify({ action: "restore" }) });
    expect(cross.status).toBe(403);
    expect((await json(owner, `/id/api/agents/${id}`, { action: "restore" })).status).toBe(200);
    expect(store.agentById(id)!.status).toBe("active");
  });

  it("sends a settings page opened alone in a tab to its place in the app, and draws no header inside a frame", async () => {
    const tab = (path: string, dest: string) => fetch(`${base}${path}`, { redirect: "manual", headers: { cookie: owner.cookie, "sec-fetch-dest": dest } });
    expect((await tab("/id/team", "document")).headers.get("location")).toBe("/review/settings/team");
    expect((await tab("/id/connect", "document")).headers.get("location")).toBe("/review/settings/mcp");
    expect((await tab("/id/settings/themes", "document")).headers.get("location")).toBe("/review/settings/themes");
    expect((await tab("/id/roles", "document")).headers.get("location")).toBe(`/review/projets?p=${encodeURIComponent("/id/roles")}`);
    // Links agents give (a proposal, a task) open inside the app too, with its menu.
    expect((await tab("/id/proposals/prp_abc123?view=after", "document")).headers.get("location")).toBe(`/review/projets?p=${encodeURIComponent("/id/proposals/prp_abc123?view=after")}`);
    expect((await tab("/id/tasks/tsk_abc", "document")).headers.get("location")).toBe(`/review/projets?p=${encodeURIComponent("/id/tasks/tsk_abc")}`);
    expect((await tab("/id/rules/questions/rq_1", "document")).headers.get("location")).toBe(`/review/projets?p=${encodeURIComponent("/id/rules/questions/rq_1")}`);
    const framed = await tab("/id/team", "iframe");
    expect(framed.status).toBe(200);
    const html = await framed.text();
    expect(html).not.toContain('<header class="top">');
    expect(html).toContain('href="/review/settings/agents"');
    // A tool without Sec-Fetch headers still gets the page itself.
    expect((await owner.get("/id/team")).status).toBe(200);
  });

  it("keeps an agent signed in with a refresh token, and a reconnection is the same agent", async () => {
    const first = await connectAgentFull(base, owner, config.connectorResource!, "Codex Léa", "Codex");
    expect(first.refresh_token).toBeTruthy();
    const id = (decodeJwt(first.access_token) as any).agent_id as string;
    const refresh = () =>
      fetch(`${base}/id/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: first.refresh_token!, client_id: first.clientId, resource: config.connectorResource! }),
      });
    // Two windows of the same agent refresh with the same token: both work, nothing is cut.
    const [one, two] = await Promise.all([refresh(), refresh()]);
    expect([one.status, two.status]).toEqual([200, 200]);
    const body = (await one.json()) as { access_token: string; refresh_token?: string };
    expect((decodeJwt(body.access_token) as any).agent_id).toBe(id);
    expect(body.refresh_token ?? first.refresh_token).toBe(first.refresh_token);
    expect((await refresh()).status).toBe(200);
    // Codex renews asking for the scopes of its sign-in, offline_access included: it is not sent back to the browser.
    const codex = await fetch(`${base}/id/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: first.refresh_token!, client_id: first.clientId, resource: config.connectorResource!, scope: "openid email profile offline_access mcp" }),
    });
    expect(codex.status).toBe(200);
    expect((decodeJwt(((await codex.json()) as { access_token: string }).access_token) as any).agent_id).toBe(id);

    const count = store.agentsOf(store.firstWorkspace()!.id).length;
    const again = await connectAgentFull(base, owner, config.connectorResource!, "", "Codex", { agent: id });
    // Only one Codex: no name to confirm, one click.
    expect(again.consentHtml).toContain("Codex Léa se reconnecte");
    expect(again.consentHtml).not.toContain("C'est lequel de tes agents ?");
    expect((decodeJwt(again.access_token) as any).agent_id).toBe(id);
    expect(store.agentsOf(store.firstWorkspace()!.id)).toHaveLength(count);
  });

  it("lets a new Codex window on this computer join the same agent without a screen", async () => {
    const ws = store.firstWorkspace()!;
    const before = store.agentsOf(ws.id).filter((a) => a.name === "Codex Léa" && a.status === "active");
    expect(before).toHaveLength(1);
    const local = "http://127.0.0.1:4567/callback";
    const reg = await fetch(`${base}/id/reg`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "Codex · Classement", application_type: "native", redirect_uris: [local], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"] }),
    });
    expect(reg.status).toBe(201);
    const id = ((await reg.json()) as { client_id: string }).client_id;
    const q = new URLSearchParams({ client_id: id, response_type: "code", redirect_uri: local, scope: "openid email profile mcp", code_challenge: "x".repeat(43), code_challenge_method: "S256", resource: config.connectorResource!, state: "s" });
    let res = await owner.get(`/id/auth?${q}`);
    let loc = res.headers.get("location") ?? "";
    for (let i = 0; i < 8 && res.status >= 300 && res.status < 400 && !loc.startsWith(local); i++) {
      res = await owner.get(loc);
      loc = res.headers.get("location") ?? "";
    }
    // Back to Codex with a code, through the Dada Page screen "C'est fait": no consent page was shown.
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("C'est fait");
    const back = /\)\("(http:\/\/127\.0\.0\.1:4567\/callback\?[^"]+)"\)/.exec(html)?.[1];
    expect(new URL(back!).searchParams.get("code")).toBeTruthy();
    expect(store.agentFor(ws.id, before[0]!.owner_user_id, id)!.id).toBe(before[0]!.id);

    // The same name from a website still needs the person's click.
    const web = await connectAgentFull(base, owner, config.connectorResource!, "", "Codex · Ailleurs");
    expect(web.consentHtml).toContain("se reconnecte");
  });

  it("gives an agent a permanent key, traded for a normal token, and stops it when deleted", async () => {
    const page = await (await owner.post("/id/agents-new", { name: "Hermes" })).text();
    const key = page.match(/dada_ak_[A-Za-z0-9_-]+/)![0];
    expect(page).toContain("mcp_servers.dada-pages");
    const trade = () =>
      fetch(`${base}/id/internal/agent-key`, { method: "POST", headers: { "content-type": "application/json", "x-dada-internal-secret": "s3cret" }, body: JSON.stringify({ key }) });
    const res = await trade();
    expect(res.status).toBe(200);
    const token = ((await res.json()) as { access_token: string }).access_token;
    const claims = decodeJwt(token) as any;
    expect(claims.act.name).toBe("Hermes");
    expect(claims.aud).toBe(config.connectorResource);
    // The usual exchange accepts it, like a signed-in agent's token.
    const ex = () => fetch(`${base}/id/internal/exchange`, { method: "POST", headers: { "content-type": "application/json", "x-dada-internal-secret": "s3cret" }, body: JSON.stringify({ token }) });
    expect((await ex()).status).toBe(200);
    // Wrong secret, wrong key: refused.
    expect((await fetch(`${base}/id/internal/agent-key`, { method: "POST", headers: { "content-type": "application/json", "x-dada-internal-secret": "nope" }, body: JSON.stringify({ key }) })).status).toBe(401);
    const agent = store.agentById(claims.agent_id)!;
    const [k] = store.agentKeysOf(agent.id);
    expect((await owner.post(`/id/agents/${agent.id}`, { action: "unkey", key_id: k!.id })).status).toBe(302);
    expect((await trade()).status).toBe(401);
    // A token already handed out stops too, at once.
    expect((await ex()).status).toBe(403);
  });

  it("cuts one agent without touching the person's other access", async () => {
    const before = store.agentsOf(store.firstWorkspace()!.id).length;
    const token = await connect("Claude perso");
    const id = (decodeJwt(token) as any).agent_id as string;
    // A second connection is a second agent, with its own id.
    expect(store.agentsOf(store.firstWorkspace()!.id)).toHaveLength(before + 1);
    expect((await owner.post(`/id/agents/${id}`, { action: "revoke" })).status).toBe(302);
    expect(store.agentById(id)!.status).toBe("revoked");
    const ex = await fetch(`${base}/id/internal/exchange`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-dada-internal-secret": "s3cret" },
      body: JSON.stringify({ token }),
    });
    expect(ex.status).toBe(403);
    // The other agent and the person are untouched.
    expect(store.agentsOf(store.firstWorkspace()!.id).filter((a) => a.status === "active")).toHaveLength(before);
    expect((await owner.get("/id")).headers.get("location")).toBe("/");
  });
});
