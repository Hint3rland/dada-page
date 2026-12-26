import { randomBytes } from "node:crypto";
import { parse as parseForm } from "node:querystring";
import type Koa from "koa";
import { exportJWK, generateKeyPair, type JWK } from "jose";
import Provider, { errors, type Adapter, type AdapterPayload, type Configuration } from "oidc-provider";
import type { Config } from "./config.ts";
import type { Store } from "./db.ts";
import { tr } from "./lang/index.ts";

/** The first-party client artifact-server uses for browser sign-in (public client, PKCE). */
export const ARTIFACT_SERVER_CLIENT_ID = "artifact-server";
/** Scope that MCP clients (Claude, ChatGPT) ask for. */
export const MCP_SCOPE = "mcp";

/** Stores oidc-provider records (sessions, grants, codes, registered clients) in core's SQLite file. */
function sqliteAdapter(store: Store) {
  return class SqliteAdapter implements Adapter {
    constructor(private readonly model: string) {}

    async upsert(id: string, payload: AdapterPayload, expiresIn: number): Promise<void> {
      const expiresAt = expiresIn ? Date.now() + expiresIn * 1000 : null;
      store.db
        .prepare(
          `INSERT INTO oidc_store (model, id, payload, grant_id, user_code, uid, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(model, id) DO UPDATE SET payload = excluded.payload, grant_id = excluded.grant_id,
           user_code = excluded.user_code, uid = excluded.uid, expires_at = excluded.expires_at`,
        )
        .run(this.model, id, JSON.stringify(payload), payload.grantId ?? null, payload.userCode ?? null, payload.uid ?? null, expiresAt);
    }

    private read(where: string, value: string): AdapterPayload | undefined {
      const row = store.db.prepare(`SELECT payload, expires_at FROM oidc_store WHERE model = ? AND ${where} = ?`).get(this.model, value) as
        | { payload: string; expires_at: number | null }
        | undefined;
      if (!row) return undefined;
      if (row.expires_at && row.expires_at < Date.now()) return undefined;
      return JSON.parse(row.payload) as AdapterPayload;
    }

    async find(id: string) {
      return this.read("id", id);
    }
    async findByUserCode(userCode: string) {
      return this.read("user_code", userCode);
    }
    async findByUid(uid: string) {
      return this.read("uid", uid);
    }
    async consume(id: string): Promise<void> {
      const found = this.read("id", id);
      if (!found) return;
      found.consumed = Math.floor(Date.now() / 1000);
      store.db.prepare("UPDATE oidc_store SET payload = ? WHERE model = ? AND id = ?").run(JSON.stringify(found), this.model, id);
    }
    async destroy(id: string): Promise<void> {
      store.db.prepare("DELETE FROM oidc_store WHERE model = ? AND id = ?").run(this.model, id);
    }
    async revokeByGrantId(grantId: string): Promise<void> {
      store.db.prepare("DELETE FROM oidc_store WHERE grant_id = ?").run(grantId);
    }
  };
}

/** Signing keys and cookie keys are made on first start and kept in the database. */
async function loadKeys(store: Store): Promise<{ jwks: { keys: JWK[] }; cookieKeys: string[] }> {
  let jwks = store.getSetting("oidc.jwks");
  if (!jwks) {
    const { privateKey } = await generateKeyPair("RS256", { extractable: true });
    const jwk = await exportJWK(privateKey);
    jwk.kid = `k${Date.now().toString(36)}`;
    jwk.alg = "RS256";
    jwk.use = "sig";
    jwks = JSON.stringify({ keys: [jwk] });
    store.setSetting("oidc.jwks", jwks);
  }
  let cookieKeys = store.getSetting("oidc.cookie_keys");
  if (!cookieKeys) {
    cookieKeys = JSON.stringify([randomBytes(32).toString("base64url")]);
    store.setSetting("oidc.cookie_keys", cookieKeys);
  }
  return { jwks: JSON.parse(jwks), cookieKeys: JSON.parse(cookieKeys) };
}

/** The resource servers core issues JWT access tokens for. */
export function resourceServers(config: Config): Record<string, { scope: string }> {
  const servers: Record<string, { scope: string }> = {
    // artifact-server's own MCP endpoint checks aud = <origin>/mcp.
    [`${config.publicUrl}/mcp`]: { scope: `openid email profile offline_access ${MCP_SCOPE}` },
  };
  if (config.connectorResource) servers[config.connectorResource] = { scope: `openid email profile offline_access ${MCP_SCOPE}` };
  return servers;
}

export async function createProvider(config: Config, store: Store): Promise<Provider> {
  const { jwks, cookieKeys } = await loadKeys(store);
  const servers = resourceServers(config);

  const claimsFor = (accountId: string) => {
    const user = store.userById(accountId);
    if (!user) return undefined;
    const memberships = store.membershipsOf(user.id);
    const first = memberships[0];
    return {
      accountId: user.id,
      async claims() {
        return {
          sub: user.id,
          email: user.email,
          email_verified: true,
          name: user.name,
          ...(first ? { ws: first.workspace_id, role: first.role } : {}),
        };
      },
    };
  };

  const configuration: Configuration = {
    adapter: sqliteAdapter(store),
    jwks,
    cookies: { keys: cookieKeys },
    clients: [
      {
        client_id: ARTIFACT_SERVER_CLIENT_ID,
        client_name: "Dada Page library",
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        redirect_uris: [`${config.publicUrl}/auth/callback`, ...config.devRedirects],
      },
    ],
    pkce: { required: () => true },
    claims: {
      openid: ["sub"],
      email: ["email", "email_verified"],
      profile: ["name"],
    },
    scopes: ["openid", "email", "profile", "offline_access", MCP_SCOPE],
    // artifact-server reads email and name from the ID token, not from userinfo.
    conformIdTokenClaims: false,
    findAccount: async (_ctx, sub) => claimsFor(sub),
    features: {
      devInteractions: { enabled: false },
      // Claude and ChatGPT register themselves (RFC 7591). Kept for agents that do not use metadata documents yet:
      // MCP 2026-07-28 deprecates it in favour of the documents below.
      registration: { enabled: true },
      // Client ID Metadata Documents (MCP 2026-07-28's way): the agent's client_id is an https address
      // (e.g. https://claude.ai/oauth/mcp-client.json) that describes it. core fetches it at sign-in.
      // oidc-provider guards the fetch: https only, no redirects, 2.5 s, 5 kB, and the connection is cut
      // when the name leads to a private, loopback or link-local address (checked on the socket, so a
      // DNS answer that changes between lookups cannot get around it).
      clientIdMetadataDocument: {
        enabled: config.cimd?.enabled ?? true,
        ack: "draft-03",
        allowFetch: async (_ctx, clientId) => cimdFetchAllowed(config, clientId),
        // Public clients only (PKCE, no secret, no key to fetch elsewhere).
        allowClient: async (_ctx, client) => client.clientAuthMethod === "none" && !client.jwksUri,
        cacheDuration: { min: 300, max: 86400 },
      },
      revocation: { enabled: true },
      resourceIndicators: {
        enabled: true,
        defaultResource: async (_ctx, client, oneOf) => {
          if (oneOf) return oneOf;
          // Third-party agents get a token for the connector unless they name a resource.
          return client.clientId === ARTIFACT_SERVER_CLIENT_ID ? undefined : (config.connectorResource ?? undefined);
        },
        useGrantedResource: async () => true,
        getResourceServerInfo: async (_ctx, resourceIndicator) => {
          const server = servers[resourceIndicator];
          if (!server) throw new errors.InvalidTarget();
          return {
            scope: server.scope,
            audience: resourceIndicator,
            accessTokenTTL: 60 * 60,
            accessTokenFormat: "jwt",
            jwt: { sign: { alg: "RS256" } },
          };
        },
      },
    },
    extraTokenClaims: async (ctx, token) => {
      if (!("accountId" in token) || !token.accountId) return undefined;
      const account = claimsFor(token.accountId as string);
      if (!account) return undefined;
      const { email, email_verified, name, ws, role } = (await account.claims()) as Record<string, unknown>;
      const workspace = typeof ws === "string" ? store.workspace(ws) : null;
      const clientId = "clientId" in token ? (token.clientId as string | undefined) : undefined;
      const agent =
        workspace && clientId && clientId !== ARTIFACT_SERVER_CLIENT_ID
          ? agentForToken(store, workspace.id, token.accountId as string, clientId, (ctx?.oidc?.client?.clientName as string | undefined) ?? tr("Agent"))
          : null;
      // RFC 8693 "act": the person stays the subject, the agent is who acts.
      const act = agent ? { act: { sub: agent.id, name: agent.name, kind: agent.kind }, agent_id: agent.id } : {};
      return { email, email_verified, name, ws, role, plan: workspace?.plan, ...act };
    },
    loadExistingGrant: async (ctx) => {
      // First-party client: no consent screen.
      const client = ctx.oidc.client;
      const session = ctx.oidc.session;
      if (!client || !session?.accountId) return undefined;
      const grantId = ctx.oidc.result?.consent?.grantId || session.grantIdFor(client.clientId);
      if (grantId) return ctx.oidc.provider.Grant.find(grantId);
      if (client.clientId !== ARTIFACT_SERVER_CLIENT_ID) return undefined;
      const grant = new ctx.oidc.provider.Grant({ clientId: client.clientId, accountId: session.accountId });
      grant.addOIDCScope("openid email profile offline_access");
      grant.addResourceScope(`${config.publicUrl}/mcp`, `openid email profile offline_access ${MCP_SCOPE}`);
      await grant.save();
      return grant;
    },
    // Agents (Claude, ChatGPT, Codex…) stay signed in: they rarely ask for offline_access, and without a
    // refresh token their session ended every hour and they had to reconnect (and came back as a new agent).
    issueRefreshToken: async (_ctx, client, code) =>
      client.grantTypeAllowed("refresh_token") &&
      (code.scopes.has("offline_access") || client.applicationType === "web" || client.clientId !== ARTIFACT_SERVER_CLIENT_ID),
    // Public clients (Codex and other command-line agents) would get a new refresh token on every refresh.
    // When two of their windows refresh at the same time, the second one shows the old token, the server
    // takes it for a stolen token and cuts the whole connection: the person had to sign in again every
    // 20-30 minutes. Agents keep one refresh token instead, renewed only near the end of its 30 days.
    rotateRefreshToken: (ctx) => {
      const { RefreshToken: refreshToken, Client: client } = ctx.oidc.entities;
      if (!refreshToken || !client) return false;
      if (client.clientId === ARTIFACT_SERVER_CLIENT_ID && client.clientAuthMethod === "none" && !refreshToken.isSenderConstrained()) return true;
      return refreshToken.ttlPercentagePassed() >= 70;
    },
    interactions: {
      url: (_ctx, interaction) => `/id/interaction/${interaction.uid}`,
    },
    ttl: {
      AccessToken: 60 * 60,
      AuthorizationCode: 60,
      IdToken: 60 * 60,
      Interaction: 60 * 60,
      Session: 30 * 24 * 60 * 60,
      Grant: 365 * 24 * 60 * 60,
      RefreshToken: 30 * 24 * 60 * 60,
    },
    clientBasedCORS: () => true,
    // Nothing core fetches for a client may be big (the metadata document's own limit is 5 kB).
    fetchResponseBodyLimits: { "client_id metadata document": 5 * 1024, jwks_uri: 64 * 1024, sector_identifier_uri: 64 * 1024 },
    // A client that registers without naming its grants can still refresh its token.
    clientDefaults: {
      grant_types: ["authorization_code", "refresh_token"],
      id_token_signed_response_alg: "RS256",
      response_types: ["code"],
      token_endpoint_auth_method: "client_secret_basic",
    },
    renderError: async (ctx, out) => {
      ctx.type = "html";
      ctx.body = tr`<!doctype html><meta charset="utf-8"><title>Erreur</title><body style="font-family:system-ui;padding:40px"><h1>Connexion impossible</h1><p>${escapeHtml(String(out.error_description ?? out.error))}</p></body>`;
    },
  };

  const provider = new Provider(config.issuer, configuration);
  provider.proxy = true;
  provider.use(keepRefreshWithOfflineAccess);
  // A failed token request is why an agent asks to sign in again: keep a trace in the server log.
  provider.on("grant.error", (ctx, error) => {
    const e = error as { error?: string; error_description?: string; message?: string };
    console.warn(`[oidc] ${ctx.oidc?.params?.grant_type ?? "grant"} refused for ${ctx.oidc?.client?.clientName ?? ctx.oidc?.client?.clientId ?? "?"}: ${e.error ?? ""} ${e.error_description ?? e.message ?? ""}`);
  });
  provider.on("grant.revoked", (ctx, grantId) => console.warn(`[oidc] connection cut for ${ctx.oidc?.client?.clientName ?? "?"} (grant ${grantId})`));
  return provider;
}

/** At most this many metadata documents fetched per minute, whoever asks: an address in a sign-in link cannot make core fetch at will. */
const CIMD_FETCHES_PER_MINUTE = 30;
let cimdWindow = { start: 0, count: 0 };

/** Whether core may fetch this client's metadata document: not its own address, a host the owner allows, and not too often. */
export function cimdFetchAllowed(config: Pick<Config, "issuer" | "publicUrl" | "cimd">, clientId: string, now = Date.now()): boolean {
  let host: string;
  try {
    const url = new URL(clientId);
    if (url.protocol !== "https:") return false;
    host = url.hostname.toLowerCase();
  } catch {
    return false;
  }
  const own = [config.issuer, config.publicUrl].map((u) => {
    try {
      return new URL(u).hostname.toLowerCase();
    } catch {
      return "";
    }
  });
  if (own.includes(host)) return false;
  const allowed = config.cimd?.hosts ?? [];
  if (allowed.length && !allowed.some((h) => host === h || (h.startsWith("*.") && host.endsWith(h.slice(1))))) return false;
  if (now - cimdWindow.start > 60_000) cimdWindow = { start: now, count: 0 };
  if (cimdWindow.count >= CIMD_FETCHES_PER_MINUTE) return false;
  cimdWindow.count += 1;
  return true;
}

/**
 * Codex asks for "offline_access" when it signs in, without prompt=consent. oidc-provider then drops that
 * scope, so the refresh token does not carry it. But Codex asks for it again when it renews, and the server
 * refused ("refresh token missing requested scope"): Codex opened a new sign-in in the browser every hour.
 * A renewal never needs to ask for offline_access (the person is already signed in for good), so we take it
 * out of the request before oidc-provider reads it.
 */
async function keepRefreshWithOfflineAccess(ctx: Koa.Context, next: Koa.Next) {
  if (ctx.method !== "POST" || !ctx.path.endsWith("/token") || !ctx.is("application/x-www-form-urlencoded") || !ctx.req.readable) return next();
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of ctx.req) {
    size += (chunk as Buffer).length;
    if (size > 56 * 1024) {
      ctx.status = 413;
      ctx.body = { error: "invalid_request", error_description: "request entity too large" };
      return;
    }
    chunks.push(chunk as Buffer);
  }
  const params = parseForm(Buffer.concat(chunks).toString("utf8"));
  const scope = params.scope;
  if (params.grant_type === "refresh_token" && typeof scope === "string" && scope.split(" ").includes("offline_access")) {
    const rest = scope.split(" ").filter((s) => s && s !== "offline_access");
    if (rest.length) params.scope = rest.join(" ");
    else delete params.scope;
  }
  // The body is read now: oidc-provider takes it from req.body instead.
  (ctx.req as unknown as { body: typeof params }).body = params;
  return next();
}

/**
 * The agent behind a token. A connection made before agents existed gets its agent on its next token.
 * A cut agent gets none (its grants were removed when it was cut, so this is only a safety net).
 */
function agentForToken(store: Store, workspaceId: string, accountId: string, clientId: string, clientName: string) {
  const known = store.agentFor(workspaceId, accountId, clientId, true);
  if (known) return known.status === "active" ? known : null;
  return store.ensureAgent(workspaceId, accountId, clientId, clientName);
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}
