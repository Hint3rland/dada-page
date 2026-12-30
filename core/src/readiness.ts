/**
 * "Prêt à reprendre": can another person of the team, or their agent, take this project over tomorrow?
 *
 * Dada looks at the project itself and lists what is missing: the method (project skill), where the
 * sources live, the theme, pages that belong together but have no tabs, tasks with no one in charge,
 * tasks and proposals that wait for a person. Agents get it at the start of their work (list_tasks,
 * check_project); people see it in Réglages du projet > Reprise.
 *
 * The check only reads. It never changes the project.
 */
import { tr } from "./lang/index.ts";

export type CheckState = "ok" | "warn" | "todo";

/** One thing a check points at: a folder, a task, a proposal. */
export interface CheckThing {
  title: string;
  link: string;
  /** A short note: "attend « Repérages »", "depuis 3 jours". */
  note?: string;
}

export interface ReadinessCheck {
  id: "skill" | "sources" | "theme" | "tabs" | "owners" | "blocked" | "review" | "proposals";
  /** In French, for people. */
  label: string;
  state: CheckState;
  /** One sentence in French: what Dada found. */
  detail: string;
  things: CheckThing[];
  /** Who can fix it: an agent alone (easy to undo), or a person (choice, validation). */
  fix_by: "agent" | "person";
  /** In English, for agents: what to do about it. Empty when the check is fine. */
  agent_hint: string;
}

export interface Readiness {
  project: { id: string; name: string };
  ready: boolean;
  ok: number;
  total: number;
  /** One line in French: "Prêt à reprendre : 5 sur 8." */
  summary: string;
  checks: ReadinessCheck[];
  checked_at: string;
}

/** What Dada knows about a project, gathered by readinessFacts(). Plain data, so the rules are easy to test. */
export interface ReadinessFacts {
  project: { id: string; name: string };
  skill: { content: string } | null;
  folders: { id: string; name: string; parent_id: string | null }[];
  items: { id: string; title: string; folder_id: string | null }[];
  /** The folders that are sets, with the item ids of their tabs. */
  sets: { folder_id: string; item_ids: string[] }[];
  /** The theme chosen for the project or one of its folders, if any. */
  theme: { name: string; folder_id: string } | null;
  /** Where the files live (Réglages du projet > Stockage). Null when the server has no storage settings. */
  places: { name: string; backup: string | null }[] | null;
  tasks: {
    id: string;
    title: string;
    status: "todo" | "doing" | "review" | "done";
    assignee: string | null;
    holder: string | null;
    updated_at: string;
    waits_for: string[];
  }[];
  proposals: { id: string; title: string; kind: string; created_at: string }[];
}

/** A folder named like this holds the project's sources, even when no storage place is declared. */
const SOURCES_NAME = /\b(sources?|r[ée]f[ée]rences?|ressources?|brief|documentation|archives?)\b/i;

const DAY = 86_400_000;

/** "aujourd'hui", "depuis 1 jour", "depuis 3 jours". */
function since(iso: string, now: Date): string {
  const days = Math.floor((now.getTime() - Date.parse(iso)) / DAY);
  return days < 1 ? tr("aujourd'hui") : tr`depuis ${days} jour${days > 1 ? "s" : ""}`;
}

const plural = (n: number, one: string, many: string) => `${n} ${n > 1 ? many : one}`;
const quote = (s: string) => tr`« ${s} »`;
const listOf = (names: string[], max = 3) =>
  names.length <= max ? names.map(quote).join(", ") : tr`${names.slice(0, max).map(quote).join(", ")} et ${names.length - max} autre${names.length - max > 1 ? "s" : ""}`;

/**
 * A skill that still holds only the starter's empty bullets says nothing to the next agent.
 * Filled: at least one line of real text outside the front matter and the headings.
 */
export function skillIsFilled(content: string): boolean {
  const body = content.replace(/^---\n[\s\S]*?\n---\n?/, "");
  return body.split("\n").some((line) => {
    const t = line.trim();
    return t !== "" && !t.startsWith("#") && t !== "-" && t !== "*";
  });
}

export function assessReadiness(f: ReadinessFacts, now = new Date()): Readiness {
  const pid = f.project.id;
  const checks: ReadinessCheck[] = [];
  const open = f.tasks.filter((t) => t.status !== "done");
  const taskLink = (id: string) => `/id/tasks/${id}`;
  const folderLink = (id: string) => `/id/library/f/${id}`;

  // 1. The method: the project's skill, written.
  if (!f.skill)
    checks.push({
      id: "skill",
      label: tr("Méthode du projet"),
      state: "todo",
      detail: tr("Pas d'instructions pour ce projet : le prochain agent ne saura pas comment on y travaille."),
      things: [],
      fix_by: "agent",
      agent_hint: "The project has no instructions. Write them from what you know (colours, presentation, tone, how files and versions are named, who decides what) and send them with propose_skill. A lead confirms them.",
    });
  else if (!skillIsFilled(f.skill.content))
    checks.push({
      id: "skill",
      label: tr("Méthode du projet"),
      state: "warn",
      detail: tr("Les instructions du projet existent mais elles sont encore vides."),
      things: [],
      fix_by: "agent",
      agent_hint: "The project instructions are still the empty starter. Fill them from what you know and send them with propose_skill.",
    });
  else checks.push({ id: "skill", label: tr("Méthode du projet"), state: "ok", detail: tr("Les instructions du projet sont écrites."), things: [], fix_by: "agent", agent_hint: "" });

  // 2. Sources: where the files live, or a folder that holds them.
  const sourceFolders = f.folders.filter((x) => SOURCES_NAME.test(x.name));
  const places = f.places ?? [];
  const noCopy = places.filter((p) => !p.backup);
  if (places.length && noCopy.length)
    checks.push({
      id: "sources",
      label: tr("Sources et fichiers"),
      state: "warn",
      detail: tr`${noCopy.length > 1 ? tr`${noCopy.length} lieux n'ont` : tr`${quote(noCopy[0]!.name)} n'a`} pas de copie déclarée.`,
      things: [],
      fix_by: "person",
      agent_hint: `Some places have no copy declared (${noCopy.map((p) => p.name).join(", ")}). Ask the person where their copy is, then say it with report_setup (backup).`,
    });
  else if (places.length || sourceFolders.length)
    checks.push({
      id: "sources",
      label: tr("Sources et fichiers"),
      state: "ok",
      detail: places.length ? tr`On sait où sont les fichiers (${plural(places.length, "lieu", "lieux")}).` : tr`Les sources sont dans ${listOf(sourceFolders.map((x) => x.name))}.`,
      things: [],
      fix_by: "agent",
      agent_hint: "",
    });
  else
    checks.push({
      id: "sources",
      label: tr("Sources et fichiers"),
      state: "todo",
      detail: tr("On ne sait pas où sont les sources du projet (disques, Drive, références)."),
      things: [],
      fix_by: "agent",
      agent_hint: `Nobody said where the project's sources live. Declare each disk, folder or Drive with report_setup (with its copy), or file the references in a folder named "Sources".`,
    });

  // 3. The theme: the project's own, so every new page looks the same.
  if (f.theme) checks.push({ id: "theme", label: tr("Thème"), state: "ok", detail: tr`Le projet a son thème : ${f.theme.name}.`, things: [], fix_by: "person", agent_hint: "" });
  else
    checks.push({
      id: "theme",
      label: tr("Thème"),
      state: "warn",
      detail: tr("Pas de thème propre : les pages suivent celui de l'équipe."),
      things: [],
      fix_by: "person",
      agent_hint: "The project has no theme of its own. If its pages share colours and fonts, make a theme from them with save_theme and ask an admin to choose it for the project (Settings > Themes). Ask once; if the person says the team theme is fine, say so in the project instructions.",
    });

  // 4. Pages that belong together, linked as tabs (a set).
  const tabbed = new Map(f.sets.map((s) => [s.folder_id, new Set(s.item_ids)] as const));
  const loose = f.folders
    .map((folder) => {
      const here = f.items.filter((i) => i.folder_id === folder.id);
      const tabs = tabbed.get(folder.id);
      const out = tabs ? here.filter((i) => !tabs.has(i.id)) : here;
      return { folder, here, out, isSet: !!tabs };
    })
    .filter((x) => x.here.length >= 2 && x.out.length > 0);
  if (!loose.length)
    checks.push({
      id: "tabs",
      label: tr("Pages reliées en onglets"),
      state: "ok",
      detail: f.sets.length ? `${plural(f.sets.length, "ensemble a ses onglets", "ensembles ont leurs onglets")}.` : tr("Rien à relier pour l'instant."),
      things: [],
      fix_by: "agent",
      agent_hint: "",
    });
  else
    checks.push({
      id: "tabs",
      label: tr("Pages reliées en onglets"),
      state: "todo",
      detail: tr`${loose.length > 1 ? tr`${loose.length} dossiers ont` : tr("1 dossier a")} plusieurs pages sans onglets entre elles.`,
      things: loose.map((x) => ({
        title: x.folder.name,
        link: folderLink(x.folder.id),
        note: x.isSet ? `${plural(x.out.length, tr("page hors des onglets"), tr("pages hors des onglets"))}` : plural(x.here.length, "page", "pages"),
      })),
      fix_by: "agent",
      agent_hint: `These folders hold pages that belong together but are not linked as tabs: ${loose.map((x) => `"${x.folder.name}"`).join(", ")}. Make each one a set with make_set (or add_tab for a page missing from a set). It is easy to undo.`,
    });

  // 5. Every open task has someone in charge.
  if (!f.tasks.length)
    checks.push({
      id: "owners",
      label: tr("Tâches et responsables"),
      state: "todo",
      detail: tr("Le tableau des tâches est vide : rien ne dit ce qui reste à faire."),
      things: [],
      fix_by: "agent",
      agent_hint: "The task board is empty. Put what is left to do on it with create_task, each one for someone (for).",
    });
  else {
    const orphans = open.filter((t) => (t.status === "todo" || t.status === "doing") && !t.assignee && !t.holder);
    checks.push(
      orphans.length
        ? {
            id: "owners",
            label: tr("Tâches et responsables"),
            state: "todo",
            detail: tr`${orphans.length > 1 ? tr`${orphans.length} tâches n'ont` : tr("1 tâche n'a")} pas de responsable.`,
            things: orphans.map((t) => ({ title: t.title, link: taskLink(t.id) })),
            fix_by: "person",
            agent_hint: `These open tasks have no one in charge: ${orphans.map((t) => `"${t.title}" [task_id ${t.id}]`).join(", ")}. Ask the person once who takes each one (suggest names), then set it with update_task (for).`,
          }
        : { id: "owners", label: tr("Tâches et responsables"), state: "ok", detail: tr("Chaque tâche ouverte a un responsable."), things: [], fix_by: "person", agent_hint: "" },
    );
  }

  // 6. Blocked tasks: they wait for another task that is not done.
  const blocked = open.filter((t) => t.waits_for.length);
  checks.push(
    blocked.length
      ? {
          id: "blocked",
          label: tr("Tâches bloquées"),
          state: "warn",
          detail: tr`${blocked.length > 1 ? tr`${blocked.length} tâches attendent` : tr("1 tâche attend")} une autre tâche.`,
          things: blocked.map((t) => ({ title: t.title, link: taskLink(t.id), note: tr`attend ${listOf(t.waits_for, 2)}` })),
          fix_by: "person",
          agent_hint: `These tasks wait for others: ${blocked.map((t) => `"${t.title}" waits for ${t.waits_for.map((w) => `"${w}"`).join(", ")}`).join("; ")}. Tell the person what unblocks them.`,
        }
      : { id: "blocked", label: tr("Tâches bloquées"), state: "ok", detail: tr("Aucune tâche bloquée."), things: [], fix_by: "person", agent_hint: "" },
  );

  // 7. Tasks waiting for a person to validate them.
  const toReview = open.filter((t) => t.status === "review").sort((a, b) => a.updated_at.localeCompare(b.updated_at));
  checks.push(
    toReview.length
      ? {
          id: "review",
          label: tr("Tâches à valider"),
          state: "warn",
          detail: tr`${toReview.length > 1 ? tr`${toReview.length} tâches attendent` : tr("1 tâche attend")} une validation, la plus ancienne ${since(toReview[0]!.updated_at, now)}.`,
          things: toReview.map((t) => ({ title: t.title, link: taskLink(t.id), note: since(t.updated_at, now) })),
          fix_by: "person",
          agent_hint: `${toReview.length} task(s) wait for a person to validate them. Do not redo them. Give the person the list with links, oldest first, in one message.`,
        }
      : { id: "review", label: tr("Tâches à valider"), state: "ok", detail: tr("Aucune tâche n'attend de validation."), things: [], fix_by: "person", agent_hint: "" },
  );

  // 8. Proposals nobody decided yet.
  const waiting = [...f.proposals].sort((a, b) => a.created_at.localeCompare(b.created_at));
  checks.push(
    waiting.length
      ? {
          id: "proposals",
          label: tr("Propositions en attente"),
          state: "warn",
          detail: tr`${waiting.length > 1 ? tr`${waiting.length} propositions attendent` : tr("1 proposition attend")} une décision, la plus ancienne ${since(waiting[0]!.created_at, now)}.`,
          things: waiting.map((p) => ({ title: p.title, link: `/id/proposals/${p.id}`, note: since(p.created_at, now) })),
          fix_by: "person",
          agent_hint: `${waiting.length} proposal(s) wait for a person's decision (check_proposals). Remind the person once, with links; never push one that is not confirmed.`,
        }
      : { id: "proposals", label: tr("Propositions en attente"), state: "ok", detail: tr("Aucune proposition en attente."), things: [], fix_by: "person", agent_hint: "" },
  );

  const ok = checks.filter((c) => c.state === "ok").length;
  return {
    project: { id: pid, name: f.project.name },
    ready: ok === checks.length,
    ok,
    total: checks.length,
    summary: ok === checks.length ? tr("Prêt à reprendre.") : tr`Prêt à reprendre : ${ok} sur ${checks.length}.`,
    checks,
    checked_at: now.toISOString(),
  };
}

/** What an agent reads: the summary, then each thing to fix, the ones it can do itself first. */
export function readinessForAgent(r: Readiness, projectLink: string): string {
  if (r.ready) return `Project "${r.project.name}" is ready to hand over: method, sources, theme, tabs, tasks and proposals are in order.`;
  const left = r.checks.filter((c) => c.state !== "ok").sort((a, b) => Number(a.fix_by === "person") - Number(b.fix_by === "person"));
  const lines = left.map((c) => `- [${c.state === "todo" ? "missing" : "to look at"} · ${c.fix_by === "agent" ? "you can fix it" : "needs a person"}] ${c.label}: ${c.agent_hint}`);
  return `Project "${r.project.name}" ready to hand over: ${r.ok} of ${r.total} checks pass. Another person or agent must be able to take it over without asking.
${lines.join("\n")}
Fix yourself what is easy to undo. Ask the person once, grouped, for the rest. People see the same list in ${projectLink}.`;
}

/** Copied by "Copier pour l'agent" in Réglages du projet > Reprise. */
export function readinessAsk(projectName: string): string {
  return tr`Dans le projet « ${projectName} » sur Dada Page, rends le projet prêt à reprendre par quelqu'un d'autre de l'équipe. Lis le contrôle avec l'outil check_project. Fais toi-même ce qui se défait facilement (onglets avec make_set, tâches, instructions du projet proposées avec propose_skill, lieux des fichiers avec report_setup). Pour le reste (thème, responsables des tâches, validations, propositions), pose-moi une seule question groupée, avec ta recommandation.`;
}
