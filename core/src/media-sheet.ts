/**
 * The technical sheet of a media, in two halves:
 *
 * - "made with": how it was made. A technique, a model, the instruction given to it, who made it, and
 *   any other line of context. Written by an agent when it files the media, or by a person in the panel.
 * - "file info": what the file itself says (camera, lens, exposure, software, colours, codec), read
 *   with ffprobe. Where a photo was taken (GPS) is never kept: a team page is not the place for it.
 */
import { tr } from "./lang/index.ts";
export interface MadeWith {
  /** e.g. "Photo", "Image générée", "Rendu 3D", "Montage". */
  technique?: string;
  /** e.g. the name of an image model, a render engine, a film stock. */
  model?: string;
  /** The prompt, or what was asked. */
  prompt?: string;
  /** Who made it, when it is not the one who added it. */
  by?: string;
  context?: { name: string; value: string }[];
}

export interface FileInfo {
  /** As the camera wrote it, without a time zone: "2026-12-01T10:20:30". */
  shot?: string;
  camera?: string;
  lens?: string;
  exposure?: string;
  software?: string;
  color?: string;
  video?: string;
  audio?: string;
}

const KEYS = { technique: 200, model: 200, prompt: 8000, by: 200 } as const;
const MAX_CONTEXT = 30;

const oneLine = (v: unknown, max: number) =>
  String(v ?? "")
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
const lines = (v: unknown, max: number) =>
  String(v ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f]+/g, " ")
    .trim()
    .slice(0, max);

/** The sheet after a change: a line that is not mentioned stays, an empty one goes. `context` lines are matched by name. */
export function mergeMadeWith(before: MadeWith | null, change: unknown): MadeWith | null {
  if (change === null) return null;
  if (typeof change !== "object" || Array.isArray(change)) return before;
  const c = change as Record<string, unknown>;
  const out: MadeWith = { ...(before ?? {}) };
  for (const [k, max] of Object.entries(KEYS) as [keyof typeof KEYS, number][]) {
    if (c[k] === undefined) continue;
    const v = k === "prompt" ? lines(c[k], max) : oneLine(c[k], max);
    if (v) out[k] = v;
    else delete out[k];
  }
  if (Array.isArray(c.context)) {
    const list = [...(out.context ?? [])];
    for (const x of c.context as { name?: unknown; value?: unknown }[]) {
      const name = oneLine(x?.name, 80);
      if (!name) continue;
      const value = lines(x?.value, 2000);
      const i = list.findIndex((y) => y.name.toLowerCase() === name.toLowerCase());
      if (!value) {
        if (i >= 0) list.splice(i, 1);
      } else if (i >= 0) list[i] = { name: list[i]!.name, value };
      else if (list.length < MAX_CONTEXT) list.push({ name, value });
    }
    if (list.length) out.context = list;
    else delete out.context;
  }
  return Object.keys(out).length ? out : null;
}

export function parseJson<T>(text: string | null): T | null {
  if (!text) return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

/** ffprobe writes a fraction as "   28,    10". */
function fraction(v: string | undefined): number | null {
  if (!v) return null;
  const [a, b] = v.split(/[,:/]/).map((x) => Number(x.trim()));
  if (a === undefined || !Number.isFinite(a)) return null;
  const n = b === undefined ? a : b ? a / b : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
}
const short = (n: number, digits = 1) => String(Number(n.toFixed(digits)));

interface Stream {
  codec_type?: string;
  codec_name?: string;
  profile?: string;
  pix_fmt?: string;
  color_primaries?: string;
  color_transfer?: string;
  avg_frame_rate?: string;
  bit_rate?: string;
  sample_rate?: string;
  channels?: number;
  tags?: Record<string, string>;
}
export interface Probed {
  streams?: Stream[];
  frames?: { tags?: Record<string, string> }[];
  format?: { bit_rate?: string; tags?: Record<string, string> };
}

/** The sheet's lines from what ffprobe read, and what an image generator wrote in its own file. */
export function readSheet(p: Probed, kind: string): { info: FileInfo; made: MadeWith | null } {
  const v = p.streams?.find((s) => s.codec_type === "video");
  const a = p.streams?.find((s) => s.codec_type === "audio");
  const t: Record<string, string> = { ...(p.format?.tags ?? {}), ...(v?.tags ?? {}), ...(p.frames?.[0]?.tags ?? {}) };
  const info: FileInfo = {};
  const put = (k: keyof FileInfo, s: string | undefined | null) => {
    const x = oneLine(s, 200);
    if (x) info[k] = x;
  };

  const make = oneLine(t.Make ?? t["com.apple.quicktime.make"], 80);
  const model = oneLine(t.Model ?? t["com.apple.quicktime.model"], 80);
  put("camera", model.toLowerCase().startsWith(make.toLowerCase()) ? model : `${make} ${model}`);
  put("lens", t.LensModel ?? t["0xA434"]);
  const speed = fraction(t.ExposureTime);
  const f = fraction(t.FNumber);
  const iso = fraction(t.ISOSpeedRatings ?? t.PhotographicSensitivity);
  const mm = fraction(t.FocalLength);
  put(
    "exposure",
    [speed ? (speed < 1 ? `1/${Math.round(1 / speed)} s` : `${short(speed)} s`) : "", f ? `f/${short(f)}` : "", iso ? `ISO ${Math.round(iso)}` : "", mm ? `${short(mm)} mm` : ""].filter(Boolean).join(" · "),
  );
  const shot = (t.DateTimeOriginal ?? "").match(/^(\d{4})[:-](\d\d)[:-](\d\d)[ T](\d\d):(\d\d):(\d\d)/);
  if (shot && Number(shot[1]) > 1900) info.shot = `${shot[1]}-${shot[2]}-${shot[3]}T${shot[4]}:${shot[5]}:${shot[6]}`;
  // The encoder our own tools and ffmpeg write is not what the person used.
  put("software", t.Software ?? t["com.apple.quicktime.software"]);

  if (v && kind === "video") {
    const fps = fraction(v.avg_frame_rate);
    const rate = Number(v.bit_rate ?? p.format?.bit_rate);
    put("video", [`${v.codec_name ?? ""}`.toUpperCase() + (v.profile && !/^(unknown|-?\d+)$/i.test(v.profile) ? ` ${v.profile}` : ""), fps ? `${short(fps, 3)} i/s` : "", rate > 0 ? `${short(rate / 1e6)} Mbit/s` : ""].filter(Boolean).join(" · "));
  }
  if (a) put("audio", [`${a.codec_name ?? ""}`.toUpperCase(), Number(a.sample_rate) ? `${short(Number(a.sample_rate) / 1000)} kHz` : "", a.channels === 1 ? "mono" : a.channels === 2 ? tr("stéréo") : a.channels ? `${a.channels} pistes` : ""].filter(Boolean).join(" · "));
  if (v) {
    const known = (s?: string) => (s && !/^(unknown|reserved|unspecified)$/.test(s) ? s : "");
    const bits = /(?:p|le|be|gray)(10|12|14|16)(?:le|be)?$/.exec(v.pix_fmt ?? "")?.[1] ?? (/48|64/.test(v.pix_fmt ?? "") ? "16" : "8");
    put("color", [`${bits} bits`, known(v.color_primaries), known(v.color_transfer) !== known(v.color_primaries) ? known(v.color_transfer) : ""].filter(Boolean).join(" · "));
  }

  // Stable Diffusion tools write the whole recipe in the picture, as one text.
  let made: MadeWith | null = null;
  const recipe = kind === "image" ? t.parameters : undefined;
  if (recipe && /\bSteps: \d+/.test(recipe)) {
    const cut = recipe.search(/(^|\n)\s*(Negative prompt:|Steps: \d+)/);
    const pick = (name: string) => new RegExp(`(?:^|[,\\n]) *${name}: *([^,\\n]+)`).exec(recipe)?.[1];
    made = mergeMadeWith(null, {
      technique: tr("Image générée"),
      model: pick("Model"),
      prompt: cut > 0 ? recipe.slice(0, cut) : cut < 0 ? recipe : "",
      context: [
        { name: tr("Consigne négative"), value: /Negative prompt: *([\s\S]*?)(?:\nSteps:|$)/.exec(recipe)?.[1] },
        { name: "Seed", value: pick("Seed") },
        { name: tr("Étapes"), value: pick("Steps") },
        { name: "Sampler", value: pick("Sampler") },
      ],
    });
  }
  return { info, made };
}
