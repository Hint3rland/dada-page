import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { LibraryClient } from "./library.js";

/**
 * The media library for agents (core, /id/api/mediatheque): photos, videos and sounds filed in the
 * projects' folders, with light previews kept on the server and the heavy original here, on a disk
 * or behind a link. The agent files media, tags them with the project's lists (scenes, people,
 * places…) and gives them a status; people browse them in /id/mediatheque.
 */
export const MEDIATHEQUE_INSTRUCTIONS = `The media library ("Media" of a project) holds photos, videos and sounds in the projects' folders. The server keeps light previews (photo 2048 px, video 720p); the heavy original stays here only when small, else on the person's disk or storage, and the library records where. Tags come from the team's and the project's lists (the same lists as Dada Sheet: Scènes, Personnes, Lieux…), plus a status (Brouillon, Référence, Sélection, Validé, Livré).
Use list_media to see what a project holds (without filters it shows the cards by list and what is left to sort), read_media for one media, add_media to file media (after add_file, or from a public https address), tag_media to tag, change the status, rename or move several at once. Before filing heavy files for a project, ask the person once where the originals live (here, a disk, a shared storage) and record it in origin. When you made the media or know how it was made, fill made_with (technique, model, context). Add the prompt only after the person's yes: everyone who can open the project, guests included, can read it word for word. Without a yes, leave it out, also from context. Pictures from Stable Diffusion tools hold their prompt in the file: ask before you file them too. Never delete or move the originals themselves. Propose tags from the project's documents (script, breakdown, schedule) rather than inventing lists. Images and videos used in the project's pages, decks, docs and canvases join the library by themselves (source "page"): no need to add them again.`;

interface MediaTag {
  id: string;
  name: string;
  color: string;
  list_id: string;
  list: string;
}
interface MediaItem {
  id: string;
  name: string;
  kind: string;
  mime: string;
  bytes: number;
  width: number | null;
  height: number | null;
  duration: number | null;
  taken_at: string | null;
  folder_id: string | null;
  folder_path: string[];
  status: MediaTag | null;
  tags: MediaTag[];
  thumb_url: string | null;
  preview_url: string | null;
  preview_state: string;
  preview_error: string | null;
  original: { where: string; label: string | null; path: string | null; url: string | null; download_url: string | null };
  dup_of: string | null;
  /** "upload" = sent to the library; "page" = found in a page, deck, doc or canvas. */
  source?: "upload" | "page";
  used_in?: { kind: string; ref: string; title: string; link: string }[];
  created_by_name?: string | null;
  created_by_agent?: string | null;
  made_with?: { technique?: string; model?: string; prompt?: string; by?: string; context?: { name: string; value: string }[] } | null;
  file_info?: Record<string, string> | null;
  created_at: string;
  link: string;
}
interface Overview {
  total: number;
  lists: { id: string; name: string; tags: { id: string; name: string; count: number }[] }[];
  statuses: { id: string; name: string; count: number }[];
  untagged: number;
  kinds: Record<string, number>;
  sources?: { upload: number; page: number };
  storage: { previews_bytes: number; originals_here_bytes: number; originals_elsewhere: number };
}
interface Lists {
  lists: { id: string; name: string; kind: string; folder_id: string | null }[];
  tags: { id: string; list_id: string; name: string }[];
  status_list: string;
}

const size = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);
const norm = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
const where = (m: MediaItem) => {
  const o = m.original;
  if (o.where === "here") return "original here";
  if (o.where === "disk") return `original on disk "${o.label ?? "local disk"}"${o.path ? ` at ${o.path}` : ""}`;
  if (o.where === "link") return `original at ${o.url ?? o.label ?? "a link"}`;
  if (o.where === "page") return `original inside the page "${o.label ?? ""}"`;
  if (o.where === "place") return `original in storage "${o.label ?? ""}"${o.path ? ` at ${o.path}` : ""}`;
  return "original not kept";
};
const line = (m: MediaItem) =>
  [
    `- ${m.name} [${m.id}] ${m.kind}`,
    m.width && m.height ? ` ${m.width}×${m.height}` : "",
    m.duration ? ` ${Math.round(m.duration)}s` : "",
    `, ${size(m.bytes)}`,
    m.status ? `, status ${m.status.name}` : "",
    m.tags.length ? `, tags: ${m.tags.map((t) => `${t.list}/${t.name}`).join(", ")}` : ", no tags",
    m.folder_path.length ? `, in ${m.folder_path.join(" / ")}` : ", not filed",
    m.dup_of ? `, duplicate of ${m.dup_of}` : "",
    m.preview_state === "ready" ? "" : `, preview ${m.preview_state}`,
  ].join("");

const tagSpec = z.union([z.string().min(1).max(200), z.object({ list: z.string().max(200).optional(), name: z.string().min(1).max(200) })]);
const origin = z
  .object({
    kind: z.enum(["here", "disk", "link", "place"]).describe("here: kept on this server; disk: a person's drive; link: an address (Drive, Dropbox, a NAS…); place: a storage listed in the project's settings."),
    label: z.string().max(200).optional().describe('The disk or storage name, e.g. "Disque rushes 4 To" or "NAS du studio".'),
    path: z.string().max(1000).optional().describe("Where the original is in it, e.g. \"Rushes/Jour 3/A001_C003.mov\"."),
    url: z.string().max(2000).optional().describe("For link: the address of the original."),
    place_id: z.string().max(100).optional(),
  })
  .describe("Where the heavy original lives.");

const madeWith = z
  .object({
    technique: z.string().max(200).optional().describe('How it was made, in the person\'s language: "Photo", "Image générée", "Rendu 3D", "Montage".'),
    model: z.string().max(200).optional().describe("The image, video or sound model, or the render engine, with its version."),
    prompt: z.string().max(8000).optional().describe("The prompt, word for word, or what was asked. Only after the person's yes: everyone who can open the project, guests included, can read it."),
    by: z.string().max(200).optional().describe("Who made it, when it is not you or the person you act for: a photographer, a studio, another agent."),
    context: z
      .array(z.object({ name: z.string().min(1).max(80), value: z.string().max(2000) }))
      .max(30)
      .optional()
      .describe('Anything else that helps to redo or judge it: "Seed", "Référence", "Version du brief", "Droits".'),
  })
  .describe("How it was made: shown in the media's technical sheet. Only what you know for sure; leave out the rest. Your own name is recorded by itself.");

/** A folder id from a path or id; create only when asked (filing), never when reading. */
export async function mediaFolderId(library: LibraryClient, ref: string, create = false): Promise<string> {
  const tree = await library.tree();
  const byId = tree.folders.find((f) => f.id === ref);
  if (byId) return byId.id;
  const parts = ref.split("/").map((s) => s.trim()).filter(Boolean);
  let parent: string | null = null;
  let found: (typeof tree.folders)[number] | undefined;
  for (const p of parts) {
    found = tree.folders.find((f) => (f.parent_id ?? null) === parent && norm(f.title) === norm(p));
    if (!found) break;
    parent = found.id;
  }
  if (found && parent === found.id && parts.length) return found.id;
  if (!create) throw new Error(`No folder "${ref}". Call list_folders to see the projects.`);
  return (await library.createFolder(parts.join("/"))).id;
}

export function registerMediathequeTools(server: McpServer, library: LibraryClient): void {
  const api = <T>(method: string, path: string, body?: unknown) => library.core<T>(method, path, body);

  const folderId = (ref: string, create: boolean) => mediaFolderId(library, ref, create);

  /** Tag names ("Lieux/Cabane", "Cabane", or an id) to tag ids, for filters. */
  async function tagIds(names: string[], folder: string | null): Promise<string[]> {
    const lists = await api<Lists>("GET", `/mediatheque/lists${folder ? `?folder=${encodeURIComponent(folder)}` : ""}`);
    return names.map((n) => {
      const byId = lists.tags.find((t) => t.id === n);
      if (byId) return byId.id;
      const [l, t] = n.includes("/") ? [n.slice(0, n.indexOf("/")), n.slice(n.indexOf("/") + 1)] : [null, n];
      const listIds = l ? lists.lists.filter((x) => norm(x.name) === norm(l)).map((x) => x.id) : null;
      const hit = lists.tags.find((x) => norm(x.name) === norm(t) && (!listIds || listIds.includes(x.list_id)));
      if (!hit) throw new Error(`No tag "${n}". Call list_tags to see the lists.`);
      return hit.id;
    });
  }

  // Core gives short addresses (/id/media/…). Agents paste them in pages, which live on another domain: give the whole address.
  const full = (url: string | null) => (url?.startsWith("/") ? library.link(url) : url);
  const withFullAddresses = (m: MediaItem): MediaItem => ({
    ...m,
    thumb_url: full(m.thumb_url),
    preview_url: full(m.preview_url),
    original: { ...m.original, download_url: full(m.original.download_url) },
  });

  server.registerTool(
    "list_media",
    {
      title: "List media",
      description:
        "See the photos, videos and sounds of a project or folder. Without filters: a summary (cards by tag list, statuses, how many are left to sort) and the latest media. With filters (search, kind, status, tags, untagged): the matching media with their ids, tags, status and where the original is.",
      inputSchema: z.object({
        folder: z.string().max(400).optional().describe('A project path like "Le Lac" or "Le Lac/3 · Scènes", or a folder id. Leave out for the whole team.'),
        search: z.string().max(200).optional().describe("Words in the name, tags or folder."),
        kind: z.enum(["image", "video", "audio", "pdf", "other"]).optional(),
        source: z.enum(["upload", "page"]).optional().describe('"upload": sent to the library; "page": found by itself in the project\'s pages, decks, docs and canvases.'),
        status: z.array(z.string().max(100)).max(10).optional().describe('Status names, e.g. ["Selected", "Approved"] (in French: Sélection, Validé).'),
        tags: z.array(z.string().max(200)).max(10).optional().describe('Tags the media must all have, e.g. ["Lieux/Cabane", "Inès"].'),
        untagged: z.boolean().optional().describe("Only media without any tag (left to sort)."),
        sort: z.enum(["new", "old", "taken", "name"]).optional(),
        offset: z.number().int().min(0).optional(),
        limit: z.number().int().min(1).max(200).optional().describe("Default 50."),
      }),
    },
    async ({ folder, search, kind, source, status, tags, untagged, sort, offset, limit }) =>
      guard(async () => {
        const fid = folder ? await folderId(folder, false) : null;
        const filtered = !!(search || kind || source || status?.length || tags?.length || untagged);
        const p = new URLSearchParams();
        if (fid) p.set("folder", fid);
        if (search) p.set("q", search);
        if (kind) p.set("kind", kind);
        if (source) p.set("source", source);
        if (status?.length) p.set("status", (await tagIds(status, fid)).join(","));
        if (tags?.length) p.set("tags", (await tagIds(tags, fid)).join(","));
        if (untagged) p.set("untagged", "1");
        p.set("sort", sort ?? "new");
        p.set("offset", String(offset ?? 0));
        p.set("limit", String(limit ?? 50));
        const out = await api<{ items: MediaItem[]; total: number; offset: number }>("GET", `/mediatheque/items?${p}`);
        out.items = out.items.map(withFullAddresses);
        const lines: string[] = [];
        let overview: Overview | null = null;
        if (!filtered) {
          overview = await api<Overview>("GET", `/mediatheque/overview${fid ? `?folder=${encodeURIComponent(fid)}` : ""}`);
          lines.push(
            `${overview.total} media (${Object.entries(overview.kinds).map(([k, n]) => `${n} ${k}`).join(", ") || "none"}). Previews here: ${size(overview.storage.previews_bytes)}; originals here: ${size(overview.storage.originals_here_bytes)}; ${overview.storage.originals_elsewhere} originals elsewhere.`,
          );
          if (overview.sources?.page) lines.push(`Sent to the library: ${overview.sources.upload}; found in the pages: ${overview.sources.page}.`);
          for (const l of overview.lists) lines.push(`${l.name}: ${l.tags.map((t) => `${t.name} (${t.count})`).join(", ")}`);
          const st = overview.statuses.filter((s) => s.count);
          if (st.length) lines.push(`Status: ${st.map((s) => `${s.name} (${s.count})`).join(", ")}`);
          lines.push(`Left to sort (no tag): ${overview.untagged}`, "");
        }
        lines.push(`${out.total} media${filtered ? " match" : ""}, showing ${out.offset + 1}-${out.offset + out.items.length}:`);
        lines.push(...out.items.map(line));
        if (out.offset + out.items.length < out.total) lines.push(`More with offset ${out.offset + out.items.length}.`);
        lines.push(`Open in Dada Page: ${library.link(`/id/mediatheque${fid ? `?folder=${encodeURIComponent(fid)}` : ""}`)}`);
        return { content: [{ type: "text", text: lines.join("\n") }], structuredContent: { ...out, overview } };
      }),
  );

  server.registerTool(
    "read_media",
    {
      title: "Read a media",
      description: "One media: its tags, status, folder, size, date, where the original is, its technical sheet (how it was made, by whom, what the file says), and the addresses of its thumbnail and preview (open the thumbnail to look at it).",
      inputSchema: z.object({ id: z.string().min(1).max(100).describe("The media id (mit_…) from list_media.") }),
    },
    async ({ id }) =>
      guard(async () => {
        const m = withFullAddresses(await api<MediaItem>("GET", `/mediatheque/items/${encodeURIComponent(id)}`));
        const text = [
          line(m),
          m.taken_at ? `Taken: ${m.taken_at}` : "",
          `Where: preview ${m.preview_state === "ready" ? "here" : m.preview_state}${m.preview_error ? ` (${m.preview_error})` : ""}; ${where(m)}.`,
          m.thumb_url ? `Thumbnail: ${m.thumb_url}` : "",
          m.preview_url ? `Preview: ${m.preview_url}` : "",
          m.original.download_url ? `Original: ${m.original.download_url}` : "",
          m.used_in?.length ? `Used in: ${m.used_in.map((u) => `${u.title} (${u.kind}, ${library.link(u.link)})`).join("; ")}` : "",
          m.created_by_name ? `Added by: ${m.created_by_name}${m.created_by_agent ? ` with ${m.created_by_agent}` : ""}` : "",
          m.made_with && Object.keys(m.made_with).length
            ? `Made with: ${[m.made_with.technique, m.made_with.model, m.made_with.by && `by ${m.made_with.by}`, m.made_with.prompt && `prompt: ${m.made_with.prompt}`, ...(m.made_with.context ?? []).map((c) => `${c.name}: ${c.value}`)].filter(Boolean).join("; ")}`
            : "",
          m.file_info && Object.keys(m.file_info).length ? `File: ${Object.entries(m.file_info).map(([k, v]) => `${k} ${v}`).join("; ")}` : "",
          `Open: ${library.link(m.link)}`,
        ]
          .filter(Boolean)
          .join("\n");
        return { content: [{ type: "text", text }], structuredContent: { ...m } };
      }),
  );

  const one = z.object({
    file_id: z.string().max(100).optional().describe("The id from add_file, once its upload is complete."),
    url: z.string().max(2000).optional().describe("Or a public https address: the file is fetched from there."),
    name: z.string().max(200).optional().describe("The name shown, e.g. \"A001_C003.mov\". Default: the file's name."),
    tags: z.array(tagSpec).max(30).optional().describe('Tags: "Lieux/Cabane", {"list": "Personnes", "name": "Inès"}, or a name alone (found in the project\'s lists, else created in the list "Étiquettes").'),
    status: z.string().max(100).optional().describe("Draft, Reference, Selected, Approved or Delivered (Brouillon, Référence, Sélection, Validé, Livré in a French library)."),
    keep_original: z.boolean().optional().describe("Keep the full file here. Default: yes up to 200 MB when the original has no other home, else only the previews."),
    origin: origin.optional(),
    taken_at: z.string().max(40).optional().describe("When it was shot (ISO date), if the file does not say."),
    made_with: madeWith.optional(),
  });

  server.registerTool(
    "add_media",
    {
      title: "File media",
      description:
        "File photos, videos or sounds in a project's media library: up to 50 at once, each from add_file (file_id) or a public https address (url), such as the frames or the video another service rendered: the server fetches them directly. Set origin to a link with the service's name as label, so the team knows where it came from. The server makes the previews. When the original stays on a disk or another storage, set origin and keep_original false: only the previews stay here. Same folder, tags and origin for all unless an item says otherwise.",
      inputSchema: z.object({
        folder: z.string().max(400).describe('Project or folder path, e.g. "Le Lac/3 · Scènes" (created when missing), or a folder id.'),
        items: z.array(one).min(1).max(50),
        origin: origin.optional().describe("Default origin for all items."),
        tags: z.array(tagSpec).max(30).optional().describe("Tags for all items, added to each item's own."),
        made_with: madeWith.optional().describe("How they were made, for all items; an item's own lines win."),
      }),
    },
    async ({ folder, items, origin: o, tags, made_with: made }) =>
      guard(async () => {
        const fid = await folderId(folder, true);
        const done: MediaItem[] = [];
        const errors: string[] = [];
        for (const [i, it] of items.entries()) {
          try {
            let fileId = it.file_id;
            if (!fileId) {
              if (!it.url) throw new Error("give file_id or url");
              const name = it.name ?? decodeURIComponent(new URL(it.url).pathname.split("/").pop() || "media");
              fileId = (await api<{ id: string }>("POST", "/media/files", { name, url: it.url })).id;
            }
            const orig = it.origin ?? o;
            done.push(
              withFullAddresses(await api<MediaItem>("POST", "/mediatheque/items", {
                file_id: fileId,
                folder_id: fid,
                name: it.name,
                tags: [...(tags ?? []), ...(it.tags ?? [])],
                status: it.status,
                keep_original: it.keep_original ?? (orig && orig.kind !== "here" ? false : undefined),
                origin: orig,
                taken_at: it.taken_at,
                made_with: made || it.made_with ? { ...made, ...it.made_with, context: [...(made?.context ?? []), ...(it.made_with?.context ?? [])] } : undefined,
              })),
            );
          } catch (e) {
            errors.push(`item ${i + 1}${it.name ? ` (${it.name})` : ""}: ${e instanceof Error ? e.message : String(e)}`);
          }
        }
        const dups = done.filter((m) => m.dup_of);
        const text = [
          `Filed ${done.length} of ${items.length} media. Previews are being made on the server.`,
          ...done.map(line),
          dups.length ? `${dups.length} look like duplicates of media already there (same bytes).` : "",
          errors.length ? `Not filed:\n${errors.map((e) => `- ${e}`).join("\n")}` : "",
          `Open: ${library.link(`/id/mediatheque?folder=${encodeURIComponent(fid)}`)}`,
        ]
          .filter(Boolean)
          .join("\n");
        return { content: [{ type: "text", text }], structuredContent: { items: done, errors }, ...(done.length ? {} : { isError: true }) };
      }),
  );

  server.registerTool(
    "tag_media",
    {
      title: "Tag, sort or move media",
      description:
        "Change several media at once: add or remove tags, set the status, move to a folder, rename one, or complete how it was made (made_with). Use it to sort what list_media shows as left to sort. People see the changes right away.",
      inputSchema: z.object({
        ids: z.array(z.string().max(100)).min(1).max(500).describe("Media ids (mit_…)."),
        add_tags: z.array(tagSpec).max(30).optional(),
        remove_tags: z.array(z.string().max(200)).max(30).optional().describe('Tags to take off: "Lieux/Cabane", a name, or an id.'),
        status: z.string().max(100).nullable().optional().describe("New status; null clears it."),
        folder: z.string().max(400).optional().describe("Move into this folder (path or id; created when missing)."),
        name: z.string().max(200).optional().describe("New name (only with one id)."),
        origin: origin.optional().describe("Correct where the originals are."),
        made_with: madeWith.optional().describe("Complete how they were made: only the lines you give change, an empty text removes a line."),
      }),
    },
    async ({ ids, add_tags, remove_tags, status, folder, name, origin: o, made_with }) =>
      guard(async () => {
        if (name && ids.length > 1) throw new Error("Rename one media at a time.");
        const patch: Record<string, unknown> = {};
        if (add_tags?.length) patch.add_tags = add_tags;
        if (remove_tags?.length) {
          // Project lists are found from the folder of the first media.
          const first = await api<MediaItem>("GET", `/mediatheque/items/${encodeURIComponent(ids[0]!)}`);
          patch.remove_tags = await tagIds(remove_tags, first.folder_id);
        }
        if (status !== undefined) patch.status = status;
        if (folder) patch.folder_id = await folderId(folder, true);
        if (name) patch.name = name;
        if (o) patch.origin = o;
        if (made_with) patch.made_with = made_with;
        if (!Object.keys(patch).length) throw new Error("Nothing to change: give add_tags, remove_tags, status, folder, name, origin or made_with.");
        const out = await api<{ items: MediaItem[]; errors: { id: string; error: string }[] }>("POST", "/mediatheque/batch", { ids, ...patch });
        out.items = out.items.map(withFullAddresses);
        const text = [
          `Changed ${out.items.length} of ${ids.length} media.`,
          ...out.items.slice(0, 50).map(line),
          out.items.length > 50 ? `…and ${out.items.length - 50} more.` : "",
          out.errors.length ? `Not changed:\n${out.errors.map((e) => `- ${e.id}: ${e.error}`).join("\n")}` : "",
        ]
          .filter(Boolean)
          .join("\n");
        return { content: [{ type: "text", text }], structuredContent: out };
      }),
  );
}

async function guard(fn: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await fn();
  } catch (error) {
    return { isError: true, content: [{ type: "text", text: `Dada Page could not do this: ${error instanceof Error ? error.message : String(error)}` }] };
  }
}
