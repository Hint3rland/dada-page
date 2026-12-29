/**
 * Talks to the Dada Page library (core, /id/api/library): projects, folders, and where each
 * page, deck or document is filed. Acts as the signed-in person (their bearer token), or, on a
 * private network, with the internal secret on behalf of the person (x-dada-user).
 */

export interface LibraryEntry {
  id: string;
  kind: "project" | "folder" | "page" | "deck" | "write" | "sheet";
  title: string;
  path: string[];
  folder_id: string | null;
  url: string;
  parent_id?: string | null;
  restricted?: boolean;
  ref?: string;
  /** Photos and videos sent right to the folder. */
  media?: number;
}

export interface LibraryAuth {
  /** The person's token from Claude or ChatGPT (sign-in on). */
  personToken?: string;
  /** Shared secret between Dada services. */
  internalSecret?: string;
  /** Email or id of the person, with the internal secret. */
  user?: string;
}

export class LibraryClient {
  private readonly root: string;
  private readonly base: string;

  private readonly publicRoot: string;

  /** publicUrl: core's address for people (links), when baseUrl is an internal one like http://core:4000/id. */
  constructor(
    baseUrl: string,
    private readonly auth: LibraryAuth,
    publicUrl?: string,
  ) {
    this.root = `${baseUrl.replace(/\/+$/, "")}/api`;
    this.base = `${this.root}/library`;
    this.publicRoot = (publicUrl ?? baseUrl).replace(/\/+$/, "").replace(/\/id$/, "");
  }

  /** Any core API under /id/api (projects, tasks, proposals). */
  core<T>(method: string, path: string, body?: unknown): Promise<T> {
    return this.call(method, path, body, this.root);
  }
  /** An absolute link to a core page, e.g. /id/proposals/<id>. */
  link(path: string): string {
    return `${this.publicRoot}${path}`;
  }

  /** Saves a version in the team's git history, signed by the person and the agent acting for them. */
  recordVersion(input: { kind: "page" | "deck" | "write" | "sheet"; ref: string; title: string; content: string; file?: string }): Promise<{ version: { sha: string } | null }> {
    return this.call("POST", "/versions", input, this.root);
  }

  /** Living pages (core, /id/api/live): a page's shared data and the questions it sent to the agent. */
  live<T>(method: string, path: string, body?: unknown): Promise<T> {
    return this.call<T>(method, path, body, `${this.root}/live`);
  }

  /** The person's role where something would be published (a folder path or id; empty: outside any project). */
  roleAt(folder?: string | null): Promise<{ role: string | null; can: { view: boolean; comment: boolean; edit: boolean; manage: boolean } }> {
    return this.call("GET", `/role?folder=${encodeURIComponent(folder ?? "")}`);
  }
  tree(): Promise<{ folders: LibraryEntry[]; items: LibraryEntry[] }> {
    return this.call("GET", "/tree");
  }
  search(query: string, limit = 20): Promise<{ results: LibraryEntry[] }> {
    return this.call("GET", `/search?q=${encodeURIComponent(query)}&limit=${limit}`);
  }
  createFolder(path: string): Promise<LibraryEntry> {
    return this.call("POST", "/folders", { path });
  }
  /** Records (or updates) a page, deck or document; `folder` is a path or id, null for "outside any project". */
  fileItem(input: { kind: "page" | "deck" | "write" | "sheet" | "board"; ref: string; title: string; url?: string; folder?: string | null }): Promise<LibraryEntry> {
    return this.call("POST", "/items", input);
  }
  moveItem(id: string, folder: string | null): Promise<LibraryEntry> {
    return this.call("PATCH", `/items/${encodeURIComponent(id)}`, { folder });
  }
  moveFolder(id: string, parent: string | null): Promise<LibraryEntry> {
    return this.call("PATCH", `/folders/${encodeURIComponent(id)}`, { parent });
  }
  /** The card cover of a page, deck, document, sheet, canvas or folder (by its ref or folder id). */
  setCover(ref: string, cover: { image?: string; url?: string }): Promise<{ url: string | null }> {
    return this.call("PUT", `/covers/${encodeURIComponent(ref)}`, { kind: "image", source: "chosen", ...cover });
  }
  resetCover(ref: string): Promise<{ ok: boolean }> {
    return this.call("DELETE", `/covers/${encodeURIComponent(ref)}`, {});
  }
  setLinks(from: string, to: string[]): Promise<{ to: string[] }> {
    return this.call("PUT", "/links", { from, to });
  }
  /** Makes a folder a set (pages tied by a floating tab bar). An empty list turns it off. */
  saveSet(folderId: string, tabs: { item_id: string; label?: string }[]): Promise<{ set: SetShape | null }> {
    return this.call("PUT", `/folders/${encodeURIComponent(folderId)}/set`, { tabs });
  }
  /** Adds one tab to a set (a page alone in its folder becomes a set). */
  addTab(folderId: string, itemId: string): Promise<{ set: SetShape | null }> {
    return this.call("POST", `/folders/${encodeURIComponent(folderId)}/set/tabs`, { item_id: itemId });
  }
  /** Detaches one tab from a set; the page stays in its folder. */
  removeTab(folderId: string, itemId: string): Promise<{ set: SetShape | null }> {
    return this.call("DELETE", `/folders/${encodeURIComponent(folderId)}/set/tabs/${encodeURIComponent(itemId)}`, {});
  }
  /** The set made from a folder, or null. */
  getSet(folderId: string): Promise<{ set: SetShape | null }> {
    return this.call("GET", `/folders/${encodeURIComponent(folderId)}/set`);
  }
  /** Opens a tab on the screens of the person the agent works for. screens: how many tab bars got it. */
  openTab(folderId: string, itemId: string): Promise<{ ok: boolean; screens: number }> {
    return this.call("POST", `/folders/${encodeURIComponent(folderId)}/set/open`, { item_id: itemId });
  }
  backlinks(id: string): Promise<{ links: LibraryEntry[] }> {
    return this.call("GET", `/links?to=${encodeURIComponent(id)}`);
  }

  /** A raw answer from core (a file to download), as the same person. path starts after /id, e.g. /export/<id>/docx. */
  raw(path: string, signal?: AbortSignal): Promise<globalThis.Response> {
    const headers: Record<string, string> = {};
    if (this.auth.personToken) headers.authorization = `Bearer ${this.auth.personToken}`;
    else if (this.auth.internalSecret) {
      headers["x-dada-internal-secret"] = this.auth.internalSecret;
      if (this.auth.user) headers["x-dada-user"] = this.auth.user;
    }
    return fetch(`${this.root.replace(/\/api$/, "")}${path}`, { headers, signal, redirect: "manual" });
  }

  /** Like core(), but gives back the status and the body even when the answer is an error (rule checks use 409 and 422). */
  async coreWithStatus<T>(method: string, path: string, body?: unknown): Promise<{ status: number; data: T & { error?: string } }> {
    const res = await this.send(method, path, body, this.root);
    return { status: res.status, data: (await res.json().catch(() => ({}))) as T & { error?: string } };
  }

  private send(method: string, path: string, body: unknown, base: string): Promise<globalThis.Response> {
    const headers: Record<string, string> = { accept: "application/json" };
    if (body !== undefined) headers["content-type"] = "application/json";
    if (this.auth.personToken) headers.authorization = `Bearer ${this.auth.personToken}`;
    else if (this.auth.internalSecret) {
      headers["x-dada-internal-secret"] = this.auth.internalSecret;
      if (this.auth.user) headers["x-dada-user"] = this.auth.user;
    }
    return fetch(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  }

  private async call<T>(method: string, path: string, body?: unknown, base = this.base): Promise<T> {
    const res = await this.send(method, path, body, base);
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) throw new Error(data.error ?? `Library error ${res.status}`);
    return data as T;
  }
}

/** The tree as indented text, for an agent to read. */
export function treeText(tree: { folders: LibraryEntry[]; items: LibraryEntry[] }, withItems = true): string {
  const lines: string[] = [];
  const walk = (parent: string | null, depth: number) => {
    for (const f of tree.folders.filter((x) => (x.parent_id ?? null) === parent)) {
      lines.push(`${"  ".repeat(depth)}- ${f.kind === "project" ? "Project" : "Folder"} "${f.title}"${f.restricted ? " (restricted)" : ""}${(f as { set?: boolean }).set ? " (set: its pages share a tab bar)" : ""}${f.media ? ` (${f.media} photo${f.media > 1 ? "s" : ""} or video${f.media > 1 ? "s" : ""}: list_media)` : ""} [id ${f.id}]`);
      if (withItems) for (const i of tree.items.filter((x) => x.folder_id === f.id)) lines.push(`${"  ".repeat(depth + 1)}· ${i.kind} "${i.title}" [item_id ${i.id}${i.ref ? `, ref ${i.ref}` : ""}]`);
      walk(f.id, depth + 1);
    }
  };
  walk(null, 0);
  const loose = tree.items.filter((x) => !x.folder_id);
  if (withItems && loose.length) {
    lines.push("- Outside any project:");
    for (const i of loose) lines.push(`  · ${i.kind} "${i.title}" [item_id ${i.id}${i.ref ? `, ref ${i.ref}` : ""}]`);
  }
  return lines.join("\n") || "No projects yet.";
}

export interface SetShape {
  folder: { id: string; title: string };
  tabs: { item_id: string; label: string; kind: string; url?: string }[];
}
