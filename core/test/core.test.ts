import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { Store, verifyPassword, hashPassword } from "../src/db.ts";

describe("store", () => {
  it("hashes and checks passwords", () => {
    const hash = hashPassword("correct horse battery");
    expect(verifyPassword("correct horse battery", hash)).toBe(true);
    expect(verifyPassword("wrong", hash)).toBe(false);
  });

  it("keeps people, teams and invitations", () => {
    const store = new Store(":memory:");
    const owner = store.createUser("Owner@Example.com", "Owner", "owner-password");
    expect(owner.email).toBe("owner@example.com");
    const ws = store.createWorkspace("Studio", "selfhost");
    store.addMember(ws.id, owner.id, "owner");
    const { token, invite } = store.createInvite(ws.id, "guest@example.com", "member", owner.id);
    expect(store.inviteByToken(token)?.id).toBe(invite.id);
    store.markInviteAccepted(invite.id);
    expect(store.inviteByToken(token)).toBeNull();
    expect(store.checkPassword("owner@example.com", "owner-password")?.id).toBe(owner.id);
    expect(store.checkPassword("owner@example.com", "nope")).toBeNull();
  });
});

describe("http", () => {
  const config = loadConfig({ DADA_PUBLIC_URL: "http://localhost:4999", DADA_CONTENT_DOMAIN: "example-pages.com", DADA_DATA_DIR: ":memory:", DADA_INTERNAL_SECRET: "s3cret" });
  let base = "";
  let close: () => void;

  beforeAll(async () => {
    const { app } = await createApp(config, new Store(":memory:"), { mailer: null, social: [] });
    const server = app.listen(0);
    await new Promise((r) => server.once("listening", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    close = () => server.close();
  });
  afterAll(() => close());

  it("publishes OpenID Connect discovery with registration and JWT resources", async () => {
    const res = await fetch(`${base}/id/.well-known/openid-configuration`);
    const doc = (await res.json()) as Record<string, unknown>;
    expect(doc.issuer).toBe("http://localhost:4999/id");
    expect(String(doc.registration_endpoint)).toMatch(/\/id\/reg$/);
    expect(doc.code_challenge_methods_supported).toContain("S256");
    // MCP 2026-07-28: agents may sign in with a Client ID Metadata Document, and the answer names its issuer (RFC 9207).
    expect(doc.client_id_metadata_document_supported).toBe(true);
    expect(doc.authorization_response_iss_parameter_supported).toBe(true);
  });

  it("never fetches a metadata document on a private address", async () => {
    const params = new URLSearchParams({
      client_id: "https://127.0.0.1/agent.json",
      redirect_uri: "https://agent.example/callback",
      response_type: "code",
      scope: "openid mcp",
      code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
      code_challenge_method: "S256",
    });
    const res = await fetch(`${base}/id/auth?${params}`, { redirect: "manual" });
    expect(res.status).toBe(400);
    expect(await res.text()).toMatch(/client_id metadata document fetch failed|special-use|not allowed/i);
  });

  it("sends the first visitor to sign in, which waits for the first-access link", async () => {
    const res = await fetch(`${base}/id`, { redirect: "manual" });
    expect(res.headers.get("location")).toBe("/id/login?next=%2Fid");
    expect(await (await fetch(`${base}/id/setup`)).text()).toContain("Premier accès");
  });

  it("in a hosted organisation, sends the owner back to the hub for the first access", async () => {
    process.env["DADA_HUB_URL"] = "https://app.dadapage.test";
    try {
      const html = await (await fetch(`${base}/id/login`)).text();
      expect(html).toContain("https://app.dadapage.test/id/orgs");
      expect(html).not.toContain("docker compose logs");
    } finally {
      delete process.env["DADA_HUB_URL"];
    }
  });

  it("only allows certificates for this install's names", async () => {
    const ok = (d: string) => fetch(`${base}/id/internal/tls-ok?domain=${d}`).then((r) => r.status);
    expect(await ok("e02278d57e5c960e24afcc36cfc0d68b9bf0.example-pages.com")).toBe(200);
    expect(await ok("abc123.example-pages.com")).toBe(404);
    expect(await ok("zzz.example-pages.com")).toBe(404);
    expect(await ok("example-pages.com")).toBe(404);
    expect(await ok("localhost")).toBe(200);
    expect(await ok("a.b.example-pages.com")).toBe(404);
    expect(await ok("evil.com")).toBe(404);
  });

  it("refuses token exchange without the internal secret", async () => {
    const res = await fetch(`${base}/id/internal/exchange`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(res.status).toBe(401);
  });
});
