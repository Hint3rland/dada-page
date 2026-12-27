import type { Deck, DeckTheme } from "../../deck/src/index.js";
import type { LibraryAuth } from "./library.js";

/**
 * Team themes, from core (/id/api/themes): the colours, fonts and logos pages, decks and documents use.
 * Acts as the signed-in person (their bearer token), or with the internal secret on behalf of the person.
 */

export interface ThemeSummary {
  id: string;
  name: string;
  description: string;
  status: "builtin" | "draft" | "approved";
  locked: boolean;
  version: number;
  based_on: string | null;
  created_via: "agent" | "app" | null;
  swatch: string[];
}

export interface Theme extends Omit<ThemeSummary, "swatch"> {
  spec: DeckTheme["spec"];
  applied_from?: "asked" | "folder" | "team" | "default";
  used_by_team?: boolean;
  used_by_folders?: string[];
  versions?: { version: number; created_at: string }[];
}

export const BUILTIN_THEME_IDS = ["clair", "dada", "nuit", "papier"];

export class ThemeClient {
  private readonly base: string;

  constructor(
    baseUrl: string,
    private readonly auth: LibraryAuth,
  ) {
    this.base = `${baseUrl.replace(/\/+$/, "")}/api/themes`;
  }

  list(): Promise<{ themes: ThemeSummary[]; team: string; folders: { folder_id: string; theme_id: string; path: string }[] }> {
    return this.call("GET", "/");
  }
  get(id: string, version?: number): Promise<Theme> {
    return this.call("GET", `/${encodeURIComponent(id)}${version ? `?version=${version}` : ""}`);
  }
  /** The theme that applies: the one asked for, else the folder's, else the team's, else clair. */
  resolve(input: { theme?: string; folder?: string | null }): Promise<Theme> {
    const q = new URLSearchParams();
    if (input.theme) q.set("theme", input.theme);
    if (input.folder) q.set("folder", input.folder);
    return this.call("GET", `/resolve?${q}`);
  }
  /** The theme that applies, as a stylesheet (--theme-* variables and the team's fonts). */
  async css(input: { theme?: string; folder?: string | null }): Promise<{ css: string; id: string; version: number }> {
    const q = new URLSearchParams({ format: "css" });
    if (input.theme) q.set("theme", input.theme);
    if (input.folder) q.set("folder", input.folder);
    const res = await fetch(`${this.base}/resolve?${q}`, { headers: this.headers() });
    if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `Themes error ${res.status}`);
    const meta = JSON.parse(res.headers.get("x-dada-theme") ?? "{}") as { id?: string; version?: number };
    return { css: await res.text(), id: meta.id ?? "clair", version: meta.version ?? 1 };
  }
  create(input: { name: string; description?: string; based_on?: string; spec?: unknown }): Promise<Theme> {
    return this.call("POST", "/", input);
  }
  update(id: string, input: { name?: string; description?: string; spec?: unknown; expected_version?: number }): Promise<Theme> {
    return this.call("PATCH", `/${encodeURIComponent(id)}`, input);
  }
  addFile(input: { kind: string; url?: string; data_base64?: string; filename?: string }): Promise<{ url: string; mime: string; bytes: number }> {
    return this.call("POST", "/files", input);
  }

  private headers(): Record<string, string> {
    const headers: Record<string, string> = {};
    if (this.auth.personToken) headers.authorization = `Bearer ${this.auth.personToken}`;
    else if (this.auth.internalSecret) {
      headers["x-dada-internal-secret"] = this.auth.internalSecret;
      if (this.auth.user) headers["x-dada-user"] = this.auth.user;
    }
    return headers;
  }

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = { accept: "application/json", ...this.headers() };
    if (body !== undefined) headers["content-type"] = "application/json";
    const res = await fetch(`${this.base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) throw new Error(data.error ?? `Themes error ${res.status}`);
    return data as T;
  }
}

/** What a deck keeps of a theme: frozen at this version. Built-in themes need nothing kept. */
export function deckThemeFrom(t: Theme): { theme: string; theme_data?: DeckTheme } {
  if (t.status === "builtin") return { theme: t.id };
  return { theme: t.id, theme_data: { id: t.id, name: t.name, version: t.version, spec: t.spec } };
}

// ---------- theme files, embedded in published pages ----------

/**
 * Where to fetch theme files from: core's address on the private network (LIBRARY_URL, e.g. http://core:4000/id).
 * The files' public addresses may not be reachable from inside the server. Only the file's name is taken from
 * a deck or a page, never the site: this server must not open an address someone wrote in a deck.
 */
let filesBase: string | undefined;
export function setThemeFilesBase(url: string | undefined): void {
  filesBase = url?.replace(/\/+$/, "");
}

const cache = new Map<string, string>();
const CACHE_MAX = 200;

/** Theme files a deck uses, as data: URLs by address, so its page holds them and loads nothing from elsewhere. */
export async function deckAssets(deck: Deck): Promise<Record<string, string>> {
  const s = deck.theme_data?.spec;
  if (!s) return {};
  const urls = [s.logo?.url, s.images?.cover, ...(s.fonts.files ?? []).map((f) => f.url)].filter((u): u is string => !!u);
  const out: Record<string, string> = {};
  await Promise.all(
    urls.map(async (url) => {
      const data = await fileAsDataUrl(url).catch((error: unknown) => {
        console.warn(`Theme file ${url} could not be embedded: ${error instanceof Error ? error.message : error}`);
        return null;
      });
      if (data) out[url] = data;
    }),
  );
  return out;
}

async function fileAsDataUrl(url: string): Promise<string> {
  const hit = cache.get(url);
  if (hit) return hit;
  const name = url.match(/\/theme-files\/([a-f0-9]{40}\.(svg|png|jpg|webp|woff2))$/)?.[1];
  if (!name) throw new Error("not a theme file");
  if (!filesBase) throw new Error("no core to read it from");
  const res = await fetch(`${filesBase}/theme-files/${encodeURIComponent(name)}`, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`status ${res.status}`);
  const mime = res.headers.get("content-type")?.split(";")[0] ?? "application/octet-stream";
  const data = `data:${mime};base64,${Buffer.from(await res.arrayBuffer()).toString("base64")}`;
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
  cache.set(url, data);
  return data;
}

// ---------- Web pages: the theme as a <style> block in the page ----------

const THEME_BLOCK = /<style\b[^>]*\bid=["']dada-theme["'][^>]*>[\s\S]*?<\/style>\s*/i;
const NO_THEME = /<meta\b[^>]*name=["']dada-theme["'][^>]*content=["']none["'][^>]*>/i;

/** The theme a page carries (id and version), or null. */
export function pageTheme(html: string): { id: string; version: number } | null {
  const tag = html.match(THEME_BLOCK)?.[0].match(/<style\b[^>]*>/i)?.[0];
  if (!tag) return null;
  const id = tag.match(/data-theme=["']([^"']+)["']/)?.[1];
  const version = Number(tag.match(/data-version=["'](\d+)["']/)?.[1] ?? 1);
  return id ? { id, version } : null;
}

/**
 * Puts the theme in a page: a <style id="dada-theme"> block first in <head>, so the page's own CSS
 * can use var(--theme-accent) etc. and override anything. Theme files (fonts, logo) are embedded
 * as data: URLs, since a published page loads nothing from other sites. A page that says
 * <meta name="dada-theme" content="none"> is left alone.
 */
export async function withPageTheme(html: string, theme: { css: string; id: string; version: number }): Promise<string> {
  if (NO_THEME.test(html)) return html;
  let css = theme.css;
  const urls = [...new Set(css.match(/https?:\/\/[^"')\s]+\/theme-files\/[a-f0-9]{40}\.(?:svg|png|jpg|webp|woff2)/g) ?? [])];
  for (const url of urls) {
    const data = await fileAsDataUrl(url).catch(() => null);
    if (data) css = css.split(url).join(data);
  }
  const block = `<style id="dada-theme" data-theme="${theme.id.replace(/[^\w-]/g, "")}" data-version="${theme.version}">\n${css.replace(/<\//g, "<\\/")}</style>\n`;
  const clean = html.replace(THEME_BLOCK, "");
  if (/<head\b[^>]*>/i.test(clean)) return clean.replace(/<head\b[^>]*>/i, (m) => `${m}\n${block}`);
  if (/<html\b[^>]*>/i.test(clean)) return clean.replace(/<html\b[^>]*>/i, (m) => `${m}\n<head>\n${block}</head>`);
  return block + clean;
}
