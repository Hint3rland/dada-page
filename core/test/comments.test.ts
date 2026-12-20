import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ArtifactServerBridge } from "../src/artifact-server.ts";
import { createApp } from "../src/app.ts";
import { Comments } from "../src/comments.ts";
import { loadConfig } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { LogMailer } from "../src/mail.ts";
import { Browser, connectAgent, fakeBridge, signInWithCode } from "./helpers.ts";

const PORT = 4996;

describe("comment statuses, roles and events", () => {
  const store = new Store(":memory:");
  const comments = new Comments(store.db);
  const claude = { name: "Claude", role: "agent" as const };
  const lea = { name: "Léa", role: "human" as const };

  it("goes open → seen → doing → resolved by the agent, and logs each step", () => {
    comments.record("ws", lea, { page_id: "art_1", thread_id: "cmt_1", type: "created", message_id: "cmt_1", intent: "fix", priority: "blocking" });
    comments.record("ws", claude, { page_id: "art_1", thread_id: "cmt_1", status: "seen" });
    comments.record("ws", claude, { page_id: "art_1", thread_id: "cmt_1", status: "doing" });
    const done = comments.record("ws", claude, { page_id: "art_1", thread_id: "cmt_1", type: "reply", message_id: "rpl_1", status: "resolved" });
    expect(done).toMatchObject({ status: "resolved", intent: "fix", priority: "blocking", resolved_by: "Claude", resolved_by_role: "agent" });
    const page = comments.page("ws", "art_1");
    expect(page.messages).toEqual({ cmt_1: { role: "human", name: "Léa" }, rpl_1: { role: "agent", name: "Claude" } });
    expect(comments.events("ws", 0).map((e) => e.type)).toEqual(["created", "status.seen", "status.doing", "reply"]);
    expect(comments.events("ws", 2).map((e) => e.seq)).toEqual([3, 4]);
  });

  it("reopens when a person answers after the agent, and keeps teams apart", () => {
    comments.record("ws", claude, { page_id: "art_1", thread_id: "cmt_2", status: "doing" });
    const back = comments.record("ws", lea, { page_id: "art_1", thread_id: "cmt_2", type: "reply", message_id: "rpl_2" });
    expect(back.status).toBe("open");
    expect(comments.meta("other", "cmt_2")).toBeNull();
  });

  it("refuses what makes no sense", () => {
    expect(() => comments.record("ws", lea, { page_id: "art_1", thread_id: "cmt_3", status: "doing" })).toThrow(/Only an agent/);
    expect(() => comments.record("ws", lea, { page_id: "art_1", thread_id: "cmt_3", intent: "nope" })).toThrow(/intent/);
    expect(() => comments.record("ws", lea, { page_id: "art_9", thread_id: "cmt_1" })).toThrow(/another page/);
  });
});

describe("comment routes", () => {
  const config = loadConfig({ DADA_PUBLIC_URL: `http://localhost:${PORT}`, DADA_DATA_DIR: ":memory:", DADA_INTERNAL_SECRET: "s3cret" });
  const store = new Store(":memory:");
  const mailer = new LogMailer();
  const base = `http://localhost:${PORT}`;
  const owner = new Browser(() => base);
  let close: () => void;
  let token = "";
  const call = (path: string, body?: unknown, headers: Record<string, string> = {}) =>
    fetch(`${base}${path}`, { method: body ? "POST" : "GET", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...headers }, body: body ? JSON.stringify(body) : undefined });

  beforeAll(async () => {
    const { app } = await createApp(config, store, { mailer, bridge: fakeBridge() as unknown as ArtifactServerBridge, social: [] });
    const server = app.listen(PORT);
    await new Promise((r) => server.once("listening", r));
    close = () => server.close();
    const ws = store.createWorkspace("Studio", "selfhost");
    const a = store.createUser("camille@studio.test", "Camille");
    store.addMember(ws.id, a.id, "owner");
    await signInWithCode(owner, mailer, "camille@studio.test");
    token = await connectAgent(base, owner, config.connectorResource!, "Juliette");
  });
  afterAll(() => close());

  it("lets the agent mark a comment and streams the events", async () => {
    const stream = await call("/id/api/comments/events", undefined, { accept: "text/event-stream" });
    expect(stream.headers.get("content-type")).toContain("text/event-stream");
    const reader = stream.body!.getReader();

    const res = await call("/id/api/comments/threads/cmt_9", { page_id: "art_9", status: "doing" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { thread: { status: string; status_by: string; status_by_role: string } };
    expect(body.thread).toMatchObject({ status: "doing", status_by: "Juliette", status_by_role: "agent" });

    let text = "";
    while (!text.includes("status.doing")) text += new TextDecoder().decode((await reader.read()).value);
    expect(text).toContain('"thread_id":"cmt_9"');
    await reader.cancel();

    const feed = (await (await call("/id/api/comments/events?after=0")).json()) as { events: { type: string; actor: string }[]; next: number };
    expect(feed.events.at(-1)).toMatchObject({ type: "status.doing", actor: "Juliette" });
    const page = (await (await call("/id/api/comments/page/art_9")).json()) as { threads: Record<string, { status: string }> };
    expect(page.threads.cmt_9!.status).toBe("doing");
    const batch = (await (await call("/id/api/comments/threads/batch", { thread_ids: ["cmt_9", "cmt_x"] })).json()) as { threads: Record<string, unknown> };
    expect(Object.keys(batch.threads)).toEqual(["cmt_9"]);
  });

  it("needs a signed-in person or agent", async () => {
    const res = await fetch(`${base}/id/api/comments/events`);
    expect(res.status).toBe(401);
  });
});
