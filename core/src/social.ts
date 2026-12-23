import { createHash, randomBytes } from "node:crypto";
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";
import { tr } from "./lang/index.ts";

/**
 * "Continuer avec Google / Microsoft". Each button appears only when its keys are set.
 *
 * DADA_GOOGLE_CLIENT_ID, DADA_GOOGLE_CLIENT_SECRET          from Google Cloud (OAuth client, type Web)
 * DADA_MICROSOFT_CLIENT_ID, DADA_MICROSOFT_CLIENT_SECRET    from Microsoft Entra (app registration, "any account")
 * Redirect address to register with both: https://<app>/id/oauth/<google|microsoft>/callback
 *
 * Microsoft does not check work addresses for every organisation. We only trust an address that Microsoft
 * says it verified: personal Microsoft accounts, or the optional claim "xms_edov" (add it in Entra:
 * Token configuration → Add optional claim → ID → xms_edov and email).
 */
export type SocialId = "google" | "microsoft";

export interface SocialProvider {
  id: SocialId;
  label: string;
  clientId: string;
  clientSecret: string;
  /** Where discovery lives. */
  discovery: string;
}

/** Personal Microsoft accounts (outlook.com, hotmail.com…) all share this tenant. */
const MSA_TENANT = "9188040d-6c67-4c5b-b112-36a304b66dad";

export function socialFromEnv(env: NodeJS.ProcessEnv): SocialProvider[] {
  const out: SocialProvider[] = [];
  if (env.DADA_GOOGLE_CLIENT_ID && env.DADA_GOOGLE_CLIENT_SECRET) {
    out.push({
      id: "google",
      label: "Google",
      clientId: env.DADA_GOOGLE_CLIENT_ID.trim(),
      clientSecret: env.DADA_GOOGLE_CLIENT_SECRET.trim(),
      discovery: env.DADA_GOOGLE_DISCOVERY?.trim() || "https://accounts.google.com/.well-known/openid-configuration",
    });
  }
  if (env.DADA_MICROSOFT_CLIENT_ID && env.DADA_MICROSOFT_CLIENT_SECRET) {
    out.push({
      id: "microsoft",
      label: "Microsoft",
      clientId: env.DADA_MICROSOFT_CLIENT_ID.trim(),
      clientSecret: env.DADA_MICROSOFT_CLIENT_SECRET.trim(),
      discovery: env.DADA_MICROSOFT_DISCOVERY?.trim() || "https://login.microsoftonline.com/common/v2.0/.well-known/openid-configuration",
    });
  }
  return out;
}

interface Discovery {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
}

const discoveries = new Map<string, Promise<Discovery>>();
const keySets = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

function discover(p: SocialProvider): Promise<Discovery> {
  let found = discoveries.get(p.discovery);
  if (!found) {
    found = fetch(p.discovery).then(async (r) => {
      if (!r.ok) throw new Error(`discovery ${p.id}: ${r.status}`);
      return (await r.json()) as Discovery;
    });
    found.catch(() => discoveries.delete(p.discovery));
    discoveries.set(p.discovery, found);
  }
  return found;
}

export function callbackUrl(publicUrl: string, p: SocialProvider): string {
  return `${publicUrl}/id/oauth/${p.id}/callback`;
}

/** Build the address to send the person to. Returns what must be kept until they come back. */
export async function startSocial(p: SocialProvider, publicUrl: string, state: string): Promise<{ url: string; verifier: string; nonce: string }> {
  const d = await discover(p);
  const verifier = randomBytes(32).toString("base64url");
  const nonce = randomBytes(16).toString("base64url");
  const url = new URL(d.authorization_endpoint);
  url.search = new URLSearchParams({
    client_id: p.clientId,
    response_type: "code",
    redirect_uri: callbackUrl(publicUrl, p),
    scope: "openid email profile",
    state,
    nonce,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    prompt: "select_account",
  }).toString();
  return { url: url.toString(), verifier, nonce };
}

export interface SocialIdentity {
  email: string;
  name: string;
}

/** Swap the code for an ID token, check it, and return a verified address. Throws a French message for the person. */
export async function finishSocial(p: SocialProvider, publicUrl: string, code: string, verifier: string, nonce: string): Promise<SocialIdentity> {
  const d = await discover(p);
  const res = await fetch(d.token_endpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: callbackUrl(publicUrl, p),
      client_id: p.clientId,
      client_secret: p.clientSecret,
      code_verifier: verifier,
    }),
  });
  const body = (await res.json().catch(() => ({}))) as { id_token?: string; error?: string };
  if (!res.ok || !body.id_token) throw new SocialError(tr`${p.label} n'a pas confirmé la connexion. Réessaie.`, `token ${res.status} ${body.error ?? ""}`);

  let keys = keySets.get(d.jwks_uri);
  if (!keys) keySets.set(d.jwks_uri, (keys = createRemoteJWKSet(new URL(d.jwks_uri))));
  const { payload } = await jwtVerify(body.id_token, keys, { audience: p.clientId });
  if (payload.nonce !== nonce) throw new SocialError(tr("La connexion a expiré. Réessaie."), "nonce");
  if (!issuerMatches(p, d.issuer, payload)) throw new SocialError(tr("La connexion a expiré. Réessaie."), `issuer ${payload.iss}`);

  const claims = payload as JWTPayload & { email?: string; email_verified?: boolean | string; name?: string; tid?: string; xms_edov?: boolean | string };
  const email = typeof claims.email === "string" ? claims.email.trim().toLowerCase() : "";
  const verified =
    p.id === "google" ? claims.email_verified === true || claims.email_verified === "true" : claims.tid === MSA_TENANT || claims.xms_edov === true || claims.xms_edov === "1" || claims.xms_edov === "true";
  if (!email || !verified) {
    throw new SocialError(tr`${p.label} n'a pas pu confirmer ton adresse e-mail. Utilise plutôt le code par e-mail.`, `unverified email from ${p.id}`);
  }
  return { email, name: typeof claims.name === "string" ? claims.name.trim().slice(0, 80) : "" };
}

function issuerMatches(p: SocialProvider, expected: string, payload: JWTPayload): boolean {
  // Microsoft's "common" endpoint advertises https://login.microsoftonline.com/{tenantid}/v2.0.
  if (p.id === "microsoft" && expected.includes("{tenantid}")) {
    const tid = (payload as { tid?: string }).tid;
    return Boolean(tid) && payload.iss === expected.replace("{tenantid}", tid!);
  }
  if (p.id === "google") return payload.iss === expected || payload.iss === "accounts.google.com";
  return payload.iss === expected;
}

export class SocialError extends Error {
  constructor(
    readonly forPerson: string,
    detail: string,
  ) {
    super(detail);
  }
}
