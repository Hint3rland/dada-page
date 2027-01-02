import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { importJWK, SignJWT, type JWK } from "jose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { SecretBox } from "../src/connections.ts";
import { Dadaland, DadalandMcp } from "../src/dadaland.ts";
import { Store } from "../src/db.ts";
import { Library } from "../src/library.ts";

const GOOD = "dl_org_test_key_1234";

/** A small Dadaland: an MCP server that answers like the real one, JSON for initialize, an event stream for tools. */
async function fakeDadaland() {
  const calls: { tool: string; args: Record<string, unknown> }[] = [];
  let credits = 1000;
  let runs = 0;
  const server: Server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      if (req.headers.authorization !== `Bearer ${GOOD}`) {
        res.writeHead(401).end();
        return;
      }
      const msg = JSON.parse(body) as { id?: number; method: string; params?: { name: string; arguments: Record<string, unknown> } };
      if (msg.method === "initialize") {
        res.writeHead(200, { "content-type": "application/json", "mcp-session-id": "s1" }).end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "fake", version: "1" } } }));
        return;
      }
      if (msg.id === undefined) {
        res.writeHead(202).end();
        return;
      }
      const { name, arguments: args } = msg.params!;
      calls.push({ tool: name, args });
      let out: Record<string, unknown>;
      let isError = false;
      if (name === "get_balance") out = { organisation: { credits, subscription_credits: 0 }, key: { monthly_credit_cap: null, used_this_month: 0 }, spendable_now: credits };
      else if (name === "generate" && args.dry_run) out = { dry_run: true, estimated_credits: { low: 10, high: Number(args.prompt === "big" ? 300 : 12) } };
      else if (name === "generate") out = { run_id: `run_${++runs}` };
      else if (name === "list_techniques") out = { techniques: [{ slug: "upscale", estimated_credits: 40 }] };
      else if (name === "get_workflow") out = { id: args.workflow_id, nodes: [{ id: "n1", type: "textPrompt" }], edges: [] };
      else if (name === "run_technique") out = { run_id: `run_${++runs}` };
      else if (name === "get_run") {
        credits -= 11;
        out = { run_id: args.run_id, status: "succeeded", result_urls: ["https://example.com/out.png"], credits_charged: 11 };
      } else {
        isError = true;
        out = { error: `unknown ${name}` };
      }
      const rpc = { jsonrpc: "2.0", id: msg.id, result: { isError, content: [{ type: "text", text: JSON.stringify(out) }] } };
      res.writeHead(200, { "content-type": "text/event-stream" }).end(`event: message\ndata: ${JSON.stringify(rpc)}\n\n`);
    });
  });
  server.listen(0);
  await new Promise((r) => server.once("listening", r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/mcp`, calls, close: () => server.close() };
}

describe("Dadaland client", () => {
  let fake: Awaited<ReturnType<typeof fakeDadaland>>;
  beforeAll(async () => {
    fake = await fakeDadaland();
  });
  afterAll(() => fake.close());

  it("reads an event-stream answer and refuses a wrong key", async () => {
    const mcp = new DadalandMcp(fake.url);
    expect((await mcp.call(GOOD, "get_balance")).spendable_now).toBe(1000);
    await expect(mcp.call("dl_wrong", "get_balance")).rejects.toThrow(/refuse cette clé/);
  });

  it("keeps the key sealed and counts the month", async () => {
    const store = new Store(":memory:");
    const d = new Dadaland(store.db, new SecretBox(randomBytes(32)), new DadalandMcp(fake.url));
    await d.connect("ws1", "Camille", "Studio", GOOD);
    const raw = JSON.stringify(store.db.prepare("SELECT * FROM dadaland_links").all());
    expect(raw).not.toContain(GOOD);
    const out = await d.use("ws1", { kind: "agent", name: "Claude" }, "generate", { model_id: "m", prompt: "a cat" }, null);
    expect(out.run_id).toBe("run_1");
    expect(d.spentThisMonth("ws1")).toBe(12);
    await d.use("ws1", { kind: "agent", name: "Claude" }, "get_run", { run_id: "run_1" }, null);
    expect(d.spentThisMonth("ws1")).toBe(11);
    expect(d.history("ws1")[0]).toMatchObject({ status: "succeeded", credits: 11, who_name: "Claude" });
  });
});

describe("Dadaland http", () => {
  const config = loadConfig({ DADA_PUBLIC_URL: "http://localhost:4997", DADA_DATA_DIR: ":memory:", DADA_INTERNAL_SECRET: "s3cret" });
  const store = new Store(":memory:");
  let fake: Awaited<ReturnType<typeof fakeDadaland>>;
  let base = "";
  let close: () => void;
  let camille = "";
  let sam = "";
  let lea = "";
  let agentAuth = "";
  let guestAgentAuth = "";
  let projectId = "";

  beforeAll(async () => {
    process.env.DADA_CLOUD_JOBS = "off";
    process.env.DADA_MEDIA_INDEX = "off";
    fake = await fakeDadaland();
    const ws = store.createWorkspace("Studio", "selfhost");
    const owner = store.createUser("camille@example.com", "Camille", "owner-password");
    const member = store.createUser("sam@example.com", "Sam", "member-password");
    store.addMember(ws.id, owner.id, "owner");
    store.addMember(ws.id, member.id, "member");
    camille = `dada_session=${store.createSession(owner.id)}`;
    sam = `dada_session=${store.createSession(member.id)}`;
    const library = new Library(store.db);
    projectId = library.createFolder({ userId: owner.id, workspaceId: ws.id, role: "owner" }, { name: "Le Lac" }).id;
    const guest = store.createUser("lea@example.com", "Léa", "guest-password");
    store.addMember(ws.id, guest.id, "guest");
    library.access.setMember(projectId, guest.id, "editor", owner.id);
    lea = `dada_session=${store.createSession(guest.id)}`;
    const made = await createApp(config, store, { dadalandMcp: new DadalandMcp(fake.url) });
    const server = made.app.listen(0);
    await new Promise((r) => server.once("listening", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    close = () => server.close();
    const jwks = JSON.parse(store.getSetting("oidc.jwks")!) as { keys: JWK[] };
    const key = await importJWK(jwks.keys[0]!, "RS256");
    const agentOf = async (userId: string) => {
      const agent = store.ensureAgent(ws.id, userId, "client-claude", "Claude");
      const token = await new SignJWT({ scope: "mcp", agent_id: agent.id })
        .setProtectedHeader({ alg: "RS256", kid: jwks.keys[0]!.kid })
        .setIssuer(config.issuer)
        .setSubject(userId)
        .setAudience(config.connectorResource!)
        .setIssuedAt()
        .setExpirationTime("5m")
        .sign(key);
      return `Bearer ${token}`;
    };
    agentAuth = await agentOf(owner.id);
    guestAgentAuth = await agentOf(guest.id);
  });
  afterAll(() => {
    close();
    fake.close();
  });

  const get = (path: string, cookie = camille) => fetch(`${base}${path}`, { headers: { cookie }, redirect: "manual" });
  const post = (path: string, form: Record<string, string>, cookie = camille) =>
    fetch(`${base}${path}`, { method: "POST", redirect: "manual", headers: { cookie, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(form) });
  const use = async (body: unknown, auth = agentAuth) => {
    const r = await fetch(`${base}/id/api/dadaland/use`, { method: "POST", headers: { authorization: auth, "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: r.status, body: (await r.json()) as Record<string, any> };
  };

  it("lets only an admin link it, and never shows the key", async () => {
    expect(await (await get("/id/connections", sam)).text()).toContain("Une personne admin");
    const refused = await post("/id/connections/dadaland", { name: "Studio", key: GOOD }, sam);
    expect(refused.headers.get("location")).toContain("error=");
    const wrong = await post("/id/connections/dadaland", { name: "Studio", key: "dl_wrong_key_999" });
    expect(decodeURIComponent(wrong.headers.get("location")!)).toContain("refuse cette clé");
    expect((await use({ tool: "get_balance" })).body.code).toBe("NOT_LINKED");
    const ok = await post("/id/connections/dadaland", { name: "Studio Camille", key: GOOD });
    expect(ok.headers.get("location")).toBe("/id/connections");
    const html = await (await get("/id/connections")).text();
    expect(html).toContain("Studio Camille");
    expect(html).toContain("Historique");
    expect(html).not.toContain(GOOD);
  });

  it("runs for an agent within the limits and writes the history", async () => {
    const run = await use({ tool: "generate", arguments: { model_id: "img-1", prompt: "a lake at dawn" }, project: projectId });
    expect(run.status).toBe(200);
    expect(run.body).toMatchObject({ run_id: "run_1", estimated_credits: 12 });
    const done = await use({ tool: "get_run", arguments: { run_id: "run_1" } });
    expect(done.body.credits_charged).toBe(11);
    const page = await (await get("/id/connections/dadaland/history")).text();
    expect(page).toContain("Le Lac");
    expect(page).toContain("Claude");
    expect(page).toContain("a lake at dawn");
    const csv = await (await get(`/id/connections/dadaland/history?format=csv`)).text();
    expect(csv).toContain("Le Lac");
    expect(csv).toContain("agent: Claude");
  });

  it("asks the person above the limit per task, and keeps the month's limit", async () => {
    const big = await use({ tool: "generate", arguments: { model_id: "img-1", prompt: "big" } });
    expect(big.status).toBe(403);
    expect(big.body.code).toBe("ASK_PERSON");
    expect((await post("/id/connections/dadaland/limits", { per_task: "200", per_month: "500" })).status).toBe(303);
    expect((await post("/id/connections/dadaland/limits", { per_task: "7", per_month: "500" })).headers.get("location")).toContain("error=");
    const t1 = await use({ tool: "run_technique", arguments: { slug: "upscale", inputs: {} } });
    expect(t1.body.estimated_credits).toBe(40);
    // 11 spent and 40 in flight: one run of 300 fits in 500, a second one does not.
    expect((await post("/id/connections/dadaland/limits", { per_task: "1000", per_month: "500" })).status).toBe(303);
    const over = await use({ tool: "generate", arguments: { model_id: "img-1", prompt: "big" } });
    expect(over.status).toBe(200);
    const again = await use({ tool: "generate", arguments: { model_id: "img-1", prompt: "big" } });
    expect(again.body.code).toBe("MONTH_LIMIT");
  });

  it("reads a workflow to copy it, and refuses tools that are not for agents and runs it is not following", async () => {
    expect((await use({ tool: "get_workflow", arguments: { workflow_id: "w" } })).body).toMatchObject({ id: "w", nodes: [{ id: "n1" }] });
    expect((await use({ tool: "delete_workflow", arguments: { workflow_id: "w" } })).status).toBe(400);
    expect((await use({ tool: "get_run", arguments: { run_id: "someone-elses" } })).status).toBe(404);
    expect(fake.calls.some((c) => c.tool === "delete_workflow")).toBe(false);
  });

  it("is closed to guests and their agents: no run, no list, no balance, no history", async () => {
    const before = fake.calls.length;
    for (const body of [{ tool: "generate", arguments: { model_id: "img-1", prompt: "a boat" }, project: projectId }, { tool: "list_generations" }, { tool: "get_balance" }]) {
      const r = await use(body, guestAgentAuth);
      expect([body.tool, r.status, r.body.code]).toEqual([body.tool, 403, "GUEST"]);
    }
    const byHand = await fetch(`${base}/id/api/dadaland/use`, { method: "POST", headers: { cookie: lea, "content-type": "application/json" }, body: JSON.stringify({ tool: "generate", arguments: { model_id: "img-1", prompt: "a boat" }, project: projectId }) });
    expect(byHand.status).toBe(403);
    expect((await get("/id/api/dadaland", lea)).status).toBe(403);
    const history = await get("/id/connections/dadaland/history", lea);
    expect(history.status).toBe(403);
    expect(await history.text()).not.toContain("Le Lac");
    expect(await (await get("/id/connections", lea)).text()).not.toContain("Studio Camille");
    expect(fake.calls.length).toBe(before);
    // A member of the team still gets in.
    expect((await get("/id/connections/dadaland/history", sam)).status).toBe(200);
  });

  it("cuts the link but keeps the history", async () => {
    await post("/id/connections/dadaland/remove", {});
    expect((await use({ tool: "get_balance" })).body.code).toBe("NOT_LINKED");
    expect(await (await get("/id/connections/dadaland/history")).text()).toContain("Le Lac");
  });
});
