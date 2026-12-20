import type { CoreExtension, ExtensionHooks } from "./extensions.ts";
import type { User, Workspace } from "./db.ts";
import { trialEndingMail } from "./mail.ts";
import { PRODUCT } from "./views.ts";
import { Billing, billingConfigFromEnv } from "./billing.ts";
import { cellRoutes, Cells, cellsConfigFromEnv } from "./cells.ts";
import { hostedRoutes } from "./hosted.ts";

/**
 * The hosted site (app.dadapage.com): open sign-up, subscriptions (Stripe) and organisations,
 * each organisation being its own install. Plugged into core with DADA_EXTENSIONS.
 * Does nothing on a self-hosted install.
 */
export function hostedExtension(opts: { billing?: Billing | null; cells?: Cells | null } = {}): CoreExtension {
  return {
    name: "hosted",
    setup({ config, store, mailer, ctx }): ExtensionHooks {
      if (config.mode !== "hosted") return {};
      const billingConfig = billingConfigFromEnv(process.env);
      const billing = opts.billing !== undefined ? opts.billing : billingConfig ? new Billing(billingConfig, store, config.publicUrl) : null;
      const cellsConfig = cellsConfigFromEnv(process.env);
      const cells = opts.cells !== undefined ? opts.cells : cellsConfig ? new Cells(store, cellsConfig, config.publicUrl) : null;
      const hctx = { ...ctx, billing };
      if (billing && mailer)
        billing.onTrialEnding = async (ws, endsAt) => {
          const endsOn = endsAt.toLocaleDateString("fr-FR", { day: "numeric", month: "long", timeZone: "Europe/Paris" });
          const link = cells ? `${config.publicUrl}/id/orgs/${ws.id}` : `${config.publicUrl}/id/billing`;
          for (const m of store.members(ws.id).filter((x) => x.role === "owner" && x.status !== "disabled"))
            await mailer.send(trialEndingMail(PRODUCT, m.email, ws.name, endsOn, link));
        };
      if (cells && billing) billing.seatsOf = (ws) => cells.peopleOf(ws.id) ?? store.seatCount(ws.id);
      return {
        early: cells ? cellRoutes(hctx, cells) : undefined,
        afterSpace: cells ? (ws: Workspace, user: User) => `/id/orgs/${encodeURIComponent(cells.create(ws, user).workspace_id)}?go=1` : undefined,
        routes: hostedRoutes(hctx),
      };
    },
  };
}

export default hostedExtension();
