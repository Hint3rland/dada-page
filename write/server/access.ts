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
}
