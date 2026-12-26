import { createCipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { open, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Connections, SecretBox } from "./connections.ts";
import type { Drive, DriveFile, UploadSource } from "./drive.ts";
import { tr } from "./lang/index.ts";

/**
 * The whole install's nightly backup, sent to a Google Drive an admin linked (Réglages > Outils reliés).
 *
 * backup.sh writes backups/dada-YYYYmmdd-HHMM.tar.gz on the server (accounts, databases, media, settings).
 * Core sees that folder read-only (DADA_INSTALL_BACKUPS) and sends each new archive to
 * "Dada Page/Sauvegardes du serveur" on the Drive, encrypted: the archive holds the install's secrets.
 *
 * Encryption, readable later with openssl alone (deploy/selfhost/decrypt-backup.sh):
 *   "DADAENC1" (8 bytes) | IV (16) | AES-256-CTR(archive) | HMAC-SHA256(everything before) (32)
 * Both keys come from one recovery key, shown to admins to keep somewhere safe: without it, the copies
 * on the Drive cannot be opened (that is the point if the Drive leaks, and the risk if the key is lost).
 *
 * Each copy is checked once it is there: Google's checksum must be the one of what was sent.
 *
 * Core never touches the server's own archives. It leaves small files in its data volume (update/, the folder
 * shared with update.sh), which backup.sh and "update.sh --cron" read:
 *   update/backup-auto      "on": update.sh makes an archive each night
 *   update/backup-request   an admin asked for one now
 *   update/backup-sent      "name size" lines: archives whose checked copy is on the Drive, that backup.sh may remove
 *   update/backup-status.json  written by backup.sh: done or failed, with a message
 */

export const MAGIC = Buffer.from("DADAENC1");
const HEAD = MAGIC.length + 16;
const TAG = 32;
export const KEEP_CHOICES = [7, 14, 30] as const;
const FOLDER = "Sauvegardes du serveur";
/** A file still being written by backup.sh is left alone until it has not changed for this long. */
const SETTLED_MS = 5 * 60_000;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS install_backup (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  connection_id TEXT,
  enabled INTEGER NOT NULL DEFAULT 0,
  keep INTEGER NOT NULL DEFAULT 7,
  key_enc TEXT,
  folder_id TEXT,
  last_name TEXT,
  last_at TEXT,
  last_url TEXT,
  error TEXT,
  error_at TEXT,
  asked INTEGER NOT NULL DEFAULT 0,
  set_by TEXT
);`;

export interface InstallBackupState {
  connection_id: string | null;
  enabled: boolean;
  keep: number;
  folder_id: string | null;
  last_name: string | null;
  last_at: string | null;
  last_url: string | null;
  error: string | null;
  error_at: string | null;
  asked: boolean;
  /** Remove the server's archive once its copy on the Drive is checked. */
  free_local: boolean;
  /** An admin has seen the recovery key. Before that, nothing is removed from the server. */
  key_seen: boolean;
  /** The folder picked for the copies (in a Drive or a shared drive). Null: "Dada Page" in My Drive. */
  target_id: string | null;
  target_name: string | null;
}

/** What backup.sh said last time it ran. */
export interface ServerBackup {
  state: "running" | "done" | "failed";
  at: string;
  message: string;
}

/** enc and mac keys from the recovery key, the same way decrypt-backup.sh does with openssl. */
export function backupKeys(recovery: Buffer): { enc: Buffer; mac: Buffer } {
  return { enc: createHmac("sha256", recovery).update("enc").digest(), mac: createHmac("sha256", recovery).update("mac").digest() };
}

/** The counter block for a byte offset: CTR mode can start anywhere, so pieces are encrypted as they are sent. */
function ivAt(iv: Buffer, offset: number): Buffer {
  const out = Buffer.from(iv);
  let add = BigInt(Math.floor(offset / 16));
  for (let i = 15; i >= 0 && add > 0n; i--) {
    const sum = BigInt(out[i]!) + (add & 0xffn);
    out[i] = Number(sum & 0xffn);
    add = (add >> 8n) + (sum >> 8n);
  }
  return out;
}

function encryptAt(enc: Buffer, iv: Buffer, offset: number, plain: Uint8Array): Buffer {
  const skip = offset % 16;
  const c = createCipheriv("aes-256-ctr", enc, ivAt(iv, offset - skip));
  if (skip) c.update(Buffer.alloc(skip));
  return Buffer.concat([c.update(plain), c.final()]);
}

/**
 * The encrypted file, without writing it to disk (the server may lack room for a second copy):
 * one pass reads the archive to compute the tag, then pieces are encrypted as the upload asks for them.
 */
export async function encryptedSource(path: string, recovery: Buffer): Promise<UploadSource & { md5: string }> {
  const { enc, mac } = backupKeys(recovery);
  const iv = randomBytes(16);
  const size = (await stat(path)).size;
  const hmac = createHmac("sha256", mac).update(MAGIC).update(iv);
  const cipher = createCipheriv("aes-256-ctr", enc, iv);
  const md5 = createHash("md5").update(MAGIC).update(iv);
  let seen = 0;
  for await (const chunk of createReadStream(path, { highWaterMark: 4 << 20 })) {
    const part = cipher.update(chunk as Buffer);
    seen += part.length;
    hmac.update(part);
    md5.update(part);
  }
  if (seen !== size) throw new Error(tr("La sauvegarde a changé pendant sa lecture."));
  const tag = hmac.digest();
  md5.update(tag);
  const head = Buffer.concat([MAGIC, iv]);
  const total = HEAD + size + TAG;
  return {
    size: total,
    md5: md5.digest("hex"),
    async read(offset: number, length: number): Promise<Uint8Array> {
      const parts: Buffer[] = [];
      let at = offset;
      const end = Math.min(total, offset + length);
      if (at < HEAD) {
        parts.push(head.subarray(at, Math.min(HEAD, end)));
        at = Math.min(HEAD, end);
      }
      if (at < HEAD + size && at < end) {
        const from = at - HEAD;
        const len = Math.min(end, HEAD + size) - at;
        const buf = Buffer.alloc(len);
        const fh = await open(path, "r");
        try {
          const { bytesRead } = await fh.read(buf, 0, len, from);
          if (bytesRead !== len) throw new Error(tr("Lecture de la sauvegarde interrompue."));
        } finally {
          await fh.close();
        }
        parts.push(encryptAt(enc, iv, from, buf));
        at += len;
      }
      if (at < end) parts.push(tag.subarray(at - HEAD - size, end - HEAD - size));
      return Buffer.concat(parts);
    },
  };
}

/** Opens a file made by encryptedSource (tests, and the same steps as decrypt-backup.sh). */
export function decryptBackup(data: Buffer, recovery: Buffer): Buffer {
  const { enc, mac } = backupKeys(recovery);
  if (data.length < HEAD + TAG || !data.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error(tr("Ce n'est pas une sauvegarde chiffrée Dada Page."));
  const body = data.subarray(0, data.length - TAG);
  const want = createHmac("sha256", mac).update(body).digest();
  if (!timingSafeEqual(want, data.subarray(data.length - TAG))) throw new Error(tr("Clé de secours incorrecte, ou fichier abîmé."));
  const d = createCipheriv("aes-256-ctr", enc, data.subarray(MAGIC.length, HEAD));
  return Buffer.concat([d.update(data.subarray(HEAD, data.length - TAG)), d.final()]);
}

/** Which copies stay on the Drive: the newest `keep`, and the first one of each of the last 12 months. */
export function toRemove(files: { id: string; name: string }[], keep: number): string[] {
  const dated = files
    .map((f) => ({ f, stamp: /dada-(\d{8})-(\d{4})/.exec(f.name)?.slice(1).join("") ?? "" }))
    .filter((x) => x.stamp)
    .sort((a, b) => b.stamp.localeCompare(a.stamp));
  const kept = new Set(dated.slice(0, keep).map((x) => x.f.id));
  const months = new Map<string, string>();
  for (const x of [...dated].reverse()) if (!months.has(x.stamp.slice(0, 6))) months.set(x.stamp.slice(0, 6), x.f.id);
  for (const id of [...months.values()].slice(-12)) kept.add(id);
  return dated.filter((x) => !kept.has(x.f.id)).map((x) => x.f.id);
}

export class InstallBackup {
  /** The copy on its way, for the settings page. */
  progress: { name: string; sent: number; size: number } | null = null;

  constructor(
    private readonly db: DatabaseSync,
    private readonly box: SecretBox,
    private readonly connections: Connections,
    private readonly drive: Drive | null,
    /** The folder backup.sh writes to, as core sees it (read-only). Null: this install cannot use it. */
    readonly dir: string | null,
    /** The folder shared with update.sh and backup.sh, inside core's data volume. */
    private readonly shared: string | null = null,
    /** This install's address: names its folder when several installs send to the same place. */
    private readonly host = "",
    /** The hosted offer: we make the archive and tidy the server ourselves, only the copy on the Drive is theirs. */
    readonly managed = false,
  ) {
    db.exec(SCHEMA);
    const has = new Set((db.prepare("PRAGMA table_info(install_backup)").all() as { name: string }[]).map((c) => c.name));
    for (const [name, type] of [["free_local", "INTEGER NOT NULL DEFAULT 0"], ["key_seen", "INTEGER NOT NULL DEFAULT 0"], ["target_id", "TEXT"], ["target_name", "TEXT"], ["sent", "TEXT"]] as const)
      if (!has.has(name)) db.exec(`ALTER TABLE install_backup ADD COLUMN ${name} ${type}`);
    db.prepare("INSERT OR IGNORE INTO install_backup (id) VALUES (1)").run();
    this.share();
  }

  // ---------- what backup.sh and update.sh read and write ----------

  private leave(name: string, content: string | null): void {
    if (!this.shared) return;
    try {
      const file = join(this.shared, name);
      if (content === null) return rmSync(file, { force: true });
      mkdirSync(this.shared, { recursive: true });
      writeFileSync(`${file}.tmp`, content, { mode: 0o644 });
      renameSync(`${file}.tmp`, file);
    } catch (error) {
      console.error("[install backup]", error instanceof Error ? error.message : error);
    }
  }

  /** Tells the server's scripts what is wanted, and which archives are safe to remove. */
  private share(): void {
    const s = this.state();
    this.leave("backup-auto", s.enabled ? "on" : "off");
    const free = !this.managed && s.enabled && s.free_local && s.key_seen ? this.sent() : [];
    this.leave("backup-sent", free.map((x) => `${x.name} ${x.size}\n`).join(""));
  }

  private sent(): { name: string; size: number }[] {
    const r = this.db.prepare("SELECT sent FROM install_backup WHERE id = 1").get() as { sent: string | null };
    return r.sent ? (JSON.parse(r.sent) as { name: string; size: number }[]) : [];
  }

  /** Was this copy compared with what Google holds? Copies sent by older versions were not. */
  checked(name: string | null): boolean {
    return this.sent().some((x) => x.name === name);
  }

  /** What backup.sh said last. */
  server(): ServerBackup | null {
    if (!this.shared) return null;
    try {
      return JSON.parse(readFileSync(join(this.shared, "backup-status.json"), "utf8")) as ServerBackup;
    } catch {
      return null;
    }
  }

  /** Asks the server for a fresh archive. It goes to the Drive once it is finished. */
  requestArchive(): void {
    this.leave("backup-request", new Date().toISOString());
  }

  state(): InstallBackupState {
    const r = this.db.prepare("SELECT * FROM install_backup WHERE id = 1").get() as Record<string, unknown>;
    return {
      connection_id: (r.connection_id as string) ?? null,
      enabled: !!r.enabled,
      keep: Number(r.keep) || 7,
      folder_id: (r.folder_id as string) ?? null,
      last_name: (r.last_name as string) ?? null,
      last_at: (r.last_at as string) ?? null,
      last_url: (r.last_url as string) ?? null,
      error: (r.error as string) ?? null,
      error_at: (r.error_at as string) ?? null,
      asked: !!r.asked,
      free_local: !!r.free_local,
      key_seen: !!r.key_seen,
      target_id: (r.target_id as string) ?? null,
      target_name: (r.target_name as string) ?? null,
    };
  }

  /** The recovery key, made the first time it is needed. Shown to admins only. */
  recoveryKey(): Buffer {
    const r = this.db.prepare("SELECT key_enc FROM install_backup WHERE id = 1").get() as { key_enc: string | null };
    if (r.key_enc) return Buffer.from(this.box.open(r.key_enc), "hex");
    const key = randomBytes(32);
    this.db.prepare("UPDATE install_backup SET key_enc = ? WHERE id = 1").run(this.box.seal(key.toString("hex")));
    return key;
  }

  keySeen(): void {
    this.db.prepare("UPDATE install_backup SET key_seen = 1 WHERE id = 1").run();
    this.share();
  }

  /** Where the copies go: a folder the person picked with this account, or null for "Dada Page" in My Drive. */
  setTarget(connectionId: string, target: { id: string; name: string } | null, by: string): void {
    this.db
      .prepare("UPDATE install_backup SET connection_id = ?, target_id = ?, target_name = ?, folder_id = NULL, set_by = ?, error = NULL, error_at = NULL WHERE id = 1")
      .run(connectionId, target?.id ?? null, target?.name ?? null, by);
  }

  set(input: { connection_id: string; enabled: boolean; keep: number; free_local?: boolean; by: string }): void {
    const keep = (KEEP_CHOICES as readonly number[]).includes(input.keep) ? input.keep : 7;
    const before = this.state();
    this.recoveryKey();
    // Another account cannot see the folder picked with the first one.
    if (before.connection_id !== input.connection_id) this.setTarget(input.connection_id, null, input.by);
    this.db
      .prepare("UPDATE install_backup SET enabled = ?, keep = ?, free_local = ?, set_by = ?, error = CASE WHEN ? THEN error ELSE NULL END WHERE id = 1")
      .run(input.enabled ? 1 : 0, keep, input.free_local ? 1 : 0, input.by, input.enabled ? 1 : 0);
    this.share();
    // Turned on: the newest archive goes at the next round, not tomorrow.
    if (input.enabled && !before.enabled) this.ask();
  }

  ask(): void {
    this.db.prepare("UPDATE install_backup SET asked = 1 WHERE id = 1").run();
  }

  /** The newest finished archive on the server, if the folder is visible. */
  async newest(now = Date.now()): Promise<{ name: string; path: string; size: number; mtime: number } | null> {
    if (!this.dir) return null;
    const names = (await readdir(this.dir).catch(() => [] as string[])).filter((n) => /^dada-\d{8}-\d{4}\.tar\.gz$/.test(n)).sort().reverse();
    for (const name of names) {
      const path = join(this.dir, name);
      const s = await stat(path).catch(() => null);
      if (s && now - s.mtimeMs >= SETTLED_MS) return { name, path, size: s.size, mtime: s.mtimeMs };
    }
    return null;
  }

  /** One round: sends the newest archive when it was not sent yet. */
  async tick(now = Date.now()): Promise<"sent" | "nothing" | "off"> {
    const s = this.state();
    if (!s.enabled || !s.connection_id || !this.drive) return "off";
    const cx = this.connections.get(s.connection_id);
    if (!cx || cx.status !== "active") {
      this.failed(cx ? (cx.error ?? tr("L'accès à ce Drive est perdu : reliez-le à nouveau.")) : tr("Le Drive choisi n'est plus relié."));
      return "off";
    }
    const file = await this.newest(now);
    if (!file || (file.name === s.last_name && !s.asked)) return "nothing";
    // After a failure, wait an hour before trying the same file again (unless someone asked).
    if (!s.asked && s.error_at && file.name !== s.last_name && now - Date.parse(s.error_at) < 3600_000) return "nothing";
    try {
      await this.send(s, file);
      return "sent";
    } catch (error) {
      this.failed(error instanceof Error ? error.message : String(error));
      throw error;
    }
  }

  private failed(message: string): void {
    this.db.prepare("UPDATE install_backup SET error = ?, error_at = ?, asked = 0 WHERE id = 1").run(message.slice(0, 300), new Date().toISOString());
  }

  private async send(s: InstallBackupState, file: { name: string; path: string; size: number }): Promise<DriveFile> {
    const drive = this.drive!;
    const cid = s.connection_id!;
    // In a picked folder, one sub-folder per install: each removes only its own old copies.
    const folder = s.target_id
      ? await drive.folder(cid, `Sauvegardes ${this.host || "Dada Page"}`, (await drive.pickedFolder(cid, s.target_id)).id, s.folder_id)
      : await drive.folder(cid, FOLDER, await drive.root(cid), s.folder_id);
    if (folder !== s.folder_id) this.db.prepare("UPDATE install_backup SET folder_id = ? WHERE id = 1").run(folder);
    const source = await encryptedSource(file.path, this.recoveryKey());
    this.progress = { name: file.name, sent: 0, size: source.size };
    let up: DriveFile;
    try {
      up = await drive.upload(cid, {
        name: `${file.name}.dadaenc`,
        mime: "application/octet-stream",
        parentId: folder,
        source,
        onProgress: (sent) => {
          if (this.progress) this.progress.sent = sent;
        },
      });
    } finally {
      this.progress = null;
    }
    // What Google holds must be exactly what was sent, before anything older goes.
    const there = up.md5Checksum ? up : await drive.meta(cid, up.id);
    if (there.md5Checksum !== source.md5 || Number(there.size) !== source.size) {
      await drive.remove(cid, up.id).catch(() => undefined);
      throw new Error(tr("La copie arrivée sur le Drive n'est pas identique à la sauvegarde. Nouvel essai dans une heure."));
    }
    const old = toRemove((await drive.children(cid, folder)).filter((x) => x.name.endsWith(".dadaenc")), s.keep);
    for (const id of old) await drive.remove(cid, id).catch(() => undefined);
    const sent = [...this.sent().filter((x) => x.name !== file.name), { name: file.name, size: file.size }].slice(-30);
    this.db
      .prepare("UPDATE install_backup SET last_name = ?, last_at = ?, last_url = ?, sent = ?, error = NULL, error_at = NULL, asked = 0 WHERE id = 1")
      .run(file.name, new Date().toISOString(), up.webViewLink ?? null, JSON.stringify(sent));
    this.share();
    return up;
  }
}
