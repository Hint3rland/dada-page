import { strToU8, zipSync } from "fflate";
import type { Store } from "./db.ts";
import { canvasPages, canvasPageToSvg, canvasToMarkdown, canvasToPrint, type BoardNode } from "./export-canvas.ts";
import { deckToMarkdown, deckToPptx, deckToPrint, type DeckData, type ImageLoader } from "./export-deck.ts";
import { markdownToDocx, markdownToHtml } from "./export-doc.ts";
import { escapeHtml, printPage, withPrint } from "./export-print.ts";
import { flattenSheet, sheetToCsv, sheetToMarkdown, sheetToPrint, sheetToXlsx, type FlatSheet } from "./export-sheet.ts";
import type { Canvases } from "./canvas.ts";
import { brickOf, workflowToMarkdown, type Brick } from "./workflow.ts";
import type { Folder, Item, ItemKind, Library, Viewer } from "./library.ts";
import type { Sheets } from "./sheet.ts";
import type { VersionStore } from "./versions.ts";
import type { Actor } from "./work-routes.ts";
import { live, tr } from "./lang/index.ts";

/**
 * Exports: every Dada brick in the formats people use elsewhere, and a whole project in one archive.
 *
 *   Doc     → Word (.docx), PDF, Markdown
 *   Sheet   → Excel (.xlsx), PDF, CSV, Markdown
 *   Deck    → PowerPoint (.pptx), PDF, Markdown
 *   Canvas  → PDF, image (SVG), Markdown
 *   Workflow → Markdown
 *   Web     → HTML (the page itself, works offline), PDF
 *   Project → .zip: its folders, and each item in its main formats, with a summary
 *
 * Sheets and canvases live in core. Decks and Web pages live in artifact-server and documents in
 * Dada Doc (Write): the connector reads them for the person (ContentSource). When it cannot,
 * the last saved version in the team's history is used.
 *
 * PDF: core sends a page made for paper that opens the print window ("Enregistrer au format PDF").
 */

export type ExportFormat = "docx" | "xlsx" | "pptx" | "pdf" | "md" | "csv" | "html" | "svg";

export interface FormatInfo {
  format: ExportFormat;
  label: string;
  hint: string;
}

const F: Record<ExportFormat, Omit<FormatInfo, "format">> = live({
  docx: { label: "Word", hint: ".docx, à modifier dans Word, Pages ou Google Docs" },
  xlsx: { label: "Excel", hint: ".xlsx, à ouvrir dans Excel, Numbers ou Google Sheets" },
  pptx: { label: "PowerPoint", hint: ".pptx, à modifier dans PowerPoint, Keynote ou Google Slides" },
  pdf: { label: "PDF", hint: "ouvre l'impression : choisir « Enregistrer au format PDF »" },
  md: { label: "Markdown", hint: ".md, texte simple pour un agent, Notion ou GitHub" },
  csv: { label: "CSV", hint: ".csv, données brutes pour un autre outil" },
  html: { label: "HTML", hint: ".html, la page telle quelle, lisible hors ligne" },
  svg: { label: "Image", hint: ".svg, le tableau en image" },
});

/** The formats each brick offers, the main one first. */
export const FORMATS: Record<Brick, ExportFormat[]> = {
  write: ["docx", "pdf", "md"],
  sheet: ["xlsx", "pdf", "csv", "md"],
  deck: ["pptx", "pdf", "md", "html"],
  board: ["pdf", "svg", "md"],
  workflow: ["md"],
  page: ["html", "pdf"],
};

/** What goes into a project archive for each brick. */
const IN_ARCHIVE: Record<Brick, ExportFormat[]> = {
  write: ["docx", "md"],
  sheet: ["xlsx", "csv"],
  deck: ["pptx", "md", "html"],
  board: ["svg", "md"],
  workflow: ["md"],
  page: ["html"],
};

export const KIND_LABEL: Record<Brick, string> = { write: "Doc", sheet: "Sheet", deck: "Deck", board: "Canvas", workflow: "Workflow", page: "Web" };

export function formatsFor(kind: Brick): FormatInfo[] {
  return (FORMATS[kind] ?? []).map((format) => ({ format, ...F[format] }));
}

export class ExportError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Content that lives outside core, read for the person (the connector, over the private network). */
export interface ContentSource {
  deck(a: Actor, ref: string): Promise<{ deck: DeckData; html?: string } | null>;
  page(a: Actor, ref: string): Promise<{ html: string } | null>;
  write(a: Actor, ref: string): Promise<{ title: string; markdown: string } | null>;
}

export interface ExportFile {
  filename: string;
  contentType: string;
  body: Buffer | string;
  /** A page for the browser to print (PDF): sent inline, sandboxed. */
  print?: boolean;
}

export interface ExporterDeps {
  library: Library;
  store: Store;
  sheets: Sheets;
  canvases: Canvases;
  versions?: VersionStore;
  source?: ContentSource;
  publicUrl: string;
  loadImage?: ImageLoader;
}

const TYPES: Record<ExportFormat, string> = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  pdf: "text/html; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  csv: "text/csv; charset=utf-8",
  html: "text/html; charset=utf-8",
  svg: "image/svg+xml",
};

/** A file or folder name that works on Mac, Windows and Linux. */
export function safeName(s: string, fallback = tr("Sans titre")): string {
  const out = String(s ?? "")
    .normalize("NFC")
    .replace(/[\u0000-\u001f\u007f/\\:*?"<>|]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[.\s]+|[.\s]+$/g, "")
    .slice(0, 80)
    .trim();
  return out || fallback;
}

export class Exporter {
  constructor(private readonly d: ExporterDeps) {}

  private viewer(a: Actor): Viewer {
    return { userId: a.user.id, workspaceId: a.workspaceId, role: a.role };
  }

  /** An item or a folder the person can see; 404 otherwise (a hidden project stays hidden). */
  find(a: Actor, id: string): { item: Item } | { folder: Folder } {
    const item = this.d.library.item(id);
    if (item && item.workspace_id === a.workspaceId && this.d.library.canSeeItem(this.viewer(a), item)) return { item };
    const folder = this.d.library.folder(id);
    if (folder && folder.workspace_id === a.workspaceId && this.d.library.canSeeFolder(this.viewer(a), folder.id)) return { folder };
    // A brick's own id (art_… for a deck or page, a Doc's id, sht_…, cnv_…): each app knows only that one.
    for (const kind of ["deck", "page", "write", "sheet", "board"] as const) {
      const byRef = this.d.library.itemByRef(a.workspaceId, kind, id);
      if (byRef && this.d.library.canSeeItem(this.viewer(a), byRef)) return { item: byRef };
    }
    throw new ExportError(404, tr("Rien à exporter ici, ou vous n'y avez pas accès."));
  }

  /** Someone invited to a page only may be forbidden to download it. */
  mayTake(a: Actor, item: Item): boolean {
    return this.d.library.mayTake(this.viewer(a), item);
  }

  // ---------- reading each brick ----------

  async markdownOf(a: Actor, item: Item): Promise<{ title: string; markdown: string }> {
    const live = await this.d.source?.write(a, item.ref).catch(() => null);
    if (live) return live;
    const saved = await this.d.versions?.readAt(a.workspaceId, "write", item.ref, "doc.md", "main").catch(() => null);
    if (saved) return { title: item.title, markdown: saved };
    throw new ExportError(502, tr("Le document n'a pas pu être lu. Réessayez dans un instant."));
  }

  private async deckOf(a: Actor, item: Item): Promise<{ deck: DeckData; html?: string }> {
    const live = await this.d.source?.deck(a, item.ref).catch(() => null);
    if (live) return live;
    const saved = await this.d.versions?.readAt(a.workspaceId, "deck", item.ref, "deck.json", "main").catch(() => null);
    if (saved) {
      try {
        return { deck: JSON.parse(saved) as DeckData };
      } catch {
        /* fall through */
      }
    }
    throw new ExportError(502, tr("Le deck n'a pas pu être lu. Réessayez dans un instant."));
  }

  /** The page as it is published: a Web page, or a Deck. */
  async pageOf(a: Actor, item: Item): Promise<string> {
    const live = await this.d.source?.page(a, item.ref).catch(() => null);
    if (live) return live.html;
    const saved = await this.d.versions?.readAt(a.workspaceId, "page", item.ref, "index.html", "main").catch(() => null);
    if (saved) return saved;
    throw new ExportError(502, tr("La page n'a pas pu être lue. Réessayez dans un instant."));
  }

  /** `outside`: for someone without an account. They read the names of linked pages of the same project only, with no address. */
  sheetOf(a: Actor, item: Item, outside = false): FlatSheet {
    const { sheet, items } = this.d.sheets.read({ workspaceId: a.workspaceId }, item.ref);
    const chain = item.folder_id ? this.d.library.pathOf(item.folder_id).map((f) => f.id) : [];
    const tags = new Map(this.d.sheets.lists(a.workspaceId, chain).tags.map((t) => [t.id, { name: t.name, color: t.color }]));
    const people = new Map<string, string>();
    for (const m of this.d.store.members(a.workspaceId)) people.set(`u:${m.id}`, m.name || m.email.split("@")[0]!);
    for (const g of this.d.store.agentsOf(a.workspaceId)) people.set(`a:${g.id}`, g.name);
    for (const [id, t] of tags) people.set(`t:${id}`, t.name);
    const links = new Map<string, { title: string; url?: string }>();
    for (const it of items) {
      if (it.type !== "row") continue;
      for (const v of Object.values((it.cells ?? {}) as Record<string, unknown>)) {
        if (!Array.isArray(v)) continue;
        for (const x of v) {
          if (typeof x !== "string" || x.includes(":") || x.startsWith("tag_") || links.has(x)) continue;
          const target = this.d.library.item(x);
          if (outside) {
            const project = this.d.library.projectIdOf(item.folder_id);
            if (project && target?.workspace_id === a.workspaceId && this.d.library.projectIdOf(target.folder_id) === project) links.set(x, { title: target.title });
          } else if (target && this.d.library.canSeeItem(this.viewer(a), target)) links.set(x, { title: target.title, url: `${this.d.publicUrl}/id/library/go/${target.id}` });
        }
      }
    }
    return flattenSheet(sheet.title || item.title, items, { tags, people, links });
  }

  boardOf(a: Actor, item: Item): { title: string; nodes: BoardNode[]; svgs: { name: string; svg: string }[] } {
    const { canvas, nodes } = this.d.canvases.read({ workspaceId: a.workspaceId }, item.ref);
    const image = (src: string) => {
      const name = src.replace(/^\/id\/canvas-files\//, "");
      const f = this.d.canvases.file(a.workspaceId, name.split(".")[0]!);
      return f ? `data:${f.contentType};base64,${Buffer.from(f.bytes).toString("base64")}` : null;
    };
    const all = nodes as unknown as BoardNode[];
    const svgs = canvasPages(all).map((p) => ({ name: String(p.name || "Page"), svg: canvasPageToSvg(all, p.id, image) }));
    return { title: canvas.title || item.title, nodes: all, svgs };
  }

  // ---------- one item ----------

  async exportItem(a: Actor, item: Item, format: ExportFormat, outside = false): Promise<ExportFile[]> {
    const brick = brickOf(item.kind, item.ref);
    if (!FORMATS[brick]?.includes(format)) throw new ExportError(400, tr`Un ${KIND_LABEL[brick] ?? brick} ne s'exporte pas en ${F[format]?.label ?? format}.`);
    const base = safeName(item.title);
    const author = a.user.name || a.user.email;
    const file = (body: Buffer | string, ext: string = format, name = base): ExportFile => ({ filename: `${name}.${ext}`, contentType: TYPES[ext as ExportFormat] ?? "application/octet-stream", body });
    const print = (html: string): ExportFile => ({ filename: `${base}.html`, contentType: TYPES.pdf, body: html, print: true });

    switch (item.kind) {
      case "write": {
        const doc = await this.markdownOf(a, item);
        if (format === "md") return [file(doc.markdown)];
        if (format === "docx") return [file(await markdownToDocx(doc.title || item.title, doc.markdown, { author }))];
        return [print(printPage({ title: doc.title || item.title, body: markdownToHtml(doc.markdown) }))];
      }
      case "sheet": {
        const s = this.sheetOf(a, item, outside);
        if (format === "xlsx") return [file(await sheetToXlsx(s, { author }))];
        if (format === "csv") return [file(sheetToCsv(s))];
        if (format === "md") return [file(sheetToMarkdown(s))];
        return [print(sheetToPrint(s))];
      }
      case "deck": {
        const { deck, html } = await this.deckOf(a, item);
        if (format === "pptx") return [file(await deckToPptx(deck, { author, loadImage: this.d.loadImage }))];
        if (format === "md") return [file(deckToMarkdown(deck))];
        if (format === "html") return html ? [file(html)] : [];
        return [print(html ? withPrint(html) : deckToPrint(deck))];
      }
      case "board": {
        if (brick === "workflow") {
          const { canvas, nodes } = this.d.canvases.read({ workspaceId: a.workspaceId }, item.ref);
          return [file(workflowToMarkdown(canvas.title, nodes))];
        }
        const b = this.boardOf(a, item);
        if (format === "md") return [file(canvasToMarkdown(b.title, b.nodes))];
        if (format === "svg") return b.svgs.map((s) => file(s.svg, "svg", b.svgs.length > 1 ? `${base} - ${safeName(s.name, "Page")}` : base));
        return [print(canvasToPrint(b.title, b.svgs))];
      }
      case "page": {
        const html = await this.pageOf(a, item);
        if (format === "html") return [file(html)];
        return [print(withPrint(html))];
      }
    }
    throw new ExportError(400, tr("Ce type d'élément ne s'exporte pas encore."));
  }

  // ---------- a whole project or folder ----------

  /** Everything the person sees under a folder, as a .zip that mirrors the folders. */
  async exportFolder(a: Actor, folder: Folder): Promise<ExportFile> {
    const viewer = this.viewer(a);
    const tree = this.d.library.tree(viewer);
    const children = new Map<string | null, Folder[]>();
    for (const f of tree.folders) children.set(f.parent_id, [...(children.get(f.parent_id) ?? []), f]);
    const files: Record<string, Uint8Array> = {};
    const summary: string[] = [];
    const failed: string[] = [];
    const used = new Set<string>();
    const unique = (path: string) => {
      const dot = path.lastIndexOf(".");
      let p = path;
      for (let i = 2; used.has(p.toLowerCase()); i++) p = `${path.slice(0, dot)} (${i})${path.slice(dot)}`;
      used.add(p.toLowerCase());
      return p;
    };
    const root = safeName(folder.name, tr("Projet"));
    let count = 0;

    const walk = async (f: Folder, dir: string, depth: number) => {
      summary.push(`${"  ".repeat(depth)}- **${f.name}/**`);
      const items = tree.items.filter((i) => i.folder_id === f.id).sort((x, y) => x.title.localeCompare(y.title, "fr"));
      for (const item of items) {
        const brick = brickOf(item.kind, item.ref);
        const formats = IN_ARCHIVE[brick] ?? [];
        const names: string[] = [];
        for (const format of formats) {
          try {
            for (const out of await this.exportItem(a, item, format)) {
              const path = unique(`${dir}/${out.filename}`);
              files[path] = typeof out.body === "string" ? strToU8(out.body) : new Uint8Array(out.body);
              names.push(path.slice(dir.length + 1));
            }
          } catch (error) {
            failed.push(`- ${item.title} (${KIND_LABEL[brick]}, ${F[format].label}) : ${error instanceof Error ? error.message : String(error)}`);
          }
        }
        count++;
        summary.push(tr`${"  ".repeat(depth + 1)}- ${KIND_LABEL[brick] ?? brick} « ${item.title} » : ${names.length ? names.join(", ") : tr("non exporté")}`);
      }
      for (const sub of (children.get(f.id) ?? []).sort((x, y) => x.name.localeCompare(y.name, "fr"))) {
        await walk(sub, `${dir}/${safeName(sub.name, tr("Dossier"))}`, depth + 1);
      }
    };
    await walk(folder, root, 0);

    const date = new Date().toISOString().slice(0, 10);
    const readme = [
      `# ${folder.name}`,
      "",
      tr`Exporté de Dada Page le ${date.split("-").reverse().join("/")} par ${a.user.name || a.user.email}. ${count} élément${count > 1 ? "s" : ""}.`,
      "",
      tr("Docs en Word (.docx) et Markdown (.md), Sheets en Excel (.xlsx) et CSV, Decks en PowerPoint (.pptx), Markdown et page HTML, Canvas en image (.svg) et Markdown, Workflows en Markdown, pages Web en HTML."),
      tr("Pour un PDF : ouvrez l'élément dans Dada Page, puis Exporter, puis PDF."),
      "",
      "## Contenu",
      "",
      ...summary,
      ...(failed.length ? ["", tr("## Pas exporté"), "", ...failed] : []),
      "",
    ].join("\n");
    files[`${root}/Sommaire.md`] = strToU8(readme);
    const zip = zipSync(files, { level: 6, mtime: new Date() });
    return { filename: `${root} - ${date}.zip`, contentType: "application/zip", body: Buffer.from(zip) };
  }
}

/** The "Exporter" page: one button per format, or the whole project. */
export function exportChooser(input: { title: string; kind: Brick | "folder"; id: string; count?: number }): string {
  const rows =
    input.kind === "folder"
      ? tr`<a class="fmt main" href="/id/export/${encodeURIComponent(input.id)}/zip" download><b>Tout le projet (.zip)</b><span>Chaque élément dans son format : Word, Excel, PowerPoint, Markdown, HTML, images${input.count !== undefined ? tr` · ${input.count} élément${input.count > 1 ? "s" : ""}` : ""}</span></a>`
      : formatsFor(input.kind)
          .map(
            (f, i) =>
              `<a class="fmt${i === 0 ? " main" : ""}" href="/id/export/${encodeURIComponent(input.id)}/${f.format}"${f.format === "pdf" ? ' target="_blank" rel="noopener"' : " download"}><b>${escapeHtml(f.label)}</b><span>${escapeHtml(f.hint)}</span></a>`,
          )
          .join("");
  const what = input.kind === "folder" ? tr("Projet") : KIND_LABEL[input.kind];
  return tr`<style>.exp{max-width:520px}.exp h1{margin:0 0 4px}.exp .sub{color:var(--muted,#73726E);margin:0 0 20px}.fmt{display:flex;flex-direction:column;gap:2px;padding:12px 14px;border-radius:8px;border:1px solid #EBEAE6;margin:0 0 8px;color:inherit;text-decoration:none}.fmt:hover{background:rgba(55,53,47,.04)}.fmt b{font-weight:500}.fmt span{color:#73726E;font-size:13px}.fmt.main{border-color:#1F1E1C}</style>
<div class="exp"><h1>Exporter</h1><p class="sub">${escapeHtml(what)} · ${escapeHtml(input.title)}</p>${rows}</div>`;
}
