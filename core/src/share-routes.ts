import express, { type Express, type NextFunction, type Request, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { readFileSync } from "node:fs";
import type { Role, Store, User, Workspace } from "./db.ts";
import { ExportError, formatsFor, type Exporter, type ExportFormat } from "./export.ts";
import { markdownToHtml } from "./export-doc.ts";
import { sendExports } from "./export-routes.ts";
import type { Item, Library, Viewer } from "./library.ts";
import { browserTr, lang, SCRIPT_CACHE, tr } from "./lang/index.ts";
import { shareCodeMail, shareInviteMail, type Mailer } from "./mail.ts";
import { emailAllowed, LEVELS, Limits, plainEmail, sharedKind, ShareError, type ShareLink, type ShareLinks } from "./share-links.ts";
import { esc, FAVICON, FONTS, logoSvg, PRODUCT, TOKENS, WHEN_JS } from "./views.ts";
import { refusesViews } from "./page-views.ts";
import { isWorkflow } from "./workflow.ts";
import { explained, refusal, setNoViews, type ViewsDesk } from "./page-views-routes.ts";
import type { Actor } from "./work-routes.ts";

/**
 * Sharing a Doc, a Sheet, a Canvas, a Web page or a Deck.
 *
 * In the app, for a signed-in person (never an agent: opening a page to the outside is a person's choice):
 *   GET /id/share.js                  the "Share" window: window.dadaShare.open({kind, ref})
 *   GET /id/api/share/:kind/:ref      what the window shows
 *   PUT /id/api/share/:kind/:ref      {active?, lock?, allowed?, remove?, levels?, password?, expires_at?, allow_download?}
 *   POST /id/api/share/:kind/:ref/invite   {to: [addresses], level?, message?}: each one gets an e-mail
 *
 * For whoever has the link:
 *   GET  /id/s/:token                 the page, read only, or its lock. Someone of the team lands in the app
 *                                     (?view=1: see it as a visitor; ?invited=1, in the e-mail: asks for the address
 *                                     first, when the link alone gives less than the invitation).
 *   POST /id/s/:token/password|email|code|restart   the lock's forms
 *   GET  /id/s/:token/get/:format     a download, when allowed
 *   GET  /id/s/:token/file/:name      a picture of the document
 *   GET  /id/s/:token/page            a Web page or a Deck itself, for the frame that shows it
 *   GET, POST /id/s/:token/views      what the team sees of their openings (page-views.ts), and refusing it
 *
 * The visitor's page runs no script at all (see VIEW_POLICY). Someone invited to comment, suggest or edit does not stay
 * on it: once their code is accepted, they are signed in and go to the real page (see welcome).
 */
export interface ShareDeps {
  links: ShareLinks;
  /** Counts the visitors' openings, and shows them to the team. */
  desk: ViewsDesk;
  store: Store;
  library: Library;
  exporter: Exporter;
  mailer: Mailer | null;
  publicUrl: string;
  sameOrigin: express.RequestHandler;
  form: express.RequestHandler;
  currentUser: (req: Request) => User | null;
  currentWorkspace: (user: User, req: Request) => { workspace: Workspace; role: Role } | null;
  /** Opens a session for this person (null: they have one) and goes to this team. */
  enter: (res: Response, user: User | null, workspaceId: string) => void;
  /** A file kept with a document, read through the connector. */
  docFile: (user: User, ref: string, name: string) => Promise<globalThis.Response | null>;
  /** Adds the keys of the project's private files to a page about to be shown (see media-access.ts). */
  seal: (item: Item, html: string) => string;
}

const VIEW_POLICY = "default-src 'none'; img-src 'self' https: data:; media-src 'self' https:; style-src 'unsafe-inline'; font-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";
/** A Web page and a Deck run their own code: in a frame without our origin, so without the visitor's cookies or account here. */
const SANDBOX = "allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-downloads";
/** The formats a visitor may take away. Not "pdf": the page itself is made to be printed. */
const NO_PDF = (f: { format: ExportFormat }) => f.format !== "pdf";
/** In the frame, a link to another page opens a new tab: the frame shows this page only. */
const LINKS_OUT = `<script>addEventListener("click",(e)=>{const a=e.target.closest?.("a[href]");if(a&&!a.target&&String(a.href).split("#")[0]!==location.href.split("#")[0])a.target="_blank"},true)</script>`;
const PANEL_JS = readFileSync(new URL("./assets/share-panel.js", import.meta.url), "utf8");

function cookie(req: Request, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const eq = part.indexOf("=");
    if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return undefined;
}

export function mountShare(app: Express, deps: ShareDeps): void {
  const { links, store, library, exporter } = deps;
  const secure = deps.publicUrl.startsWith("https://");
  const limits = new Limits();
  const linkUrl = (l: ShareLink) => `${deps.publicUrl}/id/s/${l.token}`;

  // ---------- the window in the app ----------
  app.get("/id/share.js", (_req, res) => {
    res.type("text/javascript").set(SCRIPT_CACHE).send(`(() => {\n${browserTr()}${WHEN_JS}${PANEL_JS}\n})();`);
  });

  const describe = (viewer: Viewer, item: Item) => {
    const caps = library.capsAt(viewer, item.folder_id);
    const link = links.of(item.workspace_id, sharedKind(item.kind)!, item.ref);
    const canLink = caps.has("edit") && !isWorkflow(item.ref);
    const project = item.folder_id && library.seesPlace(viewer, item) ? library.pathOf(item.folder_id)[0] : undefined;
    return {
      title: item.title,
      app_url: `${deps.publicUrl}/id/library/go/${item.id}`,
      team: store.workspace(item.workspace_id)?.name ?? "",
      project: project ? { id: project.id, name: project.name } : null,
      can_link: canLink,
      can_mail: deps.mailer !== null,
      // What someone invited here may be given.
      may: LEVELS[sharedKind(item.kind)!],
      // Only those who may change the link see its address and its password.
      link:
        canLink && link
          ? {
              url: linkUrl(link),
              active: link.active,
              ended: link.expires_at !== null && Date.parse(link.expires_at) <= Date.now(),
              lock: link.lock,
              allowed: link.allowed,
              levels: link.levels,
              // Someone who refused to be counted is not told apart from someone who has not come. Known only for coming, thanks to
              // their domain, they are not there at all.
              guests: links.guests(link).filter((e) => !deps.desk.views.refused(e)),
              people: links.people(link).flatMap((p) => {
                if (!deps.desk.views.refused(p.entry)) return [{ ...p, refused: false }];
                return link.allowed.includes(p.entry) ? [{ ...p, opened_at: null, refused: true }] : [];
              }),
              password: links.passwordOf(link),
              expires_at: link.expires_at,
              allow_download: link.allow_download,
            }
          : null,
      views: deps.desk.ofPage(viewer, item),
    };
  };
  const api =
    (fn: (viewer: Viewer, item: Item, req: Request) => unknown) =>
    async (req: Request, res: Response): Promise<void> => {
      const user = deps.currentUser(req);
      const ws = user && deps.currentWorkspace(user, req);
      if (!user || !ws) return void res.status(401).json({ error: "Sign in first." });
      const viewer: Viewer = { userId: user.id, workspaceId: ws.workspace.id, role: ws.role };
      const kind = sharedKind(String(req.params.kind));
      const item = kind && library.lineOf(viewer.workspaceId, kind, String(req.params.ref));
      if (!item || !library.canSeeItem(viewer, item)) return void res.status(404).json({ error: "Not found." });
      try {
        res.set("Cache-Control", "no-store").json(await fn(viewer, item, req));
      } catch (error) {
        if (!(error instanceof ShareError)) throw error;
        res.status(error.status).json({ error: error.message });
      }
    };
  app.get("/id/api/share/:kind/:ref", api(describe));
  const mustShare = (viewer: Viewer, item: Item) => {
    if (!library.allowed(viewer, item.folder_id, "edit")) throw new ShareError(403, tr("Ton rôle dans ce projet ne permet pas de partager cette page."));
  };
  const at = (viewer: Viewer, item: Item) => ({ workspaceId: item.workspace_id, kind: sharedKind(item.kind)!, ref: item.ref, by: viewer.userId });
  /** Someone of the project is there already: nothing to invite them to. */
  const mustBeOutside = (item: Item, emails: string[]) => {
    for (const email of emails) {
      const known = store.userByEmail(email);
      const m = known && store.membership(item.workspace_id, known.id);
      if (known && m?.status === "active" && library.seesPlace({ userId: known.id, workspaceId: item.workspace_id, role: m.role }, item)) throw new ShareError(400, tr`${known.name || email} a déjà accès.`);
    }
  };
  /** Writes to people of the list. Gives the addresses whose e-mail did not leave. */
  const write = async (viewer: Viewer, item: Item, link: ShareLink, emails: string[], message: string | null): Promise<string[]> => {
    const { mailer } = deps;
    if (!mailer) return emails;
    const inviter = store.userById(viewer.userId)?.name || PRODUCT;
    const team = store.workspace(item.workspace_id)?.name ?? inviter;
    const went = await Promise.all(
      emails.map(async (email) => {
        // Sending to the same address again and again does not flood its owner.
        if (!limits.within(`invite ${link.id} ${email}`, 3, 24 * 60) || !limits.within(`invites ${link.id}`, 200, 60)) return false;
        // What the link alone gives to anyone needs no code.
        const code = link.lock !== "public" || links.levelOf(link, email) !== "view";
        const url = linkUrl(link);
        try {
          await mailer.send(shareInviteMail(PRODUCT, email, { inviter, title: item.title, team, link: code ? `${url}?invited=1` : url, about: `${url}/views${code ? "?invited=1" : ""}`, message, code }));
        } catch (error) {
          console.error("mail:", error);
          return false;
        }
        links.sent(link, email);
        return true;
      }),
    );
    return emails.filter((_, i) => !went[i]);
  };
  app.put(
    "/id/api/share/:kind/:ref",
    express.json({ limit: "64kb" }),
    deps.sameOrigin,
    api((viewer, item, req) => {
      mustShare(viewer, item);
      const b = { ...((req.body ?? {}) as Record<string, unknown>) };
      if (b.lock === "email" && !deps.mailer) throw new ShareError(400, tr("Ce serveur n'envoie pas d'e-mails : choisis un mot de passe."));
      const before = links.of(item.workspace_id, sharedKind(item.kind)!, item.ref)?.allowed ?? [];
      // One person at a time: a window left open elsewhere never brings back someone who was removed.
      if (typeof b.remove === "string") b.allowed = before.filter((e) => e !== plainEmail(String(b.remove)));
      if (Array.isArray(b.allowed)) mustBeOutside(item, b.allowed.map((x) => plainEmail(String(x))).filter((e) => !before.includes(e)));
      const link = links.save(at(viewer, item), b);
      void write(viewer, item, link, links.toInvite(link), null);
      return describe(viewer, item);
    }),
  );
  app.post(
    "/id/api/share/:kind/:ref/invite",
    express.json({ limit: "64kb" }),
    deps.sameOrigin,
    api(async (viewer, item, req) => {
      mustShare(viewer, item);
      if (!deps.mailer) throw new ShareError(400, tr("Ce serveur n'envoie pas d'e-mails : choisis un mot de passe."));
      const b = (req.body ?? {}) as Record<string, unknown>;
      const to = [...new Set((Array.isArray(b.to) ? b.to : []).map((x) => plainEmail(String(x))).filter(Boolean))];
      if (!to.length) throw new ShareError(400, tr("Écris une adresse e-mail."));
      if (to.length > 30) throw new ShareError(400, tr("30 adresses à la fois, au plus."));
      const message = String(b.message ?? "").trim();
      if (message.length > 1000) throw new ShareError(400, tr("Ce message est trop long : 1 000 caractères au plus."));
      mustBeOutside(item, to);
      const link = links.invite(at(viewer, item), to, b.level ?? "view");
      links.toInvite(link);
      const unsent = await write(viewer, item, link, to.filter((e) => !e.startsWith("@")), message || null);
      return { ...describe(viewer, item), unsent };
    }),
  );

  // ---------- the visitor's side ----------
  const passCookie = (l: ShareLink) => `dada_s_${l.id.slice(4)}`;
  const waitCookie = (l: ShareLink) => `dada_w_${l.id.slice(4)}`;
  const setCookie = (res: Response, l: ShareLink, name: string, value: string, maxAge: number) =>
    res.cookie(name, value, { httpOnly: true, secure, sameSite: "lax", path: `/id/s/${l.token}`, maxAge });

  interface Visit {
    link: ShareLink;
    item: Item;
    /** Reads the content: the person who made the link, or the team's owner when they left. */
    reader: Actor;
  }
  const find = (token: string): Visit | null => {
    const link = /^[\w-]{22}$/.test(token) ? links.byToken(token) : null;
    const item = link && library.lineOf(link.workspace_id, link.kind, link.ref);
    // In the archives: the link waits closed, and works again if the page comes back.
    if (!link || !item || isWorkflow(item.ref) || library.isGone(item.ref, [item.kind])) return null;
    const active = store.members(link.workspace_id).filter((m) => m.status === "active");
    // The page is read as this person: someone taken out of its project no longer opens it, the owner does.
    const sees = (m: (typeof active)[number]) => library.seesPlace({ userId: m.id, workspaceId: link.workspace_id, role: m.role }, item);
    const by = active.find((m) => m.id === link.created_by && sees(m)) ?? active.find((m) => m.role === "owner");
    const user = by && store.userById(by.id);
    return by && user ? { link, item, reader: { user, workspaceId: link.workspace_id, role: by.role, agent: null } } : null;
  };

  const quiet = (_req: Request, res: Response, next: NextFunction) => {
    // "same-origin": the lock's own forms still say where they come from; other sites learn nothing of the address.
    res.set({ "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow", "Referrer-Policy": "same-origin", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": VIEW_POLICY });
    next();
  };
  const reads = rateLimit({ windowMs: 60_000, limit: 300, standardHeaders: "draft-8", legacyHeaders: false, validate: { trustProxy: false } });
  const tries = rateLimit({ windowMs: 60_000, limit: 20, standardHeaders: "draft-8", legacyHeaders: false, validate: { trustProxy: false } });
  app.use("/id/s", quiet, reads);

  const teamOf = (v: Visit) => store.workspace(v.link.workspace_id)?.name ?? PRODUCT;
  const gone = () => plain("link", tr("Lien fermé"), tr`<h1>Ce lien ne marche plus</h1><p>Il a été fermé, ou l'adresse n'est pas complète. Demande un nouveau lien à la personne qui te l'a envoyé.</p>`);
  const lock = (v: Visit, step: "email" | "password", waiting: string | null, error?: string): string => {
    /** What else opens it: the password, a code, or nothing at all. */
    const other =
      step === "password"
        ? deps.mailer && `<a href="/id/s/${v.link.token}?invited=1">${tr("Invité par e-mail ? Reçois un code")}</a>`
        : v.link.lock !== "email" && `<a href="/id/s/${v.link.token}">${v.link.lock === "password" ? tr("J'ai le mot de passe") : tr("Lire sans donner mon adresse")}</a>`;
    const way = other ? `<p class="way">${other}</p>` : "";
    const to = `/id/s/${v.link.token}`;
    const wrong = error ? `<p class="bad" role="alert">${esc(error)}</p>` : "";
    const title = tr`${esc(teamOf(v))} partage une page avec toi`;
    if (step === "password")
      return plain(
        "key",
        tr("Page protégée"),
        tr`<h1>${title}</h1><p>Tape le mot de passe reçu avec le lien.</p>
<form method="post" action="${to}/password"><input name="password" type="password" autocomplete="off" maxlength="200" placeholder="Mot de passe" aria-label="Mot de passe" required autofocus>${wrong}<button>Ouvrir</button></form>${way}
<p class="fine">${esc(teamOf(v))} compte les ouvertures, sans ton nom. <a href="${to}/views">En savoir plus</a></p>`,
      );
    if (waiting)
      return plain(
        "mail",
        tr("Page protégée"),
        tr`<h1>Regarde tes e-mails</h1><p>Si <b>${esc(waiting)}</b> a accès à cette page, un code à 8 chiffres vient d'y être envoyé.</p>
<form method="post" action="${to}/code"><input class="code" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="9" placeholder="0000 0000" aria-label="Code" required autofocus>${wrong}<button>Ouvrir</button></form>
<form method="post" action="${to}/restart"><button class="quiet">Changer d'adresse</button></form>`,
      );
    return plain(
      "mail",
      tr("Page protégée"),
      tr`<h1>${title}</h1><p>Donne ton adresse e-mail pour recevoir un code.</p>
<form method="post" action="${to}/email"><input name="email" type="email" autocomplete="email" maxlength="254" placeholder="nom@exemple.com" aria-label="E-mail" required autofocus>${wrong}<button>Recevoir un code</button></form>${way}
<p class="fine">${esc(teamOf(v))} verra ton adresse et quand tu ouvres cette page. <a href="${to}/views">En savoir plus</a></p>`,
    );
  };

  /** The address this visitor proved with a code. */
  const proven = (v: Visit, req: Request): string | null => links.proven(v.link, links.readPass(cookie(req, passCookie(v.link))));
  /** They come from an invitation that gives more than the link alone: the page asks for their address first. */
  const comesInvited = (v: Visit, req: Request): boolean => req.query.invited === "1" && deps.mailer !== null && !proven(v, req) && (v.link.lock !== "public" || Object.keys(v.link.levels).length > 0);

  /** Finds the link and checks its lock. Answers by itself unless the page is open. `part`: something the page shows, which may bring a ticket. */
  const enter = (req: Request, res: Response, part = false): Visit | null => {
    const v = find(String(req.params.token));
    if (!v) return void res.status(404).send(gone()), null;
    const ticket = part && typeof req.query.k === "string" ? req.query.k : undefined;
    const decision = links.decide(v.link, links.readPass(ticket) ?? links.readPass(cookie(req, passCookie(v.link))));
    const invited = !part && decision !== "inactive" && comesInvited(v, req);
    if (decision === "open" && !invited) return v;
    if (decision === "inactive") res.status(410).send(gone());
    else if (part) res.status(401).end();
    else {
      const step = invited ? "email" : (decision as "email" | "password");
      res.status(401).send(lock(v, step, step === "email" ? links.readWaiting(v.link, cookie(req, waitCookie(v.link))) : null));
    }
    return null;
  };

  const realPage = (v: Visit) => `/id/library/go/${encodeURIComponent(v.item.id)}`;
  /** This account in the link's team: its member, or a guest with nothing yet. Null for someone put out of the team. */
  const viewerIn = (v: Visit, user: User): Viewer | null => {
    const m = store.membership(v.link.workspace_id, user.id);
    return m && m.status !== "active" ? null : { userId: user.id, workspaceId: v.link.workspace_id, role: m?.role ?? "guest" };
  };
  /**
   * Someone whose address may do more than read. Their pass says they proved it with a code, so the address's level goes
   * to the account of this browser, else to the account of that address (made now if needed). An account that already
   * belongs to a team is never opened from here: it signs in as usual. Null: the page to read.
   */
  const welcome = (v: Visit, req: Request, res: Response): string | null => {
    const email = proven(v, req);
    if (!email || links.levelOf(v.link, email) === "view") return null;
    const here = deps.currentUser(req);
    const user = here ?? store.userByEmail(email) ?? store.createUser(email, email.split("@")[0]);
    if (!viewerIn(v, user)) return null;
    links.bind(v.link, email, user.id);
    if (!here && store.membershipsOf(user.id).length) return `/id/login?next=${encodeURIComponent(realPage(v))}`;
    deps.enter(res, here ? null : user, v.link.workspace_id);
    return realPage(v);
  };

  /** `named`: they proved their address, so the team sees it. */
  const viewPage = (v: Visit, body: string, kind: "doc" | "sheet" | "board" | "web", named: boolean): string => {
    const base = `/id/s/${v.link.token}`;
    const downloads = v.link.allow_download ? formatsFor(v.item.kind).filter(NO_PDF) : [];
    const menu = downloads.length
      ? tr`<details><summary>${icon("dl")}<span>Télécharger</span></summary><div>${downloads.map((f) => `<a href="${base}/get/${f.format}" download>${esc(f.label)}</a>`).join("")}</div></details>`
      : "";
    // A canvas and a Web page fill the window: their line about the openings is in the bar.
    const counted = kind === "board" || kind === "web" ? `<a class="cnt" href="${base}/views">${tr("Ouvertures comptées")}</a>` : "";
    // Someone invited to do more than read may have opened the plain link.
    const more = !named && deps.mailer && Object.keys(v.link.levels).length ? `<a${kind === "board" ? ' class="cnt"' : ""} href="${base}?invited=1">${tr("Invité ? Ouvre avec ton adresse")}</a>` : "";
    const seen = named ? tr`${esc(teamOf(v))} voit quand tu ouvres cette page.` : tr("Les ouvertures sont comptées, sans ton nom.");
    return `${docHead(v.item.title, VIEW_CSS)}<body class="${kind}">
<header><b>${esc(teamOf(v))}</b><i></i><span>${esc(v.item.title)}</span>${kind === "board" ? more : ""}${counted}${menu}</header><main>${body}</main><footer><span>${logoSvg()}${tr`Partagé avec ${esc(PRODUCT)}`}</span><span>${seen} <a href="${base}/views">${tr("En savoir plus")}</a></span>${more && kind !== "board" ? `<span>${more}</span>` : ""}</footer></body></html>`;
  };

  app.get("/id/s/:token", async (req, res, next) => {
    try {
      // Someone of the team goes to the real page, with their own rights.
      const found = req.query.view === "1" ? null : find(String(req.params.token));
      const user = found && deps.currentUser(req);
      const viewer = found && user ? viewerIn(found, user) : null;
      if (found && viewer && library.canSeeItem(viewer, found.item)) {
        deps.enter(res, null, found.link.workspace_id);
        return res.redirect(realPage(found));
      }
      const v = enter(req, res);
      if (!v) return;
      const preview = req.query.view === "1";
      const to = preview ? null : welcome(v, req, res);
      if (to) return res.redirect(to);
      const named = proven(v, req) !== null;
      const show = (html: string) => {
        if (!preview) deps.desk.came(req, v.link, deps.currentUser(req), proven(v, req), cookie(req, passCookie(v.link)));
        res.send(html);
      };
      if (v.item.kind === "write") {
        const doc = await exporter.markdownOf(v.reader, v.item);
        // The document's own pictures are behind the team's sign-in: they go through this link instead.
        const own = new RegExp(`(?:${deps.publicUrl.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})?/(?:id/)?write/api/docs/${encodeURIComponent(v.item.ref)}/files/([a-f0-9]{32}\\.[a-z0-9]{2,4})`, "g");
        // The export starts with the title, shown above already, and the first page's name: said only when someone chose it.
        const text = doc.title && doc.markdown.startsWith(`# ${doc.title}\n`) ? doc.markdown.slice(doc.title.length + 2).replace(/^\s*## Page 1\n/, "") : doc.markdown;
        const body = deps.seal(v.item, markdownToHtml(text)).replace(own, `/id/s/${v.link.token}/file/$1`);
        return show(viewPage(v, `<article class="doc"><h1 class="t">${esc(doc.title || v.item.title)}</h1>${body}</article>`, "doc", named));
      }
      if (v.item.kind === "sheet") {
        const s = exporter.sheetOf(v.reader, v.item, true);
        const right = (i: number) => (s.columns[i]?.kind === "number" ? ' class="n"' : "");
        const rows = s.rows.map((r) => `<tr>${r.map((c, i) => `<td${right(i)}>${c.fill ? `<span class="chip" style="background:#${c.fill}">${esc(c.text)}</span>` : esc(c.text)}</td>`).join("")}</tr>`).join("");
        return show(viewPage(v, `<h1 class="t">${esc(v.item.title)}</h1><div class="grid"><table><thead><tr>${s.columns.map((c, i) => `<th${right(i)}>${esc(c.name)}</th>`).join("")}</tr></thead><tbody>${rows}</tbody></table></div>`, "sheet", named));
      }
      if (v.link.kind === "page") {
        res.set("Content-Security-Policy", `${VIEW_POLICY}; frame-src 'self'`);
        const pass = links.readPass(cookie(req, passCookie(v.link)));
        const src = `/id/s/${v.link.token}/page${pass ? `?k=${encodeURIComponent(links.ticket(pass))}` : ""}`;
        return show(viewPage(v, `<iframe src="${src}" sandbox="${SANDBOX}" title="${esc(v.item.title)}" allow="fullscreen"></iframe>`, "web", named));
      }
      const b = exporter.boardOf(v.reader, v.item);
      // Two sizes without a script: the whole board, or its real size with scrolling.
      const pages = b.svgs.map((p) => `<section>${b.svgs.length > 1 ? `<h2>${esc(p.name)}</h2>` : ""}<div>${deps.seal(v.item, p.svg)}</div></section>`).join("");
      show(viewPage(v, tr`<input type="radio" name="size" id="fit" checked><input type="radio" name="size" id="real"><div class="pages">${pages}</div><nav><label for="fit">Tout voir</label><label for="real">Taille réelle</label></nav>`, "board", named));
    } catch (error) {
      if (error instanceof ExportError) return res.status(error.status).send(plain("link", tr("Erreur"), `<h1>${tr("Erreur")}</h1><p>${esc(error.message)}</p>`));
      next(error);
    }
  });

  app.get("/id/s/:token/page", async (req, res, next) => {
    try {
      const v = enter(req, res, true);
      if (!v) return;
      if (v.link.kind !== "page") return res.status(404).end();
      // Its address opened by itself: back to the page with its bar.
      if (req.get("sec-fetch-dest") === "document") return res.redirect(`/id/s/${v.link.token}`);
      const html = deps.seal(v.item, await exporter.pageOf(v.reader, v.item));
      res.set({ "Content-Security-Policy": `sandbox ${SANDBOX}; frame-ancestors 'self'`, "Referrer-Policy": "no-referrer" }).type("html").send(html + LINKS_OUT);
    } catch (error) {
      if (error instanceof ExportError) return res.status(error.status).type("text").send(error.message);
      next(error);
    }
  });

  app.get("/id/s/:token/get/:format", async (req, res, next) => {
    try {
      const v = enter(req, res);
      if (!v) return;
      const f = formatsFor(v.item.kind).filter(NO_PDF).find((x) => x.format === req.params.format);
      if (!f || !v.link.allow_download) return res.status(403).send(plain("dl", tr("Téléchargement fermé"), tr`<h1>Téléchargement fermé</h1><p>Cette page se lit en ligne seulement.</p>`));
      const files = await exporter.exportItem(v.reader, v.item, f.format, true);
      if (!files.length) throw new ExportError(502, tr("Le deck n'a pas pu être lu. Réessayez dans un instant."));
      await sendExports(res, files);
    } catch (error) {
      if (error instanceof ExportError) return res.status(error.status).send(plain("link", tr("Erreur"), `<h1>${tr("Erreur")}</h1><p>${esc(error.message)}</p>`));
      next(error);
    }
  });

  app.get("/id/s/:token/file/:name", async (req, res, next) => {
    try {
      const v = enter(req, res, true);
      if (!v) return;
      const name = String(req.params.name);
      const file = v.item.kind === "write" && /^[a-f0-9]{32}\.[a-z0-9]{2,4}$/.test(name) ? await deps.docFile(v.reader.user, v.item.ref, name) : null;
      if (!file?.body) return res.status(404).end();
      res.set({ "Content-Type": file.headers.get("content-type") ?? "application/octet-stream", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox", "Cache-Control": "private, max-age=600" });
      await pipeline(Readable.fromWeb(file.body as never), res).catch(() => res.destroy());
    } catch (error) {
      next(error);
    }
  });

  // What the team sees of a visitor's openings. Readable before opening the page: refusing first leaves nothing written.
  app.get("/id/s/:token/views", (req, res) => {
    const v = find(String(req.params.token));
    if (!v) return void res.status(404).send(gone());
    const email = proven(v, req);
    const no = refusesViews(req) || (email !== null && deps.desk.views.refused(email));
    const to = `/id/s/${v.link.token}`;
    res.send(plain("eye", tr("Ouvertures"), `<h1>${tr("Ce que l'équipe voit")}</h1>${explained(teamOf(v), v.link.lock === "email" || email !== null || req.query.invited === "1")}${refusal(`${to}/views`, no)}<p class="fine"><a href="${to}">${tr("Retour à la page")}</a></p>`));
  });
  app.post("/id/s/:token/views", tries, deps.form, deps.sameOrigin, (req, res) => {
    const v = find(String(req.params.token));
    if (!v) return void res.status(404).send(gone());
    const no = String(req.body?.count ?? "") === "no";
    const email = proven(v, req);
    setNoViews(res, no, secure);
    if (email) no ? deps.desk.views.refuse(email) : deps.desk.views.accept(email);
    res.redirect(303, `/id/s/${v.link.token}/views`);
  });

  const TOO_MANY = () => tr("Trop d'essais. Attends quelques minutes.");
  const post = (step: "password" | "email", fn: (v: Visit, req: Request, res: Response) => string | null, next = "") => (req: Request, res: Response) => {
    const v = find(String(req.params.token));
    if (!v || links.decide(v.link, null) === "inactive") return void res.status(410).send(gone());
    const to = `/id/s/${v.link.token}`;
    if (step === "password" ? v.link.lock !== step : !deps.mailer) return void res.redirect(303, to);
    const error = fn(v, req, res);
    // Where the link asks for something else, or nothing, the address says to go on with the e-mail.
    if (error === null) return void res.redirect(303, v.link.lock === "email" ? to : `${to}${next}`);
    res.status(error === TOO_MANY() ? 429 : 401).send(lock(v, step, step === "email" ? links.readWaiting(v.link, cookie(req, waitCookie(v.link))) : null, error));
  };
  const chain = [tries, deps.form, deps.sameOrigin] as const;
  const open = (v: Visit, res: Response, email?: string) => setCookie(res, v.link, passCookie(v.link), links.pass(v.link, email), 30 * 86400_000);

  app.post(
    "/id/s/:token/password",
    ...chain,
    post("password", (v, req, res) => {
      // Counted for the link as a whole too: changing address does not give more tries.
      if (!limits.within(`pass ${v.link.id} ${req.ip}`, 10, 15) || !limits.within(`pass ${v.link.id}`, 50, 15)) return TOO_MANY();
      if (!links.checkPassword(v.link, String(req.body?.password ?? "").slice(0, 200))) return tr("Ce n'est pas le bon mot de passe.");
      open(v, res);
      return null;
    }),
  );
  app.post(
    "/id/s/:token/email",
    ...chain,
    post("email", (v, req, res) => {
      const email = plainEmail(String(req.body?.email ?? "").slice(0, 254));
      if (!limits.within(`ask ${v.link.id} ${req.ip}`, 10, 15)) return TOO_MANY();
      // The same answer for every address, given before anything is sent: it never tells who is on the list.
      setCookie(res, v.link, waitCookie(v.link), links.waiting(v.link, email), 10 * 60_000);
      const mailer = deps.mailer;
      if (mailer && emailAllowed(v.link.allowed, email) && limits.within(`mail ${v.link.id} ${email}`, 3, 15) && limits.within(`mail ${v.link.id}`, 60, 60)) {
        const mail = shareCodeMail(PRODUCT, email, links.newCode(v.link, email), v.item.title, linkUrl(v.link));
        setImmediate(() => void mailer.send(mail).catch((error: unknown) => console.error("mail:", error)));
      }
      return null;
    }, "?invited=1"),
  );
  app.post(
    "/id/s/:token/code",
    ...chain,
    post("email", (v, req, res) => {
      const email = links.readWaiting(v.link, cookie(req, waitCookie(v.link)));
      if (!email) return tr("Ce code n'est plus valable. Demande-en un autre.");
      if (!limits.within(`code ${v.link.id} ${req.ip}`, 10, 15)) return TOO_MANY();
      if (!links.useCode(v.link, email, String(req.body?.code ?? "").slice(0, 40))) return tr("Ce n'est pas le bon code, ou il n'est plus valable.");
      open(v, res, email);
      res.clearCookie(waitCookie(v.link), { path: `/id/s/${v.link.token}` });
      return null;
    }),
  );
  app.post(
    "/id/s/:token/restart",
    ...chain,
    post("email", (v, _req, res) => {
      res.clearCookie(waitCookie(v.link), { path: `/id/s/${v.link.token}` });
      return null;
    }, "?invited=1"),
  );
}

/** Line icons of the app, from Pond's icon set, MIT License, Copyright (c) 2026 Raphael Salaja, https://github.com/raphaelsalaja/pond. */
const DRAWINGS = {
  eye: "<path d='M 1.875 9 C 3.375 5.75 6 4.125 9 4.125 C 12 4.125 14.625 5.75 16.125 9 C 14.625 12.25 12 13.875 9 13.875 C 6 13.875 3.375 12.25 1.875 9 Z'/><path d='M 6.75 9 A 2.25 2.25 0 1 0 11.25 9 A 2.25 2.25 0 1 0 6.75 9 Z'/>",
  mail: "<rect x='2.375' y='3.875' width='13.25' height='10.25' rx='2'/><path d='M 2.75 5.25 L 8.1 9.4 A 1.5 1.5 0 0 0 9.9 9.4 L 15.25 5.25'/>",
  key: "<path d='M 2.375 12.25 A 3.375 3.375 0 1 0 9.125 12.25 A 3.375 3.375 0 1 0 2.375 12.25 Z'/><path d='M 8.125 9.875 L 14.75 3.25'/><path d='M 14 4 L 15.25 5.125'/><path d='M 12.125 5.875 L 13.125 7'/>",
  link: "<path d='M 7.5 5.5 H 6 A 3.5 3.5 0 0 0 6 12.5 H 7.5'/><path d='M 10.5 5.5 H 12 A 3.5 3.5 0 0 1 12 12.5 H 10.5'/><path d='M 6.5 9 H 11.5'/>",
  dl: "<path d='M 9 2.375 V 10.75'/><path d='M 5.5 7.25 L 8.125 9.875 A 1.25 1.25 0 0 0 9.875 9.875 L 12.5 7.25'/><path d='M 2.375 11.25 L 2.375 13.375 A 2.25 2.25 0 0 0 4.625 15.625 L 13.375 15.625 A 2.25 2.25 0 0 0 15.625 13.375 L 15.625 11.25'/>",
};
const icon = (name: keyof typeof DRAWINGS) => `<svg class="ic" viewBox="0 0 18 18" aria-hidden="true">${DRAWINGS[name]}</svg>`;

const docHead = (title: string, css: string) =>
  `<!doctype html><html lang="${lang()}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title>${FAVICON}${FONTS}<style>${TOKENS}${BASE_CSS}${css}</style></head>`;
/** One thing to do or to read, in the middle of the page: the lock, a closed link. */
const plain = (sign: keyof typeof DRAWINGS, title: string, body: string) => `${docHead(title, LOCK_CSS)}<body><main><span class="sign">${icon(sign)}</span>${body}</main><footer>${logoSvg()}${tr`Partagé avec ${esc(PRODUCT)}`}</footer></body></html>`;

const BASE_CSS = `
*{box-sizing:border-box}
body{margin:0;min-height:100dvh;display:flex;flex-direction:column;background:var(--d-bg);color:var(--d-ink);font:16px/1.6 var(--d-font);-webkit-font-smoothing:antialiased}
main{flex:1;width:100%}
.ic{width:18px;height:18px;flex:none;fill:none;stroke:currentColor;stroke-width:1.25;stroke-linecap:round;stroke-linejoin:round}
footer{display:flex;align-items:center;justify-content:center;gap:6px;padding:0 24px 24px;color:var(--d-ink-3);font-size:12px}
footer .logo{width:14px;height:14px;flex:none}
footer a{color:var(--d-ink-2);text-underline-offset:3px}
:focus-visible{outline:2px solid var(--d-ink-3);outline-offset:1px}
`;

const LOCK_CSS = `
main{display:flex;flex-direction:column;align-items:center;justify-content:center;max-width:368px;margin:0 auto;padding:32px 24px 10vh;text-align:center}
.sign{display:grid;place-items:center;width:44px;height:44px;border-radius:12px;background:var(--d-accent-soft);color:var(--d-accent)}
.sign .ic{width:22px;height:22px}
h1{margin:20px 0 8px;font:400 32px/1.12 var(--d-display);text-wrap:balance}
p{margin:0;color:var(--d-ink-2);font-size:15px;line-height:1.5;text-wrap:pretty}p b{color:var(--d-ink);font-weight:500;overflow-wrap:anywhere}
form{width:100%;margin:24px 0 0}form+form{margin-top:4px}
input{width:100%;height:44px;padding:0 14px;border:0;border-radius:8px;background:var(--d-bg-soft);color:inherit;font:16px var(--d-font);text-align:center}
input::placeholder{color:var(--d-ink-3)}
input:focus{outline:0;background:var(--d-bg);box-shadow:inset 0 0 0 1px var(--d-ink-3)}
.code{font-size:22px;font-variant-numeric:tabular-nums;letter-spacing:.12em}
button{width:100%;height:44px;margin-top:8px;border:0;border-radius:8px;background:var(--d-primary);color:var(--d-on-primary);font:500 15px var(--d-font);cursor:pointer}
button:hover{opacity:.9}
.quiet{background:none;color:var(--d-ink-2);font-weight:400;font-size:14px}.quiet:hover{color:var(--d-ink)}
.fine{margin-top:20px;font-size:13px;color:var(--d-ink-3)}.fine a{color:var(--d-ink-2);text-underline-offset:3px}
p+p{margin-top:10px}
.way{margin-top:4px;font-size:14px}.way a{display:inline-block;padding:10px 8px;color:var(--d-ink-2);text-underline-offset:3px}
.bad{padding:8px 0 4px;font-size:14px;color:light-dark(#a3261c,#ff9b90)}
`;

const VIEW_CSS = `
header{position:sticky;top:0;z-index:2;display:flex;align-items:center;gap:10px;height:44px;padding:0 8px 0 16px;background:var(--d-bg);font-size:13px;white-space:nowrap}
header b{font-weight:500}header>i{width:1px;height:14px;background:var(--d-line-strong)}
header>span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;color:var(--d-ink-2)}
.cnt{color:var(--d-ink-3);text-decoration:none}.cnt:hover{color:var(--d-ink)}
details{position:relative}
summary{display:flex;align-items:center;gap:6px;height:28px;padding:0 8px;border-radius:6px;list-style:none;cursor:pointer;color:var(--d-ink-2)}
summary::-webkit-details-marker{display:none}
summary:hover,details[open] summary{background:var(--d-hover);color:var(--d-ink)}summary .ic{width:16px;height:16px}
details div{position:absolute;right:0;top:34px;min-width:180px;padding:6px;border-radius:10px;background:light-dark(#fff,#252525);box-shadow:var(--d-shadow-menu);font-size:14px}
details a{display:block;padding:6px 8px;border-radius:6px;color:inherit;text-decoration:none}details a:hover{background:var(--d-hover)}
.t{font:400 44px/1.08 var(--d-display);margin:0 0 28px;text-wrap:balance}
.doc main{max-width:768px;margin:0 auto;padding:64px 24px 80px}
.doc :is(h1,h2,h3){font-family:var(--d-display);font-weight:400;line-height:1.2;text-wrap:balance}
article h1:not(.t){font-size:34px;margin:44px 0 10px}article h2{font-size:28px;margin:40px 0 8px}article h3{font-size:22px;margin:28px 0 6px}
p{margin:0 0 12px}a{color:inherit;text-underline-offset:3px}
article img,article video{display:block;max-width:100%;height:auto;margin:20px 0;border-radius:6px}
ul,ol{margin:0 0 14px;padding-left:24px}li{margin:3px 0}li::marker{color:var(--d-ink-3)}
blockquote{margin:20px 0;padding:0 0 0 16px;border-left:2px solid var(--d-ink)}blockquote p:last-child{margin:0}
code{font:.88em var(--d-mono);background:var(--d-bg-soft);padding:1px 5px;border-radius:4px}
pre{background:var(--d-bg-soft);padding:14px 16px;border-radius:8px;overflow:auto}pre code{background:none;padding:0}
hr{border:0;border-top:1px solid var(--d-line);margin:32px 0}
table{border-collapse:collapse;font-size:14px}article table{width:100%;margin:20px 0}
th,td{border-bottom:1px solid var(--d-line);padding:9px 16px 9px 0;text-align:left;vertical-align:top;white-space:pre-wrap}
th{font-weight:400;color:var(--d-ink-2);font-size:13px;white-space:nowrap}
.n{text-align:right;font-variant-numeric:tabular-nums}
.sheet main{padding:28px 24px 56px}.sheet .t{font-size:34px;margin-bottom:16px}
.grid{overflow:auto;margin:0 -24px;padding:0 24px}.grid table{min-width:100%}
.grid :is(th,td){padding:8px 12px;border-right:1px solid var(--d-line);max-width:420px}.grid :is(th,td):first-child{padding-left:0;font-weight:500}.grid th:first-child{font-weight:400}.grid :is(th,td):last-child{border-right:0}
.grid thead th{border-top:1px solid var(--d-line)}
.chip{display:inline-block;padding:0 7px;border-radius:5px;font-size:12.5px;font-weight:500;line-height:22px;color:#37352f}
.board{background:light-dark(#fbfbfa,#fbfbfa)}.board footer,.web footer{display:none}
.web iframe{display:block;width:100%;height:calc(100dvh - 44px);border:0;border-top:1px solid var(--d-line);background:#fff}
footer{flex-wrap:wrap;gap:4px 16px;text-align:center}footer>span{display:inline-flex;align-items:center;gap:6px}
.board main{display:grid;min-height:0}.board main>input{position:absolute;opacity:0;pointer-events:none}
.pages section{height:calc(100dvh - 44px);display:flex;flex-direction:column;border-top:1px solid var(--d-line)}
.pages h2{margin:0;padding:12px 16px 0;font-size:13px;font-weight:500;color:#73726e}
.pages section div{flex:1;min-height:0;overflow:auto;display:grid}.pages svg{display:block;width:100%;height:100%}
#real:checked~.pages svg{width:auto;height:auto;max-width:none;margin:auto}
nav{position:fixed;left:50%;bottom:18px;translate:-50%;display:flex;gap:2px;padding:4px;border-radius:12px;background:light-dark(#fff,#252525);box-shadow:var(--d-shadow-menu);font-size:13px}
nav label{padding:5px 10px;border-radius:8px;color:var(--d-ink-2);cursor:pointer;white-space:nowrap}nav label:hover{color:var(--d-ink)}
#fit:checked~nav [for=fit],#real:checked~nav [for=real]{background:var(--d-bg-soft);color:var(--d-ink)}
#fit:focus-visible~nav,#real:focus-visible~nav{outline:2px solid var(--d-ink-3)}
@media (max-width:600px){.doc main{padding-top:36px}.t{font-size:36px}summary span{display:none}article table{display:block;overflow:auto}}
@media print{header,footer,nav{display:none}main{padding:0!important;max-width:none!important}.grid,.pages section,.pages section div{overflow:visible;height:auto;border:0}}
`;
