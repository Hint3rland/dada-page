/**
 * Who may use the editor.
 *
 * Alone (no CORE_URL), everyone who reaches the server may: fine on a laptop.
 * In a full install, CORE_URL points at core and only signed-in members may
 * open or edit documents: their session cookie is checked with core.
 */
export class Access {
  private cache = new Map<string, { ok: boolean; until: number }>();

  constructor(private readonly coreUrl: string | null) {}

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
   * The documents this person may see in core's library, with the project each one sits in.
   * null when it cannot be known (no core, or core does not answer): in a full install, show nothing then.
   */
  async visibleDocs(cookie: string | undefined | null): Promise<Map<string, DocPlace> | null> {
    if (!this.coreUrl || !cookie) return null;
    return this.readTree({ cookie });
  }

  /** The same for an agent: the documents the person it works for may see. */
  async visibleDocsFor(user: string | undefined, internalSecret: string | null): Promise<Map<string, DocPlace> | null> {
    if (!this.coreUrl || !user || !internalSecret) return null;
    return this.readTree({ "x-dada-user": user, "x-dada-internal-secret": internalSecret });
  }

  private async readTree(headers: Record<string, string>): Promise<Map<string, DocPlace> | null> {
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
