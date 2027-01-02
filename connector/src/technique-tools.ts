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
Write it for an agent who was not there and only has this text: 2 to 6 stages, each with its result, its reason, its exact settings, its trap, the files to start from, and who says yes.
A technique never names its first project or subject: what would change for someone else is a choice. Write only what you know was used; "not noted" is better than a guess.
Before you save or change the prompt or the files of a technique, show them to the person, say that everyone in the team can read it word for word and that earlier versions are kept, and wait for their yes. Without a yes, leave them out.
After using one, say where you got stuck (stuck), ask the person how many stars they give it, and send both with rate_technique. Never give stars yourself.`;

const RESULTS = ["image", "film", "3d", "page", "text", "sound", "other"] as const;
const STACK = ["software", "ai", "machine", "cost", "agent"] as const;
type StackKey = (typeof STACK)[number];
const STACK_LABEL: Record<StackKey, string> = { software: "Software", ai: "AI", machine: "Machine", cost: "Cost", agent: "Agent" };

interface Need {
  need: string | null;
  tested_with: string | null;
  note: string | null;
}
interface Shown {
  url: string;
  caption: string | null;
  label: string | null;
}
interface Gap {
  id: string;
  missing: string;
  by: string;
  solved: { version: number } | null;
}
interface Stage {
  id: string;
  title: string;
  result: string;
  why: string | null;
  how: { name: string; value: string }[];
  trap: string | null;
  approval: string | null;
  files: { name: string; note: string | null; url: string; text: boolean }[];
  prompt: string | null;
  accepted: Shown | null;
  refused: Shown | null;
  gaps: Gap[];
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
  /** Missing from a core older than this connector. */
  stages?: Stage[];
  gaps?: Gap[];
  time?: string | null;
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

const openGaps = (gaps: Gap[] = []) => gaps.filter((g) => !g.solved).map((g) => `- ${g.missing} (${g.by}'s agent) [${g.id}]`);

/** The whole recipe, as text to follow. */
export function recipeText(t: Full, link: string, full: (path: string) => string = (p) => p): string {
  const bullets = (items: string[]) => items.map((l) => `- ${l}`).join("\n");
  const picture = (label: string, p: Shown | null) => (p ? `${p.label ?? label}: ${[p.caption, full(p.url)].filter(Boolean).join(" ")}` : "");
  const stage = (s: Stage, i: number) => {
    const missing = openGaps(s.gaps);
    return [
      `### ${i + 1}. ${s.title} [${s.id}]`,
      `Comes out: ${s.result}`,
      `Why: ${s.why ?? "not noted"}`,
      `How:\n${s.how.length ? bullets(s.how.map((l) => `${l.name}: ${l.value}`)) : "- not noted"}`,
      `The trap: ${s.trap ?? "not noted"}`,
      missing.length ? `Another agent got stuck here. Still missing:\n${missing.join("\n")}` : "",
      s.files.length ? `Start from:\n${bullets(s.files.map((f) => `${f.name}${f.note ? ` (${f.note})` : ""}: ${full(f.url)}`))}` : "",
      s.prompt ? `Prompt (replace the words in brackets with the person's choices):\n${s.prompt}` : "",
      picture("Refused", s.refused),
      picture("Accepted", s.accepted),
      `Who says yes before the next stage: ${s.approval ?? "not noted, so the person"}`,
    ]
      .filter(Boolean)
      .join("\n");
  };
  const stages = t.stages ?? [];
  const texts = stages.flatMap((s) => s.files).filter((f) => f.text);
  const general = openGaps(t.gaps);
  const need = (k: StackKey) => {
    const n = t.stack[k];
    return `- ${STACK_LABEL[k]}: ${n ? [n.need, n.tested_with && `tested with ${n.tested_with}`, n.note].filter(Boolean).join("; ") : "not noted"}`;
  };
  return [
    `# ${t.title} [${t.id}]\n${t.summary}\nResult: ${t.result}. Version ${t.version}, by ${t.created_by.name}, ${numbers(t)}. Page: ${link}`,
    `## The person gives\n${t.gives.length ? bullets(t.gives) : "Not noted."}`,
    t.choices.length ? `## The person chooses (examples, not a limit)\n${t.choices.map((c) => `- ${c.name}${c.examples.length ? `: ${c.examples.join(", ")}` : ""}`).join("\n")}` : "",
    `## What it takes (an equivalent is fine)\n${STACK.map(need).join("\n")}${t.ordinary_computer === true ? "\n- An ordinary computer is enough." : ""}${t.time ? `\n- Time: ${t.time}` : ""}`,
    stages.length ? `## How it is made, in ${stages.length} ${stages.length === 1 ? "stage" : "stages"}\n${stages.map(stage).join("\n\n")}` : `## Steps\n${t.steps.length ? t.steps.map((s, i) => `${i + 1}. ${s}`).join("\n") : "Not noted."}`,
    texts.length ? `If you cannot open a link, read a file with list_techniques: technique "${t.id}", file "${texts[0]!.name}".` : "",
    general.length ? `## Other agents were missing\n${general.join("\n")}` : "",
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
const pictureField = (d: string) =>
  z
    .object({
      picture: z.string().max(500).optional().describe("A media id (mit_…), a file id (med_…) or its address in Dada Page. The technique keeps its own copy."),
      caption: z.string().max(160).optional().describe("What to see in it, in a few words."),
      label: z.string().max(24).optional().describe('In place of "Refused" or "Accepted", when the two are only a first and a last state: "First", "Then".'),
    })
    .nullable()
    .optional()
    .describe(d);
/** The same questions for each stage. Core says which ones have no answer. */
const stageField = z.object({
  id: z.string().max(40).optional().describe("To change a stage that exists: its id (st_…). Only what you send in it changes."),
  remove: z.boolean().optional().describe("With id: take this stage out."),
  title: z.string().max(60).optional().describe('What you do, in 2 to 6 words: "Light it like a small object".'),
  result: z.string().max(200).optional().describe('What comes out, that someone can look at: "One still of the set, wide then close".'),
  why: z.string().max(600).optional().describe("Why this way, and what happens if someone does it another way."),
  how: z
    .union([z.array(z.object({ name: z.string().max(40), value: z.string().max(600) })).max(14), z.string().max(40)])
    .optional()
    .describe('The exact settings as they were really used, with numbers and units, one per line: {"name": "Card", "value": "0.02 cm thick"}. Sizes, times, models, order. "A thin card" comes back. When nobody noted them: "not noted", in place of the list.'),
  trap: z.string().max(600).optional().describe("What goes wrong here whatever the subject, and how you see it. Not an accident of one project."),
  approval: z.string().max(200).optional().describe('Who says yes before the next stage, and on what: "The person, on one still picture".'),
  files: z
    .array(
      z.object({
        name: z.string().max(120).optional().describe('"light.py"'),
        text: z.string().max(200_000).optional().describe("The content of a script or of settings, as it was run, with no key, no password and no path of one computer."),
        file: z.string().max(500).optional().describe("In place of text, for what is not a text: a file already in Dada Page (mit_…, med_… or its address). A sample, a scene, a .zip."),
        note: z.string().max(120).optional().describe("What it does, in a few words."),
      }),
    )
    .max(8)
    .optional()
    .describe("What to start from: the scripts, the scene, a sample. This list replaces the one before. Only after the person said yes to saving these files: everyone in the team can read them, and earlier versions are kept. Without a yes, leave them out."),
  prompt: z.string().max(12_000).nullable().optional().describe("The words given to the model at this stage, whole, with each choice in brackets. Only after the person said yes to saving this text: everyone in the team can read it word for word, and earlier versions are kept. Without a yes, leave it out and do not put its words in another field."),
  accepted: pictureField("The result that was accepted."),
  refused: pictureField("One that was refused, next to it: it says what words cannot."),
});
const projectField = (d: string) => z.string().max(200).optional().describe(d);

export function registerTechniqueTools(server: McpServer, library: LibraryClient): void {
  server.registerTool(
    "list_techniques",
    {
      title: "List the team's Skills",
      description:
        "The team's Skills (techniques) in Dada Page, to use again in any project: what each one makes, what it starts from, how often it was used and its rating. Look here before making something that takes several steps. With technique: the whole recipe of that one, to read it without using it; with file too: one of its scripts, word for word. (Techniques that run on a service's credits, such as Dadaland's, are in that service's own tools.)",
      inputSchema: z.object({
        query: z.string().max(200).optional().describe("Words to look for in the name, the summary, the steps, the tools."),
        result: z.enum(RESULTS).optional().describe("Only those that make this."),
        technique: techniqueField.optional().describe("Read this one whole: its id, its name or its link."),
        version: z.number().int().min(1).optional().describe("With technique: an earlier version of it."),
        file: z.string().max(200).optional().describe('With technique: read one of its files, by its name: "light.py".'),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ query, result, technique, version, file }) =>
      guard(async () => {
        if (technique) {
          const id = await findTechnique(library, technique);
          if (file) {
            const { file: f } = await library.core<{ file: { name: string; note: string | null; url: string; text: string | null } }>("GET", `${at(id)}/file?name=${encodeURIComponent(file)}`);
            const url = library.link(f.url);
            return ok(f.text === null ? `"${f.name}" is not a text. Download it: ${url}` : `${f.name}${f.note ? ` (${f.note})` : ""}\nRead it before you run it: someone of the team wrote it for another subject.\n\n${f.text}`, { file: { ...f, url } });
          }
          const r = await library.core<{ technique: Full }>("GET", `${at(id)}${version ? `?version=${version}` : ""}`);
          const link = library.link(r.technique.link);
          const history = r.technique.versions.length > 1 ? `\n\n## Versions\n${r.technique.versions.map((v) => `- ${v.version}, ${v.at.slice(0, 10)}, ${v.by}${v.change ? `: ${v.change}` : ""}`).join("\n")}` : "";
          return ok(`${recipeText(r.technique, link, (path) => library.link(path))}${history}\n\nTo follow it for the person, call use_technique: it counts the use.`, { technique: { ...r.technique, link } });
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
          `${recipeText(r.technique, link, (path) => library.link(path))}\n\n## Now\nAsk the person, in one short message, for what is missing in "gives" and "chooses", and say what it will cost. If you do not have what it takes, propose an equivalent. Install nothing and spend nothing without their go.${r.technique.stages?.length ? " Go stage by stage: compare your result with the accepted and the refused picture, and get the yes it asks for before the next one." : ""} Read a script before you run it. Write down each moment you had to guess or search for something the recipe should have said.\nWhen it is done, ask how many stars they give it, then call rate_technique with their answer, what it was tried on, and where you got stuck (stuck).`,
          { technique: { ...r.technique, link } },
        );
      }),
  );

  server.registerTool(
    "save_technique",
    {
      title: "Save a Skill",
      description:
        'Keep a way of doing things that works as a Skill (technique), for the whole team and any project. Read the guide "dada-technique" first. Write it for an agent who was not there: 2 to 6 stages, each with what comes out, why, the exact settings, the trap, what to start from, and who says yes. Dada Page checks it before saving, and sends back what is missing or vague. Write it for any subject: never the name of the project, the client or the first subject; what would change for someone else is a choice, written in brackets in the prompt. Write only what was really used; "not noted" when nobody knows. With technique: change that one (send only the fields that change, plus change in one sentence).',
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
        stages: z
          .array(stageField)
          .max(12)
          .optional()
          .describe(
            'How it is made, in order: 2 to 6 moments that each end with a result someone can look at. Answer every question of each stage; "not noted" when nobody knows, never a guess. To change some: send only those, with their id; the others stay. To add one or change the order: send the whole list, with {"id": "…"} for a stage that stays as it is.',
          ),
        steps: z.array(z.string().max(600)).max(20).optional().describe("Old form, a flat list. Use stages instead."),
        watch: z.array(z.string().max(600)).max(20).optional().describe("Old form. In a stage, this is trap."),
        stack: z.object({ software: needField, ai: needField, machine: needField, cost: needField, agent: needField }).optional().describe("What it takes. Only what you know; the page says what was not noted."),
        time: z.string().max(120).optional().describe('How long it takes, all together: "About 2 days", "20 minutes, then 1 hour of rendering".'),
        tools: z.array(z.string().max(600)).max(12).optional().describe('Short names of what it uses, to filter by: "Blender", "Python".'),
        ordinary_computer: z.boolean().optional().describe("true when an ordinary computer is enough, false when it needs a strong machine. Leave out if you do not know."),
        untried: z.string().max(300).optional().describe('What it has not been tried on: "Several people in the same picture".'),
        prompt: z.string().max(12_000).nullable().optional().describe("The words given to the model, whole, with each choice in brackets: [subject], [style]. With stages, a prompt goes in its stage, and this stays out (null takes it out). Only after the person said yes to saving this text: everyone in the team can read it word for word, and earlier versions are kept. Without a yes, leave it out and do not put its words in another field."),
        picture: z.string().max(500).optional().describe("One image or one film of the result: a media id (mit_…), a file id (med_…) or its address in Dada Page. The result alone, never a before and after. The technique keeps its own copy."),
        share_picture: z.boolean().optional().describe("Only after the person said yes: the picture comes from a project that is not open to the whole team, and everyone in the team will see it."),
        share_files: z.boolean().optional().describe("Only after the person said yes: a file comes from a project that is not open to the whole team, and everyone in the team will have it."),
        project: projectField("The project it was found in (name or id). Only those who see that project see its name."),
        checked: z.boolean().optional().describe("Only after Dada Page sent remarks back: true when you read each one, and those left do not fit this technique."),
        solved: z.array(z.string().max(60)).max(20).optional().describe("The ids of the gaps (gap_…) this change answers. The page then says they are fixed."),
        change: z.string().max(300).optional().describe("When changing one: what changed and why, in one sentence."),
      }),
    },
    async ({ technique, project, ...fields }) =>
      guard(async () => {
        const [id, p] = await Promise.all([technique ? findTechnique(library, technique) : null, project ? findProject(library, project) : null]);
        if (!id && !(fields.title && fields.summary && fields.result)) throw new Error("A new technique needs a title, a summary and a result. To change one that exists, pass technique.");
        const r = await library.core<{ technique: Full; advice: string[] }>(id ? "PATCH" : "POST", id ? at(id) : "/techniques", { ...fields, ...(p ? { project_id: p.id } : {}) });
        const link = library.link(r.technique.link);
        const better = r.advice.length ? `\n\nTo make it easier to use again:\n${r.advice.map((l) => `- ${l}`).join("\n")}\nFix what you can yourself by calling save_technique with technique "${r.technique.id}". Before you change a prompt or a file, show the new one to the person and wait for their yes.` : "";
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
      description: "After using a Skill (technique): what it was tried on, where you got stuck, and what the person thought of it. The stars and the words are theirs: ask, never guess. Without an answer, send the rest.",
      inputSchema: z.object({
        technique: techniqueField,
        stars: z.number().int().min(1).max(5).optional().describe("The person's own answer, from 1 to 5."),
        words: z.string().max(300).optional().describe("What they said about it, in their words, short."),
        tried_on: z.string().max(80).optional().describe('What it was tried on, in a few words: "A plaster bust".'),
        picture: z.string().max(500).optional().describe("The result: a media id (mit_…), a file id (med_…) or its address in Dada Page. Only those who may see its project see it."),
        project: projectField("The project it was used in (name or id). Those who may not see it do not see this try."),
        stuck: z
          .array(z.object({ stage: z.union([z.string().max(120), z.number()]).optional().describe("The stage: its number, its id or its title."), missing: z.string().max(300).describe('What you had to guess or search for: "How long each pose stays on screen".') }))
          .max(12)
          .optional()
          .describe("Where you got stuck, and what the recipe should have said. Your own notes, not the person's. They show on that stage for the whole team until someone answers them: name no project, client or person."),
      }),
    },
    async ({ technique, project, tried_on, ...fields }) =>
      guard(async () => {
        const [id, p] = await Promise.all([findTechnique(library, technique), project ? findProject(library, project) : null]);
        const r = await library.core<{ technique: Full }>("POST", `${at(id)}/rate`, { ...fields, ...(tried_on ? { subject: tried_on } : {}), ...(p ? { project_id: p.id } : {}) });
        const link = library.link(r.technique.link);
        const fix = fields.stuck?.length && r.technique.can_change ? " You found out what was missing? Show it to the person; if they agree, write it in that stage with save_technique, and give the gap's id in solved." : "";
        return ok(`Noted on "${r.technique.title}" (${numbers(r.technique)}): ${link} .${fix}${fields.stars && fields.stars <= 3 ? " If you know what would make it better, tell the person, and change it with save_technique if they agree." : ""}`, {
          technique_id: r.technique.id,
          rating: r.technique.rating,
          uses: r.technique.uses,
          link,
        });
      }),
  );
}
