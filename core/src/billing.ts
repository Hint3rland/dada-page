import Stripe from "stripe";
import type { Store, Workspace } from "./db.ts";

/**
 * Subscriptions for the hosted offer, with Stripe.
 *
 * Prices live in Stripe, never in this repo. Core finds them by their lookup key, which
 * deploy/hosted/stripe-setup.mjs gives them:
 *
 *   dada_seat_6m, dada_seat_month             one person, paid every 6 months or every month
 *   dada_<option>_6m, dada_<option>_month     storage, per organisation: storage_500, storage_1000
 *                                             (media library + a second backup copy; both periods:
 *                                             a subscription bills all its lines on the same rhythm)
 *   dada_credits_<n>                          one-time top-ups for the remote computer (by the minute)
 *
 * Raising a price later: the setup script moves the lookup key to a new price. Teams already
 * subscribed keep the price they signed up with (launch price kept while they stay).
 *
 * - Checkout starts a subscription: one line for the people (quantity = people), one per option.
 * - The number of people follows the team; options can be changed on the billing page.
 * - The customer portal lets the team change card, see invoices and cancel.
 * - A webhook keeps the plan, its period, its options and the credit balance in step with Stripe.
 *
 * Settings:
 *   STRIPE_SECRET_KEY      the secret API key (keep it out of the repo)
 *   STRIPE_WEBHOOK_SECRET  the signing secret of the webhook endpoint <app>/id/billing/webhook
 *   STRIPE_PRICE_ID        optional: a single price, used when no dada_seat_* price exists
 *   STRIPE_API_BASE        optional, for tests (e.g. http://127.0.0.1:12111)
 */
export interface BillingConfig {
  secretKey: string;
  webhookSecret: string;
  priceId?: string;
  apiBase?: string;
}

export function billingConfigFromEnv(env: NodeJS.ProcessEnv): BillingConfig | null {
  const secretKey = env.STRIPE_SECRET_KEY?.trim();
  const webhookSecret = env.STRIPE_WEBHOOK_SECRET?.trim();
  if (!secretKey || !webhookSecret) return null;
  return { secretKey, webhookSecret, priceId: env.STRIPE_PRICE_ID?.trim() || undefined, apiBase: env.STRIPE_API_BASE?.trim() || undefined };
}

/** Plan name given to a team whose subscription is active. */
export const PAID_PLAN = "pro";
export const FREE_PLAN = "free";

export type Period = "6m" | "month";
export const PERIODS: readonly Period[] = ["6m", "month"];
export const OPTIONS = ["storage_500", "storage_1000"] as const;
export type BillingOption = (typeof OPTIONS)[number];
export const CREDIT_PACKS = ["10", "25", "50"] as const;

export const seatKey = (period: Period) => `dada_seat_${period}`;
export const optionKey = (option: BillingOption, period: Period) => `dada_${option}_${period}`;
export const creditKey = (pack: string) => `dada_credits_${pack}`;
export const ALL_KEYS: string[] = [
  ...PERIODS.map(seatKey),
  ...OPTIONS.flatMap((o) => PERIODS.map((p) => optionKey(o, p))),
  ...CREDIT_PACKS.map(creditKey),
];

/** Labels shown to people (French first). */
export const OPTION_LABELS: Record<BillingOption, string> = {
  storage_500: "Stockage 500 Go (médiathèque + sauvegarde)",
  storage_1000: "Stockage 1 To (médiathèque + sauvegarde)",
};
/** Only one size per family. */
const family = (o: BillingOption) => o.split("_")[0]!;

/** Statuses that keep the paid plan's features on. */
const GOOD_STANDING = new Set(["active", "trialing"]);

const BILLING_SCHEMA = `
CREATE TABLE IF NOT EXISTS billing_state (
  workspace_id TEXT PRIMARY KEY,
  period TEXT,
  seats INTEGER NOT NULL DEFAULT 0,
  options TEXT NOT NULL DEFAULT '[]',
  credits_cents INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS billing_credits (
  session_id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  cents INTEGER NOT NULL,
  at TEXT NOT NULL
);
`;

export interface BillingState {
  period: Period | null;
  seats: number;
  options: BillingOption[];
  credits_cents: number;
}

/** What the team pays for (period, people, options, credits). Readable without Stripe settings. */
export function billingState(store: Store, wsId: string): BillingState {
  store.db.exec(BILLING_SCHEMA);
  const row = store.db.prepare("SELECT * FROM billing_state WHERE workspace_id = ?").get(wsId) as
    | { period: string | null; seats: number; options: string; credits_cents: number }
    | undefined;
  if (!row) return { period: null, seats: 0, options: [], credits_cents: 0 };
  let options: BillingOption[] = [];
  try {
    options = (JSON.parse(row.options) as string[]).filter((o): o is BillingOption => (OPTIONS as readonly string[]).includes(o));
  } catch {
    /* keep none */
  }
  return { period: row.period === "6m" || row.period === "month" ? row.period : null, seats: row.seats, options, credits_cents: row.credits_cents };
}

function saveState(store: Store, wsId: string, patch: Partial<BillingState>): void {
  const now = { ...billingState(store, wsId), ...patch };
  store.db
    .prepare(
      `INSERT INTO billing_state (workspace_id, period, seats, options, credits_cents, updated_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(workspace_id) DO UPDATE SET period = excluded.period, seats = excluded.seats, options = excluded.options, credits_cents = excluded.credits_cents, updated_at = excluded.updated_at`,
    )
    .run(wsId, now.period, now.seats, JSON.stringify(now.options), now.credits_cents, new Date().toISOString());
}

/** A price as Stripe has it, for display. */
export interface PriceInfo {
  id: string;
  key: string;
  unit_amount: number;
  currency: string;
  interval: string | null;
  interval_count: number;
}

/** Turns the options a person picked into a clean list: known options, one size per family. */
export function cleanOptions(picked: unknown): BillingOption[] {
  const list = (Array.isArray(picked) ? picked : typeof picked === "string" ? [picked] : []).filter((o): o is BillingOption =>
    (OPTIONS as readonly string[]).includes(String(o)),
  );
  const byFamily = new Map<string, BillingOption>();
  for (const o of list) byFamily.set(family(o), o);
  return [...byFamily.values()].sort();
}

export class Billing {
  private readonly stripe: Stripe;
  private cache: { at: number; prices: Map<string, PriceInfo> } | null = null;
  /** How many people a team pays for. The hosted site overrides it with what each organisation reports. */
  seatsOf: (ws: Workspace) => number;
  /** Called when Stripe says a trial ends in about 3 days. The app sends the reminder e-mail. */
  onTrialEnding: ((ws: Workspace, endsAt: Date) => Promise<void> | void) | null = null;

  constructor(
    private readonly config: BillingConfig,
    private readonly store: Store,
    private readonly publicUrl: string,
  ) {
    store.db.exec(BILLING_SCHEMA);
    this.seatsOf = (ws) => store.seatCount(ws.id);
    const options: Record<string, unknown> = { maxNetworkRetries: 2 };
    if (config.apiBase) {
      const base = new URL(config.apiBase);
      options.host = base.hostname;
      options.port = Number(base.port || (base.protocol === "https:" ? 443 : 80));
      options.protocol = base.protocol.replace(":", "");
    }
    this.stripe = new Stripe(config.secretKey, options as ConstructorParameters<typeof Stripe>[1]);
  }

  /** The prices Stripe has under our lookup keys (cached 10 minutes). */
  async prices(): Promise<Map<string, PriceInfo>> {
    if (this.cache && Date.now() - this.cache.at < 10 * 60_000) return this.cache.prices;
    const prices = new Map<string, PriceInfo>();
    for (let i = 0; i < ALL_KEYS.length; i += 10) {
      const page = await this.stripe.prices.list({ lookup_keys: ALL_KEYS.slice(i, i + 10), active: true, limit: 100 });
      for (const p of page.data) {
        if (!p.lookup_key || p.unit_amount === null) continue;
        prices.set(p.lookup_key, {
          id: p.id,
          key: p.lookup_key,
          unit_amount: p.unit_amount,
          currency: p.currency,
          interval: p.recurring?.interval ?? null,
          interval_count: p.recurring?.interval_count ?? 1,
        });
      }
    }
    this.cache = { at: Date.now(), prices };
    return prices;
  }

  private async customerFor(ws: Workspace, email: string): Promise<string> {
    if (ws.billing_customer_id) return ws.billing_customer_id;
    const customer = await this.stripe.customers.create({ email, name: ws.name, metadata: { ws: ws.id } });
    this.store.updateBilling(ws.id, { billing_customer_id: customer.id });
    return customer.id;
  }

  /** Returns the Stripe Checkout address that starts the paid plan. */
  async checkoutUrl(
    ws: Workspace,
    email: string,
    choice: { period?: Period; options?: BillingOption[]; trialDays?: number; successPath?: string; cancelPath?: string } = {},
  ): Promise<string> {
    const prices = await this.prices();
    const period: Period = choice.period ?? "6m";
    const seat = prices.get(seatKey(period))?.id ?? this.config.priceId;
    if (!seat) throw new Error(`no price for ${seatKey(period)}`);
    const lines: { price: string; quantity: number }[] = [{ price: seat, quantity: Math.max(1, this.seatsOf(ws)) }];
    for (const o of cleanOptions(choice.options ?? [])) {
      const p = prices.get(optionKey(o, period));
      if (!p) throw new Error(`no price for ${optionKey(o, period)}`);
      lines.push({ price: p.id, quantity: 1 });
    }
    const customer = await this.customerFor(ws, email);
    const session = await this.stripe.checkout.sessions.create({
      mode: "subscription",
      customer,
      client_reference_id: ws.id,
      line_items: lines,
      // A trial: the card is taken now, the first payment comes when the trial ends (Stripe sends a reminder).
      subscription_data: { metadata: { ws: ws.id }, ...(choice.trialDays && !ws.billing_subscription_id ? { trial_period_days: choice.trialDays } : {}) },
      payment_method_collection: "always",
      allow_promotion_codes: true,
      billing_address_collection: "required",
      tax_id_collection: { enabled: true },
      customer_update: { name: "auto", address: "auto" },
      success_url: `${this.publicUrl}${choice.successPath ?? "/id/billing?status=success"}`,
      cancel_url: `${this.publicUrl}${choice.cancelPath ?? "/id/billing?status=cancel"}`,
    });
    if (!session.url) throw new Error("Stripe returned no checkout URL");
    return session.url;
  }

  /** Returns a one-time payment address that adds credits for the remote computer. */
  async creditsUrl(ws: Workspace, email: string, pack: string): Promise<string> {
    if (!(CREDIT_PACKS as readonly string[]).includes(pack)) throw new Error("unknown credit pack");
    const price = (await this.prices()).get(creditKey(pack));
    if (!price) throw new Error(`no price for ${creditKey(pack)}`);
    const customer = await this.customerFor(ws, email);
    const session = await this.stripe.checkout.sessions.create({
      mode: "payment",
      customer,
      client_reference_id: ws.id,
      line_items: [{ price: price.id, quantity: 1 }],
      metadata: { ws: ws.id, credits: pack },
      invoice_creation: { enabled: true },
      success_url: `${this.publicUrl}/id/billing?status=credits`,
      cancel_url: `${this.publicUrl}/id/billing?status=cancel`,
    });
    if (!session.url) throw new Error("Stripe returned no checkout URL");
    return session.url;
  }

  private async subscription(ws: Workspace): Promise<Stripe.Subscription | null> {
    if (!ws.billing_subscription_id) return null;
    return this.stripe.subscriptions.retrieve(ws.billing_subscription_id);
  }

  /** Adds or removes options on a running subscription, prorated. */
  async setOptions(ws: Workspace, wanted: BillingOption[]): Promise<void> {
    const sub = await this.subscription(ws);
    if (!sub) throw new Error("This team has no subscription yet");
    const period = periodOf(sub);
    if (!period) throw new Error("unknown subscription period");
    const prices = await this.prices();
    const clean = cleanOptions(wanted);
    const items: Stripe.SubscriptionUpdateParams.Item[] = [];
    const have = new Map<BillingOption, string>();
    for (const item of sub.items.data) {
      const o = optionOfKey(item.price.lookup_key);
      if (o) have.set(o, item.id);
    }
    for (const [o, id] of have) if (!clean.includes(o)) items.push({ id, deleted: true });
    for (const o of clean) {
      if (have.has(o)) continue;
      const p = prices.get(optionKey(o, period));
      if (!p) throw new Error(`no price for ${optionKey(o, period)}`);
      items.push({ price: p.id, quantity: 1 });
    }
    if (items.length === 0) return;
    const updated = await this.stripe.subscriptions.update(sub.id, { items, proration_behavior: "create_prorations" });
    this.record(ws.id, updated);
  }

  /** Changes the rhythm (6 months or monthly) and the options of a running subscription, prorated. */
  async changePlan(ws: Workspace, period: Period, wanted: BillingOption[]): Promise<void> {
    const sub = await this.subscription(ws);
    if (!sub) throw new Error("This team has no subscription yet");
    const now = periodOf(sub);
    if (now === period) return this.setOptions(ws, wanted);
    // Another rhythm: every item moves to the price of the new rhythm at once (Stripe wants one interval).
    const prices = await this.prices();
    const seat = sub.items.data.find((i) => i.price.lookup_key?.startsWith("dada_seat_") || i.price.id === this.config.priceId);
    const seatPrice = prices.get(seatKey(period));
    if (!seatPrice) throw new Error(`no price for ${seatKey(period)}`);
    const items: Stripe.SubscriptionUpdateParams.Item[] = sub.items.data.map((i) => ({ id: i.id, deleted: true }));
    items.push({ price: seatPrice.id, quantity: seat?.quantity ?? Math.max(1, this.seatsOf(ws)) });
    for (const o of cleanOptions(wanted)) {
      const p = prices.get(optionKey(o, period));
      if (!p) throw new Error(`no price for ${optionKey(o, period)}`);
      items.push({ price: p.id, quantity: 1 });
    }
    const updated = await this.stripe.subscriptions.update(sub.id, { items, proration_behavior: "create_prorations" });
    this.record(ws.id, updated);
  }

  /** The end of the free trial, if the subscription is still in it. */
  async trialEnd(ws: Workspace): Promise<Date | null> {
    if (ws.plan_status !== "trialing") return null;
    const sub = await this.subscription(ws).catch(() => null);
    return sub?.trial_end ? new Date(sub.trial_end * 1000) : null;
  }

  /** Keeps the number of people billed in step with the team. Returns true when Stripe was changed. */
  async syncSeats(ws: Workspace, people = this.seatsOf(ws)): Promise<boolean> {
    if (!hasPaidFeatures(ws) || ws.plan === "selfhost" || !ws.billing_subscription_id) return false;
    const want = Math.max(1, people);
    if (billingState(this.store, ws.id).seats === want) return false;
    const sub = await this.subscription(ws);
    const seat = sub?.items.data.find((i) => i.price.lookup_key?.startsWith("dada_seat_") || i.price.id === this.config.priceId);
    if (!sub || !seat) return false;
    if (seat.quantity === want) {
      saveState(this.store, ws.id, { seats: want });
      return false;
    }
    const updated = await this.stripe.subscriptions.update(sub.id, { items: [{ id: seat.id, quantity: want }], proration_behavior: "create_prorations" });
    this.record(ws.id, updated);
    return true;
  }

  /** Returns the customer portal address (card, invoices, cancel). */
  async portalUrl(ws: Workspace, returnPath = "/id/billing"): Promise<string> {
    if (!ws.billing_customer_id) throw new Error("This team has no subscription yet");
    const session = await this.stripe.billingPortal.sessions.create({
      customer: ws.billing_customer_id,
      return_url: `${this.publicUrl}${returnPath}`,
    });
    return session.url;
  }

  /** Writes down the period, people and options of a subscription. */
  private record(wsId: string, sub: Stripe.Subscription): void {
    const items = sub.items?.data ?? [];
    const seat = items.find((i) => i.price?.lookup_key?.startsWith("dada_seat_") || (this.config.priceId && i.price?.id === this.config.priceId));
    saveState(this.store, wsId, {
      period: periodOf(sub),
      seats: seat?.quantity ?? 0,
      options: cleanOptions(items.map((i) => optionOfKey(i.price?.lookup_key ?? null)).filter(Boolean)),
    });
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
        if (!ws) break;
        if (session.mode === "payment") {
          // Credits for the remote computer, once per payment.
          if (session.payment_status !== "paid" || !session.amount_subtotal) break;
          const added = this.store.db
            .prepare("INSERT OR IGNORE INTO billing_credits (session_id, workspace_id, cents, at) VALUES (?, ?, ?, ?)")
            .run(session.id, ws.id, session.amount_subtotal, new Date().toISOString());
          if (Number(added.changes) > 0) saveState(this.store, ws.id, { credits_cents: billingState(this.store, ws.id).credits_cents + session.amount_subtotal });
          break;
        }
        this.store.updateBilling(ws.id, {
          billing_customer_id: typeof session.customer === "string" ? session.customer : (session.customer?.id ?? ws.billing_customer_id),
          billing_subscription_id: typeof session.subscription === "string" ? session.subscription : (session.subscription?.id ?? null),
        });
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
        if (event.type === "customer.subscription.deleted") saveState(this.store, ws.id, { period: null, seats: 0, options: [] });
        else this.record(ws.id, sub);
        break;
      }
      case "customer.subscription.trial_will_end": {
        const sub = event.data.object as Stripe.Subscription;
        const customerId = typeof sub.customer === "string" ? sub.customer : sub.customer.id;
        const ws = (sub.metadata?.ws ? this.store.workspace(sub.metadata.ws) : null) ?? this.store.workspaceByBillingCustomer(customerId);
        if (!ws || !sub.trial_end || !this.onTrialEnding) break;
        try {
          await this.onTrialEnding(ws, new Date(sub.trial_end * 1000));
        } catch (err) {
          console.error("trial reminder failed", err);
        }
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

function periodOf(sub: Stripe.Subscription): Period | null {
  for (const item of sub.items?.data ?? []) {
    const key = item.price?.lookup_key ?? "";
    if (key.endsWith("_6m")) return "6m";
    if (key.endsWith("_month")) return "month";
    const r = item.price?.recurring;
    if (r?.interval === "month") return r.interval_count === 6 ? "6m" : "month";
  }
  return null;
}

function optionOfKey(key: string | null | undefined): BillingOption | null {
  const m = /^dada_(.+)_(6m|month)$/.exec(key ?? "");
  return m && (OPTIONS as readonly string[]).includes(m[1]!) ? (m[1] as BillingOption) : null;
}

/** "12,00 $" from Stripe's cents. */
export function money(cents: number, currency: string): string {
  const symbol: Record<string, string> = { usd: "$", eur: "€", chf: "CHF" };
  return `${(cents / 100).toFixed(2).replace(".", ",")} ${symbol[currency] ?? currency.toUpperCase()}`;
}

/** True when the team is on a paid plan in good standing (or self-hosted, where nothing is limited). */
export function hasPaidFeatures(ws: Workspace): boolean {
  if (ws.plan === "selfhost") return true;
  return ws.plan === PAID_PLAN && (ws.plan_status === null || GOOD_STANDING.has(ws.plan_status) || ws.plan_status === "past_due");
}
