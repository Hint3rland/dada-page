import { createHash } from "node:crypto";
import type { ItemKind } from "./library.ts";
import { tr } from "./lang/index.ts";

/**
 * Dada Workflow: steps linked from left to right, each one a text, an image or what an AI makes of them.
 *
 * A workflow is stored as a canvas (canvas.ts): same table, live changes, versions, rights and archives. Its id starts
 * with "wfl_" instead of "cnv_", and it holds steps, the arrows that link them, and comments. Dada Page runs nothing:
 * an agent does, and writes what came out in the step's `result`.
 *
 * "To redo": a step has a signature, made from all that changes what the AI would answer: what it gives, its prompt, its
 * model, its settings and what it receives. A result keeps the signature it was made with. When the two differ, or when a
 * step before it is to redo, the step is to redo.
 */

/** What the library and the exports call a thing. A workflow is filed as a canvas: only its id tells them apart. */
export type Brick = ItemKind | "workflow";
export const isWorkflow = (ref: string): boolean => ref.startsWith("wfl_");
export const brickOf = (kind: ItemKind, ref: string): Brick => (kind === "board" && isWorkflow(ref) ? "workflow" : kind);

export const OUTPUTS = ["text", "image", "video", "audio", "3d"] as const;

interface Result {
  src?: string;
  text?: string;
  /** The step's signature when the work began. Left out: its signature when the result is saved. */
  made?: string;
}
interface Node {
  id: string;
  type: string;
  [field: string]: unknown;
}
export interface StepStates {
  /** The steps in the order they run. */
  order: string[];
  /** Each step's signature now. */
  sig: Record<string, string>;
  /** The AI steps to run again, or never run. */
  redo: string[];
}

const HOLDS = ["page", "step", "arrow", "pin", "claim"];
/** The one page of a workflow, made with it (canvas.ts). */
const PAGE = "p1";
/** An address the browser may load or open: never "javascript:" or "data:". */
const ADDRESS = /^(https:\/\/|\/id\/)\S+$/;

const plain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const stepsOf = (nodes: Iterable<Node>) => [...nodes].filter((n) => n.type === "step");
const arrowsOf = (nodes: Iterable<Node>) => [...nodes].filter((n) => n.type === "arrow");

/**
 * What belongs to a workflow: its page, its steps, the arrows between them, comments and claims. The rest is left out: an
 * older version, which takes a workflow for a canvas, may have put a note or a second page there.
 */
export function parts<T extends Node>(nodes: Iterable<T>): T[] {
  const own = [...nodes].filter((n) => (n.type === "page" ? n.id === PAGE : n.page === PAGE && HOLDS.includes(n.type)));
  const steps = new Set(stepsOf(own).map((s) => s.id));
  return own.filter((n) => n.type !== "arrow" || (steps.has(String(n.from)) && steps.has(String(n.to))));
}

/** Checks a step's own fields. Returns what is wrong, in words for an agent, or null. */
export function wrongStep(n: Node): string | null {
  const bad = (what: string) => `Step ${n.id}: ${what}`;
  if (!(OUTPUTS as readonly unknown[]).includes(n.output)) return bad(`output must be one of ${OUTPUTS.join(", ")}.`);
  if (typeof n.ai !== "boolean") return bad("ai must be true (an AI makes it) or false (a text or a file someone gives).");
  for (const k of ["title", "text", "model"]) if (n[k] !== undefined && typeof n[k] !== "string") return bad(`${k} must be text.`);
  if (n.settings !== undefined && !plain(n.settings)) return bad("settings must be an object {name: value}.");
  if (n.src !== undefined && n.ai) return bad("an AI step has no src. Write what came out in result: {src}.");
  if (n.src !== undefined && !(typeof n.src === "string" && ADDRESS.test(n.src))) return bad("src must be an https:// address.");
  if (n.result === undefined) return null;
  if (!n.ai) return bad("only an AI step has a result.");
  const r = n.result as Result;
  if (!plain(r) || (r.src === undefined && r.text === undefined)) return bad("result must be {src} or {text}.");
  if (r.src !== undefined && !(typeof r.src === "string" && ADDRESS.test(r.src))) return bad("result.src must be an https:// address.");
  for (const k of ["text", "made"] as const) if (r[k] !== undefined && typeof r[k] !== "string") return bad(`result.${k} must be text.`);
  return null;
}

/** The steps in the order they run, those before first. The steps of a loop cannot run: they come last, so they are still seen. */
function inOrder(nodes: Iterable<Node>): { steps: Node[]; loop: boolean } {
  const all = [...nodes];
  const steps = new Map(stepsOf(all).map((s) => [s.id, s]));
  const waits = new Map([...steps.keys()].map((id) => [id, 0]));
  const next = new Map<string, string[]>();
  for (const a of arrowsOf(all)) {
    const [from, to] = [String(a.from), String(a.to)];
    waits.set(to, (waits.get(to) ?? 0) + 1);
    next.set(from, [...(next.get(from) ?? []), to]);
  }
  const place = (id: string) => steps.get(id) as { x?: number; y?: number };
  const byPlace = [...steps.keys()].sort((a, b) => (place(a).x ?? 0) - (place(b).x ?? 0) || (place(a).y ?? 0) - (place(b).y ?? 0));
  const ready = byPlace.filter((id) => !waits.get(id));
  const out: string[] = [];
  for (let id = ready.shift(); id !== undefined; id = ready.shift()) {
    out.push(id);
    for (const to of next.get(id) ?? []) {
      waits.set(to, waits.get(to)! - 1);
      if (!waits.get(to)) ready.push(to);
    }
  }
  const left = byPlace.filter((id) => waits.get(id));
  return { steps: [...out, ...left].map((id) => steps.get(id)!), loop: left.length > 0 };
}

/** Checks a whole workflow after a change to some of its nodes. Returns what is wrong, or null. */
export function wrongWorkflow(nodes: Iterable<Node>, changed: Iterable<string>): string | null {
  const all = new Map([...nodes].map((n) => [n.id, n]));
  if (!all.has(PAGE)) return "A workflow keeps its page.";
  const own = new Map(parts(all.values()).map((n) => [n.id, n]));
  for (const n of [...changed].flatMap((id) => all.get(id) ?? [])) {
    if (own.has(n.id)) continue;
    if (!HOLDS.includes(n.type)) return `A workflow holds steps, arrows and comments, not a ${n.type}. Use a canvas for the rest.`;
    return n.type === "arrow" ? `Arrow ${n.id} must link two steps.` : "A workflow has one page.";
  }
  const seen = new Set<string>();
  for (const a of arrowsOf(own.values())) {
    const to = own.get(String(a.to))!;
    if (!to.ai) return `Arrow ${a.id}: step ${to.id} receives nothing, only a step with ai: true does.`;
    if (a.port !== undefined && typeof a.port !== "string") return `Arrow ${a.id}: port must be text.`;
    const key = JSON.stringify([a.from, a.to, a.port ?? ""]);
    if (seen.has(key)) return `Arrow ${a.id}: these two steps are already linked.`;
    seen.add(key);
  }
  return !inOrder(own.values()).loop ? null : "This link makes a loop: a step cannot wait for itself.";
}

/** The same text for the same values, whatever the order of the keys. */
function sorted(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sorted);
  if (!plain(v)) return v;
  return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])]));
}

/** What a step gives to the next ones: its result for an AI, else its text or its file. */
const gives = (s: Node) => {
  const from = (s.ai ? s.result : s) as Result | undefined;
  return [s.output, from?.src ?? null, from?.text ?? null];
};

export function stepStates(nodes: Iterable<Node>): StepStates {
  const all = [...nodes];
  const steps = new Map(stepsOf(all).map((s) => [s.id, s]));
  const into = new Map<string, Node[]>();
  for (const a of arrowsOf(all)) into.set(String(a.to), [...(into.get(String(a.to)) ?? []), a]);
  const sig: Record<string, string> = {};
  const redo = new Set<string>();
  const { steps: order } = inOrder(all);
  for (const s of order) {
    const inputs = (into.get(s.id) ?? [])
      .map((a) => [String(a.port ?? ""), String(a.from), ...gives(steps.get(String(a.from))!)])
      .sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1));
    const made = JSON.stringify([s.output, s.text ?? "", s.model ?? "", sorted(s.settings ?? {}), s.ai ? "" : (s.src ?? ""), inputs]);
    sig[s.id] = createHash("sha256").update(made).digest("hex").slice(0, 16);
    const before = (into.get(s.id) ?? []).some((a) => redo.has(String(a.from)));
    if (s.ai && (before || (s.result as Result | undefined)?.made !== sig[s.id])) redo.add(s.id);
  }
  return { order: order.map((s) => s.id), sig, redo: [...redo] };
}

/** The steps whose result says nothing of when it was made, with the signature they have now. */
export function stamped(nodes: Iterable<Node>): Node[] {
  const all = [...nodes];
  const late = stepsOf(all).filter((s) => s.result && (s.result as Result).made === undefined);
  if (!late.length) return [];
  const { sig } = stepStates(all);
  return late.map((s) => ({ ...s, result: { ...(s.result as Result), made: sig[s.id] } }));
}

/** The same workflow in another organisation, where files have new addresses: what was up to date stays so. */
export function moved<T extends Node>(before: T[], after: T[]): T[] {
  const [was, is] = [stepStates(before).sig, stepStates(after).sig];
  const kept = new Set(stepsOf(before).filter((s) => s.result && (s.result as Result).made === was[s.id]).map((s) => s.id));
  return after.map((n) => (kept.has(n.id) ? { ...n, result: { ...(n.result as Result), made: is[n.id] } } : n));
}

/** A workflow as text: each step in order, what it receives, its prompt and its result. */
export function workflowToMarkdown(title: string, nodes: Node[]): string {
  const { redo } = stepStates(nodes);
  const { steps } = inOrder(nodes);
  const name = (s: Node | undefined) => String(s?.title || tr("Étape sans titre"));
  const number = new Map(steps.map((s, i) => [s.id, i + 1]));
  const quote = (text: string) => text.split(/\r?\n/).map((l) => `> ${l}`.trimEnd());
  const out = [`# ${title}`, ""];
  for (const s of steps) {
    const from = arrowsOf(nodes).filter((a) => a.to === s.id);
    const r = s.result as Result | undefined;
    out.push(`## ${number.get(s.id)}. ${name(s)}`, "");
    if (s.ai) out.push(`- ${tr("Modèle")} : ${s.model || tr("à choisir")}`);
    for (const [k, v] of Object.entries((s.settings ?? {}) as Record<string, unknown>)) out.push(`- ${k} : ${typeof v === "string" ? v : JSON.stringify(v)}`);
    for (const a of from) out.push(`- ${tr("Reçoit")} : ${number.get(String(a.from))}. ${name(steps.find((x) => x.id === a.from))}${a.port ? ` (${String(a.port)})` : ""}`);
    if (s.src) out.push(`- ${tr("Fichier")} : ${String(s.src)}`);
    if (redo.includes(s.id)) out.push(`- ${tr("À refaire")}`);
    if (s.text) out.push("", ...quote(String(s.text)));
    if (r) out.push("", `${tr("Résultat")} :`, "", ...(r.text ? quote(String(r.text)) : []), ...(r.src ? [r.src] : []));
    out.push("");
  }
  return out.join("\n");
}
