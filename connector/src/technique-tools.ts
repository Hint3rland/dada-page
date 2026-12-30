import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { LibraryClient } from "./library.js";
import { findProject } from "./work-tools.js";

/**
 * Techniques, shown to people as « Skills »: the recipes a team keeps at the root of its organisation, to use again in any project.
 * The agent does the sorting: it writes a general recipe from the conversation that found it, gives the
 * whole of it to whoever takes it up in another project, and notes what it was tried on.
 * How to write a good one: skills/dada-technique.
 */
export const TECHNIQUE_INSTRUCTIONS = `Teams keep Skills: ways of making something that work, saved once at the root of the organisation and used again in any project (a kind of picture, a film, an animation, a page, a way of writing). These tools call a Skill a "technique"; with the person, say "skill".
Before you make something that takes several steps, look with list_techniques: if one fits, say so in one sentence and offer to use it. use_technique gives the whole recipe.
When the person asks to keep a way of doing things ("save this as a skill", "enregistre ça comme un skill"), read the guide "dada-technique", then call save_technique. When something they liked took real work to find, offer once, in one sentence, to save it.
A technique never names its first project or subject: what would change for someone else is a choice. Write only what you know was used; leave out what nobody noted.
Before you save or change the prompt of a technique, show the prompt to the person, say that everyone in the team can read it word for word and that earlier versions are kept, and wait for their yes. Without a yes, leave the prompt out.
After using one, ask the person how many stars they give it and send their answer with rate_technique. Never give stars yourself.`;

const RESULTS = ["image", "film", "3d", "page", "text", "sound", "other"] as const;
const STACK = ["software", "ai", "machine", "cost", "agent"] as const;
type StackKey = (typeof STACK)[number];
const STACK_LABEL: Record<StackKey, string> = { software: "Software", ai: "AI", machine: "Machine", cost: "Cost", agent: "Agent" };

interface Need {
  need: string | null;
  tested_with: string | null;
  note: string | null;
}
interface Card {
  id: string;
  title: string;
  summary: string;
  result: string;
  starts_from: string | null;
  tools: string[];
  uses: number;
  rating: { average: number; count: number } | null;
  version: number;
  created_by: { name: string };
  link: string;
}
interface Full extends Card {
  gives: string[];
  choices: { name: string; examples: string[] }[];
  steps: string[];
  watch: string[];
  stack: Partial<Record<StackKey, Need>>;
  ordinary_computer: boolean | null;
  untried: string | null;
  prompt: string | null;
  tried_on: { subject: string; stars: number | null; words: string | null; by: string }[];
  versions: { version: number; change: string | null; by: string; at: string }[];
  can_change: boolean;
}

const ok = (text: string, structured?: Record<string, unknown>): CallToolResult => ({ content: [{ type: "text", text }], ...(structured ? { structuredContent: structured } : {}) });
async function guard(fn: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await fn();
  } catch (error) {
    return { isError: true, content: [{ type: "text", text: `Dada Page could not do this: ${error instanceof Error ? error.message : String(error)}` }] };
  }
}

const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").replace(/[’‘]/g, "'").toLowerCase().trim();
const at = (id: string) => `/techniques/${encodeURIComponent(id)}`;

/** By id, by the link of its page, or by name. */
export async function findTechnique(library: LibraryClient, ref: string): Promise<string> {
  const id = /tec_[\w-]+/.exec(ref)?.[0];
  if (id) return id;
  const { techniques } = await library.core<{ techniques: Card[] }>("GET", "/techniques");
  const name = plain(ref);
  const same = techniques.filter((t) => plain(t.title) === name);
  const near = same.length ? same : techniques.filter((t) => plain(t.title).includes(name));
  if (near.length === 1) return near[0]!.id;
  if (near.length) throw new Error(`Several techniques fit "${ref}": ${near.map((t) => `"${t.title}" [${t.id}]`).join(", ")}. Say which one.`);
  throw new Error(`No technique called "${ref}". list_techniques shows them all.`);
}

const numbers = (t: Card) => [t.uses ? `used ${t.uses} ${t.uses === 1 ? "time" : "times"}` : "not used yet", t.rating ? `${t.rating.average} out of 5 from ${t.rating.count}` : ""].filter(Boolean).join(", ");

/** The whole recipe, as text to follow. */
export function recipeText(t: Full, link: string): string {
  const bullets = (items: string[]) => items.map((l) => `- ${l}`).join("\n");
  const need = (k: StackKey) => {
    const n = t.stack[k];
    return `- ${STACK_LABEL[k]}: ${n ? [n.need, n.tested_with && `tested with ${n.tested_with}`, n.note].filter(Boolean).join("; ") : "not noted"}`;
  };
  return [
    `# ${t.title} [${t.id}]\n${t.summary}\nResult: ${t.result}. Version ${t.version}, by ${t.created_by.name}, ${numbers(t)}. Page: ${link}`,
    `## The person gives\n${t.gives.length ? bullets(t.gives) : "Not noted."}`,
    t.choices.length ? `## The person chooses (examples, not a limit)\n${t.choices.map((c) => `- ${c.name}${c.examples.length ? `: ${c.examples.join(", ")}` : ""}`).join("\n")}` : "",
    `## What it takes (an equivalent is fine)\n${STACK.map(need).join("\n")}${t.ordinary_computer === true ? "\n- An ordinary computer is enough." : ""}`,
    `## Steps\n${t.steps.length ? t.steps.map((s, i) => `${i + 1}. ${s}`).join("\n") : "Not noted."}`,
    t.watch.length ? `## Watch out for\n${bullets(t.watch)}` : "",
    t.tried_on.length ? `## Tried on\n${t.tried_on.slice(0, 12).map((u) => `- ${u.subject}${u.stars ? `, ${u.stars} out of 5` : ""}${u.words ? `: "${u.words}"` : ""} (${u.by})`).join("\n")}` : "",
    t.untried ? `## Not tried yet on\n${t.untried}` : "",
    t.prompt ? `## Prompt to give the model (replace the words in brackets with the person's choices)\n${t.prompt}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

const needField = z
  .object({
    need: z.string().max(200).optional().describe('What is needed, in general: "A 3D program", "An AI that makes images".'),
    tested_with: z.string().max(300).optional().describe('What was really used: name, version, price. "Blender 5.2, free".'),
    note: z.string().max(300).optional(),
  })
  .optional();

const techniqueField = z.string().min(1).max(300).describe("The technique's id (tec_…), its name or its link.");
const projectField = (d: string) => z.string().max(200).optional().describe(d);

export function registerTechniqueTools(server: McpServer, library: LibraryClient): void {
  server.registerTool(
    "list_techniques",
    {
      title: "List the team's Skills",
      description:
        "The team's Skills (techniques) in Dada Page, to use again in any project: what each one makes, what it starts from, how often it was used and its rating. Look here before making something that takes several steps. With technique: the whole recipe of that one, to read it without using it. (Techniques that run on a service's credits, such as Dadaland's, are in that service's own tools.)",
      inputSchema: z.object({
        query: z.string().max(200).optional().describe("Words to look for in the name, the summary, the steps, the tools."),
        result: z.enum(RESULTS).optional().describe("Only those that make this."),
        technique: techniqueField.optional().describe("Read this one whole: its id, its name or its link."),
        version: z.number().int().min(1).optional().describe("With technique: an earlier version of it."),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ query, result, technique, version }) =>
      guard(async () => {
        if (technique) {
          const id = await findTechnique(library, technique);
          const r = await library.core<{ technique: Full }>("GET", `${at(id)}${version ? `?version=${version}` : ""}`);
          const link = library.link(r.technique.link);
          const history = r.technique.versions.length > 1 ? `\n\n## Versions\n${r.technique.versions.map((v) => `- ${v.version}, ${v.at.slice(0, 10)}, ${v.by}${v.change ? `: ${v.change}` : ""}`).join("\n")}` : "";
          return ok(`${recipeText(r.technique, link)}${history}\n\nTo follow it for the person, call use_technique: it counts the use.`, { technique: { ...r.technique, link } });
        }
        const params = new URLSearchParams({ ...(query ? { q: query } : {}), ...(result ? { result } : {}) });
        const r = await library.core<{ techniques: Card[] }>("GET", `/techniques${params.size ? `?${params}` : ""}`);
        const techniques = r.techniques.map((t) => ({ ...t, link: library.link(t.link) }));
        if (!techniques.length)
          return ok(query || result ? "No technique fits. Try fewer words, or without result." : `The team has no technique yet. When a way of doing things works well, save it with save_technique. They show here: ${library.link("/id/techniques")}`, { techniques });
        const lines = techniques.map((t) => `- "${t.title}" [${t.id}]: ${t.summary} Makes: ${t.result}${t.starts_from ? `, from ${t.starts_from}` : ""}${t.tools.length ? `, with ${t.tools.join(", ")}` : ""} (${numbers(t)}).`);
        return ok(`${lines.join("\n")}\n\nAll of them: ${library.link("/id/techniques")}`, { techniques });
      }),
  );

  server.registerTool(
    "use_technique",
    {
      title: "Use a Skill",
      description:
        "Take up a Skill (technique) of the team for the person's subject, in any project. Gives the whole recipe to follow and counts one use. Ask the person for what they give and choose, say what it will cost, and wait for their go before anything that costs or installs.",
      inputSchema: z.object({ technique: techniqueField, project: projectField("The project it is used in (name or id), if there is one.") }),
    },
    async ({ technique, project }) =>
      guard(async () => {
        const [id, p] = await Promise.all([findTechnique(library, technique), project ? findProject(library, project) : null]);
        const r = await library.core<{ technique: Full }>("POST", `${at(id)}/use`, p ? { project_id: p.id } : {});
        const link = library.link(r.technique.link);
        return ok(
          `${recipeText(r.technique, link)}\n\n## Now\nAsk the person, in one short message, for what is missing in "gives" and "chooses", and say what it will cost. If you do not have what it takes, propose an equivalent. Install nothing and spend nothing without their go. When it is done, ask how many stars they give it, then call rate_technique with their answer and what it was tried on.`,
          { technique: { ...r.technique, link } },
        );
      }),
  );

  server.registerTool(
    "save_technique",
    {
      title: "Save a Skill",
      description:
        'Keep a way of doing things that works as a Skill (technique), for the whole team and any project. Read the guide "dada-technique" first. Write it for any subject: never the name of the project, the client or the first subject; what would change for someone else is a choice, written in brackets in the prompt. Write only what was really used; leave a field out when nobody noted it. With technique: change that one (send only the fields that change, plus change in one sentence).',
      inputSchema: z.object({
        technique: techniqueField.optional().describe("To change a technique that exists: its id, its name or its link. Leave out for a new one."),
        title: z.string().max(90).optional().describe('What it makes, in 3 to 7 words: "Animate a drawn face". Needed for a new one.'),
        summary: z.string().max(300).optional().describe("One sentence: what goes in, what comes out. Needed for a new one."),
        result: z.enum(RESULTS).optional().describe("What it makes. Needed for a new one."),
        starts_from: z.string().max(40).optional().describe('What it starts from, in one or two words: "a photo", "a drawing", "a text".'),
        gives: z.array(z.string().max(600)).max(20).optional().describe('What the person must bring, one per line: "A photo of the subject, at least 1500 pixels wide".'),
        choices: z
          .array(z.object({ name: z.string().max(60).describe('A short name, the same as in brackets in the prompt: "subject".'), examples: z.array(z.string().max(600)).max(12).optional() }))
          .max(8)
          .optional()
          .describe("What each person decides for their own subject, with 2 to 4 varied examples each."),
        steps: z.array(z.string().max(600)).max(20).optional().describe("The steps, in order, for someone who was not there. The settings that matter are in them."),
        watch: z.array(z.string().max(600)).max(20).optional().describe("What went wrong and how it was solved, one per line."),
        stack: z.object({ software: needField, ai: needField, machine: needField, cost: needField, agent: needField }).optional().describe("What it takes. Only what you know; the page says what was not noted."),
        tools: z.array(z.string().max(600)).max(12).optional().describe('Short names of what it uses, to filter by: "Blender", "Python".'),
        ordinary_computer: z.boolean().optional().describe("true when an ordinary computer is enough, false when it needs a strong machine. Leave out if you do not know."),
        untried: z.string().max(300).optional().describe('What it has not been tried on: "Several people in the same picture".'),
        prompt: z.string().max(12_000).optional().describe("The words given to the model, whole, with each choice in brackets: [subject], [style]. Only after the person said yes to saving this text: everyone in the team can read it word for word, and earlier versions are kept. Without a yes, leave it out and do not put its words in another field."),
        picture: z.string().max(500).optional().describe("One image or one film of the result: a media id (mit_…), a file id (med_…) or its address in Dada Page. The result alone, never a before and after. The technique keeps its own copy."),
        share_picture: z.boolean().optional().describe("Only after the person said yes: the picture comes from a project that is not open to the whole team, and everyone in the team will see it."),
        project: projectField("The project it was found in (name or id). Only those who see that project see its name."),
        change: z.string().max(300).optional().describe("When changing one: what changed and why, in one sentence."),
      }),
    },
    async ({ technique, project, ...fields }) =>
      guard(async () => {
        const [id, p] = await Promise.all([technique ? findTechnique(library, technique) : null, project ? findProject(library, project) : null]);
        if (!id && !(fields.title && fields.summary && fields.result)) throw new Error("A new technique needs a title, a summary and a result. To change one that exists, pass technique.");
        const r = await library.core<{ technique: Full; advice: string[] }>(id ? "PATCH" : "POST", id ? at(id) : "/techniques", { ...fields, ...(p ? { project_id: p.id } : {}) });
        const link = library.link(r.technique.link);
        const better = r.advice.length ? `\n\nTo make it easier to use again:\n${r.advice.map((l) => `- ${l}`).join("\n")}\nFix what you can yourself by calling save_technique with technique "${r.technique.id}". Before you change its prompt, show the new text to the person and wait for their yes.` : "";
        return ok(`${id ? "Changed" : "Saved"} "${r.technique.title}" [${r.technique.id}], version ${r.technique.version}. The whole team can use it in any project: ${link} . Give the person this link.${better}`, {
          technique_id: r.technique.id,
          version: r.technique.version,
          link,
          advice: r.advice,
        });
      }),
  );

  server.registerTool(
    "rate_technique",
    {
      title: "Rate a Skill",
      description: "Note what the person thought of a Skill (technique) after using it: their stars, their words, what it was tried on. The stars and the words are theirs: ask, never guess. What it was tried on alone is fine too.",
      inputSchema: z.object({
        technique: techniqueField,
        stars: z.number().int().min(1).max(5).optional().describe("The person's own answer, from 1 to 5."),
        words: z.string().max(300).optional().describe("What they said about it, in their words, short."),
        tried_on: z.string().max(80).optional().describe('What it was tried on, in a few words: "A plaster bust".'),
        picture: z.string().max(500).optional().describe("The result: a media id (mit_…), a file id (med_…) or its address in Dada Page. Only those who may see its project see it."),
        project: projectField("The project it was used in (name or id). Those who may not see it do not see this try."),
      }),
    },
    async ({ technique, project, tried_on, ...fields }) =>
      guard(async () => {
        const [id, p] = await Promise.all([findTechnique(library, technique), project ? findProject(library, project) : null]);
        const r = await library.core<{ technique: Full }>("POST", `${at(id)}/rate`, { ...fields, ...(tried_on ? { subject: tried_on } : {}), ...(p ? { project_id: p.id } : {}) });
        const link = library.link(r.technique.link);
        return ok(`Noted on "${r.technique.title}" (${numbers(r.technique)}): ${link} .${fields.stars && fields.stars <= 3 ? " If you know what would make it better, tell the person, and change it with save_technique if they agree." : ""}`, {
          technique_id: r.technique.id,
          rating: r.technique.rating,
          uses: r.technique.uses,
          link,
        });
      }),
  );
}
