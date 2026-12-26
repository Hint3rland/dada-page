import { createWriteStream, existsSync, renameSync, statfsSync, truncateSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";
import express, { type Express, type Request, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import type { Config } from "./config.ts";
import type { Store, User, Workspace } from "./db.ts";
import { emailHash, type HubSide } from "./hub.ts";
import { askPlace, isEmptyInstall, MoveError, Moves, newMoveId, readCode, sha256File, versionProblem, type Asked, type Incoming, type Outgoing, type Sending, type Welcome } from "./move.ts";
import { fmt } from "./storage-quota.ts";
import { copyField, errorBox, esc, page } from "./views.ts";
import type { Actor } from "./work-routes.ts";
import { locale, tr } from "./lang/index.ts";

/**
 * HTTP for moving a whole Dada Page (see move.ts).
 *
 *   GET  /id/move                 the owner's page (Réglages > Avancé)
 *   POST /id/move/send            one's own server: go to the organisation that gave this code
 *   POST /id/move/redirect        send visitors of the old address to the new one
 *   POST /id/move/receive         hosted: make a code, to receive an archive here
 *   POST /id/move/export          hosted: prepare the archive for one's own server
 *   POST /id/move/cancel          forget what is prepared
 *
 *   GET  /id/api/move             for agents: what this install is, what will not follow, where a move is
 *   POST /id/api/move/request     an agent asks; it returns the page where the owner confirms
 *
 * With the code's secret (Bearer), and nothing else:
 *   GET|POST|PUT /id/move/in/:id, POST …/done      the archive arrives, in parts
 *   GET /id/move/out/:id, …/about                  the archive leaves
 *
 * Owners only. An agent never starts, redirects or gets the code of an archive that leaves.
 */

export interface MoveRouteDeps {
  config: Config;
  store: Store;
  db: DatabaseSync;
  version: string;
  actor: (req: Request) => Promise<Actor | null>;
  requireUser: (req: Request, res: Response) => User | null;
  currentWorkspace: (req: Request, user: User) => { workspace: Workspace; role: string } | null;
  form: express.RequestHandler;
  sameOrigin: express.RequestHandler;
  /** The host, for a hosted organisation. Null on one's own server. */
  hub: HubSide | null;
  storage: () => { used: number; limit: number | null };
  /** The server's script runs every few minutes (update.sh --install-cron). */
  scriptOnline: () => boolean;
  fetch?: typeof fetch;
}

const STYLE = `<style>
.mv{max-width:560px}.mv h1{margin:0 0 4px}.mv .sub,.mv .mv-hint{color:var(--d-ink-2)}.mv .sub{margin:0 0 20px}.mv .mv-hint{font-size:13px;margin:12px 0 0}
.mv h2{font-family:var(--d-font);font-size:15px;font-weight:500;margin:28px 0 4px}.mv h2+p{margin:0 0 12px;color:var(--d-ink-2)}
.mv .acts{display:flex;gap:8px;align-items:center;margin-top:16px;flex-wrap:wrap}.mv .acts .btn{width:auto}.mv .acts form{margin:0}
.mv ul{padding-left:18px;margin:8px 0 0}.mv li{margin:0 0 6px}.mv .mv-box{padding:14px 16px;border:1px solid var(--d-line);border-radius:8px;margin:0 0 16px}.mv .mv-box b{font-weight:500}.mv .mv-box p{margin:4px 0 0}
.mv .bar{height:4px;border-radius:2px;background:var(--d-hover);overflow:hidden;margin:12px 0 0}.mv .bar i{display:block;height:100%;background:var(--d-ink)}
.mv dl{display:grid;grid-template-columns:auto 1fr;gap:6px 16px;margin:12px 0 0}.mv dt{color:var(--d-ink-2)}.mv dd{margin:0;overflow-wrap:anywhere}
</style>`;
const REFRESH = `<script>setTimeout(()=>location.reload(),8000)</script>`;
const size = (n = 0) => (n < 1e6 ? tr("Moins de 1 Mo") : fmt(n));
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n > 1 ? many : one}`;

export function mountMove(app: Express, deps: MoveRouteDeps): Moves {
  const { config, store, db, hub, form, sameOrigin } = deps;
  const moves = new Moves(config.dataDir);
  const f = deps.fetch ?? fetch;
  moves.sweep();
  setInterval(() => moves.sweep(), 3600_000).unref();
  const domain = new URL(config.publicUrl).host;

  const count = (table: string) => {
    try {
      return (db.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).get() as { n: number }).n;
    } catch {
      return 0;
    }
  };
  /** What the owner and their agent should know before. */
  const summary = () => {
    const ws = store.firstWorkspace();
    const people = ws ? store.members(ws.id).filter((m) => m.status === "active") : [];
    const drive = count("connections") > 0;
    return {
      side: hub ? ("hosted" as const) : ("selfhost" as const),
      name: ws?.name ?? "",
      version: deps.version,
      people: people.length,
      projects: count("lib_folders") ? (db.prepare("SELECT COUNT(*) AS n FROM lib_folders WHERE parent_id IS NULL").get() as { n: number }).n : 0,
      pages: count("lib_items"),
      media: count("media_files"),
      bytes: deps.storage().used,
      empty: isEmptyInstall(db),
      stays_behind: [
        tr("Chaque agent se reconnecte une fois, à la nouvelle adresse. Les clés permanentes suivent, l'adresse à leur donner change."),
        tr("Ce qui est modifié ici après le départ ne suit pas."),
        ...(drive ? [tr("Les outils reliés (Google Drive, Obsidian) sont à relier à nouveau.")] : []),
        ...(hub ? [tr("Sans envoi d'e-mails sur ton serveur, chaque personne reçoit de toi un lien pour choisir son mot de passe.")] : []),
      ],
    };
  };

  const owner = (req: Request, res: Response): User | null => {
    const user = deps.requireUser(req, res);
    if (!user) return null;
    if (deps.currentWorkspace(req, user)?.role !== "owner") {
      res.status(403).send(page({ title: tr("Avancé"), user, body: tr`${STYLE}<div class="mv"><h1>Avancé</h1><p class="sub">Seul un propriétaire peut déménager cette Dada Page.</p></div>` }));
      return null;
    }
    return user;
  };
  const askHost = async (id: string, action: "restore" | "export" | "redirect", more: object = {}) => {
    const r = await f(`${hub!.url}/id/cells/move`, {
      method: "POST",
      headers: { authorization: `Bearer ${hub!.cellToken}`, "content-type": "application/json" },
      body: JSON.stringify({ id, action, ...more }),
      signal: AbortSignal.timeout(15_000),
    });
    const out = (await r.json().catch(() => ({}))) as { error?: string };
    if (!r.ok) throw new MoveError(out.error ?? tr("L'hébergeur ne répond pas. Réessaie dans un moment."), r.status);
  };

  // ---------- the page ----------
  const sendingBox = (m: Sending): string => {
    const to = `<b>${esc(m.to.domain)}</b>`;
    const cmd = (c: string) => tr`<p class="mv-hint">Sur le serveur, dans le dossier d'installation :</p>${copyField("mv-cmd", c)}`;
    const cancel = tr`<form method="post" action="/id/move/cancel"><button class="btn">Annuler</button></form>`;
    if (m.status === "done")
      return tr`<div class="mv-box"><b>Tout est arrivé dans ${esc(m.to.domain)}.</b><p>Vérifie là-bas, puis renvoie l'ancienne adresse vers la nouvelle. Rien n'a été effacé ici.</p>
<div class="acts"><a class="btn" href="https://${esc(m.to.domain)}" target="_blank" rel="noopener">Ouvrir la nouvelle</a>${m.redirect ? "" : tr`<form method="post" action="/id/move/redirect"><button class="btn">Renvoyer l'ancienne adresse</button></form>`}</div>
${m.redirect === "requested" && !deps.scriptOnline() ? cmd("./move.sh redirect") : ""}${m.redirect ? tr`<p class="mv-hint">L'ancienne adresse va renvoyer vers la nouvelle. Pour revenir en arrière, sur le serveur : <code>./move.sh redirect off</code></p>` : ""}</div>`;
    if (m.status === "failed") return tr`<div class="mv-box"><b>Le déménagement s'est arrêté.</b><p>${esc(m.message ?? "")}</p><p>Rien n'a changé ici.</p><div class="acts">${cancel}</div></div>`;
    const text = {
      requested: deps.scriptOnline() ? tr("Le serveur commence dans quelques minutes.") : tr("Il reste à lancer l'envoi."),
      backup: tr("Le serveur prépare l'archive."),
      sending: tr`Envoi : ${fmt(m.sent ?? 0)} sur ${fmt(m.size ?? 0)}.`,
      restoring: tr("Tout est envoyé. La nouvelle organisation se met en place."),
    }[m.status];
    const bar = m.status === "sending" && m.size ? `<div class="bar"><i style="width:${Math.round(((m.sent ?? 0) / m.size) * 100)}%"></i></div>` : "";
    return tr`<div class="mv-box">Vers ${to}<p>${esc(text)}</p>${bar}${m.status === "requested" ? `${deps.scriptOnline() ? "" : cmd("./move.sh send")}<div class="acts">${cancel}</div>` : ""}</div>${REFRESH}`;
  };
  const incomingBox = (m: Incoming): string => {
    if (m.status === "waiting")
      return tr`<div class="mv-box"><b>Prête à recevoir</b><p>Copie ce code dans l'autre Dada Page, Réglages &gt; Avancé, ou donne-le à ton agent. Il marche deux jours et une seule fois.</p>${copyField("mv-in", m.code)}<div class="acts"><form method="post" action="/id/move/cancel"><button class="btn">Annuler</button></form></div></div>`;
    if (m.status === "failed") return tr`<div class="mv-box"><b>La réception s'est arrêtée.</b><p>${esc(m.message ?? "")}</p></div>`;
    if (m.status === "done") return tr`<div class="mv-box"><b>Le déménagement est terminé.</b><p>Tout ce qui était dans l'autre Dada Page est ici.</p></div>`;
    return `<div class="mv-box"><b>${m.status === "receiving" ? tr("L'archive arrive.") : tr("Mise en place.")}</b><p>${m.status === "receiving" ? tr`${fmt(moves.received())} sur ${fmt(m.size ?? 0)}.` : tr("Cette Dada Page va s'arrêter quelques minutes, puis revenir avec tout son contenu.")}</p></div>${REFRESH}`;
  };
  const outgoingBox = (m: Outgoing): string => {
    const again = tr`<form method="post" action="/id/move/cancel"><button class="btn">Effacer l'archive</button></form>`;
    if (m.status === "preparing") return tr`<div class="mv-box"><b>L'archive se prépare.</b><p>Cela prend quelques minutes. Tu peux fermer cette page.</p></div>${REFRESH}`;
    if (m.status === "failed") return tr`<div class="mv-box"><b>L'archive n'a pas pu être préparée.</b><p>${esc(m.message ?? "")}</p><div class="acts">${again}</div></div>`;
    const until = new Date(m.expires_at).toLocaleDateString(locale(), { timeZone: "Europe/Paris", day: "numeric", month: "long" });
    return tr`<div class="mv-box"><b>L'archive est prête</b><p>${size(m.size)}, gardée jusqu'au ${esc(until)}. Installe Dada Page sur ton serveur, puis lance cette commande dans le dossier d'installation :</p>${copyField("mv-out", `./move.sh receive '${m.code}'`)}
<p class="mv-hint">Cette commande donne accès à tout le contenu. Ne la partage qu'avec la personne qui gère le serveur.</p><div class="acts">${again}</div></div>`;
  };

  const render = (user: User, opts: { error?: string; code?: string; place?: Welcome } = {}): string => {
    const s = summary();
    const asked = moves.read<Asked>("ask.json");
    const sending = hub ? null : moves.read<Sending>("send.json");
    const incoming = hub ? moves.incoming() : null;
    const outgoing = hub ? moves.outgoing() : null;
    const banner = asked && !opts.place ? tr`<div class="mv-box"><b>${esc(asked.agent)} propose ${{ send: tr("de déménager vers l'offre hébergée"), receive: tr("de recevoir une Dada Page ici"), export: tr("de préparer l'archive pour ton serveur") }[asked.action]}.</b><p>Rien ne commence sans toi.</p></div>` : "";
    const leaves = `<ul>${s.stays_behind.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>`;
    let body: string;
    if (opts.place && opts.code) {
      const p = opts.place;
      body = tr`<h1>Vérifier avant de partir</h1><p class="sub">Tout est copié. Cette Dada Page reste telle quelle tant que tu ne la fermes pas.</p>
<dl><dt>De</dt><dd>${esc(domain)}</dd><dt>Vers</dt><dd>${esc(p.domain)}</dd><dt>Contenu</dt><dd>${plural(s.projects, tr("projet"), tr("projets"))}, ${plural(s.pages, "page")}, ${plural(s.media, tr("média"), tr("médias"))}, ${plural(s.people, tr("personne"), tr("personnes"))}</dd><dt>Taille</dt><dd>${size(s.bytes)}${p.limit ? tr` sur ${fmt(p.limit)} disponibles` : ""}</dd></dl>
<h2>À savoir</h2>${leaves}
<form method="post" action="/id/move/send"><input type="hidden" name="code" value="${esc(opts.code)}"><input type="hidden" name="go" value="1">
<div class="acts"><button class="btn primary">Déménager</button><a class="btn" href="/id/move">Retour</a></div></form>`;
    } else if (hub) {
      const busy = incoming && incoming.status !== "failed" && incoming.status !== "done";
      body = tr`<h1>Avancé</h1><p class="sub">Déménager toute cette Dada Page : projets, pages, versions, commentaires, médias et équipe.</p>${banner}${errorBox(opts.error)}
<h2>Vers ton propre serveur</h2><p>Nous préparons une archive. Une commande l'installe chez toi. Ton organisation reste ouverte ici.</p>
${outgoing ? outgoingBox(outgoing) : tr`<form method="post" action="/id/move/export"><div class="acts"><button class="btn">Préparer l'archive</button></div></form>`}
${outgoing?.status === "ready" ? tr`<h2>Quand tout marche chez toi</h2><p>Les anciens liens peuvent mener à ta nouvelle adresse, tant que ton abonnement est actif.</p>
<form method="post" action="/id/move/redirect"><label for="mv-d">Nouvelle adresse</label><input class="in" id="mv-d" name="domain" placeholder="pages.exemple.com" required><label for="mv-c">Domaine des pages</label><input class="in" id="mv-c" name="content" placeholder="exemple-pages.com" required><div class="acts"><button class="btn">Renvoyer l'ancienne adresse</button></div></form>` : ""}
<h2>Depuis ton propre serveur</h2><p>${s.empty || incoming ? tr("Amène ici une Dada Page que tu héberges.") : tr("Seule une organisation vide peut recevoir une Dada Page. Celle-ci a déjà du contenu : crées-en une autre dans ton compte.")}</p>
${incoming ? incomingBox(incoming) : ""}${s.empty && !busy ? tr`<form method="post" action="/id/move/receive"><div class="acts"><button class="btn">Préparer la réception</button></div></form>` : ""}`;
    } else {
      body = tr`<h1>Avancé</h1><p class="sub">Déménager toute cette Dada Page : projets, pages, versions, commentaires, médias et équipe.</p>${banner}${errorBox(opts.error)}
<h2>Vers l'offre hébergée</h2>${
        sending
          ? sendingBox(sending)
          : tr`<p>Nous gérons le serveur, les mises à jour et les sauvegardes. Dans ta nouvelle organisation, ouvre Réglages &gt; Avancé, prépare la réception, puis colle le code ici.</p>
<form method="post" action="/id/move/send"><label for="mv-code">Code de réception</label><input class="in" id="mv-code" name="code" autocomplete="off" required value="${esc(opts.code ?? asked?.code ?? "")}"><div class="acts"><button class="btn">Vérifier</button></div></form>`
      }
<h2>Depuis l'offre hébergée</h2><p>Dans ton organisation hébergée, Réglages &gt; Avancé prépare l'archive et donne la commande à lancer sur ce serveur.</p>`;
    }
    return page({ title: tr("Avancé"), user, body: `${STYLE}<div class="mv${opts.place ? "" : " home"}">${body}</div>` });
  };

  const back = (res: Response) => res.redirect(303, "/id/move");
  const fail = (res: Response, user: User, error: unknown, code?: string) => {
    if (!(error instanceof MoveError)) console.error("move:", error);
    const message = error instanceof MoveError ? error.message : tr("Ce code ne marche pas, ou l'autre Dada Page ne répond pas. Vérifie le code, puis réessaie.");
    res.status(400).send(render(user, { error: message, code }));
  };

  app.get("/id/move", (req, res) => {
    const user = owner(req, res);
    if (user) res.set("cache-control", "no-store").send(render(user));
  });

  app.post("/id/move/send", form, sameOrigin, async (req, res) => {
    const user = owner(req, res);
    if (!user) return;
    if (hub) return back(res);
    const raw = String(req.body?.code ?? "").trim();
    try {
      const now = moves.read<Sending>("send.json");
      if (now && !["requested", "failed", "done"].includes(now.status)) throw new MoveError(tr("Un déménagement est déjà en cours."));
      const code = readCode(raw, "in");
      const place = await askPlace(code, process.env.DADA_THEMES_ALLOW_PRIVATE_FETCH === "1");
      if (place.status !== "waiting" && place.status !== "receiving") throw new MoveError(tr("Ce code a déjà servi. Prépares-en un autre."));
      const old = versionProblem(deps.version, place.version);
      if (old) throw new MoveError(old);
      if (place.limit !== null && deps.storage().used > place.limit) throw new MoveError(tr`Il faut ${fmt(deps.storage().used)}, et la nouvelle organisation a ${fmt(place.limit)}. Ajoute l'option Stockage dans son abonnement, puis réessaie.`);
      if (req.body?.go !== "1") return res.set("cache-control", "no-store").send(render(user, { code: raw, place }));
      moves.write("send.json", { id: newMoveId(), code: raw, by: user.email, created_at: new Date().toISOString(), status: "requested", to: { org: place.org, domain: place.domain, content: place.content } } satisfies Sending);
      moves.remove("ask.json");
      back(res);
    } catch (error) {
      fail(res, user, error, raw);
    }
  });

  app.post("/id/move/receive", form, sameOrigin, (req, res) => {
    const user = owner(req, res);
    if (!user) return;
    try {
      const now = moves.incoming();
      if (!hub || now?.status === "restoring") return back(res);
      if (!isEmptyInstall(db)) throw new MoveError(tr("Cette organisation a déjà du contenu."));
      moves.prepareIncoming(config.publicUrl);
      moves.remove("ask.json");
      back(res);
    } catch (error) {
      fail(res, user, error);
    }
  });

  app.post("/id/move/export", form, sameOrigin, async (req, res) => {
    const user = owner(req, res);
    if (!user) return;
    if (!hub || moves.outgoing()?.status === "preparing") return back(res);
    const m = moves.prepareOutgoing(config.publicUrl);
    try {
      await askHost(m.id, "export");
      moves.remove("ask.json");
      back(res);
    } catch (error) {
      moves.remove("out.json");
      fail(res, user, error);
    }
  });

  app.post("/id/move/redirect", form, sameOrigin, async (req, res) => {
    const user = owner(req, res);
    if (!user) return;
    if (!hub) {
      const m = moves.read<Sending>("send.json");
      if (m?.status === "done" && !m.redirect) moves.write("send.json", { ...m, redirect: "requested" });
      return back(res);
    }
    try {
      await askHost(newMoveId(), "redirect", { domain: String(req.body?.domain ?? "").trim(), content: String(req.body?.content ?? "").trim() });
      res.send(page({ title: tr("Avancé"), user, body: tr`${STYLE}<div class="mv"><h1>C'est noté</h1><p class="sub">Dans une minute, cette adresse mènera à la nouvelle. Pour l'arrêter : ton compte Dada Page, page de cette organisation.</p></div>` }));
    } catch (error) {
      fail(res, user, error);
    }
  });

  app.post("/id/move/cancel", form, sameOrigin, (req, res) => {
    const user = owner(req, res);
    if (!user) return;
    const s = moves.read<Sending>("send.json");
    if (s && (s.status === "requested" || s.status === "failed")) moves.remove("send.json");
    if (moves.incoming()?.status !== "restoring") moves.remove("in.json", moves.part, moves.archive);
    const o = moves.outgoing();
    if (o && o.status !== "preparing") moves.remove("out.json", "out-result.json", `${o.id}.tar.gz`);
    moves.remove("ask.json");
    back(res);
  });

  // ---------- agents ----------
  const api = (h: (a: Actor, req: Request, res: Response) => void) => async (req: Request, res: Response) => {
    const a = await deps.actor(req);
    if (!a) return res.status(401).json({ error: "Not signed in." });
    if (a.role !== "owner") return res.status(403).json({ error: "Only an owner can move this Dada Page." });
    h(a, req, res);
  };
  app.get("/id/api/move", api((_a, _req, res) => {
    const s = moves.read<Sending>("send.json");
    const i = moves.incoming();
    const o = moves.outgoing();
    res.json({
      ...summary(),
      page: `${config.publicUrl}/review/settings/advanced`,
      script_online: hub ? null : deps.scriptOnline(),
      sending: hub || !s ? null : { status: s.status, to: s.to, sent: s.sent, size: s.size, message: s.message, redirect: s.redirect ?? null },
      // The code of an empty place: it lets an archive in, it shows nothing.
      receiving: i ? { status: i.status, code: i.status === "waiting" ? i.code : undefined, received: moves.received(), size: i.size, message: i.message, expires_at: i.expires_at } : null,
      // Not its code: that one opens everything in this organisation. The owner reads it on the page.
      archive: o ? { status: o.status, size: o.size, message: o.message, expires_at: o.expires_at } : null,
    });
  }));
  app.post("/id/api/move/request", express.json({ limit: "8kb" }), api((a, req, res) => {
    const action = String(req.body?.action ?? "") as Asked["action"];
    try {
      if (!["send", "receive", "export"].includes(action)) throw new MoveError("action: send, receive or export.");
      if (action === "send" ? hub : !hub) throw new MoveError(action === "send" ? "This organisation is hosted: use action \"export\" to go to one's own server." : "This is a self-hosted Dada Page: use action \"send\" to go to the hosted offer.");
      if (action === "receive" && !isEmptyInstall(db)) throw new MoveError("This organisation already has content. Only an empty one can receive a whole Dada Page.");
      const code = action === "send" && req.body?.code ? String(req.body.code).trim() : undefined;
      if (code) readCode(code, "in");
      moves.write("ask.json", { action, code, agent: a.agent?.name ?? tr("Ton agent"), at: new Date().toISOString() } satisfies Asked);
      res.json({ status: "waiting_for_person", confirm_url: `${config.publicUrl}/review/settings/advanced` });
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
    }
  }));

  // ---------- an archive arrives (hosted) ----------
  const bearer = (req: Request) => /^Bearer (.+)$/.exec(req.get("authorization") ?? "")?.[1] ?? "";
  const welcome = (m: Incoming): Welcome => ({
    org: store.firstWorkspace()?.name ?? "",
    domain,
    content: config.contentDomain ?? "",
    version: deps.version,
    status: m.status,
    received: moves.received(),
    limit: deps.storage().limit,
    message: m.message,
  });
  // Only refusals count: a fast server sends hundreds of parts a minute, and nobody can try secrets.
  app.use(["/id/move/in", "/id/move/out"], rateLimit({ windowMs: 60_000, limit: 60, skipSuccessfulRequests: true, standardHeaders: "draft-8", legacyHeaders: false, validate: { trustProxy: false } }));
  let writing = false;
  const arriving = (h: (m: Incoming, req: Request, res: Response) => Promise<unknown> | unknown) => async (req: Request, res: Response) => {
    const m = hub ? moves.incomingFor(String(req.params.id), bearer(req)) : null;
    if (!m) return res.status(404).json({ error: tr("Ce code ne marche pas ou plus.") });
    try {
      await h(m, req, res);
    } catch (error) {
      if (!(error instanceof MoveError)) console.error("move in:", error);
      if (!res.headersSent) res.status(error instanceof MoveError ? error.status : 500).json({ error: error instanceof MoveError ? error.message : tr("Erreur du serveur.") });
    }
  };
  app.get("/id/move/in/:id", arriving((m, _req, res) => res.json(welcome(m))));
  app.post("/id/move/in/:id", express.json({ limit: "64kb" }), arriving((m, req, res) => {
    const b = req.body as { size?: number; sha256?: string; version?: string; owners?: unknown };
    if (m.status !== "waiting" && m.status !== "receiving") throw new MoveError(tr("Ce code a déjà servi. Prépares-en un autre."));
    if (!isEmptyInstall(db)) throw new MoveError(tr("Cette organisation a maintenant du contenu : elle ne peut plus recevoir une Dada Page."));
    if (!Number.isSafeInteger(b.size) || b.size! <= 0 || !/^[a-f0-9]{64}$/.test(String(b.sha256))) throw new MoveError("Archive inconnue.");
    const old = versionProblem(String(b.version ?? ""), deps.version);
    if (old) throw new MoveError(old);
    const { limit } = deps.storage();
    if (limit !== null && b.size! > limit) throw new MoveError(tr`L'archive fait ${fmt(b.size!)}, et cette organisation a ${fmt(limit)}. Ajoute l'option Stockage dans son abonnement, puis recommence.`, 413);
    const mine = config.ownerEmail ?? null;
    if (mine && !(Array.isArray(b.owners) && b.owners.includes(emailHash(mine)))) throw new MoveError(tr`${mine} doit être propriétaire de l'ancienne Dada Page. Ajoute cette personne là-bas, puis recommence.`);
    // Another archive than the one begun: start from zero.
    if (m.sha256 !== b.sha256) moves.remove(moves.part);
    // The archive, then what it holds, side by side for a while. Other organisations share this disk.
    const disk = statfsSync(moves.dir);
    if (disk.bavail * disk.bsize < b.size! * 2 - moves.received() + 2e9) throw new MoveError(tr("Il n'y a pas assez de place sur le serveur pour l'instant. Rien n'a changé. Écris au support, puis réessaie."), 507);
    moves.write("in.json", { ...m, status: "receiving", size: b.size, sha256: b.sha256 });
    res.json({ received: moves.received() });
  }));
  app.put("/id/move/in/:id", arriving(async (m, req, res) => {
    if (m.status !== "receiving") throw new MoveError(tr("Rien n'est attendu."));
    const have = moves.received();
    if (writing || Number(req.query.offset) !== have) throw new MoveError(tr("Pas à cet endroit."), 409);
    writing = true;
    let room = m.size! - have;
    try {
      const guard = new Transform({
        transform(chunk: Buffer, _enc, cb) {
          room -= chunk.length;
          cb(room < 0 ? new MoveError(tr("L'archive est plus grande que prévu."), 413) : null, chunk);
        },
      });
      await pipeline(req, guard, createWriteStream(join(moves.dir, moves.part), { flags: "a", mode: 0o600 }));
    } catch (error) {
      if (moves.received() > have && error instanceof MoveError) truncateSync(join(moves.dir, moves.part), have);
      throw error;
    } finally {
      writing = false;
    }
    res.json({ received: moves.received() });
  }));
  app.post("/id/move/in/:id/done", arriving(async (m, _req, res) => {
    if (m.status === "restoring" || m.status === "done") return res.json({ status: m.status });
    if (m.status !== "receiving" || moves.received() !== m.size || writing) throw new MoveError(tr("L'archive n'est pas complète."), 409);
    writing = true;
    try {
      if ((await sha256File(join(moves.dir, moves.part))) !== m.sha256) {
        moves.remove(moves.part);
        throw new MoveError(tr("L'archive est arrivée abîmée. Recommence l'envoi."));
      }
      renameSync(join(moves.dir, moves.part), join(moves.dir, moves.archive));
      try {
        moves.write("in.json", { ...m, status: "restoring" });
        await askHost(m.id, "restore", { max_bytes: deps.storage().limit });
      } catch (error) {
        renameSync(join(moves.dir, moves.archive), join(moves.dir, moves.part));
        moves.write("in.json", m);
        throw error instanceof MoveError ? new MoveError(error.message, 502) : error;
      }
      res.json({ status: "restoring" });
    } finally {
      writing = false;
    }
  }));

  // ---------- an archive leaves (hosted) ----------
  const leaving = (req: Request, res: Response): Outgoing | null => {
    const m = hub ? moves.outgoingFor(String(req.params.id), bearer(req)) : null;
    if (!m) res.status(404).json({ error: "This code does not work, or no longer." });
    return m;
  };
  app.get("/id/move/out/:id/about", (req, res) => {
    const m = leaving(req, res);
    if (m) res.json({ status: m.status, size: m.size, sha256: m.sha256, message: m.message });
  });
  app.get("/id/move/out/:id", (req, res) => {
    const m = leaving(req, res);
    if (!m) return;
    const file = `${m.id}.tar.gz`;
    if (m.status !== "ready" || !existsSync(join(moves.dir, file))) return res.status(409).json({ error: "The archive is not ready." });
    res.set({ "cache-control": "no-store", "content-type": "application/gzip" }).sendFile(file, { root: moves.dir, dotfiles: "deny", cacheControl: false });
  });
  return moves;
}
