import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ArtifactServerBridge } from "../src/artifact-server.ts";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { LogMailer } from "../src/mail.ts";
import { compareVersions, renderNotes, Updates } from "../src/updates.ts";
import { Browser, fakeBridge, listen, signInWithCode } from "./helpers.ts";

describe("versions", () => {
  it("compares release numbers", () => {
    expect(compareVersions("v1.2.10", "v1.2.9")).toBeGreaterThan(0);
    expect(compareVersions("v1.3.0", "v1.10.0")).toBeLessThan(0);
    expect(compareVersions("v1.0.0", "v1.0.0-rc.1")).toBeGreaterThan(0);
    expect(compareVersions("v1.0.0", "1.0.0")).toBe(0);
    expect(compareVersions("dev", "v1.0.0")).toBe(0);
  });

  it("renders release notes without letting HTML through", () => {
    const html = renderNotes("## Nouveau\n- **Dossiers** imbriqués\n- `update.sh`\n\n<script>alert(1)</script>");
    expect(html).toContain("<h3>Nouveau</h3>");
    expect(html).toContain("<li><b>Dossiers</b> imbriqués</li>");
    expect(html).toContain("<code>update.sh</code>");
    expect(html).not.toContain("<script>");
  });
});

describe("update banner and page (self-host)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dada-updates-"));
  const github = express();
  let release: Record<string, unknown> | null = {
    tag_name: "v1.1.0",
    name: "Dada Page 1.1",
    body: "- Mise à jour en un clic",
    html_url: "https://github.com/x/y/releases/tag/v1.1.0",
    published_at: "2026-12-11T10:00:00Z",
  };
  github.get("/repos/acme/dada/releases/latest", (_req, res) => (release ? res.json(release) : res.status(404).json({})));

  const config = loadConfig({ DADA_PUBLIC_URL: "http://localhost:4997", DADA_DATA_DIR: ":memory:", DADA_INTERNAL_SECRET: "s3cret", DADA_OWNER_EMAIL: "owner@example.com" });
  const store = new Store(":memory:");
  const mailer = new LogMailer();
  let base = "";
  const closers: (() => void)[] = [];
  let updates: Updates;
  const owner = new Browser(() => base);
  const member = new Browser(() => base);

  beforeAll(async () => {
    const gh = await listen(github);
    closers.push(gh.close);
    updates = new Updates({ current: "v1.0.0", repo: "acme/dada", dir, apiBase: gh.url });
    const { app } = await createApp(config, store, { mailer, social: [], bridge: fakeBridge() as unknown as ArtifactServerBridge, updates });
    const server = await listen(app);
    base = server.url;
    closers.push(server.close);
    const ws = store.createWorkspace("Studio", "selfhost");
    store.addMember(ws.id, store.createUser("owner@example.com", "Owner").id, "owner");
    store.addMember(ws.id, store.createUser("member@example.com", "Member").id, "member");
    await signInWithCode(owner, mailer, "owner@example.com");
    await signInWithCode(member, mailer, "member@example.com");
  });
  afterAll(() => {
    closers.forEach((c) => c());
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("shows nothing before the first check", async () => {
    expect(await (await owner.get("/id")).text()).not.toContain("Nouvelle version");
  });

  it("looks at the public repository when nothing is set, or set to nothing", () => {
    expect(Updates.fromEnv({}, ":memory:").repo).toBe("Hint3rland/dada-page");
    expect(Updates.fromEnv({ DADA_UPDATE_REPO: "" }, ":memory:").repo).toBe("Hint3rland/dada-page");
    expect(Updates.fromEnv({ DADA_UPDATE_REPO: "acme/dada" }, ":memory:").repo).toBe("acme/dada");
    expect(Updates.fromEnv({ DADA_UPDATE_CHECK: "off" }, ":memory:").repo).toBeNull();
  });

  it("tells the menu's button about a release, owners and admins only", async () => {
    await updates.check();
    expect(await (await owner.get("/id/api/updates")).json()).toEqual({ version: "v1.1.0" });
    expect(await (await member.get("/id/api/updates")).json()).toEqual({ version: null });
    expect((await fetch(`${base}/id/api/updates`)).status).toBe(401);
  });

  it("shows owners a banner and the notes, and members nothing", async () => {
    await updates.check();
    expect(await (await owner.get("/id")).text()).toContain("Nouvelle version disponible : v1.1.0");
    expect(await (await member.get("/id")).text()).not.toContain("Nouvelle version");
    const pageHtml = await (await owner.get("/id/updates")).text();
    expect(pageHtml).toContain("Mise à jour en un clic");
    // update.sh is not installed on this server yet: the page gives the command, not the button.
    expect(pageHtml).toContain("./update.sh");
    expect(pageHtml).not.toContain(`action="/id/updates/run"`);
    expect((await member.get("/id/updates")).status).toBe(403);
  });

  it("asks update.sh to update when it runs on the server", async () => {
    fs.writeFileSync(path.join(dir, "heartbeat"), `${Math.floor(Date.now() / 1000)}\n`);
    expect(await (await owner.get("/id/updates")).text()).toContain(`action="/id/updates/run"`);
    expect((await owner.post("/id/updates/run", { version: "v1.0.5" })).status).toBe(400);
    expect((await owner.post("/id/updates/run", { version: "v1.1.0" })).status).toBe(303);
    const request = JSON.parse(fs.readFileSync(path.join(dir, "request.json"), "utf8"));
    expect(request.version).toBe("v1.1.0");
    expect(request.by).toBe("owner@example.com");
    expect((await member.post("/id/updates/run", { version: "v1.1.0" })).status).toBe(403);
  });

  it("turns nightly updates on and off", async () => {
    expect(updates.auto()).toBe(false);
    await owner.post("/id/updates/auto", { auto: "on" });
    expect(fs.readFileSync(path.join(dir, "auto"), "utf8").trim()).toBe("on");
    await owner.post("/id/updates/auto", { auto: "off" });
    expect(updates.auto()).toBe(false);
  });

  it("shows a failed update", async () => {
    fs.writeFileSync(path.join(dir, "status.json"), JSON.stringify({ state: "failed", version: "v1.1.0", at: new Date().toISOString(), message: "core n'a pas démarré." }));
    expect(await (await owner.get("/id/updates")).text()).toContain("a échoué");
  });

  it("stays quiet when there is no release yet", async () => {
    release = null;
    await updates.check();
    expect(updates.available()).toBeNull();
    expect(updates.lastError).toBeNull();
  });

  it("never offers an update to a build from source", () => {
    const fromSource = new Updates({ current: "dev", repo: "acme/dada", dir: null });
    fromSource.latest = { version: "v9.0.0", name: "", notes: "", url: "", publishedAt: "" };
    expect(fromSource.available()).toBeNull();
  });
});
