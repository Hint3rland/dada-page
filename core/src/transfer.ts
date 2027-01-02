import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import type { Canvases } from "./canvas.ts";
import { isWorkflow, moved, parts } from "./workflow.ts";
import type { Store } from "./db.ts";
import type { Folder, Item, ItemKind, Library, Viewer } from "./library.ts";
import type { Media } from "./media.ts";
import type { Mediatheque } from "./mediatheque.ts";
import type { Sheets, Tag, TagList } from "./sheet.ts";
import { SKILL_FILE, SKILL_KIND } from "./skills.ts";
import type { Themes } from "./themes.ts";
import type { VersionStore } from "./versions.ts";
import type { Work } from "./work.ts";
import type { Actor } from "./work-routes.ts";
import { lang, tr, withLang } from "./lang/index.ts";

/**
 * Sending a project or a folder to another organisation, whole.
 *
 * Each organisation is its own install, with its own data. A project travels as one "bundle": a zip with
 * a manifest and each page in its own format (not Word or PowerPoint: the real thing, to keep editing it).
 *
 *   folders and sub-folders, with their icon and description
 *   Web pages (HTML), Decks (their data), Docs (the whole Yjs document: pages, comments, fonts),
 *   Sheets (columns, rows, views, and the lists of tags they use), Canvases (nodes and their pictures)
 *   the media the pages use (/id/media/…) and the media library's files kept in these folders (or linked
 *   from the pages), up to MEDIA_LIMIT bytes in all; past it, an original travels as its preview
 *   the project's skill, its publishing rules, its theme, its open tasks, its sets of tabs and its links
 *
 * Who may open it travels too: a private project stays private, with the people named in it who are also
 * members on the other side. What stays: agent keys, older versions, comments on Web pages and Decks (they
 * live in artifact-server). plan() says before sending what will not follow; the import says it again after.
 *
 * The receiving organisation makes everything again with new ids, then rewrites links between the pages
 * ("old id or address → new one"). An address of the first organisation that names something which travelled
 * moves to the new one (rehost). Links to things that did not travel keep pointing at the first organisation.
 *
 * The bundle is also a file people can keep (.dada) and import elsewhere, for self-hosted installs not linked
 * to the same account, or with no network between them.
 */

export const BUNDLE_FORMAT = "dada-bundle/1";
export const BUNDLE_EXT = "dada";
/**
 * Media (of the pages and of the media library) above this, in all, do not travel: page media stay where they
 * are (their addresses keep working), library originals travel as their preview. DADA_TRANSFER_MEDIA_MB changes it.
 */
export const MEDIA_LIMIT = (Number(process.env.DADA_TRANSFER_MEDIA_MB) || 600) * 1024 * 1024;

export interface BundleFolder {
  id: string;
  parent_id: string | null;
  name: string;
  icon: string | null;
  description: string | null;
  /** Open only to some people: their e-mails (bundles made before 23 Dec 2026 have neither). */
  restricted?: boolean;
  access?: string[];
}

/** A file of the media library. Its bytes are mediatheque/<id> in the zip, when `carried` is not null. */
export interface BundleLibraryMedia {
  id: string;
  folder_id: string | null;
  name: string;
  mime: string;
  bytes: number;
  taken_at: string | null;
  status: string | null;
  tags: { list: string; name: string }[];
  /** "original": the file itself; "preview": only its preview (the original is too heavy or on a Drive); null: nothing. */
  carried: "original" | "preview" | null;
  origin: { kind: string; label: string | null; path: string | null; url: string | null } | null;
}

export interface BundleItem {
  id: string;
  kind: ItemKind;
  ref: string;
  title: string;
  folder_id: string;
  url: string | null;
}

export interface BundleList {
  id: string;
  name: string;
  kind: string;
  /** The project's own list (true), or one of the team (status, contacts, tags) used by a sheet. */
  in_project: boolean;
  tags: { id: string; name: string; color: string; fields: Record<string, string>; order: number }[];
}

export interface BundleTheme {
  folder_id: string;
  /** A theme that ships with Dada ("dada", "nuit"…): only its name travels. */
  builtin?: string;
  name: string;
  description: string;
  spec: unknown;
  /** Logos and fonts, as theme-files/<name> in the zip. */
  files: string[];
}

export interface BundleManifest {
  format: typeof BUNDLE_FORMAT;
  made_at: string;
  made_by: string;
  from: { org: string; url: string };
  name: string;
  kind: "project" | "folder";
  root: string;
  folders: BundleFolder[];
  items: BundleItem[];
  sets: { folder_id: string; entries: { item_id: string; label: string }[] }[];
  links: { from: string; to: string }[];
  skill: string | null;
  rules: { publish: string; confirm: string } | null;
  themes: BundleTheme[];
  tasks: { id: string; title: string; body: string; status: string; depends_on: string[] }[];
  lists: BundleList[];
  /** People named in sheets ("u:usr_…"), by e-mail: found again by e-mail on the other side. */
  people: { ref: string; email: string }[];
  media: { id: string; name: string; mime: string; bytes: number }[];
  canvas_files: string[];
  /** What could not be read, so the other side says it. */
  skipped: { title: string; kind: string; reason: string }[];
  /** Media left where they are, over MEDIA_LIMIT. */
  media_left: number;
  /** Who may open the project or folder: open to the team, or private with the people named (by e-mail). */
  access?: { open: boolean; members: { email: string; role: string }[] };
  /** The files of the project open only for its people (see media-access.ts). */
  files_private?: boolean;
  /** The media library's files that travel. */
  library?: BundleLibraryMedia[];
  /** What stays behind, in French, said again on arrival. */
  left?: string[];
}

/** What a transfer will carry and what it will not, before anything is sent. */
export interface TransferPlan {
  name: string;
  kind: "project" | "folder";
  private: boolean;
  counts: Record<string, number>;
  library: { files: number; bytes: number; heavy: number; on_drive: number };
  limit_bytes: number;
  /** In French, for people. */
  travels: string[];
  stays: string[];
}

export interface Bundle {
  manifest: BundleManifest;
  /** Paths in the zip → bytes. manifest.json is added by pack(). */
  files: Record<string, Uint8Array>;
}

/** Content kept outside core, read for the person (the connector). */
export interface TransferSource {
  page(a: Actor, ref: string): Promise<{ html: string } | null>;
  deck(a: Actor, ref: string): Promise<{ deck: unknown } | null>;
  /** The whole document as Write keeps it (base64 of the Yjs state). */
  writeState(a: Actor, ref: string): Promise<{ title: string; state: string } | null>;
  /** Only the text, when the state cannot be read. */
  writeMarkdown(a: Actor, ref: string): Promise<{ title: string; markdown: string } | null>;
}

/** Content made outside core, for the person (the connector). */
export interface TransferSink {
  page(a: Actor, input: { title: string; html: string; pageId?: string }): Promise<{ ref: string; url: string; title: string }>;
  deck(a: Actor, input: { deck: unknown; pageId?: string }): Promise<{ ref: string; url: string; title: string }>;
  /** Write's packing: see write/server/transfer.ts. */
  write(a: Actor, input: { id: string; title: string; state?: Uint8Array; markdown?: string; replace: Record<string, string>; rehost?: { from: string; to: string; ids: string[] } }): Promise<{ ref: string; url: string; title: string }>;
}

export interface TransferDeps {
  library: Library;
  store: Store;
  sheets: Sheets;
  canvases: Canvases;
  versions: VersionStore;
  work: Work;
  themes: Themes;
  media: Media;
  mediatheque?: Mediatheque;
  publicUrl: string;
  source?: TransferSource;
  sink?: TransferSink;
}

export interface ImportResult {
  project_id: string;
  folder_id: string;
  name: string;
  url: string;
  counts: Record<string, number>;
  /** In French, for people: what did not come, and why. */
  notes: string[];
}

export class TransferError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const viewerOf = (a: Actor): Viewer => ({ userId: a.user.id, workspaceId: a.workspaceId, role: a.role });
const sheetActor = (a: Actor) => ({ userId: a.user.id, userName: a.user.name || a.user.email, workspaceId: a.workspaceId, agent: a.agent?.name ?? null });
const MEDIA_RE = /\/id\/media\/(med_[a-f0-9]{32})(?:~[\w.-]+)?\/([^"'\s)<>?#\\]+)/g;
const LIBRARY_RE = /\/id\/mediatheque\/m\/(mit_[a-f0-9]{20})/g;
const ALWAYS_STAYS = () => tr("Les anciennes versions, les commentaires des pages Web et des decks, et les clés d'agents.");
export const sizeFr = (bytes: number): string =>
  bytes >= 1024 ** 3 ? tr`${(bytes / 1024 ** 3).toFixed(1).replace(".", lang() === "fr" ? "," : ".")} Go` : tr`${Math.max(1, Math.round(bytes / 1024 ** 2))} Mo`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n > 1 ? many : one}`;
const CANVAS_FILE_RE = /\/id\/canvas-files\/([a-f0-9]{16,64})\.[a-z0-9]+/g;
const THEME_FILE_RE = /\/id\/theme-files\/([a-f0-9]{40}\.(?:svg|png|jpg|webp|woff2))/g;
const KIND_FR: Record<string, string> = { page: "page Web", deck: "deck", write: "doc", sheet: "sheet", board: "canvas" };
const kindName = (kind: string): string => tr(KIND_FR[kind] ?? kind);

/** Replaces every key of `map` found in `s` by its value. Longest keys first, so an address wins over the id inside it. */
export function replaceAll(s: string, map: Map<string, string>): string {
  if (!s || map.size === 0) return s;
  let out = s;
  for (const [from, to] of [...map].sort((a, b) => b[0].length - a[0].length)) {
    if (from && from !== to && out.includes(from)) out = out.split(from).join(to);
  }
  return out;
}

/**
 * After the ids were replaced: an address of the first organisation (`from`) that now names something which
 * travelled (one of its new ids is in it) moves to this organisation (`to`). "https://a.example/review?doc=write%3A<old>"
 * became "https://a.example/review?doc=write%3A<new>" with the ids; this makes it "https://b.example/review?…".
 * Addresses of things that stayed keep their host, so they still open over there.
 */
export function rehost(s: string, from: string, to: string, ids: Set<string>): string {
  if (!s || !from || from === to || ids.size === 0 || !s.includes(from)) return s;
  // A plain scan, no regular expression built from the address.
  let out = "";
  let at = 0;
  for (let i = s.indexOf(from); i !== -1; i = s.indexOf(from, at)) {
    let j = i + from.length;
    while (j < s.length && !/[\s"'<>()\\]/.test(s[j]!)) j++;
    const path = s.slice(i + from.length, j);
    out += s.slice(at, i);
    let moved = false;
    if (path.startsWith("/")) {
      let plain = path.replace(/&amp;/g, "&");
      try {
        plain = decodeURIComponent(plain);
      } catch {
        /* keep it */
      }
      moved = plain.split(/[^A-Za-z0-9_-]+/).some((t) => t.length >= 8 && ids.has(t));
    }
    out += (moved ? to : from) + path;
    at = j;
  }
  return out + s.slice(at);
}

/** The new ids of an "old → new" map (its values that are ids, not addresses). */
export function newIds(map: Map<string, string>): Set<string> {
  const out = new Set<string>();
  for (const v of map.values()) if (/^[A-Za-z0-9_-]{8,}$/.test(v)) out.add(v);
  return out;
}

/** A page's address in the library, without the version it was made at: it opens the latest one. */
export function stableUrl(url: string): string {
  if (!url.includes("version=")) return url;
  try {
    const u = new URL(url, "https://x.invalid");
    u.searchParams.delete("version");
    return url.startsWith("/") ? `${u.pathname}${u.search}${u.hash}` : u.toString();
  } catch {
    return url;
  }
}

/** Deep copy of a JSON value with every string rewritten. */
export function replaceInJson<T>(value: T, map: Map<string, string>): T {
  return JSON.parse(replaceAll(JSON.stringify(value), map)) as T;
}

export function packBundle(b: Bundle): Uint8Array {
  // Pictures and videos are already compressed: stored as they are, which spares time and memory.
  const files: Record<string, Uint8Array | [Uint8Array, { level: 0 }]> = {};
  for (const [name, bytes] of Object.entries(b.files)) files[name] = name.startsWith("media/") || name.startsWith("mediatheque/") ? [bytes, { level: 0 }] : bytes;
  return zipSync({ "manifest.json": strToU8(JSON.stringify(b.manifest, null, 2)), ...files }, { level: 6, mtime: new Date() });
}

export function unpackBundle(zip: Uint8Array): Bundle {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(zip);
  } catch {
    throw new TransferError(400, tr("Ce fichier n'est pas un projet Dada Page (.dada)."));
  }
  const raw = files["manifest.json"];
  if (!raw) throw new TransferError(400, tr("Ce fichier n'est pas un projet Dada Page (.dada) : il n'a pas de sommaire."));
  let manifest: BundleManifest;
  try {
    manifest = JSON.parse(strFromU8(raw)) as BundleManifest;
  } catch {
    throw new TransferError(400, tr("Le sommaire du fichier est illisible."));
  }
  if (manifest.format !== BUNDLE_FORMAT) throw new TransferError(400, tr`Ce fichier vient d'une version de Dada Page que celle-ci ne lit pas (${String(manifest.format)}).`);
  delete files["manifest.json"];
  return { manifest, files };
}

export class Transfers {
  constructor(private readonly d: TransferDeps) {}

  // ======================= sending side: one bundle =======================

  /** Who may send a project or folder away: whoever may change the project's settings (owners, admins, its leads). */
  canSend(a: Actor, folder: Folder): boolean {
    return this.d.library.allowed(viewerOf(a), folder.id, "settings");
  }

  async build(a: Actor, folderId: string, from: { org: string }): Promise<Bundle> {
    const { library } = this.d;
    const viewer = viewerOf(a);
    const root = library.folder(folderId);
    if (!root || root.workspace_id !== a.workspaceId || !library.canSeeFolder(viewer, root.id)) throw new TransferError(404, tr("Projet introuvable, ou vous n'y avez pas accès."));
    if (!this.canSend(a, root)) throw new TransferError(403, tr("Seuls les propriétaires, les admins et les responsables du projet peuvent l'envoyer ailleurs."));

    const tree = library.tree(viewer);
    const children = new Map<string, Folder[]>();
    for (const f of tree.folders) if (f.parent_id) children.set(f.parent_id, [...(children.get(f.parent_id) ?? []), f]);
    const folders: Folder[] = [];
    const walk = (f: Folder) => {
      folders.push(f);
      for (const c of children.get(f.id) ?? []) walk(c);
    };
    walk(root);
    const inside = new Set(folders.map((f) => f.id));
    const items = tree.items.filter((i) => i.folder_id && inside.has(i.folder_id));

    const files: Record<string, Uint8Array> = {};
    const skipped: BundleManifest["skipped"] = [];
    const texts: string[] = [];
    const kept: BundleItem[] = [];
    const listIds = new Set<string>();

    for (const item of items) {
      try {
        const data = await this.readItem(a, item, files, listIds);
        texts.push(data);
        kept.push({ id: item.id, kind: item.kind, ref: item.ref, title: item.title, folder_id: item.folder_id!, url: item.url });
      } catch (error) {
        skipped.push({ title: item.title, kind: item.kind, reason: error instanceof Error ? error.message : String(error) });
      }
    }

    // Media the pages use: copied, up to the limit.
    const media: BundleManifest["media"] = [];
    let mediaBytes = 0;
    let mediaLeft = 0;
    const seenMedia = new Set<string>();
    for (const text of texts) {
      for (const m of text.matchAll(MEDIA_RE)) {
        const [, id, rawName] = m;
        if (seenMedia.has(id!)) continue;
        seenMedia.add(id!);
        let name = rawName!;
        try {
          name = decodeURIComponent(rawName!);
        } catch {
          /* keep it */
        }
        const f = this.d.media.file(id!, name);
        if (!f || !this.d.media.inTeam(viewer.workspaceId, id!) || this.d.mediatheque?.mayTake(viewer, id!) === false) continue;
        if (mediaBytes + f.bytes > MEDIA_LIMIT) {
          mediaLeft++;
          continue;
        }
        files[`media/${id}`] = new Uint8Array(readFileSync(f.path));
        media.push({ id: id!, name: f.name, mime: f.mime, bytes: f.bytes });
        mediaBytes += f.bytes;
      }
    }

    // The media library's files in these folders, and those the pages link to: what is left of the budget.
    const left: string[] = [];
    const libraryMedia = this.libraryMedia(a, inside, texts, MEDIA_LIMIT - mediaBytes, files, left);
    if (mediaLeft) left.push(tr`${plural(mediaLeft, tr("média des pages"), tr("médias des pages"))} au-delà de la limite de ${sizeFr(MEDIA_LIMIT)} par envoi : ils restent lus depuis l'organisation de départ.`);

    // Canvas pictures (kept by content hash).
    const canvasFiles = new Set<string>();
    for (const text of texts) for (const m of text.matchAll(CANVAS_FILE_RE)) canvasFiles.add(m[1]!);
    for (const hash of canvasFiles) {
      const f = this.d.canvases.file(a.workspaceId, hash);
      if (f) files[`canvas-files/${hash}`] = strToU8(JSON.stringify({ contentType: f.contentType, data: Buffer.from(f.bytes).toString("base64") }));
      else canvasFiles.delete(hash);
    }

    // Lists of tags the sheets use, and the people they name.
    const guest = a.role === "guest";
    const lists: BundleList[] = [];
    for (const id of listIds) {
      const list = this.d.sheets.list(a.workspaceId, id);
      if (!list) continue;
      const tags = this.d.sheets.lists(a.workspaceId, [list.folder_id ?? ""]).tags.filter((t: Tag) => t.list_id === id && !t.deleted);
      lists.push({
        id,
        name: list.name,
        kind: list.kind,
        in_project: !!list.folder_id && inside.has(list.folder_id),
        // A guest takes along the contacts named in the project, not the team's address book.
        tags: tags.filter((t) => !guest || list.kind !== "contacts" || texts.some((x) => x.includes(`"t:${t.id}"`))).map((t) => ({ id: t.id, name: t.name, color: t.color, fields: guest && list.kind === "contacts" ? {} : (t.fields ?? {}), order: t.order })),
      });
    }
    const people: BundleManifest["people"] = [];
    const seenPeople = new Set<string>();
    for (const text of texts) {
      for (const m of text.matchAll(/"u:(usr_[A-Za-z0-9_-]+)"/g)) {
        if (seenPeople.has(m[1]!)) continue;
        seenPeople.add(m[1]!);
        const u = this.d.store.userById(m[1]!);
        if (u) people.push({ ref: `u:${u.id}`, email: u.email });
      }
    }

    // The project's way of working: skill, rules, theme, open tasks.
    const project = root.parent_id ? null : root;
    const skill = project ? await this.d.versions.readAt(a.workspaceId, SKILL_KIND, project.id, SKILL_FILE, "main").catch(() => null) : null;
    const rules = project ? this.d.work.rules(project.id) : null;
    const tasks = project
      ? this.d.work
          .tasks(project.id)
          .filter((t) => t.status !== "done")
          .map((t) => ({ id: t.id, title: t.title, body: t.body, status: t.status, depends_on: this.d.work.deps(t) }))
      : [];
    const themes: BundleTheme[] = [];
    const assigned = this.d.themes.assignments(viewer).folders.filter((x) => inside.has(x.folder_id));
    for (const { folder_id, theme_id } of assigned) {
      try {
        const t = this.d.themes.get(viewer, theme_id);
        if (t.status === "builtin") {
          themes.push({ folder_id, builtin: t.id, name: t.name, description: t.description, spec: null, files: [] });
          continue;
        }
        const names = [...JSON.stringify(t.spec).matchAll(THEME_FILE_RE)].map((m) => m[1]!);
        for (const n of names) {
          const f = this.d.themes.file(n);
          if (f) files[`theme-files/${n}`] = f.data;
        }
        themes.push({ folder_id, name: t.name, description: t.description, spec: t.spec, files: names.filter((n) => files[`theme-files/${n}`]) });
      } catch {
        /* a theme deleted meanwhile: nothing to carry */
      }
    }

    // Sets of tabs and links between pages, inside what travels.
    const keptIds = new Set([...kept.map((i) => i.id), ...inside]);
    const sets: BundleManifest["sets"] = [];
    for (const f of folders) {
      const row = library.db.prepare("SELECT entries FROM lib_sets WHERE folder_id = ?").get(f.id) as { entries: string } | undefined;
      if (!row) continue;
      try {
        const entries = (JSON.parse(row.entries) as { item_id: string; label?: string }[]).filter((e) => keptIds.has(e.item_id)).map((e) => ({ item_id: e.item_id, label: e.label ?? "" }));
        if (entries.length) sets.push({ folder_id: f.id, entries });
      } catch {
        /* a broken set: skip it */
      }
    }
    const links = (library.db.prepare("SELECT from_id, to_id FROM lib_links WHERE workspace_id = ?").all(a.workspaceId) as { from_id: string; to_id: string }[])
      .filter((l) => keptIds.has(l.from_id) && keptIds.has(l.to_id))
      .map((l) => ({ from: l.from_id, to: l.to_id }));

    const manifest: BundleManifest = {
      format: BUNDLE_FORMAT,
      made_at: new Date().toISOString(),
      made_by: a.user.name || a.user.email,
      from: { org: from.org, url: this.d.publicUrl },
      name: root.name,
      kind: root.parent_id ? "folder" : "project",
      root: root.id,
      ...(library.access.filesPrivate(library.projectIdOf(root.id)!) ? { files_private: true } : {}),
      folders: folders.map((f) => ({
        id: f.id,
        parent_id: f.id === root.id ? null : f.parent_id,
        name: f.name,
        icon: f.icon,
        description: f.description,
        ...(f.restricted && f.id !== root.id ? { restricted: true, access: this.emails(library.accessOf(f.id)) } : {}),
      })),
      items: kept,
      sets,
      links,
      skill: skill?.trim() ? skill : null,
      rules: rules ? { publish: rules.publish, confirm: rules.confirm } : null,
      themes,
      tasks,
      lists,
      people,
      media,
      canvas_files: [...canvasFiles],
      skipped,
      media_left: mediaLeft,
      access: this.accessOf(root),
      library: libraryMedia,
      left,
    };
    return { manifest, files };
  }

  /** E-mails of people, by user id (people no longer found are left out). */
  private emails(userIds: string[]): string[] {
    return userIds.map((id) => this.d.store.userById(id)?.email).filter((e): e is string => !!e);
  }

  /**
   * Who may open what travels. A project closed to the team, or a folder inside a restricted folder, is private;
   * its people are named by e-mail (the other team finds them again by e-mail).
   */
  private accessOf(root: Folder): NonNullable<BundleManifest["access"]> {
    const { library } = this.d;
    const path = library.pathOf(root.id);
    const project = path[0] ?? root;
    const restricted = path.filter((f) => f.restricted);
    const open = library.access.isOpen(project) && restricted.length === 0;
    const members = new Map<string, string>();
    for (const m of library.access.members(project.id)) {
      const email = this.d.store.userById(m.user_id)?.email;
      if (email) members.set(email, m.role);
    }
    for (const f of restricted) for (const email of this.emails(library.accessOf(f.id))) if (!members.has(email)) members.set(email, "");
    return { open, members: [...members].map(([email, role]) => ({ email, role })) };
  }

  /** The media library's rows that travel with these folders (not those found in pages: the pages bring them back). */
  private libraryRows(workspaceId: string, inside: Set<string>, texts: string[]): { id: string; folder_id: string | null; bytes: number; original_file: string | null; source_file: string | null; preview_file: string | null; created_at: string }[] {
    const mt = this.d.mediatheque;
    if (!mt) return [];
    const linked = new Set<string>();
    for (const text of texts) for (const m of text.matchAll(LIBRARY_RE)) linked.add(m[1]!);
    const rows = mt.db
      .prepare(
        "SELECT id, folder_id, bytes, original_file, source_file, preview_file, source_kind, ignored, created_at FROM mediatheque_items WHERE workspace_id = ? AND deleted = 0 ORDER BY created_at",
      )
      .all(workspaceId) as { id: string; folder_id: string | null; bytes: number; original_file: string | null; source_file: string | null; preview_file: string | null; source_kind: string; ignored: number; created_at: string }[];
    return rows.filter((r) => !r.ignored && (linked.has(r.id) || (r.folder_id !== null && inside.has(r.folder_id) && r.source_kind !== "page")));
  }

  private libraryMedia(a: Actor, inside: Set<string>, texts: string[], budget: number, files: Record<string, Uint8Array>, left: string[]): BundleLibraryMedia[] {
    const mt = this.d.mediatheque;
    if (!mt) return [];
    const viewer = viewerOf(a);
    const out: BundleLibraryMedia[] = [];
    let heavy = 0;
    let heavyBytes = 0;
    let onDrive = 0;
    let lost = 0;
    for (const row of this.libraryRows(a.workspaceId, inside, texts)) {
      let item;
      try {
        item = mt.get(viewer, row.id);
      } catch {
        continue; // not visible to this person
      }
      const original = row.original_file ?? row.source_file;
      const originalPath = original ? this.d.media.localPath(a.workspaceId, original) : null;
      const previewPath = row.preview_file ? this.d.media.localPath(a.workspaceId, row.preview_file) : null;
      let carried: BundleLibraryMedia["carried"] = null;
      let path: string | null = null;
      if (originalPath && statSync(originalPath).size <= budget) {
        carried = "original";
        path = originalPath;
      } else {
        if (originalPath) {
          heavy++;
          heavyBytes += row.bytes;
        } else onDrive++;
        if (previewPath && statSync(previewPath).size <= budget) {
          carried = "preview";
          path = previewPath;
        } else if (!originalPath) lost++;
      }
      if (path) {
        const bytes = new Uint8Array(readFileSync(path));
        files[`mediatheque/${row.id}`] = bytes;
        budget -= bytes.length;
      }
      out.push({
        id: row.id,
        folder_id: row.folder_id && inside.has(row.folder_id) ? row.folder_id : null,
        name: item.name,
        mime: carried === "preview" ? "image/jpeg" : item.mime,
        bytes: item.bytes,
        taken_at: item.taken_at,
        status: item.status?.name ?? null,
        tags: item.tags.map((t) => ({ list: t.list, name: t.name })),
        carried,
        origin: item.original.where === "here" ? null : { kind: item.original.where, label: item.original.label, path: item.original.path, url: item.original.url },
      });
    }
    if (heavy) left.push(tr`${plural(heavy, tr("original"), tr("originaux"))} de la médiathèque (${sizeFr(heavyBytes)}) au-delà de la limite de ${sizeFr(MEDIA_LIMIT)} par envoi : seul leur aperçu est parti, les originaux restent dans l'organisation de départ.`);
    if (onDrive) left.push(tr`${plural(onDrive, tr("original"), tr("originaux"))} de la médiathèque ${onDrive > 1 ? tr("sont") : tr("est")} rangé${onDrive > 1 ? "s" : ""} ailleurs (un Drive, un disque) : seul l'aperçu et le lien vers l'original sont partis.`);
    if (lost) left.push(tr`${plural(lost, tr("média"), tr("médias"))} de la médiathèque sans fichier ici ni aperçu : seule leur fiche est partie.`);
    return out;
  }

  /** What a transfer will carry, and what it will not: read before sending, without reading the pages. */
  plan(a: Actor, folderId: string): TransferPlan {
    const { library } = this.d;
    const viewer = viewerOf(a);
    const root = library.folder(folderId);
    if (!root || root.workspace_id !== a.workspaceId || !library.canSeeFolder(viewer, root.id)) throw new TransferError(404, tr("Projet introuvable, ou vous n'y avez pas accès."));
    const tree = library.tree(viewer);
    const children = new Map<string, Folder[]>();
    for (const f of tree.folders) if (f.parent_id) children.set(f.parent_id, [...(children.get(f.parent_id) ?? []), f]);
    const inside = new Set<string>();
    const walk = (f: Folder) => {
      inside.add(f.id);
      for (const c of children.get(f.id) ?? []) walk(c);
    };
    walk(root);
    const counts: Record<string, number> = { folders: inside.size - 1, page: 0, deck: 0, write: 0, sheet: 0, board: 0 };
    for (const i of tree.items) if (i.folder_id && inside.has(i.folder_id)) counts[i.kind] = (counts[i.kind] ?? 0) + 1;
    const access = this.accessOf(root);
    let budget = MEDIA_LIMIT;
    let files = 0;
    let bytes = 0;
    let heavy = 0;
    let heavyBytes = 0;
    let onDrive = 0;
    for (const row of this.libraryRows(a.workspaceId, inside, [])) {
      files++;
      bytes += row.bytes;
      const original = row.original_file ?? row.source_file;
      const here = original ? this.d.media.localPath(a.workspaceId, original) : null;
      if (!here) onDrive++;
      else if (row.bytes > budget) {
        heavy++;
        heavyBytes += row.bytes;
      } else budget -= row.bytes;
    }
    const what = root.parent_id ? tr("dossier") : tr("projet");
    const parts = [
      counts.folders ? plural(counts.folders, tr("sous-dossier")) : "",
      counts.page ? plural(counts.page!, tr("page Web"), tr("pages Web")) : "",
      counts.deck ? plural(counts.deck!, "deck") : "",
      counts.write ? plural(counts.write!, "doc") : "",
      counts.sheet ? plural(counts.sheet!, "sheet") : "",
      counts.board ? plural(counts.board!, "canvas", "canvas") : "",
    ].filter(Boolean);
    const travels = [
      parts.length ? `${parts.join(", ")}.` : tr`Le ${what} est vide.`,
      files ? tr`${plural(files, tr("média"), tr("médias"))} de la médiathèque (${sizeFr(bytes)}), avec leurs tags et leur statut, et les images des pages.` : tr("Les images des pages."),
      root.parent_id ? tr("Le thème et les liens entre les pages.") : tr("Les instructions, les règles, le thème, les tâches ouvertes et les liens entre les pages."),
      access.open
        ? tr`Le ${what} est ouvert à toute l'équipe : il le sera aussi à l'arrivée.`
        : tr`Le ${what} est privé : il le restera à l'arrivée, avec les personnes nommées qui sont aussi dans l'autre organisation.`,
    ];
    const stays = [ALWAYS_STAYS()];
    if (heavy) stays.push(tr`${plural(heavy, tr("original"), tr("originaux"))} de la médiathèque (${sizeFr(heavyBytes)}) dépassent la limite de ${sizeFr(MEDIA_LIMIT)} par envoi : seul leur aperçu partira. Pour tout emporter, envoyez plutôt les sous-dossiers un par un.`);
    if (onDrive) stays.push(tr`${plural(onDrive, tr("original"), tr("originaux"))} de la médiathèque ${onDrive > 1 ? "sont rangés" : "est rangé"} ailleurs (un Drive, un disque) : seul l'aperçu et le lien vers l'original partiront.`);
    if (budget < MEDIA_LIMIT * 0.1) stays.push(tr("Les images des pages comptent aussi dans la limite : celles qui ne tiendront plus resteront lues depuis cette organisation."));
    return { name: root.name, kind: root.parent_id ? "folder" : "project", private: !access.open, counts, library: { files, bytes, heavy, on_drive: onDrive }, limit_bytes: MEDIA_LIMIT, travels, stays };
  }

  /** Reads one item into the bundle. Returns its text, to look for media and people. */
  private async readItem(a: Actor, item: Item, files: Record<string, Uint8Array>, listIds: Set<string>): Promise<string> {
    const { source, versions } = this.d;
    const put = (data: unknown) => {
      const text = JSON.stringify(data);
      files[`items/${item.id}.json`] = strToU8(text);
      return text;
    };
    switch (item.kind) {
      case "page": {
        const live = await source?.page(a, item.ref).catch(() => null);
        const html = live?.html ?? (await versions.readAt(a.workspaceId, "page", item.ref, "index.html", "main").catch(() => null));
        if (!html) throw new Error(tr("la page n'a pas pu être lue"));
        return put({ html });
      }
      case "deck": {
        const live = await source?.deck(a, item.ref).catch(() => null);
        let deck = live?.deck;
        if (!deck) {
          const saved = await versions.readAt(a.workspaceId, "deck", item.ref, "deck.json", "main").catch(() => null);
          if (saved) deck = JSON.parse(saved);
        }
        if (!deck) throw new Error(tr("le deck n'a pas pu être lu"));
        return put({ deck });
      }
      case "write": {
        const state = await source?.writeState(a, item.ref).catch(() => null);
        if (state?.state) {
          files[`items/${item.id}.ydoc`] = new Uint8Array(Buffer.from(state.state, "base64"));
          // The text too: media and people are found in it, and it is the way back if the state cannot be used.
          const md = await source?.writeMarkdown(a, item.ref).catch(() => null);
          return put({ title: state.title, markdown: md?.markdown ?? "" });
        }
        const md = (await source?.writeMarkdown(a, item.ref).catch(() => null)) ?? null;
        const saved = md ?? (await versions.readAt(a.workspaceId, "write", item.ref, "doc.md", "main").then((m) => (m ? { title: item.title, markdown: m } : null)).catch(() => null));
        if (!saved) throw new Error(tr("le doc n'a pas pu être lu"));
        return put({ title: saved.title, markdown: saved.markdown });
      }
      case "sheet": {
        const { sheet, items } = this.d.sheets.read({ workspaceId: a.workspaceId }, item.ref);
        const clean = items.filter((x) => !x.deleted).map(({ seq: _s, updated_by: _u, updated_at: _t, ...rest }) => rest);
        for (const c of clean) if (c.type === "column" && typeof c.list === "string") listIds.add(c.list);
        return put({ title: sheet.title, items: clean });
      }
      case "board": {
        const { canvas, nodes } = this.d.canvases.read({ workspaceId: a.workspaceId }, item.ref);
        const clean = nodes.filter((x) => !x.deleted).map(({ seq: _s, updated_by: _u, updated_at: _t, ...rest }) => rest);
        return put({ title: canvas.title, nodes: clean });
      }
    }
    throw new Error(tr("type inconnu"));
  }

  // ======================= receiving side =======================

  /** Who may receive: anyone who may start a project here (not a guest), or edit the chosen folder. */
  canReceive(a: Actor, parentId: string | null): boolean {
    if (parentId) return this.d.library.allowed(viewerOf(a), parentId, "edit");
    return a.role !== "guest";
  }

  /** Makes the bundle again in this organisation. `parentId` null: a new project. */
  async import(a: Actor, bundle: Bundle, opts: { parentId?: string | null } = {}): Promise<ImportResult> {
    const { library, sink } = this.d;
    const { manifest: m, files } = bundle;
    const viewer = viewerOf(a);
    const parentId = opts.parentId || null;
    if (parentId && !library.canSeeFolder(viewer, parentId)) throw new TransferError(404, tr("Dossier d'arrivée introuvable."));
    if (!this.canReceive(a, parentId)) throw new TransferError(403, tr("Votre rôle ne permet pas d'ajouter un projet ici."));
    const notes: string[] = [];
    const counts: Record<string, number> = { folders: 0, page: 0, deck: 0, write: 0, sheet: 0, board: 0, media: 0, tasks: 0 };
    const map = new Map<string, string>();
    const here = this.d.publicUrl;
    const there = m.from.url.replace(/\/+$/, "");

    // 1. Folders: the root gets a name that is free here ("Nom (2)"), never merged into an existing one.
    const folderMap = new Map<string, string>();
    const rootSrc = m.folders.find((f) => f.id === m.root);
    if (!rootSrc) throw new TransferError(400, tr("Le fichier ne contient pas son dossier de départ."));
    const taken = new Set(library.allFolders(a.workspaceId).filter((f) => f.parent_id === parentId).map((f) => f.name.toLowerCase()));
    let rootName = rootSrc.name;
    for (let n = 2; taken.has(rootName.toLowerCase()); n++) rootName = `${rootSrc.name} (${n})`;
    const order: BundleFolder[] = [];
    const byParent = new Map<string | null, BundleFolder[]>();
    for (const f of m.folders) byParent.set(f.parent_id, [...(byParent.get(f.parent_id) ?? []), f]);
    const walk = (f: BundleFolder) => {
      order.push(f);
      for (const c of byParent.get(f.id) ?? []) walk(c);
    };
    walk(rootSrc);
    for (const f of order) {
      const made = library.createFolder(viewer, {
        name: f.id === rootSrc.id ? rootName : f.name,
        parentId: f.id === rootSrc.id ? parentId : folderMap.get(f.parent_id!)!,
        icon: f.icon,
        description: f.description,
      });
      folderMap.set(f.id, made.id);
      map.set(f.id, made.id);
      map.set(`${there}/id/library/go/${f.id}`, `${here}/id/library/go/${made.id}`);
      counts.folders!++;
    }
    const newRoot = library.folder(folderMap.get(rootSrc.id)!)!;
    const projectId = library.pathOf(newRoot.id)[0]!.id;
    this.keepPrivate(a, m, folderMap, newRoot, notes);
    if (m.files_private && !library.access.filesPrivate(projectId)) {
      if (!newRoot.parent_id) library.access.setFilesPrivate(projectId, true);
      else notes.push(tr("Attention : les fichiers étaient privés au départ. Ici, ils suivent le réglage du projet d'arrivée et s'ouvrent avec leur lien."));
    }

    // 2. Media and canvas pictures: stored here first, so the pages point at them.
    for (const md of m.media) {
      const bytes = files[`media/${md.id}`];
      if (!bytes) continue;
      try {
        const made = await this.d.media.put(viewer, { name: md.name, mime: md.mime, bytes });
        const oldPath = `/id/media/${md.id}/${encodeURIComponent(md.name)}`;
        const newPath = new URL(made.url).pathname;
        map.set(`${there}${oldPath}`, made.url);
        map.set(`${there}/id/media/${md.id}/${md.name}`, made.url);
        map.set(oldPath, newPath);
        map.set(`/id/media/${md.id}/${md.name}`, newPath);
        map.set(md.id, newPath.split("/")[3]!);
        counts.media!++;
      } catch (error) {
        notes.push(tr`Le média « ${md.name} » n'a pas été copié (${error instanceof Error ? error.message : error}) : il reste lu depuis l'organisation de départ.`);
      }
    }
    // Bundles made before 23 Dec 2026 say it only by a count.
    if (m.media_left && !m.left) notes.push(tr`${m.media_left} média${m.media_left > 1 ? "s" : ""} trop lourd${m.media_left > 1 ? "s" : ""} pour le voyage : ${m.media_left > 1 ? "ils restent lus" : "il reste lu"} depuis l'organisation de départ.`);
    await this.importLibrary(a, m, files, folderMap, newRoot.id, map, counts, notes);
    for (const hash of m.canvas_files) {
      const raw = files[`canvas-files/${hash}`];
      if (!raw) continue;
      try {
        const f = JSON.parse(strFromU8(raw)) as { contentType: string; data: string };
        this.d.canvases.addFile({ workspaceId: a.workspaceId }, f.contentType, new Uint8Array(Buffer.from(f.data, "base64")));
      } catch {
        /* the picture stays missing; the canvas still opens */
      }
    }

    // 3. Lists of tags and people of the sheets.
    const actor = sheetActor(a);
    for (const list of m.lists) {
      let target: TagList | null = null;
      if (!list.in_project && list.kind === "status") target = this.d.sheets.statusList(actor);
      else if (!list.in_project && list.kind === "contacts") target = this.d.sheets.contactsList(actor);
      if (!target) target = this.d.sheets.createList(actor, { name: list.name, kind: list.kind, folder_id: list.in_project ? projectId : null });
      map.set(list.id, target.id);
      const existing = this.d.sheets.lists(a.workspaceId, [target.folder_id ?? ""]).tags.filter((t: Tag) => t.list_id === target!.id);
      for (const tag of list.tags) {
        const same = existing.find((t: Tag) => t.name.toLowerCase() === tag.name.toLowerCase());
        const made = same ?? this.d.sheets.saveTag(actor, target.id, { name: tag.name, color: tag.color, fields: tag.fields });
        map.set(tag.id, made.id);
      }
    }
    let unknownPeople = 0;
    for (const p of m.people) {
      const u = this.d.store.userByEmail(p.email);
      const member = u ? this.d.store.membership(a.workspaceId, u.id) : null;
      if (u && member) map.set(`"${p.ref}"`, `"u:${u.id}"`);
      else unknownPeople++;
    }
    if (unknownPeople) notes.push(tr`${unknownPeople} personne${unknownPeople > 1 ? "s" : ""} citée${unknownPeople > 1 ? "s" : ""} dans les sheets ne ${unknownPeople > 1 ? tr("sont") : tr("est")} pas dans cette équipe : leur nom n'apparaît plus.`);

    // 4. Ids known before anything is made: Docs (chosen here), Sheets and Canvases (made empty).
    const made = new Map<string, { ref: string; url: string; title: string }>();
    for (const it of m.items) {
      if (it.kind === "write") {
        const id = randomUUID().slice(0, 13);
        made.set(it.id, { ref: id, url: `${here}/id/write/d/${id}`, title: it.title });
      } else if (it.kind === "sheet") {
        const s = this.d.sheets.create(actor, { title: it.title, columns: [{ name: tr("Nom"), kind: "text" }] });
        made.set(it.id, { ref: s.sheet.id, url: `/id/sheet/${s.sheet.id}`, title: s.sheet.title });
      } else if (it.kind === "board") {
        const c = this.d.canvases.create(actor, { title: it.title, workflow: isWorkflow(it.ref) });
        made.set(it.id, { ref: c.canvas.id, url: `/id/canvas/${c.canvas.id}`, title: c.canvas.title });
      }
    }
    // Pages and decks get their id from artifact-server: made now as they are, their links fixed below.
    const needsFix: BundleItem[] = [];
    for (const it of m.items) {
      if (it.kind !== "page" && it.kind !== "deck") continue;
      if (!sink) {
        notes.push(tr`« ${it.title} » (${kindName(it.kind)}) n'a pas été recréé : les pages ne sont pas branchées sur ce serveur.`);
        continue;
      }
      try {
        const data = JSON.parse(strFromU8(files[`items/${it.id}.json`]!)) as { html?: string; deck?: unknown };
        const r = it.kind === "page" ? await sink.page(a, { title: it.title, html: replaceAll(data.html ?? "", map) }) : await sink.deck(a, { deck: replaceInJson(data.deck, map) });
        made.set(it.id, r);
        needsFix.push(it);
      } catch (error) {
        notes.push(tr`« ${it.title} » (${kindName(it.kind)}) n'a pas été recréé : ${error instanceof Error ? error.message : error}.`);
      }
    }

    // 5. Library items, then every "old → new" pair.
    const itemMap = new Map<string, string>();
    for (const it of m.items) {
      const r = made.get(it.id);
      if (!r) continue;
      const url = it.kind === "page" || it.kind === "deck" ? stableUrl(r.url) : r.url;
      const item = library.upsertItem(viewer, { kind: it.kind, ref: r.ref, title: it.title, url, folderId: folderMap.get(it.folder_id) ?? newRoot.id });
      itemMap.set(it.id, item.id);
      map.set(it.id, item.id);
      map.set(`${there}/id/library/go/${it.id}`, `${here}/id/library/go/${item.id}`);
      map.set(it.ref, r.ref);
      if (it.url && r.url && it.url !== r.url) map.set(it.url, r.url);
      const abs = (u: string) => (u.startsWith("/") ? `${there}${u}` : u);
      const absNew = (u: string) => (u.startsWith("/") ? `${here}${u}` : u);
      for (const p of ["/id/sheet/", "/id/canvas/", "/id/write/d/", "/id/deck/"]) map.set(abs(`${p}${it.ref}`), absNew(`${p}${r.ref}`));
    }

    // 6. The rest, links rewritten: ids first, then the addresses of the first organisation that now name something here.
    const ids = newIds(map);
    const rw = (text: string) => rehost(replaceAll(text, map), there, here, ids);
    const rwJson = <T>(value: T): T => JSON.parse(rw(JSON.stringify(value))) as T;
    for (const it of m.items) {
      const r = made.get(it.id);
      if (!r) continue;
      try {
        const data = JSON.parse(strFromU8(files[`items/${it.id}.json`]!)) as Record<string, unknown>;
        if (it.kind === "write") {
          if (!sink) throw new Error(tr("les docs ne sont pas branchés sur ce serveur"));
          const state = files[`items/${it.id}.ydoc`];
          await sink.write(a, {
            id: r.ref,
            title: it.title,
            state,
            markdown: state ? undefined : String(data.markdown ?? ""),
            replace: Object.fromEntries(map),
            rehost: { from: there, to: here, ids: [...ids] },
          });
          if (!state) notes.push(tr`« ${it.title} » (doc) est arrivé en texte seul : ses commentaires sont restés dans l'organisation de départ.`);
        } else if (it.kind === "sheet") {
          const items = rwJson(data.items as { id: string; type: string }[]);
          const current = this.d.sheets.read({ workspaceId: a.workspaceId }, r.ref).items;
          this.d.sheets.apply(actor, r.ref, [...current.map((x) => ({ op: "del" as const, id: x.id })), ...items.map((item) => ({ op: "put" as const, item: item as never }))], { noAutoVersion: true });
        } else if (it.kind === "board") {
          const sent = data.nodes as { id: string; type: string }[];
          const own = isWorkflow(r.ref) ? parts(sent) : sent;
          const nodes = isWorkflow(r.ref) ? moved(own, rwJson(own)) : rwJson(own);
          const current = this.d.canvases.read({ workspaceId: a.workspaceId }, r.ref).nodes;
          this.d.canvases.apply(actor, r.ref, [...current.map((x) => ({ op: "del" as const, id: x.id })), ...nodes.map((node) => ({ op: "put" as const, node: node as never }))], { noAutoVersion: true, anyCount: true });
        } else if (needsFix.includes(it)) {
          // A second version only when a link changed.
          if (it.kind === "page") {
            const before = rw(String(data.html ?? ""));
            if (before !== String(data.html ?? "")) await sink!.page(a, { title: it.title, html: before, pageId: r.ref });
          } else {
            const text = JSON.stringify(data.deck);
            const after = rw(text);
            if (after !== text) await sink!.deck(a, { deck: JSON.parse(after), pageId: r.ref });
          }
        }
        counts[it.kind] = (counts[it.kind] ?? 0) + 1;
      } catch (error) {
        notes.push(tr`« ${it.title} » (${kindName(it.kind)}) est arrivé incomplet : ${error instanceof Error ? error.message : error}.`);
        counts[it.kind] = (counts[it.kind] ?? 0) + 1;
      }
    }

    // 7. Sets of tabs and links between pages.
    for (const s of m.sets) {
      const folderId = folderMap.get(s.folder_id);
      const entries = s.entries.map((e) => ({ item_id: itemMap.get(e.item_id) ?? "", label: e.label })).filter((e) => e.item_id);
      if (folderId && entries.length) {
        try {
          library.saveSet(viewer, folderId, entries);
        } catch {
          /* a set that no longer fits: the pages are there all the same */
        }
      }
    }
    const linksFrom = new Map<string, string[]>();
    for (const l of m.links) {
      const from = map.get(l.from);
      const to = map.get(l.to);
      if (from && to) linksFrom.set(from, [...(linksFrom.get(from) ?? []), to]);
    }
    for (const [from, to] of linksFrom) {
      try {
        library.setLinks(viewer, from, to);
      } catch {
        /* best effort */
      }
    }

    // 8. The project's way of working, when a whole project travels as a new project.
    const isNewProject = newRoot.parent_id === null;
    if (m.skill && isNewProject) {
      await this.d.versions.record({
        workspaceId: a.workspaceId,
        kind: SKILL_KIND,
        ref: newRoot.id,
        file: SKILL_FILE,
        title: `Instructions · ${newRoot.name}`,
        content: rw(m.skill),
        person: a.user,
        agent: null,
      });
    } else if (m.skill) notes.push(tr("Les instructions du projet n'ont pas été reprises : le dossier est arrivé dans un autre projet, qui garde les siennes."));
    if (m.rules && isNewProject) this.d.work.setRules(newRoot.id, { publish: m.rules.publish as never, confirm: m.rules.confirm as never });
    if (m.tasks.length && isNewProject) {
      const taskMap = new Map<string, string>();
      for (const t of m.tasks) {
        const { task } = this.d.work.createTask({
          workspaceId: a.workspaceId,
          projectId: newRoot.id,
          title: t.title,
          body: rw(t.body),
          dependsOn: t.depends_on.map((d) => taskMap.get(d) ?? "").filter(Boolean),
          by: { id: a.user.id, name: a.user.name || a.user.email },
        });
        // A task "to review" or "in progress" stays so ("to do" is how a new task starts).
        if (t.status === "review" || t.status === "doing") {
          try {
            this.d.work.setStatus(task.id, t.status, { id: a.user.id, name: a.user.name || a.user.email }, tr("à l'arrivée"));
          } catch {
            /* it stays "to do" */
          }
        }
        taskMap.set(t.id, task.id);
        counts.tasks!++;
      }
    }
    for (const t of m.themes) {
      const folderId = folderMap.get(t.folder_id);
      if (!folderId) continue;
      try {
        let ref = t.builtin;
        if (!ref) {
          for (const n of t.files) {
            const bytes = files[`theme-files/${n}`];
            if (bytes) this.d.themes.addFile(viewer, { kind: n.endsWith(".woff2") ? "font" : "logo", bytes });
          }
          const spec = replaceInJson(t.spec, new Map([[`${there}/id/theme-files/`, `${here}/id/theme-files/`]]));
          let name = t.name;
          const names = new Set(this.d.themes.list(viewer).map((x) => x.name.toLowerCase()));
          for (let n = 2; names.has(name.toLowerCase()); n++) name = `${t.name} (${n})`;
          ref = this.d.themes.create(viewer, { name, description: t.description, spec }, "app").id;
        }
        if (a.role === "owner" || a.role === "admin") {
          if (!t.builtin) this.d.themes.approve(viewer, ref);
          this.d.themes.assign(viewer, folderId, ref);
        } else notes.push(tr`Le thème « ${t.name} » est arrivé en brouillon : un admin de l'équipe doit l'approuver puis le choisir pour le projet.`);
      } catch (error) {
        notes.push(tr`Le thème « ${t.name} » n'a pas été repris (${error instanceof Error ? error.message : error}).`);
      }
    }

    for (const s of m.skipped) notes.push(tr`« ${s.title} » (${kindName(s.kind)}) n'a pas pu être lu au départ : ${s.reason}.`);
    for (const line of m.left ?? []) notes.push(line);
    return { project_id: projectId, folder_id: newRoot.id, name: newRoot.name, url: `${here}/id/library/go/${newRoot.id}`, counts, notes };
  }

  /** A private project or folder stays private here, open to the people named who are members here too. */
  private keepPrivate(a: Actor, m: BundleManifest, folderMap: Map<string, string>, newRoot: Folder, notes: string[]): void {
    const { library, store } = this.d;
    const viewer = viewerOf(a);
    const memberHere = (email: string) => {
      const u = store.userByEmail(email);
      return u && store.membership(a.workspaceId, u.id) ? u : null;
    };
    const missing = new Set<string>();
    const ids = (emails: string[]) =>
      emails
        .map((e) => {
          const u = memberHere(e);
          if (!u) missing.add(e);
          return u?.id;
        })
        .filter((id): id is string => !!id);
    const what = m.kind === "folder" ? tr("dossier") : tr("projet");
    if (m.access && !m.access.open) {
      try {
        if (newRoot.parent_id === null) {
          library.access.setOpen(newRoot.id, false);
          for (const p of m.access.members) {
            const u = memberHere(p.email);
            if (!u) {
              missing.add(p.email);
              continue;
            }
            if (u.id === a.user.id) continue;
            const role = p.role && library.access.roleDef(a.workspaceId, newRoot.id, p.role) ? p.role : library.access.rolesFor(a.workspaceId, newRoot.id).teamRole;
            library.access.setMember(newRoot.id, u.id, role, a.user.id);
          }
        } else library.setAccess(viewer, newRoot.id, { restricted: true, userIds: ids(m.access.members.map((p) => p.email)) });
        notes.push(tr`Le ${what} était privé : il l'est resté ici. Seules les personnes nommées qui sont dans cette équipe y ont accès, avec les propriétaires et les admins.`);
      } catch (error) {
        notes.push(tr`Attention : le ${what} était privé, mais son accès n'a pas pu être fermé ici (${error instanceof Error ? error.message : error}). Rendez-le privé dans ses réglages avant d'inviter d'autres personnes.`);
      }
    }
    for (const f of m.folders) {
      if (!f.restricted || f.id === m.root) continue;
      const id = folderMap.get(f.id);
      if (!id) continue;
      try {
        library.setAccess(viewer, id, { restricted: true, userIds: ids(f.access ?? []) });
      } catch {
        notes.push(tr`Le dossier « ${f.name} » était réservé à quelques personnes, mais n'a pas pu l'être ici : vérifiez son accès.`);
      }
    }
    if (missing.size) notes.push(tr`${plural(missing.size, tr("personne nommée"), tr("personnes nommées"))} dans le ${what} ${missing.size > 1 ? "ne sont" : "n'est"} pas dans cette équipe : invitez-${missing.size > 1 ? "les" : "la"} pour leur rendre l'accès.`);
  }

  /** The media library's files: stored here, filed in the new folders, with their tags and status. */
  private async importLibrary(
    a: Actor,
    m: BundleManifest,
    files: Record<string, Uint8Array>,
    folderMap: Map<string, string>,
    rootId: string,
    map: Map<string, string>,
    counts: Record<string, number>,
    notes: string[],
  ): Promise<void> {
    const list = m.library ?? [];
    if (!list.length) return;
    const mt = this.d.mediatheque;
    if (!mt) {
      notes.push(tr`${plural(list.length, tr("média"), tr("médias"))} de la médiathèque n'${list.length > 1 ? "ont" : "a"} pas été repris : la médiathèque n'est pas branchée sur ce serveur.`);
      return;
    }
    const viewer = viewerOf(a);
    const actor = sheetActor(a);
    let failed = 0;
    counts.library = 0;
    for (const md of list) {
      const bytes = files[`mediatheque/${md.id}`];
      if (!bytes || !md.carried) continue; // said by the sender (m.left)
      try {
        const name = md.carried === "preview" ? tr`${md.name.replace(/\.[^.]+$/, "")} (aperçu).jpg` : md.name;
        const file = await this.d.media.put(viewer, { name, mime: md.mime, bytes });
        const input = {
          file_id: file.id,
          folder_id: (md.folder_id && folderMap.get(md.folder_id)) || rootId,
          name: md.name,
          status: md.status,
          tags: md.tags,
          taken_at: md.taken_at,
          keep_original: md.carried === "original",
          ...(md.origin ? { origin: md.origin } : {}),
        };
        let item;
        try {
          item = mt.add(viewer, actor, input);
        } catch {
          // Tags or status this team cannot take: the file comes all the same.
          item = mt.add(viewer, actor, { ...input, tags: [], status: null });
        }
        map.set(md.id, item.id);
        counts.library++;
      } catch {
        failed++;
      }
    }
    if (failed) notes.push(tr`${plural(failed, tr("média"), tr("médias"))} de la médiathèque n'${failed > 1 ? "ont" : "a"} pas pu être enregistré${failed > 1 ? "s" : ""} ici : ${failed > 1 ? "ils restent" : "il reste"} dans l'organisation de départ.`);
  }

  // ======================= moving: what happens to the original =======================

  /**
   * After a move, the original leaves the list without being deleted: a project is archived;
   * a folder goes into the archived project « Envoyés ailleurs », where it can be taken back.
   */
  retireOriginal(a: Actor, folderId: string, note: string): { archived: string } {
    const { library } = this.d;
    const folder = library.folder(folderId);
    if (!folder || folder.workspace_id !== a.workspaceId) throw new TransferError(404, tr("L'original est introuvable."));
    const now = new Date().toISOString();
    if (!folder.parent_id) {
      library.db.prepare("UPDATE lib_folders SET archived_at = ?, description = ? WHERE id = ?").run(now, [folder.description, note].filter(Boolean).join("\n"), folder.id);
      return { archived: folder.id };
    }
    let shelf = library.allFolders(a.workspaceId).find((f) => f.parent_id === null && (f.name === SHELF || f.name === withLang("en", () => tr(SHELF))));
    if (!shelf) {
      const id = `fld_${randomUUID()}`;
      library.db
        .prepare("INSERT INTO lib_folders (id, workspace_id, parent_id, name, icon, description, restricted, created_by, created_at, archived_at) VALUES (?, ?, NULL, ?, NULL, ?, 0, ?, ?, ?)")
        .run(id, a.workspaceId, tr(SHELF), tr("Dossiers envoyés vers une autre organisation. Rien n'est effacé : déplacez-en un pour le reprendre."), a.user.id, now, now);
      shelf = library.folder(id)!;
    }
    library.db.prepare("UPDATE lib_folders SET parent_id = ?, description = ? WHERE id = ?").run(shelf.id, [folder.description, note].filter(Boolean).join("\n"), folder.id);
    return { archived: shelf.id };
  }
}

export const SHELF = "Envoyés ailleurs";

/** A short secret for one transfer, and how it is kept (only its hash). */
export function newTransferToken(): string {
  return randomBytes(24).toString("base64url");
}

/** Write's packing of a document (see write/server/transfer.ts): 4 bytes (header length), JSON header, Yjs state. */
export function packDoc(meta: Record<string, unknown>, state: Uint8Array): Uint8Array {
  const head = Buffer.from(JSON.stringify(meta), "utf8");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(head.length);
  return new Uint8Array(Buffer.concat([len, head, Buffer.from(state)]));
}
