import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { LibraryClient } from "./library.js";
import { afterWork } from "./reminders.js";
import type { CanvasCard } from "./cards.js";

/**
 * Dada Canvas for agents: an infinite board shared with people (served by core, /id/api/canvas).
 * The agent reads the board as data, claims a visible area before working, changes only what it
 * needs (never the whole board), places Web pages and decks in frames, then frees the area.
 */
export const CANVAS_INSTRUCTIONS = `Dada Canvas is an infinite board (like Figma or FigJam) shared by people and agents: pages, sections, Web pages and decks shown live in frames, sticky notes, text, shapes, arrows, link cards, images and comment pins. Read the guide "dada-canvas" before your first change.
Use create_canvas for a new board, read_canvas to see one (it also lists free space and open comments), claim_area before you work so people see where you are, edit_canvas to add, move or change elements (only what changes, never the whole board), place_page to show a published page or deck in a frame, and finish_area when you are done (it saves a version). People also send you requests from a board: they arrive through check_page_requests with the canvas_id in their context.
A workflow (AI steps linked from left to right: prompts, pictures, models, results) is its own kind of canvas: create_canvas with kind "workflow", then the same read_canvas and edit_canvas. Read the guide "dada-workflow" first.`;

interface NodeJson {
  id: string;
  type: string;
  page: string | null;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  [k: string]: unknown;
  updated_by?: { name: string; agent: string | null };
}
interface CanvasJson {
  canvas: { id: string; title: string; seq: number; updated_at: string };
  nodes: NodeJson[];
  link?: string;
  /** A workflow only: its steps in the order they run, each one's signature, and those to run again. */
  steps?: { order: string[]; sig: Record<string, string>; redo: string[] };
}

const ok = (text: string, structured?: Record<string, unknown>): CallToolResult => ({ content: [{ type: "text", text }], ...(structured ? { structuredContent: structured } : {}) });
async function guard(fn: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await fn();
  } catch (error) {
    return { isError: true, content: [{ type: "text", text: `Dada Canvas could not do this: ${error instanceof Error ? error.message : String(error)}` }] };
  }
}

const canvasId = z.string().regex(/^(cnv|wfl)_[A-Za-z0-9]{6,40}$/).describe("The canvas_id (cnv_…, or wfl_… for a workflow), from create_canvas, read_canvas or the board's link /id/canvas/<canvas_id>.");
const pageRef = z.string().max(64).optional().describe("The board page's id or name. Default: the first page.");
const n = () => z.number().finite();

const STICKY = ["yellow", "pink", "blue", "green"] as const;
/** What an agent may set on an element (the same fields people set in the browser). */
const elementFields = {
  type: z.enum(["section", "sticky", "text", "shape", "arrow", "card", "image", "frame", "pin", "page", "step"]).optional(),
  page: z.string().max(64).optional().describe("Board page id (or name) the element lies on. Default: the canvas's first page."),
  x: n().optional(),
  y: n().optional(),
  w: n().optional().describe("Width in board units (a phone frame is 390, a desktop frame 1280, a sticky 240)."),
  h: n().optional(),
  text: z.string().max(20000).optional().describe("Text of a section (its title), sticky, text block or shape. Step: the text someone gives, or the AI's prompt."),
  sub: z.string().max(300).optional().describe("Section: small grey line after the title."),
  color: z.enum(STICKY).optional().describe("Sticky colour."),
  size: z.enum(["h", "lead", "body"]).optional().describe('Text block: "h" big serif title, "lead" grey intro, "body" (default).'),
  name: z.string().max(200).optional().describe("Frame: label above the page. Page: the page's name."),
  status: z.enum(["ok", "no", "new"]).nullable().optional().describe('Frame: "ok" retained, "no" set aside, "new" just added, null none.'),
  from: z.string().max(64).optional().describe("Arrow: id of the element it starts from."),
  to: z.string().max(64).optional().describe("Arrow: id of the element it points at."),
  label: z.string().max(200).optional().describe('Arrow: a short label ("vient de", "variante").'),
  dash: z.boolean().optional().describe("Arrow: dotted (lineage between versions)."),
  src: z.string().max(2000).nullable().optional().describe("Image: an https:// URL. Step that is not an AI: the file someone gives (null removes it)."),
  cap: z.string().max(300).optional().describe("Image: caption."),
  title: z.string().max(200).optional().describe("Step: its name."),
  output: z.enum(["text", "image", "video", "audio", "3d"]).optional().describe("Step: what it gives to the next ones."),
  ai: z.boolean().optional().describe("Step: true when an AI makes it, false for a text or a file someone gives."),
  model: z.string().max(200).optional().describe("AI step: the model, as its service names it."),
  settings: z.record(z.string(), z.unknown()).optional().describe('AI step: its settings, e.g. {"ratio": "4:3"}. Replaces all of them.'),
  result: z
    .object({ src: z.string().max(2000).optional(), text: z.string().max(50000).optional(), made: z.string().max(64).optional() })
    .nullable()
    .optional()
    .describe("AI step: what came out, {src} or {text}. made: the signature read_canvas gave for this step before the run started. null removes the result."),
  port: z.string().max(100).optional().describe('Arrow between steps: which input it feeds ("prompt", "start image"), when the step has several.'),
};

function resolvePage(nodes: NodeJson[], ref?: string): NodeJson {
  const pages = nodes.filter((x) => x.type === "page").sort((a, b) => Number(a.order ?? 0) - Number(b.order ?? 0));
  if (!ref) return pages[0]!;
  const norm = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
  const found = pages.find((p) => p.id === ref) ?? pages.find((p) => norm(String(p.name ?? "")) === norm(ref));
  if (!found) throw new Error(`No page "${ref}" on this canvas. Pages: ${pages.map((p) => `"${String(p.name)}" (${p.id})`).join(", ")}.`);
  return found;
}

const inside = (o: NodeJson, s: NodeJson) =>
  (o.x ?? 0) >= (s.x ?? 0) && (o.y ?? 0) >= (s.y ?? 0) && (o.x ?? 0) + (o.w ?? 0) <= (s.x ?? 0) + (s.w ?? 0) && (o.y ?? 0) + (o.h ?? 60) <= (s.y ?? 0) + (s.h ?? 0);
function box(list: NodeJson[]) {
  if (!list.length) return null;
  const x = Math.min(...list.map((e) => e.x ?? 0)), y = Math.min(...list.map((e) => e.y ?? 0));
  const r = Math.max(...list.map((e) => (e.x ?? 0) + (e.w ?? 200))), b = Math.max(...list.map((e) => (e.y ?? 0) + (e.h ?? 60)));
  return { x, y, w: r - x, h: b - y };
}
const short = (s: unknown, max = 120) => {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
};

/** The card's small map: the first page's elements (not arrows' text, not the page itself), at most 300. */
export function canvasCard(data: CanvasJson, link: string): CanvasCard {
  const pages = data.nodes.filter((x) => x.type === "page" && !x.deleted).sort((a, b) => Number(a.order ?? 0) - Number(b.order ?? 0));
  const first = pages[0];
  const on = data.nodes.filter((x) => !x.deleted && x.type !== "page" && (!first || x.page === first.id)).slice(0, 300);
  return {
    kind: "canvas",
    title: data.canvas.title,
    link,
    page: String(first?.name ?? ""),
    pages: pages.length,
    nodes: on.map((e) => ({
      id: e.id,
      type: e.type,
      x: e.x ?? 0,
      y: e.y ?? 0,
      w: e.w ?? (e.type === "text" ? 600 : 200),
      h: e.h ?? 60,
      ...(e.text || e.name || e.title ? { text: short(e.text ?? e.name ?? e.title, 60) } : {}),
      ...(typeof e.color === "string" ? { color: e.color } : {}),
      ...(e.type === "arrow" ? { from: String(e.from ?? ""), to: String(e.to ?? "") } : {}),
    })),
  };
}

function describeNode(e: NodeJson): string {
  const at = e.type === "arrow" || e.type === "page" ? "" : ` at (${Math.round(e.x ?? 0)}, ${Math.round(e.y ?? 0)})${e.w ? ` ${Math.round(e.w)}×${Math.round(e.h ?? 0)}` : ""}`;
  const by = e.updated_by ? ` · last by ${e.updated_by.agent ? `${e.updated_by.agent} for ${e.updated_by.name}` : e.updated_by.name}` : "";
  switch (e.type) {
    case "frame":
      return `- frame [${e.id}] "${short(e.name)}"${e.ref ? ` shows ${String(e.kind ?? "page")} ${String(e.ref)}` : " (empty)"}${e.status ? ` status ${String(e.status)}` : ""}${at}${by}`;
    case "sticky":
      return `- sticky [${e.id}] ${String(e.color ?? "yellow")} "${short(e.text)}"${at}${by}`;
    case "text":
      return `- text [${e.id}]${e.size ? ` ${String(e.size)}` : ""} "${short(e.text)}"${at}${by}`;
    case "shape":
      return `- shape [${e.id}] "${short(e.text)}"${at}${by}`;
    case "card":
      return `- card [${e.id}] ${String(e.kind)} "${short(e.title)}"${at}`;
    case "image":
      return `- image [${e.id}] "${short(e.cap)}"${at}`;
    case "arrow":
      return `- arrow [${e.id}] ${String(e.from)} → ${String(e.to)}${e.label ? ` "${short(e.label)}"` : ""}${e.dash ? " dotted" : ""}`;
    case "claim":
      return `- claimed area [${e.id}] by ${String(e.by_name)}: "${short(e.note)}"${at}, until ${String(e.expires_at)}`;
    case "pin": {
      const thread = Array.isArray(e.thread) ? (e.thread as { name: string; agent?: string; text: string }[]) : [];
      return `- comment [${e.id}]${e.resolved ? " (resolved)" : ""}${at}: ${thread.map((m) => `${m.agent ?? m.name}: "${short(m.text, 300)}"`).join(" / ") || "(empty)"}`;
    }
    default:
      return `- ${e.type} [${e.id}]${at}`;
  }
}

/** The board as text an agent can read: pages, sections with what lies in them, free space. */
export function describeCanvas(data: CanvasJson, onlyPage?: NodeJson): string {
  const pages = data.nodes.filter((x) => x.type === "page").sort((a, b) => Number(a.order ?? 0) - Number(b.order ?? 0));
  const lines = [`Canvas "${data.canvas.title}" [canvas_id ${data.canvas.id}] · ${pages.length} page${pages.length > 1 ? "s" : ""} · version counter ${data.canvas.seq}`];
  for (const p of pages) {
    const on = data.nodes.filter((x) => x.page === p.id);
    if (onlyPage && p.id !== onlyPage.id) {
      lines.push(`\nPage "${String(p.name)}" [${p.id}]: ${on.length} elements (not shown; pass page to read it).`);
      continue;
    }
    lines.push(`\nPage "${String(p.name)}" [${p.id}]: ${on.length} elements`);
    const placed = on.filter((x) => x.type !== "arrow" && x.type !== "pin" && x.type !== "claim");
    const secs = placed.filter((x) => x.type === "section");
    const used = new Set<string>();
    for (const s of secs) {
      const kids = placed.filter((e) => e !== s && e.type !== "section" && inside(e, s));
      kids.forEach((k) => used.add(k.id));
      lines.push(`Section [${s.id}] "${short(s.text)}"${s.sub ? ` (${short(s.sub)})` : ""} at (${Math.round(s.x ?? 0)}, ${Math.round(s.y ?? 0)}) ${Math.round(s.w ?? 0)}×${Math.round(s.h ?? 0)}:`);
      lines.push(...(kids.length ? kids.map((k) => `  ${describeNode(k)}`) : ["  (empty)"]));
      const kb = box(kids);
      const freeX = kb ? kb.x + kb.w + 60 : (s.x ?? 0) + 60;
      lines.push(`  free space inside: from x=${Math.round(freeX)} (section ends at x=${Math.round((s.x ?? 0) + (s.w ?? 0))}; widen it with edit_canvas if needed)`);
    }
    const loose = placed.filter((e) => e.type !== "section" && !used.has(e.id));
    if (loose.length) lines.push(secs.length ? "Outside sections:" : "Elements:", ...loose.map(describeNode));
    const arrows = on.filter((x) => x.type === "arrow");
    if (arrows.length) lines.push("Arrows:", ...arrows.map(describeNode));
    const claims = on.filter((x) => x.type === "claim");
    if (claims.length) lines.push("Areas being worked on (do not work there):", ...claims.map(describeNode));
    const pins = on.filter((x) => x.type === "pin" && !x.resolved);
    if (pins.length) lines.push("Open comments:", ...pins.map(describeNode));
    const b = box(placed);
    lines.push(b ? `Bounding box: (${Math.round(b.x)}, ${Math.round(b.y)}) ${Math.round(b.w)}×${Math.round(b.h)}. Free ground: right of x=${Math.round(b.x + b.w + 120)} or below y=${Math.round(b.y + b.h + 120)}.` : "Empty page: start around (0, 0).");
  }
  return lines.join("\n");
}

/** A workflow as text: each step in the order it runs, with all an agent needs to run it or copy it. */
export function describeWorkflow(data: CanvasJson): string {
  const steps = new Map(data.nodes.filter((x) => x.type === "step").map((s) => [s.id, s]));
  const arrows = data.nodes.filter((x) => x.type === "arrow");
  const { order, sig, redo } = data.steps!;
  const name = (id: unknown) => `[${String(id)}] "${short(steps.get(String(id))?.title)}"`;
  const lines = [`Workflow "${data.canvas.title}" [canvas_id ${data.canvas.id}] · ${steps.size} step${steps.size === 1 ? "" : "s"}, ${redo.length} to redo · version counter ${data.canvas.seq}`];
  for (const id of order) {
    const s = steps.get(id)!;
    const r = s.result as { src?: string; text?: string } | undefined;
    const what = s.ai ? `AI makes ${String(s.output)}, model ${String(s.model || "(none)")}` : `${String(s.output)} someone gives`;
    lines.push(`\nStep ${name(id)}: ${what} at (${Math.round(s.x ?? 0)}, ${Math.round(s.y ?? 0)})${redo.includes(id) ? " · TO REDO" : ""}`);
    for (const a of arrows.filter((x) => x.to === id)) lines.push(`  receives ${name(a.from)}${a.port ? ` as "${String(a.port)}"` : ""} (arrow ${a.id})`);
    if (s.settings && Object.keys(s.settings).length) lines.push(`  settings: ${JSON.stringify(s.settings)}`);
    if (s.src) lines.push(`  file: ${String(s.src)}`);
    if (s.text) lines.push(`  ${s.ai ? "prompt" : "text"}: ${String(s.text)}`);
    if (r) lines.push(`  result: ${[r.src, r.text].filter(Boolean).join(" ")}`);
    if (s.ai) lines.push(`  signature: ${sig[id]}`);
  }
  const claims = data.nodes.filter((x) => x.type === "claim");
  if (claims.length) lines.push("\nAreas being worked on (do not work there):", ...claims.map(describeNode));
  const pins = data.nodes.filter((x) => x.type === "pin" && !x.resolved);
  if (pins.length) lines.push("\nOpen comments:", ...pins.map((p) => `${describeNode(p)}${p.step_id ? ` on step ${name(p.step_id)}` : ""}`));
  return lines.join("\n");
}

/** Gives a place to the steps that came without one: right of what they receive, under the steps already there. */
function placeSteps(nodes: Map<string, NodeJson>, added: NodeJson[]): void {
  const arrows = [...nodes.values()].filter((x) => x.type === "arrow");
  const waiting = new Set(added.filter((s) => s.x === undefined || s.y === undefined));
  const place = (s: NodeJson) => {
    waiting.delete(s);
    const inputs = arrows.filter((a) => a.to === s.id).flatMap((a) => nodes.get(String(a.from)) ?? []);
    for (const i of inputs) if (waiting.has(i)) place(i);
    const x = s.x ?? Math.max(0, ...inputs.map((i) => (i.x ?? 0) + 440));
    const column = [...nodes.values()].filter((o) => o.type === "step" && o !== s && !waiting.has(o) && o.y !== undefined && Math.abs((o.x ?? 0) - x) < 380);
    s.y ??= column.length ? Math.max(...column.map((o) => o.y! + (o.output === "text" ? 240 : 360))) : 0;
    s.x = x;
  };
  for (const s of added) if (waiting.has(s)) place(s);
}

let counter = 0;
const newId = (type: string) => `${type.slice(0, 2)}${Date.now().toString(36)}${(counter++).toString(36)}${Math.random().toString(36).slice(2, 5)}`;

export function registerCanvasTools(server: McpServer, library: LibraryClient): void {
  const api = <T>(method: string, path: string, body?: unknown) => library.core<T>(method, `/canvas${path}`, body);
  const link = (id: string) => library.link(`/id/canvas/${id}`);

  server.registerTool(
    "create_canvas",
    {
      title: "Create a canvas",
      description:
        "Create a new Dada Canvas: an infinite board (like Figma or FigJam) where people and agents put Web pages side by side, sticky notes, sections, arrows and images. With kind \"workflow\": a workflow instead, AI steps linked from left to right. Returns its canvas_id and link. Then add elements with edit_canvas and place_page.",
      inputSchema: z.object({
        title: z.string().min(1).max(200).describe("The canvas's title, e.g. \"Refonte de l'accueil\"."),
        kind: z.enum(["canvas", "workflow"]).optional().describe('"workflow" for AI steps that feed each other (guide "dada-workflow"). Default: "canvas".'),
        folder: z.string().max(400).optional().describe('Project or folder to file it in: a path like "Nuit Blanche/Repérages" or a folder id. Leave out to keep it outside any project.'),
        first_page: z.string().max(200).optional().describe('Name of the first board page (default "Page 1"), e.g. "Rounds".'),
        task_id: z.string().optional().describe("The task this work is for (see list_tasks)."),
      }),
    },
    async ({ title, kind, folder, first_page, task_id }) =>
      guard(async () => {
        const made = await api<CanvasJson & { item_id: string }>("POST", "", { title, kind, page_name: first_page });
        let where = "outside any project";
        let path: string[] = [];
        if (folder) {
          const filed = await library.fileItem({ kind: "board", ref: made.canvas.id, title: made.canvas.title, url: `/id/canvas/${made.canvas.id}`, folder });
          where = `in "${filed.path?.join(" / ") || folder}"`;
          path = filed.path ?? [folder];
        }
        const board = await afterWork(library, { kind: "board", ref: made.canvas.id, title: made.canvas.title, path, task_id });
        const page = made.nodes.find((x) => x.type === "page")!;
        return ok(`${kind === "workflow" ? "Workflow" : "Canvas"} "${made.canvas.title}" created ${where} [canvas_id ${made.canvas.id}], first page "${String(page.name)}" [${page.id}]. Link: ${link(made.canvas.id)}${board}`, {
          canvas_id: made.canvas.id,
          page_id: page.id,
          link: link(made.canvas.id),
        });
      }),
  );

  server.registerTool(
    "read_canvas",
    {
      title: "Read a canvas",
      description:
        "Read a Dada Canvas: its pages, the sections and what lies in each, frames (with the page they show), notes, arrows, areas other agents are working on, open comments, and where there is free ground. For a workflow: each step with its model, prompt, settings, inputs and result, and which ones are to redo. Call it before changing a board.",
      inputSchema: z.object({ canvas_id: canvasId, page: pageRef.describe("Only this page (id or name). Default: every page.") }),
      annotations: { readOnlyHint: true },
    },
    async ({ canvas_id, page }) =>
      guard(async () => {
        const data = await api<CanvasJson>("GET", `/${canvas_id}`);
        if (data.steps) return ok(`${describeWorkflow(data)}\n\nLink: ${link(canvas_id)}`, { canvas: data.canvas, nodes: data.nodes, steps: data.steps });
        const only = page ? resolvePage(data.nodes, page) : undefined;
        return ok(`${describeCanvas(data, only)}\n\nLink: ${link(canvas_id)}`, { canvas: data.canvas, nodes: only ? data.nodes.filter((x) => x.page === only.id || x.id === only.id) : data.nodes });
      }),
  );

  server.registerTool(
    "claim_area",
    {
      title: "Claim an area of a canvas",
      description:
        "Before you work on a canvas, claim the area you will fill: people see a dashed frame with your name, and other agents keep out. Refused if someone already works there (pick free ground from read_canvas). The claim ends by itself after `minutes`; call finish_area when you are done.",
      inputSchema: z.object({
        canvas_id: canvasId,
        page: pageRef,
        x: n(),
        y: n(),
        w: n().positive(),
        h: n().positive(),
        note: z.string().max(200).describe('What you are doing there, shown to people, e.g. "B3 · plus nocturne".'),
        minutes: z.number().int().min(1).max(120).optional().describe("How long you expect to work (default 20)."),
      }),
    },
    async ({ canvas_id, page, x, y, w, h, note, minutes }) =>
      guard(async () => {
        const data = await api<CanvasJson>("GET", `/${canvas_id}`);
        const pg = resolvePage(data.nodes, page);
        const { claim } = await api<{ claim: NodeJson }>("POST", `/${canvas_id}/claims`, { page: pg.id, x, y, w, h, note, minutes });
        return ok(`Area claimed [claim_id ${claim.id}] on page "${String(pg.name)}" at (${x}, ${y}) ${w}×${h}, until ${String(claim.expires_at)}. Work inside it, then call finish_area.`, { claim_id: claim.id });
      }),
  );

  server.registerTool(
    "finish_area",
    {
      title: "Finish a claimed area",
      description: "Free the area you claimed and save a version of the canvas, so people can come back to the state before or after your work. Tell the person what you changed.",
      inputSchema: z.object({
        canvas_id: canvasId,
        claim_id: z.string().max(64),
        label: z.string().max(200).optional().describe('A short name for the version, e.g. "Claude a ajouté la piste B3".'),
      }),
    },
    async ({ canvas_id, claim_id, label }) =>
      guard(async () => {
        const { version } = await api<{ version: { n: number; label: string } | null }>("POST", `/${canvas_id}/claims/${encodeURIComponent(claim_id)}/finish`, { label });
        return ok(version ? `Area freed. Version ${version.n} saved: "${version.label}". Link: ${link(canvas_id)}` : `Area freed (nothing changed since the last version). Link: ${link(canvas_id)}`);
      }),
  );

  server.registerTool(
    "edit_canvas",
    {
      title: "Change a canvas",
      description:
        'Add, change or delete elements of a canvas in one go. Send only what changes: {action:"add", type, ...fields} (an id is made for you unless you give one), {action:"update", id, ...fields to change}, {action:"delete", id}. Types: section (a titled area that groups what lies inside), sticky, text, shape, arrow (from/to ids), image (https src), page (a new board page). A workflow takes only step (title, output, ai, text, src, model, settings, result) and arrow (from, to, port). To show a published page or deck, use place_page. Coordinates are board units; read_canvas tells you where free ground is.',
      inputSchema: z.object({
        canvas_id: canvasId,
        changes: z
          .array(
            z.object({
              action: z.enum(["add", "update", "delete"]),
              id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional().describe("Element id: required to update or delete; optional when adding (give one to point arrows at it in the same call)."),
              ...elementFields,
            }),
          )
          .min(1)
          .max(200),
      }),
    },
    async ({ canvas_id, changes }) =>
      guard(async () => {
        const data = await api<CanvasJson>("GET", `/${canvas_id}`);
        const nodes = new Map(data.nodes.map((x) => [x.id, x]));
        const firstPage = resolvePage(data.nodes);
        const ops: unknown[] = [];
        const made: string[] = [];
        const steps: NodeJson[] = [];
        for (const c of changes) {
          const { action, id, ...fields } = c;
          const clean = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)) as Record<string, unknown>;
          if (typeof clean.page === "string" && clean.type !== "page") clean.page = resolvePage([...nodes.values()], clean.page).id;
          if (clean.size === "body") clean.size = null;
          if (action === "add") {
            const type = String(clean.type ?? "");
            if (!type) throw new Error('Adding needs a type ("section", "sticky", "text", "shape", "arrow", "image", "page" or "step").');
            if (type === "frame") throw new Error("To show a page or deck, use place_page.");
            const nid = id ?? newId(type);
            const node: Record<string, unknown> = { id: nid, ...clean, type };
            if (type === "page") {
              node.page = null;
              node.order = Math.max(0, ...[...nodes.values()].filter((x) => x.type === "page").map((x) => Number(x.order ?? 0))) + 1;
            } else node.page = clean.page ?? firstPage.id;
            if (type === "sticky") Object.assign(node, { w: clean.w ?? 240, h: clean.h ?? 200, color: clean.color ?? "yellow" });
            if (type === "section") Object.assign(node, { w: clean.w ?? 900, h: clean.h ?? 700 });
            if (type === "shape") Object.assign(node, { w: clean.w ?? 280, h: clean.h ?? 160 });
            if (type === "text") Object.assign(node, { w: clean.w ?? 600 });
            if (type === "image" && !/^https:\/\//.test(String(clean.src ?? ""))) throw new Error("An image needs an https:// src.");
            if (type === "step") steps.push(node as NodeJson);
            nodes.set(nid, node as NodeJson);
            ops.push({ op: "put", node });
            made.push(`${type} ${nid}`);
          } else if (action === "update") {
            if (!id || !nodes.has(id)) throw new Error(`No element ${id ?? "(missing id)"} on this canvas. read_canvas lists the ids.`);
            delete clean.type;
            ops.push({ op: "patch", id, set: clean });
          } else {
            if (!id || !nodes.has(id)) throw new Error(`No element ${id ?? "(missing id)"} on this canvas.`);
            ops.push({ op: "del", id });
          }
        }
        placeSteps(nodes, steps);
        const out = await api<CanvasJson>("POST", `/${canvas_id}/ops`, { ops });
        const redo = out.steps?.redo.length ? ` Steps to redo: ${out.steps.redo.join(", ")}.` : "";
        return ok(`${changes.length} change${changes.length > 1 ? "s" : ""} saved${made.length ? ` (added: ${made.join(", ")})` : ""}.${redo} People with the canvas open see them within seconds. Link: ${link(canvas_id)}`, {
          nodes: out.nodes.map((x) => ({ id: x.id, type: x.type, deleted: x.deleted ?? false })),
        });
      }),
  );

  server.registerTool(
    "place_page",
    {
      title: "Place a page on a canvas",
      description:
        "Show a published Web page or deck inside a live frame on a canvas (people can click in it), or a Doc, Canvas or Sheet as a link card. Nothing is copied: the frame points at the page, which keeps its own versions. Without x and y it goes on free ground (inside `section` when given). Use it after publish_page to put each new iteration next to the previous one.",
      inputSchema: z.object({
        canvas_id: canvasId,
        page_id: z.string().max(80).optional().describe("The published page's or deck's page_id (from publish_page, create_deck or list_pages)."),
        item_id: z.string().max(80).optional().describe("Or a library item_id (search_library): Docs, Sheets and Canvases become link cards."),
        on_page: pageRef.describe("The board page to put it on (id or name). Default: the first page."),
        section: z.string().max(64).optional().describe("Id of a section to put it in, on its free right side."),
        x: n().optional(),
        y: n().optional(),
        device: z.enum(["phone", "desktop"]).optional().describe("Frame size: phone 390×844 (default for pages), desktop 1280×800 (default for decks: 1280×720)."),
        name: z.string().max(200).optional().describe("Label above the frame (default: the page's title)."),
        status: z.enum(["ok", "no", "new"]).optional().describe('"new" marks a fresh iteration.'),
        lineage_from: z.string().max(64).optional().describe("Id of the frame this one comes from: draws a dotted arrow labelled \"vient de\"."),
      }),
    },
    async (input) =>
      guard(async () => {
        if (!input.page_id && !input.item_id) throw new Error("Give page_id (a published page or deck) or item_id (a library item).");
        const data = await api<CanvasJson>("GET", `/${input.canvas_id}`);
        const pg = resolvePage(data.nodes, input.on_page);
        // What is it? Ask the library.
        const tree = await library.tree();
        const item = input.item_id ? tree.items.find((i) => i.id === input.item_id) : tree.items.find((i) => i.ref === input.page_id && (i.kind === "page" || i.kind === "deck"));
        if (input.item_id && !item) throw new Error(`No library item ${input.item_id}.`);
        const kind = item?.kind ?? "page";
        const ref = input.page_id ?? item?.ref ?? "";
        const title = input.name ?? item?.title ?? "Page";
        const isFrame = kind === "page" || kind === "deck";
        const desk = input.device ? input.device === "desktop" : kind === "deck";
        const w = isFrame ? (desk ? 1280 : 390) : 420;
        const h = isFrame ? (desk ? (kind === "deck" ? 720 : 800) : 844) : 84;
        let x = input.x, y = input.y;
        const on = data.nodes.filter((e) => e.page === pg.id && e.type !== "arrow" && e.type !== "pin" && e.type !== "claim");
        const extra: unknown[] = [];
        if (x === undefined || y === undefined) {
          const sec = input.section ? on.find((e) => e.id === input.section && e.type === "section") : undefined;
          if (input.section && !sec) throw new Error(`No section ${input.section} on page "${String(pg.name)}".`);
          if (sec) {
            const kids = on.filter((e) => e !== sec && e.type !== "section" && inside(e, sec));
            const kb = box(kids);
            x = kb ? kb.x + kb.w + 60 : (sec.x ?? 0) + 60;
            y = (sec.y ?? 0) + 80;
            // grow the section to hold it
            const needW = x + w + 60 - (sec.x ?? 0), needH = y + h + 60 - (sec.y ?? 0);
            if (needW > (sec.w ?? 0) || needH > (sec.h ?? 0)) extra.push({ op: "patch", id: sec.id, set: { w: Math.max(sec.w ?? 0, needW), h: Math.max(sec.h ?? 0, needH) } });
          } else {
            const b = box(on);
            x = b ? b.x + b.w + 120 : 0;
            y = b ? b.y + 50 : 0;
          }
        }
        const id = newId(isFrame ? "frame" : "card");
        const node = isFrame
          ? { id, type: "frame", page: pg.id, x, y, w, h, ref, kind, name: title, device: desk ? "desktop" : "phone", ...(input.status ? { status: input.status } : {}) }
          : { id, type: "card", page: pg.id, x, y, w, h, kind, title, url: `/id/library/go/${item!.id}`, item_id: item!.id };
        const ops: unknown[] = [...extra, { op: "put", node }];
        if (input.lineage_from) ops.push({ op: "put", node: { id: newId("arrow"), type: "arrow", page: pg.id, from: input.lineage_from, to: id, dash: true, label: "vient de" } });
        await api<CanvasJson>("POST", `/${input.canvas_id}/ops`, { ops });
        return ok(`"${title}" placed as a ${isFrame ? `${desk ? "desktop" : "phone"} frame` : "link card"} [${id}] at (${Math.round(x!)}, ${Math.round(y!)}) on page "${String(pg.name)}". Link: ${link(input.canvas_id)}`, { id, x, y });
      }),
  );
}
