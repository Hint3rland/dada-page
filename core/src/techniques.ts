import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Library, Viewer } from "./library.ts";
import type { MediaAccess } from "./media-access.ts";
import type { Media } from "./media.ts";
import type { Mediatheque } from "./mediatheque.ts";
import { bestStill } from "./previews.ts";

/**
 * Techniques, shown to people as « Skills »: recipes the team keeps, to use again in any project.
 *
 * A technique lives at the root of the organisation, never in a project. It says what you give, what you
 * choose, the steps, what to watch, what it takes (software, AI, machine, cost, agent) and the words given
 * to the AI. It is written for any subject: what changed from one project to the next is a choice, in
 * brackets in the prompt. Agents write it from the conversation that found it, and note what they know:
 * what nobody noted says so, it is never made up.
 *
 * It has one picture, an image or a film. The team sees it, so it is a copy: the file in its project can go
 * away, or close, without changing the technique. A picture from a project that is not open to the whole
 * team is only taken once the person said yes.
 *
 * Each use is one line: who, with which agent, in which project, on what, how many stars. « Essayée sur »,
 * the count and the rating come from there. Someone who may not see a project sees nothing of what was
 * tried in it.
 */

export const RESULTS = ["image", "film", "3d", "page", "text", "sound", "other"] as const;
export type Result = (typeof RESULTS)[number];
export const STACK = ["software", "ai", "machine", "cost", "agent"] as const;
export type StackKey = (typeof STACK)[number];

export interface Need {
  /** What is needed, in general: "a 3D program". */
  need: string | null;
  /** What it was really made with: "Blender 5.2.1, free". */
  tested_with: string | null;
  note: string | null;
}
export interface Choice {
  name: string;
  examples: string[];
}
export interface Recipe {
  title: string;
  /** One sentence: what it does. */
  summary: string;
  result: Result;
  /** One or two words: photo, drawing, 3D, logo… */
  starts_from: string | null;
  gives: string[];
  choices: Choice[];
  steps: string[];
  watch: string[];
  stack: Partial<Record<StackKey, Need>>;
  /** Short names of what it uses, to filter: Blender, Python… */
  tools: string[];
  /** true: an ordinary computer is enough. null: nobody noted it. */
  ordinary_computer: boolean | null;
  /** What it has not been tried on yet. */
  untried: string | null;
  prompt: string | null;
}

export interface TechniqueCard {
  id: string;
  title: string;
  summary: string;
  result: Result;
  starts_from: string | null;
  tools: string[];
  ordinary_computer: boolean | null;
  picture: { kind: "image" | "video"; url: string; poster_url: string | null } | null;
  uses: number;
  rating: { average: number; count: number } | null;
  version: number;
  updated_at: string;
  created_by: { id: string; name: string };
  link: string;
}
export interface Try {
  subject: string;
  project: { id: string; name: string } | null;
  picture: { kind: "image" | "video"; url: string; poster_url: string | null } | null;
  stars: number | null;
  words: string | null;
  by: string;
  at: string;
}
export interface TechniqueVersion {
  version: number;
  change: string | null;
  by: string;
  agent: string | null;
  at: string;
}
export interface TechniqueFull extends TechniqueCard, Recipe {
  /** The project it came from, when the reader may see it. */
  born_in: { id: string; name: string } | null;
  created_at: string;
  created_agent: string | null;
  tried_on: Try[];
  /** Tries in projects the reader may not see. */
  tried_elsewhere: number;
  versions: TechniqueVersion[];
  /** Their own last stars, and whether they used it at all. */
  mine: { used: boolean; stars: number | null };
  can_change: boolean;
}

export interface Who {
  agent: string | null;
}
export interface SaveInput extends Partial<Record<keyof Recipe, unknown>> {
  /** A media of the library (mit_…), a file (med_…) or its address here. null takes the picture out. */
  picture?: unknown;
  /** The person agreed that the whole team sees a picture from a closed project. */
  share_picture?: unknown;
  /** The project it came from (id). */
  project_id?: unknown;
  /** What changed, in one sentence. */
  change?: unknown;
}

export class TechniqueError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS techniques (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  title TEXT NOT NULL,
  data TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  picture_kind TEXT,
  picture_file TEXT,
  poster_file TEXT,
  born_in TEXT,
  created_by TEXT NOT NULL,
  created_agent TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  removed_at TEXT,
  removed_by TEXT
);
CREATE INDEX IF NOT EXISTS techniques_ws ON techniques(workspace_id, removed_at);
CREATE TABLE IF NOT EXISTS technique_versions (
  technique_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  data TEXT NOT NULL,
  change TEXT,
  user_id TEXT NOT NULL,
  agent TEXT,
  at TEXT NOT NULL,
  PRIMARY KEY (technique_id, version)
);
CREATE TABLE IF NOT EXISTS technique_uses (
  id TEXT PRIMARY KEY,
  technique_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  agent TEXT,
  project_id TEXT,
  subject TEXT,
  picture_kind TEXT,
  picture_file TEXT,
  poster_file TEXT,
  stars INTEGER,
  words TEXT,
  at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS technique_uses_t ON technique_uses(technique_id, at);
`;

interface Row {
  id: string;
  workspace_id: string;
  title: string;
  data: string;
  version: number;
  picture_kind: "image" | "video" | null;
  picture_file: string | null;
  poster_file: string | null;
  born_in: string | null;
  created_by: string;
  created_agent: string | null;
  created_at: string;
  updated_at: string;
  removed_at: string | null;
  removed_by: string | null;
}
interface UseRow {
  id: string;
  technique_id: string;
  user_id: string;
  agent: string | null;
  project_id: string | null;
  subject: string | null;
  picture_kind: "image" | "video" | null;
  picture_file: string | null;
  poster_file: string | null;
  stars: number | null;
  words: string | null;
  at: string;
}
interface Picture {
  kind: "image" | "video";
  /** What to show: the light version when there is one. */
  file: string;
  poster: string | null;
}

/** The same person, the same technique and the same project within a day is one use: reading it again to go on is not using it twice. */
const SAME_USE_HOURS = 24;

const now = () => new Date().toISOString();
export const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").replace(/[’‘]/g, "'").toLowerCase().trim();

// ---------- reading what an agent sends ----------

const LIMITS = { title: 90, summary: 300, line: 600, prompt: 12_000, items: 20 } as const;

function text(value: unknown, field: string, max: number, required = false): string | null {
  if (value === undefined || value === null || (typeof value === "string" && !value.trim())) {
    if (required) throw new TechniqueError(400, `${field} is missing.`);
    return null;
  }
  if (typeof value !== "string") throw new TechniqueError(400, `${field} must be a text.`);
  const out = value.trim();
  if (out.length > max) throw new TechniqueError(400, `${field} is too long: ${out.length} characters, ${max} at most.`);
  return out;
}
function lines(value: unknown, field: string): string[] {
  if (value === undefined || value === null) return [];
  const list = typeof value === "string" ? [value] : value;
  if (!Array.isArray(list)) throw new TechniqueError(400, `${field} must be a list of texts.`);
  if (list.length > LIMITS.items) throw new TechniqueError(400, `${field}: ${LIMITS.items} lines at most.`);
  return list.map((l) => text(l, field, LIMITS.line)).filter((l): l is string => l !== null);
}
function choices(value: unknown): Choice[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new TechniqueError(400, "choices must be a list of {name, examples}.");
  if (value.length > 8) throw new TechniqueError(400, "choices: 8 at most. Keep what really changes the result.");
  return value.map((c) => {
    const one = (c ?? {}) as { name?: unknown; examples?: unknown };
    return { name: text(one.name, "choices.name", 60, true)!, examples: lines(one.examples, "choices.examples").slice(0, 12) };
  });
}
function stack(value: unknown): Partial<Record<StackKey, Need>> {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) throw new TechniqueError(400, `stack must be an object with ${STACK.join(", ")}.`);
  const out: Partial<Record<StackKey, Need>> = {};
  for (const key of STACK) {
    const v = (value as Record<string, unknown>)[key];
    if (v === undefined || v === null) continue;
    const n = (typeof v === "string" ? { tested_with: v } : v) as { need?: unknown; tested_with?: unknown; note?: unknown };
    const need: Need = { need: text(n.need, `stack.${key}.need`, 200), tested_with: text(n.tested_with, `stack.${key}.tested_with`, 300), note: text(n.note, `stack.${key}.note`, 300) };
    if (need.need || need.tested_with || need.note) out[key] = need;
  }
  return out;
}

/** A whole recipe from what was sent; with `before`, what is not sent stays. */
export function readRecipe(input: SaveInput, before?: Recipe): Recipe {
  const has = (k: keyof Recipe) => Object.hasOwn(input, k) && input[k] !== undefined;
  const pick = <K extends keyof Recipe>(k: K, read: () => Recipe[K]): Recipe[K] => (before && !has(k) ? before[k] : read());
  return {
    title: pick("title", () => text(input.title, "title", LIMITS.title, true)!),
    summary: pick("summary", () => text(input.summary, "summary", LIMITS.summary, true)!),
    result: pick("result", () => {
      if (!RESULTS.includes(input.result as Result)) throw new TechniqueError(400, `result must be one of: ${RESULTS.join(", ")}.`);
      return input.result as Result;
    }),
    starts_from: pick("starts_from", () => text(input.starts_from, "starts_from", 40)),
    gives: pick("gives", () => lines(input.gives, "gives")),
    choices: pick("choices", () => choices(input.choices)),
    steps: pick("steps", () => lines(input.steps, "steps")),
    watch: pick("watch", () => lines(input.watch, "watch")),
    // A line of the stack is changed on its own: the others stay.
    stack: before && has("stack") ? { ...before.stack, ...stack(input.stack) } : pick("stack", () => stack(input.stack)),
    tools: pick("tools", () => [...new Set(lines(input.tools, "tools"))].slice(0, 12)),
    ordinary_computer: pick("ordinary_computer", () => (typeof input.ordinary_computer === "boolean" ? input.ordinary_computer : null)),
    untried: pick("untried", () => text(input.untried, "untried", LIMITS.summary)),
    prompt: pick("prompt", () => text(input.prompt, "prompt", LIMITS.prompt)),
  };
}

const STACK_WORDS: Record<StackKey, string> = { software: "the software and its version", ai: "the AI model", machine: "the machine", cost: "the cost", agent: "the agent" };

/**
 * What would make it easier to use again, told to the agent once it is saved. Advice, never a stop.
 * `names`: the projects the person sees, to find one left in the text.
 */
export function adviceOn(r: Recipe, names: string[], hasPicture: boolean): string[] {
  const out: string[] = [];
  const all = plain([r.title, r.summary, r.prompt, r.untried, ...r.gives, ...r.steps, ...r.watch, ...r.choices.flatMap((c) => [c.name, ...c.examples])].filter(Boolean).join("\n"));
  const left = [...new Set(names)].filter((n) => plain(n).length > 3 && new RegExp(`(^|[^\\p{L}\\p{N}])${plain(n).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^\\p{L}\\p{N}])`, "u").test(all));
  if (left.length) out.push(`The text still names ${left.map((n) => `"${n}"`).join(", ")}, a project of the team. A technique works for any subject: replace it by a choice.`);
  if (r.prompt && r.choices.length) {
    const prompt = plain(r.prompt);
    const absent = r.choices.filter((c) => !prompt.includes(`[${plain(c.name)}]`));
    if (absent.length) out.push(`The prompt does not hold ${absent.map((c) => `[${c.name}]`).join(", ")}. Write each choice in brackets in the prompt, with the same name, where its words go.`);
  }
  if (!r.choices.length) out.push("There is no choice yet. What would someone change for their own subject? Each answer is a choice.");
  if (!r.steps.length) out.push("There is no step. Someone who was not there cannot do it again.");
  const missing = STACK.filter((k) => !r.stack[k]);
  if (missing.length) out.push(`Not noted: ${missing.map((k) => STACK_WORDS[k]).join(", ")}. Add only what you know for sure, or ask the person once. The page says it was not noted.`);
  if (!hasPicture) out.push("There is no picture. One image or one film of the result makes it easy to find again (picture).");
  return out;
}

// ---------- the store ----------

export class Techniques {
  constructor(
    private readonly db: DatabaseSync,
    private readonly library: Library,
    private readonly media: Media,
    private readonly mediatheque: Mediatheque,
    private readonly access: MediaAccess,
  ) {
    db.exec(SCHEMA);
  }

  /** Techniques belong to the team. Someone invited to a few projects has none. */
  private mustBeTeam(viewer: Viewer): void {
    if (viewer.role === "guest") throw new TechniqueError(403, "Techniques are for the team, not for guests.");
  }

  private row(viewer: Viewer, id: string): Row {
    this.mustBeTeam(viewer);
    const row = this.db.prepare("SELECT * FROM techniques WHERE id = ? AND workspace_id = ?").get(id, viewer.workspaceId) as Row | undefined;
    if (!row || row.removed_at) throw new TechniqueError(404, `No technique ${id}.`);
    return row;
  }

  count(viewer: Viewer): number {
    if (viewer.role === "guest") return 0;
    return (this.db.prepare("SELECT COUNT(*) AS n FROM techniques WHERE workspace_id = ? AND removed_at IS NULL").get(viewer.workspaceId) as { n: number }).n;
  }

  /** The most used first, then the newest. */
  list(viewer: Viewer, query: { q?: string; result?: string } = {}): TechniqueCard[] {
    this.mustBeTeam(viewer);
    const rows = this.db.prepare("SELECT * FROM techniques WHERE workspace_id = ? AND removed_at IS NULL ORDER BY updated_at DESC").all(viewer.workspaceId) as unknown as Row[];
    const words = plain(query.q ?? "").split(/\s+/).filter(Boolean);
    const kept = rows.filter((row) => {
      if (query.result && (JSON.parse(row.data) as Recipe).result !== query.result) return false;
      if (!words.length) return true;
      const all = plain(row.data);
      return words.every((w) => all.includes(w));
    });
    const uses = this.numbers(kept.map((r) => r.id));
    return kept.map((row) => this.card(row, uses.get(row.id))).sort((a, b) => b.uses - a.uses);
  }

  get(viewer: Viewer, id: string, version?: number): TechniqueFull {
    const row = this.row(viewer, id);
    let data = row.data;
    if (version && version !== row.version) {
      const old = this.db.prepare("SELECT data FROM technique_versions WHERE technique_id = ? AND version = ?").get(id, version) as { data: string } | undefined;
      if (!old) throw new TechniqueError(404, `No version ${version} of ${id}.`);
      data = old.data;
    }
    const recipe = JSON.parse(data) as Recipe;
    const uses = this.db.prepare("SELECT * FROM technique_uses WHERE technique_id = ? ORDER BY at DESC").all(id) as unknown as UseRow[];
    const mine = uses.filter((u) => u.user_id === viewer.userId);
    const tried = uses.filter((u) => u.subject);
    const seen = tried.filter((u) => !u.project_id || this.library.canSeeFolder(viewer, u.project_id));
    const names = this.names([row.created_by, ...uses.map((u) => u.user_id)]);
    const project = (folderId: string | null) => {
      const f = folderId && this.library.canSeeFolder(viewer, folderId) ? this.library.folder(folderId) : null;
      return f ? { id: f.id, name: f.name } : null;
    };
    const versions = this.db.prepare("SELECT version, change, user_id, agent, at FROM technique_versions WHERE technique_id = ? ORDER BY version DESC").all(id) as { version: number; change: string | null; user_id: string; agent: string | null; at: string }[];
    const authors = this.names(versions.map((v) => v.user_id));
    return {
      ...this.card(row, this.numbers([id]).get(id)),
      ...recipe,
      version: version ?? row.version,
      born_in: project(row.born_in),
      created_at: row.created_at,
      created_agent: row.created_agent,
      tried_on: seen.map((u) => ({
        subject: u.subject!,
        project: project(u.project_id),
        // It stays in its own project, whatever project the try was noted with.
        picture: u.picture_file && (this.access.openToTeam(u.picture_file) || this.access.mayOpen(viewer, u.picture_file)) ? this.picture(u.picture_kind, u.picture_file, u.poster_file) : null,
        stars: u.stars,
        words: u.words,
        by: names.get(u.user_id) ?? "",
        at: u.at,
      })),
      tried_elsewhere: tried.length - seen.length,
      versions: versions.map((v) => ({ version: v.version, change: v.change, by: authors.get(v.user_id) ?? "", agent: v.agent, at: v.at })),
      mine: { used: mine.length > 0, stars: mine.find((u) => u.stars)?.stars ?? null },
      can_change: this.mayChange(viewer, row),
    };
  }

  /** Whoever saved it, and those who lead the team. */
  private mayChange(viewer: Viewer, row: Row): boolean {
    return row.created_by === viewer.userId || viewer.role === "owner" || viewer.role === "admin";
  }

  async create(viewer: Viewer, who: Who, input: SaveInput): Promise<{ technique: TechniqueFull; advice: string[] }> {
    this.mustBeTeam(viewer);
    const recipe = readRecipe(input);
    const twin = this.sameTitle(viewer, recipe.title);
    if (twin) throw new TechniqueError(409, `The team already has a technique called "${twin.title}" [${twin.id}]. Pass technique to change that one, or choose another title if yours is really different.`, "exists");
    if (!recipe.stack.agent && who.agent) recipe.stack.agent = { need: null, tested_with: who.agent, note: null };
    const born = this.project(viewer, input.project_id);
    const picture = input.picture ? await this.copyPicture(viewer, input) : null;
    const id = `tec_${randomUUID()}`;
    const at = now();
    this.db
      .prepare(
        "INSERT INTO techniques (id, workspace_id, title, data, picture_kind, picture_file, poster_file, born_in, created_by, created_agent, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(id, viewer.workspaceId, recipe.title, JSON.stringify(recipe), picture?.kind ?? null, picture?.file ?? null, picture?.poster ?? null, born, viewer.userId, who.agent, at, at);
    this.keepVersion(id, 1, recipe, null, viewer.userId, who.agent, at);
    return { technique: this.get(viewer, id), advice: this.advice(viewer, recipe, picture !== null) };
  }

  async change(viewer: Viewer, who: Who, id: string, input: SaveInput): Promise<{ technique: TechniqueFull; advice: string[] }> {
    const why = text(input.change, "change", LIMITS.summary);
    const read = () => {
      const row = this.row(viewer, id);
      if (!this.mayChange(viewer, row)) {
        const author = this.names([row.created_by]).get(row.created_by) ?? "its author";
        throw new TechniqueError(403, `Only ${author} or an admin of the team can change "${row.title}". Tell them what you found, or save yours as a new technique under another title if the method is really different.`);
      }
      const before = JSON.parse(row.data) as Recipe;
      const recipe = readRecipe(input, before);
      const twin = this.sameTitle(viewer, recipe.title);
      if (twin && twin.id !== id) throw new TechniqueError(409, `Another technique is already called "${twin.title}" [${twin.id}].`, "exists");
      return { row, before, recipe, born: input.project_id ? this.project(viewer, input.project_id) : row.born_in };
    };
    // Refused before the picture is copied. Read again after: someone may have changed it meanwhile.
    read();
    const picture = input.picture ? await this.copyPicture(viewer, input) : null;
    const { row, before, recipe, born } = read();
    const dropped = picture !== null || input.picture === null;
    const same = JSON.stringify(before) === JSON.stringify(recipe);
    if (same && !dropped && born === row.born_in) return { technique: this.get(viewer, id), advice: this.advice(viewer, recipe, row.picture_file !== null) };
    // A new picture is not a new recipe: the version stays.
    const version = same ? row.version : row.version + 1;
    const at = now();
    this.db.exec("BEGIN");
    try {
      this.db
        .prepare("UPDATE techniques SET title = ?, data = ?, version = ?, born_in = ?, updated_at = ? WHERE id = ?")
        .run(recipe.title, JSON.stringify(recipe), version, born, at, id);
      if (!same) this.keepVersion(id, version, recipe, why, viewer.userId, who.agent, at);
      if (dropped) this.db.prepare("UPDATE techniques SET picture_kind = ?, picture_file = ?, poster_file = ? WHERE id = ?").run(picture?.kind ?? null, picture?.file ?? null, picture?.poster ?? null, id);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    if (dropped) for (const f of [row.picture_file, row.poster_file]) if (f) this.media.remove(row.workspace_id, f);
    return { technique: this.get(viewer, id), advice: this.advice(viewer, recipe, dropped ? picture !== null : row.picture_file !== null) };
  }

  /** Out of the list. Its content stays, so it can come back. */
  remove(viewer: Viewer, id: string): { id: string; title: string } {
    const row = this.row(viewer, id);
    if (!this.mayChange(viewer, row)) throw new TechniqueError(403, "Only its author or an admin of the team can take a technique out.");
    this.db.prepare("UPDATE techniques SET removed_at = ?, removed_by = ? WHERE id = ?").run(now(), viewer.userId, id);
    return { id, title: row.title };
  }
  /** What someone may bring back, by its id: for the "Undo" right after. */
  removed(viewer: Viewer, id: string): { id: string; title: string } | null {
    if (viewer.role === "guest") return null;
    const row = this.db.prepare("SELECT * FROM techniques WHERE id = ? AND workspace_id = ? AND removed_at IS NOT NULL").get(id, viewer.workspaceId) as Row | undefined;
    return row && this.mayChange(viewer, row) ? { id, title: row.title } : null;
  }
  restore(viewer: Viewer, id: string): TechniqueFull {
    this.mustBeTeam(viewer);
    if (!this.removed(viewer, id)) throw new TechniqueError(404, `No technique ${id} to bring back.`);
    this.db.prepare("UPDATE techniques SET removed_at = NULL, removed_by = NULL WHERE id = ?").run(id);
    return this.get(viewer, id);
  }

  // ---------- uses ----------

  /** Someone takes the technique, with their agent or by copying it. */
  use(viewer: Viewer, who: Who, id: string, input: { project_id?: unknown } = {}): TechniqueFull {
    this.row(viewer, id);
    this.currentUse(viewer, who, id, this.project(viewer, input.project_id));
    return this.get(viewer, id);
  }

  /** What the person thought of it, and what it was tried on. */
  rate(viewer: Viewer, who: Who, id: string, input: { stars?: unknown; words?: unknown; subject?: unknown; picture?: unknown; project_id?: unknown }): TechniqueFull {
    this.row(viewer, id);
    const stars = input.stars === undefined || input.stars === null ? null : Number(input.stars);
    if (stars !== null && !(Number.isInteger(stars) && stars >= 1 && stars <= 5)) throw new TechniqueError(400, "stars is a whole number from 1 to 5.");
    const words = text(input.words, "words", LIMITS.summary);
    const subject = text(input.subject, "tried_on", 80);
    if (stars === null && !words && !subject) throw new TechniqueError(400, "Send stars, words, or what it was tried on.");
    const project = this.project(viewer, input.project_id);
    const picture = input.picture ? this.findPicture(viewer, input.picture) : null;
    const use = this.currentUse(viewer, who, id, project, true);
    // Another subject in the same project is another try.
    const target = subject && use.subject && plain(use.subject) !== plain(subject) ? this.addUse(viewer, who, id, project ?? use.project_id) : use;
    this.db
      .prepare(
        "UPDATE technique_uses SET stars = COALESCE(?, stars), words = COALESCE(?, words), subject = COALESCE(?, subject), picture_kind = COALESCE(?, picture_kind), picture_file = COALESCE(?, picture_file), poster_file = CASE WHEN ? IS NULL THEN poster_file ELSE ? END, updated_at = ? WHERE id = ?",
      )
      .run(stars, words, subject, picture?.kind ?? null, picture?.file ?? null, picture?.file ?? null, picture?.poster ?? null, now(), target.id);
    return this.get(viewer, id);
  }

  /** The use going on for this person. `any`: a note given later goes with their last use, however old. */
  private currentUse(viewer: Viewer, who: Who, id: string, project: string | null, any = false): UseRow {
    const last = this.db.prepare("SELECT * FROM technique_uses WHERE technique_id = ? AND user_id = ? ORDER BY at DESC").all(id, viewer.userId) as unknown as UseRow[];
    const since = new Date(Date.now() - SAME_USE_HOURS * 3600_000).toISOString();
    const found = last.find((u) => (any || u.at > since) && (!project || !u.project_id || u.project_id === project));
    if (!found) return this.addUse(viewer, who, id, project);
    if ((project && !found.project_id) || (who.agent && !found.agent))
      this.db.prepare("UPDATE technique_uses SET project_id = COALESCE(project_id, ?), agent = COALESCE(agent, ?), updated_at = ? WHERE id = ?").run(project, who.agent, now(), found.id);
    return { ...found, project_id: found.project_id ?? project };
  }
  private addUse(viewer: Viewer, who: Who, id: string, project: string | null): UseRow {
    const use = `use_${randomUUID()}`;
    const at = now();
    this.db
      .prepare("INSERT INTO technique_uses (id, technique_id, workspace_id, user_id, agent, project_id, at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(use, id, viewer.workspaceId, viewer.userId, who.agent, project, at, at);
    return this.db.prepare("SELECT * FROM technique_uses WHERE id = ?").get(use) as unknown as UseRow;
  }

  /** How many uses, and the average of each person's last stars: someone who tries it ten times counts once. */
  private numbers(ids: string[]): Map<string, { uses: number; rating: TechniqueCard["rating"] }> {
    const out = new Map<string, { uses: number; rating: TechniqueCard["rating"] }>();
    if (!ids.length) return out;
    const rows = this.db.prepare(`SELECT technique_id, user_id, stars FROM technique_uses WHERE technique_id IN (${ids.map(() => "?").join(",")}) ORDER BY updated_at`).all(...ids) as { technique_id: string; user_id: string; stars: number | null }[];
    const stars = new Map<string, Map<string, number>>();
    for (const r of rows) {
      const n = out.get(r.technique_id) ?? { uses: 0, rating: null };
      n.uses++;
      out.set(r.technique_id, n);
      if (r.stars) stars.set(r.technique_id, (stars.get(r.technique_id) ?? new Map<string, number>()).set(r.user_id, r.stars));
    }
    for (const [id, by] of stars) out.get(id)!.rating = { average: Math.round(([...by.values()].reduce((a, b) => a + b, 0) / by.size) * 10) / 10, count: by.size };
    return out;
  }

  // ---------- pictures ----------

  /** The file someone means, if they may see it: the light version when the library made one. */
  private findPicture(viewer: Viewer, ref: unknown): Picture {
    const said = String(ref);
    const id = /\b(mit_[\w-]+|med_[a-f0-9]{32})/.exec(said)?.[1];
    if (!id) throw new TechniqueError(400, "picture must be a media of the library (mit_…) or a file of this space (med_…, or its address). Send it first with add_media or add_file.");
    const fileOf = (url: string | null) => (url ? (/(med_[a-f0-9]{32})/.exec(url)?.[1] ?? null) : null);
    const item = id.startsWith("mit_") ? id : this.mediatheque.byFile(viewer.workspaceId, id);
    if (item) {
      const m = this.mediatheque.get(viewer, item);
      if (m.kind !== "image" && m.kind !== "video") throw new TechniqueError(400, `"${m.name}" is neither an image nor a film.`);
      if (!m.preview_url && ["pending", "working"].includes(m.preview_state)) throw new TechniqueError(409, `The light version of "${m.name}" is being made. Try again in a minute.`);
      const file = fileOf(m.preview_url) ?? fileOf(m.original.download_url);
      if (!file) throw new TechniqueError(409, `"${m.name}" has no version to show here: its original is kept elsewhere.`);
      return { kind: m.kind, file, poster: m.kind === "video" ? fileOf(m.thumb_url) : null };
    }
    const f = this.media.get(viewer, id);
    if (f.state !== "complete") throw new TechniqueError(409, `"${f.name}" is still on its way (${f.received} of ${f.bytes} bytes). Try again once it is complete.`);
    if (!/^(image|video)\//.test(f.mime)) throw new TechniqueError(400, `"${f.name}" is neither an image nor a film.`);
    return { kind: f.mime.startsWith("video/") ? "video" : "image", file: f.id, poster: null };
  }

  /** The technique's own copy. The team will see it, whoever may open the project it comes from. */
  private async copyPicture(viewer: Viewer, input: SaveInput): Promise<Picture> {
    const from = this.findPicture(viewer, input.picture);
    if (input.share_picture !== true && !this.access.openToTeam(from.file))
      throw new TechniqueError(409, "This picture comes from a project that is not open to the whole team, and a technique is. Ask the person if everyone in the team may see it. If yes, call again with share_picture: true. If not, give another picture, or none.", "closed_picture");
    const file = this.media.duplicate(viewer, from.file);
    const poster = from.kind === "video" ? ((await this.still(viewer, file.id)) ?? (from.poster ? this.media.duplicate(viewer, from.poster) : null)) : null;
    return { kind: from.kind, file: file.id, poster: poster?.id ?? null };
  }

  /** The image shown before a film plays: larger than the library's, and never an empty one when there is better. */
  private async still(viewer: Viewer, film: string): Promise<{ id: string } | null> {
    const path = this.media.localPath(viewer.workspaceId, film);
    if (!path) return null;
    const work = mkdtempSync(join(tmpdir(), "dada-still-"));
    try {
      const image = await bestStill(path, work);
      return image ? await this.media.adopt(viewer, image, { name: "image.jpg", mime: "image/jpeg" }) : null;
    } catch {
      return null;
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }

  private picture(kind: "image" | "video" | null, file: string | null, poster: string | null): TechniqueCard["picture"] {
    const url = (id: string | null) => {
      const f = id ? (this.db.prepare("SELECT id, name FROM media_files WHERE id = ? AND state = 'complete'").get(id) as { id: string; name: string } | undefined) : undefined;
      return f ? `/id/media/${f.id}/${encodeURIComponent(f.name)}` : null;
    };
    const main = url(file);
    return main && kind ? { kind, url: main, poster_url: url(poster) } : null;
  }

  // ---------- helpers ----------

  private card(row: Row, n: { uses: number; rating: TechniqueCard["rating"] } | undefined): TechniqueCard {
    const r = JSON.parse(row.data) as Recipe;
    return {
      id: row.id,
      title: r.title,
      summary: r.summary,
      result: r.result,
      starts_from: r.starts_from,
      tools: r.tools,
      ordinary_computer: r.ordinary_computer,
      picture: this.picture(row.picture_kind, row.picture_file, row.poster_file),
      uses: n?.uses ?? 0,
      rating: n?.rating ?? null,
      version: row.version,
      updated_at: row.updated_at,
      created_by: { id: row.created_by, name: this.names([row.created_by]).get(row.created_by) ?? "" },
      link: `/id/techniques/${row.id}`,
    };
  }
  private advice(viewer: Viewer, recipe: Recipe, hasPicture: boolean): string[] {
    return adviceOn(recipe, [...this.library.visibleFolders(viewer).values()].filter((f) => !f.parent_id).map((f) => f.name), hasPicture);
  }
  private sameTitle(viewer: Viewer, title: string): { id: string; title: string } | undefined {
    const rows = this.db.prepare("SELECT id, title FROM techniques WHERE workspace_id = ? AND removed_at IS NULL").all(viewer.workspaceId) as { id: string; title: string }[];
    return rows.find((r) => plain(r.title) === plain(title));
  }
  /** The project of a folder the person sees. */
  private project(viewer: Viewer, folderId: unknown): string | null {
    if (!folderId) return null;
    const id = String(folderId);
    if (!this.library.canSeeFolder(viewer, id)) throw new TechniqueError(404, `No project ${id}.`);
    return this.library.projectIdOf(id);
  }
  private names(ids: string[]): Map<string, string> {
    const out = new Map<string, string>();
    for (const id of new Set(ids)) {
      const u = this.db.prepare("SELECT name, email FROM users WHERE id = ?").get(id) as { name: string; email: string } | undefined;
      if (u) out.set(id, u.name || u.email);
    }
    return out;
  }
  private keepVersion(id: string, version: number, recipe: Recipe, change: string | null, userId: string, agent: string | null, at: string): void {
    this.db.prepare("INSERT INTO technique_versions (technique_id, version, data, change, user_id, agent, at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(id, version, JSON.stringify(recipe), change, userId, agent, at);
  }
}
