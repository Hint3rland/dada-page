import { readFileSync } from "node:fs";
import type { Express, Request, Response } from "express";
import { ExportError, exportChooser, Exporter, formatsFor, KIND_LABEL, type ExportFile, type ExportFormat } from "./export.ts";
import { PRINT_HEADERS } from "./export-print.ts";
import { errorBox, page } from "./views.ts";
import type { Actor } from "./work-routes.ts";
import { brickOf } from "./workflow.ts";
import { SCRIPT_CACHE, tr, trScript } from "./lang/index.ts";

/**
 * HTTP for exports. The id is a library item (Doc, Sheet, Deck, Canvas, Web) or a folder (a project).
 *
 *   GET /id/api/export/:id          what can be exported and the links (JSON, for the app and agents)
 *   GET /id/export/:id              the "Exporter" page: one button per format (?embed=1 inside the app)
 *   GET /id/export/:id/:format      the file (docx, xlsx, pptx, md, csv, html, svg), or pdf: a page that prints itself
 *   GET /id/export/:folder/zip      the whole project or folder as a .zip
 */
export interface ExportRouteDeps {
  exporter: Exporter;
  actor: (req: Request) => Promise<Actor | null>;
  /** Adds the keys of private files to a page shown for printing (see media-access.ts). */
  seal?: (a: Actor, html: string) => string;
}

/** filename="…" for old browsers, filename*=UTF-8''… for accents. */
function disposition(kind: "attachment" | "inline", name: string): string {
  const ascii = name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

function sendExport(res: Response, f: ExportFile): void {
  if (f.print) {
    res.set(PRINT_HEADERS).set("Content-Disposition", disposition("inline", f.filename)).type("html").send(f.body);
    return;
  }
  res.set("Content-Type", f.contentType).set("Content-Disposition", disposition("attachment", f.filename)).set("Cache-Control", "no-store").set("X-Content-Type-Options", "nosniff");
  // A page or deck downloaded as HTML is a file to keep, never run here.
  if (/html|svg/.test(f.contentType)) res.set("Content-Security-Policy", "sandbox");
  res.send(f.body);
}

/** One file as it is; a canvas with several pages as pictures: one .zip of pictures. */
export async function sendExports(res: Response, files: ExportFile[]): Promise<void> {
  if (files.length === 1) return sendExport(res, files[0]!);
  const { zipSync, strToU8 } = await import("fflate");
  const zip = zipSync(Object.fromEntries(files.map((f) => [f.filename, typeof f.body === "string" ? strToU8(f.body) : new Uint8Array(f.body)])));
  sendExport(res, { filename: `${files[0]!.filename.replace(/ - [^-]*\.[a-z]+$/, "")}.zip`, contentType: "application/zip", body: Buffer.from(zip) });
}

const MENU_JS = readFileSync(new URL("./assets/export-menu.js", import.meta.url), "utf8");

export function mountExport(app: Express, deps: ExportRouteDeps): void {
  const { exporter } = deps;

  // The "Exporter" menu any Dada screen can use: <button data-export="<id>">.
  app.get("/id/export-menu.js", (_req, res) => {
    res.type("text/javascript").set(SCRIPT_CACHE).send(trScript(MENU_JS));
  });

  app.get("/id/api/export/:id", async (req, res, next) => {
    try {
      const a = await deps.actor(req);
      if (!a) return res.status(401).json({ error: "Sign in first." });
      const id = String(req.params.id);
      const found = exporter.find(a, id);
      const base = `/id/export/${encodeURIComponent(id)}`;
      if ("folder" in found) return res.json({ kind: "folder", title: found.folder.name, formats: [{ format: "zip", label: tr("Tout le projet (.zip)"), url: `${base}/zip` }], page: base });
      res.json({
        kind: found.item.kind,
        title: found.item.title,
        formats: formatsFor(brickOf(found.item.kind, found.item.ref)).map((f) => ({ ...f, url: `${base}/${f.format}` })),
        page: base,
      });
    } catch (error) {
      if (error instanceof ExportError) return res.status(error.status).json({ error: error.message });
      next(error);
    }
  });

  app.get("/id/export/:id", async (req, res, next) => {
    try {
      const a = await deps.actor(req);
      if (!a) return res.redirect(`/id/login?next=${encodeURIComponent(req.originalUrl)}`);
      const embed = req.query.embed === "1";
      const found = exporter.find(a, String(req.params.id));
      const body =
        "folder" in found
          ? exportChooser({ title: found.folder.name, kind: "folder", id: found.folder.id })
          : exportChooser({ title: found.item.title, kind: brickOf(found.item.kind, found.item.ref), id: found.item.id });
      res.set("Cache-Control", "no-store").send(page({ title: tr("Exporter"), body, user: a.user, embed }));
    } catch (error) {
      if (error instanceof ExportError) return res.status(error.status).send(page({ title: tr("Exporter"), body: errorBox(error.message) }));
      next(error);
    }
  });

  app.get("/id/export/:id/:format", async (req, res, next) => {
    try {
      const a = await deps.actor(req);
      if (!a) return res.redirect(`/id/login?next=${encodeURIComponent(req.originalUrl)}`);
      const found = exporter.find(a, String(req.params.id));
      const format = String(req.params.format);
      if ("folder" in found) {
        if (format !== "zip") throw new ExportError(400, tr("Un projet s'exporte en .zip."));
        return sendExport(res, await exporter.exportFolder(a, found.folder));
      }
      if (format === "zip") throw new ExportError(400, tr`Un ${KIND_LABEL[brickOf(found.item.kind, found.item.ref)]} ne s'exporte pas en .zip.`);
      if (!exporter.mayTake(a, found.item)) throw new ExportError(403, tr("Cette page se lit en ligne seulement."));
      const files = await exporter.exportItem(a, found.item, format as ExportFormat);
      if (!files.length) throw new ExportError(404, tr("Rien à exporter dans ce format."));
      const [f] = files as [ExportFile];
      const printed = files.length === 1 && f.print && typeof f.body === "string" && deps.seal;
      await sendExports(res, printed ? [{ ...f, body: printed(a, f.body as string) }] : files);
    } catch (error) {
      if (error instanceof ExportError) return res.status(error.status).send(page({ title: tr("Exporter"), body: errorBox(error.message) }));
      next(error);
    }
  });
}
