import express, { type Request, type Response } from "express";
import type { PageContext } from "./app.ts";
import { hasPaidFeatures } from "./billing.ts";
import type { Config } from "./config.ts";
import type { Store, Workspace } from "./db.ts";
import { errorBox, esc, navExtras, page } from "./views.ts";

/**
 * Routes only the hosted offer has: open sign-up, several teams per person, and subscriptions.
 * A self-hosted install never mounts them.
 */

/** Members allowed on the free plan. Set by the operator, not in the repo's docs or code defaults that matter. */
export function freeMemberLimit(env: NodeJS.ProcessEnv = process.env): number {
  const n = parseInt(env.DADA_FREE_MAX_MEMBERS ?? "3", 10);
  return Number.isFinite(n) && n > 0 ? n : 3;
}

/** A message when the team cannot invite anyone else on its plan, else null. */
export function memberLimitMessage(config: Config, store: Store, ws: Workspace): string | null {
  if (config.mode !== "hosted" || hasPaidFeatures(ws)) return null;
  const limit = freeMemberLimit();
  if (store.seatCount(ws.id) < limit) return null;
  return `Le plan gratuit permet ${limit} personnes (invitations en attente comprises). Passe à l’abonnement pour inviter plus de monde.`;
}

const statusLabel: Record<string, string> = {
  active: "Actif",
  trialing: "Essai",
  past_due: "Paiement en retard",
  unpaid: "Impayé",
  canceled: "Résilié",
  incomplete: "Paiement à finaliser",
  incomplete_expired: "Expiré",
  paused: "En pause",
};

export function hostedRoutes(ctx: PageContext): express.Router {
  const { config, store, billing, form, sameOrigin, currentUser, currentWorkspace, requireUser } = ctx;
  const router = express.Router();
  if (!navExtras.some((l) => l.href === "/id/billing")) navExtras.push({ href: "/id/billing", label: "Abonnement" });

  // ---------- sign-up: sign in (code, Google, Microsoft), then name the new team space ----------
  router.get("/id/signup", (req, res) => {
    res.redirect(currentUser(req) ? "/id/space" : `/id/login?next=${encodeURIComponent("/id/space")}`);
  });

  // ---------- subscription ----------
  router.get("/id/billing", (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    const { workspace, role } = currentWorkspace(req, user)!;
    res.send(billingPage(store, workspace, role === "owner" || role === "admin", Boolean(billing), String(req.query.status ?? "")));
  });

  router.post("/id/billing/checkout", form, sameOrigin, async (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    const { workspace, role } = currentWorkspace(req, user)!;
    if (role !== "owner" && role !== "admin") return res.status(403).send("Réservé aux propriétaires et admins.");
    if (!billing) return res.status(503).send(billingPage(store, workspace, true, false, "", "Les paiements ne sont pas encore configurés sur ce serveur."));
    try {
      res.redirect(303, await billing.checkoutUrl(workspace, user.email));
    } catch (error) {
      console.error("billing checkout:", error);
      res.status(502).send(billingPage(store, workspace, true, true, "", "Le paiement n'a pas pu démarrer. Réessaie dans un instant."));
    }
  });

  router.post("/id/billing/portal", form, sameOrigin, async (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    const { workspace, role } = currentWorkspace(req, user)!;
    if (role !== "owner" && role !== "admin") return res.status(403).send("Réservé aux propriétaires et admins.");
    if (!billing) return res.status(503).end();
    try {
      res.redirect(303, await billing.portalUrl(workspace));
    } catch (error) {
      console.error("billing portal:", error);
      res.status(502).send(billingPage(store, workspace, true, true, "", "Le portail de paiement n'a pas pu s'ouvrir."));
    }
  });

  // Stripe calls this. It needs the raw body to check the signature.
  router.post("/id/billing/webhook", express.raw({ type: "*/*", limit: "1mb" }), async (req: Request, res: Response) => {
    if (!billing) return res.status(503).json({ error: "billing not configured" });
    try {
      const type = await billing.handleWebhook(req.body as Buffer, req.get("stripe-signature"));
      res.json({ received: true, type });
    } catch (error) {
      console.error("billing webhook:", error instanceof Error ? error.message : error);
      res.status(400).json({ error: "invalid webhook" });
    }
  });

  return router;
}

function billingPage(store: Store, ws: Workspace, canManage: boolean, configured: boolean, status: string, error?: string) {
  const paid = hasPaidFeatures(ws);
  const seats = store.seatCount(ws.id);
  const banner =
    status === "success"
      ? `<div class="note">Merci ! Le paiement est confirmé par Stripe. Le statut se met à jour dans quelques secondes.</div>`
      : status === "cancel"
        ? `<div class="note">Paiement annulé. Rien n'a été facturé.</div>`
        : "";
  const state = ws.plan_status ? (statusLabel[ws.plan_status] ?? ws.plan_status) : paid ? "Actif" : "—";
  const actions = !canManage
    ? `<p class="lead">Seuls les propriétaires et les admins gèrent l'abonnement.</p>`
    : !configured
      ? `<div class="note">Les paiements ne sont pas encore configurés sur ce serveur.</div>`
      : `<div class="actions">${
          paid
            ? ""
            : `<form method="post" action="/id/billing/checkout"><button class="btn primary inline">S'abonner</button></form>`
        }${
          ws.billing_customer_id
            ? `<form method="post" action="/id/billing/portal"><button class="btn inline${paid ? " primary" : ""}">Gérer le paiement et les factures</button></form>`
            : ""
        }</div>`;
  return page({
    title: "Abonnement",
    user: { name: "" },
    body: `<h1>Abonnement</h1><p class="lead">${esc(ws.name)}</p>${banner}${errorBox(error)}
<table>
<tr><td>Plan</td><td><span class="tag ${paid ? "" : "red"}">${paid ? "Payant" : "Gratuit"}</span></td></tr>
<tr><td>Statut</td><td>${esc(state)}</td></tr>
<tr><td>Personnes</td><td>${seats}${paid ? "" : ` sur ${freeMemberLimit()}`}</td></tr>
</table>${actions}`,
  });
}
