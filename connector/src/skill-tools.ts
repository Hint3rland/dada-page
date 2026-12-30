import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { LibraryClient } from "./library.js";
import { findProject } from "./work-tools.js";

/**
 * Instructions of the team and of each project (these tools and core's ids keep their old name, "skill";
 * what people now call « Skills » is technique-tools.ts): what the team and each project want every agent to know (way of working, colours,
 * presentation, tone of voice), in the standard SKILL.md format, kept with versions on the team's server.
 * Agents read them before working and propose changes; a lead confirms.
 */
export const SKILL_INSTRUCTIONS = `Teams keep instructions for agents: the team's way of working, and each project's rules (colours, presentation, tone of voice). The project's win when they disagree. People see them as "Team instructions" and "Project instructions" ("Instructions de l'équipe", "Instructions du projet"); read_skills and propose_skill are their tools. They are not the team's Skills, which are ways of making something (list_techniques).
At the start of work for a team or a project, call read_skills (with the project) and follow them for the work in Dada Page.
If the project has no instructions yet, offer the person once, in one sentence, to write them while you work; if they agree, propose them with propose_skill when you have learned enough.
Propose a change with propose_skill when the person corrects you on something that will come back, when you find a rule to follow every time, or when the instructions are wrong or contradict what they ask. Keep only what is specific to this team or project, as short rules (lessons, not a log). Group your changes in one proposal per session. Do not propose again what was refused.
You never change the instructions directly: a lead (an admin, or the project's creator) confirms your proposal in Dada Page, then they change. Give the person the proposal link.`;

interface SkillJson {
  scope: string;
  name: string;
  description: string;
  content: string;
  version: number;
  updated_at: string | null;
  updated_by: string | null;
  history_link: string;
}
interface Brief {
  id: string;
  summary: string;
  scope: string;
  created_at: string;
  link: string;
}
interface SkillsJson {
  team: SkillJson | null;
  project: { id: string; name: string; skill: SkillJson | null } | null;
  open_proposals: Brief[];
  refused: Brief[];
  starter: string;
}

const ok = (text: string, structured?: Record<string, unknown>): CallToolResult => ({ content: [{ type: "text", text }], ...(structured ? { structuredContent: structured } : {}) });
async function guard(fn: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await fn();
  } catch (error) {
    return { isError: true, content: [{ type: "text", text: `Dada Page could not do this: ${error instanceof Error ? error.message : String(error)}` }] };
  }
}

export function registerSkillTools(server: McpServer, library: LibraryClient): void {
  server.registerTool(
    "read_skills",
    {
      title: "Read the team's and the project's instructions",
      description:
        "The instructions to follow (not the team's reusable Skills: those are in list_techniques): the team's way of working and, with project, that project's rules (colours, presentation, tone of voice). Call it before working for a team or a project.",
      inputSchema: z.object({ project: z.string().optional().describe("Project name or id. Leave out for the team's instructions only.") }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ project }) =>
      guard(async () => {
        const p = project ? await findProject(library, project) : null;
        const r = await library.core<SkillsJson>("GET", `/skills${p ? `?project=${encodeURIComponent(p.id)}` : ""}`);
        const block = (label: string, s: SkillJson | null) =>
          s
            ? `## ${label} (version ${s.version}${s.updated_by ? `, by ${s.updated_by}` : ""})\n\n${s.content.trim()}`
            : `## ${label}\n\nNo instructions yet.`;
        const parts = [block("Team instructions", r.team)];
        if (r.project) parts.push(block(`Project instructions: ${r.project.name} (they win over the team's)`, r.project.skill));
        if (r.open_proposals.length)
          parts.push(`Waiting for a lead: ${r.open_proposals.map((x) => `"${x.summary || "change"}" (${x.scope === "team" ? "team" : "project"}) ${library.link(x.link)}`).join("; ")}.`);
        if (r.refused.length) parts.push(`Refused before, do not propose again: ${r.refused.map((x) => `"${x.summary || "change"}"`).join("; ")}.`);
        const missing = r.project ? !r.project.skill : !r.team;
        if (missing)
          parts.push(
            `${r.project ? "This project" : "The team"} has no instructions yet. Offer the person, once, to write them while you work. When they agree, propose them with propose_skill, starting from this outline:\n\n${r.starter}`,
          );
        return ok(parts.join("\n\n"), { team: r.team, project: r.project, open_proposals: r.open_proposals, refused: r.refused });
      }),
  );

  server.registerTool(
    "propose_skill",
    {
      title: "Propose a change to the instructions",
      description:
        'Propose the whole new text of the team\'s instructions (scope "team") or a project\'s (scope = project name or id), in SKILL.md format (front matter with name and description, then short rules). A lead confirms it in Dada Page; then it applies to every agent. For a way of making something, to use again when someone wants it (a Skill), use save_technique instead. A second call before it is decided revises your open proposal.',
      inputSchema: z.object({
        scope: z.string().describe('"team", or a project name or id.'),
        content: z.string().min(1).max(60000).describe("The complete SKILL.md, not only the changed lines. Start from read_skills."),
        summary: z.string().min(1).max(500).describe("Why, in one or two sentences the lead will read: what correction or lesson this keeps."),
      }),
    },
    async ({ scope, content, summary }) =>
      guard(async () => {
        const team = /^(team|équipe|equipe)$/i.test(scope.trim());
        const ref = team ? "team" : (await findProject(library, scope)).id;
        if (!/^---\s*\n[\s\S]*?\bname:\s*\S[\s\S]*?\bdescription:\s*\S[\s\S]*?\n---/.test(content))
          throw new Error('Start the instructions with front matter: "---", "name: …", "description: …", "---". read_skills gives an outline.');
        const r = await library.core<{ proposal: { id: string; title: string; link: string }; revised: boolean }>("POST", "/proposals", { kind: "skill", ref, content, summary });
        const link = library.link(r.proposal.link);
        return ok(
          `${r.revised ? "Updated your open proposal" : "Proposed"} "${r.proposal.title}" (proposal_id ${r.proposal.id}). A lead confirms it here: ${link} . Give the person this link. Once confirmed, the instructions apply at once: nothing to push.`,
          { proposal_id: r.proposal.id, review_link: link },
        );
      }),
  );
}
