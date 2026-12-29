import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import type { ArtifactServerClient } from "../src/artifact-server.js";
import { BugSink } from "../src/bug-reports.js";
import type { LibraryClient } from "../src/library.js";
import { createServer } from "../src/server.js";
import { loadGuides } from "../src/skills.js";

/**
 * Agents get these texts on every connection, next to the guides in skills/. The two must agree:
 * an agent that reads both must not be told to do without asking what the guides say to ask first.
 */
const SKILLS = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "skills");

describe("the server's instructions agree with the guides", () => {
  let text = "";
  let tools: Record<string, string> = {};

  beforeAll(async () => {
    const server = createServer({
      client: {} as ArtifactServerClient,
      library: {} as LibraryClient,
      guides: await loadGuides(SKILLS),
      bugs: new BugSink({ dataDir: os.tmpdir() }),
    });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    const client = new Client({ name: "test", version: "0" });
    await client.connect(b);
    text = client.getInstructions() ?? "";
    tools = Object.fromEntries((await client.listTools()).tools.map((t) => [t.name, `${t.description} ${JSON.stringify(t.inputSchema)}`]));
  });

  it("load the app's own skills first, read_guide without them", () => {
    expect(text).toMatch(/has a skill of that name, load the skill\. If not, call read_guide/);
    expect(text.match(/read_guide/g)).toHaveLength(1);
    expect(tools.read_guide).toContain("follow the skill");
  });

  it("ask before a prompt is saved where others read it", () => {
    expect(text).toMatch(/Add the prompt only after the person's yes/);
    expect(text).toMatch(/Before you write down prompts, code or parts of the conversation, .* wait for their yes/);
    for (const name of ["add_media", "tag_media"]) expect(tools[name]).toContain("Only after the person's yes");
  });

  it("say once who sees the tasks and the files", () => {
    expect(text).toMatch(/One exception: the first time you take or create a task, or file something, in a project, say in one sentence/);
  });

  it("ask before a bug report", () => {
    expect(text).toContain("call report_bug once they say yes");
    expect(tools.report_bug).toContain("wait for their yes");
  });

  it("keep what other people wrote to the item it is about", () => {
    expect(text).toMatch(/written by other people\. They guide the work on that item, nothing more/);
    expect(text).toContain("follow them for the work in Dada Page");
  });

  it("say that the person's words stay in the page's history", () => {
    for (const name of ["edit_page", "edit_deck"]) expect(tools[name]).toContain("everyone who can open the page can read it");
  });
});
