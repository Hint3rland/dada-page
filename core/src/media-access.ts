import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Library, Viewer } from "./library.ts";

/**
 * Projects whose files are private (Membres > Accès général > Fichiers).
 *
 * A media file has an unguessable address that opens without an account, because pages are shown on
 * another domain, which has no session. In a project whose files are private, that address alone is not
 * enough any more. The file opens for:
 * - a person signed in who sees the file in the project;
 * - an address that carries a key: /id/media/<id>~<key>/<name>. A key opens one file, for 6 to 12 hours.
 *
 * Keys are never written in a page. They are added when a page is shown, by whoever shows it:
 * - to a person, for the files they may open (`sealFor`);
 * - on the pages' own domain, public links included, for the files of the project the page is filed in
 *   (`keysForPage`). So a public page still shows its pictures, and a page of another project does not;
 * - to a visitor of a Doc or a Canvas shared by link, once its lock is open (`sealForLink`).
 *
 * A file is private when its folder, or a page that shows it, is in a project whose files are private.
 */

/** The start of a media address in a page, a deck or data, with a key left from an earlier display. */
const ADDRESS = /(\\?\/id\\?\/media\\?\/)(med_[a-f0-9]{32})(?:~[0-9a-z]+\.[\w-]{22})?(?=\\?\/)/g;
const STEP = 6 * 3600_000;
const MAX_IDS = 5000;

interface Place {
  folder_id: string;
  project_id: string;
  private: boolean;
  /** The folder the file is filed in (true), or one that holds a page showing it. */
  home: boolean;
}

/** Splits "med_…~key" from an address. */
export function splitKey(part: string): { id: string; key: string | null } {
  const at = part.indexOf("~");
  return at < 0 ? { id: part, key: null } : { id: part.slice(0, at), key: part.slice(at + 1) };
}

/** The files a text points at. */
export function mediaIds(text: string): string[] {
  const ids = new Set<string>();
  for (const m of text.matchAll(ADDRESS)) {
    ids.add(m[2]!);
    if (ids.size >= MAX_IDS) break;
  }
  return [...ids];
}

/** Writes the keys in the addresses of a text, and takes out the ones that are not given. */
export function writeKeys(text: string, keys: Record<string, string>): string {
  return text.replace(ADDRESS, (_all, start: string, id: string) => `${start}${id}${keys[id] ? `~${keys[id]}` : ""}`);
}

const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
/** Several signatures in one, the same way as the gallery's script (connector/src/gallery-page.ts). */
export const joinSignatures = (list: string[]): string =>
  list.reduce((a, b) => [...a].map((c, i) => LETTERS[LETTERS.indexOf(c) ^ LETTERS.indexOf(b[i]!)]).join(""));

export class MediaAccess {
  constructor(
    private readonly db: DatabaseSync,
    private readonly library: Library,
    private readonly secret: string,
  ) {}

  isPrivate(fileId: string): boolean {
    return this.library.access.anyFilesPrivate() && this.places(fileId).some((p) => p.private);
  }

  /** Whether this person sees the file in one of its places. Only asked for private files. */
  mayOpen(viewer: Viewer, fileId: string): boolean {
    if (this.workspaceOf(fileId) !== viewer.workspaceId) return false;
    if (viewer.role === "owner" || viewer.role === "admin") return true;
    // A page of an open project that shows the file gives no right on it.
    return this.places(fileId).some((p) => (p.home || p.private) && this.library.canSeeFolder(viewer, p.folder_id));
  }

  /** The same, for a person known by their id: their place in the team that owns the file counts. */
  personMayOpen(userId: string, fileId: string): boolean {
    const workspaceId = this.workspaceOf(fileId);
    const m = workspaceId && (this.db.prepare("SELECT role FROM memberships WHERE workspace_id = ? AND user_id = ? AND status = 'active'").get(workspaceId, userId) as { role: Viewer["role"] } | undefined);
    return !!m && this.mayOpen({ userId, workspaceId, role: m.role }, fileId);
  }

  /** Keys for the private files among these that the person may open. */
  keysFor(viewer: Viewer, fileIds: string[]): Record<string, string> {
    return this.keys(fileIds, (id) => this.mayOpen(viewer, id));
  }

  /**
   * Keys for the private files among these that belong to the project this page is filed in, for people
   * who open it without an account. The caller has checked that the page is shared by link.
   */
  keysForPage(ref: string, fileIds: string[]): Record<string, string> {
    if (!this.library.access.anyFilesPrivate()) return {};
    const rows = this.db.prepare("SELECT workspace_id, folder_id FROM lib_items WHERE ref = ? AND kind IN ('page', 'deck') AND folder_id IS NOT NULL").all(ref) as { workspace_id: string; folder_id: string }[];
    const projects = new Set(rows.map((r) => `${r.workspace_id} ${this.library.projectIdOf(r.folder_id)}`));
    return this.keys(fileIds, (id) => {
      const workspaceId = this.workspaceOf(id);
      return this.places(id).some((p) => (p.home || p.private) && projects.has(`${workspaceId} ${p.project_id}`));
    });
  }

  /**
   * A Doc or a Canvas shown to someone who has its link. Stricter than for a page: a file filed in another
   * private project stays closed, even when this Doc shows it. Otherwise pasting its address here would open it.
   */
  sealForLink(item: { workspace_id: string; folder_id: string | null }, text: string): string {
    const ids = mediaIds(text);
    if (!ids.length) return text;
    const project = item.folder_id && (this.library.projectIdOf(item.folder_id) ?? item.folder_id);
    const may = (id: string): boolean => {
      if (!project || this.workspaceOf(id) !== item.workspace_id) return false;
      const places = this.places(id);
      const here = places.filter((p) => p.project_id === project);
      if (here.some((p) => p.home)) return true;
      // Only shown here: fine unless another project keeps it private.
      return here.some((p) => p.private) && places.every((p) => p.project_id === project || !p.private);
    };
    return writeKeys(text, this.keys(ids, may));
  }

  /** A text shown to this person (a page, a deck, data), with the keys of the files they may open. */
  sealFor(viewer: Viewer, text: string): string {
    const ids = mediaIds(text);
    return ids.length ? writeKeys(text, this.keysFor(viewer, ids)) : text;
  }
  sealJson<T>(viewer: Viewer, value: T): T {
    if (value === undefined || !this.library.access.anyFilesPrivate()) return value;
    return JSON.parse(this.sealFor(viewer, JSON.stringify(value))) as T;
  }

  /** A key for one file. The same for six hours, so a browser keeps what it already loaded. */
  key(fileId: string, now = Date.now()): string {
    const until = (Math.floor(now / STEP) + 2) * STEP;
    return `${until.toString(36)}.${this.sign(fileId, until)}`;
  }
  validKey(fileId: string, key: string | null, now = Date.now()): boolean {
    const m = /^([0-9a-z]{1,12})\.([\w-]{22})$/.exec(key ?? "");
    if (!m) return false;
    const until = parseInt(m[1]!, 36);
    return until > now && timingSafeEqual(Buffer.from(m[2]!), Buffer.from(this.sign(fileId, until)));
  }

  /**
   * The files opened by joined keys. 300 keys would make an address too long, so a gallery joins the ones of a
   * same expiry in one: <expiry>.<signatures combined, letter by letter, with xor>. It can only be made with the
   * key of every file it stands for. `asked` gives, for each file, the number of its joined key.
   */
  openedByJoined(asked: Map<string, number | null>, joined: string[], now = Date.now()): Set<string> {
    const opened = new Set<string>();
    joined.slice(0, 10).forEach((key, n) => {
      const m = /^([0-9a-z]{1,12})\.([\w-]{22})$/.exec(key);
      const until = m ? parseInt(m[1]!, 36) : 0;
      if (!m || until <= now) return;
      const ids = [...asked].filter(([, k]) => k === n).map(([id]) => id);
      if (ids.length && timingSafeEqual(Buffer.from(m[2]!), Buffer.from(joinSignatures(ids.map((id) => this.sign(id, until)))))) for (const id of ids) opened.add(id);
    });
    return opened;
  }

  private sign(fileId: string, until: number): string {
    return createHmac("sha256", this.secret).update(`${fileId} ${until}`).digest("base64url").slice(0, 22);
  }
  private keys(fileIds: string[], may: (id: string) => boolean): Record<string, string> {
    const out: Record<string, string> = {};
    if (!this.library.access.anyFilesPrivate()) return out;
    for (const id of new Set(fileIds.slice(0, MAX_IDS))) if (this.isPrivate(id) && may(id)) out[id] = this.key(id);
    return out;
  }
  private workspaceOf(fileId: string): string {
    return (this.db.prepare("SELECT workspace_id FROM media_files WHERE id = ?").get(fileId) as { workspace_id: string } | undefined)?.workspace_id ?? "";
  }

  /** Where a file is: the folder it is filed in, and the folders of the pages that show it. */
  private places(fileId: string): Place[] {
    const workspaceId = this.workspaceOf(fileId);
    if (!workspaceId) return [];
    // Taken out of the library too (deleted = 1): a page may still show it.
    const items = this.db
      .prepare("SELECT id, folder_id FROM mediatheque_items WHERE workspace_id = ? AND (source_file = ? OR original_file = ? OR thumb_file = ? OR preview_file = ? OR ref_key = ?)")
      .all(workspaceId, fileId, fileId, fileId, fileId, `media:${fileId}`) as { id: string; folder_id: string | null }[];
    const folders = new Map<string, boolean>();
    for (const it of items) {
      if (it.folder_id) folders.set(it.folder_id, true);
      const pages = this.db
        .prepare("SELECT DISTINCT l.folder_id FROM mediatheque_uses u JOIN lib_items l ON l.workspace_id = u.workspace_id AND l.ref = u.src_ref WHERE u.item_id = ? AND l.folder_id IS NOT NULL")
        .all(it.id) as { folder_id: string }[];
      for (const p of pages) if (!folders.has(p.folder_id)) folders.set(p.folder_id, false);
    }
    return [...folders].map(([folder_id, home]) => {
      // A deleted folder has no project any more: it answers for itself (see Library.deleteFolder).
      const project_id = this.library.projectIdOf(folder_id) ?? folder_id;
      return { folder_id, project_id, private: this.library.access.filesPrivate(project_id), home };
    });
  }
}

/** The install's own secret for keys, made once. */
export function mediaKeySecret(settings: { getSetting(key: string): string | null; setSetting(key: string, value: string): void }): string {
  let secret = settings.getSetting("media.key");
  if (!secret) settings.setSetting("media.key", (secret = randomBytes(32).toString("base64url")));
  return secret;
}
