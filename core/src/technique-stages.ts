import { randomBytes } from "node:crypto";
import { LIMITS, namesIn, plain, text, TechniqueError } from "./technique-fields.ts";

/**
 * The stages of a technique: a few big moments, each with its result, its reason, its exact settings, its trap,
 * the files to start from, and who says yes. A flat list of steps says what was done; an agent that only has the
 * page needs why, how much, and what a bad result looks like.
 *
 * An agent answers the same questions for each stage. An answer that is missing stops the save: « not noted » is
 * an answer, a guess is not. An answer that is vague comes back too, before anything is saved; the agent makes it
 * clear, or says it checked (`checked: true`).
 *
 * Pictures and files are copies that belong to the technique. They stay as long as it does: its earlier versions
 * show them.
 */

export interface HowLine {
  name: string;
  value: string;
}
export interface StagePicture {
  kind: "image" | "video";
  file: string;
  poster: string | null;
  caption: string | null;
  /** In place of « Refused » and « Accepted »: « First », « Then ». */
  label: string | null;
}
export interface StageFile {
  file: string;
  name: string;
  /** What it does, in a few words. */
  note: string | null;
  bytes: number;
}
export interface Stage {
  /** Given by the server. It stays the same from one version to the next. */
  id: string;
  title: string;
  /** What comes out. */
  result: string;
  why: string | null;
  how: HowLine[];
  trap: string | null;
  /** Who accepts the result, and on what. */
  approval: string | null;
  files: StageFile[];
  prompt: string | null;
  accepted: StagePicture | null;
  refused: StagePicture | null;
}

/** A picture or a file the agent just sent, not copied yet. */
export interface NewPicture {
  from: string;
  caption: string | null;
  label: string | null;
}
export interface NewFile {
  /** A file of this space (med_…, mit_… or its address)… */
  from: string | null;
  /** …or the text itself: a script, settings, a list. */
  text: string | null;
  name: string | null;
  note: string | null;
}
export interface StageDraft extends Omit<Stage, "files" | "accepted" | "refused"> {
  files: (StageFile | NewFile)[];
  accepted: StagePicture | NewPicture | null;
  refused: StagePicture | NewPicture | null;
}

export const isNew = <T extends object>(x: T): x is Extract<T, { from: string | null }> => "from" in x;

export const STAGE_LIMITS = { stages: 12, how: 14, files: 8, text: 200_000 } as const;

/** The questions that need an answer, as the agent is asked them. */
const QUESTIONS = {
  title: "title: what is this moment called?",
  result: "result: what comes out?",
  why: "why: why this way, and what happens if someone does it another way?",
  how: "how: the exact settings, one {name, value} per line, with numbers and units",
  trap: "trap: what went wrong here, and how do you see it?",
  approval: "approval: who says yes before going on, and on what?",
} as const;

/** « Nobody noted it » is an answer. It is kept as nothing: the page does not show it. */
const UNKNOWN = /^(not noted|not known|unknown|non note|pas note|n'a pas ete note|inconnu|n\/a)\.?$/;
const unknown = (value: unknown) => typeof value === "string" && UNKNOWN.test(plain(value));

const MED = /\bmed_[a-f0-9]{32}/;

const say = (s: { title: string }, i: number) => `Stage ${i + 1} "${s.title}"`;

/**
 * The whole list of stages after what was sent. With `before`: a stage is known by its id, or by the same title;
 * only what is sent in it changes, and the stages that are not sent stay. Throws one error with everything that is missing.
 */
export function readStages(input: unknown, before: Stage[] = []): StageDraft[] {
  if (input === null) return [];
  if (!Array.isArray(input)) throw new TechniqueError(400, "stages must be a list.");
  const own = new Map<string, StageFile | StagePicture>(before.flatMap((s) => [...s.files, s.accepted, s.refused].filter((f) => f !== null).map((f) => [f.file, f] as const)));
  const missing: string[] = [];
  const removed = new Set<string>();
  const used = new Set<string>();
  const sent: StageDraft[] = [];
  let fresh = false;
  for (const [i, raw] of input.entries()) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new TechniqueError(400, `stages: item ${i + 1} must be an object.`);
    const v = raw as Record<string, unknown>;
    const known = typeof v.id === "string" && v.id ? before.find((s) => s.id === v.id) : before.find((s) => typeof v.title === "string" && plain(s.title) === plain(v.title) && !used.has(s.id));
    if (v.id && !known) throw new TechniqueError(400, `There is no stage ${String(v.id)} in this technique. Its stages: ${before.map((s) => `"${s.title}" [${s.id}]`).join(", ") || "none"}. Leave id out for a new one.`);
    if (known && used.has(known.id)) throw new TechniqueError(400, `"${known.title}" [${known.id}] is there twice.`);
    if (known) used.add(known.id);
    if (v.remove === true) {
      if (!known) throw new TechniqueError(400, `stages: item ${i + 1} has remove but no id.`);
      removed.add(known.id);
      continue;
    }
    fresh ||= !known;
    sent.push(readStage(v, i, known, own, missing));
  }
  if (missing.length) throw new TechniqueError(422, `Nothing was saved. Answer these first. If nobody knows, write "not noted"; do not guess.\n${missing.map((m) => `- ${m}`).join("\n")}`, "incomplete");
  const rest = before.filter((s) => !used.has(s.id));
  if (rest.length && fresh)
    throw new TechniqueError(400, `There is a new stage, so send the whole list in order. Not in it: ${rest.map((s) => `"${s.title}" [${s.id}]`).join(", ")}. A stage that stays as it is: {"id": "…"}. To take one out: {"id": "…", "remove": true}.`);
  const out = rest.length ? before.filter((s) => !removed.has(s.id)).map((s) => sent.find((d) => d.id === s.id) ?? s) : sent;
  if (out.length > STAGE_LIMITS.stages) throw new TechniqueError(400, `stages: ${STAGE_LIMITS.stages} at most. Put together what belongs to one result; 2 to 6 is usual.`);
  oneNameEach(out.flatMap((s) => s.files));
  return out;
}

/**
 * A file is asked for by its name: two different ones cannot share it. The same one may be in two stages.
 * One that was just sent may be one that is kept, sent again: that is known after the copies, and read again then.
 */
export function oneNameEach(files: (StageFile | NewFile)[]): void {
  const seen = new Map<string, string>();
  for (const f of files) {
    const name = f.name ? `${isNew(f) ? "sent" : "kept"} ${plain(f.name)}` : "";
    const what = isNew(f) ? `${f.from ?? ""}\n${f.text ?? ""}` : f.file;
    if (name && (seen.get(name) ?? what) !== what) throw new TechniqueError(400, `Two files are called "${f.name}". Give each its own name.`);
    if (name) seen.set(name, what);
  }
}

function readStage(v: Record<string, unknown>, i: number, known: Stage | undefined, own: Map<string, StageFile | StagePicture>, missing: string[]): StageDraft {
  const title = (typeof v.title === "string" && v.title.trim()) || known?.title || "";
  const at = `Stage ${i + 1}${title ? ` "${title}"` : ""}`;
  const field = (k: string) => `stages[${i + 1}].${k}`;
  /** A question with a text for answer. */
  const answer = (k: "title" | "result" | "why" | "trap" | "approval", max: number): string | null => {
    if (v[k] === undefined && known) return known[k];
    const nobody = unknown(v[k]);
    if (nobody && k !== "title" && k !== "result") return null;
    const said = nobody ? null : text(v[k], field(k), max);
    if (said === null) missing.push(`${at}, ${QUESTIONS[k]}`);
    return said;
  };
  const how = (): HowLine[] => {
    if (v.how === undefined && known) return known.how;
    if (unknown(v.how)) return [];
    if (v.how !== undefined && v.how !== null && !Array.isArray(v.how)) throw new TechniqueError(400, `${field("how")} must be a list of {name, value}.`);
    const list = (v.how ?? []) as unknown[];
    if (list.length > STAGE_LIMITS.how) throw new TechniqueError(400, `${field("how")}: ${STAGE_LIMITS.how} lines at most.`);
    if (!list.length) missing.push(`${at}, ${QUESTIONS.how}`);
    return list.map((l) => {
      const one = (l ?? {}) as { name?: unknown; value?: unknown };
      return { name: text(one.name, `${field("how")}.name`, 40, true)!, value: text(one.value, `${field("how")}.value`, LIMITS.line, true)! };
    });
  };
  const picture = (k: "accepted" | "refused"): StagePicture | NewPicture | null => {
    if (v[k] === undefined) return known?.[k] ?? null;
    if (v[k] === null) return null;
    const sent = (typeof v[k] === "string" ? { picture: v[k] } : v[k]) as { picture?: unknown; caption?: unknown; label?: unknown };
    const before = known?.[k] ?? null;
    const caption = sent.caption === undefined ? (before?.caption ?? null) : text(sent.caption, `${field(k)}.caption`, 160);
    const label = sent.label === undefined ? (before?.label ?? null) : text(sent.label, `${field(k)}.label`, 24);
    const from = text(sent.picture, `${field(k)}.picture`, 500);
    const mine = from ? own.get(MED.exec(from)?.[0] ?? "") : before;
    if (mine && "kind" in mine) return { ...mine, caption, label };
    if (!from) throw new TechniqueError(400, `${field(k)}.picture is missing.`);
    return { from, caption, label };
  };
  const files = (): StageDraft["files"] => {
    if (v.files === undefined) return known?.files ?? [];
    if (v.files !== null && !Array.isArray(v.files)) throw new TechniqueError(400, `${field("files")} must be a list.`);
    const list = (v.files ?? []) as unknown[];
    if (list.length > STAGE_LIMITS.files) throw new TechniqueError(400, `${field("files")}: ${STAGE_LIMITS.files} at most. Put the rest in one .zip.`);
    return list.map((f) => {
      const one = (typeof f === "string" ? { file: f } : (f ?? {})) as { file?: unknown; text?: unknown; name?: unknown; note?: unknown };
      const from = text(one.file, `${field("files")}.file`, 500);
      const name = text(one.name, `${field("files")}.name`, 120);
      const mine = from ? own.get(MED.exec(from)?.[0] ?? "") : undefined;
      const note = one.note === undefined && mine && "name" in mine ? mine.note : text(one.note, `${field("files")}.note`, 120);
      if (mine && "name" in mine) return { ...mine, note };
      if (typeof one.text === "string" && one.text.length > STAGE_LIMITS.text) throw new TechniqueError(400, `${name ?? "A file"} is too long to send as text (${one.text.length} characters). Put it in a .zip, send it with add_file, and give its id in file.`);
      const body = typeof one.text === "string" && one.text.trim() ? one.text : null;
      if (!from && !body) throw new TechniqueError(400, `${field("files")}: give text (the content of a script or of settings) or file (the id of a file already in Dada Page).`);
      if (!from && !name) throw new TechniqueError(400, `${field("files")}: give the file a name, such as "light.py".`);
      return { from, text: from ? null : body, name, note };
    });
  };
  return {
    id: known?.id ?? `st_${randomBytes(5).toString("hex")}`,
    title: answer("title", 60) ?? "",
    result: answer("result", 200) ?? "",
    why: answer("why", LIMITS.line),
    how: how(),
    trap: answer("trap", LIMITS.line),
    approval: answer("approval", 200),
    files: files(),
    prompt: v.prompt === undefined ? (known?.prompt ?? null) : text(v.prompt, field("prompt"), LIMITS.prompt),
    accepted: picture("accepted"),
    refused: picture("refused"),
  };
}

/** Every text of a stage that people and agents read, its new files aside. */
export const stageWords = (s: StageDraft): string[] =>
  [s.title, s.result, s.why, ...s.how.flatMap((l) => [l.name, l.value]), s.trap, s.approval, s.prompt, s.accepted?.caption, s.accepted?.label, s.refused?.caption, s.refused?.label, ...s.files.flatMap((f) => [f.name, f.note])].filter((w): w is string => Boolean(w));

/** Words that give no measure. With a number on the same line, they are fine. */
const VAGUE =
  /(?<![\p{L}-])(thin|thick|small|large|big|tiny|slight|slightly|a bit|a little|some|several|enough|soft|strong|low|high|fast|slow|slowly|quickly|nice|good|appropriate|suitable|as needed|if needed|properly|correctly|fine?|epais|epaisse|petite?s?|grande?s?|legere?|legerement|un peu|assez|quelques|plusieurs|doux|douce|forte?|faible|rapide|lente?|lentement|joli|bon|bonne|adaptee?|convenable|au besoin|si besoin|correctement)(?![\p{L}-])/u;
/** What a key looks like by itself. Every repetition has an end: a file can be long, and anyone can send one. */
const KEYS = new RegExp([/-----BEGIN [A-Z ]*PRIVATE KEY-----/, /\bsk-(?:ant|proj|svcacct|admin)-[\w-]{20,}/, /\b(?:sk|rk|pk)[-_](?:[a-z0-9]{1,20}[-_]){0,6}[A-Za-z0-9]{20,}/, /\bgh[pousr]_[A-Za-z0-9]{30,}/, /\bgithub_pat_\w{20,}/, /\bAKIA[0-9A-Z]{16}\b/, /\bxox[abpr]-[\w-]{10,}/, /\bAIza[\w-]{30,}/, /\beyJ[\w-]{10,}\.eyJ[\w-]{10,}\./, /\b[Bb]earer\s+(?=[\w.~+/-]*\d)[\w.~+/-]{20,}/, /:\/\/[^\s:/@]+:[^\s:/@<>{}$[\]]{6,}@/].map((k) => k.source).join("|"));
/**
 * The name of a secret, then its value: in quotes, or a bare word with letters and digits (`API_KEY=9f8a…`, `--api-key 9f8a…`).
 * Only the keys that open something: a shape key, a sort key or the key of a Figma file is no secret.
 */
const NAMED = String.raw`(?:(?:api|access|secret|private|auth|signing|service|master|openai|anthropic|claude|stripe|aws|google|gemini|replicate|fal|runway|mistral|hf)[ _-]?key|cl[eé] (?:d['’]|de l['’])?api|secret|password|passwd|mot[ _]de[ _]passe)`;
const VALUE = String.raw`(?:["'][^"'\s<>{}$[\]]{12,}["']|(?=[\w+/=-]{0,200}\d)(?=[\w+/=-]{0,200}[a-z])(?:[\w+/=-]{12,200}(?![\w+/=([-]|\.\w)|[\w+/=-]{201}))`;
/** A token can be a colour or a size too (`color-primary-500`): its value has a long run of letters and digits, or it is a UUID. */
const TOKEN = String.raw`["']?(?:[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}|(?:[a-z0-9]{1,12}[-_]){0,4}(?=[a-z0-9]{0,200}\d)(?=[a-z0-9]{0,200}[a-z])(?:[a-z0-9]{16,200}(?![a-z0-9([]|\.\w)|[a-z0-9]{201}))`;
const SECRET = new RegExp([String.raw`${NAMED}["']?\s*[:=]\s*${VALUE}`, String.raw`token["']?\s*[:=]\s*${TOKEN}`, String.raw`(?<![\w-])--[\w-]{0,40}(?:${NAMED}\s+${VALUE}|token\s+${TOKEN})`].join("|"), "i");
const HOME = /(?:\/Users\/|\/home\/|[A-Z]:\\Users\\)[^\s"'`)]+/;

const lineOf = (body: string, found: number) => body.slice(0, found).split("\n").length;

/** A text of a technique, and where it is. */
export type Said = readonly [where: string, body: string | null];

/** A key or a password, wherever it is written: never saved, whatever the agent says. `above`: the lines before these, in a file read piece by piece. */
export function refuseSecrets(said: Said[], above = 0): void {
  for (const [where, body] of said) {
    const found = body ? (KEYS.exec(body) ?? SECRET.exec(body)) : null;
    if (found) throw new TechniqueError(422, `Nothing was saved. ${where}${above || body!.includes("\n") ? `, line ${above + lineOf(body!, found.index)},` : ""} holds what looks like a key or a password, and the whole team would read it. Take it out, and read it from the environment instead.`, "secret");
  }
}
/** Every text of the stages. A setting is read with its name: « API key » says what its value is. */
export const saidIn = (stages: StageDraft[]): Said[] =>
  stages.flatMap((s, i) => [
    [`The prompt of stage ${i + 1}`, s.prompt] as const,
    ...s.how.map((l) => [`Stage ${i + 1}, how`, `${l.name}: ${l.value}`] as const),
    ...s.files.map((f) => [f.name ?? "A file", isNew(f) ? f.text : null] as const),
    ...stageWords(s).map((w) => [`Stage ${i + 1}`, w] as const),
  ]);

/**
 * What is vague in the stages that were just written, told before saving. `known`: the stages as they were.
 * An agent that is sure passes checked: true.
 */
export function remarksOn(stages: StageDraft[], known: Stage[], about: { tools: string[]; names: string[]; visual: boolean }): string[] {
  const out: string[] = [];
  const was = new Map(known.map((s) => [s.id, JSON.stringify(s)]));
  const bare: string[] = [];
  for (const [i, s] of stages.entries()) {
    if (was.get(s.id) === JSON.stringify(s)) continue;
    const at = say(s, i);
    const words = stageWords(s);
    const bodies = s.files.filter(isNew).map((f) => ({ name: f.name ?? "", text: f.text ?? "" }));
    if (s.how.length && !s.how.some((l) => /\d/.test(l.value))) out.push(`${at}, how: there is no number. Give the sizes, the times and the settings with their unit, as they were really used.`);
    else {
      const loose = s.how.flatMap((l) => {
        const word = /\d/.test(l.value) ? null : VAGUE.exec(plain(l.value))?.[1];
        return word ? [`"${l.name}" says "${word}"`] : [];
      });
      if (loose.length) out.push(`${at}, how: ${loose.join(", ")}, with no number. How much, in which unit?`);
    }
    if (s.why && (s.why.length < 25 || [s.title, s.result].some((x) => plain(x) === plain(s.why!)))) out.push(`${at}, why: "${s.why}" is not a reason yet. What happens if someone does it another way?`);
    const tool = s.files.length || s.prompt ? undefined : about.tools.find((t) => plain(words.join("\n")).includes(plain(t)));
    if (tool) out.push(`${at} uses ${tool}, and nothing to start from is attached. Add the script, the scene or the settings in files, or the prompt, if the person agrees.`);
    const left = namesIn([...words, ...bodies.map((b) => b.text)].join("\n"), about.names);
    if (left.length) out.push(`${at} still names ${left.map((n) => `"${n}"`).join(", ")}, a project of the team. Write it for any subject.`);
    for (const b of bodies) {
      const home = HOME.exec(b.text);
      if (home) out.push(`${at}, ${b.name}, line ${lineOf(b.text, home.index)}: "${home[0].slice(0, 60)}" exists on one computer only, and may hold a person's name. Use a path next to the script, or an option.`);
    }
    if (about.visual && !s.accepted) bare.push(String(i + 1));
  }
  if (bare.length) out.push(`No picture in stage ${bare.join(", ")}. Show the result that was accepted, and next to it one that was refused: it says what words cannot.`);
  if (stages.length === 1 && !known.length) out.push("There is one stage only. Cut where a result can be looked at and accepted: 2 to 6 stages is usual.");
  return out;
}
