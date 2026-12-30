import express, { type Express, type Request, type Response } from "express";
import type { Store } from "./db.ts";
import { agentsAsked, Inbox, reasonLabel, REASONS, type InboxView, type Notification, type Reason } from "./inbox.ts";
import type { Folder, Library } from "./library.ts";
import type { Removal } from "./removals.ts";
import type { Actor } from "./work-routes.ts";
import { esc, page } from "./views.ts";
import { avatar, dayLabel, timeOf } from "./viewer.ts";
import { reviewOfProposal, type Proposal, type Task } from "./work.ts";
import { momentLabel, type RuleQuestion } from "./rule-checks.ts";
import { locale, tr } from "./lang/index.ts";

/**
 * Who gets a line in whose inbox, and the inbox itself: JSON for the connector and the app, two pages
 * (a person's inbox, and an agent's requests).
 */

type Who = { id: string; name: string; role: "human" | "agent" };

/** The person or agent behind a request. */
export function whoOf(a: Actor): Who {
  return a.agent ? { id: a.agent.id, name: a.agent.name, role: "agent" } : { id: a.user.id, name: a.user.name || a.user.email, role: "human" };
}

const ITEM_KINDS = ["page", "deck", "write", "sheet", "board"] as const;

/** Writes the lines. Called by the comment, mention, task and proposal routes. */
export class Notifier {
  constructor(
    readonly inbox: Inbox,
    private readonly store: Store,
    private readonly library: Library,
  ) {}

  /** The title, link and project of a page, deck or document, from its artifact-server id. */
  private item(workspaceId: string, ref: string): { title: string; link: string; place: string; projectId: string | null } {
    for (const kind of ITEM_KINDS) {
      const it = this.library.itemByRef(workspaceId, kind as never, ref);
      if (it) {
        const path = it.folder_id ? this.library.pathOf(it.folder_id) : [];
        return { title: it.title, link: it.url ?? "/", place: path.map((f) => f.name).join(" / "), projectId: path[0]?.id ?? null };
      }
    }
    return { title: tr("Une page"), link: "/", place: "", projectId: null };
  }
  /**
   * The project of an inbox line. New lines carry it; older ones find it from their task or proposal,
   * or from the first name of their place (comments).
   */
  projectOfLine(n: Notification, projectNames: Map<string, string>): string | null {
    if (n.project_id) return n.project_id;
    if (n.subject_kind === "proposal" || n.subject_kind === "task") {
      const table = n.subject_kind === "proposal" ? "proposals" : "tasks";
      const row = this.store.db.prepare(`SELECT project_id FROM ${table} WHERE id = ?`).get(n.subject_id) as { project_id: string | null } | undefined;
      return row?.project_id ?? null;
    }
    const first = n.place.split(" / ")[0]?.trim();
    return first ? (projectNames.get(first) ?? null) : null;
  }
  /** One sentence after an action in the inbox: what just happened, and who gets it. Null when the line still waits. */
  noticeFor(n: Notification, archived: boolean): string | null {
    if (!n.done_at) return null;
    if (archived) return tr("Archivé. Rien n'a été envoyé.");
    if (n.subject_kind === "rule") return tr`Réponse envoyée à ${n.actor_name}.`;
    if (n.subject_kind === "task") return tr("Tâche mise à jour.");
    if (n.subject_kind !== "proposal") return null;
    const p = this.store.db.prepare("SELECT status, review FROM proposals WHERE id = ?").get(n.subject_id) as Pick<Proposal, "status" | "review"> | undefined;
    if (!p || p.status === "open") return null;
    if (p.status === "refused") return reviewOfProposal(p)?.note ? tr`Retour envoyé à ${n.actor_name}.` : tr("Refusé. Rien n'est publié.");
    return p.status === "pushed" ? tr("Confirmé et publié.") : tr`Confirmé. ${n.actor_name} peut maintenant publier.`;
  }
  /** What the right panel shows for a line: the proposal, the task, the question, or the page a comment is on. */
  previewOfLine(a: Actor, n: Notification): string | null {
    const id = encodeURIComponent(n.subject_id);
    if (n.subject_kind === "proposal") return `/id/proposals/${id}?peek=1&embed=1`;
    if (n.subject_kind === "task") return `/id/tasks/${id}?embed=1`;
    if (n.subject_kind === "rule") return `/id/rules/questions/${id}?embed=1`;
    // A comment only keeps its link: the page's id is one of its parts.
    const viewer = { userId: a.user.id, workspaceId: a.workspaceId, role: a.role };
    for (const part of n.link.split(/[?#]/)[0]!.split("/").filter(Boolean)) {
      for (const kind of ["page", "deck", "write"] as const) {
        const it = this.library.itemByRef(a.workspaceId, kind, part);
        if (it && this.library.canSeeItem(viewer, it)) return `/id/versions/${kind}/${encodeURIComponent(part)}?peek=1&embed=1`;
      }
    }
    return null;
  }
  /** The workspace's projects by name, for older lines that only kept the name. */
  projectNames(a: Actor): Map<string, string> {
    const names = new Map<string, string>();
    for (const f of this.library.tree({ userId: a.user.id, workspaceId: a.workspaceId, role: a.role }).folders) if (!f.parent_id && !names.has(f.name)) names.set(f.name, f.id);
    return names;
  }
  private projectName(projectId: string | null): string {
    return projectId ? (this.library.folder(projectId)?.name ?? "") : "";
  }
  private activeAgents(workspaceId: string) {
    return this.store.agentsOf(workspaceId).filter((g) => g.status === "active");
  }

  // ---------- comments ----------

  /** Someone wrote in a thread: they join it; the others who wrote there hear about a reply. An agent's reply closes its own line. */
  threadWritten(workspaceId: string, by: Who, input: { page_id: string; thread_id: string; type: "created" | "reply" }): void {
    const { inbox } = this;
    const subject = { kind: "thread" as const, id: input.thread_id };
    if (input.type === "reply") {
      const it = this.item(workspaceId, input.page_id);
      for (const who of inbox.threadPeople(workspaceId, input.thread_id)) {
        if (who === by.id) continue;
        inbox.notify({
          workspaceId,
          recipient: who,
          reason: "reply",
          subject,
          title: it.title,
          summary: tr`${by.name} a répondu dans ton fil`,
          link: it.link,
          place: it.place,
          projectId: it.projectId,
          actor: by,
        });
      }
    }
    inbox.joinThread(workspaceId, input.thread_id, by.id);
    if (by.role === "agent") inbox.doneFor(workspaceId, subject, by.id);
  }

  /** A thread was resolved or dismissed: what agents were asked there is done. */
  threadClosed(workspaceId: string, threadId: string): void {
    for (const g of this.activeAgents(workspaceId)) this.inbox.doneFor(workspaceId, { kind: "thread", id: threadId }, g.id);
  }

  /** A saved comment cites people (by id) and maybe agents (by name, @Claude, @Agent). */
  mentioned(workspaceId: string, by: Who, input: { people: string[]; excerpt: string; url: string; page_title: string; page_id?: string; thread_id?: string }): number {
    const it = input.page_id ? this.item(workspaceId, input.page_id) : null;
    const subject = { kind: "thread" as const, id: input.thread_id || input.url };
    const title = it && it.title !== "Une page" ? it.title : input.page_title || tr("Une page");
    const agents = agentsAsked(input.excerpt, this.activeAgents(workspaceId));
    let n = 0;
    for (const recipient of [...input.people, ...agents]) {
      const line = this.inbox.notify({
        workspaceId,
        recipient,
        reason: "mention",
        subject,
        title,
        summary: `${by.name} ${recipient.startsWith("agt_") ? tr("te demande") : tr("t'a cité")}`,
        excerpt: input.excerpt,
        link: input.url,
        place: it?.place ?? "",
        projectId: it?.projectId ?? null,
        actor: by,
      });
      if (line) n++;
    }
    if (input.thread_id) this.inbox.joinThread(workspaceId, input.thread_id, by.id);
    return n;
  }

  // ---------- tasks ----------

  taskAssigned(t: Task, by: Who): void {
    if (!t.assignee) return;
    this.inbox.notify({
      workspaceId: t.workspace_id,
      recipient: t.assignee,
      reason: "task",
      subject: { kind: "task", id: t.id },
      title: t.title,
      summary: tr`${by.name} t'a confié la tâche`,
      excerpt: t.body,
      link: `/id/tasks/${t.id}`,
      place: this.projectName(t.project_id),
      projectId: t.project_id,
      actor: by,
    });
  }

  /**
   * A task moved: its creator hears when it is done or waiting for review; its assignee's line closes.
   * `knows`: people who already hear about it through the change itself.
   */
  taskStatus(t: Task, by: Who, knows: string[] = []): void {
    // The person who asked for the task answers it (validates it, or sends it back): their own line is dealt with.
    if (by.id === t.created_by && by.id !== t.assignee) this.inbox.doneFor(t.workspace_id, { kind: "task", id: t.id }, by.id);
    if (t.status === "done" || t.status === "review") {
      if (t.assignee) this.inbox.doneFor(t.workspace_id, { kind: "task", id: t.id }, t.assignee);
      if (by.role === "agent") this.inbox.doneFor(t.workspace_id, { kind: "task", id: t.id }, by.id);
      if (knows.includes(t.created_by)) return;
      this.inbox.notify({
        workspaceId: t.workspace_id,
        recipient: t.created_by,
        reason: "task",
        subject: { kind: "task", id: t.id },
        title: t.title,
        summary: t.status === "done" ? tr`${by.name} a terminé la tâche que tu as créée` : tr`${by.name} attend ta validation`,
        link: `/id/tasks/${t.id}`,
        place: this.projectName(t.project_id),
        projectId: t.project_id,
        actor: by,
      });
    }
  }

  // ---------- proposals ----------

  /** A new proposal: everyone who may confirm it hears about it. */
  proposalOpened(p: Proposal, by: Who, confirmers: string[]): void {
    for (const recipient of confirmers) {
      this.inbox.notify({
        workspaceId: p.workspace_id,
        recipient,
        reason: "confirm",
        subject: { kind: "proposal", id: p.id },
        title: p.title,
        summary: tr`${by.name} propose un changement`,
        excerpt: p.summary,
        link: `/id/proposals/${p.id}`,
        place: this.projectName(p.project_id),
        projectId: p.project_id,
        actor: by,
      });
    }
  }

  /** Confirmed or refused: the question is closed for everyone; the agent (and the person, if someone else decided) hears. */
  proposalDecided(p: Proposal, by: Who): void {
    this.inbox.doneFor(p.workspace_id, { kind: "proposal", id: p.id });
    const confirmed = p.status === "confirmed";
    const line = (recipient: string, summary: string, excerpt = "") =>
      this.inbox.notify({
        workspaceId: p.workspace_id,
        recipient,
        reason: "decided",
        subject: { kind: "proposal", id: p.id },
        title: p.title,
        summary,
        excerpt,
        link: `/id/proposals/${p.id}`,
        place: this.projectName(p.project_id),
        projectId: p.project_id,
        actor: by,
      });
    // What the person kept and what they asked for, so the agent knows what to do next.
    const r = reviewOfProposal(p);
    const partly = r && confirmed && r.kept < r.total ? tr` (${r.kept} changement${r.kept > 1 ? "s" : ""} sur ${r.total})` : "";
    const notes = r ? [...r.changes.filter((c) => c.note).map((c) => `${c.n}. ${c.note}`), ...(r.note ? [r.note] : [])] : [];
    const said = notes.length ? `Retours : ${notes.join(" · ")}` : "";
    if (p.agent_id) line(p.agent_id, (confirmed ? tr`${by.name} a confirmé ta proposition${partly} : tu peux la publier` : said ? tr`${by.name} te demande de revoir ta proposition` : tr`${by.name} a refusé ta proposition`), said);
    line(p.person_id, confirmed ? tr`${by.name} a confirmé la proposition` : tr`${by.name} a refusé la proposition`);
    // The agent's own "publish it" line is open now; it closes when it pushes. A refusal with notes stays open too:
    // the agent has something to change. A plain refusal asks nothing more.
    if (!confirmed && !said && p.agent_id) this.inbox.doneFor(p.workspace_id, { kind: "proposal", id: p.id }, p.agent_id);
  }

  /** A skill proposal confirmed: the skill changed at once, so everyone's line closes and the proposer hears. */
  skillPublished(p: Proposal, by: Who, what = tr("les instructions sont à jour")): void {
    this.inbox.doneFor(p.workspace_id, { kind: "proposal", id: p.id });
    const line = (recipient: string) =>
      this.inbox.notify({
        workspaceId: p.workspace_id,
        recipient,
        reason: "decided",
        subject: { kind: "proposal", id: p.id },
        title: p.title,
        summary: tr`${by.name} a confirmé : ${what}`,
        link: `/id/proposals/${p.id}`,
        place: this.projectName(p.project_id),
        projectId: p.project_id,
        actor: by,
      });
    if (p.agent_id) line(p.agent_id);
    if (p.person_id !== by.id) line(p.person_id);
  }

  /** Published: the pusher's line closes; whoever confirmed hears, unless they saw it go out in their chat. */
  proposalPushed(p: Proposal, by: Who, seen = false): void {
    this.inbox.doneFor(p.workspace_id, { kind: "proposal", id: p.id }, by.id);
    if (p.agent_id) this.inbox.doneFor(p.workspace_id, { kind: "proposal", id: p.id }, p.agent_id);
    if (p.decided_by && !seen)
      this.inbox.notify({
        workspaceId: p.workspace_id,
        recipient: p.decided_by,
        reason: "decided",
        subject: { kind: "proposal", id: p.id },
        title: p.title,
        summary: tr`${by.name} a publié le changement que tu as confirmé`,
        link: `/id/proposals/${p.id}`,
        place: this.projectName(p.project_id),
        projectId: p.project_id,
        actor: by,
      });
  }

  /**
   * A small change went out at once, because the person asked for it in the chat. They already know: one quiet
   * line per page, brought up to date by the next one, so nothing an agent does in their name goes unseen.
   */
  changedOnRequest(p: Proposal, by: Who, earlier: Proposal[]): void {
    for (const x of earlier) if (x.decided_by) this.inbox.doneFor(p.workspace_id, { kind: "proposal", id: x.id }, x.decided_by);
    if (!p.decided_by) return;
    this.inbox.notify({
      workspaceId: p.workspace_id,
      recipient: p.decided_by,
      reason: "decided",
      subject: { kind: "proposal", id: p.id },
      title: p.title,
      summary: p.undoes ? tr`${by.name} a remis la version d'avant, à ta demande` : tr`${by.name} a fait un petit changement, à ta demande`,
      excerpt: p.asked ? tr`« ${p.asked} »` : "",
      link: `/id/proposals/${p.id}`,
      place: this.projectName(p.project_id),
      projectId: p.project_id,
      actor: by,
    });
  }

  /** An agent deleted something on a yes written in its chat: the person sees it, with their words, in case it was not one. */
  removed(r: Removal, titles: string[], person: string, by: Who): void {
    this.inbox.notify({
      workspaceId: r.workspace_id,
      recipient: person,
      reason: "decided",
      subject: { kind: "removal", id: r.id },
      title: titles.join(", "),
      summary: titles.length > 1 ? tr`${by.name} a mis ${titles.length} éléments dans les archives, à ta demande` : tr`${by.name} a mis cet élément dans les archives, à ta demande`,
      excerpt: r.said ? tr`« ${r.said} »` : "",
      link: "/",
      actor: by,
    });
  }

  // ---------- rules ----------

  /** An agent cannot follow a rule: everyone who may answer hears about it. */
  ruleAsked(q: RuleQuestion, by: Who, deciders: string[], place: string): void {
    for (const recipient of deciders) {
      this.inbox.notify({
        workspaceId: q.workspace_id,
        recipient,
        reason: "confirm",
        subject: { kind: "rule", id: q.id },
        title: q.target_title,
        summary: tr`${by.name} ne peut pas suivre une règle pour ${momentLabel[q.moment]}`,
        excerpt: (JSON.parse(q.blocked) as { text: string; note: string }[]).map((r) => `${r.text} : ${r.note}`).join(" · "),
        link: `/id/rules/questions/${q.id}`,
        place,
        actor: by,
      });
    }
  }

  /** Answered: the question closes for everyone; the agent hears what to do. */
  ruleDecided(q: RuleQuestion, by: Who, place: string): void {
    this.inbox.doneFor(q.workspace_id, { kind: "rule", id: q.id });
    const what =
      q.status === "allowed"
        ? tr`continue cette fois, hors règle : refais l'action avec question_id ${q.id}`
        : q.status === "rule"
          ? tr("mets la règle à jour : propose le changement avec propose_skill, puis refais l'action en la suivant")
          : tr("ne continue pas");
    this.inbox.notify({
      workspaceId: q.workspace_id,
      recipient: q.agent_id,
      reason: "decided",
      subject: { kind: "rule", id: q.id },
      title: q.target_title,
      summary: tr`${by.name} a répondu : ${what}`,
      excerpt: q.decided_note,
      link: `/id/rules/questions/${q.id}`,
      place,
      actor: by,
    });
    if (q.status !== "allowed" && q.status !== "rule") this.inbox.doneFor(q.workspace_id, { kind: "rule", id: q.id }, q.agent_id);
  }

  /** The people who may confirm a proposal in this project. */
  confirmersOf(workspaceId: string, project: Folder | null, leadsOnly: boolean): string[] {
    return this.store
      .members(workspaceId)
      .filter((m) => m.status === "active")
      .filter((m) => {
        if (!project) return !leadsOnly || m.role === "owner" || m.role === "admin";
        const caps = this.library.capsAt({ userId: m.id, workspaceId, role: m.role }, project.id);
        return leadsOnly ? caps.has("settings") : caps.has("confirm");
      })
      .map((m) => m.id);
  }
}

// ======================= routes and pages =======================

export interface InboxDeps {
  store: Store;
  notifier: Notifier;
  actor: (req: Request) => Promise<Actor | null>;
  form: express.RequestHandler;
  sameOrigin: express.RequestHandler;
}

class InboxError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const VIEWS: InboxView[] = ["todo", "all", "done"];
const viewOf = (v: unknown): InboxView => (VIEWS.includes(v as InboxView) ? (v as InboxView) : "todo");

/** An app link (/id/…) that names its project, so the app shows that project's menu. */
function withProject(link: string, projectId: string | null): string {
  if (!projectId || !link.startsWith("/id/") || /[?&]project=/.test(link)) return link;
  const [path, hash = ""] = link.split("#");
  return `${path}${path!.includes("?") ? "&" : "?"}project=${encodeURIComponent(projectId)}${hash ? `#${hash}` : ""}`;
}

export function notificationJson(n: Notification) {
  return {
    id: n.id,
    reason: n.reason,
    reason_label: reasonLabel[n.reason],
    subject: { kind: n.subject_kind, id: n.subject_id },
    title: n.title,
    summary: n.summary,
    excerpt: n.excerpt || null,
    link: n.link,
    place: n.place || null,
    from: { id: n.actor_id, name: n.actor_name, role: n.actor_role },
    count: n.count,
    at: n.updated_at,
    asked_at: n.created_at,
    read: Boolean(n.read_at),
    done: Boolean(n.done_at),
    done_at: n.done_at,
  };
}

export function mountInbox(app: Express, deps: InboxDeps): void {
  const { store, notifier, form, sameOrigin } = deps;
  const { inbox } = notifier;
  const json = express.json({ limit: "256kb" });
  const me = (a: Actor) => (a.agent ? a.agent.id : a.user.id);
  const mine = (a: Actor, id: string): Notification => {
    const n = inbox.get(id);
    if (!n || n.workspace_id !== a.workspaceId || n.recipient !== me(a)) throw new InboxError(404, "No such notification.");
    return n;
  };
  const api =
    (fn: (a: Actor, req: Request, res: Response) => unknown) =>
    async (req: Request, res: Response) => {
      try {
        const a = await deps.actor(req);
        if (!a) return res.status(401).json({ error: "Sign in first." });
        const out = await fn(a, req, res);
        if (!res.headersSent) res.json(out);
      } catch (error) {
        if (error instanceof InboxError) return res.status(error.status).json({ error: error.message });
        console.error(error);
        if (!res.headersSent) res.status(500).json({ error: "Something went wrong." });
      }
    };
  const html =
    (fn: (a: Actor, req: Request, res: Response) => string | void) =>
    async (req: Request, res: Response) => {
      try {
        const a = await deps.actor(req);
        if (!a) return res.redirect(`/id/login?next=${encodeURIComponent(req.originalUrl)}`);
        const out = fn(a, req, res);
        if (typeof out === "string" && !res.headersSent) res.send(out);
      } catch (error) {
        const status = error instanceof InboxError ? error.status : 500;
        if (!(error instanceof InboxError)) console.error(error);
        res.status(status).send(page({ title: tr("Oups"), body: tr`<h1>Impossible</h1><p class="lead">${esc(error instanceof Error ? error.message : "")}</p>` }));
      }
    };

  // ---------- JSON: the app (badge) and the connector (the agent's inbox) ----------

  app.get("/id/api/inbox", api((a, req) => {
    const view = viewOf(req.query.view);
    const limit = Number(req.query.limit ?? 50) || 50;
    const reasons = typeof req.query.reason === "string" ? req.query.reason.split(",").filter((r): r is Reason => REASONS.includes(r as Reason)) : [];
    const items = inbox.list(a.workspaceId, me(a), view, limit).filter((n) => !reasons.length || reasons.includes(n.reason));
    return { items: items.map(notificationJson), counts: inbox.counts(a.workspaceId, me(a)) };
  }));
  app.get("/id/api/inbox/count", api((a, req) => {
    const projectId = typeof req.query.project === "string" && /^[\w-]{1,80}$/.test(req.query.project) ? req.query.project : null;
    if (!projectId) return inbox.counts(a.workspaceId, me(a));
    const names = notifier.projectNames(a);
    const open = inbox.list(a.workspaceId, me(a), "todo", 500).filter((n) => notifier.projectOfLine(n, names) === projectId);
    return { unread: open.filter((n) => !n.read_at).length, todo: open.length, done_week: 0 };
  }));
  app.post("/id/api/inbox/read-all", json, api((a) => ({ read: inbox.readAll(a.workspaceId, me(a)) })));
  /**
   * The connector found comments that ask this agent (it reads them in artifact-server). They join the
   * agent's inbox and history once each, already read: the agent has seen them.
   */
  app.post("/id/api/inbox/requests", json, api((a, req) => {
    if (!a.agent) throw new InboxError(403, "Only an agent reports what it was asked.");
    const list = Array.isArray(req.body?.items) ? (req.body.items as Record<string, unknown>[]).slice(0, 100) : [];
    let added = 0;
    for (const r of list) {
      const threadId = String(r.thread_id ?? "");
      const askedAt = String(r.asked_at ?? "");
      if (!threadId) continue;
      const known = store.db
        .prepare("SELECT 1 FROM notifications WHERE workspace_id = ? AND recipient = ? AND subject_kind = 'thread' AND subject_id = ? AND (done_at IS NULL OR updated_at >= ?) LIMIT 1")
        .get(a.workspaceId, a.agent.id, threadId, askedAt || "9999");
      if (known) continue;
      const author = String(r.author ?? tr("Quelqu'un")).slice(0, 80);
      const line = inbox.notify({
        workspaceId: a.workspaceId,
        recipient: a.agent.id,
        reason: "mention",
        subject: { kind: "thread", id: threadId },
        title: String(r.page_name ?? tr("Une page")).slice(0, 200),
        summary: tr`${author} te demande`,
        excerpt: String(r.comment ?? ""),
        link: String(r.link ?? "/"),
        actor: { id: `name:${author}`, name: author, role: "human" },
      });
      if (line) (inbox.setRead(line.id, true), added++);
    }
    return { added };
  }));

  app.post("/id/api/inbox/:id", json, api((a, req) => {
    const n = mine(a, String(req.params.id));
    const b = (req.body ?? {}) as Record<string, unknown>;
    if (typeof b.read === "boolean") inbox.setRead(n.id, b.read);
    if (typeof b.done === "boolean") inbox.setDone(n.id, b.done);
    return { item: notificationJson(inbox.get(n.id)!) };
  }));
  // ---------- pages ----------

  app.get("/id/inbox", html((a, req) => {
    // « Propositions » is a filter of the inbox (it replaced the menu entry, 18 Dec): every proposal line, open or decided.
    const view: PageView = req.query.view === "proposals" ? "proposals" : viewOf(req.query.view);
    const embed = req.query.embed === "1";
    const projectId = typeof req.query.project === "string" && /^[\w-]{1,80}$/.test(req.query.project) ? req.query.project : null;
    // Inside a project, its inbox shows only that project's lines; the home inbox shows everything (owner, 18 Dec).
    // Each line's link names its project, so the app opens it with the right project menu.
    const names = notifier.projectNames(a);
    const scoped = (list: Notification[]): Notification[] =>
      list
        .map((n) => ({ n, pid: notifier.projectOfLine(n, names) }))
        .filter(({ pid }) => !projectId || pid === projectId)
        .map(({ n, pid }) => ({ ...n, link: withProject(n.link, pid) }));
    const items = view === "proposals"
      ? scoped(inbox.list(a.workspaceId, me(a), "all", 500).filter((n) => n.subject_kind === "proposal")).slice(0, 200)
      : scoped(inbox.list(a.workspaceId, me(a), view, projectId ? 500 : 200)).slice(0, 200);
    const open = scoped(inbox.list(a.workspaceId, me(a), "todo", 500));
    const proposalsTodo = open.filter((n) => n.subject_kind === "proposal").length;
    const counts = projectId
      ? { unread: open.filter((n) => !n.read_at).length, todo: open.length, done_week: 0 }
      : inbox.counts(a.workspaceId, me(a));
    const wanted = typeof req.query.n === "string" ? items.find((n) => n.id === req.query.n) : undefined;
    const sel = wanted ?? items[0] ?? null;
    if (sel && !sel.read_at && wanted) inbox.setRead(sel.id, true);
    const acted = typeof req.query.after === "string" ? inbox.get(req.query.after) : null;
    const said = acted && acted.workspace_id === a.workspaceId && acted.recipient === me(a) ? notifier.noticeFor(acted, req.query.did === "archive") : null;
    const notice = said ? { id: acted!.id, title: acted!.title, text: said } : null;
    return page({ title: tr("Boîte de réception"), user: a.user, embed, full: true, body: inboxPage(store, a, view, items, sel, { ...counts, proposals: proposalsTodo }, embed, projectId, sel ? notifier.previewOfLine(a, sel) : null, notice) });
  }));
  app.post("/id/inbox/read-all", form, sameOrigin, html((a, req, res) => {
    inbox.readAll(a.workspaceId, me(a));
    res.redirect(backTo(req));
  }));
  app.post("/id/inbox/:id", form, sameOrigin, html((a, req, res) => {
    const n = mine(a, String(req.params.id));
    const action = String(req.body?.action ?? "");
    if (action === "done") inbox.setDone(n.id, true);
    else if (action === "undone") inbox.setDone(n.id, false);
    else if (action === "unread") inbox.setRead(n.id, false);
    else if (action === "read") inbox.setRead(n.id, true);
    res.redirect(backTo(req));
  }));

  /** One agent: what it was asked, by whom, and what became of it. Anyone in the team may look. */
  app.get("/id/agents/:id", html((a, req) => {
    const agent = store.agentById(String(req.params.id));
    if (!agent || agent.workspace_id !== a.workspaceId) throw new InboxError(404, "Agent introuvable.");
    const owner = store.userById(agent.owner_user_id);
    const tab = req.query.tab === "history" ? "history" : "requests";
    const embed = req.query.embed === "1";
    const items = inbox.list(a.workspaceId, agent.id, tab === "history" ? "done" : "todo", 200);
    return page({
      title: agent.name,
      user: a.user,
      embed,
      wide: true,
      up: "/review/settings/agents",
      // Name, keys and access are managed in Réglages > Agents; this page shows what the agent was asked.
      body: agentPage(store, agent, owner?.name ?? "?", items, inbox.counts(a.workspaceId, agent.id), tab, embed,
        agent.owner_user_id === a.user.id || a.role === "owner" || a.role === "admin"
          ? tr`<p class="agp-hint" style="margin:0 0 14px">Nom, clé permanente et accès : <a class="link" href="/review/settings/agents" target="_top">Réglages &gt; Agents</a>.</p>`
          : ""),
    });
  }));
}

/** Back to the inbox after a form, keeping the tab and the selected line (only our own pages). */
function backTo(req: Request): string {
  const back = String(req.body?.back ?? "/id/inbox");
  return back.startsWith("/id/inbox") || back.startsWith("/id/agents/") ? back : "/id/inbox";
}

// ======================= HTML =======================

const ICONS: Record<string, string> = {
  mention: `<circle cx="8" cy="8" r="2.6"/><path d="M10.6 8v1.2a1.8 1.8 0 0 0 3.4.6A6 6 0 1 0 11 13.2"/>`,
  more: `<circle cx="3.5" cy="8" r=".6"/><circle cx="8" cy="8" r=".6"/><circle cx="12.5" cy="8" r=".6"/>`,
  archive: `<path d="M2.5 3h11v3h-11zM3.5 6v6.5a1 1 0 0 0 1 1h7a1 1 0 0 0 1-1V6M6.5 9h3"/>`,
  confirm: `<path d="m3.5 8.5 3 3 6-7"/>`,
  task: `<rect x="3" y="3" width="10" height="10" rx="2.5"/><path d="m6 8 1.5 1.5L10.5 6.5"/>`,
  reply: `<path d="M13.5 8.5a5 5 0 0 1-7.4 4.4L3 13.5l.7-2.8A5 5 0 1 1 13.5 8.5z"/>`,
  decided: `<circle cx="4.5" cy="4" r="1.5"/><circle cx="4.5" cy="12" r="1.5"/><circle cx="11.5" cy="6" r="1.5"/><path d="M4.5 5.5v5M11.5 7.5c0 2-2 2.5-7 3"/>`,
  check: `<path d="m3.5 8.5 3 3 6-7"/>`,
  dot: `<circle cx="8" cy="8" r="3"/>`,
  open: `<path d="M9 3h4v4M13 3 7.5 8.5M11.5 9.5v3a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1h3"/>`,
  undo: `<path d="M5.5 4 2.5 7l3 3M2.5 7h7a4 4 0 0 1 0 8H8"/>`,
  inbox: `<path d="M2 9.5V12.5a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1V9.5M2 9.5 3.7 3.2a1 1 0 0 1 1-.7h6.6a1 1 0 0 1 1 .7L14 9.5M2 9.5h3.2l1 1.6h3.6l1-1.6H14"/>`,
};
const icon = (name: string, cls = "") => `<svg class="ic ${cls}" viewBox="0 0 16 16" aria-hidden="true">${ICONS[name] ?? ""}</svg>`;

const CSS = `<style>
.ibx{--acc:var(--d-accent);display:flex;height:calc(100vh - 120px);min-height:460px;border:1px solid var(--d-line);border-radius:12px;overflow:hidden;background:var(--d-bg);font-size:13.5px;line-height:1.45}
main.embed .ibx{height:100vh;border:0;border-radius:0}
main.col.full.embed{padding:0}
.ibx .ic{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round;flex:none}
.ibx-list{width:420px;flex:none;border-right:1px solid var(--d-line);display:flex;flex-direction:column;min-width:0}
.ibx-lh{display:flex;align-items:center;gap:10px;height:48px;padding:0 12px 0 20px;border-bottom:1px solid var(--d-line);flex:none}
.ibx-lh h1{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:14px;font-weight:600;margin:0;letter-spacing:0;font-family:inherit}
.ibx-seg{display:flex;background:var(--d-bg-soft);border-radius:7px;padding:2px;margin-left:auto}
.ibx-lh > .ibx-seg:first-child{margin-left:0;margin-right:auto}
.ibx-seg a{white-space:nowrap;font-size:12.5px;font-weight:500;padding:3px 10px;border-radius:5px;color:var(--d-ink-2);text-decoration:none}
.ibx-seg a.on{background:var(--d-bg);color:var(--d-ink);box-shadow:0 1px 2px rgba(0,0,0,.08)}
.ibx-seg a span{color:var(--d-ink-3);margin-left:4px;font-weight:400}
.ibx-ib{width:28px;height:28px;border-radius:6px;display:grid;place-items:center;color:var(--d-ink-3);background:none;border:0;padding:0;cursor:pointer}
.ibx-ib:hover{background:var(--d-hover);color:var(--d-ink)}
.ibx-scroll{overflow:auto;flex:1;padding-bottom:12px}
.ibx-grp{font-size:11px;font-weight:600;color:var(--d-ink-3);padding:14px 20px 6px;text-transform:uppercase;letter-spacing:.05em}
.ibx-row{display:flex;gap:12px;padding:10px 12px 10px 14px;position:relative;margin:0 6px;border-radius:8px;color:inherit;text-decoration:none}
.ibx-row:hover{background:var(--d-hover)}
.ibx-row.sel{background:light-dark(#f1f3f9,#23262f)}
.ibx-row .un{position:absolute;left:3px;top:21px;width:6px;height:6px;border-radius:50%;background:var(--acc)}
.ibx-av{position:relative;flex:none;width:28px;height:28px;margin-left:6px}
.ibx-av .rs{position:absolute;right:-4px;bottom:-4px;width:16px;height:16px;border-radius:50%;display:grid;place-items:center;box-shadow:0 0 0 2px var(--d-bg);color:#fff}
.ibx-av .rs .ic{width:10px;height:10px;stroke-width:2.2}
.rs.mention{background:var(--acc)}.rs.confirm{background:#e0663a}.rs.task{background:#c9971c}.rs.reply{background:#7d7d84}.rs.decided{background:#2f9a5a}
.ibx-rb{flex:1;min-width:0}
.ibx-l1{display:flex;align-items:baseline;gap:8px}
.ibx-ttl{font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--d-ink)}
.ibx-tm{margin-left:auto;font-size:12px;color:var(--d-ink-3);white-space:nowrap}
.ibx-l2{color:var(--d-ink-2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:13px}
.ibx-l2 b{font-weight:500;color:var(--d-ink)}
.ibx-row.rd .ibx-ttl{font-weight:500;color:var(--d-ink-2)}.ibx-row.rd .ibx-l2,.ibx-row.rd .ibx-l2 b{color:var(--d-ink-3)}
.ibx-l2.pl{display:flex;align-items:center;gap:8px}.ibx-l2.pl>span:first-child{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis}.ibx-l2.pl .ibx-pill{flex:none;margin:0}
.ibx-pill{display:inline-block;font-size:11.5px;font-weight:500;padding:0 7px;border-radius:5px;background:var(--d-bg-soft);color:var(--d-ink-2);margin-left:2px}
.ibx-pill.confirm{background:light-dark(#fdf0ea,#3a2a22);color:light-dark(#b4502a,#f0a07c)}
.ibx-empty{padding:60px 28px;text-align:center;color:var(--d-ink-3)}
.ibx-empty .ic{width:28px;height:28px;margin-bottom:10px}
.ibx-det{flex:1;display:flex;flex-direction:column;min-width:0}
.ibx-btn{display:inline-flex;align-items:center;gap:6px;font:500 12.5px/1 inherit;font-family:inherit;padding:7px 10px;border-radius:7px;border:1px solid var(--d-line);background:var(--d-bg);color:var(--d-ink);text-decoration:none;cursor:pointer;white-space:nowrap}
.ibx-btn:hover{background:var(--d-hover)}
.ibx-btn.dk{background:var(--d-primary);color:var(--d-on-primary);border-color:var(--d-primary)}
.ibx-kb{font-size:10.5px;color:var(--d-ink-3);border:1px solid var(--d-line);border-radius:4px;padding:1px 4px;font-weight:500;line-height:1.2}
.ibx-btn.dk .ibx-kb{color:inherit;opacity:.6;border-color:currentColor}
.ibx-dc{padding:20px 24px 18px;flex:none;max-height:60%;overflow:auto}
.ibx-dc:has(.ibx-menu[open]){overflow:visible}
.ibx-top{display:flex;align-items:center;gap:12px}
.ibx-top h2{font:600 16px/1.3 var(--d-font);margin:0;color:var(--d-ink);overflow-wrap:anywhere}
.ibx-top p{margin:2px 0 0;font-size:13px;color:var(--d-ink-2)}
.ibx-ex{margin:14px 0 0;max-width:760px;font-size:14px;line-height:1.5;color:var(--d-ink);white-space:pre-wrap;overflow-wrap:anywhere}
.ibx-at{color:#4a6cf7;font-weight:500}
.ibx-act{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:16px}.ibx-open{margin-left:auto}
/* A question answered in the page below: only "open" and the menu are left, on the title's line. */
.ibx-dc.solo{display:flex;align-items:center;justify-content:space-between;gap:12px}.ibx-dc.solo .ibx-top{min-width:0}
.ibx-dc.solo .ibx-act{flex:none;margin:0}.ibx-dc.solo .ibx-menu{order:1}.ibx-dc.solo .ibx-menu>div{left:auto;right:0}.ibx-act form{margin:0}
.ibx-ans{display:contents}.ibx-ch{display:flex;gap:8px}.ibx-ch[hidden],.ibx-fb[hidden]{display:none}
/* Writing a note takes the whole row: one box, its buttons inside; the other actions step aside. */
.ibx-act.fb>:not(.ibx-ans){display:none}
.ibx-fb{flex:1 1 100%;max-width:680px;border:1px solid var(--d-line-strong);border-radius:10px;background:var(--d-bg);padding:10px 10px 10px 14px}
.ibx-fb:focus-within{border-color:var(--d-ink-3)}
.ibx-fb textarea{display:block;width:100%;min-height:44px;max-height:180px;padding:0;border:0;outline:0;background:none;resize:none;font:14px/1.5 var(--d-font);color:var(--d-ink)}
.ibx-fb textarea::placeholder{color:var(--d-ink-3)}
.ibx-fbb{display:flex;justify-content:flex-end;gap:6px;margin-top:8px}
.ibx-fbb .ibx-btn:not(.dk){border-color:transparent;color:var(--d-ink-2)}
.ibx-menu{position:relative}.ibx-menu summary{list-style:none}.ibx-menu summary::-webkit-details-marker{display:none}
.ibx-menu>div{position:absolute;left:0;top:34px;z-index:5;padding:4px;border-radius:9px;background:var(--d-bg);box-shadow:var(--d-shadow-menu)}
.ibx-menu>div button{display:flex;align-items:center;gap:9px;width:100%;padding:7px 12px 7px 9px;border:0;border-radius:6px;background:none;color:var(--d-ink);font:13px/1.3 var(--d-font);white-space:nowrap}
.ibx-menu>div button:hover{background:var(--d-hover)}.ibx-menu>div .ic{color:var(--d-ink-2)}
.ibx-note{display:flex;align-items:center;gap:8px;padding:9px 24px;border-bottom:1px solid var(--d-line);background:var(--d-bg-soft);font-size:13px;color:var(--d-ink-2)}
.ibx-note b{font-weight:500;color:var(--d-ink)}.ibx-note .ic{color:#2f9a5a}.ibx-note a{margin-left:auto;color:var(--d-ink)}
.ibx-pv{flex:1;min-height:0;width:100%;border:0;border-top:1px solid var(--d-line);background:var(--d-bg-side)}
.ibx-foot{display:flex;gap:16px;padding:12px 28px;border-top:1px solid var(--d-line);font-size:12px;color:var(--d-ink-3);flex:none}
.ibx-foot .ibx-kb{margin-right:3px}
.ibx-more{display:flex;align-items:center;gap:6px;margin:10px 16px 16px;padding:8px 10px;border-radius:8px;font-size:13px;color:var(--d-ink-2);text-decoration:none}
.ibx-more:hover{background:var(--d-hover,rgba(0,0,0,.04));color:var(--d-ink)}
.ibx-more svg{width:14px;height:14px}
@media (max-width:860px){.ibx-list{width:100%;border-right:0}.ibx-det{display:none}}
/* agent page */
.agp-h{display:flex;align-items:center;gap:14px;margin:6px 0 4px}
.agp-h h1{margin:0}
.agp-m{color:var(--d-ink-2);font-size:13.5px}
.agp-on{display:inline-block;width:7px;height:7px;border-radius:50%;background:#2f9a5a;margin-right:6px;vertical-align:1px}
.agp-on.off{background:var(--d-ink-3)}
.agp-stats{display:flex;gap:10px;margin:22px 0 18px}
.agp-st{flex:1;border:1px solid var(--d-line);border-radius:10px;padding:10px 14px}
.agp-st b{display:block;font-size:20px;font-weight:600}.agp-st span{font-size:12px;color:var(--d-ink-3)}
.agp-tabs{display:flex;gap:18px;border-bottom:1px solid var(--d-line);margin-bottom:4px}
.agp-tabs a{padding:8px 0;font-weight:500;color:var(--d-ink-3);text-decoration:none}.agp-tabs a.on{color:var(--d-ink);box-shadow:inset 0 -2px 0 var(--d-ink)}
.agp-req{display:flex;align-items:center;gap:12px;padding:11px 4px;border-bottom:1px solid var(--d-line);color:inherit;text-decoration:none}
.agp-req:hover{background:var(--d-hover)}
.agp-req .rb{flex:1;min-width:0}
.agp-req .q{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--d-ink)}
.agp-req .w{font-size:12px;color:var(--d-ink-3)}
.agp-s{font-size:11.5px;font-weight:500;padding:2px 8px;border-radius:10px;white-space:nowrap;display:inline-flex;align-items:center;gap:5px}
.agp-s::before{content:"";width:6px;height:6px;border-radius:50%;background:currentColor}
.agp-s.w{color:light-dark(#3b5ccc,#9db1ff);background:light-dark(#eef2ff,#232a44)}.agp-s.r{color:light-dark(#a16207,#f2c46b);background:light-dark(#fef6e0,#3a3120)}.agp-s.ok{color:light-dark(#237a46,#7fd394);background:light-dark(#e9f7ee,#1f3326)}
.agp-req .tm{width:64px;text-align:right;font-size:12px;color:var(--d-ink-3)}
.agp-hint{margin-top:18px;font-size:12.5px;color:var(--d-ink-3);max-width:640px}
</style>`;

/** "5 min", "2 h", "18:40" (yesterday), "10 déc." */
export function ago(iso: string, now = Date.now()): string {
  const min = Math.floor((now - new Date(iso).getTime()) / 60_000);
  if (min < 1) return tr("à l'instant");
  if (min < 60) return `${min} min`;
  if (min < 12 * 60 && dayLabel(iso) === tr("Aujourd'hui")) return `${Math.floor(min / 60)} h`;
  if (dayLabel(iso) === tr("Hier") || dayLabel(iso) === tr("Aujourd'hui")) return timeOf(iso);
  return new Date(iso).toLocaleDateString(locale(), { day: "numeric", month: "short" });
}

/** The actor's face: initials for a person, the robot for an agent. */
function face(store: Store, id: string, name: string, size: number): string {
  if (id.startsWith("agt_")) {
    const g = store.agentById(id);
    const owner = g ? (store.userById(g.owner_user_id)?.name ?? "") : "";
    return avatar({ key: id, name, owner }, size);
  }
  const u = id.startsWith("usr_") ? store.userById(id) : null;
  return avatar({ key: u?.email ?? name, name, owner: null }, size);
}

/** Text with @names in colour. */
function withMentions(text: string): string {
  return esc(text).replace(/(^|[\s(«"'])(@[\p{L}\p{N}_.-]+)/gu, (_m, pre: string, at: string) => `${pre}<span class="ibx-at">${at}</span>`);
}

type PageView = InboxView | "proposals";

function inboxPage(store: Store, a: Actor, view: PageView, items: Notification[], sel: Notification | null, counts: { unread: number; todo: number; proposals: number }, embed: boolean, projectId: string | null = null, preview: string | null = null, notice: { id: string; title: string; text: string } | null = null): string {
  const keep = { ...(projectId ? { project: projectId } : {}), ...(embed ? { embed: "1" } : {}) };
  const qs = (extra: Record<string, string>) => {
    const p = new URLSearchParams({ ...(view !== "todo" ? { view } : {}), ...extra, ...keep });
    const s = p.toString();
    return `/id/inbox${s ? `?${s}` : ""}`;
  };
  const tabs = (
    [
      ["todo", tr("À traiter"), counts.todo],
      ["all", tr("Tout"), 0],
      ["done", tr("Archives"), 0],
      ["proposals", tr("Propositions"), counts.proposals],
    ] as const
  )
    .map(([v, label, n]) => {
      const p = new URLSearchParams({ ...(v !== "todo" ? { view: v } : {}), ...keep }).toString();
      return `<a class="${v === view ? "on" : ""}" href="/id/inbox${p ? `?${p}` : ""}">${label}${n ? `<span>${n}</span>` : ""}</a>`;
    })
    .join("");

  let rows = "";
  let day = "";
  for (const n of items) {
    const d = dayLabel(view === "done" && n.done_at ? n.done_at : n.updated_at);
    if (d !== day) {
      rows += `<div class="ibx-grp">${esc(d)}</div>`;
      day = d;
    }
    const unread = !n.read_at && !n.done_at;
    const [first, ...rest] = n.summary.split(n.actor_name);
    const summary = n.summary.startsWith(n.actor_name) ? `<b>${esc(n.actor_name)}</b>${esc(rest.join(n.actor_name))}` : esc(first ?? n.summary);
    const extra =
      n.reason === "confirm"
        ? `<span class="ibx-pill confirm">${n.subject_kind === "rule" ? tr("À répondre") : tr("À confirmer")}</span>`
        : n.reason === "mention" && n.excerpt
          ? ` · ${esc(n.excerpt.replace(/\s+/g, " ").slice(0, 90))}`
          : n.count > 1
            ? tr` · ${n.count} nouveautés`
            : "";
    rows += `<a class="ibx-row${n.id === sel?.id ? " sel" : ""}${unread ? "" : " rd"}" href="${esc(qs({ n: n.id }))}" data-id="${esc(n.id)}">${unread ? `<span class="un"></span>` : ""}
<span class="ibx-av">${face(store, n.actor_id, n.actor_name, 28)}<span class="rs ${n.reason}">${icon(n.reason)}</span></span>
<span class="ibx-rb"><span class="ibx-l1"><span class="ibx-ttl">${esc(n.title)}</span><span class="ibx-tm">${esc(ago(n.updated_at))}</span></span>
${n.reason === "confirm" ? `<span class="ibx-l2 pl"><span>${summary}</span>${n.done_at ? "" : extra}</span>` : `<span class="ibx-l2" style="display:block">${summary}${extra}</span>`}</span></a>`;
  }
  // The full history of a project's proposals stays one click away (its old page).
  const more = view !== "proposals" || !projectId ? "" : tr`<a class="ibx-more" href="/id/projects/${esc(encodeURIComponent(projectId))}/proposals${embed ? "?embed=1" : ""}">Historique des propositions du projet${icon("open")}</a>`;
  const empty =
    view === "proposals"
      ? tr("Aucune proposition. Quand un agent propose un changement, il arrive ici pour que tu le confirmes.")
      : view === "done"
      ? tr("Rien dans les archives pour l'instant. Ce que tu as traité ou archivé se retrouve ici.")
      : view === "all"
        ? tr("Rien ici pour l'instant. Quand on te cite, te confie une tâche ou te demande de confirmer, ça arrive ici.")
        : tr("Tout est traité. Quand on te cite, te confie une tâche ou te demande de confirmer, ça arrive ici.");

  const back = qs(sel ? { n: sel.id } : {});
  const form = (action: string, inner: string, cls = "ibx-btn", extra = "") =>
    `<form method="post" action="/id/inbox/${esc(sel!.id)}"${extra}><input type="hidden" name="action" value="${action}"><input type="hidden" name="back" value="${esc(back)}"><button class="${cls}" type="submit">${inner}</button></form>`;
  const openLabel = sel?.subject_kind === "thread" ? tr("Ouvrir le fil") : tr("Afficher en complet");
  const target = embed ? ` target="_top"` : "";
  // What the person can do comes right after the message: the answer first, then open or archive.
  const asks = sel !== null && sel.reason === "confirm" && !sel.done_at;
  const reply = asks && sel.subject_kind === "proposal"
    ? tr`<form class="ibx-ans" method="post" action="/id/proposals/${esc(encodeURIComponent(sel.subject_id))}/confirm"><input type="hidden" name="back" value="${esc(qs({ after: sel.id }))}">
<div class="ibx-fb" hidden><textarea name="note" rows="2" maxlength="2000" placeholder="Que doit changer ${esc(sel.actor_name)} ?"></textarea><div class="ibx-fbb"><button class="ibx-btn" type="button" data-fb="0">Annuler</button><button class="ibx-btn dk" type="submit" formaction="/id/proposals/${esc(encodeURIComponent(sel.subject_id))}/refuse">Envoyer le retour</button></div></div>
<div class="ibx-ch"><button class="ibx-btn dk" type="submit">${icon("check")}Confirmer</button><button class="ibx-btn" type="button" data-fb="1">${icon("reply")}Faire un retour</button><button class="ibx-btn" type="submit" formaction="/id/proposals/${esc(encodeURIComponent(sel.subject_id))}/refuse">Refuser</button></div></form>`
    : "";
  const archiveBack = sel ? `<input type="hidden" name="back" value="${esc(qs({ after: sel.id, did: "archive" }))}">` : "";
  const archive = !sel
    ? ""
    : sel.done_at
      ? form("undone", tr`${icon("undo")}Remettre à traiter`, "ibx-btn", ` data-key="e"`)
      : `<form method="post" action="/id/inbox/${esc(sel.id)}"${asks ? "" : ` data-key="e"`} title="${asks ? tr("L'agent attend toujours une réponse.") : tr("Archiver (E). Rien n'est envoyé, et tu la retrouves dans Archives.")}"><input type="hidden" name="action" value="done">${archiveBack}<button class="${asks ? "" : "ibx-btn"}" type="submit">${icon("archive")}${asks ? tr("Archiver sans répondre") : tr("Archiver")}</button></form>`;
  // The rare actions have words, in one small menu.
  const unread = sel && !sel.done_at ? form("unread", tr`${icon("dot")}Marquer comme non lu`, "", ` data-key="u"`) : "";
  const menu = unread ? tr`<details class="ibx-menu"><summary class="ibx-ib" aria-label="Autres actions" title="Autres actions">${icon("more")}</summary><div>${asks ? archive : ""}${unread}</div></details>` : "";
  const open = sel ? tr`<a class="ibx-btn ibx-open" href="${esc(sel.link)}"${sel.link.startsWith("/id/") && embed ? "" : target} data-open title="${openLabel} (Entrée)">${icon("open")}${openLabel}</a>` : "";
  const actions = !sel ? "" : `<div class="ibx-act">${reply}${asks ? "" : archive}${menu}${open}</div>`;
  // One header: who, on what, when. No second title bar above it.
  const why = sel
    ? `<div class="ibx-top">${face(store, sel.actor_id, sel.actor_name, 32)}<div><h2>${esc(sel.title)}</h2><p>${esc(sel.summary)}${sel.place ? ` · ${esc(sel.place)}` : ""} · ${esc(ago(sel.updated_at))}${sel.count > 1 ? tr` · ${sel.count} nouveautés` : ""}</p></div></div>`
    : "";
  const message = sel?.excerpt
    ? `<p class="ibx-ex">${withMentions(sel.excerpt)}</p>`
    : "";
  // With a preview, the words stay short on top and the work takes the room. A task or a question already shows its own text.
  const words = !sel || sel.subject_kind === "task" || sel.subject_kind === "rule" ? "" : message;
  const body = !sel
    ? ""
    : preview
      ? tr`<div class="ibx-dc pv${sel.subject_kind === "rule" && asks ? " solo" : ""}">${why}${words}${actions}</div>
<iframe class="ibx-pv" src="${esc(preview)}" data-after="${esc(qs({ n: sel.id, after: sel.id }))}" title="Aperçu : ${esc(sel.title)}"></iframe>`
      : `<div class="ibx-dc">${why}${message}${actions}</div>`;
  const detail = sel
    ? body
    : tr`<div class="ibx-empty" style="margin:auto">${icon("inbox")}<div>Sélectionne une ligne pour la voir ici.</div></div>`;

  const readAll = counts.unread
    ? tr`<form method="post" action="/id/inbox/read-all" style="margin:0"><input type="hidden" name="back" value="${esc(back)}"><button class="ibx-ib" title="Tout marquer comme lu">${icon("check")}</button></form>`
    : "";
  return `${CSS}<div class="ibx">
<section class="ibx-list"><div class="ibx-lh">${embed ? "" : tr("<h1>Boîte de réception</h1>")}<div class="ibx-seg">${tabs}</div>${readAll}</div>
<div class="ibx-scroll">${rows || `<div class="ibx-empty">${icon("inbox")}<div>${esc(empty)}</div></div>`}${more}</div></section>
<section class="ibx-det">${notice ? tr`<div class="ibx-note" role="status">${icon("check")}<span><b>${esc(notice.title)}</b> · ${esc(notice.text)}</span><a href="${esc(`/id/inbox?${new URLSearchParams({ view: "all", n: notice.id, ...keep })}`)}">Revoir</a></div>` : ""}${detail}</section></div>
<script>
(() => {
  const rows = [...document.querySelectorAll(".ibx-row")];
  const at = rows.findIndex((r) => r.classList.contains("sel"));
  const go = (i) => { const r = rows[Math.max(0, Math.min(rows.length - 1, i))]; if (r) location.href = r.href; };
  const onKey = (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey || /^(INPUT|TEXTAREA|SELECT|BUTTON|SUMMARY)$/.test(e.target?.tagName ?? "")) return;
    const k = e.key.toLowerCase();
    if (["j", "k", "e", "u"].includes(k)) e.stopImmediatePropagation();
    if (k === "j" || e.key === "ArrowDown") { e.preventDefault(); go(at + 1); }
    else if (k === "k" || e.key === "ArrowUp") { e.preventDefault(); go(at - 1); }
    else if (e.key === "Enter") { const o = document.querySelector("[data-open]"); if (o) o.click(); }
    else if (k === "e" || k === "u") { const f = document.querySelector('form[data-key="' + k + '"]'); if (f) f.submit(); }
  };
  document.addEventListener("keydown", onKey);
  // « Faire un retour » opens the text box in place of the buttons.
  const fb = document.querySelector(".ibx-fb");
  document.querySelectorAll("[data-fb]").forEach((b) => b.addEventListener("click", () => {
    const on = b.dataset.fb === "1", t = fb.querySelector("textarea");
    fb.hidden = !on; document.querySelector(".ibx-ch").hidden = on;
    fb.closest(".ibx-act").classList.toggle("fb", on);
    t.required = on; if (on) t.focus(); else t.value = "";
  }));
  // The box grows with the text; Escape closes it, Cmd or Ctrl + Enter sends.
  fb?.querySelector("textarea").addEventListener("input", (e) => { e.target.style.height = "auto"; e.target.style.height = e.target.scrollHeight + "px"; });
  fb?.addEventListener("keydown", (e) => {
    if (e.key === "Escape") fb.querySelector('[data-fb="0"]').click();
    else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) fb.querySelector("[type=submit]").click();
  });
  document.addEventListener("click", (e) => { const m = document.querySelector(".ibx-menu[open]"); if (m && !m.contains(e.target)) m.open = false; });
  // The notice says what just happened, once: a reload does not repeat it.
  if (/[?&]after=/.test(location.search)) { const u = new URL(location.href); u.searchParams.delete("after"); u.searchParams.delete("did"); history.replaceState(history.state, "", u); }
  // The preview: same shortcuts, no breadcrumb of its own, and its links open in full, not inside the panel.
  const pv = document.querySelector(".ibx-pv");
  let sent = false;
  const ready = () => {
    const doc = pv.contentDocument;
    if (!doc || doc.URL === "about:blank" || doc.dadaReady) return;
    doc.dadaReady = true;
    // An answer given inside the preview (a task's status, a rule's question) went through: the list follows.
    if (sent && doc.location.pathname === new URL(pv.src).pathname) { location.href = pv.dataset.after; return; }
    doc.addEventListener("submit", () => { sent = true; });
    doc.querySelectorAll(".crumbs").forEach((c) => c.remove());
    doc.defaultView.addEventListener("keydown", onKey, true);
    doc.addEventListener("click", (e) => {
      const a = e.target.closest?.("a[href]");
      if (!a || a.target || a.origin !== location.origin || a.getAttribute("href").startsWith("#") || e.metaKey || e.ctrlKey) return;
      e.preventDefault();
      const to = new URL(a.href);
      if (!${embed}) to.searchParams.delete("embed");
      location.href = to.href;
    });
  };
  if (pv) { pv.addEventListener("load", ready); if (pv.contentDocument?.readyState === "complete") ready(); }
})();
</script>`;
}

function agentPage(store: Store, agent: { id: string; name: string; last_seen_at: string | null; status: string }, ownerName: string, items: Notification[], counts: { unread: number; todo: number; done_week: number }, tab: "requests" | "history", embed: boolean, keys = ""): string {
  const q = (t: string) => `/id/agents/${encodeURIComponent(agent.id)}${new URLSearchParams({ ...(t === "history" ? { tab: t } : {}), ...(embed ? { embed: "1" } : {}) }).toString() ? `?${new URLSearchParams({ ...(t === "history" ? { tab: t } : {}), ...(embed ? { embed: "1" } : {}) })}` : ""}`;
  const seen = agent.last_seen_at ? tr`Dernière visite ${since(agent.last_seen_at)}` : tr("Pas encore venu");
  const recent = agent.last_seen_at && Date.now() - new Date(agent.last_seen_at).getTime() < 15 * 60_000;
  const rows = items
    .map((n) => {
      const status = n.done_at
        ? `<span class="agp-s ok">${n.reason === "decided" ? tr("Publiée") : n.reason === "task" ? tr("Faite") : tr("Fait")}</span>`
        : n.read_at
          ? tr`<span class="agp-s r">${tr("Vue|inbox")}</span>`
          : tr`<span class="agp-s w">En attente</span>`;
      const what =
        n.reason === "mention" && n.excerpt
          ? tr`« ${withMentions(n.excerpt.replace(/\s+/g, " ").slice(0, 140))} »`
          : n.reason === "task"
            ? tr`Tâche confiée : ${esc(n.title)}`
            : n.reason === "decided"
              ? `${/refus/i.test(n.summary) ? tr("Proposition refusée") : tr("Proposition confirmée")} : ${esc(n.title)}`
              : esc(n.summary);
      const where = n.reason === "task" || n.reason === "decided" ? n.place || n.title : n.title;
      return `<a class="agp-req" href="${esc(n.link)}"${embed ? ` target="_top"` : ""}>${face(store, n.actor_id, n.actor_name, 22)}<span class="rb"><span class="q" style="display:block">${what}</span><span class="w">${esc(n.actor_name)}${where ? ` · ${esc(where)}` : ""}</span></span>${status}<span class="tm">${esc(ago(n.done_at ?? n.updated_at))}</span></a>`;
    })
    .join("");
  const empty = tab === "history" ? tr("Rien dans l'historique pour l'instant.") : tr`Personne n'attend rien de ${esc(agent.name)} pour l'instant.`;
  return tr`${CSS}<div class="agp-h">${avatar({ key: agent.id, name: agent.name, owner: ownerName }, 44)}<div><h1>${esc(agent.name)}</h1>
<div class="agp-m"><span class="agp-on${recent ? "" : " off"}"></span>${esc(seen)} · agent de ${esc(ownerName)}${agent.status === "revoked" ? tr(" · accès coupé") : ""}</div></div></div>
${keys}<div class="agp-stats"><div class="agp-st"><b>${counts.unread}</b><span>En attente</span></div><div class="agp-st"><b>${counts.todo - counts.unread}</b><span>Vues, pas encore faites</span></div><div class="agp-st"><b>${counts.done_week}</b><span>Faites cette semaine</span></div></div>
<div class="agp-tabs"><a class="${tab === "requests" ? "on" : ""}" href="${esc(q("requests"))}">Demandes</a><a class="${tab === "history" ? "on" : ""}" href="${esc(q("history"))}">Historique</a></div>
${rows || `<p class="lead" style="padding:18px 4px">${empty}</p>`}
<p class="agp-hint">${esc(agent.name)} lit cette même liste par le connecteur. Un agent de chat la lit au début de la conversation suivante. Un agent toujours allumé la reçoit tout de suite.</p>`;
}

/** "il y a 5 min", "à 18:40", "le 10 déc." */
function since(iso: string): string {
  const a = ago(iso);
  if (a === tr("à l'instant")) return a;
  if (/^\d+ (min|h)$/.test(a)) return tr`il y a ${a}`;
  return a.includes(":") ? `${dayLabel(iso) === tr("Hier") ? tr("hier ") : ""}${tr("à |heure")}${a}` : tr`le ${a}`;
}
