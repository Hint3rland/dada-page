import {
  LANGS,
  LAYOUTS,
  THEMES,
  type Deck,
  type DeckInput,
  type DeckTheme,
  type DeckOp,
  type Slide,
  type SlideInput,
} from "./types.js";

export class DeckError extends Error {}

const TEXT_FIELDS = [
  "kicker",
  "title",
  "subtitle",
  "body",
  "quote",
  "author",
  "value",
  "label",
  "image",
  "image_alt",
  "caption",
  "html",
  "notes",
] as const;

/** Checks a deck an agent sent, fills in defaults and gives every slide a stable id. */
export function normalizeDeck(input: DeckInput): Deck {
  if (!input || typeof input !== "object") throw new DeckError("A deck must be an object.");
  const title = str(input.title)?.trim();
  if (!title) throw new DeckError("A deck needs a title.");
  if (!Array.isArray(input.slides) || input.slides.length === 0) {
    throw new DeckError("A deck needs at least one slide.");
  }
  const theme = String(input.theme ?? "clair");
  let themeData: DeckTheme | undefined;
  if (!(THEMES as readonly string[]).includes(theme)) {
    if (!input.theme_data || input.theme_data.id !== theme) {
      throw new DeckError(`Unknown theme "${theme}". Use one of: ${THEMES.join(", ")}, or a team theme (list_themes).`);
    }
    themeData = checkTheme(input.theme_data);
  }
  const lang = input.lang ?? "fr";
  if (!LANGS.includes(lang)) throw new DeckError(`Unknown language "${lang}". Use one of: ${LANGS.join(", ")}.`);

  const used = new Set<string>();
  const slides = input.slides.map((s, i) => normalizeSlide(s, i, used));
  return { title, theme, ...(themeData ? { theme_data: themeData } : {}), lang, ...(input.author ? { author: input.author } : {}), slides };
}

const COLOR = /^(#[0-9a-f]{3,4}|#[0-9a-f]{6}|#[0-9a-f]{8}|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(,\s*(0|1|0?\.\d+)\s*)?\))$/i;
const FAMILY = /^[\p{L}\p{N} _\-.]{1,60}$/u;
const TRACKING = /^-?(0|0?\.\d+|\d(\.\d+)?)em$/;
/** Theme files live on the team's server, named by their content hash. */
export const THEME_FILE_URL = /^https?:\/\/[^\s"'()<>\\]+\/theme-files\/[a-f0-9]{40}\.(svg|png|jpg|webp|woff2)$/;

/**
 * Checks a team theme carried by a deck. It goes into the page's CSS, so only safe values pass:
 * the server checked it already, but a deck can also come back from a page's HTML.
 */
export function checkTheme(t: DeckTheme): DeckTheme {
  const bad = (what: string): never => {
    throw new DeckError(`Theme "${t?.name ?? "?"}": ${what}.`);
  };
  if (!t || typeof t !== "object" || !t.spec || typeof t.spec !== "object") bad("missing");
  const s = t.spec;
  if (!(THEMES as readonly string[]).includes(s.base)) bad("unknown base");
  for (const k of ["background", "text", "muted", "accent", "on_accent", "line"] as const) {
    if (!COLOR.test(String(s.colors?.[k] ?? ""))) bad(`colors.${k} is not a colour`);
  }
  for (const c of s.colors.chart ?? []) if (!COLOR.test(String(c))) bad("a chart colour is not a colour");
  if (!FAMILY.test(String(s.fonts?.titles ?? "")) || !FAMILY.test(String(s.fonts?.body ?? ""))) bad("fonts must be family names");
  if (s.fonts.title_weight !== undefined && !(Number.isInteger(s.fonts.title_weight) && s.fonts.title_weight >= 100 && s.fonts.title_weight <= 900)) bad("title_weight");
  if (s.fonts.title_tracking !== undefined && !TRACKING.test(String(s.fonts.title_tracking))) bad("title_tracking");
  for (const f of s.fonts.files ?? []) {
    if (!FAMILY.test(String(f.family)) || !THEME_FILE_URL.test(String(f.url)) || !String(f.url).endsWith(".woff2")) bad("a font file is not valid");
    if (f.weight !== undefined && !/^\d{3}( \d{3})?$/.test(String(f.weight))) bad("a font weight is not valid");
    if (f.style !== undefined && f.style !== "normal" && f.style !== "italic") bad("a font style is not valid");
  }
  const urls = [s.logo?.url, s.logo?.url_dark, s.logo?.mark_url, s.images?.cover, s.images?.pattern, ...(s.images?.others ?? [])];
  for (const u of urls) if (u !== undefined && (!THEME_FILE_URL.test(String(u)) || String(u).endsWith(".woff2"))) bad("an image address is not a theme file");
  if (s.logo?.place !== undefined && !["bottom-right", "bottom-left", "top-right", "top-left", "none"].includes(s.logo.place)) bad("logo.place");
  return { id: String(t.id), name: String(t.name ?? t.id).slice(0, 60), version: Number(t.version) || 1, spec: structuredClone(s) };
}

function normalizeSlide(input: SlideInput, index: number, used: Set<string>): Slide {
  if (!input || typeof input !== "object") throw new DeckError(`Slide ${index + 1} must be an object.`);
  const layout = input.layout;
  if (!LAYOUTS.includes(layout)) {
    throw new DeckError(`Slide ${index + 1}: unknown layout "${layout}". Use one of: ${LAYOUTS.join(", ")}.`);
  }
  let id = cleanId(input.id);
  if (!id || used.has(id)) id = freshId(used);
  used.add(id);

  const slide: Slide = { id, layout };
  for (const key of TEXT_FIELDS) {
    const value = str(input[key]);
    if (value !== undefined && value !== "") slide[key] = value;
  }
  if (Array.isArray(input.bullets)) {
    slide.bullets = input.bullets.map((b) => String(b)).filter((b) => b.trim() !== "");
  }
  if (Array.isArray(input.columns)) {
    slide.columns = input.columns.slice(0, 4).map((c) => ({
      ...(c?.heading ? { heading: String(c.heading) } : {}),
      body: String(c?.body ?? ""),
    }));
  }
  if (input.image_side === "left" || input.image_side === "right") slide.image_side = input.image_side;
  if (slide.image && !isSafeImageUrl(slide.image)) {
    throw new DeckError(`Slide ${index + 1}: images must be https:// or data:image/ URLs.`);
  }
  return slide;
}

/** Applies a list of edits, in order, and returns the new deck. The input is not changed. */
export function applyOps(deck: Deck, ops: DeckOp[]): Deck {
  let next: Deck = structuredClone(deck);
  for (const [i, op] of ops.entries()) {
    const where = `Edit ${i + 1} (${op?.op})`;
    switch (op?.op) {
      case "update_slide": {
        const at = indexOf(next, op.id, where);
        const merged = { ...next.slides[at], ...op.fields, id: op.id } as SlideInput;
        // A field sent as an empty string removes it.
        for (const [k, v] of Object.entries(op.fields ?? {})) {
          if (v === "" || v === null) delete (merged as any)[k];
        }
        next.slides[at] = normalizeSlide(merged, at, idsExcept(next, op.id));
        break;
      }
      case "insert_slide": {
        const at = op.after ? indexOf(next, op.after, where) + 1 : op.after === null ? 0 : next.slides.length;
        const slide = normalizeSlide(op.slide, at, new Set(next.slides.map((s) => s.id)));
        next.slides.splice(at, 0, slide);
        break;
      }
      case "delete_slide": {
        const at = indexOf(next, op.id, where);
        if (next.slides.length === 1) throw new DeckError(`${where}: a deck keeps at least one slide.`);
        next.slides.splice(at, 1);
        break;
      }
      case "move_slide": {
        const from = indexOf(next, op.id, where);
        const [slide] = next.slides.splice(from, 1);
        const to = op.after ? indexOf(next, op.after, where) + 1 : op.after === null ? 0 : next.slides.length;
        next.slides.splice(to, 0, slide);
        break;
      }
      case "set_deck": {
        next = normalizeDeck({
          ...next,
          ...(op.title !== undefined ? { title: op.title } : {}),
          ...(op.theme !== undefined ? { theme: op.theme, theme_data: op.theme_data } : {}),
          ...(op.lang !== undefined ? { lang: op.lang } : {}),
          ...(op.author !== undefined ? { author: op.author } : {}),
        });
        break;
      }
      default:
        throw new DeckError(`${where}: unknown edit. Use update_slide, insert_slide, delete_slide, move_slide or set_deck.`);
    }
  }
  return next;
}

/** A short text outline, so an agent can see a deck without reading its HTML. */
export function outline(deck: Deck): string {
  const theme = deck.theme_data ? `${deck.theme_data.name}, version ${deck.theme_data.version}` : deck.theme;
  const lines = [`"${deck.title}" (theme ${theme}, ${deck.slides.length} slides)`];
  deck.slides.forEach((s, i) => {
    const head = s.title ?? s.value ?? s.quote ?? s.kicker ?? s.caption ?? "";
    lines.push(`${i + 1}. [${s.id}] ${s.layout}${head ? `: ${oneLine(head)}` : ""}`);
  });
  return lines.join("\n");
}

export function isSafeImageUrl(url: string): boolean {
  return /^https:\/\//i.test(url) || /^data:image\/(png|jpe?g|gif|webp|avif|svg\+xml);/i.test(url);
}

function indexOf(deck: Deck, id: string, where: string): number {
  const at = deck.slides.findIndex((s) => s.id === id);
  if (at < 0) throw new DeckError(`${where}: no slide with id "${id}".`);
  return at;
}

function idsExcept(deck: Deck, id: string): Set<string> {
  return new Set(deck.slides.filter((s) => s.id !== id).map((s) => s.id));
}

function cleanId(id: unknown): string | undefined {
  if (typeof id !== "string") return undefined;
  const dashed = id.slice(0, 200).trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-");
  // Trim dashes at both ends without a regex (CodeQL: slow regex on long input).
  let start = 0;
  let end = dashed.length;
  while (start < end && dashed[start] === "-") start++;
  while (end > start && dashed[end - 1] === "-") end--;
  const clean = dashed.slice(start, end).slice(0, 40);
  return clean || undefined;
}

function freshId(used: Set<string>): string {
  for (;;) {
    const id = `s-${Math.random().toString(36).slice(2, 7)}`;
    if (!used.has(id)) return id;
  }
}

function str(v: unknown): string | undefined {
  if (v === undefined || v === null) return undefined;
  return String(v);
}

function oneLine(s: string): string {
  const flat = s.replace(/\s+/g, " ").trim();
  return flat.length > 70 ? `${flat.slice(0, 69)}…` : flat;
}
