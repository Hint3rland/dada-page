import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { describe, expect, it } from "vitest";
import type { ArtifactServerClient } from "../src/artifact-server.js";
import { pendingRequest, readInbox } from "../src/inbox.js";
import { createServer } from "../src/server.js";

const m = (body: string, author = "Léa", createdAt = "2026-12-11T10:00:00Z") => ({ body, author, createdAt });

describe("pendingRequest", () => {
  it("finds an unanswered @agent request", () => {
    expect(pendingRequest([m("@Claude raccourcis le titre")])?.body).toBe("@Claude raccourcis le titre");
    expect(pendingRequest([m("Plutôt bleu ? @ia")])).not.toBeNull();
    expect(pendingRequest([m("(@ChatGPT) refais ça")])).not.toBeNull();
  });
  it("ignores comments without an agent mention, and e-mails", () => {
    expect(pendingRequest([m("Joli !")])).toBeNull();
    expect(pendingRequest([m("écris à lea@claude.ai")])).toBeNull();
    expect(pendingRequest([m("@Léa tu valides ?")])).toBeNull();
  });
  it("is answered by an agent reply, and asked again by a later mention", () => {
    const thread = [m("@Claude raccourcis le titre"), m("🤖 Claude : C'est fait.", "Camille")];
    expect(pendingRequest(thread)).toBeNull();
    expect(pendingRequest([...thread, m("@claude encore plus court")])?.body).toBe("@claude encore plus court");
  });
});

/** A stand-in artifact-server with two pages and a few threads. */
function fakeArtifacts() {
  const threads: Record<string, any[]> = {
    p1: [
      { id: "t1", body: "@Claude mets le titre en rouge", author: "Léa", state: "open", versionId: "v1", createdAt: "2026-12-11T09:00:00Z", replyCount: 0, quoted: "Titre" },
      { id: "t2", body: "Joli", author: "Sam", state: "open", versionId: "v1", createdAt: "2026-12-11T09:01:00Z", replyCount: 1 },
    ],
    p2: [{ id: "t3", body: "@Agent ajoute une slide budget", author: "Sam", state: "open", versionId: "v1", createdAt: "2026-12-11T08:00:00Z", replyCount: 1 }],
  };
  const replies: Record<string, any[]> = {
    t2: [{ id: "r1", body: "@IA et ajoute un sous-titre ici", author: "Léa", createdAt: "2026-12-11T09:05:00Z" }],
    t3: [{ id: "r2", body: "🤖 Claude : Ajoutée.", author: "Sam", createdAt: "2026-12-11T08:10:00Z" }],
  };
  const calls: string[] = [];
  const client = {
    listPages: async () => [
      { pageId: "p1", name: "Moodboard" },
      { pageId: "p2", name: "Pitch" },
    ],
    listComments: async (pageId: string) => threads[pageId] ?? [],
    getThread: async (_p: string, threadId: string) => ({ thread: null, replies: replies[threadId] ?? [] }),
    replyToThread: async (p: string, t: string, body: string) => void calls.push(`reply ${p}/${t}: ${body}`),
    resolveThread: async (p: string, t: string) => void calls.push(`resolve ${p}/${t}`),
  } as unknown as ArtifactServerClient;
  return { client, calls };
}

describe("check_inbox and answer_comment", () => {
  it("lists what waits for the agent, oldest first", async () => {
    const { client } = fakeArtifacts();
    const items = await readInbox(client);
    expect(items.map((i) => i.thread_id)).toEqual(["t1", "t2"]);
    expect(items[0]).toMatchObject({ page_name: "Moodboard", comment: "@Claude mets le titre en rouge", quoted: "Titre" });
    expect(items[1]).toMatchObject({ request: "@IA et ajoute un sous-titre ici", request_author: "Léa" });
  });

  it("answers as the agent and resolves", async () => {
    const { client, calls } = fakeArtifacts();
    const [a, b] = InMemoryTransport.createLinkedPair();
    await createServer({ client, caller: { agent: "Claude" } }).connect(a);
    const mcp = new Client({ name: "t", version: "0" });
    await mcp.connect(b);

    const inbox = await mcp.callTool({ name: "check_inbox", arguments: {} });
    expect((inbox.content as any)[0].text).toContain("2 request(s) waiting");
    await mcp.callTool({ name: "answer_comment", arguments: { page_id: "p1", thread_id: "t1", reply: "Titre en rouge." } });
    await mcp.callTool({ name: "answer_comment", arguments: { page_id: "p1", thread_id: "t2", reply: "Quel sous-titre ?", resolve: false } });
    expect(calls).toEqual(["reply p1/t1: 🤖 Claude : Titre en rouge.", "resolve p1/t1", "reply p1/t2: 🤖 Claude : Quel sous-titre ?"]);
  });

  it("keeps what it was asked in the agent's inbox, and adds the tasks and proposals waiting for it", async () => {
    const { client } = fakeArtifacts();
    const sent: { method: string; path: string; body?: any }[] = [];
    const line = {
      id: "ntf_1",
      reason: "task",
      reason_label: "Tâche",
      subject: { kind: "task", id: "tsk_1" },
      title: "Planning des répétitions",
      summary: "Marc t'a confié la tâche",
      excerpt: null,
      link: "/id/tasks/tsk_1",
      place: "Nuit Blanche",
      from: { id: "usr_marc", name: "Marc", role: "human" },
      count: 1,
      at: "2026-12-13T10:00:00Z",
      read: false,
      done: false,
      done_at: null,
    };
    const library = {
      core: async (method: string, path: string, body?: unknown) => {
        sent.push({ method, path, body });
        if (path.startsWith("/inbox?")) return { items: [line, { ...line, id: "ntf_2", subject: { kind: "thread", id: "t1" } }], counts: { unread: 1, todo: 2, done_week: 0 } };
        if (path === "/comments/threads/batch") return { threads: {} };
        return {};
      },
    };
    const [a, b] = InMemoryTransport.createLinkedPair();
    await createServer({ client, caller: { agent: "Claude" }, library: library as any }).connect(a);
    const mcp = new Client({ name: "t", version: "0" });
    await mcp.connect(b);

    const inbox = await mcp.callTool({ name: "check_inbox", arguments: {} });
    const text = (inbox.content as any)[0].text as string;
    expect(text).toContain("Also waiting for you");
    expect(text).toContain("Planning des répétitions");
    expect(text).not.toContain("ntf_2");
    const reported = sent.find((c) => c.path === "/inbox/requests")!;
    expect(reported.body.items.map((i: any) => i.thread_id)).toEqual(["t1", "t2"]);
    expect(reported.body.items[1]).toMatchObject({ author: "Léa", comment: "@IA et ajoute un sous-titre ici" });
    expect(sent.some((c) => c.path === "/inbox/ntf_1" && c.body.read === true)).toBe(true);

    const history = await mcp.callTool({ name: "inbox_history", arguments: { view: "all" } });
    expect((history.content as any)[0].text).toContain("2 open");
    await mcp.callTool({ name: "mark_inbox_done", arguments: { id: "ntf_1" } });
    expect(sent.at(-1)).toMatchObject({ method: "POST", path: "/inbox/ntf_1", body: { done: true } });
  });
});

describe("mentionsIn", () => {
  it("lists people and agents, not e-mail addresses", async () => {
    const { mentionsIn } = await import("../src/inbox.js");
    expect(mentionsIn("@Léa et @Claude, voir aussi lea@ex.com. Merci @Sam.")).toEqual(["@Léa", "@Claude", "@Sam"]);
  });
});

describe("asksAgent", () => {
  it("matches an agent by its own name, not a longer word", async () => {
    const { asksAgent } = await import("../src/inbox.js");
    expect(asksAgent("@Juliette peux-tu relire ?", ["Juliette"])).toBe(true);
    expect(asksAgent("merci @juliette", ["Juliette"])).toBe(true);
    expect(asksAgent("@Julietteb non", ["Juliette"])).toBe(false);
    expect(asksAgent("@Léa regarde", ["Juliette"])).toBe(false);
    expect(asksAgent("@Claude regarde", [])).toBe(true);
  });
});

describe("replies to the agent", () => {
  it("a reply after the agent spoke goes back to it without @", () => {
    const at = "2026-12-12T10:00:00Z";
    const msgs = [
      { body: "@Claude raccourcis le titre", author: "C", createdAt: at },
      { body: "🤖 Claude : proposé « Votre studio »", author: "Local", createdAt: at },
      { body: "Plus court encore stp", author: "C", createdAt: at },
    ];
    expect(pendingRequest(msgs)?.body).toBe("Plus court encore stp");
    expect(pendingRequest(msgs.slice(0, 2))).toBeNull();
    expect(pendingRequest([{ body: "Léa, tu regardes ?", author: "C", createdAt: at }])).toBeNull();
  });
});

describe("anchor text", () => {
  it("finds the words around the quoted text", async () => {
    const { around, pageText } = await import("../src/inbox.js");
    const text = pageText("<style>h1{}</style><p>Bonjour</p><h1>Le studio créatif</h1><p>Composez des images &amp; des vidéos</p>");
    expect(text).toBe("Bonjour Le studio créatif Composez des images & des vidéos");
    expect(around(text, "Le studio  créatif")).toEqual({ before: "Bonjour", after: "Composez des images & des vidéos" });
    expect(around(text, "absent")).toBeNull();
  });
});
