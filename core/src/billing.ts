import Stripe from "stripe";
import type { Store, Workspace } from "./db.ts";

/**
 * Subscriptions for the hosted offer, with Stripe.
 *
 * - Checkout starts a subscription for a team. The price lives in Stripe (STRIPE_PRICE_ID), never in this repo.
 * - The customer portal lets the team change card, see invoices and cancel.
 * - A webhook keeps `plan` and `plan_status` on the team in step with Stripe.
 *
 * Settings:
 *   STRIPE_SECRET_KEY      the secret API key (keep it out of the repo)
 *   STRIPE_WEBHOOK_SECRET  the signing secret of the webhook endpoint <app>/id/billing/webhook
 *   STRIPE_PRICE_ID        the recurring price of the paid plan
 *   STRIPE_API_BASE        optional, for tests (e.g. http://127.0.0.1:12111)
 */
export interface BillingConfig {
  secretKey: string;
  webhookSecret: string;
  priceId: string;
  apiBase?: string;
}

export function billingConfigFromEnv(env: NodeJS.ProcessEnv): BillingConfig | null {
  const secretKey = env.STRIPE_SECRET_KEY?.trim();
  const webhookSecret = env.STRIPE_WEBHOOK_SECRET?.trim();
  const priceId = env.STRIPE_PRICE_ID?.trim();
  if (!secretKey || !webhookSecret || !priceId) return null;
  return { secretKey, webhookSecret, priceId, apiBase: env.STRIPE_API_BASE?.trim() || undefined };
}

/** Plan name given to a team whose subscription is active. */
export const PAID_PLAN = "pro";
export const FREE_PLAN = "free";

/** Statuses that keep the paid plan's features on. */
const GOOD_STANDING = new Set(["active", "trialing"]);

export class Billing {
  private readonly stripe: Stripe;

  constructor(
    private readonly config: BillingConfig,
    private readonly store: Store,
    private readonly publicUrl: string,
  ) {
    const options: Record<string, unknown> = { maxNetworkRetries: 2 };
    if (config.apiBase) {
      const base = new URL(config.apiBase);
      options.host = base.hostname;
      options.port = Number(base.port || (base.protocol === "https:" ? 443 : 80));
      options.protocol = base.protocol.replace(":", "");
    }
    this.stripe = new Stripe(config.secretKey, options as ConstructorParameters<typeof Stripe>[1]);
  }

  private async customerFor(ws: Workspace, email: string): Promise<string> {
    if (ws.billing_customer_id) return ws.billing_customer_id;
    const customer = await this.stripe.customers.create({ email, name: ws.name, metadata: { ws: ws.id } });
    this.store.updateBilling(ws.id, { billing_customer_id: customer.id });
    return customer.id;
  }

  /** Returns the Stripe Checkout address that starts the paid plan. */
  async checkoutUrl(ws: Workspace, email: string): Promise<string> {
    const customer = await this.customerFor(ws, email);
    const session = await this.stripe.checkout.sessions.create({
      mode: "subscription",
      customer,
      client_reference_id: ws.id,
      line_items: [{ price: this.config.priceId, quantity: 1 }],
      subscription_data: { metadata: { ws: ws.id } },
      allow_promotion_codes: true,
      success_url: `${this.publicUrl}/id/billing?status=success`,
      cancel_url: `${this.publicUrl}/id/billing?status=cancel`,
    });
    if (!session.url) throw new Error("Stripe returned no checkout URL");
    return session.url;
  }

  /** Returns the customer portal address (card, invoices, cancel). */
  async portalUrl(ws: Workspace): Promise<string> {
    if (!ws.billing_customer_id) throw new Error("This team has no subscription yet");
    const session = await this.stripe.billingPortal.sessions.create({
      customer: ws.billing_customer_id,
      return_url: `${this.publicUrl}/id/billing`,
    });
    return session.url;
  }

  /** Checks the signature and applies the event. Returns the event type, or throws on a bad signature. */
  async handleWebhook(rawBody: Buffer, signature: string | undefined): Promise<string> {
    if (!signature) throw new Error("missing signature");
    const event = await this.stripe.webhooks.constructEventAsync(rawBody, signature, this.config.webhookSecret);
    switch (event.type) {
      case "checkout.session.completed": {
        const session = event.data.object as Stripe.Checkout.Session;
        const wsId = session.client_reference_id;
        const ws = wsId ? this.store.workspace(wsId) : null;
        if (ws) {
          this.store.updateBilling(ws.id, {
            billing_customer_id: typeof session.customer === "string" ? session.customer : (session.customer?.id ?? ws.billing_customer_id),
            billing_subscription_id: typeof session.subscription === "string" ? session.subscription : (session.subscription?.id ?? null),
          });
        }
        break;
      }
      case "customer.subscription.created":
      case "customer.subscription.updated":
      case "customer.subscription.deleted":
      case "customer.subscription.paused":
      case "customer.subscription.resumed": {
        const sub = event.data.object as Stripe.Subscription;
        const customerId = typeof sub.customer === "string" ? sub.customer : sub.customer.id;
        const ws = (sub.metadata?.ws ? this.store.workspace(sub.metadata.ws) : null) ?? this.store.workspaceByBillingCustomer(customerId);
        if (!ws) break;
        const status = event.type === "customer.subscription.deleted" ? "canceled" : sub.status;
        this.store.updateBilling(ws.id, {
          billing_customer_id: customerId,
          billing_subscription_id: sub.id,
          plan_status: status,
          plan: GOOD_STANDING.has(status) || status === "past_due" ? PAID_PLAN : FREE_PLAN,
        });
        break;
      }
      default:
        break;
    }
    return event.type;
  }

  /** For tests: a signature header Stripe would send for this payload. */
  testSignature(payload: string): string {
    return this.stripe.webhooks.generateTestHeaderString({ payload, secret: this.config.webhookSecret });
  }
}

/** True when the team is on a paid plan in good standing (or self-hosted, where nothing is limited). */
export function hasPaidFeatures(ws: Workspace): boolean {
  if (ws.plan === "selfhost") return true;
  return ws.plan === PAID_PLAN && (ws.plan_status === null || GOOD_STANDING.has(ws.plan_status) || ws.plan_status === "past_due");
}
