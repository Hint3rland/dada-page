import { getOAuthProtectedResourceMetadataUrl, mcpAuthMetadataRouter, requireBearerAuth } from "@modelcontextprotocol/express";
import { OAuthError, OAuthErrorCode, type AuthInfo, type OAuthTokenVerifier } from "@modelcontextprotocol/server";
import type { Express, RequestHandler } from "express";
import { ArtifactServerClient, type ArtifactServerConfig } from "./artifact-server.js";
import { createRemoteJWKSet, jwtVerify } from "jose";

/**
 * Sign-in for the connector, as an OAuth protected resource (the MCP authorization spec).
 * The Dada Page core service is the authorization server: Claude and ChatGPT register
 * with it, the person signs in there, and every MCP request carries its access token
 * (a JWT signed by core). The connector checks the signature, issuer and audience.
 *
 * Off when OAUTH_ISSUER is not set (a laptop, or a server protected by CONNECTOR_SECRET).
 */

export interface SignedIn {
  sub: string;
  email?: string;
  name?: string;
  /** Workspace (organisation) id. */
  ws?: string;
  role?: string;
  plan?: string;
  /** The agent acting for the person (token `act.name`), e.g. "Juliette". */
  agent?: string;
  /** That agent's id (agt_…), for its avatar. */
  agentId?: string;
}

/**
 * Permanent agent keys (dada_ak_…, made in core's Agents page): traded with core for the same access
 * token a sign-in gives, kept until a minute before it expires. Agents that cannot sign in by
 * themselves, or should never have to, use one in their Authorization header.
 */
class AgentKeys {
  private cache = new Map<string, { token: string; until: number }>();
  constructor(private readonly options: { coreUrl: string; secret: string }) {}
  async trade(key: string): Promise<string> {
    const hit = this.cache.get(key);
    if (hit && hit.until > Date.now()) return hit.token;
    const res = await fetch(`${this.options.coreUrl.replace(/\/$/, "")}/internal/agent-key`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-dada-internal-secret": this.options.secret },
      body: JSON.stringify({ key }),
    });
    if (!res.ok) {
      this.cache.delete(key);
      throw new Error(res.status === 401 ? "This agent key was deleted or its agent was cut." : `Agent key refused (${res.status}).`);
    }
    const body = (await res.json()) as { access_token: string; expires_in?: number };
    if (this.cache.size > 1000) this.cache.clear();
    // Re-checked every few minutes, so a deleted key stops quickly even inside the connector.
    this.cache.set(key, { token: body.access_token, until: Date.now() + Math.min(5 * 60, Math.max(0, (body.expires_in ?? 600) - 60)) * 1000 });
    return body.access_token;
  }
}

export async function setupAuth(
  app: Express,
  options: { issuer: string; resourceUrl: URL; keys?: { coreUrl: string; secret: string } },
): Promise<RequestHandler> {
  const agentKeys = options.keys ? new AgentKeys(options.keys) : null;
  const issuer = options.issuer.replace(/\/$/, "");
  const res = await fetch(`${issuer}/.well-known/openid-configuration`);
  if (!res.ok) throw new Error(`Cannot read the sign-in server's settings at ${issuer} (${res.status}).`);
  const metadata = (await res.json()) as { issuer: string; jwks_uri: string } & Record<string, unknown>;
  const jwks = createRemoteJWKSet(new URL(metadata.jwks_uri));

  const verifier: OAuthTokenVerifier = {
    async verifyAccessToken(given: string): Promise<AuthInfo> {
      try {
        // A permanent key becomes a normal access token here: everything after works the same.
        const token = given.startsWith("dada_ak_") && agentKeys ? await agentKeys.trade(given) : given;
        const { payload } = await jwtVerify(token, jwks, { issuer: metadata.issuer, audience: options.resourceUrl.href });
        const user: SignedIn = {
          sub: String(payload.sub),
          email: payload.email as string | undefined,
          name: payload.name as string | undefined,
          ws: payload.ws as string | undefined,
          role: payload.role as string | undefined,
          plan: payload.plan as string | undefined,
          agent: typeof (payload.act as { name?: unknown } | undefined)?.name === "string" ? String((payload.act as { name: string }).name) : undefined,
          agentId: typeof payload.agent_id === "string" ? payload.agent_id : undefined,
        };
        return {
          token,
          clientId: String(payload.client_id ?? payload.azp ?? ""),
          scopes: typeof payload.scope === "string" ? payload.scope.split(" ").filter(Boolean) : [],
          expiresAt: payload.exp,
          resource: options.resourceUrl,
          extra: { user },
        };
      } catch (error) {
        throw new OAuthError(OAuthErrorCode.InvalidToken, error instanceof Error ? error.message : "Invalid token");
      }
    },
  };

  app.use(mcpAuthMetadataRouter({ oauthMetadata: metadata as never, resourceServerUrl: options.resourceUrl, resourceName: "Dada Page" } as never));
  return requireBearerAuth({
    verifier,
    expectedResource: options.resourceUrl,
    resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(options.resourceUrl),
  });
}

export function signedInUser(auth: AuthInfo | undefined): SignedIn | undefined {
  return auth?.extra?.user as SignedIn | undefined;
}

/**
 * Trades the person's connector token for a short artifact-server token (core's
 * POST <issuer>/internal/exchange), so artifact-server records the person, not the
 * connector, as the author. Tokens are reused until a minute before they expire.
 */
export class TokenExchange {
  private cache = new Map<string, { token: string; until: number }>();

  constructor(private readonly options: { issuer: string; secret: string }) {}

  async forArtifactServer(personToken: string): Promise<string> {
    const hit = this.cache.get(personToken);
    if (hit && hit.until > Date.now()) return hit.token;
    const res = await fetch(`${this.options.issuer.replace(/\/$/, "")}/internal/exchange`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-dada-internal-secret": this.options.secret },
      body: JSON.stringify({ token: personToken }),
    });
    if (!res.ok) throw new Error(`Token exchange refused (${res.status}).`);
    const body = (await res.json()) as { access_token: string; expires_in?: number };
    const until = Date.now() + Math.max(0, (body.expires_in ?? 600) - 60) * 1000;
    if (this.cache.size > 1000) this.cache.clear();
    this.cache.set(personToken, { token: body.access_token, until });
    return body.access_token;
  }
}

/**
 * artifact-server, as the person behind this token: it shows and changes only what their role allows.
 * When core does not vouch for them (cut agent, left the team), nothing is done in their name nor in the connector's.
 */
export async function clientForPerson(exchange: Pick<TokenExchange, "forArtifactServer">, config: ArtifactServerConfig, personToken: string | undefined): Promise<ArtifactServerClient> {
  try {
    if (!personToken) throw new Error("No sign-in.");
    return new ArtifactServerClient({ ...config, token: await exchange.forArtifactServer(personToken), fileToken: config.token });
  } catch (error) {
    console.warn(`No access to pages: ${error instanceof Error ? error.message : error}`);
    return new ArtifactServerClient({ ...config, token: "", refused: "Your access could not be checked. Try again in a moment, or reconnect Dada Page in your agent." });
  }
}
