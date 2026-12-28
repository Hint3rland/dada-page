import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { ArtifactServerClient } from "../src/artifact-server.js";
import { DECISION_CARD_URI } from "../src/chat-confirm.js";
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

/** A core that gives a ticket to the card that names the current draft, and checks it, like the real one. */
function fakeCore() {
  const calls: { method: string; path: string; body?: unknown }[] = [];
  let status = "open";
  let n = 0;
  let shown = 0;
  const lib = {
    link: (p: string) => `https://dada.example${p}`,
    core: async (method: string, path: string, body?: Record<string, unknown>) => {
      calls.push({ method, path, body });
      if (path === "/proposals" && method === "POST") {
        status = "open";
        n += 1;
        return { proposal: { id: "prp_1", kind: "page", ref: "art_1", title: "Note", summary: "Intro plus claire", status, status_label: "À confirmer", decided_by: null, link: "/id/proposals/prp_1" }, revised: n > 1 };
      }
      if (path === "/proposals/prp_1/card") {
        const ticket = status === "open" && body?.draft === `draft-${n}` ? { ticket: `ticket-${(shown += 1)}` } : {};
        return { draft: `draft-${n}`, open_link: "/id/library/go/itm_1", proposal: { id: "prp_1", kind: "page", ref: "art_1", title: "Note", summary: "Intro plus claire", status, status_label: "À confirmer", decided_by: null, link: "/id/proposals/prp_1" }, can_say_yes: status === "open", preview_html: body?.preview ? "<h1>v2</h1>" : null, ...ticket };
      }
      if (path === "/proposals/prp_1/chat-confirm" || path === "/proposals/prp_1/chat-refuse") {
        if (!body?.said && body?.ticket !== `ticket-${shown}`) throw new Error("This button is no longer valid.");
        status = path.endsWith("confirm") ? "confirmed" : "refused";
        return { proposal: { id: "prp_1", status } };
      }
      if (path === "/proposals/prp_1" && method === "GET")
        return { proposal: { id: "prp_1", kind: "page", ref: "art_1", title: "Note", status, status_label: status, decided_by: "Camille", link: "/id/proposals/prp_1" }, content: "<h1>v2</h1>", can_push: true };
      if (path === "/proposals/prp_1/pushed") {
        status = "pushed";
        return {};
      }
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
  it("shows a card for nothing but the question at the end", async () => {
    const core = fakeCore();
    const c = await connect(createServer({ client: core.artifacts, library: core.lib }));
    // A card means "Dada Page needs you": publishing, filing and following tasks never show one.
    const withCard = (await c.listTools()).tools.filter((t) => (t._meta?.ui as { resourceUri?: string } | undefined)?.resourceUri || t._meta?.["ui/resourceUri"]);
    expect(withCard.map((t) => t.name).sort()).toEqual(["answer_deletion_card", "answer_proposal_card", "ask_to_delete", "ask_to_delete_state", "ask_to_publish", "ask_to_publish_state"]);
    // What the card calls is for the card, not the model.
    for (const name of ["answer_deletion_card", "answer_proposal_card", "ask_to_delete_state", "ask_to_publish_state"]) expect((withCard.find((t) => t.name === name)?._meta as { ui?: { visibility?: string[] } })?.ui?.visibility).toEqual(["app"]);
    expect((await c.listResources()).resources.filter((r) => r.uri.startsWith("ui://")).map((r) => r.uri)).toEqual([DECISION_CARD_URI]);
  });

  it("asks one question; the card gets the tickets by itself, and its button publishes", async () => {
    const core = fakeCore();
    const c = await connect(createServer({ client: core.artifacts, library: core.lib }));
    const proposed = (await c.callTool({ name: "publish_page", arguments: { title: "Note", html: "<h1>v2</h1>", page_id: "art_1", summary: "Intro plus claire", checks: [] } })) as CallToolResult;
    expect(proposed.isError).toBeFalsy();
    expect(proposed.structuredContent).toMatchObject({ proposal_id: "prp_1", status: "open", summary: "Intro plus claire" });

    const asked = (await c.callTool({ name: "ask_to_publish", arguments: { proposal_ids: ["prp_1", "prp_1"], question: "L'intro est plus claire. Je publie ?" } })) as CallToolResult;
    expect(asked.isError).toBeFalsy();
    const changes = [{ proposal_id: "prp_1", draft: "draft-1" }];
    expect(asked.structuredContent).toMatchObject({ question: "L'intro est plus claire. Je publie ?", changes: [{ ...changes[0], name: "Note" }] });
    // Nothing the card needs hides in _meta: some agent apps drop it. And the model gets neither a ticket nor the page.
    expect(asked._meta?.["dada/decision"]).toBeUndefined();
    expect(JSON.stringify(asked)).not.toMatch(/ticket-|<h1>/);
    // No page to open when there is nothing to see.
    expect(text(asked)).not.toContain("https://");

    // The card opens: nothing to see, so no page either. With something to see, the page is drawn.
    const state = async (extra = {}) => ((await c.callTool({ name: "ask_to_publish_state", arguments: { changes, ...extra } })) as CallToolResult).structuredContent as { changes: { state: string; ticket?: string }[]; preview_html?: string };
    expect(await state()).toEqual({ changes: [{ proposal_id: "prp_1", state: "waiting", ticket: "ticket-1", open_link: "https://dada.example/id/library/go/itm_1" }] });
    expect(await state({ look_at: "prp_1" })).toMatchObject({ preview_html: "<h1>v2</h1>", changes: [{ ticket: "ticket-2" }] });
    // Looking again gives where it stands, and nothing else.
    expect((await state({ look_at: "prp_1", refresh: true })).preview_html).toBeUndefined();
    expect((await state({ refresh: true })).changes[0]).not.toHaveProperty("ticket");

    // A wrong ticket publishes nothing.
    const press = (ticket: string, decision: string) => c.callTool({ name: "answer_proposal_card", arguments: { proposals: [{ proposal_id: "prp_1", ticket }], decision } });
    expect((await press("guess", "keep")).isError).toBe(true);
    expect(core.published).toHaveLength(0);

    const kept = (await press("ticket-2", "keep")) as CallToolResult;
    expect(kept.isError).toBeFalsy();
    expect(text(kept)).toContain("version 2");
    expect(kept.structuredContent).toMatchObject({ results: [{ proposal_id: "prp_1", status: "published", version_number: 2 }] });
    expect(core.published).toEqual([expect.objectContaining({ pageId: "art_1", html: "<h1>v2</h1>" })]);
    // The chat opened again tomorrow: the card says it is out, without buttons.
    expect((await state()).changes).toEqual([{ proposal_id: "prp_1", state: "published", open_link: "https://dada.example/id/library/go/itm_1" }]);
  });

  it("a card about an older draft gets no buttons", async () => {
    const core = fakeCore();
    const c = await connect(createServer({ client: core.artifacts, library: core.lib }));
    await core.lib.core("POST", "/proposals", {});
    await core.lib.core("POST", "/proposals", {});
    const r = (await c.callTool({ name: "ask_to_publish_state", arguments: { changes: [{ proposal_id: "prp_1", draft: "draft-1" }] } })) as CallToolResult;
    expect(r.structuredContent).toEqual({ changes: [{ proposal_id: "prp_1", state: "changed" }] });
  });

  it("publishes the ticked changes only, and tells the agent what the person left aside", async () => {
    const core = fakeCore();
    const c = await connect(createServer({ client: core.artifacts, library: core.lib }));
    await core.lib.core("POST", "/proposals", {});
    await c.callTool({ name: "ask_to_publish_state", arguments: { changes: [{ proposal_id: "prp_1", draft: "draft-1" }] } });
    const r = (await c.callTool({ name: "answer_proposal_card", arguments: { proposals: [{ proposal_id: "prp_1", ticket: "ticket-1" }], decision: "keep", left_waiting: ["prp_2"] } })) as CallToolResult;
    expect(core.published).toHaveLength(1);
    expect(text(r)).toContain("left prp_2 aside: not refused, still waiting");
    // Core heard nothing about the one left aside.
    expect(core.calls.some((x) => x.path.includes("prp_2"))).toBe(false);
  });

  it("refuses from the card without publishing, and says what could not be asked", async () => {
    const core = fakeCore();
    const c = await connect(createServer({ client: core.artifacts, library: core.lib }));
    await core.lib.core("POST", "/proposals", {});
    const asked = (await c.callTool({ name: "ask_to_publish", arguments: { proposal_ids: ["prp_1", "prp_9"], question: "Je publie ?" } })) as CallToolResult;
    expect(asked.isError).toBeFalsy();
    expect(text(asked)).toContain("prp_9 is not in the question");
    await c.callTool({ name: "ask_to_publish_state", arguments: { changes: [{ proposal_id: "prp_1", draft: "draft-1" }] } });
    const r = await c.callTool({ name: "answer_proposal_card", arguments: { proposals: [{ proposal_id: "prp_1", ticket: "ticket-1" }], decision: "refuse" } });
    expect(text(r)).toContain("refused");
    expect(core.status()).toBe("refused");
    expect(core.published).toHaveLength(0);
    // Nothing left to ask: an error for the agent, no question for the person.
    expect((await c.callTool({ name: "ask_to_publish", arguments: { proposal_ids: ["prp_9"], question: "Je publie ?" } })).isError).toBe(true);
  });

  it("publishes on a plain yes written in the chat, with the person's words", async () => {
    const core = fakeCore();
    const c = await connect(createServer({ client: core.artifacts, library: core.lib }));
    const send = (extra: object) => c.callTool({ name: "publish_page", arguments: { title: "Note", html: "<h1>v2</h1>", page_id: "art_1", summary: "Plus rapide", checks: [], ...extra } });
    const plain = await send({});
    // One question at the end, not one per change, and no page to open.
    expect(text(plain)).toContain("call ask_to_publish once");
    expect(text(plain)).not.toContain("https://dada.example/id/proposals");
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
});

describe("the decision card", () => {
  it("really hides what is marked hidden, whatever display a class sets", () => {
    expect(readFileSync(new URL("../ui/decision-card.css", import.meta.url), "utf8")).toMatch(/\[hidden\]\s*\{\s*display:\s*none\s*!important/);
  });
});
