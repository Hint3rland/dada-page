import { createMcpExpressApp } from "@modelcontextprotocol/express";
import type { AddressInfo } from "node:net";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { describe, expect, it } from "vitest";
import { setupAuth, signedInUser } from "../src/auth.js";

describe("sign-in (OAuth protected resource)", () => {
  it("refuses requests without a valid token and reads the person from a good one", async () => {
    // A stand-in for the Dada Page core sign-in server.
    const { publicKey, privateKey } = await generateKeyPair("RS256");
    const jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256", use: "sig" };
    const idp = createMcpExpressApp();
    const idpServer = idp.listen(0);
    const issuer = `http://127.0.0.1:${(idpServer.address() as AddressInfo).port}/id`;
    idp.get("/id/.well-known/openid-configuration", (_q, r) => {
      r.json({ issuer, jwks_uri: `${issuer}/jwks`, authorization_endpoint: `${issuer}/auth`, token_endpoint: `${issuer}/token`, response_types_supported: ["code"] });
    });
    idp.get("/id/jwks", (_q, r) => {
      r.json({ keys: [jwk] });
    });

    const app = createMcpExpressApp();
    const listener = app.listen(0);
    const base = `http://127.0.0.1:${(listener.address() as AddressInfo).port}`;
    const resourceUrl = new URL(`${base}/mcp`);
    const auth = await setupAuth(app, { issuer, resourceUrl });
    app.post("/mcp", auth, (req, res) => {
      res.json(signedInUser(req.auth));
    });

    const sign = (aud: string) =>
      new SignJWT({ email: "ana@example.com", ws: "ws_1", role: "owner", plan: "selfhost" })
        .setProtectedHeader({ alg: "RS256", kid: "k1" })
        .setIssuer(issuer)
        .setAudience(aud)
        .setSubject("user_1")
        .setExpirationTime("5m")
        .sign(privateKey);

    try {
      const none = await fetch(resourceUrl, { method: "POST" });
      expect(none.status).toBe(401);
      expect(none.headers.get("www-authenticate")).toContain("resource_metadata=");

      const meta = await (await fetch(`${base}/.well-known/oauth-protected-resource/mcp`)).json();
      expect(meta.authorization_servers).toEqual([issuer]);

      const wrongAudience = await fetch(resourceUrl, { method: "POST", headers: { authorization: `Bearer ${await sign("https://elsewhere/mcp")}` } });
      expect(wrongAudience.status).toBe(401);

      const good = await fetch(resourceUrl, { method: "POST", headers: { authorization: `Bearer ${await sign(resourceUrl.href)}` } });
      expect(good.status).toBe(200);
      expect(await good.json()).toMatchObject({ sub: "user_1", email: "ana@example.com", ws: "ws_1", plan: "selfhost" });
    } finally {
      listener.close();
      idpServer.close();
    }
  });
});

describe("token exchange", () => {
  it("trades the person's token once and reuses it", async () => {
    const { TokenExchange } = await import("../src/auth.js");
    const calls: unknown[] = [];
    const core = createMcpExpressApp();
    core.post("/id/internal/exchange", (req, res) => {
      calls.push({ secret: req.headers["x-dada-internal-secret"], body: req.body });
      res.json({ access_token: "as-token", expires_in: 600 });
    });
    const server = core.listen(0);
    try {
      const ex = new TokenExchange({ issuer: `http://127.0.0.1:${(server.address() as AddressInfo).port}/id`, secret: "s3" });
      expect(await ex.forArtifactServer("person")).toBe("as-token");
      expect(await ex.forArtifactServer("person")).toBe("as-token");
      expect(calls).toEqual([{ secret: "s3", body: { token: "person" } }]);
    } finally {
      server.close();
    }
  });
});
