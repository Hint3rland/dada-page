import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { SecretBox } from "./connections.ts";
import type { ItemKind, PageGrant } from "./library.ts";
import { tr } from "./lang/index.ts";
import { WORDS } from "./share-words.ts";
import { isWorkflow } from "./workflow.ts";

/**
 * Sharing a Doc, a Sheet, a Canvas, a Web page or a Deck with people who have no account: one link per thing.
 *
 * People are invited by their address (or everyone at @company.com): they get a code by e-mail. That works whatever the
 * link lets others do, its lock:
 *   email     nobody else
 *   password  whoever knows the password. Kept sealed, not hashed: the team can read it again.
 *   public    whoever has the link
 *
 * The address holds 128 random bits. A link can end on a date, forbid downloads, and be turned off. Turned off then on
 * again, it starts with nobody: no one who was forgotten comes back with it.
 * The link itself shows the thing, read only. Someone invited by their own address can be given more (LEVELS): once their
 * code proved the address, their account may comment, suggest or edit on that page alone (see grantsOf). Nothing else of
 * the team opens, and they are not one of its members.
 *
 * A workflow has no link: it would show the team's prompts. One that exists anyway (made by an older version) stays shut.
 */
const SHARED_KINDS = ["write", "sheet", "board", "page"] as const satisfies readonly ItemKind[];
export type SharedKind = (typeof SHARED_KINDS)[number];
/** A Deck is published as a page and can be listed as both: its link is kept as a page's, so it never has two. */
export const sharedKind = (kind: string): SharedKind | null => SHARED_KINDS.find((k) => k === (kind === "deck" ? "page" : kind)) ?? null;
/**
 * What someone invited by e-mail does with the page. Only a Doc has suggestions; a Canvas has no comments of readers.
 * A Web page and a Deck live in the page library, which only lets in members of the team: read only for now.
 */
export const LEVELS = { write: ["edit", "suggest", "comment", "view"], sheet: ["edit", "comment", "view"], board: ["edit", "view"], page: ["view"] } as const;
export type Level = (typeof LEVELS)["write"][number];
const LEVEL_CAPS: Record<Exclude<Level, "view">, PageGrant["caps"]> = {
  edit: ["view", "comment", "propose", "edit"],
  suggest: ["view", "comment", "propose"],
  comment: ["view", "comment"],
};
export const LOCKS = ["email", "password", "public"] as const;
export type Lock = (typeof LOCKS)[number];

export interface ShareLink {
  id: string;
  workspace_id: string;
  kind: SharedKind;
  ref: string;
  token: string;
  lock: Lock;
  /** Addresses, or "@company.com" for everyone there. */
  allowed: string[];
  /** What each entry of `allowed` may do. Not there: "view". */
  levels: Record<string, Level>;
  password_enc: string | null;
  /** Goes up when the lock or the password changes: whoever came with the password must unlock again. */
  lock_version: number;
  expires_at: string | null;
  allow_download: boolean;
  active: boolean;
  created_by: string;
  updated_at: string;
}

export interface ShareSettings {
  active: boolean;
  lock: Lock;
  allowed: string[];
  levels: Record<string, Level>;
  password: string | null;
  expires_at: string | null;
  allow_download: boolean;
}

/** What a visitor's cookie says once they passed the lock. */
export interface Pass {
  link: string;
  version: number;
  email?: string;
  /** The invitation this address was proved for: taken off the list then invited again, they prove it again. */
  proof?: string;
  until: number;
}

/** Someone on the list, or who came thanks to a domain of the list. */
export interface Invited {
  /** An address, or "@company.com". */
  entry: string;
  level: Level;
  /** When the last e-mail left. Null: none did, or it is a domain. */
  sent_at: string | null;
  opened_at: string | null;
}

export type Decision = "open" | "email" | "password" | "inactive";

export class ShareError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const PASS_DAYS = 30;
const CODE_MINUTES = 10;
const CODE_TRIES = 5;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS share_links (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  ref TEXT NOT NULL,
  token TEXT NOT NULL UNIQUE,
  lock TEXT NOT NULL,
  allowed TEXT NOT NULL DEFAULT '[]',
  password_enc TEXT,
  lock_version INTEGER NOT NULL DEFAULT 1,
  expires_at TEXT,
  allow_download INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1,
  created_by TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (workspace_id, kind, ref)
);
CREATE TABLE IF NOT EXISTS share_codes (
  link_id TEXT NOT NULL,
  email TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  tries INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (link_id, email)
);
CREATE TABLE IF NOT EXISTS share_guests (
  link_id TEXT NOT NULL,
  email TEXT NOT NULL,
  invited_at TEXT,
  opened_at TEXT,
  PRIMARY KEY (link_id, email)
);
`;

// Lowercases A to Z only: toLowerCase would turn a few look-alike letters into plain ones.
export const plainEmail = (email: string): string => email.trim().replace(/[A-Z]/g, (c) => c.toLowerCase());
const DOMAIN = "[a-z0-9-]+(?:\\.[a-z0-9-]+)+";
const EMAIL = new RegExp(`^[a-z0-9._%+-]+@${DOMAIN}$`);
const ENTRY = new RegExp(`^(?:[a-z0-9._%+-]+)?@${DOMAIN}$`);

/** "@company.com" lets in that domain only, not its subdomains. */
export function emailAllowed(list: readonly string[], email: string): boolean {
  const e = plainEmail(email);
  if (!EMAIL.test(e)) return false;
  return list.some((entry) => (entry.startsWith("@") ? e.slice(e.indexOf("@")) === entry : e === entry));
}

/** Three words and a number: easy to say on the phone. */
export function newPassword(): string {
  const word = () => WORDS[randomInt(WORDS.length)]!;
  return `${word()}-${word()}-${word()}-${randomInt(10, 100)}`;
}

/** Same time whatever was typed: both are laid in blocks of one size. NFC: an accent can be typed in two ways. */
function same(a: string, b: string): boolean {
  const [x, y] = [a, b].map((s) => Buffer.from(s.normalize("NFC"))) as [Buffer, Buffer];
  const block = (s: Buffer) => Buffer.concat([s, Buffer.alloc(2048)], 2048);
  return timingSafeEqual(block(x), block(y)) && x.length === y.length;
}

const newProof = () => randomBytes(9).toString("base64url");

const ended = (at: string | null, now: number) => at !== null && !(Date.parse(at) > now);

/** Counts tries in memory: `max` per window for one key. */
export class Limits {
  private readonly seen = new Map<string, { n: number; until: number }>();
  within(key: string, max: number, minutes: number): boolean {
    const now = Date.now();
    if (this.seen.size > 10_000) for (const [k, v] of this.seen) if (v.until < now) this.seen.delete(k);
    const hit = this.seen.get(key);
    if (!hit || hit.until < now) {
      this.seen.set(key, { n: 1, until: now + minutes * 60_000 });
      return true;
    }
    return ++hit.n <= max;
  }
}

export class ShareLinks {
  constructor(
    private readonly db: DatabaseSync,
    private readonly box: SecretBox,
  ) {
    db.exec(SCHEMA);
    if (!db.prepare("SELECT 1 FROM pragma_table_info('share_links') WHERE name = 'levels'").get()) db.exec("ALTER TABLE share_links ADD COLUMN levels TEXT NOT NULL DEFAULT '{}'");
    // The account that proved the address with a code, for people who do more than read.
    if (!db.prepare("SELECT 1 FROM pragma_table_info('share_guests') WHERE name = 'user_id'").get()) db.exec("ALTER TABLE share_guests ADD COLUMN user_id TEXT");
    // One per invitation. Null on those of before: their cookies hold none, and stay good.
    if (!db.prepare("SELECT 1 FROM pragma_table_info('share_guests') WHERE name = 'proof'").get()) db.exec("ALTER TABLE share_guests ADD COLUMN proof TEXT");
    // Before, only a link opened by address had its list read. The lists that were asleep do not wake up: they are put aside.
    if (!db.prepare("SELECT 1 FROM pragma_table_info('share_links') WHERE name = 'allowed_before'").get()) {
      db.exec("ALTER TABLE share_links ADD COLUMN allowed_before TEXT");
      db.exec("UPDATE share_links SET allowed_before = allowed, allowed = '[]', levels = '{}' WHERE allowed <> '[]' AND (lock <> 'email' OR active = 0)");
      // Nothing stays of who is not on a list, now or since long: invited again one day, they get a new e-mail and prove their address again.
      const lists = new Map((db.prepare("SELECT id, allowed FROM share_links").all() as { id: string; allowed: string }[]).map((l) => [l.id, JSON.parse(l.allowed) as string[]]));
      for (const table of ["share_guests", "share_codes"])
        for (const { link_id, email } of db.prepare(`SELECT link_id, email FROM ${table}`).all() as { link_id: string; email: string }[])
          if (!emailAllowed(lists.get(link_id) ?? [], email)) db.prepare(`DELETE FROM ${table} WHERE link_id = ? AND email = ?`).run(link_id, email);
    }
    db.exec("CREATE INDEX IF NOT EXISTS share_guests_user ON share_guests(user_id) WHERE user_id IS NOT NULL");
  }

  private row(r: unknown): ShareLink | null {
    if (!r) return null;
    const x = r as Omit<ShareLink, "allowed" | "levels" | "allow_download" | "active"> & { allowed: string; levels: string; allow_download: number; active: number };
    return { ...x, allowed: JSON.parse(x.allowed) as string[], levels: JSON.parse(x.levels) as Record<string, Level>, allow_download: x.allow_download === 1, active: x.active === 1 && !isWorkflow(x.ref) };
  }
  of(workspaceId: string, kind: SharedKind, ref: string): ShareLink | null {
    return this.row(this.db.prepare("SELECT * FROM share_links WHERE workspace_id = ? AND kind = ? AND ref = ?").get(workspaceId, kind, ref));
  }
  byToken(token: string): ShareLink | null {
    return this.row(this.db.prepare("SELECT * FROM share_links WHERE token = ?").get(token));
  }

  /** The password, for the people who manage the link. Null when it cannot be read (the server's key changed). */
  passwordOf(link: ShareLink): string | null {
    if (!link.password_enc) return null;
    try {
      return this.box.open(link.password_enc);
    } catch {
      return null;
    }
  }

  /** Makes the link or changes it. Only what is given changes. */
  save(at: { workspaceId: string; kind: SharedKind; ref: string; by: string }, input: Partial<Record<keyof ShareSettings, unknown>>): ShareLink {
    if (isWorkflow(at.ref)) throw new ShareError(403, tr("Un workflow se partage seulement avec les membres de son projet : un lien montrerait les consignes."));
    const known = this.of(at.workspaceId, at.kind, at.ref);
    // Turned on again: only what is asked now opens, not what was open then.
    const again = known !== null && !known.active && input.active === true;
    const before = again ? { ...known, lock: "email" as const, allowed: [], levels: {}, expires_at: ended(known.expires_at, Date.now()) ? null : known.expires_at } : known;
    const lock = input.lock === undefined ? (before?.lock ?? "email") : (input.lock as Lock);
    if (!LOCKS.includes(lock)) throw new ShareError(400, tr("Choisis qui peut ouvrir le lien."));

    let allowed = before?.allowed ?? [];
    if (input.allowed !== undefined) {
      if (!Array.isArray(input.allowed) || input.allowed.length > 200) throw new ShareError(400, tr("200 adresses au plus."));
      allowed = [...new Set(input.allowed.map((x) => plainEmail(String(x))).filter(Boolean))];
      const bad = allowed.find((x) => !ENTRY.test(x));
      if (bad) throw new ShareError(400, tr`« ${bad.slice(0, 80)} » n'est pas une adresse e-mail.`);
    }

    const levels: Record<string, Level> = {};
    const asked = { ...before?.levels, ...(input.levels && typeof input.levels === "object" ? (input.levels as Record<string, Level>) : {}) };
    for (const entry of allowed) {
      const level = asked[entry];
      if (level === undefined || level === "view") continue;
      // A whole company reads: whoever changes a page is named one by one.
      if (entry.startsWith("@") || !(LEVELS[at.kind] as readonly string[]).includes(level)) throw new ShareError(400, tr("Ce niveau d'accès n'existe pas ici."));
      levels[entry] = level;
    }

    // The password stays when the lock changes, so going back to it finds the same one.
    const kept = before ? this.passwordOf(before) : null;
    let password = kept;
    if (input.password !== undefined) {
      password = String(input.password ?? "").trim();
      if (password.length < 6 || password.length > 128) throw new ShareError(400, tr("Le mot de passe doit faire entre 6 et 128 caractères."));
    }
    if (lock === "password" && !password) password = newPassword();

    let expires = before?.expires_at ?? null;
    if (input.expires_at !== undefined && input.expires_at !== expires) {
      if (input.expires_at === null || input.expires_at === "") expires = null;
      else {
        const t = Date.parse(String(input.expires_at));
        if (!(t > Date.now())) throw new ShareError(400, tr("La date de fin doit être dans le futur."));
        expires = new Date(t).toISOString();
      }
    }
    const flag = (v: unknown, was: boolean) => (typeof v === "boolean" ? v : was);
    const closed = known !== null && (again || lock !== known.lock || (lock === "password" && password !== kept));
    const sealed = password === null ? null : before && password === kept ? before.password_enc : this.box.seal(password);
    this.db
      .prepare(
        `INSERT INTO share_links (id, workspace_id, kind, ref, token, lock, allowed, levels, password_enc, lock_version, expires_at, allow_download, active, created_by, updated_by, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(workspace_id, kind, ref) DO UPDATE SET lock = excluded.lock, allowed = excluded.allowed, levels = excluded.levels, password_enc = excluded.password_enc, lock_version = excluded.lock_version,
           expires_at = excluded.expires_at, allow_download = excluded.allow_download, active = excluded.active, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
      )
      .run(
        before?.id ?? `shl_${randomBytes(8).toString("hex")}`,
        at.workspaceId,
        at.kind,
        at.ref,
        before?.token ?? randomBytes(16).toString("base64url"),
        lock,
        JSON.stringify(allowed),
        JSON.stringify(levels),
        sealed,
        (before?.lock_version ?? 1) + (closed ? 1 : 0),
        expires,
        flag(input.allow_download, before?.allow_download ?? true) ? 1 : 0,
        flag(input.active, before?.active ?? true) ? 1 : 0,
        before?.created_by ?? at.by,
        at.by,
        new Date().toISOString(),
      );
    const link = this.of(at.workspaceId, at.kind, at.ref)!;
    // Off the list, or the link turned off: then on it again is a new invitation, with a new code.
    for (const table of ["share_guests", "share_codes"])
      for (const { email } of this.db.prepare(`SELECT email FROM ${table} WHERE link_id = ?`).all(link.id) as { email: string }[])
        if (again || !emailAllowed(link.allowed, email)) this.db.prepare(`DELETE FROM ${table} WHERE link_id = ? AND email = ?`).run(link.id, email);
    return link;
  }

  /** Adds people to the list, whatever the lock. A link that was off opens for them only. */
  invite(at: { workspaceId: string; kind: SharedKind; ref: string; by: string }, entries: string[], level: unknown): ShareLink {
    const before = this.of(at.workspaceId, at.kind, at.ref);
    const now = before?.active ? before : null;
    if (now && ended(now.expires_at, Date.now())) throw new ShareError(400, tr("Ce lien a pris fin. Change sa date de fin, puis envoie."));
    return this.save(at, { active: true, allowed: [...(now?.allowed ?? []), ...entries], levels: Object.fromEntries(entries.filter((e) => !e.startsWith("@")).map((e) => [e, level])) });
  }

  // ---------- people invited to a page ----------

  /** The people who opened the page with their code, and still may. */
  guests(link: ShareLink): string[] {
    const rows = this.db.prepare("SELECT email FROM share_guests WHERE link_id = ? AND opened_at IS NOT NULL ORDER BY opened_at").all(link.id) as { email: string }[];
    return rows.map((r) => r.email).filter((e) => emailAllowed(link.allowed, e));
  }
  /** The list, then the people who came from one of its domains. */
  people(link: ShareLink): Invited[] {
    const seen = new Map((this.db.prepare("SELECT email, invited_at, opened_at FROM share_guests WHERE link_id = ?").all(link.id) as { email: string; invited_at: string | null; opened_at: string | null }[]).map((g) => [g.email, g]));
    return [...new Set([...link.allowed, ...this.guests(link)])].map((entry) => ({ entry, level: this.levelOf(link, entry), sent_at: seen.get(entry)?.invited_at ?? null, opened_at: seen.get(entry)?.opened_at ?? null }));
  }
  /** The addresses of the list that are new since the last time it was asked. */
  toInvite(link: ShareLink): string[] {
    if (!link.active) return [];
    const add = this.db.prepare("INSERT OR IGNORE INTO share_guests (link_id, email, proof) VALUES (?, ?, ?)");
    return link.allowed.filter((e) => !e.startsWith("@") && add.run(link.id, e, newProof()).changes === 1);
  }
  /** An e-mail left for this address. */
  sent(link: ShareLink, email: string): void {
    this.db.prepare("UPDATE share_guests SET invited_at = ? WHERE link_id = ? AND email = ?").run(new Date().toISOString(), link.id, email);
  }
  private opened(link: ShareLink, email: string): void {
    this.db
      .prepare("INSERT INTO share_guests (link_id, email, opened_at, proof) VALUES (?, ?, ?, ?) ON CONFLICT(link_id, email) DO UPDATE SET opened_at = COALESCE(opened_at, excluded.opened_at)")
      .run(link.id, email, new Date().toISOString(), newProof());
  }
  /** Of the invitation that stands now. Undefined: there is none. */
  private proofOf(link: ShareLink, email: string): string | null | undefined {
    return (this.db.prepare("SELECT proof FROM share_guests WHERE link_id = ? AND email = ?").get(link.id, email) as { proof: string | null } | undefined)?.proof;
  }

  /** Ties an address that was just proved to an account: from now on the account has the address's level. */
  bind(link: ShareLink, email: string, userId: string): void {
    this.opened(link, email);
    this.db.prepare("UPDATE share_guests SET user_id = ? WHERE link_id = ? AND email = ?").run(userId, link.id, email);
  }
  /**
   * The pages where this account may do more than read, thanks to an invitation. Worked out from the links each time:
   * closing a link, its end date, or taking someone off the list counts at once. Nothing for someone put out of the team.
   */
  grantsOf(userId: string): PageGrant[] {
    const rows = this.db
      .prepare(
        `SELECT l.*, g.email AS guest FROM share_guests g JOIN share_links l ON l.id = g.link_id
         WHERE g.user_id = ? AND l.active = 1
           AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.workspace_id = l.workspace_id AND m.user_id = g.user_id AND m.status <> 'active')`,
      )
      .all(userId) as unknown[];
    return rows.flatMap((r) => {
      const link = this.row(r)!;
      const level = this.levelOf(link, (r as { guest: string }).guest);
      if (level === "view" || !link.active || ended(link.expires_at, Date.now())) return [];
      return [{ workspace_id: link.workspace_id, kind: link.kind, ref: link.ref, caps: LEVEL_CAPS[level], download: link.allow_download }];
    });
  }
  /** The pages of this team that someone outside can open, with the lock of their link. */
  openRefs(workspaceId: string): Map<string, Lock> {
    const rows = this.db.prepare("SELECT ref, lock, expires_at FROM share_links WHERE workspace_id = ? AND active = 1 AND (lock <> 'email' OR allowed <> '[]')").all(workspaceId) as { ref: string; lock: Lock; expires_at: string | null }[];
    return new Map(rows.filter((r) => !isWorkflow(r.ref) && !ended(r.expires_at, Date.now())).map((r) => [r.ref, r.lock]));
  }
  /** Everyone invited by their own address to one page of the team, on the links that are open now. */
  invited(workspaceId: string): { kind: SharedKind; ref: string; email: string; level: Level; opened: boolean }[] {
    const rows = this.db.prepare("SELECT * FROM share_links WHERE workspace_id = ? AND active = 1 ORDER BY updated_at").all(workspaceId);
    return rows.flatMap((r) => {
      const link = this.row(r)!;
      if (!link.active || ended(link.expires_at, Date.now())) return [];
      const came = new Set(this.guests(link));
      return [...new Set([...link.allowed.filter((e) => !e.startsWith("@")), ...came])].map((email) => ({ kind: link.kind, ref: link.ref, email, level: this.levelOf(link, email), opened: came.has(email) }));
    });
  }
  /** What an address of the list may do. */
  levelOf(link: ShareLink, email: string): Level {
    return (link.allowed.includes(email) && link.levels[email]) || "view";
  }

  // ---------- opening a link ----------

  /** Read again on every request: turning a link off or taking an address out counts at once. */
  decide(link: ShareLink, pass: Pass | null): Decision {
    if (!link.active || ended(link.expires_at, Date.now())) return "inactive";
    if (link.lock === "public" || this.proven(link, pass)) return "open";
    const knows = link.lock === "password" && pass !== null && pass.link === link.id && pass.version === link.lock_version && pass.until > Date.now() && !pass.email;
    return knows ? "open" : link.lock;
  }
  /** The address this visitor proved with a code, while it is on the list. */
  proven(link: ShareLink, pass: Pass | null): string | null {
    if (pass === null || pass.link !== link.id || !(pass.until > Date.now()) || typeof pass.email !== "string" || !emailAllowed(link.allowed, pass.email)) return null;
    // A cookie of before the proofs keeps the rule of before: a new lock, or a new password, asks for a code again.
    if (!pass.proof && pass.version !== link.lock_version) return null;
    return this.proofOf(link, pass.email) === (pass.proof ?? null) ? pass.email : null;
  }

  /** The cookies are sealed by the server: a visitor cannot write one. */
  pass(link: ShareLink, email?: string): string {
    const proof = email ? this.proofOf(link, email) : null;
    return this.box.seal(JSON.stringify({ link: link.id, version: link.lock_version, until: Date.now() + PASS_DAYS * 86400_000, ...(email ? { email } : {}), ...(proof ? { proof } : {}) } satisfies Pass));
  }
  /** The same for an hour, for the address of a frame: its page has no origin, so browsers may keep the cookie from it. */
  ticket(pass: Pass): string {
    return this.box.seal(JSON.stringify({ ...pass, until: Date.now() + 3600_000 } satisfies Pass));
  }
  /** While they wait for their code: which address they typed. Never says whether it is on the list. */
  waiting(link: ShareLink, email: string): string {
    return this.box.seal(JSON.stringify({ wait: link.id, email, until: Date.now() + CODE_MINUTES * 60_000 }));
  }
  private read(sealed: string | undefined): Record<string, unknown> | null {
    if (!sealed) return null;
    try {
      const v = JSON.parse(this.box.open(sealed)) as Record<string, unknown>;
      return typeof v.until === "number" && v.until > Date.now() ? v : null;
    } catch {
      return null;
    }
  }
  readPass(sealed: string | undefined): Pass | null {
    const v = this.read(sealed);
    return v && typeof v.link === "string" ? (v as unknown as Pass) : null;
  }
  readWaiting(link: ShareLink, sealed: string | undefined): string | null {
    const v = this.read(sealed);
    return v && v.wait === link.id && typeof v.email === "string" ? v.email : null;
  }

  checkPassword(link: ShareLink, typed: string): boolean {
    const password = this.passwordOf(link);
    return password !== null && typed !== "" && same(typed.trim(), password);
  }

  private codeHash = (link: ShareLink, email: string, code: string) => createHash("sha256").update(`${link.id}\n${email}\n${code}`).digest("hex");
  /** A new code for an address on the list; it replaces the one before. */
  newCode(link: ShareLink, email: string): string {
    const code = String(randomInt(0, 100_000_000)).padStart(8, "0");
    this.db.prepare("DELETE FROM share_codes WHERE expires_at < ?").run(Date.now());
    this.db
      .prepare("INSERT OR REPLACE INTO share_codes (link_id, email, code_hash, expires_at, tries) VALUES (?, ?, ?, ?, 0)")
      .run(link.id, email, this.codeHash(link, email, code), Date.now() + CODE_MINUTES * 60_000);
    return code;
  }
  /** Works once, for a few tries. */
  useCode(link: ShareLink, email: string, typed: string): boolean {
    const code = typed.replace(/\D/g, "");
    if (code.length !== 8 || !emailAllowed(link.allowed, email)) return false;
    const r = this.db
      .prepare("UPDATE share_codes SET tries = tries + 1 WHERE link_id = ? AND email = ? AND expires_at > ? AND tries < ? RETURNING code_hash")
      .get(link.id, email, Date.now(), CODE_TRIES) as { code_hash: string } | undefined;
    if (!r || !same(r.code_hash, this.codeHash(link, email, code))) return false;
    this.db.prepare("DELETE FROM share_codes WHERE link_id = ? AND email = ?").run(link.id, email);
    this.opened(link, email);
    return true;
  }
}
