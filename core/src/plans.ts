import type { Config } from "./config.ts";
import type { Store, Workspace } from "./db.ts";
import { tr } from "./lang/index.ts";

/**
 * Plan names and the free plan's member limit.
 * A hosted organisation runs this same code: its plan comes from the hosted site (see usage.ts).
 * A self-hosted install is "selfhost": nothing is limited.
 */

/** Plan name given to a team whose subscription is active. */
export const PAID_PLAN = "pro";
export const FREE_PLAN = "free";

const GOOD_STANDING = new Set(["active", "trialing"]);

/** True when the team is on a paid plan in good standing (or self-hosted, where nothing is limited). */
export function hasPaidFeatures(ws: Workspace): boolean {
  if (ws.plan === "selfhost") return true;
  return ws.plan === PAID_PLAN && (ws.plan_status === null || GOOD_STANDING.has(ws.plan_status) || ws.plan_status === "past_due");
}

/** Members allowed on the free plan. Set by the operator. */
export function freeMemberLimit(env: NodeJS.ProcessEnv = process.env): number {
  const n = parseInt(env.DADA_FREE_MAX_MEMBERS ?? "3", 10);
  return Number.isFinite(n) && n > 0 ? n : 3;
}

/** A message when the team cannot take one more member on its plan, else null. Guests are free: never ask for them. */
export function memberLimitMessage(config: Config, store: Store, ws: Workspace): string | null {
  if (hasPaidFeatures(ws) || (config.mode !== "hosted" && ws.plan === "selfhost")) return null;
  const fromSite = parseInt(store.getSetting("cell.max_members") ?? "", 10);
  const limit = Number.isFinite(fromSite) && fromSite > 0 ? fromSite : freeMemberLimit();
  if (store.seatCount(ws.id) < limit) return null;
  const where = config.mode === "hosted" ? tr("Passe à l’abonnement") : tr("Passe à l’abonnement depuis « Vos organisations »");
  return tr`Le plan gratuit permet ${limit} membres (invitations en attente comprises, invités à part). ${where} pour en ajouter.`;
}
