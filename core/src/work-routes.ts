import express, { type Express, type Request, type Response } from "express";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { Agent, Role, Store, User } from "./db.ts";
import { ITEM_KINDS, type Folder, type Library, type Viewer } from "./library.ts";
import type { Version, VersionStore } from "./versions.ts";
import { proposalStatusLabel, reviewOfProposal, TASK_STATUSES, taskStatusLabel, Work, WorkError, type Proposal, type Task, type TaskStatus } from "./work.ts";
import { esc, icons, page } from "./views.ts";
import { reviewOf, type Pick } from "./review.ts";
import { capLabel, CAPS, cleanRoleSet, LEAD, mergeRoles, roleIdFrom, RoleError, roleSetFrom, TEAM_ROLES_SCOPE, TEMPLATES, type Cap, type RoleDef, type RoleSet } from "./project-access.ts";

/** Proposals that change who may do what: a role set for the team ("team") or for one project (its id). */
export const ROLES_KIND = "roles";
import { whoOf, type Notifier } from "./inbox-routes.ts";
import { SKILL_KIND, skillRules, skillsTab, TEAM_SCOPE } from "./skills.ts";
import { ago, CHECK_APP, Setup, SetupError, type Report } from "./setup.ts";
import { CHECK_SCRIPT, checkAsk, setupAsk } from "./setup-check.ts";
import { agentFaceUrl, avatar, changeList, dayLabel, previewOf, timeOf, whoLine, type Who } from "./viewer.ts";
import { assessReadiness, readinessAsk, readinessForAgent, type Readiness, type ReadinessFacts } from "./readiness.ts";
import type { Themes } from "./themes.ts";
import type { Here } from "./here.ts";
import { viewsTab, type ViewsDesk } from "./page-views-routes.ts";
import { live, locale, shownName, tr } from "./lang/index.ts";
import type { Live } from "./live.ts";
import { withPageData } from "./preview-data.ts";
import { whyNotSmall, type WhyAsk } from "./small-change.ts";

/**
 * Side by side, each page is drawn at a desktop width and scaled down to its half of the screen, so a rich
 * page (a player, a row of tabs) keeps its real layout instead of folding into a narrow column.
 */
const WIDE_SCRIPT = `<script>(()=>{const fit=()=>document.querySelectorAll(".rv-wide .paper").forEach((p)=>{const w=p.clientWidth,W=Math.max(1280,w);p.style.setProperty("--w",W+"px");p.style.setProperty("--k",String(w/W))});fit();addEventListener("resize",fit);})();</script>`;

/**
 * Projects, their task board, proposals and the versions timeline.
 * Pages are plain HTML (they also open inside the app with ?embed=1); the same actions exist as JSON
 * for the connector, acting as the person and the agent behind its token.
 */
export interface Actor {
  user: User;
  workspaceId: string;
  role: Role;
  agent: Agent | null;
}

export interface WorkDeps {
  store: Store;
  library: Library;
  work: Work;
  versions: VersionStore;
  actor: (req: Request) => Promise<Actor | null>;
  /** Chat tickets (tests pass their own to control time). */
  chatTickets?: ChatTickets;
  form: express.RequestHandler;
  sameOrigin: express.RequestHandler;
  /** Writes inbox lines for people and agents (optional: tests may leave it out). */
  notifier?: Notifier;
  /** Machines and places that report in (Réglages du projet > Stockage, Logiciels). Off when left out. */
  setup?: Setup;
  /** A machine's check script, signed with its agent's permanent key (setup reports only). */
  keyActor?: (req: Request) => Actor | null;
  /** Who is on a page now (avatars and cursors). Optional: tests may leave it out. */
  here?: Here;
  /** Who opened the project's pages, from outside the team (page-views-routes.ts). Optional: tests may leave it out. */
  desk?: ViewsDesk;
  /** The data living pages saved, so their previews are not empty. Optional: tests may leave it out. */
  live?: Live;
  /** This server's address, written into what agents are asked to install. */
  publicUrl?: string;
  /** The team's themes: tells the "prêt à reprendre" check whether a project has its own. */
  themes?: Themes;
  /** Invites someone into a project by e-mail (adds a team member right away; anyone else gets a link). */
  invite?: (a: Actor, project: Folder, email: string, role: string) => Promise<ProjectInviteResult>;
  /** Adds the keys of private files to a page shown to this person (see media-access.ts). */
  seal?: (a: Actor, html: string) => string;
  /** Publishes a page's content as this person, if the page people see is still the one described (the history's "Annuler ce changement"). */
  putBack?: (a: Actor, item: { kind: string; ref: string; title: string; content: string; live: string }) => Promise<void>;
  /** The project's Google Drive block, at the top of Réglages du projet > Stockage (connections-routes.ts). */
  cloud?: (a: Actor, project: Folder, req: Request) => string;
}

export type ProjectInviteResult =
  | { kind: "added"; email: string; name: string }
  | { kind: "invited"; email: string; link: string; mailed: boolean }
  | { kind: "error"; email: string; error: string };

const ITEM_FILE: Record<string, string> = { page: "index.html", deck: "deck.json", write: "doc.md", sheet: "sheet.json", skill: "SKILL.md", roles: "roles.json" };
/** What a person can keep with a plain "yes" in their agent's chat. */
const SAID_KINDS = new Set(["page", "deck"]);
/** Next to a deck's deck.json in a proposal: the page it makes, ready to publish. */
const RENDER_FILE = "render.html";
/** Someone's words, as the agent passed them on: one line, no control characters. */
const oneLine = (v: unknown) => (typeof v === "string" ? v.replace(/[\s\p{Cc}]+/gu, " ").trim().slice(0, 500) : "");
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
/** Tells whether two copies hold the same thing. A deck is data: its spacing does not count. The connector does the same. */
const fingerprint = (kind: string, content: string) => {
  try {
    return sha256(kind === "deck" ? JSON.stringify(JSON.parse(content)) : content);
  } catch {
    return "";
  }
};

/**
 * Chat tickets: the person keeps or refuses an agent's proposal with the buttons of the card shown in the
 * agent's own chat, without opening Dada Page. The card asks for a ticket when it opens (never the model).
 * The ticket is bound to the proposal and the agent, and a new draft or a decision makes every ticket of the
 * proposal useless. A few can live together: the same chat may be open on a phone and a computer. Kept in
 * memory: after a restart, a card that opens again asks for a new one.
 */
export class ChatTickets {
  private static readonly LIVE = 8;
  private readonly tickets = new Map<string, { hash: Buffer; agent: string; until: number }[]>();
  constructor(private readonly ttlMs = 7 * 24 * 3600 * 1000) {}
  issue(proposalId: string, agentId: string): string {
    const ticket = randomBytes(24).toString("base64url");
    const live = (this.tickets.get(proposalId) ?? []).filter((t) => t.until >= Date.now()).slice(1 - ChatTickets.LIVE);
    this.tickets.set(proposalId, [...live, { hash: createHash("sha256").update(ticket).digest(), agent: agentId, until: Date.now() + this.ttlMs }]);
    return ticket;
  }
  valid(proposalId: string, agentId: string, ticket: unknown): boolean {
    if (typeof ticket !== "string" || !ticket) return false;
    const hash = createHash("sha256").update(ticket).digest();
    return (this.tickets.get(proposalId) ?? []).some((t) => t.until >= Date.now() && t.agent === agentId && timingSafeEqual(t.hash, hash));
  }
  drop(proposalId: string): void {
    this.tickets.delete(proposalId);
  }
}

/** Who works on which page right now. In memory: it only matters for the next minute or two. */
class Presence {
  /** The live room of the page (here.ts): agents show there too, next to the people. */
  constructor(private readonly here?: Here) {}
  private readonly at_ = new Map<string, Map<string, { name: string; doing: "reading" | "writing"; since: number; seen: number }>>();
  private static readonly TTL = 120_000;
  mark(workspaceId: string, ref: string, agent: { id: string; name: string }, doing: "reading" | "writing"): void {
    const { name } = agent;
    const key = `${workspaceId}/${ref}`;
    const here = this.at_.get(key) ?? new Map();
    const prev = here.get(name);
    here.set(name, { name, doing: doing === "writing" || prev?.doing !== "writing" || Date.now() - prev.seen > 30_000 ? doing : prev.doing, since: prev?.since ?? Date.now(), seen: Date.now() });
    this.at_.set(key, here);
    this.here?.agent(workspaceId, ref, agent, here.get(name)!.doing);
    if (this.at_.size > 5000) for (const [k, m] of this.at_) if ([...m.values()].every((v) => Date.now() - v.seen > Presence.TTL)) this.at_.delete(k);
  }
  /** The work on this page is over (kept and published, or set aside). */
  clear(workspaceId: string, ref: string): void {
    this.at_.delete(`${workspaceId}/${ref}`);
    this.here?.agentsDone(workspaceId, ref);
  }
  at(workspaceId: string, ref: string): { name: string; doing: string; since: string }[] {
    const here = this.at_.get(`${workspaceId}/${ref}`);
    if (!here) return [];
    return [...here.values()].filter((v) => Date.now() - v.seen < Presence.TTL).map((v) => ({ name: v.name, doing: v.doing, since: new Date(v.since).toISOString() }));
  }
}

/**
 * What an agent is writing right now, before it sends it (20 Dec 2026). The chat card sees the page
 * grow as the agent writes it, and passes it on here; the page view shows it as it grows. In memory:
 * it only matters while the agent writes.
 */
class LiveDrafts {
  private readonly at_ = new Map<string, { html: string; seq: number; by: string; at: number; done: boolean }>();
  private seq = 0;
  private static readonly TTL = 60_000;
  put(workspaceId: string, ref: string, html: string, by: string, done: boolean): number {
    const key = `${workspaceId}/${ref}`;
    const next = { html, seq: ++this.seq, by, at: Date.now(), done };
    this.at_.set(key, next);
    if (this.at_.size > 2000) for (const [k, v] of this.at_) if (Date.now() - v.at > LiveDrafts.TTL) this.at_.delete(k);
    return next.seq;
  }
  get(workspaceId: string, ref: string): { html: string; seq: number; by: string; at: number; done: boolean } | null {
    const d = this.at_.get(`${workspaceId}/${ref}`);
    if (!d || Date.now() - d.at > LiveDrafts.TTL) return null;
    return d;
  }
  clear(workspaceId: string, ref: string): void {
    this.at_.delete(`${workspaceId}/${ref}`);
  }
}

/**
 * The frame that shows a page while it is being written. Sandboxed (no access to the app or a session).
 * The page view sends it the HTML as it grows; it swaps the body in place (no flash) and follows the
 * end of the text, where the agent writes. Scripts of the page run only once it is sent for good.
 */
const STREAM_FRAME = `<!doctype html><html><head><meta charset="utf-8"><style id="dada-s"></style><style>
@keyframes dada-in{from{background:rgba(217,99,76,.18)}to{background:transparent}}
.dada-new{animation:dada-in 1.6s ease-out}
.dada-caret{display:inline-block;width:.5em;height:1em;margin-left:2px;vertical-align:-.12em;background:#d9634c;border-radius:2px;animation:dada-blink 1s steps(2) infinite}
@keyframes dada-blink{50%{opacity:0}}
@media (prefers-reduced-motion:reduce){.dada-new,.dada-caret{animation:none}}
</style></head><body><script>
(function(){
  var last=0, seen=0;
  function apply(html){
    var doc=new DOMParser().parseFromString(html,"text/html");
    var css="";doc.querySelectorAll("style").forEach(function(s){css+=s.textContent+"\\n";});
    document.getElementById("dada-s").textContent=css;
    doc.querySelectorAll("script,style").forEach(function(n){n.remove();});
    var b=doc.body;
    for(var i=0;i<b.attributes.length;i++)document.body.setAttribute(b.attributes[i].name,b.attributes[i].value);
    document.body.innerHTML=b.innerHTML;
    var all=document.body.querySelectorAll("h1,h2,h3,h4,p,li,td,th,figure,img,section,article,blockquote,pre");
    for(var j=seen;j<all.length;j++)all[j].classList.add("dada-new");
    if(all.length){var end=all[all.length-1];var c=document.createElement("span");c.className="dada-caret";end.appendChild(c);
      var r=end.getBoundingClientRect();if(r.bottom>innerHeight-40||r.top<0)end.scrollIntoView({block:"center",behavior:"smooth"});}
    seen=all.length;
  }
  addEventListener("message",function(e){var d=e.data;if(!d||d.type!=="dada-draft"||typeof d.html!=="string"||d.seq<=last)return;last=d.seq;apply(d.html);});
  parent.postMessage({type:"dada-draft-ready"},"*");
})();
</script></body></html>`;

const KIND_LABEL: Record<string, string> = live({ page: "Page", deck: "Deck", write: "Document", sheet: "Tableur", skill: "Skill", roles: "Rôles" });

/** Who acts, as stored on tasks and events: the agent when there is one. */
function who(a: Actor): { id: string; name: string; owner?: string } {
  return a.agent ? { id: a.agent.id, name: `${a.agent.name} · pour ${a.user.name}`, owner: a.user.id } : { id: a.user.id, name: a.user.name || a.user.email };
}

function initials(name: string): string {
  return (
    name
      .split(/[\s·]+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0]!.toUpperCase())
      .join("") || "?"
  );
}

/** "Claude · pour Camille" with a robot dot, or a person with initials. */
export function whoPill(label: string, isAgent: boolean, agentId?: string | null): string {
  if (isAgent) {
    const [agent, owner] = label.split(" · pour ");
    if (agentId?.startsWith("agt_"))
      return tr`<span class="who-pill agent" title="Agent"><img class="dot face" src="${agentFaceUrl(agentId)}" alt=""><b>${esc(agent)}</b>${owner ? tr`${tr(" · pour ")}${esc(owner)}` : ""}</span>`;
    return tr`<span class="who-pill agent" title="Agent"><span class="dot">${esc((agent ?? "A").trim().charAt(0).toUpperCase())}</span><b>${esc(agent)}</b>${owner ? tr`${tr(" · pour ")}${esc(owner)}` : ""}</span>`;
  }
  return `<span class="who-pill"><span class="dot">${esc(initials(label))}</span><b>${esc(label)}</b></span>`;
}

function when(iso: string | null): string {
  if (!iso) return "";
  return new Date(iso).toLocaleString(locale(), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

/** A small line diff (longest common subsequence), with long unchanged runs folded. */
export function lineDiff(before: string, after: string): { kind: "same" | "add" | "del" | "gap"; text: string }[] {
  const a = before.split("\n");
  const b = after.split("\n");
  if (a.length * b.length > 4_000_000) return [{ kind: "gap", text: tr("Trop long pour être comparé ligne à ligne.") }];
  const n = a.length;
  const m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  const out: { kind: "same" | "add" | "del"; text: string }[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) (out.push({ kind: "same", text: a[i]! }), i++, j++);
    else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) out.push({ kind: "del", text: a[i++]! });
    else out.push({ kind: "add", text: b[j++]! });
  }
  while (i < n) out.push({ kind: "del", text: a[i++]! });
  while (j < m) out.push({ kind: "add", text: b[j++]! });
  // Fold unchanged runs longer than 6 lines, keeping 2 lines of context on each side.
  const folded: { kind: "same" | "add" | "del" | "gap"; text: string }[] = [];
  for (let k = 0; k < out.length; ) {
    if (out[k]!.kind !== "same") {
      folded.push(out[k++]!);
      continue;
    }
    let e = k;
    while (e < out.length && out[e]!.kind === "same") e++;
    const run = out.slice(k, e);
    if (run.length > 6) {
      folded.push(...run.slice(0, k === 0 ? 0 : 2), { kind: "gap", text: tr`… ${run.length - (k === 0 ? 2 : 4) - (e === out.length ? -2 : 0)} lignes identiques …` }, ...run.slice(e === out.length ? run.length : -2));
    } else folded.push(...run);
    k = e;
  }
  return folded;
}

function diffHtml(before: string, after: string): string {
  const rows = lineDiff(before, after);
  if (!rows.some((r) => r.kind === "add" || r.kind === "del")) return tr`<p class="lead">Aucune différence avec la version publiée.</p>`;
  return `<div class="diff">${rows.map((r) => `<div class="${r.kind}">${r.kind === "add" ? "+ " : r.kind === "del" ? "− " : r.kind === "gap" ? "" : "  "}${esc(r.text)}</div>`).join("")}</div>`;
}

export function mountWork(app: Express, deps: WorkDeps): void {
  const { store, library, work, versions, form, sameOrigin, notifier } = deps;
  /** Inbox lines after a task or proposal changed. */
  const told = {
    created: (t: Task, a: Actor) => notifier?.taskAssigned(t, whoOf(a)),
    assigned: (before: Task, after: Task, a: Actor) => {
      if (after.assignee && after.assignee !== before.assignee) notifier?.taskAssigned(after, whoOf(a));
    },
    /** `knows`: people who hear about it another way (the proposal itself asks them): no second line. */
    status: (before: Task, after: Task, a: Actor, knows: string[] = []) => {
      if (after.status !== before.status) notifier?.taskStatus(after, whoOf(a), knows);
    },
    decided: (p: Proposal, a: Actor) => notifier?.proposalDecided(p, whoOf(a)),
  };
  const json = express.json({ limit: "12mb" });
  const presence = new Presence(deps.here);
  const liveDrafts = new LiveDrafts();
  /** The slide a deck proposal opens on: the first one it changes. */
  const focusOf = new Map<string, string>();
  const chatTickets = deps.chatTickets ?? new ChatTickets();
  /** Confirmed with the card's button: the person saw it go out right there, so no inbox line about it. */
  const pressedInChat = new Set<string>();
  /** A refused change goes back to work. A task Dada Page opened by itself for that change has nothing left to do. */
  const taskAfterRefusal = (p: Proposal, by: { id: string; name: string }) => {
    const t = p.task_id ? work.task(p.task_id) : null;
    if (t) work.setStatus(t.id, t.idem_key?.startsWith("auto:") ? "done" : "doing", by, tr("proposition refusée"));
  };
  const skills = skillRules({ store, library, versions, work, notifier });

  const viewerOf = (a: Actor): Viewer => ({ userId: a.user.id, workspaceId: a.workspaceId, role: a.role });
  const seal = (a: Actor, html: string) => deps.seal?.(a, html) ?? html;
  /** The person's role in a project (an agent acts with its person's role). */
  const roleIn = (a: Actor, project: Folder | null): string | null => library.roleAt(viewerOf(a), project?.id ?? null);
  /** The person's rights in a project (an agent has its person's). */
  const capsIn = (a: Actor, project: Folder | null): Set<Cap> => library.capsAt(viewerOf(a), project?.id ?? null);
  const has = (a: Actor, project: Folder | null, cap: Cap) => capsIn(a, project).has(cap);
  /** "Leads" in the project's rules: whoever may change the project's settings. */
  const isLead = (a: Actor, project: Folder | null) => has(a, project, "settings");
  const rolesOf = (a: Actor, project: Folder | null) => library.access.rolesFor(a.workspaceId, project?.id ?? null);
  const roleLabelOf = (a: Actor, project: Folder | null, id: string | null) => (id ? (rolesOf(a, project).roles.find((r) => r.id === id)?.label ?? id) : "");
  const NOT_ALLOWED = (cap: Cap) => `Your role in this project does not allow this (it needs the right "${cap}": ${capLabel[cap]}).`;
  const mustBe = (a: Actor, project: Folder | null, cap: Cap) => {
    if (!has(a, project, cap)) throw new WorkError(403, NOT_ALLOWED(cap));
  };
  /** Commenters and clients work on the tasks given to them (or to their agents); editors on any. */
  const mayWorkOn = (a: Actor, t: Task, project: Folder) => {
    const caps = capsIn(a, project);
    if (caps.has("tasks")) return true;
    if (!caps.has("view") || !t.assignee) return false;
    return t.assignee === a.user.id || (t.assignee.startsWith("agt_") && store.agentById(t.assignee)?.owner_user_id === a.user.id);
  };
  const embedded = (req: Request) => req.query.embed === "1";
  const q = (req: Request) => (embedded(req) ? "?embed=1" : "");
  /** ?peek=1: only the work itself, to read, in the inbox's right panel. */
  const peeking = (req: Request) => req.query.peek === "1";
  const peekPage = (title: string, kind: string, inner: string, note = "") =>
    page({
      title,
      viewer: true,
      embed: true,
      body: `<section class="vw-stage rv"><div class="vw-canvas rv-canvas rv-peek">${note ? `<p class="rv-peek-note">${esc(note)}</p>` : ""}<div class="rv-panes"><div class="pane${kind === "page" ? " rv-wide" : ""}">${inner}</div></div></div></section>${kind === "page" ? WIDE_SCRIPT : ""}`,
    });

  /** The projects the person sees: top-level folders of the library. */
  const projectsOf = (a: Actor): Folder[] =>
    [...library.visibleFolders(viewerOf(a)).values()].filter((f) => !f.parent_id).sort((x, y) => x.name.localeCompare(y.name, "fr"));
  const project = (a: Actor, id: string): Folder => {
    const f = library.folder(id);
    if (!f || f.workspace_id !== a.workspaceId || f.parent_id || !library.canSeeFolder(viewerOf(a), f.id)) throw new WorkError(404, "No such project.");
    return f;
  };
  /** The project an item is filed in (the root of its folder path), if any. */
  const projectOfItem = (workspaceId: string, kind: string, ref: string): Folder | null => {
    const item = library.itemByRef(workspaceId, kind as never, ref);
    return item?.folder_id ? (library.pathOf(item.folder_id)[0] ?? null) : null;
  };
  const rightsOn = (a: Actor, ref: string): Set<Cap> => library.rightsOn(viewerOf(a), ref).rights;
  /** Filed somewhere this person does not see. A page not filed yet is not hidden: its author's agent works on it. */
  const hidden = (a: Actor, ref: string): boolean => {
    const { filed, rights } = library.rightsOn(viewerOf(a), ref);
    return filed && !rights.has("view");
  };
  const taskIn = (a: Actor, id: string): Task => {
    const t = work.task(id);
    if (!t || t.workspace_id !== a.workspaceId) throw new WorkError(404, "No such task.");
    project(a, t.project_id);
    return t;
  };
  /** Whether the person may know about a proposal: they see the page it changes, or its project; or they made it. */
  const proposalReader = (a: Actor): ((p: Proposal) => boolean) => {
    const rightsOn = library.rightsReader(viewerOf(a));
    return (p) => {
      if (p.project_id && !library.canSeeFolder(viewerOf(a), p.project_id)) return false;
      if ((ITEM_KINDS as readonly string[]).includes(p.kind)) {
        const { filed, rights } = rightsOn(p.ref);
        return rights.has("view") || (!filed && p.person_id === a.user.id);
      }
      return !!p.project_id || a.role !== "guest" || p.person_id === a.user.id;
    };
  };
  const proposalIn = (a: Actor, id: string): Proposal => {
    const p = work.proposal(id);
    if (!p || p.workspace_id !== a.workspaceId || !proposalReader(a)(p)) throw new WorkError(404, "No such proposal.");
    if (p.project_id) project(a, p.project_id);
    return p;
  };
  /** Why this person may not say yes to a change of a page or deck in this project. Null: they may. */
  const noYesIn = (a: Actor, projectId: string | null): string | null => {
    if (a.agent) return "Only a person can confirm a proposal.";
    const proj = projectId ? library.folder(projectId) : null;
    const rules = proj ? work.rules(proj.id) : null;
    if (rules?.confirm === "leads" && !isLead(a, proj)) return "Only the project's leads can confirm here.";
    if (!has(a, proj, "confirm")) return "Your role in this project does not let you confirm.";
    return null;
  };
  const canConfirm = (a: Actor, p: Proposal): string | null => {
    if (p.kind === SKILL_KIND) return skills.whyNot(a, p);
    if (p.kind === ROLES_KIND) {
      if (a.agent) return "Only a person can confirm a proposal.";
      return mayChangeRoles(a, p.ref) ? null : "Only the project's leads can confirm here.";
    }
    return noYesIn(a, p.project_id);
  };
  const agentLabelOf = (agentId: string | null, personId: string): { label: string; agent: boolean } => {
    const person = store.userById(personId);
    const agent = agentId ? store.agentById(agentId) : null;
    return agent ? { label: `${agent.name} · pour ${person?.name ?? "?"}`, agent: true } : { label: person?.name ?? "?", agent: false };
  };
  /** Who a task can be given to: the team's active people, then their active agents. */
  /** Who a task can be given to: the project's people who may comment or more, then their active agents. */
  const assignables = (workspaceId: string, projectId?: string): { id: string; name: string; key: string; owner: string | null }[] => {
    const members = store.members(workspaceId).filter((m) => m.status === "active");
    const inProject = new Set(
      members.filter((m) => !projectId || library.capsAt({ userId: m.id, workspaceId, role: m.role }, projectId).has("view")).map((m) => m.id),
    );
    return [
      ...members.filter((m) => inProject.has(m.id)).map((m) => ({ id: m.id, name: m.name || m.email, key: m.email, owner: null })),
      ...store
        .agentsOf(workspaceId)
        .filter((g) => g.status === "active" && inProject.has(g.owner_user_id))
        .map((g) => ({ id: g.id, name: `${g.name} · pour ${g.owner_name}`, key: g.id, owner: g.owner_name })),
    ];
  };
  const assigneeOf = (workspaceId: string, id: unknown, projectId?: string): { id: string; name: string } | null => {
    if (typeof id !== "string" || !id) return null;
    const found = assignables(workspaceId, projectId).find((x) => x.id === id);
    if (!found) throw new WorkError(400, "Assign the task to a person or an agent of the project.");
    return { id: found.id, name: found.name };
  };
  const assigneeOptions = (workspaceId: string, current: string | null, projectId?: string) => {
    const list = assignables(workspaceId, projectId);
    const opt = (x: { id: string; name: string }) => `<option value="${esc(x.id)}"${x.id === current ? " selected" : ""}>${esc(shownName(x.name))}</option>`;
    const people = list.filter((x) => !x.owner);
    const agents = list.filter((x) => x.owner);
    return tr`<option value="">Tout le projet</option><optgroup label="Personnes">${people.map(opt).join("")}</optgroup>${agents.length ? `<optgroup label="Agents">${agents.map(opt).join("")}</optgroup>` : ""}`;
  };
  const whoAvatar = (id: string, name: string, size = 20): string => {
    if (id.startsWith("agt_")) {
      const [n, owner] = name.split(" · pour ");
      return avatar({ key: id, name: n ?? name, owner: owner ?? "" }, size);
    }
    const u = store.userById(id);
    return avatar({ key: u?.email ?? id, name, owner: null }, size);
  };

  /** A page's HTML ready for a preview: a living page gets a copy of its saved data. */
  const previewable = (a: Actor, kind: string, ref: string, html: string): string =>
    seal(a, kind === "page" && deps.live ? withPageData(html, () => deps.live!.list({ userId: a.user.id, workspaceId: a.workspaceId, agent: Boolean(a.agent) }, ref).items) : html);

  const proposalJson = (p: Proposal) => {
    const by = agentLabelOf(p.agent_id, p.person_id);
    return {
      id: p.id,
      kind: p.kind,
      ref: p.ref,
      title: p.title,
      summary: p.summary,
      status: p.status,
      status_label: proposalStatusLabel[p.status],
      by: by.label,
      task_id: p.task_id,
      project_id: p.project_id,
      decided_by: p.decided_by ? (store.userById(p.decided_by)?.name ?? null) : null,
      // How the person reviewed it: changes kept, sent back with a note, refused.
      review: (() => {
        const r = reviewOfProposal(p);
        return r ? { kept: r.kept, total: r.total, note: r.note ?? null, changes: r.changes.map((c) => ({ n: c.n, label: c.label, decision: { ok: "kept", fb: "sent back", no: "refused" }[c.pick], note: c.note ?? null })) } : null;
      })(),
      // Their words, when they answered in the agent's chat.
      said: p.said,
      // What they asked for in the chat, and why that change waits for a yes all the same.
      asked: p.asked,
      why_ask: p.why_ask,
      created_at: p.created_at,
      updated_at: p.updated_at,
      focus: focusOf.get(p.id) ?? null,
      link: `/id/proposals/${p.id}`,
    };
  };
  const taskJson = (t: Task) => ({
    id: t.id,
    project_id: t.project_id,
    title: t.title,
    body: t.body,
    status: t.status,
    status_label: taskStatusLabel[t.status],
    holder: t.holder ? { id: t.holder, name: t.holder_name } : null,
    assignee: t.assignee ? { id: t.assignee, name: t.assignee_name } : null,
    lease_until: t.lease_until,
    waits_for: work.waitingOn(t).map((d) => ({ id: d.id, title: d.title })),
    created_by: t.created_by_name,
    link: `/id/tasks/${t.id}`,
  });

  /** JSON handler: the actor, errors as { error }. */
  const api =
    (fn: (a: Actor, req: Request, res: Response) => Promise<unknown> | unknown) =>
    async (req: Request, res: Response) => {
      try {
        const a = await deps.actor(req);
        if (!a) return res.status(401).json({ error: "Sign in first." });
        const out = await fn(a, req, res);
        if (!res.headersSent) res.json(out);
      } catch (error) {
        if (error instanceof WorkError || error instanceof SetupError) return res.status(error.status).json({ error: error.message });
        if (error instanceof Error && /bad (path|team)/.test(error.message)) return res.status(400).json({ error: error.message });
        console.error(error);
        res.status(500).json({ error: "Something went wrong." });
      }
    };
  /** HTML handler: sends to sign-in when needed, errors as a short page. */
  const html =
    (fn: (a: Actor, req: Request, res: Response) => Promise<string | void> | string | void) =>
    async (req: Request, res: Response) => {
      try {
        const a = await deps.actor(req);
        if (!a) return res.redirect(`/id/login?next=${encodeURIComponent(req.originalUrl)}`);
        const out = await fn(a, req, res);
        if (typeof out === "string" && !res.headersSent) res.send(seal(a, out));
      } catch (error) {
        const status = error instanceof WorkError ? error.status : 500;
        if (!(error instanceof WorkError)) console.error(error);
        res.status(status).send(page({ title: tr("Oups"), body: tr`<h1>Impossible</h1><p class="lead">${esc(error instanceof Error ? error.message : "")}</p>` }));
      }
    };

  // ======================= JSON API =======================

  app.get("/id/api/projects", api((a) => ({
    projects: projectsOf(a).map((p) => {
      const tasks = work.tasks(p.id);
      return {
        id: p.id,
        name: p.name,
        rules: work.rules(p.id),
        open_tasks: tasks.filter((t) => t.status !== "done").length,
        open_proposals: work.proposals(a.workspaceId, { projectId: p.id, status: ["open", "confirmed"] }).filter(proposalReader(a)).length,
        link: `/id/projects/${p.id}`,
      };
    }),
  })));

  app.get("/id/api/projects/:id/tasks", api((a, req) => {
    const p = project(a, String(req.params.id));
    return {
      project: { id: p.id, name: p.name },
      you: who(a),
      your_role: roleIn(a, p),
      your_rights: [...capsIn(a, p)],
      team: assignables(a.workspaceId, p.id).map((x) => ({ id: x.id, name: x.name, kind: x.owner ? "agent" : "person" })),
      tasks: work.tasks(p.id).map(taskJson),
    };
  }));
  app.post("/id/api/projects/:id/tasks", json, api((a, req, res) => {
    const p = project(a, String(req.params.id));
    mustBe(a, p, "assign");
    const b = (req.body ?? {}) as Record<string, unknown>;
    const r = work.createTask({
      workspaceId: a.workspaceId,
      projectId: p.id,
      title: String(b.title ?? ""),
      body: typeof b.body === "string" ? b.body : "",
      dependsOn: Array.isArray(b.depends_on) ? b.depends_on.map(String) : [],
      key: typeof b.key === "string" ? b.key : null,
      assignee: assigneeOf(a.workspaceId, b.assignee, p.id),
      by: who(a),
    });
    if (!r.existed) told.created(r.task, a);
    res.status(r.existed ? 200 : 201);
    return { task: taskJson(r.task), existed: r.existed };
  }));
  app.get("/id/api/tasks/:id", api((a, req) => {
    const t = taskIn(a, String(req.params.id));
    return { task: taskJson(t), events: work.events(t.id) };
  }));
  app.post("/id/api/tasks/:id/:action", json, api((a, req) => {
    const t = taskIn(a, String(req.params.id));
    const b = (req.body ?? {}) as Record<string, unknown>;
    const me = who(a);
    const proj = library.folder(t.project_id);
    const action = String(req.params.action);
    if (action === "note") mustBe(a, proj, "comment");
    else if (action === "assign") mustBe(a, proj, "assign");
    else if (proj && !mayWorkOn(a, t, proj)) throw new WorkError(403, NOT_ALLOWED("tasks"));
    switch (action) {
      case "claim":
        return { task: taskJson(work.claim(t.id, me)) };
      case "release":
        return { task: taskJson(work.release(t.id, me, !a.agent && (a.role === "owner" || a.role === "admin"))) };
      case "status": {
        const after = work.setStatus(t.id, String(b.status ?? "") as TaskStatus, me, typeof b.note === "string" ? b.note : "");
        told.status(t, after, a);
        return { task: taskJson(after) };
      }
      case "note":
        work.note(t.id, me, String(b.text ?? ""));
        return { task: taskJson(work.task(t.id)!) };
      case "assign": {
        const after = work.assign(t.id, assigneeOf(a.workspaceId, b.assignee, t.project_id), me);
        told.assigned(t, after, a);
        return { task: taskJson(after) };
      }
      default:
        throw new WorkError(404, "Unknown action.");
    }
  }));

  /** Someone from outside the team sees the project's pages: a guest, or a person with the client role. */
  const hasOutsiders = (workspaceId: string, proj: Folder): boolean => {
    const people = library.access.members(proj.id);
    const guests = new Set(store.members(workspaceId).filter((m) => m.role === "guest").map((m) => m.id));
    return people.some((m) => m.role === "client" || guests.has(m.user_id));
  };
  /** What the connector says of the page people see now: whether anyone with the link opens it, and what it holds. */
  const liveOf = (v: unknown) => {
    const o = (v ?? {}) as { public?: unknown; sha256?: unknown };
    return { public: o.public !== false, sha256: typeof o.sha256 === "string" ? o.sha256 : "" };
  };
  /**
   * A change the person asked for in the chat: can it go out without a question? Null: yes. "off": the
   * project asks every time (no reason to show). Otherwise the reason, shown with the question.
   * The server checks everything here but one thing: that the person really asked. Their words, as the agent
   * passes them on, stay in the history and in their inbox, and "annule" puts the page back.
   */
  const whyNotDirect = async (a: Actor, proj: Folder | null, item: { kind: string; ref: string; file: string; content: string; live: ReturnType<typeof liveOf>; waiting: boolean }): Promise<WhyAsk | "off" | null> => {
    if (!a.agent || !proj || !SAID_KINDS.has(item.kind)) return "off";
    const rules = work.rules(proj.id);
    if (rules.agents !== "small" || noYesIn({ ...a, agent: null }, proj.id)) return "off";
    if (rules.publish === "proposal") return "everything";
    if (item.waiting) return "waiting";
    if (item.live.public) return "public";
    if (hasOutsiders(a.workspaceId, proj)) return "guests";
    const published = await versions.readAt(a.workspaceId, item.kind, item.ref, item.file, "main");
    // Changed in Dada Page since the last version we know: the comparison below would miss it.
    if (published === null || fingerprint(item.kind, published) !== item.live.sha256) return "moved";
    return whyNotSmall(item.kind, published, item.content);
  };
  /** The people who may say yes to a proposal get one line; the task it is for waits with it. */
  const askPeople = (a: Actor, p: Proposal, proj: Folder | null, taskId: string | null, isNew: boolean) => {
    const leads = proj ? work.rules(proj.id).confirm === "leads" : false;
    const confirmers = !notifier ? [] : p.kind === SKILL_KIND ? skills.confirmers(a.workspaceId, p) : p.kind === ROLES_KIND ? roleConfirmers(a.workspaceId, p.ref) : notifier.confirmersOf(a.workspaceId, proj, leads);
    if (taskId) {
      const t = work.task(taskId)!;
      // Whoever is asked to confirm the change is not asked a second time to validate its task.
      if (t.status !== "review") told.status(t, work.setStatus(t.id, "review", who(a), `proposition ${p.id}`), a, confirmers);
    }
    if (isNew) notifier?.proposalOpened(p, whoOf(a), confirmers);
  };

  /** Propose a change. An agent's change to an item that already has a published version always comes here. */
  app.post("/id/api/proposals", json, api(async (a, req, res) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const kind = String(b.kind ?? "");
    const ref = String(b.ref ?? "");
    if (!ITEM_FILE[kind] || !ref || typeof b.content !== "string") throw new WorkError(400, "Send kind, ref and content.");
    const file = String(b.file ?? ITEM_FILE[kind]);
    const skillProject = kind === SKILL_KIND ? skills.projectFor(a, ref) : kind === ROLES_KIND ? (ref === TEAM_ROLES_SCOPE ? null : project(a, ref)) : undefined;
    if (kind === ROLES_KIND) b.content = JSON.stringify(cleanRoles(b.content), null, 2);
    const title =
      String(b.title ?? "").trim() ||
      (kind === SKILL_KIND
        ? `Skill · ${skillProject ? skillProject.name : tr("équipe")}`
        : kind === ROLES_KIND
          ? tr`Rôles · ${skillProject ? skillProject.name : tr("équipe")}`
          : (library.itemByRef(a.workspaceId, kind as never, ref)?.title ?? ref));
    const summary = String(b.summary ?? "").slice(0, 1000);
    const taskId = typeof b.task_id === "string" && b.task_id ? taskIn(a, b.task_id).id : null;
    const proj = skillProject !== undefined ? skillProject : projectOfItem(a.workspaceId, kind, ref);
    if (proj && !library.canSeeFolder(viewerOf(a), proj.id)) throw new WorkError(404, "No such item.");
    if (skillProject === undefined && hidden(a, ref)) throw new WorkError(404, "No such item.");
    mustBe(a, proj, "propose");
    const existing = work.openProposalFor(a.workspaceId, kind, ref, { person: a.user.id, agent: a.agent?.id ?? null });
    // The person asked for this very change in the chat: a small one may go out at once.
    const asked = oneLine(b.asked_for);
    const why = asked ? await whyNotDirect(a, proj, { kind, ref, file, content: b.content as string, live: liveOf(b.live), waiting: Boolean(existing) }) : "off";
    const direct = asked !== "" && why === null && b.ask !== true;
    // Not this one: the connector comes back with { ask: true } and the task the change belongs to.
    if (asked && !direct && b.ask !== true) return { direct: false };
    const id = existing?.id ?? work.newProposalId();
    const branch = existing?.branch ?? `prop/${id}`;
    await versions.propose({
      workspaceId: a.workspaceId,
      kind,
      ref,
      file,
      title,
      content: b.content as string,
      person: a.user,
      agent: a.agent,
      branch,
      extraTrailers: [`Proposal: ${id}`, ...(taskId ? [`Task: ${taskId}`] : [])],
    });
    // A deck's draft also keeps the page people will see, made by the connector from deck.json: the page
    // shows it live, and keeping it publishes it as is. It names the deck.json it was made from.
    if (kind === "deck" && typeof b.render === "string" && b.render) {
      await versions.propose({
        workspaceId: a.workspaceId,
        kind,
        ref,
        file: RENDER_FILE,
        title,
        content: `<!-- dada-render-of:${sha256(b.content as string)} -->\n${b.render}`,
        person: a.user,
        agent: a.agent,
        branch,
        extraTrailers: [`Proposal: ${id}`],
      });
    }
    if (a.agent) presence.mark(a.workspaceId, ref, a.agent, "writing");
    // The page is sent for good: what the card streamed is now the proposal.
    liveDrafts.clear(a.workspaceId, ref);
    if (typeof b.focus === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(b.focus)) {
      focusOf.set(id, b.focus);
      // Everyone on the deck sees which slide the agent changes.
      if (a.agent) deps.here?.agent(a.workspaceId, ref, a.agent, "writing", { slide: b.focus });
    }
    let p: Proposal;
    if (existing) {
      // A card already in the chat shows the older draft: its buttons can no longer confirm.
      chatTickets.drop(existing.id);
      work.touchProposal(existing.id, summary, taskId);
      p = work.proposal(existing.id)!;
    } else {
      p = work.addProposal({
        id,
        workspace_id: a.workspaceId,
        project_id: proj?.id ?? null,
        kind,
        ref,
        file,
        title,
        summary,
        branch,
        base_sha: await versions.lastTouch(a.workspaceId, kind, ref),
        task_id: taskId,
        person_id: a.user.id,
        agent_id: a.agent?.id ?? null,
      });
    }
    if (direct) {
      res.status(201);
      return { proposal: proposalJson(work.goDirect(p.id, a.user.id, asked)), direct: true };
    }
    if (a.agent) work.setAsked(p.id, asked || p.asked, why === "off" ? null : why);
    p = work.proposal(p.id)!;
    askPeople(a, p, proj, taskId, !existing);
    res.status(existing ? 200 : 201);
    return { proposal: proposalJson(p), revised: Boolean(existing), ...(a.agent ? { can_say_yes: canSayYes(a, p) } : {}) };
  }));

  /** The last change of a page or deck (its history, newest first), when it can be taken back; otherwise why not. */
  const lastChange = ([now, before]: Version[]): { sha: string; agent: string; by: string; before: string } | string => {
    if (now?.undoes) return "The last change was already taken back.";
    if (!now?.agent) return now ? `${now.person.name} changed it last, not an agent.` : "Nothing was published here yet.";
    if (!before) return "This is its first version: there is nothing to go back to.";
    return { sha: now.sha, agent: now.agent.id, by: now.agent.name, before: before.sha };
  };
  /** "annule", written in the chat: the version before this agent's last change comes back, as a new version. */
  app.post("/id/api/undo", json, api(async (a, req, res) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const kind = String(b.kind ?? "");
    const ref = String(b.ref ?? "");
    const words = oneLine(b.said);
    if (!a.agent) throw new WorkError(403, "People take a change back from the page's history.");
    if (!SAID_KINDS.has(kind) || !words) throw new WorkError(400, "Send kind (page or deck), ref and the person's words.");
    if (hidden(a, ref)) throw new WorkError(404, "No such item.");
    const proj = projectOfItem(a.workspaceId, kind, ref);
    mustBe(a, proj, "propose");
    const no = noYesIn({ ...a, agent: null }, proj?.id ?? null);
    if (no) throw new WorkError(403, no);
    const older = `Older versions are in the page's history: ${deps.publicUrl ?? ""}/id/versions/${kind}/${encodeURIComponent(ref)}`;
    const last = lastChange(await versions.history(a.workspaceId, kind, ref, 2));
    if (typeof last === "string") throw new WorkError(409, `${last} ${older}`);
    if (last.agent !== a.agent.id) throw new WorkError(409, `${last.by} made the last change, not you. ${older}`);
    const file = ITEM_FILE[kind]!;
    const published = await versions.readAt(a.workspaceId, kind, ref, file, "main");
    if (published === null || fingerprint(kind, published) !== liveOf(b.live).sha256) throw new WorkError(409, `Someone changed it in Dada Page since your last change. ${older}`);
    const content = await versions.readAt(a.workspaceId, kind, ref, file, last.before);
    if (content === null) throw new WorkError(409, `The version before is missing. ${older}`);
    const id = work.newProposalId();
    const branch = `prop/${id}`;
    const title = library.itemByRef(a.workspaceId, kind as never, ref)?.title ?? ref;
    await versions.propose({ workspaceId: a.workspaceId, kind, ref, file, title, content, person: a.user, agent: a.agent, branch, extraTrailers: [`Proposal: ${id}`] });
    work.addProposal({
      id,
      workspace_id: a.workspaceId,
      project_id: proj?.id ?? null,
      kind,
      ref,
      file,
      title,
      summary: tr("Remet la version d'avant."),
      branch,
      base_sha: last.sha,
      task_id: null,
      person_id: a.user.id,
      agent_id: a.agent.id,
    });
    res.status(201);
    return { proposal: proposalJson(work.goDirect(id, a.user.id, words, last.sha)) };
  }));

  app.get("/id/api/proposals", api((a, req) => {
    const status = typeof req.query.status === "string" ? (req.query.status.split(",") as Proposal["status"][]) : undefined;
    const list = work.proposals(a.workspaceId, {
      kind: typeof req.query.kind === "string" ? req.query.kind : undefined,
      ref: typeof req.query.ref === "string" ? req.query.ref : undefined,
      projectId: typeof req.query.project === "string" ? req.query.project : undefined,
      agentId: req.query.mine === "1" && a.agent ? a.agent.id : undefined,
      status,
    }).filter(proposalReader(a));
    return { proposals: list.map(proposalJson) };
  }));
  // Who may publish a confirmed proposal: the agent that proposed it; for a person's own proposal, that person
  // (or one of their agents); an admin of the team. Checked before anything is published.
  const whyNotPush = (a: Actor, p: Proposal): string | null => {
    const admin = a.role === "owner" || a.role === "admin";
    if (a.agent) {
      if (p.agent_id) return a.agent.id === p.agent_id ? null : "Only the agent that proposed it can push it.";
      return a.user.id === p.person_id || admin ? null : "Not yours to push.";
    }
    // The person who kept it publishes it from the page, right away.
    return a.user.id === p.person_id || a.user.id === p.decided_by || admin ? null : "Not yours to push.";
  };
  /** Whether a plain "yes" from the agent's person is enough for this one, or someone else has to confirm. */
  const canSayYes = (a: Actor, p: Proposal): boolean => Boolean(a.agent && SAID_KINDS.has(p.kind) && !canConfirm({ ...a, agent: null }, p));
  /** The HTML a proposal would publish: the page itself, or the deck's page made from this very deck.json. */
  const draftHtml = async (a: Actor, p: Proposal, exact: boolean): Promise<string | null> => {
    const rev = p.branch.startsWith("prop/") && p.status !== "pushed" ? p.branch : (p.pushed_sha ?? "main");
    if (p.kind === "page") return versions.readAt(a.workspaceId, p.kind, p.ref, p.file, rev);
    if (p.kind !== "deck") return null;
    const render = await versions.readAt(a.workspaceId, p.kind, p.ref, RENDER_FILE, rev);
    if (!render) return null;
    if (exact) {
      const content = await versions.readAt(a.workspaceId, p.kind, p.ref, p.file, rev);
      if (!content || !render.startsWith(`<!-- dada-render-of:${sha256(content)} -->`)) return null;
    }
    return render;
  };
  /** A draft shown inside the page view: sandboxed, no access to the app or to anyone's session. */
  app.get("/id/api/proposals/:id/draft", async (req: Request, res: Response) => {
    try {
      const a = await deps.actor(req);
      if (!a) return res.status(401).type("text/plain").send("Sign in first.");
      const p = proposalIn(a, String(req.params.id));
      const body = await draftHtml(a, p, false);
      if (body === null) return res.status(404).type("text/plain").send("No draft to show.");
      res.setHeader("Content-Security-Policy", "sandbox allow-scripts allow-popups allow-modals allow-forms; default-src 'none'; img-src data: blob: https:; media-src data: blob: https:; font-src data: https:; style-src 'unsafe-inline' data: https:; script-src 'unsafe-inline' data: blob:; connect-src 'none'; frame-ancestors 'self'");
      res.setHeader("Cache-Control", "no-store");
      res.type("html").send(previewable(a, p.kind, p.ref, body));
    } catch (error) {
      // Plain text: an error message is never read as HTML.
      if (!(error instanceof WorkError)) console.error(error);
      const status = error instanceof WorkError ? error.status : 500;
      res.status(status).type("text/plain").send(status === 404 ? "No such proposal." : status === 403 ? "Not allowed." : "Something went wrong.");
    }
  });
  /**
   * What the question in the agent's chat needs: where the proposal stands, which draft it is and, when the
   * person has to see the change ({ preview: true }), that draft as people will see it. The card also names
   * the draft its question is about ({ draft }): if it is still the current one and the agent's person may
   * decide, it gets a ticket for its buttons. Only for the agent that proposed it.
   */
  app.post("/id/api/proposals/:id/card", json, api(async (a, req) => {
    const p = proposalIn(a, String(req.params.id));
    if (!a.agent || a.agent.id !== p.agent_id) throw new WorkError(403, "Only the agent that proposed it can show it in its chat.");
    if (!SAID_KINDS.has(p.kind)) throw new WorkError(403, "This one is read in Dada Page.");
    const b = (req.body ?? {}) as { preview?: unknown; draft?: unknown };
    const open = p.status === "open";
    const html = open && b.preview === true ? await draftHtml(a, p, false) : null;
    const inChat = open && canSayYes(a, p);
    const item = library.itemByRef(a.workspaceId, p.kind as never, p.ref);
    return {
      proposal: proposalJson(p),
      // An open proposal only moves when its draft does.
      draft: p.updated_at,
      can_say_yes: inChat,
      open_link: item ? `/id/library/go/${item.id}` : null,
      preview_html: html === null ? null : previewable(a, p.kind, p.ref, html),
      ...(inChat && b.draft === p.updated_at ? { ticket: chatTickets.issue(p.id, a.agent.id) } : {}),
    };
  }));
  /** What to publish for a kept proposal, for the person who kept it (the page view publishes it with their session). */
  app.get("/id/api/proposals/:id/publishable", api(async (a, req) => {
    const p = proposalIn(a, String(req.params.id));
    if (p.status !== "confirmed") throw new WorkError(409, p.status === "open" ? "Waiting for a person to confirm." : `This proposal is ${proposalStatusLabel[p.status].toLowerCase()}.`);
    const no = whyNotPush(a, p);
    if (no) throw new WorkError(403, no);
    const html = await draftHtml(a, p, true);
    if (html === null) throw new WorkError(409, "The agent publishes this one itself.");
    return { proposal: proposalJson(p), html };
  }));

  // ======================= presence =======================
  /** An agent says it works on a page or deck now (the connector does it on its own). */
  app.post("/id/api/presence", json, api((a, req) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const ref = String(b.ref ?? "");
    if (!a.agent || !/^[A-Za-z0-9_-]{1,128}$/.test(ref)) return { ok: false };
    if (hidden(a, ref)) return { ok: false };
    presence.mark(a.workspaceId, ref, a.agent, b.doing === "writing" ? "writing" : "reading");
    return { ok: true };
  }));
  /** The agents working on a page now, for the page view. */
  app.get("/id/api/presence", api((a, req) => {
    const ref = String(req.query.ref ?? "");
    return { agents: rightsOn(a, ref).has("view") ? presence.at(a.workspaceId, ref) : [] };
  }));

  // ======================= the page as the agent writes it =======================
  /** An agent app sends what the agent has written so far. */
  app.post("/id/api/drafts/live", json, api((a, req) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const ref = String(b.ref ?? "");
    if (!a.agent) throw new WorkError(403, "Only an agent streams a draft.");
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(ref) || typeof b.html !== "string") throw new WorkError(400, "Send ref and html.");
    if (b.html.length > 4_000_000) throw new WorkError(413, "Too big.");
    if (hidden(a, ref)) throw new WorkError(404, "No such item.");
    // Everyone on the page sees the draft: the agent's person must be able to propose there.
    const { filed, rights } = library.rightsOn(viewerOf(a), ref);
    if (filed && !rights.has("propose") && !rights.has("edit")) throw new WorkError(403, NOT_ALLOWED("propose"));
    presence.mark(a.workspaceId, ref, a.agent, "writing");
    return { seq: liveDrafts.put(a.workspaceId, ref, b.html, a.agent.name, b.done === true) };
  }));
  /** The page view asks for the newest state; `since` avoids sending the same HTML again. */
  app.get("/id/api/drafts/live", api((a, req) => {
    const ref = String(req.query.ref ?? "");
    if (!rightsOn(a, ref).has("view")) return { draft: null };
    const d = liveDrafts.get(a.workspaceId, ref);
    if (!d) return { draft: null };
    const since = Number(req.query.since ?? 0);
    return { draft: { seq: d.seq, by: d.by, done: d.done, at: new Date(d.at).toISOString(), ...(d.seq > since ? { html: seal(a, d.html) } : {}) } };
  }));
  app.get("/id/drafts/stream-frame", (_req: Request, res: Response) => {
    res.setHeader("Content-Security-Policy", "sandbox allow-scripts; default-src 'none'; img-src data: blob: https:; media-src data: blob: https:; font-src data: https:; style-src 'unsafe-inline' data: https:; script-src 'unsafe-inline'; frame-ancestors 'self'");
    res.setHeader("Cache-Control", "public, max-age=300");
    res.type("html").send(STREAM_FRAME);
  });
  app.get("/id/api/proposals/:id", api(async (a, req) => {
    const p = proposalIn(a, String(req.params.id));
    const content = await versions.readAt(a.workspaceId, p.kind, p.ref, p.file, p.branch.startsWith("prop/") && p.status !== "pushed" ? p.branch : (p.pushed_sha ?? "main"));
    const published = await versions.readAt(a.workspaceId, p.kind, p.ref, p.file, "main");
    const moved = (await versions.lastTouch(a.workspaceId, p.kind, p.ref)) !== p.base_sha;
    const noPush = whyNotPush(a, p);
    return { proposal: proposalJson(p), content, published, published_changed_since: moved && p.status === "open", can_push: p.status === "confirmed" && !noPush, why_not_push: noPush };
  }));
  app.post("/id/api/proposals/:id/:action", json, api(async (a, req) => {
    const p = proposalIn(a, String(req.params.id));
    let action = String(req.params.action);
    // Kept or refused from the agent's chat. Most often the person simply answers in the chat ("oui"): the
    // agent sends their words (`said`). When there was something to look at, they may press a button of the
    // card instead: the connector then sends the ticket only the card holds.
    // The server cannot check those words, so they are kept with the decision and in the history, and the
    // person gets an inbox line. Skills and roles, which set what agents may do, still need a real click.
    if (action === "chat-confirm" || action === "chat-refuse") {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const said = typeof body.said === "string" ? body.said.replace(/\s+/g, " ").trim().slice(0, 500) : "";
      if (!a.agent || a.agent.id !== p.agent_id) throw new WorkError(403, "Only the chat of the agent that proposed it can do this.");
      if (said && !SAID_KINDS.has(p.kind)) throw new WorkError(403, "This one needs a click in Dada Page.");
      if (!said && !chatTickets.valid(p.id, a.agent.id, body.ticket)) throw new WorkError(403, "This button is no longer valid. Open the proposal in Dada Page.");
      if (p.status !== "open") throw new WorkError(409, `This proposal is already ${proposalStatusLabel[p.status].toLowerCase()}.`);
      // The person the agent acts for decides, with their own rights in the project.
      const person: Actor = { ...a, agent: null };
      const why = canConfirm(person, p);
      if (why) throw new WorkError(403, why);
      const note = typeof body.note === "string" ? body.note.slice(0, 2000) : "";
      const decided = await prepareDecision(person, p, action === "chat-confirm" ? "confirm" : "refuse", decisionInput({ note }));
      chatTickets.drop(p.id);
      const d = work.decide(p.id, decided === "confirm" ? "confirmed" : "refused", a.user.id);
      if (said) work.setSaid(p.id, said);
      else if (decided === "confirm") pressedInChat.add(p.id);
      if (decided === "refuse") {
        taskAfterRefusal(d, who(person));
        await versions.dropBranch(a.workspaceId, p.branch);
        presence.clear(a.workspaceId, p.ref);
      }
      told.decided(d, person);
      return { proposal: proposalJson(work.proposal(p.id)!), from_chat: true };
    }
    // It was going out at once and the page moved in between: nothing was published, nothing stays.
    if (action === "cancel") {
      if (!a.agent || a.agent.id !== p.agent_id || !work.cancelDirect(p.id)) throw new WorkError(409, "Nothing to cancel here.");
      await versions.dropBranch(a.workspaceId, p.branch);
      return { cancelled: true };
    }
    if (action === "confirm" || action === "refuse") {
      const why = canConfirm(a, p);
      if (why) throw new WorkError(403, why);
      if (p.status !== "open") throw new WorkError(409, `This proposal is already ${proposalStatusLabel[p.status].toLowerCase()}.`);
      // Optional, as on the page: { picks: { <change key>: "ok" | "fb" | "no" }, notes: { <key>: text }, note }.
      action = await prepareDecision(a, p, action, decisionInput((req.body ?? {}) as Record<string, unknown>));
      const d = work.decide(p.id, action === "confirm" ? "confirmed" : "refused", a.user.id);
      chatTickets.drop(p.id);
      if (action === "refuse") taskAfterRefusal(d, who(a));
      if (action === "refuse") await versions.dropBranch(a.workspaceId, p.branch);
      if (action === "refuse") presence.clear(a.workspaceId, p.ref);
      // A skill has nothing else to publish: it changes as soon as it is confirmed.
      if (d.kind === SKILL_KIND && action === "confirm") return { proposal: proposalJson(await skills.publish(a, d)) };
      if (d.kind === ROLES_KIND && action === "confirm") return { proposal: proposalJson(await publishRoles(a, d)) };
      told.decided(d, a);
      return { proposal: proposalJson(d) };
    }
    if (action === "pushed") {
      // The agent published the confirmed change; record it on main, signed by both.
      if (p.status !== "confirmed") throw new WorkError(409, p.status === "open" ? "Waiting for a person to confirm." : `This proposal is ${proposalStatusLabel[p.status].toLowerCase()}.`);
      const no = whyNotPush(a, p);
      if (no) throw new WorkError(403, no);
      const content = await versions.readAt(a.workspaceId, p.kind, p.ref, p.file, p.branch);
      if (content === null) throw new WorkError(409, "The proposal's content is missing.");
      const confirmer = p.decided_by ? store.userById(p.decided_by) : null;
      const agent = p.agent_id ? store.agentById(p.agent_id) : null;
      const person = store.userById(p.person_id)!;
      const v = await versions.record({
        workspaceId: a.workspaceId,
        kind: p.kind,
        ref: p.ref,
        file: p.file,
        title: p.title,
        content,
        person,
        agent,
        extraTrailers: [
          `Proposal: ${p.id}`,
          // Published at once: nobody confirmed it, the person asked for it and the project allows it.
          ...(confirmer && !p.direct ? [`Confirmed-by: ${confirmer.name} <${confirmer.email}>`] : []),
          ...(p.said ? [`Said-in-chat: ${p.said}`] : []),
          ...(p.asked ? [`Asked-in-chat: ${p.asked}`] : []),
          ...(p.undoes ? [`Undo-of: ${p.undoes}`] : []),
        ],
      });
      await versions.dropBranch(a.workspaceId, p.branch);
      const done = work.markPushed(p.id, v?.sha ?? null);
      presence.clear(a.workspaceId, p.ref);
      if (done.task_id) {
        const t = work.task(done.task_id)!;
        // One line for whoever confirmed: the change is out. Not another one for its task.
        told.status(t, work.setStatus(done.task_id, "done", who(a), tr("proposition publiée")), a, done.decided_by ? [done.decided_by] : []);
      }
      if (p.direct) notifier?.changedOnRequest(done, whoOf(a), work.proposals(a.workspaceId, { kind: p.kind, ref: p.ref, status: ["pushed"] }).filter((x) => x.direct && x.id !== p.id));
      else notifier?.proposalPushed(done, whoOf(a), pressedInChat.delete(p.id));
      return { proposal: proposalJson(done) };
    }
    throw new WorkError(404, "Unknown action.");
  }));

  // ======================= pages =======================

  app.get("/id/projects", html((a, req) => {
    const list = projectsOf(a);
    const cards = list
      .map((p) => {
        const tasks = work.tasks(p.id);
        const open = tasks.filter((t) => t.status !== "done").length;
        const props = work.proposals(a.workspaceId, { projectId: p.id, status: ["open"] }).length;
        return tr`<a class="card" href="/id/projects/${esc(p.id)}${q(req)}"><b>${esc(p.name)}</b><span>${open} tâche${open > 1 ? "s" : ""} en cours${props ? tr` · ${props} à confirmer` : ""}</span></a>`;
      })
      .join("");
    return page({
      title: tr("Projets"),
      user: a.user,
      embed: embedded(req),
      body: tr`<h1>Projets</h1><p class="lead">Un projet regroupe des dossiers, ses membres, ses tâches et ses règles de validation.</p>
${list.length ? `<div class="cards">${cards}</div>` : tr`<p class="lead">Pas encore de projet. <a class="link" href="/">Crée un dossier</a> à la racine de la bibliothèque : il devient un projet.</p>`}`,
    });
  }));

  /** Everything filed under a project: its sub-folders (any depth) and their pages. */
  const projectContent = (a: Actor, p: Folder) => {
    const { folders, items } = library.tree(viewerOf(a));
    const inside = new Set([p.id]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const f of folders) if (f.parent_id && inside.has(f.parent_id) && !inside.has(f.id)) (inside.add(f.id), (grew = true));
    }
    return {
      folders: folders.filter((f) => f.id !== p.id && inside.has(f.id)).sort((x, y) => x.name.localeCompare(y.name, "fr")),
      items: items.filter((i) => i.folder_id && inside.has(i.folder_id)),
    };
  };
  const plural = (n: number, one: string, many: string) => `${n} ${n > 1 ? many : one}`;

  const projectHeader = (a: Actor, p: Folder, tab: string, req: Request, extra = "") => {
    // Inside the app the project's own sidebar already says where you are (Accueil, Tâches,
    // Propositions, Membres, its folders, Réglages): the page shows one thin line, not a second header.
    if (embedded(req)) {
      if (tab === "tasks") {
        const open = work.tasks(p.id).filter((t) => t.status !== "done").length;
        return `<div class="pbar"><span class="pcount">${plural(open, tr("tâche en cours"), tr("tâches en cours"))}</span>${extra}</div>`;
      }
      if (tab === "proposals") {
        const open = work.proposals(a.workspaceId, { projectId: p.id, status: ["open"] }).length;
        return `<div class="pbar"><span class="pcount">${plural(open, tr("proposition ouverte"), tr("propositions ouvertes"))}</span></div>`;
      }
      if (tab === "members" || tab === "files") return "";
      // Réglages du projet: its parts as tabs.
      const settings = [
        ["readiness", tr("Reprise"), `/id/projects/${p.id}/readiness`],
        ["rules", tr("Règles"), `/id/projects/${p.id}/rules`],
        ["skills", "Skills", `/id/projects/${p.id}/skills`],
        ...(deps.setup
          ? [
              ["storage", tr("Stockage"), `/id/projects/${p.id}/storage`],
              ["software", tr("Logiciels"), `/id/projects/${p.id}/software`],
            ]
          : []),
      ]
        .map(([id, label, href]) => `<a class="${id === tab ? "on" : ""}" href="${esc(href)}${q(req)}">${esc(label)}</a>`)
        .join("");
      return tr`<nav class="tabs ptabs" data-swap>${settings}<a href="/id/export/${esc(p.id)}/zip" download title="Docs en Word, Sheets en Excel, Decks en PowerPoint, et Markdown">Exporter (.zip)</a></nav>`;
    }
    const tabs = [
      ["tasks", tr("Tâches"), `/id/projects/${p.id}`],
      ["proposals", tr("Propositions"), `/id/projects/${p.id}/proposals`],
      ["skills", "Skills", `/id/projects/${p.id}/skills`],
      ["members", tr("Membres"), `/id/projects/${p.id}/members`],
      ["readiness", tr("Reprise"), `/id/projects/${p.id}/readiness`],
      ["rules", tr("Règles"), `/id/projects/${p.id}/rules`],
      ...(deps.setup
        ? [
            ["storage", tr("Stockage"), `/id/projects/${p.id}/storage`],
            ["software", tr("Logiciels"), `/id/projects/${p.id}/software`],
          ]
        : []),
    ]
      .map(([id, label, href]) => `<a class="${id === tab ? "on" : ""}" href="${esc(href)}${q(req)}">${esc(label)}</a>`)
      .join("");
    const c = projectContent(a, p);
    const files = `/id/projects/${esc(p.id)}/files${q(req)}`;
    return tr`<p class="crumbs"><a href="/id/projects${q(req)}">Projets</a> /</p><h1>${esc(p.name)}</h1>
<p class="lead"><a class="link" href="${files}" data-tab>${plural(c.folders.length, tr("dossier"), tr("dossiers"))} · ${plural(c.items.length, "page", "pages")}</a> · <a class="link" href="/id/export/${esc(p.id)}/zip" download title="Docs en Word, Sheets en Excel, Decks en PowerPoint, et Markdown">Exporter le projet (.zip)</a></p><nav class="tabs" data-swap>${tabs}</nav>`;
  };

  const KIND_ICON: Record<string, string> = { page: "◩", deck: "▭", write: "≡", sheet: "▦", board: "▧" };
  const KIND_NAME: Record<string, string> = { page: "Web", deck: "Deck", write: "Doc", sheet: "Sheet", board: "Canvas" };
  /** A folder opens in the app's library. */
  const folderHref = (id: string) => `/review?folder=${encodeURIComponent(id)}`;
  const itemHref = (i: { id: string; url: string | null }) => i.url ?? `/id/library/i/${i.id}`;

  const taskCard = (t: Task, req: Request) => {
    const waits = work.waitingOn(t);
    const lock = t.holder && t.status === "doing" ? tr`<span class="tag lock" title="Pris : personne d'autre ne peut le prendre">En cours par ${esc((t.holder_name ?? "").split(" · pour ")[0] ?? "")}</span>` : "";
    const wait = waits.length ? tr`<span class="tag wait">Attend ${esc(waits.map((w) => w.title).join(", "))}</span>` : "";
    const props = work.proposals(t.workspace_id, { status: ["open", "confirmed"] }).filter((p) => p.task_id === t.id).length;
    const prop = props ? tr`<span class="tag red">${props} proposition${props > 1 ? "s" : ""}</span>` : "";
    const assignee = t.assignee ? tr`<span class="end" title="Pour ${esc(shownName(t.assignee_name ?? ""))}">${whoAvatar(t.assignee, t.assignee_name ?? "", 20)}</span>` : "";
    return `<a class="tcard" href="/id/tasks/${esc(t.id)}${q(req)}"><b>${esc(t.title)}</b><div class="meta">${lock}${wait}${prop}${assignee}</div></a>`;
  };

  app.get("/id/projects/:id", html(async (a, req) => {
    const p = project(a, String(req.params.id));
    const tasks = work.tasks(p.id);
    const ready = await readinessOf(a, p);
    const readyLink = `<a class="pready${ready.ready ? " ok" : ""}" href="/id/projects/${esc(p.id)}/readiness${q(req)}" title="${tr("Ce qu'il faut pour qu'une autre personne ou son agent reprenne le projet")}">${esc(ready.summary)}</a>`;
    const deps = tasks.filter((t) => t.status !== "done");
    const add = !has(a, p, "assign") ? "" : tr`<details class="addtask"${tasks.length ? "" : " open"}><summary>+ Nouvelle tâche</summary><form method="post" action="/id/projects/${esc(p.id)}/tasks${q(req)}" class="addform">
<input type="text" name="title" required maxlength="200" placeholder="Titre de la tâche" autofocus>
<div class="row2"><select name="assignee" title="Pour qui">${assigneeOptions(a.workspaceId, null, p.id)}</select>${
      deps.length ? tr`<select name="depends_on" title="Attend"><option value="">N'attend rien</option>${deps.map((t) => tr`<option value="${esc(t.id)}">Attend : ${esc(t.title)}</option>`).join("")}</select>` : ""
    }<button class="btn primary sm">Ajouter</button></div></form></details>`;
    const color: Record<string, string> = { todo: "#a6a5a1", doing: "#2f6fdf", review: "#e67700", done: "#2b8a3e" };
    const lanes = TASK_STATUSES.map((st) => {
      const inLane = tasks.filter((t) => t.status === st);
      return `<section class="lane"><h3><i style="--c:${color[st]}"></i><span>${esc(taskStatusLabel[st])}</span><span class="n">${inLane.length}</span></h3>${inLane.map((t) => taskCard(t, req)).join("")}${st === "todo" ? add : ""}</section>`;
    }).join("");
    return page({
      title: tr`${p.name} · Tâches`,
      user: a.user,
      full: true,
      up: `/id/projects${q(req)}`,
      embed: embedded(req),
      body: `${projectHeader(a, p, "tasks", req, readyLink)}${embedded(req) ? "" : `<p class="hint" style="margin:-4px 0 12px">${readyLink}</p>`}<style>.pready{margin-left:auto;font-size:13px;color:var(--d-ink-2);text-decoration:none;border-bottom:1px solid var(--d-line)}.pready:hover{color:var(--d-ink)}.pready.ok{color:#2b8a3e}</style><div class="board">${lanes}</div>
${embedded(req) ? "" : tr`<p class="hint">Une tâche n'a qu'un responsable à la fois : qui la prend la bloque pour les autres. Sans nouvelles pendant 30 minutes, elle redevient libre.</p>`}`,
    });
  }));

  app.post("/id/projects/:id/tasks", form, sameOrigin, html((a, req, res) => {
    const p = project(a, String(req.params.id));
    mustBe(a, p, "assign");
    const dep = String(req.body.depends_on ?? "");
    const r = work.createTask({ workspaceId: a.workspaceId, projectId: p.id, title: String(req.body.title ?? ""), dependsOn: dep ? [dep] : [], assignee: assigneeOf(a.workspaceId, req.body.assignee, p.id), by: who(a) });
    if (!r.existed) told.created(r.task, a);
    res.redirect(`/id/projects/${p.id}${q(req)}`);
  }));

  const proposalRow = (pr: Proposal, req: Request) => {
    const by = agentLabelOf(pr.agent_id, pr.person_id);
    const tag = pr.status === "open" ? "red" : pr.status === "pushed" ? "good" : "";
    return `<tr><td><a class="link" href="/id/proposals/${esc(pr.id)}${q(req)}">${esc(pr.title)}</a><small>${esc(KIND_LABEL[pr.kind] ?? pr.kind)}${pr.summary ? ` · ${esc(pr.summary.slice(0, 90))}` : ""}</small></td>
<td>${whoPill(by.label, by.agent, pr.agent_id)}</td><td><span class="tag ${tag}">${esc(proposalStatusLabel[pr.status])}</span></td><td><small>${esc(when(pr.created_at))}</small></td></tr>`;
  };

  app.get("/id/projects/:id/proposals", html((a, req) => {
    const p = project(a, String(req.params.id));
    const list = work.proposals(a.workspaceId, { projectId: p.id }).filter(proposalReader(a));
    return page({
      title: tr`${p.name} · Propositions`,
      user: a.user,
      up: `/id/projects/${p.id}${q(req)}`,
      full: true,
      embed: embedded(req),
      body: `${projectHeader(a, p, "proposals", req)}${
        list.length
          ? tr`<table><tr><th>Proposition</th><th>Par</th><th>État</th><th>Date</th></tr>${list.map((x) => proposalRow(x, req)).join("")}</table>`
          : tr`<p class="lead">Aucune proposition. Quand un agent modifie une page de ce projet, sa proposition arrive ici.</p>`
      }`,
    });
  }));

  app.get("/id/projects/:id/files", html((a, req) => {
    const p = project(a, String(req.params.id));
    const { folders, items } = projectContent(a, p);
    const members = new Map(store.members(a.workspaceId).map((m) => [m.id, m.name] as const));
    const row = (i: (typeof items)[number], depth: number) =>
      `<a class="frow" style="--d:${depth}" href="${esc(itemHref(i))}"><span class="fic k-${esc(i.kind)}">${KIND_ICON[i.kind] ?? "◩"}</span><span class="ft">${esc(i.title)}</span><span class="fk">${esc(KIND_NAME[i.kind] ?? i.kind)}</span><span class="fm">${esc(members.get(i.created_by) ?? "")} · ${esc(when(i.updated_at))}</span></a>`;
    const level = (parent: string, depth: number): string => {
      const subs = folders.filter((f) => f.parent_id === parent);
      const here = items.filter((i) => i.folder_id === parent).sort((x, y) => y.updated_at.localeCompare(x.updated_at));
      return (
        subs
          .map((f) => {
            const inner = level(f.id, depth + 1);
            const n = items.filter((i) => i.folder_id === f.id).length;
            return tr`<details class="fdir" open><summary style="--d:${depth}"><span class="chev">›</span><span class="fic">▤</span><span class="ft">${esc(f.name)}</span><span class="fk">${n ? plural(n, "page", "pages") : tr("Vide")}</span><a class="fm link" href="${esc(folderHref(f.id))}">Ouvrir</a></summary>${inner}</details>`;
          })
          .join("") + here.map((i) => row(i, depth)).join("")
      );
    };
    const body = folders.length || items.length
      ? `<div class="ftree">${level(p.id, 0)}</div>`
      : tr`<p class="lead">Rien dans ce projet pour l'instant. Demande à ton agent de publier dans « ${esc(p.name)} », ou range une page ici depuis la bibliothèque.</p>`;
    return page({
      title: tr`${p.name} · Dossiers et pages`,
      user: a.user,
      up: `/id/projects/${p.id}${q(req)}`,
      full: true,
      embed: embedded(req),
      body: tr`${projectHeader(a, p, "files", req)}${body}<p class="hint"><a class="link" href="${esc(folderHref(p.id))}">Ouvrir le projet dans la bibliothèque</a></p>`,
    });
  }));

  app.get("/id/projects/:id/skills", html(async (a, req) => {
    const p = project(a, String(req.params.id));
    return page({
      title: `${p.name} · Skills`,
      user: a.user,
      up: `/id/projects/${p.id}${q(req)}`,
      full: true,
      embed: embedded(req),
      body: `${projectHeader(a, p, "skills", req)}${await skillsTab(a, req, p)}`,
    });
  }));

  // ---------- Prêt à reprendre: can someone else take this project over? ----------
  /** What Dada knows about a project, for assessReadiness (it only reads). */
  const readinessFacts = async (a: Actor, p: Folder): Promise<ReadinessFacts> => {
    const v = viewerOf(a);
    const { folders, items } = projectContent(a, p);
    const inside = new Set([p.id, ...folders.map((f) => f.id)]);
    const sets = folders.flatMap((f) => {
      const s = library.setOf(v, f.id);
      return s ? [{ folder_id: f.id, item_ids: s.tabs.map((t) => t.item_id) }] : [];
    });
    let theme: ReadinessFacts["theme"] = null;
    if (deps.themes) {
      const hit = deps.themes.assignments(v).folders.find((x) => inside.has(x.folder_id));
      if (hit) {
        let name = hit.theme_id;
        try {
          name = deps.themes.get(v, hit.theme_id).name;
        } catch {
          /* a theme that is gone still counts as chosen */
        }
        theme = { name, folder_id: hit.folder_id };
      }
    }
    const skill = await versions.readAt(a.workspaceId, SKILL_KIND, p.id, "SKILL.md", "main");
    return {
      project: { id: p.id, name: p.name },
      skill: skill === null ? null : { content: skill },
      folders: folders.map((f) => ({ id: f.id, name: f.name, parent_id: f.parent_id })),
      items: items.map((i) => ({ id: i.id, title: i.title, folder_id: i.folder_id })),
      sets,
      theme,
      places: deps.setup ? deps.setup.places(a.workspaceId, p.id).map((x) => ({ name: x.name, backup: x.backup })) : null,
      tasks: work.tasks(p.id).map((t) => ({
        id: t.id,
        title: t.title,
        status: t.status,
        assignee: t.assignee,
        holder: t.holder,
        updated_at: t.updated_at,
        waits_for: t.status === "done" ? [] : work.waitingOn(t).map((w) => w.title),
      })),
      proposals: work.proposals(a.workspaceId, { projectId: p.id, status: ["open"] }).filter(proposalReader(a)).map((x) => ({ id: x.id, title: x.title, kind: x.kind, created_at: x.created_at })),
    };
  };
  const readinessOf = async (a: Actor, p: Folder): Promise<Readiness> => assessReadiness(await readinessFacts(a, p));

  app.get("/id/api/projects/:id/readiness", api(async (a, req) => {
    const p = project(a, String(req.params.id));
    const r = await readinessOf(a, p);
    const link = `${deps.publicUrl ?? ""}/id/projects/${p.id}/readiness`;
    return { ...r, link, for_agent: readinessForAgent(r, link) };
  }));

  const READY_CSS = `<style>
.rd{max-width:760px}
.rd-head{display:flex;gap:16px;align-items:flex-start;margin:0 0 14px}.rd-head .t{flex:1}
.rd-head h2{margin:0 0 4px}.rd-head p{margin:0;color:var(--d-ink-2);font-size:14px;line-height:1.45}
.rd-score{display:flex;align-items:center;gap:12px;margin:0 0 10px;font-size:14px;color:var(--d-ink-2)}
.rd-score b{color:var(--d-ink);font-weight:500}
.rd-bar{flex:1;max-width:240px;height:6px;border-radius:3px;background:var(--d-bg-soft);overflow:hidden}.rd-bar i{display:block;height:100%;background:#2b8a3e;border-radius:3px}
.rd-row{display:grid;grid-template-columns:22px minmax(0,1fr) auto;gap:12px;padding:11px 4px;border-top:1px solid var(--d-line);align-items:start}
.rd-row .mk{width:18px;height:18px;margin-top:1px;border-radius:50%;display:grid;place-items:center}
.rd-row .mk svg{width:12px;height:12px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.rd-row.rs-ok .mk{background:#2b8a3e;color:#fff}
.rd-row.rs-warn .mk{background:#f3a73b;color:#fff}
.rd-row.rs-todo .mk{box-shadow:inset 0 0 0 1.5px var(--d-accent);color:var(--d-accent)}
.rd-row b{font-weight:500;font-size:14px}.rd-row .d{display:block;font-size:13px;color:var(--d-ink-2);line-height:1.4;margin-top:1px}
.rd-row.rs-ok b{color:var(--d-ink-2);font-weight:400}.rd-row.rs-ok .d{color:var(--d-ink-3)}
.rd-row ul{list-style:none;margin:6px 0 0;padding:0;font-size:13px;line-height:1.4}
.rd-row li{display:flex;gap:8px;padding:2px 0}.rd-row li a{color:var(--d-ink);text-decoration:none;border-bottom:1px solid var(--d-line);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rd-row li a:hover{border-color:var(--d-ink-2)}.rd-row li span{color:var(--d-ink-3);white-space:nowrap}
.rd-who{font-size:12px;color:var(--d-ink-3);white-space:nowrap;padding-top:2px}
.rd-foot{font-size:12px;color:var(--d-ink-3);margin:18px 0 0}
@media(max-width:640px){.rd-head{flex-direction:column}.rd-row{grid-template-columns:22px minmax(0,1fr)}.rd-who{grid-column:2;padding:0}}
</style>`;
  const MARK: Record<string, string> = {
    ok: `<svg viewBox="0 0 12 12"><path d="m3 6.2 2 2 4-4.4"/></svg>`,
    warn: `<svg viewBox="0 0 12 12"><path d="M6 3.2v3.2M6 8.6v.1"/></svg>`,
    todo: "",
  };
  app.get("/id/projects/:id/readiness", html(async (a, req) => {
    const p = project(a, String(req.params.id));
    const r = await readinessOf(a, p);
    const href = (link: string) => {
      const folder = /^\/id\/library\/f\/(.+)$/.exec(link);
      return folder ? folderHref(decodeURIComponent(folder[1]!)) : `${link}${q(req)}`;
    };
    const order = { todo: 0, warn: 1, ok: 2 } as const;
    const rows = [...r.checks]
      .sort((x, y) => order[x.state] - order[y.state])
      .map((c) => {
        const shown = c.things.slice(0, 5);
        const more = c.things.length - shown.length;
        const list = shown.length
          ? `<ul>${shown.map((t) => `<li><a href="${esc(href(t.link))}">${esc(t.title)}</a>${t.note ? `<span>${esc(t.note)}</span>` : ""}</li>`).join("")}${more > 0 ? tr`<li><span>et ${more} autre${more > 1 ? "s" : ""}</span></li>` : ""}</ul>`
          : "";
        const by = c.state === "ok" ? "" : c.fix_by === "agent" ? tr("Un agent peut le faire") : tr("À décider par l'équipe");
        return `<div class="rd-row rs-${c.state}"><span class="mk">${MARK[c.state]}</span><div><b>${esc(c.label)}</b><span class="d">${esc(c.detail)}</span>${list}</div><span class="rd-who">${by}</span></div>`;
      })
      .join("");
    const ask = readinessAsk(p.name);
    const copy = r.ready
      ? ""
      : `<button type="button" class="btn sm" data-ask="${esc(ask)}" onclick="navigator.clipboard.writeText(this.dataset.ask).then(()=>{this.textContent='${tr("Copié")}';setTimeout(()=>this.textContent='${tr("Copier pour l\u2019agent")}',1600)})" title="${tr("Copie une demande à coller à ton agent : il fait ce qui se défait facilement et te pose une seule question pour le reste.")}">${tr("Copier pour l\u2019agent")}</button>`;
    return page({
      title: tr`${p.name} · Reprise`,
      user: a.user,
      up: `/id/projects/${p.id}${q(req)}`,
      full: true,
      embed: embedded(req),
      body: tr`${projectHeader(a, p, "readiness", req)}${READY_CSS}<div class="rd">
<div class="rd-head"><div class="t"><h2>${r.ready ? tr("Prêt à reprendre") : tr("Prêt à reprendre ?")}</h2><p>Ce qu'il faut pour qu'une autre personne de l'équipe, ou son agent, reprenne le projet sans rien demander.</p></div>${copy}</div>
<div class="rd-score"><b>${r.ok} sur ${r.total}</b><span class="rd-bar"><i style="width:${Math.round((100 * r.ok) / r.total)}%"></i></span></div>
${rows}
<p class="rd-foot">Les agents reçoivent ce contrôle au début de leur travail dans le projet. Vérifié à ${esc(new Date(r.checked_at).toLocaleTimeString(locale(), { timeZone: "Europe/Paris", hour: "2-digit", minute: "2-digit" }))}.</p></div>`,
    });
  }));

  // ---------- Setup: the project's AIs, where its things live, what is reachable now ----------
  if (deps.setup) {
    const setup = deps.setup;
    const setupOf = (a: Actor, p: Folder) => {
      const now = new Date();
      const tasks = work.tasks(p.id);
      const open = tasks.filter((t) => t.status !== "done");
      const ais = store
        .agentsOf(a.workspaceId)
        .filter((g) => g.status === "active")
        .map((g) => {
          const mine = open.filter((t) => t.assignee === g.id || t.holder === g.id);
          return {
            id: g.id,
            name: g.name,
            kind: g.kind,
            for: g.owner_name,
            last_seen_at: g.last_seen_at,
            last_seen: g.last_seen_at ? tr`il y a ${ago(g.last_seen_at, now)}` : tr("jamais"),
            active: !!g.last_seen_at && now.getTime() - Date.parse(g.last_seen_at) < 15 * 60_000,
            open_tasks: mine.map((t) => ({ id: t.id, title: t.title, status: t.status })),
            in_project: mine.length > 0 || tasks.some((t) => t.created_by === g.id),
          };
        })
        .sort((x, y) => Number(y.in_project) - Number(x.in_project) || x.name.localeCompare(y.name, "fr"));
      const places = setup.places(a.workspaceId, p.id, now);
      const used = new Set([...places, ...setup.software(a.workspaceId, p.id)].map((x) => x.machine_id).filter(Boolean));
      const machines = setup.machines(a.workspaceId, now).filter((m) => used.has(m.id) || used.size === 0);
      const blocked = [
        ...places.filter((x) => !x.online).map((x) => ({ what: x.name, kind: "place" as const, why: x.why ?? "" })),
        ...open
          .map((t) => ({ t, waits: work.waitingOn(t) }))
          .filter((x) => x.waits.length)
          .map(({ t, waits }) => ({ what: t.title, kind: "task" as const, id: t.id, why: tr`Attend : ${waits.map((w) => w.title).join(", ")}.` })),
      ];
      const software = setup.software(a.workspaceId, p.id);
      return { project: { id: p.id, name: p.name }, checked_at: now.toISOString(), ais, places, software, machines, blocked };
    };

    // Réglages du projet > Stockage and Logiciels. Same look as Règles: serif titles, quiet rows.
    const ICON: Record<string, string> = {
      disk: `<rect x="2.5" y="4" width="11" height="8" rx="1.5"/><path d="M5 9.5h.01"/>`,
      folder: `<path d="M2.5 4.5a1 1 0 0 1 1-1h3l1.5 1.5h4.5a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1z"/>`,
      drive: `<path d="M4.5 12a3 3 0 0 1-.3-6A4 4 0 0 1 12 6.5a2.7 2.7 0 0 1 .3 5.5z"/>`,
      server: `<rect x="2.5" y="3" width="11" height="4" rx="1"/><rect x="2.5" y="9" width="11" height="4" rx="1"/><path d="M5 5h.01M5 11h.01"/>`,
      other: `<circle cx="8" cy="8" r="5"/>`,
      machine: `<rect x="2.5" y="3.5" width="11" height="7.5" rx="1"/><path d="M1.5 13h13"/>`,
      app: `<rect x="3" y="3" width="10" height="10" rx="2.5"/><path d="M6 8h4"/>`,
    };
    const KIND: Record<string, string> = { disk: tr("Disque"), folder: tr("Dossier"), drive: "Drive", server: tr("Serveur"), other: tr("Lieu") };
    const ic = (name: string, on: boolean | null) =>
      `<span class="sic"><svg viewBox="0 0 16 16">${ICON[name] ?? ICON.other}</svg>${on === null ? "" : `<i class="${on ? "on" : ""}"></i>`}</span>`;
    const SETUP_CSS = `<style>
.sdesc{color:var(--d-ink-2);margin:0 0 18px;font-size:14px}
.shead{display:flex;align-items:baseline;gap:8px;margin:26px 0 6px}.shead h2{margin:0}.shead .c{font-size:13px;color:var(--d-ink-3)}.shead .sp{flex:1}
.scolh,.srow{display:grid;grid-template-columns:minmax(0,1fr) 150px 170px 30px;gap:12px;align-items:center}
.scolh{font-size:12px;color:var(--d-ink-3);padding:0 4px 6px}
.srow{padding:9px 4px;border-top:1px solid var(--d-line)}
.srow.m{grid-template-columns:minmax(0,1fr) 170px 30px}
.swho{display:flex;gap:10px;align-items:center;min-width:0}
.swho b{font-weight:500;font-size:14px}.swho small{display:block;color:var(--d-ink-2);font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.swho .t{min-width:0;flex:1;line-height:1.35}
.sic{flex:none;width:30px;height:30px;border-radius:8px;background:var(--d-bg-soft);display:grid;place-items:center;position:relative;color:var(--d-ink-2)}
.sic.mono{font:500 14px/1 var(--d-font);color:var(--d-ink)}
.sic svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:1.3;stroke-linecap:round;stroke-linejoin:round}
.sic i{position:absolute;right:-2px;bottom:-2px;width:9px;height:9px;border-radius:50%;background:var(--d-ink-3);box-shadow:0 0 0 2px var(--d-bg)}.sic i.on{background:#2b8a3e}
.sst{font-size:13px;color:var(--d-ink-2);line-height:1.35}.sst small{display:block;font-size:12px;color:var(--d-ink-3)}.sst.bad{color:var(--d-accent)}
.sx{opacity:0;border:0;background:none;color:var(--d-ink-3);width:26px;height:26px;border-radius:6px;cursor:pointer;display:grid;place-items:center}
.srow:hover .sx,.sx:focus-visible{opacity:1}.sx:hover{background:var(--d-hover);color:var(--d-ink)}.sx svg{width:14px;height:14px;stroke:currentColor;fill:none;stroke-width:1.4}
.srow form{margin:0}
.salert{display:flex;gap:12px;align-items:center;padding:12px 14px;border-radius:10px;background:var(--d-accent-soft);margin:0 0 6px}
.salert .t{flex:1;font-size:14px;line-height:1.4}.salert .t span{color:var(--d-ink-2)}
.salert svg{flex:none;width:18px;height:18px;stroke:var(--d-accent);fill:none;stroke-width:1.4;stroke-linecap:round;stroke-linejoin:round}
.sempty{padding:16px 4px;border-top:1px solid var(--d-line);color:var(--d-ink-2);font-size:14px;display:flex;gap:12px;align-items:center;flex-wrap:wrap}.sempty span{flex:1;min-width:220px}
details.sadd>summary{list-style:none;cursor:pointer;font-size:13px;color:var(--d-ink-2);padding:4px 8px;border-radius:6px}
details.sadd>summary::-webkit-details-marker{display:none}details.sadd>summary:hover{background:var(--d-hover);color:var(--d-ink)}
details.sadd[open]>summary{color:var(--d-ink)}
.sform{display:grid;grid-template-columns:1fr 1fr;gap:8px 10px;padding:12px;border:1px solid var(--d-line);border-radius:10px;margin:6px 0 10px}
.sform label{font-size:12px;color:var(--d-ink-2);display:flex;flex-direction:column;gap:4px;margin:0}
.sform input[type=text],.sform select{height:34px;font-size:14px}
.sform .full{grid-column:1/-1}.sform .chk{flex-direction:row;align-items:center;gap:8px;font-size:13px;color:var(--d-ink)}
.sform .actions{grid-column:1/-1;display:flex;justify-content:flex-end;gap:8px;margin:0}
.sgrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:10px;margin-top:4px}
.scard{border:1px solid var(--d-line);border-radius:10px;padding:12px 14px;position:relative;display:flex;gap:10px}
.scard .t{flex:1;min-width:0;line-height:1.4}.scard b{font-weight:500;font-size:14px}.scard .v{font-size:12px;color:var(--d-ink-3);margin-left:6px}
.scard p{margin:2px 0 0;font-size:13px;color:var(--d-ink-2)}.scard small{display:block;margin-top:6px;font-size:12px;color:var(--d-ink-3)}
.scard form{position:absolute;top:8px;right:8px;margin:0}.scard:hover .sx{opacity:1}
.sfoot{font-size:12px;color:var(--d-ink-3);margin:22px 0 0}
@media(max-width:640px){.scolh{display:none}.srow{grid-template-columns:1fr 1fr 30px}.srow>.swho{grid-column:1/3}.srow>form,.srow>span:last-child{grid-column:3;grid-row:1}.srow>.sst{padding-left:40px}.srow>.sst+.sst{padding-left:0}.srow.m{grid-template-columns:minmax(0,1fr) auto}.srow.m>.sst{padding-left:0}.shead{flex-wrap:wrap}.shead .btn{flex-basis:100%;justify-content:flex-start;padding:0}.sform{grid-template-columns:1fr}}
</style>`;
    const xIcon = `<svg viewBox="0 0 16 16"><path d="m4.5 4.5 7 7M11.5 4.5l-7 7"/></svg>`;
    const removeBtn = (p: Folder, req: Request, what: "storage" | "software", id: string, label: string) =>
      tr`<form method="post" action="/id/projects/${esc(p.id)}/${what}/remove${q(req)}"><input type="hidden" name="id" value="${esc(id)}"><button class="sx" title="Retirer ${esc(label)}" aria-label="Retirer ${esc(label)}">${xIcon}</button></form>`;
    const copyBtn = (text: string, label = tr("Copier la demande pour l\u2019agent"), hint = "") =>
      `<button type="button" class="btn sm quiet" data-ask="${esc(text)}" data-label="${esc(label)}"${hint ? ` title="${esc(hint)}"` : ""} onclick="navigator.clipboard.writeText(this.dataset.ask).then(()=>{this.textContent='${tr("Copié")}';setTimeout(()=>this.textContent=this.dataset.label,1600)})">${esc(label)}</button>`;
    const refreshJs = (id: string) =>
      `<script>(()=>{const u=new URL(location.href);u.searchParams.set("part","1");setInterval(async()=>{if(document.hidden||document.querySelector("details.sadd[open]"))return;const el=document.getElementById("${id}");if(!el)return;try{const r=await fetch(u,{credentials:"same-origin"});if(r.ok)el.outerHTML=await r.text();}catch{}},30000);})();</script>`;
    const since = (iso: string, now: Date) => (now.getTime() - Date.parse(iso) < 60_000 ? tr("à l'instant") : tr`il y a ${ago(iso, now)}`);
    const hhmm = (iso: string) => new Date(iso).toLocaleTimeString(locale(), { timeZone: "Europe/Paris", hour: "2-digit", minute: "2-digit" });

    const storageBody = (a: Actor, p: Folder, req: Request) => {
      const now = new Date();
      const places = setup.places(a.workspaceId, p.id, now).sort((x, y) => Number(y.is_default) - Number(x.is_default));
      const edit = has(a, p, "edit");
      const single = places.filter((x) => !x.backup);
      const away = places.filter((x) => !x.online);
      const ask = setupAsk(p.name, deps.publicUrl ?? "");
      const checkBtn = copyBtn(checkAsk(p.name), tr("Vérifier maintenant"), tr("Copie une demande à coller à ton agent : il regarde tout de suite ce qui est branché et met la page à jour."));
      const auto = setup.machines(a.workspaceId, now).some((m) => m.app === CHECK_APP && m.present);
      let alert = "";
      if (single.length || away.length) {
        const first = single.length
          ? tr`${single.length > 1 ? tr`${single.length} lieux n'existent` : tr`${esc(single[0].name)} n'existe`} qu'à un seul endroit.`
          : `${away.length > 1 ? tr`${away.length} lieux ne sont pas joignables` : tr`${esc(away[0].name)} n'est pas joignable`}.`;
        const more = single.length
          ? single.length > 1 ? `Sans copie : ${single.map((x) => esc(x.name)).join(", ")}.` : tr("Aucune copie n'est déclarée.")
          : esc(away[0].why ?? "");
        alert = `<div class="salert"><svg viewBox="0 0 16 16"><path d="M8 2.5 14 13H2z"/><path d="M8 6.5v3M8 11.3v.2"/></svg><div class="t"><b>${first}</b> <span>${more}</span></div></div>`;
      }
      const rows = places
        .map((x) => {
          const where = [x.is_default ? "" : KIND[x.kind] ?? tr("Lieu"), x.path, x.machine_name ? tr`sur ${x.machine_name}` : "", x.holds].filter(Boolean).map((v) => esc(String(v))).join(" · ");
          const state = x.online
            ? tr`<span class="sst">Joignable${x.last_seen_at ? `<small>${esc(since(x.last_seen_at, now))}</small>` : ""}</span>`
            : !x.last_seen_at
              ? tr`<span class="sst" title="${esc(x.why ?? "")}">Pas encore vérifié</span>`
              : x.stale
                ? tr`<span class="sst" title="${esc(x.why ?? "")}">Pas vérifié récemment<small>joignable il y a ${esc(ago(x.last_seen_at, now))}</small></span>`
              : `<span class="sst bad" title="${esc(x.why ?? "")}">${x.machine_name && x.silent ? tr("Machine éteinte") : tr("Débranché")}${x.last_online_at ? tr`<small>vu il y a ${esc(ago(x.last_online_at, now))}</small>` : ""}</span>`;
          const copy = x.backup
            ? `<span class="sst">${esc(x.backup)}${x.backup_at ? tr`<small>il y a ${esc(ago(x.backup_at, now))}</small>` : ""}</span>`
            : tr`<span class="sst bad">Aucune copie</span>`;
          return `<div class="srow"><div class="swho">${ic(x.kind, x.online)}<div class="t"><b>${esc(x.name)}</b>${x.is_default ? tr` <span class="tag">principal</span>` : ""}<small>${where || "&nbsp;"}</small></div></div>${state}${copy}${edit ? removeBtn(p, req, "storage", x.id, x.name) : "<span></span>"}</div>`;
        })
        .join("");
      const add = edit
        ? tr`<details class="sadd"><summary>+ Ajouter un lieu</summary><form class="sform" method="post" action="/id/projects/${esc(p.id)}/storage${q(req)}">
<label>Nom<input type="text" name="name" required maxlength="120" placeholder="NAS de l'équipe"></label>
<label>Type<select name="kind">${Object.entries(KIND).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select></label>
<label>Chemin<input type="text" name="path" maxlength="400" placeholder="Aube/"></label>
<label>Ce qu'il contient<input type="text" name="holds" maxlength="300" placeholder="Originaux, rushes…"></label>
<label class="full">Copie<input type="text" name="backup" maxlength="200" placeholder="Où est sa copie (Backblaze, 2e disque…). Vide si aucune."></label>
<label class="chk full"><input type="checkbox" name="default" value="1"> Lieu principal du projet : les nouveaux fichiers vont ici</label>
<div class="actions"><button class="btn sm primary">Ajouter</button></div></form></details>`
        : "";
      const list = places.length
        ? tr`<div class="scolh"><span>Lieu</span><span>État</span><span>Copie</span><span></span></div>${rows}`
        : tr`<div class="sempty"><span>Aucun lieu pour l'instant. Demande à un agent de le remplir, ou ajoute-le à la main.</span>${copyBtn(ask)}</div>`;
      return tr`<div id="storage">${deps.cloud?.(a, p, req) ?? ""}${alert}<div class="shead"><h2>Dossiers liés</h2><span class="c">${places.length || ""}</span><span class="sp"></span>${places.length ? `${checkBtn}${copyBtn(ask, tr("Mettre en place avec un agent"), tr("Copie une demande à coller à ton agent : il déclare les lieux et installe une vérification automatique sur ta machine."))}` : ""}</div>${list}${add}
<p class="sfoot">${auto ? tr("Une vérification automatique tourne sur une machine du projet") : tr("Aucune vérification automatique pour l'instant : l'état date du dernier passage d'un agent. « Mettre en place avec un agent » en installe une")}. Page vérifiée à ${esc(hhmm(now.toISOString()))}, elle se met à jour toute seule.</p></div>`;
    };

    const softwareBody = (a: Actor, p: Folder, req: Request) => {
      const now = new Date();
      const edit = has(a, p, "edit");
      const soft = setup.software(a.workspaceId, p.id);
      const places = setup.places(a.workspaceId, p.id, now);
      const used = new Set([...places, ...soft].map((x) => x.machine_id).filter(Boolean));
      const machines = setup.machines(a.workspaceId, now).filter((m) => used.has(m.id) || used.size === 0);
      const ask = tr`Dans le projet « ${p.name} » sur Dada Page, déclare les logiciels qu'on y utilise avec l'outil report_setup (software : nom, version, à quoi il sert ici, qui s'en sert), et ta machine (machine).`;
      const cards = soft
        .map(
          (x) => `<div class="scard"><span class="sic mono">${esc(x.name.trim().charAt(0).toUpperCase())}</span><div class="t"><b>${esc(x.name)}</b>${x.version ? `<span class="v">${esc(x.version)}</span>` : ""}${x.use ? `<p>${esc(x.use)}</p>` : ""}<small>${[x.who, x.machine_name].filter(Boolean).map((v) => esc(String(v))).join(" · ") || tr`ajouté par ${esc(x.reported_by_name ?? tr("quelqu'un"))}`}</small></div>${edit ? removeBtn(p, req, "software", x.id, x.name) : ""}</div>`,
        )
        .join("");
      const add = edit
        ? tr`<details class="sadd"><summary>+ Ajouter un logiciel</summary><form class="sform" method="post" action="/id/projects/${esc(p.id)}/software${q(req)}">
<label>Nom<input type="text" name="name" required maxlength="80" placeholder="Photoshop"></label>
<label>Version<input type="text" name="version" maxlength="40" placeholder="2026"></label>
<label>À quoi il sert ici<input type="text" name="use" maxlength="200" placeholder="Retouche des plans"></label>
<label>Qui s'en sert<input type="text" name="who" maxlength="120" placeholder="Sam"></label>
<div class="actions"><button class="btn sm primary">Ajouter</button></div></form></details>`
        : "";
      const mrows = machines
        .map((m) => {
          const on = places.filter((x) => x.machine_id === m.id);
          const sw = soft.filter((x) => x.machine_id === m.id).map((x) => x.name);
          const here = [m.app, on.length ? (on.length > 1 ? tr`${on.length} lieux` : on[0]!.name) : "", sw.join(", ")].filter(Boolean).map((v) => esc(String(v))).join(" · ");
          return `<div class="srow m"><div class="swho">${ic("machine", m.present)}<div class="t"><b>${esc(m.name)}</b><small>${here || (m.reported_by_name ? tr`signal de ${esc(m.reported_by_name)}` : "&nbsp;")}</small></div></div>${
            m.present ? tr`<span class="sst">Répond</span>` : tr`<span class="sst bad">Hors ligne<small>depuis ${esc(ago(m.last_seen_at, now))}</small></span>`
          }<span></span></div>`;
        })
        .join("");
      return tr`<div id="software"><div class="shead" style="margin-top:0"><h2>Logiciels</h2><span class="c">${soft.length || ""}</span><span class="sp"></span>${soft.length ? copyBtn(ask) : ""}</div>
${soft.length ? `<div class="sgrid">${cards}</div>` : tr`<div class="sempty"><span>Aucun logiciel pour l'instant. Demande à un agent de le remplir, ou ajoute-le à la main.</span>${copyBtn(ask)}</div>`}${add}
<div class="shead"><h2>Machines</h2><span class="c">${machines.length || ""}</span></div>
${machines.length ? mrows : tr`<div class="sempty"><span>Aucune machine n'a encore donné de nouvelles. Un agent qui travaille sur un ordinateur la déclare avec report_setup.</span></div>`}
<p class="sfoot">Les agents lisent cette fiche avant de travailler. Vérifié à ${esc(hhmm(now.toISOString()))}.</p></div>`;
    };

    const settingsPage = (a: Actor, p: Folder, req: Request, tab: "storage" | "software") => {
      setup.requestCheck(a.workspaceId);
      const body = tab === "storage" ? storageBody(a, p, req) : softwareBody(a, p, req);
      if (req.query.part === "1") return body;
      const desc = tab === "storage" ? tr("Où sont les fichiers du projet, et s'ils ont une copie.") : tr("Avec quoi on travaille, qui s'en sert, et sur quelle machine.");
      return page({
        title: `${p.name} · ${tab === "storage" ? tr("Stockage") : tr("Logiciels")}`,
        user: a.user,
        up: `/id/projects/${p.id}${q(req)}`,
        full: true,
        embed: embedded(req),
        body: `${projectHeader(a, p, tab, req)}${SETUP_CSS}<div style="max-width:820px"><p class="sdesc">${desc}</p>${body}</div>${refreshJs(tab)}`,
      });
    };
    app.get("/id/projects/:id/storage", html((a, req) => settingsPage(a, project(a, String(req.params.id)), req, "storage")));
    app.get("/id/projects/:id/software", html((a, req) => settingsPage(a, project(a, String(req.params.id)), req, "software")));
    // The old Setup tab: its agents live in Membres, its blocked tasks in Tâches, the rest here.
    app.get("/id/projects/:id/setup", (req, res) => {
      res.redirect(`/id/projects/${encodeURIComponent(String(req.params.id))}/storage${req.query.embed === "1" ? "?embed=1" : ""}`);
    });
    const person = (a: Actor) => (a.agent ? { id: a.agent.id, name: `${a.agent.name} · pour ${a.user.name}` } : { id: a.user.id, name: a.user.name });
    const mayEdit = (a: Actor, p: Folder) => {
      if (!has(a, p, "edit")) throw new WorkError(403, tr("Il faut pouvoir modifier le projet pour changer ses réglages."));
    };
    const field = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
    app.post("/id/projects/:id/storage", form, sameOrigin, html((a, req, res) => {
      const p = project(a, String(req.params.id));
      mayEdit(a, p);
      const name = field(req.body.name);
      if (!name) throw new WorkError(400, tr("Donne un nom au lieu."));
      setup.report(a.workspaceId, person(a), {
        places: [{ project: p.id, id: name.toLowerCase(), name, kind: field(req.body.kind), path: field(req.body.path), holds: field(req.body.holds), backup: field(req.body.backup) ?? "", ...(req.body.default ? { default: true } : {}) }],
      }, () => p);
      res.redirect(`/id/projects/${p.id}/storage${q(req)}`);
    }));
    app.post("/id/projects/:id/storage/remove", form, sameOrigin, html((a, req, res) => {
      const p = project(a, String(req.params.id));
      mayEdit(a, p);
      setup.removePlace(a.workspaceId, p.id, String(req.body.id ?? ""));
      res.redirect(`/id/projects/${p.id}/storage${q(req)}`);
    }));
    app.post("/id/projects/:id/software", form, sameOrigin, html((a, req, res) => {
      const p = project(a, String(req.params.id));
      mayEdit(a, p);
      const name = field(req.body.name);
      if (!name) throw new WorkError(400, tr("Donne le nom du logiciel."));
      setup.saveSoftware(a.workspaceId, p.id, person(a), { name, version: field(req.body.version), use: field(req.body.use), who: field(req.body.who) });
      res.redirect(`/id/projects/${p.id}/software${q(req)}`);
    }));
    app.post("/id/projects/:id/software/remove", form, sameOrigin, html((a, req, res) => {
      const p = project(a, String(req.params.id));
      mayEdit(a, p);
      setup.removeSoftware(a.workspaceId, p.id, String(req.body.id ?? ""));
      res.redirect(`/id/projects/${p.id}/software${q(req)}`);
    }));
    app.get("/id/api/projects/:id/setup", api((a, req) => {
      const p = project(a, String(req.params.id));
      if (req.query.check === "1") setup.requestCheck(a.workspaceId);
      return setupOf(a, p);
    }));
    // The check script itself: public, no secret inside.
    app.get("/id/storage/check.sh", (_req, res) => {
      res.type("text/x-shellscript").set("cache-control", "no-cache").send(CHECK_SCRIPT);
    });
    const report = (a: Actor, req: Request) => {
      const who = a.agent ? { id: a.agent.id, name: `${a.agent.name} · pour ${a.user.name}` } : { id: a.user.id, name: a.user.name };
      const projectRef = (ref: string) => {
        const byId = library.folder(ref);
        const found = byId && !byId.parent_id ? byId : projectsOf(a).find((f) => f.name.toLowerCase() === ref.toLowerCase());
        if (!found) throw new WorkError(404, `No project "${ref}".`);
        return project(a, found.id);
      };
      return setup.report(a.workspaceId, who, (req.body ?? {}) as Report, projectRef);
    };
    const reportBySignIn = api((a, req) => report(a, req));
    // A check script has no sign-in: its agent's permanent key stands in, for this route only.
    const keyed = (req: Request, res: Response) => {
      const a = deps.keyActor?.(req);
      if (!a) return res.status(401).json({ error: "Unknown or cut key." });
      try {
        res.json(report(a, req));
      } catch (error) {
        if (error instanceof WorkError || error instanceof SetupError) return res.status(error.status).json({ error: error.message });
        console.error(error);
        res.status(500).json({ error: "Something went wrong." });
      }
    };
    app.post("/id/api/setup/report", json, (req, res) => (req.get("authorization")?.startsWith("Key ") ? keyed(req, res) : reportBySignIn(req, res)));
    app.delete("/id/api/projects/:id/setup/places/:place", api((a, req) => {
      const p = project(a, String(req.params.id));
      return { removed: setup.removePlace(a.workspaceId, p.id, String(req.params.place)) };
    }));
  }


  // ---------- Members: who is in the project, with which role; invitations ----------
  /** Everyone who may see the project, with their role and why they have it. */
  const membersOf = (a: Actor, p: Folder) => {
    const named = new Map(library.access.members(p.id).map((m) => [m.user_id, m] as const));
    const listed = new Set(library.accessOf(p.id));
    const open = library.access.isOpen(p);
    return store
      .members(a.workspaceId)
      .filter((m) => m.status === "active")
      .map((m) => {
        const role = library.access.roleOf({ userId: m.id, role: m.role }, p, listed.has(m.id));
        const fixed = m.role === "owner" || m.role === "admin" || p.created_by === m.id;
        const why =
          m.role === "owner" ? tr("propriétaire de l'équipe") : m.role === "admin" ? tr("admin de l'équipe") : p.created_by === m.id ? tr("a créé le projet") : named.has(m.id) ? (m.role === "guest" ? tr("invité") : "") : open ? tr("toute l'équipe") : "";
        return { id: m.id, name: m.name || m.email, email: m.email, teamRole: m.role, role, fixed, named: named.has(m.id), why };
      })
      .filter((m) => m.role !== null)
      .sort((x, y) => {
        const order = rolesOf(a, p).roles.map((r) => r.id);
        return order.indexOf(x.role!) - order.indexOf(y.role!) || x.name.localeCompare(y.name, "fr");
      });
  };
  const roleOptions = (roles: RoleDef[], current: string | null) =>
    roles.map((r) => `<option value="${esc(r.id)}"${r.id === current ? " selected" : ""} title="${esc(r.description)}">${esc(r.label)}</option>`).join("");

  const SH_TEAM = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" aria-hidden="true"><circle cx="6" cy="5.5" r="2.3"/><path d="M1.8 13c.5-2.3 2.2-3.6 4.2-3.6s3.7 1.3 4.2 3.6"/><circle cx="11.2" cy="6" r="1.8"/><path d="M11 9.5c1.7 0 2.9 1.1 3.3 3"/></svg>`;
  const SH_LOCK = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" aria-hidden="true"><rect x="3.5" y="7" width="9" height="6.5" rx="1.5"/><path d="M5.5 7V5.2a2.5 2.5 0 0 1 5 0V7"/></svg>`;
  const SH_LINK = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" aria-hidden="true"><path d="M6.8 9.2a2.6 2.6 0 0 0 3.7 0l2-2a2.6 2.6 0 0 0-3.7-3.7l-.8.8"/><path d="M9.2 6.8a2.6 2.6 0 0 0-3.7 0l-2 2a2.6 2.6 0 0 0 3.7 3.7l.8-.8"/></svg>`;
  /** Who opened the project's pages is for the people of the team who may change them. */
  const deskOf = (a: Actor, p: Folder) => (deps.desk?.mayRead(viewerOf(a), p.id) ? deps.desk : null);
  /** What a guest's line says of their last visit to the project. */
  const seenHere = (a: Actor, p: Folder) => deskOf(a, p)?.lastSeen(a.workspaceId, projectContent(a, p).items);
  const memberTabs = (a: Actor, p: Folder, tab: "people" | "views", req: Request) => {
    if (!deskOf(a, p)) return "";
    const base = `/id/projects/${esc(p.id)}/members`;
    const views = `${base}?${embedded(req) ? "embed=1&amp;" : ""}tab=views`;
    return tr`<nav class="tabs ptabs" data-swap style="max-width:600px"><a class="${tab === "people" ? "on" : ""}" href="${base}${q(req)}">Personnes</a><a class="${tab === "views" ? "on" : ""}" href="${views}">Vues</a></nav>`;
  };
  const membersBody = (a: Actor, p: Folder, req: Request, notes: { results?: ProjectInviteResult[]; error?: string } = {}) => {
    // Laid out like the share dialog of Google Docs or Figma: invite at the top, one list, general access at the bottom.
    const lead = has(a, p, "members") && !a.agent;
    const settings = has(a, p, "settings") && !a.agent;
    const open = library.access.isOpen(p);
    const list = membersOf(a, p);
    const { roles, teamRole } = rolesOf(a, p);
    const label = (id: string | null) => roles.find((r) => r.id === id)?.label ?? (id === LEAD ? tr("Responsable") : (id ?? ""));
    const team = store.workspace(a.workspaceId)?.name ?? tr("l'équipe");
    const base = `/id/projects/${esc(p.id)}/members`;
    const post = (path: string, inner: string, cls = "") => `<form method="post" action="${base}/${path}${q(req)}"${cls ? ` class="${cls}"` : ""}>${inner}</form>`;
    const seen = seenHere(a, p);
    const why = (m: (typeof list)[number]) => (m.why ? m.why.charAt(0).toUpperCase() + m.why.slice(1) : "");
    const rows = list
      .map((m) => {
        const subline = [esc(m.email), esc(why(m)), m.teamRole === "guest" && seen?.(m.email)].filter(Boolean).join(" · ");
        let right: string;
        if (lead && !m.fixed) {
          const back = m.named ? (m.teamRole === "guest" || !open ? tr("Retirer du projet") : tr`Revenir au rôle de l'équipe (${label(teamRole)})`) : "";
          right = post(
            "role",
            tr`<input type="hidden" name="user" value="${esc(m.id)}"><select name="role" class="sh-rsel" onchange="this.form.submit()" aria-label="Rôle de ${esc(m.name)}">${roleOptions(roles, m.role)}${back ? `<option disabled>──────────</option><option value="remove">${esc(back)}</option>` : ""}</select><noscript><button class="btn sm">OK</button></noscript>`,
          );
        } else right = `<span class="sh-rtxt">${esc(label(m.role))}</span>`;
        return `<li>${avatar({ key: m.email, name: m.name, owner: null }, 28)}<div class="sh-who"><b>${esc(m.name)}${m.id === a.user.id ? tr` <span class="sh-you">(toi)</span>` : ""}</b>${subline ? `<small>${subline}</small>` : ""}</div>${right}</li>`;
      })
      .join("");
    // Only leads see who was invited (their addresses stay private until they join).
    const invites = lead ? store.projectInvites(p.id) : [];
    const pendingRows = invites
      .map((i) => {
        const role = label(i.project_role ?? null);
        const until = new Date(i.expires_at).toLocaleDateString(locale(), { day: "numeric", month: "long" });
        return tr`<li class="sh-pending"><span class="sh-ghost" style="width:28px;height:28px">@</span><div class="sh-who"><b>${esc(i.email)}</b><small>Invitation envoyée · valable jusqu'au ${esc(until)}</small></div><span class="sh-rtxt">${esc(role)}</span>${post("revoke-invite", tr`<input type="hidden" name="id" value="${esc(i.id)}"><button class="sh-x" title="Annuler l'invitation" aria-label="Annuler l'invitation">×</button>`)}</li>`;
      })
      .join("");
    const results = (notes.results ?? []).length
      ? `<div class="sh-sent">${(notes.results ?? [])
          .map((r) =>
            r.kind === "added"
              ? tr`<div class="sh-ok">${esc(r.name)} est ajouté au projet.</div>`
              : r.kind === "invited"
                ? tr`<div class="sh-ok"><span>${r.mailed ? tr("Invitation envoyée à") : tr("Invitation prête pour")} <b>${esc(r.email)}</b>${r.mailed ? "" : tr(" : envoie-lui le lien")}</span><button type="button" class="btn sm" data-copy-text="${esc(r.link)}">Copier le lien</button></div>`
                : `<div class="sh-bad">${esc(r.email)} : ${esc(r.error)}</div>`,
          )
          .join("")}</div>`
      : "";
    const inviteForm = lead
      ? `${post(
          "invite",
          tr`<div class="sh-field"><input type="text" name="email" required placeholder="Ajouter des personnes par e-mail" autocomplete="off" aria-label="E-mails"><select name="role" class="sh-rsel" aria-label="Rôle">${roleOptions(roles.filter((r) => r.id !== LEAD || settings), teamRole)}</select></div><button class="btn primary">Inviter</button>`,
          "sh-invite",
        )}${notes.error ? `<div class="sh-bad">${esc(notes.error)}</div>` : ""}${results}`
      : "";
    const general = settings
      ? post(
          "open",
          tr`<span class="sh-gic">${open ? SH_TEAM : SH_LOCK}</span><div class="sh-who"><label class="sh-pick"><b>${open ? tr`Toute l'équipe ${esc(team)}` : tr("Seulement les personnes ajoutées")}</b><select name="open" onchange="this.form.submit()" aria-label="Accès général"><option value="1"${open ? " selected" : ""}>Toute l'équipe ${esc(team)}</option><option value="0"${open ? "" : " selected"}>Seulement les personnes ajoutées</option></select></label><small>${open ? tr("Chaque membre de l'équipe peut ouvrir et modifier le projet.") : tr("Privé : les autres membres de l'équipe ne le voient pas (sauf propriétaire et admins).")}</small></div>${open ? `<span class="sh-rtxt">${esc(label(teamRole))}</span>` : ""}<noscript><button class="btn sm">OK</button></noscript>`,
          "sh-row",
        )
      : `<div class="sh-row"><span class="sh-gic">${open ? SH_TEAM : SH_LOCK}</span><div class="sh-who"><b>${open ? tr`Toute l'équipe ${esc(team)}` : tr("Seulement les personnes ajoutées")}</b><small>${open ? tr("Chaque membre de l'équipe peut ouvrir et modifier le projet.") : tr("Privé.")}</small></div>${open ? `<span class="sh-rtxt">${esc(label(teamRole))}</span>` : ""}</div>`;
    const closed = library.access.filesPrivate(p.id);
    const fileLabel = closed ? tr("Seulement les personnes du projet") : tr("Toute personne qui a le lien du fichier");
    const fileNote = closed
      ? tr("Le lien direct d'un fichier demande de se connecter. Une page du projet partagée par lien public montre encore ses images.")
      : tr("Le lien direct d'un fichier s'ouvre sans connexion.");
    const fileText = (label: string) => `<span class="sh-gic">${closed ? SH_LOCK : SH_LINK}</span><div class="sh-who">${label}<small class="sh-wrap">${esc(fileNote)}</small></div>`;
    const fileAccess = settings
      ? post(
          "files",
          tr`${fileText(tr`<label class="sh-pick"><b>${fileLabel}</b><select name="private" onchange="this.form.submit()" aria-label="Qui ouvre les fichiers"><option value="0"${closed ? "" : " selected"}>Toute personne qui a le lien du fichier</option><option value="1"${closed ? " selected" : ""}>Seulement les personnes du projet</option></select></label>`)}<noscript><button class="btn sm">OK</button></noscript>`,
          "sh-row",
        )
      : `<div class="sh-row">${fileText(`<b>${fileLabel}</b>`)}</div>`;
    const legend = tr`<details class="roles"><summary>Ce que chaque rôle peut faire</summary><dl>${roles.map((r) => `<dt>${esc(r.label)}</dt><dd>${esc(r.description || r.can.map((c) => capLabel[c]).join(", "))}</dd>`).join("")}</dl><p>Un agent a toujours le rôle de sa personne, jamais plus, et ne confirme jamais. <a class="link" href="/id/projects/${esc(p.id)}/roles${q(req)}">${settings ? tr("Modifier les rôles") : tr("Voir le détail des rôles")}</a></p></details>`;
    const style = `<style>
/* Compact, like the share dialog of Google Docs (owner, 18 Dec): one column, roles aligned on the right. */
.share{max-width:600px;padding-top:4px}
.share .sh-invite{display:flex;gap:8px;margin:0 0 4px;align-items:center}
.share .sh-field{flex:1;display:flex;align-items:center;min-width:0;height:36px;border:1px solid var(--d-line-strong,#dcdbd7);border-radius:8px;background:var(--d-bg,#fff);padding:0 4px 0 12px;transition:border-color .12s,box-shadow .12s}
.share .sh-field:focus-within{border-color:var(--d-accent,#2f6feb);box-shadow:0 0 0 3px color-mix(in srgb,var(--d-accent,#2f6feb) 18%,transparent)}
.share .sh-field input{flex:1;min-width:0;margin:0;height:34px;border:0!important;background:none!important;box-shadow:none!important;padding:0;font-size:14px;outline:0}
.share .sh-invite .btn{width:auto;margin:0;height:36px;padding:0 16px;font-size:14px;border-radius:8px}
.share .sh-sent{margin:10px 0 0;display:grid;gap:6px}
.share .sh-sent>div{display:flex;flex-direction:row;align-items:center;justify-content:space-between;gap:10px;font-size:13.5px;padding:8px 12px;border-radius:8px;background:var(--d-bg-soft,#f1f1ef)}
.share .sh-sent .btn{width:auto;margin:0;flex:none}.share .sh-sent span{display:inline}
.share .sh-bad{color:#c2255c;font-size:13.5px;margin-top:8px}
.share h3{font:500 12px/1 var(--d-font);color:var(--d-ink-3,#a6a5a1);margin:24px 0 4px;text-transform:none;letter-spacing:0}
.share ul{list-style:none;margin:0;padding:0}
.share li,.share .sh-row{display:flex;align-items:center;gap:12px;min-height:44px;padding:4px 0;margin:0;border:0}
.share li>img,.share li>span.av{flex:none}
.share .sh-who{flex:1;min-width:0}
.share .sh-who>b{display:block;margin:0;font-weight:500;font-size:14px;line-height:1.35;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.share .sh-who>small{display:block;margin:1px 0 0;font-size:12.5px;line-height:1.35;color:var(--d-ink-3,#a6a5a1);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.share .sh-who>small.sh-wrap{white-space:normal}
.share .sh-you{font-weight:400;color:var(--d-ink-3,#a6a5a1)}
.share form{margin:0}.share li>form{margin-left:auto;flex:none}.share form.sh-row{display:flex}.share .sh-row>.sh-who{flex:1}
/* One look for every role on the right: same size, same right edge, a small chevron when it can change. */
.share .sh-rsel,.share .sh-gsel,.share .sh-rtxt{font:400 13.5px/1.2 var(--d-font);color:var(--d-ink-2,#73726e);flex:none}
.share .sh-rsel,.share .sh-gsel{appearance:none;-webkit-appearance:none;width:auto!important;height:auto;min-height:0;margin:0;border:0;box-shadow:none;cursor:pointer;border-radius:6px;padding:6px 26px 6px 8px;background:transparent url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='10' viewBox='0 0 10 10' fill='none' stroke='%23888' stroke-width='1.4' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M2.5 4l2.5 2.5L7.5 4'/%3E%3C/svg%3E") no-repeat right 9px center;text-align:right;text-align-last:right}
.share .sh-rsel:hover,.share .sh-gsel:hover{background-color:var(--d-hover,rgba(55,53,47,.06));color:var(--d-ink,#1f1e1c)}
.share .sh-rtxt{padding:6px 26px 6px 8px;color:var(--d-ink-3,#a6a5a1)}
.share .sh-field .sh-rsel{padding-top:4px;padding-bottom:4px}
.share .sh-gsel{padding-left:0;font-weight:500;color:var(--d-ink,#1f1e1c);font-size:14px;text-align:left;text-align-last:left;max-width:100%}
/* The general access reads as its words plus a chevron; the real select lies over it, invisible. */
.share .sh-pick{position:relative;display:inline-flex;align-items:center;gap:6px;max-width:100%;padding:2px 22px 2px 0;border-radius:6px;cursor:pointer;background:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='10' viewBox='0 0 10 10' fill='none' stroke='%23888' stroke-width='1.4' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M2.5 4l2.5 2.5L7.5 4'/%3E%3C/svg%3E") no-repeat right 6px center}
.share .sh-pick:hover{background-color:var(--d-hover,rgba(55,53,47,.06))}
.share .sh-pick b{font-weight:500;font-size:14px;color:var(--d-ink,#1f1e1c);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.share .sh-pick select{position:absolute;inset:0;width:100%!important;height:100%;margin:0;opacity:0;cursor:pointer}
.share .sh-ghost{display:inline-flex;flex:none;background:none;align-items:center;justify-content:center;border-radius:50%;border:1px dashed var(--d-line-strong,#dcdbd7);color:var(--d-ink-3,#a6a5a1);font-size:13px}
.share li.sh-pending b{font-weight:400}
.share .sh-x{border:0;background:none;font-size:16px;line-height:1;color:var(--d-ink-3,#a6a5a1);padding:4px 6px;width:auto;margin:0 0 0 -18px;border-radius:6px}
.share .sh-x:hover{background:var(--d-hover,rgba(55,53,47,.06));color:var(--d-ink,#1f1e1c)}
.share .sh-gic{width:28px;height:28px;flex:none;display:inline-flex;align-items:center;justify-content:center;border-radius:50%;background:var(--d-bg-soft,#f1f1ef);color:var(--d-ink-2,#73726e)}
.share .sh-gic svg{width:15px;height:15px}
.share details.roles{margin-top:20px;font-size:13px;color:var(--d-ink-2,#73726e);border-top:1px solid var(--d-line,#ebeae6);padding-top:12px}
.share details.roles summary{cursor:pointer;list-style:none;display:inline-flex;align-items:center;gap:6px;padding:4px 6px 4px 0;border-radius:6px}
.share details.roles summary::-webkit-details-marker{display:none}
.share details.roles summary::before{content:"";width:10px;height:10px;background:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='10' viewBox='0 0 10 10' fill='none' stroke='%23888' stroke-width='1.4' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M4 2.5L6.5 5 4 7.5'/%3E%3C/svg%3E") no-repeat center;transition:transform .15s}
.share details.roles[open] summary::before{transform:rotate(90deg)}
.share details.roles summary:hover{color:var(--d-ink,#1f1e1c)}
.share details.roles dl{display:grid;grid-template-columns:auto 1fr;gap:6px 16px;margin:10px 0 10px 16px}
.share details.roles dt{color:var(--d-ink,#1f1e1c);font-weight:500}
.share details.roles dd{margin:0}
.share details.roles p{margin:0 0 0 16px}
@media (max-width:560px){.share .sh-invite{flex-wrap:wrap}.share .sh-field{flex-basis:100%}}
</style><script>document.addEventListener("click",(e)=>{const b=e.target.closest("[data-copy-text]");if(!b)return;navigator.clipboard.writeText(b.dataset.copyText).then(()=>{b.textContent="${tr("Copié")}";setTimeout(()=>b.textContent="${tr("Copier le lien")}",1500)})});</script>`;
    return tr`${projectHeader(a, p, "members", req)}${memberTabs(a, p, "people", req)}${style}<div class="share">${inviteForm}
<h3>Personnes avec accès · ${list.length}</h3><ul>${rows}${pendingRows}</ul>
<h3>Accès général</h3>${general}
<h3>Photos, vidéos et PDF</h3>${fileAccess}${legend}</div>`;
  };
  const viewsBody = (a: Actor, p: Folder, req: Request) => `${projectHeader(a, p, "members", req)}${memberTabs(a, p, "views", req)}${viewsTab(deps.desk!.pages(a.workspaceId, projectContent(a, p).items))}`;
  const copyLink = (id: string, value: string) =>
    tr`<div class="copy"><input id="${esc(id)}" class="in" readonly value="${esc(value)}"><button type="button" class="btn" data-copy="${esc(id)}">Copier</button></div>`;

  app.get("/id/projects/:id/members", html((a, req) => {
    const p = project(a, String(req.params.id));
    return page({ title: `${p.name} · ${tr("Membres")}`, user: a.user, up: `/id/projects/${p.id}${q(req)}`, full: true, embed: embedded(req), body: req.query.tab === "views" && deskOf(a, p) ? viewsBody(a, p, req) : membersBody(a, p, req) });
  }));
  /** People with the right do it; their agents too, except invitations (an e-mail goes out) which stay a person's act. */
  const mayManage = (a: Actor, p: Folder, cap: "members" | "settings", personOnly?: string) => {
    if (personOnly && a.agent) throw new WorkError(403, personOnly);
    if (!has(a, p, cap)) throw new WorkError(403, cap === "members" ? tr("Ton rôle dans ce projet ne permet pas de gérer ses membres.") : tr("Ton rôle dans ce projet ne permet pas de changer ses réglages."));
  };
  const knownRole = (a: Actor, p: Folder, id: unknown): string => {
    const roles = rolesOf(a, p).roles;
    const found = typeof id === "string" ? roles.find((r) => r.id === id) : undefined;
    if (!found) throw new WorkError(400, `Unknown role. Roles here: ${roles.map((r) => r.id).join(", ")}.`);
    // Nobody hands out more than they hold: giving "lead", or settings, needs the settings right.
    if ((found.id === LEAD || found.can.includes("settings")) && !has(a, p, "settings")) throw new WorkError(403, "Only someone who can change the project's settings gives this role.");
    return found.id;
  };
  /** Splits "a@x.com, b@y.com; c@z.com" into addresses. */
  const emailsOf = (raw: unknown) =>
    [...new Set(String(raw ?? "").split(/[\s,;]+/).map((e) => e.trim().toLowerCase()).filter(Boolean))].slice(0, 20);
  const inviteAll = async (a: Actor, p: Folder, raw: unknown, roleRaw: unknown): Promise<ProjectInviteResult[]> => {
    if (!deps.invite) throw new WorkError(501, "Invitations are off on this server.");
    const role = roleRaw === undefined || roleRaw === "" ? rolesOf(a, p).teamRole : knownRole(a, p, roleRaw);
    const emails = emailsOf(raw);
    if (!emails.length) throw new WorkError(400, "Give at least one e-mail address.");
    const out: ProjectInviteResult[] = [];
    for (const email of emails) out.push(await deps.invite(a, p, email, role));
    return out;
  };
  app.post("/id/projects/:id/members/invite", form, sameOrigin, html(async (a, req) => {
    const p = project(a, String(req.params.id));
    mayManage(a, p, "members", "Only a person sends invitations.");
    const results = await inviteAll(a, p, req.body.email, req.body.role);
    return page({ title: `${p.name} · ${tr("Membres")}`, user: a.user, up: `/id/projects/${p.id}${q(req)}`, full: true, embed: embedded(req), body: membersBody(a, p, req, { results }) });
  }));
  app.post("/id/projects/:id/members/open", form, sameOrigin, html((a, req, res) => {
    const p = project(a, String(req.params.id));
    mayManage(a, p, "settings");
    library.access.setOpen(p.id, String(req.body.open) === "1");
    res.redirect(`/id/projects/${p.id}/members${q(req)}`);
  }));
  app.post("/id/projects/:id/members/files", form, sameOrigin, html((a, req, res) => {
    const p = project(a, String(req.params.id));
    mayManage(a, p, "settings", "Only a person changes who opens the files.");
    library.access.setFilesPrivate(p.id, String(req.body.private) === "1");
    res.redirect(`/id/projects/${p.id}/members${q(req)}`);
  }));
  const memberTarget = (a: Actor, p: Folder, userId: unknown) => {
    const target = typeof userId === "string" ? store.userById(userId) : null;
    const m = target && store.membership(a.workspaceId, target.id);
    if (!target || !m || m.status !== "active") throw new WorkError(404, "No such person in the team.");
    if (m.role === "owner" || m.role === "admin" || p.created_by === target.id) throw new WorkError(400, "Owners, admins and the project's creator are always its leads.");
    return target;
  };
  app.post("/id/projects/:id/members/role", form, sameOrigin, html((a, req, res) => {
    const p = project(a, String(req.params.id));
    mayManage(a, p, "members");
    const target = memberTarget(a, p, req.body.user);
    if (req.body.role === "remove") library.access.removeMember(p.id, target.id);
    else library.access.setMember(p.id, target.id, knownRole(a, p, req.body.role), a.user.id);
    res.redirect(`/id/projects/${p.id}/members${q(req)}`);
  }));
  app.post("/id/projects/:id/members/remove", form, sameOrigin, html((a, req, res) => {
    const p = project(a, String(req.params.id));
    mayManage(a, p, "members");
    const target = memberTarget(a, p, req.body.user);
    library.access.removeMember(p.id, target.id);
    res.redirect(`/id/projects/${p.id}/members${q(req)}`);
  }));
  app.post("/id/projects/:id/members/revoke-invite", form, sameOrigin, html((a, req, res) => {
    const p = project(a, String(req.params.id));
    mayManage(a, p, "members");
    const inv = store.projectInvites(p.id).find((i) => i.id === String(req.body.id ?? ""));
    if (inv) store.revokeInvite(a.workspaceId, inv.id);
    res.redirect(`/id/projects/${p.id}/members${q(req)}`);
  }));

  // JSON, for the app and the connector. Reading is open to the project; changes need the "members" or "settings" right.
  app.get("/id/api/projects/:id/members", api((a, req) => {
    const p = project(a, String(req.params.id));
    const lead = has(a, p, "members");
    const { roles, teamRole } = rolesOf(a, p);
    return {
      project: { id: p.id, name: p.name },
      open: library.access.isOpen(p),
      files_private: library.access.filesPrivate(p.id),
      team_role: teamRole,
      your_role: roleIn(a, p),
      your_rights: [...capsIn(a, p)],
      roles: roles.map((r) => ({ id: r.id, label: r.label, description: r.description, can: r.can, source: r.source })),
      members: membersOf(a, p).map((m) => ({ id: m.id, name: m.name, email: m.email, role: m.role, role_label: roles.find((r) => r.id === m.role)?.label ?? m.role, fixed: m.fixed, guest: m.teamRole === "guest", why: m.why })),
      invites: lead ? store.projectInvites(p.id).map((i) => ({ id: i.id, email: i.email, role: i.project_role, expires_at: i.expires_at })) : [],
    };
  }));
  app.post("/id/api/projects/:id/members", json, api(async (a, req) => {
    const p = project(a, String(req.params.id));
    const b = (req.body ?? {}) as Record<string, unknown>;
    if (typeof b.open === "boolean") {
      mayManage(a, p, "settings");
      library.access.setOpen(p.id, b.open);
    }
    if (typeof b.files_private === "boolean") {
      mayManage(a, p, "settings", "Only a person changes who opens the files.");
      library.access.setFilesPrivate(p.id, b.files_private);
    }
    if (b.user !== undefined) {
      mayManage(a, p, "members");
      const target = memberTarget(a, p, b.user);
      if (b.role === null || b.role === "") library.access.removeMember(p.id, target.id);
      else library.access.setMember(p.id, target.id, knownRole(a, p, b.role), a.user.id);
    }
    if (b.email !== undefined) mayManage(a, p, "members", "Only a person sends invitations.");
    const results = b.email !== undefined ? await inviteAll(a, p, b.email, b.role) : [];
    return { ok: true, open: library.access.isOpen(p), files_private: library.access.filesPrivate(p.id), results };
  }));

  // ---------- Roles: the team's and each project's, as data people and agents can change ----------
  /** The project a role scope points at (null for the team's), checking the person sees it. */
  const roleScope = (a: Actor, scope: string): Folder | null => {
    if (scope === TEAM_ROLES_SCOPE) {
      if (a.role === "guest") throw new WorkError(404, "No such project.");
      return null;
    }
    return project(a, scope);
  };
  /** Who changes roles directly: team owners and admins for the team's, the "settings" right for a project's. */
  const mayChangeRoles = (a: Actor, scope: string): boolean => {
    if (scope === TEAM_ROLES_SCOPE) return a.role === "owner" || a.role === "admin";
    const f = library.folder(scope);
    return Boolean(f && f.workspace_id === a.workspaceId && has(a, f, "settings"));
  };
  const roleConfirmers = (workspaceId: string, scope: string): string[] =>
    store
      .members(workspaceId)
      .filter((m) => m.status === "active")
      .filter((m) =>
        scope === TEAM_ROLES_SCOPE
          ? m.role === "owner" || m.role === "admin"
          : library.capsAt({ userId: m.id, workspaceId, role: m.role }, scope).has("settings"),
      )
      .map((m) => m.id);
  /** A role set as sent in a proposal: checked, cleaned. */
  const cleanRoles = (content: unknown): RoleSet => {
    try {
      return cleanRoleSet(content);
    } catch (error) {
      if (error instanceof RoleError || error instanceof SyntaxError) throw new WorkError(400, error.message);
      throw error;
    }
  };
  /** Refuses removing a role people still hold: change their role first. */
  const checkRemovals = (a: Actor, scope: string, set: RoleSet) => {
    const use = scope === TEAM_ROLES_SCOPE ? library.access.roleUseInTeam(a.workspaceId) : library.access.roleUse(scope);
    const base = library.access.baseFor(a.workspaceId, scope);
    const label = (id: string) => base.roles.find((r) => r.id === id)?.label ?? library.access.roleSet(a.workspaceId, scope)?.roles.find((r) => r.id === id)?.label ?? id;
    const before = library.access.rolesFor(a.workspaceId, scope === TEAM_ROLES_SCOPE ? null : scope).roles.map((r) => r.id);
    const after = mergeRoles(scope === TEAM_ROLES_SCOPE ? set : library.access.roleSet(a.workspaceId, TEAM_ROLES_SCOPE), scope === TEAM_ROLES_SCOPE ? null : set).roles.map((r) => r.id);
    const gone = before.filter((id) => !after.includes(id) && (use.get(id) ?? 0) > 0);
    if (gone.length)
      throw new WorkError(
        409,
        gone.map((id) => tr`Le rôle « ${label(id)} » est donné à ${use.get(id)} personne${use.get(id)! > 1 ? "s" : ""} : change d'abord leur rôle dans Membres.`).join(" "),
      );
  };
  /** Saves a role set now, with a version (who changed what, when). */
  const saveRoles = async (a: Actor, scope: string, set: RoleSet, proj: Folder | null) => {
    checkRemovals(a, scope, set);
    const empty = !set.roles.length && !set.removed?.length && !set.team_role;
    if (empty) library.access.clearRoleSet(a.workspaceId, scope);
    else library.access.saveRoleSet(a.workspaceId, scope, set, a.user.id);
    return versions.record({
      workspaceId: a.workspaceId,
      kind: ROLES_KIND,
      ref: scope,
      file: ITEM_FILE.roles!,
      title: tr`Rôles · ${proj ? proj.name : tr("équipe")}`,
      content: `${JSON.stringify(set, null, 2)}\n`,
      person: a.user,
      agent: null,
    });
  };
  /** Confirmed: the roles change now, signed by who proposed and who confirmed. */
  const publishRoles = async (a: Actor, p: Proposal): Promise<Proposal> => {
    const content = await versions.readAt(p.workspace_id, p.kind, p.ref, p.file, p.branch);
    if (content === null) throw new WorkError(409, "The proposal's content is missing.");
    const set = cleanRoles(content);
    checkRemovals(a, p.ref, set);
    library.access.saveRoleSet(p.workspace_id, p.ref, set, a.user.id);
    const v = await versions.record({
      workspaceId: p.workspace_id,
      kind: p.kind,
      ref: p.ref,
      file: p.file,
      title: p.title,
      content,
      person: store.userById(p.person_id)!,
      agent: p.agent_id ? store.agentById(p.agent_id) : null,
      extraTrailers: [`Proposal: ${p.id}`, `Confirmed-by: ${a.user.name} <${a.user.email}>`],
    });
    await versions.dropBranch(p.workspace_id, p.branch);
    const done = work.markPushed(p.id, v?.sha ?? null);
    notifier?.skillPublished(done, whoOf(a), tr("les rôles sont à jour"));
    return done;
  };
  /** Change roles: directly for a person who may, as a proposal for everyone else (agents always). */
  const changeRoles = async (a: Actor, scope: string, wanted: { roles: RoleDef[]; team_role?: string }, summary: string) => {
    const proj = roleScope(a, scope);
    let set: RoleSet;
    try {
      set = roleSetFrom(library.access.baseFor(a.workspaceId, scope), wanted);
    } catch (error) {
      if (error instanceof RoleError) throw new WorkError(400, error.message);
      throw error;
    }
    if (!a.agent && mayChangeRoles(a, scope)) {
      await saveRoles(a, scope, set, proj);
      return { saved: true as const, proposal: null };
    }
    mustBe(a, proj, "propose");
    checkRemovals(a, scope, set);
    const ref = scope;
    const existing = work.openProposalFor(a.workspaceId, ROLES_KIND, ref, { person: a.user.id, agent: a.agent?.id ?? null });
    const id = existing?.id ?? work.newProposalId();
    const branch = existing?.branch ?? `prop/${id}`;
    const title = tr`Rôles · ${proj ? proj.name : tr("équipe")}`;
    await versions.propose({
      workspaceId: a.workspaceId,
      kind: ROLES_KIND,
      ref,
      file: ITEM_FILE.roles!,
      title,
      content: `${JSON.stringify(set, null, 2)}\n`,
      person: a.user,
      agent: a.agent,
      branch,
      extraTrailers: [`Proposal: ${id}`],
    });
    let p: Proposal;
    if (existing) {
      work.touchProposal(existing.id, summary, null);
      p = work.proposal(existing.id)!;
    } else {
      p = work.addProposal({
        id,
        workspace_id: a.workspaceId,
        project_id: proj?.id ?? null,
        kind: ROLES_KIND,
        ref,
        file: ITEM_FILE.roles!,
        title,
        summary,
        branch,
        base_sha: await versions.lastTouch(a.workspaceId, ROLES_KIND, ref),
        task_id: null,
        person_id: a.user.id,
        agent_id: a.agent?.id ?? null,
      });
      notifier?.proposalOpened(p, whoOf(a), roleConfirmers(a.workspaceId, ref));
    }
    return { saved: false as const, proposal: p, revised: Boolean(existing) };
  };
  const rolesJson = (a: Actor, scope: string) => {
    const proj = roleScope(a, scope);
    const { roles, teamRole } = library.access.rolesFor(a.workspaceId, proj?.id ?? null);
    const use = proj ? library.access.roleUse(proj.id) : library.access.roleUseInTeam(a.workspaceId);
    return {
      scope,
      project: proj ? { id: proj.id, name: proj.name } : null,
      rights: CAPS.map((c) => ({ id: c, label: capLabel[c] })),
      templates: TEMPLATES.map((r) => ({ id: r.id, label: r.label, description: r.description, can: r.can })),
      roles: roles.map((r) => ({ id: r.id, label: r.label, description: r.description, can: r.can, source: r.source, people: use.get(r.id) ?? 0 })),
      team_role: teamRole,
      you_change_directly: !a.agent && mayChangeRoles(a, scope),
      open_proposals: work
        .proposals(a.workspaceId, { kind: ROLES_KIND, ref: scope, status: ["open"] })
        .map((p) => ({ id: p.id, summary: p.summary, by: agentLabelOf(p.agent_id, p.person_id).label, link: `/id/proposals/${p.id}` })),
      history_link: `/id/versions/${ROLES_KIND}/${encodeURIComponent(scope)}`,
    };
  };
  const wantedOf = (b: Record<string, unknown>): { roles: RoleDef[]; team_role?: string } => {
    if (!Array.isArray(b.roles)) throw new WorkError(400, 'Send { "roles": [ { "id", "label", "description", "can": [...] } ], "team_role"?: "editor", "summary": "why" } with the whole list as it should read.');
    return { roles: b.roles as RoleDef[], ...(typeof b.team_role === "string" && b.team_role ? { team_role: b.team_role } : {}) };
  };
  const rolesAnswer = (r: Awaited<ReturnType<typeof changeRoles>>) =>
    r.saved ? { saved: true } : { saved: false, proposal: proposalJson(r.proposal!), revised: r.revised };
  app.get("/id/api/roles", api((a) => rolesJson(a, TEAM_ROLES_SCOPE)));
  app.post("/id/api/roles", json, api(async (a, req) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    return rolesAnswer(await changeRoles(a, TEAM_ROLES_SCOPE, wantedOf(b), String(b.summary ?? "").slice(0, 1000)));
  }));
  app.get("/id/api/projects/:id/roles", api((a, req) => rolesJson(a, project(a, String(req.params.id)).id)));
  app.post("/id/api/projects/:id/roles", json, api(async (a, req) => {
    const p = project(a, String(req.params.id));
    const b = (req.body ?? {}) as Record<string, unknown>;
    return rolesAnswer(await changeRoles(a, p.id, wantedOf(b), String(b.summary ?? "").slice(0, 1000)));
  }));

  const CAP_SHORT: Record<Cap, string> = {
    view: tr("Voir"),
    comment: tr("Commenter"),
    propose: tr("Proposer"),
    edit: tr("Modifier"),
    tasks: tr("Tâches"),
    assign: tr("Confier"),
    confirm: tr("Confirmer"),
    members: tr("Membres"),
    settings: tr("Réglages"),
  };
  const SOURCE_LABEL: Record<string, string> = { template: tr("Modèle|role"), team: tr("Équipe"), project: tr("Projet") };
  /** What a role set reads as once merged with the level below it. */
  const rolesAfter = (ws: string, scope: string, content: string): RoleDef[] => {
    // No version yet: what is saved now is the "before".
    if (!content.trim()) content = JSON.stringify(library.access.roleSet(ws, scope) ?? { roles: [] });
    let set: RoleSet | null = null;
    try {
      set = content.trim() ? cleanRoleSet(content) : null;
    } catch {
      set = null;
    }
    return scope === TEAM_ROLES_SCOPE ? mergeRoles(set, null).roles : mergeRoles(library.access.roleSet(ws, TEAM_ROLES_SCOPE), set).roles;
  };
  /** A proposal on roles, read by a person: the grid after, with what is new or changed marked. */
  const rolesPreview = (ws: string, scope: string, before: string, after: string): string => {
    const was = rolesAfter(ws, scope, before);
    const now = rolesAfter(ws, scope, after);
    const mark = (r: RoleDef) => {
      const b = was.find((x) => x.id === r.id);
      return !b ? "new" : b.can.join() !== r.can.join() || b.label !== r.label || b.description !== r.description ? "chg" : "";
    };
    const gone = was.filter((r) => !now.some((x) => x.id === r.id));
    const row = (r: RoleDef, m: string) =>
      `<tr class="${m}"><td class="n"><b>${esc(r.label)}</b>${m === "new" ? tr(" <em>nouveau</em>") : m === "chg" ? tr(" <em>modifié</em>") : m === "del" ? tr(" <em>supprimé</em>") : ""}<small>${esc(r.description)}</small></td>${CAPS.map((c) => `<td>${r.can.includes(c) ? "●" : ""}</td>`).join("")}</tr>`;
    return tr`<style>.rp{width:100%;border-collapse:collapse;font-size:13.5px}.rp th,.rp td{padding:8px 6px;text-align:center;border-bottom:1px solid var(--d-line,#e9e9e7)}.rp th{font-weight:500;font-size:12px;color:var(--d-ink-2,#73726e)}.rp .n{text-align:left}.rp .n small{display:block;color:var(--d-ink-2,#73726e);font-size:12px}.rp td{color:var(--d-accent,#d9634c)}.rp .n{color:var(--d-ink,#1f1e1c)}.rp em{font-style:normal;font-size:11px;padding:1px 6px;border-radius:9px;background:#e6f4ea;color:#1e6b34}.rp tr.chg em{background:#fff4d6;color:#8a5a00}.rp tr.del{opacity:.55}.rp tr.del em{background:#fde8ec;color:#c2255c}.rp tr.new,.rp tr.chg{background:var(--d-bg-soft,#f7f7f5)}</style><div style="overflow-x:auto"><table class="rp"><thead><tr><th class="n">Rôle</th>${CAPS.map((c) => `<th title="${esc(capLabel[c])}">${esc(CAP_SHORT[c])}</th>`).join("")}</tr></thead><tbody>${now.map((r) => row(r, mark(r))).join("")}${gone.map((r) => row(r, "del")).join("")}</tbody></table></div>`;
  };
  /** The same as a short list of plain lines, for the side panel. */
  const rolesChanges = (ws: string, scope: string, before: string, after: string): string => {
    const was = rolesAfter(ws, scope, before);
    const now = rolesAfter(ws, scope, after);
    const caps = (r: RoleDef) => r.can.map((c) => CAP_SHORT[c]).join(", ");
    const lines: string[] = [];
    for (const r of now) {
      const b = was.find((x) => x.id === r.id);
      if (!b) lines.push(tr`<li class="add">Nouveau rôle <b>${esc(r.label)}</b> : ${esc(caps(r))}</li>`);
      else {
        const plus = r.can.filter((c) => !b.can.includes(c)).map((c) => CAP_SHORT[c]);
        const minus = b.can.filter((c) => !r.can.includes(c)).map((c) => CAP_SHORT[c]);
        if (b.label !== r.label) lines.push(tr`<li>« ${esc(b.label)} » devient <b>${esc(r.label)}</b></li>`);
        if (plus.length) lines.push(tr`<li class="add"><b>${esc(r.label)}</b> peut aussi : ${esc(plus.join(", "))}</li>`);
        if (minus.length) lines.push(tr`<li class="del"><b>${esc(r.label)}</b> ne peut plus : ${esc(minus.join(", "))}</li>`);
        if (b.description !== r.description && b.label === r.label && !plus.length && !minus.length) lines.push(tr`<li><b>${esc(r.label)}</b> : nouvelle description</li>`);
      }
    }
    for (const r of was) if (!now.some((x) => x.id === r.id)) lines.push(tr`<li class="del">Rôle <b>${esc(r.label)}</b> supprimé</li>`);
    return lines.length
      ? `<style>.rc{list-style:none;margin:0;padding:0;display:grid;gap:6px;font-size:14px}.rc li{padding:7px 10px;border-radius:6px;background:var(--d-bg-soft,#f1f1ef)}.rc li.add{background:#e6f4ea}.rc li.del{background:#fde8ec}</style><ul class="rc">${lines.join("")}</ul>`
      : tr`<p class="vw-muted">Aucun changement.</p>`;
  };
  /** The roles as a grid of rights, like the permission tables of Notion or Figma. */
  const rolesBody = (a: Actor, proj: Folder | null, req: Request, notes: { ok?: string; error?: string; proposal?: Proposal } = {}) => {
    const scope = proj?.id ?? TEAM_ROLES_SCOPE;
    const data = rolesJson(a, scope);
    const direct = data.you_change_directly;
    const canPropose = !direct && has(a, proj, "propose") && !a.agent;
    const edit = direct || canPropose;
    const action = proj ? `/id/projects/${esc(proj.id)}/roles${q(req)}` : `/id/roles${q(req)}`;
    const dis = edit ? "" : " disabled";
    const head = tr`<tr><th class="rl-name">Rôle</th>${CAPS.map((c) => `<th title="${esc(capLabel[c])}"><span>${esc(CAP_SHORT[c])}</span></th>`).join("")}<th class="rl-n" title="Personnes qui ont ce rôle">Pers.</th>${edit ? "<th></th>" : ""}</tr>`;
    const row = (r: (typeof data.roles)[number], i: number) => {
      const lead = r.id === LEAD;
      const boxes = CAPS.map(
        (c) =>
          `<td><input type="checkbox" name="can_${i}" value="${c}"${r.can.includes(c) ? " checked" : ""}${lead || c === "view" || !edit ? " disabled" : ""} aria-label="${esc(r.label)} : ${esc(capLabel[c])}"></td>`,
      ).join("");
      const drop = edit ? `<td>${lead || r.people ? `<span class="rl-lock" title="${lead ? tr("Toujours là") : tr("Donné à des personnes : change d'abord leur rôle")}">—</span>` : tr`<button class="rl-x" name="drop" value="${esc(r.id)}" title="Supprimer ce rôle" aria-label="Supprimer ${esc(r.label)}">×</button>`}</td>` : "";
      return tr`<tr><td class="rl-name"><input type="hidden" name="id_${i}" value="${esc(r.id)}"><input class="rl-label" name="label_${i}" value="${esc(r.label)}" maxlength="40" aria-label="Nom du rôle"${dis}><input class="rl-desc" name="desc_${i}" value="${esc(r.description)}" maxlength="200" placeholder="À quoi sert ce rôle" aria-label="Description"${dis}><small>${esc(SOURCE_LABEL[r.source ?? "template"] ?? "")}${lead ? tr(" · a tous les droits") : ""}</small></td>${boxes}<td class="rl-n">${r.people || ""}</td>${drop}</tr>`;
    };
    const n = data.roles.length;
    const addRow = edit
      ? tr`<tr class="rl-new"><td class="rl-name"><input class="rl-label" name="label_new" maxlength="40" placeholder="Nouveau rôle, ex. Monteur" aria-label="Nom du nouveau rôle"><input class="rl-desc" name="desc_new" maxlength="200" placeholder="À quoi il sert" aria-label="Description du nouveau rôle"></td>${CAPS.map((c) => tr`<td><input type="checkbox" name="can_new" value="${c}"${c === "view" ? " checked disabled" : ""} aria-label="Nouveau rôle : ${esc(capLabel[c])}"></td>`).join("")}<td></td><td></td></tr>`
      : "";
    const teamSel = `<label class="rl-team">${proj ? tr("Dans ce projet, quand il est ouvert à toute l'équipe, chaque membre est") : tr("Dans un projet ouvert à toute l'équipe, chaque membre est")} <select name="team_role"${dis}>${data.roles
      .filter((r) => r.id !== LEAD)
      .map((r) => `<option value="${esc(r.id)}"${r.id === data.team_role ? " selected" : ""}>${esc(r.label)}</option>`)
      .join("")}</select></label>`;
    const pending = data.open_proposals.length
      ? tr`<h3>En attente de confirmation</h3><ul class="rl-props">${data.open_proposals.map((p) => `<li><a class="link" href="${esc(p.link)}${q(req)}">${esc(p.summary || tr("Changement des rôles"))}</a> · ${esc(shownName(p.by))}</li>`).join("")}</ul>`
      : "";
    const say = notes.error
      ? `<div class="rl-bad">${esc(notes.error)}</div>`
      : notes.proposal
        ? tr`<div class="rl-ok">Proposition envoyée. Un responsable la confirme : <a class="link" href="/id/proposals/${esc(notes.proposal.id)}${q(req)}">voir la proposition</a>.</div>`
        : notes.ok
          ? `<div class="rl-ok">${esc(notes.ok)}</div>`
          : "";
    const intro = proj
      ? tr`Les rôles de ce projet. Ils partent des rôles de l'équipe : tu peux en changer, en supprimer ou en ajouter, ici seulement.`
      : tr`Les rôles de l'équipe, que chaque projet reprend et peut changer. Cinq modèles sont fournis : change-les, supprime-les ou ajoute les tiens.`;
    const who = direct
      ? ""
      : canPropose
        ? tr`<p class="small rl-note">Tes changements partent en proposition : un responsable les confirme.</p>`
        : tr`<p class="small rl-note">Seuls les responsables changent les rôles.</p>`;
    const foot = edit
      ? tr`<div class="rl-actions"><button class="btn primary inline">${direct ? tr("Enregistrer") : tr("Proposer")}</button>${direct && proj && library.access.roleSet(a.workspaceId, proj.id) ? tr`<button class="btn inline" name="reset" value="1">Reprendre les rôles de l'équipe</button>` : ""}<a class="link" href="${esc(data.history_link)}${q(req)}">Historique</a></div>`
      : tr`<p><a class="link" href="${esc(data.history_link)}${q(req)}">Historique</a></p>`;
    const style = `<style>
.rl{max-width:980px}
.rl .rl-wrap{overflow-x:auto;border:1px solid var(--d-line,#e9e9e7);border-radius:var(--d-radius,8px)}
.rl table{border-collapse:collapse;width:100%;font-size:13.5px;margin:0}
.rl th,.rl td{padding:8px 6px;text-align:center;border-bottom:1px solid var(--d-line,#e9e9e7);vertical-align:middle}
.rl tr:last-child td{border-bottom:0}
.rl th{font-weight:500;color:var(--d-ink-2,#73726e);font-size:12px;white-space:nowrap;background:var(--d-bg-soft,#f7f7f5)}
.rl .rl-name{text-align:left;min-width:min(320px,46vw);position:sticky;left:0;background:var(--d-bg,#fff);z-index:1}
.rl th.rl-name{background:var(--d-bg-soft,#f7f7f5)}
.rl .rl-name input{display:block;width:100%;margin:0;border:1px solid transparent;background:transparent;box-shadow:none;padding:3px 6px;height:auto;min-height:0;border-radius:var(--d-radius-sm,4px)}
.rl .rl-name input:hover:not(:disabled),.rl .rl-name input:focus{border-color:var(--d-line-strong,#dcdbd7);background:var(--d-bg,#fff)}
.rl .rl-label{font-weight:500;font-size:14px;color:var(--d-ink,#1f1e1c)}
.rl .rl-desc{font-size:12.5px;color:var(--d-ink-2,#73726e)}
.rl .rl-name small{display:block;padding:2px 6px 0;font-size:11.5px;color:var(--d-ink-3,#a6a5a1)}
.rl input[type=checkbox]{width:16px;height:16px;margin:0;accent-color:var(--d-accent,#d9634c);cursor:pointer}
.rl input[type=checkbox]:disabled{cursor:default}
.rl .rl-n{color:var(--d-ink-3,#a6a5a1);font-size:12.5px}
.rl .rl-x{border:0;background:none;font-size:17px;line-height:1;color:var(--d-ink-3,#a6a5a1);padding:2px 6px;width:auto;margin:0;cursor:pointer;border-radius:var(--d-radius-sm,4px)}
.rl .rl-x:hover{background:var(--d-hover,rgba(55,53,47,.06));color:#c2255c}
.rl .rl-lock{color:var(--d-line-strong,#dcdbd7)}
.rl tr.rl-new td{background:var(--d-bg-soft,#f7f7f5)}
.rl tr.rl-new .rl-name{background:var(--d-bg-soft,#f7f7f5)}
.rl .rl-team{display:block;margin:16px 0 0;font-size:14px;color:var(--d-ink-2,#73726e)}
.rl .rl-team select{display:inline-block;width:auto;margin:0 0 0 6px;height:32px;padding:0 26px 0 8px}
.rl .rl-actions{display:flex;align-items:center;gap:12px;margin:18px 0 0}
.rl .rl-actions .btn{margin:0}
.rl .rl-ok,.rl .rl-bad{font-size:14px;padding:8px 12px;border-radius:var(--d-radius,6px);background:var(--d-bg-soft,#f1f1ef);margin:0 0 14px}
.rl .rl-bad{color:#c2255c}
.rl .rl-note{text-align:left;margin:10px 0 0}
.rl h3{font:500 13px/1 var(--d-font);color:var(--d-ink-2,#73726e);margin:26px 0 8px}
.rl .rl-props{list-style:none;margin:0;padding:0;font-size:14px}.rl .rl-props li{padding:4px 0}
.rl .rl-legend{font-size:12.5px;color:var(--d-ink-2,#73726e);margin:14px 0 0;display:grid;grid-template-columns:auto 1fr;gap:2px 12px}
.rl .rl-legend dt{color:var(--d-ink,#1f1e1c)}.rl .rl-legend dd{margin:0}
</style>`;
    const legend = tr`<details><summary class="small" style="cursor:pointer;margin-top:18px;text-align:left">Ce que veut dire chaque colonne</summary><dl class="rl-legend">${CAPS.map((c) => `<dt>${esc(CAP_SHORT[c])}</dt><dd>${esc(capLabel[c])}</dd>`).join("")}</dl><p class="small" style="text-align:left">Un agent a toujours le rôle de sa personne. Il peut proposer de nouveaux rôles ; un responsable confirme.</p></details>`;
    const top = proj ? projectHeader(a, proj, "members", req) : tr`<p class="crumbs"><a href="/id/team${q(req)}">Équipe</a> /</p><h1>Rôles de l'équipe</h1>`;
    const sub = proj ? tr`<h2 style="margin:0 0 4px">Rôles</h2>` : "";
    return `${top}${style}<form class="rl" method="post" action="${action}">${say}${sub}<p class="lead" style="margin-top:0">${esc(intro)}</p>
<input type="hidden" name="n" value="${n}"><div class="rl-wrap"><table><thead>${head}</thead><tbody>${data.roles.map(row).join("")}${addRow}</tbody></table></div>
${teamSel}${who}${foot}${legend}${pending}</form>`;
  };
  /** Reads the grid back: the whole list as it should read. */
  const wantedFromForm = (a: Actor, scope: string, body: Record<string, unknown>): { roles: RoleDef[]; team_role?: string } => {
    const list = (v: unknown) => (Array.isArray(v) ? v.map(String) : v === undefined ? [] : [String(v)]);
    const current = library.access.rolesFor(a.workspaceId, scope === TEAM_ROLES_SCOPE ? null : scope).roles;
    const n = Math.min(Number(body.n ?? 0) || 0, 60);
    const drop = String(body.drop ?? "");
    const roles: RoleDef[] = [];
    for (let i = 0; i < n; i++) {
      const id = String(body[`id_${i}`] ?? "");
      if (!id || id === drop) continue;
      const was = current.find((r) => r.id === id);
      const can = id === LEAD ? [...CAPS] : (["view", ...list(body[`can_${i}`])] as Cap[]);
      roles.push({ id, label: String(body[`label_${i}`] ?? was?.label ?? id), description: String(body[`desc_${i}`] ?? was?.description ?? ""), can });
    }
    const label = String(body.label_new ?? "").trim();
    if (label) {
      const id = roleIdFrom(label, new Set([...roles.map((r) => r.id), ...current.map((r) => r.id)]));
      roles.push({ id, label, description: String(body.desc_new ?? ""), can: ["view", ...list(body.can_new)] as Cap[] });
    }
    const team_role = typeof body.team_role === "string" && body.team_role !== drop ? body.team_role : undefined;
    return { roles, ...(team_role ? { team_role } : {}) };
  };
  const rolesPost = async (a: Actor, proj: Folder | null, req: Request) => {
    const scope = proj?.id ?? TEAM_ROLES_SCOPE;
    const body = (req.body ?? {}) as Record<string, unknown>;
    try {
      if (body.reset === "1" && proj) {
        if (!mayChangeRoles(a, scope)) throw new WorkError(403, tr("Seuls les responsables changent les rôles."));
        await saveRoles(a, scope, { roles: [] }, proj);
        return rolesBody(a, proj, req, { ok: tr("Le projet reprend les rôles de l'équipe.") });
      }
      const r = await changeRoles(a, scope, wantedFromForm(a, scope, body), body.drop ? tr`Supprimer le rôle « ${String(body.drop)} »` : tr("Changement des rôles"));
      return r.saved ? rolesBody(a, proj, req, { ok: tr("Rôles enregistrés.") }) : rolesBody(a, proj, req, { proposal: r.proposal! });
    } catch (error) {
      if (error instanceof WorkError && error.status < 500 && error.status !== 404) return rolesBody(a, proj, req, { error: error.message });
      throw error;
    }
  };
  app.get("/id/projects/:id/roles", html((a, req) => {
    const p = project(a, String(req.params.id));
    return page({ title: tr`${p.name} · Rôles`, user: a.user, up: `/id/projects/${p.id}/members${q(req)}`, full: true, embed: embedded(req), body: rolesBody(a, p, req) });
  }));
  app.post("/id/projects/:id/roles", form, sameOrigin, html(async (a, req) => {
    const p = project(a, String(req.params.id));
    return page({ title: tr`${p.name} · Rôles`, user: a.user, up: `/id/projects/${p.id}/members${q(req)}`, full: true, embed: embedded(req), body: await rolesPost(a, p, req) });
  }));
  app.get("/id/roles", html((a, req) => {
    roleScope(a, TEAM_ROLES_SCOPE);
    return page({ title: tr("Rôles de l'équipe"), user: a.user, up: `/id/team${q(req)}`, full: true, embed: embedded(req), body: rolesBody(a, null, req) });
  }));
  app.post("/id/roles", form, sameOrigin, html(async (a, req) => {
    roleScope(a, TEAM_ROLES_SCOPE);
    return page({ title: tr("Rôles de l'équipe"), user: a.user, up: `/id/team${q(req)}`, full: true, embed: embedded(req), body: await rolesPost(a, null, req) });
  }));

  app.get("/id/projects/:id/rules", html((a, req) => {
    const p = project(a, String(req.params.id));
    const r = work.rules(p.id);
    const lead = isLead(a, p);
    const opt = (name: string, value: string, label: string, help: string, on: boolean) =>
      `<label class="row" style="margin:0;cursor:pointer"><input type="radio" name="${name}" value="${value}" ${on ? "checked" : ""} ${lead ? "" : "disabled"}><div>${esc(label)}<small>${esc(help)}</small></div></label>`;
    return page({
      title: tr`${p.name} · Règles`,
      user: a.user,
      up: `/id/projects/${p.id}${q(req)}`,
      full: true,
      embed: embedded(req),
      body: tr`${projectHeader(a, p, "rules", req)}<form method="post" action="/id/projects/${esc(p.id)}/rules${q(req)}" style="max-width:620px">
<h2 style="margin-top:0">Les agents</h2>
${opt("agents", "ask", tr("Demandent avant chaque changement"), tr("Une question dans le chat. Un « oui » suffit."), r.agents === "ask")}
${opt("agents", "small", tr("Publient seuls les petits changements qu'on leur demande"), `${tr("Un mot, un prix, une image. Dire « annule » remet la page comme avant.")}${r.publish === "proposal" ? ` ${tr("Sans effet tant que les personnes passent aussi par une proposition.")}` : ""}`, r.agents === "small")}
<h2>Les personnes</h2>
${opt("publish", "direct", tr("Publient directement"), tr("Pour une petite équipe. Chaque changement reste dans l'historique."), r.publish === "direct")}
${opt("publish", "proposal", tr("Passent aussi par une proposition"), tr("Pour un projet client ou open source : rien ne change sans confirmation."), r.publish === "proposal")}
<h2>Qui confirme</h2>
${opt("confirm", "members", tr("Les éditeurs et les responsables"), tr("Toute personne qui peut modifier le projet. Jamais l'agent lui-même."), r.confirm === "members")}
${opt("confirm", "leads", tr("Les responsables seulement"), tr("Propriétaire, admins, la personne qui a créé le projet et les responsables nommés dans Membres."), r.confirm === "leads")}
${lead ? tr`<div class="actions"><button class="btn primary inline">Enregistrer</button></div>` : tr`<p class="lead">Seuls les responsables du projet peuvent changer ces règles.</p>`}</form>`,
    });
  }));
  app.post("/id/projects/:id/rules", form, sameOrigin, html((a, req, res) => {
    const p = project(a, String(req.params.id));
    if (!isLead(a, p)) throw new WorkError(403, tr("Seuls les responsables du projet peuvent changer ces règles."));
    work.setRules(p.id, { publish: req.body.publish, confirm: req.body.confirm, agents: req.body.agents });
    res.redirect(`/id/projects/${p.id}/rules${q(req)}`);
  }));

  app.get("/id/tasks/:id", html((a, req) => {
    const t = taskIn(a, String(req.params.id));
    const p = project(a, t.project_id);
    const waits = work.waitingOn(t);
    const mine = t.holder === a.user.id;
    const post = (action: string, inner: string) => `<form method="post" action="/id/tasks/${esc(t.id)}/${action}${q(req)}">${inner}</form>`;
    const works = mayWorkOn(a, t, p);
    const editor = has(a, p, "assign");
    const canTake = works && t.status !== "done" && !t.holder && !waits.length && (!t.assignee || t.assignee === a.user.id);
    const status = `<div class="seg st">${TASK_STATUSES.map((st) =>
      st === t.status ? `<span class="on">${esc(taskStatusLabel[st])}</span>` : !works ? `<span>${esc(taskStatusLabel[st])}</span>` : post("status", `<input type="hidden" name="status" value="${st}"><button>${esc(taskStatusLabel[st])}</button>`),
    ).join("")}</div>`;
    const assign = editor
      ? post("assign", tr`<select name="assignee" onchange="this.form.submit()">${assigneeOptions(a.workspaceId, t.assignee, p.id)}</select><noscript><button class="btn sm">Changer</button></noscript>`)
      : `<span>${esc(shownName(t.assignee_name ?? "") || tr("Tout le projet"))}</span>`;
    const holder = t.holder
      ? `${whoAvatar(t.holder, t.holder_name ?? "")}<span>${esc(shownName(t.holder_name ?? ""))}</span>${mine || a.role === "owner" || a.role === "admin" ? post("release", tr`<button class="btn sm">Libérer</button>`) : ""}`
      : tr`<span class="vw-muted" style="margin:0">Personne pour l'instant</span>${canTake ? post("claim", tr`<button class="btn sm">Prendre</button>`) : ""}`;
    const props = work.proposals(a.workspaceId, {}).filter((x) => x.task_id === t.id).filter(proposalReader(a));
    const events = work
      .events(t.id)
      .reverse()
      .map((e) => {
        const text =
          e.kind === "created" ? tr("a créé la tâche") : e.kind === "claimed" ? tr("a pris la tâche") : e.kind === "released" ? tr("a libéré la tâche") : e.kind === "assigned" ? tr`a confié la tâche ${e.detail}` : e.kind === "freed" ? "" : e.kind === "status" ? tr`a passé la tâche à ${e.detail}` : "";
        return `<li><div class="sub">${e.who === "system" ? `<span class="who-pill"><b>Dada</b></span>` : whoPill(e.who_name, e.who.startsWith("agt_"), e.who)}<span>${esc(when(e.at))}</span></div><div>${esc(text || e.detail)}</div></li>`;
      })
      .join("");
    const board = `/id/projects/${esc(p.id)}${q(req)}`;
    return page({
      title: t.title,
      user: a.user,
      up: board,
      embed: embedded(req),
      body: tr`<p class="crumbs"><a href="/id/projects${q(req)}">Projets</a> / <a href="${board}">${esc(p.name)}</a> /</p>
<h1>${esc(t.title)}</h1>${t.body ? `<p>${esc(t.body)}</p>` : ""}
<dl class="props"><dt>Statut</dt><dd>${status}</dd><dt>Pour</dt><dd>${t.assignee ? whoAvatar(t.assignee, t.assignee_name ?? "") : ""}${assign}</dd><dt>En cours par</dt><dd>${holder}</dd>${
        waits.length ? tr`<dt>Attend</dt><dd>${waits.map((w) => `<a class="link" href="/id/tasks/${esc(w.id)}${q(req)}">${esc(w.title)}</a>`).join(", ")}</dd>` : ""
      }<dt>Créée par</dt><dd>${esc(shownName(t.created_by_name))} · ${esc(when(t.created_at))}</dd></dl>
${props.length ? tr`<h2>Propositions</h2><table>${props.map((x) => proposalRow(x, req)).join("")}</table>` : ""}
<h2>Fil</h2>${has(a, p, "comment") ? tr`<form method="post" action="/id/tasks/${esc(t.id)}/note${q(req)}" class="inline-form"><div><input type="text" name="text" placeholder="Écrire une note pour l'équipe et les agents" required></div><div class="shrink"><button class="btn inline">Envoyer</button></div></form>` : ""}
<ul class="tl" style="margin-top:18px">${events}</ul>`,
    });
  }));
  app.post("/id/tasks/:id/:action", form, sameOrigin, html((a, req, res) => {
    const t = taskIn(a, String(req.params.id));
    const me = who(a);
    const action = String(req.params.action);
    const proj = project(a, t.project_id);
    if (action === "note") mustBe(a, proj, "comment");
    else if (action === "assign") mustBe(a, proj, "assign");
    else if (!mayWorkOn(a, t, proj)) throw new WorkError(403, NOT_ALLOWED("tasks"));
    if (action === "claim") work.claim(t.id, me);
    else if (action === "release") work.release(t.id, me, a.role === "owner" || a.role === "admin");
    else if (action === "status") told.status(t, work.setStatus(t.id, String(req.body.status ?? "") as TaskStatus, me), a);
    else if (action === "note") work.note(t.id, me, String(req.body.text ?? ""));
    else if (action === "assign") told.assigned(t, work.assign(t.id, assigneeOf(a.workspaceId, req.body.assignee, t.project_id), me), a);
    else throw new WorkError(404, "Action inconnue.");
    res.redirect(`/id/tasks/${t.id}${q(req)}`);
  }));

  /** What a proposal looks like for review: the published (or base) text, the proposed one, and the review of the two. */
  const reviewFor = async (a: Actor, p: Proposal, buttons = true) => {
    const proposed = (await versions.readAt(a.workspaceId, p.kind, p.ref, p.file, p.status === "pushed" && p.pushed_sha ? p.pushed_sha : p.branch)) ?? "";
    const before = (await versions.readAt(a.workspaceId, p.kind, p.ref, p.file, "main")) ?? "";
    const base = p.status === "pushed" && p.base_sha ? ((await versions.readAt(a.workspaceId, p.kind, p.ref, p.file, p.base_sha)) ?? "") : before;
    const left = p.status === "pushed" ? base : before;
    return { proposed, left, rv: p.kind === ROLES_KIND ? null : reviewOf(p.kind, left, proposed, buttons, (h) => previewable(a, p.kind, p.ref, h)) };
  };

  /**
   * A person's decision, change by change: keeps some changes and drops others (the proposal's branch then
   * holds only what was kept, so the agent publishes exactly that), and records the notes for the agent.
   * Returns the decision that stands: nothing kept means the proposal goes back to the agent (refused).
   */
  const prepareDecision = async (a: Actor, p: Proposal, action: "confirm" | "refuse", input: { picks: Record<string, string>; notes: Record<string, string>; note: string }): Promise<"confirm" | "refuse"> => {
    const { rv } = await reviewFor(a, p);
    const changes = rv?.changes ?? [];
    const pickOf = (key: string): Pick => {
      const v = input.picks[key];
      return rv?.partial && (v === "fb" || v === "no") ? v : action === "refuse" ? "no" : "ok";
    };
    const rows = changes.map((c) => ({ key: c.key, n: c.n, label: c.label, pick: pickOf(c.key), ...(input.notes[c.key]?.trim() ? { note: input.notes[c.key]!.trim().slice(0, 1000) } : {}) }));
    const kept = rows.filter((r) => r.pick === "ok").length;
    const note = input.note.trim().slice(0, 2000);
    if (rv?.partial && action === "confirm" && kept < rows.length) {
      if (!kept) action = "refuse";
      else {
        // The branch now holds only the kept changes, signed by the person who chose them.
        await versions.propose({
          workspaceId: a.workspaceId,
          kind: p.kind,
          ref: p.ref,
          file: p.file,
          title: tr`${p.title} · ${kept} changement${kept > 1 ? "s" : ""} sur ${rows.length} gardé${kept > 1 ? "s" : ""}`,
          content: rv.merge(new Set(rows.filter((r) => r.pick === "ok").map((r) => r.key))),
          person: a.user,
          agent: null,
          branch: p.branch,
          extraTrailers: [`Proposal: ${p.id}`, `Kept: ${kept}/${rows.length}`],
        });
      }
    }
    const touched = rows.some((r) => r.pick !== "ok" || r.note) || note;
    if (touched || action === "refuse") work.setReview(p.id, { changes: rows.map((r) => (action === "refuse" && r.pick === "ok" ? { ...r, pick: "no" as const } : r)), ...(note ? { note } : {}), kept: action === "refuse" ? 0 : kept, total: rows.length });
    return action;
  };
  const decisionInput = (b: Record<string, unknown>) => {
    const picks: Record<string, string> = {};
    const notes: Record<string, string> = {};
    if (b.picks && typeof b.picks === "object") Object.assign(picks, b.picks);
    if (b.notes && typeof b.notes === "object") for (const [k, v] of Object.entries(b.notes as Record<string, unknown>)) notes[k] = String(v ?? "");
    for (const [k, v] of Object.entries(b)) {
      if (k.startsWith("pick:")) picks[k.slice(5)] = String(v);
      if (k.startsWith("note:")) notes[k.slice(5)] = String(v);
    }
    return { picks, notes, note: typeof b.note === "string" ? b.note : "" };
  };

  app.get("/id/proposals/:id", html(async (a, req) => {
    const p = proposalIn(a, String(req.params.id));
    const by = agentLabelOf(p.agent_id, p.person_id);
    const person = store.userById(p.person_id);
    const agent = p.agent_id ? store.agentById(p.agent_id) : null;
    const author: Who = agent ? { key: agent.id, name: agent.name, owner: person?.name ?? "?" } : { key: person?.email ?? p.person_id, name: person?.name ?? "?", owner: null };
    const { rv, ...raw } = await reviewFor(a, p, !peeking(req));
    // Only shown from here on: living pages get their data.
    const [proposed, left] = [raw.proposed && previewable(a, p.kind, p.ref, raw.proposed), raw.left && previewable(a, p.kind, p.ref, raw.left)];
    if (peeking(req)) {
      // Refused: its draft is gone, so show the version in place. Otherwise the changes marked in the work;
      // a page that is decided, or whose change is mostly pictures, shows as it looks.
      const gone = p.status === "refused" && !proposed;
      const marked = !gone && rv && rv.changes.length > 0 && (p.kind !== "page" || (p.status === "open" && !rv.visual));
      const inner =
        p.kind === ROLES_KIND
          ? rolesPreview(a.workspaceId, p.ref, left, gone ? left : proposed)
          : marked
            ? rv.body
            : previewOf(p.kind, gone ? left : proposed, tr("Aperçu"));
      return peekPage(p.title, p.kind, inner, gone ? tr("Proposition refusée. Voici la version en place.") : "");
    }
    const moved = p.status === "open" && (await versions.lastTouch(a.workspaceId, p.kind, p.ref)) !== p.base_sha;
    const why = canConfirm(a, p);
    const decider = p.decided_by ? store.userById(p.decided_by) : null;
    const item = library.itemByRef(a.workspaceId, p.kind as never, p.ref);
    const proj = p.project_id ? library.folder(p.project_id) : null;
    const rules = proj ? work.rules(proj.id) : null;
    const isPage = p.kind === "page";
    const views = ["changes", "before", "after", "both"];
    // A page whose change is mostly pictures opens on the two pages side by side.
    const view = views.includes(String(req.query.view)) ? String(req.query.view) : rv?.visual ? "both" : "changes";
    // embed goes last: the app strips "?embed=1" or "&embed=1" from the address, and must not glue the rest to the id.
    const link = (v: string) => `/id/proposals/${esc(p.id)}?${new URLSearchParams({ view: v, ...(embedded(req) ? { embed: "1" } : {}) }).toString()}`;
    const open = p.status === "open";
    const deciding = open && !why;
    const changes = rv?.changes ?? [];
    const picking = Boolean(deciding && rv?.partial);
    const record = reviewOfProposal(p);
    const recorded = new Map((record?.changes ?? []).map((c) => [c.key, c]));
    const isSkill = p.kind === SKILL_KIND;

    // The work, with each change marked and numbered (or as it was, or as it would be).
    const canvas =
      p.kind === ROLES_KIND
        ? `<div class="pane" style="padding:28px">${view === "before" ? rolesPreview(a.workspaceId, p.ref, left, left) : rolesPreview(a.workspaceId, p.ref, left, view === "after" ? proposed : proposed)}</div>`
        : view === "both"
          ? tr`<div class="pane${isPage ? " rv-wide" : ""}"><span>Avant</span>${previewOf(p.kind, left, tr("Avant"))}</div><div class="pane${isPage ? " rv-wide" : ""}"><span>Proposition</span>${previewOf(p.kind, proposed, tr("Proposition"))}</div>${isPage ? WIDE_SCRIPT : ""}`
          : view === "before"
            ? `<div class="pane">${previewOf(p.kind, left, tr("Avant"))}</div>`
            : view === "after"
              ? `<div class="pane">${previewOf(p.kind, proposed, tr("Proposition"))}</div>`
              : changes.length
                ? `<div class="pane rv-pane${picking ? " picking" : ""}">${rv!.body}</div>`
                : `<div class="pane">${previewOf(p.kind, proposed, tr("Proposition"))}</div>`;

    // Top bar: who, where we are, how to look, and the decision.
    const seg = `<nav class="seg">${views.map((v) => `<a class="${view === v ? "on" : ""}" href="${link(v)}">${{ changes: tr("Changements"), before: tr("Avant"), after: tr("Après"), both: tr("Côte à côte") }[v]}</a>`).join("")}</nav>`;
    const confirmLabel = picking ? tr`Confirmer ${changes.length} sur ${changes.length}` : tr("Confirmer");
    const buttons = deciding
      ? tr`<button class="btn" form="rvf" formaction="/id/proposals/${esc(p.id)}/refuse${q(req)}">Refuser</button><button class="btn primary" form="rvf" data-confirm>${icons.check}<span>${confirmLabel}</span></button>`
      : "";

    // Side panel: what the agent did, the changes one per line, the decision.
    const statusChip = open ? "" : `<span class="status${p.status === "refused" ? "" : " good"}">${esc(record && p.status !== "refused" && record.kept < record.total ? tr`${proposalStatusLabel[p.status]} · ${record.kept} sur ${record.total} gardés` : proposalStatusLabel[p.status])}</span>`;
    // The picks live in hidden radios; the buttons on each change (or in the page) set them.
    const radios = picking
      ? `<div class="rv-picks" hidden>${changes
          .map((c) => `<span class="rv-tri" data-n="${c.n}">${(["ok", "fb", "no"] as const).map((v) => `<input type="radio" form="rvf" name="pick:${esc(c.key)}" value="${v}" id="pk-${c.n}-${v}"${v === "ok" ? " checked" : ""}>`).join("")}</span>`)
          .join("")}</div>`
      : "";
    // One text box: the general note, or the comment on the change being commented (hidden fields hold them all).
    const noteFields = deciding
      ? `<input type="hidden" form="rvf" name="note" data-note="0" data-label="">${picking ? changes.map((c) => `<input type="hidden" form="rvf" name="note:${esc(c.key)}" data-note="${c.n}" data-label="${esc(isPage ? c.label : c.group || c.label)}">`).join("") : ""}`
      : "";
    // After the decision: what was not kept, and what was said.
    const decidedList = record
      ? (() => {
          const items = changes
            .map((c) => ({ c, r: recorded.get(c.key) }))
            .filter((x) => x.r && (x.r.pick !== "ok" || x.r.note))
            .map(({ c, r }) => `<li><b>${r!.pick === "no" ? tr("Rejeté") : r!.pick === "fb" ? tr("Commentaire") : tr("Gardé")}</b> · ${c.html ? `<span>${c.html}</span>` : esc(c.label)}${r!.note ? tr` <em class="rv-said">« ${esc(r!.note)} »</em>` : ""}</li>`);
          return items.length ? `<ul class="rv-dec">${items.join("")}</ul>` : "";
        })()
      : "";
    const send = deciding
      ? `<div class="rv-send">${picking ? `<p class="rv-recap" data-total="${changes.length}"></p>` : ""}<textarea form="rvf" name="note" rows="1" placeholder="${tr("Note pour l'agent (facultatif)")}"></textarea></div>`
      : record?.note
        ? tr`<p class="rv-said">Note à l'agent : « ${esc(record.note)} »</p>`
        : "";
    // Who can confirm: anyone in the team, or only the leads, as the project's rules say.
    const leadsOnly = isSkill || p.kind === ROLES_KIND || rules?.confirm === "leads";
    const confirmers = store
      .members(a.workspaceId)
      .filter((m) => m.status === "active")
      .filter((m) => {
        if (!proj) return !leadsOnly || m.role === "owner" || m.role === "admin";
        const caps = library.capsAt({ userId: m.id, workspaceId: a.workspaceId, role: m.role }, proj.id);
        return leadsOnly ? caps.has("settings") : caps.has("confirm");
      });
    const people = open
      ? `<div class="rv-who"><span>${(() => {
          const me = confirmers.some((m) => m.id === a.user.id);
          const n = confirmers.length;
          const others = n - 1;
          if (me) return n === 1 ? tr("Tu peux confirmer.") : tr`Tu peux confirmer, comme ${others} autre${others > 1 ? "s" : ""} personne${others > 1 ? "s" : ""}. Une seule suffit.`;
          return n === 1 ? tr`${esc(confirmers[0]!.name)} peut confirmer.` : tr`${n} personnes peuvent confirmer. Une seule suffit.`;
        })()}</span></div>`
      : decider
        ? `<div class="rv-who">${avatar({ key: decider.email, name: decider.name, owner: null }, 20)}<span><b>${esc(decider.name)}</b> ${p.status === "refused" ? tr("a refusé") : p.direct ? tr("l'a demandé") : tr("a confirmé")}${p.decided_at ? ` · ${esc(when(p.decided_at))}` : ""}</span></div>`
        : "";
    // A yes or a no written in the agent's chat: the words the agent passed on.
    const said = p.direct && p.asked ? tr`<p class="rv-said">${esc(decider?.name ?? "?")} l'a demandé dans le chat : « ${esc(p.asked)} »</p>` : !open && p.said ? tr`<p class="rv-said">Réponse de ${esc(decider?.name ?? "?")} dans le chat : « ${esc(p.said)} »</p>` : "";
    const events = [
      tr`<li>${whoLine(author)} propose · ${esc(when(p.created_at))}</li>`,
      p.updated_at !== p.created_at && open ? tr`<li>Mise à jour · ${esc(when(p.updated_at))}</li>` : "",
      p.status === "pushed" ? tr`<li>Publiée par ${whoLine(author)}</li>` : "",
    ].join("");
    const upUrl =
      p.kind === ROLES_KIND
        ? p.ref === TEAM_ROLES_SCOPE
          ? `/id/roles${q(req)}`
          : `/id/projects/${p.ref}/roles${q(req)}`
        : isSkill
        ? p.ref === TEAM_SCOPE
          ? `/id/settings/skills${q(req)}`
          : `/id/projects/${p.ref}/skills${q(req)}`
        : p.project_id
          ? `/id/projects/${p.project_id}/proposals${q(req)}`
          : `/id/versions/${p.kind}/${encodeURIComponent(p.ref)}${q(req)}`;
    return page({
      // The app cuts its own title at the first " · ": keep the whole name ("Skill — équipe").
      title: p.title.replace(/ · /g, " — "),
      user: a.user,
      up: upUrl,
      viewer: true,
      embed: embedded(req),
      // Inside the app, its top bar already has the back arrow and the title: no second one here.
      // The summary gets its own line, in full, so it can be read.
      body: `<section class="vw-stage rv"><div class="vw-bar rv-bar">${embedded(req) ? "" : tr`<a class="rv-back" href="${upUrl}" title="Retour">←</a><span class="ttl">${esc(p.title)}</span>`}<span class="rv-by">${avatar(author, 22)}<span>${esc(author.name)}</span></span>${statusChip}<span class="sp"></span>${seg}${p.summary ? `<p class="rv-sumtop">${esc(p.summary)}</p>` : ""}</div>
<div class="vw-canvas rv-canvas">${radios}${moved ? tr`<p class="warn rv-warn">La version publiée a changé depuis cette proposition. Compare bien avant de confirmer.</p>` : ""}
<div class="rv-panes">${canvas}</div>
${p.kind === ROLES_KIND || decidedList || said || (!open && record?.note) ? `<div class="rv-end">${said}${p.kind === ROLES_KIND ? rolesChanges(a.workspaceId, p.ref, left, proposed) : ""}${decidedList}${!open && record?.note ? tr`<p class="rv-said">Note à l'agent : « ${esc(record.note)} »</p>` : ""}</div>` : ""}</div>
${deciding ? tr`<div class="rv-float">${noteFields}<p class="rv-recap"${picking ? ` data-total="${changes.length}"` : ""}></p><div class="rv-fl-for" hidden><span></span><button type="button" class="rv-fl-done">Terminé</button></div><div class="rv-fl-row"><textarea class="rv-input" rows="2" placeholder="Note pour l'agent…"></textarea><div class="rv-fl-btns">${buttons}</div></div></div>` : open && why ? `<div class="rv-float rv-fl-why"><p>${esc(why === "Only the project's leads can confirm here." ? tr("Seuls les responsables du projet confirment ici.") : why === "Only a person can confirm a proposal." ? tr("Seule une personne peut confirmer.") : why)}</p></div>` : ""}</section>
<form id="rvf" method="post" action="/id/proposals/${esc(p.id)}/confirm${q(req)}" hidden></form>`,
    });
  }));
  app.post("/id/proposals/:id/:action", form, sameOrigin, html(async (a, req, res) => {
    const p = proposalIn(a, String(req.params.id));
    const asked = String(req.params.action);
    if (asked !== "confirm" && asked !== "refuse") throw new WorkError(404, "Action inconnue.");
    const why = canConfirm(a, p);
    if (why) throw new WorkError(403, why);
    if (p.status !== "open") throw new WorkError(409, tr`Cette proposition est déjà ${proposalStatusLabel[p.status].toLowerCase()}.`);
    const action = await prepareDecision(a, p, asked, decisionInput((req.body ?? {}) as Record<string, unknown>));
    const d = work.decide(p.id, action === "confirm" ? "confirmed" : "refused", a.user.id);
    if (action === "refuse") taskAfterRefusal(d, who(a));
    if (action === "refuse") await versions.dropBranch(a.workspaceId, p.branch);
    if (d.kind === SKILL_KIND && action === "confirm") await skills.publish(a, d);
    else if (d.kind === ROLES_KIND && action === "confirm") await publishRoles(a, d);
    else told.decided(d, a);
    // Decided from the inbox: back to it, on the next line.
    const back = String(req.body?.back ?? "");
    if (back.startsWith("/id/inbox?")) return res.redirect(back);
    res.redirect(`/id/proposals/${p.id}${q(req)}`);
  }));

  /** "Annuler ce changement": the version before the agent's last change comes back, as a new version signed by the person. */
  app.post("/id/versions/:kind/:ref/undo", form, sameOrigin, html(async (a, req, res) => {
    const kind = String(req.params.kind);
    const ref = String(req.params.ref);
    if (a.agent || !deps.putBack || !SAID_KINDS.has(kind) || !rightsOn(a, ref).has("view")) throw new WorkError(404, tr("Page introuvable."));
    const proj = projectOfItem(a.workspaceId, kind, ref);
    if (noYesIn(a, proj?.id ?? null)) throw new WorkError(403, tr("Ton rôle dans ce projet ne permet pas d'annuler ce changement."));
    const last = lastChange(await versions.history(a.workspaceId, kind, ref, 2));
    if (typeof last === "string" || last.sha !== req.body?.version) throw new WorkError(409, tr("La page a changé depuis que tu as ouvert son historique. Recharge-le."));
    const file = ITEM_FILE[kind]!;
    const [published, content] = await Promise.all([last.sha, last.before].map((sha) => versions.readAt(a.workspaceId, kind, ref, file, sha)));
    if (published == null || content == null) throw new WorkError(409, tr("La version d'avant est introuvable."));
    const title = library.itemByRef(a.workspaceId, kind as never, ref)?.title ?? ref;
    await deps.putBack(a, { kind, ref, title, content, live: fingerprint(kind, published) });
    await versions.record({ workspaceId: a.workspaceId, kind, ref, file, title, content, person: a.user, agent: null, extraTrailers: [`Undo-of: ${last.sha}`] });
    res.redirect(303, `/id/versions/${encodeURIComponent(kind)}/${encodeURIComponent(ref)}${q(req)}`);
  }));

  /** The versions history of one page, deck or document: a big preview, the list on the side (Google Docs / Figma style). */
  app.get("/id/versions/:kind/:ref", html(async (a, req) => {
    const kind = String(req.params.kind);
    const ref = String(req.params.ref);
    if (!ITEM_FILE[kind]) throw new WorkError(404, "Type inconnu.");
    const item = library.itemByRef(a.workspaceId, kind as never, ref);
    if ((ITEM_KINDS as readonly string[]).includes(kind) && !rightsOn(a, ref).has("view")) throw new WorkError(404, "Introuvable.");
    if (kind === SKILL_KIND && ref !== TEAM_SCOPE) project(a, ref);
    const history = await versions.history(a.workspaceId, kind, ref, 200);
    const open = work.proposals(a.workspaceId, { kind, ref, status: ["open", "confirmed"] });
    const whoOf = (v: (typeof history)[number]): Who =>
      v.agent ? { key: v.agent.id, name: v.agent.name, owner: v.person.name } : { key: v.person.email || v.person.name, name: v.person.name, owner: null };
    const propWho = (p: Proposal): Who => {
      const person = store.userById(p.person_id);
      const agent = p.agent_id ? store.agentById(p.agent_id) : null;
      return agent ? { key: agent.id, name: agent.name, owner: person?.name ?? "?" } : { key: person?.email ?? p.person_id, name: person?.name ?? "?", owner: null };
    };
    // Everyone who touched it, most active first.
    const counts = new Map<string, { who: Who; n: number }>();
    for (const v of history) {
      const w = whoOf(v);
      const c = counts.get(w.key) ?? { who: w, n: 0 };
      c.n++;
      counts.set(w.key, c);
    }
    const participants = [...counts.values()].sort((x, y) => y.n - x.n);
    const filter = typeof req.query.who === "string" && counts.has(req.query.who) ? req.query.who : null;
    const numbered = history.map((v, i) => ({ v, n: history.length - i, who: whoOf(v) }));
    const shown = numbered.filter((x) => !filter || x.who.key === filter);
    const selSha = typeof req.query.v === "string" && history.some((h) => h.sha === req.query.v) ? req.query.v : (history[0]?.sha ?? null);
    const sel = numbered.find((x) => x.v.sha === selSha) ?? null;
    const content = sel ? ((await versions.readAt(a.workspaceId, kind, ref, ITEM_FILE[kind]!, sel.v.sha)) ?? "") : "";
    if (peeking(req)) return peekPage(item?.title ?? tr("Aperçu"), kind, content ? previewOf(kind, previewable(a, kind, ref, content), tr("Aperçu")) : tr`<p class="vw-muted" style="margin:40px auto">Pas d'aperçu pour cette page.</p>`);
    const link = (o: { v?: string | null; who?: string | null }) => {
      const params = new URLSearchParams();
      if (embedded(req)) params.set("embed", "1");
      const w = o.who === undefined ? filter : o.who;
      const v = o.v === undefined ? (selSha !== history[0]?.sha ? selSha : null) : o.v;
      if (w) params.set("who", w);
      if (v) params.set("v", v);
      const qs = params.toString();
      return `/id/versions/${esc(kind)}/${esc(ref)}${qs ? `?${esc(qs)}` : ""}`;
    };
    // Under a version: what the person asked their agent, in their words, or the version it took back.
    const wordsOf = (v: (typeof history)[number]) => {
      const back = v.undoes ? numbered.find((x) => x.v.sha === v.undoes) : undefined;
      const text = back ? tr`Annule la version ${back.n}` : v.undoes ? tr("Annule un changement") : v.asked ? tr`« ${v.asked} »` : "";
      return text ? `<span class="l3" title="${esc(text)}">${esc(text)}</span>` : "";
    };
    // The change people see now can be taken back in one click when an agent made it.
    const proj = projectOfItem(a.workspaceId, kind, ref);
    const undoable = SAID_KINDS.has(kind) && Boolean(deps.putBack) && typeof lastChange(history) !== "string" && !noYesIn(a, proj?.id ?? null);
    const row = (x: (typeof numbered)[number], extra = "") =>
      tr`<a class="row${x.v.sha === selSha ? " sel" : ""}" href="${link({ v: x.n === history.length ? null : x.v.sha })}">${avatar(x.who)}<span class="bd"><span class="l1">Version ${x.n}${x.n === history.length ? tr` <span class="now">Actuelle</span>` : ""}${extra}<span class="tm">${esc(timeOf(x.v.date))}</span></span><span class="l2">${whoLine(x.who)}</span>${wordsOf(x.v)}</span></a>`;
    // Group by day, then fold a run of versions by the same one within an hour into one session.
    let list = "";
    let day = "";
    for (let i = 0; i < shown.length; ) {
      const x = shown[i]!;
      const d = dayLabel(x.v.date);
      if (d !== day) {
        list += `<div class="day">${esc(d)}</div>`;
        day = d;
      }
      let e = i + 1;
      while (e < shown.length && shown[e]!.who.key === x.who.key && dayLabel(shown[e]!.v.date) === d && new Date(shown[e - 1]!.v.date).getTime() - new Date(shown[e]!.v.date).getTime() < 3_600_000) e++;
      const run = shown.slice(i, e);
      if (run.length > 1) {
        const isOpen = run.slice(1).some((r) => r.v.sha === selSha);
        list += `<details class="sess"${isOpen ? " open" : ""}><summary>${row(x, ` <span class="more">+${run.length - 1}</span>`)}</summary><div class="inner">${run.slice(1).map((r) => row(r)).join("")}</div></details>`;
      } else list += row(x);
      i = e;
    }
    const pending = open
      .map((p) => {
        const w = propWho(p);
        return `<a class="pend" href="/id/proposals/${esc(p.id)}${q(req)}"><span class="l1">${avatar(w, 20)}${whoLine(w)}<span class="st">${esc(proposalStatusLabel[p.status])}</span></span><div class="s">${esc(p.summary || p.title)}</div></a>`;
      })
      .join("");
    const chips = participants.length > 1
      ? tr`<div class="chips"><a class="chip all${filter ? "" : " on"}" href="${link({ who: null, v: null })}">Tout le monde</a>${participants
          .map((c) => `<a class="chip${filter === c.who.key ? " on" : ""}" href="${link({ who: c.who.key, v: null })}">${avatar(c.who, 18)}${esc(c.who.name)}${c.who.owner ? ` · ${esc(c.who.owner)}` : ""}</a>`)
          .join("")}</div>`
      : "";
    const title = kind === SKILL_KIND ? `Skill · ${ref === TEAM_SCOPE ? tr("équipe") : (library.folder(ref)?.name ?? ref)}` : (item?.title ?? ref);
    const stage = sel
      ? tr`<div class="vw-bar"><span class="ttl">Version ${sel.n}</span>${sel.n === history.length ? tr`<span class="now">Actuelle</span>` : ""}<span class="meta">${sel.who.owner ? tr`${esc(sel.who.name)} pour ${esc(sel.who.owner)}` : esc(sel.who.name)} · ${esc(dayLabel(sel.v.date).toLowerCase())} à ${esc(timeOf(sel.v.date))}</span><span class="sp"></span>${sel.n !== history.length ? tr`<a class="btn sm" href="${link({ v: null })}">Voir l'actuelle</a>` : undoable ? tr`<form method="post" action="/id/versions/${esc(kind)}/${esc(ref)}/undo${q(req)}"><input type="hidden" name="version" value="${esc(sel.v.sha)}"><button class="btn sm">Annuler ce changement</button></form>` : ""}${item?.url ? tr`<a class="btn sm" href="${esc(item.url)}" target="_top">Ouvrir</a>` : ""}</div><div class="vw-canvas"><div class="pane">${previewOf(kind, previewable(a, kind, ref, content), tr`Version ${sel.n}`)}</div></div>`
      : tr`<div class="vw-bar"><span class="ttl">${esc(title)}</span></div><div class="vw-canvas"><p class="vw-muted">Pas encore de version enregistrée.</p></div>`;
    return page({
      title: `Versions · ${title}`,
      user: a.user,
      up: kind === SKILL_KIND ? (ref === TEAM_SCOPE ? `/id/settings/skills${q(req)}` : `/id/projects/${ref}/skills${q(req)}`) : (item?.url ?? undefined),
      viewer: true,
      embed: embedded(req),
      body: tr`<section class="vw-stage">${stage}</section>
<aside class="vw-side">
<div class="vw-sec"><h2>Historique</h2><div class="stack">${participants.slice(0, 8).map((c) => avatar(c.who, 26)).join("")}</div><p class="vw-muted">${history.length} version${history.length > 1 ? "s" : ""} par ${participants.length} participant${participants.length > 1 ? "s" : ""}. Rien ne s'efface.</p>${chips}</div>
${pending ? tr`<div class="vw-sec"><h2>À confirmer</h2>${pending}</div>` : ""}
<div class="vw-sec">${list || tr`<p class="vw-muted">Aucune version${filter ? tr(" de cette personne") : ""}.</p>`}</div>
</aside>`,
    });
  }));
}
