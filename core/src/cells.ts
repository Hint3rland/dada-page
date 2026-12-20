import { createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } from "node:crypto";
import express, { type NextFunction, type Request, type Response } from "express";
import type { PageContext as CorePageContext } from "./app.ts";
import type { Billing } from "./billing.ts";

/** Core's page helpers, plus the subscription side. */
export type PageContext = CorePageContext & { billing: Billing | null };
import { billingState, cleanOptions, FREE_PLAN, hasPaidFeatures, PAID_PLAN, type Period, type PriceInfo } from "./billing.ts";
import { planChooser } from "./plan-view.ts";
import { hashToken, newToken, type Store, type User, type Workspace } from "./db.ts";
import { freeMemberLimit, trialDays } from "./hosted.ts";
import { emailHash, makeTicket } from "./hub.ts";
import { errorBox, esc, page } from "./views.ts";

/**
 * Hosted offer: one separate Dada Page per organisation ("cells").
 *
 * The hosted site (DADA_MODE=hosted) becomes a small control plane: sign-up, subscriptions, and the list of
 * organisations. It never stores content. Each organisation gets its own complete install, made by the
 * provisioner (deploy/hosted/provisioner): its own core and database, its own library (artifact-server),
 * its own connector and Dada Write, at <slug>.<DADA_ORG_DOMAIN>, with pages on *.<slug>.<DADA_ORG_CONTENT_DOMAIN>.
 *
 * - Each organisation has its own data key (32 random bytes). The control plane keeps it wrapped with
 *   DADA_MASTER_KEY and hands it only to the provisioner, which encrypts that organisation's files with it
 *   (disk and backups). Deleting an organisation erases its key, so old backups can no longer be read.
 * - Nobody here has an account inside an organisation. Support enters only with an access the organisation
 *   gives on its own "Accès support" page (support.ts); the link lands in the support inbox below.
 * - Organisations send counts only (usage.ts): tool calls, errors, agents, numbers of pages, disk used.
 *
 * DADA_ORG_DOMAIN          e.g. dadapage.com: organisations live at <slug>.dadapage.com
 * DADA_ORG_CONTENT_DOMAIN  another registrable domain for page content, e.g. dadapage.site
 * DADA_MASTER_KEY          32 bytes in base64: wraps the organisations' data keys. Never in the repository.
 * DADA_PROVISIONER_SECRET  shared with the provisioner, on the server only.
 * DADA_OPS_ADMINS          comma-separated e-mails who see the internal dashboard (/id/ops).
 */

export const CELLS_SCHEMA = `
CREATE TABLE IF NOT EXISTS org_cells (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL UNIQUE,
  slug TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL,
  app_host TEXT NOT NULL,
  content_domain TEXT NOT NULL,
  owner_email TEXT NOT NULL,
  key_wrapped TEXT,
  token_wrapped TEXT,
  token_hash TEXT NOT NULL UNIQUE,
  setup_wrapped TEXT,
  created_at TEXT NOT NULL,
  ready_at TEXT,
  claimed_at TEXT,
  error TEXT,
  disk_bytes INTEGER,
  version TEXT,
  seen_at TEXT
);
CREATE TABLE IF NOT EXISTS cell_usage (
  cell_id TEXT NOT NULL,
  day TEXT NOT NULL,
  tool TEXT NOT NULL,
  client TEXT NOT NULL,
  calls INTEGER NOT NULL,
  errors INTEGER NOT NULL,
  ms_total INTEGER NOT NULL,
  PRIMARY KEY (cell_id, day, tool, client)
);
CREATE TABLE IF NOT EXISTS cell_snapshots (
  cell_id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  snapshot TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS cell_members (
  cell_id TEXT NOT NULL,
  email_hash TEXT NOT NULL,
  PRIMARY KEY (cell_id, email_hash)
);
CREATE INDEX IF NOT EXISTS cell_members_hash ON cell_members(email_hash);
CREATE TABLE IF NOT EXISTS cell_links (
  code_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  origin TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS cell_entries (
  cell_id TEXT NOT NULL,
  email_hash TEXT NOT NULL,
  PRIMARY KEY (cell_id, email_hash)
);
CREATE TABLE IF NOT EXISTS cell_support (
  grant_id TEXT PRIMARY KEY,
  cell_id TEXT NOT NULL,
  link_wrapped TEXT NOT NULL,
  role TEXT NOT NULL,
  reason TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  received_at TEXT NOT NULL
);
`;

/** "hosted": made and run here by the provisioner. "selfhost": a Dada Page installed elsewhere, linked by its owner. */
export type CellKind = "hosted" | "selfhost";

export type CellStatus = "pending" | "creating" | "ready" | "failed" | "deleting" | "deleted";

export interface Cell {
  id: string;
  workspace_id: string;
  slug: string;
  status: CellStatus;
  app_host: string;
  content_domain: string;
  owner_email: string;
  key_wrapped: string | null;
  token_wrapped: string | null;
  token_hash: string;
  setup_wrapped: string | null;
  created_at: string;
  ready_at: string | null;
  claimed_at: string | null;
  error: string | null;
  disk_bytes: number | null;
  version: string | null;
  seen_at: string | null;
  kind: CellKind;
  /** For a linked self-host: its address (https://…). Hosted organisations use https://<app_host>. */
  base_url: string | null;
  /** For a linked self-host: does it share usage counts and bug reports ("Aider à améliorer Dada Page")? */
  shared: number;
}

export interface CellsConfig {
  orgDomain: string;
  contentDomain: string;
  masterKey: Buffer;
  provisionerSecret: string | null;
  opsAdmins: string[];
  /** Accept http:// addresses for linked self-hosts (local tests only). */
  allowHttpLinks?: boolean;
}

export function cellsConfigFromEnv(env: NodeJS.ProcessEnv = process.env): CellsConfig | null {
  const orgDomain = env.DADA_ORG_DOMAIN?.trim().toLowerCase();
  const contentDomain = env.DADA_ORG_CONTENT_DOMAIN?.trim().toLowerCase();
  const master = env.DADA_MASTER_KEY?.trim();
  if (!orgDomain || !contentDomain || !master) return null;
  const masterKey = Buffer.from(master, "base64");
  if (masterKey.length !== 32) throw new Error("DADA_MASTER_KEY must be 32 bytes in base64 (openssl rand -base64 32)");
  return {
    orgDomain,
    contentDomain,
    masterKey,
    provisionerSecret: env.DADA_PROVISIONER_SECRET?.trim() || null,
    opsAdmins: (env.DADA_OPS_ADMINS ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean),
    allowHttpLinks: env.DADA_LINK_ALLOW_HTTP === "on",
  };
}

/** AES-256-GCM with the master key. Output: base64url of iv(12) | tag(16) | ciphertext. */
export function wrap(masterKey: Buffer, plain: Buffer): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", masterKey, iv);
  const body = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString("base64url");
}
export function unwrap(masterKey: Buffer, wrapped: string): Buffer {
  const raw = Buffer.from(wrapped, "base64url");
  const d = createDecipheriv("aes-256-gcm", masterKey, raw.subarray(0, 12));
  d.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([d.update(raw.subarray(28)), d.final()]);
}

const RESERVED = new Set(["www", "app", "id", "api", "admin", "support", "mail", "status", "ops", "docs", "help", "blog", "static", "cdn", "dada", "dadapage"]);

export function slugFor(name: string, taken: (slug: string) => boolean): string {
  const base =
    name
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 24)
      .replace(/-+$/, "") || "equipe";
  let slug = RESERVED.has(base) || base.length < 3 ? `${base}-equipe` : base;
  for (let i = 2; taken(slug); i++) slug = `${base}-${i}`;
  return slug;
}

const secretsEqual = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

export class Cells {
  constructor(
    readonly store: Store,
    readonly cfg: CellsConfig,
    readonly publicUrl: string,
  ) {
    store.db.exec(CELLS_SCHEMA);
    // Columns added after the first organisations were made.
    const cols = new Set((store.db.prepare("PRAGMA table_info(org_cells)").all() as { name: string }[]).map((c) => c.name));
    if (!cols.has("kind")) store.db.exec("ALTER TABLE org_cells ADD COLUMN kind TEXT NOT NULL DEFAULT 'hosted'");
    if (!cols.has("base_url")) store.db.exec("ALTER TABLE org_cells ADD COLUMN base_url TEXT");
    if (!cols.has("shared")) store.db.exec("ALTER TABLE org_cells ADD COLUMN shared INTEGER NOT NULL DEFAULT 0");
  }

  byWorkspace(wsId: string): Cell | null {
    return (this.store.db.prepare("SELECT * FROM org_cells WHERE workspace_id = ?").get(wsId) as unknown as Cell | undefined) ?? null;
  }
  byId(id: string): Cell | null {
    return (this.store.db.prepare("SELECT * FROM org_cells WHERE id = ?").get(id) as unknown as Cell | undefined) ?? null;
  }
  byToken(token: string): Cell | null {
    return (this.store.db.prepare("SELECT * FROM org_cells WHERE token_hash = ?").get(hashToken(token)) as unknown as Cell | undefined) ?? null;
  }
  all(): Cell[] {
    return this.store.db.prepare("SELECT * FROM org_cells ORDER BY created_at DESC").all() as unknown as Cell[];
  }
  url(cell: Cell): string {
    return cell.base_url ?? `https://${cell.app_host}`;
  }

  /** A new organisation: a slug, a data key, a token to talk back, a first-access token for its owner. */
  create(ws: Workspace, owner: User): Cell {
    const existing = this.byWorkspace(ws.id);
    if (existing) return existing;
    const slug = slugFor(ws.name, (s) => !!this.store.db.prepare("SELECT 1 FROM org_cells WHERE slug = ?").get(s));
    const token = `dct_${newToken()}`;
    const cell: Cell = {
      id: `cell_${randomBytes(8).toString("hex")}`,
      workspace_id: ws.id,
      slug,
      status: "pending",
      app_host: `${slug}.${this.cfg.orgDomain}`,
      content_domain: `${slug}.${this.cfg.contentDomain}`,
      owner_email: owner.email,
      key_wrapped: wrap(this.cfg.masterKey, randomBytes(32)),
      token_wrapped: wrap(this.cfg.masterKey, Buffer.from(token)),
      token_hash: hashToken(token),
      setup_wrapped: wrap(this.cfg.masterKey, Buffer.from(newToken())),
      created_at: new Date().toISOString(),
      ready_at: null,
      claimed_at: null,
      error: null,
      disk_bytes: null,
      version: null,
      seen_at: null,
      kind: "hosted",
      base_url: null,
      shared: 0,
    };
    this.store.db
      .prepare(
        `INSERT INTO org_cells (id, workspace_id, slug, status, app_host, content_domain, owner_email, key_wrapped, token_wrapped, token_hash, setup_wrapped, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(cell.id, ws.id, slug, cell.status, cell.app_host, cell.content_domain, cell.owner_email, cell.key_wrapped, cell.token_wrapped, cell.token_hash, cell.setup_wrapped, cell.created_at);
    return cell;
  }

  // ---------- Dada Page installed elsewhere (self-host), linked by its owner ----------

  /**
   * The address of a self-host, as typed by its owner: "dada.example.com" or "https://dada.example.com/…".
   * Only https, a real host name (no IP address, no port), so the hub never calls into a private network.
   */
  linkOrigin(raw: string): string | null {
    let s = raw.trim();
    if (!s) return null;
    if (!/^[a-z]+:\/\//i.test(s)) s = `https://${s}`;
    let u: URL;
    try {
      u = new URL(s);
    } catch {
      return null;
    }
    const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
    if (this.cfg.allowHttpLinks && local && (u.protocol === "http:" || u.protocol === "https:")) return u.origin;
    if (u.protocol !== "https:" || u.port || u.username || u.password) return null;
    const host = u.hostname.toLowerCase();
    if (!/^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host)) return null;
    if (host === new URL(this.publicUrl).hostname || host.endsWith(`.${this.cfg.orgDomain}`) || host.endsWith(`.${this.cfg.contentDomain}`)) return null;
    return u.origin;
  }

  /** A one-time code (15 min) for one person to link the self-host at this address. */
  startLink(userId: string, origin: string): string {
    const code = `dlk_${newToken()}`;
    this.store.db.prepare("DELETE FROM cell_links WHERE expires_at < ?").run(new Date().toISOString());
    this.store.db.prepare("INSERT INTO cell_links (code_hash, user_id, origin, expires_at) VALUES (?, ?, ?, ?)").run(hashToken(code), userId, origin, new Date(Date.now() + 15 * 60_000).toISOString());
    return code;
  }

  /** The address a link code was started for, while the code is still good. */
  pendingLinkOrigin(code: string): string | null {
    const row = this.store.db.prepare("SELECT origin, expires_at FROM cell_links WHERE code_hash = ?").get(hashToken(code)) as { origin: string; expires_at: string } | undefined;
    return row && row.expires_at >= new Date().toISOString() ? row.origin : null;
  }

  /** Uses up a link code. The address must be the one the person typed. */
  takeLink(code: string, origin: string): { userId: string } | null {
    const row = this.store.db.prepare("SELECT * FROM cell_links WHERE code_hash = ?").get(hashToken(code)) as { user_id: string; origin: string; expires_at: string } | undefined;
    if (!row || row.origin !== origin || row.expires_at < new Date().toISOString()) return null;
    this.store.db.prepare("DELETE FROM cell_links WHERE code_hash = ?").run(hashToken(code));
    return { userId: row.user_id };
  }

  /** A linked self-host, ready at once (nothing to make here). Returns its token, given once to the self-host. */
  createLinked(ws: Workspace, owner: User, origin: string, shared: boolean): { cell: Cell; token: string } {
    const host = new URL(origin).host;
    // Linking again (after « Délier », or a lost link): the old entry goes, a new token is made.
    for (const old of this.store.db.prepare("SELECT id FROM org_cells WHERE kind = 'selfhost' AND base_url = ? AND status != 'deleted'").all(origin) as { id: string }[]) this.setStatus(old.id, "deleted");
    const token = `dct_${newToken()}`;
    const id = `cell_${randomBytes(8).toString("hex")}`;
    const now = new Date().toISOString();
    this.store.db
      .prepare(
        `INSERT INTO org_cells (id, workspace_id, slug, status, app_host, content_domain, owner_email, token_wrapped, token_hash, created_at, ready_at, kind, base_url, shared)
         VALUES (?, ?, ?, 'ready', ?, '', ?, ?, ?, ?, ?, 'selfhost', ?, ?)`,
      )
      .run(id, ws.id, `ext-${randomBytes(6).toString("hex")}`, host, owner.email, wrap(this.cfg.masterKey, Buffer.from(token)), hashToken(token), now, now, origin, shared ? 1 : 0);
    // The person who linked it can find it in their list right away.
    this.recordEntry(this.byId(id)!, owner.email);
    return { cell: this.byId(id)!, token };
  }

  /** Someone came in through « Continuer avec Dada Page ». A self-host shows in their list only after that. */
  recordEntry(cell: Cell, email: string): void {
    if (cell.kind !== "selfhost") return;
    this.store.db.prepare("INSERT OR IGNORE INTO cell_entries (cell_id, email_hash) VALUES (?, ?)").run(cell.id, emailHash(email));
  }

  /** What the provisioner needs to make or remove each organisation. Secrets travel only on this call. */
  jobs(): Record<string, unknown>[] {
    const out: Record<string, unknown>[] = [];
    for (const c of this.store.db.prepare("SELECT * FROM org_cells WHERE status IN ('pending', 'creating', 'deleting')").all() as unknown as Cell[]) {
      if (c.status === "deleting") {
        out.push({ id: c.id, action: "delete", slug: c.slug });
        continue;
      }
      out.push({
        id: c.id,
        action: "create",
        slug: c.slug,
        name: this.store.workspace(c.workspace_id)?.name ?? c.slug,
        app_host: c.app_host,
        content_domain: c.content_domain,
        owner_email: c.owner_email,
        data_key: unwrap(this.cfg.masterKey, c.key_wrapped!).toString("base64"),
        cell_token: unwrap(this.cfg.masterKey, c.token_wrapped!).toString(),
        setup_token: c.setup_wrapped ? unwrap(this.cfg.masterKey, c.setup_wrapped).toString() : null,
        hub_url: this.publicUrl,
        usage_url: `${this.publicUrl}/id/cells/usage`,
        support_url: `${this.publicUrl}/id/cells/support`,
      });
    }
    return out;
  }

  /** What the organisation pays for, sent back to it after each usage push (it applies the limits itself). */
  planOf(c: Cell): { name: string; status: string | null; max_members: number; options: string[]; credits_cents: number } {
    const ws = this.store.workspace(c.workspace_id);
    const paid = ws ? hasPaidFeatures(ws) : false;
    const state = billingState(this.store, c.workspace_id);
    return { name: paid ? PAID_PLAN : FREE_PLAN, status: ws?.plan_status ?? null, max_members: freeMemberLimit(), options: paid ? state.options : [], credits_cents: state.credits_cents };
  }

  /** People in the organisation, as it last reported (what the subscription bills). */
  peopleOf(wsId: string): number | null {
    const c = this.byWorkspace(wsId);
    if (!c) return null;
    const row = this.store.db.prepare("SELECT snapshot FROM cell_snapshots WHERE cell_id = ?").get(c.id) as { snapshot: string } | undefined;
    if (!row) return null;
    const n = Number((JSON.parse(row.snapshot) as { people?: unknown }).people);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
  }

  /** The data key, for the provisioner only (unlocking an organisation's encrypted folder after a restart). */
  dataKey(id: string): Buffer | null {
    const c = this.byId(id);
    return c?.key_wrapped && c.status !== "deleted" ? unwrap(this.cfg.masterKey, c.key_wrapped) : null;
  }

  setStatus(id: string, status: CellStatus, extra: { error?: string; disk_bytes?: number; version?: string } = {}): Cell | null {
    const c = this.byId(id);
    if (!c) return null;
    const now = new Date().toISOString();
    this.store.db
      .prepare("UPDATE org_cells SET status = ?, error = ?, ready_at = COALESCE(ready_at, ?), disk_bytes = COALESCE(?, disk_bytes), version = COALESCE(?, version) WHERE id = ?")
      .run(status, extra.error?.slice(0, 500) ?? null, status === "ready" ? now : null, extra.disk_bytes ?? null, extra.version?.slice(0, 40) ?? null, id);
    if (status === "deleted") {
      // Crypto-shredding: without its key, nothing left of this organisation (backups included) can be read.
      this.store.db.prepare("UPDATE org_cells SET key_wrapped = NULL, token_wrapped = NULL, setup_wrapped = NULL WHERE id = ?").run(id);
      this.store.db.prepare("DELETE FROM cell_support WHERE cell_id = ?").run(id);
    }
    return this.byId(id);
  }

  /** A creation that stopped half way: ask the provisioner to try again. Same folder, same key, same data. */
  retry(id: string): boolean {
    return this.store.db.prepare("UPDATE org_cells SET status = 'pending', error = NULL WHERE id = ? AND status = 'failed'").run(id).changes > 0;
  }

  requestDelete(id: string): void {
    // A self-host has nothing here to remove: the link just ends.
    const linked = this.byId(id);
    if (linked?.kind === "selfhost") {
      this.setStatus(id, "deleted");
      this.store.db.prepare("UPDATE memberships SET status = 'disabled' WHERE workspace_id = ?").run(linked.workspace_id);
      this.store.db.prepare("DELETE FROM cell_entries WHERE cell_id = ?").run(id);
      this.store.db.prepare("DELETE FROM cell_members WHERE cell_id = ?").run(id);
      this.store.db.prepare("DELETE FROM cell_snapshots WHERE cell_id = ?").run(id);
      this.store.db.prepare("DELETE FROM cell_usage WHERE cell_id = ?").run(id);
      return;
    }
    this.store.db.prepare("UPDATE org_cells SET status = 'deleting' WHERE id = ? AND status NOT IN ('deleted')").run(id);
  }

  /** The owner's one-time first access, until someone has signed in to the organisation. */
  firstAccess(cell: Cell): string | null {
    if (cell.claimed_at || !cell.setup_wrapped) return null;
    return `${this.url(cell)}/id/setup/${unwrap(this.cfg.masterKey, cell.setup_wrapped).toString()}`;
  }

  /** Counts from an organisation. Each day's numbers replace that day's previous numbers. */
  recordUsage(cell: Cell, body: Record<string, unknown>): number {
    // A self-host shares counts only when its owner turned on « Aider à améliorer Dada Page ».
    const counts = cell.kind !== "selfhost" || body.share === true;
    if (cell.kind === "selfhost") {
      this.store.db.prepare("UPDATE org_cells SET shared = ? WHERE id = ?").run(counts ? 1 : 0, cell.id);
      if (!counts) this.store.db.prepare("DELETE FROM cell_usage WHERE cell_id = ?").run(cell.id);
    }
    const tools = counts && Array.isArray(body.tools) ? body.tools.slice(0, 2000) : [];
    const put = this.store.db.prepare(
      "INSERT OR REPLACE INTO cell_usage (cell_id, day, tool, client, calls, errors, ms_total) VALUES (?, ?, ?, ?, ?, ?, ?)",
    );
    let kept = 0;
    for (const t of tools) {
      const o = (t ?? {}) as Record<string, unknown>;
      if (typeof o.day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(o.day)) continue;
      if (typeof o.tool !== "string" || !/^[a-z][a-z0-9_]{0,63}$/.test(o.tool)) continue;
      const client = typeof o.client === "string" && /^[A-Za-z]{1,20}$/.test(o.client) ? o.client : "autre";
      const n = (v: unknown) => Math.max(0, Math.floor(Number(v) || 0));
      put.run(cell.id, o.day, o.tool, client, n(o.calls), n(o.errors), n(o.ms_total));
      kept++;
    }
    const snap = (body.snapshot ?? {}) as Record<string, unknown>;
    const items: Record<string, number> = {};
    for (const [k, v] of Object.entries((snap.items ?? {}) as Record<string, unknown>)) if (/^[a-z]{1,20}$/.test(k)) items[k] = Math.max(0, Math.floor(Number(v) || 0));
    const version = typeof snap.version === "string" ? snap.version.slice(0, 40) : "";
    const clean = !counts ? { version } : {
      version,
      people: Math.floor(Number(snap.people) || 0),
      agents: Math.floor(Number(snap.agents) || 0),
      agents_active_7d: Math.floor(Number(snap.agents_active_7d) || 0),
      items,
      folders: Math.floor(Number(snap.folders) || 0),
      storage_bytes: Math.floor(Number(snap.storage_bytes) || 0),
      open_reports: Math.floor(Number(snap.open_reports) || 0),
    };
    if (Array.isArray(body.members)) {
      const hashes = body.members.filter((h): h is string => typeof h === "string" && /^[0-9a-f]{64}$/.test(h)).slice(0, 10_000);
      this.store.db.prepare("DELETE FROM cell_members WHERE cell_id = ?").run(cell.id);
      const add = this.store.db.prepare("INSERT OR IGNORE INTO cell_members (cell_id, email_hash) VALUES (?, ?)");
      for (const h of hashes) add.run(cell.id, h);
    }
    const now = new Date().toISOString();
    this.store.db.prepare("INSERT OR REPLACE INTO cell_snapshots (cell_id, at, snapshot) VALUES (?, ?, ?)").run(cell.id, now, JSON.stringify(clean));
    // Someone has signed in to the organisation: its first-access link is no longer needed.
    if (cell.kind === "hosted" && (("people" in clean ? clean.people : 0) ?? 0) > 0 && !cell.claimed_at) this.store.db.prepare("UPDATE org_cells SET claimed_at = ?, setup_wrapped = NULL WHERE id = ?").run(now, cell.id);
    this.store.db.prepare("UPDATE org_cells SET seen_at = ? WHERE id = ?").run(now, cell.id);
    return kept;
  }

  /** Ready organisations a person belongs to: the ones they made, and the ones that list them as a member. */
  orgsOf(email: string): Cell[] {
    return this.orgsOfHash(emailHash(email));
  }
  /**
   * A self-host could claim anyone as a member. So it shows in a person's list only once they came in
   * through « Continuer avec Dada Page » (or linked it), and while it still lists them.
   */
  orgsOfHash(hash: string): Cell[] {
    const has = (table: string, c: Cell) => !!this.store.db.prepare(`SELECT 1 FROM ${table} WHERE cell_id = ? AND email_hash = ?`).get(c.id, hash);
    return (this.store.db.prepare("SELECT * FROM org_cells WHERE status = 'ready' ORDER BY created_at").all() as unknown as Cell[]).filter((c) =>
      c.kind === "selfhost"
        ? has("cell_entries", c) && (emailHash(c.owner_email) === hash || has("cell_members", c))
        : emailHash(c.owner_email) === hash || has("cell_members", c),
    );
  }
  orgName(cell: Cell): string {
    return this.store.workspace(cell.workspace_id)?.name ?? cell.slug;
  }
  cellToken(cell: Cell): string | null {
    return cell.token_wrapped ? unwrap(this.cfg.masterKey, cell.token_wrapped).toString() : null;
  }

  recordSupport(cell: Cell, body: Record<string, unknown>): boolean {
    const grant = typeof body.grant === "string" && /^sup_[a-f0-9]{8,40}$/.test(body.grant) ? body.grant : null;
    const link = typeof body.link === "string" ? body.link : "";
    // The link must point into this organisation, nowhere else.
    if (!grant || !link.startsWith(`${this.url(cell)}/id/support/enter/`)) return false;
    const expires = typeof body.expires_at === "string" && !Number.isNaN(Date.parse(body.expires_at)) ? body.expires_at : new Date(Date.now() + 3600_000).toISOString();
    this.store.db
      .prepare("INSERT OR REPLACE INTO cell_support (grant_id, cell_id, link_wrapped, role, reason, expires_at, received_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(grant, cell.id, wrap(this.cfg.masterKey, Buffer.from(link)), body.role === "admin" ? "admin" : "member", String(body.reason ?? "").slice(0, 500), expires, new Date().toISOString());
    return true;
  }

  supportInbox(): { grant_id: string; cell: Cell; link: string; role: string; reason: string; expires_at: string; received_at: string }[] {
    const rows = this.store.db.prepare("SELECT * FROM cell_support WHERE expires_at > ? ORDER BY received_at DESC").all(new Date().toISOString()) as {
      grant_id: string;
      cell_id: string;
      link_wrapped: string;
      role: string;
      reason: string;
      expires_at: string;
      received_at: string;
    }[];
    return rows
      .map((r) => ({ ...r, cell: this.byId(r.cell_id)!, link: unwrap(this.cfg.masterKey, r.link_wrapped).toString() }))
      .filter((r) => r.cell);
  }

  /** May the front web server get a certificate for this name? */
  tlsAllowed(domain: string, controlHost: string): boolean {
    const d = domain.toLowerCase();
    if (d === controlHost) return true;
    // Never a certificate for a self-host: it lives on its own server.
    const live = "status IN ('creating', 'ready') AND kind = 'hosted'";
    if (this.store.db.prepare(`SELECT 1 FROM org_cells WHERE app_host = ? AND ${live}`).get(d)) return true;
    const dot = d.indexOf(".");
    if (dot < 0 || !/^[0-9a-f]{32,64}$/.test(d.slice(0, dot))) return false;
    return !!this.store.db.prepare(`SELECT 1 FROM org_cells WHERE content_domain = ? AND ${live}`).get(d.slice(dot + 1));
  }
}

// ---------------------------------------------------------------------------------------------------------
// Routes

/** On the control plane, these paths stay. Everything else (library, pages, agents) lives in organisations. */
const CONTROL_PATHS =
  /^\/id\/(login|logout|oauth|signup|space|welcome|ready|no-access|billing|orgs|ops|assets|healthz|cells|internal\/cells|switch|hub)(\/|$)|^\/id\/?$|^\/$/;

export function cellRoutes(ctx: PageContext, cells: Cells): express.Router {
  const { store, form, sameOrigin, currentUser, requireUser } = ctx;
  const router = express.Router();
  const controlHost = new URL(ctx.config.publicUrl).hostname;

  const ops = (req: Request, res: Response): User | null => {
    // Ops admins need no organisation of their own.
    const user = currentUser(req);
    if (!user) {
      res.redirect(`/id/login?next=${encodeURIComponent(req.originalUrl)}`);
      return null;
    }
    if (!cells.cfg.opsAdmins.includes(user.email.toLowerCase())) {
      res.status(404).send(page({ title: "Introuvable", user, body: `<h1>Introuvable</h1>` }));
      return null;
    }
    return user;
  };
  const provisionerOk = (req: Request) => {
    const s = req.get("x-dada-provisioner-secret");
    return !!cells.cfg.provisionerSecret && !!s && secretsEqual(s, cells.cfg.provisionerSecret);
  };
  const fromCell = (req: Request): Cell | null => {
    const auth = req.get("authorization") ?? "";
    const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    const cell = token ? cells.byToken(token) : null;
    return cell && cell.status !== "deleted" && (req.body?.cell === undefined || req.body.cell === cell.id) ? cell : null;
  };

  // Nothing but sign-up, organisations and billing on the control plane.
  router.use((req: Request, res: Response, next: NextFunction) => {
    if (CONTROL_PATHS.test(req.path)) return next();
    if (req.path.startsWith("/id/") && req.method !== "GET") return res.status(404).end();
    res.redirect("/id/orgs");
  });
  router.get(["/", "/id", "/id/ready"], (req, res) => res.redirect(currentUser(req) ? "/id/orgs" : "/id/login?next=%2Fid%2Forgs"));

  // ---------- the person's organisations ----------
  router.get("/id/orgs", (req, res) => {
    // People invited into an organisation have no team here: only signed in.
    const user = currentUser(req);
    if (!user) return res.redirect(`/id/login?next=${encodeURIComponent("/id/orgs")}`);
    const rows: { ws: Workspace; role: string; cell: Cell | null }[] = store.membershipsOf(user.id).map((m) => {
      const ws = store.workspace(m.workspace_id)!;
      let cell = cells.byWorkspace(ws.id);
      // Organisations made before cells existed get one now (owners only).
      if (!cell && m.role === "owner") cell = cells.create(ws, user);
      return { ws, role: m.role, cell };
    });
    // Organisations the person was invited into (they list their members, as hashes).
    for (const cell of cells.orgsOf(user.email)) {
      if (rows.some((r) => r.cell?.id === cell.id)) continue;
      rows.push({ ws: store.workspace(cell.workspace_id)!, role: "invited", cell });
    }
    res.send(orgsPage(user, rows, cells, req.query.linked ? "C'est relié. Votre Dada Page apparaît maintenant ici et dans le sélecteur d'organisations." : req.query.unlinked ? "C'est délié." : undefined));
  });

  // ---------- a Dada Page installed elsewhere (self-host), linked to this account ----------
  // A person with no organisation of their own yet can link one: signed in is enough.
  const signedIn = (req: Request, res: Response): User | null => {
    const user = currentUser(req);
    if (!user) res.redirect(`/id/login?next=${encodeURIComponent(req.originalUrl)}`);
    return user;
  };
  router.get("/id/orgs/link", (req, res) => {
    const user = signedIn(req, res);
    if (!user) return;
    res.send(linkPage(String(req.query.url ?? "")));
  });
  router.post("/id/orgs/link", form, sameOrigin, (req, res) => {
    const user = signedIn(req, res);
    if (!user) return;
    const typed = String(req.body?.url ?? "");
    const origin = cells.linkOrigin(typed);
    if (!origin) return res.status(400).send(linkPage(typed, "Cette adresse ne convient pas. Tapez l'adresse de votre Dada Page, par exemple dada.mon-studio.com (en https)."));
    // The person confirms on the self-host itself, where only its owner can say yes.
    const code = cells.startLink(user.id, origin);
    res.redirect(303, `${origin}/id/hub/link?${new URLSearchParams({ code, hub: ctx.config.publicUrl })}`);
  });
  // The self-host's server claims its link. We call it back at the typed address to be sure it is the one.
  router.post("/id/cells/link/claim", express.json({ limit: "8kb" }), async (req, res) => {
    const code = String(req.body?.code ?? "");
    const origin = cells.linkOrigin(String(req.body?.origin ?? ""));
    const name = String(req.body?.name ?? "").trim().slice(0, 80) || "Dada Page";
    if (!/^dlk_[A-Za-z0-9_-]{16,80}$/.test(code) || !origin) return res.status(400).json({ error: "bad request" });
    // We only ever call an address a signed-in person typed here, never one the request brings.
    const started = cells.pendingLinkOrigin(code);
    if (!started) return res.status(410).json({ error: "expired" });
    if (started !== origin) return res.status(403).json({ error: "not confirmed by that address" });
    try {
      const check = await fetch(`${started}/id/hub/link/check?code=${encodeURIComponent(code)}`, { redirect: "manual", signal: AbortSignal.timeout(8000) });
      if (check.status !== 200) return res.status(403).json({ error: "not confirmed by that address" });
    } catch {
      return res.status(502).json({ error: "address unreachable" });
    }
    const taken = cells.takeLink(code, origin);
    const user = taken ? store.userById(taken.userId) : null;
    if (!user) return res.status(410).json({ error: "expired" });
    const ws = store.createWorkspace(name, FREE_PLAN);
    store.addMember(ws.id, user.id, "owner");
    const { cell, token } = cells.createLinked(ws, user, origin, req.body?.share === true);
    res.json({ cell_id: cell.id, cell_token: token, hub_url: ctx.config.publicUrl });
  });
  // The self-host ends the link from its side.
  router.post("/id/cells/unlink", express.json({ limit: "4kb" }), (req, res) => {
    const cell = fromCell(req);
    if (!cell || cell.kind !== "selfhost") return res.status(401).json({ error: "unauthorized" });
    cells.requestDelete(cell.id);
    res.json({ ok: true });
  });
  // Or the owner ends it from here.
  router.post("/id/orgs/:ws/unlink", form, sameOrigin, (req, res) => {
    const o = owned(req, res);
    if (!o) return;
    const cell = cells.byWorkspace(o.ws.id);
    if (cell?.kind === "selfhost") cells.requestDelete(cell.id);
    res.redirect(303, "/id/orgs?unlinked=1");
  });

  router.get("/id/orgs/:ws", (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    const m = store.membership(String(req.params.ws), user.id);
    const cell = m ? cells.byWorkspace(m.workspace_id) : null;
    if (!m || !cell) return res.redirect("/id/orgs");
    const ws = store.workspace(m.workspace_id)!;
    const wsPath = `/id/orgs/${encodeURIComponent(m.workspace_id)}`;
    const back = Boolean(req.query.checkout);
    // A new organisation: the owner chooses the subscription while the space is being prepared.
    if (needsPlan(ws) && m.role === "owner" && !back && cell.status !== "failed") return res.redirect(`${wsPath}/plan`);
    // Just created and now ready: straight in, no extra click (once the subscription is confirmed).
    if (req.query.go && cell.status === "ready" && !needsPlan(ws)) return res.redirect(`${wsPath}/open`);
    res.send(orgStatusPage(user, ws, cell, cells, m.role === "owner", needsPlan(ws)));
  });

  // ---------- subscription at sign-up: trial with the card given now ----------
  // A linked self-host is free: no subscription here.
  const needsPlan = (ws: Workspace) => Boolean(ctx.billing) && !hasPaidFeatures(ws) && cells.byWorkspace(ws.id)?.kind !== "selfhost";
  const owned = (req: Request, res: Response) => {
    const user = requireUser(req, res);
    if (!user) return null;
    const m = store.membership(String(req.params.ws), user.id);
    if (!m || m.role !== "owner") {
      res.redirect("/id/orgs");
      return null;
    }
    return { user, ws: store.workspace(m.workspace_id)! };
  };
  // The old team billing page: on the hosted site, each organisation has its own plan page.
  router.get("/id/billing", (req, res) => {
    const user = currentUser(req);
    if (!user) return res.redirect("/id/login?next=%2Fid%2Forgs");
    const ws = ctx.currentWorkspace(req, user)?.workspace;
    const owner = ws && store.membership(ws.id, user.id)?.role === "owner";
    res.redirect(owner ? `/id/orgs/${encodeURIComponent(ws.id)}/plan` : "/id/orgs");
  });
  // From inside an organisation: its "Abonnement" link names the cell, not the hub's id.
  router.get("/id/orgs/cell/:cell/plan", (req, res) => {
    const cell = cells.byId(String(req.params.cell));
    res.redirect(cell ? `/id/orgs/${encodeURIComponent(cell.workspace_id)}/plan` : "/id/orgs");
  });
  router.get("/id/orgs/:ws/plan", async (req, res) => {
    const o = owned(req, res);
    if (!o) return;
    if (!ctx.billing || cells.byWorkspace(o.ws.id)?.kind === "selfhost") return res.redirect(`/id/orgs/${encodeURIComponent(o.ws.id)}`);
    if (!needsPlan(o.ws)) {
      // Already subscribed: the same screen, to change the rhythm or the storage.
      const [prices, trialEnd] = await Promise.all([ctx.billing.prices().catch(() => null), ctx.billing.trialEnd(o.ws)]);
      return res.send(managePage(o.ws, billingState(store, o.ws.id), prices, trialEnd, req.query.status === "saved" ? "C'est enregistré." : undefined));
    }
    const prices = await ctx.billing!.prices().catch(() => null);
    res.send(planPage(o.ws, prices, trialDays(), req.query.status === "cancel" ? "Rien n'a été prélevé. Choisissez une formule pour commencer." : undefined));
  });
  router.post("/id/orgs/:ws/plan", form, sameOrigin, async (req, res) => {
    const o = owned(req, res);
    if (!o) return;
    if (!ctx.billing) return res.redirect(303, `/id/orgs/${encodeURIComponent(o.ws.id)}`);
    const period: Period = req.body?.period === "month" ? "month" : "6m";
    const path = `/id/orgs/${encodeURIComponent(o.ws.id)}`;
    if (!needsPlan(o.ws)) {
      try {
        await ctx.billing.changePlan(o.ws, period, cleanOptions(req.body?.option));
        return res.redirect(303, `${path}/plan?status=saved`);
      } catch (error) {
        console.error("change plan:", error);
        const prices = await ctx.billing.prices().catch(() => null);
        return res.status(502).send(managePage(o.ws, billingState(store, o.ws.id), prices, null, undefined, "Le changement n'a pas pu se faire. Rien n'a changé ; réessayez dans un instant."));
      }
    }
    try {
      const url = await ctx.billing!.checkoutUrl(o.ws, o.user.email, {
        period,
        options: cleanOptions(req.body?.option),
        trialDays: trialDays(),
        successPath: `${path}?go=1&checkout=done`,
        cancelPath: `${path}/plan?status=cancel`,
      });
      res.redirect(303, url);
    } catch (error) {
      console.error("sign-up checkout:", error);
      const prices = await ctx.billing!.prices().catch(() => null);
      res.status(502).send(planPage(o.ws, prices, trialDays(), "Le paiement n'a pas pu démarrer. Réessayez dans un instant."));
    }
  });

  // Card, invoices and cancelling: Stripe's own portal, for this organisation.
  router.post("/id/orgs/:ws/portal", form, sameOrigin, async (req, res) => {
    const o = owned(req, res);
    if (!o) return;
    if (!ctx.billing || !o.ws.billing_customer_id) return res.redirect(303, `/id/orgs/${encodeURIComponent(o.ws.id)}/plan`);
    try {
      res.redirect(303, await ctx.billing.portalUrl(o.ws, `/id/orgs/${encodeURIComponent(o.ws.id)}/plan`));
    } catch (error) {
      console.error("org portal:", error);
      res.redirect(303, `/id/orgs/${encodeURIComponent(o.ws.id)}/plan`);
    }
  });

  router.get("/id/orgs/:ws/open", (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    const m = store.membership(String(req.params.ws), user.id);
    const cell = m ? cells.byWorkspace(m.workspace_id) : null;
    if (!m || !cell || cell.status !== "ready") return res.redirect(`/id/orgs/${encodeURIComponent(String(req.params.ws))}`);
    if (needsPlan(store.workspace(m.workspace_id)!)) return res.redirect(`/id/orgs/${encodeURIComponent(m.workspace_id)}`);
    // Everyone, the owner's first visit included, comes in with this site's sign-in: no second code.
    res.redirect(`${cells.url(cell)}/id/hub/start`);
  });

  // ---------- one sign-in for every organisation ----------
  // An organisation sends the person here; they come back signed in, with a 60-second ticket for that organisation only.
  router.get("/id/hub/sso", async (req, res) => {
    const user = currentUser(req);
    if (!user) return res.redirect(`/id/login?next=${encodeURIComponent(req.originalUrl)}`);
    const cell = cells.byId(String(req.query.cell ?? ""));
    const token = cell && cell.status === "ready" ? cells.cellToken(cell) : null;
    const state = String(req.query.state ?? "");
    if (!cell || !token || !/^[A-Za-z0-9_-]{16,64}$/.test(state)) return res.redirect("/id/orgs");
    const next = String(req.query.next ?? "/");
    const ticket = await makeTicket(token, cell.id, state, user, next.startsWith("/") && !next.startsWith("//") ? next : "/");
    cells.recordEntry(cell, user.email);
    res.redirect(`${cells.url(cell)}/id/hub/callback?ticket=${encodeURIComponent(ticket)}`);
  });

  // An organisation asks what it pays for, to show it in its own settings. No card, no address: only the plan.
  router.get("/id/cells/plan", async (req, res) => {
    const cell = fromCell(req);
    if (!cell) return res.status(401).json({ error: "unauthorized" });
    const ws = store.workspace(cell.workspace_id);
    if (!ws || cell.kind === "selfhost") return res.status(404).json({ error: "no organisation" });
    const state = billingState(store, ws.id);
    const paid = hasPaidFeatures(ws);
    const [prices, trialEnd] = ctx.billing && paid
      ? await Promise.all([ctx.billing.prices().catch(() => null), ctx.billing.trialEnd(ws).catch(() => null)])
      : [null, null];
    const period = state.period ?? "month";
    const amount = (key: string) => prices?.get(key)?.unit_amount ?? null;
    const seat = amount(`dada_seat_${period}`);
    const options = state.options.map((o) => ({ id: o, amount: amount(`dada_${o}_${period}`) }));
    const seats = Math.max(1, state.seats);
    const total = seat === null || options.some((o) => o.amount === null) ? null : seat * seats + options.reduce((n, o) => n + (o.amount ?? 0), 0);
    res.json({
      paid,
      status: ws.plan_status ?? null,
      period: state.period,
      seats,
      seat_amount: seat,
      options,
      total,
      currency: prices?.values().next().value?.currency ?? "usd",
      trial_end: trialEnd ? trialEnd.toISOString() : null,
      manage_url: `${cells.publicUrl}/id/orgs/cell/${encodeURIComponent(cell.id)}/plan`,
    });
  });

  // An organisation asks for one person's organisations (for its switcher). The person is named by a hash.
  router.get("/id/cells/orgs", (req, res) => {
    const cell = fromCell(req);
    if (!cell) return res.status(401).json({ error: "unauthorized" });
    const hash = String(req.query.email_hash ?? "");
    if (!/^[0-9a-f]{64}$/.test(hash)) return res.status(400).json({ error: "bad hash" });
    const orgs = cells.orgsOfHash(hash).map((c) => ({ name: cells.orgName(c), url: c.id === cell.id ? cells.url(c) : `${cells.url(c)}/id/hub/start`, current: c.id === cell.id }));
    res.json({ orgs });
  });

  // ---------- provisioner (private: the server itself) ----------
  router.get("/id/internal/cells/jobs", (req, res) => {
    if (!provisionerOk(req)) return res.status(401).json({ error: "unauthorized" });
    res.json({ jobs: cells.jobs() });
  });
  router.get("/id/internal/cells/:id/key", (req, res) => {
    if (!provisionerOk(req)) return res.status(401).json({ error: "unauthorized" });
    const key = cells.dataKey(String(req.params.id));
    if (!key) return res.status(404).json({ error: "unknown" });
    res.json({ data_key: key.toString("base64") });
  });
  router.post("/id/internal/cells/:id/status", express.json(), (req, res) => {
    if (!provisionerOk(req)) return res.status(401).json({ error: "unauthorized" });
    const status = String(req.body?.status ?? "") as CellStatus;
    if (!["creating", "ready", "failed", "deleted"].includes(status)) return res.status(400).json({ error: "bad status" });
    const cell = cells.setStatus(String(req.params.id), status, {
      error: typeof req.body.error === "string" ? req.body.error : undefined,
      disk_bytes: Number.isFinite(req.body.disk_bytes) ? Number(req.body.disk_bytes) : undefined,
      version: typeof req.body.version === "string" ? req.body.version : undefined,
    });
    if (!cell) return res.status(404).json({ error: "unknown" });
    res.json({ ok: true, status: cell.status });
  });
  // The front web server asks before getting a certificate (on-demand TLS).
  router.get("/id/internal/cells/tls-ok", (req, res) => {
    res.status(cells.tlsAllowed(String(req.query.domain ?? ""), controlHost) ? 200 : 404).end();
  });

  // ---------- from organisations (public, each with its own token) ----------
  router.post("/id/cells/usage", express.json({ limit: "512kb" }), (req, res) => {
    const cell = fromCell(req);
    if (!cell) return res.status(401).json({ error: "unauthorized" });
    const kept = cells.recordUsage(cell, req.body ?? {});
    // A self-host has no subscription here: no plan, no limits sent back.
    if (cell.kind === "selfhost") return res.json({ ok: true, kept });
    // The subscription follows the number of people the organisation reports.
    const ws = store.workspace(cell.workspace_id);
    if (ctx.billing && ws) void ctx.billing.syncSeats(ws).catch((e) => console.error("billing seats:", e instanceof Error ? e.message : e));
    res.json({ ok: true, kept, plan: cells.planOf(cell) });
  });
  router.post("/id/cells/support", express.json({ limit: "16kb" }), (req, res) => {
    const cell = fromCell(req);
    if (!cell) return res.status(401).json({ error: "unauthorized" });
    if (!cells.recordSupport(cell, req.body ?? {})) return res.status(400).json({ error: "bad request" });
    res.json({ ok: true });
  });

  // ---------- internal dashboard ----------
  router.get("/id/ops", (req, res) => {
    const user = ops(req, res);
    if (!user) return;
    res.send(opsPage(user, cells, Math.min(90, Math.max(1, Number(req.query.days) || 7))));
  });
  router.post("/id/ops/cells/:id/retry", form, sameOrigin, (req, res) => {
    const user = ops(req, res);
    if (!user) return;
    if (!cells.byId(String(req.params.id))) return res.status(404).end();
    cells.retry(String(req.params.id));
    res.redirect(303, "/id/ops");
  });
  router.post("/id/ops/cells/:id/delete", form, sameOrigin, (req, res) => {
    const user = ops(req, res);
    if (!user) return;
    const cell = cells.byId(String(req.params.id));
    if (!cell) return res.status(404).end();
    if (String(req.body.confirm ?? "") !== cell.slug) {
      return res.status(400).send(opsPage(user, cells, 7, `Pour supprimer, tape exactement « ${cell.slug} ».`));
    }
    cells.requestDelete(cell.id);
    res.redirect(303, "/id/ops");
  });

  return router;
}

/** The control plane's own small menu (the library's menu would lead nowhere here). */
const controlNav = (ops = false) =>
  `<p class="hint" style="display:flex;gap:16px"><a class="link" href="/id/orgs">Organisations</a>${ops ? `<a class="link" href="/id/ops">Tableau interne</a>` : ""}<a class="link" href="/id/logout">Se déconnecter</a></p>`;

const statusLabel: Record<CellStatus, string> = {
  pending: "En préparation",
  creating: "En préparation",
  ready: "Prête",
  failed: "Problème",
  deleting: "Suppression en cours",
  deleted: "Supprimée",
};
const tag = (s: CellStatus) => `<span class="tag${s === "failed" || s === "deleting" || s === "deleted" ? " red" : ""}">${statusLabel[s]}</span>`;

function orgsPage(user: User, rows: { ws: Workspace; role: string; cell: Cell | null }[], cells: Cells, note?: string): string {
  const cards = rows
    .filter(({ cell }) => cell?.status !== "deleted")
    .map(({ ws, cell, role }) => {
      if (cell?.kind === "selfhost") {
        const open = role === "owner" ? `/id/orgs/${esc(ws.id)}/open` : `${esc(cells.url(cell))}/id/hub/start`;
        return `<a class="card" href="${open}"><b>${esc(ws.name)}</b><span>${esc(cell.app_host)}</span><span class="tag">Installée ailleurs</span></a>`;
      }
      const where = cell ? `<span>${esc(cell.app_host)}</span>` : "<span>Pas encore créée</span>";
      const action =
        role === "invited" && cell ? `${esc(cells.url(cell))}/id/hub/start` : cell?.status === "ready" ? `/id/orgs/${esc(ws.id)}/open` : `/id/orgs/${esc(ws.id)}`;
      return `<a class="card" href="${action}"><b>${esc(ws.name)}</b>${where}${cell ? tag(cell.status) : ""}</a>`;
    })
    .join("");
  return page({
    title: "Organisations",
    user: null,
    body: `${controlNav(cells.cfg.opsAdmins.includes(user.email.toLowerCase()))}<h1>Vos organisations</h1><p class="lead">Chaque organisation a son propre Dada Page, séparé des autres : sa base, sa bibliothèque, sa clé de chiffrement. Personne chez Dada Page n'y a de compte.</p>
${note ? `<div class="note">${esc(note)}</div>` : ""}<div class="cards">${cards}<a class="card" href="/id/space"><b>+ Nouvelle organisation</b><span>Pour une autre équipe ou un autre client.</span></a><a class="card" href="/id/orgs/link"><b>+ Relier une Dada Page installée ailleurs</b><span>Votre propre serveur : retrouvez-la ici et entrez avec ce compte.</span></a></div>${
    rows.some((r) => r.cell?.kind === "selfhost" && r.cell.status === "ready" && r.role === "owner")
      ? `<p class="hint">Pour délier une Dada Page installée ailleurs : ${rows
          .filter((r) => r.cell?.kind === "selfhost" && r.cell.status === "ready" && r.role === "owner")
          .map((r) => `<a class="link" href="/id/orgs/${esc(r.ws.id)}">${esc(r.ws.name)}</a>`)
          .join(" · ")}</p>`
      : ""
  }`,
  });
}

function linkPage(url: string, error?: string): string {
  return page({
    title: "Relier une Dada Page",
    user: null,
    body: `${controlNav()}<h1>Relier une Dada Page installée ailleurs</h1>
<p class="lead">Vous avez installé Dada Page sur votre propre serveur ? Reliez-la à ce compte pour la retrouver dans « Vos organisations », passer de l'une à l'autre et y entrer avec « Continuer avec Dada Page ».</p>${errorBox(error)}
<form method="post" action="/id/orgs/link"><label for="url">Adresse de votre Dada Page</label><input id="url" name="url" value="${esc(url)}" placeholder="dada.mon-studio.com" required autofocus>
<button class="btn primary inline">Continuer</button></form>
<p class="hint">Vous confirmerez sur votre Dada Page, avec un compte propriétaire. Par défaut, elle n'envoie ici que son nom, sa version et les e-mails de ses membres en empreinte (illisibles). Jamais son contenu.</p>`,
  });
}

function planPage(ws: Workspace, prices: Map<string, PriceInfo> | null, trial: number, error?: string, seats = 1): string {
  return page({
    title: "Abonnement",
    user: null,
    wide: true,
    body: `${controlNav()}${planChooser({ action: `/id/orgs/${ws.id}/plan`, orgName: ws.name, prices, trialDays: trial, seats, error, launch: process.env["DADA_OFFRE"]?.trim() || undefined })}`,
  });
}

function managePage(ws: Workspace, state: ReturnType<typeof billingState>, prices: Map<string, PriceInfo> | null, trialEnd: Date | null, note?: string, error?: string): string {
  return page({
    title: "Abonnement",
    user: null,
    wide: true,
    body: `${controlNav()}${planChooser({
      action: `/id/orgs/${ws.id}/plan`,
      orgName: ws.name,
      prices,
      trialDays: 0,
      seats: Math.max(1, state.seats),
      note,
      error,
      launch: process.env["DADA_OFFRE"]?.trim() || undefined,
      manage: { period: state.period ?? "6m", option: state.options.find((o) => o.startsWith("storage_")) ?? "", trialEnd, portalAction: ws.billing_customer_id ? `/id/orgs/${ws.id}/portal` : undefined },
    })}`,
  });
}

function orgStatusPage(user: User, ws: Workspace, cell: Cell, cells: Cells, owner: boolean, unpaid = false): string {
  if (cell.kind === "selfhost") {
    return page({
      title: ws.name,
      user: null,
      body: `${controlNav()}<h1>${esc(ws.name)}</h1><span class="tag">Installée ailleurs</span>
<p class="lead">Cette Dada Page tourne sur son propre serveur, à l'adresse <b>${esc(cell.app_host)}</b>. Elle est reliée à votre compte depuis le ${esc(new Date(cell.created_at).toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Paris" }))}.</p>
<p>${cell.shared ? "Elle partage ses compteurs d'usage et ses signalements de bugs pour aider à améliorer Dada Page." : "Elle n'envoie que son nom, sa version et les empreintes des e-mails de ses membres."} Ce réglage se change sur la Dada Page elle-même.</p>
<a class="btn primary inline" href="/id/orgs/${esc(ws.id)}/open">Ouvrir ${esc(ws.name)}</a>${
        owner
          ? `<h2>Délier</h2><p class="hint">Elle disparaît de vos organisations et n'envoie plus rien ici. Rien n'est effacé sur votre serveur.</p><form method="post" action="/id/orgs/${esc(ws.id)}/unlink"><button class="ghost">Délier ${esc(ws.name)}</button></form>`
          : ""
      }`,
    });
  }
  const waiting = cell.status === "pending" || cell.status === "creating" || (cell.status === "ready" && unpaid);
  const body =
    cell.status === "ready" && unpaid
      ? owner
        ? `<p class="lead">Confirmation de l'abonnement…</p>`
        : `<p class="lead">L'espace attend l'abonnement de son propriétaire.</p>`
      : cell.status === "ready"
      ? `<p class="lead">Votre espace est prêt à l'adresse <b>${esc(cell.app_host)}</b>.</p><a class="btn primary inline" href="/id/orgs/${esc(ws.id)}/open">Ouvrir ${esc(ws.name)}</a>`
      : waiting
        ? `<p class="lead">On prépare votre espace, avec sa propre base et sa propre clé. Vous y entrez tout seul dans une minute environ.</p>
<div class="progress" role="progressbar" aria-label="Préparation"><span style="width:${cell.status === "creating" ? 70 : 25}%"></span></div>
<p class="hint">${cell.status === "creating" ? "Démarrage de votre espace…" : "Réservation de votre adresse…"}</p>`
        : cell.status === "failed"
          ? `<div class="error">La création n'a pas abouti. L'équipe Dada Page est prévenue et va la relancer. Vos données ne sont pas perdues.</div>`
          : `<p class="lead">Cette organisation est ${cell.status === "deleting" ? "en cours de suppression" : "supprimée"}.</p>`;
  const refresh = waiting && !(unpaid && !owner)
    ? `<style>.progress{height:6px;border-radius:3px;background:#eee;overflow:hidden;margin:20px 0 8px}.progress span{display:block;height:100%;background:#111;transition:width 1s}</style><script>setTimeout(()=>location.replace(location.pathname+"?go=1"+(location.search.includes("checkout")?"&checkout=done":"")),3000)</script>`
    : "";
  return page({
    title: ws.name,
    user: null,
    body: `${controlNav()}<h1>${esc(ws.name)}</h1>${tag(cell.status)}${body}${refresh}`,
  });
}

const fmtBytes = (n: number | null | undefined) =>
  !n ? "—" : n >= 1e9 ? `${(n / 1e9).toFixed(1).replace(".", ",")} Go` : n >= 1e6 ? `${Math.round(n / 1e6)} Mo` : `${Math.round(n / 1e3)} Ko`;
const ago = (iso: string | null) => {
  if (!iso) return "jamais";
  const min = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  return min < 60 ? `il y a ${min} min` : min < 2880 ? `il y a ${Math.round(min / 60)} h` : `il y a ${Math.round(min / 1440)} j`;
};

function opsPage(user: User, cells: Cells, days: number, error?: string): string {
  const db = cells.store.db;
  const since = new Date(Date.now() - (days - 1) * 86400_000).toISOString().slice(0, 10);
  const perCell = new Map(
    (db.prepare("SELECT cell_id, SUM(calls) AS calls, SUM(errors) AS errors FROM cell_usage WHERE day >= ? GROUP BY cell_id").all(since) as { cell_id: string; calls: number; errors: number }[]).map((r) => [r.cell_id, r]),
  );
  const snaps = new Map((db.prepare("SELECT cell_id, snapshot FROM cell_snapshots").all() as { cell_id: string; snapshot: string }[]).map((r) => [r.cell_id, JSON.parse(r.snapshot) as Record<string, unknown>]));
  const list = cells.all().filter((c) => c.status !== "deleted");
  const orgRows = list
    .map((c) => {
      const ws = cells.store.workspace(c.workspace_id);
      const u = perCell.get(c.id);
      const s = snaps.get(c.id) ?? {};
      const items = Object.values((s.items ?? {}) as Record<string, number>).reduce((a, b) => a + b, 0);
      const errRate = u?.calls ? Math.round((u.errors / u.calls) * 100) : 0;
      const plan = c.kind === "selfhost" ? `Self-host<br><small>${c.shared ? "Partage activé" : "Partage coupé"}</small>` : ws && hasPaidFeatures(ws) ? "Payant" : "Gratuit";
      return `<tr><td><b>${esc(ws?.name ?? c.slug)}</b><br><small>${esc(c.app_host)}</small></td><td>${tag(c.status)}${c.error ? `<br><small>${esc(c.error)}</small>` : ""}</td><td>${plan}</td><td>${Number(s.people ?? 0)}</td><td>${Number(s.agents ?? 0)} (${Number(s.agents_active_7d ?? 0)})</td><td>${items}</td><td>${u?.calls ?? 0}</td><td>${errRate ? `<span class="tag${errRate >= 5 ? " red" : ""}">${errRate} %</span>` : "0 %"}</td><td>${fmtBytes(c.disk_bytes ?? Number(s.storage_bytes ?? 0))}</td><td>${esc(String(s.version ?? c.version ?? "—"))}</td><td>${esc(ago(c.seen_at))}</td><td>${c.status === "failed" ? `<form method="post" action="/id/ops/cells/${esc(c.id)}/retry" class="inline-form"><button class="ghost">Relancer</button></form>` : ""}<form method="post" action="/id/ops/cells/${esc(c.id)}/delete" class="inline-form" style="gap:4px"><input name="confirm" placeholder="${esc(c.slug)}" style="width:90px"><button class="ghost">${c.kind === "selfhost" ? "Délier" : "Supprimer"}</button></form></td></tr>`;
    })
    .join("");
  const tools = db
    .prepare("SELECT tool, SUM(calls) AS calls, SUM(errors) AS errors, SUM(ms_total) AS ms, COUNT(DISTINCT cell_id) AS orgs FROM cell_usage WHERE day >= ? GROUP BY tool ORDER BY calls DESC LIMIT 60")
    .all(since) as { tool: string; calls: number; errors: number; ms: number; orgs: number }[];
  const toolRows = tools
    .map((t) => {
      const rate = t.calls ? Math.round((t.errors / t.calls) * 100) : 0;
      return `<tr><td><code>${esc(t.tool)}</code></td><td>${t.calls}</td><td>${t.errors ? `<span class="tag${rate >= 5 ? " red" : ""}">${t.errors} (${rate} %)</span>` : "0"}</td><td>${Math.round(t.ms / Math.max(1, t.calls))} ms</td><td>${t.orgs}</td></tr>`;
    })
    .join("");
  const clients = (db.prepare("SELECT client, SUM(calls) AS calls FROM cell_usage WHERE day >= ? GROUP BY client ORDER BY calls DESC").all(since) as { client: string; calls: number }[])
    .map((c) => `${esc(c.client)} ${c.calls}`)
    .join(" · ");
  const inbox = cells.supportInbox();
  const supportRows = inbox
    .map(
      (s) =>
        `<tr><td><b>${esc(cells.store.workspace(s.cell.workspace_id)?.name ?? s.cell.slug)}</b></td><td>${esc(s.reason)}</td><td>${s.role === "admin" ? "Admin" : "Membre"}</td><td>jusqu'au ${esc(new Date(s.expires_at).toLocaleString("fr-FR", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Paris" }))}</td><td><a class="btn inline" href="${esc(s.link)}" target="_blank" rel="noopener">Entrer</a></td></tr>`,
    )
    .join("");
  const total = tools.reduce((a, t) => a + t.calls, 0);
  const totalErr = tools.reduce((a, t) => a + t.errors, 0);
  return page({
    title: "Tableau interne",
    user: null,
    wide: true,
    body: `${controlNav(true)}<h1>Tableau interne</h1><p class="lead">Seulement des compteurs envoyés par les organisations. Jamais un titre, un texte ou un nom de fichier : nous ne pouvons pas lire leur contenu.</p>${errorBox(error)}
<p><a class="link" href="/id/ops?days=1">24 h</a> · <a class="link" href="/id/ops?days=7">7 jours</a> · <a class="link" href="/id/ops?days=30">30 jours</a></p>
<table><tr><td>Organisations</td><td>${list.length} (${list.filter((c) => c.status === "ready").length} prêtes)</td></tr>
<tr><td>Appels d'outils (${days} j)</td><td>${total}${total ? ` · ${totalErr} erreurs (${Math.round((totalErr / total) * 100)} %)` : ""}</td></tr>
<tr><td>Par application</td><td>${clients || "—"}</td></tr></table>
<h2>Accès support ouverts</h2>${supportRows ? `<table><tr><th>Organisation</th><th>Raison</th><th>Rôle</th><th>Fin</th><th></th></tr>${supportRows}</table>` : `<p class="lead">Aucun. Une organisation ouvre un accès depuis sa page « Accès support ».</p>`}
<h2>Organisations</h2>${orgRows ? `<table><tr><th>Organisation</th><th>État</th><th>Plan</th><th>Personnes</th><th>Agents (actifs 7 j)</th><th>Éléments</th><th>Appels</th><th>Erreurs</th><th>Disque</th><th>Version</th><th>Dernier signe</th><th></th></tr>${orgRows}</table>` : `<p class="lead">Aucune organisation.</p>`}
<h2>Outils</h2>${toolRows ? `<table><tr><th>Outil</th><th>Appels</th><th>Erreurs</th><th>Temps moyen</th><th>Organisations</th></tr>${toolRows}</table>` : `<p class="lead">Aucun appel reçu.</p>`}`,
  });
}
