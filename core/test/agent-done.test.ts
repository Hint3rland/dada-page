import { createHash, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { agentDonePage, isLoopback } from "../src/agent-done.ts";
import type { ArtifactServerBridge } from "../src/artifact-server.ts";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { LogMailer } from "../src/mail.ts";
import { Browser, connectAgentFull, fakeBridge, signInWithCode } from "./helpers.ts";

const PORT = 4971;

describe("an agent on the computer finishes its sign-in on a Dada Page screen", () => {
  const config = loadConfig({ DADA_PUBLIC_URL: `http://localhost:${PORT}`, DADA_DATA_DIR: ":memory:", DADA_INTERNAL_SECRET: "s3cret" });
  const store = new Store(":memory:");
  const mailer = new LogMailer();
  const base = `http://localhost:${PORT}`;
  const owner = new Browser(() => base);
  let close: () => void;

  beforeAll(async () => {
    const { app } = await createApp(config, store, { mailer, bridge: fakeBridge() as unknown as ArtifactServerBridge, social: [] });
    const server = app.listen(PORT);
    await new Promise((r) => server.once("listening", r));
    close = () => server.close();
    const ws = store.createWorkspace("Studio Nord", "selfhost");
    const a = store.createUser("camille@studio.test", "Camille");
    store.addMember(ws.id, a.id, "owner");
    await signInWithCode(owner, mailer, "camille@studio.test");
  });
  afterAll(() => close());

  it("knows a return address on the computer", () => {
    expect(isLoopback("http://127.0.0.1:56620/callback?code=abc&state=s")).toBeTruthy();
    expect(isLoopback("http://localhost:3000/cb?error=access_denied")).toBeTruthy();
    expect(isLoopback("https://claude.ai/api/mcp/auth_callback?code=abc")).toBeNull();
    expect(isLoopback("http://127.0.0.1:56620/callback")).toBeNull();
    expect(isLoopback("http://evil.example/callback?code=abc")).toBeNull();
  });

  it("shows the screen instead of sending the browser to the bare local page", async () => {
    // First time: the person allows Claude Code once.
    await connectAgentFull(base, owner, config.connectorResource!, "Claude Code", "Claude Code");
    // Claude Code on the computer comes back with a new registration and a local address.
    const redirect = "http://127.0.0.1:56620/callback";
    const reg = await fetch(`${base}/id/reg`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "Claude Code", redirect_uris: [redirect], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"] }),
    });
    const clientId = ((await reg.json()) as { client_id: string }).client_id;
    const challenge = createHash("sha256").update(randomBytes(32).toString("base64url")).digest("base64url");
    const q = new URLSearchParams({ client_id: clientId, response_type: "code", redirect_uri: redirect, scope: "openid email profile mcp", code_challenge: challenge, code_challenge_method: "S256", resource: config.connectorResource!, state: "s1" });
    let res = await owner.get(`/id/auth?${q}`);
    for (let i = 0; i < 8 && res.status >= 300 && res.status < 400; i++) {
      const loc = res.headers.get("location")!;
      expect(loc.startsWith(redirect)).toBe(false);
      res = await owner.get(loc);
    }
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    const html = await res.text();
    expect(html).toContain("C'est fait");
    expect(html).toContain("Studio Nord");
    expect(html).toContain("retourner dans Claude Code");
    const sent = /\)\("(http:\/\/127\.0\.0\.1:56620\/callback\?[^"]+)"\)/.exec(html)?.[1];
    expect(sent).toBeTruthy();
    const back = new URL(sent!);
    expect(back.searchParams.get("code")).toBeTruthy();
    expect(back.searchParams.get("state")).toBe("s1");
  });

  it("agents that come back on the web keep the normal redirect", async () => {
    const r = await connectAgentFull(base, owner, config.connectorResource!, "Claude Web", "Claude");
    expect(r.access_token).toBeTruthy();
  });

  it("cannot be broken out of with a crafted address", () => {
    const html = agentDonePage({ callback: 'http://127.0.0.1:1/cb?code=x&state=</script><script>alert(1)</script>', clientName: "<b>x</b>" });
    expect(html).not.toContain("</script><script>alert(1)");
    expect(html).not.toContain("<b>x</b>");
  });
});
