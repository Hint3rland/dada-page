import fs from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { createRequire } from "node:module";

/**
 * Every Google Font, served by our own server.
 *
 * The catalogue (family names, styles, weights) ships with Dada Write
 * (shared/google-fonts.json, from the google-font-metadata package, MIT).
 * The first time a font is used, the server fetches it from Google once and
 * keeps the files in DATA_DIR/fonts. Readers' browsers only ever talk to us:
 * nothing about them reaches Google (GDPR), and it works behind a firewall
 * once the font has been fetched. All Google Fonts are under the OFL or the
 * Apache license, so hosting them is allowed.
 */
type Entry = [family: string, category: string, weights: number[], italics: number[]];
const require = createRequire(import.meta.url);
const CATALOGUE: Entry[] = require("../shared/google-fonts.json");
const BY_NAME = new Map(CATALOGUE.map((e) => [e[0].toLowerCase(), e]));
const CATEGORY: Record<string, string> = { sa: "sans-serif", se: "serif", di: "display", ha: "handwriting", mo: "monospace" };

/** Fonts we suggest first: they read well in documents. */
export const SUGGESTED = {
  titles: ["Instrument Serif", "Playfair Display", "Fraunces", "DM Serif Display", "Libre Caslon Text", "Space Grotesk", "Inter"],
  body: ["Inter", "Source Serif 4", "Lora", "Literata", "IBM Plex Sans", "DM Sans", "JetBrains Mono"],
};

export interface FontInfo {
  family: string;
  category: string;
}

export function findFont(name: string): FontInfo | null {
  const e = BY_NAME.get(name.trim().toLowerCase());
  return e ? { family: e[0], category: CATEGORY[e[1]] ?? "sans-serif" } : null;
}

export function searchFonts(q: string, limit = 40): FontInfo[] {
  const query = q.trim().toLowerCase();
  if (!query) return [];
  const starts: Entry[] = [];
  const contains: Entry[] = [];
  for (const e of CATALOGUE) {
    const n = e[0].toLowerCase();
    if (n.startsWith(query)) starts.push(e);
    else if (n.includes(query)) contains.push(e);
    if (starts.length >= limit) break;
  }
  return [...starts, ...contains].slice(0, limit).map((e) => ({ family: e[0], category: CATEGORY[e[1]] ?? "sans-serif" }));
}

const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
const FILE = /^[a-z0-9_-]+\/v[0-9]+\/[A-Za-z0-9_-]+\.woff2$/;

export class FontStore {
  private inflight = new Map<string, Promise<string | null>>();

  constructor(private readonly dir: string) {}

  /** The @font-face rules of a family, pointing at our own server (relative to /api/fonts/). */
  async css(name: string): Promise<string | null> {
    const e = BY_NAME.get(name.trim().toLowerCase());
    if (!e) return null;
    const key = createHash("sha1").update(e[0]).digest("hex").slice(0, 16);
    const file = path.join(this.dir, "css", `${key}.css`);
    try {
      return await fs.readFile(file, "utf8");
    } catch {}
    let job = this.inflight.get(key);
    if (!job) {
      job = this.fetchCss(e, file).finally(() => this.inflight.delete(key));
      this.inflight.set(key, job);
    }
    return job;
  }

  private async fetchCss(e: Entry, file: string): Promise<string | null> {
    const pick = (list: number[]) => [400, 500, 600, 700].filter((w) => list.includes(w));
    let up = pick(e[2]);
    if (!up.length) up = e[2].slice(0, 1);
    const it = pick(e[3]).filter((w) => w === 400 || w === 700);
    const axes = [...up.map((w) => `0,${w}`), ...it.map((w) => `1,${w}`)].join(";");
    const family = encodeURIComponent(e[0]).replace(/%20/g, "+");
    const url = e[3].length ? `https://fonts.googleapis.com/css2?family=${family}:ital,wght@${axes}&display=swap` : `https://fonts.googleapis.com/css2?family=${family}:wght@${up.join(";")}&display=swap`;
    try {
      const r = await fetch(url, { headers: { "user-agent": UA } });
      if (!r.ok) throw new Error(`Google Fonts answered ${r.status}`);
      const css = (await r.text()).replace(/url\(https:\/\/fonts\.gstatic\.com\/s\/([^)]+)\)/g, (m, p: string) => (FILE.test(p) ? `url(file/${p})` : m));
      if (/fonts\.gstatic\.com/.test(css)) throw new Error("Unexpected font address");
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, css);
      return css;
    } catch (err) {
      console.error(`Font ${e[0]}:`, (err as Error).message);
      return null;
    }
  }

  /** A font file, fetched from Google the first time, then from disk. */
  async file(rel: string): Promise<Buffer | null> {
    if (!FILE.test(rel)) return null;
    const file = path.join(this.dir, "files", rel);
    try {
      return await fs.readFile(file);
    } catch {}
    try {
      const r = await fetch(`https://fonts.gstatic.com/s/${rel}`, { headers: { "user-agent": UA } });
      if (!r.ok) return null;
      const buf = Buffer.from(await r.arrayBuffer());
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, buf);
      return buf;
    } catch {
      return null;
    }
  }
}
