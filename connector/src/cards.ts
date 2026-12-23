/**
 * What a sheet or a canvas looks like in a chat card (ui/work-card, sheetCard, canvasCard).
 *
 * No tool shows this card today: a card in the chat means "Dada Page needs you" (see chat-confirm.ts), and
 * these ones appeared each time an agent worked. The drawings are kept for a card shown only when the
 * person asks to see something.
 */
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
