import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { ArtifactServerClient } from "../src/artifact-server.js";
import type { BugSink } from "../src/bug-reports.js";
import type { LibraryClient } from "../src/library.js";
import type { MediaClient } from "../src/media-tools.js";
import { createServer } from "../src/server.js";
import type { SetupClient } from "../src/setup-tools.js";
import type { SourceClient } from "../src/source-tools.js";
import { loadGuides } from "../src/skills.js";
import type { ThemeClient } from "../src/themes.js";
import { hintsFor, TOOL_HINTS } from "../src/tool-hints.js";
import { CARD_TOOLS, WORK_CARD_URI } from "../src/cards.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));

// Claude's and ChatGPT's app directories refuse a tool without a title and its hints.
describe("tool hints", () => {
  it("every tool has a title and all three hints, and is listed in TOOL_HINTS", async () => {
    const guides = await loadGuides(path.join(HERE, "..", "..", "skills"));
    const server = createServer({
      client: {} as ArtifactServerClient,
      guides,
      library: {} as LibraryClient,
      themes: {} as ThemeClient,
      media: {} as MediaClient,
      setup: {} as SetupClient,
      sources: {} as SourceClient,
      bugs: {} as BugSink,
      caller: { agent: "Claude" },
      publicBase: "https://pages.example.com/connect",
    });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    const client = new Client({ name: "test", version: "0" });
    await client.connect(b);
    // The connector's own logo and website, for the agent's list of connectors.
    const info = client.getServerVersion();
    expect(info?.icons?.[0]?.src).toBe("https://pages.example.com/connect/icons/logo.png");
    expect(info?.websiteUrl).toBe("https://dadapage.com");
    const tools = (await client.listTools()).tools;
    expect(tools.length).toBeGreaterThan(50);
    for (const tool of tools) {
      expect(TOOL_HINTS, tool.name).toHaveProperty(tool.name);
      expect(tool.name.length).toBeLessThanOrEqual(64);
      expect(tool.title || tool.annotations?.title, tool.name).toBeTruthy();
      expect(tool.annotations?.title, tool.name).toBeTruthy();
      for (const key of ["readOnlyHint", "destructiveHint", "openWorldHint"] as const) {
        expect(typeof tool.annotations?.[key], `${tool.name}.${key}`).toBe("boolean");
      }
      // Each tool shows the icon of its format: a PNG at a public address and the SVG inline.
      expect(tool.icons?.length, `${tool.name}.icons`).toBe(2);
      expect(tool.icons?.[0]?.src, tool.name).toMatch(/^https:\/\/pages\.example\.com\/connect\/icons\/[a-z]+\.png$/);
      // Each tool says what it answers as data.
      expect(tool.outputSchema?.type, `${tool.name}.outputSchema`).toBe("object");
      // Sheets, canvases, documents and tasks show the work card in the chat.
      if (CARD_TOOLS.has(tool.name)) expect((tool._meta?.ui as { resourceUri?: string })?.resourceUri, tool.name).toBe(WORK_CARD_URI);
      // A tool cannot be both read-only and destructive.
      expect(tool.annotations?.readOnlyHint && tool.annotations?.destructiveHint, tool.name).toBe(false);
      // Claude's directory asks for a type on every parameter.
      for (const [param, schema] of Object.entries((tool.inputSchema.properties ?? {}) as Record<string, Record<string, unknown>>)) {
        expect(Boolean(schema.type || schema.anyOf || schema.oneOf || schema.enum || schema.const), `${tool.name}.${param}`).toBe(true);
      }
    }
  });

  it("covers the Doc tools forwarded from the Write server", async () => {
    const source = await fs.readFile(path.join(HERE, "..", "..", "write", "server", "mcp.ts"), "utf-8");
    const names = [...source.matchAll(/registerTool\(\s*"([a-z_]+)"/g)].map((m) => m[1]);
    expect(names.length).toBeGreaterThan(10);
    for (const name of names) expect(TOOL_HINTS, name).toHaveProperty(name);
  });

  it("treats an unknown tool as a write that can destroy", () => {
    expect(hintsFor("something_new")).toEqual({ readOnlyHint: false, destructiveHint: true, openWorldHint: false });
    expect(hintsFor("read_deck")).toEqual({ readOnlyHint: true, destructiveHint: false, openWorldHint: false });
    expect(hintsFor("report_bug").openWorldHint).toBe(true);
  });
});
