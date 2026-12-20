import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

/**
 * What the front door keeps. No content, ever: only who may pass, and to which organisation.
 * - clients: the agents that registered (Claude, ChatGPT, Hermes…).
 * - org_clients: the door's own registration in each organisation, once per agent.
 * - grants: one sign-in of one person, through one agent, to one organisation. The organisation's
 *   tokens are encrypted with the door's key.
 * - tokens: the door's own tokens, stored as hashes.
 * - pending: sign-ins in progress (30 minutes: signing in to the organisation can take an e-mailed code).
 */

export interface Client {
  client_id: string;
  client_name: string;
  redirect_uris: string[];
}

export interface OrgClient {
  org: string;
  client_id: string;
  client_secret: string | null;
}

export interface Pending {
  id: string;
  client_id: string;
  redirect_uri: string;
  state: string | null;
  code_challenge: string;
  scope: string | null;
  org: string | null;
  org_verifier: string | null;
  created_at: number;
}

export interface Grant {
  id: string;
  client_id: string;
  org: string;
  /** The organisation's connector address, e.g. https://studio.dadapage.com/connect/mcp */
  resource: string;
  token_endpoint: string;
  org_client_id: string;
  access_token: string;
  refresh_token: string | null;
  expires_at: number;
}

/** How long a sign-in may take. */
const PENDING_TTL = 30 * 60_000;

export const hash = (value: string) => createHash("sha256").update(value).digest("base64url");
export const newSecret = (bytes = 32) => randomBytes(bytes).toString("base64url");

export class Store {
  readonly db: DatabaseSync;

  constructor(
    path: string,
    private readonly key: Buffer,
  ) {
    if (key.length !== 32) throw new Error("The door's key must be 32 bytes (GATEWAY_KEY, base64).");
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS clients (client_id TEXT PRIMARY KEY, client_name TEXT NOT NULL, redirect_uris TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS org_clients (org TEXT NOT NULL, agent_client_id TEXT NOT NULL, client_id TEXT NOT NULL, client_secret TEXT, PRIMARY KEY (org, agent_client_id));
      CREATE TABLE IF NOT EXISTS pending (id TEXT PRIMARY KEY, data TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS codes (code_hash TEXT PRIMARY KEY, pending_id TEXT NOT NULL, grant_id TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS grants (id TEXT PRIMARY KEY, client_id TEXT NOT NULL, org TEXT NOT NULL, data TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS tokens (token_hash TEXT PRIMARY KEY, kind TEXT NOT NULL, grant_id TEXT NOT NULL, expires_at INTEGER NOT NULL);
    `);
  }

  // Clients (agents)
  addClient(client: Client): void {
    this.db
      .prepare("INSERT INTO clients (client_id, client_name, redirect_uris, created_at) VALUES (?, ?, ?, ?)")
      .run(client.client_id, client.client_name, JSON.stringify(client.redirect_uris), Date.now());
  }
  client(clientId: string): Client | null {
    const row = this.db.prepare("SELECT * FROM clients WHERE client_id = ?").get(clientId) as
      | { client_id: string; client_name: string; redirect_uris: string }
      | undefined;
    return row ? { client_id: row.client_id, client_name: row.client_name, redirect_uris: JSON.parse(row.redirect_uris) } : null;
  }

  // The door's registration in each organisation
  orgClient(org: string, agentClientId: string): OrgClient | null {
    const row = this.db.prepare("SELECT * FROM org_clients WHERE org = ? AND agent_client_id = ?").get(org, agentClientId) as
      | { client_id: string; client_secret: string | null }
      | undefined;
    return row ? { org, client_id: row.client_id, client_secret: row.client_secret ? this.open(row.client_secret) : null } : null;
  }
  saveOrgClient(agentClientId: string, c: OrgClient): void {
    this.db
      .prepare("INSERT OR REPLACE INTO org_clients (org, agent_client_id, client_id, client_secret) VALUES (?, ?, ?, ?)")
      .run(c.org, agentClientId, c.client_id, c.client_secret ? this.seal(c.client_secret) : null);
  }

  // Sign-ins in progress
  savePending(p: Pending): void {
    this.db.prepare("INSERT OR REPLACE INTO pending (id, data, created_at) VALUES (?, ?, ?)").run(p.id, this.seal(JSON.stringify(p)), p.created_at);
  }
  pending(id: string): Pending | null {
    const row = this.db.prepare("SELECT data, created_at FROM pending WHERE id = ?").get(id) as { data: string; created_at: number } | undefined;
    if (!row || row.created_at < Date.now() - PENDING_TTL) return null;
    return JSON.parse(this.open(row.data)) as Pending;
  }
  dropPending(id: string): void {
    this.db.prepare("DELETE FROM pending WHERE id = ?").run(id);
  }

  // Authorization codes given back to the agent (one use, 2 minutes)
  saveCode(code: string, pendingId: string, grantId: string): void {
    this.db.prepare("INSERT INTO codes (code_hash, pending_id, grant_id, created_at) VALUES (?, ?, ?, ?)").run(hash(code), pendingId, grantId, Date.now());
  }
  takeCode(code: string): { pending_id: string; grant_id: string } | null {
    const row = this.db.prepare("DELETE FROM codes WHERE code_hash = ? RETURNING pending_id, grant_id, created_at").get(hash(code)) as
      | { pending_id: string; grant_id: string; created_at: number }
      | undefined;
    if (!row || row.created_at < Date.now() - 2 * 60_000) return null;
    return row;
  }

  // Grants
  saveGrant(g: Grant): void {
    this.db
      .prepare("INSERT OR REPLACE INTO grants (id, client_id, org, data, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(g.id, g.client_id, g.org, this.seal(JSON.stringify(g)), Date.now());
  }
  grant(id: string): Grant | null {
    const row = this.db.prepare("SELECT data FROM grants WHERE id = ?").get(id) as { data: string } | undefined;
    return row ? (JSON.parse(this.open(row.data)) as Grant) : null;
  }
  dropGrant(id: string): void {
    this.db.prepare("DELETE FROM tokens WHERE grant_id = ?").run(id);
    this.db.prepare("DELETE FROM grants WHERE id = ?").run(id);
  }

  // The door's tokens
  saveToken(token: string, kind: "access" | "refresh", grantId: string, expiresAt: number): void {
    this.db.prepare("INSERT INTO tokens (token_hash, kind, grant_id, expires_at) VALUES (?, ?, ?, ?)").run(hash(token), kind, grantId, expiresAt);
  }
  token(token: string, kind: "access" | "refresh"): string | null {
    const row = this.db.prepare("SELECT grant_id, expires_at FROM tokens WHERE token_hash = ? AND kind = ?").get(hash(token), kind) as
      | { grant_id: string; expires_at: number }
      | undefined;
    return row && row.expires_at > Date.now() ? row.grant_id : null;
  }
  dropToken(token: string): void {
    this.db.prepare("DELETE FROM tokens WHERE token_hash = ?").run(hash(token));
  }

  /** Old sign-ins, codes and tokens go away. */
  sweep(): void {
    const now = Date.now();
    this.db.prepare("DELETE FROM pending WHERE created_at < ?").run(now - PENDING_TTL);
    this.db.prepare("DELETE FROM codes WHERE created_at < ?").run(now - 2 * 60_000);
    this.db.prepare("DELETE FROM tokens WHERE expires_at < ?").run(now);
    // A grant without tokens is a sign-in that never finished, or one whose tokens all expired.
    this.db.prepare("DELETE FROM grants WHERE created_at < ? AND id NOT IN (SELECT grant_id FROM tokens)").run(now - 10 * 60_000);
  }

  private seal(plain: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64");
  }
  private open(sealed: string): string {
    const raw = Buffer.from(sealed, "base64");
    const decipher = createDecipheriv("aes-256-gcm", this.key, raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
  }
}
