import type { DatabaseSync } from "node:sqlite";
import express, { type Request, type Response, type Router } from "express";
import { Library, LibraryError, type Viewer } from "./library.ts";

/**
 * Covers: the picture a card shows for a page, a deck, a document, a canvas, a sheet or a folder.
 *
 * The web app finds them (the page's biggest picture once it is drawn, a snapshot of the page,
 * a document's first image, a canvas's overview…) and keeps them here, small (a JPEG of about
 * 640 px), so every card of the team shows at once, and folders can show what they hold.
 *
 * - "auto": found by the app. Any person who can see the thing may save one; it never replaces a
 *   chosen cover. It records the version it was made from, so a new version is looked at again.
 * - "chosen": picked by a person (or an agent) with "Changer la couverture". Needs the right to edit.
 *
 * A cover is keyed by the thing's ref: the page id (art_…), the Doc, Sheet or Canvas id, or the
 * folder id (fld_…).
 */

export const COVER_KINDS = ["image", "video", "snapshot", "text"] as const;
export type CoverKind = (typeof COVER_KINDS)[number];
export type CoverSource = "auto" | "chosen";

export interface CoverRow {
  workspace_id: string;
  ref: string;
  kind: CoverKind;
  source: CoverSource;
  version: string | null;
  url: string | null;
  mime: string | null;
  bytes: Uint8Array | null;
  text: string | null;
  updated_by: string;
  updated_at: string;
}

export interface CoverOut {
  kind: CoverKind;
  source: CoverSource;
  version: string | null;
  /** Where the picture is: our small copy, the page's own file, or an https address. */
  url: string | null;
  /** For a text cover: the first words, as {title, lines}. */
  text: { title: string; lines: string[] } | null;
  updated_at: string;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS lib_covers (
  workspace_id TEXT NOT NULL,
  ref TEXT NOT NULL,
  kind TEXT NOT NULL,
  source TEXT NOT NULL,
  version TEXT,
  url TEXT,
  mime TEXT,
  bytes BLOB,
  text TEXT,
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (workspace_id, ref)
);
`;

/** A small JPEG is about 40 to 120 KB; a chosen picture may be bigger. */
export const MAX_COVER_BYTES = 900 * 1024;
const IMAGE_DATA = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=\s]+)$/;

export class Covers {
  constructor(
    private readonly db: DatabaseSync,
    private readonly library: Library,
  ) {
    db.exec(SCHEMA);
  }

  /** The folder a ref lives in: an item's folder, the folder itself, or null (outside any project). */
  private placeOf(viewer: Viewer, ref: string): { folderId: string | null; visible: boolean } {
    const folder = this.library.folder(ref);
    if (folder && folder.workspace_id === viewer.workspaceId) return { folderId: folder.id, visible: this.library.canSeeFolder(viewer, folder.id) };
    const item = this.db.prepare("SELECT * FROM lib_items WHERE workspace_id = ? AND ref = ? LIMIT 1").get(viewer.workspaceId, ref) as
      | Parameters<Library["canSeeItem"]>[1]
      | undefined;
    if (item) return { folderId: item.folder_id, visible: this.library.canSeeItem(viewer, item) };
    // A page not filed anywhere yet: the team sees it, guests do not.
    return { folderId: null, visible: viewer.role !== "guest" };
  }

  private row(workspaceId: string, ref: string): CoverRow | null {
    return (this.db.prepare("SELECT * FROM lib_covers WHERE workspace_id = ? AND ref = ?").get(workspaceId, ref) as CoverRow | undefined) ?? null;
  }

  private out(row: CoverRow): CoverOut {
    let text: CoverOut["text"] = null;
    if (row.text) {
      try {
        text = JSON.parse(row.text) as CoverOut["text"];
      } catch {
        text = null;
      }
    }
    const url = row.bytes ? `/id/api/library/covers/${encodeURIComponent(row.ref)}/image?t=${Date.parse(row.updated_at) || 0}` : row.url;
    return { kind: row.kind, source: row.source, version: row.version, url, text, updated_at: row.updated_at };
  }

  /** Every cover the person may see, by ref. */
  list(viewer: Viewer): Record<string, CoverOut> {
    const rows = this.db.prepare("SELECT workspace_id, ref, kind, source, version, url, mime, CASE WHEN bytes IS NULL THEN NULL ELSE x'00' END AS bytes, text, updated_by, updated_at FROM lib_covers WHERE workspace_id = ?").all(viewer.workspaceId) as unknown as CoverRow[];
    const folders = this.library.visibleFolders(viewer);
    const items = this.db.prepare("SELECT ref, folder_id, deleted_at FROM lib_items WHERE workspace_id = ?").all(viewer.workspaceId) as { ref: string; folder_id: string | null; deleted_at: string | null }[];
    const gone = new Set(items.filter((i) => i.deleted_at).map((i) => i.ref));
    const where = new Map(items.map((i) => [i.ref, i.folder_id]));
    const out: Record<string, CoverOut> = {};
    for (const row of rows) {
      let visible: boolean;
      if (gone.has(row.ref)) visible = false;
      else if (row.ref.startsWith("fld_") || folders.has(row.ref)) visible = folders.has(row.ref);
      else if (where.has(row.ref)) {
        const folderId = where.get(row.ref) ?? null;
        visible = folderId === null ? viewer.role !== "guest" : folders.has(folderId);
      } else visible = viewer.role !== "guest";
      if (visible) out[row.ref] = this.out(row);
    }
    return out;
  }

  get(viewer: Viewer, ref: string): CoverOut | null {
    if (!this.placeOf(viewer, ref).visible) return null;
    const row = this.row(viewer.workspaceId, ref);
    return row ? this.out(row) : null;
  }

  image(viewer: Viewer, ref: string): { mime: string; bytes: Uint8Array } | null {
    if (!this.placeOf(viewer, ref).visible) return null;
    const row = this.row(viewer.workspaceId, ref);
    return row?.bytes && row.mime ? { mime: row.mime, bytes: row.bytes } : null;
  }

  /** Saves a cover. An automatic one never replaces a chosen one: then the chosen one is returned. */
  save(
    viewer: Viewer,
    ref: string,
    input: { kind?: unknown; source?: unknown; version?: unknown; image?: unknown; url?: unknown; text?: unknown },
  ): CoverOut {
    ref = String(ref ?? "").trim();
    if (!ref || ref.length > 120) throw new LibraryError(400, "ref is required.");
    const place = this.placeOf(viewer, ref);
    if (!place.visible) throw new LibraryError(404, "Not found.");
    const source: CoverSource = input.source === "chosen" ? "chosen" : "auto";
    if (source === "chosen" && !this.library.allowed(viewer, place.folderId, "edit")) {
      throw new LibraryError(403, "Your role in this project lets you read and comment, not change the cover.");
    }
    const kind = String(input.kind ?? "image") as CoverKind;
    if (!(COVER_KINDS as readonly string[]).includes(kind)) throw new LibraryError(400, `kind must be one of ${COVER_KINDS.join(", ")}.`);
    const existing = this.row(viewer.workspaceId, ref);
    if (source === "auto" && existing?.source === "chosen") return this.out(existing);

    let mime: string | null = null;
    let bytes: Uint8Array | null = null;
    let url: string | null = null;
    let text: string | null = null;
    if (typeof input.image === "string" && input.image) {
      const m = IMAGE_DATA.exec(input.image);
      if (!m) throw new LibraryError(400, "image must be a JPEG, PNG or WebP data: URL.");
      bytes = Buffer.from(m[2]!.replace(/\s+/g, ""), "base64");
      if (bytes.byteLength === 0) throw new LibraryError(400, "The image is empty.");
      if (bytes.byteLength > MAX_COVER_BYTES) throw new LibraryError(413, `The image is too big (${Math.round(MAX_COVER_BYTES / 1024)} KB at most). Send it smaller.`);
      mime = m[1]!;
    } else if (typeof input.url === "string" && input.url) {
      url = cleanCoverUrl(input.url);
    } else if (kind === "text" && input.text && typeof input.text === "object") {
      const t = input.text as { title?: unknown; lines?: unknown };
      const lines = Array.isArray(t.lines) ? t.lines.map((l) => String(l).slice(0, 300)).filter(Boolean).slice(0, 6) : [];
      text = JSON.stringify({ title: String(t.title ?? "").slice(0, 200), lines });
    } else {
      throw new LibraryError(400, "Give image (data: URL), url, or text.");
    }
    const version = typeof input.version === "string" && input.version ? input.version.slice(0, 120) : null;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO lib_covers (workspace_id, ref, kind, source, version, url, mime, bytes, text, updated_by, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (workspace_id, ref) DO UPDATE SET kind = excluded.kind, source = excluded.source, version = excluded.version,
           url = excluded.url, mime = excluded.mime, bytes = excluded.bytes, text = excluded.text,
           updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
      )
      .run(viewer.workspaceId, ref, kind, source, version, url, mime, bytes, text, viewer.userId, now);
    return this.out(this.row(viewer.workspaceId, ref)!);
  }

  /** Forgets the cover (back to automatic). Removing a chosen one needs the right to edit. */
  remove(viewer: Viewer, ref: string): void {
    const place = this.placeOf(viewer, ref);
    if (!place.visible) throw new LibraryError(404, "Not found.");
    const existing = this.row(viewer.workspaceId, ref);
    if (!existing) return;
    if (existing.source === "chosen" && !this.library.allowed(viewer, place.folderId, "edit")) {
      throw new LibraryError(403, "Your role in this project lets you read and comment, not change the cover.");
    }
    this.db.prepare("DELETE FROM lib_covers WHERE workspace_id = ? AND ref = ?").run(viewer.workspaceId, ref);
  }
}

/** An https address, or a path on this site (a page's own file under /api/v1/ or /id/). */
export function cleanCoverUrl(raw: string): string {
  const value = raw.trim();
  if (value.length > 2000) throw new LibraryError(400, "url is too long.");
  if (/^\/(api\/v1|id)\//.test(value) && !value.includes("..")) return value;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new LibraryError(400, "url must be an https address.");
  }
  if (parsed.protocol !== "https:") throw new LibraryError(400, "url must be an https address.");
  return parsed.toString();
}

/** The routes, mounted on the library API router (already signed in). */
export function coversRouter(covers: Covers, viewerOf: (res: Response) => Viewer): Router {
  const router = express.Router();
  const big = express.json({ limit: "1600kb" });
  const fail = (res: Response, error: unknown) => {
    if (error instanceof LibraryError) return res.status(error.status).json({ error: error.message });
    console.error(error);
    res.status(500).json({ error: "Something went wrong." });
  };
  router.get("/", (_req: Request, res: Response) => {
    try {
      res.set("cache-control", "private, no-cache").json({ covers: covers.list(viewerOf(res)) });
    } catch (error) {
      fail(res, error);
    }
  });
  router.get("/:ref", (req: Request, res: Response) => {
    try {
      const cover = covers.get(viewerOf(res), String(req.params.ref));
      if (!cover) return res.status(404).json({ error: "No cover." });
      res.json(cover);
    } catch (error) {
      fail(res, error);
    }
  });
  router.get("/:ref/image", (req: Request, res: Response) => {
    try {
      const found = covers.image(viewerOf(res), String(req.params.ref));
      if (!found) return res.status(404).end();
      res
        .set("cache-control", "private, max-age=31536000, immutable")
        .set("x-content-type-options", "nosniff")
        .type(found.mime)
        .send(Buffer.from(found.bytes));
    } catch (error) {
      fail(res, error);
    }
  });
  router.put("/:ref", big, (req: Request, res: Response) => {
    try {
      res.json(covers.save(viewerOf(res), String(req.params.ref), (req.body ?? {}) as Record<string, unknown>));
    } catch (error) {
      fail(res, error);
    }
  });
  router.delete("/:ref", (req: Request, res: Response) => {
    try {
      covers.remove(viewerOf(res), String(req.params.ref));
      res.json({ ok: true });
    } catch (error) {
      fail(res, error);
    }
  });
  return router;
}
