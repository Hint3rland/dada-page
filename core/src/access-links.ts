import express from "express";
import { rateLimit } from "express-rate-limit";
import { hashToken, newToken, type Store, type User } from "./db.ts";
import { authPage, errorBox, esc } from "./views.ts";
import { tr } from "./lang/index.ts";

/**
 * A one-time link to choose a password, for an install without e-mail.
 *
 * People who come from a hosted organisation have no password (they signed in with a code by e-mail).
 * Someone with access to the server makes the link: ./move.sh access person@example.com
 */
const DAYS = 3;
const KEY = "access.";

export function accessLink(store: Store, publicUrl: string, userId: string): string {
  const token = newToken();
  store.setSetting(`${KEY}${hashToken(token)}`, JSON.stringify({ user: userId, until: Date.now() + DAYS * 86400_000 }));
  return `${publicUrl}/id/access/${token}`;
}

export function accessRoutes(deps: { store: Store; form: express.RequestHandler; sameOrigin: express.RequestHandler; enabled: boolean; signIn: (res: express.Response, user: User) => void }): express.Router {
  const { store } = deps;
  const router = express.Router();
  if (!deps.enabled) return router;
  const limit = rateLimit({ windowMs: 60_000, limit: 20, standardHeaders: "draft-8", legacyHeaders: false, validate: { trustProxy: false } });

  const read = (token: string): { key: string; user: User } | null => {
    const key = `${KEY}${hashToken(token)}`;
    const raw = store.getSetting(key);
    if (!raw) return null;
    const v = JSON.parse(raw) as { user: string; until: number };
    const user = v.until > Date.now() ? store.userById(v.user) : null;
    return user ? { key, user } : null;
  };
  const show = (token: string, user: User, error?: string) =>
    authPage({
      title: tr("Choisir un mot de passe"),
      body: tr`<h1>Choisis ton mot de passe</h1><p class="lead">Pour le compte ${esc(user.email)}.</p>${errorBox(error)}
<form method="post" action="/id/access/${encodeURIComponent(token)}">
<label for="password">Mot de passe (10 caractères minimum)</label><input class="in" id="password" name="password" type="password" autocomplete="new-password" minlength="10" required>
<button class="btn primary">Continuer</button></form>`,
    });
  const gone = authPage({ title: tr("Lien expiré"), body: tr`<h1>Ce lien ne marche plus</h1><p class="lead">Il sert une seule fois, pendant ${DAYS} jours. Demande un nouveau lien à la personne qui gère le serveur.</p>` });

  router.get("/id/access/:token", limit, (req, res) => {
    const hit = read(String(req.params.token));
    res.set("cache-control", "no-store").status(hit ? 200 : 410).send(hit ? show(String(req.params.token), hit.user) : gone);
  });
  router.post("/id/access/:token", limit, deps.form, deps.sameOrigin, (req, res) => {
    const token = String(req.params.token);
    const hit = read(token);
    if (!hit) return res.status(410).send(gone);
    const password = String(req.body?.password ?? "");
    if (password.length < 10) return res.status(400).send(show(token, hit.user, tr("Le mot de passe doit faire au moins 10 caractères.")));
    store.setPassword(hit.user.id, password);
    store.db.prepare("DELETE FROM settings WHERE key = ?").run(hit.key);
    deps.signIn(res, hit.user);
    res.redirect(303, "/id");
  });
  return router;
}
