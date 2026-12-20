// Run with: node --test deploy/hosted/test/*.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { plan, setup } from "../stripe-setup.mjs";

const settings = { currency: "usd", seat: { "6m": 100, month: 150 }, options: { storage_500: 200 }, credits: { 10: 1000 } };

test("makes both rhythms, the 6-month price is 6 times the monthly amount", () => {
  const p = Object.fromEntries(plan(settings).map((w) => [w.lookup_key, w]));
  assert.equal(p.dada_seat_6m.unit_amount, 600);
  assert.equal(p.dada_seat_6m.recurring.interval_count, 6);
  assert.equal(p.dada_seat_month.unit_amount, 150);
  assert.equal(p.dada_storage_500_6m.unit_amount, 1200);
  assert.equal(p.dada_credits_10.recurring, null);
  assert.throws(() => plan({ ...settings, options: { gpu: 1 } }), /unknown option/);
  assert.throws(() => plan({ ...settings, seat: { month: 1.5, "6m": 1 } }), /cents/);
});

test("dry run changes nothing; apply creates what is missing and moves a changed price's key", async () => {
  const prices = new Map([["dada_seat_month", { id: "price_old", unit_amount: 150, currency: "usd", recurring: { interval: "month", interval_count: 1 } }], ["dada_seat_6m", { id: "price_6", unit_amount: 999, currency: "usd", recurring: { interval: "month", interval_count: 6 } }]]);
  const posts = [];
  const call = async (method, path, body) => {
    if (method === "GET" && path.startsWith("/v1/products/")) return path.endsWith("dada_seat") ? { id: "dada_seat" } : null;
    if (method === "GET") return { data: [prices.get(new URLSearchParams(path.split("?")[1]).get("lookup_keys[0]"))].filter(Boolean) };
    posts.push({ path, body });
    return {};
  };
  const dry = await setup(call, plan(settings), false, () => {});
  assert.equal(posts.length, 0);
  assert.ok(dry.some((s) => s.startsWith("dada_seat_month") && s.endsWith("already there")));
  await setup(call, plan(settings), true, () => {});
  const made = posts.filter((p) => p.path === "/v1/prices").map((p) => p.body);
  assert.ok(!made.some((b) => b.lookup_key === "dada_seat_month"), "same amount: kept");
  assert.equal(made.find((b) => b.lookup_key === "dada_seat_6m").transfer_lookup_key, "true");
  assert.ok(posts.some((p) => p.path === "/v1/products" && p.body.id === "dada_storage_500"));
  assert.ok(!posts.some((p) => p.path === "/v1/products" && p.body.id === "dada_seat"));
});
