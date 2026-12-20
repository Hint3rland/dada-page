import type { AddressInfo } from "node:net";
import express from "express";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.ts";
import { Billing } from "../src/billing.ts";
import { loadConfig } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { LogMailer } from "../src/mail.ts";
import { Browser, signInWithCode } from "./helpers.ts";
import { hostedExtension } from "../src/hosted-extension.ts";

/** A stand-in for the Stripe API: answers the three calls core makes and records them. */
function fakeStripe() {
  const calls: { path: string; body: Record<string, string> }[] = [];
  const app = express();
  app.use(express.urlencoded({ extended: false }));
  app.get("/v1/prices", (_req, res) => res.json({ object: "list", data: [], has_more: false, url: "/v1/prices" }));
  app.post("/v1/customers", (req, res) => {
    calls.push({ path: req.path, body: req.body });
    res.json({ id: "cus_test", object: "customer" });
  });
  app.post("/v1/checkout/sessions", (req, res) => {
    calls.push({ path: req.path, body: req.body });
    res.json({ id: "cs_test", object: "checkout.session", url: "https://checkout.stripe.test/c/cs_test" });
  });
  app.post("/v1/billing_portal/sessions", (req, res) => {
    calls.push({ path: req.path, body: req.body });
    res.json({ id: "bps_test", object: "billing_portal.session", url: "https://billing.stripe.test/p/bps_test" });
  });
  return { app, calls };
}

async function listen(app: express.Express) {
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() };
}

describe("hosted offer", () => {
  process.env.DADA_FREE_MAX_MEMBERS = "2";
  const config = loadConfig({ DADA_PUBLIC_URL: "http://localhost:4998", DADA_MODE: "hosted", DADA_DATA_DIR: ":memory:" });
  const store = new Store(":memory:");
  const stripe = fakeStripe();
  let base = "";
  let billing: Billing;
  const closers: (() => void)[] = [];
  let cookie = "";
  const mailer = new LogMailer();

  const post = (path: string, form: Record<string, string>, extra: Record<string, string> = {}) =>
    fetch(`${base}${path}`, {
      method: "POST",
      redirect: "manual",
      headers: { "content-type": "application/x-www-form-urlencoded", cookie, ...extra },
      body: new URLSearchParams(form),
    });
  const get = (path: string) => fetch(`${base}${path}`, { redirect: "manual", headers: { cookie } });
  const keepCookies = (res: Response) => {
    const jar = new Map(cookie.split("; ").filter(Boolean).map((c) => c.split("=") as [string, string]));
    for (const line of res.headers.getSetCookie()) {
      const [pair] = line.split(";");
      const [k, v] = pair!.split("=");
      jar.set(k!, v!);
    }
    cookie = [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
  };

  beforeAll(async () => {
    const fake = await listen(stripe.app);
    closers.push(fake.close);
    billing = new Billing({ secretKey: "sk_test_123", webhookSecret: "whsec_test_123", priceId: "price_pro", apiBase: fake.url }, store, config.publicUrl);
    const { app } = await createApp(config, store, { extensions: [hostedExtension({ billing })], mailer, social: [] });
    const core = await listen(app);
    closers.push(core.close);
    base = core.url;
  });
  afterAll(() => closers.forEach((c) => c()));

  it("lets anyone sign up with an e-mail code and create a team", async () => {
    expect((await get("/id/setup")).headers.get("location")).toBe("/id/space");
    expect((await get("/id/signup")).headers.get("location")).toBe("/id/login?next=%2Fid%2Fspace");
    const b = new Browser(() => base);
    const signed = await signInWithCode(b, mailer, "ana@example.com", "/id/space");
    expect(signed.path).toBe("/id/welcome?next=%2Fid%2Fspace");
    const named = await b.post("/id/welcome", { name: "Ana", next: "/id/space" });
    expect(named.headers.get("location")).toBe("/id/space");
    const made = await b.post("/id/space", { workspace: "Studio A", next: "/id/space" });
    expect(made.headers.get("location")).toBe("/id/ready");
    cookie = b.cookie;
    const home = await (await get("/id")).text();
    expect(home).toContain("Studio A");
    expect(home).toContain("Nouvel espace");
  });

  it("lets the same person start a second team", async () => {
    const res = await post("/id/space", { workspace: "Studio B", next: "/id" });
    expect(res.headers.get("location")).toBe("/id/ready");
    expect(store.membershipsOf(store.userByEmail("ana@example.com")!.id)).toHaveLength(2);
    // Back to the first team for the rest.
    const first = store.membershipsOf(store.userByEmail("ana@example.com")!.id)[0]!;
    await get(`/id/switch/${first.workspace_id}`);
    cookie = cookie.replace(/dada_ws=[^;]+/, `dada_ws=${first.workspace_id}`);
  });

  it("limits the free plan's team size", async () => {
    const first = await post("/id/team/invite", { email: "bo@example.com", role: "member" });
    expect(first.status).toBe(200);
    const second = await post("/id/team/invite", { email: "cy@example.com", role: "member" });
    expect(second.status).toBe(402);
    expect(await second.text()).toContain("plan gratuit");
  });

  it("starts a Stripe Checkout for the team", async () => {
    expect(await (await get("/id/billing")).text()).toContain("Essayer 7 jours gratuitement");
    const res = await post("/id/billing/checkout", {});
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("https://checkout.stripe.test/c/cs_test");
    const session = stripe.calls.find((c) => c.path === "/v1/checkout/sessions")!;
    expect(session.body["line_items[0][price]"]).toBe("price_pro");
    expect(session.body.mode).toBe("subscription");
    expect(session.body.client_reference_id).toMatch(/^ws_/);
    expect(session.body.customer).toBe("cus_test");
  });

  it("refuses a webhook with a bad signature", async () => {
    const res = await fetch(`${base}/id/billing/webhook`, { method: "POST", headers: { "stripe-signature": "t=1,v1=bad" }, body: "{}" });
    expect(res.status).toBe(400);
  });

  it("turns the paid plan on and off from Stripe's webhook", async () => {
    const ws = store.workspaceByBillingCustomer("cus_test")!;
    const send = async (type: string, status: string) => {
      const payload = JSON.stringify({
        id: `evt_${type}`,
        object: "event",
        type,
        data: { object: { id: "sub_test", object: "subscription", customer: "cus_test", status, metadata: { ws: ws.id } } },
      });
      return fetch(`${base}/id/billing/webhook`, {
        method: "POST",
        headers: { "content-type": "application/json", "stripe-signature": billing.testSignature(payload) },
        body: payload,
      });
    };
    expect((await send("customer.subscription.created", "active")).status).toBe(200);
    expect(store.workspace(ws.id)).toMatchObject({ plan: "pro", plan_status: "active", billing_subscription_id: "sub_test" });
    // Paid: the member limit is gone.
    expect((await post("/id/team/invite", { email: "cy@example.com", role: "member" })).status).toBe(200);
    // The portal opens for a paying team.
    expect((await post("/id/billing/portal", {})).headers.get("location")).toBe("https://billing.stripe.test/p/bps_test");

    expect((await send("customer.subscription.deleted", "canceled")).status).toBe(200);
    expect(store.workspace(ws.id)).toMatchObject({ plan: "free", plan_status: "canceled" });
  });
});
