import {
  AlignmentType,
  BorderStyle,
  Document,
  ExternalHyperlink,
  HeadingLevel,
  LevelFormat,
  Packer,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
  type IRunOptions,
  type ParagraphChild,
} from "docx";
import { Marked, type Token, type Tokens } from "marked";
import { escapeHtml } from "./export-print.ts";
import { tr } from "./lang/index.ts";

/**
 * A Dada Doc (Markdown) as a Word file (.docx) and as clean HTML for printing to PDF.
 *
 * Word gets real headings, lists, tables, quotes and links, so the file stays editable
 * and its outline shows in Word's navigation pane. Images that are not inside the file
 * (https) become links: Word would otherwise show a broken frame.
 */

const marked = new Marked({ gfm: true });
// Raw HTML in a document is shown as text, never run. A link that is not an address (javascript:…) keeps only its text.
const ADDRESS = /^(?:https?:|mailto:|tel:|[/#?.]|[^:]*$)/i;
const safe = new Marked({ gfm: true, renderer: { html: (t: Tokens.HTML | Tokens.Tag) => escapeHtml(t.text), link: (t: Tokens.Link) => (ADDRESS.test(t.href.trim()) ? false : escapeHtml(t.text)) } });

export function markdownToHtml(md: string): string {
  return safe.parse(md, { async: false }) as string;
}

interface Style {
  bold?: boolean;
  italics?: boolean;
  strike?: boolean;
  code?: boolean;
  link?: boolean;
}

const HEADINGS = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3, HeadingLevel.HEADING_4, HeadingLevel.HEADING_5, HeadingLevel.HEADING_6];
const MONO = "Consolas";

function run(text: string, s: Style, extra: Partial<IRunOptions> = {}): TextRun {
  return new TextRun({ text, ...(s.link ? { style: "Hyperlink" } : {}), bold: s.bold, italics: s.italics, strike: s.strike, ...(s.code ? { font: MONO, shading: { type: ShadingType.CLEAR, color: "auto", fill: "F1F1EF" } } : {}), ...extra });
}

function decode(s: string): string {
  return s.replace(/&(amp|lt|gt|quot|#39);/g, (_, e: string) => ({ amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" })[e]!);
}

function inline(tokens: Token[] | undefined, s: Style = {}): ParagraphChild[] {
  const out: ParagraphChild[] = [];
  for (const t of tokens ?? []) {
    switch (t.type) {
      case "strong":
        out.push(...inline((t as Tokens.Strong).tokens, { ...s, bold: true }));
        break;
      case "em":
        out.push(...inline((t as Tokens.Em).tokens, { ...s, italics: true }));
        break;
      case "del":
        out.push(...inline((t as Tokens.Del).tokens, { ...s, strike: true }));
        break;
      case "codespan":
        out.push(run(decode((t as Tokens.Codespan).text), { ...s, code: true }));
        break;
      case "br":
        out.push(new TextRun({ break: 1 }));
        break;
      case "link": {
        const l = t as Tokens.Link;
        const children = inline(l.tokens, /^(https?:|mailto:)/i.test(l.href) ? { ...s, link: true } : s).filter((c): c is TextRun => c instanceof TextRun);
        if (/^(https?:|mailto:)/i.test(l.href)) {
          out.push(new ExternalHyperlink({ link: l.href, children: children.length ? children : [run(l.href, { ...s, link: true })] }));
        } else out.push(...children);
        break;
      }
      case "image": {
        const im = t as Tokens.Image;
        const label = im.text || "image";
        if (/^https?:/i.test(im.href)) out.push(new ExternalHyperlink({ link: im.href, children: [run(`[${label}]`, { ...s, italics: true })] }));
        else out.push(run(`[${label}]`, { ...s, italics: true }));
        break;
      }
      case "html":
      case "tag":
        out.push(run(decode((t as Tokens.HTML).text.replace(/<[^>]*>/g, "")), s));
        break;
      case "text": {
        const tt = t as Tokens.Text;
        if (tt.tokens?.length) out.push(...inline(tt.tokens, s));
        else out.push(run(decode(tt.text), s));
        break;
      }
      case "escape":
        out.push(run(decode((t as Tokens.Escape).text), s));
        break;
      default:
        if ("text" in t && typeof t.text === "string") out.push(run(decode(t.text), s));
    }
  }
  return out;
}

interface Ctx {
  /** One numbering instance per ordered list, so each starts at 1. */
  listInstance: number;
}

function blocks(tokens: Token[], ctx: Ctx, quote = false): (Paragraph | Table)[] {
  const out: (Paragraph | Table)[] = [];
  const quoteStyle = quote ? { indent: { left: 567 }, border: { left: { style: BorderStyle.SINGLE, size: 12, color: "C8C7C3", space: 8 } } } : {};
  for (const t of tokens) {
    switch (t.type) {
      case "heading": {
        const h = t as Tokens.Heading;
        out.push(new Paragraph({ heading: HEADINGS[Math.min(5, h.depth - 1)], children: inline(h.tokens) }));
        break;
      }
      case "paragraph":
        out.push(new Paragraph({ children: inline((t as Tokens.Paragraph).tokens, quote ? { italics: true } : {}), spacing: { after: 140 }, ...quoteStyle }));
        break;
      case "text": {
        const tt = t as Tokens.Text;
        out.push(new Paragraph({ children: tt.tokens ? inline(tt.tokens) : [run(decode(tt.text), {})], ...quoteStyle }));
        break;
      }
      case "blockquote":
        out.push(...blocks((t as Tokens.Blockquote).tokens, ctx, true));
        break;
      case "list":
        out.push(...list(t as Tokens.List, 0, ctx));
        break;
      case "code": {
        const lines = (t as Tokens.Code).text.split("\n");
        lines.forEach((line, i) =>
          out.push(
            new Paragraph({
              children: [new TextRun({ text: line || " ", font: MONO, size: 19 })],
              shading: { type: ShadingType.CLEAR, color: "auto", fill: "F6F6F4" },
              spacing: { before: i === 0 ? 120 : 0, after: i === lines.length - 1 ? 160 : 0 },
            }),
          ),
        );
        break;
      }
      case "table":
        out.push(table(t as Tokens.Table));
        out.push(new Paragraph({ children: [] }));
        break;
      case "hr":
        out.push(new Paragraph({ children: [], border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: "D9D8D4", space: 4 } }, spacing: { after: 200 } }));
        break;
      case "html":
        {
          const text = decode((t as Tokens.HTML).text.replace(/<[^>]*>/g, "")).trim();
          if (text) out.push(new Paragraph({ children: [run(text, {})] }));
        }
        break;
      case "space":
        break;
      default:
        if ("text" in t && typeof t.text === "string" && t.text.trim()) out.push(new Paragraph({ children: [run(decode(t.text), {})] }));
    }
  }
  return out;
}

function list(l: Tokens.List, level: number, ctx: Ctx): Paragraph[] {
  const out: Paragraph[] = [];
  const instance = l.ordered ? ++ctx.listInstance : 0;
  for (const item of l.items) {
    let first = true;
    for (const child of item.tokens) {
      if (child.type === "list") {
        out.push(...list(child as Tokens.List, Math.min(level + 1, 8), ctx));
        continue;
      }
      const runs = child.type === "text" || child.type === "paragraph" ? inline((child as Tokens.Text).tokens ?? [{ type: "text", raw: child.raw, text: (child as Tokens.Text).text } as Tokens.Text]) : [];
      if (!runs.length && child.type !== "text" && child.type !== "paragraph") {
        out.push(...(blocks([child], ctx).filter((b): b is Paragraph => b instanceof Paragraph)));
        continue;
      }
      if (first && item.task) runs.unshift(new TextRun({ text: item.checked ? "☑ " : "☐ " }));
      out.push(
        new Paragraph({
          children: runs,
          ...(first ? (l.ordered ? { numbering: { reference: "dada-ol", level, instance } } : { bullet: { level } }) : { indent: { left: 720 * (level + 1) } }),
          spacing: { after: 60 },
        }),
      );
      first = false;
    }
  }
  return out;
}

function table(t: Tokens.Table): Table {
  const cols = t.header.length || 1;
  const cell = (c: Tokens.TableCell, header: boolean, align: Tokens.Table["align"][number]) =>
    new TableCell({
      children: [new Paragraph({ children: inline(c.tokens, header ? { bold: true } : {}), alignment: align === "center" ? AlignmentType.CENTER : align === "right" ? AlignmentType.RIGHT : AlignmentType.LEFT })],
      ...(header ? { shading: { type: ShadingType.CLEAR, color: "auto", fill: "F1F1EF" } } : {}),
      margins: { top: 60, bottom: 60, left: 100, right: 100 },
    });
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    columnWidths: Array.from({ length: cols }, () => Math.floor(9000 / cols)),
    rows: [
      new TableRow({ tableHeader: true, children: t.header.map((c, i) => cell(c, true, t.align[i] ?? null)) }),
      ...t.rows.map((r) => new TableRow({ children: Array.from({ length: cols }, (_, i) => cell(r[i] ?? { text: "", tokens: [], header: false, align: null }, false, t.align[i] ?? null)) })),
    ],
  });
}

export async function markdownToDocx(title: string, md: string, meta: { author?: string } = {}): Promise<Buffer> {
  const ctx: Ctx = { listInstance: 0 };
  const children = blocks(marked.lexer(md), ctx);
  const doc = new Document({
    title,
    creator: meta.author ?? "Dada Page",
    description: tr("Exporté depuis Dada Page"),
    styles: {
      default: {
        document: { run: { font: "Calibri", size: 22 }, paragraph: { spacing: { line: 300 } } },
        heading1: { run: { font: "Georgia", size: 40, bold: false, color: "1F1E1C" }, paragraph: { spacing: { before: 360, after: 160 } } },
        heading2: { run: { font: "Georgia", size: 30, bold: false, color: "1F1E1C" }, paragraph: { spacing: { before: 320, after: 120 } } },
        heading3: { run: { size: 26, bold: true, color: "1F1E1C" }, paragraph: { spacing: { before: 240, after: 100 } } },
        heading4: { run: { size: 22, bold: true, color: "37352F" } },
        hyperlink: { run: { color: "2E6FD8", underline: {} } },
      },
    },
    numbering: {
      config: [
        {
          reference: "dada-ol",
          levels: Array.from({ length: 9 }, (_, level) => ({
            level,
            format: [LevelFormat.DECIMAL, LevelFormat.LOWER_LETTER, LevelFormat.LOWER_ROMAN][level % 3]!,
            text: `%${level + 1}.`,
            alignment: AlignmentType.START,
            style: { paragraph: { indent: { left: 720 * (level + 1), hanging: 360 } } },
          })),
        },
      ],
    },
    sections: [{ properties: { page: { margin: { top: 1300, bottom: 1300, left: 1300, right: 1300 } } }, children: children.length ? children : [new Paragraph({ children: [] })] }],
  });
  return Packer.toBuffer(doc);
}
