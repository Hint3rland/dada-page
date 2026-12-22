import express from "express";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ArtifactServerBridge } from "../src/artifact-server.ts";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { LogMailer } from "../src/mail.ts";
import { Updates } from "../src/updates.ts";
import { Browser, fakeBridge, listen, signInWithCode } from "./helpers.ts";

/** A hosted organisation asks the hub for its plan, and adds its own storage: the bottom of the menu shows both. */
describe("plan and storage of a hosted organisation", () => {
  let asked = 0;
  let down = false;
  let plan: Record<string, unknown> = {};
  const hub = express();
  hub.get("/id/cells/plan", (_req, res) => {
    asked++;
    if (down) return res.status(500).end();
    res.json(plan);
  });
  const store = new Store(":memory:");
  const mailer = new LogMailer();
  let base = "";
  const closers: (() => void)[] = [];
  const nora = new Browser(() => base);
  const sam = new Browser(() => base);
  const read = async (path = "/id/api/plan") => (await (await nora.get(path)).json()) as Record<string, unknown>;

  beforeAll(async () => {
    const h = await listen(hub);
    closers.push(h.close);
    const config = loadConfig({ DADA_PUBLIC_URL: "http://localhost:4996", DADA_DATA_DIR: ":memory:", DADA_INTERNAL_SECRET: "s3cret" });
    const updates = new Updates({ current: "v1.0.0", repo: null, dir: null });
    updates.latest = { version: "v9.0.0", name: "", notes: "", url: "", publishedAt: "" };
    const { app } = await createApp(config, store, { mailer, social: [], bridge: fakeBridge() as unknown as ArtifactServerBridge, updates, hub: { url: h.url, cellId: "cell_1", cellToken: "secret" } });
    const s = await listen(app);
    base = s.url;
    closers.push(s.close);
    const ws = store.createWorkspace("Studio Nord", "selfhost");
    store.addMember(ws.id, store.createUser("nora@example.com", "Nora").id, "owner");
    store.addMember(ws.id, store.createUser("sam@example.com", "Sam").id, "member");
    await signInWithCode(nora, mailer, "nora@example.com");
    await signInWithCode(sam, mailer, "sam@example.com");
  });
  afterAll(() => closers.forEach((c) => c()));

  it("asks again each time while something is to settle", async () => {
    plan = { paid: true, status: "past_due", manage_url: "https://hub.example.com/plan" };
    expect(await read()).toMatchObject({ status: "past_due", owner: true, storage: { used: 0, limit: 5e9 } });
    plan = { ...plan, status: "active" };
    expect(await read()).toMatchObject({ status: "active" });
    expect(asked).toBe(2);
  });

  it("then keeps a plan in order, unless the settings ask for a fresh one", async () => {
    expect(await read()).toMatchObject({ status: "active" });
    expect(asked).toBe(2);
    down = true;
    expect(await read()).toMatchObject({ status: "active" });
    down = false;
    plan = { ...plan, status: "trialing" };
    expect(await read("/id/api/plan?fresh=1")).toMatchObject({ status: "trialing" });
    expect(asked).toBe(3);
  });

  it("shows a member nothing, and never offers a version to install", async () => {
    expect((await sam.get("/id/api/plan")).status).toBe(403);
    expect(await (await nora.get("/id/api/updates")).json()).toEqual({ version: null, manage: false });
  });
});
