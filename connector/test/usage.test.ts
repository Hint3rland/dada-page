import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import type { McpServer } from "@modelcontextprotocol/server";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { ArtifactServerClient } from "../src/artifact-server.js";
import { createServer } from "../src/server.js";
import { loadGuides } from "../src/skills.js";
import { isGuidedRefusal, UsageMeter } from "../src/usage.js";

const SKILLS = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "skills");

async function connect(server: McpServer) {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(b);
  return client;
}

describe("usage counts", () => {
  it("counts each tool call with its app, success and time, never the arguments", async () => {
    const sent: { url: string; body: string; secret: string | null }[] = [];
    const fakeFetch = (async (url: string, init: RequestInit) => {
      sent.push({ url, body: String(init.body), secret: new Headers(init.headers).get("x-dada-internal-secret") });
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    const meter = new UsageMeter({ url: "http://core:4000/id", secret: "s3cret" }, fakeFetch);
    const guides = await loadGuides(SKILLS);
    const server = createServer({ client: {} as ArtifactServerClient, guides, usage: { meter, client: "Claude" } });
    server.registerTool("broken_tool", { description: "fails", inputSchema: z.object({ title: z.string() }) }, async () => {
      throw new Error("nope");
    });
    server.registerTool("guarded_tool", { description: "asks for the rules first", inputSchema: z.object({}) }, async () => ({
      isError: true,
      content: [{ type: "text" as const, text: "Dada Doc could not do this: Not published: answer each rule first, in checks (ok, fixed, na with a note, blocked with a note)." }],
    }));
    const client = await connect(server);

    await client.callTool({ name: "read_guide", arguments: { name: "dada-web" } });
    await client.callTool({ name: "read_guide", arguments: { name: "dada-deck" } });
    await client.callTool({ name: "broken_tool", arguments: { title: "secret-project-name" } });
    await client.callTool({ name: "guarded_tool", arguments: {} });

    const rows = meter.pending();
    expect(rows).toHaveLength(3);
    expect(rows.find((r) => r.tool === "read_guide")).toMatchObject({ client: "Claude", calls: 2, errors: 0, refused: 0 });
    expect(rows.find((r) => r.tool === "broken_tool")).toMatchObject({ calls: 1, errors: 1, refused: 0 });
    // A guided refusal is counted, but not as an error.
    expect(rows.find((r) => r.tool === "guarded_tool")).toMatchObject({ calls: 1, errors: 0, refused: 1 });

    await meter.flush();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe("http://core:4000/id/internal/usage");
    expect(sent[0]!.secret).toBe("s3cret");
    expect(sent[0]!.body).not.toContain("secret-project-name");
    expect(meter.pending()).toHaveLength(0);
  });

  it("keeps the counts when core cannot be reached", async () => {
    const meter = new UsageMeter({ url: "http://core:4000/id", secret: "s" }, (async () => {
      throw new Error("down");
    }) as unknown as typeof fetch);
    meter.record("list_pages", "ChatGPT", true, 12);
    await meter.flush();
    meter.record("list_pages", "ChatGPT", true, 8);
    expect(meter.pending()).toEqual([{ tool: "list_pages", client: "ChatGPT", calls: 2, errors: 0, refused: 0, ms_total: 20 }]);
  });

  it("tells guided refusals from real errors", () => {
    const err = (text: string) => ({ isError: true, content: [{ type: "text", text }] });
    expect(isGuidedRefusal(err('Not published: "Brief" already exists in Aube (page_id art_1). To change it…'))).toBe(true);
    expect(isGuidedRefusal(err("Publish: a rule blocks, so a person must decide."))).toBe(true);
    expect(isGuidedRefusal(err("Publish: Camille said not to go on."))).toBe(true);
    expect(isGuidedRefusal(err("Dada Doc could not do this: HTTP 500"))).toBe(false);
    expect(isGuidedRefusal(err("Could not publish: 401 artifact_create_upload"))).toBe(false);
    expect(isGuidedRefusal({ content: [{ type: "text", text: "answer each rule first" }] })).toBe(false);
  });
});

describe("one connector per organisation", () => {
  it("tells the agent which organisation it is in, and how to choose", async () => {
    const guides = await loadGuides(SKILLS);
    const client = await connect(createServer({ client: {} as ArtifactServerClient, guides, organisation: { name: "Studio Nord", url: "https://studio-nord.example.com" } }));
    expect(client.getServerVersion()?.name).toBe("Dada Page · Studio Nord");
    const text = client.getInstructions() ?? "";
    expect(text).toContain('organisation "Studio Nord" (https://studio-nord.example.com)');
    expect(text).toContain("ask which organisation");
  });
});
