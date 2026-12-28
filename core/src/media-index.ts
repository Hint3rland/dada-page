import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { isIP } from "node:net";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Canvases } from "./canvas.ts";
import type { Library, Viewer } from "./library.ts";
import type { Media } from "./media.ts";
import type { Mediatheque } from "./mediatheque.ts";
import { publicFetch, saveTo } from "./public-fetch.ts";
import type { VersionStore } from "./versions.ts";
import { tr } from "./lang/index.ts";

/**
 * Finds the photos, videos and sounds that the project's pages, decks, docs and canvases show, and
 * files them in the media library (owner, 18 Dec 2026: "the media page should list every media
 * made in the project, not only the uploads").
 *
 * - When: after each new version of a page, deck or doc, a little after a canvas changes, and once
 *   over everything that already exists.
 * - What: files of this server (/id/media/…, an agent's add_file), images put on a canvas, images and
 *   videos linked from the web (https), and big media pasted into a page (data:…;base64).
 * - How: a file of this server is used as it is (never copied, never deleted). A web image is
 *   downloaded once to make the previews, then only its address stays. A pasted media is cut out of
 *   the page into a file, for its previews.
 * - The media lands in the page's folder. Taking it out of the library never changes the page.
 */

/** Kinds of items read from the versions, and the file that holds each one. */
const SOURCES: Record<string, string> = { page: "index.html", deck: "deck.json", write: "doc.md" };
const MEDIA_EXT = "jpe?g|png|gif|webp|avif|heic|svg|mp4|webm|mov|m4v|mp3|wav|m4a|aac|ogg";
/** A web address that ends with a media extension (query string allowed). */
const WEB_RE = new RegExp(`https://[^\\s"'()<>\\\\]+?\\.(?:${MEDIA_EXT})(?:\\?[^\\s"'()<>\\\\]*)?(?=[\\s"'()<>\\\\]|$)`, "gi");
const OWN_RE = /\/id\/media\/(med_[a-f0-9]{32})(?:~[\w.-]+)?\//g;
const CANVAS_RE = /\/id\/canvas-files\/([a-f0-9]{16,128})\.[a-z0-9]+/g;
const DATA_RE = /data:((?:image|video|audio)\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=]+)/g;
/** Pasted media smaller than this are icons and dots, not media. */
const DATA_MIN_CHARS = 20_000;
/** Images from the web smaller than this are icons. */
const WEB_MIN_BYTES = 8_000;
const MAX_REFS = 200;
/** Files of this server cost nothing to look up: a big gallery names three per media. */
const MAX_OWN_REFS = 3000;

export interface FoundRef {
  key: string;
  type: "own" | "canvas" | "web" | "data";
  /** own: the file id; canvas: the hash; web: the address; data: the mime type. */
  value: string;
  /** data: the base64 text. */
  data?: string;
}

/** The media a text (HTML, deck JSON, Markdown, canvas JSON) points at. */
export function findMedia(content: string, publicHosts: string[] = []): FoundRef[] {
  const out = new Map<string, FoundRef>();
  let others = 0;
  const add = (r: FoundRef) => {
    if (out.has(r.key)) return;
    if (r.type === "own" ? out.size < MAX_OWN_REFS : others++ < MAX_REFS) out.set(r.key, r);
  };
  for (const m of content.matchAll(OWN_RE)) add({ key: `media:${m[1]}`, type: "own", value: m[1]! });
  for (const m of content.matchAll(CANVAS_RE)) add({ key: `canvas:${m[1]}`, type: "canvas", value: m[1]! });
  for (const m of content.matchAll(DATA_RE)) {
    if (m[2]!.length < DATA_MIN_CHARS) continue;
    const sha = createHash("sha256").update(m[2]!).digest("hex");
    add({ key: `data:${sha}`, type: "data", value: m[1]!, data: m[2]! });
  }
  for (const m of content.matchAll(WEB_RE)) {
    const url = m[0].replace(/&amp;/g, "&");
    let host = "";
    try {
      host = new URL(url).host;
    } catch {
      continue;
    }
    // Our own files by their full address are already counted above.
    if (publicHosts.includes(host) && /\/id\/(media|canvas-files)\//.test(url)) continue;
    add({ key: `url:${url}`, type: "web", value: url });
  }
  return [...out.values()];
}

const EXT_MIME: Record<string, string> = {
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif", webp: "image/webp", avif: "image/avif", heic: "image/heic", svg: "image/svg+xml",
  mp4: "video/mp4", webm: "video/webm", mov: "video/quicktime", m4v: "video/x-m4v", mp3: "audio/mpeg", wav: "audio/wav", m4a: "audio/mp4", aac: "audio/aac", ogg: "audio/ogg",
};
const MIME_EXT: Record<string, string> = { ...Object.fromEntries(Object.entries(EXT_MIME).map(([e, m]) => [m, e])), "image/jpeg": "jpg" };

export interface IndexerDeps {
  db: DatabaseSync;
  media: Media;
  mediatheque: Mediatheque;
  library: Library;
  versions: VersionStore;
  canvases?: Canvases;
  publicUrl: string;
  /** Tests: let the indexer download from addresses a real server refuses. */
  allowPrivateFetch?: boolean;
  /** Tests: a fake web. */
  fetch?: typeof fetch;
  /** Biggest web media downloaded for its previews (default 200 MB). */
  maxWebBytes?: number;
}

export class MediaIndexer {
  private queue = new Map<string, { workspaceId: string; kind: string; ref: string; userId: string | null; agent: string | null }>();
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  private running: Promise<void> | null = null;
  private stopped = false;

  constructor(private readonly deps: IndexerDeps) {}

  stop(): void {
    this.stopped = true;
    for (const t of this.timers.values()) clearTimeout(t);
  }

  /** Index one item soon (a canvas changes many times a minute: wait for it to settle). */
  schedule(workspaceId: string, kind: string, ref: string, userId: string | null, delayMs = 0, agent: string | null = null): void {
    const k = `${workspaceId}/${kind}/${ref}`;
    clearTimeout(this.timers.get(k));
    const go = () => {
      this.timers.delete(k);
      this.queue.set(k, { workspaceId, kind, ref, userId, agent });
      void this.drain();
    };
    if (delayMs <= 0) return go();
    const t = setTimeout(go, delayMs);
    t.unref?.();
    this.timers.set(k, t);
  }

  /** Waits until the queue is empty (tests, scripts). */
  async idle(): Promise<void> {
    while (this.running || this.queue.size) await (this.running ?? this.drain());
  }

  private drain(): Promise<void> {
    if (this.running) return this.running;
    this.running = (async () => {
      try {
        while (this.queue.size && !this.stopped) {
          const [k, job] = this.queue.entries().next().value!;
          this.queue.delete(k);
          try {
            await this.indexItem(job.workspaceId, job.kind, job.ref, job.userId, job.agent);
          } catch (e) {
            console.error(`media index ${k}:`, e instanceof Error ? e.message : e);
          }
        }
      } finally {
        this.running = null;
      }
    })();
    return this.running;
  }

  /** Once per team: every page, deck, doc and canvas that exists. */
  sweepAll(): void {
    const teams = this.deps.db.prepare("SELECT DISTINCT workspace_id FROM lib_items").all() as { workspace_id: string }[];
    for (const { workspace_id } of teams) {
      const done = this.deps.db.prepare("SELECT 1 FROM mediatheque_settings WHERE workspace_id = ? AND key = 'pages_indexed'").get(workspace_id);
      if (done) continue;
      const items = this.deps.db.prepare("SELECT kind, ref, created_by FROM lib_items WHERE workspace_id = ? AND erased_at IS NULL AND kind IN ('page', 'deck', 'write', 'board')").all(workspace_id) as {
        kind: string;
        ref: string;
        created_by: string;
      }[];
      for (const it of items) this.schedule(workspace_id, it.kind, it.ref, it.created_by);
      this.deps.db
        .prepare("INSERT INTO mediatheque_settings (workspace_id, key, value) VALUES (?, 'pages_indexed', ?) ON CONFLICT (workspace_id, key) DO UPDATE SET value = excluded.value")
        .run(workspace_id, new Date().toISOString());
    }
  }

  /** Reads one item's latest content and files what it shows. */
  async indexItem(workspaceId: string, kind: string, ref: string, userId: string | null, agent: string | null = null): Promise<number> {
    let content: string | null = null;
    if (SOURCES[kind]) content = await this.deps.versions.readAt(workspaceId, kind, ref, SOURCES[kind]!, "main");
    else if (kind === "board" && this.deps.canvases) {
      try {
        content = JSON.stringify(this.deps.canvases.read({ workspaceId }, ref).nodes);
      } catch {
        content = null;
      }
    } else return 0;
    if (content === null) return 0;
    return this.indexContent(workspaceId, kind, ref, content, userId, agent);
  }

  /** Files every media of this content and records that the item uses them. Returns how many it uses. */
  async indexContent(workspaceId: string, kind: string, ref: string, content: string, userId: string | null, agent: string | null = null): Promise<number> {
    const { mediatheque, library } = this.deps;
    const item = library.itemByRef(workspaceId, kind as never, ref);
    const folderId = item?.folder_id ?? null;
    const owner = userId ?? item?.created_by ?? this.anyMember(workspaceId);
    if (!owner) return 0;
    const host = new URL(this.deps.publicUrl).host;
    const ids: string[] = [];
    for (const [n, r] of findMedia(content, [host]).entries()) {
      try {
        const id = await this.fileOne(workspaceId, owner, folderId, item?.title ?? ref, r, n + 1, agent, { kind, ref });
        if (id) ids.push(id);
      } catch (e) {
        // One broken link never stops the others.
        if (process.env.DADA_DEBUG) console.error(`media index ${r.key}:`, e instanceof Error ? e.message : e);
      }
    }
    mediatheque.setUses(workspaceId, kind, ref, [...new Set(ids)]);
    return ids.length;
  }

  private async fileOne(workspaceId: string, userId: string, folderId: string | null, title: string, r: FoundRef, n: number, agent: string | null, found: { kind: string; ref: string }): Promise<string | null> {
    const { mediatheque, media } = this.deps;
    // Already in the library: its original, its light version or its thumbnail. Record that the page uses it.
    const sent = r.type === "own" ? mediatheque.byFile(workspaceId, r.value) : null;
    if (sent) return sent;
    const known = mediatheque.byKey(workspaceId, r.key);
    if (known) {
      if (known.ignored) return null;
      if (known.deleted) mediatheque.revive(known.id);
      return known.id;
    }
    const viewer: Viewer = { userId, workspaceId, role: "member" };
    if (r.type === "own") {
      if (!media.localPath(workspaceId, r.value)) return null;
      const name = (this.deps.db.prepare("SELECT name FROM media_files WHERE id = ?").get(r.value) as { name: string } | undefined)?.name ?? "media";
      return mediatheque.addFound({ found, workspaceId, userId, agent, fileId: r.value, folderId, name, key: r.key, ownsSource: false, keepOriginal: true, origin: { kind: "here" } });
    }
    const work = join(media.scratchDir(), `idx_${randomBytes(6).toString("hex")}`);
    mkdirSync(work, { recursive: true });
    try {
      if (r.type === "canvas") {
        const f = this.deps.canvases?.file(workspaceId, r.value);
        if (!f) return null;
        const path = join(work, `canvas.${MIME_EXT[f.contentType] ?? "bin"}`);
        writeFileSync(path, f.bytes);
        const file = await media.adopt(viewer, path, { name: `${title} · image ${n}.${MIME_EXT[f.contentType] ?? "png"}`, mime: f.contentType });
        return mediatheque.addFound({ found, workspaceId, userId, agent, fileId: file.id, folderId, name: file.name, key: r.key, ownsSource: true, keepOriginal: false, origin: { kind: "page", label: title } });
      }
      if (r.type === "data") {
        const bytes = Buffer.from(r.data!, "base64");
        const ext = MIME_EXT[r.value] ?? "bin";
        const path = join(work, `pasted.${ext}`);
        writeFileSync(path, bytes);
        const file = await media.adopt(viewer, path, { name: `${title} · ${r.value.startsWith("video") ? tr("vidéo") : r.value.startsWith("audio") ? "son" : "image"} ${n}.${ext}`, mime: r.value });
        return mediatheque.addFound({ found, workspaceId, userId, agent, fileId: file.id, folderId, name: file.name, key: r.key, ownsSource: true, keepOriginal: false, origin: { kind: "page", label: title } });
      }
      // From the web: download once for the previews, keep only the address.
      const got = await this.download(r.value, join(work, "web"));
      if (!got || got.bytes < WEB_MIN_BYTES) return null;
      const name = decodeURIComponent(new URL(r.value).pathname.split("/").pop() || "media").slice(0, 200);
      const file = await media.adopt(viewer, got.path, { name, mime: got.mime });
      let label = "";
      try {
        label = new URL(r.value).hostname.replace(/^www\./, "");
      } catch {
        /* kept empty */
      }
      return mediatheque.addFound({ found, workspaceId, userId, agent, fileId: file.id, folderId, name, key: r.key, ownsSource: true, keepOriginal: false, origin: { kind: "link", label, url: r.value } });
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }

  /** Downloads a public https file to disk, refusing private addresses and anything too big. */
  private async download(raw: string, path: string): Promise<{ path: string; mime: string; bytes: number } | null> {
    const max = this.deps.maxWebBytes ?? 200 * 1024 * 1024;
    let url: URL;
    let res: Response | null;
    try {
      url = new URL(raw);
    } catch {
      return null;
    }
    if (this.deps.fetch) {
      // Tests give their own fetch (no network): one hop, same checks on the answer.
      res = await this.deps.fetch(url, { redirect: "error", signal: AbortSignal.timeout(5 * 60_000) }).catch(() => null);
    } else {
      // Public addresses only, checked at each connection and each redirect.
      const got = await publicFetch(raw, { allowPrivate: this.deps.allowPrivateFetch, timeoutMs: 5 * 60_000, maxRedirects: 3 }).catch(() => null);
      url = got?.finalUrl ?? url;
      res = got;
    }
    {
      if (!res) return null;
      if (!res.ok || !res.body) return null;
      if (Number(res.headers.get("content-length") ?? 0) > max) return null;
      const ext = url.pathname.split(".").pop()?.toLowerCase() ?? "";
      const mime = (res.headers.get("content-type") ?? "").split(";")[0]!.trim() || EXT_MIME[ext] || "application/octet-stream";
      if (!/^(image|video|audio)\//.test(mime)) return null;
      let bytes: number;
      try {
        bytes = await saveTo(res.body as unknown as AsyncIterable<Uint8Array>, path, max);
      } catch {
        return null;
      }
      return { path, mime, bytes };
    }
  }

  private anyMember(workspaceId: string): string | null {
    return (this.deps.db.prepare("SELECT user_id FROM memberships WHERE workspace_id = ? AND status = 'active' ORDER BY role = 'owner' DESC LIMIT 1").get(workspaceId) as { user_id: string } | undefined)?.user_id ?? null;
  }
}
