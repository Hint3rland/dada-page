import { escapeHtml, printPage } from "./export-print.ts";
import { tr } from "./lang/index.ts";

/**
 * A Dada Canvas as pictures (one SVG per canvas page), a PDF (one canvas page per sheet of
 * paper) and Markdown (the words on the board, section by section).
 *
 * The SVG is drawn on the server from the board's nodes: notes, text, shapes, sections,
 * arrows, link cards and images. A Web page shown in a frame appears as a labelled frame
 * (its own export gives the page itself).
 */

export interface BoardNode {
  id: string;
  type: string;
  page: string | null;
  [k: string]: unknown;
}

const STICKY: Record<string, string> = { yellow: "#FFF3B8", pink: "#FFD9DC", blue: "#DCEBFF", green: "#D9F2E3" };
const FONT = `Inter, "Helvetica Neue", Helvetica, Arial, sans-serif`;

const n = (v: unknown, d = 0) => (typeof v === "number" && Number.isFinite(v) ? v : d);

/** Splits text into lines that fit a width, by a rough average letter width. */
export function wrap(text: string, width: number, size: number): string[] {
  const max = Math.max(4, Math.floor(width / (size * 0.53)));
  const out: string[] = [];
  for (const para of String(text ?? "").split(/\r?\n/)) {
    let line = "";
    for (const word of para.split(/\s+/)) {
      if (!word) continue;
      if (!line) line = word;
      else if ((line + " " + word).length <= max) line += " " + word;
      else {
        out.push(line);
        line = word;
      }
      while (line.length > max) {
        out.push(line.slice(0, max));
        line = line.slice(max);
      }
    }
    out.push(line);
  }
  return out;
}

function textBlock(x: number, y: number, w: number, h: number, text: string, size: number, opts: { weight?: number; color?: string; center?: boolean; lh?: number } = {}): string {
  const lh = size * (opts.lh ?? 1.4);
  let lines = wrap(text, w, size);
  const fit = Math.max(1, Math.floor(h / lh));
  if (lines.length > fit) lines = [...lines.slice(0, fit - 1), `${lines[fit - 1]}…`];
  const top = opts.center ? y + (h - lines.length * lh) / 2 : y;
  const tx = opts.center ? x + w / 2 : x;
  const spans = lines.map((l, i) => `<tspan x="${tx}" y="${(top + size + i * lh).toFixed(1)}">${escapeHtml(l)}</tspan>`).join("");
  return `<text font-family='${FONT}' font-size="${size}" font-weight="${opts.weight ?? 400}" fill="${opts.color ?? "#2B2A27"}"${opts.center ? ' text-anchor="middle"' : ""}>${spans}</text>`;
}

/** Where an arrow leaves a box towards another one: the middle of the facing side. */
function anchor(a: BoardNode, b: BoardNode): [{ x: number; y: number }, { x: number; y: number }, "h" | "v"] {
  const ac = { x: n(a.x) + n(a.w) / 2, y: n(a.y) + n(a.h) / 2 };
  const bc = { x: n(b.x) + n(b.w) / 2, y: n(b.y) + n(b.h) / 2 };
  const dx = bc.x - ac.x;
  const dy = bc.y - ac.y;
  if (Math.abs(dx) > Math.abs(dy)) {
    return [{ x: dx > 0 ? n(a.x) + n(a.w) : n(a.x), y: ac.y }, { x: dx > 0 ? n(b.x) : n(b.x) + n(b.w), y: bc.y }, "h"];
  }
  return [{ x: ac.x, y: dy > 0 ? n(a.y) + n(a.h) : n(a.y) }, { x: bc.x, y: dy > 0 ? n(b.y) : n(b.y) + n(b.h) }, "v"];
}

export function canvasPages(nodes: BoardNode[]): BoardNode[] {
  return nodes.filter((x) => x.type === "page").sort((a, b) => n(a.order) - n(b.order));
}

/**
 * One canvas page as an SVG picture. `image` turns a stored image address
 * (/id/canvas-files/…) into a data: URL so the file stands alone.
 */
export function canvasPageToSvg(nodes: BoardNode[], pageId: string, image: (src: string) => string | null = () => null): string {
  const on = nodes.filter((x) => x.page === pageId && x.type !== "pin" && x.type !== "claim");
  const boxes = on.filter((x) => x.type !== "arrow");
  if (!boxes.length) return `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="400" viewBox="0 0 800 400"><rect width="800" height="400" fill="#FBFBFA"/>${textBlock(0, 170, 800, 60, tr("Page vide"), 22, { color: "#A6A5A1", center: true })}</svg>`;
  const pad = 60;
  const minX = Math.min(...boxes.map((b) => n(b.x))) - pad;
  const minY = Math.min(...boxes.map((b) => n(b.y) - (b.type === "section" ? 50 : 0))) - pad;
  const maxX = Math.max(...boxes.map((b) => n(b.x) + n(b.w, 200))) + pad;
  const maxY = Math.max(...boxes.map((b) => n(b.y) + n(b.h, 100))) + pad;
  const W = Math.round(maxX - minX);
  const H = Math.round(maxY - minY);
  const byId = new Map(on.map((x) => [x.id, x]));
  // sections under everything, then the rest in their stored order
  const order = [...boxes.filter((b) => b.type === "section"), ...boxes.filter((b) => b.type !== "section")];
  const parts: string[] = [];
  for (const e of order) {
    const x = n(e.x);
    const y = n(e.y);
    const w = n(e.w, 200);
    const h = n(e.h, 100);
    const text = String(e.text ?? "");
    switch (e.type) {
      case "section":
        parts.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="12" fill="none" stroke="#C9C8C3" stroke-width="1.5"/>`);
        parts.push(textBlock(x + 2, y - 44, w, 34, `${text || "Section"}${e.sub ? `  ·  ${e.sub}` : ""}`, 22, { weight: 600, color: "#1F1E1C" }));
        break;
      case "sticky":
        parts.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="4" fill="${STICKY[String(e.color)] ?? STICKY.yellow}"/>`);
        parts.push(textBlock(x + 18, y + 14, w - 36, h - 28 - (e.by ? 26 : 0), text, 21));
        if (e.by) parts.push(textBlock(x + 18, y + h - 36, w - 36, 22, String(e.by_agent || e.by), 14, { color: "#7A7974" }));
        break;
      case "text": {
        const size = e.size === "h" ? 72 : 22;
        parts.push(textBlock(x, y, w, Math.max(h, size * 1.5), text, size, { weight: e.size === "h" ? 500 : 400, color: e.size === "lead" ? "#55534E" : "#1F1E1C", lh: e.size === "h" ? 1.1 : 1.45 }));
        break;
      }
      case "shape":
        parts.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="14" fill="#FFFFFF" stroke="#3D3C39" stroke-width="2"/>`);
        parts.push(textBlock(x + 14, y + 10, w - 28, h - 20, text, 20, { weight: 500, center: true }));
        break;
      case "card":
        parts.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="10" fill="#FFFFFF" stroke="#DAD9D5"/>`);
        parts.push(textBlock(x + 16, y + h / 2 - 26, w - 32, 26, String(e.title || tr("Lien")), 19, { weight: 500 }));
        if (e.sub || e.kind) parts.push(textBlock(x + 16, y + h / 2 + 2, w - 32, 22, String(e.sub || e.kind), 14, { color: "#8C8B87" }));
        break;
      case "frame":
        parts.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="8" fill="#F7F7F5" stroke="#DAD9D5"/>`);
        parts.push(`<rect x="${x}" y="${y}" width="${w}" height="40" rx="8" fill="#FFFFFF" stroke="#DAD9D5"/>`);
        parts.push(textBlock(x + 14, y + 8, w - 28, 26, String(e.name || "Page"), 16, { weight: 600 }));
        parts.push(textBlock(x + 20, y + 40, w - 40, h - 40, e.ref ? tr("Page Web (exportée à part)") : tr("Cadre vide"), 18, { color: "#A6A5A1", center: true }));
        break;
      case "image": {
        const src = String(e.src ?? "");
        const href = src.startsWith("/id/canvas-files/") ? image(src) : /^https:\/\//.test(src) ? src : null;
        if (href) parts.push(`<image x="${x}" y="${y}" width="${w}" height="${h - (e.cap ? 30 : 0)}" preserveAspectRatio="xMidYMid meet" href="${escapeHtml(href)}"/>`);
        else parts.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#F1F1EF"/>`);
        if (e.cap) parts.push(textBlock(x, y + h - 26, w, 24, String(e.cap), 15, { color: "#73726E", center: true }));
        break;
      }
    }
  }
  for (const l of on.filter((x) => x.type === "arrow" && !x.hidden)) {
    const a = byId.get(String(l.from));
    const b = byId.get(String(l.to));
    if (!a || !b) continue;
    const [p, q, dir] = anchor(a, b);
    const m = dir === "h" ? `C ${(p.x + q.x) / 2} ${p.y}, ${(p.x + q.x) / 2} ${q.y},` : `C ${p.x} ${(p.y + q.y) / 2}, ${q.x} ${(p.y + q.y) / 2},`;
    parts.push(`<path d="M ${p.x} ${p.y} ${m} ${q.x} ${q.y}" fill="none" stroke="#8C8B87" stroke-width="2"${l.dash ? ' stroke-dasharray="8 6"' : ""} marker-end="url(#ah)"/>`);
    if (l.label) parts.push(`<text x="${(p.x + q.x) / 2 + 12}" y="${(p.y + q.y) / 2}" font-family='${FONT}' font-size="18" fill="#55534E">${escapeHtml(l.label)}</text>`);
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="${minX} ${minY} ${W} ${H}"><defs><marker id="ah" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M1 1L9 5L1 9" fill="none" stroke="#8C8B87" stroke-width="1.8"/></marker></defs><rect x="${minX}" y="${minY}" width="${W}" height="${H}" fill="#FBFBFA"/>${parts.join("")}</svg>`;
}

/** The words on the board: per page, per section, notes as a list. */
export function canvasToMarkdown(title: string, nodes: BoardNode[]): string {
  const out = [`# ${title}`, ""];
  const pages = canvasPages(nodes);
  const inside = (s: BoardNode, e: BoardNode) => n(e.x) >= n(s.x) && n(e.y) >= n(s.y) && n(e.x) + n(e.w) <= n(s.x) + n(s.w) && n(e.y) + n(e.h) <= n(s.y) + n(s.h);
  const line = (e: BoardNode): string | null => {
    const t = String(e.text ?? "").trim().replace(/\n+/g, " ");
    switch (e.type) {
      case "sticky":
        return t ? `- ${t}${e.by ? ` _(${e.by_agent || e.by})_` : ""}` : null;
      case "text":
        return t ? (e.size === "h" ? `**${t}**` : t) : null;
      case "shape":
        return t ? `- [${t}]` : null;
      case "card":
        return `- [${e.title || tr("Lien")}](${e.url || "#"})`;
      case "frame":
        return `- Page Web : ${e.name || "Page"}`;
      case "image":
        return e.cap ? `- Image : ${e.cap}` : "- Image";
      default:
        return null;
    }
  };
  const readOrder = (a: BoardNode, b: BoardNode) => n(a.y) - n(b.y) || n(a.x) - n(b.x);
  for (const p of pages) {
    if (pages.length > 1) out.push(`## ${p.name || "Page"}`, "");
    const on = nodes.filter((x) => x.page === p.id);
    const sections = on.filter((x) => x.type === "section").sort(readOrder);
    const placed = new Set<string>();
    for (const s of sections) {
      out.push(`${pages.length > 1 ? "###" : "##"} ${s.text || "Section"}`, "");
      for (const e of on.filter((x) => x.type !== "section" && inside(s, x)).sort(readOrder)) {
        placed.add(e.id);
        const l = line(e);
        if (l) out.push(l);
      }
      out.push("");
    }
    const rest = on.filter((x) => x.type !== "section" && !placed.has(x.id)).sort(readOrder).map(line).filter(Boolean) as string[];
    if (rest.length) out.push(...rest, "");
  }
  return out.join("\n");
}

export function canvasToPrint(title: string, svgs: { name: string; svg: string }[]): string {
  return printPage({
    title,
    landscape: true,
    css: `.cp{break-after:page;margin:0 0 24px}.cp h2{font-size:13pt;margin:0 0 8px;color:#55534E}.cp svg{width:100%;height:auto;max-height:165mm;display:block}`,
    body: `<h1>${escapeHtml(title)}</h1>${svgs.map((s) => `<section class="cp">${svgs.length > 1 ? `<h2>${escapeHtml(s.name)}</h2>` : ""}${s.svg.replace(/^<svg /, '<svg preserveAspectRatio="xMidYMid meet" ')}</section>`).join("")}`,
  });
}
