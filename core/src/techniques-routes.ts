import { readFileSync } from "node:fs";
import express, { type Express, type Request, type Response } from "express";
import type { Viewer } from "./library.ts";
import type { MediaAccess } from "./media-access.ts";
import { STACK, TechniqueError, plain, type Need, type Recipe, type Result, type StackKey, type TechniqueCard, type TechniqueFull, type Techniques } from "./techniques.ts";
import { errorBox, esc, page } from "./views.ts";
import type { Actor } from "./work-routes.ts";
import { decimal, live, locale, shownName, tr } from "./lang/index.ts";

/**
 * HTTP for the team's techniques. JSON for the agents (connector) and the pages below:
 *
 *   GET    /id/api/techniques?q=&result=       the team's techniques, the most used first
 *   GET    /id/api/techniques/count            {count, team}: whether the menu shows them to this person
 *   GET    /id/api/techniques/:id?version=     one, whole
 *   POST   /id/api/techniques                  save one
 *   PATCH  /id/api/techniques/:id              change it: only what is sent changes, the version before stays
 *   DELETE /id/api/techniques/:id              take it out; POST /:id/restore brings it back
 *   POST   /id/api/techniques/:id/use          {project_id?}
 *   POST   /id/api/techniques/:id/rate         {stars?, words?, subject?, picture?, project_id?}
 *
 *   GET /id/techniques        the gallery
 *   GET /id/techniques/:id    one technique
 */
export interface TechniquesDeps {
  techniques: Techniques;
  actor: (req: Request) => Promise<Actor | null>;
  access: MediaAccess;
  publicUrl: string;
}

const APP_DIR = new URL("./techniques-app/", import.meta.url);
const asset = (name: string) => readFileSync(new URL(name, APP_DIR), "utf8");

const RESULT_LABEL: Record<Result, string> = live({ image: "Image", film: "Film", "3d": "3D", page: "Page", text: "Texte", sound: "Son", other: "Autre" });
const STACK_LABEL: Record<StackKey, string> = live({ software: "Logiciel", ai: "IA", machine: "Machine", cost: "Coût", agent: "Agent" });

const svg = (d: string, size = 16, more = "") => `<svg width="${size}" height="${size}" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"${more}><path d="${d}"/></svg>`;
const full = (d: string, size = 16) => `<svg width="${size}" height="${size}" viewBox="0 0 18 18" fill="currentColor" aria-hidden="true"><path d="${d}"/></svg>`;
const STAR = "M9 2.5L11.01 6.58L15.51 7.23L12.25 10.41L13.02 14.89L9 12.77L4.98 14.89L5.75 10.41L2.49 7.23L6.99 6.58Z";
const ICON = {
  technique: svg("M9 2.75 15.5 6.25 9 9.75 2.5 6.25ZM2.75 9.25 9 12.5 15.25 9.25M2.75 12.25 9 15.5 15.25 12.25", 28),
  search: svg("M2.375 7.375A5 5 0 1 0 12.375 7.375A5 5 0 1 0 2.375 7.375ZM10.875 10.875L15.25 15.25"),
  filter: svg("M3 5H15M5.5 9H12.5M7.5 13H10.5"),
  close: svg("M4.75 4.75L13.25 13.25M13.25 4.75L4.75 13.25", 12),
  chevron: svg("M4.875 7L8.125 10.25A1.25 1.25 0 0 0 9.875 10.25L13.125 7", 14),
  play: full("M5.5 3.7v10.6a.7.7 0 0 0 1.07.6l8.3-5.3a.7.7 0 0 0 0-1.2l-8.3-5.3a.7.7 0 0 0-1.07.6Z"),
  pause: full("M5 3.5h2.6v11H5ZM10.4 3.5H13v11h-2.6Z"),
  sound: svg("M2.8 7v4h2.6L9 14V4L5.4 7ZM11.6 6.7a3.2 3.2 0 0 1 0 4.6M13.6 4.7a6 6 0 0 1 0 8.6", 18),
  muted: svg("M2.8 7v4h2.6L9 14V4L5.4 7ZM12 7.2l3.6 3.6M15.6 7.2L12 10.8", 18),
  enlarge: svg("M6.5 3H3v3.5M11.5 3H15v3.5M15 11.5V15h-3.5M6.5 15H3v-3.5", 18),
  star: full(STAR, 14),
};

type Picture = TechniqueCard["picture"];
const times = (n: number) => (n > 1 ? tr`${n} fois` : tr("1 fois"));
const day = (iso: string) => new Date(iso).toLocaleDateString(locale(), { day: "numeric", month: "long", year: "numeric" });
const sentence = (s: string) => (/[.!?…]$/.test(s) ? s : `${s}.`);
/** What someone said. The marks never stand alone at the end of a line. */
const quoted = (s: string) => tr`« ${s} »`.replace(/^« /, "«\u00a0").replace(/ »$/, "\u00a0»");
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** "Un modèle" inside a sentence: "un modèle". A name keeps its capital. */
const inside = (s: string) => (/^(un|une|des|le|la|les|a|an|the)\s/i.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s);

/** A picture that does not play: a card, a thumbnail. A film shows its first image, and plays without sound under the pointer. */
function still(p: Picture): string {
  if (!p) return `<span class="tq-pic is-empty">${ICON.technique}</span>`;
  if (p.kind === "image") return `<span class="tq-pic"><img alt="" loading="lazy" src="${esc(p.url)}"></span>`;
  const image = p.poster_url ? `<img alt="" loading="lazy" src="${esc(p.poster_url)}">` : `<video muted playsinline preload="metadata" src="${esc(p.url)}#t=0.1"></video>`;
  return `<span class="tq-pic is-film" data-film="${esc(p.url)}">${image}<i class="tq-mark">${ICON.play}</i></span>`;
}

/** The picture of the page. A film plays: big button, then a bar under the image, never over it. */
function big(p: Picture, title: string): string {
  if (!p) return `<div class="tq-big is-empty">${ICON.technique}</div>`;
  if (p.kind === "image") return `<div class="tq-big"><img alt="${esc(title)}" src="${esc(p.url)}"></div>`;
  return tr`<div class="tq-big"><div class="tq-film" data-pause="Pause" data-play="${tr("Lire|film")}" data-mute="Couper le son" data-unmute="Remettre le son" data-error="Ce film ne se charge pas."><div class="tq-film-v"><video playsinline preload="metadata"${p.poster_url ? ` poster="${esc(p.poster_url)}"` : ""} src="${esc(p.url)}"></video><button class="tq-film-go" type="button" data-do="play" aria-label="Lire le film">${ICON.play}</button></div><div class="tq-film-b"><button type="button" data-do="play" aria-label="${tr("Lire|film")}"><span class="i-play">${ICON.play}</span><span class="i-pause">${ICON.pause}</span></button><input type="range" min="0" max="1" step="any" value="0" aria-label="Avancer dans le film"><span class="tq-film-t">0:00</span><button type="button" data-do="sound" aria-label="Couper le son" hidden><span class="i-sound">${ICON.sound}</span><span class="i-muted">${ICON.muted}</span></button><button type="button" data-do="enlarge" aria-label="Agrandir">${ICON.enlarge}</button></div></div></div>`;
}

const rating = (r: TechniqueCard["rating"]) => (r ? `<span class="tq-star">${ICON.star}<b>${decimal(String(r.average))}</b></span>` : "");

/**
 * The whole technique as a text for any agent, also one that is not connected to this Dada Page.
 * {{0}}, {{1}}… stand for the choices: the page writes what the person picked, else the examples.
 */
export function agentText(t: TechniqueFull, link: string): string {
  const need = (key: StackKey, n: Need) => {
    const said = [n.need && sentence(n.need), n.tested_with && tr`Testée avec : ${sentence(n.tested_with)}`, n.note && sentence(n.note)].filter(Boolean).join(" ");
    return `${STACK_LABEL[key]} : ${said}`;
  };
  const list = (items: string[]) => items.map((l) => `- ${l}`).join("\n");
  const parts = [
    tr`Suis cette technique avec moi : ${t.title}`,
    tr`Si tu es relié à notre Dada Page, appelle d'abord use_technique avec « ${t.id} » : tu auras la dernière version. Sinon, tout est ci-dessous.`,
    `${tr("Le but")}\n${t.summary}`,
    t.gives.length ? `${tr("Ce que je te donne")}\n${list(t.gives)}` : "",
    t.choices.length ? `${tr("Ce que je choisis (les exemples ne sont pas une limite)")}\n${t.choices.map((c, i) => `- ${c.name} : {{${i}}}`).join("\n")}` : "",
    STACK.some((k) => t.stack[k]) ? `${tr("Ce qu'il faut (un équivalent convient)")}\n${list(STACK.filter((k) => t.stack[k]).map((k) => need(k, t.stack[k]!)))}` : "",
    t.steps.length ? `${tr("Comment faire")}\n${t.steps.map((s, i) => `${i + 1}. ${s}`).join("\n")}` : "",
    t.watch.length ? `${tr("À surveiller")}\n${list(t.watch)}` : "",
    t.untried ? tr`Pas encore essayée sur : ${sentence(t.untried)}` : "",
    t.prompt ? `${tr("La consigne à donner au modèle. Remplace les mots entre crochets par mes choix.")}\n${t.prompt}` : "",
    tr("Avant de commencer, demande-moi ce qui manque, dis-moi ce que ça coûtera, puis attends mon accord. N'installe rien sans me le demander."),
    tr("À la fin, demande-moi combien d'étoiles je donne à cette technique, de 1 à 5."),
    tr`Sa page : ${link}`,
  ];
  return parts.filter(Boolean).join("\n\n");
}

export function mountTechniques(app: Express, deps: TechniquesDeps): void {
  const { techniques } = deps;
  const json = express.json({ limit: "512kb" });
  const viewer = (a: Actor): Viewer => ({ userId: a.user.id, workspaceId: a.workspaceId, role: a.role });
  const who = (a: Actor) => ({ agent: a.agent ? shownName(a.agent.name) : null });

  const api = (fn: (a: Actor, req: Request, res: Response) => unknown) => async (req: Request, res: Response) => {
    const a = await deps.actor(req);
    if (!a) return res.status(401).json({ error: "Sign in first." });
    try {
      const out = await fn(a, req, res);
      if (!res.headersSent) res.json(deps.access.sealJson(viewer(a), out));
    } catch (error) {
      if (error instanceof TechniqueError) return res.status(error.status).json({ error: error.message, ...(error.code ? { code: error.code } : {}) });
      if (error instanceof Error && typeof (error as { status?: unknown }).status === "number") return res.status((error as unknown as { status: number }).status).json({ error: error.message });
      throw error;
    }
  };
  const id = (req: Request) => String(req.params.id);

  app.get("/id/api/techniques/count", api((a) => ({ count: techniques.count(viewer(a)), team: a.role !== "guest" })));
  app.get("/id/api/techniques", api((a, req) => ({ techniques: techniques.list(viewer(a), { q: req.query.q as string | undefined, result: req.query.result as string | undefined }) })));
  app.get("/id/api/techniques/:id", api((a, req) => ({ technique: techniques.get(viewer(a), id(req), Number(req.query.version) || undefined) })));
  app.post(
    "/id/api/techniques",
    json,
    api(async (a, req, res) => {
      const out = await techniques.create(viewer(a), who(a), req.body ?? {});
      res.status(201);
      return out;
    }),
  );
  app.patch("/id/api/techniques/:id", json, api((a, req) => techniques.change(viewer(a), who(a), id(req), req.body ?? {})));
  app.delete("/id/api/techniques/:id", api((a, req) => ({ removed: techniques.remove(viewer(a), id(req)) })));
  app.post("/id/api/techniques/:id/restore", api((a, req) => ({ technique: techniques.restore(viewer(a), id(req)) })));
  app.post("/id/api/techniques/:id/use", json, api((a, req) => ({ technique: techniques.use(viewer(a), who(a), id(req), req.body ?? {}) })));
  app.post("/id/api/techniques/:id/rate", json, api(async (a, req) => ({ technique: await techniques.rate(viewer(a), who(a), id(req), req.body ?? {}) })));

  app.get("/id/techniques-app/:file", (req, res) => {
    const file = String(req.params.file);
    if (!/^techniques\.(js|css)$/.test(file)) return res.status(404).end();
    res.type(file.endsWith(".js") ? "js" : "css").set("Cache-Control", "no-cache").send(asset(file));
  });

  // ---------- the pages ----------

  const embedded = (req: Request) => req.query.embed === "1";
  const q = (req: Request) => (embedded(req) ? "?embed=1" : "");
  const html = (fn: (a: Actor, req: Request) => { title: string; body: string; up?: string }) => async (req: Request, res: Response) => {
    const a = await deps.actor(req);
    if (!a) return res.redirect(`/id/login?next=${encodeURIComponent(req.originalUrl)}`);
    const send = (status: number, out: { title: string; body: string; up?: string }) =>
      res
        .status(status)
        .type("html")
        .set("Cache-Control", "no-store")
        .send(deps.access.sealFor(viewer(a), page({ ...out, user: a.user, full: true, embed: embedded(req), body: `<link rel="stylesheet" href="/id/techniques-app/techniques.css">${out.body}<script src="/id/techniques-app/techniques.js"></script>` })));
    try {
      send(200, fn(a, req));
    } catch (error) {
      if (!(error instanceof TechniqueError)) throw error;
      const said = error.status === 403 ? tr("Les techniques sont réservées à l'équipe.") : tr("Cette technique est introuvable. Elle a peut-être été retirée.");
      send(error.status, { title: tr("Techniques"), up: error.status === 404 ? "/id/techniques" : undefined, body: errorBox(said) });
    }
  };

  app.get(
    "/id/techniques",
    html((a, req) => {
      const v = viewer(a);
      const list = techniques.list(v);
      const title = tr("Techniques");
      const gone = typeof req.query.removed === "string" ? techniques.removed(v, req.query.removed) : null;
      const undo = gone ? tr`<p class="tq-undo" role="status">« ${esc(gone.title)} » est retirée. <button type="button" class="tq-link" data-restore="${esc(gone.id)}">Annuler</button></p>` : "";
      const head = embedded(req) ? "" : `<h1 class="tq-h1">${title}</h1>`;
      if (!list.length) return { title, body: `<div class="tq">${head}${undo}${emptyBox()}</div>` };
      return { title, body: `<div class="tq">${head}${undo}${gallery(list, q(req))}</div>` };
    }),
  );
  app.get(
    "/id/techniques/:id",
    html((a, req) => {
      const t = techniques.get(viewer(a), id(req));
      return { title: t.title, up: "/id/techniques", body: sheet(t, `${deps.publicUrl}/id/techniques/${t.id}`) };
    }),
  );
}

function emptyBox(): string {
  const said = tr("Enregistre ce qu'on vient de faire comme une technique, pour qu'on puisse la reprendre dans un autre projet.");
  return tr`<div class="tq-zero">${ICON.technique}<h2>Aucune technique pour l'instant</h2><p>Quand une façon de faire marche bien, demande à ton agent de l'enregistrer. Toute l'équipe pourra la reprendre dans un autre projet.</p><p class="tq-say">${esc(said)}</p><button type="button" class="tq-btn" data-copy-this="${esc(said)}" data-done="Copié">Copier cette phrase</button></div>`;
}

function gallery(list: TechniqueCard[], query: string): string {
  const results = [...new Set(list.map((t) => t.result))].sort((x, y) => list.filter((t) => t.result === y).length - list.filter((t) => t.result === x).length);
  /** The words of a filter, the most common first. "Photo" and "photo" are one. */
  const values = (of: (t: TechniqueCard) => string[]) => {
    const seen = new Map<string, { label: string; n: number }>();
    for (const t of list)
      for (const w of of(t)) {
        const s = seen.get(plain(w)) ?? { label: capital(w), n: 0 };
        seen.set(plain(w), { ...s, n: s.n + 1 });
      }
    return [...seen].sort((x, y) => y[1].n - x[1].n).slice(0, 10);
  };
  const from = values((t) => (t.starts_from ? [t.starts_from] : []));
  const tools = values((t) => t.tools);
  const chip = (key: string, value: string, label: string, on = false) => `<button type="button" class="tq-chip" aria-pressed="${on}" data-filter="${key}" data-value="${esc(value)}">${esc(label)}</button>`;
  const group = (label: string, chips: string) => (chips ? `<p>${label}</p><div>${chips}</div>` : "");
  const pop = [
    group(tr("Je pars de"), from.map(([k, s]) => chip("from", k, s.label)).join("")),
    group(tr("Avec"), tools.map(([k, s]) => chip("tool", k, s.label)).join("")),
    list.some((t) => t.ordinary_computer) ? group(tr("Machine"), chip("machine", "1", tr("Mon ordinateur suffit"))) : "",
    group(tr("En premier"), chip("sort", "uses", tr("Les plus utilisées"), true) + (list.some((t) => t.rating) ? chip("sort", "stars", tr("Les mieux notées")) : "") + chip("sort", "new", tr("Les plus récentes"))),
  ].join("");
  const card = (t: TechniqueCard) => {
    const words = plain([t.title, t.summary, t.starts_from, ...t.tools, RESULT_LABEL[t.result], t.created_by.name].filter(Boolean).join(" "));
    const meta = [rating(t.rating), t.uses ? `<span>${tr`Utilisée ${times(t.uses)}`}</span>` : `<span>${tr("Pas encore utilisée")}</span>`].filter(Boolean).join("");
    return `<a class="tq-card" href="/id/techniques/${esc(t.id)}${query}" data-result="${t.result}" data-from="${esc(plain(t.starts_from ?? ""))}" data-tools="${esc(t.tools.map(plain).join("|"))}" data-machine="${t.ordinary_computer ? 1 : ""}" data-uses="${t.uses}" data-stars="${t.rating?.average ?? 0}" data-new="${Date.parse(t.updated_at)}" data-words="${esc(words)}">${still(t.picture)}<span class="tq-card-b"><b>${esc(t.title)}</b><span class="tq-meta">${meta}</span></span></a>`;
  };
  const tabs = results.length > 1 ? [`<button type="button" class="tq-tab" aria-pressed="true" data-result="">${tr("Tout")}</button>`, ...results.map((r) => `<button type="button" class="tq-tab" aria-pressed="false" data-result="${r}">${RESULT_LABEL[r]}</button>`)].join("") : "";
  return tr`<div class="tq-bar"><div class="tq-tabs" role="group" aria-label="Ce que la technique donne">${tabs}</div><span class="tq-on" data-close-icon="${esc(ICON.close)}" data-label="Enlever ce filtre"></span><label class="tq-find">${ICON.search}<input type="search" placeholder="Chercher une technique" aria-label="Chercher une technique" autocomplete="off"></label><span class="tq-filter"><button type="button" class="tq-b" aria-haspopup="dialog" aria-expanded="false">${ICON.filter}${tr("Filtrer")}</button><div class="tq-pop" role="dialog" aria-label="Filtrer" hidden>${pop}</div></span></div>
<div class="tq-grid">${list.map(card).join("")}</div><p class="tq-none" hidden>Aucune technique pour ça.</p>`;
}

function sheet(t: TechniqueFull, link: string): string {
  const uses = t.uses ? tr`Utilisée <b>${times(t.uses)}</b>` : tr("Pas encore utilisée");
  const stat = `${t.rating ? `${rating(t.rating)}<span class="tq-dot">·</span>` : ""}<span>${uses}</span>${t.rating ? "" : `<span class="tq-dot">·</span><span>${tr("Pas encore notée")}</span>`}`;
  const picks = t.choices.length
    ? tr`<div class="tq-picks" role="group" aria-label="Tu choisis">${t.choices
        .map((c, i) => `<div data-choice="${i}"><span>${esc(capital(c.name))}</span><p>${c.examples.length ? c.examples.map((e) => `<button type="button" class="tq-pick" aria-pressed="false">${esc(e)}</button>`).join("") : `<i>${tr("à toi de dire")}</i>`}</p></div>`)
        .join("")}</div>`
    : "";
  const examples = t.choices.map((c) => (c.examples.length ? tr`par exemple ${c.examples.join(", ")}` : tr("à me demander")));
  const saved = [
    t.version > 1 ? tr`Version ${t.version}.` : "",
    t.created_agent ? tr`Enregistrée par ${esc(t.created_by.name)} avec ${esc(t.created_agent)}, le ${day(t.created_at)}.` : tr`Enregistrée par ${esc(t.created_by.name)}, le ${day(t.created_at)}.`,
    t.born_in ? tr`Née dans <a href="/review?folder=${encodeURIComponent(t.born_in.id)}">${esc(t.born_in.name)}</a>.` : "",
  ]
    .filter(Boolean)
    .join(" ");
  const stars = (n: number | null) =>
    [1, 2, 3, 4, 5].map((i) => `<button type="button" class="${n && i <= n ? "on" : ""}" data-stars="${i}" aria-label="${esc(tr`${i} sur 5`)}">${full(STAR, 22)}</button>`).join("");
  const mine = t.mine.used ? tr`<div class="tq-mine"><span>Ta note</span><div class="tq-stars" data-mine="${t.mine.stars ?? 0}">${stars(t.mine.stars)}</div></div>` : "";

  const tried = t.tried_on.length
    ? tr`<section><h2>Essayée sur</h2><div class="tq-tried">${t.tried_on
        .slice(0, 12)
        .map((x) => `<div>${x.picture ? still(x.picture) : ""}<b>${esc(x.subject)}</b>${x.project ? `<small>${esc(x.project.name)}</small>` : ""}${x.words ? `<small>${quoted(esc(x.words))}</small>` : ""}</div>`)
        .join("")}</div>${t.tried_elsewhere ? `<p class="tq-note">${t.tried_elsewhere > 1 ? tr`Et ${t.tried_elsewhere} essais dans des projets que tu ne vois pas.` : tr("Et un essai dans un projet que tu ne vois pas.")}</p>` : ""}</section>`
    : "";
  const need = (key: StackKey) => {
    const n = t.stack[key];
    if (!n) return `<dt>${STACK_LABEL[key]}</dt><dd class="is-none">${tr("N'a pas été noté")}</dd>`;
    const first = n.need ?? n.tested_with ?? n.note!;
    const more = [n.need && n.tested_with ? tr`Testée avec ${esc(inside(n.tested_with))}` : "", n.note && n.note !== first ? esc(n.note) : ""].filter(Boolean).map((s) => `<small>${sentence(s)}</small>`);
    return `<dt>${STACK_LABEL[key]}</dt><dd>${esc(first)}${more.join("")}</dd>`;
  };
  const lines = (items: string[]) => (items.length === 1 ? `<p>${esc(items[0]!)}</p>` : `<ul>${items.map((l) => `<li>${esc(l)}</li>`).join("")}</ul>`);
  const part = (label: string, body: string) => (body ? `<h3>${label}</h3>${body}` : "");
  const left = [
    part(tr("Tu donnes"), t.gives.length ? lines(t.gives) : ""),
    part(tr("Les étapes"), t.steps.length ? `<ol>${t.steps.map((s) => `<li>${esc(s)}</li>`).join("")}</ol>` : `<p>${tr("N'a pas été noté")}</p>`),
    part(tr("À surveiller"), t.watch.length ? lines(t.watch) : ""),
  ].join("");
  const fold = (label: string, body: string) => `<details class="tq-fold"><summary>${ICON.chevron}${label}</summary>${body}</details>`;
  const prompt = t.prompt ? fold(tr("La consigne"), `<blockquote>${marked(t.prompt, t)}</blockquote>`) : "";
  const versions = t.versions.length > 1 ? fold(tr("Ce qui a changé"), `<ul class="tq-versions">${t.versions.map((x) => `<li><b>${tr`Version ${x.version}`}</b> ${x.change ? esc(sentence(x.change)) : x.version === 1 ? tr("La première.") : ""} <small>${esc(x.by)}, ${day(x.at)}</small></li>`).join("")}</ul>`) : "";
  const remove = t.can_change
    ? tr`<div class="tq-remove"><button type="button" class="tq-link" data-remove>Retirer cette technique</button><span hidden>La retirer pour toute l'équipe ? <button type="button" class="tq-link" data-remove-yes>Retirer</button> <button type="button" class="tq-link" data-remove-no>Garder</button></span></div>`
    : "";

  return tr`<article class="tq-sheet" data-id="${esc(t.id)}"><div class="tq-view">${big(t.picture, t.title)}</div>
<aside class="tq-side"><div><h1>${esc(t.title)}</h1><p class="tq-lead">${esc(t.summary)}</p><p class="tq-stat">${stat}</p>${picks}
<textarea hidden class="tq-text" data-examples="${esc(JSON.stringify(examples))}">${esc(agentText(t, link))}</textarea>
<button type="button" class="tq-btn is-main" data-use data-done="Copié. Colle-le dans ton agent.">Utiliser</button><button type="button" class="tq-btn" data-copy-this="${esc(link)}" data-done="Copié">Copier le lien</button>
<p class="tq-note">Copie la technique avec tes choix, à coller dans ton agent, dans le projet que tu veux.</p>${mine}
${t.untried ? tr`<p class="tq-note">Pas encore essayée sur : ${esc(sentence(t.untried))}</p>` : ""}<p class="tq-note">${saved}</p></div></aside>
<div class="tq-body">${tried}<section><h2>La méthode</h2><div class="tq-two"><div>${left}</div><div><h3>Il faut</h3><dl>${STACK.map(need).join("")}</dl></div></div>${prompt}${versions}</section>${remove}</div></article>`;
}

/** The prompt, with the words the person replaces brought out. */
function marked(prompt: string, t: Recipe): string {
  const names = new Set(t.choices.map((c) => plain(c.name)));
  return prompt
    .split(/(\[[^\]\n]{1,80}\])/)
    .map((part) => (part.startsWith("[") && names.has(plain(part.slice(1, -1))) ? `<mark>${esc(part.slice(1, -1))}</mark>` : esc(part)))
    .join("");
}
