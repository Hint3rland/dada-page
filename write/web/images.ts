import { url } from "./base.js";
import { tr } from "./lang.js";

/**
 * Images added to a document: by the "Importer" tab, by a drop, by a paste.
 *
 * The file is first made into a format every browser shows (PNG, JPG, WebP,
 * GIF, AVIF, SVG). Other formats are converted here, in the browser:
 * HEIC/HEIF (iPhone photos), TIFF, BMP, ICO and anything else the browser can
 * read. Then the file is kept with the document, on this editor's server.
 */

/** Formats kept as they are. */
const KEPT = new Set(["image/png", "image/jpeg", "image/webp", "image/gif", "image/avif", "image/svg+xml"]);

const EXT_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  jfif: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  avif: "image/avif",
  svg: "image/svg+xml",
  heic: "image/heic",
  heif: "image/heif",
  hif: "image/heif",
  tif: "image/tiff",
  tiff: "image/tiff",
  bmp: "image/bmp",
  ico: "image/x-icon",
};

/** Longest side of a converted image. Bigger photos are made smaller. */
const MAX_SIDE = 4096;

export class ImageError extends Error {}

function extension(name: string): string {
  return name.includes(".") ? name.split(".").pop()!.toLowerCase() : "";
}

/** The file's image type, from what the browser says or from its name. */
export function imageType(file: File): string {
  const t = file.type.toLowerCase();
  if (t.startsWith("image/")) return t;
  return EXT_TYPES[extension(file.name)] ?? t;
}

/** True when the file looks like an image, even one the browser can't show. */
export function isImageFile(file: File): boolean {
  return imageType(file).startsWith("image/");
}

function renamed(name: string, ext: string): string {
  const base = name.includes(".") ? name.slice(0, name.lastIndexOf(".")) : name;
  return `${base || "image"}.${ext}`;
}

async function canvasBlob(source: CanvasImageSource, w: number, h: number, type: string): Promise<Blob> {
  const scale = Math.min(1, MAX_SIDE / Math.max(w, h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  const ctx = canvas.getContext("2d")!;
  if (type === "image/jpeg") {
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, type, 0.9));
  if (!blob) throw new ImageError(tr("L'image n'a pas pu être convertie."));
  return blob;
}

/** What the browser can read by itself (BMP, ICO, and HEIC or TIFF in Safari). */
async function viaBrowser(file: File, type: string): Promise<Blob | null> {
  try {
    const bitmap = await createImageBitmap(file);
    try {
      return await canvasBlob(bitmap, bitmap.width, bitmap.height, type);
    } finally {
      bitmap.close();
    }
  } catch {
    return null;
  }
}

async function heicToJpeg(file: File): Promise<Blob> {
  const { heicTo } = await import("heic-to");
  const bitmap = await heicTo({ blob: file, type: "bitmap" });
  try {
    return await canvasBlob(bitmap, bitmap.width, bitmap.height, "image/jpeg");
  } finally {
    bitmap.close();
  }
}

async function tiffToImage(file: File): Promise<Blob> {
  const UTIF = (await import("utif")).default;
  const buffer = await file.arrayBuffer();
  const ifds = UTIF.decode(buffer);
  if (!ifds.length) throw new ImageError(tr("Ce fichier TIFF est vide."));
  // The biggest picture in the file (some keep a small preview first).
  const page = ifds.reduce((a, b) => (Number(b.width) * Number(b.height) > Number(a.width) * Number(a.height) ? b : a));
  UTIF.decodeImage(buffer, page, ifds);
  const rgba = UTIF.toRGBA8(page);
  const w = Number(page.width);
  const h = Number(page.height);
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  canvas.getContext("2d")!.putImageData(new ImageData(Uint8ClampedArray.from(rgba), w, h), 0, 0);
  return canvasBlob(canvas, w, h, "image/png");
}

/** Returns the file ready to show: kept as it is, or converted. */
export async function prepareImage(file: File): Promise<File> {
  const type = imageType(file);
  if (KEPT.has(type)) return type === file.type ? file : new File([file], file.name, { type });
  if (!type.startsWith("image/")) throw new ImageError(tr("Ce fichier n'est pas une image."));

  const photo = type === "image/heic" || type === "image/heif" || type === "image/tiff";
  const target = photo ? "image/jpeg" : "image/png";
  let blob = await viaBrowser(file, target);
  if (!blob && (type === "image/heic" || type === "image/heif")) blob = await heicToJpeg(file).catch(() => null);
  if (!blob && type === "image/tiff") blob = await tiffToImage(file).catch(() => null);
  if (!blob) throw new ImageError(tr`Le format ${extension(file.name).toUpperCase() || type} n'a pas pu être converti.`);
  const ext = blob.type === "image/jpeg" ? "jpg" : blob.type.split("/")[1] ?? "png";
  return new File([blob], renamed(file.name, ext), { type: blob.type });
}

// ---------- sending ----------

/**
 * Sends the file to this document's own files on the editor's server. The server checks the person's
 * role in the project: only someone who may edit the document can add a file, and only someone who may
 * read it can see the file afterwards.
 */
async function send(docId: string, file: File): Promise<string> {
  const r = await fetch(url(`/api/docs/${encodeURIComponent(docId)}/files?name=${encodeURIComponent(file.name)}`), {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": file.type || "application/octet-stream" },
    body: file,
  });
  const out = (await r.json().catch(() => ({}))) as { url?: string; error?: string };
  if (r.status === 403) throw new ImageError(tr("Ton rôle dans ce projet ne permet pas d'ajouter une image ici."));
  if (!r.ok || !out.url) throw new ImageError(out.error ?? tr`${file.name} n'a pas pu être envoyé.`);
  return out.url;
}

/** Converts if needed, sends, and returns the image's address. */
export async function uploadImage(docId: string, file: File): Promise<string> {
  return send(docId, await prepareImage(file));
}

/** Any other file (PDF, video…): sent as it is. */
export async function uploadAny(docId: string, file: File): Promise<string> {
  return send(docId, file);
}
