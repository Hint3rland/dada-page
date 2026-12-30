import { randomBytes } from "node:crypto";
import express, { type Request, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import type { ArtifactServerBridge } from "./artifact-server.ts";
import type { PageContext } from "./app.ts";
import { normalizeEmail, validEmail, type User, type Workspace } from "./db.ts";
import { memberLimitMessage } from "./plans.ts";
import { signInMail, type Mailer } from "./mail.ts";
import { teamRank } from "./project-access.ts";
import { finishSocial, SocialError, startSocial, type SocialProvider } from "./social.ts";
import { authPage, errorBox, esc, icons, PRODUCT } from "./views.ts";
import { CappedStore, onPrivateNetwork } from "./visitors.ts";
import { tr } from "./lang/index.ts";

/**
 * Signing in:
 *   - an e-mail with a 6-digit code and a one-click link, valid 10 minutes;
 *   - Google and Microsoft, when their keys are set;
 *   - first time: your name, then your team space (optionally open to everyone @yourdomain);
 *   - invitations by link.
 * A self-hosted install without e-mail falls back to passwords, and the owner's first access is a link
 * printed in the server log.
 */

const FLOW_COOKIE = "dada_login";
const SETUP_COOKIE = "dada_setup";

/** Codes sent, or refused tries, for one visitor in 15 minutes: twelve people who each use their 5. */
const VISITOR_MAX = 60;
/** In res.locals: this request counts for its visitor, though it went well. */
const COUNTS = "countsForVisitor";

/** Addresses anyone can get: a space can't be "open to everyone @gmail.com". */
const PUBLIC_DOMAINS = new Set(
  "gmail.com googlemail.com outlook.com outlook.fr hotmail.com hotmail.fr live.com live.fr msn.com yahoo.com yahoo.fr icloud.com me.com mac.com proton.me protonmail.com pm.me gmx.com gmx.de gmx.fr gmx.net web.de aol.com orange.fr wanadoo.fr free.fr sfr.fr laposte.net bluewin.ch hispeed.ch yandex.com yandex.ru mail.ru qq.com 163.com 126.com zoho.com tutanota.com fastmail.com hey.com".split(
    " ",
  ),
);

export function emailDomain(email: string): string {
  return normalizeEmail(email).split("@")[1] ?? "";
}

export function isPublicDomain(domain: string): boolean {
  return PUBLIC_DOMAINS.has(domain) || /^(yahoo|hotmail|outlook|live|gmx)\./.test(domain);
}

/** Only same-site paths, so a crafted link can't send someone elsewhere after signing in. */
export function safeNext(next: unknown, fallback = "/id"): string {
  const value = String(next ?? "");
  return value.startsWith("/") && !value.startsWith("//") && !value.startsWith("/\\") ? value : fallback;
}

function cookies(req: Request): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const eq = part.indexOf("=");
    if (eq > 0) out[part.slice(0, eq).trim()] = decodeURIComponent(part.slice(eq + 1).trim());
  }
  return out;
}

export interface SignInDeps extends PageContext {
  /** Hosted organisations: called when a new team space is made; returns where to go next. */
  afterSpace?: (ws: Workspace, user: User) => string | null;
  /** More sign-in buttons above the e-mail form ("Continuer avec Dada Page" in a hosted organisation). */
  extraButtons?: (next: string) => string;
  /**
   * A hosted organisation: its sign-in is the hub's. The login page sends people there, and the owner's
   * first visit through the hub opens their account and the team space, named after the organisation.
   */
  hubSignIn?: { orgName: string };
  /** Someone invited to one page only: they may go to its address, and nowhere else. */
  mayStay?: (user: User, next: string) => boolean;
  bridge: ArtifactServerBridge;
  mailer: Mailer | null;
  social: SocialProvider[];
}

export interface SignIn {
  router: express.Router;
  /** The sign-in page, for core's own pages and for an agent's OAuth sign-in. */
  page: (req: Request, opts: { next: string; clientName?: string; error?: string; email?: string }) => string;
  /** Where to go once signed in: name, team space, or the page asked for. */
  afterSignIn: (user: User, next: string) => string;
  passwords: boolean;
  /** A verified address: open (or create) the account, sign in, move on. */
  finish: (req: Request, res: Response, email: string, next: string, name?: string, viaHub?: boolean) => Promise<void>;
}

export function signInRoutes(deps: SignInDeps): SignIn {
  const { config, store, form, sameOrigin, setSession, currentUser, bridge, mailer, social } = deps;
  const router = express.Router();
  const secure = config.publicUrl.startsWith("https://");
  /** Passwords only where there is no e-mail to send codes with. */
  const passwords = !mailer;
  /**
   * A few accounts that may still sign in with a password, for reviewers who cannot receive a code
   * (agent directories). DADA_PASSWORD_ACCOUNTS="address:password,…", set in the server's env only.
   * The account is created if needed; it joins nothing by itself.
   */
  const passwordAccounts = new Set<string>();
  for (const pair of (process.env["DADA_PASSWORD_ACCOUNTS"] ?? "").split(",")) {
    const at = pair.indexOf(":");
    const email = pair.slice(0, at).trim().toLowerCase();
    const secret = pair.slice(at + 1).trim();
    if (at < 1 || !validEmail(email) || secret.length < 12) continue;
    const user = store.userByEmail(email) ?? store.createUser(email);
    if (!store.checkPassword(email, secret)) store.setPassword(user.id, secret);
    passwordAccounts.add(email);
  }
  const shortCookie = { httpOnly: true, secure, sameSite: "lax" as const, path: "/id", maxAge: 15 * 60_000 };

  const setupOk = (req: Request) => {
    const token = store.getSetting("setup.token");
    return Boolean(token) && cookies(req)[SETUP_COOKIE] === token;
  };
  const firstRun = () => config.mode === "selfhost" && store.userCount() === 0;

  /** May this verified address come in? Says why not, in French, or null. */
  const refusal = (req: Request, email: string): string | null => {
    if (store.userByEmail(email)) return null;
    if (firstRun()) {
      if (!setupOk(req)) return tr("Cette installation n'a pas encore de propriétaire. Ouvre le lien de premier accès affiché dans les journaux du serveur.");
      if (config.ownerEmail && normalizeEmail(email) !== config.ownerEmail) return tr("Cette installation attend l'adresse de son propriétaire (DADA_OWNER_EMAIL).");
      return null;
    }
    if (config.mode === "hosted") return null;
    if (store.invitesForEmail(email).length) return null;
    if (store.workspacesForDomain(emailDomain(email)).length) return null;
    return tr("Cette adresse n'a pas encore accès. Demande un lien d'invitation à ton équipe.");
  };

  /** Teams open to this person's domain, and team invitations sent to this very address: join them. */
  const autoJoin = async (user: User) => {
    // The address was just verified (code, hub, Google…): an invitation sent to it needs no link.
    // Project invitations keep their link, which also opens the project.
    for (const invite of store.invitesForEmail(user.email)) {
      if (invite.project_id) continue;
      const already = store.membership(invite.workspace_id, user.id);
      const role = already && already.status === "active" && teamRank(already.role) >= teamRank(invite.role) ? already.role : invite.role;
      try {
        await bridge.admit(invite.workspace_id, user.email, user.name || user.email, role);
        store.addMember(invite.workspace_id, user.id, role);
        store.markInviteAccepted(invite.id);
      } catch (error) {
        console.error("invite on sign-in:", error);
      }
    }
    const domain = emailDomain(user.email);
    if (!domain || isPublicDomain(domain)) return;
    for (const ws of store.workspacesForDomain(domain)) {
      if (store.membership(ws.id, user.id)) continue;
      if (memberLimitMessage(config, store, ws)) continue;
      try {
        await bridge.admit(ws.id, user.email, user.name || user.email, "member");
        store.addMember(ws.id, user.id, "member");
      } catch (error) {
        console.error("auto-join:", error);
      }
    }
  };

  const afterSignIn = (user: User, next: string): string => {
    const target = safeNext(next);
    if (deps.mayStay?.(user, target)) return target;
    if (!user.name) return `/id/welcome?next=${encodeURIComponent(target)}`;
    if (store.membershipsOf(user.id).length) return target;
    if (target.startsWith("/id/invite/")) return target;
    // The hub, on its way back to an organisation: no team space to make here.
    if (config.mode === "hosted" && target.startsWith("/id/hub/sso")) return target;
    if (config.mode === "hosted" || store.workspaceCount() === 0) return target.startsWith("/id/space") ? target : `/id/space?next=${encodeURIComponent(target)}`;
    return "/id/no-access";
  };

  /** A verified address: open (or create) the account, sign in, move on. */
  const finish = async (req: Request, res: Response, email: string, next: string, name = "", viaHub = false) => {
    let user = store.userByEmail(email);
    // A hosted organisation's owner, sent by the hub: the hub already checked the address.
    const hubOwner = viaHub && deps.hubSignIn && firstRun() && config.ownerEmail !== null && normalizeEmail(email) === config.ownerEmail;
    if (hubOwner) {
      user = user ?? store.createUser(email, name || email.split("@")[0]!);
      if (store.workspaceCount() === 0) {
        // The team space is ready at once, named after the organisation, for invited people only.
        const ws = store.createWorkspace(deps.hubSignIn!.orgName, "selfhost");
        store.addMember(ws.id, user.id, "owner");
      }
      store.clearSetupToken();
      setSession(res, user);
      return res.redirect(303, safeNext(next));
    }
    if (!user) {
      const why = refusal(req, email);
      if (why) return res.status(403).send(page(req, { next, error: why, email }));
      user = store.createUser(email, name);
    } else if (!user.name && name) {
      store.setName(user.id, name);
      user = store.userById(user.id)!;
    }
    setSession(res, user);
    res.clearCookie(FLOW_COOKIE, { path: "/id" });
    if (user.name) await autoJoin(user);
    res.redirect(303, afterSignIn(user, next));
  };

  // ---------- pages ----------

  const socialButtons = (next: string) =>
    social
      .map((p) => tr`<a class="btn" href="/id/oauth/${p.id}?next=${encodeURIComponent(next)}">${icons[p.id]}Continuer avec ${esc(p.label)}</a>`)
      .join("");

  const passwordForm = (next: string, email = "") => tr`<form method="post" action="/id/login/password"><input type="hidden" name="next" value="${esc(next)}">
<label for="email">Adresse e-mail</label><input class="in" id="email" name="email" type="email" autocomplete="username" required value="${esc(email)}">
<label for="password">Mot de passe</label><input class="in" id="password" name="password" type="password" autocomplete="current-password" required>
<button class="btn primary">Se connecter</button></form>`;

  const emailForm = (next: string, email = "", cta = tr("Recevoir un code par e-mail"), withPassword = false) =>
    withPassword
      ? passwordForm(next, email)
      : mailer
      ? tr`<form method="post" action="/id/login/email"><input type="hidden" name="next" value="${esc(next)}">
<label for="email">Adresse e-mail</label><input class="in" id="email" name="email" type="email" autocomplete="email" required placeholder="you@company.com" value="${esc(email)}">
<button class="btn primary">${esc(cta)}</button></form>`
      : tr`<form method="post" action="/id/login/password"><input type="hidden" name="next" value="${esc(next)}">
<label for="email">Adresse e-mail</label><input class="in" id="email" name="email" type="email" autocomplete="username" required value="${esc(email)}">
<label for="password">Mot de passe</label><input class="in" id="password" name="password" type="password" autocomplete="current-password" required>
<button class="btn primary">Se connecter</button></form>`;

  const page = (req: Request, opts: { next: string; clientName?: string; error?: string; email?: string; password?: boolean }) => {
    if (firstRun() && !setupOk(req)) return setupWaitPage();
    const owner = firstRun();
    const title = owner ? tr("Crée le compte propriétaire") : tr`Bienvenue sur ${PRODUCT}`;
    const lead = owner
      ? tr("C'est la première connexion de cette installation. Ton adresse devient celle du propriétaire.")
      : opts.clientName
        ? tr`Connecte-toi pour relier <b>${esc(opts.clientName)}</b>.`
        : tr("Les pages que tu fais avec Claude ou ChatGPT, au même endroit.");
    const buttons = (deps.extraButtons?.(opts.next) ?? "") + socialButtons(opts.next);
    const legal = mailer ? tr("Pas de mot de passe. Tu restes connecté 30 jours sur cet appareil.") : tr("Tu restes connecté 30 jours sur cet appareil.");
    return authPage({
      title: tr("Connexion"),
      body: `<h1>${title}</h1><p class="lead">${lead}</p>${errorBox(opts.error)}${buttons}${buttons ? tr`<div class="or">ou</div>` : ""}${emailForm(opts.next, opts.email, undefined, Boolean(opts.password) && passwordAccounts.size > 0)}
<p class="legal">${legal}</p>${mailer && passwordAccounts.size > 0 && !opts.password ? tr`<p class="legal"><a class="link" href="/id/login?password=1&amp;next=${encodeURIComponent(opts.next)}">Se connecter avec un mot de passe</a></p>` : ""}`,
    });
  };

  const setupWaitPage = () => {
    // A hosted organisation: the owner's first access starts from the hub, not from the server logs.
    const hub = process.env["DADA_HUB_URL"]?.trim().replace(/\/+$/, "");
    if (hub && /^https?:\/\//.test(hub)) {
      return authPage({
        title: tr("Premier accès"),
        body: tr`<h1>Presque prêt</h1><p class="lead">La première entrée dans cette organisation se fait depuis votre compte ${PRODUCT}.</p>
<a class="btn primary" href="${esc(hub)}/id/orgs">Ouvrir mes organisations</a>`,
      });
    }
    return authPage({
      title: tr("Premier accès"),
      body: tr`<h1>Presque prêt</h1><p class="lead">Pour créer le compte propriétaire, ouvre le <b>lien de premier accès</b> affiché dans les journaux du serveur.</p>
<div class="note">Sur le serveur : <code>docker compose logs core | grep "Premier accès"</code></div>`,
    });
  };

  const codePage = (flowId: string, email: string, error?: string) =>
    authPage({
      title: tr("Code reçu"),
      body: tr`<div class="ok">${icons.mail}</div><h1>Regarde tes e-mails</h1><p class="lead">On a envoyé un code à 6 chiffres à <b>${esc(email)}</b>. Il marche 10 minutes.</p>${errorBox(error)}
<form method="post" action="/id/login/code"><input type="hidden" name="flow" value="${esc(flowId)}">
<div class="code">${[1, 2, 3, 4, 5, 6].map((n) => tr`<input name="d${n}" inputmode="numeric" autocomplete="${n === 1 ? "one-time-code" : "off"}" maxlength="6" aria-label="Chiffre ${n}" required${n === 1 ? " autofocus" : ""}>`).join("")}</div>
<button class="btn primary">Continuer</button></form>
<form method="post" action="/id/login/resend" class="small" style="display:block"><input type="hidden" name="flow" value="${esc(flowId)}">Pas reçu ? <button class="link">Renvoyer le code</button> · <a href="/id/login">Changer d'adresse</a></form>
<p class="legal">Le même e-mail contient aussi un bouton « Se connecter » si tu préfères cliquer.</p>`,
    });

  // ---------- limits per visitor ----------

  // 5 codes and 5 wrong passwords per address are the first limits; these count one visitor over all addresses.
  // A whole office can be one visitor, so opening pages and signing in never count, only a code sent, a sign-in
  // started with Google or Microsoft, and a refused try. A private address leaves more room: it can stand for
  // everyone, when a server in front does not say who is behind it.
  const visitorLimit = (message: () => string) =>
    rateLimit({
      windowMs: 15 * 60_000,
      limit: (req) => (onPrivateNetwork(req.ip) ? 10 * VISITOR_MAX : VISITOR_MAX),
      store: new CappedStore(),
      skipSuccessfulRequests: true,
      requestWasSuccessful: (_req, res) => !res.locals[COUNTS] && ![400, 401, 403].includes(res.statusCode),
      standardHeaders: "draft-8",
      legacyHeaders: false,
      handler: (req, res) => {
        const { flow: id, next, email, password } = (req.body ?? {}) as Record<string, unknown>;
        const flow = store.loginFlow(String(id ?? ""));
        res.status(429).send(flow?.email ? codePage(flow.id, flow.email, message()) : page(req, { next: safeNext(next), email: String(email ?? ""), password: password !== undefined && !passwords, error: message() }));
      },
    });
  const codesLimit = visitorLimit(() => tr("Trop de codes demandés. Attends quelques minutes."));
  const triesLimit = visitorLimit(() => tr("Trop d'essais. Attends quelques minutes."));
  // Links from an e-mail and round trips to Google or Microsoft have their own count, apart from the forms.
  const linksLimit = visitorLimit(() => tr("Trop d'essais. Attends quelques minutes."));

  // ---------- e-mail code and link ----------

  const sendCode = async (req: Request, res: Response, email: string, next: string) => {
    res.locals[COUNTS] = true;
    const { flow, code, link } = store.createEmailLogin(email, next);
    await mailer!.send(signInMail(PRODUCT, flow.email!, code, `${config.publicUrl}/id/login/link/${link}`));
    res.cookie(FLOW_COOKIE, flow.id, shortCookie);
    res.redirect(303, `/id/login/code?f=${encodeURIComponent(flow.id)}`);
  };

  router.get("/id/login", (req, res) => {
    const user = currentUser(req);
    const next = safeNext(req.query.next);
    if (user) return res.redirect(afterSignIn(user, next));
    // A hosted organisation: one sign-in, the hub's. "?local=1" keeps this install's own form, as a way out.
    if (deps.hubSignIn && !req.query.local && !req.query.hub && !req.query.password) return res.redirect(`/id/hub/start?next=${encodeURIComponent(next)}`);
    res.send(page(req, { next, email: String(req.query.email ?? ""), password: req.query.password === "1" }));
  });

  router.post("/id/login/email", form, sameOrigin, codesLimit, async (req, res) => {
    const next = safeNext(req.body.next);
    const email = String(req.body.email ?? "").trim();
    if (!mailer) return res.redirect(303, `/id/login?next=${encodeURIComponent(next)}`);
    if (!validEmail(email)) return res.status(400).send(page(req, { next, email, error: tr("Cette adresse e-mail n'a pas l'air valide.") }));
    const why = refusal(req, email);
    if (why) return res.status(403).send(page(req, { next, email, error: why }));
    if (store.loginThrottled(email)) return res.status(429).send(page(req, { next, email, error: tr("Trop de codes demandés. Attends quelques minutes.") }));
    try {
      await sendCode(req, res, email, next);
    } catch (error) {
      console.error("mail:", error);
      res.status(502).send(page(req, { next, email, error: tr("L'e-mail n'a pas pu partir. Réessaie dans un instant.") }));
    }
  });

  router.get("/id/login/code", (req, res) => {
    const flow = store.loginFlow(String(req.query.f ?? ""));
    if (!flow || flow.kind !== "email") return res.redirect("/id/login");
    res.send(codePage(flow.id, flow.email!));
  });

  router.post("/id/login/code", form, sameOrigin, triesLimit, async (req, res) => {
    const id = String(req.body.flow ?? "");
    const open = store.loginFlow(id);
    if (!open || open.kind !== "email") return res.status(400).send(page(req, { next: "/id", error: tr("Ce code a expiré. Demande-en un nouveau.") }));
    if (cookies(req)[FLOW_COOKIE] !== id) return res.status(400).send(page(req, { next: open.next, email: open.email!, error: tr("Termine la connexion dans le navigateur où tu as demandé le code.") }));
    const typed = [1, 2, 3, 4, 5, 6].map((n) => String(req.body[`d${n}`] ?? "")).join("") || String(req.body.code ?? "");
    const { flow, attemptsLeft } = store.checkLoginCode(id, typed);
    if (!flow) {
      if (attemptsLeft <= 0) return res.status(400).send(page(req, { next: open.next, email: open.email!, error: tr("Trop d'essais. Demande un nouveau code.") }));
      return res.status(400).send(codePage(id, open.email!, tr`Ce n'est pas le bon code. Encore ${attemptsLeft} essai${attemptsLeft > 1 ? "s" : ""}.`));
    }
    await finish(req, res, flow.email!, flow.next);
  });

  router.post("/id/login/resend", form, sameOrigin, codesLimit, async (req, res) => {
    const flow = store.loginFlow(String(req.body.flow ?? ""));
    if (!flow || !flow.email || !mailer) return res.redirect(303, "/id/login");
    if (store.loginThrottled(flow.email)) return res.status(429).send(codePage(flow.id, flow.email, tr("Trop de codes demandés. Attends quelques minutes.")));
    store.useLoginFlow(flow.id);
    try {
      await sendCode(req, res, flow.email, flow.next);
    } catch (error) {
      console.error("mail:", error);
      res.status(502).send(codePage(flow.id, flow.email, tr("L'e-mail n'a pas pu partir. Réessaie dans un instant.")));
    }
  });

  // The link in the e-mail. It works only in the browser that asked for it, so a link scanner can't use it
  // and a forwarded link can't sign someone else in.
  router.get("/id/login/link/:token", linksLimit, async (req, res) => {
    const peek = store.peekLoginLink(req.params.token);
    if (!peek) return res.status(400).send(page(req, { next: "/id", error: tr("Ce lien a expiré ou a déjà servi. Demande un nouveau code.") }));
    if (cookies(req)[FLOW_COOKIE] !== peek.id) {
      return res.send(
        authPage({
          title: tr("Connexion"),
          body: tr`<h1>Ouvre le lien sur le bon appareil</h1><p class="lead">Ce lien marche dans le navigateur où tu as demandé le code. Sinon, tape le code à 6 chiffres de l'e-mail.</p>`,
        }),
      );
    }
    const flow = store.useLoginLink(req.params.token);
    if (!flow) return res.status(400).send(page(req, { next: "/id", error: tr("Ce lien a expiré. Demande un nouveau code.") }));
    await finish(req, res, flow.email!, flow.next);
  });

  // ---------- password (self-host without e-mail) ----------

  // Slow down password guessing: after 5 wrong tries on one address, wait 15 minutes.
  const PASSWORD_MAX_FAILS = 5;
  const PASSWORD_LOCK_MS = 15 * 60_000;
  const passwordFails = new Map<string, { count: number; since: number }>();
  router.post("/id/login/password", form, sameOrigin, triesLimit, async (req, res) => {
    const next = safeNext(req.body.next);
    const email = String(req.body.email ?? "");
    const key = email.trim().toLowerCase();
    if (!validEmail(key) || (!passwords && !passwordAccounts.has(key))) {
      return res.status(401).send(page(req, { next, email, password: passwordAccounts.size > 0, error: tr("Adresse ou mot de passe incorrect.") }));
    }
    const now = Date.now();
    for (const [k, f] of passwordFails) if (now - f.since > PASSWORD_LOCK_MS) passwordFails.delete(k);
    const fails = passwordFails.get(key);
    if (fails && fails.count >= PASSWORD_MAX_FAILS) {
      return res.status(429).send(page(req, { next, email, password: !passwords, error: tr("Trop d'essais. Réessaie dans 15 minutes.") }));
    }
    const user = store.checkPassword(email, String(req.body.password ?? ""));
    if (!user) {
      passwordFails.set(key, { count: (fails?.count ?? 0) + 1, since: fails?.since ?? now });
      return res.status(401).send(page(req, { next, email, password: !passwords, error: tr("Adresse ou mot de passe incorrect.") }));
    }
    passwordFails.delete(key);
    setSession(res, user);
    res.redirect(303, afterSignIn(user, next));
  });

  // ---------- Google and Microsoft ----------

  router.get("/id/oauth/:provider", linksLimit, async (req, res, nextFn) => {
    const p = social.find((s) => s.id === req.params.provider);
    if (!p) return res.status(404).end();
    res.locals[COUNTS] = true;
    try {
      const state = randomBytes(24).toString("base64url");
      const { url, verifier, nonce } = await startSocial(p, config.publicUrl, state);
      store.createOAuthLogin(state, safeNext(req.query.next), { provider: p.id, verifier, nonce });
      res.cookie(FLOW_COOKIE, state, shortCookie);
      res.redirect(url);
    } catch (error) {
      nextFn(error);
    }
  });

  router.get("/id/oauth/:provider/callback", linksLimit, async (req, res) => {
    const p = social.find((s) => s.id === req.params.provider);
    const state = String(req.query.state ?? "");
    const flow = store.loginFlow(state);
    if (!p || !flow || flow.kind !== "oauth" || cookies(req)[FLOW_COOKIE] !== state) {
      return res.status(400).send(page(req, { next: "/id", error: tr("La connexion a expiré. Réessaie.") }));
    }
    store.useLoginFlow(state);
    const extra = JSON.parse(flow.extra ?? "{}") as { provider?: string; verifier?: string; nonce?: string };
    if (extra.provider !== p.id || req.query.error || !req.query.code) {
      return res.status(400).send(page(req, { next: flow.next, error: tr`${p.label} n'a pas confirmé la connexion.` }));
    }
    try {
      const who = await finishSocial(p, config.publicUrl, String(req.query.code), extra.verifier!, extra.nonce!);
      await finish(req, res, who.email, flow.next, who.name);
    } catch (error) {
      console.error(`oauth ${p.id}:`, error instanceof Error ? error.message : error);
      const message = error instanceof SocialError ? error.forPerson : tr("La connexion n'a pas abouti. Réessaie.");
      res.status(400).send(page(req, { next: flow.next, error: message }));
    }
  });

  // ---------- first run (self-host) ----------

  router.get("/id/setup", (req, res) => {
    if (config.mode === "hosted") return res.redirect("/id/space");
    if (!firstRun()) return res.redirect("/id");
    res.send(setupWaitPage());
  });

  router.get("/id/setup/:token", (req, res) => {
    const token = store.getSetting("setup.token");
    if (!firstRun() || !token || req.params.token !== token) return res.redirect("/id");
    res.cookie(SETUP_COOKIE, token, { ...shortCookie, maxAge: 60 * 60_000 });
    if (passwords) return res.send(ownerPasswordPage());
    res.redirect("/id/login?next=%2Fid");
  });

  const ownerPasswordPage = (error?: string, values: Record<string, string> = {}) =>
    authPage({
      title: tr("Compte propriétaire"),
      body: tr`<h1>Crée le compte propriétaire</h1><p class="lead">C'est la première connexion de cette installation.</p>${errorBox(error)}
<form method="post" action="/id/setup/owner">
<label for="name">Ton nom</label><input class="in" id="name" name="name" required value="${esc(values.name ?? "")}">
<label for="email">Adresse e-mail</label><input class="in" id="email" name="email" type="email" autocomplete="username" required value="${esc(values.email ?? config.ownerEmail ?? "")}">
<label for="password">Mot de passe (10 caractères minimum)</label><input class="in" id="password" name="password" type="password" autocomplete="new-password" minlength="10" required>
<button class="btn primary">Continuer</button></form>`,
    });

  router.post("/id/setup/owner", form, sameOrigin, (req, res) => {
    if (!firstRun() || !setupOk(req) || !passwords) return res.redirect(303, "/id");
    const { name = "", email = "", password = "" } = req.body as Record<string, string>;
    const problem = !name.trim()
      ? tr("Indique ton nom.")
      : !validEmail(email)
        ? tr("Cette adresse e-mail n'a pas l'air valide.")
        : password.length < 10
          ? tr("Le mot de passe doit faire au moins 10 caractères.")
          : refusal(req, email);
    if (problem) return res.status(400).send(ownerPasswordPage(problem, { name, email }));
    const user = store.createUser(email, name, password);
    setSession(res, user);
    res.redirect(303, "/id/space");
  });

  // ---------- first time: name ----------

  router.get("/id/welcome", (req, res) => {
    const user = currentUser(req);
    if (!user) return res.redirect("/id/login");
    res.send(welcomePage(safeNext(req.query.next), user.name));
  });
  router.post("/id/welcome", form, sameOrigin, async (req, res) => {
    const user = currentUser(req);
    if (!user) return res.redirect(303, "/id/login");
    const next = safeNext(req.body.next);
    const name = String(req.body.name ?? "").trim().slice(0, 80);
    if (!name) return res.status(400).send(welcomePage(next, "", tr("Indique ton nom.")));
    store.setName(user.id, name);
    const named = store.userById(user.id)!;
    await autoJoin(named);
    res.redirect(303, afterSignIn(named, next));
  });

  // ---------- team space ----------

  /** Hosted: anyone can start a team. Self-host: only the first person, once. */
  const mayCreateSpace = () => config.mode === "hosted" || store.workspaceCount() === 0;

  router.get("/id/space", (req, res) => {
    const user = currentUser(req);
    if (!user) return res.redirect(`/id/login?next=${encodeURIComponent("/id/space")}`);
    if (!mayCreateSpace()) return res.redirect("/id");
    res.send(spacePage(user, safeNext(req.query.next, "/id/ready")));
  });
  router.post("/id/space", form, sameOrigin, (req, res) => {
    const user = currentUser(req);
    if (!user) return res.redirect(303, "/id/login");
    if (!mayCreateSpace()) return res.redirect(303, "/id");
    const next = safeNext(req.body.next, "/id/ready");
    const name = String(req.body.workspace ?? "").trim().slice(0, 80);
    if (!name) return res.status(400).send(spacePage(user, next, tr("Donne un nom à ton espace.")));
    const ws = store.createWorkspace(name, config.mode === "selfhost" ? "selfhost" : "free");
    store.addMember(ws.id, user.id, "owner");
    const domain = emailDomain(user.email);
    if (req.body.open === "on" && domain && !isPublicDomain(domain)) store.setAllowedDomain(ws.id, domain);
    store.clearSetupToken();
    res.clearCookie(SETUP_COOKIE, { path: "/id" });
    // Several teams (hosted): look at the new one.
    res.cookie("dada_ws", ws.id, { httpOnly: true, secure, sameSite: "lax", path: "/id", maxAge: 365 * 86400_000 });
    const elsewhere = deps.afterSpace?.(ws, user);
    if (elsewhere) return res.redirect(303, elsewhere);
    // Straight on to where the person was going (an agent asking for access), else the "C'est prêt" screen.
    res.redirect(303, next === "/id" || next.startsWith("/id/space") ? "/id/ready" : next);
  });

  router.get("/id/ready", (req, res) => {
    const user = currentUser(req);
    if (!user) return res.redirect("/id/login");
    res.send(
      authPage({
        title: tr("C'est prêt"),
        signedIn: true,
        body: tr`<div class="ok">${icons.check}</div><h1>C'est prêt</h1><p class="lead">Dernière étape : relie Claude ou ChatGPT, pour qu'ils publient ici.</p>
<a class="btn primary" href="/id/connect#claude">Relier Claude</a><a class="btn" href="/id/connect#chatgpt">Relier ChatGPT</a><a class="btn quiet" href="/">Plus tard, voir la bibliothèque</a>`,
      }),
    );
  });

  // It may accept invitations: a few tries a minute from one address is plenty.
  const noAccessLimit = rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: "draft-8", legacyHeaders: false, validate: { trustProxy: false } });
  router.get("/id/no-access", noAccessLimit, async (req, res) => {
    const user = currentUser(req);
    if (!user) return res.redirect("/id/login");
    // An invitation may have arrived since: take it now.
    if (!store.membershipsOf(user.id).length && store.invitesForEmail(user.email).length) await autoJoin(user);
    if (store.membershipsOf(user.id).length) return res.redirect("/id");
    res.send(
      authPage({
        title: tr("Pas encore d'accès"),
        signedIn: true,
        body: tr`<h1>Pas encore d'accès</h1><p class="lead">Tu es connecté avec <b>${esc(user.email)}</b>, mais cette adresse ne fait partie d'aucun espace. Demande un lien d'invitation à ton équipe.</p>
<a class="btn" href="/id/logout">Changer d'adresse</a>`,
      }),
    );
  });

  const welcomePage = (next: string, name: string, error?: string) =>
    authPage({
      title: tr("Ton nom"),
      signedIn: true,
      body: tr`<h1>Comment t'appelles-tu ?</h1><p class="lead">C'est le nom que ton équipe verra sur tes pages et tes commentaires.</p>${errorBox(error)}
<form method="post" action="/id/welcome"><input type="hidden" name="next" value="${esc(next)}">
<label for="name">Ton nom</label><input class="in" id="name" name="name" autocomplete="name" required autofocus value="${esc(name)}">
<button class="btn primary">Continuer</button></form>`,
    });

  const spacePage = (user: User, next: string, error?: string) => {
    const domain = emailDomain(user.email);
    const open =
      domain && !isPublicDomain(domain)
        ? tr`<label class="row" style="margin:6px 0 0;color:inherit;font-size:inherit"><div>Ouvrir à toute l'équipe<small>Toute personne avec une adresse @${esc(domain)} peut entrer sans invitation.</small></div><input type="checkbox" class="sw" name="open" checked aria-label="Ouvrir à toute l'équipe"></label>`
        : "";
    return authPage({
      title: tr("Ton espace"),
      signedIn: true,
      body: tr`<h1>Crée ton espace</h1><p class="lead">Un espace, c'est ton équipe et ses pages. Tu pourras inviter du monde après.</p>${errorBox(error)}
<form method="post" action="/id/space"><input type="hidden" name="next" value="${esc(next)}">
<label for="ws">Nom de l'espace</label><input class="in" id="ws" name="workspace" required autofocus>
${open}<button class="btn primary">Créer l'espace</button></form>
<p class="small">Tu rejoins plutôt une équipe ? Demande-lui un lien d'invitation.</p>`,
    });
  };

  return { router, page, afterSignIn, passwords, finish: async (req, res, email, next, name, viaHub) => void (await finish(req, res, email, next, name, viaHub)) };
}
