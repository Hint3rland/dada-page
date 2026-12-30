import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import type { McpServer } from "@modelcontextprotocol/server";
import { describe, expect, it } from "vitest";
import type { ArtifactServerClient } from "../src/artifact-server.js";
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

describe("shared skills tools", () => {
  const sent: { path: string; body: unknown }[] = [];
  const lib = {
    link: (p: string) => `https://dada.example${p}`,
    core: async (method: string, path: string, body?: unknown) => {
      if (path === "/projects") return { projects: [{ id: "fld_1", name: "Aube", open_tasks: 0, open_proposals: 0, link: "" }] };
      if (path === "/skills?project=fld_1")
        return {
          team: { scope: "team", name: "equipe", description: "x", content: "---\nname: equipe\ndescription: x\n---\n# Façon de travailler\n- Une tâche à la fois.\n", version: 2, updated_at: null, updated_by: "Camille", history_link: "" },
          project: { id: "fld_1", name: "Aube", skill: null },
          open_proposals: [],
          refused: [{ id: "prp_1", summary: "Tout en anglais", scope: "fld_1", created_at: "", link: "/id/proposals/prp_1" }],
          starter: "---\nname: aube\ndescription: Règles du projet Aube.\n---\n",
        };
      if (path === "/proposals" && method === "POST") {
        sent.push({ path, body });
        return { revised: false, proposal: { id: "prp_2", title: "Instructions · Aube", link: "/id/proposals/prp_2" } };
      }
      throw new Error(`unexpected ${method} ${path}`);
    },
  } as unknown as LibraryClient;

  it("reads the team's and the project's skills, and says when to offer one", async () => {
    const c = await connect(createServer({ client: {} as ArtifactServerClient, library: lib }));
    const out = text(await c.callTool({ name: "read_skills", arguments: { project: "aube" } }));
    expect(out).toContain("Une tâche à la fois.");
    expect(out).toContain("This project has no instructions yet. Offer the person, once");
    expect(out).toContain('do not propose again: "Tout en anglais"');
  });

  it("proposes a whole SKILL.md for a project, and refuses one without front matter", async () => {
    const c = await connect(createServer({ client: {} as ArtifactServerClient, library: lib }));
    const bad = await c.callTool({ name: "propose_skill", arguments: { scope: "Aube", content: "- Court.", summary: "x" } });
    expect(text(bad)).toContain("front matter");
    const good = text(
      await c.callTool({ name: "propose_skill", arguments: { scope: "Aube", content: "---\nname: aube\ndescription: Règles.\n---\n# Aube\n- Court.\n", summary: "Camille veut des phrases courtes." } }),
    );
    expect(good).toContain("https://dada.example/id/proposals/prp_2");
    expect(sent[0]!.body).toMatchObject({ kind: "skill", ref: "fld_1", summary: "Camille veut des phrases courtes." });
  });
});
