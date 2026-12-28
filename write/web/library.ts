import { url } from "./base.js";
import { tr } from "./lang.js";

/**
 * The shared library (projects, folders, pages, decks, documents), served by
 * core on the same site under /id. Alone, without core, the editor still
 * works: "@" then only finds this editor's own documents.
 */
const API = "/id/api/library";

export interface LibraryEntry {
  id: string;
  kind: string;
  title: string;
  path?: string[];
  url?: string;
}

/** The address that opens an entry, wherever it lives. */
export function goUrl(id: string): string {
  return `/id/library/go/${encodeURIComponent(id)}`;
}

let available: boolean | undefined;

/** True once the library answered: this editor runs inside a full install. */
export function libraryAvailable(): boolean {
  return available === true;
}

type SharePanel = { open: (what: { kind: string; ref: string; anchor?: Element }) => Promise<boolean> };
let sharePanel: Promise<SharePanel | null> | undefined;

/** Opens core's "Share" window. False when there is none here: then there is only the link to copy. */
export async function openShare(documentId: string, anchor: Element): Promise<boolean> {
  if (available === false) return false;
  sharePanel ??= new Promise((done) => {
    const script = document.createElement("script");
    script.src = "/id/share.js";
    script.onload = () => done((window as { dadaShare?: SharePanel }).dadaShare ?? null);
    script.onerror = () => {
      script.remove();
      sharePanel = undefined; // try again at the next click
      done(null);
    };
    document.head.append(script);
  });
  return (await (await sharePanel)?.open({ kind: "write", ref: documentId, anchor })) ?? false;
}

async function call<T>(path: string, init?: RequestInit): Promise<T | null> {
  if (available === false) return null;
  try {
    const r = await fetch(`${API}${path}`, {
      credentials: "same-origin",
      ...init,
      headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
    });
    if (r.status === 404 || !(r.headers.get("content-type") ?? "").includes("json")) {
      available = false; // no library on this site
      return null;
    }
    available = true;
    return r.ok ? ((await r.json()) as T) : null;
  } catch {
    return null;
  }
}

export interface MentionTarget {
  id: string;
  kind: string;
  title: string;
  href: string;
  path: string;
}

/** What this person may do with a document. */
export interface Place {
  edit: boolean;
  suggest: boolean;
  /** Invited to this document only: nothing on the screen leads to the rest of the team. */
  alone: boolean;
  download: boolean;
}
const EVERYTHING: Place = { edit: true, suggest: true, alone: false, download: true };

/** Asks core. Alone, without core, everyone does everything. The server checks each change again. */
export async function placeIn(documentId: string): Promise<Place> {
  const r = await call<{ rights: string[]; alone?: boolean; download?: boolean }>(`/rights?kind=write&ref=${encodeURIComponent(documentId)}`);
  if (!r) return available === false ? EVERYTHING : { edit: false, suggest: false, alone: false, download: false };
  return { edit: r.rights.includes("edit"), suggest: r.rights.includes("propose"), alone: r.alone === true, download: !r.alone || r.download === true };
}

/** For the "@" menu: the library when there is one, else this editor's documents. */
export async function searchTargets(q: string): Promise<MentionTarget[]> {
  const found = await call<{ results: LibraryEntry[] }>(`/search?q=${encodeURIComponent(q)}&limit=8`);
  if (found) {
    return found.results.map((e) => ({ id: e.id, kind: e.kind, title: e.title, href: goUrl(e.id), path: (e.path ?? []).join(" / ") }));
  }
  const docs: { id: string; title: string }[] = await fetch(url("/api/docs")).then((r) => r.json()).catch(() => []);
  const needle = q.toLowerCase();
  return docs
    .filter((d) => (d.title || tr("Sans titre")).toLowerCase().includes(needle))
    .slice(0, 8)
    .map((d) => ({ id: `write:${d.id}`, kind: "write", title: d.title || tr("Sans titre"), href: url(`/d/${d.id}`), path: "" }));
}

/** Registers this document in the library; returns its library id. */
export async function registerDocument(docId: string, title: string, folderId?: string): Promise<string | null> {
  const entry = await call<LibraryEntry>("/items", {
    method: "POST",
    body: JSON.stringify({
      kind: "write",
      ref: docId,
      title: title || tr("Sans titre"),
      url: `${location.origin}${url(`/d/${docId}`)}`,
      ...(folderId ? { folder_id: folderId } : {}),
    }),
  });
  return entry?.id ?? null;
}

/** Replaces what this document links to. */
export async function saveLinks(itemId: string, to: string[]): Promise<void> {
  await call("/links", { method: "PUT", body: JSON.stringify({ from: itemId, to }) });
}

/** What links to this document. */
export async function backlinks(itemId: string): Promise<LibraryEntry[] | null> {
  const r = await call<{ links: LibraryEntry[] }>(`/links?to=${encodeURIComponent(itemId)}`);
  return r?.links ?? null;
}
