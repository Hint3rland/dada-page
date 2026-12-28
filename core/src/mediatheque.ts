import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Folder, Library, Viewer } from "./library.ts";
import type { Media } from "./media.ts";
import { mergeMadeWith, parseJson, type FileInfo, type MadeWith } from "./media-sheet.ts";
import { cleanWork, ffmpegAvailable, kindOf, makePreviews, sheetOf, WEB_IMAGES, type MediaKind } from "./previews.ts";
import { norm, type SheetActor, type Sheets, type Tag, type TagList } from "./sheet.ts";
import { live, tr } from "./lang/index.ts";

/**
 * The media library: photos, videos, sounds and PDFs filed in the projects' folders, found by tags.
 *
 * Each item has two floors. The light one lives here: a 480 px thumbnail and a preview (photo 2048 px,
 * video 720p) that anyone allowed can look at at once. The heavy original lives here too when it is small,
 * or stays where the team keeps it (a disk, a drive, a link): the item then remembers where it is.
 *
 * Tags are the team's and projects' lists shared with Dada Sheet: a tag made once ("Scène 3", "Inès")
 * is found in sheets and here. Statuses (Brouillon, Référence, Sélection, Validé, Livré) are one more list.
 *
 * An item is seen by whoever sees its folder; outside any folder ("À ranger"), by the team.
 */

export const ORIGIN_KINDS = ["here", "disk", "link", "place", "page"] as const;
export type OriginKind = (typeof ORIGIN_KINDS)[number];

export const MEDIA_STATUSES: [string, string][] = live([
  ["Brouillon", "gray"],
  ["Référence", "blue"],
  ["Sélection", "green"],
  ["Validé", "purple"],
  ["Livré", "orange"],
]);

/** What a file of the server is for the library: used to tell a page that it shows heavy originals. */
export interface FileUse {
  file_id: string;
  /** The media it belongs to, null for a file that is not in the library. */
  media_id: string | null;
  name: string;
  kind: MediaKind;
  bytes: number;
  role: "original" | "preview" | "thumb";
  /** The light version, when there is one. */
  preview_url: string | null;
  preview_bytes: number | null;
}

/** Originals up to this size stay on the server unless told otherwise. */
export const KEEP_ORIGINAL_BYTES = (Number(process.env.DADA_MEDIATHEQUE_KEEP_MB) || 200) * 1024 * 1024;

export class MediathequeError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface MediaTag {
  id: string;
  name: string;
  color: string;
  list_id: string;
  list: string;
}

export interface MediaItem {
  id: string;
  name: string;
  kind: MediaKind;
  mime: string;
  bytes: number;
  width: number | null;
  height: number | null;
  duration: number | null;
  taken_at: string | null;
  folder_id: string | null;
  folder_path: string[];
  status: MediaTag | null;
  tags: MediaTag[];
  thumb_url: string | null;
  preview_url: string | null;
  preview_bytes: number | null;
  /** pending, working, ready, failed, or none (no preview can be made here). */
  preview_state: string;
  preview_error: string | null;
  original: { where: OriginKind; label: string | null; path: string | null; url: string | null; download_url: string | null };
  dup_of: string | null;
  /** "upload": sent to the library; "page": found in a page, deck, doc or canvas. */
  source: "upload" | "page";
  /** The pages, decks, docs and canvases that show it (only those the viewer can see). */
  used_in: { kind: string; ref: string; title: string; link: string }[];
  created_by_name: string | null;
  /** The agent that added it for that person, when there was one. */
  created_by_agent: string | null;
  /** How it was made (technique, model, prompt…). Only when one media is read, not in lists. */
  made_with?: MadeWith | null;
  /** What the file says (camera, exposure, codec…). null: not read yet, see sheet(). Not in lists. */
  file_info?: FileInfo | null;
  created_at: string;
  updated_at: string;
  link: string;
}

export interface ListQuery {
  /** Only these media, in this order (a gallery made of chosen media). */
  ids?: string[];
  folder?: string | null;
  /** Include sub-folders (default true). */
  deep?: boolean;
  /** "unfiled": only items outside any folder. */
  where?: "all" | "unfiled";
  q?: string;
  kind?: string;
  status?: string[];
  tags?: string[];
  untagged?: boolean;
  by?: string;
  /** "upload": sent to the library; "page": found in the project's pages. */
  source?: string;
  sort?: "new" | "old" | "taken" | "name";
  offset?: number;
  limit?: number;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS mediatheque_items (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  folder_id TEXT,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  mime TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  width INTEGER,
  height INTEGER,
  duration REAL,
  taken_at TEXT,
  sha256 TEXT,
  source_file TEXT,
  original_file TEXT,
  thumb_file TEXT,
  preview_file TEXT,
  preview_state TEXT NOT NULL DEFAULT 'pending',
  preview_error TEXT,
  keep_original INTEGER NOT NULL DEFAULT 1,
  origin_kind TEXT NOT NULL DEFAULT 'here',
  origin_label TEXT,
  origin_path TEXT,
  origin_url TEXT,
  place_id TEXT,
  status_tag TEXT,
  dup_of TEXT,
  deleted INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS mediatheque_items_ws ON mediatheque_items (workspace_id, deleted, created_at);
CREATE INDEX IF NOT EXISTS mediatheque_items_folder ON mediatheque_items (workspace_id, folder_id);
CREATE INDEX IF NOT EXISTS mediatheque_items_sha ON mediatheque_items (workspace_id, sha256);
CREATE INDEX IF NOT EXISTS mediatheque_items_state ON mediatheque_items (preview_state);
CREATE TABLE IF NOT EXISTS mediatheque_tags (
  item_id TEXT NOT NULL,
  tag_id TEXT NOT NULL,
  PRIMARY KEY (item_id, tag_id)
);
CREATE INDEX IF NOT EXISTS mediatheque_tags_tag ON mediatheque_tags (tag_id);
-- Where a media found in the project's pages is used: one row per page, deck, doc or canvas.
CREATE TABLE IF NOT EXISTS mediatheque_uses (
  item_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  src_kind TEXT NOT NULL,
  src_ref TEXT NOT NULL,
  seen_at TEXT NOT NULL,
  PRIMARY KEY (item_id, src_kind, src_ref)
);
CREATE INDEX IF NOT EXISTS mediatheque_uses_src ON mediatheque_uses (workspace_id, src_kind, src_ref);
CREATE TABLE IF NOT EXISTS mediatheque_settings (
  workspace_id TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (workspace_id, key)
);
`;

interface Row {
  id: string;
  workspace_id: string;
  folder_id: string | null;
  name: string;
  kind: MediaKind;
  mime: string;
  bytes: number;
  width: number | null;
  height: number | null;
  duration: number | null;
  taken_at: string | null;
  sha256: string | null;
  source_file: string | null;
  original_file: string | null;
  thumb_file: string | null;
  preview_file: string | null;
  preview_state: string;
  preview_error: string | null;
  keep_original: number;
  origin_kind: OriginKind;
  origin_label: string | null;
  origin_path: string | null;
  origin_url: string | null;
  place_id: string | null;
  status_tag: string | null;
  dup_of: string | null;
  deleted: number;
  /** "upload": sent to the library; "page": found in a page, deck, doc or canvas of the project. */
  source_kind: "upload" | "page";
  /** 0 when the file belongs to a page (/id/media of an agent): the library never deletes it. */
  owns_source: number;
  /** What a found media is, to find it again: "media:<id>", "url:<address>", "sha:<hash>". */
  ref_key: string | null;
  /** 1 when a person took a found media out of the library: indexing does not bring it back. */
  ignored: number;
  /** The Drive connection the original goes to or is on, its file there, and how sending went. */
  ext_conn: string | null;
  ext_file_id: string | null;
  offload_state: "pending" | "done" | "failed" | null;
  offload_error: string | null;
  agent: string | null;
  made_with: string | null;
  file_info: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface AddInput {
  /** A file already sent (med_…), from the upload API or add_file. */
  file_id: string;
  folder_id?: string | null;
  name?: string;
  tags?: (string | { list?: string; name: string })[];
  status?: string | null;
  /** Keep the heavy original here. Default: yes when it is under KEEP_ORIGINAL_BYTES and no other place is given. */
  keep_original?: boolean;
  origin?: { kind?: string; label?: string | null; path?: string | null; url?: string | null; place_id?: string | null };
  taken_at?: string | null;
  made_with?: MadeWith | null;
}

export interface PatchInput {
  name?: string;
  folder_id?: string | null;
  status?: string | null;
  tags?: (string | { list?: string; name: string })[];
  add_tags?: (string | { list?: string; name: string })[];
  remove_tags?: string[];
  /** Lines to change in how it was made; an empty line goes, null clears all. */
  made_with?: MadeWith | null;
  origin?: AddInput["origin"];
}

const now = () => new Date().toISOString();
const clean = (v: unknown, max = 200) =>
  String(v ?? "")
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);

export class Mediatheque {
  /** Whether a person may file this file elsewhere: not one a private project keeps from them (see media-access.ts). */
  mayTake: (viewer: Viewer, fileId: string) => boolean = () => true;
  private busy = false;
  private stopped = false;

  constructor(
    readonly db: DatabaseSync,
    private readonly media: Media,
    private readonly library: Library,
    private readonly sheets: Sheets,
    private readonly opts: { autoProcess?: boolean } = {},
  ) {
    db.exec(SCHEMA);
    // Columns added after the first release (18 Dec 2026): media found in pages.
    // 20 Dec 2026: originals sent to the project's Google Drive (see cloud-jobs.ts).
    for (const col of ["source_kind TEXT NOT NULL DEFAULT 'upload'", "owns_source INTEGER NOT NULL DEFAULT 1", "ref_key TEXT", "ignored INTEGER NOT NULL DEFAULT 0", "ext_conn TEXT", "ext_file_id TEXT", "offload_state TEXT", "offload_error TEXT", "agent TEXT", "made_with TEXT", "file_info TEXT"]) {
      try {
        db.exec(`ALTER TABLE mediatheque_items ADD COLUMN ${col}`);
      } catch {
        /* already there */
      }
    }
    // 27 Dec 2026: the page a media was found in, which says where it belongs (see media-access.ts).
    if (!(db.prepare("PRAGMA table_info(mediatheque_items)").all() as { name: string }[]).some((c) => c.name === "found_ref")) {
      db.exec("ALTER TABLE mediatheque_items ADD COLUMN found_kind TEXT");
      db.exec("ALTER TABLE mediatheque_items ADD COLUMN found_ref TEXT");
      const first = (col: string) => `(SELECT u.${col} FROM mediatheque_uses u WHERE u.item_id = mediatheque_items.id ORDER BY u.rowid LIMIT 1)`;
      db.exec(`UPDATE mediatheque_items SET found_kind = ${first("src_kind")}, found_ref = ${first("src_ref")} WHERE source_kind = 'page'`);
    }
    media.places = (viewer) => this.places(viewer);
    for (const col of ["source_file", "original_file", "thumb_file", "preview_file"]) db.exec(`CREATE INDEX IF NOT EXISTS mediatheque_items_${col} ON mediatheque_items (${col})`);
    db.exec("CREATE INDEX IF NOT EXISTS mediatheque_items_key ON mediatheque_items (workspace_id, ref_key)");
    // Work cut short by a restart starts again. So does work the disk stopped (full, or not answering):
    // the file itself was fine.
    db.prepare(
      `UPDATE mediatheque_items SET preview_state = 'pending' WHERE preview_state = 'working'
         OR (preview_state = 'failed' AND source_file IS NOT NULL AND (preview_error LIKE '%Input/output error%' OR preview_error LIKE '%No space left%'))`,
    ).run();
    if (opts.autoProcess !== false) setTimeout(() => void this.pump(), 1000).unref?.();
  }

  stop(): void {
    this.stopped = true;
  }

  /** Where a folder's originals go instead of staying here: a Drive connection id, or null. */
  private offloadTo: ((workspaceId: string, folderId: string | null) => string | null) | null = null;
  setOffload(fn: ((workspaceId: string, folderId: string | null) => string | null) | null): void {
    this.offloadTo = fn;
  }

  /** For one person: whether a file (med_…) is in a folder or on a page they may open; null when it is nowhere yet. */
  private places(viewer: Viewer): (fileId: string) => boolean | null {
    const items = this.db
      .prepare("SELECT id, folder_id, source_file, original_file, thumb_file, preview_file, ref_key FROM mediatheque_items WHERE workspace_id = ?")
      .all(viewer.workspaceId) as unknown as Pick<Row, "id" | "folder_id" | "source_file" | "original_file" | "thumb_file" | "preview_file" | "ref_key">[];
    const pages = new Map<string, string[]>();
    for (const u of this.db.prepare("SELECT item_id, src_ref FROM mediatheque_uses WHERE workspace_id = ?").all(viewer.workspaceId) as { item_id: string; src_ref: string }[]) {
      pages.set(u.item_id, [...(pages.get(u.item_id) ?? []), u.src_ref]);
    }
    const folders = this.library.visibleFolders(viewer);
    const rightsOn = this.library.rightsReader(viewer);
    const seen = new Map<string, boolean>();
    for (const it of items) {
      const on = pages.get(it.id) ?? [];
      const ok = (it.folder_id ? folders.has(it.folder_id) : !on.length && viewer.role !== "guest") || on.some((ref) => rightsOn(ref).rights.has("view"));
      const files = [it.source_file, it.original_file, it.thumb_file, it.preview_file, it.ref_key?.startsWith("media:") ? it.ref_key.slice(6) : null];
      for (const f of files) if (f) seen.set(f, ok || (seen.get(f) ?? false));
    }
    return (fileId) => seen.get(fileId) ?? null;
  }

  // ---------- adding ----------

  add(viewer: Viewer, actor: SheetActor, input: AddInput): MediaItem {
    const folderId = input.folder_id ? String(input.folder_id) : null;
    this.mustEdit(viewer, folderId);
    const file = this.media.get(viewer, String(input.file_id ?? ""));
    if (!this.mayTake(viewer, file.id)) throw new MediathequeError(404, `No file ${file.id}.`);
    if (file.state !== "complete") throw new MediathequeError(409, "This file is still uploading. Add it once the upload is done.");
    if (this.db.prepare("SELECT 1 FROM mediatheque_items WHERE source_file = ? AND deleted = 0").get(file.id)) throw new MediathequeError(409, "This file is already in the media library.");
    const origin = this.origin(input.origin);
    const keep = input.keep_original ?? (origin.kind === "here" && file.bytes <= KEEP_ORIGINAL_BYTES);
    const id = `mit_${randomBytes(10).toString("hex")}`;
    const t = now();
    const takenAt = input.taken_at && !Number.isNaN(Date.parse(input.taken_at)) ? new Date(input.taken_at).toISOString() : null;
    this.db
      .prepare(
        `INSERT INTO mediatheque_items (id, workspace_id, folder_id, name, kind, mime, bytes, taken_at, sha256, source_file, original_file, keep_original,
           origin_kind, origin_label, origin_path, origin_url, place_id, preview_state, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
      )
      .run(
        id,
        viewer.workspaceId,
        folderId,
        clean(input.name, 200) || file.name,
        kindOf(file.mime),
        file.mime,
        file.bytes,
        takenAt,
        file.sha256,
        file.id,
        keep ? file.id : null,
        keep ? 1 : 0,
        keep ? "here" : origin.kind === "here" ? "disk" : origin.kind,
        origin.label,
        origin.path,
        origin.url,
        origin.place_id,
        viewer.userId,
        t,
        t,
      );
    // The project sends its originals to its Drive: kept here until they are there.
    const ext = this.offloadTo?.(viewer.workspaceId, folderId) ?? null;
    if (ext && file.bytes > 0) {
      this.db
        .prepare("UPDATE mediatheque_items SET original_file = source_file, keep_original = 1, origin_kind = 'here', ext_conn = ?, offload_state = 'pending' WHERE id = ?")
        .run(ext, id);
    }
    const made = mergeMadeWith(null, input.made_with);
    this.db.prepare("UPDATE mediatheque_items SET agent = ?, made_with = ? WHERE id = ?").run(actor.agent ? clean(actor.agent, 120) : null, made ? JSON.stringify(made) : null, id);
    this.markDuplicate(viewer.workspaceId, id, file.sha256);
    if (input.status) this.setStatus(actor, id, input.status, folderId);
    if (input.tags?.length) this.addTags(actor, id, input.tags, folderId);
    if (this.opts.autoProcess !== false) void this.pump();
    return this.get(viewer, id);
  }

  private origin(o: AddInput["origin"]): { kind: OriginKind; label: string | null; path: string | null; url: string | null; place_id: string | null } {
    const kind = (ORIGIN_KINDS as readonly string[]).includes(String(o?.kind ?? "here")) ? (String(o?.kind ?? "here") as OriginKind) : "here";
    const url = o?.url ? clean(o.url, 2000) : null;
    if (url && !/^https?:\/\//i.test(url)) throw new MediathequeError(400, "origin.url must be a web address (https://…).");
    return { kind, label: o?.label ? clean(o.label, 120) : null, path: o?.path ? clean(o.path, 1000) : null, url, place_id: o?.place_id ? clean(o.place_id, 80) : null };
  }

  private markDuplicate(workspaceId: string, id: string, sha: string | null): void {
    if (!sha) return;
    const first = this.db
      .prepare("SELECT id FROM mediatheque_items WHERE workspace_id = ? AND sha256 = ? AND deleted = 0 AND id != ? ORDER BY created_at LIMIT 1")
      .get(workspaceId, sha, id) as { id: string } | undefined;
    if (first) this.db.prepare("UPDATE mediatheque_items SET dup_of = ? WHERE id = ?").run(first.id, id);
  }

  // ---------- previews ----------

  /** Makes the previews waiting, one file at a time. */
  async pump(): Promise<void> {
    if (this.busy || this.stopped) return;
    this.busy = true;
    try {
      for (;;) {
        if (this.stopped) break;
        const row = this.db.prepare("SELECT * FROM mediatheque_items WHERE preview_state = 'pending' AND deleted = 0 ORDER BY created_at LIMIT 1").get() as Row | undefined;
        if (!row) break;
        await this.process(row);
      }
    } finally {
      this.busy = false;
    }
  }

  /** Waits until nothing is left to make (tests, scripts). */
  async idle(): Promise<void> {
    while (this.busy || this.db.prepare("SELECT 1 FROM mediatheque_items WHERE preview_state = 'pending' AND deleted = 0 LIMIT 1").get()) {
      if (!this.busy) await this.pump();
      else await new Promise((r) => setTimeout(r, 50));
    }
  }

  private async process(row: Row): Promise<void> {
    this.db.prepare("UPDATE mediatheque_items SET preview_state = 'working' WHERE id = ?").run(row.id);
    const viewer: Viewer = { userId: row.created_by, workspaceId: row.workspace_id, role: "member" };
    const src = row.source_file ? this.media.localPath(row.workspace_id, row.source_file) : null;
    const base = row.name.replace(/\.[^.]+$/, "");
    let state = "ready";
    let error: string | null = null;
    let thumb: string | null = null;
    let preview: string | null = null;
    let width = row.width;
    let height = row.height;
    let duration = row.duration;
    let taken = row.taken_at;
    let originalIsPreview = false;
    if (!src) {
      state = "failed";
      error = "The file is no longer on the server.";
    } else if (!(await ffmpegAvailable())) {
      state = "none";
      if (row.kind === "image" && WEB_IMAGES.has(row.mime)) originalIsPreview = true;
    } else {
      const work = join(this.media.scratchDir(), row.id);
      mkdirSync(work, { recursive: true });
      try {
        const made = await makePreviews(src, row.mime, row.bytes, work);
        width = made.probe.width ?? width;
        height = made.probe.height ?? height;
        duration = made.probe.duration ?? duration;
        taken = made.probe.taken_at ?? taken;
        originalIsPreview = made.original_is_preview;
        this.saveSheet(row.id, made.sheet);
        if (made.thumb) thumb = (await this.media.adopt(viewer, made.thumb, { name: `${base}-thumb.jpg`, mime: "image/jpeg" })).id;
        if (made.preview) {
          const ext = made.preview.split(".").pop()!;
          const mime = ext === "mp4" ? "video/mp4" : ext === "mp3" ? "audio/mpeg" : "image/jpeg";
          preview = (await this.media.adopt(viewer, made.preview, { name: `${base}-preview.${ext}`, mime })).id;
        }
        if (row.kind === "pdf" || row.kind === "other") state = "none";
      } catch (e) {
        state = "failed";
        error = e instanceof Error ? e.message.slice(0, 300) : String(e);
        if (row.kind === "image" && WEB_IMAGES.has(row.mime)) originalIsPreview = true;
      } finally {
        cleanWork(work);
      }
    }
    if (originalIsPreview && row.source_file) preview = row.source_file;
    // The heavy original goes away when it stays elsewhere and is not itself the preview.
    let original = row.original_file;
    if (!row.keep_original && row.owns_source && row.source_file && preview !== row.source_file && state !== "failed") {
      this.media.remove(row.workspace_id, row.source_file);
      original = null;
    }
    const still = this.db.prepare("SELECT deleted FROM mediatheque_items WHERE id = ?").get(row.id) as { deleted: number } | undefined;
    this.db
      .prepare(
        `UPDATE mediatheque_items SET thumb_file = ?, preview_file = ?, original_file = ?, source_file = CASE WHEN ? THEN source_file ELSE NULL END,
           width = ?, height = ?, duration = ?, taken_at = ?, preview_state = ?, preview_error = ?, updated_at = ? WHERE id = ?`,
      )
      .run(thumb, preview, original, original || preview === row.source_file ? 1 : 0, width, height, duration, taken, state, error, now(), row.id);
    if (still?.deleted) this.dropFiles(this.row(row.id)!);
  }

  /** Keeps what the file says. What a person or an agent wrote about how it was made always wins. */
  private saveSheet(id: string, sheet: { info: FileInfo; made: MadeWith | null }): void {
    this.db
      .prepare("UPDATE mediatheque_items SET file_info = ?, made_with = COALESCE(made_with, ?) WHERE id = ?")
      .run(JSON.stringify(sheet.info), sheet.made ? JSON.stringify(sheet.made) : null, id);
  }

  // ---------- reading ----------

  /** One media with its whole sheet. A file sent before sheets existed is read now, once. */
  async sheet(viewer: Viewer, id: string): Promise<MediaItem> {
    const item = this.get(viewer, id);
    const row = this.row(id)!;
    if (row.file_info !== null || row.preview_state === "pending" || row.preview_state === "working") return item;
    const file = row.original_file ?? row.source_file;
    const path = file ? this.media.localPath(row.workspace_id, file) : null;
    if (!path || !(await ffmpegAvailable())) return item;
    const work = join(this.media.scratchDir(), `sheet_${randomBytes(6).toString("hex")}`);
    mkdirSync(work, { recursive: true });
    try {
      this.saveSheet(id, await sheetOf(path, row.mime, work));
    } finally {
      cleanWork(work);
    }
    return this.get(viewer, id);
  }

  get(viewer: Viewer, id: string): MediaItem {
    const row = this.row(id);
    if (!row || row.workspace_id !== viewer.workspaceId || row.deleted || !this.canSee(viewer, row.folder_id)) throw new MediathequeError(404, `No media ${id}.`);
    return this.view(viewer, [row], true)[0]!;
  }

  list(viewer: Viewer, q: ListQuery = {}): { items: MediaItem[]; total: number; offset: number; limit: number } {
    const rows = this.query(viewer, q);
    const limit = Math.min(Math.max(Number(q.limit) || 100, 1), 500);
    const offset = Math.max(Number(q.offset) || 0, 0);
    return { items: this.view(viewer, rows.slice(offset, offset + limit)), total: rows.length, offset, limit };
  }

  /** Rows the person may see that match the query, newest first (or as asked). */
  private query(viewer: Viewer, q: ListQuery): Row[] {
    const where = ["workspace_id = ?", "deleted = 0"];
    const args: (string | number)[] = [viewer.workspaceId];
    if (q.ids) {
      where.push(`id IN (${q.ids.map(() => "?").join(",")})`);
      args.push(...q.ids);
    }
    if (q.kind && ["image", "video", "audio", "pdf", "other"].includes(q.kind)) {
      where.push("kind = ?");
      args.push(q.kind);
    }
    if (q.source === "upload" || q.source === "page") {
      where.push("source_kind = ?");
      args.push(q.source);
    }
    if (q.by) {
      where.push("created_by = ?");
      args.push(q.by);
    }
    if (q.status?.length) {
      where.push(`status_tag IN (${q.status.map(() => "?").join(",")})`);
      args.push(...q.status);
    }
    for (const t of q.tags ?? []) {
      where.push("id IN (SELECT item_id FROM mediatheque_tags WHERE tag_id = ?)");
      args.push(t);
    }
    if (q.untagged) where.push("NOT EXISTS (SELECT 1 FROM mediatheque_tags WHERE item_id = mediatheque_items.id)");
    if (q.where === "unfiled") where.push("folder_id IS NULL");
    const order = q.sort === "old" ? "created_at ASC" : q.sort === "name" ? "name COLLATE NOCASE ASC" : q.sort === "taken" ? "COALESCE(taken_at, created_at) DESC" : "created_at DESC";
    let rows = this.db.prepare(`SELECT * FROM mediatheque_items WHERE ${where.join(" AND ")} ORDER BY ${order}`).all(...args) as unknown as Row[];
    const visible = this.library.visibleFolders(viewer);
    const scope = q.folder ? this.scope(visible, q.folder, q.deep !== false) : null;
    if (q.folder && !visible.has(q.folder)) throw new MediathequeError(404, "Folder not found.");
    rows = rows.filter((r) => (r.folder_id ? visible.has(r.folder_id) : viewer.role !== "guest") && (!scope || (r.folder_id !== null && scope.has(r.folder_id))));
    const words = norm(q.q ?? "")
      .split(" ")
      .filter(Boolean);
    if (words.length) {
      const tagNames = this.tagNamesOf(rows.map((r) => r.id));
      rows = rows.filter((r) => {
        const hay = norm(`${r.name} ${r.origin_label ?? ""} ${r.origin_path ?? ""} ${(tagNames.get(r.id) ?? []).join(" ")}`);
        return words.every((w) => hay.includes(w));
      });
    }
    if (q.ids) {
      const at = new Map(q.ids.map((id, i) => [id, i]));
      rows.sort((a, b) => at.get(a.id)! - at.get(b.id)!);
    }
    return rows;
  }

  /** The folder and, when deep, every folder under it. */
  private scope(visible: Map<string, Folder>, folderId: string, deep: boolean): Set<string> {
    const out = new Set([folderId]);
    if (!deep) return out;
    let grew = true;
    while (grew) {
      grew = false;
      for (const f of visible.values()) if (f.parent_id && out.has(f.parent_id) && !out.has(f.id)) (out.add(f.id), (grew = true));
    }
    return out;
  }

  /**
   * The front page of a project's media (or the team's): a section per tag list with a card per tag
   * (count and three thumbnails), the statuses, what has no tag, and the latest.
   */
  overview(viewer: Viewer, folderId: string | null): {
    total: number;
    lists: { id: string; name: string; folder_id: string | null; tags: { id: string; name: string; color: string; count: number; thumbs: string[] }[] }[];
    statuses: { id: string; name: string; color: string; count: number }[];
    untagged: number;
    recent: MediaItem[];
    /** One album per project, for the whole library; empty when a folder is asked. */
    projects: { id: string; name: string; count: number; thumbs: string[] }[];
    kinds: Record<string, number>;
    sources: { upload: number; page: number };
    storage: { previews_bytes: number; originals_here_bytes: number; originals_elsewhere: number };
  } {
    const rows = this.query(viewer, { folder: folderId, deep: true });
    const ids = new Set(rows.map((r) => r.id));
    const byTag = new Map<string, Row[]>();
    if (rows.length) {
      const links = this.db.prepare("SELECT t.item_id, t.tag_id FROM mediatheque_tags t JOIN mediatheque_items i ON i.id = t.item_id WHERE i.workspace_id = ? AND i.deleted = 0").all(viewer.workspaceId) as {
        item_id: string;
        tag_id: string;
      }[];
      const rowById = new Map(rows.map((r) => [r.id, r]));
      for (const l of links) {
        if (!ids.has(l.item_id)) continue;
        const list = byTag.get(l.tag_id) ?? [];
        list.push(rowById.get(l.item_id)!);
        byTag.set(l.tag_id, list);
      }
    }
    const statusList = this.statusListId(viewer.workspaceId);
    const { lists, tags } = this.sheets.lists(viewer.workspaceId, this.chain(folderId));
    const thumbOf = (r: Row) => this.fileUrl(r.thumb_file ?? (r.kind === "image" ? r.preview_file : null));
    const shown = lists.filter((l) => l.kind === "tag" && l.id !== statusList);
    const out = shown
      .map((l) => ({
        id: l.id,
        name: l.name,
        folder_id: l.folder_id,
        tags: tags
          .filter((t) => t.list_id === l.id)
          .map((t) => {
            const items = byTag.get(t.id) ?? [];
            return { id: t.id, name: t.name, color: t.color, count: items.length, thumbs: items.map(thumbOf).filter((u): u is string => !!u).slice(0, 3) };
          })
          .filter((t) => t.count > 0),
      }))
      .filter((l) => l.tags.length > 0);
    const statusTags = statusList ? tags.filter((t) => t.list_id === statusList) : [];
    const statuses = statusTags.map((t) => ({ id: t.id, name: t.name, color: t.color, count: rows.filter((r) => r.status_tag === t.id).length }));
    const tagged = new Set<string>();
    for (const [, items] of byTag) for (const r of items) tagged.add(r.id);
    const kinds: Record<string, number> = {};
    for (const r of rows) kinds[r.kind] = (kinds[r.kind] ?? 0) + 1;
    const sizes = this.sizes(rows);
    const byProject = new Map<string, Row[]>();
    if (!folderId) {
      for (const r of rows) {
        const id = this.library.projectIdOf(r.folder_id);
        if (id) byProject.set(id, [...(byProject.get(id) ?? []), r]);
      }
    }
    const folders = this.library.visibleFolders(viewer);
    const projects = [...byProject]
      .map(([id, items]) => ({ id, name: folders.get(id)?.name ?? "", count: items.length, thumbs: items.map(thumbOf).filter((u): u is string => !!u).slice(0, 3) }))
      .filter((p) => p.name)
      .sort((a, b) => a.name.localeCompare(b.name, "fr"));
    return {
      total: rows.length,
      lists: out,
      statuses,
      untagged: rows.filter((r) => !tagged.has(r.id)).length,
      recent: this.view(viewer, rows.slice(0, 16)),
      projects,
      kinds,
      sources: { upload: rows.filter((r) => r.source_kind !== "page").length, page: rows.filter((r) => r.source_kind === "page").length },
      storage: sizes,
    };
  }

  private sizes(rows: Row[]): { previews_bytes: number; originals_here_bytes: number; originals_elsewhere: number } {
    let previews = 0;
    let here = 0;
    let elsewhere = 0;
    const size = this.db.prepare("SELECT bytes FROM media_files WHERE id = ?");
    for (const r of rows) {
      for (const f of [r.thumb_file, r.preview_file !== r.original_file ? r.preview_file : null]) if (f) previews += ((size.get(f) as { bytes: number } | undefined)?.bytes ?? 0);
      if (r.original_file) here += r.bytes;
      else elsewhere += 1;
    }
    return { previews_bytes: previews, originals_here_bytes: here, originals_elsewhere: elsewhere };
  }

  /**
   * Items grouped by the tags of one list (a row per tag, its first items), then those without a tag
   * of that list. For "Regrouper par".
   */
  groups(viewer: Viewer, q: ListQuery & { list: string; per?: number }): { list: { id: string; name: string } | null; groups: { tag: MediaTag | null; count: number; items: MediaItem[] }[] } {
    const rows = this.query(viewer, q);
    const per = Math.min(Math.max(Number(q.per) || 12, 1), 60);
    if (q.list === "status") {
      const sid = this.statusListId(viewer.workspaceId);
      const statusTags = sid ? this.sheets.lists(viewer.workspaceId, []).tags.filter((t) => t.list_id === sid) : [];
      const groups = statusTags.map((t) => {
        const items = rows.filter((r) => r.status_tag === t.id);
        return { tag: { id: t.id, name: t.name, color: t.color, list_id: t.list_id, list: tr("Statut") }, count: items.length, items: this.view(viewer, items.slice(0, per)) };
      });
      const none = rows.filter((r) => !r.status_tag);
      return { list: { id: "status", name: tr("Statut") }, groups: [...groups.filter((g) => g.count), ...(none.length ? [{ tag: null, count: none.length, items: this.view(viewer, none.slice(0, per)) }] : [])] };
    }
    if (q.list === "folder") {
      const visible = this.library.visibleFolders(viewer);
      const by = new Map<string, Row[]>();
      for (const r of rows) by.set(r.folder_id ?? "", [...(by.get(r.folder_id ?? "") ?? []), r]);
      return {
        list: { id: "folder", name: tr("Dossier") },
        groups: [...by.entries()].map(([fid, items]) => ({
          tag: { id: fid, name: fid ? (visible.get(fid)?.name ?? tr("Dossier")) : tr("À ranger"), color: "gray", list_id: "folder", list: tr("Dossier") },
          count: items.length,
          items: this.view(viewer, items.slice(0, per)),
        })),
      };
    }
    const all = this.sheets.lists(viewer.workspaceId, this.chain(q.folder ?? null));
    const list = all.lists.find((l) => l.id === q.list || norm(l.name) === norm(q.list));
    if (!list) throw new MediathequeError(404, "List not found.");
    const listTags = all.tags.filter((t) => t.list_id === list.id);
    const links = this.linksOf(rows.map((r) => r.id));
    const groups = listTags.map((t) => {
      const items = rows.filter((r) => links.get(r.id)?.has(t.id));
      return { tag: { id: t.id, name: t.name, color: t.color, list_id: list.id, list: list.name }, count: items.length, items: this.view(viewer, items.slice(0, per)) };
    });
    const inList = new Set(listTags.map((t) => t.id));
    const none = rows.filter((r) => ![...(links.get(r.id) ?? [])].some((t) => inList.has(t)));
    return {
      list: { id: list.id, name: list.name },
      groups: [...groups.filter((g) => g.count), ...(none.length ? [{ tag: null, count: none.length, items: this.view(viewer, none.slice(0, per)) }] : [])],
    };
  }

  /** The lists an item in this folder can use, with their tags, and the status list. */
  lists(viewer: Viewer, actor: SheetActor, folderId: string | null): { lists: TagList[]; tags: Tag[]; status_list: string } {
    if (folderId && !this.library.canSeeFolder(viewer, folderId)) throw new MediathequeError(404, "Folder not found.");
    const status = this.ensureStatusList(actor);
    const { lists, tags } = this.sheets.lists(viewer.workspaceId, this.chain(folderId));
    const shown = lists.filter((l) => l.kind !== "contacts");
    const ids = new Set(shown.map((l) => l.id));
    return { lists: shown, tags: tags.filter((t) => ids.has(t.list_id)), status_list: status };
  }

  // ---------- changing ----------

  update(viewer: Viewer, actor: SheetActor, id: string, patch: PatchInput): MediaItem {
    const row = this.row(id);
    if (!row || row.workspace_id !== viewer.workspaceId || row.deleted || !this.canSee(viewer, row.folder_id)) throw new MediathequeError(404, `No media ${id}.`);
    this.mustEdit(viewer, row.folder_id);
    const sets: string[] = [];
    const args: (string | null)[] = [];
    let folderId = row.folder_id;
    if (patch.name !== undefined) {
      const n = clean(patch.name, 200);
      if (!n) throw new MediathequeError(400, "A media needs a name.");
      sets.push("name = ?");
      args.push(n);
    }
    if (patch.folder_id !== undefined) {
      folderId = patch.folder_id ? String(patch.folder_id) : null;
      this.mustEdit(viewer, folderId);
      if (row.source_file && !this.mayTake(viewer, row.source_file)) throw new MediathequeError(404, `No media ${id}.`);
      sets.push("folder_id = ?");
      args.push(folderId);
    }
    if (patch.origin) {
      const o = this.origin(patch.origin);
      sets.push("origin_label = ?", "origin_path = ?", "origin_url = ?", "place_id = ?");
      args.push(o.label, o.path, o.url, o.place_id);
      if (!row.original_file) {
        sets.push("origin_kind = ?");
        args.push(o.kind === "here" ? "disk" : o.kind);
      }
    }
    if (sets.length) this.db.prepare(`UPDATE mediatheque_items SET ${sets.join(", ")}, updated_at = ? WHERE id = ?`).run(...args, now(), id);
    if (patch.made_with !== undefined) {
      const made = mergeMadeWith(parseJson<MadeWith>(row.made_with), patch.made_with);
      // Emptied by hand stays empty: "{}" is not "never written".
      this.db.prepare("UPDATE mediatheque_items SET made_with = ? WHERE id = ?").run(JSON.stringify(made ?? {}), id);
    }
    if (patch.status !== undefined) this.setStatus(actor, id, patch.status, folderId);
    if (patch.tags) {
      this.db.prepare("DELETE FROM mediatheque_tags WHERE item_id = ?").run(id);
      this.addTags(actor, id, patch.tags, folderId);
    }
    if (patch.add_tags?.length) this.addTags(actor, id, patch.add_tags, folderId);
    for (const t of patch.remove_tags ?? []) {
      const tagId = t.startsWith("tag_") ? t : this.findTagByName(viewer.workspaceId, folderId, t)?.id;
      if (tagId) this.db.prepare("DELETE FROM mediatheque_tags WHERE item_id = ? AND tag_id = ?").run(id, tagId);
    }
    this.touch(id);
    return this.get(viewer, id);
  }

  batch(viewer: Viewer, actor: SheetActor, ids: string[], patch: PatchInput): { items: MediaItem[]; errors: { id: string; error: string }[] } {
    if (!Array.isArray(ids) || !ids.length) throw new MediathequeError(400, "ids: the media to change.");
    if (ids.length > 2000) throw new MediathequeError(400, "At most 2000 media at once.");
    const items: MediaItem[] = [];
    const errors: { id: string; error: string }[] = [];
    for (const id of ids) {
      try {
        items.push(this.update(viewer, actor, String(id), patch));
      } catch (e) {
        errors.push({ id: String(id), error: e instanceof Error ? e.message : String(e) });
      }
    }
    return { items, errors };
  }

  remove(viewer: Viewer, id: string): void {
    const row = this.row(id);
    if (!row || row.workspace_id !== viewer.workspaceId || row.deleted || !this.canSee(viewer, row.folder_id)) throw new MediathequeError(404, `No media ${id}.`);
    this.mustEdit(viewer, row.folder_id);
    // A media found in a page stays out once someone took it out; the page itself does not change.
    this.db.prepare("UPDATE mediatheque_items SET deleted = 1, ignored = CASE WHEN source_kind = 'page' THEN 1 ELSE ignored END, updated_at = ? WHERE id = ?").run(now(), id);
    this.db.prepare("DELETE FROM mediatheque_tags WHERE item_id = ?").run(id);
    if (row.preview_state !== "working") this.dropFiles(row);
  }

  private dropFiles(row: Row): void {
    // A page's own file (owns_source 0) stays: the page still shows it.
    const kept = row.owns_source ? null : row.source_file;
    for (const f of new Set([row.thumb_file, row.preview_file, row.original_file, row.source_file])) if (f && f !== kept) this.media.remove(row.workspace_id, f);
  }

  // ---------- originals sent to a Drive (see cloud-jobs.ts) ----------

  /** The next original waiting to go to a Drive, once its previews are made. */
  nextOffload(): { id: string; workspace_id: string; folder_id: string | null; name: string; mime: string; bytes: number; ext_conn: string; path: string | null } | null {
    const r = this.db
      .prepare(
        `SELECT * FROM mediatheque_items WHERE offload_state = 'pending' AND deleted = 0 AND preview_state NOT IN ('pending', 'working')
         ORDER BY created_at LIMIT 1`,
      )
      .get() as Row | undefined;
    if (!r) return null;
    const file = r.original_file ?? r.source_file;
    return { id: r.id, workspace_id: r.workspace_id, folder_id: r.folder_id, name: r.name, mime: r.mime, bytes: r.bytes, ext_conn: r.ext_conn!, path: file ? this.media.localPath(r.workspace_id, file) : null };
  }

  /** The original is on the Drive: the copy here goes, unless it is also the preview. */
  offloaded(id: string, to: { file_id: string; url: string | null; path: string; label: string }): void {
    const r = this.row(id);
    if (!r) return;
    const local = r.original_file;
    const keepLocal = !!local && (local === r.preview_file || local === r.thumb_file);
    this.db
      .prepare(
        `UPDATE mediatheque_items SET ext_file_id = ?, offload_state = 'done', offload_error = NULL, origin_kind = 'place', origin_label = ?, origin_path = ?, origin_url = ?,
           original_file = CASE WHEN ? THEN original_file ELSE NULL END, keep_original = 0,
           source_file = CASE WHEN ? THEN source_file ELSE NULL END, updated_at = ? WHERE id = ?`,
      )
      .run(to.file_id, to.label, to.path, to.url, keepLocal ? 1 : 0, keepLocal ? 1 : 0, now(), id);
    if (r.deleted) return;
    if (local && !keepLocal && r.owns_source) this.media.remove(r.workspace_id, local);
  }

  offloadFailed(id: string, error: string, giveUp: boolean): void {
    this.db.prepare("UPDATE mediatheque_items SET offload_state = ?, offload_error = ? WHERE id = ?").run(giveUp ? "failed" : "pending", error.slice(0, 300), id);
  }

  /** Originals already here, in these folders, go to the Drive too. Returns how many. */
  queueOffload(workspaceId: string, folderIds: string[], connectionId: string): number {
    if (!folderIds.length) return 0;
    const marks = folderIds.map(() => "?").join(",");
    return Number(
      this.db
        .prepare(
          `UPDATE mediatheque_items SET ext_conn = ?, offload_state = 'pending', offload_error = NULL
           WHERE workspace_id = ? AND deleted = 0 AND source_kind = 'upload' AND original_file IS NOT NULL AND ext_file_id IS NULL
             AND (offload_state IS NULL OR offload_state = 'failed') AND folder_id IN (${marks})`,
        )
        .run(connectionId, workspaceId, ...folderIds).changes,
    );
  }

  /** How many originals of these folders are here, waiting or on a Drive. */
  offloadCounts(workspaceId: string, folderIds: string[]): { here: number; waiting: number; failed: number; sent: number } {
    if (!folderIds.length) return { here: 0, waiting: 0, failed: 0, sent: 0 };
    const marks = folderIds.map(() => "?").join(",");
    const r = this.db
      .prepare(
        `SELECT SUM(CASE WHEN original_file IS NOT NULL AND ext_file_id IS NULL AND offload_state IS NULL THEN 1 ELSE 0 END) AS here,
                SUM(CASE WHEN offload_state = 'pending' THEN 1 ELSE 0 END) AS waiting,
                SUM(CASE WHEN offload_state = 'failed' THEN 1 ELSE 0 END) AS failed,
                SUM(CASE WHEN offload_state = 'done' THEN 1 ELSE 0 END) AS sent
         FROM mediatheque_items WHERE workspace_id = ? AND deleted = 0 AND source_kind = 'upload' AND folder_id IN (${marks})`,
      )
      .get(workspaceId, ...folderIds) as Record<string, number | null>;
    return { here: r.here ?? 0, waiting: r.waiting ?? 0, failed: r.failed ?? 0, sent: r.sent ?? 0 };
  }

  /** Where to fetch an original kept on a Drive, for someone who can see the media. */
  externalOriginal(viewer: Viewer, id: string): { connection_id: string; file_id: string; name: string; mime: string } | null {
    const item = this.get(viewer, id);
    const r = this.row(item.id);
    return r?.ext_conn && r.ext_file_id ? { connection_id: r.ext_conn, file_id: r.ext_file_id, name: r.name, mime: r.mime } : null;
  }

  // ---------- media found in the project's pages (see media-index.ts) ----------

  /** The found media with this key, taken out or not. */
  byKey(workspaceId: string, key: string): { id: string; deleted: number; ignored: number } | null {
    return (
      (this.db.prepare("SELECT id, deleted, ignored FROM mediatheque_items WHERE workspace_id = ? AND ref_key = ? ORDER BY created_at LIMIT 1").get(workspaceId, key) as
        | { id: string; deleted: number; ignored: number }
        | undefined) ?? null
    );
  }

  /**
   * The media this file belongs to: its original, its light version or its thumbnail. A page that shows
   * the thumbnail of a media uses that media: the thumbnail is not one more media.
   */
  byFile(workspaceId: string, fileId: string): string | null {
    return this.rowByFile(workspaceId, fileId)?.id ?? null;
  }
  private rowByFile(workspaceId: string, fileId: string): Row | undefined {
    return this.db
      .prepare(
        `SELECT * FROM mediatheque_items WHERE workspace_id = ? AND deleted = 0 AND ? IN (source_file, original_file, preview_file, thumb_file)
         ORDER BY COALESCE(source_file, '') = ?, created_at LIMIT 1`,
      )
      .get(workspaceId, fileId, fileId) as Row | undefined;
  }

  /** What each file of the server is, for a page that shows it. Files the person may not find are left out. */
  filesOf(viewer: Viewer, fileIds: string[]): FileUse[] {
    const out: FileUse[] = [];
    for (const id of [...new Set(fileIds)].slice(0, 2000)) {
      const row = this.rowByFile(viewer.workspaceId, id);
      if (row) {
        if (!this.canSee(viewer, row.folder_id)) continue;
        const role = id === row.preview_file ? "preview" : id === row.thumb_file ? "thumb" : "original";
        out.push({ file_id: id, media_id: row.id, name: row.name, kind: row.kind, bytes: this.fileBytes(id) ?? row.bytes, role, preview_url: this.fileUrl(row.preview_file), preview_bytes: this.fileBytes(row.preview_file) });
        continue;
      }
      try {
        const f = this.media.get(viewer, id);
        out.push({ file_id: id, media_id: null, name: f.name, kind: kindOf(f.mime), bytes: f.bytes, role: "original", preview_url: null, preview_bytes: null });
      } catch {
        /* not theirs to know */
      }
    }
    return out;
  }

  /**
   * Files a media found in a page. No rights check: the indexer acts for the page's own team, and the
   * media lands in the page's folder, which everyone who sees the page sees.
   */
  addFound(input: {
    workspaceId: string;
    userId: string;
    fileId: string;
    folderId: string | null;
    name: string;
    key: string;
    ownsSource: boolean;
    keepOriginal: boolean;
    origin: { kind: OriginKind; label?: string | null; url?: string | null };
    agent?: string | null;
    /** The page, deck, doc or canvas it was found in. */
    found: { kind: string; ref: string };
  }): string {
    const file = this.media.file(input.fileId, this.fileName(input.fileId) ?? "");
    if (!file) throw new MediathequeError(404, `No file ${input.fileId}.`);
    const id = `mit_${randomBytes(10).toString("hex")}`;
    const t = now();
    this.db
      .prepare(
        `INSERT INTO mediatheque_items (id, workspace_id, folder_id, name, kind, mime, bytes, sha256, source_file, original_file, keep_original,
           origin_kind, origin_label, origin_url, preview_state, source_kind, owns_source, ref_key, created_by, created_at, updated_at, found_kind, found_ref)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 'page', ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.workspaceId,
        input.folderId,
        clean(input.name, 200) || file.name,
        kindOf(file.mime),
        file.mime,
        file.bytes,
        file.sha256 || null,
        input.fileId,
        input.keepOriginal ? input.fileId : null,
        input.keepOriginal ? 1 : 0,
        input.keepOriginal ? "here" : input.origin.kind,
        input.origin.label ? clean(input.origin.label, 120) : null,
        input.origin.url ? clean(input.origin.url, 2000) : null,
        input.ownsSource ? 1 : 0,
        input.key,
        input.userId,
        t,
        t,
        input.found.kind,
        input.found.ref,
      );
    if (input.agent) this.db.prepare("UPDATE mediatheque_items SET agent = ? WHERE id = ?").run(clean(input.agent, 120), id);
    this.markDuplicate(input.workspaceId, id, file.sha256 || null);
    if (this.opts.autoProcess !== false) void this.pump();
    return id;
  }

  /** Brings back a found media that went away with its last page, when a page uses it again. */
  revive(id: string): void {
    this.db.prepare("UPDATE mediatheque_items SET deleted = 0, updated_at = ? WHERE id = ? AND ignored = 0").run(now(), id);
  }

  /**
   * Records which media a page uses now. Uses that went away are dropped; a found media that no page
   * uses any more, and that nobody tagged, leaves the library (its files stay for a while, nothing is lost).
   */
  setUses(workspaceId: string, srcKind: string, srcRef: string, itemIds: string[]): void {
    const t = now();
    const before = (this.db.prepare("SELECT item_id FROM mediatheque_uses WHERE workspace_id = ? AND src_kind = ? AND src_ref = ?").all(workspaceId, srcKind, srcRef) as { item_id: string }[]).map(
      (r) => r.item_id,
    );
    const keep = new Set(itemIds);
    for (const id of itemIds) {
      this.db
        .prepare("INSERT INTO mediatheque_uses (item_id, workspace_id, src_kind, src_ref, seen_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (item_id, src_kind, src_ref) DO UPDATE SET seen_at = excluded.seen_at")
        .run(id, workspaceId, srcKind, srcRef, t);
    }
    for (const id of before.filter((x) => !keep.has(x))) {
      this.db.prepare("DELETE FROM mediatheque_uses WHERE item_id = ? AND src_kind = ? AND src_ref = ?").run(id, srcKind, srcRef);
      const left = this.db.prepare("SELECT 1 FROM mediatheque_uses WHERE item_id = ? LIMIT 1").get(id);
      const tagged = this.db.prepare("SELECT 1 FROM mediatheque_tags WHERE item_id = ? LIMIT 1").get(id);
      if (!left && !tagged) this.db.prepare("UPDATE mediatheque_items SET deleted = 1, updated_at = ? WHERE id = ? AND source_kind = 'page' AND status_tag IS NULL").run(t, id);
    }
  }

  private fileName(fileId: string): string | null {
    return (this.db.prepare("SELECT name FROM media_files WHERE id = ?").get(fileId) as { name: string } | undefined)?.name ?? null;
  }

  // ---------- tags ----------

  private ensureStatusList(actor: SheetActor): string {
    const id = this.statusListId(actor.workspaceId);
    if (id && this.sheets.list(actor.workspaceId, id)) return id;
    const list = this.sheets.createList(actor, { name: tr("Statut des médias"), kind: "tag" });
    for (const [name, color] of MEDIA_STATUSES) this.sheets.saveTag(actor, list.id, { name, color });
    this.db.prepare("INSERT INTO mediatheque_settings (workspace_id, key, value) VALUES (?, 'status_list', ?) ON CONFLICT (workspace_id, key) DO UPDATE SET value = excluded.value").run(actor.workspaceId, list.id);
    return list.id;
  }

  private statusListId(workspaceId: string): string | null {
    return (this.db.prepare("SELECT value FROM mediatheque_settings WHERE workspace_id = ? AND key = 'status_list'").get(workspaceId) as { value: string } | undefined)?.value ?? null;
  }

  private setStatus(actor: SheetActor, id: string, status: string | null, _folderId: string | null): void {
    if (!status) {
      this.db.prepare("UPDATE mediatheque_items SET status_tag = NULL WHERE id = ?").run(id);
      return;
    }
    const listId = this.ensureStatusList(actor);
    const tag = status.startsWith("tag_") ? this.sheets.tag(actor.workspaceId, status) : this.sheets.findTag(listId, status);
    if (!tag || tag.list_id !== listId) throw new MediathequeError(400, `Unknown status "${status}". Use one of: ${MEDIA_STATUSES.map((s) => s[0]).join(", ")}.`);
    this.db.prepare("UPDATE mediatheque_items SET status_tag = ? WHERE id = ?").run(tag.id, id);
  }

  /**
   * Tags by id (tag_…), by name ("Inès", found in any list the folder sees), or by list and name
   * ("Personnages/Inès" or {list, name}). A missing tag is made; a missing list is made in the project.
   */
  private addTags(actor: SheetActor, id: string, tags: (string | { list?: string; name: string })[], folderId: string | null): void {
    const add = this.db.prepare("INSERT OR IGNORE INTO mediatheque_tags (item_id, tag_id) VALUES (?, ?)");
    for (const spec of tags.slice(0, 50)) {
      const tag = this.resolveTag(actor, spec, folderId);
      if (tag) add.run(id, tag.id);
    }
  }

  private resolveTag(actor: SheetActor, spec: string | { list?: string; name: string }, folderId: string | null): Tag | null {
    if (typeof spec === "string" && spec.startsWith("tag_")) {
      const t = this.sheets.tag(actor.workspaceId, spec);
      if (!t) throw new MediathequeError(400, `Unknown tag ${spec}.`);
      return t;
    }
    let listName: string | undefined;
    let name: string;
    if (typeof spec === "string") {
      const i = spec.indexOf("/");
      if (i > 0) ((listName = spec.slice(0, i)), (name = spec.slice(i + 1)));
      else name = spec;
    } else ((listName = spec.list), (name = spec.name));
    name = clean(name, 120);
    if (!name) return null;
    const chain = this.chain(folderId);
    const { lists } = this.sheets.lists(actor.workspaceId, chain);
    const status = this.statusListId(actor.workspaceId);
    const usable = lists.filter((l) => l.kind !== "contacts" && l.id !== status);
    if (listName) {
      let list = usable.find((l) => norm(l.name) === norm(listName!));
      if (!list) list = this.sheets.createList(actor, { name: clean(listName, 80), kind: "tag", folder_id: this.projectOf(folderId) });
      return this.sheets.saveTag(actor, list.id, { name });
    }
    const found = this.findTagByName(actor.workspaceId, folderId, name);
    if (found) return found;
    let list = usable.find((l) => ["etiquettes", "tags"].includes(norm(l.name)));
    if (!list) list = this.sheets.createList(actor, { name: tr("Étiquettes"), kind: "tag", folder_id: this.projectOf(folderId) });
    return this.sheets.saveTag(actor, list.id, { name });
  }

  private findTagByName(workspaceId: string, folderId: string | null, name: string): Tag | null {
    const { lists, tags } = this.sheets.lists(workspaceId, this.chain(folderId));
    const status = this.statusListId(workspaceId);
    const ok = new Set(lists.filter((l) => l.kind !== "contacts" && l.id !== status).map((l) => l.id));
    // The nearest list wins: the project's before the team's.
    const order = new Map(lists.map((l) => [l.id, l.folder_id ? 0 : 1]));
    return (
      tags
        .filter((t) => ok.has(t.list_id) && norm(t.name) === norm(name))
        .sort((a, b) => (order.get(a.list_id) ?? 1) - (order.get(b.list_id) ?? 1))[0] ?? null
    );
  }

  // ---------- helpers ----------

  private chain(folderId: string | null): string[] {
    return folderId ? this.library.pathOf(folderId).map((f) => f.id) : [];
  }
  private projectOf(folderId: string | null): string | null {
    return folderId ? (this.library.pathOf(folderId)[0]?.id ?? null) : null;
  }
  private canSee(viewer: Viewer, folderId: string | null): boolean {
    return folderId ? this.library.canSeeFolder(viewer, folderId) : viewer.role !== "guest";
  }
  private mustEdit(viewer: Viewer, folderId: string | null): void {
    if (folderId) {
      const f = this.library.folder(folderId);
      if (!f || f.workspace_id !== viewer.workspaceId || !this.library.canSeeFolder(viewer, folderId)) throw new MediathequeError(404, "Folder not found.");
    }
    if (!this.library.allowed(viewer, folderId, "edit")) throw new MediathequeError(403, "Your role here lets you look, not change the media.");
  }
  private touch(id: string): void {
    this.db.prepare("UPDATE mediatheque_items SET updated_at = ? WHERE id = ?").run(now(), id);
  }
  private row(id: string): Row | undefined {
    return this.db.prepare("SELECT * FROM mediatheque_items WHERE id = ?").get(id) as Row | undefined;
  }
  private fileUrl(fileId: string | null): string | null {
    if (!fileId) return null;
    const f = this.db.prepare("SELECT id, name FROM media_files WHERE id = ? AND state = 'complete'").get(fileId) as { id: string; name: string } | undefined;
    return f ? `/id/media/${f.id}/${encodeURIComponent(f.name)}` : null;
  }
  private fileBytes(fileId: string | null): number | null {
    return fileId ? ((this.db.prepare("SELECT bytes FROM media_files WHERE id = ?").get(fileId) as { bytes: number } | undefined)?.bytes ?? null) : null;
  }
  private tagNamesOf(ids: string[]): Map<string, string[]> {
    const out = new Map<string, string[]>();
    if (!ids.length) return out;
    const rows = this.db.prepare("SELECT m.item_id, t.name FROM mediatheque_tags m JOIN tags t ON t.id = m.tag_id WHERE t.deleted = 0").all() as { item_id: string; name: string }[];
    const want = new Set(ids);
    for (const r of rows) if (want.has(r.item_id)) out.set(r.item_id, [...(out.get(r.item_id) ?? []), r.name]);
    return out;
  }
  private linksOf(ids: string[]): Map<string, Set<string>> {
    const out = new Map<string, Set<string>>();
    if (!ids.length) return out;
    const want = new Set(ids);
    for (const r of this.db.prepare("SELECT item_id, tag_id FROM mediatheque_tags").all() as { item_id: string; tag_id: string }[]) {
      if (!want.has(r.item_id)) continue;
      const s = out.get(r.item_id) ?? new Set<string>();
      s.add(r.tag_id);
      out.set(r.item_id, s);
    }
    return out;
  }

  private view(viewer: Viewer, rows: Row[], full = false): MediaItem[] {
    if (!rows.length) return [];
    const ids = rows.map((r) => r.id);
    const tagRows = this.db
      .prepare(
        `SELECT m.item_id, t.id, t.name, t.color, t.list_id, l.name AS list FROM mediatheque_tags m JOIN tags t ON t.id = m.tag_id JOIN tag_lists l ON l.id = t.list_id
         WHERE t.deleted = 0 AND l.deleted = 0 AND m.item_id IN (${ids.map(() => "?").join(",")}) ORDER BY l.created_at, l.rowid, t.ord`,
      )
      .all(...ids) as unknown as (MediaTag & { item_id: string })[];
    const tagsOf = new Map<string, MediaTag[]>();
    for (const t of tagRows) tagsOf.set(t.item_id, [...(tagsOf.get(t.item_id) ?? []), { id: t.id, name: t.name, color: t.color, list_id: t.list_id, list: t.list }]);
    const visible = this.library.visibleFolders(viewer);
    const useRows = this.db
      .prepare(
        `SELECT u.item_id, u.src_kind, u.src_ref, l.id AS lib_id, l.title, l.folder_id FROM mediatheque_uses u
         LEFT JOIN lib_items l ON l.workspace_id = u.workspace_id AND l.kind = u.src_kind AND l.ref = u.src_ref
         WHERE u.item_id IN (${ids.map(() => "?").join(",")}) ORDER BY u.seen_at DESC`,
      )
      .all(...ids) as { item_id: string; src_kind: string; src_ref: string; lib_id: string | null; title: string | null; folder_id: string | null }[];
    const usesOf = new Map<string, MediaItem["used_in"]>();
    for (const u of useRows) {
      if (u.folder_id && !visible.has(u.folder_id)) continue;
      const link = u.lib_id ? `/id/library/go/${u.lib_id}` : u.src_kind === "board" ? `/id/canvas/${u.src_ref}` : u.src_kind === "sheet" ? `/id/sheet/${u.src_ref}` : "";
      usesOf.set(u.item_id, [...(usesOf.get(u.item_id) ?? []), { kind: u.src_kind, ref: u.src_ref, title: u.title || u.src_ref, link }]);
    }
    const people = new Map<string, string | null>();
    const nameOf = (uid: string) => {
      if (!people.has(uid)) people.set(uid, (this.db.prepare("SELECT name, email FROM users WHERE id = ?").get(uid) as { name: string | null; email: string } | undefined)?.name ?? null);
      return people.get(uid) ?? null;
    };
    const statusCache = new Map<string, MediaTag | null>();
    const statusOf = (tagId: string | null) => {
      if (!tagId) return null;
      if (!statusCache.has(tagId)) {
        const t = this.sheets.tag(viewer.workspaceId, tagId);
        statusCache.set(tagId, t ? { id: t.id, name: t.name, color: t.color, list_id: t.list_id, list: tr("Statut") } : null);
      }
      return statusCache.get(tagId)!;
    };
    return rows.map((r) => {
      const path: string[] = [];
      let f = r.folder_id ? visible.get(r.folder_id) : undefined;
      const seen = new Set<string>();
      while (f && !seen.has(f.id)) {
        seen.add(f.id);
        path.unshift(f.name);
        f = f.parent_id ? visible.get(f.parent_id) : undefined;
      }
      const original = this.fileUrl(r.original_file) ?? (r.ext_file_id ? `/id/api/mediatheque/items/${r.id}/original` : null);
      return {
        id: r.id,
        name: r.name,
        kind: r.kind,
        mime: r.mime,
        bytes: r.bytes,
        width: r.width,
        height: r.height,
        duration: r.duration,
        taken_at: r.taken_at,
        folder_id: r.folder_id,
        folder_path: path,
        status: statusOf(r.status_tag),
        tags: tagsOf.get(r.id) ?? [],
        thumb_url: this.fileUrl(r.thumb_file) ?? (r.kind === "image" ? this.fileUrl(r.preview_file) : null),
        preview_url: this.fileUrl(r.preview_file),
        preview_bytes: this.fileBytes(r.preview_file),
        preview_state: r.preview_state,
        preview_error: r.preview_error,
        original: {
          where: r.original_file ? "here" : r.origin_kind,
          label: r.origin_label,
          path: r.origin_path,
          url: r.origin_url,
          download_url: original,
        },
        dup_of: r.dup_of,
        source: r.source_kind === "page" ? "page" : "upload",
        used_in: usesOf.get(r.id) ?? [],
        created_by_name: nameOf(r.created_by),
        created_by_agent: r.agent,
        ...(full ? { made_with: parseJson<MadeWith>(r.made_with), file_info: parseJson<FileInfo>(r.file_info) } : {}),
        created_at: r.created_at,
        updated_at: r.updated_at,
        link: `/id/mediatheque/m/${r.id}`,
      };
    });
  }
}
