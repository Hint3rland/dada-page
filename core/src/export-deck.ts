import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import pptxgenModule from "pptxgenjs";
import type * as PX from "pptxgenjs";

// pptxgenjs ships CommonJS types: at run time the default import is the class itself.
const PptxGenJS = ((pptxgenModule as unknown as { default?: unknown }).default ?? pptxgenModule) as unknown as new () => PX.default;
type TextProps = PX.default.TextProps;
import { escapeHtml, printPage } from "./export-print.ts";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { isPrivateAddress } from "./themes-routes.ts";

/**
 * A Dada Deck as PowerPoint (.pptx) and as Markdown.
 *
 * Each slide is rebuilt with real text boxes (not a picture), so people can edit it in
 * PowerPoint, Keynote or Google Slides. Colours and fonts follow the deck's theme; speaker
 * notes go into PowerPoint's notes. A slide in free HTML keeps its text only.
 * The PDF comes from the deck's own page, which already prints one slide per page.
 */

export interface DeckSlide {
  id?: string;
  layout: string;
  kicker?: string;
  title?: string;
  subtitle?: string;
  body?: string;
  bullets?: string[];
  columns?: { heading?: string; body: string }[];
  quote?: string;
  author?: string;
  value?: string;
  label?: string;
  image?: string;
  image_alt?: string;
  caption?: string;
  image_side?: "left" | "right";
  html?: string;
  notes?: string;
}

export interface DeckData {
  title: string;
  theme?: string;
  theme_data?: { spec?: { colors?: Record<string, unknown>; fonts?: { titles?: string; body?: string } } };
  lang?: string;
  author?: string;
  slides: DeckSlide[];
}

interface Palette {
  bg: string;
  ink: string;
  muted: string;
  accent: string;
  onAccent: string;
  titleFont: string;
  bodyFont: string;
}

/** The built-in deck themes (deck/src/style.ts), reduced to what PowerPoint understands. */
const BUILT_IN: Record<string, Palette> = {
  clair: { bg: "FFFFFF", ink: "191919", muted: "787774", accent: "2E6FD8", onAccent: "FFFFFF", titleFont: "Arial", bodyFont: "Arial" },
  dada: { bg: "F3EEE4", ink: "161412", muted: "6E665B", accent: "E4422B", onAccent: "161412", titleFont: "Arial Black", bodyFont: "Arial" },
  nuit: { bg: "0F1013", ink: "F3F0E8", muted: "9A978F", accent: "C8F135", onAccent: "0F1013", titleFont: "Arial", bodyFont: "Arial" },
  papier: { bg: "FFFFFF", ink: "141414", muted: "6B6B6B", accent: "2B4FE0", onAccent: "FFFFFF", titleFont: "Georgia", bodyFont: "Arial" },
};

const hex = (v: unknown, fallback: string) => {
  const s = String(v ?? "").trim();
  const m = /^#?([0-9a-f]{6})$/i.exec(s) ?? /^#?([0-9a-f]{3})$/i.exec(s);
  if (!m) return fallback;
  return m[1]!.length === 3 ? m[1]!.split("").map((c) => c + c).join("").toUpperCase() : m[1]!.toUpperCase();
};
/** First family of a CSS font stack: "Inter", Helvetica → Inter. */
const family = (stack: unknown, fallback: string) => {
  const first = String(stack ?? "").split(",")[0]?.trim().replace(/^["']|["']$/g, "");
  return first && !/^(ui-|system-ui|-apple)/.test(first) ? first : fallback;
};

export function deckPalette(deck: DeckData): Palette {
  const base = BUILT_IN[deck.theme ?? ""] ?? BUILT_IN.clair!;
  const spec = deck.theme_data?.spec;
  if (!spec) return base;
  const c = spec.colors ?? {};
  return {
    bg: hex(c.background, base.bg),
    ink: hex(c.text, base.ink),
    muted: hex(c.muted, base.muted),
    accent: hex(c.accent, base.accent),
    onAccent: hex(c.on_accent, base.onAccent),
    titleFont: family(spec.fonts?.titles, base.titleFont),
    bodyFont: family(spec.fonts?.body, base.bodyFont),
  };
}

// ---------- the deck's light markup: **bold**, *italic*, `code`, [link](url) ----------

interface Run {
  text: string;
  options?: { bold?: boolean; italic?: boolean; fontFace?: string; hyperlink?: { url: string }; breakLine?: boolean };
}

const MARK = /(\*\*([^*]+)\*\*|\*([^*]+)\*|_([^_]+)_|`([^`]+)`|\[([^\]]+)\]\((https?:[^)\s]+)\))/g;

function runs(text: string): Run[] {
  const out: Run[] = [];
  const lines = String(text ?? "").split(/\r?\n/);
  lines.forEach((line, li) => {
    let last = 0;
    for (const m of line.matchAll(MARK)) {
      if (m.index! > last) out.push({ text: line.slice(last, m.index) });
      if (m[2]) out.push({ text: m[2], options: { bold: true } });
      else if (m[3] || m[4]) out.push({ text: (m[3] ?? m[4])!, options: { italic: true } });
      else if (m[5]) out.push({ text: m[5], options: { fontFace: "Consolas" } });
      else if (m[6]) out.push({ text: m[6], options: { hyperlink: { url: m[7]! } } });
      last = m.index! + m[0].length;
    }
    if (last < line.length || out.length === 0) out.push({ text: line.slice(last) });
    if (li < lines.length - 1) out[out.length - 1]!.options = { ...(out[out.length - 1]!.options ?? {}), breakLine: true };
  });
  return out;
}

/**
 * pptxgenjs writes paragraph settings (bullet, spacing, alignment) from every run of a line,
 * and PowerPoint keeps the last one. So they go on the first run of each line only, never on the box.
 */
function paras(rs: Run[], p: Record<string, unknown>): Run[] {
  let start = true;
  return rs.map((r) => {
    const out = start ? { ...r, options: { ...r.options, ...p } as Run["options"] } : r;
    start = !!r.options?.breakLine;
    return out;
  });
}

export function plain(text: string | undefined): string {
  return String(text ?? "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, "$1 ($2)");
}

/** Text of a free-HTML slide: tags out, entities decoded, blocks on their own lines. */
export function htmlText(html: string | undefined): string {
  return String(html ?? "")
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, "")
    .replace(/<\/(p|div|h[1-6]|li|tr|section|article)>|<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&(amp|lt|gt|quot|#39);/g, (_, e: string) => ({ amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" })[e]!)
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
}

// ---------- images ----------

export interface LoadedImage {
  data: string; // data:image/...;base64,...
  w: number;
  h: number;
}

/** Width and height read from the file's first bytes (PNG, JPEG, GIF, WebP). */
export function imageSize(b: Uint8Array): { w: number; h: number } | null {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b.length > 24 && b[0] === 0x89 && b[1] === 0x50) return { w: dv.getUint32(16), h: dv.getUint32(20) };
  if (b.length > 10 && b[0] === 0x47 && b[1] === 0x49) return { w: dv.getUint16(6, true), h: dv.getUint16(8, true) };
  if (b.length > 30 && b[0] === 0x52 && b[8] === 0x57 && b[9] === 0x45) {
    const kind = String.fromCharCode(b[12]!, b[13]!, b[14]!, b[15]!);
    if (kind === "VP8X") return { w: 1 + (b[24]! | (b[25]! << 8) | (b[26]! << 16)), h: 1 + (b[27]! | (b[28]! << 8) | (b[29]! << 16)) };
    if (kind === "VP8 ") return { w: dv.getUint16(26, true) & 0x3fff, h: dv.getUint16(28, true) & 0x3fff };
    if (kind === "VP8L") {
      const n = dv.getUint32(21, true);
      return { w: 1 + (n & 0x3fff), h: 1 + ((n >> 14) & 0x3fff) };
    }
  }
  if (b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) return null;
      const marker = b[i + 1]!;
      const len = dv.getUint16(i + 2);
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { w: dv.getUint16(i + 7), h: dv.getUint16(i + 5) };
      i += 2 + len;
    }
  }
  return null;
}

export type ImageLoader = (src: string) => Promise<LoadedImage | null>;

/** Loads data: URLs as they are and https images over the network (at most 8 MB, 10 s). */
export const loadImage: ImageLoader = async (src) => {
  try {
    let bytes: Uint8Array;
    let type: string;
    const m = /^data:(image\/[a-z+.-]+);base64,(.*)$/i.exec(src);
    if (m) {
      type = m[1]!;
      bytes = Buffer.from(m[2]!, "base64");
    } else if (/^https:\/\//i.test(src)) {
      // Same rule as theme and media downloads: public addresses only, no redirects.
      const host = new URL(src).hostname.replace(/^\[|\]$/g, "");
      const addresses = isIP(host) ? [host] : (await lookup(host, { all: true }).catch(() => [])).map((a) => a.address);
      if (!addresses.length || addresses.some(isPrivateAddress)) return null;
      const res = await fetch(src, { signal: AbortSignal.timeout(10_000), redirect: "error" });
      if (!res.ok) return null;
      type = (res.headers.get("content-type") ?? "").split(";")[0]!.trim();
      if (!/^image\/(png|jpeg|gif|webp)$/.test(type)) return null;
      const buf = new Uint8Array(await res.arrayBuffer());
      if (buf.byteLength > 8 * 1024 * 1024) return null;
      bytes = buf;
    } else return null;
    const size = imageSize(bytes);
    if (!size || !size.w || !size.h) return null;
    return { data: `data:${type};base64,${Buffer.from(bytes).toString("base64")}`, ...size };
  } catch {
    return null;
  }
};

// ---------- PowerPoint ----------

const W = 13.333;
const H = 7.5;
const X = 0.8;
const CW = W - 2 * X;

export async function deckToPptx(deck: DeckData, opts: { loadImage?: ImageLoader; author?: string } = {}): Promise<Buffer> {
  const load = opts.loadImage ?? loadImage;
  const p = deckPalette(deck);
  const pptx = new PptxGenJS();
  pptx.layout = "LAYOUT_WIDE";
  pptx.title = deck.title;
  pptx.author = opts.author ?? deck.author ?? "Dada Page";
  pptx.company = "Dada Page";
  pptx.theme = { headFontFace: p.titleFont, bodyFontFace: p.bodyFont };

  const images = new Map<string, LoadedImage | null>();
  await Promise.all(
    [...new Set(deck.slides.map((s) => s.image).filter((x): x is string => !!x))].map(async (src) => images.set(src, await load(src))),
  );

  const text = { color: p.ink, fontFace: p.bodyFont, valign: "top" as const, margin: 0 };
  for (const s of deck.slides) {
    const slide = pptx.addSlide();
    slide.background = { color: p.bg };
    const kicker = (y: number) => s.kicker && slide.addText(plain(s.kicker).toUpperCase(), { ...text, x: X, y, w: CW, h: 0.4, fontSize: 12, bold: true, color: p.accent, charSpacing: 2 });
    const title = (y: number, size = 36, h = 1.3, w = CW, x = X) =>
      s.title && slide.addText(plain(s.title), { ...text, x, y, w, h, fontSize: size, bold: true, fontFace: p.titleFont, valign: "bottom", fit: "shrink" });
    const body = (x: number, y: number, w: number, h: number, size = 18) => {
      const parts: Run[] = [];
      const ended = (rr: Run[]) => rr.map((r, i, a) => (i === a.length - 1 ? { ...r, options: { ...r.options, breakLine: true } } : r));
      if (s.body) parts.push(...paras(ended(runs(s.body)), { paraSpaceAfter: 8 }));
      for (const b of s.bullets ?? []) parts.push(...paras(ended(runs(b)), { paraSpaceAfter: 8, bullet: { indent: 22 } }));
      if (parts.length) slide.addText(parts as TextProps[], { ...text, x, y, w, h, fontSize: size, fit: "shrink" });
    };
    const picture = (src: string | undefined, x: number, y: number, w: number, h: number) => {
      const im = src ? images.get(src) : null;
      if (!im) {
        if (src) slide.addText(s.image_alt || "Image", { ...text, x, y, w, h, align: "center", valign: "middle", color: p.muted, fontSize: 14, fill: { color: p.bg }, line: { color: p.muted, dashType: "dash", width: 0.75 } });
        return;
      }
      const k = Math.min(w / im.w, h / im.h);
      const iw = im.w * k;
      const ih = im.h * k;
      slide.addImage({ data: im.data, x: x + (w - iw) / 2, y: y + (h - ih) / 2, w: iw, h: ih, altText: s.image_alt });
    };

    switch (s.layout) {
      case "title":
        slide.addShape(pptx.ShapeType.rect, { x: X, y: 1.6, w: 0.9, h: 0.09, fill: { color: p.accent }, line: { color: p.accent, width: 0 } });
        kicker(2.0);
        title(2.4, 44, 2.0);
        if (s.subtitle) slide.addText(runs(s.subtitle) as TextProps[], { ...text, x: X, y: 4.6, w: CW * 0.8, h: 1.4, fontSize: 20, color: p.muted });
        break;
      case "section":
        slide.addShape(pptx.ShapeType.rect, { x: 0, y: 0, w: 0.25, h: H, fill: { color: p.accent }, line: { color: p.accent, width: 0 } });
        kicker(2.6);
        title(3.0, 40, 1.8);
        if (s.subtitle) slide.addText(runs(s.subtitle) as TextProps[], { ...text, x: X, y: 4.9, w: CW, h: 1, fontSize: 18, color: p.muted });
        break;
      case "columns": {
        kicker(0.6);
        title(0.95);
        const cols = s.columns ?? [];
        const gap = 0.4;
        const n = Math.max(1, cols.length);
        const cw = (CW - gap * (n - 1)) / n;
        cols.forEach((c, i) => {
          const x = X + i * (cw + gap);
          slide.addShape(pptx.ShapeType.rect, { x, y: 2.55, w: cw, h: 0.04, fill: { color: p.accent }, line: { color: p.accent, width: 0 } });
          const parts: Run[] = [];
          if (c.heading) parts.push({ text: plain(c.heading), options: { bold: true, breakLine: true } });
          parts.push(...runs(c.body));
          slide.addText(paras(parts, { paraSpaceAfter: 6 }) as TextProps[], { ...text, x, y: 2.75, w: cw, h: 4.0, fontSize: 18, fit: "shrink" });
        });
        break;
      }
      case "quote":
        slide.addText("“", { ...text, x: X, y: 0.9, w: 1.2, h: 1.2, fontSize: 96, color: p.accent, fontFace: p.titleFont });
        slide.addText(runs(s.quote ?? s.title ?? "") as TextProps[], { ...text, x: X + 0.2, y: 2.0, w: CW - 0.4, h: 3.2, fontSize: 30, italic: true, fontFace: p.titleFont, valign: "middle", fit: "shrink" });
        if (s.author) slide.addText(`— ${plain(s.author)}`, { ...text, x: X + 0.2, y: 5.4, w: CW, h: 0.6, fontSize: 18, color: p.muted });
        break;
      case "stat":
        kicker(0.6);
        title(0.95, 24, 1.0);
        slide.addText(plain(s.value ?? ""), { ...text, x: X, y: 2.1, w: CW, h: 2.4, fontSize: 110, bold: true, color: p.accent, fontFace: p.titleFont, valign: "middle", fit: "shrink" });
        if (s.label) slide.addText(runs(s.label) as TextProps[], { ...text, x: X, y: 4.7, w: CW * 0.8, h: 1.2, fontSize: 22 });
        if (s.body) slide.addText(runs(s.body) as TextProps[], { ...text, x: X, y: 5.9, w: CW * 0.8, h: 1.0, fontSize: 14, color: p.muted });
        break;
      case "image":
        kicker(0.4);
        if (s.title) {
          title(0.7, 26, 0.9);
          picture(s.image, X, 1.8, CW, s.caption ? 4.7 : 5.2);
        } else picture(s.image, X, 0.6, CW, s.caption ? 5.8 : 6.3);
        if (s.caption) slide.addText(paras(runs(s.caption), { align: "center" }) as TextProps[], { ...text, x: X, y: 6.65, w: CW, h: 0.5, fontSize: 13, color: p.muted });
        break;
      case "image_text": {
        const left = s.image_side !== "right";
        const half = (CW - 0.6) / 2;
        const ix = left ? X : X + half + 0.6;
        const tx = left ? X + half + 0.6 : X;
        picture(s.image, ix, 0.8, half, 5.9);
        if (s.kicker) slide.addText(plain(s.kicker).toUpperCase(), { ...text, x: tx, y: 0.9, w: half, h: 0.4, fontSize: 12, bold: true, color: p.accent, charSpacing: 2 });
        title(1.25, 28, 1.4, half, tx);
        body(tx, 2.85, half, 3.9, 20);
        if (s.caption) slide.addText(runs(s.caption) as TextProps[], { ...text, x: ix, y: 6.8, w: half, h: 0.4, fontSize: 12, color: p.muted });
        break;
      }
      case "html": {
        kicker(0.6);
        title(0.95);
        const t = htmlText(s.html);
        if (t) slide.addText(t, { ...text, x: X, y: 2.45, w: CW, h: 4.4, fontSize: 16, fit: "shrink" });
        break;
      }
      default:
        // bullets, and anything newer this file does not know yet
        kicker(0.6);
        title(0.95);
        body(X, 2.45, CW, 4.5, 24);
    }
    if (s.notes) slide.addNotes(plain(s.notes));
  }
  const out = (await pptx.write({ outputType: "nodebuffer" })) as Buffer;
  return oneParagraphSetting(Buffer.from(out));
}

/**
 * pptxgenjs writes paragraph settings once per run, so a line with bold words gets several:
 * PowerPoint may then ask to repair the file. Keep the first one of each paragraph.
 */
export function oneParagraphSetting(pptx: Buffer): Buffer {
  const files = unzipSync(new Uint8Array(pptx));
  for (const name of Object.keys(files)) {
    if (!/^ppt\/(slides|notesSlides)\/[^/]+\.xml$/.test(name)) continue;
    const xml = strFromU8(files[name]!);
    const fixed = xml.replace(/<a:p>([\s\S]*?)<\/a:p>/g, (whole, inner: string) => {
      let seen = false;
      const kept = inner.replace(/<a:pPr\b[^>]*?(?:\/>|>[\s\S]*?<\/a:pPr>)/g, (pPr) => {
        if (seen) return "";
        seen = true;
        return pPr;
      });
      return kept === inner ? whole : `<a:p>${kept}</a:p>`;
    });
    if (fixed !== xml) files[name] = strToU8(fixed);
  }
  return Buffer.from(zipSync(files, { level: 6 }));
}

// ---------- Markdown and print ----------

export function deckToMarkdown(deck: DeckData): string {
  const out: string[] = [`# ${deck.title}`, ""];
  deck.slides.forEach((s, i) => {
    out.push(`## ${i + 1}. ${plain(s.title || s.quote?.slice(0, 80) || s.value || s.kicker || "Slide")}`, "");
    if (s.kicker && s.title) out.push(`_${plain(s.kicker)}_`, "");
    if (s.subtitle) out.push(s.subtitle, "");
    if (s.value) out.push(`**${s.value}** ${s.label ?? ""}`.trim(), "");
    if (s.quote) out.push(...s.quote.split("\n").map((l) => `> ${l}`), ...(s.author ? [`> — ${s.author}`] : []), "");
    if (s.body) out.push(s.body, "");
    for (const b of s.bullets ?? []) out.push(`- ${b}`);
    if (s.bullets?.length) out.push("");
    for (const c of s.columns ?? []) out.push(...(c.heading ? [`### ${c.heading}`, ""] : []), c.body, "");
    if (s.image) out.push(`![${s.image_alt ?? ""}](${s.image.startsWith("data:") ? "image-integree" : s.image})`, ...(s.caption ? ["", `_${s.caption}_`] : []), "");
    if (s.layout === "html") {
      const t = htmlText(s.html);
      if (t) out.push(t, "");
    }
    if (s.notes) out.push(`> **Notes :** ${s.notes.replace(/\n/g, " ")}`, "");
  });
  return out.join("\n");
}

/** Used when the deck's own page cannot be read: one slide per landscape page, text only. */
export function deckToPrint(deck: DeckData): string {
  const p = deckPalette(deck);
  const slides = deck.slides
    .map((s) => {
      const list = (s.bullets ?? []).map((b) => `<li>${escapeHtml(plain(b))}</li>`).join("");
      const cols = (s.columns ?? []).map((c) => `<div><b>${escapeHtml(plain(c.heading ?? ""))}</b><p>${escapeHtml(plain(c.body))}</p></div>`).join("");
      return `<section class="slide"><small>${escapeHtml(plain(s.kicker ?? ""))}</small><h2>${escapeHtml(plain(s.title ?? s.value ?? ""))}</h2>${s.subtitle ? `<p class="sub">${escapeHtml(plain(s.subtitle))}</p>` : ""}${s.quote ? `<blockquote>${escapeHtml(plain(s.quote))}</blockquote>` : ""}${s.body ? `<p>${escapeHtml(plain(s.body))}</p>` : ""}${list ? `<ul>${list}</ul>` : ""}${cols ? `<div class="cols">${cols}</div>` : ""}${s.layout === "html" ? `<p>${escapeHtml(htmlText(s.html))}</p>` : ""}</section>`;
    })
    .join("");
  return printPage({
    title: deck.title,
    landscape: true,
    css: `.slide{background:#${p.bg};color:#${p.ink};aspect-ratio:16/9;padding:48px 56px;margin:0 0 16px;break-after:page;border-radius:6px;overflow:hidden}.slide small{color:#${p.accent};font-weight:600;letter-spacing:.08em;text-transform:uppercase}.slide h2{margin:8px 0 18px;font-size:26pt}.sub{color:#${p.muted};font-size:15pt}.cols{display:grid;grid-auto-flow:column;gap:24px}`,
    body: slides,
  });
}
