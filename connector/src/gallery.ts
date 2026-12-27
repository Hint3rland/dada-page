import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { ArtifactServerClient } from "./artifact-server.js";
import { DOWNLOAD_ICON, GALLERY_CSS, GALLERY_SCRIPT } from "./gallery-page.js";
import type { LibraryClient } from "./library.js";
import { mediaFolderId } from "./mediatheque-tools.js";

/**
 * The fast gallery of a Web page. The agent writes one tag:
 *
 *   <dada-gallery folder="Le Lac/Scènes"></dada-gallery>     every image and film of a folder
 *   <dada-gallery media="mit_a, mit_b"></dada-gallery>       these media, in this order
 *
 * When the page is published, the connector fills the tag from the media library: thumbnails first,
 * each box with its proportions, the light film on a click, the download of one, several or all (light version or full resolution). The tag keeps its
 * attributes, so the same page can be filled again in its next version.
 *
 * A media added later (add_to_gallery) goes in the page's shared data, one key per media. The gallery
 * reads these keys when it opens: the page is not published again.
 */

export const GALLERY_INSTRUCTIONS = `To show images or films of the media library in a Web page, never build the grid yourself: write <dada-gallery folder="Project/Folder"></dada-gallery> or <dada-gallery media="mit_a, mit_b"></dada-gallery> in the HTML given to publish_page. It is filled when you publish: thumbnails, places kept, image and film large on a click, download of one, several or all (light version or full resolution). To add or take out media later without publishing the page again, use add_to_gallery.`;

/** One media, as the gallery shows it. Also the value kept in the page's data for a media added later. */
export interface GalleryMedia {
  id: string;
  name: string;
  kind: string;
  /** Width divided by height, null when unknown. */
  ratio: number | null;
  width: number | null;
  height: number | null;
  seconds: number | null;
  /** A light picture, or null: the box then shows the name. */
  thumb: string | null;
  /** The light film, or the 2048 px picture. */
  light: string | null;
  light_bytes: number | null;
  /** Where the original opens, if it can be opened from a page. */
  original: string | null;
  /** The disk or storage that holds the original, when it cannot be opened from here. */
  place: string | null;
  bytes: number;
}

interface LibraryMedia {
  id: string;
  name: string;
  kind: string;
  bytes: number;
  width: number | null;
  height: number | null;
  duration: number | null;
  thumb_url: string | null;
  preview_url: string | null;
  preview_bytes?: number | null;
  preview_state: string;
  original: { where: string; label: string | null; url: string | null; download_url: string | null };
}

export const MAX_MEDIA = 300;
/** A picture with no thumbnail is shown itself, up to this size. Above, its box shows its name. */
const SHOW_ITSELF_BYTES = 500_000;
/** How long publishing waits for thumbnails still being made. */
const WAIT_MS = 20_000;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const unesc = (s: string) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const waiting = (m: LibraryMedia) => m.preview_state === "pending" || m.preview_state === "working";

export function toGalleryMedia(m: LibraryMedia, full: (url: string | null) => string | null): GalleryMedia {
  // Without a thumbnail of its own, an image's thumb_url is the preview, which can be the heavy original.
  const itself = m.kind === "image" && m.thumb_url !== null && m.thumb_url === m.preview_url;
  const thumb = itself && m.bytes > SHOW_ITSELF_BYTES ? null : m.thumb_url;
  const link = m.original.url && /^https?:\/\//i.test(m.original.url) ? m.original.url : null;
  return {
    id: m.id,
    name: m.name.replace(/\.[a-z0-9]{2,5}$/i, "") || m.name,
    kind: m.kind,
    ratio: m.width && m.height ? Math.round((m.width / m.height) * 1000) / 1000 : null,
    width: m.width,
    height: m.height,
    seconds: m.duration ? Math.round(m.duration) : null,
    thumb: full(thumb),
    light: full(m.preview_url),
    light_bytes: m.preview_bytes ?? null,
    original: full(m.original.download_url) ?? link,
    place: m.original.where === "disk" || m.original.where === "place" ? m.original.label : null,
    bytes: m.bytes,
  };
}

type Lang = "fr" | "en";
const WORDS = {
  fr: { play: "Lire le film", see: "Agrandir", open: "Ouvrir", film: "Film", images: ["image", "images"], films: ["film", "films"], download: "Télécharger", light: "Version légère", full: "Pleine résolution", source: "Ouvrir l’original", on: "Sur", units: ["Ko", "Mo", "Go"] },
  en: { play: "Play the film", see: "Enlarge", open: "Open", film: "Film", images: ["image", "images"], films: ["film", "films"], download: "Download", light: "Light version", full: "Full resolution", source: "Open the original", on: "On", units: ["KB", "MB", "GB"] },
} as const;

export function weight(bytes: number, lang: Lang): string {
  const u = WORDS[lang].units;
  const [n, unit] = bytes >= 1e9 ? [bytes / 1e9, u[2]] : bytes >= 1e6 ? [bytes / 1e6, u[1]] : [Math.max(1, bytes / 1e3), u[0]];
  const text = n < 10 && unit !== u[0] ? n.toFixed(1) : String(Math.round(n));
  return `${lang === "fr" ? text.replace(".", ",") : text} ${unit}`;
}
const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

/** An address of this Dada Page that saves the file, or null: an original kept on another site is only opened. */
const saving = (url: string | null): string | null =>
  !url ? null : url.includes("/id/media/") ? `${url}?download=1` : url.includes("/id/api/mediatheque/items/") ? url : null;

/** The size people know: "720p" for a light film, "2048 px" for a light picture (see PREVIEW in core), else width × height. */
function lightSize(m: GalleryMedia): string {
  if (!m.width || !m.height) return "";
  if (m.kind === "video" && m.height > 720) return "720p";
  if (m.kind === "image" && Math.max(m.width, m.height) > 2048) return "2048 px";
  return `${m.width} × ${m.height}`;
}

/**
 * The download button: a menu with the light version and the full one, or a plain link when there is only
 * one file. data-v and data-bytes let the page's script gather several media (see bulk() in gallery-page.ts).
 */
function download(m: GalleryMedia, lang: Lang): string {
  const w = WORDS[lang];
  const light = m.light === m.original ? null : saving(m.light);
  const full = saving(m.original);
  const icon = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${DOWNLOAD_ICON}"></path></svg>`;
  const names = `title="${w.download}" aria-label="${esc(`${w.download} : ${m.name}`)}"`;
  const link = (v: string, href: string, bytes: number | null) => `data-v="${v}" data-bytes="${bytes ?? 0}" href="${esc(href)}" target="_blank" rel="noopener"`;
  const said = (size: string, bytes: number | null) => [size, bytes ? weight(bytes, lang) : ""].filter(Boolean).join(" · ");
  if (!light && !m.original && !m.place) return "";
  if (!light && full) return `<a class="dg-dl" ${link("full", full, m.bytes)} ${names}>${icon}</a>`;
  const rows = [
    light ? `<a ${link("light", light, m.light_bytes)}>${w.light}<small>${esc(said(lightSize(m), m.light_bytes))}</small></a>` : "",
    full
      ? `<a ${link("full", full, m.bytes)}>${w.full}<small>${esc(said(m.width && m.height ? `${m.width} × ${m.height}` : "", m.bytes))}</small></a>`
      : m.original
        ? `<a href="${esc(m.original)}" target="_blank" rel="noopener">${w.source}<small>${esc(new URL(m.original).hostname)}</small></a>`
        : m.place
          ? `<span>${w.full}<small>${w.on} ${esc(m.place)}</small></span>`
          : "",
  ];
  return `<details class="dg-dl"><summary ${names}>${icon}</summary><span class="dg-menu">${rows.join("")}</span></details>`;
}

/** One box. The page's script draws the same one for a media added later (draw() in gallery-page.ts). */
function figure(m: GalleryMedia, lang: Lang): string {
  const w = WORDS[lang];
  const film = m.kind === "video";
  const href = m.light ?? m.original;
  const does = film && m.light ? w.play : m.kind === "image" ? w.see : w.open;
  const inside =
    (m.thumb ? `<img src="${esc(m.thumb)}" alt="" loading="lazy" decoding="async">` : `<span class="dg-none">${esc(m.name)}</span>`) +
    (film ? `<span class="dg-film">${m.seconds ? clock(m.seconds) : w.film}</span>` : "");
  const box = href
    ? `<a class="dg-box" href="${esc(href)}" target="_blank" rel="noopener" aria-label="${esc(`${does} : ${m.name}`)}">${inside}</a>`
    : `<span class="dg-box">${inside}</span>`;
  return `<figure class="dg-item" data-id="${esc(m.id)}" data-kind="${esc(m.kind)}"${film && m.light ? " data-plays" : ""} style="--a:${m.ratio ?? 1.5}">${box}${download(m, lang)}<figcaption class="dg-name" title="${esc(m.name)}">${esc(m.name)}</figcaption></figure>`;
}

/** The line above the grid. The script adds its buttons: they need it. */
function head(list: GalleryMedia[], lang: Lang): string {
  const w = WORDS[lang];
  const count = (kind: string, [one, many]: readonly [string, string]) => {
    const n = list.filter((m) => m.kind === kind).length;
    return n ? `${n} ${n > 1 ? many : one}` : "";
  };
  return `<div class="dg-head"><span class="dg-count">${[count("image", w.images), count("video", w.films)].filter(Boolean).join(" · ")}</span></div>`;
}

/** Comments and scripts are matched first, so that a tag written inside them is left alone. */
const TAGS = /<!--[\s\S]*?-->|<(script|style|textarea)\b[\s\S]*?<\/\1\b[^>]*>|<dada-gallery\b((?:"[^"]*"|'[^']*'|[^'">])*)>([\s\S]*?)<\/dada-gallery\s*>/gi;
const attr = (attrs: string, name: string): string | null => {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "i").exec(attrs);
  return m ? unesc(m[1] ?? m[2] ?? m[3] ?? "").trim() : null;
};
const keyName = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);

interface Slot {
  start: number;
  end: number;
  name: string;
  folder: string | null;
  ids: string[] | null;
  /** The person's own attributes (class, style…), kept as they are. */
  rest: string;
}

function slots(html: string): Slot[] {
  const out: Slot[] = [];
  for (const m of html.matchAll(TAGS)) {
    if (m[3] === undefined) continue;
    const attrs = m[2] ?? "";
    const media = attr(attrs, "media");
    let name = keyName(attr(attrs, "name") ?? "") || "gallery";
    for (let n = 2; out.some((s) => s.name === name); n++) name = `${name.replace(/-\d+$/, "")}-${n}`;
    out.push({
      start: m.index,
      end: m.index + m[0].length,
      name,
      folder: attr(attrs, "folder"),
      ids: media === null ? null : media.split(/[\s,]+/).filter(Boolean),
      rest: attrs.replace(/(^|\s)(?:folder|media|name|data-at|data-lang)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+)/gi, "$1").trim(),
    });
  }
  return out;
}

/** The names of a page's galleries, in order. */
export const galleryNames = (html: string): string[] => slots(html).map((s) => s.name);

const byIds = async (library: LibraryClient, ids: string[]): Promise<LibraryMedia[]> => {
  const out: LibraryMedia[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    const part = ids.slice(i, i + 100);
    out.push(...(await library.core<{ items: LibraryMedia[] }>("GET", `/mediatheque/items?limit=100&ids=${part.map(encodeURIComponent).join(",")}`)).items);
  }
  return out;
};

/** Reads media by id, all of them or an error, and gives thumbnails being made a moment to be ready. */
async function readMedia(library: LibraryClient, ids: string[], until: number): Promise<LibraryMedia[]> {
  let found = await byIds(library, ids);
  const missing = ids.filter((id) => !found.some((m) => m.id === id));
  if (missing.length) throw new Error(`No media ${missing.slice(0, 5).join(", ")}${missing.length > 5 ? ` and ${missing.length - 5} more` : ""} in the library. Call list_media for the ids (mit_…); add_media files a new one.`);
  while (found.some(waiting) && Date.now() < until) {
    await new Promise((r) => setTimeout(r, 1000));
    const again = await byIds(library, found.filter(waiting).map((m) => m.id));
    found = found.map((m) => again.find((x) => x.id === m.id) ?? m);
  }
  return found;
}

const names = (list: { name: string }[]) => list.slice(0, 5).map((m) => m.name).join(", ") + (list.length > 5 ? ` and ${list.length - 5} more` : "");

function remarks(found: LibraryMedia[], shown: GalleryMedia[]): string[] {
  const late = found.filter(waiting);
  const bare = shown.filter((m, i) => !m.thumb && !waiting(found[i]!) && (m.kind === "image" || m.kind === "video"));
  return [
    late.length ? `${late.length} still have no thumbnail or light film, the server is making them (${names(late)}). In a few minutes, call add_to_gallery with their ids to refresh them: ${late.map((m) => m.id).join(", ")}.` : "",
    bare.length ? `${bare.length} have no thumbnail; their box shows their name (${names(bare)}).` : "",
  ].filter(Boolean);
}

/**
 * In a project whose files are private, the addresses an agent gets hold a key (/id/media/med_…~<key>/…) that
 * lasts a few hours. A published page never keeps it: Dada Page adds a fresh one each time it shows the page.
 */
export const withoutKeys = (text: string): string => text.replace(/(\\?\/id\\?\/media\\?\/med_[a-f0-9]{32})~[0-9a-z]+\.[\w-]{22}(?=\\?\/)/g, "$1");

/** Fills the galleries of a page. Without any, only the keys of private files are taken out. */
export async function fillGalleries(sent: string, library: LibraryClient | undefined, waitMs = WAIT_MS): Promise<{ html: string; note: string }> {
  const html = withoutKeys(sent);
  const found = slots(html);
  if (/<dada-gallery\b/i.test(html.replace(TAGS, " "))) throw new Error('A <dada-gallery> is not closed. Write <dada-gallery folder="Project/Folder"></dada-gallery>.');
  if (!found.length || !library) return { html, note: "" };
  const lang: Lang = /^(?!fr)/i.test(/<html\b[^>]*\blang\s*=\s*["']?([a-z-]+)/i.exec(html)?.[1] ?? "en") ? "en" : "fr";
  const until = Date.now() + waitMs;
  const at = new Date().toISOString();
  const notes: string[] = [];
  let out = "";
  let from = 0;
  for (const [i, s] of found.entries()) {
    let media: LibraryMedia[];
    if (s.ids) {
      const ids = [...new Set(s.ids)];
      if (ids.length > MAX_MEDIA) throw new Error(`A gallery shows at most ${MAX_MEDIA} media; this one names ${ids.length}. Make several galleries.`);
      media = await readMedia(library, ids, until);
    } else if (s.folder) {
      const folder = await mediaFolderId(library, s.folder);
      const all = await library.core<{ items: LibraryMedia[]; total: number }>("GET", `/mediatheque/items?limit=500&sort=old&folder=${encodeURIComponent(folder)}`);
      const seen = all.items.filter((m) => m.kind === "image" || m.kind === "video");
      if (seen.length > MAX_MEDIA || all.total > all.items.length) notes.push(`"${s.folder}" holds more than ${MAX_MEDIA} media: the gallery shows the first ${MAX_MEDIA}. Name sub-folders in several galleries for the rest.`);
      media = await readMedia(library, seen.slice(0, MAX_MEDIA).map((m) => m.id), until);
    } else {
      throw new Error('<dada-gallery> needs folder="Project/Folder" or media="mit_a, mit_b".');
    }
    const shown = media.map((m) => toGalleryMedia(m, (u) => (u?.startsWith("/") ? library.link(u) : u)));
    const source = s.ids ? `media="${esc(s.ids.join(" "))}"` : `folder="${esc(s.folder!)}"`;
    out +=
      html.slice(from, s.start) +
      `<dada-gallery ${source} name="${s.name}" data-at="${at}" data-lang="${lang}"${s.rest ? ` ${s.rest}` : ""}>` +
      (i === 0 ? `<style>${GALLERY_CSS}</style><script>${GALLERY_SCRIPT}</script>` : "") +
      `\n${head(shown, lang)}\n${shown.map((m) => figure(m, lang)).join("\n")}\n</dada-gallery>`;
    from = s.end;
    notes.push(`Gallery "${s.name}": ${shown.length} media.`, ...remarks(media, shown));
  }
  return { html: withoutKeys(out + html.slice(from)), note: `\n\n${notes.join("\n")}` };
}

// ---------- heavy films shown as they are ----------

interface FileUse {
  file_id: string;
  media_id: string | null;
  name: string;
  kind: string;
  bytes: number;
  role: "original" | "preview" | "thumb";
  preview_url: string | null;
  preview_bytes: number | null;
}

/** From this many heavy films, a page is a grid of films. */
const GRID_FILMS = 3;
const GRID_BYTES = 20_000_000;

export const keepHeavyField = z
  .boolean()
  .optional()
  .describe("true only when the page must play the original films themselves, after publish_page said that they are heavy.");

/** What to tell the agent when a page shows several heavy original films, or null. Best effort. */
export async function heavyFilms(html: string, library: LibraryClient | undefined): Promise<string | null> {
  if (!library) return null;
  // A link to an original is fine: nothing is loaded until people open it.
  const src = html.replace(/\shref\s*=\s*(?:"[^"]*"|'[^']*')/gi, " ");
  const ids = [...new Set([...src.matchAll(/\/id\/media\/(med_[a-f0-9]{32})\//g)].map((m) => m[1]!))];
  if (ids.length < GRID_FILMS) return null;
  const files = await library.core<{ files: FileUse[] }>("POST", "/mediatheque/files", { ids }).then((r) => r.files, () => []);
  // The page also has the light version: its script chooses between the two.
  const light = new Set(files.filter((f) => f.role === "preview").map((f) => f.media_id));
  const heavy = files.filter(
    (f) => f.kind === "video" && f.role === "original" && !(f.media_id && light.has(f.media_id)) && (f.preview_bytes === null || f.preview_bytes < f.bytes * 0.7),
  );
  const total = heavy.reduce((n, f) => n + f.bytes, 0);
  if (heavy.length < GRID_FILMS || total < GRID_BYTES) return null;
  const lines = heavy
    .slice(0, 100)
    .map((f) =>
      f.preview_url
        ? `- ${f.name} [${f.media_id}] ${weight(f.bytes, "en")}: use ${library.link(f.preview_url)} (${weight(f.preview_bytes ?? 0, "en")})`
        : f.media_id
          ? `- ${f.name} [${f.media_id}] ${weight(f.bytes, "en")}: its light version is not ready yet`
          : `- ${f.name} ${weight(f.bytes, "en")}: not in the media library; add_media with file_id ${f.file_id} makes its light version`,
    );
  const known = [...new Set(heavy.flatMap((f) => (f.media_id ? [f.media_id] : [])))];
  return [
    `Not published yet: this page shows ${heavy.length} original films, ${weight(total, "en")} in all. It would open slowly.`,
    `Simplest: replace the grid with a gallery, which finds the light versions by itself: <dada-gallery media="${known.length ? known.join(" ") : "mit_a mit_b"}"></dada-gallery>`,
    "Or change these addresses:",
    ...lines,
    heavy.length > 100 ? `…and ${heavy.length - 100} more.` : "",
    "If the page must play the originals themselves, call publish_page again with keep_heavy_films: true.",
  ]
    .filter(Boolean)
    .join("\n");
}

// ---------- adding without publishing ----------

export function registerGalleryTools(server: McpServer, client: ArtifactServerClient, library: LibraryClient): void {
  server.registerTool(
    "add_to_gallery",
    {
      title: "Add media to a page's gallery",
      description:
        "Add media of the library to a <dada-gallery> of a published page, or take some out, without publishing the page again. People who have the page open see it within seconds. Giving a media already there refreshes it (name, thumbnail, light film). People without an account see the change only after the page's next version.",
      inputSchema: z.object({
        page_id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/).describe("The page's page_id."),
        media: z.array(z.string().max(100)).max(100).optional().describe("Media ids (mit_…) to add or refresh, in order."),
        remove: z.array(z.string().max(100)).max(100).optional().describe("Media ids to take out of the gallery. They stay in the library."),
        gallery: z.string().max(80).optional().describe("The gallery's name, when the page has several."),
      }),
    },
    async ({ page_id, media, remove, gallery }) => {
      try {
        if (!media?.length && !remove?.length) throw new Error("Give media to add, or remove.");
        const page = await client.readPage(page_id);
        const all = galleryNames(page.text);
        if (!all.length) throw new Error("This page has no <dada-gallery>. Publish a version that has one first.");
        const name = gallery ? keyName(gallery) : all[0]!;
        if (!all.includes(name) || (!gallery && all.length > 1)) throw new Error(`Which gallery? This page has: ${all.join(", ")}.`);
        const found = media?.length ? await readMedia(library, [...new Set(media)], Date.now() + WAIT_MS) : [];
        const shown = found.map((m) => toGalleryMedia(m, (u) => (u?.startsWith("/") ? library.link(u) : u)));
        const put = (id: string, value: unknown) => library.live("PUT", `/pages/${page_id}/data`, { key: `gallery:${name}:${id}`, value });
        for (const m of shown) await put(m.id, m);
        for (const id of new Set(remove)) await put(id, { removed: true });
        const text = [
          shown.length ? `Added or refreshed ${shown.length} media in "${page.name}": ${names(shown)}.` : "",
          remove?.length ? `Took out ${new Set(remove).size} media.` : "",
          ...remarks(found, shown),
          page.reviewLink ? `Open: ${page.reviewLink}` : "",
        ]
          .filter(Boolean)
          .join("\n");
        return { content: [{ type: "text", text }], structuredContent: { gallery: name, added: shown.map((m) => m.id), removed: [...new Set(remove)] } } satisfies CallToolResult;
      } catch (error) {
        return { isError: true, content: [{ type: "text", text: `Dada Page could not do this: ${error instanceof Error ? error.message : String(error)}` }] };
      }
    },
  );
}
