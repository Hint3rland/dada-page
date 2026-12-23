import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Viewer } from "./library.ts";
import { live, tr } from "./lang/index.ts";

/**
 * Team themes: the colours, fonts, logos and images that pages, decks and documents are dressed in.
 *
 * - A theme lives on the team's server, so every member and every connected agent sees the same list.
 * - Four themes ship with the tool (clair, dada, nuit, papier). They cannot be changed, only copied.
 * - Every change makes a new version. Something published keeps the version it was made with;
 *   moving it to a newer version is a choice people make (step 3: "Mettre à jour").
 * - Anyone in the team, or their agent, can create a theme. It starts as a draft.
 *   Only an owner or admin, in the app, approves it, makes it the theme of the team or of a project,
 *   locks it, or deletes it. An approved theme is changed in the app, not by an agent.
 * - Which theme applies: the one asked for, else the project's (closest folder up), else the team's, else clair.
 * - Files (logos, fonts, images) are stored in the database, named by their content hash, and served
 *   at an address that never changes: /id/theme-files/<hash>.<ext>.
 */

export const BUILTIN_THEMES = ["clair", "dada", "nuit", "papier"] as const;
export type BuiltinTheme = (typeof BUILTIN_THEMES)[number];
export const DEFAULT_THEME: BuiltinTheme = "clair";

export const LOGO_PLACES = ["bottom-right", "bottom-left", "top-right", "top-left", "none"] as const;
export const FILE_KINDS = ["logo", "logo_dark", "mark", "font", "cover", "pattern", "image"] as const;
export type FileKind = (typeof FILE_KINDS)[number];

export interface FontFile {
  family: string;
  url: string;
  /** "400", or a range for variable fonts, "100 900". */
  weight?: string;
  style?: "normal" | "italic";
}

export interface ThemeSpec {
  /** The built-in theme whose small details (shapes on title slides, bullets) this one keeps. */
  base: BuiltinTheme;
  colors: {
    background: string;
    text: string;
    muted: string;
    accent: string;
    on_accent: string;
    line: string;
    /** 3 to 6 colours for charts. */
    chart?: string[];
  };
  fonts: {
    /** Font family names. Fallbacks are added when rendering. */
    titles: string;
    body: string;
    title_weight?: number;
    title_tracking?: string;
    files?: FontFile[];
  };
  logo?: { url?: string; url_dark?: string; mark_url?: string; place?: (typeof LOGO_PLACES)[number] };
  images?: { cover?: string; pattern?: string; others?: string[] };
  /** A few lines for the agent: tone, what to avoid, how to use the accent. */
  guidance?: string;
}

export type ThemeStatus = "builtin" | "draft" | "approved";

export interface Theme {
  id: string;
  name: string;
  description: string;
  status: ThemeStatus;
  locked: boolean;
  version: number;
  based_on: string | null;
  spec: ThemeSpec;
  created_by: string | null;
  /** The person who proposed it (their name), to show "proposé par". */
  created_by_name: string | null;
  created_via: "agent" | "app" | null;
  updated_at: string | null;
}

const SERIF_FAMILY = /serif|iowan|georgia|times|garamond|charter|caslon|didot|bodoni|baskerville/i;
const fontStack = (family: string) =>
  `"${family}", ${SERIF_FAMILY.test(family) ? '"Iowan Old Style", Charter, Georgia, serif' : 'Inter, ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif'}`;

/**
 * The theme as CSS that any brick can load: --theme-* variables and the team's own fonts.
 * Pages, the Doc editor and the Canvas read the same names, so one theme dresses them all.
 */
export function themeCss(t: Theme, opts: { selector?: string } = {}): string {
  const s = t.spec;
  const chart = s.colors.chart ?? [];
  const vars: [string, string][] = [
    ["--theme-bg", s.colors.background],
    ["--theme-text", s.colors.text],
    ["--theme-muted", s.colors.muted],
    ["--theme-accent", s.colors.accent],
    ["--theme-on-accent", s.colors.on_accent],
    ["--theme-line", s.colors.line],
    ...chart.map((c, i) => [`--theme-chart-${i + 1}`, c] as [string, string]),
    ["--theme-font-titles", fontStack(s.fonts.titles)],
    ["--theme-font-body", fontStack(s.fonts.body)],
    ["--theme-title-weight", String(s.fonts.title_weight ?? 600)],
    ["--theme-title-tracking", s.fonts.title_tracking ?? "-0.02em"],
  ];
  if (s.logo?.url) vars.push(["--theme-logo", `url("${s.logo.url}")`]);
  if (s.logo?.url_dark) vars.push(["--theme-logo-dark", `url("${s.logo.url_dark}")`]);
  const faces = (s.fonts.files ?? [])
    .map((f) => `@font-face{font-family:"${f.family}";src:url("${f.url}") format("woff2");font-weight:${f.weight ?? "400"};font-style:${f.style ?? "normal"};font-display:swap}`)
    .join("\n");
  const head = `/* ${t.name.replace(/\*\//g, "")}, version ${t.version} (Dada Page theme ${t.id}) */`;
  return `${head}\n${faces ? `${faces}\n` : ""}${opts.selector ?? ":root"}{${vars.map(([k, v]) => `${k}:${v}`).join(";")}}\n`;
}

export interface ThemeOffer {
  kind: "newer" | "other";
  /** For "other": who chose it, the project (or a folder) or the team. */
  scope?: "folder" | "team";
  from: { id: string; name: string; version: number };
  to: { id: string; name: string; version: number };
  /** The theme to apply, whole. */
  theme: Theme;
}

export interface ThemeSummary extends Omit<Theme, "spec"> {
  /** Main colours, to show a swatch. */
  swatch: string[];
}

export class ThemeError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const SYSTEM_SANS = "Inter";
const BUILTIN: Record<BuiltinTheme, { name: string; description: string; spec: ThemeSpec }> = live({
  clair: {
    name: "Dada Clair",
    description: "Blanc, noir doux, un bleu. Calme, comme un document bien tenu. Le thème par défaut.",
    spec: {
      base: "clair",
      colors: { background: "#FFFFFF", text: "#191919", muted: "#787774", accent: "#2E6FD8", on_accent: "#FFFFFF", line: "rgba(55,53,47,.12)", chart: ["#2E6FD8", "#E8473A", "#0F9D74", "#D9A21B", "#8A5CF5"] },
      fonts: { titles: SYSTEM_SANS, body: SYSTEM_SANS, title_weight: 700, title_tracking: "-0.02em" },
    },
  },
  dada: {
    name: "Dada",
    description: "Papier chaud, encre noire, vermillon. Titres forts, formes de collage.",
    spec: {
      base: "dada",
      colors: { background: "#F3EEE4", text: "#161412", muted: "#6E665B", accent: "#E4422B", on_accent: "#161412", line: "rgba(22,20,18,.16)", chart: ["#E4422B", "#161412", "#2E6FD8", "#D9A21B", "#6E665B"] },
      fonts: { titles: "Inter Display", body: SYSTEM_SANS, title_weight: 800, title_tracking: "-0.035em" },
    },
  },
  nuit: {
    name: "Nuit",
    description: "Presque noir, blanc chaud, vert acide.",
    spec: {
      base: "nuit",
      colors: { background: "#0F1013", text: "#F3F0E8", muted: "#9A978F", accent: "#C8F135", on_accent: "#0F1013", line: "rgba(243,240,232,.16)", chart: ["#C8F135", "#F3F0E8", "#5CC8FF", "#FF7A59", "#9A978F"] },
      fonts: { titles: "Inter Display", body: SYSTEM_SANS, title_weight: 700, title_tracking: "-0.03em" },
    },
  },
  papier: {
    name: "Papier",
    description: "Blanc, titres en serif, bleu cobalt. Pour les decks à lire.",
    spec: {
      base: "papier",
      colors: { background: "#FFFFFF", text: "#141414", muted: "#6B6B6B", accent: "#2B4FE0", on_accent: "#FFFFFF", line: "rgba(20,20,20,.14)", chart: ["#2B4FE0", "#141414", "#E4422B", "#0F9D74", "#6B6B6B"] },
      fonts: { titles: "Iowan Old Style", body: SYSTEM_SANS, title_weight: 500, title_tracking: "-0.02em" },
    },
  },
});

const SCHEMA = `
CREATE TABLE IF NOT EXISTS themes (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft',
  locked INTEGER NOT NULL DEFAULT 0,
  based_on TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_via TEXT NOT NULL DEFAULT 'agent',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS themes_ws ON themes(workspace_id);
CREATE TABLE IF NOT EXISTS theme_versions (
  theme_id TEXT NOT NULL REFERENCES themes(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  spec TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (theme_id, version)
);
CREATE TABLE IF NOT EXISTS theme_files (
  name TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  mime TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  data BLOB NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS theme_assignments (
  workspace_id TEXT NOT NULL,
  folder_id TEXT NOT NULL DEFAULT '',
  theme_id TEXT NOT NULL,
  set_by TEXT NOT NULL,
  set_at TEXT NOT NULL,
  PRIMARY KEY (workspace_id, folder_id)
);
-- "Ne plus me le proposer": a person hides the theme update offer on one document.
CREATE TABLE IF NOT EXISTS theme_offer_dismissals (
  workspace_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  artifact_id TEXT NOT NULL,
  dismissed_at TEXT NOT NULL,
  PRIMARY KEY (user_id, artifact_id)
);
`;

export const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MIME_EXT: Record<string, string> = {
  "image/svg+xml": "svg",
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "font/woff2": "woff2",
};
export const EXT_MIME: Record<string, string> = Object.fromEntries(Object.entries(MIME_EXT).map(([m, e]) => [e, m]));

interface Row {
  id: string;
  workspace_id: string;
  name: string;
  description: string;
  status: "draft" | "approved";
  locked: number;
  based_on: string | null;
  version: number;
  created_by: string;
  created_via: "agent" | "app";
  updated_at: string;
}

export class Themes {
  constructor(
    readonly db: DatabaseSync,
    /** Where files are served, e.g. https://pages.example.com/id/theme-files */
    private readonly filesBase: string,
  ) {
    db.exec(SCHEMA);
  }

  // ---------- reading ----------

  list(viewer: Viewer): ThemeSummary[] {
    const builtins = BUILTIN_THEMES.map((id) => this.builtin(id));
    const rows = this.db.prepare("SELECT * FROM themes WHERE workspace_id = ? ORDER BY name COLLATE NOCASE").all(viewer.workspaceId) as unknown as Row[];
    return [...builtins, ...rows.map((r) => this.fromRow(r))].map(({ spec, ...t }) => ({
      ...t,
      swatch: [spec.colors.background, spec.colors.text, spec.colors.accent],
    }));
  }

  /** A theme by id, built-in name, or name (any case). `version` reads an older version. */
  get(viewer: Viewer, ref: string, version?: number): Theme {
    const key = ref.trim();
    if ((BUILTIN_THEMES as readonly string[]).includes(key.toLowerCase())) return this.builtin(key.toLowerCase() as BuiltinTheme);
    let row = this.db.prepare("SELECT * FROM themes WHERE id = ? AND workspace_id = ?").get(key, viewer.workspaceId) as Row | undefined;
    row ??= this.db.prepare("SELECT * FROM themes WHERE workspace_id = ? AND lower(name) = lower(?)").get(viewer.workspaceId, key) as Row | undefined;
    if (!row) {
      const builtin = BUILTIN_THEMES.find((b) => BUILTIN[b].name.toLowerCase() === key.toLowerCase());
      if (builtin) return this.builtin(builtin);
      throw new ThemeError(404, `No theme "${ref}". Call list_themes to see them.`);
    }
    return this.fromRow(row, version);
  }

  versions(viewer: Viewer, id: string): { version: number; created_at: string; created_by: string }[] {
    const t = this.get(viewer, id);
    if (t.status === "builtin") return [{ version: 1, created_at: "", created_by: "" }];
    return this.db
      .prepare("SELECT version, created_at, created_by FROM theme_versions WHERE theme_id = ? ORDER BY version DESC")
      .all(t.id) as unknown as { version: number; created_at: string; created_by: string }[];
  }

  /** The team's theme and each project's or folder's own theme. */
  assignments(viewer: Viewer): { team: string; folders: { folder_id: string; theme_id: string }[] } {
    const rows = this.db.prepare("SELECT folder_id, theme_id FROM theme_assignments WHERE workspace_id = ?").all(viewer.workspaceId) as unknown as {
      folder_id: string;
      theme_id: string;
    }[];
    return {
      team: rows.find((r) => r.folder_id === "")?.theme_id ?? DEFAULT_THEME,
      folders: rows.filter((r) => r.folder_id !== ""),
    };
  }

  /**
   * The theme that applies: the one asked for, else the closest folder's (folderChain: the folder
   * and the folders above it, closest first), else the team's, else clair.
   */
  resolve(viewer: Viewer, input: { theme?: string | null; folderChain?: string[] }): Theme & { applied_from: "asked" | "folder" | "team" | "default" } {
    if (input.theme) return { ...this.get(viewer, input.theme), applied_from: "asked" };
    const a = this.assignments(viewer);
    for (const folderId of input.folderChain ?? []) {
      const hit = a.folders.find((f) => f.folder_id === folderId);
      if (hit) {
        const t = this.tryGet(viewer, hit.theme_id);
        if (t) return { ...t, applied_from: "folder" };
      }
    }
    const team = this.tryGet(viewer, a.team);
    if (team && a.team !== DEFAULT_THEME) return { ...team, applied_from: "team" };
    return { ...this.builtin(DEFAULT_THEME), applied_from: "default" };
  }

  // ---------- changing (anyone in the team, or their agent) ----------

  create(
    viewer: Viewer,
    input: { name: string; description?: string; based_on?: string; spec?: unknown },
    via: "agent" | "app",
  ): Theme {
    const name = cleanName(input.name);
    if (this.nameTaken(viewer, name)) {
      throw new ThemeError(409, `A theme is already called "${name}". Pick another name, or change that one with its id.`);
    }
    const from = input.based_on ? this.get(viewer, input.based_on) : this.builtin(DEFAULT_THEME);
    const spec = normalizeSpec(mergeSpec(from.spec, input.spec), this.filesBase);
    const id = `thm_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
    const now = new Date().toISOString();
    this.db
      .prepare(
        "INSERT INTO themes (id, workspace_id, name, description, status, locked, based_on, version, created_by, created_via, created_at, updated_at) VALUES (?, ?, ?, ?, 'draft', 0, ?, 1, ?, ?, ?, ?)",
      )
      .run(id, viewer.workspaceId, name, cleanDescription(input.description ?? (input.based_on ? tr`D'après ${from.name}.` : "")), from.id, viewer.userId, via, now, now);
    this.db.prepare("INSERT INTO theme_versions (theme_id, version, spec, created_by, created_at) VALUES (?, 1, ?, ?, ?)").run(id, JSON.stringify(spec), viewer.userId, now);
    return this.get(viewer, id);
  }

  /** A draft copy of any theme (built-in, draft or approved), named "<name> (copie)". */
  duplicate(viewer: Viewer, ref: string, input: { name?: string }, via: "agent" | "app"): Theme {
    const from = this.get(viewer, ref);
    let name = input.name?.trim();
    if (!name) {
      const base = `${from.name} (copie)`;
      name = base;
      for (let n = 2; this.nameTaken(viewer, name); n++) name = `${from.name} (copie ${n})`;
    }
    return this.create(viewer, { name, description: tr`Copie de ${from.name}.`, based_on: from.id }, via);
  }

  private nameTaken(viewer: Viewer, name: string): boolean {
    return (
      !!this.db.prepare("SELECT 1 FROM themes WHERE workspace_id = ? AND lower(name) = lower(?)").get(viewer.workspaceId, name) ||
      BUILTIN_THEMES.some((b) => BUILTIN[b].name.toLowerCase() === name.toLowerCase() || b === name.toLowerCase())
    );
  }

  /** A new version. `spec` holds only what changes (colors.accent, logo.url…); null removes an optional part. */
  update(
    viewer: Viewer,
    ref: string,
    input: { name?: string; description?: string; spec?: unknown; expected_version?: number },
    via: "agent" | "app",
  ): Theme {
    const t = this.get(viewer, ref);
    if (t.status === "builtin") throw new ThemeError(400, `"${t.name}" ships with the tool and cannot change. Make a copy: create a theme with based_on "${t.id}".`);
    if (t.locked) throw new ThemeError(403, `"${t.name}" is locked by an admin. Make a copy with based_on "${t.id}".`);
    if (t.status === "approved" && via === "agent") {
      throw new ThemeError(403, `"${t.name}" is approved, so only an admin changes it, in the app. Make a copy with based_on "${t.id}" and propose it.`);
    }
    if (t.status === "approved" && !isAdmin(viewer)) throw new ThemeError(403, "Only an owner or admin changes an approved theme.");
    if (input.expected_version !== undefined && input.expected_version !== t.version) {
      throw new ThemeError(409, `"${t.name}" changed meanwhile: it is at version ${t.version}, not ${input.expected_version}. Read it again.`);
    }
    const now = new Date().toISOString();
    const name = input.name !== undefined ? cleanName(input.name) : t.name;
    if (name.toLowerCase() !== t.name.toLowerCase() && this.db.prepare("SELECT 1 FROM themes WHERE workspace_id = ? AND lower(name) = lower(?) AND id != ?").get(viewer.workspaceId, name, t.id)) {
      throw new ThemeError(409, `A theme is already called "${name}".`);
    }
    const description = input.description !== undefined ? cleanDescription(input.description) : t.description;
    let version = t.version;
    if (input.spec !== undefined) {
      const spec = normalizeSpec(mergeSpec(t.spec, input.spec), this.filesBase);
      if (JSON.stringify(spec) !== JSON.stringify(t.spec)) {
        version = t.version + 1;
        this.db.prepare("INSERT INTO theme_versions (theme_id, version, spec, created_by, created_at) VALUES (?, ?, ?, ?, ?)").run(t.id, version, JSON.stringify(spec), viewer.userId, now);
      }
    }
    this.db.prepare("UPDATE themes SET name = ?, description = ?, version = ?, updated_at = ? WHERE id = ?").run(name, description, version, now, t.id);
    return this.get(viewer, t.id);
  }

  /** Stores a file (logo, font, image) and returns its address. The same bytes give the same address. */
  addFile(viewer: Viewer, input: { kind: FileKind; bytes: Uint8Array; mime?: string; filename?: string }): { url: string; name: string; mime: string; bytes: number } {
    if (!FILE_KINDS.includes(input.kind)) throw new ThemeError(400, `kind must be one of: ${FILE_KINDS.join(", ")}.`);
    if (!input.bytes.length) throw new ThemeError(400, "The file is empty.");
    if (input.bytes.length > MAX_FILE_BYTES) throw new ThemeError(413, `The file is too big (${Math.round(input.bytes.length / 1024)} KB). The limit is 5 MB.`);
    const mime = sniffMime(input.bytes) ?? (input.mime && MIME_EXT[input.mime] ? input.mime : null);
    if (!mime) throw new ThemeError(415, "Send SVG, PNG, JPG or WebP for images, WOFF2 for fonts.");
    if (input.kind === "font" && mime !== "font/woff2") throw new ThemeError(415, "Fonts must be WOFF2 files.");
    if (input.kind !== "font" && mime === "font/woff2") throw new ThemeError(415, `A font cannot be a ${input.kind}. Use kind "font".`);
    let bytes = input.bytes;
    if (mime === "image/svg+xml") bytes = new TextEncoder().encode(cleanSvg(new TextDecoder().decode(bytes)));
    const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 40);
    const name = `${hash}.${MIME_EXT[mime]}`;
    if (!this.db.prepare("SELECT 1 FROM theme_files WHERE name = ?").get(name)) {
      this.db
        .prepare("INSERT INTO theme_files (name, workspace_id, kind, mime, bytes, data, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .run(name, viewer.workspaceId, input.kind, mime, bytes.length, bytes, viewer.userId, new Date().toISOString());
    }
    return { url: `${this.filesBase}/${name}`, name, mime, bytes: bytes.length };
  }

  file(name: string): { mime: string; data: Uint8Array } | null {
    if (!/^[a-f0-9]{40}\.(svg|png|jpg|webp|woff2)$/.test(name)) return null;
    const row = this.db.prepare("SELECT mime, data FROM theme_files WHERE name = ?").get(name) as { mime: string; data: Uint8Array } | undefined;
    return row ?? null;
  }

  // ---------- admin only, from the app ----------

  approve(viewer: Viewer, ref: string): Theme {
    const t = this.ownTheme(viewer, ref);
    this.db.prepare("UPDATE themes SET status = 'approved', updated_at = ? WHERE id = ?").run(new Date().toISOString(), t.id);
    return this.get(viewer, t.id);
  }

  setLocked(viewer: Viewer, ref: string, locked: boolean): Theme {
    const t = this.ownTheme(viewer, ref);
    if (locked && t.status !== "approved") throw new ThemeError(400, "Approve the theme before locking it.");
    this.db.prepare("UPDATE themes SET locked = ?, updated_at = ? WHERE id = ?").run(locked ? 1 : 0, new Date().toISOString(), t.id);
    return this.get(viewer, t.id);
  }

  /** Makes a theme the team's (folderId null) or a project's or folder's. themeRef null goes back to the default. */
  assign(viewer: Viewer, folderId: string | null, themeRef: string | null): void {
    if (!isAdmin(viewer)) throw new ThemeError(403, "Only an owner or admin chooses the team's themes.");
    const key = folderId ?? "";
    if (!themeRef) {
      this.db.prepare("DELETE FROM theme_assignments WHERE workspace_id = ? AND folder_id = ?").run(viewer.workspaceId, key);
      return;
    }
    const t = this.get(viewer, themeRef);
    if (t.status === "draft") throw new ThemeError(400, `"${t.name}" is still a draft. Approve it first.`);
    this.db
      .prepare(
        "INSERT INTO theme_assignments (workspace_id, folder_id, theme_id, set_by, set_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(workspace_id, folder_id) DO UPDATE SET theme_id = excluded.theme_id, set_by = excluded.set_by, set_at = excluded.set_at",
      )
      .run(viewer.workspaceId, key, t.id, viewer.userId, new Date().toISOString());
  }

  delete(viewer: Viewer, ref: string): void {
    const t = this.ownTheme(viewer, ref);
    if (t.locked) throw new ThemeError(400, "Unlock the theme before deleting it.");
    const used = this.db.prepare("SELECT 1 FROM theme_assignments WHERE workspace_id = ? AND theme_id = ?").get(viewer.workspaceId, t.id);
    if (used) throw new ThemeError(400, `"${t.name}" is the theme of the team or of a project. Choose another one there first.`);
    this.db.prepare("DELETE FROM theme_versions WHERE theme_id = ?").run(t.id);
    this.db.prepare("DELETE FROM themes WHERE id = ?").run(t.id);
  }

  // ---------- update offers on documents ----------

  /**
   * What a document dressed in `current` (frozen theme id and version) could move to:
   * - "newer": its theme has a newer version;
   * - "other": an admin chose another theme for its project or for the team.
   * null when it is up to date. A theme picked by the default (nobody chose) never replaces another one.
   */
  offer(
    viewer: Viewer,
    current: { id: string; version: number; name?: string },
    folderChain: string[],
  ): ThemeOffer | null {
    const target = this.resolve(viewer, { folderChain });
    const mine = this.tryGet(viewer, current.id);
    const from = { id: current.id, name: mine?.name ?? current.name ?? current.id, version: current.version };
    const to = (t: Theme) => ({ id: t.id, name: t.name, version: t.version });
    if (target.applied_from !== "default" && target.id !== current.id) return { kind: "other", scope: target.applied_from === "folder" ? "folder" : "team", from, to: to(target), theme: target };
    if (mine && mine.version > current.version) return { kind: "newer", from, to: to(mine), theme: mine };
    return null;
  }

  dismissOffer(viewer: Viewer, artifactId: string): void {
    this.db
      .prepare("INSERT INTO theme_offer_dismissals (workspace_id, user_id, artifact_id, dismissed_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_id, artifact_id) DO UPDATE SET dismissed_at = excluded.dismissed_at")
      .run(viewer.workspaceId, viewer.userId, artifactId, new Date().toISOString());
  }

  restoreOffer(viewer: Viewer, artifactId: string | null): void {
    if (artifactId) this.db.prepare("DELETE FROM theme_offer_dismissals WHERE user_id = ? AND artifact_id = ?").run(viewer.userId, artifactId);
    else this.db.prepare("DELETE FROM theme_offer_dismissals WHERE user_id = ? AND workspace_id = ?").run(viewer.userId, viewer.workspaceId);
  }

  isDismissed(viewer: Viewer, artifactId: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM theme_offer_dismissals WHERE user_id = ? AND artifact_id = ?").get(viewer.userId, artifactId);
  }

  dismissed(viewer: Viewer): { artifact_id: string; dismissed_at: string }[] {
    return this.db
      .prepare("SELECT artifact_id, dismissed_at FROM theme_offer_dismissals WHERE user_id = ? AND workspace_id = ? ORDER BY dismissed_at DESC")
      .all(viewer.userId, viewer.workspaceId) as unknown as { artifact_id: string; dismissed_at: string }[];
  }

  // ---------- helpers ----------

  private ownTheme(viewer: Viewer, ref: string): Theme {
    if (!isAdmin(viewer)) throw new ThemeError(403, "Only an owner or admin can do this.");
    const t = this.get(viewer, ref);
    if (t.status === "builtin") throw new ThemeError(400, `"${t.name}" ships with the tool.`);
    return t;
  }

  private tryGet(viewer: Viewer, ref: string): Theme | null {
    try {
      return this.get(viewer, ref);
    } catch {
      return null;
    }
  }

  private builtin(id: BuiltinTheme): Theme {
    const b = BUILTIN[id];
    return { id, name: b.name, description: b.description, status: "builtin", locked: true, version: 1, based_on: null, spec: structuredClone(b.spec), created_by: null, created_by_name: null, created_via: null, updated_at: null };
  }

  private fromRow(r: Row, version?: number): Theme {
    const v = version ?? r.version;
    const row = this.db.prepare("SELECT spec FROM theme_versions WHERE theme_id = ? AND version = ?").get(r.id, v) as { spec: string } | undefined;
    if (!row) throw new ThemeError(404, `"${r.name}" has no version ${v}.`);
    return {
      id: r.id,
      name: r.name,
      description: r.description,
      status: r.status,
      locked: !!r.locked,
      version: v,
      based_on: r.based_on,
      spec: JSON.parse(row.spec) as ThemeSpec,
      created_by: r.created_by,
      created_by_name: (this.db.prepare("SELECT name FROM users WHERE id = ?").get(r.created_by) as { name: string } | undefined)?.name ?? null,
      created_via: r.created_via,
      updated_at: r.updated_at,
    };
  }
}

const isAdmin = (viewer: Viewer) => viewer.role === "owner" || viewer.role === "admin";

function cleanName(name: unknown): string {
  const s = String(name ?? "").replace(/\s+/g, " ").trim();
  if (!s) throw new ThemeError(400, "A theme needs a name.");
  if (s.length > 60) throw new ThemeError(400, "Keep the name under 60 characters.");
  return s;
}

function cleanDescription(d: unknown): string {
  return String(d ?? "").trim().slice(0, 300);
}

// ---------- the spec: merging and checking ----------

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Deep-merges a partial spec over a full one. null removes a key. Arrays replace. */
export function mergeSpec(base: ThemeSpec, patch: unknown): unknown {
  if (patch === undefined) return structuredClone(base);
  if (!isObj(patch)) throw new ThemeError(400, "spec must be an object.");
  const merge = (a: unknown, b: unknown): unknown => {
    if (!isObj(b)) return b;
    const out: Record<string, unknown> = isObj(a) ? { ...a } : {};
    for (const [k, v] of Object.entries(b)) {
      if (v === null) delete out[k];
      else out[k] = merge(out[k], v);
    }
    return out;
  };
  return merge(structuredClone(base), patch);
}

const COLOR = /^(#[0-9a-f]{3,4}|#[0-9a-f]{6}|#[0-9a-f]{8}|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(,\s*(0|1|0?\.\d+)\s*)?\))$/i;
const FAMILY = /^[\p{L}\p{N} _\-.]{1,60}$/u;
const TRACKING = /^-?(0|0?\.\d+|\d(\.\d+)?)em$/;

/** Checks a whole spec and keeps only what we know. Image and font addresses must be ours or https. */
export function normalizeSpec(input: unknown, filesBase: string): ThemeSpec {
  if (!isObj(input)) throw new ThemeError(400, "spec must be an object.");
  const bad = (msg: string): never => {
    throw new ThemeError(400, msg);
  };
  const base = String(input.base ?? DEFAULT_THEME) as BuiltinTheme;
  if (!BUILTIN_THEMES.includes(base)) bad(`spec.base must be one of: ${BUILTIN_THEMES.join(", ")}.`);

  const c = isObj(input.colors) ? input.colors : bad("spec.colors is missing.");
  const color = (k: string) => {
    const v = String((c as Record<string, unknown>)[k] ?? "").trim();
    if (!COLOR.test(v)) bad(`spec.colors.${k} must be a colour like #2E6FD8 or rgba(0,0,0,.1), not "${v}".`);
    return v;
  };
  const colors: ThemeSpec["colors"] = {
    background: color("background"),
    text: color("text"),
    muted: color("muted"),
    accent: color("accent"),
    on_accent: color("on_accent"),
    line: color("line"),
  };
  if (c.chart !== undefined) {
    if (!Array.isArray(c.chart) || c.chart.length > 8) bad("spec.colors.chart must be a list of up to 8 colours.");
    colors.chart = (c.chart as unknown[]).map((v, i) => {
      const s = String(v).trim();
      if (!COLOR.test(s)) bad(`spec.colors.chart[${i}] is not a colour.`);
      return s;
    });
  }

  const f = isObj(input.fonts) ? input.fonts : bad("spec.fonts is missing.");
  const family = (k: string) => {
    const v = String((f as Record<string, unknown>)[k] ?? "").trim().replace(/^["']|["']$/g, "");
    if (!FAMILY.test(v)) bad(`spec.fonts.${k} must be one font family name, like "Inter" (no quotes or lists).`);
    return v;
  };
  const fonts: ThemeSpec["fonts"] = { titles: family("titles"), body: family("body") };
  if (f.title_weight !== undefined) {
    const w = Number(f.title_weight);
    if (!Number.isInteger(w) || w < 100 || w > 900) bad("spec.fonts.title_weight must be between 100 and 900.");
    fonts.title_weight = w;
  }
  if (f.title_tracking !== undefined) {
    const t = String(f.title_tracking).trim();
    if (!TRACKING.test(t)) bad('spec.fonts.title_tracking must look like "-0.02em".');
    fonts.title_tracking = t;
  }
  if (f.files !== undefined) {
    if (!Array.isArray(f.files) || f.files.length > 12) bad("spec.fonts.files must be a list of up to 12 font files.");
    fonts.files = (f.files as unknown[]).map((x, i) => {
      if (!isObj(x)) bad(`spec.fonts.files[${i}] must be an object.`);
      const o = x as Record<string, unknown>;
      const fam = String(o.family ?? "").trim();
      if (!FAMILY.test(fam)) bad(`spec.fonts.files[${i}].family is not a font family name.`);
      const url = assetUrl(o.url, filesBase, `spec.fonts.files[${i}].url`, true);
      const file: FontFile = { family: fam, url };
      if (o.weight !== undefined) {
        const w = String(o.weight).trim();
        if (!/^\d{3}( \d{3})?$/.test(w)) bad(`spec.fonts.files[${i}].weight must look like "400" or "100 900".`);
        file.weight = w;
      }
      if (o.style !== undefined) {
        if (o.style !== "normal" && o.style !== "italic") bad(`spec.fonts.files[${i}].style must be normal or italic.`);
        file.style = o.style as "normal" | "italic";
      }
      return file;
    });
  }

  const spec: ThemeSpec = { base, colors, fonts };
  if (input.logo !== undefined) {
    if (!isObj(input.logo)) bad("spec.logo must be an object.");
    const l = input.logo as Record<string, unknown>;
    const logo: NonNullable<ThemeSpec["logo"]> = {};
    if (l.url !== undefined) logo.url = assetUrl(l.url, filesBase, "spec.logo.url");
    if (l.url_dark !== undefined) logo.url_dark = assetUrl(l.url_dark, filesBase, "spec.logo.url_dark");
    if (l.mark_url !== undefined) logo.mark_url = assetUrl(l.mark_url, filesBase, "spec.logo.mark_url");
    if (l.place !== undefined) {
      if (!LOGO_PLACES.includes(l.place as never)) bad(`spec.logo.place must be one of: ${LOGO_PLACES.join(", ")}.`);
      logo.place = l.place as NonNullable<ThemeSpec["logo"]>["place"];
    }
    if (Object.keys(logo).length) spec.logo = logo;
  }
  if (input.images !== undefined) {
    if (!isObj(input.images)) bad("spec.images must be an object.");
    const im = input.images as Record<string, unknown>;
    const images: NonNullable<ThemeSpec["images"]> = {};
    if (im.cover !== undefined) images.cover = assetUrl(im.cover, filesBase, "spec.images.cover");
    if (im.pattern !== undefined) images.pattern = assetUrl(im.pattern, filesBase, "spec.images.pattern");
    if (im.others !== undefined) {
      if (!Array.isArray(im.others) || im.others.length > 20) bad("spec.images.others must be a list of up to 20 images.");
      images.others = (im.others as unknown[]).map((u, i) => assetUrl(u, filesBase, `spec.images.others[${i}]`));
    }
    if (Object.keys(images).length) spec.images = images;
  }
  if (input.guidance !== undefined) {
    const g = String(input.guidance).trim();
    if (g.length > 2000) bad("spec.guidance: keep it under 2000 characters.");
    if (g) spec.guidance = g;
  }
  return spec;
}

/**
 * Logos, images and fonts must be files stored here (add_theme_file), so they keep working,
 * are saved in the backup, and can be embedded in a page. A font must be ours.
 */
function assetUrl(v: unknown, filesBase: string, field: string, fontOnly = false): string {
  const s = String(v ?? "").trim();
  const ours = s.startsWith(`${filesBase}/`) && /^[a-f0-9]{40}\.(svg|png|jpg|webp|woff2)$/.test(s.slice(filesBase.length + 1));
  if (!ours) throw new ThemeError(400, `${field} must be the address of a file added with add_theme_file (it starts with ${filesBase}/).`);
  if (fontOnly && !s.endsWith(".woff2")) throw new ThemeError(400, `${field} must be a WOFF2 font.`);
  if (!fontOnly && s.endsWith(".woff2")) throw new ThemeError(400, `${field} must be an image, not a font.`);
  return s;
}

/** What the bytes really are, whatever the name says. */
export function sniffMime(b: Uint8Array): string | null {
  const at = (i: number, ...xs: number[]) => xs.every((x, j) => b[i + j] === x);
  if (at(0, 0x89, 0x50, 0x4e, 0x47)) return "image/png";
  if (at(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp";
  if (at(0, 0x77, 0x4f, 0x46, 0x32)) return "font/woff2";
  const head = new TextDecoder().decode(b.slice(0, 1024)).trimStart().toLowerCase();
  if (head.startsWith("<svg") || (head.startsWith("<?xml") && head.includes("<svg"))) return "image/svg+xml";
  return null;
}

/** Removes what could run inside an SVG: scripts, event handlers, links to elsewhere, foreign HTML. */
export function cleanSvg(svg: string): string {
  return svg
    .replace(/<!DOCTYPE[^>]*>/gi, "")
    .replace(/<script[\s\S]*?<\/script\s*>/gi, "")
    .replace(/<script[^>]*\/>/gi, "")
    .replace(/<foreignObject[\s\S]*?<\/foreignObject\s*>/gi, "")
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/\s(href|xlink:href)\s*=\s*("\s*(javascript|data|https?):[^"]*"|'\s*(javascript|data|https?):[^']*')/gi, "");
}
