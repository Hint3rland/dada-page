import { createHash, randomBytes, randomInt, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

/** "guest": someone invited into some projects only; sees nothing else of the team. */
export type Role = "owner" | "admin" | "member" | "guest";

export interface User {
  id: string;
  email: string;
  name: string;
  created_at: string;
}

export interface Workspace {
  id: string;
  name: string;
  /** "selfhost" on a self-hosted install; a plan name such as "free" or "pro" when hosted. */
  plan: string;
  /** Subscription state when hosted: "active", "trialing", "past_due", "canceled", or null. */
  plan_status: string | null;
  billing_customer_id: string | null;
  billing_subscription_id: string | null;
  /** Hosted: the origin of this team's own library (artifact-server). Null on a self-hosted install. */
  library_origin: string | null;
  /** Anyone with a verified address at this domain can join without an invitation (e.g. "studio.com"). */
  allowed_domain: string | null;
  created_at: string;
}

export interface Membership {
  workspace_id: string;
  user_id: string;
  role: Role;
  status: "active" | "disabled";
}

/** An agent (Claude, ChatGPT, a person's own agent) acting in a team for one responsible person. */
export interface AgentKey {
  id: string;
  workspace_id: string;
  agent_id: string;
  owner_user_id: string;
  hint: string;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
}

export interface Agent {
  /** Unique and stable: "agt_" + 16 random characters. Shown on versions, comments and in the activity log. */
  id: string;
  workspace_id: string;
  /** The responsible person. An agent never has more rights than this person. */
  owner_user_id: string;
  /** The OAuth client the agent signs in with (one agent per person, team and client). */
  client_id: string;
  kind: AgentKind;
  name: string;
  status: "active" | "revoked" | "merged";
  created_at: string;
  last_seen_at: string | null;
  /** The name the client gave when it registered ("Claude", "Codex"…): how a new sign-in finds its agent again. */
  client_name?: string | null;
  /** A duplicate folded into another agent: its sign-ins and history now belong to that one. */
  merged_into?: string | null;
}
export type AgentKind = "claude" | "chatgpt" | "other";

export function agentKind(clientName: string): AgentKind {
  if (/claude/i.test(clientName)) return "claude";
  if (/chatgpt|openai/i.test(clientName)) return "chatgpt";
  return "other";
}

export interface Invite {
  id: string;
  workspace_id: string;
  email: string;
  role: Role;
  expires_at: string;
  accepted_at: string | null;
  /** An invitation into one project: the project and the role there. Null for a team invitation. */
  project_id?: string | null;
  project_role?: string | null;
}

const INVITE_COLS = "id, workspace_id, email, role, expires_at, accepted_at, project_id, project_role";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS workspaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  plan TEXT NOT NULL,
  plan_status TEXT,
  billing_customer_id TEXT,
  billing_subscription_id TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS memberships (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  role TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  PRIMARY KEY (workspace_id, user_id)
);
CREATE TABLE IF NOT EXISTS invites (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  email TEXT NOT NULL,
  role TEXT NOT NULL,
  created_by TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  accepted_at TEXT
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS oidc_store (
  model TEXT NOT NULL,
  id TEXT NOT NULL,
  payload TEXT NOT NULL,
  grant_id TEXT,
  user_code TEXT,
  uid TEXT,
  expires_at INTEGER,
  PRIMARY KEY (model, id)
);
CREATE TABLE IF NOT EXISTS login_flows (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  email TEXT,
  code_hash TEXT,
  link_hash TEXT UNIQUE,
  next TEXT NOT NULL,
  extra TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT
);
CREATE TABLE IF NOT EXISTS agents (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  owner_user_id TEXT NOT NULL REFERENCES users(id),
  client_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL,
  last_seen_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS agents_one_per_client ON agents(workspace_id, owner_user_id, client_id);
CREATE INDEX IF NOT EXISTS login_flows_email ON login_flows(email, created_at);
CREATE INDEX IF NOT EXISTS oidc_grant ON oidc_store(grant_id);
CREATE INDEX IF NOT EXISTS oidc_uid ON oidc_store(uid);
`;

const SESSION_DAYS = 30;
const LOGIN_MINUTES = 10;
const LOGIN_MAX_ATTEMPTS = 5;
/** How many codes one address can ask for in 15 minutes. */
const LOGIN_MAX_PER_WINDOW = 5;

export interface LoginFlow {
  id: string;
  kind: "email" | "oauth";
  email: string | null;
  next: string;
  extra: string | null;
  attempts: number;
  expires_at: string;
  used_at: string | null;
}
const INVITE_DAYS = 14;

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function newToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString("base64url")}$${hash.toString("base64url")}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [kind, salt, hash] = stored.split("$");
  if (kind !== "scrypt" || !salt || !hash) return false;
  const expected = Buffer.from(hash, "base64url");
  const actual = scryptSync(password, Buffer.from(salt, "base64url"), expected.length, { N: 16384, r: 8, p: 1 });
  return timingSafeEqual(expected, actual);
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}
/** The longest address mail servers take. */
const EMAIL_MAX = 254;
/** Reads as an e-mail address: one @, no space, and a dot inside the domain. The time it takes grows with the length only. */
export function validEmail(raw: string): boolean {
  const email = raw.trim();
  if (email.length > EMAIL_MAX || /\s/.test(email)) return false;
  const at = email.indexOf("@");
  if (at < 1 || at !== email.lastIndexOf("@")) return false;
  return email.slice(at + 2, -1).includes(".");
}

/** All storage for core. One SQLite file; small enough to back up by copying the data folder. */
export class Store {
  readonly db: DatabaseSync;
  /** Called after someone joins, leaves or comes back (app.ts tells the hub, see usage.ts). */
  onMembersChanged: (() => void) | null = null;

  constructor(dataDir: string) {
    if (dataDir !== ":memory:") mkdirSync(dataDir, { recursive: true });
    this.db = new DatabaseSync(dataDir === ":memory:" ? ":memory:" : join(dataDir, "core.sqlite"));
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
    this.db.exec(SCHEMA);
    this.migrate();
  }

  /** Small additive migrations for databases made by an older version. */
  private migrate(): void {
    const columns = (this.db.prepare("PRAGMA table_info(workspaces)").all() as { name: string }[]).map((c) => c.name);
    if (!columns.includes("library_origin")) this.db.exec("ALTER TABLE workspaces ADD COLUMN library_origin TEXT");
    if (!columns.includes("allowed_domain")) this.db.exec("ALTER TABLE workspaces ADD COLUMN allowed_domain TEXT");
    const agentCols = (this.db.prepare("PRAGMA table_info(agents)").all() as { name: string }[]).map((c) => c.name);
    if (!agentCols.includes("client_name")) this.db.exec("ALTER TABLE agents ADD COLUMN client_name TEXT");
    if (!agentCols.includes("merged_into")) this.db.exec("ALTER TABLE agents ADD COLUMN merged_into TEXT");
    const inviteCols = (this.db.prepare("PRAGMA table_info(invites)").all() as { name: string }[]).map((c) => c.name);
    if (!inviteCols.includes("project_id")) this.db.exec("ALTER TABLE invites ADD COLUMN project_id TEXT");
    if (!inviteCols.includes("project_role")) this.db.exec("ALTER TABLE invites ADD COLUMN project_role TEXT");
    // Every OAuth client an agent signs in with. Claude, Codex or ChatGPT register a new client after a
    // reconnection or on a new computer: it must come back as the same agent, not a new one.
    this.db.exec(`CREATE TABLE IF NOT EXISTS agent_clients (
  workspace_id TEXT NOT NULL,
  owner_user_id TEXT NOT NULL,
  client_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  PRIMARY KEY (workspace_id, owner_user_id, client_id)
)`);
    // Permanent keys: an agent that cannot sign in by itself (or should never have to) uses one.
    // Only the hash is kept; the key is shown once.
    this.db.exec(`CREATE TABLE IF NOT EXISTS agent_keys (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  owner_user_id TEXT NOT NULL,
  hash TEXT NOT NULL UNIQUE,
  hint TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at TEXT
)`);
  }

  // ---- agent keys ----
  createAgentKey(agent: Agent): { id: string; key: string } {
    const key = `dada_ak_${randomBytes(24).toString("base64url")}`;
    const id = `key_${randomBytes(6).toString("hex")}`;
    this.db
      .prepare("INSERT INTO agent_keys (id, workspace_id, agent_id, owner_user_id, hash, hint, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(id, agent.workspace_id, agent.id, agent.owner_user_id, createHash("sha256").update(key).digest("hex"), key.slice(-4), new Date().toISOString());
    return { id, key };
  }
  /** The live key behind this secret, or null; marks it as used. */
  useAgentKey(key: string): AgentKey | null {
    if (!key.startsWith("dada_ak_")) return null;
    const row = this.db.prepare("SELECT * FROM agent_keys WHERE hash = ? AND revoked_at IS NULL").get(createHash("sha256").update(key).digest("hex")) as unknown as AgentKey | undefined;
    if (!row) return null;
    this.db.prepare("UPDATE agent_keys SET last_used_at = ? WHERE id = ?").run(new Date().toISOString(), row.id);
    return row;
  }
  agentKeysOf(agentId: string): AgentKey[] {
    return this.db.prepare("SELECT * FROM agent_keys WHERE agent_id = ? AND revoked_at IS NULL ORDER BY created_at").all(agentId) as unknown as AgentKey[];
  }
  revokeAgentKeys(agentId: string, keyId?: string): void {
    const now = new Date().toISOString();
    if (keyId) this.db.prepare("UPDATE agent_keys SET revoked_at = ? WHERE id = ? AND agent_id = ? AND revoked_at IS NULL").run(now, keyId, agentId);
    else this.db.prepare("UPDATE agent_keys SET revoked_at = ? WHERE agent_id = ? AND revoked_at IS NULL").run(now, agentId);
  }

  // ---- agents ----
  /**
   * The agent this person uses through this client in this team; made on first consent, revived after a cut.
   * A new client (a reconnection, another computer) finds the person's agent again: the one they picked
   * (reuseId), else the one with the same name, else the one the same app registered before.
   */
  ensureAgent(workspaceId: string, ownerId: string, clientId: string, clientName: string, name?: string, reuseId?: string): Agent {
    const existing = this.agentFor(workspaceId, ownerId, clientId, true);
    const cleanName = (name ?? "").trim().slice(0, 60);
    const revive = (id: string) => {
      this.db
        .prepare("UPDATE agents SET status = 'active', name = COALESCE(NULLIF(?, ''), name), client_name = COALESCE(client_name, ?) WHERE id = ?")
        .run(cleanName, clientName, id);
      return this.agentById(id)!;
    };
    if (existing) return revive(existing.id);
    const mine = this.agentsOf(workspaceId, ownerId);
    // A name typed by the person only matches an agent of that name; without one, the app's name also counts.
    const picked = reuseId === "new" ? undefined : reuseId ? mine.find((a) => a.id === reuseId) : this.sameAgent(mine, cleanName || clientName, cleanName ? null : clientName);
    if (picked) {
      this.db
        .prepare("INSERT INTO agent_clients (workspace_id, owner_user_id, client_id, agent_id) VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET agent_id = excluded.agent_id")
        .run(workspaceId, ownerId, clientId, picked.id);
      return revive(picked.id);
    }
    const agent: Agent = {
      id: `agt_${randomBytes(8).toString("hex")}`,
      workspace_id: workspaceId,
      owner_user_id: ownerId,
      client_id: clientId,
      kind: agentKind(clientName),
      name: cleanName || clientName.trim().slice(0, 60) || "Agent",
      status: "active",
      created_at: new Date().toISOString(),
      last_seen_at: null,
      client_name: clientName,
      merged_into: null,
    };
    this.db
      .prepare("INSERT INTO agents (id, workspace_id, owner_user_id, client_id, kind, name, status, created_at, client_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(agent.id, agent.workspace_id, agent.owner_user_id, agent.client_id, agent.kind, agent.name, agent.status, agent.created_at, clientName);
    return agent;
  }
  /** Among a person's agents, the one a new sign-in named `name` (or from the app `clientName`) is: same name first. */
  sameAgent<A extends Agent>(mine: A[], name: string, clientName: string | null): A | undefined {
    const norm = (s: string | null | undefined) => (s ?? "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
    const live = [...mine].sort((a, b) => (a.status === "active" ? 0 : 1) - (b.status === "active" ? 0 : 1));
    return live.find((a) => norm(a.name) === norm(name)) ?? (clientName ? live.find((a) => Boolean(a.client_name) && norm(a.client_name) === norm(clientName)) : undefined);
  }
  /**
   * Among a person's active agents, those from the same app as `clientName`.
   * Codex names each window "Codex · <window>": the app is the part before " · ".
   */
  sameApp<A extends Agent>(mine: A[], clientName: string): A[] {
    const norm = (s: string | null | undefined) => (s ?? "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
    const app = (s: string | null | undefined) => norm((s ?? "").split(" · ")[0]);
    const wanted = app(clientName);
    if (!wanted) return [];
    return mine.filter((a) => a.status === "active" && (a.client_name ? app(a.client_name) === wanted : norm(a.name).split(" ")[0] === wanted));
  }
  agentFor(workspaceId: string, ownerId: string, clientId: string, includeRevoked = false): Agent | null {
    const direct = this.db.prepare("SELECT id FROM agents WHERE workspace_id = ? AND owner_user_id = ? AND client_id = ?").get(workspaceId, ownerId, clientId) as
      | { id: string }
      | undefined;
    const linked = direct
      ? undefined
      : (this.db.prepare("SELECT agent_id AS id FROM agent_clients WHERE workspace_id = ? AND owner_user_id = ? AND client_id = ?").get(workspaceId, ownerId, clientId) as
          | { id: string }
          | undefined);
    const agent = this.agentById((direct ?? linked)?.id ?? "");
    if (!agent) return null;
    return includeRevoked || agent.status === "active" ? agent : null;
  }
  /** An agent by id. A merged duplicate answers as the agent it was folded into. */
  agentById(id: string): Agent | null {
    let row = (this.db.prepare("SELECT * FROM agents WHERE id = ?").get(id) as Agent | undefined) ?? null;
    for (let i = 0; row?.merged_into && i < 5; i++) row = (this.db.prepare("SELECT * FROM agents WHERE id = ?").get(row.merged_into) as Agent | undefined) ?? row;
    return row;
  }
  /** Every OAuth client this agent signs in with. */
  clientsOf(agent: Agent): string[] {
    const linked = this.db.prepare("SELECT client_id FROM agent_clients WHERE agent_id = ?").all(agent.id) as { client_id: string }[];
    const folded = this.db.prepare("SELECT client_id FROM agents WHERE merged_into = ?").all(agent.id) as { client_id: string }[];
    return [...new Set([agent.client_id, ...linked.map((r) => r.client_id), ...folded.map((r) => r.client_id)])];
  }
  /**
   * Fold a person's agents that share a name into the oldest one (they came from reconnections).
   * Their sign-ins, tasks and proposals move to it; their id still answers as it in the history.
   */
  mergeDuplicateAgents(): { kept: string; merged: string[] }[] {
    const out: { kept: string; merged: string[] }[] = [];
    const rows = this.db
      .prepare("SELECT * FROM agents WHERE status != 'merged' ORDER BY created_at")
      .all() as unknown as Agent[];
    const norm = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
    const groups = new Map<string, Agent[]>();
    for (const a of rows) {
      const k = `${a.workspace_id}|${a.owner_user_id}|${norm(a.name)}`;
      groups.set(k, [...(groups.get(k) ?? []), a]);
    }
    const tables = new Set((this.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((t) => t.name));
    const move = (table: string, col: string, from: string, to: string) => {
      if (!tables.has(table)) return;
      const cols = (this.db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
      if (cols.includes(col)) this.db.prepare(`UPDATE ${table} SET ${col} = ? WHERE ${col} = ?`).run(to, from);
    };
    for (const group of groups.values()) {
      if (group.length < 2) continue;
      const [keep, ...dups] = group as [Agent, ...Agent[]];
      const anyActive = group.some((a) => a.status === "active");
      const lastSeen = group.map((a) => a.last_seen_at).filter(Boolean).sort().pop() ?? null;
      this.db.exec("BEGIN");
      try {
        for (const d of dups) {
          this.db
            .prepare("INSERT INTO agent_clients (workspace_id, owner_user_id, client_id, agent_id) VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET agent_id = excluded.agent_id")
            .run(d.workspace_id, d.owner_user_id, d.client_id, keep.id);
          this.db.prepare("UPDATE agent_clients SET agent_id = ? WHERE agent_id = ?").run(keep.id, d.id);
          this.db.prepare("UPDATE agents SET status = 'merged', merged_into = ? WHERE id = ?").run(keep.id, d.id);
          move("tasks", "holder", d.id, keep.id);
          move("tasks", "assignee", d.id, keep.id);
          move("proposals", "agent_id", d.id, keep.id);
        }
        this.db
          .prepare("UPDATE agents SET status = ?, last_seen_at = ?, client_name = COALESCE(client_name, ?) WHERE id = ?")
          .run(anyActive ? "active" : keep.status, lastSeen, dups.find((d) => d.client_name)?.client_name ?? null, keep.id);
        this.db.exec("COMMIT");
      } catch (error) {
        this.db.exec("ROLLBACK");
        throw error;
      }
      out.push({ kept: keep.id, merged: dups.map((d) => d.id) });
    }
    return out;
  }
  /** Agents of a team with their responsible person, newest first. */
  agentsOf(workspaceId: string, ownerId?: string): (Agent & { owner_name: string; owner_email: string })[] {
    return this.db
      .prepare(
        `SELECT a.*, u.name AS owner_name, u.email AS owner_email FROM agents a JOIN users u ON u.id = a.owner_user_id
         WHERE a.workspace_id = ? AND a.status != 'merged'${ownerId ? " AND a.owner_user_id = ?" : ""} ORDER BY a.status, a.created_at DESC`,
      )
      .all(...(ownerId ? [workspaceId, ownerId] : [workspaceId])) as unknown as (Agent & { owner_name: string; owner_email: string })[];
  }
  renameAgent(id: string, name: string): void {
    const clean = name.trim().slice(0, 60);
    if (clean) this.db.prepare("UPDATE agents SET name = ? WHERE id = ?").run(clean, id);
  }
  setAgentStatus(id: string, status: "active" | "revoked"): void {
    this.db.prepare("UPDATE agents SET status = ? WHERE id = ?").run(status, id);
  }
  touchAgent(id: string): void {
    this.db.prepare("UPDATE agents SET last_seen_at = ? WHERE id = ?").run(new Date().toISOString(), id);
  }

  // ---- settings ----
  getSetting(key: string): string | null {
    const row = this.db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined;
    return row?.value ?? null;
  }
  setSetting(key: string, value: string): void {
    this.db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
  }

  // ---- users ----
  userCount(): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM users").get() as { n: number }).n;
  }
  /**
   * People sign in with an e-mail code, a link or Google/Microsoft. A password exists only on a self-hosted
   * install that has no e-mail service.
   */
  createUser(email: string, name = "", password?: string): User {
    const user: User = { id: `usr_${randomUUID()}`, email: normalizeEmail(email), name: name.trim(), created_at: new Date().toISOString() };
    this.db
      .prepare("INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(user.id, user.email, user.name, password ? hashPassword(password) : "", user.created_at);
    return user;
  }
  checkPassword(email: string, password: string): User | null {
    const row = this.db.prepare("SELECT id, password_hash FROM users WHERE email = ?").get(normalizeEmail(email)) as
      | { id: string; password_hash: string }
      | undefined;
    if (!row || !row.password_hash || !verifyPassword(password, row.password_hash)) return null;
    return this.userById(row.id);
  }
  setPassword(userId: string, password: string): void {
    this.db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(hashPassword(password), userId);
  }
  /** Self-host first run: the one-time link printed in the server log. */
  setupToken(): string {
    let token = this.getSetting("setup.token");
    if (!token) this.setSetting("setup.token", (token = newToken()));
    return token;
  }
  clearSetupToken(): void {
    this.db.prepare("DELETE FROM settings WHERE key = 'setup.token'").run();
  }
  setName(userId: string, name: string): void {
    this.db.prepare("UPDATE users SET name = ? WHERE id = ?").run(name.trim(), userId);
  }
  userById(id: string): User | null {
    return (this.db.prepare("SELECT id, email, name, created_at FROM users WHERE id = ?").get(id) as User | undefined) ?? null;
  }
  userByEmail(email: string): User | null {
    return (this.db.prepare("SELECT id, email, name, created_at FROM users WHERE email = ?").get(normalizeEmail(email)) as User | undefined) ?? null;
  }

  // ---- workspaces ----
  createWorkspace(name: string, plan: string): Workspace {
    const ws: Workspace = {
      id: `ws_${randomUUID()}`,
      name: name.trim(),
      plan,
      plan_status: null,
      billing_customer_id: null,
      billing_subscription_id: null,
      library_origin: null,
      allowed_domain: null,
      created_at: new Date().toISOString(),
    };
    this.db
      .prepare("INSERT INTO workspaces (id, name, plan, created_at) VALUES (?, ?, ?, ?)")
      .run(ws.id, ws.name, ws.plan, ws.created_at);
    return ws;
  }
  workspace(id: string): Workspace | null {
    return (this.db.prepare("SELECT * FROM workspaces WHERE id = ?").get(id) as Workspace | undefined) ?? null;
  }
  firstWorkspace(): Workspace | null {
    return (this.db.prepare("SELECT * FROM workspaces ORDER BY created_at LIMIT 1").get() as Workspace | undefined) ?? null;
  }
  updateBilling(
    id: string,
    patch: Partial<Pick<Workspace, "plan" | "plan_status" | "billing_customer_id" | "billing_subscription_id" | "library_origin">>,
  ): void {
    const allowed = new Set(["plan", "plan_status", "billing_customer_id", "billing_subscription_id", "library_origin"]);
    for (const [key, value] of Object.entries(patch)) {
      if (!allowed.has(key)) continue;
      this.db.prepare(`UPDATE workspaces SET ${key} = ? WHERE id = ?`).run(value ?? null, id);
    }
  }
  setAllowedDomain(id: string, domain: string | null): void {
    this.db.prepare("UPDATE workspaces SET allowed_domain = ? WHERE id = ?").run(domain ? domain.toLowerCase() : null, id);
  }
  /** Teams open to every verified address at this domain. */
  workspacesForDomain(domain: string): Workspace[] {
    return this.db.prepare("SELECT * FROM workspaces WHERE allowed_domain = ? ORDER BY created_at").all(domain.toLowerCase()) as unknown as Workspace[];
  }
  workspaceCount(): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM workspaces").get() as { n: number }).n;
  }
  workspaceByBillingCustomer(customerId: string): Workspace | null {
    return (this.db.prepare("SELECT * FROM workspaces WHERE billing_customer_id = ?").get(customerId) as Workspace | undefined) ?? null;
  }

  // ---- memberships ----
  addMember(workspaceId: string, userId: string, role: Role): void {
    this.db
      .prepare(
        "INSERT INTO memberships (workspace_id, user_id, role, status) VALUES (?, ?, ?, 'active') ON CONFLICT(workspace_id, user_id) DO UPDATE SET role = excluded.role, status = 'active'",
      )
      .run(workspaceId, userId, role);
    this.onMembersChanged?.();
  }
  membership(workspaceId: string, userId: string): Membership | null {
    return (
      (this.db.prepare("SELECT * FROM memberships WHERE workspace_id = ? AND user_id = ?").get(workspaceId, userId) as Membership | undefined) ?? null
    );
  }
  /** The workspaces a person can use, owner's first. */
  membershipsOf(userId: string): (Membership & { name: string })[] {
    return this.db
      .prepare(
        "SELECT m.*, w.name FROM memberships m JOIN workspaces w ON w.id = m.workspace_id WHERE m.user_id = ? AND m.status = 'active' ORDER BY w.created_at",
      )
      .all(userId) as unknown as (Membership & { name: string })[];
  }
  members(workspaceId: string): (Membership & User)[] {
    return this.db
      .prepare(
        "SELECT m.*, u.id, u.email, u.name, u.created_at FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ? ORDER BY u.created_at",
      )
      .all(workspaceId) as unknown as (Membership & User)[];
  }
  setMemberStatus(workspaceId: string, userId: string, status: "active" | "disabled"): void {
    this.db.prepare("UPDATE memberships SET status = ? WHERE workspace_id = ? AND user_id = ?").run(status, workspaceId, userId);
    if (status === "disabled") this.db.prepare("DELETE FROM sessions WHERE user_id = ?").run(userId);
    this.onMembersChanged?.();
  }
  /** Gives someone another place in the team. Never the owner's. */
  setMemberRole(workspaceId: string, userId: string, role: Exclude<Role, "owner">): void {
    this.db.prepare("UPDATE memberships SET role = ? WHERE workspace_id = ? AND user_id = ? AND role <> 'owner'").run(role, workspaceId, userId);
    this.onMembersChanged?.();
  }
  /** A guest leaves the team and nothing stays of their place: inviting them again starts afresh. */
  removeGuest(workspaceId: string, userId: string): void {
    this.db.prepare("DELETE FROM memberships WHERE workspace_id = ? AND user_id = ? AND role = 'guest'").run(workspaceId, userId);
    if (!this.membershipsOf(userId).length) this.db.prepare("DELETE FROM sessions WHERE user_id = ?").run(userId);
    this.onMembersChanged?.();
  }

  // ---- invites ----
  /** An invitation into the team, or into one project of it (then `project` says which, and the role there). */
  createInvite(
    workspaceId: string,
    email: string,
    role: Role,
    createdBy: string,
    project?: { id: string; role: string },
  ): { invite: Invite; token: string } {
    const token = newToken();
    const invite: Invite = {
      id: `inv_${randomUUID()}`,
      workspace_id: workspaceId,
      email: normalizeEmail(email),
      role,
      expires_at: new Date(Date.now() + INVITE_DAYS * 86400_000).toISOString(),
      accepted_at: null,
      project_id: project?.id ?? null,
      project_role: project?.role ?? null,
    };
    if (project) {
      // A new invitation to the same project replaces the open one.
      this.db.prepare("DELETE FROM invites WHERE workspace_id = ? AND email = ? AND project_id = ? AND accepted_at IS NULL").run(workspaceId, invite.email, project.id);
    }
    this.db
      .prepare("INSERT INTO invites (id, token_hash, workspace_id, email, role, created_by, expires_at, project_id, project_role) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(invite.id, hashToken(token), workspaceId, invite.email, role, createdBy, invite.expires_at, invite.project_id ?? null, invite.project_role ?? null);
    return { invite, token };
  }
  /** Open invitations into one project. */
  projectInvites(projectId: string): Invite[] {
    return this.db
      .prepare(`SELECT ${INVITE_COLS} FROM invites WHERE project_id = ? AND accepted_at IS NULL AND expires_at > ? ORDER BY expires_at DESC`)
      .all(projectId, new Date().toISOString()) as unknown as Invite[];
  }
  /** An invitation that can still be accepted. */
  inviteByToken(token: string): Invite | null {
    const invite = this.anyInviteByToken(token);
    if (!invite || invite.accepted_at || invite.expires_at < new Date().toISOString()) return null;
    return invite;
  }
  /** Also the used and expired ones: a member who opens an old link goes to their team. */
  anyInviteByToken(token: string): Invite | null {
    return (this.db.prepare(`SELECT ${INVITE_COLS} FROM invites WHERE token_hash = ?`).get(hashToken(token)) as Invite | undefined) ?? null;
  }
  /** Active members plus invitations still open: what counts against a plan's member limit. Guests are free and never count. */
  seatCount(workspaceId: string): number {
    const members = (this.db.prepare("SELECT COUNT(*) AS n FROM memberships WHERE workspace_id = ? AND status = 'active' AND role <> 'guest'").get(workspaceId) as { n: number }).n;
    const pending = (
      this.db.prepare("SELECT COUNT(DISTINCT email) AS n FROM invites WHERE workspace_id = ? AND role <> 'guest' AND accepted_at IS NULL AND expires_at > ?").get(workspaceId, new Date().toISOString()) as {
        n: number;
      }
    ).n;
    return members + pending;
  }
  /** Open invitations into the team, then into its projects. */
  openInvites(workspaceId: string): Invite[] {
    return this.db
      .prepare(`SELECT ${INVITE_COLS} FROM invites WHERE workspace_id = ? AND accepted_at IS NULL AND expires_at > ? ORDER BY project_id IS NOT NULL, expires_at DESC`)
      .all(workspaceId, new Date().toISOString()) as unknown as Invite[];
  }
  /** Open invitations for an address, in any team. */
  invitesForEmail(email: string): Invite[] {
    return this.db
      .prepare(`SELECT ${INVITE_COLS} FROM invites WHERE email = ? AND accepted_at IS NULL AND expires_at > ?`)
      .all(normalizeEmail(email), new Date().toISOString()) as unknown as Invite[];
  }
  inviteCreator(inviteId: string): User | null {
    const row = this.db.prepare("SELECT created_by FROM invites WHERE id = ?").get(inviteId) as { created_by: string } | undefined;
    return row ? this.userById(row.created_by) : null;
  }
  markInviteAccepted(id: string): void {
    this.db.prepare("UPDATE invites SET accepted_at = ? WHERE id = ?").run(new Date().toISOString(), id);
  }
  /** Closes every open invitation of an address into the team's projects. */
  revokeProjectInvites(workspaceId: string, email: string): void {
    this.db.prepare("DELETE FROM invites WHERE workspace_id = ? AND email = ? AND project_id IS NOT NULL AND accepted_at IS NULL").run(workspaceId, normalizeEmail(email));
  }
  revokeInvite(workspaceId: string, id: string): void {
    this.db.prepare("DELETE FROM invites WHERE workspace_id = ? AND id = ? AND accepted_at IS NULL").run(workspaceId, id);
  }

  // ---- browser sessions for core's own pages ----
  createSession(userId: string): string {
    const token = newToken();
    this.db
      .prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)")
      .run(hashToken(token), userId, new Date(Date.now() + SESSION_DAYS * 86400_000).toISOString());
    return token;
  }
  sessionUser(token: string | undefined): User | null {
    if (!token) return null;
    const row = this.db.prepare("SELECT user_id, expires_at FROM sessions WHERE token_hash = ?").get(hashToken(token)) as
      | { user_id: string; expires_at: string }
      | undefined;
    if (!row || row.expires_at < new Date().toISOString()) return null;
    return this.userById(row.user_id);
  }
  deleteSession(token: string): void {
    this.db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hashToken(token));
  }

  // ---- sign-in attempts: a 6-digit code plus a one-click link, or a Google/Microsoft round trip ----
  /** Too many codes asked for this address lately? */
  loginThrottled(email: string): boolean {
    const since = new Date(Date.now() - 15 * 60_000).toISOString();
    const n = (this.db.prepare("SELECT COUNT(*) AS n FROM login_flows WHERE email = ? AND kind = 'email' AND created_at > ?").get(normalizeEmail(email), since) as { n: number }).n;
    return n >= LOGIN_MAX_PER_WINDOW;
  }
  createEmailLogin(email: string, next: string): { flow: LoginFlow; code: string; link: string } {
    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    const link = newToken();
    const flow: LoginFlow = {
      id: `lgn_${randomBytes(16).toString("base64url")}`,
      kind: "email",
      email: normalizeEmail(email),
      next,
      extra: null,
      attempts: 0,
      expires_at: new Date(Date.now() + LOGIN_MINUTES * 60_000).toISOString(),
      used_at: null,
    };
    this.db
      .prepare("INSERT INTO login_flows (id, kind, email, code_hash, link_hash, next, attempts, created_at, expires_at) VALUES (?, 'email', ?, ?, ?, ?, 0, ?, ?)")
      .run(flow.id, flow.email, hashToken(`${flow.id}:${code}`), hashToken(link), next, new Date().toISOString(), flow.expires_at);
    return { flow, code, link };
  }
  createOAuthLogin(id: string, next: string, extra: Record<string, string>): LoginFlow {
    const flow: LoginFlow = {
      id,
      kind: "oauth",
      email: null,
      next,
      extra: JSON.stringify(extra),
      attempts: 0,
      expires_at: new Date(Date.now() + LOGIN_MINUTES * 60_000).toISOString(),
      used_at: null,
    };
    this.db
      .prepare("INSERT INTO login_flows (id, kind, next, extra, attempts, created_at, expires_at) VALUES (?, 'oauth', ?, ?, 0, ?, ?)")
      .run(flow.id, next, flow.extra, new Date().toISOString(), flow.expires_at);
    return flow;
  }
  /** A flow still open (not used, not expired, attempts left). */
  loginFlow(id: string): LoginFlow | null {
    const flow = this.db.prepare("SELECT id, kind, email, next, extra, attempts, expires_at, used_at FROM login_flows WHERE id = ?").get(id) as
      | LoginFlow
      | undefined;
    if (!flow || flow.used_at || flow.expires_at < new Date().toISOString() || flow.attempts >= LOGIN_MAX_ATTEMPTS) return null;
    return flow;
  }
  /** Check a typed code. Counts the attempt; on success the flow is used up. */
  checkLoginCode(id: string, code: string): { flow: LoginFlow | null; attemptsLeft: number } {
    const flow = this.loginFlow(id);
    if (!flow || flow.kind !== "email") return { flow: null, attemptsLeft: 0 };
    const row = this.db.prepare("SELECT code_hash FROM login_flows WHERE id = ?").get(id) as { code_hash: string };
    const ok = safeEqual(row.code_hash, hashToken(`${id}:${code.replace(/\D/g, "")}`));
    if (ok) {
      this.useLoginFlow(id);
      return { flow, attemptsLeft: 0 };
    }
    this.db.prepare("UPDATE login_flows SET attempts = attempts + 1 WHERE id = ?").run(id);
    return { flow: null, attemptsLeft: LOGIN_MAX_ATTEMPTS - flow.attempts - 1 };
  }
  /** Use the one-click link from the e-mail. */
  useLoginLink(link: string): LoginFlow | null {
    const row = this.db.prepare("SELECT id FROM login_flows WHERE link_hash = ?").get(hashToken(link)) as { id: string } | undefined;
    const flow = row ? this.loginFlow(row.id) : null;
    if (!flow) return null;
    this.useLoginFlow(flow.id);
    return flow;
  }
  peekLoginLink(link: string): LoginFlow | null {
    const row = this.db.prepare("SELECT id FROM login_flows WHERE link_hash = ?").get(hashToken(link)) as { id: string } | undefined;
    return row ? this.loginFlow(row.id) : null;
  }
  useLoginFlow(id: string): void {
    this.db.prepare("UPDATE login_flows SET used_at = ? WHERE id = ?").run(new Date().toISOString(), id);
    // Old attempts are of no use; keep the table small.
    this.db.prepare("DELETE FROM login_flows WHERE expires_at < ?").run(new Date(Date.now() - 86400_000).toISOString());
  }
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
