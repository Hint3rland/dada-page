import { createHash, randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import express, { type Express, type Request, type Response } from "express";
import type { Store } from "./db.ts";
import type { Folder, Library } from "./library.ts";
import type { Notifier } from "./inbox-routes.ts";
import { whoOf } from "./inbox-routes.ts";
import type { VersionStore } from "./versions.ts";
import { esc, page } from "./views.ts";
import { WorkError, type Work } from "./work.ts";
import type { Actor } from "./work-routes.ts";
import { live, tr } from "./lang/index.ts";

/**
 * Rule checks: before an agent publishes, takes a task or hands one back, it answers the checklist that
 * the team's skill and the project's skill set for that moment, line by line.
 *
 * A skill holds its checklists in sections with these titles:
 * - "Avant de publier": a page, a deck, a document, or a new version;
 * - "En prenant une tâche": when the agent takes a task;
 * - "En rendant une tâche": when the agent hands a task for review or marks it done;
 * - "Hors règle": who may let an agent go on without a rule ("admin", "responsables", "tout le monde").
 *
 * For each line, the agent answers "ok", "fixed" (it was missing, the agent added it), "na" (does not
 * apply here, with a reason) or "blocked" (the rule is missing, unclear or cannot be followed here).
 * A "blocked" line holds the work and asks a person, who picks one of three answers: update the rule,
 * go on this once ("hors règle", kept in the history), or stop.
 *
 * People are not checked: the checklists are for agents.
 */

export type Moment = "publish" | "take" | "hand";
export const MOMENTS: Moment[] = ["publish", "take", "hand"];
export const momentLabel: Record<Moment, string> = live({ publish: "publier", take: "prendre une tâche", hand: "rendre une tâche" });

export type CheckStatus = "ok" | "fixed" | "na" | "blocked";
export const CHECK_STATUSES: CheckStatus[] = ["ok", "fixed", "na", "blocked"];

/** Who may answer "go on this once": the team's admins, the project's leads, or anyone in the project. */
export type Deciders = "admins" | "leads" | "members";

export interface Rule {
  /** Short and stable: the same text gives the same id. */
  id: string;
  text: string;
  /** "dada": a presentation check Dada Page makes itself on a Web page (menu of tabs, theme). */
  source: "team" | "project" | "dada";
}

/**
 * What Dada Page checks itself on a Web page, whatever the agent answers. The connector finds them and
 * sends them as "found"; each one holds the action like a "blocked" line, and the team's admins decide:
 * update the rule or the project's theme, go on this once, or stop.
 */
export const DADA_RULES: Record<string, string> = live({
  "d-tabs": "Pas de menu d'onglets codé dans une page : les pages qui vont ensemble forment un ensemble, et Dada Page dessine la même barre d'onglets sur chacune.",
  "d-theme": "La page suit le thème de l'équipe ou du projet (couleurs et polices du thème).",
});

/** Reads the presentation problems the connector found on a page: known ids only, with their detail. */
export function readFound(raw: unknown): (Rule & { note: string })[] {
  if (!Array.isArray(raw)) return [];
  const out: (Rule & { note: string })[] = [];
  for (const x of raw) {
    const o = (x ?? {}) as Record<string, unknown>;
    const id = String(o.rule ?? "");
    if (!DADA_RULES[id] || out.some((r) => r.id === id)) continue;
    out.push({ id, text: DADA_RULES[id]!, source: "dada", note: String(o.note ?? "").slice(0, 600) });
  }
  return out;
}

export interface Checklists {
  publish: string[];
  take: string[];
  hand: string[];
  /** The lines of the "Hors règle" section, as written. */
  override: string[];
}

export interface Answer {
  rule: string;
  status: CheckStatus;
  note: string;
}

export type QuestionStatus = "open" | "allowed" | "rule" | "refused";
export const questionStatusLabel: Record<QuestionStatus, string> = live({
  open: "En attente",
  allowed: "Hors règle, accepté une fois",
  rule: "La règle va changer",
  refused: "Ne pas publier",
});

export interface RuleQuestion {
  id: string;
  workspace_id: string;
  project_id: string | null;
  moment: Moment;
  target_title: string;
  target_ref: string;
  task_id: string | null;
  person_id: string;
  agent_id: string;
  agent_name: string;
  /** The blocked lines with the agent's notes (JSON array of Rule & { note }). */
  blocked: string;
  status: QuestionStatus;
  decided_by: string | null;
  decided_by_name: string | null;
  decided_note: string;
  created_at: string;
  decided_at: string | null;
  used_at: string | null;
}

const SECTION: Record<keyof Checklists, RegExp> = {
  publish: /^(avant de publier|before publishing)/,
  take: /^(en prenant une tache|prendre une tache|when taking a task)/,
  hand: /^(en rendant une tache|rendre une tache|when handing (back )?a task)/,
  override: /^(hors regle|exceptions?)/,
};

const plain = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** The checklists of one SKILL.md: the list items under each known section title (any heading level). */
export function checklistsOf(skill: string | null): Checklists {
  const out: Checklists = { publish: [], take: [], hand: [], override: [] };
  if (!skill) return out;
  let current: keyof Checklists | null = null;
  for (const raw of skill.replace(/\r\n/g, "\n").split("\n")) {
    const heading = raw.match(/^#{1,6}\s+(.+?)\s*#*\s*$/);
    if (heading) {
      const title = plain(heading[1]!);
      current = (Object.keys(SECTION) as (keyof Checklists)[]).find((k) => SECTION[k].test(title)) ?? null;
      continue;
    }
    if (!current) continue;
    const item = raw.match(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.+?)\s*$/);
    if (item && item[1]) out[current].push(item[1]);
  }
  return out;
}

export const ruleId = (source: "team" | "project", text: string) =>
  `${source === "team" ? "e" : "p"}-${createHash("sha1").update(plain(text)).digest("hex").slice(0, 6)}`;

/** The lines for one moment: the team's, then the project's. */
export function rulesFor(team: Checklists, project: Checklists | null, moment: Moment): Rule[] {
  const rules: Rule[] = [];
  const seen = new Set<string>();
  for (const [source, list] of [["team", team[moment]], ["project", project?.[moment] ?? []]] as const) {
    for (const text of list) {
      const id = ruleId(source, text);
      if (seen.has(id)) continue;
      seen.add(id);
      rules.push({ id, text, source });
    }
  }
  return rules;
}

/** Who may let an agent go on without a rule. The project's section wins; the default is the leads. */
export function decidersOf(team: Checklists, project: Checklists | null): Deciders {
  const lines = project?.override.length ? project.override : team.override;
  const text = plain(lines.join(" "));
  if (/\b(tout le monde|tous|toutes|everyone|everybody|membres?|members?)\b/.test(text)) return "members";
  if (/\b(responsables?|leads?)\b/.test(text)) return "leads";
  if (/\badmins?\b|\badministrateurs?\b|\bowner\b|\bproprietaire\b/.test(text)) return "admins";
  return "leads";
}

/** Reads each answer the agent sent; unknown statuses and empty notes on "na" or "blocked" are refused. */
export function readAnswers(raw: unknown): Answer[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new WorkError(400, "checks must be a list of { rule, status, note }.");
  return raw.map((x, i) => {
    const o = (x ?? {}) as Record<string, unknown>;
    const rule = String(o.rule ?? "").trim();
    const status = String(o.status ?? "") as CheckStatus;
    const note = typeof o.note === "string" ? o.note.trim().slice(0, 1000) : "";
    if (!rule) throw new WorkError(400, `checks[${i}] has no rule id.`);
    if (!CHECK_STATUSES.includes(status)) throw new WorkError(400, `checks[${i}]: status must be one of ${CHECK_STATUSES.join(", ")}.`);
    if ((status === "na" || status === "blocked") && !note) throw new WorkError(400, `checks[${i}] (${rule}): say why in note.`);
    return { rule, status, note };
  });
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS rule_questions (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  project_id TEXT,
  moment TEXT NOT NULL,
  target_title TEXT NOT NULL,
  target_ref TEXT NOT NULL DEFAULT '',
  task_id TEXT,
  person_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  agent_name TEXT NOT NULL,
  blocked TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  decided_by TEXT,
  decided_by_name TEXT,
  decided_note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  decided_at TEXT,
  used_at TEXT
);
CREATE INDEX IF NOT EXISTS rule_questions_ws ON rule_questions(workspace_id, status);
CREATE TABLE IF NOT EXISTS rule_checks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id TEXT NOT NULL,
  project_id TEXT,
  moment TEXT NOT NULL,
  target_title TEXT NOT NULL,
  target_ref TEXT NOT NULL DEFAULT '',
  task_id TEXT,
  agent_id TEXT NOT NULL,
  answers TEXT NOT NULL,
  question_id TEXT,
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS rule_checks_project ON rule_checks(workspace_id, project_id, at);
`;

/** The questions and the log of checks, in the team's database. */
export class RuleChecks {
  constructor(private readonly db: DatabaseSync) {
    db.exec(SCHEMA);
  }

  ask(q: Omit<RuleQuestion, "id" | "status" | "decided_by" | "decided_by_name" | "decided_note" | "created_at" | "decided_at" | "used_at">): RuleQuestion {
    const id = `rq_${randomBytes(8).toString("hex")}`;
    this.db
      .prepare(
        "INSERT INTO rule_questions (id, workspace_id, project_id, moment, target_title, target_ref, task_id, person_id, agent_id, agent_name, blocked, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(id, q.workspace_id, q.project_id, q.moment, q.target_title.slice(0, 200), q.target_ref, q.task_id, q.person_id, q.agent_id, q.agent_name, q.blocked, new Date().toISOString());
    return this.question(id)!;
  }
  question(id: string): RuleQuestion | null {
    return (this.db.prepare("SELECT * FROM rule_questions WHERE id = ?").get(id) as RuleQuestion | undefined) ?? null;
  }
  decide(id: string, status: Exclude<QuestionStatus, "open">, by: { id: string; name: string }, note: string): RuleQuestion {
    this.db
      .prepare("UPDATE rule_questions SET status = ?, decided_by = ?, decided_by_name = ?, decided_note = ?, decided_at = ? WHERE id = ? AND status = 'open'")
      .run(status, by.id, by.name, note.slice(0, 1000), new Date().toISOString(), id);
    return this.question(id)!;
  }
  markUsed(id: string): void {
    this.db.prepare("UPDATE rule_questions SET used_at = ? WHERE id = ? AND used_at IS NULL").run(new Date().toISOString(), id);
  }
  questions(workspaceId: string, filter: { projectId?: string | null; status?: QuestionStatus[] } = {}): RuleQuestion[] {
    const where = ["workspace_id = ?"];
    const args: (string | null)[] = [workspaceId];
    if (filter.projectId !== undefined) {
      where.push(filter.projectId === null ? "project_id IS NULL" : "project_id = ?");
      if (filter.projectId !== null) args.push(filter.projectId);
    }
    if (filter.status?.length) {
      where.push(`status IN (${filter.status.map(() => "?").join(", ")})`);
      args.push(...filter.status);
    }
    return this.db.prepare(`SELECT * FROM rule_questions WHERE ${where.join(" AND ")} ORDER BY created_at DESC LIMIT 200`).all(...args) as unknown as RuleQuestion[];
  }
  log(entry: { workspace_id: string; project_id: string | null; moment: Moment; target_title: string; target_ref: string; task_id: string | null; agent_id: string; answers: Answer[]; question_id: string | null }): void {
    this.db
      .prepare("INSERT INTO rule_checks (workspace_id, project_id, moment, target_title, target_ref, task_id, agent_id, answers, question_id, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(entry.workspace_id, entry.project_id, entry.moment, entry.target_title.slice(0, 200), entry.target_ref, entry.task_id, entry.agent_id, JSON.stringify(entry.answers), entry.question_id, new Date().toISOString());
  }
  /** The last checks of a project (or outside any project), newest first. */
  history(workspaceId: string, projectId: string | null, limit = 100): { moment: Moment; target_title: string; target_ref: string; task_id: string | null; agent_id: string; answers: Answer[]; question_id: string | null; at: string }[] {
    const rows = this.db
      .prepare(`SELECT * FROM rule_checks WHERE workspace_id = ? AND ${projectId ? "project_id = ?" : "project_id IS NULL"} ORDER BY id DESC LIMIT ?`)
      .all(...(projectId ? [workspaceId, projectId, limit] : [workspaceId, limit])) as { moment: Moment; target_title: string; target_ref: string; task_id: string | null; agent_id: string; answers: string; question_id: string | null; at: string }[];
    return rows.map((r) => ({ ...r, answers: JSON.parse(r.answers) as Answer[] }));
  }
}

export interface RuleCheckDeps {
  store: Store;
  library: Library;
  work: Work;
  versions: VersionStore;
  checks: RuleChecks;
  actor: (req: Request) => Promise<Actor | null>;
  form: express.RequestHandler;
  sameOrigin: express.RequestHandler;
  notifier?: Notifier;
}

const SKILL_KIND = "skill";
const SKILL_FILE = "SKILL.md";

export function mountRuleChecks(app: Express, deps: RuleCheckDeps): void {
  const { store, library, work, versions, checks, form, sameOrigin, notifier } = deps;
  const json = express.json({ limit: "1mb" });
  const viewerOf = (a: Actor) => ({ userId: a.user.id, workspaceId: a.workspaceId, role: a.role });

  const api =
    (fn: (a: Actor, req: Request, res: Response) => Promise<unknown> | unknown) =>
    async (req: Request, res: Response) => {
      try {
        const a = await deps.actor(req);
        if (!a) return res.status(401).json({ error: "Sign in first." });
        const out = await fn(a, req, res);
        if (!res.headersSent) res.json(out);
      } catch (error) {
        if (error instanceof WorkError) return res.status(error.status).json({ error: error.message });
        console.error(error);
        res.status(500).json({ error: "Something went wrong." });
      }
    };
  const html =
    (fn: (a: Actor, req: Request, res: Response) => Promise<string | void> | string | void) =>
    async (req: Request, res: Response) => {
      try {
        const a = await deps.actor(req);
        if (!a) return res.redirect(`/id/login?next=${encodeURIComponent(req.originalUrl)}`);
        const out = await fn(a, req, res);
        if (typeof out === "string" && !res.headersSent) res.send(out);
      } catch (error) {
        const status = error instanceof WorkError ? error.status : 500;
        if (!(error instanceof WorkError)) console.error(error);
        res.status(status).send(page({ title: tr("Oups"), body: tr`<h1>Impossible</h1><p class="lead">${esc(error instanceof Error ? error.message : "")}</p>` }));
      }
    };

  const skillText = (workspaceId: string, scope: string) => versions.readAt(workspaceId, SKILL_KIND, scope, SKILL_FILE, "main");

  /** The project behind a request: a project or folder (id or path), a task, or a published item's ref. */
  const projectOf = (a: Actor, b: Record<string, unknown>): { project: Folder | null; taskId: string | null } => {
    const v = viewerOf(a);
    if (typeof b.task_id === "string" && b.task_id) {
      const t = work.task(b.task_id);
      if (!t || t.workspace_id !== a.workspaceId || !library.canSeeFolder(v, t.project_id)) throw new WorkError(404, "No such task.");
      return { project: library.folder(t.project_id), taskId: t.id };
    }
    const where = typeof b.project === "string" && b.project ? b.project : typeof b.folder === "string" && b.folder ? b.folder : null;
    if (where) {
      const f = library.findFolder(v, where);
      if (!f) return { project: null, taskId: null };
      const pid = library.projectIdOf(f.id);
      return { project: pid ? library.folder(pid) : null, taskId: null };
    }
    if (typeof b.ref === "string" && b.ref) {
      for (const kind of ["page", "deck", "write", "sheet", "board"] as const) {
        const it = library.itemByRef(a.workspaceId, kind as never, b.ref);
        if (it && library.canSeeItem(v, it)) {
          const pid = library.projectIdOf(it.folder_id);
          return { project: pid ? library.folder(pid) : null, taskId: null };
        }
      }
    }
    return { project: null, taskId: null };
  };

  const listsFor = async (a: Actor, project: Folder | null) => {
    const team = checklistsOf(await skillText(a.workspaceId, "team"));
    const proj = project ? checklistsOf(await skillText(a.workspaceId, project.id)) : null;
    return { team, proj };
  };

  /** The people who may answer a question in this project. */
  const decidersIn = (workspaceId: string, project: Folder | null, who: Deciders): string[] =>
    store
      .members(workspaceId)
      .filter((m) => m.status === "active")
      .filter((m) => {
        if (m.role === "owner" || m.role === "admin") return true;
        if (who === "admins") return false;
        const v = { userId: m.id, workspaceId, role: m.role };
        if (project && !library.canSeeFolder(v, project.id)) return false;
        if (who === "members") return m.role !== "guest";
        return project ? library.capsAt(v, project.id).has("settings") : false;
      })
      .map((m) => m.id);

  const mayDecide = async (a: Actor, q: RuleQuestion): Promise<boolean> => {
    if (a.agent) return false;
    const project = q.project_id ? library.folder(q.project_id) : null;
    const { team, proj } = await listsFor(a, project);
    const dada = (JSON.parse(q.blocked) as Rule[]).some((r) => r.source === "dada");
    return decidersIn(a.workspaceId, project, dada ? "admins" : decidersOf(team, proj)).includes(a.user.id);
  };

  const questionJson = (q: RuleQuestion) => ({
    id: q.id,
    moment: q.moment,
    target: { title: q.target_title, ref: q.target_ref || null },
    task_id: q.task_id,
    blocked: JSON.parse(q.blocked) as (Rule & { note: string })[],
    status: q.status,
    status_label: questionStatusLabel[q.status],
    decided_by: q.decided_by_name,
    decided_note: q.decided_note,
    used: !!q.used_at,
    link: `/id/rules/questions/${q.id}`,
  });

  const questionIn = (a: Actor, id: string): RuleQuestion => {
    const q = checks.question(id);
    if (!q || q.workspace_id !== a.workspaceId) throw new WorkError(404, "No such question.");
    const seen = q.project_id ? library.canSeeFolder(viewerOf(a), q.project_id) : a.role !== "guest" || q.person_id === a.user.id;
    if (!seen) throw new WorkError(404, "No such question.");
    return q;
  };

  // ======================= JSON API =======================

  /** The checklist an agent must answer at this moment, here. */
  app.get("/id/api/rule-checks", api(async (a, req) => {
    const moment = String(req.query.moment ?? "publish") as Moment;
    if (!MOMENTS.includes(moment)) throw new WorkError(400, `moment must be one of ${MOMENTS.join(", ")}.`);
    const { project } = projectOf(a, req.query as Record<string, unknown>);
    const { team, proj } = await listsFor(a, project);
    return { moment, project: project ? { id: project.id, name: project.name } : null, rules: rulesFor(team, proj, moment), deciders: decidersOf(team, proj) };
  }));

  /**
   * An agent sends its answers before it acts. Results:
   * - "pass": go on;
   * - "missing" (422): some lines have no answer;
   * - "held" (409): a line is blocked; a person was asked (question link), or the question is still open;
   * - "stop" (409): the person said not to go on, or to update the rule first.
   */
  app.post("/id/api/rule-checks", json, api(async (a, req, res) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const moment = String(b.moment ?? "") as Moment;
    if (!MOMENTS.includes(moment)) throw new WorkError(400, `moment must be one of ${MOMENTS.join(", ")}.`);
    const ref = typeof b.ref === "string" ? b.ref : "";
    const { project, taskId } = projectOf(a, b);
    const title = String(b.title ?? "").trim() || (taskId ? (work.task(taskId)?.title ?? "") : "") || tr("Sans titre");
    if (!a.agent) return { result: "pass", rules: [], note: "People are not checked." };
    // Taking again a task you hold only renews the hold: it was checked when you took it.
    if (moment === "take" && taskId && work.task(taskId)?.holder === a.agent.id) return { result: "pass", rules: [], note: "Already yours." };
    const { team, proj } = await listsFor(a, project);
    const rules = rulesFor(team, proj, moment);
    const answers = readAnswers(b.checks);
    const byId = new Map(answers.map((x) => [x.rule, x]));
    const unknown = answers.filter((x) => !rules.some((r) => r.id === x.rule)).map((x) => x.rule);
    const missing = rules.filter((r) => !byId.has(r.id));
    const base = { moment, project: project ? { id: project.id, name: project.name } : null, rules };
    if (missing.length || unknown.length) {
      res.status(422);
      return { ...base, result: "missing", missing, unknown };
    }
    // What Dada Page found on the page itself counts as blocked: an admin decides.
    const found = moment === "publish" ? readFound(b.found) : [];
    const blocked = [...rules.filter((r) => byId.get(r.id)!.status === "blocked").map((r) => ({ ...r, note: byId.get(r.id)!.note })), ...found];
    const logIt = (questionId: string | null) =>
      checks.log({ workspace_id: a.workspaceId, project_id: project?.id ?? null, moment, target_title: title, target_ref: ref, task_id: taskId, agent_id: a.agent!.id, answers, question_id: questionId });
    if (!blocked.length) {
      logIt(null);
      return { ...base, result: "pass" };
    }
    const qid = typeof b.question_id === "string" ? b.question_id : "";
    if (qid) {
      const q = questionIn(a, qid);
      if (q.agent_id !== a.agent.id || q.moment !== moment) throw new WorkError(400, "This question is for another agent or another moment.");
      if (q.status === "open") {
        res.status(409);
        return { ...base, result: "held", question: questionJson(q) };
      }
      if (q.status === "allowed") {
        if (q.used_at) throw new WorkError(409, "This answer was already used: a \"go on this once\" works for one action. Ask again.");
        checks.markUsed(q.id);
        logIt(q.id);
        notifier?.inbox.doneFor(a.workspaceId, { kind: "rule", id: q.id }, a.agent.id);
        if (taskId) work.event(taskId, a.agent.id, a.agent.name, "hors_regle", tr`Hors règle (${momentLabel[moment]}), accepté par ${q.decided_by_name}: ${blocked.map((r) => r.text).join(" · ")}`.slice(0, 1000));
        return { ...base, result: "pass", out_of_rule: true, question: questionJson(q) };
      }
      res.status(409);
      return { ...base, result: "stop", question: questionJson(q) };
    }
    const q = checks.ask({
      workspace_id: a.workspaceId,
      project_id: project?.id ?? null,
      moment,
      target_title: title,
      target_ref: ref,
      task_id: taskId,
      person_id: a.user.id,
      agent_id: a.agent.id,
      agent_name: a.agent.name,
      blocked: JSON.stringify(blocked),
    });
    // Dada Page's own checks are for the team's admins: they may go on, or change the theme or the rule.
    const deciders = decidersIn(a.workspaceId, project, found.length ? "admins" : decidersOf(team, proj));
    notifier?.ruleAsked(q, whoOf(a), deciders, project?.name ?? "");
    res.status(409);
    return { ...base, result: "held", question: questionJson(q) };
  }));

  app.get("/id/api/rule-questions/:id", api(async (a, req) => ({ question: questionJson(questionIn(a, String(req.params.id))) })));

  app.post("/id/api/rule-questions/:id/:action", json, api(async (a, req) => {
    const q = await decideQuestion(a, String(req.params.id), String(req.params.action), String(((req.body ?? {}) as Record<string, unknown>).note ?? ""));
    return { question: questionJson(q) };
  }));

  /** The last checks of a project: what was followed, and what went out of rule. */
  app.get("/id/api/projects/:id/rule-checks", api((a, req) => {
    const f = library.folder(String(req.params.id));
    if (!f || f.workspace_id !== a.workspaceId || !library.canSeeFolder(viewerOf(a), f.id)) throw new WorkError(404, "No such project.");
    return { checks: checks.history(a.workspaceId, f.id), questions: checks.questions(a.workspaceId, { projectId: f.id }).map(questionJson) };
  }));

  const ACTIONS: Record<string, Exclude<QuestionStatus, "open">> = { allow: "allowed", rule: "rule", refuse: "refused" };
  const decideQuestion = async (a: Actor, id: string, action: string, note: string): Promise<RuleQuestion> => {
    const q = questionIn(a, id);
    const status = ACTIONS[action];
    if (!status) throw new WorkError(404, "Unknown action.");
    if (q.status !== "open") throw new WorkError(409, "This question already has an answer.");
    if (!(await mayDecide(a, q))) throw new WorkError(403, tr("Les règles de l'équipe ou du projet ne te laissent pas répondre à cette question."));
    const done = checks.decide(q.id, status, { id: a.user.id, name: a.user.name || a.user.email }, note.trim());
    notifier?.ruleDecided(done, whoOf(a), q.project_id ? (library.folder(q.project_id)?.name ?? "") : "");
    return done;
  };

  // ======================= page =======================

  const CSS = `<style>
.rq .rules{list-style:none;padding:0;margin:16px 0}
.rq .rules li{border:1px solid var(--d-line-strong);border-radius:8px;padding:10px 12px;margin:0 0 8px}
.rq .rules .src{font-size:12px;color:var(--d-ink-3)}
.rq .rules .why{color:var(--d-ink-2);margin-top:4px}
.rq .choices{margin-top:22px}
.rq .opts{border:1px solid var(--d-line-strong);border-radius:10px;overflow:hidden}
.rq .choice{display:flex;gap:12px;align-items:flex-start;margin:0;padding:12px 14px;color:var(--d-ink);font-size:14px;cursor:pointer}
.rq .choice+.choice{border-top:1px solid var(--d-line)}
.rq .choice:hover{background:var(--d-hover)}.rq .choice:has(:checked){background:var(--d-bg-soft)}
.rq .choice input{flex:none;width:16px;height:16px;margin:3px 0 0;accent-color:var(--d-ink)}
.rq .choice b{font-weight:500}.rq .choice span span{display:block;margin-top:1px;font-size:13px;color:var(--d-ink-2)}
.rq textarea{display:block;width:100%;min-height:64px;margin-top:10px;border-radius:10px;border:1px solid var(--d-line-strong);padding:10px 14px;font:inherit;font-size:14px;background:var(--d-bg);color:var(--d-ink);resize:none;outline:0}
.rq textarea:focus{border-color:var(--d-ink-3)}
.rq .send{margin-top:12px}.rq .send .btn{height:36px;font-size:14px}
.rq .state{border-radius:8px;background:var(--d-bg-soft);padding:10px 12px;margin-top:16px}
</style>`;

  app.get("/id/rules/questions/:id", html(async (a, req) => {
    const q = questionIn(a, String(req.params.id));
    const blocked = JSON.parse(q.blocked) as (Rule & { note: string })[];
    const project = q.project_id ? library.folder(q.project_id) : null;
    const can = q.status === "open" && (await mayDecide(a, q));
    const rules = blocked
      .map((r) => `<li><div class="src">${r.source === "team" ? tr("Règle de l'équipe") : r.source === "dada" ? tr("Vérifié par Dada Page") : tr`Règle du projet ${esc(project?.name ?? "")}`}</div><div>${esc(r.text)}</div><div class="why">${r.source === "dada" ? tr("Trouvé") : esc(q.agent_name)} : ${esc(r.note)}</div></li>`)
      .join("");
    const embed = req.query.embed === "1" ? "?embed=1" : "";
    // One answer among three, one note, one button.
    const choice = (action: string, title: string, text: string, first = false) =>
      `<label class="choice"><input type="radio" name="answer" value="${action}"${first ? " checked" : ""}><span><b>${esc(title)}</b><span>${esc(text)}</span></span></label>`;
    const state =
      q.status === "open"
        ? can
          ? tr`<form class="choices" method="post" action="/id/rules/questions/${esc(q.id)}/answer${embed}"><div class="opts">${blocked.some((r) => r.id === "d-theme") ? choice("rule", tr("Mettre à jour le thème du projet"), tr`${q.agent_name} fait un thème à partir du style de la page ; tu l'appliques au projet dans Réglages > Thèmes, puis il republie la page avec ce thème.`, true) : blocked.every((r) => r.id === "d-tabs") ? choice("rule", tr("Faire de vrais onglets"), tr`${q.agent_name} publie chaque onglet comme une page du dossier et en fait un ensemble : Dada Page dessine la barre d'onglets.`, true) : choice("rule", tr("Mettre à jour la règle"), tr`${q.agent_name} propose le changement de règle ; tu le confirmes, puis il reprend en suivant la nouvelle règle.`, true)}${choice("allow", tr("Continuer quand même, cette fois"), tr("L'action se fait une fois, marquée « hors règle » avec la raison. La règle ne change pas."))}${choice("refuse", tr("Ne pas continuer"), tr`${q.agent_name} ne publie pas et reprend son travail.`)}</div><textarea name="note" rows="2" placeholder="Un mot pour ${esc(q.agent_name)} (facultatif)"></textarea><div class="send"><button class="btn primary inline">Répondre</button></div></form>`
          : tr`<div class="state">En attente d'une réponse. Les règles de l'équipe ou du projet ne te laissent pas répondre ici.</div>`
        : `<div class="state"><b>${esc(questionStatusLabel[q.status])}</b>${q.decided_by_name ? tr` · par ${esc(q.decided_by_name)}` : ""}${q.decided_note ? `<br>${esc(q.decided_note)}` : ""}</div>`;
    return page({
      title: tr("Question sur les règles"),
      user: a.user,
      embed: req.query.embed === "1",
      body: tr`${CSS}<div class="rq"><h1>Une règle bloque</h1><p class="lead">${esc(q.agent_name)} veut ${esc(momentLabel[q.moment])} : <b>${esc(q.target_title)}</b>${project ? tr` (projet ${esc(project.name)})` : ""}. ${blocked.length > 1 ? tr("Ces règles manquent, ne sont pas claires ou ne peuvent pas être suivies") : tr("Cette règle manque, n'est pas claire ou ne peut pas être suivie")} ici.</p><ul class="rules">${rules}</ul>${state}</div>`,
    });
  }));

  app.post("/id/rules/questions/:id/:action", form, sameOrigin, html(async (a, req, res) => {
    const asked = String(req.params.action);
    const q = await decideQuestion(a, String(req.params.id), asked === "answer" ? String(req.body?.answer ?? "") : asked, String(req.body?.note ?? ""));
    res.redirect(`/id/rules/questions/${q.id}${req.query.embed === "1" ? "?embed=1" : ""}`);
  }));
}
