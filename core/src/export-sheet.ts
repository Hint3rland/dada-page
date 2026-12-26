import ExcelJS from "exceljs";
import { escapeHtml, printPage } from "./export-print.ts";
import { tr } from "./lang/index.ts";

/**
 * A Dada Sheet as Excel (.xlsx), CSV, a Markdown table and a page to print.
 *
 * Every column and every row is exported, whatever view is open: the file holds the data.
 * Chips become their names ("Lumière, Son"), dates become real dates in Excel, numbers stay
 * numbers and check boxes become VRAI/FAUX, so formulas and filters work in Excel.
 */

export type CellValue = string | number | boolean | Date | null;

export interface FlatCell {
  value: CellValue;
  /** What a person reads (chips joined by ", "). */
  text: string;
  /** A light colour for a status chip (hex without #). */
  fill?: string;
  /** A link to open, for link chips with one target. */
  href?: string;
}

export interface FlatSheet {
  title: string;
  columns: { name: string; kind: string; width?: number }[];
  rows: FlatCell[][];
}

interface SheetItemLike {
  id: string;
  type: string;
  [k: string]: unknown;
}

export interface SheetLookups {
  tags: Map<string, { name: string; color: string }>;
  people: Map<string, string>;
  links: Map<string, { title: string; url?: string }>;
}

/** Light fills that match the chip colours of the Sheet app. */
const FILLS: Record<string, string> = {
  gray: "EFEFED",
  brown: "F1E6DE",
  orange: "FBE4D2",
  yellow: "FBF0C9",
  green: "DDF0E2",
  blue: "DCEAFB",
  purple: "EAE1F7",
  pink: "F8DFEA",
  red: "FBDCD8",
};

const byOrder = (a: SheetItemLike, b: SheetItemLike) => (Number(a.order) || 0) - (Number(b.order) || 0);

export function flattenSheet(title: string, items: SheetItemLike[], look: SheetLookups): FlatSheet {
  const cols = items.filter((x) => x.type === "column").sort(byOrder);
  const rows = items.filter((x) => x.type === "row").sort(byOrder);
  const names = (ids: unknown, map: (id: string) => string | undefined) => (Array.isArray(ids) ? ids : ids == null || ids === "" ? [] : [ids]).map((x) => map(String(x)) ?? "").filter(Boolean);
  return {
    title,
    columns: cols.map((c) => ({ name: String(c.name ?? ""), kind: String(c.kind ?? "text"), width: typeof c.width === "number" ? c.width : undefined })),
    rows: rows.map((r) => {
      const cells = (r.cells ?? {}) as Record<string, unknown>;
      return cols.map((c): FlatCell => {
        const v = cells[c.id];
        switch (c.kind) {
          case "number":
            return typeof v === "number" && Number.isFinite(v) ? { value: v, text: String(v).replace(".", ",") } : { value: null, text: "" };
          case "check":
            return v === undefined || v === null ? { value: null, text: "" } : { value: !!v, text: v ? tr("Oui") : tr("Non") };
          case "date": {
            const s = typeof v === "string" ? v.slice(0, 10) : "";
            if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return { value: null, text: "" };
            const [y, m, d] = s.split("-");
            return { value: new Date(`${s}T00:00:00Z`), text: `${d}/${m}/${y}` };
          }
          case "status":
          case "tags": {
            const list = names(v, (id) => look.tags.get(id)?.name);
            const first = Array.isArray(v) && v.length === 1 ? look.tags.get(String(v[0])) : undefined;
            const text = list.join(", ");
            return { value: text || null, text, ...(c.kind === "status" && first ? { fill: FILLS[first.color] ?? FILLS.gray } : {}) };
          }
          case "people": {
            const text = names(v, (id) => look.people.get(id)).join(", ");
            return { value: text || null, text };
          }
          case "link": {
            const ids = Array.isArray(v) ? v.map(String) : [];
            const text = names(ids, (id) => look.links.get(id)?.title).join(", ");
            const one = ids.length === 1 ? look.links.get(ids[0]!)?.url : undefined;
            return { value: text || null, text, ...(one ? { href: one } : {}) };
          }
          default: {
            const text = v === undefined || v === null ? "" : String(v);
            return { value: text || null, text };
          }
        }
      });
    }),
  };
}

/** A sheet name Excel accepts: 31 characters, none of []:*?/\ */
export function excelSheetName(s: string): string {
  return (s.replace(/[[\]:*?/\\]/g, " ").trim() || tr("Feuille")).slice(0, 31);
}

export async function sheetToXlsx(sheet: FlatSheet, meta: { author?: string } = {}): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = meta.author ?? "Dada Page";
  wb.created = new Date();
  wb.title = sheet.title;
  const ws = wb.addWorksheet(excelSheetName(sheet.title), { views: [{ state: "frozen", ySplit: 1 }] });
  ws.columns = sheet.columns.map((c, i) => {
    const longest = Math.max(c.name.length, ...sheet.rows.slice(0, 500).map((r) => (r[i]?.text ?? "").length));
    const width = c.width ? Math.round(c.width / 7) : Math.min(60, Math.max(10, longest + 2));
    return { header: c.name, key: `c${i}`, width: c.kind === "date" ? Math.max(12, width) : width };
  });
  const header = ws.getRow(1);
  header.font = { bold: true, color: { argb: "FF37352F" } };
  header.alignment = { vertical: "middle" };
  header.height = 22;
  header.eachCell((cell) => {
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF1F1EF" } };
    cell.border = { bottom: { style: "thin", color: { argb: "FFD9D8D4" } } };
  });
  for (const r of sheet.rows) {
    const row = ws.addRow(r.map((c) => (c.href && typeof c.value === "string" ? { text: c.value, hyperlink: c.href } : c.value)));
    row.alignment = { vertical: "top", wrapText: true };
    r.forEach((c, i) => {
      const cell = row.getCell(i + 1);
      const kind = sheet.columns[i]?.kind;
      if (kind === "date" && c.value instanceof Date) cell.numFmt = "dd/mm/yyyy";
      if (c.fill) cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: `FF${c.fill}` } };
      if (c.href) cell.font = { color: { argb: "FF2E6FD8" }, underline: true };
    });
  }
  if (sheet.columns.length) ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: Math.max(1, sheet.rows.length + 1), column: sheet.columns.length } };
  return Buffer.from(await wb.xlsx.writeBuffer());
}

/** CSV that Excel opens well in French: semicolons, a BOM for accents, dates as dd/mm/yyyy. */
export function sheetToCsv(sheet: FlatSheet, sep = ";"): string {
  const q = (s: string) => (s.includes(sep) || /["\n\r]/.test(s) || s.startsWith(" ") ? `"${s.replace(/"/g, '""')}"` : s);
  const lines = [sheet.columns.map((c) => q(c.name)).join(sep), ...sheet.rows.map((r) => r.map((c) => q(c.text)).join(sep))];
  return "\uFEFF" + lines.join("\r\n") + "\r\n";
}

export function sheetToMarkdown(sheet: FlatSheet): string {
  const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\r?\n/g, "<br>");
  if (!sheet.columns.length) return `# ${sheet.title}\n\n_(tableau vide)_\n`;
  return [
    `# ${sheet.title}`,
    "",
    `| ${sheet.columns.map((c) => cell(c.name)).join(" | ")} |`,
    `| ${sheet.columns.map((c) => (c.kind === "number" ? "---:" : "---")).join(" | ")} |`,
    ...sheet.rows.map((r) => `| ${r.map((c) => cell(c.text)).join(" | ")} |`),
    "",
  ].join("\n");
}

export function sheetToPrint(sheet: FlatSheet): string {
  const head = sheet.columns.map((c) => `<th>${escapeHtml(c.name)}</th>`).join("");
  const body = sheet.rows
    .map((r) => `<tr>${r.map((c, i) => `<td${sheet.columns[i]?.kind === "number" ? ' style="text-align:right"' : ""}>${c.fill ? `<span class="chip" style="background:#${c.fill}">${escapeHtml(c.text)}</span>` : escapeHtml(c.text)}</td>`).join("")}</tr>`)
    .join("");
  return printPage({
    title: sheet.title,
    landscape: sheet.columns.length > 5,
    css: `.chip{display:inline-block;padding:1px 7px;border-radius:4px;font-size:9.5pt}td{white-space:pre-wrap}`,
    body: `<h1>${escapeHtml(sheet.title)}</h1><p class="meta">${sheet.rows.length} ligne${sheet.rows.length > 1 ? "s" : ""}</p><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`,
  });
}
