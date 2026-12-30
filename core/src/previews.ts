import { spawn } from "node:child_process";
import { existsSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { readSheet, type FileInfo, type MadeWith, type Probed } from "./media-sheet.ts";

/**
 * Light versions of photos, videos and sounds, made on the server with ffmpeg.
 *
 * - thumb: a 480 px picture (the grid, the cards).
 * - preview: what the viewer shows. Photos 2048 px, videos 720p H.264 (plays everywhere, seeks at once),
 *   sounds as MP3. An original that is already light enough is its own preview.
 *
 * Without ffmpeg (DADA_FFMPEG=off, or not installed) nothing is made: photos the browser can show are
 * their own thumbnail, other files show an icon. Everything else still works.
 */

export type MediaKind = "image" | "video" | "audio" | "pdf" | "other";

export interface Probe {
  width: number | null;
  height: number | null;
  duration: number | null;
  taken_at: string | null;
  has_audio: boolean;
  codec: string | null;
}

export interface Made {
  probe: Probe;
  thumb: string | null;
  preview: string | null;
  /** The original is light enough to be shown as is. */
  original_is_preview: boolean;
  /** What the file says about itself, for its technical sheet. */
  sheet: { info: FileInfo; made: MadeWith | null };
}

export const PREVIEW = { thumbPx: 480, imagePx: 2048, videoLines: 720 };

const FFMPEG = process.env.DADA_FFMPEG ?? "ffmpeg";
const FFPROBE = process.env.DADA_FFPROBE ?? "ffprobe";
/** Reads iPhone photos (HEIC). Most ffmpeg builds cannot. From the libheif-examples package. */
const HEIF_CONVERT = process.env.DADA_HEIF_CONVERT ?? "heif-convert";
const HEIF = new Set(["image/heic", "image/heif"]);
/** Rewrites TIFF files in strips. ffmpeg reads tiled TIFF (macOS writes them) as a black picture,
 * with no error. From the libtiff-tools package. */
const TIFFCP = process.env.DADA_TIFFCP ?? "tiffcp";

/**
 * How ffmpeg and ffprobe may read a file: only the containers of the media we accept, and only from
 * the disk. Anything else (playlists, streams, other files) is refused before it is opened.
 */
export const READ_FORMATS = "image2,image2pipe,png_pipe,jpeg_pipe,webp_pipe,gif,gif_pipe,exr_pipe,svg_pipe,tiff_pipe,bmp_pipe,mov,matroska,mp3,aac,wav,ogg,flac";
const READ = ["-format_whitelist", READ_FORMATS, "-protocol_whitelist", "file"];

let available: boolean | null = null;
/** Whether ffmpeg runs here. Checked once. */
export async function ffmpegAvailable(): Promise<boolean> {
  if (FFMPEG === "off") return false;
  if (available === null) available = (await run(FFMPEG, ["-version"], 10_000).then(() => true, () => false)) && (await run(FFPROBE, ["-version"], 10_000).then(() => true, () => false));
  return available;
}

export function kindOf(mime: string): MediaKind {
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("audio/")) return "audio";
  if (mime === "application/pdf") return "pdf";
  return "other";
}

/** Browsers show these as they are. */
export const WEB_IMAGES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif", "image/avif", "image/svg+xml"]);

/**
 * The image that says most about a film, for a card and before it plays. Films often start and end on
 * nothing: of five moments, the one with the most in it (its JPEG weighs the most). null: none could be made.
 */
export async function bestStill(input: string, work: string, px = 1280): Promise<string | null> {
  if (!(await ffmpegAvailable())) return null;
  const length = (await probeFile(input)).duration ?? 0;
  let best: { path: string; bytes: number } | null = null;
  for (const [i, part] of [0.2, 0.4, 0.6, 0.8, 0.95].entries()) {
    const path = join(work, `still-${i}.jpg`);
    await run(FFMPEG, ["-v", "error", "-y", "-ss", (length * part).toFixed(2), ...READ, "-i", input, "-frames:v", "1", "-vf", scale(px), "-q:v", "4", path], 30_000).catch(() => undefined);
    const bytes = existsSync(path) ? statSync(path).size : 0;
    if (bytes > (best?.bytes ?? 0)) best = { path, bytes };
    if (!length) break;
  }
  return best?.path ?? null;
}

/** Makes the thumb and the preview of a file in `work`. Paths returned are inside `work`. */
export async function makePreviews(input: string, mime: string, bytes: number, work: string): Promise<Made> {
  const kind = kindOf(mime);
  const probe = await probeFile(input);
  const out: Made = { probe, thumb: null, preview: null, original_is_preview: false, sheet: await fileSheet(input, kind) };
  if (kind === "image") {
    if (mime === "image/svg+xml") {
      out.original_is_preview = true;
      return out;
    }
    // HEIC: turn it into a JPEG first, then go on as with any photo.
    if (HEIF.has(mime)) {
      const jpg = join(work, "heif.jpg");
      const ok = await run(HEIF_CONVERT, ["-q", "92", input, jpg], 120_000).then(() => existsSync(jpg), () => false);
      if (ok) {
        input = jpg;
        const p = await probeFile(jpg);
        out.probe = { ...p, taken_at: probe.taken_at ?? p.taken_at };
        out.sheet = await fileSheet(jpg, kind);
      }
    }
    // TIFF: first page, in strips. Used only when tiffcp succeeds; it refuses some files ffmpeg reads well.
    if (mime === "image/tiff") {
      const strips = join(work, "strips.tif");
      const ok = await run(TIFFCP, ["-s", "-c", "none", `${input},0`, strips], 300_000).then(() => existsSync(strips), () => false);
      if (ok) input = strips;
      else rmSync(strips, { force: true });
    }
    const thumb = join(work, "thumb.jpg");
    await run(FFMPEG, ["-v", "error", "-y", ...READ, "-i", input, "-frames:v", "1", "-vf", scale(PREVIEW.thumbPx), "-q:v", "4", thumb]);
    out.thumb = thumb;
    const big = Math.max(out.probe.width ?? 0, out.probe.height ?? 0);
    if (WEB_IMAGES.has(mime) && (big <= PREVIEW.imagePx || mime === "image/gif") && bytes < 8 * 1024 * 1024) out.original_is_preview = true;
    else {
      const prev = join(work, "preview.jpg");
      await run(FFMPEG, ["-v", "error", "-y", ...READ, "-i", input, "-frames:v", "1", "-vf", scale(PREVIEW.imagePx), "-q:v", "3", prev]);
      out.preview = prev;
    }
    return out;
  }
  if (kind === "video") {
    const at = probe.duration ? Math.min(probe.duration * 0.1, 5) : 0;
    const thumb = join(work, "thumb.jpg");
    await run(FFMPEG, ["-v", "error", "-y", "-ss", at.toFixed(2), ...READ, "-i", input, "-frames:v", "1", "-vf", scale(PREVIEW.thumbPx), "-q:v", "4", thumb]).catch(() =>
      run(FFMPEG, ["-v", "error", "-y", ...READ, "-i", input, "-frames:v", "1", "-vf", scale(PREVIEW.thumbPx), "-q:v", "4", thumb]),
    );
    if (existsSync(thumb)) out.thumb = thumb;
    const light = mime === "video/mp4" && probe.codec === "h264" && (probe.height ?? 9999) <= PREVIEW.videoLines && bytes < 200 * 1024 * 1024;
    if (light) out.original_is_preview = true;
    else {
      const prev = join(work, "preview.mp4");
      const args = ["-v", "error", "-y", ...READ, "-i", input, "-map", "0:v:0", "-vf", `scale=-2:'min(${PREVIEW.videoLines},ih)'`, "-c:v", "libx264", "-preset", "veryfast", "-crf", "27", "-pix_fmt", "yuv420p"];
      if (probe.has_audio) args.push("-map", "0:a:0?", "-c:a", "aac", "-b:a", "96k");
      args.push("-movflags", "+faststart", prev);
      await run(FFMPEG, args, 6 * 3600_000);
      out.preview = prev;
    }
    return out;
  }
  if (kind === "audio") {
    if (mime === "audio/mpeg" || mime === "audio/mp4" || mime === "audio/aac") out.original_is_preview = true;
    else {
      const prev = join(work, "preview.mp3");
      await run(FFMPEG, ["-v", "error", "-y", ...READ, "-i", input, "-vn", "-c:a", "libmp3lame", "-b:a", "160k", prev], 3600_000);
      out.preview = prev;
    }
    return out;
  }
  return out;
}

/** Reads a file's technical sheet. Empty when ffprobe cannot read it. */
export async function fileSheet(input: string, kind: MediaKind): Promise<{ info: FileInfo; made: MadeWith | null }> {
  if (kind === "pdf" || kind === "other") return { info: {}, made: null };
  // A photo's camera data comes with its first picture; a film's comes with the file.
  const first = kind === "image" ? ["-show_frames", "-read_intervals", "%+#1"] : [];
  const text = await run(FFPROBE, ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", ...first, ...READ, input], 60_000).catch(() => "");
  try {
    return readSheet(JSON.parse(text) as Probed, kind);
  } catch {
    return { info: {}, made: null };
  }
}

/** The same for a file whose previews were made before sheets existed (HEIC goes through a JPEG first). */
export async function sheetOf(input: string, mime: string, work: string): Promise<{ info: FileInfo; made: MadeWith | null }> {
  if (HEIF.has(mime)) {
    const jpg = join(work, "heif.jpg");
    if (await run(HEIF_CONVERT, ["-q", "50", input, jpg], 120_000).then(() => existsSync(jpg), () => false)) input = jpg;
  }
  return fileSheet(input, kindOf(mime));
}

/** Size, length and date of shooting, as far as ffprobe can tell. */
export async function probeFile(input: string): Promise<Probe> {
  const empty: Probe = { width: null, height: null, duration: null, taken_at: null, has_audio: false, codec: null };
  const text = await run(FFPROBE, ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", ...READ, input], 60_000).catch(() => "");
  if (!text) return empty;
  try {
    const j = JSON.parse(text) as { streams?: Record<string, unknown>[]; format?: { duration?: string; tags?: Record<string, string> } };
    const v = j.streams?.find((s) => s.codec_type === "video");
    const a = j.streams?.find((s) => s.codec_type === "audio");
    const tags = { ...(j.format?.tags ?? {}), ...((v?.tags as Record<string, string>) ?? {}) };
    const when = tags.creation_time ?? tags.DateTimeOriginal ?? tags["com.apple.quicktime.creationdate"] ?? null;
    const dur = Number(j.format?.duration);
    let width = Number(v?.width) || null;
    let height = Number(v?.height) || null;
    // A phone video filmed upright says so in its rotation.
    const rot = Math.abs(Number((v?.tags as Record<string, string> | undefined)?.rotate ?? (v?.side_data_list as { rotation?: number }[] | undefined)?.[0]?.rotation ?? 0));
    if (rot === 90 || rot === 270) [width, height] = [height, width];
    return {
      width,
      height,
      duration: Number.isFinite(dur) && dur > 0 && String(v?.codec_name) !== "mjpeg" && String(v?.codec_name) !== "png" ? dur : a && !v && Number.isFinite(dur) ? dur : null,
      taken_at: when && !Number.isNaN(Date.parse(when.replace(/^(\d{4}):(\d\d):(\d\d)/, "$1-$2-$3"))) ? new Date(Date.parse(when.replace(/^(\d{4}):(\d\d):(\d\d)/, "$1-$2-$3"))).toISOString() : null,
      has_audio: !!a,
      codec: v ? String(v.codec_name ?? "") || null : null,
    };
  } catch {
    return empty;
  }
}

function scale(px: number): string {
  return `scale='if(gt(iw,ih),min(${px},iw),-2)':'if(gt(iw,ih),-2,min(${px},ih))'`;
}

function run(cmd: string, args: string[], timeoutMs = 600_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    p.stdout.on("data", (d: Buffer) => (out += d.toString()));
    p.stderr.on("data", (d: Buffer) => (err = (err + d.toString()).slice(-2000)));
    const timer = setTimeout(() => p.kill("SIGKILL"), timeoutMs);
    p.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    p.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(out);
      else reject(new Error(`${cmd} failed (${code}): ${err.trim().split("\n").pop() ?? ""}`));
    });
  });
}

export function cleanWork(dir: string): void {
  rmSync(dir, { recursive: true, force: true });
}
