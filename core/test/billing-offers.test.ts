import type { AddressInfo } from "node:net";
import express from "express";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.ts";
import { randomBytes } from "node:crypto";
import { Billing, billingState, cleanOptions } from "../src/billing.ts";
import { Cells } from "../src/cells.ts";
import { loadConfig } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { LogMailer } from "../src/mail.ts";
import { hostedExtension } from "../src/hosted-extension.ts";

// Fictional amounts: real prices live in Stripe, never in this repo.
const PRICES = [
  { key: "dada_seat_6m", amount: 600, interval_count: 6 },
  { key: "dada_seat_month", amount: 200, interval_count: 1 },
  { key: "dada_storage_500_6m", amount: 1200, interval_count: 6 },
  { key: "dada_storage_500_month", amount: 300, interval_count: 1 },
  { key: "dada_storage_1000_6m", amount: 2400, interval_count: 6 },
  { key: "dada_storage_1000_month", amount: 500, interval_count: 1 },
  { key: "dada_credits_10", amount: 1000, interval_count: 0 },
];
const priceObj = (p: (typeof PRICES)[number]) => ({
  id: `price_${p.key}`,
  object: "price",
  active: true,
  currency: "usd",
  lookup_key: p.key,
  unit_amount: p.amount,
  recurring: p.interval_count ? { interval: "month", interval_count: p.interval_count } : null,
});

/** A stand-in for the Stripe API with prices, checkout and one subscription. */
function fakeStripe() {
  const calls: { method: string; path: string; body: Record<string, string> }[] = [];
  let sub = {
    id: "sub_1",
    object: "subscription",
    customer: "cus_1",
    status: "active",
    metadata: {} as Record<string, string>,
    items: { object: "list", data: [] as { id: string; object: string; quantity: number; price: ReturnType<typeof priceObj> }[] },
  };
  let next = 1;
  const app = express();
  app.use(express.urlencoded({ extended: false }));
  app.use((req, _res, nextFn) => {
    calls.push({ method: req.method, path: req.path, body: req.body ?? {} });
    nextFn();
  });
  app.get("/v1/prices", (req, res) => {
    const wanted = new Set(Object.values(req.query).flat().map(String));
    res.json({ object: "list", data: PRICES.filter((p) => wanted.has(p.key)).map(priceObj), has_more: false, url: "/v1/prices" });
  });
  app.post("/v1/customers", (_req, res) => res.json({ id: "cus_1", object: "customer" }));
  app.post("/v1/checkout/sessions", (req, res) => res.json({ id: `cs_${next++}`, object: "checkout.session", url: `https://checkout.stripe.test/${req.body.mode}` }));
  app.get("/v1/subscriptions/:id", (_req, res) => res.json(sub));
  app.post("/v1/subscriptions/:id", (req, res) => {
    const body = req.body as Record<string, string>;
    for (let i = 0; body[`items[${i}][id]`] !== undefined || body[`items[${i}][price]`] !== undefined; i++) {
      const id = body[`items[${i}][id]`];
      if (id && body[`items[${i}][deleted]`] === "true") sub.items.data = sub.items.data.filter((it) => it.id !== id);
      else if (id) sub.items.data.find((it) => it.id === id)!.quantity = Number(body[`items[${i}][quantity]`]);
      else {
        const p = PRICES.find((x) => `price_${x.key}` === body[`items[${i}][price]`])!;
        sub.items.data.push({ id: `si_${next++}`, object: "subscription_item", quantity: Number(body[`items[${i}][quantity]`] ?? 1), price: priceObj(p) });
      }
    }
    res.json(sub);
  });
  return {
    app,
    calls,
    sub: () => sub,
    setSub: (s: typeof sub) => (sub = s),
    item: (key: string, quantity: number) => ({ id: `si_${next++}`, object: "subscription_item", quantity, price: priceObj(PRICES.find((p) => p.key === key)!) }),
  };
}

async function listen(app: express.Express) {
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() };
}

describe("offers: price per person, options, credits", () => {
  const config = loadConfig({ DADA_PUBLIC_URL: "http://localhost:4997", DADA_MODE: "hosted", DADA_DATA_DIR: ":memory:" });
  const store = new Store(":memory:");
  const stripe = fakeStripe();
  const closers: (() => void)[] = [];
  let base = "";
  let billing: Billing;
  let cookie = "";
  let wsId = "";

  const post = (path: string, body: URLSearchParams) =>
    fetch(`${base}${path}`, { method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded", cookie }, body });
  const webhook = (type: string, object: unknown) => {
    const payload = JSON.stringify({ id: `evt_${Math.random()}`, object: "event", type, data: { object } });
    return fetch(`${base}/id/billing/webhook`, { method: "POST", headers: { "content-type": "application/json", "stripe-signature": billing.testSignature(payload) }, body: payload });
  };

  beforeAll(async () => {
    const fake = await listen(stripe.app);
    closers.push(fake.close);
    billing = new Billing({ secretKey: "sk_test_123", webhookSecret: "whsec_test_123", apiBase: fake.url }, store, config.publicUrl);
    const { app } = await createApp(config, store, { extensions: [hostedExtension({ billing })], mailer: new LogMailer(), social: [] });
    const core = await listen(app);
    closers.push(core.close);
    base = core.url;
    const ana = store.createUser("ana@example.com", "Ana");
    const ws = store.createWorkspace("Studio Nord", "free");
    wsId = ws.id;
    store.addMember(ws.id, ana.id, "owner");
    for (const [email, name] of [["nora@example.com", "Nora"], ["lea@example.com", "Léa"]] as const) store.addMember(ws.id, store.createUser(email, name).id, "member");
    cookie = `dada_session=${store.createSession(ana.id)}; dada_ws=${ws.id}`;
  });
  afterAll(() => closers.forEach((c) => c()));

  it("keeps one size per option family", () => {
    expect(cleanOptions(["storage_500", "storage_1000", "nope"])).toEqual(["storage_1000"]);
    expect(cleanOptions("storage_500")).toEqual(["storage_500"]);
  });

  it("shows the periods and options with Stripe's prices", async () => {
    const html = await (await fetch(`${base}/id/billing`, { headers: { cookie } })).text();
    expect(html).toContain("Tous les 6 mois");
    expect(html).toContain("sans engagement");
    expect(html).toContain("1,00 $"); // 6,00 $ every 6 months = 1,00 $ a month
    expect(html).toContain("1 To");
  });

  it("starts a checkout: one line for the people, one per option, on the chosen rhythm", async () => {
    const body = new URLSearchParams([["period", "month"], ["option", "storage_1000"]]);
    const res = await post("/id/billing/checkout", body);
    expect(res.status).toBe(303);
    const session = stripe.calls.filter((c) => c.path === "/v1/checkout/sessions").at(-1)!.body;
    expect(session.mode).toBe("subscription");
    expect(session["line_items[0][price]"]).toBe("price_dada_seat_month");
    expect(session["line_items[0][quantity]"]).toBe("3");
    expect(session["line_items[1][price]"]).toBe("price_dada_storage_1000_month");
    expect(session["line_items[2][price]"]).toBeUndefined(); // one storage size only
  });

  it("writes down the period, people and options from the webhook", async () => {
    stripe.setSub({ ...stripe.sub(), metadata: { ws: wsId }, items: { object: "list", data: [stripe.item("dada_seat_6m", 3), stripe.item("dada_storage_500_6m", 1)] } });
    expect((await webhook("customer.subscription.created", stripe.sub())).status).toBe(200);
    expect(store.workspace(wsId)).toMatchObject({ plan: "pro", plan_status: "active", billing_subscription_id: "sub_1" });
    expect(billingState(store, wsId)).toMatchObject({ period: "6m", seats: 3, options: ["storage_500"] });
  });

  it("changes options on the running subscription, on its own rhythm", async () => {
    const res = await post("/id/billing/options", new URLSearchParams([["option", "storage_1000"]]));
    expect(res.headers.get("location")).toBe("/id/billing?status=options");
    const keys = stripe.sub().items.data.map((i) => i.price.lookup_key).sort();
    expect(keys).toEqual(["dada_seat_6m", "dada_storage_1000_6m"]);
    expect(billingState(store, wsId).options).toEqual(["storage_1000"]);
  });

  it("bills the people the team has: a new member raises the quantity", async () => {
    store.addMember(wsId, store.createUser("sam@example.com", "Sam").id, "member");
    expect(await billing.syncSeats(store.workspace(wsId)!)).toBe(true);
    expect(stripe.sub().items.data.find((i) => i.price.lookup_key === "dada_seat_6m")!.quantity).toBe(4);
    expect(await billing.syncSeats(store.workspace(wsId)!)).toBe(false);
  });

  it("adds credits once per payment", async () => {
    const res = await post("/id/billing/credits", new URLSearchParams([["pack", "10"]]));
    expect(res.headers.get("location")).toBe("https://checkout.stripe.test/payment");
    const paid = { id: "cs_paid", object: "checkout.session", mode: "payment", payment_status: "paid", amount_subtotal: 1000, client_reference_id: wsId, customer: "cus_1" };
    await webhook("checkout.session.completed", paid);
    await webhook("checkout.session.completed", paid);
    expect(billingState(store, wsId).credits_cents).toBe(1000);
    expect((await post("/id/billing/credits", new URLSearchParams([["pack", "999"]]))).status).toBe(502);
  });

  it("forgets options when the subscription ends, keeps the credits", async () => {
    await webhook("customer.subscription.deleted", { ...stripe.sub(), status: "canceled" });
    expect(store.workspace(wsId)).toMatchObject({ plan: "free", plan_status: "canceled" });
    expect(billingState(store, wsId)).toMatchObject({ period: null, seats: 0, options: [], credits_cents: 1000 });
  });
});

describe("sign-up: a trial with the card given now, while the space is prepared", () => {
  const config = loadConfig({ DADA_PUBLIC_URL: "http://localhost:4996", DADA_MODE: "hosted", DADA_DATA_DIR: ":memory:" });
  const store = new Store(":memory:");
  const stripe = fakeStripe();
  const closers: (() => void)[] = [];
  let base = "";
  let billing: Billing;
  let cells: Cells;
  let cookie = "";
  let wsId = "";
  let cellId = "";
  const mailer = new LogMailer();

  const get = (path: string) => fetch(`${base}${path}`, { redirect: "manual", headers: { cookie } });

  beforeAll(async () => {
    const fake = await listen(stripe.app);
    closers.push(fake.close);
    billing = new Billing({ secretKey: "sk_test_123", webhookSecret: "whsec_test_123", apiBase: fake.url }, store, config.publicUrl);
    cells = new Cells(store, { orgDomain: "dadapage.test", contentDomain: "dadashare.test", masterKey: randomBytes(32), provisionerSecret: "prov", opsAdmins: [] }, config.publicUrl);
    const { app } = await createApp(config, store, { extensions: [hostedExtension({ billing, cells })], mailer, social: [] });
    const core = await listen(app);
    closers.push(core.close);
    base = core.url;
    const sam = store.createUser("sam@example.com", "Sam");
    const ws = store.createWorkspace("Collectif Sam", "free");
    wsId = ws.id;
    store.addMember(ws.id, sam.id, "owner");
    cellId = cells.create(ws, sam).id;
    cookie = `dada_session=${store.createSession(sam.id)}; dada_ws=${ws.id}`;
  });
  afterAll(() => closers.forEach((c) => c()));

  it("asks the owner to choose a formula first", async () => {
    expect((await get(`/id/orgs/${wsId}?go=1`)).headers.get("location")).toBe(`/id/orgs/${wsId}/plan`);
    const html = await (await get(`/id/orgs/${wsId}/plan`)).text();
    expect(html).toContain("Essayer 7 jours gratuitement");
    expect(html).toContain("sans engagement");
  });

  it("starts a checkout with 7 days of trial and the card asked now", async () => {
    const res = await fetch(`${base}/id/orgs/${wsId}/plan`, {
      method: "POST",
      redirect: "manual",
      headers: { "content-type": "application/x-www-form-urlencoded", cookie },
      body: new URLSearchParams([["period", "6m"]]),
    });
    expect(res.status).toBe(303);
    const session = stripe.calls.filter((c) => c.path === "/v1/checkout/sessions").at(-1)!.body;
    expect(session["subscription_data[trial_period_days]"]).toBe("7");
    expect(session.payment_method_collection).toBe("always");
    expect(session.success_url).toBe(`${config.publicUrl}/id/orgs/${wsId}?go=1&checkout=done`);
  });

  it("waits for the space and the subscription, then goes in by itself", async () => {
    // Back from Stripe, the space still starting: the waiting page.
    expect((await get(`/id/orgs/${wsId}?go=1&checkout=done`)).status).toBe(200);
    cells.setStatus(cellId, "ready");
    // Ready, but Stripe has not confirmed yet: still waiting, never in without a subscription.
    expect(await (await get(`/id/orgs/${wsId}?go=1&checkout=done`)).text()).toContain("Confirmation de l'abonnement");
    expect((await get(`/id/orgs/${wsId}/open`)).headers.get("location")).toBe(`/id/orgs/${wsId}`);
    stripe.setSub({ ...stripe.sub(), status: "trialing", metadata: { ws: wsId }, items: { object: "list", data: [stripe.item("dada_seat_6m", 1)] } });
    const payload = JSON.stringify({ id: "evt_trial", object: "event", type: "customer.subscription.created", data: { object: stripe.sub() } });
    await fetch(`${base}/id/billing/webhook`, { method: "POST", headers: { "content-type": "application/json", "stripe-signature": billing.testSignature(payload) }, body: payload });
    expect(store.workspace(wsId)).toMatchObject({ plan: "pro", plan_status: "trialing" });
    expect((await get(`/id/orgs/${wsId}?go=1&checkout=done`)).headers.get("location")).toBe(`/id/orgs/${wsId}/open`);
  });

  it("lets the owner change the rhythm and the storage later, from the organisation", async () => {
    expect((await get(`/id/orgs/cell/${cellId}/plan`)).headers.get("location")).toBe(`/id/orgs/${wsId}/plan`);
    const html = await (await get(`/id/orgs/${wsId}/plan`)).text();
    expect(html).toContain("Votre abonnement");
    expect(html).toContain("Enregistrer les changements");
    const res = await fetch(`${base}/id/orgs/${wsId}/plan`, {
      method: "POST",
      redirect: "manual",
      headers: { "content-type": "application/x-www-form-urlencoded", cookie },
      body: new URLSearchParams([["period", "month"], ["option", "storage_500"]]),
    });
    expect(res.headers.get("location")).toBe(`/id/orgs/${wsId}/plan?status=saved`);
    expect(stripe.sub().items.data.map((i) => i.price.lookup_key).sort()).toEqual(["dada_seat_month", "dada_storage_500_month"]);
    expect(billingState(store, wsId)).toMatchObject({ period: "month", options: ["storage_500"] });
  });

  it("reminds the owner by e-mail before the first payment", async () => {
    const trialEnd = Math.floor(new Date("2027-01-10T12:00:00Z").getTime() / 1000);
    const payload = JSON.stringify({ id: "evt_end", object: "event", type: "customer.subscription.trial_will_end", data: { object: { ...stripe.sub(), trial_end: trialEnd } } });
    const res = await fetch(`${base}/id/billing/webhook`, { method: "POST", headers: { "content-type": "application/json", "stripe-signature": billing.testSignature(payload) }, body: payload });
    expect(res.status).toBe(200);
    const mail = mailer.sent.find((m) => m.subject.includes("se termine"));
    expect(mail).toMatchObject({ to: "sam@example.com", subject: "Votre essai Dada Page se termine le 10 janvier" });
    expect(mail!.text).toContain(`/id/orgs/${wsId}`);
  });
});
