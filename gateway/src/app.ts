import express, { type Request, type Response } from "express";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { Readable } from "node:stream";
import { authorizeUrl, discover, exchangeCode, pkce, refresh, register, type OrgServer } from "./org.ts";
import { page } from "./pages.ts";
import { newSecret, type Client, type Grant, type Store } from "./store.ts";

/**
 * The front door: one connector address (https://mcp.dadapage.com/mcp) for agent directories.
 *
 * To the agent, the door is an OAuth server and an MCP server. To each organisation, the door is
 * just another agent: it registers there under the agent's name, the person signs in and agrees
 * there, and the organisation's own rules apply. Then every MCP request is passed through to the
 * organisation's connector with the organisation's token. The door keeps no content and logs no
 * request body: it only keeps who may pass, and to which organisation (tokens encrypted).
 */

export interface GatewayConfig {
  /** The door's own address, e.g. https://mcp.dadapage.com */
  publicUrl: string;
  /**
   * Turns what the person typed ("studio", "studio.dadapage.com", a full address) into an
   * organisation's origin, or null when the door does not serve it.
   */
  resolveOrg: (input: string) => string | null;
  /** Where people create an organisation when they have none. */
  signupUrl: string;
  /** The token OpenAI asks to find at /.well-known/openai-apps-challenge to prove the domain is ours. */
  openaiChallenge?: string;
}

const ACCESS_TTL = 60 * 60_000;
const REFRESH_TTL = 30 * 86400_000;

/** Organisations on one domain: <slug>.dadapage.com, minus the domain's own services. Extra origins (self-hosted) on request. */
export function orgResolver(domain: string, extraOrigins: string[] = []): (input: string) => string | null {
  const reserved = new Set(["app", "mcp", "www", "api", "id", "docs", "mail", "status", "admin"]);
  const extras = new Set(extraOrigins.map((o) => o.replace(/\/$/, "")));
  return (input) => {
    let text = input.trim().toLowerCase();
    if (!text) return null;
    if (!text.includes("://")) text = text.includes(".") ? `https://${text}` : `https://${text}.${domain}`;
    let url: URL;
    try {
      url = new URL(text);
    } catch {
      return null;
    }
    if (url.username || url.password || url.port) return null;
    if (extras.has(url.origin)) return url.origin;
    if (url.protocol !== "https:") return null;
    const suffix = `.${domain}`;
    if (!url.hostname.endsWith(suffix)) return null;
    const slug = url.hostname.slice(0, -suffix.length);
    if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(slug) || reserved.has(slug)) return null;
    return url.origin;
  };
}

function okRedirect(uri: string): boolean {
  try {
    const u = new URL(uri);
    if (u.hash) return false;
    if (u.protocol === "https:") return true;
    // Agents that run on the person's computer (Claude Code, Hermes) listen on localhost.
    return u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  } catch {
    return false;
  }
}

function lang(req: Request): "fr" | "en" {
  return /^fr\b/i.test(req.get("accept-language") ?? "fr") ? "fr" : "en";
}

function oauthError(res: Response, status: number, error: string, description: string) {
  res.status(status).json({ error, error_description: description });
}

export function createGateway(store: Store, config: GatewayConfig) {
  const base = config.publicUrl.replace(/\/$/, "");
  const resource = `${base}/mcp`;
  const callback = `${base}/callback`;
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);

  // ── Discovery ────────────────────────────────────────────────────────────
  const asMetadata = {
    issuer: base,
    authorization_endpoint: `${base}/authorize`,
    token_endpoint: `${base}/token`,
    registration_endpoint: `${base}/register`,
    revocation_endpoint: `${base}/revoke`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    scopes_supported: ["mcp"],
    client_id_metadata_document_supported: true,
    service_documentation: "https://dadapage.com/docs/",
  };
  const prMetadata = {
    resource,
    authorization_servers: [base],
    scopes_supported: ["mcp"],
    bearer_methods_supported: ["header"],
    resource_name: "Dada Page",
    resource_documentation: "https://dadapage.com/docs/",
  };
  app.get(["/.well-known/oauth-authorization-server", "/.well-known/openid-configuration"], (_req, res) => {
    res.json(asMetadata);
  });
  app.get(["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"], (_req, res) => {
    res.json(prMetadata);
  });
  app.get("/.well-known/openai-apps-challenge", (_req, res) => {
    if (!config.openaiChallenge) return res.status(404).end();
    res.type("text/plain").send(config.openaiChallenge);
  });
  app.get("/healthz", (_req, res) => {
    res.json({ ok: true });
  });
  app.get("/", (req, res) => {
    res.type("html").send(page(lang(req), "home", { base }));
  });

  // ── Registration (RFC 7591) and client metadata documents ───────────────
  app.post("/register", express.json({ limit: "32kb" }), (req, res) => {
    const body = (req.body ?? {}) as { redirect_uris?: unknown; client_name?: unknown };
    const uris = Array.isArray(body.redirect_uris) ? body.redirect_uris.filter((u): u is string => typeof u === "string") : [];
    if (!uris.length || uris.length > 10 || !uris.every(okRedirect)) {
      return oauthError(res, 400, "invalid_redirect_uri", "Give https redirect addresses (or http on localhost).");
    }
    const name = typeof body.client_name === "string" && body.client_name.trim() ? body.client_name.trim().slice(0, 80) : "Agent";
    const client: Client = { client_id: `dpg_${newSecret(18)}`, client_name: name, redirect_uris: uris };
    store.addClient(client);
    res.status(201).json({
      client_id: client.client_id,
      client_name: client.client_name,
      redirect_uris: client.redirect_uris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      client_id_issued_at: Math.floor(Date.now() / 1000),
    });
  });

  /** A registered client, or one described by its own metadata document (client_id is an https address). */
  async function findClient(clientId: string): Promise<Client | null> {
    const known = store.client(clientId);
    if (known) return known;
    if (!clientId.startsWith("https://")) return null;
    try {
      const res = await fetch(clientId, { headers: { accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(5000) });
      if (!res.ok) return null;
      const text = await res.text();
      if (text.length > 64_000) return null;
      const doc = JSON.parse(text) as { client_id?: string; client_name?: string; redirect_uris?: unknown };
      const uris = Array.isArray(doc.redirect_uris) ? doc.redirect_uris.filter((u): u is string => typeof u === "string") : [];
      if (doc.client_id !== clientId || !uris.length || !uris.every(okRedirect)) return null;
      // Not stored: the document is read again at each sign-in, so its owner stays in charge of it.
      return { client_id: clientId, client_name: (doc.client_name ?? new URL(clientId).hostname).slice(0, 80), redirect_uris: uris };
    } catch {
      return null;
    }
  }

  // ── Sign-in: the agent sends the person here ────────────────────────────
  app.get("/authorize", async (req, res) => {
    const q = req.query as Record<string, string | undefined>;
    const client = q.client_id ? await findClient(q.client_id) : null;
    if (!client || !q.redirect_uri || !client.redirect_uris.includes(q.redirect_uri)) {
      return res.status(400).type("html").send(page(lang(req), "error", { message: "unknown_client" }));
    }
    const back = new URL(q.redirect_uri);
    const fail = (error: string) => {
      back.searchParams.set("error", error);
      if (q.state) back.searchParams.set("state", q.state);
      res.redirect(back.toString());
    };
    if (q.response_type !== "code") return fail("unsupported_response_type");
    if (!q.code_challenge || q.code_challenge_method !== "S256") return fail("invalid_request");
    if (q.resource && q.resource.replace(/\/$/, "") !== resource) return fail("invalid_target");
    const id = randomUUID();
    store.savePending({
      id,
      client_id: client.client_id,
      redirect_uri: q.redirect_uri,
      state: q.state ?? null,
      code_challenge: q.code_challenge,
      scope: q.scope ?? null,
      org: null,
      org_verifier: null,
      created_at: Date.now(),
    });
    res.type("html").send(page(lang(req), "choose", { id, agent: client.client_name, last: req.get("cookie")?.match(/(?:^|;\s*)dpg_org=([^;]+)/)?.[1], signup: config.signupUrl }));
  });

  // The person typed their organisation: off to its own sign-in.
  app.post("/authorize/org", express.urlencoded({ extended: false, limit: "8kb" }), async (req, res) => {
    const id = String(req.body?.id ?? "");
    const pending = store.pending(id);
    const l = lang(req);
    if (!pending) return res.status(400).type("html").send(page(l, "error", { message: "expired" }));
    const client = await findClient(pending.client_id);
    if (!client) return res.status(400).type("html").send(page(l, "error", { message: "unknown_client" }));
    const typed = String(req.body?.org ?? "");
    const origin = config.resolveOrg(typed);
    const again = (message: string) =>
      res.status(400).type("html").send(page(l, "choose", { id, agent: client.client_name, last: typed, signup: config.signupUrl, message }));
    if (!origin) return again("not_ours");
    let server: OrgServer;
    try {
      server = await discover(origin);
    } catch {
      return again("unreachable");
    }
    try {
      let orgClient = store.orgClient(origin, client.client_id);
      if (!orgClient) {
        orgClient = await register(server, client.client_name, callback);
        store.saveOrgClient(client.client_id, orgClient);
      }
      const { verifier, challenge } = pkce();
      store.savePending({ ...pending, org: origin, org_verifier: verifier });
      res.setHeader("set-cookie", `dpg_org=${encodeURIComponent(new URL(origin).hostname)}; Path=/; Max-Age=31536000; HttpOnly; Secure; SameSite=Lax`);
      res.redirect(authorizeUrl(server, orgClient, callback, id, challenge));
    } catch {
      return again("unreachable");
    }
  });

  // Back from the organisation: keep its tokens (encrypted), give the agent a code.
  app.get("/callback", async (req, res) => {
    const q = req.query as Record<string, string | undefined>;
    const l = lang(req);
    const pending = q.state ? store.pending(q.state) : null;
    if (!pending || !pending.org || !pending.org_verifier) return res.status(400).type("html").send(page(l, "error", { message: "expired" }));
    const back = new URL(pending.redirect_uri);
    if (pending.state) back.searchParams.set("state", pending.state);
    if (q.error || !q.code) {
      store.dropPending(pending.id);
      back.searchParams.set("error", q.error === "access_denied" ? "access_denied" : "server_error");
      return res.redirect(back.toString());
    }
    try {
      const server = await discover(pending.org);
      const orgClient = store.orgClient(pending.org, pending.client_id);
      if (!orgClient) throw new Error("no registration");
      const tokens = await exchangeCode(server, orgClient, q.code, pending.org_verifier, callback);
      const grant: Grant = {
        id: randomUUID(),
        client_id: pending.client_id,
        org: pending.org,
        resource: server.resource,
        token_endpoint: server.token_endpoint,
        org_client_id: orgClient.client_id,
        ...tokens,
      };
      store.saveGrant(grant);
      const code = newSecret();
      store.saveCode(code, pending.id, grant.id);
      back.searchParams.set("code", code);
      back.searchParams.set("iss", base);
      res.redirect(back.toString());
    } catch {
      store.dropPending(pending.id);
      back.searchParams.set("error", "server_error");
      res.redirect(back.toString());
    }
  });

  // ── Tokens ───────────────────────────────────────────────────────────────
  function issue(res: Response, grantId: string) {
    const access = newSecret();
    const refreshToken = newSecret();
    store.saveToken(access, "access", grantId, Date.now() + ACCESS_TTL);
    store.saveToken(refreshToken, "refresh", grantId, Date.now() + REFRESH_TTL);
    res.set("cache-control", "no-store").json({
      access_token: access,
      token_type: "Bearer",
      expires_in: ACCESS_TTL / 1000,
      refresh_token: refreshToken,
      scope: "mcp",
    });
  }

  app.post("/token", express.urlencoded({ extended: false, limit: "16kb" }), express.json({ limit: "16kb" }), async (req, res) => {
    const b = (req.body ?? {}) as Record<string, string | undefined>;
    if (b.grant_type === "authorization_code") {
      const taken = b.code ? store.takeCode(b.code) : null;
      const pending = taken ? store.pending(taken.pending_id) : null;
      if (!taken || !pending) return oauthError(res, 400, "invalid_grant", "This code is unknown, used or expired.");
      store.dropPending(pending.id);
      const verifierOk =
        !!b.code_verifier &&
        safeEqual(createHash("sha256").update(b.code_verifier).digest("base64url"), pending.code_challenge);
      if (b.client_id !== pending.client_id || b.redirect_uri !== pending.redirect_uri || !verifierOk) {
        store.dropGrant(taken.grant_id);
        return oauthError(res, 400, "invalid_grant", "The code does not match this client, address or verifier.");
      }
      return issue(res, taken.grant_id);
    }
    if (b.grant_type === "refresh_token") {
      const grantId = b.refresh_token ? store.token(b.refresh_token, "refresh") : null;
      const grant = grantId ? store.grant(grantId) : null;
      if (!grantId || !grant || (b.client_id && b.client_id !== grant.client_id)) {
        return oauthError(res, 400, "invalid_grant", "This refresh token is unknown or expired.");
      }
      store.dropToken(b.refresh_token!);
      return issue(res, grantId);
    }
    return oauthError(res, 400, "unsupported_grant_type", "Use authorization_code or refresh_token.");
  });

  app.post("/revoke", express.urlencoded({ extended: false, limit: "8kb" }), (req, res) => {
    const token = String(req.body?.token ?? "");
    const grantId = store.token(token, "access") ?? store.token(token, "refresh");
    if (grantId) store.dropGrant(grantId);
    res.status(200).end();
  });

  // ── MCP: passed through to the organisation ─────────────────────────────
  const challenge = `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`;

  async function orgToken(grant: Grant): Promise<string | null> {
    if (grant.expires_at > Date.now() + 60_000) return grant.access_token;
    if (!grant.refresh_token) return null;
    const orgClient = store.orgClient(grant.org, grant.client_id);
    if (!orgClient) return null;
    try {
      const fresh = await refresh(grant.token_endpoint, orgClient, grant.refresh_token, grant.resource);
      const next = { ...grant, ...fresh, refresh_token: fresh.refresh_token ?? grant.refresh_token };
      store.saveGrant(next);
      return next.access_token;
    } catch {
      return null;
    }
  }

  const passHeaders = ["content-type", "accept", "mcp-session-id", "mcp-protocol-version", "last-event-id"];
  const backHeaders = ["content-type", "mcp-session-id", "mcp-protocol-version", "cache-control"];

  app.all("/mcp", express.raw({ type: () => true, limit: "60mb" }), async (req, res) => {
    const bearer = req.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
    const grantId = bearer ? store.token(bearer, "access") : null;
    const grant = grantId ? store.grant(grantId) : null;
    if (!grant) {
      res.set("www-authenticate", challenge);
      return oauthError(res, 401, "invalid_token", "Sign in to Dada Page again.");
    }
    const token = await orgToken(grant);
    if (!token) {
      store.dropGrant(grant.id);
      res.set("www-authenticate", challenge);
      return oauthError(res, 401, "invalid_token", "The organisation ended this sign-in. Sign in again.");
    }
    const headers: Record<string, string> = { authorization: `Bearer ${token}` };
    for (const h of passHeaders) {
      const v = req.get(h);
      if (v) headers[h] = v;
    }
    const controller = new AbortController();
    res.on("close", () => controller.abort());
    let upstream: globalThis.Response;
    try {
      upstream = await fetch(grant.resource, {
        method: req.method,
        headers,
        body: ["GET", "HEAD", "DELETE"].includes(req.method) || !Buffer.isBuffer(req.body) || !req.body.length ? undefined : new Uint8Array(req.body),
        redirect: "error",
        signal: controller.signal,
      });
    } catch {
      if (!res.headersSent) oauthError(res, 502, "server_error", "The organisation's Dada Page does not answer. Try again in a moment.");
      return;
    }
    if (upstream.status === 401) {
      // The organisation cut this agent or the person's access: start over.
      store.dropGrant(grant.id);
      res.set("www-authenticate", challenge);
      return oauthError(res, 401, "invalid_token", "The organisation ended this sign-in. Sign in again.");
    }
    res.status(upstream.status);
    for (const h of backHeaders) {
      const v = upstream.headers.get(h);
      if (v) res.set(h, v);
    }
    if (!upstream.body) return res.end();
    Readable.fromWeb(upstream.body as never)
      .on("error", () => res.destroy())
      .pipe(res);
  });

  return app;
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
