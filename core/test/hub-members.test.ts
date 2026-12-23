import express from "express";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ArtifactServerBridge } from "../src/artifact-server.ts";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { emailHash } from "../src/hub.ts";
import { LogMailer } from "../src/mail.ts";
import { Usage } from "../src/usage.ts";
import { Browser, fakeBridge, listen, signInWithCode } from "./helpers.ts";

/** Someone who just joined a hosted organisation sees its name at once, and the hub hears about them. */
describe("a new member of a hosted organisation", () => {
  let members: string[] = [];
  let pushes = 0;
  let orgs: { name: string; url: string; current: boolean }[] = [];
  const hub = express();
  hub.post("/id/cells/usage", express.json(), (req, res) => {
    pushes++;
    members = req.body.members;
    res.json({ ok: true });
  });
  hub.get("/id/cells/orgs", (_req, res) => void res.json({ orgs }));
  const store = new Store(":memory:");
  const mailer = new LogMailer();
  let base = "";
  let ws = "";
  const closers: (() => void)[] = [];
  const sam = new Browser(() => base);
  const read = async () => ((await (await sam.get("/id/api/orgs")).json()) as { orgs: { name: string; current: boolean }[] }).orgs;

  beforeAll(async () => {
    const h = await listen(hub);
    closers.push(h.close);
    const config = loadConfig({ DADA_PUBLIC_URL: "http://localhost:4995", DADA_DATA_DIR: ":memory:", DADA_INTERNAL_SECRET: "s3cret" });
    const usage = new Usage(store, config, () => "v1.0.0", { DADA_USAGE_UPSTREAM: `${h.url}/id/cells/usage`, DADA_CELL_ID: "cell_1", DADA_CELL_TOKEN: "secret" });
    const { app } = await createApp(config, store, { mailer, social: [], usage, bridge: fakeBridge() as unknown as ArtifactServerBridge, hub: { url: h.url, cellId: "cell_1", cellToken: "secret" } });
    const s = await listen(app);
    base = s.url;
    closers.push(s.close);
    ws = store.createWorkspace("Studio Nord", "selfhost").id;
    store.addMember(ws, store.createUser("nora@example.com", "Nora").id, "owner");
    store.addMember(ws, store.createUser("sam@example.com", "Sam").id, "admin");
    await signInWithCode(sam, mailer, "sam@example.com");
  });
  afterAll(() => closers.forEach((c) => c()));

  it("shows the organisation's name before the hub knows them", async () => {
    orgs = [];
    expect(await read()).toMatchObject([{ name: "Studio Nord", current: true }]);
    orgs = [{ name: "Studio Sud", url: "https://sud.example.com", current: false }];
    expect(await read()).toMatchObject([{ name: "Studio Nord", current: true }, { name: "Studio Sud", current: false }]);
    orgs = [{ name: "Studio Nord", url: "http://localhost:4995", current: true }];
    expect(await read()).toHaveLength(1);
  });

  it("tells the hub within moments, in one call, and again when they leave", async () => {
    await vi.waitFor(() => expect(members).toEqual([emailHash("nora@example.com"), emailHash("sam@example.com")].sort()), { timeout: 4000 });
    expect(pushes).toBe(1);
    store.setMemberStatus(ws, store.userByEmail("sam@example.com")!.id, "disabled");
    await vi.waitFor(() => expect(members).toEqual([emailHash("nora@example.com")]), { timeout: 4000 });
  });
});
