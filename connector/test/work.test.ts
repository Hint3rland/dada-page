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

describe("tasks and proposals tools", () => {
  it("says which tasks are for this agent, and gives a new task to someone by name", async () => {
    const sent: unknown[] = [];
    const base = { status: "todo", status_label: "À faire", holder: null, waits_for: [], link: "" };
    const lib = {
      link: (p: string) => p,
      core: async (method: string, path: string, body?: unknown) => {
        if (path === "/projects") return { projects: [{ id: "fld_1", name: "Aube", open_tasks: 2, open_proposals: 0, link: "" }] };
        if (path === "/projects/fld_1/tasks" && method === "GET")
          return {
            you: { id: "agt_1", name: "Claude · pour Camille", owner: "usr_c" },
            team: [{ id: "usr_c", name: "Camille", kind: "person" }, { id: "usr_e", name: "Nora", kind: "person" }, { id: "agt_1", name: "Claude · pour Camille", kind: "agent" }],
            tasks: [
              { ...base, id: "t1", title: "Relire", assignee: { id: "usr_c", name: "Camille" } },
              { ...base, id: "t2", title: "Monter", assignee: { id: "usr_e", name: "Nora" } },
            ],
          };
        if (path === "/projects/fld_1/tasks") {
          sent.push(body);
          return { existed: false, task: { ...base, id: "t3", title: "Photos", assignee: { id: "usr_e", name: "Nora" } } };
        }
        throw new Error(`unexpected ${method} ${path}`);
      },
    } as unknown as LibraryClient;
    const c = await connect(createServer({ client: {} as ArtifactServerClient, library: lib }));
    const list = text(await c.callTool({ name: "list_tasks", arguments: { project: "Aube" } }));
    expect(list).toContain('"Relire" [task_id t1] · for you');
    expect(list).toContain('"Monter" [task_id t2] · for Nora');
    expect(text(await c.callTool({ name: "create_task", arguments: { project: "Aube", title: "Photos", for: "nora" } }))).toContain("for Nora");
    expect(sent[0]).toMatchObject({ title: "Photos", assignee: "usr_e" });
    const nobody = await c.callTool({ name: "create_task", arguments: { project: "Aube", title: "X", for: "Zoé" } });
    expect(text(nobody)).toContain('No one called "Zoé"');
  });

  it("says who opened a page, or the pages of a project, from outside the team", async () => {
    const asked: string[] = [];
    const opening = { name: "Sam Okafor", email: "sam@client.test", via: "account", version: null, at: "2026-12-28T10:26:00.000Z" };
    const lib = {
      link: (p: string) => `https://pages.example.com${p}`,
      core: async (_method: string, path: string) => {
        if (path === "/projects") return { projects: [{ id: "fld_1", name: "Aube", open_tasks: 0, open_proposals: 0, link: "" }] };
        asked.push(path);
        return {
          days: 7,
          counted_since: "2026-12-20T08:00:00.000Z",
          pages: path.includes("ref=")
            ? [{ ref: "sh_1", kind: "sheet", title: "Devis", link: "/id/sheet/sh_1", count: 25, openings: [opening, { ...opening, name: "With the public link", email: null, via: "public", version: 3 }] }]
            : [],
        };
      },
    } as unknown as LibraryClient;
    const c = await connect(createServer({ client: {} as ArtifactServerClient, library: lib }));
    const one = await c.callTool({ name: "list_openings", arguments: { page_id: "sh_1", days: 7 } });
    expect(text(one)).toContain('"Devis" [page_id sh_1]: 25 opening(s)\n  - Sam Okafor (sam@client.test), 2026-12-28T10:26:00.000Z\n  - With the public link, 2026-12-28T10:26:00.000Z, version 3\n  - and 23 earlier');
    expect(one.structuredContent).toMatchObject({ days: 7, counted_since: "2026-12-20T08:00:00.000Z", pages: [{ page_id: "sh_1", name: "Devis", count: 25, link: "https://pages.example.com/id/sheet/sh_1" }] });
    expect(text(await c.callTool({ name: "list_openings", arguments: { project: "aube" } }))).toBe("No opening in the last 12 months.\nVisits of the team and of agents are not counted. Openings are counted since 2026-12-20: nothing is known before.");
    expect(asked).toEqual(["/openings?ref=sh_1&days=7", "/openings?project=fld_1"]);
    expect(text(await c.callTool({ name: "list_openings", arguments: {} }))).toContain("Give page_id or project.");
  });

  it("says under the board what the project lacks, and details it with check_project", async () => {
    const readiness = {
      ready: false,
      ok: 6,
      total: 8,
      summary: "Prêt à reprendre : 6 sur 8.",
      checks: [
        { id: "tabs", state: "todo", label: "Pages reliées en onglets", fix_by: "agent", things: [{ title: "Scène 1", link: "/id/library/f/fld_s1" }] },
        { id: "theme", state: "warn", label: "Thème", fix_by: "person", things: [] },
        { id: "skill", state: "ok", label: "Méthode du projet", fix_by: "agent", things: [] },
      ],
      for_agent: 'Project "Aube" ready to hand over: 6 of 8 checks pass.\n- [missing · you can fix it] Pages reliées en onglets: make_set',
      link: "https://dada.example/id/projects/fld_1/readiness",
    };
    const lib = {
      link: (p: string) => p,
      core: async (_method: string, path: string) => {
        if (path === "/projects") return { projects: [{ id: "fld_1", name: "Aube", open_tasks: 0, open_proposals: 0, link: "" }] };
        if (path === "/projects/fld_1/tasks") return { tasks: [] };
        if (path === "/projects/fld_1/readiness") return readiness;
        throw new Error(`unexpected ${path}`);
      },
    } as unknown as LibraryClient;
    const c = await connect(createServer({ client: {} as ArtifactServerClient, library: lib }));
    const list = text(await c.callTool({ name: "list_tasks", arguments: { project: "Aube" } }));
    expect(list).toContain("Ready to hand over: 6 of 8. To look at: pages reliées en onglets, thème. Call check_project");
    const check = await c.callTool({ name: "check_project", arguments: { project: "aube" } });
    expect(text(check)).toContain("make_set");
    expect((check as { structuredContent: { ready: boolean } }).structuredContent.ready).toBe(false);
  });

  it("takes a task, and publishes a proposal only once a person confirmed it", async () => {
    const calls: string[] = [];
    let status = "open";
    const published: { pageId?: string; html: string }[] = [];
    const task = { id: "tsk_1", title: "Réécrire la note", status: "doing", status_label: "En cours", holder: { id: "agt_1", name: "Claude · pour Camille" }, waits_for: [], link: "/id/tasks/tsk_1" };
    const lib = {
      link: (p: string) => `https://dada.example${p}`,
      core: async (method: string, path: string) => {
        calls.push(`${method} ${path}`);
        if (path === "/projects") return { projects: [{ id: "fld_1", name: "Nuit Blanche", open_tasks: 1, open_proposals: 0, link: "/id/projects/fld_1" }] };
        if (path === "/projects/fld_1/tasks") return { tasks: [task] };
        if (path === "/tasks/tsk_1/claim") return { task };
        if (path === "/proposals/prp_1" && method === "GET")
          return {
            proposal: { id: "prp_1", kind: "page", ref: "art_1", title: "Note", status, status_label: status === "open" ? "À confirmer" : "Confirmée", decided_by: "Nora", link: "/id/proposals/prp_1" },
            content: "<h1>v2</h1>",
          };
        if (path === "/proposals/prp_1/pushed") return {};
        throw new Error(`unexpected ${method} ${path}`);
      },
    } as unknown as LibraryClient;
    const artifacts = {
      publishHtml: async (input: { title: string; html: string; pageId?: string }) => {
        published.push(input);
        return { pageId: input.pageId, versionId: "v2", versionNumber: 2, name: input.title, access: "workspace", links: { review: "https://pages.example/r/art_1" } };
      },
    } as unknown as ArtifactServerClient;
    const c = await connect(createServer({ client: artifacts, library: lib }));
    expect(c.getInstructions()).toContain("take_task");

    expect(text(await c.callTool({ name: "list_tasks", arguments: { project: "nuit blanche" } }))).toContain('"Réécrire la note" [task_id tsk_1] · held by Claude · pour Camille');
    expect(text(await c.callTool({ name: "take_task", arguments: { task_id: "tsk_1" } }))).toContain("You hold this task now");

    const early = await c.callTool({ name: "push_proposal", arguments: { proposal_id: "prp_1" } });
    expect(early.isError).toBe(true);
    expect(text(early)).toContain("https://dada.example/id/proposals/prp_1");
    expect(published).toHaveLength(0);

    status = "confirmed";
    expect(text(await c.callTool({ name: "push_proposal", arguments: { proposal_id: "prp_1" } }))).toContain("confirmed by Nora");
    expect(published[0]).toMatchObject({ pageId: "art_1", html: "<h1>v2</h1>" });
    expect(calls).toContain("POST /proposals/prp_1/pushed");
  });
});
