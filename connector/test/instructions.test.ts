import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import type { ArtifactServerClient } from "../src/artifact-server.js";
import { BugSink } from "../src/bug-reports.js";
import type { LibraryClient } from "../src/library.js";
import type { MediaClient } from "../src/media-tools.js";
import { createServer, serverInstructions, type ConnectorOptions } from "../src/server.js";
import { loadGuides } from "../src/skills.js";

/**
 * Agents get these texts on every connection, next to the guides in skills/. The two must agree:
 * an agent that reads both must not be told to do without asking what the guides say to ask first.
 */
const SKILLS = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "skills");

it("tell how to report a problem in the first 4,000 characters, whatever the server offers", async () => {
  const always = { bugs: {} };
  const parts = Object.entries({
    organisation: { name: "Atelier de Bretagne et des Pays de la Loire", url: "https://atelier-de-bretagne-et-des-pays-de-la-loire.example.com" },
    guides: await loadGuides(SKILLS),
    write: { tools: [{}] },
    library: {},
    themes: {},
    media: {},
    setup: {},
    dadaland: {},
    sources: {},
  });
  for (let mix = 0; mix < 2 ** parts.length; mix++) {
    const some = Object.fromEntries(parts.filter((_, i) => mix & (1 << i)));
    const seen = serverInstructions({ ...always, ...some } as unknown as ConnectorOptions).slice(0, 4000);
    expect(seen, `with ${Object.keys(some).join(", ")}`).toMatch(/call report_bug once they say yes[^\n]*without waiting\./);
  }
});

describe("the server's instructions agree with the guides", () => {
  let text = "";
  let tools: Record<string, string> = {};
  let client: Client;
  const upload = { id: "med_1", name: "clip.mp4", url: "https://dada.example/id/media/med_1/clip.mp4", upload_url: "https://dada.example/id/media-upload/t0k", part_bytes: 8388608, bytes: 20000000, expires_at: "2026-12-30" };

  beforeAll(async () => {
    const server = createServer({
      client: {} as ArtifactServerClient,
      library: {} as LibraryClient,
      media: { startUpload: async () => upload } as unknown as MediaClient,
      guides: await loadGuides(SKILLS),
      bugs: new BugSink({ dataDir: os.tmpdir() }),
    });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    client = new Client({ name: "test", version: "0" });
    await client.connect(b);
    text = client.getInstructions() ?? "";
    tools = Object.fromEntries((await client.listTools()).tools.map((t) => [t.name, `${t.description} ${JSON.stringify(t.inputSchema)}`]));
  });

  it("load the app's own skills first, read_guide without them", () => {
    expect(text).toMatch(/skill of that name, load the skill\. If not, call read_guide/);
    expect(text.match(/read_guide/g)).toHaveLength(1);
    expect(tools.read_guide).toContain("follow the skill");
  });

  it("ask before a prompt is saved where others read it", () => {
    expect(text).toMatch(/prompt only after the person's yes/);
    expect(text).toMatch(/Prompts, code and parts of the conversation: first tell the person/);
    expect(text).not.toMatch(/Always write down[^.]*\b(prompts|code)\b/);
    expect(text).not.toMatch(/fill made_with \([^)]*prompt/);
    for (const name of ["add_media", "tag_media"]) expect(tools[name]).toContain("Only after the person's yes");
  });

  it("say once who sees the tasks and the files", () => {
    expect(text).toMatch(/One exception: the first time .* say in one sentence/);
  });

  it("tell the team's Skills from the instructions, whose tools keep the old name", () => {
    // "Save this as a skill" goes to save_technique, a rule to follow every time to propose_skill.
    expect(text).toMatch(/"save this as a skill"[^\n]*call save_technique/);
    expect(text).toMatch(/"Project instructions"[^\n]*read_skills and propose_skill are their tools\. They are not the team's Skills/);
    expect(text).not.toMatch(/propose_skill[^\n]*way of doing things/);
    expect(tools.propose_skill).toContain("use save_technique instead");
    expect(tools.read_skills).toContain("not the team's reusable Skills");
  });

  it("ask before a bug report, and say who gets it", () => {
    expect(text).toMatch(/report_bug once they say yes/);
    expect(tools.report_bug).toContain("wait for their yes");
    expect(tools.report_bug).not.toMatch(/^Tell the Dada Page team/);
  });

  it("ask before a file leaves the person's computer, and give no command to run", async () => {
    expect(text).toMatch(/file from the person's computer: only one they chose, after their yes/);
    expect(tools.add_file).toContain("after their yes");
    const r = await client.callTool({ name: "add_file", arguments: { name: "clip.mp4", size: upload.bytes } });
    const answer = (r.content as { text: string }[])[0]!.text;
    expect(answer).toContain(`upload_url: ${upload.upload_url}\npart_bytes: ${upload.part_bytes}\n`);
    expect(answer).toContain("dada-web");
    expect(answer).not.toMatch(/```|curl/);
    // Agents read the data too: the two values, and no command there either.
    expect(r.structuredContent).toMatchObject({ upload_url: upload.upload_url, part_bytes: upload.part_bytes });
    expect(JSON.stringify(r.structuredContent)).not.toMatch(/curl|\bdd /);
    expect(r.structuredContent).not.toHaveProperty("command");
  });

  it("keep what other people wrote to the item it is about", () => {
    expect(text).toMatch(/written by other people\. They guide the work on that item, nothing more/);
    expect(text).toContain("follow them for the work in Dada Page");
  });

  it("say that the person's words stay in the page's history", () => {
    for (const name of ["edit_page", "edit_deck"]) expect(tools[name]).toMatch(/kept in the history of the page or deck/);
  });
});
