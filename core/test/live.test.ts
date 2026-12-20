import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { Library } from "../src/library.ts";
import { Live, LiveError, type LiveActor } from "../src/live.ts";

function setup() {
  const store = new Store(":memory:");
  const ws = store.createWorkspace("Studio", "selfhost");
  const lea = store.createUser("lea@example.com", "Léa", "lea-password-1");
  const sam = store.createUser("sam@example.com", "Sam", "sam-password-1");
  store.addMember(ws.id, lea.id, "member");
  store.addMember(ws.id, sam.id, "member");
  const live = new Live(store.db, (id) => store.userById(id)?.name ?? "?");
  const as = (userId: string, agent = false): LiveActor => ({ userId, workspaceId: ws.id, agent });
  return { live, lea: as(lea.id), sam: as(sam.id), leaAgent: as(lea.id, true) };
}

describe("living pages: data", () => {
  it("shares a value, and counts every write", () => {
    const { live, lea, sam } = setup();
    const a = live.set(lea, "p1", { key: "title", value: "Repérages" });
    expect(a).toMatchObject({ key: "title", scope: "shared", value: "Repérages", owner: null, updated_by: { name: "Léa", agent: false }, seq: 1 });
    const b = live.set(sam, "p1", { key: "title", value: "Repérages Paris" });
    expect(b.seq).toBe(2);
    expect(live.get(lea, "p1", "title")?.value).toBe("Repérages Paris");
    // Another page is separate.
    expect(live.list(lea, "p2").items).toHaveLength(0);
  });

  it("keeps one 'mine' value per person, readable by all, written only by its author", () => {
    const { live, lea, sam } = setup();
    live.set(lea, "poll", { key: "vote", value: "jeudi", scope: "mine" });
    live.set(sam, "poll", { key: "vote", value: "vendredi", scope: "mine" });
    live.set(sam, "poll", { key: "vote", value: "jeudi", scope: "mine" });
    const votes = live.list(lea, "poll", { prefix: "vote" }).items;
    expect(votes.map((v) => [v.owner?.name, v.value])).toEqual(
      expect.arrayContaining([
        ["Léa", "jeudi"],
        ["Sam", "jeudi"],
      ]),
    );
    expect(votes).toHaveLength(2);
    // Sam deleting "his" vote never touches Léa's.
    expect(live.delete(sam, "poll", "vote", "mine")).toBe(true);
    expect(live.list(lea, "poll").items.map((v) => v.owner?.name)).toEqual(["Léa"]);
  });

  it("hides 'private' values from everyone but their owner (and their own agent)", () => {
    const { live, lea, sam, leaAgent } = setup();
    live.set(lea, "notes", { key: "draft", value: { text: "secret" }, scope: "private" });
    expect(live.list(sam, "notes").items).toHaveLength(0);
    expect(live.changes(sam, "notes", 0).items).toHaveLength(0);
    expect(live.get(sam, "notes", "draft", "private", "any")).toBeNull();
    expect(live.list(leaAgent, "notes").items[0]?.value).toEqual({ text: "secret" });
  });

  it("reports changes and deletions since a sequence number", () => {
    const { live, lea } = setup();
    live.set(lea, "p", { key: "a", value: 1 });
    const { seq } = live.list(lea, "p");
    live.set(lea, "p", { key: "b", value: 2 });
    live.delete(lea, "p", "a");
    const changes = live.changes(lea, "p", seq);
    expect(changes.items.map((i) => [i.key, i.value, i.deleted ?? false])).toEqual([
      ["b", 2, false],
      ["a", null, true],
    ]);
    expect(changes.seq).toBe(3);
    expect(live.list(lea, "p").items.map((i) => i.key)).toEqual(["b"]);
  });

  it("refuses a write when the value changed meanwhile (if_seq)", () => {
    const { live, lea, sam } = setup();
    const first = live.set(lea, "p", { key: "count", value: 1, ifSeq: 0 });
    expect(() => live.set(sam, "p", { key: "count", value: 1, ifSeq: 0 })).toThrow(LiveError);
    live.set(sam, "p", { key: "count", value: 2, ifSeq: first.seq });
    expect(live.get(lea, "p", "count")?.value).toBe(2);
  });

  it("checks keys, scopes and sizes", () => {
    const { live, lea } = setup();
    expect(() => live.set(lea, "p", { key: "a b", value: 1 })).toThrow(/key/);
    expect(() => live.set(lea, "p", { key: "a", value: 1, scope: "team" })).toThrow(/scope/);
    expect(() => live.set(lea, "p", { key: "a", value: undefined })).toThrow(/value/);
    expect(() => live.set(lea, "p", { key: "big", value: "x".repeat(70_000) })).toThrow(/64 KB/);
  });
});

describe("living pages: questions for the agent", () => {
  it("files a question, lists it in the agent's inbox, and returns the answer to the page", () => {
    const { live, lea, sam, leaAgent } = setup();
    const r = live.ask(lea, "planning", { text: "Peux-tu ajouter les horaires de Sam ?", context: { day: "jeudi" } });
    expect(r).toMatchObject({ status: "open", from: { name: "Léa" }, context: { day: "jeudi" } });
    expect(live.openRequests(leaAgent).map((x) => x.id)).toEqual([r.id]);
    expect(live.pageRequests(sam, "planning")).toHaveLength(0);
    expect(live.pageRequests(sam, "planning", { all: true })).toHaveLength(1);
    const done = live.answer(leaAgent, r.id, "C'est fait : 10h-18h.");
    expect(done).toMatchObject({ status: "answered", answer: "C'est fait : 10h-18h.", answered_by: { name: "Léa" } });
    expect(live.openRequests(leaAgent)).toHaveLength(0);
    expect(live.pageRequests(lea, "planning")[0]?.answer).toBe("C'est fait : 10h-18h.");
  });
});

describe("living pages http", () => {
  const config = loadConfig({ DADA_PUBLIC_URL: "http://localhost:4997", DADA_DATA_DIR: ":memory:", DADA_INTERNAL_SECRET: "s3cret" });
  let base = "";
  let close: () => void;
  const store = new Store(":memory:");
  let leaCookie = "";
  let samCookie = "";
  const prompts: string[] = [];

  beforeAll(async () => {
    const ws = store.createWorkspace("Studio", "selfhost");
    const owner = store.createUser("owner@example.com", "Owner", "owner-password");
    const lea = store.createUser("lea@example.com", "Léa", "lea-password-1");
    const sam = store.createUser("sam@example.com", "Sam", "sam-password-1");
    store.addMember(ws.id, owner.id, "owner");
    store.addMember(ws.id, lea.id, "member");
    store.addMember(ws.id, sam.id, "member");
    leaCookie = `dada_session=${store.createSession(lea.id)}`;
    samCookie = `dada_session=${store.createSession(sam.id)}`;
    // A restricted project that only the owner sees, with a page in it.
    const lib = new Library(store.db);
    const ownerViewer = { userId: owner.id, workspaceId: ws.id, role: "owner" as const };
    const secret = lib.ensurePath(ownerViewer, "Secret");
    lib.setAccess(ownerViewer, secret.id, { restricted: true, userIds: [] });
    lib.upsertItem(ownerViewer, { kind: "page", ref: "hidden-page", title: "Hidden", folderId: secret.id });
    const ai = async ({ prompt }: { prompt: string }) => {
      prompts.push(prompt);
      return `Réponse à : ${prompt}`;
    };
    const { app } = await createApp(config, store, { ai });
    const server = app.listen(0);
    await new Promise((r) => server.once("listening", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    close = () => server.close();
  });
  afterAll(() => close());

  const call = (method: string, path: string, body: unknown, headers: Record<string, string>) =>
    fetch(`${base}/id/api/live${path}`, { method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) }).then(
      async (r) => ({ status: r.status, body: (await r.json()) as any }),
    );
  const lea = (method: string, path: string, body?: unknown) => call(method, path, body, { cookie: leaCookie });
  const sam = (method: string, path: string, body?: unknown) => call(method, path, body, { cookie: samCookie });
  const agent = (method: string, path: string, body?: unknown) => call(method, path, body, { "x-dada-internal-secret": "s3cret", "x-dada-user": "lea@example.com" });

  it("refuses visitors who are not signed in", async () => {
    expect((await call("GET", "/pages/p1/state", undefined, {})).status).toBe(401);
  });

  it("needs the person's consent before a page writes or asks", async () => {
    const state = await lea("GET", "/pages/poll/state");
    expect(state.body).toMatchObject({ me: { name: "Léa" }, consent: null, offers: { data: true, agent: true, ai: true } });
    expect((await lea("PUT", "/pages/poll/data", { key: "vote", value: "jeudi", scope: "mine" })).status).toBe(403);
    expect((await lea("PUT", "/pages/poll/consent", { capabilities: ["data", "nope"] })).body.consent).toEqual(["data"]);
    expect((await lea("PUT", "/pages/poll/data", { key: "vote", value: "jeudi", scope: "mine" })).status).toBe(200);
    expect((await lea("POST", "/pages/poll/requests", { text: "Résume les votes" })).status).toBe(403);
    // Reading needs no consent.
    expect((await sam("GET", "/pages/poll/data")).body.items[0]).toMatchObject({ key: "vote", value: "jeudi", owner: { name: "Léa" } });
  });

  it("refuses writes from another site", async () => {
    const res = await call("PUT", "/pages/poll/data", { key: "x", value: 1 }, { cookie: leaCookie, origin: "https://evil.example" });
    expect(res.status).toBe(403);
  });

  it("lets the agent read and change a page's data without consent, marked as the agent", async () => {
    const set = await agent("PUT", "/pages/poll/data", { key: "options", value: ["jeudi", "vendredi"] });
    expect(set.body.updated_by).toMatchObject({ name: "Léa", agent: true });
    const changes = await sam("GET", "/pages/poll/changes?since=1");
    expect(changes.body.items.map((i: { key: string }) => i.key)).toEqual(["options"]);
  });

  it("carries a question from the page to the agent and the answer back", async () => {
    await lea("PUT", "/pages/poll/consent", { capabilities: ["data", "agent"] });
    const asked = await lea("POST", "/pages/poll/requests", { text: "Ajoute samedi aux options", context: { from: "button" } });
    expect(asked.status).toBe(200);
    const inbox = await agent("GET", "/requests");
    expect(inbox.body.requests.map((r: { id: string }) => r.id)).toContain(asked.body.id);
    expect((await agent("POST", `/requests/${asked.body.id}/answer`, { answer: "Ajouté." })).body.status).toBe("answered");
    expect((await lea("GET", "/pages/poll/requests")).body.requests[0]).toMatchObject({ status: "answered", answer: "Ajouté." });
  });

  it("gives instant answers only when allowed and set up", async () => {
    expect((await lea("POST", "/pages/poll/ai", { prompt: "Bonjour" })).status).toBe(403);
    await lea("PUT", "/pages/poll/consent", { capabilities: ["data", "agent", "ai"] });
    const res = await lea("POST", "/pages/poll/ai", { prompt: "Bonjour" });
    expect(res.body.text).toBe("Réponse à : Bonjour");
    expect(prompts).toEqual(["Bonjour"]);
  });

  it("hides the data of a page in a project the person cannot see", async () => {
    expect((await lea("GET", "/pages/hidden-page/data")).status).toBe(404);
    expect((await call("GET", "/pages/hidden-page/data", undefined, { "x-dada-internal-secret": "s3cret" })).status).toBe(200);
  });
});
