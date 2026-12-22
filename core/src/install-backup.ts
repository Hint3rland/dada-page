import { createCipheriv, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { createReadStream } from "node:fs";
import { open, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Connections, SecretBox } from "./connections.ts";
import type { Drive, DriveFile, UploadSource } from "./drive.ts";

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
export async function encryptedSource(path: string, recovery: Buffer): Promise<UploadSource> {
  const { enc, mac } = backupKeys(recovery);
  const iv = randomBytes(16);
  const size = (await stat(path)).size;
  const hmac = createHmac("sha256", mac).update(MAGIC).update(iv);
  const cipher = createCipheriv("aes-256-ctr", enc, iv);
  for await (const chunk of createReadStream(path, { highWaterMark: 4 << 20 })) hmac.update(cipher.update(chunk as Buffer));
  hmac.update(cipher.final());
  const tag = hmac.digest();
  const head = Buffer.concat([MAGIC, iv]);
  const total = HEAD + size + TAG;
  return {
    size: total,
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
          if (bytesRead !== len) throw new Error("Lecture de la sauvegarde interrompue.");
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
  if (data.length < HEAD + TAG || !data.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error("Ce n'est pas une sauvegarde chiffrée Dada Page.");
  const body = data.subarray(0, data.length - TAG);
  const want = createHmac("sha256", mac).update(body).digest();
  if (!timingSafeEqual(want, data.subarray(data.length - TAG))) throw new Error("Clé de secours incorrecte, ou fichier abîmé.");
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
  constructor(
    private readonly db: DatabaseSync,
    private readonly box: SecretBox,
    private readonly connections: Connections,
    private readonly drive: Drive | null,
    /** The folder backup.sh writes to, as core sees it (read-only). Null: this install cannot use it. */
    readonly dir: string | null,
  ) {
    db.exec(SCHEMA);
    db.prepare("INSERT OR IGNORE INTO install_backup (id) VALUES (1)").run();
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

  set(input: { connection_id: string; enabled: boolean; keep: number; by: string }): void {
    const keep = (KEEP_CHOICES as readonly number[]).includes(input.keep) ? input.keep : 7;
    const before = this.state();
    this.recoveryKey();
    this.db
      .prepare("UPDATE install_backup SET connection_id = ?, enabled = ?, keep = ?, set_by = ?, folder_id = CASE WHEN connection_id = ? THEN folder_id ELSE NULL END, error = CASE WHEN ? THEN error ELSE NULL END WHERE id = 1")
      .run(input.connection_id, input.enabled ? 1 : 0, keep, input.by, input.connection_id, input.enabled ? 1 : 0);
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
      this.failed(cx ? (cx.error ?? "L'accès à ce Drive est perdu : reliez-le à nouveau.") : "Le Drive choisi n'est plus relié.");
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

  private async send(s: InstallBackupState, file: { name: string; path: string }): Promise<DriveFile> {
    const drive = this.drive!;
    const cid = s.connection_id!;
    const root = await drive.root(cid);
    const folder = await drive.folder(cid, FOLDER, root, s.folder_id);
    if (folder !== s.folder_id) this.db.prepare("UPDATE install_backup SET folder_id = ? WHERE id = 1").run(folder);
    const source = await encryptedSource(file.path, this.recoveryKey());
    const up = await drive.upload(cid, { name: `${file.name}.dadaenc`, mime: "application/octet-stream", parentId: folder, source });
    const old = toRemove((await drive.children(cid, folder)).filter((x) => x.name.endsWith(".dadaenc")), s.keep);
    for (const id of old) await drive.remove(cid, id).catch(() => undefined);
    this.db
      .prepare("UPDATE install_backup SET last_name = ?, last_at = ?, last_url = ?, error = NULL, error_at = NULL, asked = 0 WHERE id = 1")
      .run(file.name, new Date().toISOString(), up.webViewLink ?? null);
    return up;
  }
}
