/**
 * PDF export: a clean page made for paper that opens the browser's print window by itself,
 * where people pick "Enregistrer au format PDF". The browser draws the PDF, so text stays
 * selectable, fonts are the real ones and nothing heavy (a headless browser) runs on the server.
 *
 * These pages are always sent with a sandbox policy (see PRINT_HEADERS): they run with no
 * access to the person's session, even when they carry a page or a deck made by an agent.
 */
import { lang, tr } from "./lang/index.ts";

export function escapeHtml(s: unknown): string {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** Opens the print window once the page and its images are ready. */
export const PRINT_SCRIPT = `<script>addEventListener("load",function(){setTimeout(function(){window.print()},350)})</script>`;

/** Sandboxed: no cookies, no same-origin access; scripts only for printing. */
export const PRINT_HEADERS: Record<string, string> = {
  "Content-Security-Policy": "sandbox allow-scripts allow-modals allow-popups",
  "X-Content-Type-Options": "nosniff",
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
};

const BASE_CSS = `
@page{size:A4;margin:18mm 16mm}
*{box-sizing:border-box}
html{-webkit-print-color-adjust:exact;print-color-adjust:exact}
body{margin:0;color:#1F1E1C;font:400 11pt/1.55 "Inter",ui-sans-serif,-apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif}
.sheet{max-width:820px;margin:0 auto;padding:32px 24px}
@media print{.sheet{max-width:none;padding:0}.hint{display:none}}
.hint{position:sticky;top:0;margin:0 0 24px;padding:10px 14px;border-radius:8px;background:#F1F1EF;color:#55534E;font-size:13px}
h1,h2,h3{font-family:"Source Serif 4","Iowan Old Style",Charter,Georgia,serif;font-weight:500;line-height:1.2;break-after:avoid}
h1{font-size:26pt;margin:0 0 16px}h2{font-size:18pt;margin:28px 0 10px}h3{font-size:14pt;margin:22px 0 8px}
p,li{orphans:3;widows:3}
a{color:#2E6FD8}
blockquote{margin:12px 0;padding:2px 0 2px 14px;border-left:3px solid #D9D8D4;color:#55534E}
code{font:10pt/1.4 "JetBrains Mono",ui-monospace,Menlo,Consolas,monospace;background:#F1F1EF;padding:1px 4px;border-radius:3px}
pre{background:#F6F6F4;padding:12px 14px;border-radius:6px;overflow:hidden;white-space:pre-wrap}pre code{background:none;padding:0}
table{border-collapse:collapse;width:100%;margin:12px 0;font-size:10pt}
th,td{border:1px solid #E3E2DE;padding:6px 8px;text-align:left;vertical-align:top}
th{background:#F7F7F5;font-weight:600}
tr{break-inside:avoid}
thead{display:table-header-group}
img{max-width:100%}
hr{border:0;border-top:1px solid #E3E2DE;margin:20px 0}
.meta{color:#73726E;font-size:9.5pt;margin:-8px 0 20px}
`;

export function printPage(input: { title: string; body: string; css?: string; landscape?: boolean; hint?: boolean }): string {
  const page = input.landscape ? `@page{size:A4 landscape;margin:12mm}` : "";
  const hint = input.hint === false ? "" : tr`<p class="hint">La fenêtre d'impression s'ouvre. Choisissez « Enregistrer au format PDF ».</p>`;
  return `<!doctype html><html lang="${lang()}"><head><meta charset="utf-8"><title>${escapeHtml(input.title)}</title><meta name="viewport" content="width=device-width,initial-scale=1"><style>${BASE_CSS}${page}${input.css ?? ""}</style></head><body><div class="sheet">${hint}${input.body}</div>${PRINT_SCRIPT}</body></html>`;
}

/**
 * A page or deck made elsewhere (its own HTML), with the print window added.
 * The page keeps its own look and print rules (decks print one slide per page).
 */
export function withPrint(html: string): string {
  if (/<\/body>/i.test(html)) return html.replace(/<\/body>(?![\s\S]*<\/body>)/i, `${PRINT_SCRIPT}</body>`);
  return html + PRINT_SCRIPT;
}
