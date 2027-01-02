import express, { type Express, type Request, type RequestHandler, type Response } from "express";
import type { Role, Store, User } from "./db.ts";
import type { Item, Library, Viewer } from "./library.ts";
import { locale, tr } from "./lang/index.ts";
import { isVisit, KEPT_DAYS, NO_VIEWS_COOKIE, type Opening, type PageViews, refusesViews } from "./page-views.ts";
import { avatar } from "./viewer.ts";
import { esc, page, timeTag } from "./views.ts";
import type { Actor } from "./work-routes.ts";
import { brickOf, type Brick } from "./workflow.ts";

/**
 * The openings of a project's pages: where they are noticed, and who reads them (page-views.ts keeps them).
 *
 *   POST /id/api/opened               {ref}  a Doc is on a guest's screen (nav.js; the other bricks have here.ts)
 *   GET  /id/api/openings?ref=|project=   for the "Share" window of a Web page or a Deck, and for agents
 *   GET, POST /id/views               a signed-in guest: what the teams see of them, and refusing it
 *
 * Read by the people of the team who may change the page, never by guests. An agent reads what its person reads.
 */
export interface PageViewsDeps {
  store: Store;
  library: Library;
  /** The pages with an open link: the ones whose first opening is awaited. */
  shared: (workspaceId: string) => ReadonlyMap<string, unknown>;
  /** The library's members, by the id it knows them under (see support.ts). */
  members?: (workspaceId: string) => Promise<{ id: string; email: string }[]>;
}

/** One opening, ready to show. */
export interface ShownOpening {
  /** The person's name, else their address, else how they came in. */
  name: string;
  email: string | null;
  via: Opening["via"];
  version: number | null;
  at: string;
}
export interface PageOpenings {
  item: Item;
  count: number;
  /** Among them, those of the last 7 days. */
  week: number;
  /** The latest ones. */
  openings: ShownOpening[];
}

const WEEK_MS = 7 * 86_400_000;
/** The longest list shown for one page; the count stays whole. */
const SHOWN = 100;
const PUBLIC_KINDS = ["page", "deck"] as const;

export class ViewsDesk {
  constructor(
    readonly views: PageViews,
    private readonly deps: PageViewsDeps,
  ) {}

  /** The team's people who may change what is there. */
  mayRead(viewer: Viewer, folderId: string | null): boolean {
    return viewer.role !== "guest" && this.deps.library.allowed(viewer, folderId, "edit");
  }

  /** Someone of the team, whose visits are never counted. */
  ofTeam(workspaceId: string, user: User | null): boolean {
    const m = user && this.deps.store.membership(workspaceId, user.id);
    return !!m && m.role !== "guest";
  }

  // ---------- noticing ----------

  /** A signed-in person has the page on screen: counted when they are a guest. Returns what to call when they leave. */
  arrived(req: Request, a: Actor, ref: string, version: number | null = null): () => void {
    if (a.agent || a.role !== "guest") return () => {};
    this.count(req, a.workspaceId, ref, a.user.email, "account", { version });
    return () => this.views.stayed(a.workspaceId, ref, a.user.email);
  }

  /** The same for someone who came by a link, signed in or not. */
  came(req: Request, link: { workspace_id: string; ref: string; lock: "email" | "password" | "public" }, user: User | null, email: string | null, pass: string | undefined): void {
    if (this.ofTeam(link.workspace_id, user) || (email && this.ofTeam(link.workspace_id, this.deps.store.userByEmail(email)))) return;
    if (isVisit(req)) this.count(req, link.workspace_id, link.ref, email, email ? "email" : link.lock, { visitor: this.views.visitor(...(pass ? [pass] : [req.ip, req.get("user-agent")])) });
  }

  private count(req: Pick<Request, "headers">, workspaceId: string, ref: string, who: string | null, via: Opening["via"], more: { version?: number | null; visitor?: string }): void {
    if (!refusesViews(req)) this.views.record({ workspaceId, ref, who, via, ...more });
    else if (who) this.views.refuse(who);
  }

  /**
   * The library says a page open to anyone with the link was opened (web patch 0149). Its visitor's headers are read
   * here and forgotten. `principal`: the member who is signed in there, if any.
   */
  async openedPublicly(input: Record<string, unknown>): Promise<void> {
    const ref = typeof input.artifact === "string" ? input.artifact : "";
    const headers = Object.fromEntries(Object.entries((input.headers ?? {}) as Record<string, unknown>).map(([k, v]) => [k.toLowerCase(), String(v).slice(0, 1000)]));
    const req = { method: "GET", headers, get: (name: string) => headers[name.toLowerCase()] } as unknown as Request;
    if (!isVisit(req)) return;
    const version = Number.isInteger(input.version) ? (input.version as number) : null;
    for (const item of this.deps.library.placesOf(ref, PUBLIC_KINDS)) {
      let who: string | null = null;
      if (typeof input.principal === "string") {
        const email = (await this.deps.members?.(item.workspace_id).catch(() => []))?.find((m) => m.id === input.principal)?.email;
        const user = email ? this.deps.store.userByEmail(email) : null;
        // Signed in without being a guest here: someone of the team.
        if (!user || this.deps.store.membership(item.workspace_id, user.id)?.role !== "guest") continue;
        who = user.email;
      }
      this.count(req, item.workspace_id, item.ref, who, who ? "account" : "public", { version, visitor: this.views.visitor(headers["x-forwarded-for"], headers["user-agent"]) });
    }
  }

  // ---------- reading ----------

  private show(o: Opening): ShownOpening {
    const name = o.who && this.deps.store.userByEmail(o.who)?.name?.trim();
    // An account made from an invitation is called by the start of its address: the whole address says more.
    const known = name && name !== o.who!.split("@")[0] ? name : o.who;
    return { name: known || (o.via === "password" ? tr("Avec le mot de passe") : tr("Avec le lien public")), email: o.who, via: o.via, version: o.version, at: o.at };
  }

  /** The pages someone opened, the latest first, then those shared by a link nobody opened yet. */
  pages(workspaceId: string, items: readonly Item[], since = 0): PageOpenings[] {
    const week = new Date(Date.now() - WEEK_MS).toISOString();
    const by = new Map<string, Opening[]>();
    for (const o of this.views.of(workspaceId, items.map((i) => i.ref), since)) (by.get(o.ref) ?? by.set(o.ref, []).get(o.ref)!).push(o);
    const shared = this.deps.shared(workspaceId);
    const last = (p: PageOpenings) => p.openings[0]?.at ?? "";
    return items
      .filter((i) => by.has(i.ref) || shared.has(i.ref))
      .map((item) => {
        const all = by.get(item.ref) ?? [];
        return { item, count: all.length, week: all.filter((o) => o.at >= week).length, openings: all.slice(0, SHOWN).map((o) => this.show(o)) };
      })
      .sort((x, y) => last(y).localeCompare(last(x)) || x.item.title.localeCompare(y.item.title, "fr"));
  }

  /** For the "Share" window: null when there is nothing to say yet, or nothing for this person. `id` gives a face its colour. */
  ofPage(viewer: Viewer, item: Item): { count: number; openings: (ShownOpening & { id: string | null })[] } | null {
    if (!this.mayRead(viewer, item.folder_id)) return null;
    const [found] = this.pages(item.workspace_id, [item]);
    return found ? { count: found.count, openings: found.openings.map((o) => ({ ...o, id: (o.email && this.deps.store.userByEmail(o.email)?.id) ?? o.email })) } : null;
  }

  /**
   * What a guest's line says of their last visit to these pages, in HTML. `added`: when they could first come. Someone
   * who was there before the openings were counted is never said to have opened nothing.
   */
  lastSeen(workspaceId: string, items: readonly Item[]): (email: string, added?: string) => string {
    const since = this.views.since();
    const last = new Map<string, string>();
    for (const o of this.views.of(workspaceId, items.map((i) => i.ref))) if (o.who && !last.has(o.who)) last.set(o.who, o.at);
    return (email, added) => {
      const at = last.get(email.toLowerCase());
      return at ? tr`Vu ${timeTag(at)}` : this.views.refused(email) ? tr("Ouvertures non enregistrées") : added && added >= since ? tr("Pas encore ouvert") : "";
    };
  }
}

// ---------- the screens ----------

/** The app's icon of each format (web, icons.tsx). From Pond's icon set, MIT License, Copyright (c) 2026 Raphael Salaja, https://github.com/raphaelsalaja/pond. */
const FORMATS: Record<Brick, [color: string, paths: string]> = {
  page: ["#d9634c", '<path d="M 6.5 4.75 L 3.25 8.125 A 1.25 1.25 0 0 0 3.25 9.875 L 6.5 13.25"/><path d="M 11.5 4.75 L 14.75 8.125 A 1.25 1.25 0 0 1 14.75 9.875 L 11.5 13.25"/><path d="M 9 3.375 V 14.625"/>'],
  deck: ["#2f6fe0", '<path d="M 4.375 5.875 H 11.625 A 2 2 0 0 1 13.625 7.875 V 13.625 A 2 2 0 0 1 11.625 15.625 H 4.375 A 2 2 0 0 1 2.375 13.625 V 7.875 A 2 2 0 0 1 4.375 5.875 Z"/><path d="M 5.375 5.875 V 3.875 A 1.5 1.5 0 0 1 6.875 2.375 H 14.125 A 1.5 1.5 0 0 1 15.625 3.875 V 11.125 A 1.5 1.5 0 0 1 14.125 12.625 H 13.625"/>'],
  write: ["#c8900e", '<path d="M 5.625 2.375 L 12.375 2.375 A 2.25 2.25 0 0 1 14.625 4.625 L 14.625 13.375 A 2.25 2.25 0 0 1 12.375 15.625 L 5.625 15.625 A 2.25 2.25 0 0 1 3.375 13.375 L 3.375 4.625 A 2.25 2.25 0 0 1 5.625 2.375 Z"/><path d="M 6.375 6.25 H 11.625"/><path d="M 6.375 9 H 11.625"/><path d="M 6.375 11.75 H 9.625"/>'],
  sheet: ["#2f9e5b", '<path d="M 4.625 3.375 L 13.375 3.375 A 2.25 2.25 0 0 1 15.625 5.625 L 15.625 12.375 A 2.25 2.25 0 0 1 13.375 14.625 L 4.625 14.625 A 2.25 2.25 0 0 1 2.375 12.375 L 2.375 5.625 A 2.25 2.25 0 0 1 4.625 3.375 Z"/><path d="M 2.375 6.875 H 15.625"/><path d="M 6.625 6.875 V 14.625"/><path d="M 2.375 10.75 H 15.625"/>'],
  board: ["#8b5cf6", '<path d="M 3.625 2.375 H 7.625 A 1.25 1.25 0 0 1 8.875 3.625 V 7.625 A 1.25 1.25 0 0 1 7.625 8.875 H 3.625 A 1.25 1.25 0 0 1 2.375 7.625 V 3.625 A 1.25 1.25 0 0 1 3.625 2.375 Z"/><path d="M 10.125 12.875 A 2.75 2.75 0 1 0 15.625 12.875 A 2.75 2.75 0 1 0 10.125 12.875 Z"/><path d="M 8.875 5.625 H 10.875 A 2 2 0 0 1 12.875 7.625 V 10.125"/>'],
  workflow: ["#c2399b", '<path d="M 3.7 2.9 H 5.3 A 1.3 1.3 0 0 1 6.6 4.2 V 5.8 A 1.3 1.3 0 0 1 5.3 7.1 H 3.7 A 1.3 1.3 0 0 1 2.4 5.8 V 4.2 A 1.3 1.3 0 0 1 3.7 2.9 Z"/><path d="M 3.7 10.9 H 5.3 A 1.3 1.3 0 0 1 6.6 12.2 V 13.8 A 1.3 1.3 0 0 1 5.3 15.1 H 3.7 A 1.3 1.3 0 0 1 2.4 13.8 V 12.2 A 1.3 1.3 0 0 1 3.7 10.9 Z"/><path d="M 12.7 6.9 H 14.3 A 1.3 1.3 0 0 1 15.6 8.2 V 9.8 A 1.3 1.3 0 0 1 14.3 11.1 H 12.7 A 1.3 1.3 0 0 1 11.4 9.8 V 8.2 A 1.3 1.3 0 0 1 12.7 6.9 Z"/><path d="M 6.6 5 H 8 A 1.4 1.4 0 0 1 9.4 6.4 V 7.6 A 1.4 1.4 0 0 0 10.8 9 H 11.4 M 6.6 13 H 8 A 1.4 1.4 0 0 0 9.4 11.6 V 10.4 A 1.4 1.4 0 0 1 10.8 9"/>'],
};
const KEY = "<path d='M 2.375 12.25 A 3.375 3.375 0 1 0 9.125 12.25 A 3.375 3.375 0 1 0 2.375 12.25 Z'/><path d='M 8.125 9.875 L 14.75 3.25'/><path d='M 14 4 L 15.25 5.125'/><path d='M 12.125 5.875 L 13.125 7'/>";
const LINK = "<path d='M 7.5 5.5 H 6 A 3.5 3.5 0 0 0 6 12.5 H 7.5'/><path d='M 10.5 5.5 H 12 A 3.5 3.5 0 0 1 12 12.5 H 10.5'/><path d='M 6.5 9 H 11.5'/>";
const svg = (paths: string, color = "currentColor") => `<svg viewBox="0 0 18 18" fill="none" stroke="${color}" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;

const TAB_CSS = `<style>
.pv{max-width:600px}
.pv-sum{margin:20px 0 10px;font-size:14px;color:var(--d-ink-2)}.pv-sum b{font-weight:500;color:var(--d-ink)}
.pv-row{display:flex;align-items:center;gap:12px;min-height:48px;padding:4px 8px;margin:0 -8px;border-radius:8px;list-style:none}
summary.pv-row{cursor:pointer}summary.pv-row::-webkit-details-marker{display:none}summary.pv-row:hover{background:var(--d-hover)}
.pv-k{width:28px;height:28px;flex:none;display:grid;place-items:center;border-radius:7px;background:var(--d-bg-soft)}.pv-k svg{width:16px;height:16px}
.pv-t{flex:1;min-width:0}.pv-t b,.pv-t small{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pv-t b{font-weight:500;font-size:14px;line-height:1.35}.pv-t small{margin-top:1px;font-size:12.5px;line-height:1.35;color:var(--d-ink-3)}
.pv-n{flex:none;font-size:14px;font-variant-numeric:tabular-nums}
.pv ul{list-style:none;margin:2px 0 10px 40px;padding:0 0 0 14px;border-left:1px solid var(--d-line)}
.pv li{display:flex;align-items:center;gap:10px;min-height:32px;padding:2px 0;font-size:13.5px}
.pv li .pv-k{width:22px;height:22px;border-radius:50%;color:var(--d-ink-2)}.pv li .pv-k svg{width:12px;height:12px}
.pv li span.pv-w{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pv li time,.pv li i{flex:none;color:var(--d-ink-3);font-style:normal}
.pv-foot{margin:24px 0 0;padding-top:12px;border-top:1px solid var(--d-line);font-size:12.5px;color:var(--d-ink-3)}
</style>`;

/** The "Vues" tab of a project's Members page. */
export function viewsTab(pages: PageOpenings[], since: string): string {
  const total = pages.reduce((n, p) => n + p.count, 0);
  const lately = pages.reduce((n, p) => n + p.week, 0);
  const icon = (i: Item) => `<span class="pv-k">${svg(FORMATS[brickOf(i.kind, i.ref)][1], FORMATS[brickOf(i.kind, i.ref)][0])}</span>`;
  const face = (o: ShownOpening) => (o.email ? avatar({ key: o.email, name: o.name, owner: null }, 22) : `<span class="pv-k">${svg(o.via === "password" ? KEY : LINK)}</span>`);
  const rows = pages.map(({ item, count, openings: [last, ...rest] }) => {
    const text = (sub: string) => `${icon(item)}<span class="pv-t"><b>${esc(item.title)}</b><small>${sub}</small></span>`;
    if (!last) return `<div class="pv-row">${text(tr("Pas encore ouvert"))}</div>`;
    const list = [last, ...rest].map((o) => `<li>${face(o)}<span class="pv-w">${esc(o.name)}</span>${o.version ? `<i>v${o.version}</i>` : ""}${timeTag(o.at)}</li>`).join("");
    const more = count > rest.length + 1 ? tr`<li>et ${count - rest.length - 1} plus anciennes</li>` : "";
    return `<details><summary class="pv-row">${text(`${esc(last.name)}, ${timeTag(last.at)}`)}<span class="pv-n">${count}</span></summary><ul>${list}${more}</ul></details>`;
  });
  const sum = !total ? tr("Personne n'a encore ouvert une page de ce projet.") : total === 1 ? tr`<b>1 ouverture</b>, dont ${lately} cette semaine` : tr`<b>${total} ouvertures</b>, dont ${lately} cette semaine`;
  // Useful the first year only: after that, twelve months are always there.
  const began = Date.parse(since) > Date.now() - (KEPT_DAYS - 1) * 86_400_000 ? ` ${tr`Ouvertures comptées depuis le ${new Date(since).toLocaleDateString(locale(), { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Paris" })}.`}` : "";
  return `${TAB_CSS}<div class="pv"><p class="pv-sum">${sum}</p>${rows.join("")}<p class="pv-foot">${tr("L'équipe n'est pas comptée. Chaque ouverture est gardée 12 mois, et l'invité en est prévenu.")}${began}</p></div>`;
}

/** What is kept of an opening, for the person who opens. `named`: the team sees their address. */
export const explained = (team: string, named: boolean): string =>
  `<p>${named ? tr`${esc(team)} voit ton adresse, la page que tu ouvres, et quand.` : tr`${esc(team)} voit qu'une page a été ouverte, et quand. Pas par qui.`}</p><p>${tr("Rien d'autre n'est enregistré : ni ton appareil, ni le temps passé, ni ce que tu fais sur la page. Chaque ouverture est effacée après 12 mois.")}</p>`;

export function setNoViews(res: Response, no: boolean, secure: boolean): void {
  if (no) res.cookie(NO_VIEWS_COOKIE, "1", { httpOnly: true, secure, sameSite: "lax", path: "/", maxAge: KEPT_DAYS * 86_400_000 });
  else res.clearCookie(NO_VIEWS_COOKIE, { path: "/" });
}

export interface PageViewsRoutes {
  desk: ViewsDesk;
  store: Store;
  library: Library;
  actor: (req: Request) => Promise<Actor | null>;
  currentUser: (req: Request) => User | null;
  form: RequestHandler;
  sameOrigin: RequestHandler;
  secure: boolean;
  /** The teams someone is only invited to for a page. */
  invitedTo: (userId: string) => string[];
}

export function mountPageViews(app: Express, deps: PageViewsRoutes): void {
  const { desk, library, store } = deps;

  app.post("/id/api/opened", express.json({ limit: "2kb" }), async (req, res) => {
    const a = await deps.actor(req);
    if (!a) return void res.status(401).json({ error: "Sign in first." });
    const ref = String((req.body as { ref?: unknown } | undefined)?.ref ?? "");
    const viewer: Viewer = { userId: a.user.id, workspaceId: a.workspaceId, role: a.role };
    if (library.rightsOn(viewer, ref, ["write"]).rights.has("view")) desk.arrived(req, a, ref);
    res.status(204).end();
  });

  app.get("/id/api/openings", async (req, res) => {
    const a = await deps.actor(req);
    if (!a) return void res.status(401).json({ error: "Sign in first." });
    const viewer: Viewer = { userId: a.user.id, workspaceId: a.workspaceId, role: a.role };
    const days = Math.min(Math.max(Number(req.query.days) || KEPT_DAYS, 1), KEPT_DAYS);
    const since = Date.now() - days * 86_400_000;
    const tree = library.tree(viewer);
    let items: Item[];
    if (req.query.project !== undefined) {
      const root = library.folder(String(req.query.project));
      if (!root || !tree.folders.some((f) => f.id === root.id)) return void res.status(404).json({ error: "No such project." });
      items = tree.items.filter((i) => i.folder_id && library.pathOf(i.folder_id).some((f) => f.id === root.id));
    } else items = tree.items.filter((i) => i.ref === String(req.query.ref ?? ""));
    if (!items.length && req.query.project === undefined) return void res.status(404).json({ error: "No such page." });
    const mine = items.filter((i) => desk.mayRead(viewer, i.folder_id));
    if (items.length && !mine.length) return void res.status(403).json({ error: "Only the people of the team who may change this page see who opened it." });
    res.set("cache-control", "no-store").json({
      days,
      counted_since: desk.views.since(),
      pages: desk.pages(a.workspaceId, mine, since).map((p) => ({ id: p.item.id, ref: p.item.ref, kind: p.item.kind, title: p.item.title, link: p.item.url ?? `/id/library/i/${p.item.id}`, count: p.count, openings: p.openings })),
      not_counted: tr("L'équipe et les agents ne sont pas comptés."),
    });
  });

  // ---------- a signed-in guest ----------
  const teamsOf = (user: User): string[] => {
    const guest = (role: Role) => role === "guest";
    const ids = [...store.membershipsOf(user.id).filter((m) => guest(m.role)).map((m) => m.workspace_id), ...deps.invitedTo(user.id)];
    return [...new Set(ids)].map((id) => store.workspace(id)?.name ?? "").filter(Boolean);
  };
  const signedIn = (req: Request, res: Response): User | null => {
    const user = deps.currentUser(req);
    if (!user) res.redirect(`/id/login?next=${encodeURIComponent("/id/views")}`);
    return user;
  };
  app.get("/id/views", (req, res) => {
    const user = signedIn(req, res);
    if (!user) return;
    const teams = teamsOf(user);
    const no = desk.views.refused(user.email) || refusesViews(req);
    const body = !teams.length
      ? tr`<h1>Tes ouvertures</h1><p class="lead">Tu fais partie de l'équipe : tes ouvertures ne sont pas enregistrées.</p>`
      : `<h1>${tr("Tes ouvertures")}</h1><div class="lead">${explained(teams.join(", "), true)}</div>${refusal("/id/views", no, "btn")}`;
    res.set("cache-control", "no-store").send(page({ title: tr("Tes ouvertures"), user, narrow: true, body }));
  });
  app.post("/id/views", deps.form, deps.sameOrigin, (req, res) => {
    const user = signedIn(req, res);
    if (!user) return;
    const no = (req.body as { count?: string }).count === "no";
    if (no) desk.views.refuse(user.email);
    else {
      desk.views.accept(user.email);
      setNoViews(res, false, deps.secure);
    }
    res.redirect(303, "/id/views");
  });
}

/** The one button of the page that explains: refuse, or change one's mind. */
export const refusal = (action: string, no: boolean, cls = ""): string =>
  `${no ? `<p class="lead">${tr("Tes ouvertures ne sont pas enregistrées.")}</p>` : ""}<form method="post" action="${esc(action)}"><input type="hidden" name="count" value="${no ? "yes" : "no"}"><button${cls ? ` class="${cls}"` : ""}>${no ? tr("Enregistrer à nouveau mes ouvertures") : tr("Ne pas enregistrer mes ouvertures")}</button></form>`;
