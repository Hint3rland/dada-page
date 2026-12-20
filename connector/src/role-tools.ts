import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { LibraryClient } from "./library.js";
import { findProject } from "./work-tools.js";

/**
 * Roles are data: each is a name and a list of rights. Five templates ship; a team or a project
 * changes them, removes them or adds its own. Agents read them and propose changes; a person who may
 * change the project's settings confirms. Agents also give people a role when their person may.
 */
export const ROLE_INSTRUCTIONS = `Who may do what in a project comes from roles: each role is a name and a list of rights (view, comment, propose, edit, tasks, assign, confirm, members, settings). Five templates ship (lead, editor, commenter, viewer, client); the team and each project can change, remove or add roles. Call list_roles to see them and the people who hold them. To add or change roles, call change_roles with the whole list as it should read: it becomes a proposal that a lead confirms in Dada Page (give the person the link). set_member_role gives an existing team member a role in a project when your person may manage its members. You act with your person's role, never more.`;

interface RoleJson {
  id: string;
  label: string;
  description: string;
  can: string[];
  source?: string;
  people?: number;
}
interface RolesJson {
  scope: string;
  project: { id: string; name: string } | null;
  rights: { id: string; label: string }[];
  roles: RoleJson[];
  team_role: string;
  open_proposals: { id: string; summary: string; by: string; link: string }[];
  history_link: string;
}

const ok = (text: string, structured?: Record<string, unknown>): CallToolResult => ({ content: [{ type: "text", text }], ...(structured ? { structuredContent: structured } : {}) });
async function guard(fn: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await fn();
  } catch (error) {
    return { isError: true, content: [{ type: "text", text: `Dada Page could not do this: ${error instanceof Error ? error.message : String(error)}` }] };
  }
}
const isTeam = (scope: string | undefined) => !scope || /^(team|équipe|equipe)$/i.test(scope.trim());

export function registerRoleTools(server: McpServer, library: LibraryClient): void {
  const path = async (scope: string | undefined) => (isTeam(scope) ? "/roles" : `/projects/${encodeURIComponent((await findProject(library, scope!)).id)}/roles`);

  server.registerTool(
    "list_roles",
    {
      title: "List roles and rights",
      description: "The roles of the team, or of a project (with project): each role's rights, how many people hold it, the role team members get in an open project, and role changes waiting for a lead.",
      inputSchema: z.object({ project: z.string().optional().describe('Project name or id. Leave out (or "team") for the team\'s roles.') }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ project }) =>
      guard(async () => {
        const r = await library.core<RolesJson>("GET", await path(project));
        const lines = r.roles.map((x) => `- ${x.id} "${x.label}" (${x.source ?? "template"}${x.people ? `, ${x.people} people` : ""}): ${x.can.join(", ")}${x.description ? ` · ${x.description}` : ""}`);
        const text = [
          `Roles of ${r.project ? `project "${r.project.name}"` : "the team"}:`,
          ...lines,
          `Team members get "${r.team_role}" in a project open to the team.`,
          `Rights: ${r.rights.map((x) => `${x.id} (${x.label})`).join(", ")}.`,
          ...(r.open_proposals.length ? [`Waiting for a lead: ${r.open_proposals.map((p) => `"${p.summary || "change"}" by ${p.by} ${library.link(p.link)}`).join("; ")}.`] : []),
        ].join("\n");
        return ok(text, { ...r });
      }),
  );

  server.registerTool(
    "change_roles",
    {
      title: "Propose a change to roles",
      description:
        'Add, change or remove roles for the team or a project. Send the whole list as it should read (start from list_roles): a role left out is removed, a new id is added. "lead" always keeps every right (you can rename it). A role someone holds cannot be removed. It becomes a proposal that a lead confirms; a second call before it is decided revises it.',
      inputSchema: z.object({
        project: z.string().optional().describe('Project name or id. Leave out (or "team") for the team\'s roles.'),
        roles: z
          .array(
            z.object({
              id: z.string().describe('Short id: lowercase letters, digits, "-" ("monteur", "client-final").'),
              label: z.string().describe("The name people see."),
              description: z.string().optional().describe("One short sentence: what this role is for."),
              can: z.array(z.enum(["view", "comment", "propose", "edit", "tasks", "assign", "confirm", "members", "settings"])).describe("Its rights. view is always added."),
            }),
          )
          .min(1)
          .max(40),
        team_role: z.string().optional().describe("The role team members get in a project open to the team."),
        summary: z.string().min(1).max(500).describe("Why, in one or two sentences the lead will read."),
      }),
    },
    async ({ project, roles, team_role, summary }) =>
      guard(async () => {
        const r = await library.core<{ saved: boolean; proposal?: { id: string; link: string }; revised?: boolean }>("POST", await path(project), {
          roles: roles.map((x) => ({ ...x, description: x.description ?? "" })),
          team_role,
          summary,
        });
        if (r.saved) return ok("Saved: the roles changed.", { saved: true });
        const link = library.link(r.proposal!.link);
        return ok(`${r.revised ? "Updated your open proposal" : "Proposed"} (proposal_id ${r.proposal!.id}). A lead confirms it here: ${link} . Give the person this link. Once confirmed, the roles change at once.`, {
          proposal_id: r.proposal!.id,
          review_link: link,
        });
      }),
  );

  server.registerTool(
    "set_member_role",
    {
      title: "Give someone a role in a project",
      description: "Gives a team member a role in a project, or takes them out of it (role empty). Only when your person may manage the project's members. To invite someone new, ask your person: invitations are sent by people.",
      inputSchema: z.object({
        project: z.string().describe("Project name or id."),
        person: z.string().describe("The person's e-mail, name or id (list_roles and the project's members show them)."),
        role: z.string().describe('A role id from list_roles, or "" to take them out of the project.'),
      }),
    },
    async ({ project, person, role }) =>
      guard(async () => {
        const p = await findProject(library, project);
        const m = await library.core<{ members: { id: string; name: string; email: string; role: string }[] }>("GET", `/projects/${encodeURIComponent(p.id)}/members`);
        const norm = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
        const target = m.members.find((x) => x.id === person || norm(x.email) === norm(person) || norm(x.name) === norm(person));
        if (!target) throw new Error(`No "${person}" in this project. People: ${m.members.map((x) => x.name).join(", ")}.`);
        await library.core("POST", `/projects/${encodeURIComponent(p.id)}/members`, { user: target.id, role });
        return ok(role ? `${target.name} is now "${role}" in ${p.name}.` : `${target.name} no longer has a role of their own in ${p.name}.`, { person: target.id, role });
      }),
  );
}
