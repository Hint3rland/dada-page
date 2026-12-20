#!/usr/bin/env node
// Dada Page hosted offer: creates the products and prices in Stripe that core looks for.
//
//   STRIPE_SECRET_KEY=sk_... node stripe-setup.mjs prices.json            # shows what it would do
//   STRIPE_SECRET_KEY=sk_... node stripe-setup.mjs prices.json --apply    # does it
//
// prices.json stays out of this repo (see stripe-prices.example.json for its shape). Amounts are in
// cents, per month: the script makes the 6-month price itself (6 x the monthly amount).
//
// Safe to run again: a price that already has the right amount is kept. When an amount changes, a
// new price takes the lookup key; teams already subscribed keep the price they signed up with.
// It never deletes anything. No dependencies: Node 22 or newer.

import { readFileSync } from "node:fs";

const KEY = process.env.STRIPE_SECRET_KEY?.trim();
const API = (process.env.STRIPE_API_BASE?.trim() || "https://api.stripe.com").replace(/\/+$/, "");

export const PRODUCTS = {
  seat: { id: "dada_seat", name: "Dada Page", description: "Par personne. Les agents et les invités ne comptent pas." },
  storage_500: { id: "dada_storage_500", name: "Stockage 500 Go", description: "Médiathèque et sauvegarde cloud : vos fichiers lourds, avec aperçus, et une deuxième copie de sécurité." },
  storage_1000: { id: "dada_storage_1000", name: "Stockage 1 To", description: "Médiathèque et sauvegarde cloud : vos fichiers lourds, avec aperçus, et une deuxième copie de sécurité." },
  credits: { id: "dada_credits", name: "Crédits ordinateur à distance", description: "Facturé à la minute." },
};

/** The prices to have, from the settings file. */
export function plan(settings) {
  const currency = String(settings.currency || "usd").toLowerCase();
  const cents = (v, what) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n <= 0) throw new Error(`${what}: an amount in cents is needed`);
    return n;
  };
  const out = [];
  const recurring = (product, base, monthly) => {
    out.push({ product, lookup_key: `${base}_month`, unit_amount: monthly, currency, recurring: { interval: "month", interval_count: 1 } });
    out.push({ product, lookup_key: `${base}_6m`, unit_amount: monthly * 6, currency, recurring: { interval: "month", interval_count: 6 } });
  };
  // The person price can differ between the two rhythms (cheaper every 6 months).
  out.push({ product: "seat", lookup_key: "dada_seat_month", unit_amount: cents(settings.seat?.month, "seat.month"), currency, recurring: { interval: "month", interval_count: 1 } });
  out.push({ product: "seat", lookup_key: "dada_seat_6m", unit_amount: cents(settings.seat?.["6m"], "seat.6m") * 6, currency, recurring: { interval: "month", interval_count: 6 } });
  for (const [name, monthly] of Object.entries(settings.options ?? {})) {
    if (!PRODUCTS[name] || name === "seat" || name === "credits") throw new Error(`unknown option ${name}`);
    recurring(name, `dada_${name}`, cents(monthly, `options.${name}`));
  }
  for (const [pack, amount] of Object.entries(settings.credits ?? {})) {
    if (!/^(10|25|50)$/.test(pack)) throw new Error(`unknown credit pack ${pack}`);
    out.push({ product: "credits", lookup_key: `dada_credits_${pack}`, unit_amount: cents(amount, `credits.${pack}`), currency, recurring: null });
  }
  return out;
}

function form(obj, prefix = "", out = new URLSearchParams()) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === "object") form(v, key, out);
    else out.append(key, String(v));
  }
  return out;
}

export function client(key = KEY, api = API, fetcher = fetch) {
  if (!key) throw new Error("Set STRIPE_SECRET_KEY");
  return async (method, path, body) => {
    const res = await fetcher(`${api}${path}`, {
      method,
      headers: { authorization: `Bearer ${key}`, "content-type": "application/x-www-form-urlencoded" },
      body: body ? form(body) : undefined,
    });
    const json = await res.json();
    if (!res.ok && !(res.status === 404 && method === "GET")) throw new Error(`Stripe ${method} ${path}: ${json.error?.message ?? res.status}`);
    return res.ok ? json : null;
  };
}

const same = (price, want) =>
  price.unit_amount === want.unit_amount &&
  price.currency === want.currency &&
  (price.recurring?.interval ?? null) === (want.recurring?.interval ?? null) &&
  (price.recurring?.interval_count ?? null) === (want.recurring?.interval_count ?? null);

/** Makes Stripe match the plan. Returns the list of steps (done, or to do when apply is false). */
export async function setup(call, wanted, apply = false, log = console.log) {
  const steps = [];
  for (const name of new Set(wanted.map((w) => w.product))) {
    const p = PRODUCTS[name];
    const found = await call("GET", `/v1/products/${p.id}`);
    if (!found) {
      steps.push(`product ${p.id} (${p.name}): create`);
      if (apply) await call("POST", "/v1/products", { id: p.id, name: p.name, description: p.description });
    }
  }
  for (const w of wanted) {
    const list = await call("GET", `/v1/prices?${new URLSearchParams({ "lookup_keys[0]": w.lookup_key, active: "true" })}`);
    const current = list?.data?.[0];
    const show = `${w.lookup_key}: ${(w.unit_amount / 100).toFixed(2)} ${w.currency}${w.recurring ? ` every ${w.recurring.interval_count} month(s)` : " once"}`;
    if (current && same(current, w)) {
      steps.push(`${show}: already there`);
      continue;
    }
    steps.push(`${show}: ${current ? "new price (the old one stays for current subscribers)" : "create"}`);
    if (apply)
      await call("POST", "/v1/prices", {
        product: PRODUCTS[w.product].id,
        currency: w.currency,
        unit_amount: w.unit_amount,
        lookup_key: w.lookup_key,
        transfer_lookup_key: current ? "true" : undefined,
        recurring: w.recurring ?? undefined,
        nickname: w.lookup_key,
      });
  }
  for (const s of steps) log(s);
  return steps;
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  const file = process.argv[2];
  if (!file) {
    console.error("usage: STRIPE_SECRET_KEY=sk_... node stripe-setup.mjs prices.json [--apply]");
    process.exit(2);
  }
  const apply = process.argv.includes("--apply");
  const mode = KEY?.startsWith("sk_live_") || KEY?.startsWith("rk_live_") ? "LIVE" : "test";
  console.log(`Stripe ${mode} mode. ${apply ? "Applying." : "Dry run: nothing is changed (add --apply)."}`);
  await setup(client(), plan(JSON.parse(readFileSync(file, "utf8"))), apply);
}
