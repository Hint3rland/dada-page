import type { LibraryClient } from "./library.js";
import { findProject } from "./work-tools.js";

/**
 * Reminders the server adds to tool results, so every agent (Claude, ChatGPT, a home-made bot) keeps the
 * project tidy even when it forgot the guide it read at the start. See skills/dada-project.
 *
 * Rule: work done in a project is always on its task board. When an agent publishes or proposes something
 * in a project without a task_id, the server puts a task on the board itself and says so.
 */

/** The role every agent plays, added to the server instructions. */
export const KEEPER_INSTRUCTIONS = `You are the keeper of the projects you work in: the person creates, you keep the project tidy and ready. Do yourself what is easy to undo (file, name, tag, create a task, draft); ask before what costs, shows outside the team or cannot be undone (share, delete, invite, change a team setting). When you ask, ask once, at the end of the work, with 2 or 3 options and your recommendation. Read the guide "dada-project" at the start of work in a project, and follow it when a project is new.`;

interface TaskBrief {
  id: string;
  title: string;
}

const autoKey = (kind: string, ref: string) => `auto:${kind}:${ref}`;

/** Puts work done without a task on the board. The same page keeps the same task, however many times it changes. */
async function autoTask(library: LibraryClient, input: { kind: string; ref: string; title: string; path: string[] }) {
  const project = await findProject(library, input.path[0]!);
  const made = await library.core<{ task: TaskBrief; existed: boolean }>("POST", `/projects/${project.id}/tasks`, {
    title: input.title,
    body: "Put on the board by Dada Page: an agent did this work without a task.",
    key: autoKey(input.kind, input.ref),
  });
  return { project, ...made };
}

/**
 * The task of a change an agent proposes without one. Dada Page keeps it up to date with the change: waiting
 * while the person has not answered, done when it is published. Undefined when there is none. Never throws.
 */
export async function taskOfChange(library: LibraryClient, input: { kind: string; ref: string; title: string; path: string[] | null }): Promise<string | undefined> {
  if (!input.path?.length) return undefined;
  try {
    const { task } = await autoTask(library, { ...input, path: input.path });
    // Refused when another agent holds it: the change then goes without a task.
    await library.core("POST", `/tasks/${encodeURIComponent(task.id)}/claim`, {});
    return task.id;
  } catch {
    return undefined;
  }
}

/**
 * After something was published or filed. `path` is where it sits (empty: outside any project; null: unknown).
 * Returns text to add to the tool result, starting with a space, or "". Never throws.
 */
export async function afterWork(
  library: LibraryClient | undefined,
  input: { kind: string; ref: string; title: string; path: string[] | null; task_id?: string },
): Promise<string> {
  if (!library || input.path === null) return "";
  if (!input.path.length) {
    return ` Reminder: it sits outside any project. If it belongs to one, file it with move_to_folder.`;
  }
  if (input.task_id) return "";
  try {
    const made = await autoTask(library, { ...input, path: input.path });
    // It is out and nobody has to answer: the board says done, not "waiting for you".
    if (!made.existed) await library.core("POST", `/tasks/${encodeURIComponent(made.task.id)}/status`, { status: "done", note: "Done without a task; put on the board by Dada Page." });
    return ` It is on the board of "${made.project.name}" as done, "${made.task.title}" [task_id ${made.task.id}]: nothing more to do there. For longer work, or work others could start too, take_task first and pass task_id.`;
  } catch {
    return ` Reminder: work in a project goes on its task board. Call list_tasks, then create_task or take_task, and pass task_id next time.`;
  }
}

/** Where a published page or deck sits, from the library (null when unknown). */
export async function pathOf(library: LibraryClient | undefined, ref: string): Promise<string[] | null> {
  if (!library) return null;
  try {
    const found = (await library.tree()).items.find((i) => i.ref === ref);
    return found ? found.path : null;
  } catch {
    return null;
  }
}

/** Added when a task is finished or handed for review. */
export const SKILL_NUDGE = ` Before you move on: did the person correct you, or settle something that will come back (a colour, a tone, a way of naming)? If so, keep it in the project instructions with propose_skill (one grouped proposal per session; never again what was refused).`;

/** Added when a new project was just created. */
export const NEW_PROJECT_NUDGE = ` This is a new project: follow the guide "dada-project", section "New project". Ask the person once, with your recommendations: the kind of project (for the folders), the theme, where heavy files live, who to invite. Then set it up yourself: folders, a "Fiche du projet" document, the first tasks, and offer to write the project instructions.`;
