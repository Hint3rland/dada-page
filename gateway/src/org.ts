import { createHash } from "node:crypto";
import { newSecret, type OrgClient } from "./store.ts";

/**
 * Talking to one organisation's Dada Page, as any agent would (the MCP authorization spec):
 * find its sign-in server, register the door there once per agent, and trade codes for tokens.
 */

export interface OrgServer {
  /** e.g. https://studio.dadapage.com */
  origin: string;
  /** The organisation's connector, e.g. https://studio.dadapage.com/connect/mcp */
  resource: string;
  authorization_endpoint: string;
  token_endpoint: string;
  registration_endpoint: string;
  scopes: string[];
}

export interface OrgTokens {
  access_token: string;
  refresh_token: string | null;
  expires_at: number;
}

const TIMEOUT = 10_000;

async function getJson(url: string): Promise<Record<string, unknown>> {
  const res = await fetch(url, { headers: { accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(TIMEOUT) });
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  return (await res.json()) as Record<string, unknown>;
}

/** Finds the organisation's connector and its sign-in server. */
export async function discover(origin: string): Promise<OrgServer> {
  const resource = `${origin}/connect/mcp`;
  const pr = await getJson(`${origin}/.well-known/oauth-protected-resource/connect/mcp`);
  const issuer = Array.isArray(pr.authorization_servers) ? String(pr.authorization_servers[0] ?? "") : "";
  if (!issuer.startsWith(origin)) throw new Error("This address is not a Dada Page (its sign-in server is elsewhere).");
  const path = new URL(issuer).pathname.replace(/\/$/, "");
  let meta: Record<string, unknown>;
  try {
    meta = await getJson(`${issuer.replace(/\/$/, "")}/.well-known/openid-configuration`);
  } catch {
    meta = await getJson(`${origin}/.well-known/oauth-authorization-server${path}`);
  }
  const need = ["authorization_endpoint", "token_endpoint", "registration_endpoint"] as const;
  for (const key of need) {
    const value = meta[key];
    if (typeof value !== "string" || !value.startsWith(origin)) throw new Error(`The organisation's sign-in server has no ${key} of its own.`);
  }
  const scopes = Array.isArray(pr.scopes_supported) ? (pr.scopes_supported as string[]) : [];
  return {
    origin,
    resource: typeof pr.resource === "string" ? pr.resource : resource,
    authorization_endpoint: meta.authorization_endpoint as string,
    token_endpoint: meta.token_endpoint as string,
    registration_endpoint: meta.registration_endpoint as string,
    scopes,
  };
}

/** Registers the door in the organisation, under the agent's own name ("Claude", "ChatGPT"…), so the team sees who acts. */
export async function register(server: OrgServer, agentName: string, callback: string): Promise<OrgClient> {
  const res = await fetch(server.registration_endpoint, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      client_name: agentName,
      redirect_uris: [callback],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }),
    redirect: "error",
    signal: AbortSignal.timeout(TIMEOUT),
  });
  if (!res.ok) throw new Error(`The organisation refused the registration (${res.status}).`);
  const body = (await res.json()) as { client_id?: string; client_secret?: string };
  if (!body.client_id) throw new Error("The organisation gave no client id.");
  return { org: server.origin, client_id: body.client_id, client_secret: body.client_secret ?? null };
}

export function pkce(): { verifier: string; challenge: string } {
  const verifier = newSecret(48);
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

export function authorizeUrl(server: OrgServer, client: OrgClient, callback: string, state: string, challenge: string): string {
  const url = new URL(server.authorization_endpoint);
  const scopes = ["openid", "email", "profile", "offline_access", ...server.scopes.filter((s) => !["openid", "email", "profile", "offline_access"].includes(s))];
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: client.client_id,
    redirect_uri: callback,
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
    scope: scopes.join(" "),
    resource: server.resource,
    // The person may have signed out since: always show the organisation's consent.
    prompt: "consent",
  }).toString();
  return url.toString();
}

async function tokenRequest(tokenEndpoint: string, client: { client_id: string; client_secret: string | null }, params: Record<string, string>): Promise<OrgTokens> {
  const body = new URLSearchParams({ ...params, client_id: client.client_id });
  const headers: Record<string, string> = { "content-type": "application/x-www-form-urlencoded", accept: "application/json" };
  if (client.client_secret) {
    headers.authorization = `Basic ${Buffer.from(`${encodeURIComponent(client.client_id)}:${encodeURIComponent(client.client_secret)}`).toString("base64")}`;
  }
  const res = await fetch(tokenEndpoint, { method: "POST", headers, body, redirect: "error", signal: AbortSignal.timeout(TIMEOUT) });
  if (!res.ok) throw new Error(`The organisation refused the token (${res.status}).`);
  const t = (await res.json()) as { access_token?: string; refresh_token?: string; expires_in?: number };
  if (!t.access_token) throw new Error("The organisation gave no access token.");
  return { access_token: t.access_token, refresh_token: t.refresh_token ?? null, expires_at: Date.now() + (t.expires_in ?? 3600) * 1000 };
}

export function exchangeCode(server: OrgServer, client: OrgClient, code: string, verifier: string, callback: string): Promise<OrgTokens> {
  return tokenRequest(server.token_endpoint, client, {
    grant_type: "authorization_code",
    code,
    code_verifier: verifier,
    redirect_uri: callback,
    resource: server.resource,
  });
}

export function refresh(tokenEndpoint: string, client: { client_id: string; client_secret: string | null }, refreshToken: string, resource: string): Promise<OrgTokens> {
  return tokenRequest(tokenEndpoint, client, { grant_type: "refresh_token", refresh_token: refreshToken, resource });
}
