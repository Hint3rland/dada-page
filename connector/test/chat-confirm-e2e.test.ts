import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { describe, expect, it } from "vitest";
import type { ArtifactServerClient } from "../src/artifact-server.js";
import type { LibraryClient } from "../src/library.js";
import { createServer } from "../src/server.js";

/** The connector as main.ts serves it (createMcpHandler: 2026-07-28, and 2025 for older clients), with a fake core. */
function connector() {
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
  const handler = createMcpHandler(() => createServer({ client: artifacts, library: lib }));
  const fetchLike = (url: string | URL, init?: RequestInit) => handler.fetch(new Request(url, init));
  return { published, transport: () => new StreamableHTTPClientTransport(new URL("http://connector.test/mcp"), { fetch: fetchLike }) };
}

async function agent(c: ReturnType<typeof connector>, mode: "auto" | "legacy", answer: string) {
  const client = new Client({ name: "test", version: "0" }, { capabilities: { elicitation: { form: {} } }, versionNegotiation: { mode } });
  const asked: string[] = [];
  client.setRequestHandler("elicitation/create", async (req: { params: { message: string } }) => {
    asked.push(req.params.message);
    return { action: "accept", content: { choice: answer } };
  });
  await client.connect(c.transport());
  return { client, asked };
}
const call = (client: Client) =>
  client.callTool({ name: "publish_page", arguments: { title: "Note", html: "<h1>v2</h1>", page_id: "art_1", checks: [] } }) as Promise<{ content: { text: string }[]; isError?: boolean }>;

describe("the connector over HTTP, with a real MCP client", () => {
  it("speaks 2026-07-28: an app without cards asks the person, and publishes on yes", async () => {
    const c = connector();
    const { client, asked } = await agent(c, "auto", "keep");
    expect(client.getNegotiatedProtocolVersion()).toBe("2026-07-28");
    const r = await call(client);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain("Publier maintenant ?");
    expect(r.content[0]!.text).toContain("published it from the chat");
    expect(c.published).toHaveLength(1);
  });

  it("leaves it waiting when the person says later", async () => {
    const c = connector();
    const { client, asked } = await agent(c, "auto", "later");
    const r = await call(client);
    expect(asked).toHaveLength(1);
    expect(r.content[0]!.text).toContain("It is not published yet");
    expect(c.published).toHaveLength(0);
  });

  it("still serves 2025 clients: no question, the link stays", async () => {
    const c = connector();
    const { client, asked } = await agent(c, "legacy", "keep");
    expect(client.getNegotiatedProtocolVersion()).toBe("2025-11-25");
    expect((await client.listTools()).tools.some((t) => t.name === "publish_page")).toBe(true);
    const r = await call(client);
    expect(asked).toEqual([]);
    expect(r.content[0]!.text).toContain("Proposed the change");
    expect(c.published).toHaveLength(0);
  });
});
