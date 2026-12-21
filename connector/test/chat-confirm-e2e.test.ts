import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { describe, expect, it } from "vitest";
import type { ArtifactServerClient } from "../src/artifact-server.js";
import type { LibraryClient } from "../src/library.js";
import { createServer } from "../src/server.js";

describe("the yes/no question, through a real MCP client", () => {
  // The question rides the 2026-07-28 protocol (the app asks, then calls again with the answer). The connector
  // still speaks 2025-11-25, where a stateless server cannot wait for an answer: no question, the link stays.
  it("does not ask on the 2025 protocol, and leaves the proposal waiting", async () => {
    let n = 0;
    let status = "open";
    const published: unknown[] = [];
    const lib = {
      link: (p: string) => `https://dada.example${p}`,
      core: async (method: string, path: string, body?: Record<string, unknown>) => {
        if (path === "/proposals" && method === "POST") {
          n += 1;
          status = "open";
          return { proposal: { id: "prp_1", kind: "page", ref: "art_1", title: "Note", summary: "Intro", status, status_label: "À confirmer", decided_by: null, link: "/id/proposals/prp_1" }, revised: n > 1, chat_ticket: `t${n}` };
        }
        if (path === "/proposals/prp_1/chat-confirm") {
          if (body?.ticket !== `t${n}`) throw new Error("stale ticket");
          status = "confirmed";
          return {};
        }
        if (path === "/proposals/prp_1" && method === "GET") return { proposal: { id: "prp_1", kind: "page", ref: "art_1", title: "Note", status, status_label: status, decided_by: "Camille", link: "/id/proposals/prp_1" }, content: "<h1>v2</h1>", can_push: true };
        return {};
      },
      tree: async () => ({ folders: [], items: [] }),
    } as unknown as LibraryClient;
    const artifacts = {
      publishHtml: async (input: { title: string; pageId?: string }) => {
        published.push(input);
        return { pageId: input.pageId, versionId: "v2", versionNumber: 2, name: input.title, access: "workspace", links: { review: "https://pages.example/r/art_1" } };
      },
    } as unknown as ArtifactServerClient;
    const server = createServer({ client: artifacts, library: lib });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    const client = new Client({ name: "test", version: "0" }, { capabilities: { elicitation: { form: {} } } });
    const asked: string[] = [];
    client.setRequestHandler("elicitation/create", async (req: { params: { message: string } }) => {
      asked.push(req.params.message);
      return { action: "accept", content: { choice: "keep" } };
    });
    await client.connect(b);
    const r = (await client.callTool({ name: "publish_page", arguments: { title: "Note", html: "<h1>v2</h1>", page_id: "art_1", checks: [] } })) as { content: { text: string }[]; isError?: boolean };
    expect(asked).toEqual([]);
    expect(r.isError).toBeFalsy();
    expect(r.content[0]!.text).toContain("Proposed the change");
    expect(published).toHaveLength(0);
  });
});
