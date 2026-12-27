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
import { shareCodeMail, type Mailer } from "./mail.ts";
import { emailAllowed, Limits, plainEmail, SHARED_KINDS, ShareError, type SharedKind, type ShareLink, type ShareLinks } from "./share-links.ts";
import { authPage, errorBox, esc, FAVICON, FONTS, logoSvg, PRODUCT, TOKENS } from "./views.ts";
import type { Actor } from "./work-routes.ts";

/**
 * Sharing a Doc, a Sheet or a Canvas.
 *
 * In the app, for a signed-in person (never an agent: opening a page to the outside is a person's choice):
 *   GET /id/share.js                  the "Share" window: window.dadaShare.open({kind, ref})
 *   GET /id/api/share/:kind/:ref      what the window shows
 *   PUT /id/api/share/:kind/:ref      {active?, lock?, allowed?, password?, expires_at?, allow_download?}
 *
 * For whoever has the link:
 *   GET  /id/s/:token                 the page, read only, or its lock. Someone of the team lands in the app
 *                                     (?view=1: see it as a visitor).
 *   POST /id/s/:token/password|email|code|restart   the lock's forms
 *   GET  /id/s/:token/get/:format     a download, when allowed
 *   GET  /id/s/:token/file/:name      a picture of the document
 *
 * The visitor's page runs no script at all (see VIEW_POLICY).
 */
export interface ShareDeps {
  links: ShareLinks;
  store: Store;
  library: Library;
  exporter: Exporter;
  mailer: Mailer | null;
  publicUrl: string;
  sameOrigin: express.RequestHandler;
  form: express.RequestHandler;
  currentUser: (req: Request) => User | null;
  currentWorkspace: (user: User, req: Request) => { workspace: Workspace; role: Role } | null;
  /** A file kept with a document, read through the connector. */
  docFile: (user: User, ref: string, name: string) => Promise<globalThis.Response | null>;
}

const VIEW_POLICY = "default-src 'none'; img-src 'self' https: data:; media-src 'self' https:; style-src 'unsafe-inline'; font-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";
/** The formats a visitor may take away. Not "pdf": the page itself is made to be printed. */
const NO_PDF = (f: { format: ExportFormat }) => f.format !== "pdf";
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
    res.type("text/javascript").set(SCRIPT_CACHE).send(`(() => {\n${browserTr()}${PANEL_JS}\n})();`);
  });

  const describe = (viewer: Viewer, item: Item) => {
    const caps = library.capsAt(viewer, item.folder_id);
    const link = links.of(item.workspace_id, item.kind as SharedKind, item.ref);
    const canLink = caps.has("edit");
    const project = item.folder_id ? library.pathOf(item.folder_id)[0] : undefined;
    return {
      title: item.title,
      app_url: `${deps.publicUrl}/id/library/go/${item.id}`,
      team: store.workspace(item.workspace_id)?.name ?? "",
      project: project ? { id: project.id, name: project.name } : null,
      can_link: canLink,
      can_mail: deps.mailer !== null,
      // Only those who may change the link see its address and its password.
      link:
        canLink && link
          ? {
              url: linkUrl(link),
              active: link.active,
              ended: link.expires_at !== null && Date.parse(link.expires_at) <= Date.now(),
              lock: link.lock,
              allowed: link.allowed,
              password: links.passwordOf(link),
              expires_at: link.expires_at,
              allow_download: link.allow_download,
            }
          : null,
    };
  };
  const api =
    (fn: (viewer: Viewer, item: Item, req: Request) => unknown) =>
    (req: Request, res: Response): void => {
      const user = deps.currentUser(req);
      const ws = user && deps.currentWorkspace(user, req);
      if (!user || !ws) return void res.status(401).json({ error: "Sign in first." });
      const viewer: Viewer = { userId: user.id, workspaceId: ws.workspace.id, role: ws.role };
      const kind = String(req.params.kind) as SharedKind;
      const item = SHARED_KINDS.includes(kind) ? library.itemByRef(viewer.workspaceId, kind, String(req.params.ref)) : null;
      if (!item || !library.canSeeItem(viewer, item)) return void res.status(404).json({ error: "Not found." });
      try {
        res.set("Cache-Control", "no-store").json(fn(viewer, item, req));
      } catch (error) {
        if (!(error instanceof ShareError)) throw error;
        res.status(error.status).json({ error: error.message });
      }
    };
  app.get("/id/api/share/:kind/:ref", api(describe));
  app.put(
    "/id/api/share/:kind/:ref",
    express.json({ limit: "64kb" }),
    deps.sameOrigin,
    api((viewer, item, req) => {
      if (!library.allowed(viewer, item.folder_id, "edit")) throw new ShareError(403, tr("Ton rôle dans ce projet ne permet pas de partager cette page."));
      const b = (req.body ?? {}) as Record<string, unknown>;
      if (b.lock === "email" && !deps.mailer) throw new ShareError(400, tr("Ce serveur n'envoie pas d'e-mails : choisis un mot de passe."));
      links.save({ workspaceId: item.workspace_id, kind: item.kind as SharedKind, ref: item.ref, by: viewer.userId }, b);
      return describe(viewer, item);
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
    const item = link && library.itemByRef(link.workspace_id, link.kind, link.ref);
    if (!link || !item) return null;
    const active = store.members(link.workspace_id).filter((m) => m.status === "active");
    const by = active.find((m) => m.id === link.created_by) ?? active.find((m) => m.role === "owner");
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

  const gone = () => authPage({ title: tr("Lien fermé"), body: tr`<h1>Ce lien ne marche plus</h1><p class="lead">Il a été fermé, ou l'adresse n'est pas complète. Demande un nouveau lien à la personne qui te l'a envoyé.</p>` });
  const lock = (v: Visit, step: "email" | "password", waiting: string | null, error?: string): string => {
    const to = `/id/s/${v.link.token}`;
    if (step === "password")
      return authPage({
        title: tr("Page protégée"),
        body: tr`<h1>Page protégée</h1><p class="lead">Tape le mot de passe qu'on t'a donné avec ce lien.</p>${errorBox(error)}
<form method="post" action="${to}/password"><label for="password">Mot de passe</label><input class="in" id="password" name="password" type="password" autocomplete="off" maxlength="200" required autofocus><button class="btn primary">Ouvrir</button></form>`,
      });
    if (waiting)
      return authPage({
        title: tr("Page protégée"),
        body: tr`<h1>Regarde tes e-mails</h1><p class="lead">Si <b>${esc(waiting)}</b> a accès à cette page, un code à 8 chiffres vient d'y être envoyé.</p>${errorBox(error)}
<form method="post" action="${to}/code"><label for="code">Code</label><input class="in" id="code" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="20" required autofocus><button class="btn primary">Ouvrir</button></form>
<form method="post" action="${to}/restart"><button class="btn quiet">Changer d'adresse</button></form>`,
      });
    return authPage({
      title: tr("Page protégée"),
      body: tr`<h1>Page protégée</h1><p class="lead">Donne ton adresse e-mail pour recevoir un code.</p>${errorBox(error)}
<form method="post" action="${to}/email"><label for="email">E-mail</label><input class="in" id="email" name="email" type="email" autocomplete="email" maxlength="254" required autofocus><button class="btn primary">Recevoir un code</button></form>`,
    });
  };

  /** Finds the link and checks its lock. Answers by itself unless the page is open. */
  const enter = (req: Request, res: Response, part = false): Visit | null => {
    const v = find(String(req.params.token));
    if (!v) return void res.status(404).send(gone()), null;
    const decision = links.decide(v.link, links.readPass(cookie(req, passCookie(v.link))));
    if (decision === "open") return v;
    if (decision === "inactive") res.status(410).send(gone());
    else if (part) res.status(401).end();
    else res.status(401).send(lock(v, decision, decision === "email" ? links.readWaiting(v.link, cookie(req, waitCookie(v.link))) : null));
    return null;
  };

  const viewPage = (v: Visit, body: string, wide: boolean): string => {
    const base = `/id/s/${v.link.token}`;
    const downloads = v.link.allow_download ? formatsFor(v.item.kind).filter(NO_PDF) : [];
    const menu = downloads.length
      ? tr`<details class="dl"><summary>Télécharger</summary><div>${downloads.map((f) => `<a href="${base}/get/${f.format}" download>${esc(f.label)}</a>`).join("")}</div></details>`
      : "";
    return `<!doctype html><html lang="${lang()}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(v.item.title)}</title>${FAVICON}${FONTS}<style>${TOKENS}${VIEW_CSS}</style></head>
<body><header>${logoSvg()}<b>${esc(v.item.title)}</b><span>${tr("Lecture seule")}</span>${menu}</header><main class="${wide ? "wide" : ""}">${body}</main><footer>${tr`Partagé avec ${esc(PRODUCT)}`}</footer></body></html>`;
  };

  app.get("/id/s/:token", async (req, res, next) => {
    try {
      // Someone of the team goes to the real page, with their own rights.
      const found = req.query.view === "1" ? null : find(String(req.params.token));
      const user = found && deps.currentUser(req);
      if (found && user) {
        const m = store.membership(found.link.workspace_id, user.id);
        if (m?.status === "active" && library.canSeeItem({ userId: user.id, workspaceId: found.link.workspace_id, role: m.role }, found.item)) return res.redirect(`/id/library/go/${encodeURIComponent(found.item.id)}`);
      }
      const v = enter(req, res);
      if (!v) return;
      if (v.item.kind === "write") {
        const doc = await exporter.markdownOf(v.reader, v.item);
        // The document's own pictures are behind the team's sign-in: they go through this link instead.
        const own = new RegExp(`(?:${deps.publicUrl.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})?/(?:id/)?write/api/docs/${encodeURIComponent(v.item.ref)}/files/([a-f0-9]{32}\\.[a-z0-9]{2,4})`, "g");
        // The export starts with the title, shown above already, and the first page's name: said only when someone chose it.
        const text = doc.title && doc.markdown.startsWith(`# ${doc.title}\n`) ? doc.markdown.slice(doc.title.length + 2).replace(/^\s*## Page 1\n/, "") : doc.markdown;
        const body = markdownToHtml(text).replace(own, `/id/s/${v.link.token}/file/$1`);
        return res.send(viewPage(v, `<article class="doc"><h1 class="t">${esc(doc.title || v.item.title)}</h1>${body}</article>`, false));
      }
      if (v.item.kind === "sheet") {
        const s = exporter.sheetOf(v.reader, v.item, true);
        const right = (i: number) => (s.columns[i]?.kind === "number" ? ' class="n"' : "");
        const rows = s.rows.map((r) => `<tr>${r.map((c, i) => `<td${right(i)}>${c.fill ? `<span class="chip" style="background:#${c.fill}">${esc(c.text)}</span>` : esc(c.text)}</td>`).join("")}</tr>`).join("");
        return res.send(viewPage(v, `<h1 class="t">${esc(v.item.title)}</h1><div class="grid"><table><thead><tr>${s.columns.map((c, i) => `<th${right(i)}>${esc(c.name)}</th>`).join("")}</tr></thead><tbody>${rows}</tbody></table></div>`, true));
      }
      const b = exporter.boardOf(v.reader, v.item);
      // Two sizes without a script: the whole board, or its real size with scrolling.
      const pages = b.svgs.map((p) => `${b.svgs.length > 1 ? `<h2>${esc(p.name)}</h2>` : ""}<div class="board">${p.svg}</div>`).join("");
      res.send(viewPage(v, tr`<h1 class="t">${esc(v.item.title)}</h1><label class="zoom"><input type="checkbox"> Taille réelle</label><div class="boards">${pages}</div>`, true));
    } catch (error) {
      if (error instanceof ExportError) return res.status(error.status).send(authPage({ title: tr("Erreur"), body: errorBox(error.message) }));
      next(error);
    }
  });

  app.get("/id/s/:token/get/:format", async (req, res, next) => {
    try {
      const v = enter(req, res);
      if (!v) return;
      const f = formatsFor(v.item.kind).filter(NO_PDF).find((x) => x.format === req.params.format);
      if (!f || !v.link.allow_download) return res.status(403).send(authPage({ title: tr("Téléchargement fermé"), body: tr`<h1>Téléchargement fermé</h1><p class="lead">Cette page se lit en ligne seulement.</p>` }));
      await sendExports(res, await exporter.exportItem(v.reader, v.item, f.format, true));
    } catch (error) {
      if (error instanceof ExportError) return res.status(error.status).send(authPage({ title: tr("Erreur"), body: errorBox(error.message) }));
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

  const TOO_MANY = () => tr("Trop d'essais. Attends quelques minutes.");
  const post = (step: "password" | "email", fn: (v: Visit, req: Request, res: Response) => string | null) => (req: Request, res: Response) => {
    const v = find(String(req.params.token));
    if (!v || links.decide(v.link, null) === "inactive") return void res.status(410).send(gone());
    if (v.link.lock !== step) return void res.redirect(303, `/id/s/${v.link.token}`);
    const error = fn(v, req, res);
    if (error === null) return void res.redirect(303, `/id/s/${v.link.token}`);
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
    }),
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
    }),
  );
}

const VIEW_CSS = `
*{box-sizing:border-box}
body{margin:0;background:var(--d-bg);color:var(--d-ink);font:16px/1.6 var(--d-font);-webkit-font-smoothing:antialiased}
header{position:sticky;top:0;z-index:2;display:flex;align-items:center;gap:10px;height:48px;padding:0 16px;background:var(--d-bg);border-bottom:1px solid var(--d-line);font-size:14px}
header .logo{width:20px;height:20px;flex:none}header b{font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
header>span{color:var(--d-ink-3);font-size:13px;white-space:nowrap;margin-right:auto}
.dl{position:relative;flex:none}.dl summary{list-style:none;cursor:pointer;height:28px;padding:0 10px;border-radius:6px;background:var(--d-primary);color:var(--d-on-primary);font-size:13px;font-weight:500;line-height:28px}
.dl summary::-webkit-details-marker{display:none}
.dl div{position:absolute;right:0;top:34px;min-width:150px;padding:6px;border-radius:10px;background:var(--d-bg);box-shadow:var(--d-shadow-menu)}
.dl a{display:block;padding:6px 10px;border-radius:6px;color:inherit;text-decoration:none}.dl a:hover{background:var(--d-hover)}
main{max-width:768px;margin:0 auto;padding:56px 24px 72px}main.wide{max-width:none;padding:32px 24px 56px}
.t{font:400 42px/1.1 var(--d-display);margin:0 0 28px;text-wrap:balance}
.wide .t{font-size:32px;margin-bottom:16px}
h1,h2,h3{line-height:1.25}.doc h1:not(.t),.doc h2,.doc h3{font-family:var(--d-display);font-weight:400}
.doc h1:not(.t){font-size:32px;margin:40px 0 10px}.doc h2{font-size:26px;margin:34px 0 8px}.doc h3{font-size:21px;margin:26px 0 6px}
p{margin:0 0 12px}a{color:inherit;text-underline-offset:3px}img,video{max-width:100%;height:auto;border-radius:6px}
blockquote{margin:14px 0;padding:2px 0 2px 16px;border-left:3px solid var(--d-line-strong);color:var(--d-ink-2)}
code{font:.88em var(--d-mono);background:var(--d-bg-soft);padding:1px 5px;border-radius:4px}
pre{background:var(--d-bg-soft);padding:14px;border-radius:8px;overflow:auto}pre code{background:none;padding:0}
hr{border:0;border-top:1px solid var(--d-line);margin:28px 0}
table{border-collapse:collapse;font-size:14px}.doc table{width:100%;margin:14px 0}
th,td{border:1px solid var(--d-line);padding:7px 10px;text-align:left;vertical-align:top;white-space:pre-wrap}
th{background:var(--d-bg-side);font-weight:500;color:var(--d-ink-2);white-space:nowrap}.n{text-align:right}
.grid{overflow:auto}.chip{display:inline-block;padding:1px 8px;border-radius:4px;color:#1f1e1c}
.zoom{display:inline-flex;align-items:center;gap:6px;font-size:13px;color:var(--d-ink-2);margin:0 0 12px;cursor:pointer}
.board{overflow:auto;border:1px solid var(--d-line);border-radius:10px;margin:0 0 24px;background:#fbfbfa}.board svg{display:block;width:100%;height:auto;max-height:78vh}
.zoom:has(:checked)+.boards svg{width:auto;max-height:none}
footer{padding:0 24px 32px;text-align:center;color:var(--d-ink-3);font-size:12px}
@media (max-width:600px){main{padding-top:32px}.t{font-size:34px}header>span{display:none}header b{margin-right:auto}}
@media print{header,footer,.zoom{display:none}main{padding:0;max-width:none}.grid,.board{overflow:visible}}
`;
