import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { LogMailer } from "../src/mail.ts";

describe("@mentions", () => {
  const config = loadConfig({ DADA_PUBLIC_URL: "http://localhost:4998", DADA_DATA_DIR: ":memory:", DADA_INTERNAL_SECRET: "s3cret" });
  const store = new Store(":memory:");
  const mailer = new LogMailer();
  let base = "";
  let close: () => void;

  beforeAll(async () => {
    const ws = store.createWorkspace("Studio", "selfhost");
    const other = store.createWorkspace("Ailleurs", "selfhost");
    const owner = store.createUser("owner@example.com", "Camille", "owner-password");
    const lea = store.createUser("lea@example.com", "Léa", "lea-password-1");
    const out = store.createUser("out@example.com", "Outsider", "out-password-1");
    store.addMember(ws.id, owner.id, "owner");
    store.addMember(ws.id, lea.id, "member");
    store.addMember(other.id, out.id, "owner");
    const { app } = await createApp(config, store, { mailer });
    const server = app.listen(0);
    await new Promise((r) => server.once("listening", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    close = () => server.close();
  });
  afterAll(() => close());

  const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = { "x-dada-internal-secret": "s3cret", "x-dada-user": "owner@example.com" }) =>
    fetch(`${base}/id/api/mentions${path}`, { method, headers: { "content-type": "application/json", ...headers }, body: body ? JSON.stringify(body) : undefined }).then(
      async (r) => ({ status: r.status, body: (await r.json()) as any }),
    );

  it("needs a signed-in caller", async () => {
    expect((await call("GET", "/people", undefined, {})).status).toBe(401);
  });

  it("suggests the team and the agents, accents ignored", async () => {
    const all = await call("GET", "/people");
    expect(all.body.people.map((p: any) => p.name).sort()).toEqual(["Camille", "Léa"]);
    expect(all.body.agents.map((a: any) => a.name)).toEqual(["Claude", "ChatGPT", "Agent"]);
    const lea = await call("GET", "/people?q=@lea");
    expect(lea.body.people).toHaveLength(1);
    expect(lea.body.agents).toHaveLength(0);
    expect((await call("GET", "/people?q=cla")).body.agents[0].handle).toBe("claude");
  });

  it("e-mails mentioned teammates only, with a link on this site", async () => {
    const lea = store.userByEmail("lea@example.com")!;
    const out = store.userByEmail("out@example.com")!;
    const owner = store.userByEmail("owner@example.com")!;
    const r = await call("POST", "", {
      url: "http://localhost:4998/a/art_1#comment-th_1",
      page_title: "Moodboard",
      excerpt: "@Léa tu peux valider les couleurs ?",
      people: [lea.id, out.id, owner.id],
    });
    expect(r.body).toMatchObject({ notified: 1, mail: true, people: [lea.id] });
    const mail = mailer.sent.at(-1)!;
    expect(mail.to).toBe("lea@example.com");
    expect(mail.subject).toBe("Camille t'a mentionné dans « Moodboard »");
    expect(mail.html).toContain("http://localhost:4998/a/art_1#comment-th_1");

    const elsewhere = await call("POST", "", { url: "https://evil.example.com/x", excerpt: "hi", people: [lea.id] });
    expect(elsewhere.status).toBe(400);
  });
});
