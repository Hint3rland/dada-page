import type { McpServer } from "@modelcontextprotocol/server";

/**
 * The work card: what an agent made or changed in Sheet, Canvas or Doc, and a project's tasks,
 * shown right in the chat (MCP Apps) with a button to open it in Dada Page.
 * Pages and decks have their own card (page-card), with the preview and the Publier / Refuser buttons.
 *
 * What the card draws (a sheet's first rows, a canvas's map) travels in _meta["dada/card"]:
 * the app's card reads it, the model does not, so it costs no context.
 */
export const WORK_CARD_URI = "ui://open-base/work-card.html";
export const CARD_META = "dada/card";

/** Tools whose result shows the work card. Reads are left out: an agent reads often, and a card each time is noise. */
export const CARD_TOOLS = new Set([
  "create_sheet",
  "edit_sheet",
  "create_canvas",
  "edit_canvas",
  "place_page",
  "create_document",
  "list_tasks",
  "create_task",
  "update_task",
]);

/** What a sheet card shows: the columns and the first rows, as text. */
export interface SheetCard {
  kind: "sheet";
  title: string;
  link: string;
  columns: { name: string; kind: string }[];
  rows: { cells: string[]; colors: (string | null)[] }[];
  total: number;
}
/** What a canvas card shows: a small map of the first page. */
export interface CanvasCard {
  kind: "canvas";
  title: string;
  link: string;
  page: string;
  pages: number;
  nodes: { id: string; type: string; x: number; y: number; w: number; h: number; text?: string; color?: string; from?: string; to?: string }[];
}
export type WorkCard = SheetCard | CanvasCard;

/**
 * Makes the listed tools show the work card. Call it right after creating the server,
 * before any tool is registered.
 */
export function withWorkCards(server: McpServer): McpServer {
  const register = server.registerTool.bind(server) as (...args: unknown[]) => unknown;
  (server as unknown as { registerTool: (...args: unknown[]) => unknown }).registerTool = (name: unknown, config: unknown, ...rest: unknown[]) => {
    if (!CARD_TOOLS.has(String(name))) return register(name, config, ...rest);
    const c = (config ?? {}) as { _meta?: Record<string, unknown> };
    // Both spellings: the MCP Apps one and the older flat key some apps still read.
    const _meta = { ...c._meta, ui: { ...(c._meta?.ui as object), resourceUri: WORK_CARD_URI }, "ui/resourceUri": WORK_CARD_URI };
    return register(name, { ...c, _meta }, ...rest);
  };
  return server;
}
