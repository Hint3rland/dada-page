import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { ArtifactServerClient } from "../src/artifact-server.js";
import { askInChat, CHAT_META } from "../src/chat-confirm.js";
import type { LibraryClient } from "../src/library.js";
import { createServer } from "../src/server.js";

async function connect(server: McpServer) {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(b);
  return client;
}
const text = (r: unknown) => (r as { content: { text: string }[] }).content[0]!.text;

/** A core that hands out one ticket per draft and checks it, like the real one. */
function fakeCore() {
  const calls: { method: string; path: string; body?: unknown }[] = [];
  let status = "open";
  let n = 0;
  const lib = {
    link: (p: string) => `https://dada.example${p}`,
    core: async (method: string, path: string, body?: Record<string, unknown>) => {
      calls.push({ method, path, body });
      if (path === "/proposals" && method === "POST") {
        status = "open";
        n += 1;
        return { proposal: { id: "prp_1", kind: "page", ref: "art_1", title: "Note", summary: "Intro plus claire", status, status_label: "À confirmer", decided_by: null, link: "/id/proposals/prp_1" }, revised: n > 1, chat_ticket: `ticket-${n}` };
      }
      if (path === "/proposals/prp_1/chat-confirm" || path === "/proposals/prp_1/chat-refuse") {
        if (!body?.said && body?.ticket !== `ticket-${n}`) throw new Error("This button is no longer valid.");
        status = path.endsWith("confirm") ? "confirmed" : "refused";
        return { proposal: { id: "prp_1", status } };
      }
      if (path === "/proposals/prp_1" && method === "GET")
        return { proposal: { id: "prp_1", kind: "page", ref: "art_1", title: "Note", status, status_label: status, decided_by: "Camille", link: "/id/proposals/prp_1" }, content: "<h1>v2</h1>", can_push: true };
      if (path === "/proposals/prp_1/pushed") return {};
      if (path.startsWith("/library") || path.startsWith("/projects") || path.startsWith("/rules") || path.startsWith("/presence")) return {};
      throw new Error(`unexpected ${method} ${path}`);
    },
    tree: async () => ({ folders: [], items: [] }),
    call: async () => ({}),
  } as unknown as LibraryClient;
  const published: { pageId?: string; html: string }[] = [];
  const artifacts = {
    publishHtml: async (input: { title: string; html: string; pageId?: string }) => {
      published.push(input);
      return { pageId: input.pageId, versionId: "v2", versionNumber: 2, name: input.title, access: "workspace", links: { review: "https://pages.example/r/art_1" } };
    },
  } as unknown as ArtifactServerClient;
  return { lib, artifacts, calls, published, status: () => status };
}

describe("keeping a proposal from the agent's chat", () => {
  it("gives the ticket to the card only, and the card's button publishes", async () => {
    const core = fakeCore();
    const c = await connect(createServer({ client: core.artifacts, library: core.lib }));
    // The card's tool exists but is for the app, not the model.
    const tools = await c.listTools();
    const cardTool = tools.tools.find((t) => t.name === "answer_proposal_card");
    expect((cardTool?._meta as { ui?: { visibility?: string[] } })?.ui?.visibility).toEqual(["app"]);

    const proposed = (await c.callTool({ name: "publish_page", arguments: { title: "Note", html: "<h1>v2</h1>", page_id: "art_1", summary: "Intro plus claire", checks: [] } })) as CallToolResult;
    expect(proposed.isError).toBeFalsy();
    expect(core.calls.find((x) => x.path === "/proposals")?.body).toMatchObject({ chat_ticket: true });
    // What the model reads never holds the ticket.
    expect(JSON.stringify(proposed.content)).not.toContain("ticket-1");
    expect(JSON.stringify(proposed.structuredContent)).not.toContain("ticket-1");
    expect(proposed.structuredContent).toMatchObject({ proposal_id: "prp_1", status: "open", summary: "Intro plus claire" });
    expect(proposed._meta?.[CHAT_META]).toEqual({ proposal_id: "prp_1", ticket: "ticket-1" });

    // A wrong ticket publishes nothing.
    const wrong = await c.callTool({ name: "answer_proposal_card", arguments: { proposal_id: "prp_1", ticket: "guess", decision: "keep" } });
    expect(wrong.isError).toBe(true);
    expect(core.published).toHaveLength(0);

    const kept = (await c.callTool({ name: "answer_proposal_card", arguments: { proposal_id: "prp_1", ticket: "ticket-1", decision: "keep" } })) as CallToolResult;
    expect(kept.isError).toBeFalsy();
    expect(text(kept)).toContain("version 2");
    expect(core.published).toEqual([expect.objectContaining({ pageId: "art_1", html: "<h1>v2</h1>" })]);
    expect(core.calls.some((x) => x.path === "/proposals/prp_1/pushed")).toBe(true);
  });

  it("asks the person in apps without cards, then publishes on the retried call", async () => {
    const core = fakeCore();
    const asking = { mcpReq: { envelope: { "io.modelcontextprotocol/clientCapabilities": { elicitation: { form: {} } } } } };
    const first = await core.lib.core<{ chat_ticket: string }>("POST", "/proposals", {});
    const proposed: CallToolResult = { content: [{ type: "text", text: "Proposed" }], structuredContent: { name: "Note", summary: "Intro", review_link: "https://dada.example/id/proposals/prp_1" }, _meta: { [CHAT_META]: { proposal_id: "prp_1", ticket: first.chat_ticket } } };
    const ask = (await askInChat(asking, core.lib, core.artifacts, undefined, proposed)) as unknown as { resultType?: string; inputRequests?: Record<string, { method: string; params: { message: string } }> };
    expect(ask).not.toBeNull();
    const req = ask.inputRequests!.dada_publish!;
    expect(req.method).toBe("elicitation/create");
    expect(req.params.message).toContain("Publier maintenant ?");

    // Apps with cards: no question (the card has the buttons). Apps that can do neither: the link only.
    expect(await askInChat({ mcpReq: { envelope: { "io.modelcontextprotocol/clientCapabilities": { elicitation: {}, extensions: { "io.modelcontextprotocol/ui": {} } } } } }, core.lib, core.artifacts, undefined, proposed)).toBeNull();
    expect(await askInChat({ mcpReq: {} }, core.lib, core.artifacts, undefined, proposed)).toBeNull();

    // The app calls again with the person's answer: the draft is proposed again (new ticket), then published.
    const again = await core.lib.core<{ chat_ticket: string }>("POST", "/proposals", {});
    const retried = { ...proposed, _meta: { [CHAT_META]: { proposal_id: "prp_1", ticket: again.chat_ticket } } };
    const later = await askInChat({ mcpReq: { inputResponses: { dada_publish: { action: "accept", content: { choice: "later" } } } } }, core.lib, core.artifacts, undefined, retried);
    expect(later).toBeNull();
    const done = await askInChat({ mcpReq: { inputResponses: { dada_publish: { action: "accept", content: { choice: "keep" } } } } }, core.lib, core.artifacts, undefined, retried);
    expect(text(done)).toContain("published it from the chat");
    expect(core.published).toHaveLength(1);
  });

  it("publishes on a plain yes written in the chat, with the person's words", async () => {
    const core = fakeCore();
    const c = await connect(createServer({ client: core.artifacts, library: core.lib }));
    const send = (extra: object) => c.callTool({ name: "publish_page", arguments: { title: "Note", html: "<h1>v2</h1>", page_id: "art_1", summary: "Plus rapide", checks: [], ...extra } });
    const plain = await send({});
    expect(text(plain)).toContain("A simple \"yes\" is enough");
    expect(text(plain)).not.toContain("https://dada.example/id/proposals");
    // Something to look at: the link goes with the question.
    expect(text(await send({ to_look_at: true }))).toContain("https://dada.example/id/proposals/prp_1");
    // No words, no answer.
    expect((await c.callTool({ name: "answer_proposal", arguments: { proposal_ids: ["prp_1"], answer: "yes", their_words: " " } })).isError).toBe(true);
    expect(core.published).toHaveLength(0);
    const done = (await c.callTool({ name: "answer_proposal", arguments: { proposal_ids: ["prp_1", "prp_1"], answer: "yes", their_words: "oui" } })) as CallToolResult;
    expect(text(done)).toContain("version 2");
    expect(core.calls.find((x) => x.path.endsWith("chat-confirm"))?.body).toMatchObject({ said: "oui" });
    expect(core.published).toHaveLength(1);
  });

  it("drops the change on a no, and says which answers failed", async () => {
    const core = fakeCore();
    const c = await connect(createServer({ client: core.artifacts, library: core.lib }));
    await core.lib.core("POST", "/proposals", {});
    const r = (await c.callTool({ name: "answer_proposal", arguments: { proposal_ids: ["prp_1", "prp_9"], answer: "no", their_words: "non, pas encore" } })) as CallToolResult;
    expect(r.isError).toBeFalsy();
    expect(r.structuredContent).toMatchObject({ results: [{ proposal_id: "prp_1", status: "refused" }, { proposal_id: "prp_9", status: "failed" }] });
    expect(core.published).toHaveLength(0);
  });

  it("refuses from the chat without publishing", async () => {
    const core = fakeCore();
    const made = await core.lib.core<{ chat_ticket: string }>("POST", "/proposals", {});
    const proposed: CallToolResult = { content: [{ type: "text", text: "Proposed" }], _meta: { [CHAT_META]: { proposal_id: "prp_1", ticket: made.chat_ticket } } };
    const r = await askInChat({ mcpReq: { inputResponses: { dada_publish: { action: "accept", content: { choice: "refuse" } } } } }, core.lib, core.artifacts, undefined, proposed);
    expect(text(r)).toContain("refused");
    expect(core.status()).toBe("refused");
    expect(core.published).toHaveLength(0);
  });
});

describe("the chat cards", () => {
  it("really hide what is marked hidden, whatever display a class sets", () => {
    for (const card of ["page-card", "work-card"]) expect(readFileSync(new URL(`../ui/${card}.css`, import.meta.url), "utf8")).toMatch(/\[hidden\]\s*\{\s*display:\s*none\s*!important/);
  });
});
