import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import type { TasksExtension } from "@modelcontextprotocol/server/ext/tasks";
import { z } from "zod";
import type { LibraryClient } from "./library.js";
import { runLong } from "./long-work.js";

/**
 * export_file: a Doc, Sheet, Deck, Canvas or Web page as a file (Word, Excel, PowerPoint, Markdown,
 * CSV, HTML, SVG), or a whole project as a .zip, made by core's exporter (/id/export).
 * A big deck or a project takes a while: the agent's app sees a progress bar, or follows it as a task.
 */
export const EXPORT_INSTRUCTIONS = `export_file turns a Doc, Sheet, Deck, Canvas or Web page into a file (docx, xlsx, pptx, md, csv, html, svg, pdf), or a whole project or folder into a .zip. Give the item_id or folder id (list_folders or search_library). The answer has a download link for the person; text formats (md, csv, html, svg) up to 64 kB also come with their content so you can read it.`;

const FORMATS = ["docx", "xlsx", "pptx", "pdf", "md", "csv", "html", "svg", "zip"] as const;
/** Text files come back with their content, up to this size, so the agent can read them. Other files: the link only. */
const TEXT_MAX = 64 * 1024;

interface ExportInfo {
  kind: string;
  title: string;
  formats: { format: string; label: string; url: string }[];
  page: string;
}

/** The file name from Content-Disposition (the UTF-8 one when there is one). */
function fileName(header: string | null, fallback: string): string {
  if (!header) return fallback;
  const utf = /filename\*=UTF-8''([^;]+)/i.exec(header);
  if (utf) {
    try {
      return decodeURIComponent(utf[1]!);
    } catch {
      /* fall through */
    }
  }
  return /filename="([^"]+)"/i.exec(header)?.[1] ?? fallback;
}

export function registerExportTools(server: McpServer, library: LibraryClient, tasks?: TasksExtension): void {
  server.registerTool(
    "export_file",
    {
      title: "Export as a file",
      description:
        "Export a Doc (docx, pdf, md), Sheet (xlsx, pdf, csv, md), Deck (pptx, pdf, md, html), Canvas or Web page as a file, or a whole project or folder as a .zip. Returns a download link for the person, and the content for text formats. Big exports run as a background task when your app supports it.",
      inputSchema: z.object({
        id: z.string().min(1).max(200).describe("The item_id of a Doc, Sheet, Deck, Canvas or page, or a folder id for a .zip (see list_folders or search_library)."),
        format: z.enum(FORMATS).describe('The file type. "zip" is for a project or a folder.'),
      }),
    },
    async ({ id, format }, ctx): Promise<CallToolResult> =>
      runLong(ctx, tasks, async (report, signal) => {
        await report(0, 3, "Préparation de l'export");
        const info = await library.core<ExportInfo>("GET", `/export/${encodeURIComponent(id)}`);
        const allowed = info.formats.map((f) => f.format);
        if (!allowed.includes(format)) {
          return { isError: true, content: [{ type: "text", text: `"${info.title}" (${info.kind}) exports as ${allowed.join(", ")}, not ${format}.` }] };
        }
        const path = `/export/${encodeURIComponent(id)}/${format}`;
        const download = library.link(`/id${path}`);
        await report(1, 3, `Fabrication du fichier ${format.toUpperCase()}`);
        const res = await library.raw(path, signal);
        if (!res.ok) throw new Error(`the export failed (${res.status}).`);
        const total = Number(res.headers.get("content-length")) || 0;
        const chunks: Uint8Array[] = [];
        let got = 0;
        let last = 0;
        if (res.body) {
          for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
            chunks.push(chunk);
            got += chunk.length;
            // A report every half megabyte is enough for a progress bar.
            if (total && got - last > 512 * 1024) {
              last = got;
              await report(2 + got / total, 3, "Téléchargement");
            }
          }
        }
        const bytes = Buffer.concat(chunks);
        const mimeType = (res.headers.get("content-type") ?? "application/octet-stream").split(";")[0]!.trim();
        const name = fileName(res.headers.get("content-disposition"), `${info.title}.${format}`);
        await report(3, 3, "Prêt");
        // pdf: core answers with a page that prints itself in the browser, not a PDF file.
        const printPage = format === "pdf";
        const isText = !printPage && /^text\/|json|svg|markdown|csv/.test(mimeType);
        const size = `${bytes.length < 1024 * 1024 ? `${Math.max(1, Math.round(bytes.length / 1024))} Ko` : `${(bytes.length / 1024 / 1024).toFixed(1)} Mo`}`;
        const content: CallToolResult["content"] = [
          {
            type: "text",
            text: printPage
              ? `"${info.title}" is ready to save as PDF: the person opens ${download} and their browser prints it as a PDF.`
              : `"${info.title}" exported as ${name} (${size}). The person downloads it here: ${download}`,
          },
          { type: "resource_link", uri: download, name, mimeType: printPage ? "text/html" : mimeType, ...(printPage ? {} : { size: bytes.length }) },
        ];
        if (isText && bytes.length <= TEXT_MAX) content.push({ type: "resource", resource: { uri: download, mimeType, text: bytes.toString("utf8") } });
        return {
          content,
          structuredContent: { title: info.title, kind: info.kind, format, file_name: name, bytes: bytes.length, download_link: download, print_page: printPage },
        };
      }),
  );
}
