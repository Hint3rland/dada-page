/**
 * Who may use the editor.
 *
 * Alone (no CORE_URL), everyone who reaches the server may: fine on a laptop.
 * In a full install, CORE_URL points at core and only signed-in members may
 * open or edit documents: their session cookie is checked with core, then their
 * rights on each document (its project, their role there).
 */
/** What Write checks, among the rights of a project role (core's project-access.ts). */
export type Right = "view" | "comment" | "propose" | "edit";
const ALL: Right[] = ["view", "comment", "propose", "edit"];

/** A person in the browser (their session cookie), or the person an agent works for. */
export type Caller = { cookie: string | null | undefined } | { user: string | undefined };

export class Access {
  private cache = new Map<string, { ok: boolean; until: number }>();
  private known = new Map<string, { rights: Set<Right>; until: number }>();

  constructor(
    private readonly coreUrl: string | null,
    private readonly internalSecret: string | null = null,
  ) {}

  get required(): boolean {
    return this.coreUrl !== null;
  }

  async allowed(cookie: string | undefined | null): Promise<boolean> {
    if (!this.coreUrl) return true;
    if (!cookie) return false;
    const hit = this.cache.get(cookie);
    if (hit && hit.until > Date.now()) return hit.ok;
    let ok = false;
    try {
      const r = await fetch(`${this.coreUrl}/id/api/library/search?limit=1&q=`, { headers: { cookie } });
      ok = r.ok;
    } catch (e) {
      console.error("Cannot reach core to check the session:", (e as Error).message);
    }
    this.cache.set(cookie, { ok, until: Date.now() + (ok ? 60_000 : 5_000) });
    if (this.cache.size > 5000) this.cache.clear();
    return ok;
  }

  /**
   * What this caller may do with a document, asked to core's library. Nothing when core refuses or does not
   * answer: a document never opens by default. Kept a few seconds, as a screen asks several times.
   */
  async rights(caller: Caller, id: string): Promise<Set<Right>> {
    if (!this.coreUrl) return new Set(ALL);
    const headers = this.headersOf(caller);
    if (!headers) return new Set();
    const key = JSON.stringify([caller, id]);
    const hit = this.known.get(key);
    if (hit && hit.until > Date.now()) return hit.rights;
    const r = await fetch(`${this.coreUrl}/id/api/library/rights?kind=write&ref=${encodeURIComponent(id)}`, { headers });
    if (r.status === 401) return new Set();
    if (!r.ok) throw new Error(`core answered ${r.status} when asked for the rights on a document`);
    const given = ((await r.json()) as { rights?: string[] }).rights ?? [];
    const rights = new Set(ALL.filter((x) => given.includes(x)));
    if (this.known.size > 5000) this.known.clear();
    this.known.set(key, { rights, until: Date.now() + 5_000 });
    return rights;
  }

  /** Whether they may do this. Core unreachable counts as no. */
  async may(caller: Caller, id: string, right: Right): Promise<boolean> {
    try {
      return (await this.rights(caller, id)).has(right);
    } catch (e) {
      console.error("Cannot check the rights on a document:", (e as Error).message);
      return false;
    }
  }

  /**
   * Files a new document in the library as the person who makes it, before anyone opens it: core refuses when
   * they may not add one there. Returns core's status (200 when alone).
   */
  async file(cookie: string | undefined, doc: { id: string; title: string; url: string; folderId?: string }): Promise<number> {
    if (!this.coreUrl) return 200;
    const r = await fetch(`${this.coreUrl}/id/api/library/items`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: cookie ?? "" },
      body: JSON.stringify({ kind: "write", ref: doc.id, title: doc.title || "Sans titre", url: doc.url, ...(doc.folderId ? { folder_id: doc.folderId } : {}) }),
    });
    return r.status;
  }

  private headersOf(caller: Caller): Record<string, string> | null {
    if ("cookie" in caller) return caller.cookie ? { cookie: caller.cookie } : null;
    return caller.user && this.internalSecret ? { "x-dada-user": caller.user, "x-dada-internal-secret": this.internalSecret } : null;
  }

  /**
   * The documents this person may see in core's library, with the project each one sits in.
   * null when it cannot be known (no core, or core does not answer): in a full install, show nothing then.
   */
  async visibleDocs(caller: Caller): Promise<Map<string, DocPlace> | null> {
    const headers = this.headersOf(caller);
    if (!this.coreUrl || !headers) return null;
    try {
      const r = await fetch(`${this.coreUrl}/id/api/library/tree`, { headers });
      if (!r.ok) return null;
      return docPlaces((await r.json()) as LibraryTree);
    } catch (e) {
      console.error("Cannot read the library:", (e as Error).message);
      return null;
    }
  }
}

/** Where a document sits: its folder and the project above it (null outside any project). */
export interface DocPlace {
  folderId: string | null;
  projectId: string | null;
}

export interface LibraryTree {
  folders?: { id: string; parent_id: string | null }[];
  items?: { kind: string; ref: string; folder_id: string | null }[];
}

/** The documents in a library tree, by document id, with their project. */
export function docPlaces(tree: LibraryTree): Map<string, DocPlace> {
  const parent = new Map((tree.folders ?? []).map((f) => [f.id, f.parent_id]));
  const projectOf = (id: string | null): string | null => {
    let cur = id;
    for (let i = 0; cur && i < 50; i++) {
      const up = parent.get(cur);
      if (up === undefined) return null; // a folder this person cannot see
      if (!up) return cur;
      cur = up;
    }
    return null;
  };
  const out = new Map<string, DocPlace>();
  for (const it of tree.items ?? []) {
    if (it.kind !== "write") continue;
    out.set(it.ref, { folderId: it.folder_id, projectId: projectOf(it.folder_id) });
  }
  return out;
}
