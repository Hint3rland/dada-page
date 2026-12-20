import express, { type Request, type Response } from "express";
import type { PageContext } from "./app.ts";
import {
  type BillingOption,
  billingState,
  CREDIT_PACKS,
  cleanOptions,
  creditKey,
  hasPaidFeatures,
  money,
  OPTION_LABELS,
  OPTIONS,
  optionKey,
  type Period,
  PERIODS,
  type PriceInfo,
  seatKey,
} from "./billing.ts";
import type { Config } from "./config.ts";
import type { Store, Workspace } from "./db.ts";
import { planChooser } from "./plan-view.ts";
import { errorBox, esc, navExtras, page } from "./views.ts";

/**
 * Routes only the hosted offer has: open sign-up, several teams per person, and subscriptions.
 * A self-hosted install never mounts them.
 */

/** Members allowed on the free plan. Set by the operator, not in the repo's docs or code defaults that matter. */
/** Hosted: days of trial on a new subscription (card given at the start, first payment after). */
export function trialDays(env: NodeJS.ProcessEnv = process.env): number {
  const n = parseInt(env.DADA_TRIAL_DAYS ?? "7", 10);
  return Number.isFinite(n) && n >= 0 && n <= 60 ? n : 7;
}

export function freeMemberLimit(env: NodeJS.ProcessEnv = process.env): number {
  const n = parseInt(env.DADA_FREE_MAX_MEMBERS ?? "3", 10);
  return Number.isFinite(n) && n > 0 ? n : 3;
}

/** A message when the team cannot invite anyone else on its plan, else null. */
export function memberLimitMessage(config: Config, store: Store, ws: Workspace): string | null {
  // A hosted organisation runs as its own install: its plan comes from the hosted site (see usage.ts).
  if (hasPaidFeatures(ws) || (config.mode !== "hosted" && ws.plan === "selfhost")) return null;
  const fromSite = parseInt(store.getSetting("cell.max_members") ?? "", 10);
  const limit = Number.isFinite(fromSite) && fromSite > 0 ? fromSite : freeMemberLimit();
  if (store.seatCount(ws.id) < limit) return null;
  const where = config.mode === "hosted" ? "Passe à l’abonnement" : "Passe à l’abonnement depuis « Vos organisations »";
  return `Le plan gratuit permet ${limit} personnes (invitations en attente comprises). ${where} pour inviter plus de monde.`;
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
  const manager = (req: Request, res: Response) => {
    const user = requireUser(req, res);
    if (!user) return null;
    const { workspace, role } = currentWorkspace(req, user)!;
    if (role !== "owner" && role !== "admin") {
      res.status(403).send("Réservé aux propriétaires et admins.");
      return null;
    }
    return { user, workspace };
  };
  const show = async (res: Response, ws: Workspace, canManage: boolean, status = "", error?: string, code = 200) => {
    const prices = billing ? await billing.prices().catch(() => null) : null;
    res.status(code).send(billingPage(store, ws, canManage, Boolean(billing), status, prices, error));
  };

  router.get("/id/billing", async (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    const { workspace, role } = currentWorkspace(req, user)!;
    if (billing) await billing.syncSeats(workspace).catch((e) => console.error("billing seats:", e instanceof Error ? e.message : e));
    await show(res, store.workspace(workspace.id) ?? workspace, role === "owner" || role === "admin", String(req.query.status ?? ""));
  });

  router.post("/id/billing/checkout", form, sameOrigin, async (req, res) => {
    const m = manager(req, res);
    if (!m) return;
    if (!billing) return show(res, m.workspace, true, "", "Les paiements ne sont pas encore configurés sur ce serveur.", 503);
    const period: Period | undefined = req.body?.period === "month" ? "month" : req.body?.period === "6m" ? "6m" : undefined;
    try {
      const trial = m.workspace.billing_subscription_id ? 0 : trialDays();
      res.redirect(303, await billing.checkoutUrl(m.workspace, m.user.email, { period, options: cleanOptions(req.body?.option), trialDays: trial }));
    } catch (error) {
      console.error("billing checkout:", error);
      await show(res, m.workspace, true, "", "Le paiement n'a pas pu démarrer. Réessaie dans un instant.", 502);
    }
  });

  router.post("/id/billing/options", form, sameOrigin, async (req, res) => {
    const m = manager(req, res);
    if (!m) return;
    if (!billing) return res.status(503).end();
    try {
      await billing.setOptions(m.workspace, cleanOptions(req.body?.option));
      res.redirect(303, "/id/billing?status=options");
    } catch (error) {
      console.error("billing options:", error);
      await show(res, m.workspace, true, "", "Les options n'ont pas pu être changées. Réessaie dans un instant.", 502);
    }
  });

  router.post("/id/billing/credits", form, sameOrigin, async (req, res) => {
    const m = manager(req, res);
    if (!m) return;
    if (!billing) return res.status(503).end();
    try {
      res.redirect(303, await billing.creditsUrl(m.workspace, m.user.email, String(req.body?.pack ?? "")));
    } catch (error) {
      console.error("billing credits:", error);
      await show(res, m.workspace, true, "", "La recharge n'a pas pu démarrer. Réessaie dans un instant.", 502);
    }
  });

  router.post("/id/billing/portal", form, sameOrigin, async (req, res) => {
    const m = manager(req, res);
    if (!m) return;
    if (!billing) return res.status(503).end();
    try {
      res.redirect(303, await billing.portalUrl(m.workspace));
    } catch (error) {
      console.error("billing portal:", error);
      await show(res, m.workspace, true, "", "Le portail de paiement n'a pas pu s'ouvrir.", 502);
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

function billingPage(store: Store, ws: Workspace, canManage: boolean, configured: boolean, status: string, prices: Map<string, PriceInfo> | null, error?: string) {
  const paid = hasPaidFeatures(ws);
  const state = billingState(store, ws.id);
  const seats = paid && state.seats > 0 ? state.seats : store.seatCount(ws.id);
  // Not subscribed yet: the same chooser as at sign-up (a trial only for a team that never had one).
  if (canManage && configured && !paid) {
    return page({
      title: "Abonnement",
      user: { name: "" },
      wide: true,
      body: planChooser({
        action: "/id/billing/checkout",
        orgName: ws.name,
        prices,
        trialDays: ws.billing_subscription_id ? 0 : trialDays(),
        seats,
        error,
        note: status === "cancel" ? "Rien n'a été prélevé." : undefined,
        launch: process.env["DADA_OFFRE"]?.trim() || undefined,
      }),
    });
  }
  const banner =
    status === "success"
      ? `<div class="note">Merci ! Le paiement est confirmé par Stripe. Le statut se met à jour dans quelques secondes.</div>`
      : status === "credits"
        ? `<div class="note">Merci ! Les crédits apparaissent ici dans quelques secondes.</div>`
        : status === "options"
          ? `<div class="note">Options mises à jour. La différence est calculée au prorata sur la prochaine facture.</div>`
          : status === "cancel"
            ? `<div class="note">Paiement annulé. Rien n'a été facturé.</div>`
            : "";
  const statusText = ws.plan_status ? (statusLabel[ws.plan_status] ?? ws.plan_status) : paid ? "Actif" : "—";
  const price = (key: string) => prices?.get(key);
  // Monthly amount of a price, for display ("par mois").
  const perMonth = (key: string) => {
    const p = price(key);
    return p ? money(Math.round(p.unit_amount / (p.interval_count || 1)), p.currency) : null;
  };
  const optionRows = (period: Period, checked: readonly BillingOption[]) =>
    OPTIONS.filter((o) => price(optionKey(o, period)))
      .map(
        (o) =>
          `<label class="check"><input type="checkbox" name="option" value="${o}"${checked.includes(o) ? " checked" : ""}> ${esc(OPTION_LABELS[o])} <span class="hint">${esc(perMonth(optionKey(o, period)) ?? "")} par mois</span></label>`,
      )
      .join("");
  const periods = PERIODS.filter((p) => price(seatKey(p)));
  const periodLabel: Record<Period, string> = { "6m": "Tous les 6 mois", month: "Au mois, sans engagement" };

  let actions = "";
  if (!canManage) actions = `<p class="lead">Seuls les propriétaires et les admins gèrent l'abonnement.</p>`;
  else if (!configured) actions = `<div class="note">Les paiements ne sont pas encore configurés sur ce serveur.</div>`;
  else if (!paid) {
    const choose = periods.length
      ? `<fieldset class="stack"><legend>Paiement</legend>${periods
          .map(
            (p, i) =>
              `<label class="check"><input type="radio" name="period" value="${p}"${i === 0 ? " checked" : ""}> ${periodLabel[p]} <span class="hint">${esc(perMonth(seatKey(p)) ?? "")} par personne et par mois</span></label>`,
          )
          .join("")}</fieldset>${
          optionRows("6m", []) ? `<fieldset class="stack"><legend>Options pour l'organisation</legend>${optionRows("6m", [])}</fieldset>` : ""
        }`
      : "";
    actions = `<form method="post" action="/id/billing/checkout">${choose}<p class="hint">${seats} ${seats > 1 ? "personnes" : "personne"} aujourd'hui. Le nombre suit l'équipe ; les agents et les invités ne comptent pas.</p><button class="btn primary inline">S'abonner</button></form>`;
  } else {
    const period = state.period ?? "6m";
    const opts = optionRows(period, state.options);
    // Credits are for the remote computer: hidden until it exists (DADA_REMOTE_COMPUTER=on).
    const packs = process.env["DADA_REMOTE_COMPUTER"] === "on" ? CREDIT_PACKS.filter((k) => price(creditKey(k))) : [];
    actions = `${
      opts
        ? `<form method="post" action="/id/billing/options"><fieldset class="stack"><legend>Options pour l'organisation</legend>${opts}</fieldset><button class="btn inline">Mettre à jour les options</button></form>`
        : ""
    }${
      packs.length
        ? `<h2>Crédits ordinateur à distance</h2><p>Solde : <b>${esc(money(state.credits_cents, price(creditKey(packs[0]!))!.currency))}</b>. Facturé à la minute.</p><div class="actions">${packs
            .map((k) => {
              const p = price(creditKey(k))!;
              return `<form method="post" action="/id/billing/credits"><input type="hidden" name="pack" value="${k}"><button class="btn inline">Recharger ${esc(money(p.unit_amount, p.currency))}</button></form>`;
            })
            .join("")}</div>`
        : ""
    }`;
  }
  const portal =
    canManage && configured && ws.billing_customer_id
      ? `<form method="post" action="/id/billing/portal"><button class="btn inline">Gérer le paiement et les factures</button></form>`
      : "";
  return page({
    title: "Abonnement",
    user: { name: "" },
    body: `<h1>Abonnement</h1><p class="lead">${esc(ws.name)}</p>${banner}${errorBox(error)}
<table>
<tr><td>Plan</td><td><span class="tag ${paid ? "" : "red"}">${paid ? "Payant" : "Gratuit"}</span></td></tr>
<tr><td>Statut</td><td>${esc(statusText)}</td></tr>
${paid && state.period ? `<tr><td>Paiement</td><td>${periodLabel[state.period]}</td></tr>` : ""}
<tr><td>Personnes</td><td>${seats}${paid ? "" : ` sur ${freeMemberLimit()}`}</td></tr>
${paid && state.options.length ? `<tr><td>Options</td><td>${state.options.map((o) => esc(OPTION_LABELS[o])).join(", ")}</td></tr>` : ""}
</table>${actions}${portal}`,
  });
}
