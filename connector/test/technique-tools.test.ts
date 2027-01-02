import { readFileSync } from "node:fs";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import type { McpServer } from "@modelcontextprotocol/server";
import { beforeEach, describe, expect, it } from "vitest";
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
const data = (r: unknown) => (r as { structuredContent: Record<string, unknown> }).structuredContent;

const face = {
  id: "tec_1",
  title: "Animer un visage dessiné",
  summary: "Un dessin de face devient un film court.",
  result: "film",
  starts_from: "un dessin",
  tools: ["Blender"],
  ordinary_computer: true,
  uses: 3,
  rating: { average: 4.5, count: 2 },
  version: 2,
  created_by: { id: "usr_1", name: "Camille" },
  link: "/id/techniques/tec_1",
  gives: ["Un dessin de face"],
  choices: [{ name: "sujet", examples: ["un masque", "un robot"] }],
  steps: ["Découper les yeux.", "Animer sur 3 secondes."],
  watch: ["Le contour tremble : le lisser d'abord."],
  stack: { software: { need: "Un logiciel 3D", tested_with: "Blender 5.2, gratuit", note: null } },
  untried: null,
  prompt: "Un film de [sujet], fond uni.",
  tried_on: [{ subject: "Un masque", stars: 5, words: "Net du premier coup", by: "Sam" }],
  versions: [
    { version: 2, change: "Contour lissé avant.", by: "Camille", at: "2026-12-20T10:00:00.000Z" },
    { version: 1, change: null, by: "Camille", at: "2026-12-18T10:00:00.000Z" },
  ],
  can_change: true,
};
/** The same one, written in stages. */
const staged = {
  ...face,
  id: "tec_3",
  title: "Éclairer un objet",
  link: "/id/techniques/tec_3",
  steps: [],
  watch: [],
  prompt: null,
  time: "2 heures",
  gaps: [{ id: "gap_9", missing: "Le nom du logiciel", by: "Nora", solved: null }],
  stages: [
    {
      id: "st_1",
      title: "Poser la lumière",
      result: "Une image fixe",
      why: "Une seule lampe donne une ombre nette.",
      how: [{ name: "Lampe", value: "40 W" }],
      trap: null,
      approval: "La personne, sur l'image fixe",
      files: [
        { name: "lumiere.py", note: "Pose la lampe", url: "/id/media/med_1/lumiere.py", text: true },
        { name: "scene.zip", note: null, url: "/id/media/med_2/scene.zip", text: false },
      ],
      prompt: "A photo of [sujet]",
      accepted: { url: "/id/media/med_3/a.jpg", caption: "Une ombre", label: null },
      refused: { url: "/id/media/med_4/b.jpg", caption: null, label: "D'abord" },
      gaps: [
        { id: "gap_1", missing: "La taille de la lampe", by: "Sam", solved: null },
        { id: "gap_2", missing: "La distance", by: "Sam", solved: { version: 2 } },
      ],
    },
  ],
};
const poster = { ...face, id: "tec_2", title: "Animer une affiche", uses: 0, rating: null, link: "/id/techniques/tec_2" };

describe("techniques tools", () => {
  const sent: { method: string; path: string; body: unknown }[] = [];
  beforeEach(() => void sent.splice(0));
  const lib = {
    link: (p: string) => `https://dada.example${p}`,
    core: async (method: string, path: string, body?: unknown) => {
      sent.push({ method, path, body });
      if (path === "/projects") return { projects: [{ id: "fld_1", name: "Vitrines", open_tasks: 0, open_proposals: 0, link: "" }] };
      if (method === "GET" && path === "/techniques?q=rien") return { techniques: [] };
      if (path.startsWith("/techniques/tec_3/file")) return { file: path.endsWith("lumiere.py") ? { name: "lumiere.py", note: "Pose la lampe", url: "/id/media/med_1/lumiere.py", text: "POWER = 40" } : { name: "scene.zip", note: null, url: "/id/media/med_2/scene.zip", text: null } };
      if (path.startsWith("/techniques/tec_3")) return { technique: staged, advice: [] };
      if (method === "GET" && path.startsWith("/techniques/")) return { technique: face };
      if (method === "GET" && path.startsWith("/techniques")) return { techniques: [face, poster] };
      if (method === "POST" && path === "/techniques") return { technique: face, advice: ["There is no picture."] };
      if (method === "PATCH") return { technique: { ...face, version: 3 }, advice: [] };
      if (path.endsWith("/use") || path.endsWith("/rate")) return { technique: face };
      throw new Error(`unexpected ${method} ${path}`);
    },
  } as unknown as LibraryClient;
  const client = () => connect(createServer({ client: {} as ArtifactServerClient, library: lib }));

  it("lists what the team keeps, and reads one whole", async () => {
    const c = await client();
    const all = await c.callTool({ name: "list_techniques", arguments: {} });
    expect(text(all)).toContain('"Animer un visage dessiné" [tec_1]');
    expect(text(all)).toContain("used 3 times, 4.5 out of 5 from 2");
    expect((data(all).techniques as { link: string }[])[0]!.link).toBe("https://dada.example/id/techniques/tec_1");
    expect(text(await c.callTool({ name: "list_techniques", arguments: { query: "rien" } }))).toContain("No technique fits");

    const one = text(await c.callTool({ name: "list_techniques", arguments: { technique: "https://dada.example/id/techniques/tec_1", version: 1 } }));
    expect(sent.at(-1)).toMatchObject({ method: "GET", path: "/techniques/tec_1?version=1" });
    expect(one).toContain("Machine: not noted");
    expect(one).toContain("Contour lissé avant.");
    expect(sent.some((s) => s.method === "POST")).toBe(false);
  });

  it("takes one up by its name in another project, and counts the use", async () => {
    const c = await client();
    const out = text(await c.callTool({ name: "use_technique", arguments: { technique: "animer un visage dessine", project: "Vitrines" } }));
    expect(sent.at(-1)).toMatchObject({ method: "POST", path: "/techniques/tec_1/use", body: { project_id: "fld_1" } });
    expect(out).toContain("1. Découper les yeux.");
    expect(out).toContain("- sujet: un masque, un robot");
    expect(out).toContain("tested with Blender 5.2, gratuit");
    expect(out).toContain("Un film de [sujet], fond uni.");
    expect(out).toContain("rate_technique");
  });

  it("gives each stage whole, with links that open and what others were missing", async () => {
    const c = await client();
    const out = text(await c.callTool({ name: "use_technique", arguments: { technique: "tec_3" } }));
    for (const said of [
      "## How it is made, in 1 stage\n### 1. Poser la lumière [st_1]",
      "- Time: 2 heures",
      "Why: Une seule lampe",
      "- Lampe: 40 W",
      "The trap: not noted",
      "- La taille de la lampe (Sam's agent) [gap_1]",
      "- lumiere.py (Pose la lampe): https://dada.example/id/media/med_1/lumiere.py",
      "D'abord: https://dada.example/id/media/med_4/b.jpg",
      "Accepted: Une ombre https://dada.example/id/media/med_3/a.jpg",
      "Who says yes before the next stage: La personne",
      'technique "tec_3", file "lumiere.py"',
      "## Other agents were missing\n- Le nom du logiciel",
      "Go stage by stage",
    ])
      expect(out).toContain(said);
    // What a version already answers is not asked again, and there is no empty old list.
    expect(out).not.toContain("La distance");
    expect(out).not.toContain("## Steps");
    const script = await c.callTool({ name: "list_techniques", arguments: { technique: "tec_3", file: "lumiere.py" } });
    expect(sent.at(-1)).toMatchObject({ method: "GET", path: "/techniques/tec_3/file?name=lumiere.py" });
    expect(text(script)).toContain("POWER = 40");
    expect(text(await c.callTool({ name: "list_techniques", arguments: { technique: "tec_3", file: "scene.zip" } }))).toContain("Download it: https://dada.example/id/media/med_2/scene.zip");
  });

  it("sends the stages as they are, and the questions to answer come back whole", async () => {
    const c = await client();
    const stages = [{ id: "st_1", how: [{ name: "Lampe", value: "60 W" }], refused: null }];
    await c.callTool({ name: "save_technique", arguments: { technique: "tec_3", stages, solved: ["gap_1"], checked: true, share_files: true } });
    expect(sent.at(-1)).toEqual({ method: "PATCH", path: "/techniques/tec_3", body: { stages, solved: ["gap_1"], checked: true, share_files: true } });
    // « Nobody noted them » is an answer for the settings too, and null takes the general prompt out.
    const unknown = { stages: [{ id: "st_1", how: "not noted" }], prompt: null };
    expect((await c.callTool({ name: "save_technique", arguments: { technique: "tec_3", ...unknown } })).isError).toBeFalsy();
    expect(sent.at(-1)!.body).toEqual(unknown);
    await c.callTool({ name: "rate_technique", arguments: { technique: "tec_3", tried_on: "Une tasse", stuck: [{ stage: 1, missing: "La taille de la lampe" }] } });
    expect(sent.at(-1)).toEqual({ method: "POST", path: "/techniques/tec_3/rate", body: { subject: "Une tasse", stuck: [{ stage: 1, missing: "La taille de la lampe" }] } });
  });

  it("asks which one when a name fits several, and says when none does", async () => {
    const c = await client();
    const two = await c.callTool({ name: "use_technique", arguments: { technique: "animer" } });
    expect(two.isError).toBe(true);
    expect(text(two)).toContain('"Animer une affiche" [tec_2]');
    expect(text(await c.callTool({ name: "use_technique", arguments: { technique: "tricot" } }))).toContain("No technique called");
    expect(sent.some((s) => s.method === "POST")).toBe(false);
  });

  it("saves a new one, tells what would make it better, and changes one that exists", async () => {
    const c = await client();
    const thin = await c.callTool({ name: "save_technique", arguments: { title: "Sans résumé" } });
    expect(text(thin)).toContain("needs a title, a summary and a result");
    const made = await c.callTool({
      name: "save_technique",
      arguments: { title: face.title, summary: face.summary, result: "film", choices: [{ name: "sujet", examples: ["un masque"] }], stack: { ai: { need: "Aucune" } }, project: "Vitrines" },
    });
    expect(sent.at(-1)).toMatchObject({ method: "POST", path: "/techniques", body: { title: face.title, project_id: "fld_1", stack: { ai: { need: "Aucune" } } } });
    expect(text(made)).toContain("There is no picture.");
    expect(data(made)).toMatchObject({ technique_id: "tec_1", link: "https://dada.example/id/techniques/tec_1" });

    const changed = await c.callTool({ name: "save_technique", arguments: { technique: "tec_1", watch: ["Lisser le contour."], change: "Plus net." } });
    expect(sent.at(-1)).toEqual({ method: "PATCH", path: "/techniques/tec_1", body: { watch: ["Lisser le contour."], change: "Plus net." } });
    expect(text(changed)).toContain("version 3");
  });

  it("asks before a prompt is saved: the server, the tool and the guide say the same", async () => {
    const c = await client();
    const tool = (await c.listTools()).tools.find((t) => t.name === "save_technique")!;
    const fields = tool.inputSchema.properties as Record<string, { description?: string; items?: { properties: Record<string, { description?: string }> } }>;
    const field = fields.prompt!.description!;
    const stage = fields.stages!.items!.properties;
    const guide = readFileSync(new URL("../../skills/dada-technique/SKILL.md", import.meta.url), "utf8");
    const rule = guide.split("\n").find((l) => l.includes("**Ask before you save it.**")) ?? "";
    const server = (c.getInstructions() ?? "").split("\n").find((l) => l.startsWith("Before you save or change the prompt or the files")) ?? "";
    for (const words of [server, field, rule, stage.prompt!.description!, stage.files!.description!]) {
      expect(words).toMatch(/everyone in the team can read (it word for word|them)/);
      // The versions before stay readable: a yes asked afterwards comes too late.
      expect(words).toContain("earlier versions are kept");
      expect(words).toMatch(/wait for their yes|after the person said yes/);
      expect(words).toMatch(/without a yes/i);
    }
    for (const words of [field, rule, stage.prompt!.description!]) expect(words).toContain("do not put its words in another field");
    // Advice after a save must not lead to a changed prompt nobody agreed to.
    const made = await c.callTool({ name: "save_technique", arguments: { title: face.title, summary: face.summary, result: "film" } });
    expect(text(made)).toContain("Before you change a prompt or a file, show the new one to the person and wait for their yes.");
  });

  it("notes the person's stars and what it was tried on", async () => {
    const c = await client();
    await c.callTool({ name: "rate_technique", arguments: { technique: "tec_1", stars: 5, words: "Net", tried_on: "Un robot", project: "Vitrines" } });
    expect(sent.at(-1)).toEqual({ method: "POST", path: "/techniques/tec_1/rate", body: { stars: 5, words: "Net", subject: "Un robot", project_id: "fld_1" } });
    const six = await c.callTool({ name: "rate_technique", arguments: { technique: "tec_1", stars: 6 } });
    expect(six.isError).toBe(true);
  });
});
