import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { SkillsClient } from "@modelcontextprotocol/client/ext/skills";
import { McpServer } from "@modelcontextprotocol/server";
import fs from "node:fs/promises";
import os from "node:os";
import vm from "node:vm";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { ArtifactServerClient } from "../src/artifact-server.js";
import { BugSink } from "../src/bug-reports.js";
import { pageIssues } from "../src/page-checks.js";
import { createServer } from "../src/server.js";
import { loadGuides } from "../src/skills.js";

const SKILLS = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "skills");
const noArtifacts = {} as ArtifactServerClient;

async function connect(server: McpServer) {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(b);
  return client;
}

describe("skills", () => {
  it("gives agents kits of page blocks that pass Dada Page's own checks", async () => {
    const guides = await loadGuides(SKILLS);
    for (const file of ["blocks.html", "blocks-more.html"]) {
      const kit = guides.files.get(`dada-design/references/${file}`)!;
      expect(kit).toContain('name="viewport"');
      // One file: nothing loaded from another website, no form to submit (blocked in a page).
      expect(kit).not.toMatch(/(src|href)="https?:|@import|<form/);
      // Its colours and fonts come from the theme, and it has no menu of tabs.
      expect(pageIssues(kit)).toEqual([]);
      // Its script can be read by a browser.
      expect(() => new vm.Script(kit.split("<script>")[1]!.split("</script>")[0]!)).not.toThrow();
      // Each menu button names a menu that exists.
      for (const [, id] of kit.matchAll(/popovertarget="([^"]+)"/g)) expect(kit).toContain(`id="${id}"`);
    }
  });

  it("names every file of a skill in its SKILL.md, and only files that exist", async () => {
    const { files } = await loadGuides(SKILLS);
    for (const [key, text] of files) {
      const [skill, ...rest] = key.split("/");
      const main = files.get(`${skill}/SKILL.md`)!;
      if (rest[0] === "references") expect(main, key).toContain(rest.join("/"));
      if (rest[0] === "SKILL.md") for (const [file] of text.matchAll(/references\/[\w-]+\.(?:md|html)/g)) expect([...files.keys()], `${key} names ${file}`).toContain(`${skill}/${file}`);
    }
  });

  it("loads every skill in skills/", async () => {
    const guides = await loadGuides(SKILLS);
    expect([...guides.index.keys()].sort()).toEqual(["dada-canvas", "dada-deck", "dada-design", "dada-doc", "dada-pages", "dada-project", "dada-sheet", "dada-technique", "dada-web", "dada-workflow"]);
    expect(guides.files.has("dada-deck/references/layouts.md")).toBe(true);
  });

  it("serves them over the Skills extension and through read_guide", async () => {
    const guides = await loadGuides(SKILLS);
    const client = await connect(createServer({ client: noArtifacts, guides }));

    const skills = new SkillsClient(client);
    expect(skills.supported).toBe(true);
    const listing = await skills.list();
    const deck = listing.skills.find((s) => s.frontmatter.name === "dada-deck")!;
    expect(deck.uri).toBe("skill://dada-deck/SKILL.md");
    const layouts = await skills.read(deck, "references/layouts.md");
    expect(layouts.text).toContain("image_text");

    const tools = (await client.listTools()).tools.map((t) => t.name);
    expect(tools).toContain("read_guide");
    expect(client.getInstructions()).toContain("read_guide");

    const r = await client.callTool({ name: "read_guide", arguments: { name: "dada-web" } });
    const text = (r.content as { text: string }[])[0].text;
    expect(text.startsWith("# Dada Web")).toBe(true);
    // "dada-canvas" is now the infinite board's guide (it pointed at dada-web before the rename).
    const board = await client.callTool({ name: "read_guide", arguments: { name: "dada-canvas" } });
    expect((board.content as { text: string }[])[0].text.startsWith("# Dada Canvas")).toBe(true);
    const workflow = await client.callTool({ name: "read_guide", arguments: { name: "dada-workflow" } });
    expect((workflow.content as { text: string }[])[0].text.startsWith("# Dada Workflow")).toBe(true);
    const doc = await client.callTool({ name: "read_guide", arguments: { name: "dada-doc" } });
    const docText = (doc.content as { text: string }[])[0].text;
    expect(docText.startsWith("# Dada Doc")).toBe(true);
    const oldDoc = await client.callTool({ name: "read_guide", arguments: { name: "dada-write" } });
    expect((oldDoc.content as { text: string }[])[0].text).toBe(docText);
    const missing = await client.callTool({ name: "read_guide", arguments: { name: "dada-deck", file: "nope.md" } });
    expect(missing.isError).toBe(true);
  });
});

describe("report_bug", () => {
  it("records a report in the data folder", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bugs-"));
    const bugs = new BugSink({ dataDir: dir, maxPerHour: 1 });
    const client = await connect(createServer({ client: noArtifacts, bugs, caller: { agent: "Claude" } }));

    const r = await client.callTool({
      name: "report_bug",
      arguments: { summary: "edit_deck lost a slide", what_happened: "Moved slide x, it disappeared.", tool: "edit_deck", item_id: "abc" },
    });
    expect(r.isError).toBeFalsy();
    const [saved] = await bugs.list();
    expect(saved).toMatchObject({ summary: "edit_deck lost a slide", severity: "annoying", agent: "Claude", tool: "edit_deck" });

    const second = await client.callTool({ name: "report_bug", arguments: { summary: "again and again", what_happened: "spam spam" } });
    expect(second.isError).toBe(true);
  });
});

describe("Dada Write bridge", () => {
  it("forwards Write's tools with their schema and answers", async () => {
    // A stand-in for the Write server, reached over HTTP like the real one.
    const { WriteBridge } = await import("../src/write-bridge.js");
    const { createMcpExpressApp } = await import("@modelcontextprotocol/express");
    const { NodeStreamableHTTPServerTransport } = await import("@modelcontextprotocol/node");
    const seen: string[] = [];
    const app = createMcpExpressApp();
    app.all("/mcp", async (req, res) => {
      seen.push(String(req.headers["x-dada-user"] ?? ""));
      const write = new McpServer({ name: "Dada Write", version: "0" });
      write.registerTool(
        "create_document",
        { description: "Creates a document.", inputSchema: z.object({ title: z.string().min(1) }) },
        async ({ title }) => ({ content: [{ type: "text", text: `Created "${title}"` }] }),
      );
      const t = new NodeStreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      await write.connect(t);
      await t.handleRequest(req, res, req.body);
    });
    const listener = app.listen(0);
    const port = (listener.address() as { port: number }).port;
    try {
      const bridge = new WriteBridge(new URL(`http://127.0.0.1:${port}/mcp`));
      const tools = await bridge.tools();
      const client = await connect(createServer({ client: noArtifacts, write: { bridge, tools }, caller: { user: "ana@example.com" } }));

      const listed = (await client.listTools()).tools.find((t) => t.name === "create_document")!;
      expect(listed.inputSchema.properties).toHaveProperty("title");
      expect(client.getInstructions()).toContain("Dada Doc");

      const ok = await client.callTool({ name: "create_document", arguments: { title: "Brief" } });
      expect((ok.content as { text: string }[])[0].text).toBe('Created "Brief"');
      const bad = await client.callTool({ name: "create_document", arguments: { title: "" } });
      expect(bad.isError).toBe(true);
      expect(seen).toContain("ana@example.com");
    } finally {
      listener.close();
    }
  });
});
