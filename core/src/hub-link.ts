import express, { type Request, type Response } from "express";
import type { Config } from "./config.ts";
import type { Store, User } from "./db.ts";
import type { HubSide } from "./hub.ts";
import { errorBox, esc, page, PRODUCT } from "./views.ts";
import { locale, tr } from "./lang/index.ts";

/**
 * A Dada Page installed elsewhere (self-host), linked to a Dada Page account by its owner.
 *
 * Once linked, the install shows in « Vos organisations » on the hub (app.dadapage.com by default), in the
 * organisation switcher, and its sign-in page offers « Continuer avec Dada Page ». It keeps its own rules:
 * someone not invited here stays out.
 *
 * The path:
 * 1. On the hub, the owner types this install's address. The hub sends them here with a one-time code.
 * 2. Here, a signed-in owner of this install says yes. This server claims the link from the hub with the code;
 *    the hub calls back /id/hub/link/check to be sure the claim comes from this address.
 * 3. The hub gives a token. It is kept in this install's database: no file to edit, no restart.
 *
 * What leaves, by default: the team's name, the version, and the members' e-mails as SHA-256 (never in clear).
 * With « Aider à améliorer Dada Page » on (off by default): the tool counts, the install's totals, and the
 * agents' bug reports. Never content, titles or names.
 *
 * DADA_LINK_HUB  the hub this install may link to (default https://app.dadapage.com). "off" hides linking.
 */

export const LINK_SETTING = "hub.link";
export const SHARE_SETTING = "hub.share";
export const DEFAULT_HUB = "https://app.dadapage.com";

export interface Link {
  url: string;
  cellId: string;
  cellToken: string;
  at: string;
}

export function linkHubUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  const v = env.DADA_LINK_HUB?.trim().replace(/\/+$/, "");
  if (v === "off") return null;
  return v && /^https?:\/\//.test(v) ? v : DEFAULT_HUB;
}

export class HubLink {
  /** Codes this install is claiming right now, for the hub's check (a few seconds each). */
  private readonly claiming = new Map<string, number>();

  constructor(
    readonly store: Store,
    readonly hubUrl: string | null,
  ) {}

  get(): Link | null {
    const raw = this.store.getSetting(LINK_SETTING);
    if (!raw) return null;
    try {
      const l = JSON.parse(raw) as Link;
      return l.url && l.cellId && l.cellToken ? l : null;
    } catch {
      return null;
    }
  }
  side(): HubSide | null {
    const l = this.get();
    return l ? { url: l.url, cellId: l.cellId, cellToken: l.cellToken, linked: true } : null;
  }
  sharing(): boolean {
    return this.store.getSetting(SHARE_SETTING) === "on";
  }
  setSharing(on: boolean): void {
    this.store.setSetting(SHARE_SETTING, on ? "on" : "off");
    // Bug reports follow the same choice.
    const ws = this.store.firstWorkspace();
    if (ws) this.store.setSetting(`reports.share.${ws.id}`, on ? "on" : "off");
  }
  forget(): void {
    this.store.setSetting(LINK_SETTING, "");
  }

  async claim(code: string, origin: string, name: string, share: boolean, fetcher: typeof fetch = fetch): Promise<{ ok: true } | { ok: false; error: string }> {
    if (!this.hubUrl) return { ok: false, error: "off" };
    this.claiming.set(code, Date.now() + 30_000);
    try {
      const res = await fetcher(`${this.hubUrl}/id/cells/link/claim`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code, origin, name, share }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) return { ok: false, error: res.status === 410 ? "expired" : res.status === 403 ? "check" : `HTTP ${res.status}` };
      const body = (await res.json()) as { cell_id?: unknown; cell_token?: unknown };
      if (typeof body.cell_id !== "string" || typeof body.cell_token !== "string") return { ok: false, error: "bad answer" };
      this.store.setSetting(LINK_SETTING, JSON.stringify({ url: this.hubUrl, cellId: body.cell_id, cellToken: body.cell_token, at: new Date().toISOString() } satisfies Link));
      this.setSharing(share);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    } finally {
      this.claiming.delete(code);
    }
  }

  isClaiming(code: string): boolean {
    const until = this.claiming.get(code);
    return until !== undefined && until > Date.now();
  }

  /** Ends the link on both sides (the hub may be unreachable: this side forgets it anyway). */
  async unlink(fetcher: typeof fetch = fetch): Promise<void> {
    const l = this.get();
    this.forget();
    if (!l) return;
    await fetcher(`${l.url}/id/cells/unlink`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${l.cellToken}` },
      body: "{}",
      signal: AbortSignal.timeout(8000),
    }).catch(() => undefined);
  }
}

export function hubLinkRoutes(
  deps: {
    config: Config;
    store: Store;
    form: express.RequestHandler;
    sameOrigin: express.RequestHandler;
    requireUser: (req: Request, res: Response) => User | null;
    /** Sends the counts once, right after linking, so the hub lists the members at once. */
    pushNow: () => Promise<unknown>;
    fetch?: typeof fetch;
  },
  link: HubLink,
): express.Router {
  const router = express.Router();
  const hubHost = link.hubUrl ? new URL(link.hubUrl).host : "";

  const owner = (req: Request, res: Response): { user: User; name: string } | null => {
    const user = deps.requireUser(req, res);
    if (!user) return null;
    const ws = deps.store.firstWorkspace();
    if (!ws || deps.store.membership(ws.id, user.id)?.role !== "owner") {
      res.status(403).send(page({ title: tr`Compte ${PRODUCT}`, user, body: tr`<h1>Compte ${PRODUCT}</h1><p class="lead">Réservé aux propriétaires de cette Dada Page.</p>` }));
      return null;
    }
    return { user, name: ws.name };
  };

  // Before sending its owner here, the hub asks which account this install may link to (null: linking is off).
  router.get("/id/hub/link/info", (_req, res) => {
    res.json({ hub: link.hubUrl });
  });

  // The hub checks that a claim really comes from this address.
  router.get("/id/hub/link/check", (req, res) => {
    res.status(link.isClaiming(String(req.query.code ?? "")) ? 200 : 404).end();
  });

  // Step 2: the owner says yes, here.
  router.get("/id/hub/link", (req, res) => {
    const o = owner(req, res);
    if (!o) return;
    const code = String(req.query.code ?? "");
    let from = String(req.query.hub ?? "").slice(0, 300);
    while (from.endsWith("/")) from = from.slice(0, -1);
    if (!link.hubUrl) return res.status(404).send(linkErrorPage(o.user, tr("Cette Dada Page n'a pas le droit d'être reliée à un compte (réglage du serveur).")));
    if (from && from !== link.hubUrl) {
      return res.status(400).send(linkErrorPage(o.user, tr`Cette Dada Page se relie à ${hubHost}, pas à ${from}. Recommencez depuis ${hubHost}.`));
    }
    if (!/^dlk_[A-Za-z0-9_-]{16,80}$/.test(code)) return res.status(400).send(linkErrorPage(o.user, tr("Ce lien est incomplet. Recommencez depuis votre compte.")));
    res.send(confirmPage(o.user, o.name, code, hubHost, Boolean(link.get())));
  });

  router.post("/id/hub/link", deps.form, deps.sameOrigin, async (req, res) => {
    const o = owner(req, res);
    if (!o) return;
    const code = String(req.body?.code ?? "");
    if (!/^dlk_[A-Za-z0-9_-]{16,80}$/.test(code)) return res.status(400).send(linkErrorPage(o.user, tr("Ce lien est incomplet. Recommencez depuis votre compte.")));
    const share = req.body?.share === "on";
    const done = await link.claim(code, new URL(deps.config.publicUrl).origin, o.name, share, deps.fetch);
    if (!done.ok) {
      const why =
        done.error === "expired"
          ? tr("Le lien a expiré (15 minutes). Recommencez depuis votre compte.")
          : done.error === "check"
            ? tr`${hubHost} n'a pas pu joindre cette Dada Page à l'adresse ${deps.config.publicUrl}. Vérifiez qu'elle est bien accessible depuis Internet à cette adresse.`
            : tr`${hubHost} ne répond pas. Rien n'a changé ; réessayez dans un instant.`;
      return res.status(502).send(linkErrorPage(o.user, why));
    }
    await deps.pushNow().catch(() => undefined);
    res.redirect(303, `${link.hubUrl}/id/orgs?linked=1`);
  });

  // For « Réglages > Compte Dada Page » in the app. Owners only; 404 when linking is off.
  const ownerJson = (req: Request, res: Response): User | null => {
    if (!link.hubUrl) {
      res.status(404).json({ error: "off" });
      return null;
    }
    const user = deps.requireUser(req, res);
    if (!user) return null;
    const ws = deps.store.firstWorkspace();
    if (!ws || deps.store.membership(ws.id, user.id)?.role !== "owner") {
      res.status(403).json({ error: "owners only" });
      return null;
    }
    return user;
  };
  const state = () => {
    const l = link.get();
    return {
      linked: Boolean(l),
      hub_host: new URL(l?.url ?? link.hubUrl!).host,
      since: l?.at ?? null,
      share: link.sharing(),
      link_url: `${link.hubUrl}/id/orgs/link?url=${encodeURIComponent(deps.config.publicUrl)}`,
      orgs_url: `${l?.url ?? link.hubUrl}/id/orgs`,
    };
  };
  const jsonOnly = (req: Request, res: Response, next: express.NextFunction) => (req.is("application/json") ? next() : res.status(415).json({ error: "json only" }));
  router.get("/id/api/hub-link", (req, res) => {
    if (!ownerJson(req, res)) return;
    res.json(state());
  });
  router.post("/id/api/hub-link/share", jsonOnly, deps.sameOrigin, express.json({ limit: "1kb" }), async (req, res) => {
    if (!ownerJson(req, res)) return;
    link.setSharing(req.body?.share === true);
    await deps.pushNow().catch(() => undefined);
    res.json(state());
  });
  router.post("/id/api/hub-link/unlink", jsonOnly, deps.sameOrigin, async (req, res) => {
    if (!ownerJson(req, res)) return;
    await link.unlink(deps.fetch);
    res.json(state());
  });

  // This install's side: linked or not, what leaves, the switch, and « Délier ».
  router.get("/id/hub/settings", (req, res) => {
    const o = owner(req, res);
    if (!o) return;
    res.send(settingsPage(o.user, link, deps.config.publicUrl, req.query.saved ? tr("C'est enregistré.") : req.query.unlinked ? tr("C'est délié.") : undefined));
  });
  router.post("/id/hub/share", deps.form, deps.sameOrigin, async (req, res) => {
    const o = owner(req, res);
    if (!o) return;
    link.setSharing(req.body?.share === "on");
    // The hub learns the choice at once (and drops the counts it had, when turned off).
    await deps.pushNow().catch(() => undefined);
    res.redirect(303, "/id/hub/settings?saved=1");
  });
  router.post("/id/hub/unlink", deps.form, deps.sameOrigin, async (req, res) => {
    const o = owner(req, res);
    if (!o) return;
    await link.unlink(deps.fetch);
    res.redirect(303, "/id/hub/settings?unlinked=1");
  });

  return router;
}

const SENT_ALWAYS = () => tr`<ul>
<li>le nom de l'équipe et l'adresse de cette Dada Page ;</li>
<li>la version installée, pour savoir si elle est à jour ;</li>
<li>les e-mails des membres en empreinte (SHA-256, illisibles), pour vous montrer cette Dada Page dans « Vos organisations ».</li>
</ul>`;
const SENT_SHARED = () => tr`<ul>
<li>les compteurs d'utilisation des outils par les agents (par famille : Claude, ChatGPT…), avec les erreurs et les temps de réponse ;</li>
<li>les chiffres de l'installation : personnes, agents, nombre de pages par type, dossiers, disque utilisé ;</li>
<li>les signalements de bugs des agents (sans nom, sans page, sans contenu).</li>
</ul>`;
const NEVER = () => tr`<p class="hint">Jamais : le contenu, les titres, les noms de pages, de projets ou de personnes.</p>`;

const shareBox = (checked: boolean) => tr`<label class="share-box" style="display:flex;gap:12px;align-items:flex-start;border:1px solid var(--d-line);border-radius:var(--d-radius-lg);padding:14px;margin:16px 0">
<input type="checkbox" name="share"${checked ? " checked" : ""} style="margin-top:3px">
<span><b>Aider à améliorer Dada Page</b><br><span class="hint">Envoie en plus :</span>${SENT_SHARED()}<span class="hint">Coupé par défaut. Vous pouvez changer d'avis à tout moment.</span></span></label>`;

function confirmPage(user: User, name: string, code: string, hubHost: string, already: boolean): string {
  return page({
    title: tr`Relier à ${PRODUCT}`,
    user,
    body: tr`<h1>Relier cette Dada Page à votre compte ?</h1>
<p class="lead">Votre compte sur <b>${esc(hubHost)}</b> retrouvera <b>${esc(name)}</b> dans « Vos organisations » et dans le sélecteur d'organisations. Ici, la connexion proposera « Continuer avec ${PRODUCT} ». Cette Dada Page garde ses règles : quelqu'un qui n'est pas invité reste dehors.</p>
${already ? tr`<div class="note">Cette Dada Page est déjà reliée. Continuer remplace l'ancienne liaison.</div>` : ""}
<h2>Ce qui part vers ${esc(hubHost)}</h2>${SENT_ALWAYS()}${NEVER()}
<form method="post" action="/id/hub/link"><input type="hidden" name="code" value="${esc(code)}">${shareBox(false)}
<button class="btn primary inline">Relier ${esc(name)}</button> <a class="link" href="/">Annuler</a></form>`,
  });
}

function settingsPage(user: User, link: HubLink, publicUrl: string, note?: string): string {
  const l = link.get();
  const hubHost = link.hubUrl ? new URL(link.hubUrl).host : "";
  if (!l) {
    const body = link.hubUrl
      ? tr`<p class="lead">Reliez cette Dada Page à votre compte ${PRODUCT} pour la retrouver dans « Vos organisations », passer d'une organisation à l'autre et vous connecter avec « Continuer avec ${PRODUCT} ».</p>
<a class="btn primary inline" href="${esc(link.hubUrl)}/id/orgs/link?url=${encodeURIComponent(publicUrl)}">Relier à mon compte ${PRODUCT}</a>
<h2>Ce qui partira vers ${esc(hubHost)}</h2>${SENT_ALWAYS()}${NEVER()}<p class="hint">Et seulement si vous l'activez, de quoi aider à améliorer ${PRODUCT}.</p>`
      : tr`<p class="lead">Cette Dada Page n'a pas le droit d'être reliée à un compte (réglage du serveur DADA_LINK_HUB=off).</p>`;
    return page({ title: tr`Compte ${PRODUCT}`, user, body: tr`<h1>Compte ${PRODUCT}</h1>${note ? `<div class="note">${esc(note)}</div>` : ""}${body}` });
  }
  const since = new Date(l.at).toLocaleDateString(locale(), { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Paris" });
  return page({
    title: tr`Compte ${PRODUCT}`,
    user,
    body: tr`<h1>Compte ${PRODUCT}</h1>${note ? `<div class="note">${esc(note)}</div>` : ""}
<p class="lead">Reliée à <b>${esc(new URL(l.url).host)}</b> depuis le ${esc(since)}. <a class="link" href="${esc(l.url)}/id/orgs">Vos organisations</a></p>
<h2>Ce qui part toujours</h2>${SENT_ALWAYS()}${NEVER()}
<form method="post" action="/id/hub/share">${shareBox(link.sharing())}<button class="btn inline">Enregistrer</button></form>
<h2>Délier</h2><p class="hint">Cette Dada Page disparaît de vos organisations et n'envoie plus rien. Rien n'est effacé ici.</p>
<form method="post" action="/id/hub/unlink"><button class="ghost">Délier</button></form>`,
  });
}

function linkErrorPage(user: User, message: string): string {
  return page({ title: tr`Relier à ${PRODUCT}`, user, body: tr`<h1>Relier cette Dada Page</h1>${errorBox(message)}<p><a class="link" href="/id/hub/settings">Compte ${PRODUCT}</a></p>` });
}
