import { createHash, randomUUID } from "node:crypto";
import { createReadStream, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Library, Viewer } from "./library.ts";
import type { MediaAccess } from "./media-access.ts";
import type { Media } from "./media.ts";
import type { Mediatheque } from "./mediatheque.ts";
import { cleanName } from "./media.ts";
import { bestStill } from "./previews.ts";
import { LIMITS, lines, namesIn, plain, text, TechniqueError } from "./technique-fields.ts";
import { refuseSecrets } from "./technique-secrets.ts";
import { isNew, oneNameEach, readStages, remarksOn, saidIn, stageWords, type HowLine, type NewFile, type Stage, type StageDraft, type StageFile, type StagePicture } from "./technique-stages.ts";

export { plain, TechniqueError } from "./technique-fields.ts";

/**
 * Techniques, shown to people as « Skills »: recipes the team keeps, to use again in any project.
 *
 * A technique lives at the root of the organisation, never in a project. It says what you give, what you
 * choose, how it is made, stage by stage (technique-stages.ts), and what it takes (software, AI, machine, cost,
 * time, agent). It is written for any subject: what changed from one project to the next is a choice, in
 * brackets in the prompt. Agents write it from the conversation that found it, and note what they know:
 * what nobody noted is never made up. The first ones have a flat list of steps in place of stages; they still work.
 *
 * It has one picture, an image or a film. The team sees it, so it is a copy: the file in its project can go
 * away, or close, without changing the technique. A picture from a project that is not open to the whole
 * team is only taken once the person said yes.
 *
 * Each use is one line: who, with which agent, in which project, on what, how many stars. « Refait sur »,
 * the count and the rating come from there. Someone who may not see a project sees nothing of what was
 * tried in it. An agent that got stuck says at which stage and what was missing (technique_gaps): the note stays
 * on the stage, for the whole team, until a new version answers it.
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
  /** How it is made. Empty in the first techniques, which have steps and watch instead. */
  stages: Stage[];
  steps: string[];
  watch: string[];
  stack: Partial<Record<StackKey, Need>>;
  /** Short names of what it uses, to filter: Blender, Python… */
  tools: string[];
  /** How long it takes, all together: "About 2 days". */
  time: string | null;
  /** true: an ordinary computer is enough. null: nobody noted it. */
  ordinary_computer: boolean | null;
  /** What it has not been tried on yet. */
  untried: string | null;
  prompt: string | null;
}

/** As an agent sent it: its new pictures and files are not copied yet. */
export interface RecipeDraft extends Omit<Recipe, "stages"> {
  stages: StageDraft[];
}

type Shown = { kind: "image" | "video"; url: string; poster_url: string | null };
/** What an agent was missing at a stage. */
export interface Gap {
  id: string;
  missing: string;
  by: string;
  agent: string | null;
  at: string;
  /** The version that answers it. */
  solved: { version: number; at: string } | null;
}
export interface StageView extends Omit<Stage, "files" | "accepted" | "refused"> {
  /** `text`: a script, settings… that opens as a text. */
  files: { id: string; name: string; note: string | null; bytes: number; url: string; text: boolean }[];
  accepted: (Shown & { caption: string | null; label: string | null }) | null;
  refused: (Shown & { caption: string | null; label: string | null }) | null;
  gaps: Gap[];
}
export type { HowLine, Stage };

export interface TechniqueCard {
  id: string;
  title: string;
  summary: string;
  result: Result;
  starts_from: string | null;
  tools: string[];
  ordinary_computer: boolean | null;
  picture: Shown | null;
  uses: number;
  /** How many times someone made something with it, and said what. */
  made_again: number;
  stage_count: number;
  file_count: number;
  rating: { average: number; count: number } | null;
  version: number;
  updated_at: string;
  created_by: { id: string; name: string };
  link: string;
}
export interface Try {
  subject: string;
  project: { id: string; name: string } | null;
  picture: Shown | null;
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
export interface TechniqueFull extends TechniqueCard, Omit<Recipe, "stages"> {
  stages: StageView[];
  /** What was missing, when it is not about one of its stages. */
  gaps: Gap[];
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
  /** The person agreed that the whole team gets a file from a closed project. */
  share_files?: unknown;
  /** The agent read the remarks on its stages, and saves them as they are. */
  checked?: unknown;
  /** The gaps this change answers (gap_…). */
  solved?: unknown;
  /** The project it came from (id). */
  project_id?: unknown;
  /** What changed, in one sentence. */
  change?: unknown;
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
CREATE TABLE IF NOT EXISTS technique_gaps (
  id TEXT PRIMARY KEY,
  technique_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  stage_id TEXT,
  missing TEXT NOT NULL,
  user_id TEXT NOT NULL,
  agent TEXT,
  at TEXT NOT NULL,
  solved_version INTEGER,
  solved_at TEXT
);
CREATE INDEX IF NOT EXISTS technique_gaps_t ON technique_gaps(technique_id, at);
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
interface GapRow {
  id: string;
  stage_id: string | null;
  missing: string;
  user_id: string;
  agent: string | null;
  at: string;
  solved_version: number | null;
  solved_at: string | null;
}
interface Picture {
  kind: "image" | "video";
  /** What to show: the light version when there is one. */
  file: string;
  poster: string | null;
}

interface Numbers {
  uses: number;
  made_again: number;
  rating: TechniqueCard["rating"];
}
/** The files copied while a technique is saved: taken out again when the save is refused. */
class Copies {
  readonly made: string[] = [];
  keep<T extends { id: string } | null>(file: T): T {
    if (file) this.made.push(file.id);
    return file;
  }
}
/** What became of what was sent, by its address or its text. */
interface Filed {
  pictures: Map<string, Omit<StagePicture, "caption" | "label">>;
  files: Map<string, Omit<StageFile, "note">>;
}
/** The same name, whatever the capitals and the accents, and the same content. */
const sameFile = (name: string, sum: string | null) => `${plain(name)}\n${sum}`;
const fileKey = (f: { from: string | null; text: string | null; name: string | null }) => `${f.name ?? ""}\n${f.from ?? f.text ?? ""}`;

/** The same person, the same technique and the same project within a day is one use: reading it again to go on is not using it twice. */
const SAME_USE_HOURS = 24;

const now = () => new Date().toISOString();

// ---------- reading what an agent sends ----------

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

/** A recipe as it was kept. The first ones have no stages and no time. */
function kept(data: string): Recipe {
  const r = JSON.parse(data) as Recipe;
  return { ...r, stages: r.stages ?? [], time: r.time ?? null };
}

/** A whole recipe from what was sent; with `before`, what is not sent stays. */
export function readRecipe(input: SaveInput, before?: Recipe): RecipeDraft {
  // Stages take the place of the flat list. An agent that only knows the old form must not bring it back.
  const staged = Array.isArray(input.stages) ? input.stages.length > 0 : Boolean(before?.stages.length) && input.stages !== null;
  const flat = (["steps", "watch"] as const).filter((k) => lines(input[k], k).length);
  if (staged && flat.length)
    throw new TechniqueError(400, `This technique is written in stages, so it has no ${flat.join(" and no ")}: put each of these lines in the stage it belongs to (how, or trap). Send stages with the ids of those that change.`);
  const has = (k: keyof Recipe) => Object.hasOwn(input, k) && input[k] !== undefined;
  const pick = <K extends keyof Recipe>(k: K, read: () => Recipe[K]): Recipe[K] => (before && !has(k) ? before[k] : read());
  const stages = has("stages") ? readStages(input.stages, before?.stages) : (before?.stages ?? []);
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
    stages,
    // The version before keeps them.
    steps: stages.length ? [] : pick("steps", () => lines(input.steps, "steps")),
    watch: stages.length ? [] : pick("watch", () => lines(input.watch, "watch")),
    // A line of the stack is changed on its own: the others stay.
    stack: before && has("stack") ? { ...before.stack, ...stack(input.stack) } : pick("stack", () => stack(input.stack)),
    tools: pick("tools", () => [...new Set(lines(input.tools, "tools"))].slice(0, 12)),
    time: pick("time", () => text(input.time, "time", LIMITS.time)),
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
export function adviceOn(r: RecipeDraft, names: string[], hasPicture: boolean): string[] {
  const out: string[] = [];
  const left = namesIn([r.title, r.summary, r.prompt, r.untried, r.time, ...r.gives, ...r.steps, ...r.watch, ...r.choices.flatMap((c) => [c.name, ...c.examples]), ...r.stages.flatMap(stageWords)].filter(Boolean).join("\n"), names);
  if (left.length) out.push(`The text still names ${left.map((n) => `"${n}"`).join(", ")}, a project of the team. A technique works for any subject: replace it by a choice.`);
  if (!r.stages.length)
    out.push(
      r.steps.length
        ? "It is a flat list of steps. Someone else's agent will not know why, how much, or what a bad result looks like. Write it again in 2 to 6 stages (stages), as the guide dada-technique shows."
        : "There is no stage. Someone who was not there cannot do it again: say how it is made in 2 to 6 stages (stages).",
    );
  if (r.prompt && r.choices.length && !r.stages.length) {
    const prompt = plain(r.prompt);
    const absent = r.choices.filter((c) => !prompt.includes(`[${plain(c.name)}]`));
    if (absent.length) out.push(`The prompt does not hold ${absent.map((c) => `[${c.name}]`).join(", ")}. Write each choice in brackets in the prompt, with the same name, where its words go.`);
  }
  if (!r.choices.length) out.push("There is no choice yet. What would someone change for their own subject? Each answer is a choice.");
  const missing = [...STACK.filter((k) => !r.stack[k]).map((k) => STACK_WORDS[k]), ...(r.time ? [] : ["how long it takes"])];
  if (missing.length) out.push(`Not noted: ${missing.join(", ")}. Add only what you know for sure, or ask the person once.`);
  if (!hasPicture) out.push("There is no picture. One image or one film of the result makes it easy to find again (picture).");
  return out;
}

/** Every word of a recipe, to search in. The addresses of its files are not words. */
function words(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(words);
  if (value && typeof value === "object") return Object.entries(value).flatMap(([k, v]) => (["id", "file", "poster", "kind"].includes(k) ? [] : words(v)));
  return [];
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
    const asked = plain(query.q ?? "").split(/\s+/).filter(Boolean);
    const found = rows.filter((row) => {
      const recipe = kept(row.data);
      if (query.result && recipe.result !== query.result) return false;
      const all = asked.length ? plain(words(recipe).join("\n")) : "";
      return asked.every((w) => all.includes(w));
    });
    const uses = this.numbers(found.map((r) => r.id));
    return found.map((row) => this.card(row, uses.get(row.id))).sort((a, b) => b.uses - a.uses);
  }

  get(viewer: Viewer, id: string, version?: number): TechniqueFull {
    const row = this.row(viewer, id);
    let data = row.data;
    if (version && version !== row.version) {
      const old = this.db.prepare("SELECT data FROM technique_versions WHERE technique_id = ? AND version = ?").get(id, version) as { data: string } | undefined;
      if (!old) throw new TechniqueError(404, `No version ${version} of ${id}.`);
      data = old.data;
    }
    const recipe = kept(data);
    const gaps = this.gaps(id);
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
      stages: recipe.stages.map((s) => this.stage(s, gaps.filter((g) => g.stage === s.id).map((g) => g.gap))),
      gaps: gaps.filter((g) => !recipe.stages.some((s) => s.id === g.stage)).map((g) => g.gap),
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
    const draft = readRecipe(input);
    const twin = this.sameTitle(viewer, draft.title);
    if (twin) throw new TechniqueError(409, `The team already has a technique called "${twin.title}" [${twin.id}]. Pass technique to change that one, or choose another title if yours is really different.`, "exists");
    if (!draft.stack.agent && who.agent) draft.stack.agent = { need: null, tested_with: who.agent, note: null };
    const born = this.project(viewer, input.project_id);
    this.checkStages(viewer, draft, [], input);
    const copies = new Copies();
    try {
      const picture = input.picture ? await this.copyPicture(viewer, input, copies) : null;
      const recipe = this.withCopies(draft, await this.copyStages(viewer, draft.stages, [], input, copies));
      const id = `tec_${randomUUID()}`;
      const at = now();
      this.db
        .prepare(
          "INSERT INTO techniques (id, workspace_id, title, data, picture_kind, picture_file, poster_file, born_in, created_by, created_agent, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(id, viewer.workspaceId, recipe.title, JSON.stringify(recipe), picture?.kind ?? null, picture?.file ?? null, picture?.poster ?? null, born, viewer.userId, who.agent, at, at);
      this.keepVersion(id, 1, recipe, null, viewer.userId, who.agent, at);
      return { technique: this.get(viewer, id), advice: this.advice(viewer, recipe, picture !== null) };
    } catch (error) {
      for (const f of copies.made) this.media.remove(viewer.workspaceId, f);
      throw error;
    }
  }

  async change(viewer: Viewer, who: Who, id: string, input: SaveInput): Promise<{ technique: TechniqueFull; advice: string[] }> {
    const why = text(input.change, "change", LIMITS.summary);
    const read = () => {
      const row = this.row(viewer, id);
      if (!this.mayChange(viewer, row)) {
        const author = this.names([row.created_by]).get(row.created_by) ?? "its author";
        throw new TechniqueError(403, `Only ${author} or an admin of the team can change "${row.title}". Tell them what you found, or save yours as a new technique under another title if the method is really different.`);
      }
      const before = kept(row.data);
      const draft = readRecipe(input, before);
      const twin = this.sameTitle(viewer, draft.title);
      if (twin && twin.id !== id) throw new TechniqueError(409, `Another technique is already called "${twin.title}" [${twin.id}].`, "exists");
      return { row, before, draft, solved: this.openGaps(id, input.solved), born: input.project_id ? this.project(viewer, input.project_id) : row.born_in };
    };
    // Refused before anything is copied. Read again after: someone may have changed it meanwhile.
    const first = read();
    this.checkStages(viewer, first.draft, first.before.stages, input);
    const copies = new Copies();
    try {
      const picture = input.picture ? await this.copyPicture(viewer, input, copies) : null;
      const files = await this.copyStages(viewer, first.draft.stages, first.before.stages, input, copies);
      const { row, before, draft, solved, born } = read();
      const recipe = this.withCopies(draft, files);
      const dropped = picture !== null || input.picture === null;
      const same = JSON.stringify(readRecipe({}, before)) === JSON.stringify(recipe);
      if (same && !dropped && !solved.length && born === row.born_in) {
        // Someone else saved the same thing meanwhile: these copies serve nobody.
        for (const f of copies.made) this.media.remove(viewer.workspaceId, f);
        return { technique: this.get(viewer, id), advice: this.advice(viewer, recipe, row.picture_file !== null) };
      }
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
        for (const gap of solved) this.db.prepare("UPDATE technique_gaps SET solved_version = ?, solved_at = ? WHERE id = ?").run(version, at, gap);
        this.db.exec("COMMIT");
      } catch (error) {
        this.db.exec("ROLLBACK");
        throw error;
      }
      if (dropped) for (const f of [row.picture_file, row.poster_file]) if (f) this.media.remove(row.workspace_id, f);
      const advice = this.advice(viewer, recipe, dropped ? picture !== null : row.picture_file !== null);
      if (before.steps.length && recipe.stages.length) advice.unshift(`The stages took the place of the old list of steps and warnings. Version ${row.version} keeps it: read it once more, and check that nothing useful is missing.`);
      if (!before.stages.length && recipe.prompt && recipe.stages.some((s) => s.prompt)) advice.unshift("The general prompt is still there, next to those of the stages. If they say it all, take it out with prompt: null.");
      return { technique: this.get(viewer, id), advice };
    } catch (error) {
      for (const f of copies.made) this.media.remove(viewer.workspaceId, f);
      throw error;
    }
  }

  /** What stops the stages from being saved: a key in a file, then what is vague, unless the agent checked it. */
  private checkStages(viewer: Viewer, draft: RecipeDraft, before: Stage[], input: SaveInput): void {
    const { stages, prompt, stack, ...rest } = draft;
    const top = Object.entries({ ...rest, ...Object.fromEntries(Object.entries(stack).map(([k, v]) => [`stack.${k}`, v])) });
    refuseSecrets([["The prompt", prompt], ...top.flatMap(([k, v]) => words(v).map((w) => [k, w] as const)), ["change", typeof input.change === "string" ? input.change : null], ...saidIn(stages)]);
    if (input.checked === true) return;
    const remarks = remarksOn(draft.stages, before, { tools: draft.tools, names: this.projects(viewer), visual: ["image", "film", "3d", "page"].includes(draft.result) });
    if (remarks.length)
      throw new TechniqueError(
        422,
        `Nothing was saved yet. Make these clear, then send it again:\n${remarks.map((r) => `- ${r}`).join("\n")}\nWrite what was really used; if nobody knows, write "not noted". When a remark does not fit this technique, send it again with checked: true.`,
        "unclear",
      );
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
  rate(viewer: Viewer, who: Who, id: string, input: { stars?: unknown; words?: unknown; subject?: unknown; picture?: unknown; project_id?: unknown; stuck?: unknown }): TechniqueFull {
    const stages = kept(this.row(viewer, id).data).stages;
    const stars = input.stars === undefined || input.stars === null ? null : Number(input.stars);
    if (stars !== null && !(Number.isInteger(stars) && stars >= 1 && stars <= 5)) throw new TechniqueError(400, "stars is a whole number from 1 to 5.");
    const words = text(input.words, "words", LIMITS.summary);
    const subject = text(input.subject, "tried_on", 80);
    const stuck = this.readStuck(viewer, stages, input.stuck);
    refuseSecrets([["words", words], ["tried_on", subject], ...stuck.map((g) => ["stuck", g.missing] as const)]);
    if (stars === null && !words && !subject && !stuck.length) throw new TechniqueError(400, "Send stars, words, what it was tried on, or where you got stuck.");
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
    // Said again after it was solved, it is open again.
    const noted = new Set(this.gaps(id).filter((g) => !g.gap.solved).map((g) => `${g.stage} ${plain(g.gap.missing)}`));
    for (const g of stuck) {
      const key = `${g.stage} ${plain(g.missing)}`;
      if (noted.has(key)) continue;
      noted.add(key);
      this.db
        .prepare("INSERT INTO technique_gaps (id, technique_id, workspace_id, stage_id, missing, user_id, agent, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .run(`gap_${randomUUID()}`, id, viewer.workspaceId, g.stage, g.missing, viewer.userId, who.agent, now());
    }
    return this.get(viewer, id);
  }

  /** Where an agent got stuck: the stage by its id, its number or its title, and what was missing there. */
  private readStuck(viewer: Viewer, stages: Stage[], value: unknown): { stage: string | null; missing: string }[] {
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value)) throw new TechniqueError(400, "stuck must be a list of {stage, missing}.");
    if (value.length > 12) throw new TechniqueError(400, "stuck: 12 at most. Keep what cost you the most.");
    return value.map((v) => {
      const one = (v ?? {}) as { stage?: unknown; missing?: unknown };
      const missing = text(one.missing, "stuck.missing", LIMITS.summary, true)!;
      const left = namesIn(missing, this.projects(viewer));
      if (left.length) throw new TechniqueError(422, `"${missing}" names ${left.map((n) => `"${n}"`).join(", ")}, a project, and the whole team reads this note. Say what was missing for any subject.`, "unclear");
      if (one.stage === undefined || one.stage === null || one.stage === "" || !stages.length) return { stage: null, missing };
      const said = plain(String(one.stage));
      const at = stages.find((s, i) => s.id === String(one.stage) || String(i + 1) === said || plain(s.title) === said);
      if (!at) throw new TechniqueError(400, `There is no stage "${String(one.stage)}". Its stages: ${stages.map((s, i) => `${i + 1}. "${s.title}" [${s.id}]`).join(", ")}.`);
      return { stage: at.id, missing };
    });
  }

  private gaps(id: string): { stage: string | null; gap: Gap }[] {
    const rows = this.db.prepare("SELECT * FROM technique_gaps WHERE technique_id = ? ORDER BY at").all(id) as unknown as GapRow[];
    const names = this.names(rows.map((r) => r.user_id));
    return rows.map((r) => ({ stage: r.stage_id, gap: { id: r.id, missing: r.missing, by: names.get(r.user_id) ?? "", agent: r.agent, at: r.at, solved: r.solved_version ? { version: r.solved_version, at: r.solved_at! } : null } }));
  }

  /** The gaps a change answers. */
  private openGaps(id: string, value: unknown): string[] {
    const asked = lines(value, "solved");
    if (!asked.length) return [];
    const open = this.gaps(id).filter((g) => !g.gap.solved).map((g) => g.gap.id);
    const wrong = asked.find((g) => !open.includes(g));
    if (wrong) throw new TechniqueError(400, `There is no open gap ${wrong} on this technique.${open.length ? ` Open: ${open.join(", ")}.` : ""}`);
    return [...new Set(asked)];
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
  private numbers(ids: string[]): Map<string, Numbers> {
    const out = new Map<string, Numbers>();
    if (!ids.length) return out;
    const rows = this.db.prepare(`SELECT technique_id, user_id, stars, subject FROM technique_uses WHERE technique_id IN (${ids.map(() => "?").join(",")}) ORDER BY updated_at`).all(...ids) as { technique_id: string; user_id: string; stars: number | null; subject: string | null }[];
    const stars = new Map<string, Map<string, number>>();
    for (const r of rows) {
      const n = out.get(r.technique_id) ?? { uses: 0, made_again: 0, rating: null };
      n.uses++;
      if (r.subject) n.made_again++;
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
  private async copyPicture(viewer: Viewer, input: SaveInput, copies: Copies, ref: unknown = input.picture): Promise<Picture> {
    const from = this.findPicture(viewer, ref);
    if (!this.access.mayTake(viewer, from.file)) throw new TechniqueError(404, `No picture ${String(ref)}.`);
    if (input.share_picture !== true && !this.access.openToTeam(from.file))
      throw new TechniqueError(409, "This picture comes from a project that is not open to the whole team, and a technique is. Ask the person if everyone in the team may see it. If yes, call again with share_picture: true. If not, give another picture, or none.", "closed_picture");
    // Nothing of its name is kept: it may say which client it is from.
    const named = (id: string) => `picture${/\.[a-z0-9]{2,4}$/i.exec((this.db.prepare("SELECT name FROM media_files WHERE id = ?").get(id) as { name: string } | undefined)?.name ?? "")?.[0] ?? ""}`;
    const file = copies.keep(this.media.duplicate(viewer, from.file, named(from.file)));
    const poster = from.kind === "video" ? (copies.keep(await this.still(viewer, file.id)) ?? (from.poster ? copies.keep(this.media.duplicate(viewer, from.poster, named(from.poster))) : null)) : null;
    return { kind: from.kind, file: file.id, poster: poster?.id ?? null };
  }

  /** The original someone means, if they may take it along. */
  private findFile(viewer: Viewer, ref: string): { id: string; name: string; bytes: number; mime: string } {
    const id = /\b(mit_[\w-]+|med_[a-f0-9]{32})/.exec(ref)?.[1];
    if (!id) throw new TechniqueError(400, `files: "${ref.slice(0, 80)}" is not a file of this space (med_…, mit_… or its address). Send a script or settings as text; send another file first with add_file.`);
    const item = id.startsWith("mit_") ? id : this.mediatheque.byFile(viewer.workspaceId, id);
    const m = item ? this.mediatheque.get(viewer, item) : null;
    const original = m ? /(med_[a-f0-9]{32})/.exec(m.original.download_url ?? "")?.[1] : id;
    if (!original) throw new TechniqueError(409, `"${m!.name}" cannot be copied here: its original is kept elsewhere.`);
    const f = this.media.get(viewer, original);
    if (!this.access.mayTake(viewer, original)) throw new TechniqueError(404, `No file ${id}.`);
    if (f.state !== "complete") throw new TechniqueError(409, `"${f.name}" is still on its way (${f.received} of ${f.bytes} bytes). Try again once it is complete.`);
    return f;
  }

  /**
   * Copies what the stages bring that is new. What the technique already has is not copied twice: an agent that
   * sends the same script again changes nothing.
   */
  private async copyStages(viewer: Viewer, stages: StageDraft[], before: Stage[], input: SaveInput, copies: Copies): Promise<Filed> {
    const out: Filed = { pictures: new Map(), files: new Map() };
    const sum = (file: string) => this.sumOf(file);
    const files = new Map<string, Omit<StageFile, "note">>(before.flatMap((s) => s.files).map((f) => [sameFile(f.name, sum(f.file)), f]));
    const pictures = new Map<string | null, Omit<StagePicture, "caption" | "label">>(before.flatMap((s) => [s.accepted, s.refused]).flatMap((p) => (p ? [[sum(p.file), p] as const] : [])));
    for (const s of stages) {
      for (const p of [s.accepted, s.refused]) {
        if (!p || !isNew(p) || out.pictures.has(p.from)) continue;
        const hash = sum(this.findPicture(viewer, p.from).file);
        const { kind, file, poster } = (hash && pictures.get(hash)) || (await this.copyPicture(viewer, input, copies, p.from));
        if (hash) pictures.set(hash, { kind, file, poster });
        out.pictures.set(p.from, { kind, file, poster });
      }
      for (const f of s.files) {
        if (!isNew(f) || out.files.has(fileKey(f))) continue;
        const file = await this.copyFile(viewer, f, files, input, copies);
        out.files.set(fileKey(f), file);
        // Another stage may send it too, under the same name in other capitals.
        files.set(sameFile(file.name, sum(file.file)), file);
      }
    }
    return out;
  }
  private sumOf(file: string): string | null {
    return (this.db.prepare("SELECT sha256 FROM media_files WHERE id = ?").get(file) as { sha256: string | null } | undefined)?.sha256 ?? null;
  }
  private async copyFile(viewer: Viewer, f: NewFile, own: Map<string, Omit<StageFile, "note">>, input: SaveInput, copies: Copies): Promise<Omit<StageFile, "note">> {
    if (f.text !== null) {
      const name = cleanName(f.name!);
      const has = own.get(sameFile(name, createHash("sha256").update(f.text).digest("hex")));
      if (has) return { file: has.file, name: has.name, bytes: has.bytes };
      const work = mkdtempSync(join(tmpdir(), "dada-file-"));
      try {
        const path = join(work, "file");
        writeFileSync(path, f.text);
        // Always a text, whatever its name says: nothing a browser would run.
        const made = copies.keep(await this.media.adopt(viewer, path, { name, mime: "text/plain; charset=utf-8" }));
        return { file: made.id, name, bytes: made.bytes };
      } finally {
        rmSync(work, { recursive: true, force: true });
      }
    }
    const from = this.findFile(viewer, f.from!);
    const name = f.name ? cleanName(f.name) : from.name;
    const sum = this.sumOf(from.id);
    const has = sum ? own.get(sameFile(name, sum)) : undefined;
    if (has) return { file: has.file, name: has.name, bytes: has.bytes };
    if (input.share_files !== true && !this.access.openToTeam(from.id))
      throw new TechniqueError(409, `"${from.name}" comes from a project that is not open to the whole team, and a technique is. Ask the person if everyone in the team may have this file. If yes, call again with share_files: true. If not, leave it out.`, "closed_file");
    if (/^(text\/|application\/x-subrip|image\/svg)/.test(from.mime)) await this.readForSecrets(viewer, from.id, name);
    const made = copies.keep(this.media.duplicate(viewer, from.id, name));
    return { file: made.id, name, bytes: made.bytes };
  }
  /** A text that was sent before. Piece by piece, as it can be long; the end of a piece is read again with the next one. */
  private async readForSecrets(viewer: Viewer, id: string, name: string): Promise<void> {
    const path = this.media.localPath(viewer.workspaceId, id);
    if (!path) throw new TechniqueError(404, `"${name}" is not here any more.`);
    let [end, above] = ["", 0];
    for await (const piece of createReadStream(path, { encoding: "utf8", highWaterMark: 256 * 1024 }) as AsyncIterable<string>) {
      const body = end + piece;
      refuseSecrets([[name, body]], above);
      end = body.slice(-1000);
      above += body.slice(0, -1000).split("\n").length - 1;
    }
  }
  private withCopies(draft: RecipeDraft, filed: Filed): Recipe {
    const gone = () => new TechniqueError(409, "Someone changed this technique at the same moment. Read it again, then send your change.");
    const picture = (p: StageDraft["accepted"]): StagePicture | null => {
      if (!p || !isNew(p)) return p;
      const copy = filed.pictures.get(p.from);
      if (!copy) throw gone();
      return { ...copy, caption: p.caption, label: p.label };
    };
    const file = (f: StageDraft["files"][number]): StageFile => {
      if (!isNew(f)) return f;
      const copy = filed.files.get(fileKey(f));
      if (!copy) throw gone();
      return { file: copy.file, name: copy.name, note: f.note, bytes: copy.bytes };
    };
    const stages = draft.stages.map((s) => ({ ...s, files: s.files.map(file), accepted: picture(s.accepted), refused: picture(s.refused) }));
    // Once more: a file sent without a name has one now.
    oneNameEach(stages.flatMap((s) => s.files));
    return { ...draft, stages };
  }

  /** One file of a technique, by its name or its id, with its words when it is a text. */
  file(viewer: Viewer, id: string, ref: string): { name: string; note: string | null; bytes: number; url: string; text: string | null } {
    const all = kept(this.row(viewer, id).data).stages.flatMap((s) => s.files);
    const f = all.find((x) => x.file === ref) ?? all.find((x) => plain(x.name) === plain(ref));
    if (!f) throw new TechniqueError(404, `There is no file "${ref}" in this technique.${all.length ? ` Its files: ${all.map((x) => x.name).join(", ")}.` : ""}`);
    const path = this.media.localPath(viewer.workspaceId, f.file);
    if (!path) throw new TechniqueError(404, `"${f.name}" is not here any more.`);
    return { name: f.name, note: f.note, bytes: f.bytes, url: this.address(f.file)!, text: this.mime(f.file).startsWith("text/") ? readFileSync(path, "utf8") : null };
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

  private address(id: string | null): string | null {
    const f = id ? (this.db.prepare("SELECT id, name FROM media_files WHERE id = ? AND state = 'complete'").get(id) as { id: string; name: string } | undefined) : undefined;
    return f ? `/id/media/${f.id}/${encodeURIComponent(f.name)}` : null;
  }
  private mime(id: string): string {
    return (this.db.prepare("SELECT mime FROM media_files WHERE id = ?").get(id) as { mime: string } | undefined)?.mime ?? "";
  }
  private picture(kind: "image" | "video" | null, file: string | null, poster: string | null): Shown | null {
    const main = this.address(file);
    return main && kind ? { kind, url: main, poster_url: this.address(poster) } : null;
  }
  private stage(s: Stage, gaps: Gap[]): StageView {
    const picture = (p: StagePicture | null) => {
      const shown = p && this.picture(p.kind, p.file, p.poster);
      return shown ? { ...shown, caption: p.caption, label: p.label } : null;
    };
    const files = s.files.flatMap((f) => {
      const url = this.address(f.file);
      return url ? [{ id: f.file, name: f.name, note: f.note, bytes: f.bytes, url, text: this.mime(f.file).startsWith("text/plain") }] : [];
    });
    return { ...s, files, accepted: picture(s.accepted), refused: picture(s.refused), gaps };
  }

  // ---------- helpers ----------

  private card(row: Row, n: Numbers | undefined): TechniqueCard {
    const r = kept(row.data);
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
      made_again: n?.made_again ?? 0,
      stage_count: r.stages.length,
      file_count: r.stages.reduce((sum, s) => sum + s.files.length, 0),
      rating: n?.rating ?? null,
      version: row.version,
      updated_at: row.updated_at,
      created_by: { id: row.created_by, name: this.names([row.created_by]).get(row.created_by) ?? "" },
      link: `/id/techniques/${row.id}`,
    };
  }
  private advice(viewer: Viewer, recipe: Recipe, hasPicture: boolean): string[] {
    return adviceOn(recipe, this.projects(viewer), hasPicture);
  }
  /** The names of the projects the person sees. */
  private projects(viewer: Viewer): string[] {
    return [...this.library.visibleFolders(viewer).values()].filter((f) => !f.parent_id).map((f) => f.name);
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
