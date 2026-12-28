import type { Config } from "./config.ts";
import type { Role, Store } from "./db.ts";

/**
 * Keeps artifact-server's member list in step with core.
 *
 * artifact-server only lets in people an administrator admitted, and only from a person's browser session.
 * So core signs the owner in to artifact-server through core's own sign-in (a one-time service ticket stands
 * in for the password), makes the change with that session, and signs out again. Nobody copies a key.
 */


export interface ServiceTickets {
  issue(userId: string): string;
}

class CookieJar {
  private cookies = new Map<string, string>();
  store(res: Response): void {
    for (const line of res.headers.getSetCookie()) {
      const [pair] = line.split(";");
      const eq = pair!.indexOf("=");
      const name = pair!.slice(0, eq).trim();
      const value = pair!.slice(eq + 1).trim();
      if (/max-age=0|expires=thu, 01 jan 1970/i.test(line) || value === "") this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }
  get(name: string): string | undefined {
    return this.cookies.get(name);
  }
  header(): string {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
  }
}

export class ArtifactServerBridge {
  constructor(
    private readonly config: Config,
    private readonly store: Store,
    private readonly tickets: ServiceTickets,
  ) {}

  /** Same origin as the public app; only the network route may differ (see ARTIFACT_SERVER_INTERNAL_URL). */
  private url(path: string): string {
    return `${this.config.artifactServerUrl}${path}`;
  }

  private rewrite(location: string): string {
    // Redirects name the public origin; follow them on the internal route.
    if (location.startsWith(this.config.publicUrl)) return this.config.artifactServerUrl + location.slice(this.config.publicUrl.length);
    if (location.startsWith("/")) return this.config.artifactServerUrl + location;
    return location;
  }

  /** Signs the owner in to artifact-server and returns a browser session (cookies). */
  private async ownerSession(ownerId: string): Promise<CookieJar> {
    const jar = new CookieJar();
    const ticket = this.tickets.issue(ownerId);
    let next = this.url("/auth/login?returnTo=%2Fapi%2Fv1%2Fsession");
    for (let hop = 0; hop < 10; hop++) {
      const res = await fetch(next, {
        redirect: "manual",
        headers: { cookie: jar.header(), "x-dada-service-ticket": ticket, "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" },
      });
      jar.store(res);
      const location = res.headers.get("location");
      if (res.status >= 300 && res.status < 400 && location) {
        next = this.rewrite(new URL(location, next).toString());
        continue;
      }
      if (!res.ok) throw new Error(`artifact-server sign-in failed at ${new URL(next).pathname}: ${res.status} ${(await res.text()).slice(0, 300)}`);
      return jar;
    }
    throw new Error("artifact-server sign-in: too many redirects");
  }

  /**
   * Runs admin calls with a fresh owner session. artifact-server only accepts member management from a
   * person's interactive session (never from an API key), so core signs the owner in for the call, then out.
   */
  /**
   * Self-hosted: one library for the install. Hosted: each team gets its own library; until it is
   * provisioned (library_origin set), there is nothing to keep in step.
   */
  enabledFor(workspaceId: string): boolean {
    if (this.config.mode === "selfhost") return true;
    return Boolean(this.store.workspace(workspaceId)?.library_origin);
  }

  private async asOwner<T>(workspaceId: string, fn: (call: (path: string, init?: RequestInit) => Promise<Response>) => Promise<T>): Promise<T> {
    const workspace = this.store.workspace(workspaceId);
    const owner = workspace && this.store.members(workspace.id).find((m) => m.role === "owner" && m.status === "active");
    if (!owner) throw new Error("No owner yet: finish setup first.");
    const jar = await this.ownerSession(owner.user_id);
    const csrf = jar.get("__Host-artifact_csrf") ?? jar.get("artifact_csrf");
    if (!csrf) throw new Error("artifact-server gave no CSRF token");
    const headers = {
      cookie: jar.header(),
      "content-type": "application/json",
      origin: this.config.publicUrl,
      "sec-fetch-site": "same-origin",
      "sec-fetch-mode": "cors",
      "x-csrf-token": csrf,
    };
    const call = (path: string, init: RequestInit = {}) => fetch(this.url(path), { ...init, headers: { ...headers, ...(init.headers ?? {}) } });
    try {
      return await fn(call);
    } finally {
      await call("/api/v1/session/logout", { method: "POST" }).catch(() => {});
    }
  }

  private static async members(call: (path: string, init?: RequestInit) => Promise<Response>) {
    const res = await call("/api/v1/members");
    if (!res.ok) throw new Error(`artifact-server members: ${res.status} ${await res.text()}`);
    return ((await res.json()) as { members: { id: string; email: string; status?: string; role?: string }[] }).members;
  }

  async listMembers(workspaceId: string) {
    return this.asOwner(workspaceId, (call) => ArtifactServerBridge.members(call));
  }

  /** Lets a person into the library (or back in after being disabled), and keeps their place there in step with the team's. */
  async admit(workspaceId: string, email: string, displayName: string, role: Role): Promise<void> {
    if (!this.enabledFor(workspaceId)) return;
    await this.asOwner(workspaceId, async (call) => {
      const existing = (await ArtifactServerBridge.members(call)).find((m) => m.email.toLowerCase() === email.toLowerCase());
      const place = role === "owner" || role === "admin" ? "administrator" : "member";
      if (existing) {
        if (existing.role && existing.role !== place) {
          const res = await call(`/api/v1/members/${encodeURIComponent(existing.id)}/role`, { method: "POST", body: JSON.stringify({ role: place }) });
          if (!res.ok) throw new Error(`artifact-server role: ${res.status} ${await res.text()}`);
        }
        if (existing.status && existing.status !== "active") {
          const res = await call(`/api/v1/members/${encodeURIComponent(existing.id)}/activate`, { method: "POST" });
          if (!res.ok) throw new Error(`artifact-server activate: ${res.status} ${await res.text()}`);
        }
        return;
      }
      const res = await call("/api/v1/members", {
        method: "POST",
        body: JSON.stringify({ email, displayName, role: place }),
      });
      if (!res.ok) throw new Error(`artifact-server admit: ${res.status} ${await res.text()}`);
    });
  }

  async deactivate(workspaceId: string, email: string): Promise<void> {
    if (!this.enabledFor(workspaceId)) return;
    await this.asOwner(workspaceId, async (call) => {
      const existing = (await ArtifactServerBridge.members(call)).find((m) => m.email.toLowerCase() === email.toLowerCase());
      if (!existing || (existing.status && existing.status !== "active")) return;
      const res = await call(`/api/v1/members/${encodeURIComponent(existing.id)}/deactivate`, { method: "POST" });
      if (!res.ok) throw new Error(`artifact-server deactivate: ${res.status} ${await res.text()}`);
    });
  }
}
