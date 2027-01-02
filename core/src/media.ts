import { createHash, randomBytes } from "node:crypto";
import { closeSync, copyFileSync, existsSync, fstatSync, linkSync, mkdirSync, openSync, renameSync, rmSync, statSync, writeSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Viewer } from "./library.ts";

/**
 * Media files for pages: images, videos and sounds a page shows at a stable address.
 *
 * Pages stay one HTML file. Big files travel on the side: an agent asks for an upload, sends the
 * bytes (in parts, so a proxy that limits a request's size is no problem), and writes the address
 * it got in its page (<img>, <video>, <audio>). The address is known before the bytes arrive, so
 * the agent can write the page while the upload runs.
 *
 * Files live on disk under <dataDir>/media, not in SQLite. Each file has an unguessable address
 * (/id/media/<id>/<name>), readable by anyone who has it, like an unlisted video link: pages are
 * shown on another domain, which cannot carry the person's session. A project can close its files
 * to its own people (see media-access.ts).
 */

export const MEDIA_TYPES: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/avif": "avif",
  "image/svg+xml": "svg",
  // Photos from phones and scanners. The server makes a JPEG preview of them.
  "image/heic": "heic",
  "image/heif": "heif",
  "image/tiff": "tif",
  "image/bmp": "bmp",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "video/quicktime": "mov",
  "audio/mpeg": "mp3",
  "audio/mp4": "m4a",
  "audio/aac": "aac",
  "audio/wav": "wav",
  "audio/ogg": "ogg",
  "audio/flac": "flac",
  "application/pdf": "pdf",
  // Results that other services hand back (renders, subtitles, 3D, archives). Served as downloads, no preview.
  "image/x-exr": "exr",
  "text/vtt": "vtt",
  "application/x-subrip": "srt",
  "model/gltf-binary": "glb",
  "application/x-blender": "blend",
  "application/zip": "zip",
};
const EXT_TYPES: Record<string, string> = { ...Object.fromEntries(Object.entries(MEDIA_TYPES).map(([m, e]) => [e, m])), jpeg: "image/jpeg", tiff: "image/tiff", hif: "image/heif", m4v: "video/mp4", oga: "audio/ogg", opus: "audio/ogg" };

/** One part of an upload: small enough for any proxy (Cloudflare's free plan stops at 100 MB). */
export const PART_BYTES = 50 * 1024 * 1024;
/** How long an upload address stays open. */
const UPLOAD_HOURS = 24;

export class MediaError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface MediaFile {
  id: string;
  url: string;
  name: string;
  mime: string;
  bytes: number;
  /** "complete", or "uploading" while parts are still expected. */
  state: "uploading" | "complete";
  received: number;
  sha256: string | null;
  created_at: string;
  created_by_name?: string;
}

export interface NewUpload extends MediaFile {
  upload_url: string;
  part_bytes: number;
  expires_at: string;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS media_files (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  name TEXT NOT NULL,
  mime TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  received INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'uploading',
  sha256 TEXT,
  upload_token_hash TEXT,
  expires_at TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  completed_at TEXT
);
CREATE INDEX IF NOT EXISTS media_files_ws ON media_files(workspace_id, created_at);
`;

interface Row {
  id: string;
  workspace_id: string;
  name: string;
  mime: string;
  bytes: number;
  received: number;
  state: "uploading" | "complete";
  sha256: string | null;
  upload_token_hash: string | null;
  expires_at: string | null;
  created_by: string;
  created_at: string;
}

export class Media {
  private readonly dir: string;
  private readonly partsDir: string;
  /** Set by the media library: for one person, whether a file is somewhere they can look; null when it is nowhere. */
  places: ((viewer: Viewer) => (fileId: string) => boolean | null) | null = null;

  constructor(
    readonly db: DatabaseSync,
    dataDir: string,
    /** The app's address, e.g. https://pages.example.com */
    private readonly publicUrl: string,
    /** The biggest file accepted. */
    readonly maxBytes = 20 * 1024 * 1024 * 1024,
  ) {
    db.exec(SCHEMA);
    this.dir = dataDir === ":memory:" ? join(process.env.TMPDIR ?? "/tmp", `dada-media-${process.pid}-${randomBytes(4).toString("hex")}`) : join(dataDir, "media");
    this.partsDir = join(this.dir, "uploading");
    mkdirSync(this.partsDir, { recursive: true });
  }

  /** Opens an upload: returns the file's final address and where to send its bytes. */
  start(viewer: Viewer, input: { name: string; size: number; mime?: string }): NewUpload {
    const name = cleanName(input.name);
    const mime = mediaType(name, input.mime);
    const size = Number(input.size);
    if (!Number.isSafeInteger(size) || size <= 0) throw new MediaError(400, "size must be the file's size in bytes.");
    if (size > this.maxBytes) throw new MediaError(413, `The file is too big (${gb(size)}). The limit is ${gb(this.maxBytes)}.`);
    const id = `med_${randomBytes(16).toString("hex")}`;
    const token = randomBytes(24).toString("base64url");
    const now = new Date();
    const expires = new Date(now.getTime() + UPLOAD_HOURS * 3600_000).toISOString();
    this.db
      .prepare("INSERT INTO media_files (id, workspace_id, name, mime, bytes, upload_token_hash, expires_at, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, viewer.workspaceId, name, mime, size, hashToken(token), expires, viewer.userId, now.toISOString());
    closeSync(openSync(this.partPath(id), "w"));
    return {
      ...this.view(this.row(id)!),
      upload_url: `${this.publicUrl}/id/media-upload/${id}?t=${token}`,
      part_bytes: PART_BYTES,
      expires_at: expires,
    };
  }

  /**
   * Receives one part. `offset` must be the number of bytes already received, so a part sent twice
   * (a retry after a lost answer) is recognised and not written twice. Returns the file as it stands.
   */
  async receive(id: string, token: string, offset: number, body: AsyncIterable<Uint8Array>): Promise<MediaFile> {
    const row = this.row(id);
    if (!row || row.state !== "uploading" || !row.upload_token_hash || hashToken(token) !== row.upload_token_hash) throw new MediaError(404, "No upload open at this address.");
    if (row.expires_at && row.expires_at < new Date().toISOString()) throw new MediaError(410, "This upload address has expired. Ask for a new one.");
    if (!Number.isSafeInteger(offset) || offset < 0) throw new MediaError(400, "offset must be a number of bytes.");
    if (offset < row.received) {
      // Already have these bytes (a retry): read and drop the body, answer with where we are.
      for await (const _ of body) void _;
      return this.view(row);
    }
    if (offset > row.received) throw new MediaError(409, `Send the part that starts at byte ${row.received}.`);

    const path = this.partPath(id);
    const fd = openSync(path, "r+");
    let written = row.received;
    try {
      for await (const chunk of body) {
        if (written + chunk.length > row.bytes) throw new MediaError(413, `More bytes than announced (${row.bytes}).`);
        if (chunk.length > 0 && written === 0 && !looksLike(row.mime, chunk)) throw new MediaError(415, `This does not look like a ${row.mime} file.`);
        writeSync(fd, chunk, 0, chunk.length, written);
        written += chunk.length;
      }
    } catch (error) {
      closeSync(fd);
      throw error;
    }
    const onDisk = fstatSync(fd).size;
    closeSync(fd);
    if (onDisk !== written) throw new MediaError(500, "The part was not saved completely. Send it again.");
    this.db.prepare("UPDATE media_files SET received = ? WHERE id = ?").run(written, id);
    if (written === row.bytes) await this.finish(id);
    return this.view(this.row(id)!);
  }

  /** Stores a whole file at once (base64 or a download): small files, agents without a shell. */
  async put(viewer: Viewer, input: { name: string; mime?: string; bytes: Uint8Array }): Promise<MediaFile> {
    if (!input.bytes.length) throw new MediaError(400, "The file is empty.");
    const up = this.start(viewer, { name: input.name, size: input.bytes.length, mime: input.mime });
    const token = new URL(up.upload_url).searchParams.get("t")!;
    return this.receive(up.id, token, 0, (async function* () {
      yield input.bytes;
    })());
  }

  private async finish(id: string): Promise<void> {
    const part = this.partPath(id);
    const hash = createHash("sha256");
    const { createReadStream } = await import("node:fs");
    for await (const chunk of createReadStream(part)) hash.update(chunk as Buffer);
    renameSync(part, this.filePath(id));
    this.db
      .prepare("UPDATE media_files SET state = 'complete', sha256 = ?, upload_token_hash = NULL, expires_at = NULL, completed_at = ? WHERE id = ?")
      .run(hash.digest("hex"), new Date().toISOString(), id);
  }

  /** A finished file, for serving. Null while it is uploading or when the address is wrong. */
  file(id: string, name: string): { path: string; mime: string; name: string; bytes: number; sha256: string } | null {
    if (!/^med_[a-f0-9]{32}$/.test(id)) return null;
    const row = this.row(id);
    if (!row || row.state !== "complete" || row.name !== name) return null;
    const path = this.filePath(id);
    if (!existsSync(path)) return null;
    return { path, mime: row.mime, name: row.name, bytes: statSync(path).size, sha256: row.sha256 ?? "" };
  }

  /** Same as file(), for someone who knows the address without the name: the id alone is the secret. */
  fileById(id: string): ReturnType<Media["file"]> {
    const row = /^med_[a-f0-9]{32}$/.test(id) ? this.row(id) : undefined;
    return row ? this.file(id, row.name) : null;
  }

  /** Takes a file made on this server (a preview) and stores it: it gets its own address. The source is moved. */
  async adopt(viewer: Viewer, srcPath: string, input: { name: string; mime: string }): Promise<MediaFile> {
    const name = cleanName(input.name);
    const id = `med_${randomBytes(16).toString("hex")}`;
    const bytes = statSync(srcPath).size;
    const hash = createHash("sha256");
    const { createReadStream } = await import("node:fs");
    for await (const chunk of createReadStream(srcPath)) hash.update(chunk as Buffer);
    try {
      renameSync(srcPath, this.filePath(id));
    } catch {
      copyFileSync(srcPath, this.filePath(id));
      rmSync(srcPath, { force: true });
    }
    const now = new Date().toISOString();
    this.db
      .prepare("INSERT INTO media_files (id, workspace_id, name, mime, bytes, received, state, sha256, created_by, created_at, completed_at) VALUES (?, ?, ?, ?, ?, ?, 'complete', ?, ?, ?, ?)")
      .run(id, viewer.workspaceId, name, input.mime, bytes, bytes, hash.digest("hex"), viewer.userId, now, now);
    return this.view(this.row(id)!);
  }

  /** The same file again, at its own address: it stays when the first one goes. On disk both share the same bytes. */
  duplicate(viewer: Viewer, id: string, name?: string): MediaFile {
    const row = this.row(id);
    const from = this.localPath(viewer.workspaceId, id);
    if (!row || !from) throw new MediaError(404, `No file ${id}.`);
    const copy = `med_${randomBytes(16).toString("hex")}`;
    try {
      linkSync(from, this.filePath(copy));
    } catch {
      copyFileSync(from, this.filePath(copy));
    }
    const at = new Date().toISOString();
    this.db
      .prepare("INSERT INTO media_files (id, workspace_id, name, mime, bytes, received, state, sha256, created_by, created_at, completed_at) VALUES (?, ?, ?, ?, ?, ?, 'complete', ?, ?, ?, ?)")
      .run(copy, row.workspace_id, name ?? row.name, row.mime, row.bytes, row.bytes, row.sha256, viewer.userId, at, at);
    return this.view(this.row(copy)!);
  }

  /** Where a finished file of the team is on disk (for making previews). Null when it is not there. */
  localPath(workspaceId: string, id: string): string | null {
    const row = this.row(id);
    if (!row || row.workspace_id !== workspaceId || row.state !== "complete") return null;
    const path = this.filePath(id);
    return existsSync(path) ? path : null;
  }

  /** Deletes a file of the team and its bytes (an original that stays on the person's disk). */
  remove(workspaceId: string, id: string): void {
    const row = this.row(id);
    if (!row || row.workspace_id !== workspaceId) return;
    rmSync(this.filePath(id), { force: true });
    rmSync(this.partPath(id), { force: true });
    this.db.prepare("DELETE FROM media_files WHERE id = ?").run(id);
  }

  /** Is a file still uploading? (to answer "not yet" rather than "not found") */
  uploading(id: string): boolean {
    return this.row(id)?.state === "uploading";
  }

  get(viewer: Viewer, id: string): MediaFile {
    const row = this.row(id);
    if (!row || row.workspace_id !== viewer.workspaceId || !this.finder(viewer)(row)) throw new MediaError(404, `No file ${id}.`);
    return this.view(row);
  }

  /** Whether a file belongs to this team (its address, found in a page, already lets anyone read it). */
  inTeam(workspaceId: string, id: string): boolean {
    return this.row(id)?.workspace_id === workspaceId;
  }
  /**
   * Whether the person may find a file through the API: they sent it, or it is used where they can look.
   * A file linked nowhere belongs to the team. (Its own address stays open, for the pages that show it.)
   */
  private finder(viewer: Viewer): (row: Row) => boolean {
    if (!this.places) return (row) => viewer.role !== "guest" || row.created_by === viewer.userId;
    const places = this.places(viewer);
    return (row) => row.created_by === viewer.userId || (places(row.id) ?? viewer.role !== "guest");
  }
  list(viewer: Viewer, limit = 50): MediaFile[] {
    const rows = this.db
      .prepare(
        `SELECT m.*, u.name AS created_by_name FROM media_files m LEFT JOIN users u ON u.id = m.created_by
         WHERE m.workspace_id = ? ORDER BY m.created_at DESC`,
      )
      .iterate(viewer.workspaceId) as unknown as Iterable<Row & { created_by_name: string | null }>;
    const max = Math.min(Math.max(limit, 1), 500);
    const mayFind = this.finder(viewer);
    const out: MediaFile[] = [];
    for (const r of rows) {
      if (mayFind(r)) out.push({ ...this.view(r), created_by_name: r.created_by_name ?? undefined });
      if (out.length >= max) break;
    }
    return out;
  }

  /** Removes uploads that were never finished, once their address expired. */
  sweep(now = new Date()): number {
    const stale = this.db.prepare("SELECT id FROM media_files WHERE state = 'uploading' AND expires_at < ?").all(now.toISOString()) as { id: string }[];
    for (const { id } of stale) {
      rmSync(this.partPath(id), { force: true });
      this.db.prepare("DELETE FROM media_files WHERE id = ?").run(id);
    }
    return stale.length;
  }

  /** The file's sha256, once complete. */
  sha(id: string): string | null {
    return this.row(id)?.sha256 ?? null;
  }

  /** Scratch folder for previews being made. */
  scratchDir(): string {
    const d = join(this.dir, "work");
    mkdirSync(d, { recursive: true });
    return d;
  }

  private row(id: string): Row | undefined {
    return this.db.prepare("SELECT * FROM media_files WHERE id = ?").get(id) as unknown as Row | undefined;
  }
  private view(r: Row): MediaFile {
    return {
      id: r.id,
      url: `${this.publicUrl}/id/media/${r.id}/${encodeURIComponent(r.name)}`,
      name: r.name,
      mime: r.mime,
      bytes: r.bytes,
      state: r.state,
      received: r.received,
      sha256: r.sha256,
      created_at: r.created_at,
    };
  }
  private partPath(id: string) {
    return join(this.partsDir, id);
  }
  private filePath(id: string) {
    return join(this.dir, id);
  }
}

/** The header that makes a browser save a file under its name, accents included. */
export function attachment(name: string): string {
  const ascii = name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  const utf8 = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${utf8}`;
}

/** A file name safe in an address: no folders, no control characters, an extension. */
export function cleanName(raw: string): string {
  const base = String(raw ?? "").split(/[\\/]/).pop()!.normalize("NFC").replace(/[\u0000-\u001f\u007f"<>|?*#%]+/g, "").trim();
  if (!base || base === "." || base === "..") throw new MediaError(400, "Give the file's name, e.g. clip-04.mp4.");
  return base.slice(-120);
}

/** The media type: the one given if allowed, else from the extension. */
export function mediaType(name: string, given?: string): string {
  const declared = given?.split(";")[0]?.trim().toLowerCase();
  if (declared && MEDIA_TYPES[declared]) return declared;
  const fromExt = EXT_TYPES[name.split(".").pop()?.toLowerCase() ?? ""];
  if (fromExt) return fromExt;
  throw new MediaError(415, `Images (PNG, JPG, WebP, GIF, AVIF, SVG, HEIC, TIFF, BMP, EXR), videos (MP4, WebM, MOV), sounds (MP3, M4A, WAV, OGG, FLAC), PDF, subtitles (VTT, SRT), 3D (GLB, BLEND) and ZIP only.`);
}

/** A light check of the first bytes, so a page cannot be passed off as a picture. */
function looksLike(mime: string, head: Uint8Array): boolean {
  const s = (from: number, to: number) => Buffer.from(head.subarray(from, to)).toString("latin1");
  const text = s(0, 512).trimStart().toLowerCase();
  if (mime === "image/svg+xml") return text.startsWith("<svg") || text.startsWith("<?xml");
  // Anything else must not start like an HTML page.
  return !(text.startsWith("<!doctype") || text.startsWith("<html") || text.startsWith("<script"));
}

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function gb(bytes: number): string {
  return bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : `${Math.ceil(bytes / 1024 ** 2)} MB`;
}
