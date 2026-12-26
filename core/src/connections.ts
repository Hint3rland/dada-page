import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { tr } from "./lang/index.ts";

/**
 * Connections to outside tools (Réglages > Outils reliés).
 *
 * Google Drive: a person links their Drive once. Dada only ever sees the files it made itself and the ones
 * the person picks (Google's "drive.file" access). It uses the Drive for three things: the heavy originals
 * of the media library, a nightly copy of each project, and files picked to be found from Dada (indexed,
 * never moved). See drive.ts and cloud-jobs.ts.
 *
 * Obsidian: Obsidian has nothing online a server can reach. A small plugin in Obsidian (obsidian/ in this
 * repository) calls Dada with a key made here: it sends the notes to index, and takes a Markdown copy of
 * the Docs and Sheets.
 *
 * Tokens and keys are stored encrypted (Google) or hashed (Obsidian keys), never shown to agents.
 *
 * DADA_DRIVE_CLIENT_ID, DADA_DRIVE_CLIENT_SECRET   Google OAuth client (type Web) for Drive. Falls back to
 *                                                  DADA_GOOGLE_CLIENT_ID / _SECRET (the sign-in client).
 *                                                  Redirect address: https://<app>/id/connections/google-drive/callback
 * DADA_DRIVE_API_KEY, DADA_DRIVE_APP_ID            optional: the Google Picker (choose files to index).
 *                                                  The app id is the Google Cloud project number.
 * DADA_SECRET_KEY                                  optional: 32 bytes (hex or base64) to encrypt tokens. Without it,
 *                                                  a key is made once in DADA_DATA_DIR/secret.key.
 */

export type Provider = "google-drive" | "obsidian";

export interface Connection {
  id: string;
  workspace_id: string;
  user_id: string;
  provider: Provider;
  /** The Google account, or the key's name for Obsidian. */
  account: string;
  status: "active" | "broken";
  error: string | null;
  /** Google Drive: the "Dada Page" folder Dada made. */
  root_id: string | null;
  last_used_at: string | null;
  created_at: string;
}

export interface DriveApp {
  clientId: string;
  clientSecret: string;
  apiKey: string | null;
  appId: string | null;
}

export function driveAppFromEnv(env: NodeJS.ProcessEnv = process.env): DriveApp | null {
  const id = (env.DADA_DRIVE_CLIENT_ID || env.DADA_GOOGLE_CLIENT_ID || "").trim();
  const secret = (env.DADA_DRIVE_CLIENT_SECRET || env.DADA_GOOGLE_CLIENT_SECRET || "").trim();
  if (!id || !secret) return null;
  return { clientId: id, clientSecret: secret, apiKey: env.DADA_DRIVE_API_KEY?.trim() || null, appId: env.DADA_DRIVE_APP_ID?.trim() || null };
}

/** Hosted organisations: where Google sends people back (the account site), and which organisation asks. */
export function driveCallbackFromEnv(env: NodeJS.ProcessEnv = process.env): { url: string; cell: string } | null {
  const url = env.DADA_DRIVE_CALLBACK_URL?.trim();
  const cell = env.DADA_CELL_ID?.trim();
  return url?.startsWith("https://") && cell ? { url, cell } : null;
}

export class ConnectionError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

// ---------- secrets ----------

/** AES-256-GCM with one key per install. */
export class SecretBox {
  private readonly key: Buffer;
  constructor(key: Buffer) {
    if (key.length !== 32) throw new Error("The secret key must be 32 bytes.");
    this.key = key;
  }

  static fromEnv(dataDir: string, env: NodeJS.ProcessEnv = process.env): SecretBox {
    const given = env.DADA_SECRET_KEY?.trim();
    if (given) {
      const key = /^[0-9a-f]{64}$/i.test(given) ? Buffer.from(given, "hex") : Buffer.from(given, "base64");
      return new SecretBox(key);
    }
    // Tests keep everything in memory.
    if (dataDir === ":memory:") return new SecretBox(randomBytes(32));
    const file = join(dataDir, "secret.key");
    if (!existsSync(file)) {
      mkdirSync(dataDir, { recursive: true });
      writeFileSync(file, randomBytes(32).toString("hex"), { mode: 0o600 });
    }
    try {
      chmodSync(file, 0o600);
    } catch {
      /* not ours to change */
    }
    return new SecretBox(Buffer.from(readFileSync(file, "utf8").trim(), "hex"));
  }

  seal(text: string): string {
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", this.key, iv);
    const body = Buffer.concat([c.update(text, "utf8"), c.final()]);
    return `v1.${iv.toString("base64url")}.${c.getAuthTag().toString("base64url")}.${body.toString("base64url")}`;
  }

  open(sealed: string): string {
    const [v, iv, tag, body] = sealed.split(".");
    if (v !== "v1" || !iv || !tag || body === undefined) throw new Error("Unknown secret format");
    const d = createDecipheriv("aes-256-gcm", this.key, Buffer.from(iv, "base64url"));
    d.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([d.update(Buffer.from(body, "base64url")), d.final()]).toString("utf8");
  }
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS connections (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  account TEXT NOT NULL,
  refresh_enc TEXT,
  access_enc TEXT,
  access_exp INTEGER,
  key_hash TEXT,
  root_id TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  error TEXT,
  last_used_at TEXT,
  created_at TEXT NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS connections_user ON connections (workspace_id, user_id, deleted);
CREATE UNIQUE INDEX IF NOT EXISTS connections_key ON connections (key_hash);
-- A project's Drive: where its heavy originals and its nightly copy go.
CREATE TABLE IF NOT EXISTS project_clouds (
  workspace_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  connection_id TEXT NOT NULL,
  originals INTEGER NOT NULL DEFAULT 1,
  backup INTEGER NOT NULL DEFAULT 1,
  folder_id TEXT,
  media_folder_id TEXT,
  backup_folder_id TEXT,
  last_backup_at TEXT,
  last_backup_name TEXT,
  last_backup_url TEXT,
  backup_error TEXT,
  backup_asked INTEGER NOT NULL DEFAULT 0,
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (workspace_id, project_id)
);
-- Files found from Dada without moving them: picked in Drive, or sent by the Obsidian plugin.
CREATE TABLE IF NOT EXISTS sources (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  connection_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  external_id TEXT NOT NULL,
  title TEXT NOT NULL,
  path TEXT,
  mime TEXT,
  url TEXT,
  text TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '',
  modified_at TEXT,
  indexed_at TEXT NOT NULL,
  error TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS sources_ext ON sources (connection_id, external_id);
CREATE INDEX IF NOT EXISTS sources_ws ON sources (workspace_id);
`;

interface Row {
  id: string;
  workspace_id: string;
  user_id: string;
  provider: Provider;
  account: string;
  refresh_enc: string | null;
  access_enc: string | null;
  access_exp: number | null;
  key_hash: string | null;
  root_id: string | null;
  status: "active" | "broken";
  error: string | null;
  last_used_at: string | null;
  created_at: string;
  deleted: number;
}

export interface ProjectCloud {
  workspace_id: string;
  project_id: string;
  connection_id: string;
  originals: boolean;
  backup: boolean;
  folder_id: string | null;
  media_folder_id: string | null;
  backup_folder_id: string | null;
  last_backup_at: string | null;
  last_backup_name: string | null;
  last_backup_url: string | null;
  backup_error: string | null;
  backup_asked: boolean;
  updated_by: string;
  updated_at: string;
}

export interface Source {
  id: string;
  workspace_id: string;
  connection_id: string;
  kind: "drive" | "obsidian";
  external_id: string;
  title: string;
  path: string | null;
  mime: string | null;
  url: string | null;
  text: string;
  tags: string[];
  modified_at: string | null;
  indexed_at: string;
  error: string | null;
}

const now = () => new Date().toISOString();
const hashKey = (key: string) => createHash("sha256").update(key).digest("hex");
/** Lower case, no accents: for search. */
export const fold = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

/** Keep this much text per source for search and agents. */
export const SOURCE_TEXT_MAX = 200_000;

export class Connections {
  constructor(
    readonly db: DatabaseSync,
    private readonly box: SecretBox,
  ) {
    db.exec(SCHEMA);
  }

  // ---------- connections ----------

  private view(r: Row): Connection {
    return {
      id: r.id,
      workspace_id: r.workspace_id,
      user_id: r.user_id,
      provider: r.provider,
      account: r.account,
      status: r.status,
      error: r.error,
      root_id: r.root_id,
      last_used_at: r.last_used_at,
      created_at: r.created_at,
    };
  }

  private row(id: string): Row | undefined {
    return this.db.prepare("SELECT * FROM connections WHERE id = ? AND deleted = 0").get(id) as Row | undefined;
  }

  get(id: string): Connection | null {
    const r = this.row(id);
    return r ? this.view(r) : null;
  }

  /** A person's connections in a team. */
  mine(workspaceId: string, userId: string, provider?: Provider): Connection[] {
    const rows = this.db
      .prepare(`SELECT * FROM connections WHERE workspace_id = ? AND user_id = ? AND deleted = 0${provider ? " AND provider = ?" : ""} ORDER BY created_at`)
      .all(...(provider ? [workspaceId, userId, provider] : [workspaceId, userId])) as unknown as Row[];
    return rows.map((r) => this.view(r));
  }

  /** Google Drive: one per Google account and person; linking again refreshes it. */
  saveGoogle(workspaceId: string, userId: string, account: string, tokens: { refresh_token?: string; access_token: string; expires_in?: number }): Connection {
    const found = this.db
      .prepare("SELECT * FROM connections WHERE workspace_id = ? AND user_id = ? AND provider = 'google-drive' AND account = ? AND deleted = 0")
      .get(workspaceId, userId, account) as Row | undefined;
    const exp = Date.now() + Math.max(60, (tokens.expires_in ?? 3600) - 60) * 1000;
    if (found) {
      this.db
        .prepare("UPDATE connections SET refresh_enc = COALESCE(?, refresh_enc), access_enc = ?, access_exp = ?, status = 'active', error = NULL WHERE id = ?")
        .run(tokens.refresh_token ? this.box.seal(tokens.refresh_token) : null, this.box.seal(tokens.access_token), exp, found.id);
      return this.get(found.id)!;
    }
    if (!tokens.refresh_token) throw new ConnectionError(400, tr("Google n'a pas donné d'accès durable. Réessayez : la fenêtre Google doit demander l'accès hors ligne."));
    const id = `cnx_${randomBytes(10).toString("hex")}`;
    this.db
      .prepare(
        "INSERT INTO connections (id, workspace_id, user_id, provider, account, refresh_enc, access_enc, access_exp, created_at) VALUES (?, ?, ?, 'google-drive', ?, ?, ?, ?, ?)",
      )
      .run(id, workspaceId, userId, account, this.box.seal(tokens.refresh_token), this.box.seal(tokens.access_token), exp, now());
    return this.get(id)!;
  }

  /** The tokens of a Drive connection, for drive.ts only. */
  googleTokens(id: string): { refresh: string; access: string | null; exp: number } | null {
    const r = this.row(id);
    if (!r || r.provider !== "google-drive" || !r.refresh_enc) return null;
    let access: string | null = null;
    try {
      access = r.access_enc ? this.box.open(r.access_enc) : null;
    } catch {
      access = null;
    }
    return { refresh: this.box.open(r.refresh_enc), access, exp: r.access_exp ?? 0 };
  }

  saveAccess(id: string, access: string, expiresIn: number): void {
    this.db.prepare("UPDATE connections SET access_enc = ?, access_exp = ?, status = 'active', error = NULL WHERE id = ?").run(this.box.seal(access), Date.now() + Math.max(60, expiresIn - 60) * 1000, id);
  }

  setRoot(id: string, rootId: string | null): void {
    this.db.prepare("UPDATE connections SET root_id = ? WHERE id = ?").run(rootId, id);
  }

  broken(id: string, error: string): void {
    this.db.prepare("UPDATE connections SET status = 'broken', error = ? WHERE id = ?").run(error.slice(0, 300), id);
  }

  touch(id: string): void {
    this.db.prepare("UPDATE connections SET last_used_at = ? WHERE id = ?").run(now(), id);
  }

  /** Obsidian: a key shown once. */
  createObsidianKey(workspaceId: string, userId: string, name: string): { connection: Connection; key: string } {
    const key = `dpo_${randomBytes(24).toString("base64url")}`;
    const id = `cnx_${randomBytes(10).toString("hex")}`;
    this.db
      .prepare("INSERT INTO connections (id, workspace_id, user_id, provider, account, key_hash, created_at) VALUES (?, ?, ?, 'obsidian', ?, ?, ?)")
      .run(id, workspaceId, userId, name.trim().slice(0, 80) || "Obsidian", hashKey(key), now());
    return { connection: this.get(id)!, key };
  }

  byObsidianKey(key: string): Connection | null {
    if (!/^dpo_[A-Za-z0-9_-]{20,}$/.test(key)) return null;
    const r = this.db.prepare("SELECT * FROM connections WHERE key_hash = ? AND provider = 'obsidian' AND deleted = 0").get(hashKey(key)) as Row | undefined;
    return r ? this.view(r) : null;
  }

  /** Cut a connection: its secrets are wiped; what was indexed from it goes; files already imported stay. */
  remove(id: string): void {
    this.db.prepare("UPDATE connections SET deleted = 1, refresh_enc = NULL, access_enc = NULL, key_hash = NULL WHERE id = ?").run(id);
    this.db.prepare("DELETE FROM sources WHERE connection_id = ?").run(id);
    this.db.prepare("DELETE FROM project_clouds WHERE connection_id = ?").run(id);
  }

  // ---------- a project's Drive ----------

  cloudOf(workspaceId: string, projectId: string): ProjectCloud | null {
    const r = this.db.prepare("SELECT * FROM project_clouds WHERE workspace_id = ? AND project_id = ?").get(workspaceId, projectId) as Record<string, unknown> | undefined;
    return r ? cloudView(r) : null;
  }

  clouds(): ProjectCloud[] {
    return (this.db.prepare("SELECT * FROM project_clouds").all() as Record<string, unknown>[]).map(cloudView);
  }

  setCloud(workspaceId: string, projectId: string, userId: string, input: { connection_id: string; originals: boolean; backup: boolean }): ProjectCloud {
    const prev = this.cloudOf(workspaceId, projectId);
    const same = prev?.connection_id === input.connection_id;
    this.db
      .prepare(
        `INSERT INTO project_clouds (workspace_id, project_id, connection_id, originals, backup, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (workspace_id, project_id) DO UPDATE SET connection_id = excluded.connection_id, originals = excluded.originals, backup = excluded.backup,
           updated_by = excluded.updated_by, updated_at = excluded.updated_at${same ? "" : ", folder_id = NULL, media_folder_id = NULL, backup_folder_id = NULL, last_backup_at = NULL, last_backup_name = NULL, last_backup_url = NULL, backup_error = NULL"}`,
      )
      .run(workspaceId, projectId, input.connection_id, input.originals ? 1 : 0, input.backup ? 1 : 0, userId, now());
    return this.cloudOf(workspaceId, projectId)!;
  }

  removeCloud(workspaceId: string, projectId: string): void {
    this.db.prepare("DELETE FROM project_clouds WHERE workspace_id = ? AND project_id = ?").run(workspaceId, projectId);
  }

  setCloudFolders(workspaceId: string, projectId: string, f: { folder_id?: string; media_folder_id?: string; backup_folder_id?: string }): void {
    this.db
      .prepare("UPDATE project_clouds SET folder_id = COALESCE(?, folder_id), media_folder_id = COALESCE(?, media_folder_id), backup_folder_id = COALESCE(?, backup_folder_id) WHERE workspace_id = ? AND project_id = ?")
      .run(f.folder_id ?? null, f.media_folder_id ?? null, f.backup_folder_id ?? null, workspaceId, projectId);
  }

  backupDone(workspaceId: string, projectId: string, r: { name: string; url: string | null } | { error: string }): void {
    if ("error" in r) {
      this.db.prepare("UPDATE project_clouds SET backup_error = ?, backup_asked = 0 WHERE workspace_id = ? AND project_id = ?").run(r.error.slice(0, 300), workspaceId, projectId);
    } else {
      this.db
        .prepare("UPDATE project_clouds SET last_backup_at = ?, last_backup_name = ?, last_backup_url = ?, backup_error = NULL, backup_asked = 0 WHERE workspace_id = ? AND project_id = ?")
        .run(now(), r.name, r.url, workspaceId, projectId);
    }
  }

  askBackup(workspaceId: string, projectId: string): void {
    this.db.prepare("UPDATE project_clouds SET backup_asked = 1 WHERE workspace_id = ? AND project_id = ?").run(workspaceId, projectId);
  }

  // ---------- sources (indexed, never moved) ----------

  saveSource(input: Omit<Source, "id" | "indexed_at" | "workspace_id" | "tags" | "error"> & { tags?: string[]; error?: string | null }): Source {
    const c = this.row(input.connection_id);
    if (!c) throw new ConnectionError(404, "Connexion inconnue.");
    const found = this.db.prepare("SELECT id FROM sources WHERE connection_id = ? AND external_id = ?").get(input.connection_id, input.external_id) as { id: string } | undefined;
    const id = found?.id ?? `src_${randomBytes(10).toString("hex")}`;
    const text = input.text.slice(0, SOURCE_TEXT_MAX);
    const tags = (input.tags ?? []).map((t) => t.trim()).filter(Boolean).slice(0, 50).join("\n");
    this.db
      .prepare(
        `INSERT INTO sources (id, workspace_id, connection_id, kind, external_id, title, path, mime, url, text, tags, modified_at, indexed_at, error)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (connection_id, external_id) DO UPDATE SET title = excluded.title, path = excluded.path, mime = excluded.mime, url = excluded.url,
           text = excluded.text, tags = excluded.tags, modified_at = excluded.modified_at, indexed_at = excluded.indexed_at, error = excluded.error`,
      )
      .run(id, c.workspace_id, input.connection_id, input.kind, input.external_id, input.title.slice(0, 300), input.path, input.mime, input.url, text, tags, input.modified_at, now(), input.error ?? null);
    return this.source(id)!;
  }

  source(id: string): Source | null {
    const r = this.db.prepare("SELECT * FROM sources WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    return r ? sourceView(r) : null;
  }

  sourcesOf(connectionId: string): Source[] {
    return (this.db.prepare("SELECT * FROM sources WHERE connection_id = ? ORDER BY path, title").all(connectionId) as Record<string, unknown>[]).map(sourceView);
  }

  removeSources(connectionId: string): number {
    return Number(this.db.prepare("DELETE FROM sources WHERE connection_id = ?").run(connectionId).changes);
  }

  removeSource(connectionId: string, externalId: string): boolean {
    return Number(this.db.prepare("DELETE FROM sources WHERE connection_id = ? AND external_id = ?").run(connectionId, externalId).changes) > 0;
  }

  /**
   * What a person can find: the sources of their own connections. Indexed files are private to whoever
   * linked them, like their Drive or their notes.
   */
  search(workspaceId: string, userId: string, q: string, limit = 20): { source: Source; snippet: string; score: number }[] {
    const words = fold(q)
      .split(/[^\p{L}\p{N}#_-]+/u)
      .filter((w) => w.length > 1)
      .slice(0, 10);
    const rows = this.db
      .prepare(
        `SELECT s.* FROM sources s JOIN connections c ON c.id = s.connection_id
         WHERE s.workspace_id = ? AND c.user_id = ? AND c.deleted = 0`,
      )
      .all(workspaceId, userId) as Record<string, unknown>[];
    const out: { source: Source; snippet: string; score: number }[] = [];
    for (const r of rows) {
      const s = sourceView(r);
      if (!words.length) {
        out.push({ source: s, snippet: snippetOf(s.text, []), score: 0 });
        continue;
      }
      const title = fold(`${s.title} ${s.path ?? ""}`);
      const tags = fold(s.tags.join(" "));
      const body = fold(s.text);
      let score = 0;
      let all = true;
      for (const w of words) {
        const inTitle = title.includes(w);
        const inTags = tags.includes(w.replace(/^#/, ""));
        const inBody = body.includes(w);
        if (!inTitle && !inTags && !inBody) {
          all = false;
          break;
        }
        score += (inTitle ? 5 : 0) + (inTags ? 3 : 0) + (inBody ? 1 + Math.min(4, body.split(w).length - 2) * 0.25 : 0);
      }
      if (all) out.push({ source: s, snippet: snippetOf(s.text, words), score });
    }
    return out.sort((a, b) => b.score - a.score || (b.source.modified_at ?? "").localeCompare(a.source.modified_at ?? "")).slice(0, limit);
  }

  /** A source the person may read (their own connection's). */
  readable(workspaceId: string, userId: string, id: string): Source | null {
    const s = this.source(id);
    if (!s || s.workspace_id !== workspaceId) return null;
    const c = this.get(s.connection_id);
    return c && c.user_id === userId ? s : null;
  }

  counts(connectionId: string): number {
    return Number((this.db.prepare("SELECT COUNT(*) AS n FROM sources WHERE connection_id = ?").get(connectionId) as { n: number }).n);
  }
}

function cloudView(r: Record<string, unknown>): ProjectCloud {
  return {
    ...(r as unknown as ProjectCloud),
    originals: !!r.originals,
    backup: !!r.backup,
    backup_asked: !!r.backup_asked,
  };
}

function sourceView(r: Record<string, unknown>): Source {
  return { ...(r as unknown as Source), tags: String(r.tags ?? "").split("\n").filter(Boolean) };
}

/** A short passage around the first word found. */
export function snippetOf(text: string, words: string[], size = 220): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (!flat) return "";
  const folded = fold(flat);
  let at = -1;
  for (const w of words) {
    const i = folded.indexOf(w);
    if (i >= 0 && (at < 0 || i < at)) at = i;
  }
  if (at < 0) return flat.length > size ? `${flat.slice(0, size)}…` : flat;
  const start = Math.max(0, at - Math.floor(size / 3));
  const end = Math.min(flat.length, start + size);
  return `${start > 0 ? "…" : ""}${flat.slice(start, end)}${end < flat.length ? "…" : ""}`;
}
