import fs from "node:fs";
import path from "node:path";
import express from "express";
import type { PageContext } from "./app.ts";
import type { User } from "./db.ts";
import { errorBox, esc, page } from "./views.ts";

/**
 * Updates for self-hosted installs.
 *
 * - Every release is a Git tag (v1.2.3) with published images and release notes on GitHub.
 * - Core asks GitHub for the latest release a few times a day and shows owners and admins a banner.
 * - Core cannot run Docker (it has no access to it, on purpose). The host script deploy/selfhost/update.sh
 *   does the update: backup, pull the new images, restart, check health, roll back if it fails.
 *   It runs every few minutes from cron and talks to core through files in core's data volume:
 *     update/heartbeat     written by update.sh: the script is installed and running
 *     update/request.json  written by core when an admin presses "Mettre à jour"
 *     update/status.json   written by update.sh: running, done or failed, with a message
 *     update/auto          "on" or "off": nightly automatic updates, set from the admin page
 */

export interface Release {
  version: string;
  name: string;
  notes: string;
  url: string;
  publishedAt: string;
}

export interface UpdateStatus {
  state: "running" | "done" | "failed";
  version?: string;
  from?: string;
  at?: string;
  message?: string;
}

/** Compares v1.2.3-style versions. Returns >0 when a is newer. Unparseable versions compare as equal. */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) => /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(v.trim());
  const x = parse(a);
  const y = parse(b);
  if (!x || !y) return 0;
  for (let i = 1; i <= 3; i++) {
    const d = Number(x[i]) - Number(y[i]);
    if (d !== 0) return d;
  }
  // 1.2.3 is newer than 1.2.3-rc.1
  if (!x[4] && y[4]) return 1;
  if (x[4] && !y[4]) return -1;
  return (x[4] ?? "").localeCompare(y[4] ?? "");
}

export function isRelease(version: string): boolean {
  return /^v?\d+\.\d+\.\d+$/.test(version.trim());
}

export interface UpdatesOptions {
  /** The version this install runs (baked into the image at release time; "dev" when built from source). */
  current: string;
  /** owner/name of the GitHub repository that publishes releases, or null to never check. */
  repo: string | null;
  /** Folder shared with update.sh (inside core's data volume), or null (tests, in-memory). */
  dir: string | null;
  /** Default for nightly updates when nobody chose yet. */
  autoDefault?: boolean;
  fetch?: typeof fetch;
  apiBase?: string;
}

/** A banner and an admin page for new versions. One per core process. */
export class Updates {
  readonly current: string;
  readonly repo: string | null;
  readonly dir: string | null;
  latest: Release | null = null;
  checkedAt: Date | null = null;
  lastError: string | null = null;
  private autoDefault: boolean;
  private fetchImpl: typeof fetch;
  private apiBase: string;
  private timer: NodeJS.Timeout | null = null;

  constructor(opts: UpdatesOptions) {
    this.current = opts.current.trim() || "dev";
    this.repo = opts.repo;
    this.dir = opts.dir;
    this.autoDefault = opts.autoDefault ?? false;
    this.fetchImpl = opts.fetch ?? fetch;
    this.apiBase = (opts.apiBase ?? "https://api.github.com").replace(/\/$/, "");
    if (this.dir) fs.mkdirSync(this.dir, { recursive: true });
  }

  static fromEnv(env: NodeJS.ProcessEnv, dataDir: string): Updates {
    const off = (env.DADA_UPDATE_CHECK ?? "").trim().toLowerCase() === "off";
    return new Updates({
      current: env.DADA_VERSION ?? "dev",
      // The compose file passes an empty value when nothing is set: same as not set.
      repo: off ? null : (env.DADA_UPDATE_REPO ?? "").trim() || "Hint3rland/dada-page",
      dir: dataDir === ":memory:" ? null : path.join(dataDir, "update"),
      autoDefault: (env.DADA_AUTO_UPDATE ?? "").trim().toLowerCase() === "on",
    });
  }

  /** Check now, then every 6 hours. Never keeps the process alive. */
  start(): void {
    if (!this.repo || this.timer) return;
    void this.check();
    this.timer = setInterval(() => void this.check(), 6 * 3600_000);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Asks GitHub for the latest release (drafts and pre-releases are left out by GitHub). */
  async check(): Promise<Release | null> {
    if (!this.repo) return null;
    try {
      const res = await this.fetchImpl(`${this.apiBase}/repos/${this.repo}/releases/latest`, {
        headers: { accept: "application/vnd.github+json", "user-agent": "dada-pages-update-check" },
        signal: AbortSignal.timeout(10_000),
      });
      if (res.status === 404) {
        // No release yet (or the repository is not public yet).
        this.latest = null;
        this.lastError = null;
      } else if (!res.ok) {
        throw new Error(`GitHub answered ${res.status}`);
      } else {
        const r = (await res.json()) as { tag_name?: string; name?: string; body?: string; html_url?: string; published_at?: string };
        if (r.tag_name && isRelease(r.tag_name)) {
          this.latest = {
            version: r.tag_name,
            name: r.name || r.tag_name,
            notes: r.body ?? "",
            url: r.html_url ?? "",
            publishedAt: r.published_at ?? "",
          };
        }
        this.lastError = null;
      }
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error);
    }
    this.checkedAt = new Date();
    return this.latest;
  }

  /** A newer release exists and this install runs a released version. */
  available(): Release | null {
    if (!this.latest || !isRelease(this.current)) return null;
    return compareVersions(this.latest.version, this.current) > 0 ? this.latest : null;
  }

  private read(name: string): string | null {
    if (!this.dir) return null;
    try {
      return fs.readFileSync(path.join(this.dir, name), "utf8");
    } catch {
      return null;
    }
  }

  private write(name: string, content: string): void {
    if (!this.dir) throw new Error("Pas de dossier de mise à jour.");
    const file = path.join(this.dir, name);
    fs.writeFileSync(`${file}.tmp`, content, { mode: 0o644 });
    fs.renameSync(`${file}.tmp`, file);
  }

  /** update.sh writes a heartbeat each time cron runs it. Seen in the last 15 minutes = button works. */
  updaterOnline(now = Date.now()): boolean {
    const beat = Number((this.read("heartbeat") ?? "").trim());
    return Number.isFinite(beat) && beat > 0 && now - beat * 1000 < 15 * 60_000;
  }

  status(): UpdateStatus | null {
    const raw = this.read("status.json");
    if (!raw) return null;
    try {
      return JSON.parse(raw) as UpdateStatus;
    } catch {
      return null;
    }
  }

  pendingRequest(): { version: string } | null {
    const raw = this.read("request.json");
    if (!raw) return null;
    try {
      return JSON.parse(raw) as { version: string };
    } catch {
      return null;
    }
  }

  requestUpdate(version: string, by: string): void {
    this.write("request.json", JSON.stringify({ version, by, at: new Date().toISOString() }) + "\n");
  }

  auto(): boolean {
    const v = (this.read("auto") ?? "").trim();
    return v ? v === "on" : this.autoDefault;
  }

  setAuto(on: boolean): void {
    this.write("auto", on ? "on\n" : "off\n");
  }
}

/** Release notes are short Markdown: headings, bullet lists, paragraphs, **bold**, `code` and links. */
export function renderNotes(markdown: string): string {
  const inline = (s: string) =>
    esc(s)
      .replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\[([^\]]+)\]\((https:\/\/[^)\s]+)\)/g, '<a href="$2" rel="noopener" target="_blank">$1</a>');
  const out: string[] = [];
  let list = false;
  for (const line of markdown.replace(/\r/g, "").split("\n")) {
    const item = /^\s*[-*]\s+(.*)$/.exec(line);
    if (item) {
      if (!list) out.push("<ul>");
      list = true;
      out.push(`<li>${inline(item[1]!)}</li>`);
      continue;
    }
    if (list) out.push("</ul>");
    list = false;
    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    if (heading) out.push(`<h3>${inline(heading[1]!)}</h3>`);
    else if (line.trim()) out.push(`<p>${inline(line)}</p>`);
  }
  if (list) out.push("</ul>");
  return out.join("\n");
}

/** The banner on the home page, for owners and admins. Empty when there is nothing new. */
export function updateBanner(updates: Updates): string {
  const status = updates.status();
  if (status?.state === "running") {
    return `<div class="note">Mise à jour vers ${esc(status.version ?? "")} en cours. <a href="/id/updates">Suivre</a></div>`;
  }
  const next = updates.available();
  if (!next) return "";
  return `<div class="note"><b>Nouvelle version disponible : ${esc(next.version)}</b> (tu as ${esc(updates.current)}). <a href="/id/updates">Voir les nouveautés et mettre à jour</a></div>`;
}

const when = (iso: string | undefined) => {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString("fr-FR", { dateStyle: "long", timeStyle: "short" });
};

/** `hosted`: an organisation of the hosted offer, updated by its host. Its people have nothing to install. */
export function updateRoutes(ctx: PageContext & { currentUser: (req: express.Request) => User | null }, updates: Updates, hosted = false): express.Router {
  const { form, sameOrigin, requireUser, currentWorkspace } = ctx;
  const router = express.Router();

  const admin = (req: express.Request, res: express.Response) => {
    const user = requireUser(req, res);
    if (!user) return null;
    const { role } = currentWorkspace(req, user)!;
    if (role !== "owner" && role !== "admin") {
      res.status(403).send("Réservé aux propriétaires et admins.");
      return null;
    }
    return user;
  };

  const render = (user: { name: string }, msg: { error?: string; ok?: string } = {}) => {
    const next = updates.available();
    const status = updates.status();
    const pending = updates.pendingRequest();
    const online = updates.updaterOnline();
    const auto = updates.auto();

    const version = isRelease(updates.current)
      ? `<p class="lead">Version installée : <b>${esc(updates.current)}</b></p>`
      : `<p class="lead">Version installée : <b>${esc(updates.current)}</b> (construite depuis le code source : pas de mise à jour automatique)</p>`;

    let statusBox = "";
    if (status?.state === "running") statusBox = `<div class="note">Mise à jour vers ${esc(status.version ?? "")} en cours… Une sauvegarde a été faite avant. Recharge la page dans une minute.</div>`;
    else if (status?.state === "failed")
      statusBox = `<div class="error">La dernière mise à jour${status.version ? ` vers ${esc(status.version)}` : ""} a échoué (${esc(when(status.at))}). L'ancienne version a été remise en route. ${esc(status.message ?? "")}</div>`;
    else if (status?.state === "done" && status.version === updates.current)
      statusBox = `<div class="ok">Mise à jour vers ${esc(status.version)} terminée (${esc(when(status.at))}).</div>`;

    let body: string;
    if (next) {
      const action = pending
        ? `<div class="note">Mise à jour demandée. Elle démarre dans les prochaines minutes.</div>`
        : online
          ? `<form method="post" action="/id/updates/run"><input type="hidden" name="version" value="${esc(next.version)}"><button class="btn primary inline">Mettre à jour maintenant</button></form>
<p class="small" style="text-align:left">Une sauvegarde complète est faite avant. Le site est indisponible environ une minute. Si quelque chose ne démarre pas, l'ancienne version est remise en route toute seule.</p>`
          : `<p>Pour mettre à jour, lance sur le serveur, dans le dossier <code>deploy/selfhost</code> :</p><p><code>./update.sh</code></p>
<p class="small" style="text-align:left">Pour avoir le bouton « Mettre à jour maintenant » ici et la mise à jour automatique, lance une fois <code>./update.sh --install-cron</code>.</p>`;
      body = `<h2>${esc(next.name)}</h2><p class="small" style="text-align:left">Publiée le ${esc(when(next.publishedAt))}${next.url ? ` · <a href="${esc(next.url)}" rel="noopener" target="_blank">Voir sur GitHub</a>` : ""}</p>
<div class="notes">${renderNotes(next.notes) || "<p>Pas de notes de version.</p>"}</div>
${action}`;
    } else if (!updates.repo) {
      body = `<p>La recherche de nouvelles versions est désactivée sur ce serveur (<code>DADA_UPDATE_CHECK=off</code>).</p>`;
    } else {
      body = `<p>Tu as la dernière version.${updates.checkedAt ? ` Vérifié le ${esc(when(updates.checkedAt.toISOString()))}.` : ""}</p>${
        updates.lastError ? `<p class="small" style="text-align:left">Dernière vérification impossible : ${esc(updates.lastError)}</p>` : ""
      }`;
    }

    const autoBox = `<h2>Mise à jour automatique</h2>
<p>Chaque nuit vers 4 h, le serveur installe la dernière version s'il y en a une, avec une sauvegarde avant.</p>
${
  online
    ? `<form method="post" action="/id/updates/auto"><input type="hidden" name="auto" value="${auto ? "off" : "on"}"><button class="btn inline${auto ? "" : " primary"}">${auto ? "Désactiver" : "Activer"} la mise à jour automatique</button></form>
<p class="small" style="text-align:left">État : ${auto ? "activée" : "désactivée"}.</p>`
    : `<p class="small" style="text-align:left">Disponible une fois <code>./update.sh --install-cron</code> lancé sur le serveur.</p>`
}`;

    return page({
      title: "Mises à jour",
      user,
      body: `<h1>Mises à jour</h1>${version}${msg.ok ? `<div class="ok">${esc(msg.ok)}</div>` : ""}${errorBox(msg.error)}${statusBox}${body}${autoBox}`,
    });
  };

  // The interface shows a button at the bottom of its menu when there is a release to install. Owners and admins only.
  router.get("/id/api/updates", (req, res) => {
    const user = ctx.currentUser(req);
    if (!user) return res.status(401).json({ error: "sign in" });
    const role = currentWorkspace(req, user)?.role;
    const next = !hosted && (role === "owner" || role === "admin") ? updates.available() : null;
    res.set("cache-control", "no-store").json({ version: next?.version ?? null });
  });

  router.get("/id/updates", async (req, res) => {
    const user = admin(req, res);
    if (!user) return;
    if (req.query.check !== undefined) await updates.check();
    res.send(render(user));
  });

  router.post("/id/updates/run", form, sameOrigin, (req, res) => {
    const user = admin(req, res);
    if (!user) return;
    const next = updates.available();
    if (!next || String(req.body.version ?? "") !== next.version) return res.status(400).send(render(user, { error: "Cette version n'est plus la dernière. Recharge la page." }));
    if (!updates.updaterOnline()) return res.status(409).send(render(user, { error: "Le script de mise à jour ne tourne pas sur le serveur. Lance ./update.sh à la main." }));
    updates.requestUpdate(next.version, user.email);
    res.redirect(303, "/id/updates");
  });

  router.post("/id/updates/auto", form, sameOrigin, (req, res) => {
    const user = admin(req, res);
    if (!user) return;
    updates.setAuto(String(req.body.auto ?? "") === "on");
    res.redirect(303, "/id/updates");
  });

  return router;
}
