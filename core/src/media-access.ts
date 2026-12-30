import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Library, Viewer } from "./library.ts";

/**
 * Projects whose files are private (Partager, at the top of the project > Photos, vidéos et PDF).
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
 * A file is private when a place it belongs to is in a project whose files are private. See `places`: a page
 * that shows a file of another project gives no right on it.
 */

/** The start of a media address in a page, a deck or data, with a key left from an earlier display. */
const ADDRESS = /(\\?\/id\\?\/media\\?\/)(med_[a-f0-9]{32})(?:~[0-9a-z]+\.[\w-]{22})?(?=\\?\/)/g;
const STEP = 6 * 3600_000;
const MAX_IDS = 5000;

interface Place {
  folder_id: string;
  project_id: string;
  private: boolean;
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

  /** Whether any member of the team may see it already: it is filed nowhere, or in a project open to all, whose files are not private. */
  openToTeam(fileId: string): boolean {
    const places = this.places(fileId);
    const anyone: Viewer = { userId: "", workspaceId: this.workspaceOf(fileId), role: "member" };
    return !places.length || places.some((p) => !p.private && this.library.canSeeFolder(anyone, p.folder_id));
  }

  /** Whether this person may take a file along: file it in another folder, or send it to another organisation. */
  mayTake(viewer: Viewer, fileId: string): boolean {
    return !this.isPrivate(fileId) || this.mayOpen(viewer, fileId);
  }

  /** Whether this person sees the file in one of its places. Only asked for private files. */
  mayOpen(viewer: Viewer, fileId: string): boolean {
    if (this.workspaceOf(fileId) !== viewer.workspaceId) return false;
    if (viewer.role === "owner" || viewer.role === "admin") return true;
    return this.places(fileId).some((p) => this.library.canSeeFolder(viewer, p.folder_id)) || this.invitedNear(viewer.userId, fileId);
  }
  /** Someone invited to a page sees the private files of its project, like whoever reads it by its link (sealForLink). */
  private invitedNear(userId: string, fileId: string): boolean {
    const grants = this.library.pageGrants(userId);
    if (!grants.length) return false;
    const projects = new Set(grants.map((g) => this.library.projectIdOf(this.library.itemByRef(g.workspace_id, g.kind, g.ref)?.folder_id ?? null)));
    return this.places(fileId).some((p) => projects.has(p.project_id));
  }

  /** The same, for a person known by their id: their place in the team that owns the file counts. */
  personMayOpen(userId: string, fileId: string): boolean {
    const workspaceId = this.workspaceOf(fileId);
    const m = workspaceId && (this.db.prepare("SELECT role FROM memberships WHERE workspace_id = ? AND user_id = ? AND status = 'active'").get(workspaceId, userId) as { role: Viewer["role"] } | undefined);
    return m ? this.mayOpen({ userId, workspaceId, role: m.role }, fileId) : this.invitedNear(userId, fileId);
  }

  /** Keys for the private files among these that the person may open. */
  keysFor(viewer: Viewer, fileIds: string[]): Record<string, string> {
    return this.keys(fileIds, (id) => this.mayOpen(viewer, id));
  }

  /** Keys for the private files among these that belong to the project this page or deck is filed in, for people who open it without an account. */
  keysForPage(ref: string, fileIds: string[]): Record<string, string> {
    const rows = this.db.prepare("SELECT workspace_id, folder_id FROM lib_items WHERE ref = ? AND kind IN ('page', 'deck') AND folder_id IS NOT NULL").all(ref) as { workspace_id: string; folder_id: string }[];
    return Object.assign({}, ...rows.map((r) => this.keysForProject(r, fileIds)));
  }

  /**
   * A Doc, a Sheet or a Canvas shown to someone who has its link, with the keys of the private files of its project.
   * The caller has checked the link and its lock.
   */
  sealForLink(item: { workspace_id: string; folder_id: string | null }, text: string): string {
    const ids = mediaIds(text);
    return ids.length ? writeKeys(text, this.keysForProject(item, ids)) : text;
  }

  private keysForProject(item: { workspace_id: string; folder_id: string | null }, fileIds: string[]): Record<string, string> {
    const project = item.folder_id && this.library.projectIdOf(item.folder_id);
    if (!project) return {};
    return this.keys(fileIds, (id) => this.workspaceOf(id) === item.workspace_id && this.places(id).some((p) => p.project_id === project));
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

  /**
   * The places a file belongs to. Showing a file never makes it belong: else, pasting its address in a page of
   * another project would open it there.
   * - The folder it is filed in.
   * - For a file found in a page, the folder of that first page, wherever the page is now.
   * - For a file with neither, the first page that shows it.
   */
  private places(fileId: string): Place[] {
    const workspaceId = this.workspaceOf(fileId);
    if (!workspaceId) return [];
    // Taken out of the library too (deleted = 1): a page may still show it.
    const items = this.db
      .prepare(
        `SELECT i.id, i.folder_id, l.folder_id AS found_folder FROM mediatheque_items i
         LEFT JOIN lib_items l ON l.workspace_id = i.workspace_id AND l.kind = i.found_kind AND l.ref = i.found_ref
         WHERE i.workspace_id = ? AND (i.source_file = ? OR i.original_file = ? OR i.thumb_file = ? OR i.preview_file = ? OR i.ref_key = ?)`,
      )
      .all(workspaceId, fileId, fileId, fileId, fileId, `media:${fileId}`) as { id: string; folder_id: string | null; found_folder: string | null }[];
    const folders = new Set<string>();
    for (const it of items) for (const f of [it.folder_id, it.found_folder]) if (f) folders.add(f);
    if (!folders.size) {
      for (const it of items) {
        const first = this.db
          .prepare("SELECT l.folder_id FROM mediatheque_uses u JOIN lib_items l ON l.workspace_id = u.workspace_id AND l.kind = u.src_kind AND l.ref = u.src_ref WHERE u.item_id = ? AND l.folder_id IS NOT NULL ORDER BY u.rowid LIMIT 1")
          .get(it.id) as { folder_id: string } | undefined;
        if (first) folders.add(first.folder_id);
      }
    }
    return [...folders].map((folder_id) => {
      // A folder that is no longer there answers for itself.
      const project_id = this.library.projectIdOf(folder_id) ?? folder_id;
      return { folder_id, project_id, private: this.library.access.filesPrivate(project_id) };
    });
  }
}

/** The install's own secret for keys, made once. */
export function mediaKeySecret(settings: { getSetting(key: string): string | null; setSetting(key: string, value: string): void }): string {
  let secret = settings.getSetting("media.key");
  if (!secret) settings.setSetting("media.key", (secret = randomBytes(32).toString("base64url")));
  return secret;
}
