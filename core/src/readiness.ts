/**
 * "Prêt pour l'équipe": can another person of the team, or their agent, take this project over tomorrow?
 *
 * Dada looks at the project itself and lists what is missing: the method (project skill), where the
 * sources live, the theme, pages that belong together but have no tabs, tasks with no one in charge,
 * tasks and proposals that wait for a person. Agents get it at the start of their work (list_tasks,
 * check_project); people see it in Réglages du projet > Pour l'équipe.
 *
 * The check only reads. It never changes the project.
 */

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
  /** Where a person goes to fix it: a button on the check. */
  action?: { label: string; link: string };
}

export interface Readiness {
  project: { id: string; name: string };
  ready: boolean;
  ok: number;
  total: number;
  /** One line in French: "Prêt pour l'équipe : 5 sur 8." */
  summary: string;
  checks: ReadinessCheck[];
  checked_at: string;
}

/** What Dada knows about a project, gathered by readinessFacts(). Plain data, so the rules are easy to test. */
export interface ReadinessFacts {
  project: { id: string; name: string };
  skill: { content: string } | null;
  folders: { id: string; name: string; parent_id: string | null }[];
  items: { id: string; title: string; folder_id: string | null; kind: string }[];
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
    /** The unfinished tasks it waits for. */
    waits_for: { id: string; title: string }[];
  }[];
  proposals: { id: string; title: string; kind: string; created_at: string }[];
}

/** A folder named like this holds the project's sources, even when no storage place is declared. */
const SOURCES_NAME = /\b(sources?|r[ée]f[ée]rences?|ressources?|brief|documentation)\b/i;

const DAY = 86_400_000;

/**
 * A folder looks like a set when it holds a few pages of different kinds (a reader, its document, its sheet).
 * A long folder of trials of one kind is a collection, not a set: it is left alone.
 */
const SET_MAX = 10;

/** "aujourd'hui", "depuis 1 jour", "depuis 3 jours". */
function since(iso: string, now: Date): string {
  const days = Math.floor((now.getTime() - Date.parse(iso)) / DAY);
  return days < 1 ? "aujourd'hui" : `depuis ${days} jour${days > 1 ? "s" : ""}`;
}

const plural = (n: number, one: string, many: string) => `${n} ${n > 1 ? many : one}`;
const quote = (s: string) => `« ${s} »`;
const listOf = (names: string[], max = 3) =>
  names.length <= max ? names.map(quote).join(", ") : `${names.slice(0, max).map(quote).join(", ")} et ${names.length - max} autre${names.length - max > 1 ? "s" : ""}`;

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
  const projectPage = (tab: string) => `/id/projects/${pid}${tab}`;
  const ok = (id: ReadinessCheck["id"], label: string, detail: string, fix_by: ReadinessCheck["fix_by"]): ReadinessCheck => ({ id, label, state: "ok", detail, things: [], fix_by, agent_hint: "" });

  // 1. The method: the project's skill, written.
  const skillAction = { label: "Ouvrir le skill", link: projectPage("/skills") };
  if (!f.skill)
    checks.push({
      id: "skill",
      label: "Méthode du projet",
      state: "todo",
      detail: "Aucun skill n'explique comment on travaille ici. Le prochain agent devra tout redemander.",
      things: [],
      fix_by: "agent",
      agent_hint: "The project has no skill. Write one from what you know (colours, presentation, tone, how files and versions are named, who decides what) and send it with propose_skill. A lead confirms it.",
      action: skillAction,
    });
  else if (!skillIsFilled(f.skill.content))
    checks.push({
      id: "skill",
      label: "Méthode du projet",
      state: "warn",
      detail: "Le skill existe, mais il est encore vide.",
      things: [],
      fix_by: "agent",
      agent_hint: "The project skill is still the empty starter. Fill it from what you know and send it with propose_skill.",
      action: skillAction,
    });
  else checks.push(ok("skill", "Méthode du projet", "Le skill du projet est écrit.", "agent"));

  // 2. Sources: where the files live, or a folder that holds them.
  const sourceFolders = f.folders.filter((x) => SOURCES_NAME.test(x.name));
  const places = f.places ?? [];
  const noCopy = places.filter((p) => !p.backup);
  const storage = { label: "Ouvrir le stockage", link: projectPage("/storage") };
  if (places.length && noCopy.length)
    checks.push({
      id: "sources",
      label: "Sources et fichiers",
      state: "warn",
      detail: `${noCopy.length > 1 ? `${noCopy.length} lieux n'ont` : `${quote(noCopy[0]!.name)} n'a`} pas de copie. Si le disque lâche, ces fichiers sont perdus.`,
      things: [],
      fix_by: "person",
      agent_hint: `Some places have no copy declared (${noCopy.map((p) => p.name).join(", ")}). Ask the person where their copy is, then say it with report_setup (backup).`,
      ...(f.places ? { action: storage } : {}),
    });
  else if (places.length || sourceFolders.length)
    checks.push(ok("sources", "Sources et fichiers", places.length ? `On sait où sont les fichiers (${plural(places.length, "lieu", "lieux")}).` : `Les sources sont dans ${listOf(sourceFolders.map((x) => x.name))}.`, "agent"));
  else
    checks.push({
      id: "sources",
      label: "Sources et fichiers",
      state: "todo",
      detail: "Rien ne dit où sont les sources : disques, Drive, références.",
      things: [],
      fix_by: "agent",
      agent_hint: `Nobody said where the project's sources live. Declare each disk, folder or Drive with report_setup (with its copy), or file the references in a folder named "Sources".`,
      ...(f.places ? { action: storage } : {}),
    });

  // 3. The theme: the project's own, so every new page looks the same.
  if (f.theme) checks.push(ok("theme", "Thème", `Le projet a son thème : ${f.theme.name}.`, "person"));
  else
    checks.push({
      id: "theme",
      label: "Thème",
      state: "warn",
      detail: "Le projet n'a pas de thème à lui. Ses pages prennent celui de l'équipe.",
      things: [],
      fix_by: "person",
      agent_hint: "The project has no theme of its own. If its pages share colours and fonts, make a theme from them with save_theme and ask an admin to choose it for the project (Réglages > Thèmes). Ask once; if the person says the team theme is fine, say so in the project skill.",
      action: { label: "Choisir un thème", link: "/id/settings/themes" },
    });

  // 4. Pages that belong together, linked as tabs (a set).
  const tabbed = new Map(f.sets.map((s) => [s.folder_id, new Set(s.item_ids)] as const));
  const loose = f.folders
    .map((folder) => {
      const here = f.items.filter((i) => i.folder_id === folder.id);
      const tabs = tabbed.get(folder.id);
      const out = tabs ? here.filter((i) => !tabs.has(i.id)) : here;
      const kinds = new Set(here.map((i) => i.kind)).size;
      return { folder, here, out, isSet: !!tabs, kinds };
    })
    .filter((x) => (x.isSet ? x.out.length > 0 : x.here.length >= 2 && x.here.length <= SET_MAX && x.kinds >= 2));
  if (!loose.length) checks.push(ok("tabs", "Pages reliées en onglets", f.sets.length ? `${plural(f.sets.length, "ensemble a ses onglets", "ensembles ont leurs onglets")}.` : "Rien à relier pour l'instant.", "agent"));
  else
    checks.push({
      id: "tabs",
      label: "Pages reliées en onglets",
      state: "todo",
      detail: `${loose.length > 1 ? `${loose.length} dossiers mélangent` : "1 dossier mélange"} pages, documents ou tableaux qui vont ensemble, sans onglets pour passer de l'un à l'autre.`,
      things: loose.map((x) => ({
        title: x.folder.name,
        link: folderLink(x.folder.id),
        note: x.isSet ? `${plural(x.out.length, "page hors des onglets", "pages hors des onglets")}` : plural(x.here.length, "page", "pages"),
      })),
      fix_by: "agent",
      agent_hint: `These folders hold pages of different kinds that belong together but are not linked as tabs: ${loose.map((x) => `"${x.folder.name}"`).join(", ")}. Make each one a set with make_set (or add_tab for a page missing from a set). It is easy to undo. Skip a folder that is only a pile of unrelated trials.`,
    });

  // 5. Every open task has someone in charge.
  const board = { label: "Ouvrir les tâches", link: projectPage("") };
  if (!f.tasks.length)
    checks.push({
      id: "owners",
      label: "Tâches et responsables",
      state: "todo",
      detail: "Le tableau est vide : rien ne dit ce qu'il reste à faire.",
      things: [],
      fix_by: "agent",
      agent_hint: "The task board is empty. Put what is left to do on it with create_task, each one for someone (for).",
      action: board,
    });
  else {
    const orphans = open.filter((t) => (t.status === "todo" || t.status === "doing") && !t.assignee && !t.holder);
    checks.push(
      orphans.length
        ? {
            id: "owners",
            label: "Tâches et responsables",
            state: "todo",
            detail: `${orphans.length > 1 ? `${orphans.length} tâches n'ont` : "1 tâche n'a"} personne pour s'en occuper.`,
            things: orphans.map((t) => ({ title: t.title, link: taskLink(t.id) })),
            fix_by: "person",
            agent_hint: `These open tasks have no one in charge: ${orphans.map((t) => `"${t.title}" [task_id ${t.id}]`).join(", ")}. Ask the person once who takes each one (suggest names), then set it with update_task (for).`,
            action: board,
          }
        : ok("owners", "Tâches et responsables", "Chaque tâche ouverte a quelqu'un pour s'en occuper.", "person"),
    );
  }

  // 6. Blocked tasks. Many often wait, step by step, for one same task: that one is what to unblock.
  const byId = new Map(open.map((t) => [t.id, t] as const));
  const blocked = open.filter((t) => t.waits_for.length);
  const roots = new Map<string, { id: string; title: string; holds: number }>();
  for (const t of blocked) {
    const seen = new Set<string>();
    const walk = (id: string, title: string) => {
      if (seen.has(id)) return;
      seen.add(id);
      const next = byId.get(id);
      if (next && next.waits_for.length) for (const w of next.waits_for) walk(w.id, w.title);
      else {
        const r = roots.get(id) ?? { id, title, holds: 0 };
        roots.set(id, r);
      }
    };
    for (const w of t.waits_for) walk(w.id, w.title);
    // Count each blocked task once per root it waits for.
    for (const id of seen) if (roots.has(id) && !byId.get(id)?.waits_for.length) roots.get(id)!.holds++;
  }
  const keys = [...roots.values()].sort((a, b) => b.holds - a.holds);
  checks.push(
    blocked.length
      ? {
          id: "blocked",
          label: "Tâches bloquées",
          state: "warn",
          detail:
            keys.length === 1
              ? `${blocked.length > 1 ? `${blocked.length} tâches attendent` : "1 tâche attend"}, à cause d'une seule : ${quote(keys[0]!.title)}.`
              : `${blocked.length > 1 ? `${blocked.length} tâches attendent` : "1 tâche attend"}. ${plural(keys.length, "tâche les débloque", "tâches les débloquent")} :`,
          things: keys.map((r) => ({ title: r.title, link: taskLink(r.id), note: `débloque ${plural(r.holds, "tâche", "tâches")}` })),
          fix_by: "person",
          agent_hint: `${blocked.length} task(s) wait for others. What unblocks them: ${keys.map((r) => `"${r.title}" [task_id ${r.id}] (holds ${r.holds})`).join(", ")}. Tell the person, starting with the one that holds the most.`,
          action: board,
        }
      : ok("blocked", "Tâches bloquées", "Aucune tâche n'attend une autre.", "person"),
  );

  // 7. Tasks waiting for a person to validate them.
  const toReview = open.filter((t) => t.status === "review").sort((a, b) => a.updated_at.localeCompare(b.updated_at));
  checks.push(
    toReview.length
      ? {
          id: "review",
          label: "Tâches à valider",
          state: "warn",
          detail: `${toReview.length > 1 ? `${toReview.length} tâches sont finies et attendent` : "1 tâche est finie et attend"} ton accord, la plus ancienne ${since(toReview[0]!.updated_at, now)}.`,
          things: toReview.map((t) => ({ title: t.title, link: taskLink(t.id), note: since(t.updated_at, now) })),
          fix_by: "person",
          agent_hint: `${toReview.length} task(s) wait for a person to validate them. Do not redo them. Give the person the list with links, oldest first, in one message.`,
          action: board,
        }
      : ok("review", "Tâches à valider", "Aucune tâche n'attend de validation.", "person"),
  );

  // 8. Proposals nobody decided yet.
  const waiting = [...f.proposals].sort((a, b) => a.created_at.localeCompare(b.created_at));
  checks.push(
    waiting.length
      ? {
          id: "proposals",
          label: "Propositions en attente",
          state: "warn",
          detail: `${waiting.length > 1 ? `${waiting.length} changements proposés attendent` : "1 changement proposé attend"} un oui ou un non, le plus ancien ${since(waiting[0]!.created_at, now)}.`,
          things: waiting.map((p) => ({ title: p.title, link: `/id/proposals/${p.id}`, note: since(p.created_at, now) })),
          fix_by: "person",
          agent_hint: `${waiting.length} proposal(s) wait for a person's decision (check_proposals). Remind the person once, with links; never push one that is not confirmed.`,
          action: { label: "Voir les propositions", link: projectPage("/proposals") },
        }
      : ok("proposals", "Propositions en attente", "Aucune proposition en attente.", "person"),
  );

  const passed = checks.filter((c) => c.state === "ok").length;
  return {
    project: { id: pid, name: f.project.name },
    ready: passed === checks.length,
    ok: passed,
    total: checks.length,
    summary: passed === checks.length ? "Prêt pour l'équipe." : `Prêt pour l'équipe : ${passed} sur ${checks.length}.`,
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

/** Copied by "Copier pour l'agent" in Réglages du projet > Pour l'équipe. */
export function readinessAsk(projectName: string): string {
  return `Dans le projet « ${projectName} » sur Dada Page, rends le projet prêt pour l'équipe, pour qu'une autre personne ou son agent puisse le continuer sans rien demander. Lis le contrôle avec l'outil check_project. Fais toi-même ce qui se défait facilement (onglets avec make_set, tâches, skill proposé avec propose_skill, lieux des fichiers avec report_setup). Pour le reste (thème, responsables des tâches, validations, propositions), pose-moi une seule question groupée, avec ta recommandation.`;
}
