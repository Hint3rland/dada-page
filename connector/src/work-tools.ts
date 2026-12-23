import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { CHAT_META, publishConfirmed, registerAnswerProposal, type ChatMeta } from "./chat-confirm.js";
import type { ArtifactServerClient } from "./artifact-server.js";
import type { LibraryClient } from "./library.js";
import { afterWork, pathOf, SKILL_NUDGE } from "./reminders.js";
import { checkRules, checksField, questionField } from "./rule-checks.js";

/**
 * Projects, tasks and proposals: how agents work together without stepping on each other.
 * Rules: take a task before working on it (one holder at a time; it frees itself after 30 minutes of
 * silence), never change a published page or deck directly (propose; a person confirms; then push).
 */
export const WORK_INSTRUCTIONS = `Teams work in projects. Each project has a task board shared by people and agents.
Before you work on something in a project, call list_tasks (it also says what the project lacks for someone else to take it over; check_project gives the details): if a task already covers it, take_task it (only one worker holds a task; if someone holds it, do not do the same work). If none does, create_task then take_task. Pass the task_id when you publish or edit.
A task can be for someone (a person or an agent): do not take a task that is for someone else. Tasks marked "for you" are yours to do.
To change a page or deck, always work on the one that exists: publish_page with its page_id, or edit_deck. Never publish a new page to change an old one (only when the person asks for a separate copy: new_page: true). Your change is a draft until the person says yes. Ask them in the chat, in one plain sentence; a simple "yes" is enough, then call answer_proposal with their words and it is published behind the same link. Give a link to look at only when the change is visual (to_look_at: true): never send someone to a page to confirm something they cannot see there. Publishing again with the same page_id updates your draft. If check_proposals shows one confirmed but not published, call push_proposal.
When you finish, update_task to "review" (waiting for a person) or "done".
Work done in a project without a task_id is put on its board by Dada Page anyway, and the result tells you so: take the task first instead.`;

interface ProjectJson {
  id: string;
  name: string;
  open_tasks: number;
  open_proposals: number;
  link: string;
}
interface TaskJson {
  id: string;
  title: string;
  status: string;
  status_label: string;
  holder: { id: string; name: string } | null;
  assignee?: { id: string; name: string } | null;
  waits_for: { id: string; title: string }[];
  link: string;
}
interface ProposalJson {
  id: string;
  kind: string;
  ref: string;
  title: string;
  summary: string;
  status: string;
  status_label: string;
  by: string;
  decided_by: string | null;
  link: string;
}

const ok = (text: string, structured?: Record<string, unknown>): CallToolResult => ({ content: [{ type: "text", text }], ...(structured ? { structuredContent: structured } : {}) });
async function guard(fn: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await fn();
  } catch (error) {
    return { isError: true, content: [{ type: "text", text: `Dada Page could not do this: ${error instanceof Error ? error.message : String(error)}` }] };
  }
}

/** A project by id or by name (case and accents ignored). */
export async function findProject(library: LibraryClient, idOrName: string): Promise<ProjectJson> {
  const { projects } = await library.core<{ projects: ProjectJson[] }>("GET", "/projects");
  const norm = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
  const found = projects.find((p) => p.id === idOrName) ?? projects.find((p) => norm(p.name) === norm(idOrName));
  if (!found) throw new Error(`No project "${idOrName}". Projects: ${projects.map((p) => p.name).join(", ") || "none yet"}.`);
  return found;
}

interface Who { id: string; name: string; owner?: string }
interface TeamMember { id: string; name: string; kind: "person" | "agent" }

/** "for you" when the task is for this agent or for the person it acts for. */
const forLabel = (t: TaskJson, you?: Who) =>
  !t.assignee ? "" : you && (t.assignee.id === you.id || t.assignee.id === you.owner) ? " · for you" : ` · for ${t.assignee.name}`;

/** A task as the agent and the chat card get it: ids, state, who holds it, a full link. */
export const taskData = (library: LibraryClient, t: TaskJson, you?: Who) => ({
  task_id: t.id,
  title: t.title,
  status: t.status,
  status_label: t.status_label,
  holder: t.holder?.name ?? null,
  for: t.assignee?.name ?? null,
  for_you: !!(t.assignee && you && (t.assignee.id === you.id || t.assignee.id === you.owner)),
  waits_for: t.waits_for.map((w) => ({ task_id: w.id, title: w.title })),
  link: library.link(t.link),
});

const taskLine = (t: TaskJson, you?: Who) =>
  `- [${t.status_label}] "${t.title}" [task_id ${t.id}]${forLabel(t, you)}${t.holder ? ` · held by ${t.holder.name}` : " · free"}${t.waits_for.length ? ` · waits for ${t.waits_for.map((w) => `"${w.title}"`).join(", ")}` : ""}`;

export const lookField = z
  .boolean()
  .optional()
  .describe("When changing something already published: true only when the person should see the change to judge it (new design, layout, images). Leave out for text, fixes, speed or anything invisible: they just say yes in the chat.");

/** Propose a change to a published page or deck instead of publishing it. */
export async function proposeChange(
  library: LibraryClient,
  input: { kind: "page" | "deck"; ref: string; title: string; content: string; summary?: string; task_id?: string; render?: string; focus?: string; to_look_at?: boolean },
): Promise<CallToolResult> {
  // The ticket lets the person keep or refuse it from the chat; it stays out of what the model reads.
  const r = await library.core<{ proposal: ProposalJson; revised: boolean; chat_ticket?: string; can_say_yes?: boolean }>("POST", "/proposals", { ...input, to_look_at: undefined, chat_ticket: true });
  const link = library.link(r.proposal.link);
  const board = r.revised ? "" : await afterWork(library, { kind: "proposal", ref: r.proposal.id, title: r.proposal.title, path: await pathOf(library, input.ref), task_id: input.task_id });
  // A plain yes in the chat is enough, unless someone else has to confirm. The link only when there is something to see.
  const look = input.to_look_at === true;
  const next =
    r.can_say_yes === false
      ? `Your person cannot confirm this one: someone in charge of the project does it here: ${link}`
      : `Now ask the person in this chat, in their language: one plain sentence on what changes for them, then whether to publish. A simple "yes" is enough. ${
          look ? `They need to see it first: give this link with the question: ${link}` : "There is nothing to look at: do not send them to a page or give a link to confirm."
        } If your app shows a card with buttons, they can press one instead. When they answer, call answer_proposal with their words; never answer for them. Several changes waiting: ask once for all.`;
  const result = ok(
    `${r.revised ? "Updated your open proposal" : "Proposed the change"} to "${r.proposal.title}" (proposal_id ${r.proposal.id}). It is not published yet; people who have the page open see your draft live. ${next} Publishing again with the same page_id updates this draft.${board}`,
    { proposal_id: r.proposal.id, page_id: input.ref, name: r.proposal.title, status: r.proposal.status, review_link: link, summary: r.proposal.summary || input.summary || "", kind: input.kind, to_look_at: look },
  );
  if (r.chat_ticket) {
    const chat: ChatMeta = { proposal_id: r.proposal.id, ticket: r.chat_ticket, ...(input.kind === "deck" && input.render ? { preview_html: input.render } : {}) };
    result._meta = { [CHAT_META]: chat };
  }
  return result;
}

interface ReadinessJson {
  ready: boolean;
  ok: number;
  total: number;
  summary: string;
  checks: { id: string; state: string; label: string; fix_by: string; things: { title: string; link: string; note?: string }[] }[];
  for_agent: string;
  link: string;
}

/** One line under the task board when the project is not ready to hand over. "" when it is, or when the server cannot say. */
async function readinessNote(library: LibraryClient, projectId: string): Promise<string> {
  try {
    const r = await library.core<ReadinessJson>("GET", `/projects/${projectId}/readiness`);
    if (r.ready) return "";
    const left = r.checks.filter((c) => c.state !== "ok").map((c) => c.label.toLowerCase());
    return `\n\nReady to hand over: ${r.ok} of ${r.total}. To look at: ${left.join(", ")}. Call check_project for what to do; fix yourself what is easy to undo.`;
  } catch {
    return "";
  }
}

export function registerWorkTools(server: McpServer, client: ArtifactServerClient, library: LibraryClient, editorBase?: string): void {
  server.registerTool(
    "list_tasks",
    {
      title: "List tasks",
      description: "The task board of a project (who holds what, what waits for what). Without project: the projects and how many tasks each has open.",
      inputSchema: z.object({ project: z.string().optional().describe("Project name or id.") }),
    },
    async ({ project }) =>
      guard(async () => {
        if (!project) {
          const { projects } = await library.core<{ projects: ProjectJson[] }>("GET", "/projects");
          return ok(projects.length ? projects.map((p) => `- ${p.name} [project_id ${p.id}] · ${p.open_tasks} open task(s), ${p.open_proposals} proposal(s) waiting`).join("\n") : "No projects yet.", {
            projects: projects.map((p) => ({ project_id: p.id, name: p.name, open_tasks: p.open_tasks, open_proposals: p.open_proposals, link: library.link(p.link) })),
          });
        }
        const p = await findProject(library, project);
        const { tasks, you } = await library.core<{ tasks: TaskJson[]; you?: Who }>("GET", `/projects/${p.id}/tasks`);
        return ok(`Project "${p.name}":\n${tasks.length ? tasks.map((t) => taskLine(t, you)).join("\n") : "No tasks yet."}${await readinessNote(library, p.id)}`, {
          project: { project_id: p.id, name: p.name, link: library.link(p.link) },
          tasks: tasks.map((t) => taskData(library, t, you)),
        });
      }),
  );

  server.registerTool(
    "check_project",
    {
      title: "Check a project is ready to hand over",
      description:
        "Can another person of the team, or their agent, take this project over without asking? Dada checks the project's method (skill), where its sources live, its theme, pages linked as tabs, tasks with someone in charge, tasks and proposals waiting for a person. Says what you can fix yourself and what needs a person. Call it at the start of work in a project, and before you end a session.",
      inputSchema: z.object({ project: z.string().describe("Project name or id.") }),
    },
    async ({ project }) =>
      guard(async () => {
        const p = await findProject(library, project);
        const r = await library.core<ReadinessJson>("GET", `/projects/${p.id}/readiness`);
        return ok(r.for_agent, { ready: r.ready, ok: r.ok, total: r.total, checks: r.checks.map((c) => ({ id: c.id, state: c.state, fix_by: c.fix_by, things: c.things })), link: r.link });
      }),
  );

  server.registerTool(
    "create_task",
    {
      title: "Create a task",
      description: "Add a task to a project's board. Pass key (a short stable name) to avoid duplicates: the same key returns the existing task.",
      inputSchema: z.object({
        project: z.string().describe("Project name or id."),
        title: z.string().min(1).max(200),
        body: z.string().max(4000).optional(),
        depends_on: z.array(z.string()).optional().describe("task_ids that must be done first."),
        key: z.string().max(120).optional(),
        for: z.string().optional().describe('Who the task is for: a person\'s or an agent\'s name (or id), or "me" for yourself. Leave out for the whole team.'),
      }),
    },
    async ({ project, for: forWho, ...rest }) =>
      guard(async () => {
        const p = await findProject(library, project);
        let assignee: string | undefined;
        if (forWho) {
          const { team = [], you } = await library.core<{ team?: TeamMember[]; you?: Who }>("GET", `/projects/${p.id}/tasks`);
          const norm = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
          const want = norm(forWho);
          const found =
            want === "me" || want === "moi"
              ? you && team.find((m) => m.id === you.id)
              : (team.find((m) => m.id === forWho) ?? team.find((m) => norm(m.name) === want) ?? team.find((m) => norm(m.name).startsWith(want)));
          if (!found) throw new Error(`No one called "${forWho}" in the team. Team: ${team.map((m) => m.name).join(", ")}.`);
          assignee = found.id;
        }
        const r = await library.core<{ task: TaskJson; existed: boolean }>("POST", `/projects/${p.id}/tasks`, { ...rest, assignee });
        return ok(`${r.existed ? "This task already exists" : "Created"}: ${taskLine(r.task).slice(2)}`, { task: taskData(library, r.task), existed: r.existed, project: p.name });
      }),
  );

  server.registerTool(
    "take_task",
    {
      title: "Take a task",
      description:
        "Take a task before working on it. Refused if someone else holds it or if it waits for another task. Taking it again renews your hold (30 minutes). The rules of the team and the project for taking a task are checked first (checks).",
      inputSchema: z.object({ task_id: z.string(), checks: checksField, question_id: questionField }),
    },
    async ({ task_id, checks, question_id }) =>
      guard(async () => {
        const id = encodeURIComponent(task_id);
        // Dada Page finds the task's title and project itself.
        const ruleNote = await checkRules(library, { moment: "take", title: "", task_id, checks, question_id });
        const r = await library.core<{ task: TaskJson }>("POST", `/tasks/${id}/claim`, {});
        return ok(`You hold this task now: ${taskLine(r.task).slice(2)}${ruleNote}`, { task: taskData(library, r.task) });
      }),
  );

  server.registerTool(
    "update_task",
    {
      title: "Update a task",
      description:
        'Change a task\'s status ("todo", "doing", "review", "done"), leave a note for the team, or release it (release: true). Handing it back ("review" or "done") checks the rules of the team and the project first (checks).',
      inputSchema: z.object({
        task_id: z.string(),
        status: z.enum(["todo", "doing", "review", "done"]).optional(),
        note: z.string().max(2000).optional(),
        release: z.boolean().optional(),
        checks: checksField,
        question_id: questionField,
      }),
    },
    async ({ task_id, status, note, release, checks, question_id }) =>
      guard(async () => {
        const id = encodeURIComponent(task_id);
        let ruleNote = "";
        if (status === "review" || status === "done") ruleNote = await checkRules(library, { moment: "hand", title: "", task_id, checks, question_id });
        if (note && !status) await library.core("POST", `/tasks/${id}/note`, { text: note });
        if (status) await library.core("POST", `/tasks/${id}/status`, { status, note });
        if (release) await library.core("POST", `/tasks/${id}/release`, {});
        const r = await library.core<{ task: TaskJson }>("GET", `/tasks/${id}`);
        return ok(taskLine(r.task).slice(2) + ruleNote + (status === "done" || status === "review" ? SKILL_NUDGE : ""), { task: taskData(library, r.task) });
      }),
  );

  server.registerTool(
    "check_proposals",
    {
      title: "Check my proposals",
      description: "Your proposals and their state: waiting for a person (ask them in the chat, then answer_proposal), confirmed (push them with push_proposal), refused, or published.",
      inputSchema: z.object({}),
    },
    async () =>
      guard(async () => {
        const { proposals } = await library.core<{ proposals: ProposalJson[] }>("GET", "/proposals?mine=1&status=open,confirmed,refused");
        if (!proposals.length) return ok("No proposals waiting.", { proposals: [] });
        return ok(
          proposals
            .map((p) => `- [${p.status_label}] "${p.title}"${p.summary ? `: ${p.summary}` : ""} [proposal_id ${p.id}]${p.status === "confirmed" ? ` · confirmed by ${p.decided_by}: call push_proposal` : ""} · ${library.link(p.link)}`)
            .join("\n"),
          {
            proposals: proposals.map((p) => ({
              proposal_id: p.id,
              kind: p.kind,
              ref: p.ref,
              title: p.title,
              summary: p.summary,
              status: p.status,
              status_label: p.status_label,
              decided_by: p.decided_by,
              link: library.link(p.link),
            })),
          },
        );
      }),
  );

  registerAnswerProposal(server, client, library, editorBase);

  server.registerTool(
    "push_proposal",
    {
      title: "Publish a confirmed proposal",
      description: "Publish a proposal a person confirmed: the page or deck gets the new version behind the same link, and the history records who proposed and who confirmed.",
      inputSchema: z.object({ proposal_id: z.string() }),
    },
    async ({ proposal_id }) =>
      guard(async () => {
        const { result: r, proposal } = await publishConfirmed(library, client, proposal_id, editorBase);
        return ok(`Published "${r.name}" (version ${r.versionNumber}), confirmed by ${proposal.decided_by}. Link: ${r.links.review}`, {
          proposal_id,
          status: "published",
          page_id: r.pageId,
          name: r.name,
          version_number: r.versionNumber,
          review_link: r.links.review,
          kind: proposal.kind,
        });
      }),
  );
}
