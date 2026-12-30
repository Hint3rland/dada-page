import express, { type Express, type Request, type Response } from "express";
import type { Store } from "./db.ts";
import type { Folder, Library } from "./library.ts";
import type { Notifier } from "./inbox-routes.ts";
import { whoOf } from "./inbox-routes.ts";
import type { VersionStore } from "./versions.ts";
import { esc, page } from "./views.ts";
import { parseSkill, skillHtml } from "./skill-format.ts";

export { parseSkill, skillHtml };
import { avatar, type Who } from "./viewer.ts";
import { WorkError, type Proposal, type Work } from "./work.ts";
import type { Actor } from "./work-routes.ts";
import { tr } from "./lang/index.ts";

/**
 * Shared skills, shown to people as « Instructions de l'équipe » and « Instructions du projet » (« Skills » is the
 * page of src/techniques.ts; ids and addresses here keep the old word): the way a team works, and the rules of each project (colours, presentation, tone of voice),
 * written in words for every agent that works here. Standard Agent Skills format (one SKILL.md).
 *
 * Two levels: the team's skill (ref "team") and one per project (ref = the project's folder id). The project
 * wins when they disagree. Each save is a git version (kind "skill"), so nothing is lost.
 * Agents always propose; only a lead confirms (team: owner and admins; project: those plus its creator).
 * Once confirmed, the skill changes at once: there is nothing else to publish.
 */
export const SKILL_KIND = "skill";
export const SKILL_FILE = "SKILL.md";
export const TEAM_SCOPE = "team";

export interface SkillsDeps {
  store: Store;
  library: Library;
  work: Work;
  versions: VersionStore;
  actor: (req: Request) => Promise<Actor | null>;
  form: express.RequestHandler;
  sameOrigin: express.RequestHandler;
  notifier?: Notifier;
}


const slug = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60) || "skill";

/** A first SKILL.md for a team or a project, in the standard format, with three starter themes. */
export function starterSkill(scope: "team" | "project", projectName = ""): string {
  if (scope === "team")
    return tr`---
name: facon-de-travailler
description: Comment l'équipe travaille. À lire avant tout travail dans Dada Page.
---

# Façon de travailler

## Avec l'équipe
-

## Livrer
-

## Avant de publier
-

## En prenant une tâche
-

## En rendant une tâche
-

## Hors règle
-
`;
  return tr`---
name: ${slug(projectName)}
description: Règles du projet ${projectName.replace(/\n/g, " ")}. À lire avant toute page, tout deck ou tout document du projet.
---

# ${projectName}

## Couleurs
-

## Présentation
-

## Ton de voix
-
`;
}

export function mountSkills(app: Express, deps: SkillsDeps): void {
  const { store, library, work, versions, form, sameOrigin, notifier } = deps;
  const embedded = (req: Request) => req.query.embed === "1";
  const q = (req: Request) => (embedded(req) ? "?embed=1" : "");
  const viewerOf = (a: Actor) => ({ userId: a.user.id, workspaceId: a.workspaceId, role: a.role });

  /** The project behind a scope, or null for the team. Throws when the person cannot see it. */
  const scopeProject = (a: Actor, scope: string): Folder | null => {
    if (scope === TEAM_SCOPE) return null;
    const f = library.folder(scope);
    if (!f || f.workspace_id !== a.workspaceId || f.parent_id || !library.canSeeFolder(viewerOf(a), f.id)) throw new WorkError(404, "No such project.");
    return f;
  };
  const isLead = (a: Actor, proj: Folder | null) =>
    !a.agent && (a.role === "owner" || a.role === "admin" || (proj ? library.roleAt(viewerOf(a), proj.id) === "lead" : false));

  const readSkill = async (a: Actor, scope: string) => {
    const content = await versions.readAt(a.workspaceId, SKILL_KIND, scope, SKILL_FILE, "main");
    if (content === null) return null;
    const history = await versions.history(a.workspaceId, SKILL_KIND, scope, 500);
    const last = history[0];
    const doc = parseSkill(content);
    return {
      scope,
      name: doc.name,
      description: doc.description,
      content,
      version: history.length,
      updated_at: last?.date ?? null,
      updated_by: last ? (last.agent ? tr`${last.agent.name} · pour ${last.person.name}` : last.person.name) : null,
      history_link: `/id/versions/skill/${scope}`,
    };
  };
  const openFor = (a: Actor, scope: string) => work.proposals(a.workspaceId, { kind: SKILL_KIND, ref: scope, status: ["open"] });
  const refusedFor = (a: Actor, scope: string) => work.proposals(a.workspaceId, { kind: SKILL_KIND, ref: scope, status: ["refused"] }).slice(0, 5);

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

  /** A lead saves a skill directly. Everyone else (agents included) sends a proposal. */
  const save = async (a: Actor, scope: string, content: string) => {
    const proj = scopeProject(a, scope);
    if (!isLead(a, proj)) throw new WorkError(403, "Only a lead changes the instructions directly: send a proposal (POST /id/api/proposals with kind \"skill\").");
    const text = content.replace(/\r\n/g, "\n").slice(0, 60_000);
    if (!text.trim()) throw new WorkError(400, "The instructions are empty.");
    return versions.record({
      workspaceId: a.workspaceId,
      kind: SKILL_KIND,
      ref: scope,
      file: SKILL_FILE,
      title: proj ? `Instructions · ${proj.name}` : tr("Instructions · équipe"),
      content: text.endsWith("\n") ? text : `${text}\n`,
      person: a.user,
      agent: null,
    });
  };

  // ======================= JSON API =======================

  /** The team's skill and, with ?project=<id>, the project's: what an agent reads before working. */
  app.get("/id/api/skills", api(async (a, req) => {
    const projectId = typeof req.query.project === "string" && req.query.project ? req.query.project : null;
    const proj = projectId ? scopeProject(a, projectId) : null;
    const brief = (p: Proposal) => ({ id: p.id, summary: p.summary, status: p.status, created_at: p.created_at, link: `/id/proposals/${p.id}` });
    return {
      team: await readSkill(a, TEAM_SCOPE),
      project: proj ? { id: proj.id, name: proj.name, skill: await readSkill(a, proj.id) } : null,
      open_proposals: [...openFor(a, TEAM_SCOPE), ...(proj ? openFor(a, proj.id) : [])].map((p) => ({ ...brief(p), scope: p.ref })),
      refused: [...refusedFor(a, TEAM_SCOPE), ...(proj ? refusedFor(a, proj.id) : [])].map((p) => ({ ...brief(p), scope: p.ref })),
      starter: proj ? starterSkill("project", proj.name) : starterSkill("team"),
    };
  }));

  app.put("/id/api/skills/:scope", express.json({ limit: "1mb" }), api(async (a, req, res) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    if (typeof b.content !== "string") throw new WorkError(400, "Send content.");
    const v = await save(a, String(req.params.scope), b.content);
    res.status(v ? 201 : 200);
    return { version: v, unchanged: !v };
  }));

  // ======================= pages =======================

  const CSS = `<style>
.skw{display:grid;grid-template-columns:210px 1fr;gap:36px;align-items:start}
.skw .grp{font-size:12px;font-weight:500;color:var(--d-ink-3);margin:0 0 4px 8px}
.skw .it{display:flex;align-items:center;gap:8px;height:32px;padding:0 8px;border-radius:var(--d-radius);color:var(--d-ink-2);text-decoration:none}
.skw .it:hover{background:var(--d-hover)}
.skw .it.on{background:var(--d-hover);color:var(--d-ink);font-weight:500}
.skw .it svg{width:16px;height:16px;flex:none;stroke:currentColor;fill:none;stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round;color:var(--d-ink-3)}
.skw .it .c{margin-left:auto;min-width:18px;height:18px;border-radius:9px;background:var(--d-accent);color:#fff;font-size:11px;font-weight:600;display:grid;place-items:center;padding:0 5px}
.skw .help{font-size:12.5px;color:var(--d-ink-3);margin:16px 8px 0;line-height:1.45}
.skr .hd{display:flex;align-items:flex-start;gap:10px;flex-wrap:wrap}
.skr .hd>div:first-child{flex:1 1 320px;min-width:0}
.skr .hd .acts{display:flex;align-items:center;gap:4px;flex:none}
.skr h2{font:600 24px/1.25 var(--d-display);margin:0}
.skr .when{color:var(--d-ink-2);margin:4px 0 0}
.skr .meta{color:var(--d-ink-3);font-size:12.5px;margin:12px 0 0}
.skr .bt{display:inline-flex;align-items:center;gap:6px;height:30px;padding:0 11px;border-radius:7px;font-size:13px;font-weight:500;color:var(--d-ink);text-decoration:none;box-shadow:inset 0 0 0 1px var(--d-line-strong);background:var(--d-bg);white-space:nowrap;border:0;cursor:pointer;flex:none}
.skr .bt.g{box-shadow:none;color:var(--d-ink-2)}
.skr .bt.p{background:var(--d-primary);color:var(--d-on-primary);box-shadow:none}
.skr .bt:hover{background:var(--d-hover)}.skr .bt.p:hover{background:var(--d-primary);opacity:.9}
.skr .bt svg{width:14px;height:14px;flex:none;stroke:currentColor;fill:none;stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round}
.skr .notice{display:flex;align-items:center;gap:10px;border:1px solid var(--d-line-strong);border-radius:8px;padding:8px 8px 8px 12px;margin:16px 0 4px;font-size:13.5px}
.skr .notice .tx{flex:1;min-width:0;color:var(--d-ink-2)}.skr .notice .tx b{color:var(--d-ink);font-weight:500}
.skr .md{border-top:1px solid var(--d-line);margin-top:14px;padding-top:4px}
.skr .md h4{font-size:14.5px;font-weight:600;margin:16px 0 6px}
.skr .md ul,.skr .md ol{margin:0;padding-left:20px}.skr .md li{margin:3px 0}
.skr .md a{color:inherit;text-decoration:underline;text-decoration-color:var(--d-line-strong);text-underline-offset:3px}.skr .md a:hover{text-decoration-color:currentColor}.skr .md li::marker{color:var(--d-ink-3)}
.skr .md p{margin:8px 0}
.skr .md code{font:12.5px var(--d-mono);background:var(--d-bg-soft);padding:1px 4px;border-radius:4px}
.skempty{max-width:440px;margin:48px auto 0;text-align:center}
.skempty .ill{width:44px;height:44px;border-radius:10px;background:var(--d-bg-side);border:1px solid var(--d-line);display:grid;place-items:center;margin:0 auto 14px;color:var(--d-ink-3)}
.skempty .ill svg{width:22px;height:22px;stroke:currentColor;fill:none;stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round}
.skempty h2{font-size:18px;font-weight:600;margin:0 0 6px;font-family:var(--d-font)}
.skempty p{color:var(--d-ink-2);margin:0 0 18px}
.skempty .skrow{display:flex;gap:8px;justify-content:center}
.skempty .team{margin-top:22px;font-size:13px;color:var(--d-ink-3)}
.skempty .team a{color:var(--d-ink-2);font-weight:500;text-decoration:none}
.skedit textarea{width:100%;min-height:420px;font:13.5px/1.6 var(--d-mono);padding:14px 16px;border-radius:8px;border:1px solid var(--d-line-strong);background:var(--d-bg);color:var(--d-ink);resize:vertical}
.skedit .skrow{display:flex;gap:8px;margin-top:12px;align-items:center}
.skedit .skrow .n{color:var(--d-ink-3);font-size:12.5px;margin-left:auto}
@media (max-width:760px){.skw{grid-template-columns:1fr}}
</style>`;
  const ICON = {
    doc: `<svg viewBox="0 0 16 16"><path d="M4 2h5.5L12.5 5v9h-8.5z"/><path d="M6.5 8h4M6.5 10.5h4"/></svg>`,
    team: `<svg viewBox="0 0 16 16"><circle cx="6" cy="6" r="2.3"/><path d="M2 13c.4-2.2 2-3.3 4-3.3s3.6 1.1 4 3.3"/><path d="M10.5 3.8a2.2 2.2 0 0 1 0 4.4M12 9.9c1.1.4 1.8 1.4 2 3.1"/></svg>`,
    history: `<svg viewBox="0 0 16 16"><path d="M2.5 8a5.5 5.5 0 1 0 1.6-3.9"/><path d="M2.5 2.5v2.5H5M8 5v3l2 1.5"/></svg>`,
    edit: `<svg viewBox="0 0 16 16"><path d="m3 13 .6-2.6L10.5 3.5l2 2-6.9 6.9z"/></svg>`,
    copy: `<svg viewBox="0 0 16 16"><rect x="5" y="5" width="8.5" height="8.5" rx="1.5"/><path d="M3 10.5V3.5C3 3 3.4 2.5 4 2.5h6.5"/></svg>`,
  };
  const ago = (iso: string) => {
    const min = Math.round((Date.now() - Date.parse(iso)) / 60_000);
    if (min < 1) return tr("à l'instant");
    if (min < 60) return tr`il y a ${min} min`;
    const h = Math.round(min / 60);
    if (h < 24) return tr`il y a ${h} h`;
    const d = Math.round(h / 24);
    return d === 1 ? tr("hier") : tr`il y a ${d} jours`;
  };
  const proposerOf = (p: Proposal): Who => {
    const person = store.userById(p.person_id);
    const agent = p.agent_id ? store.agentById(p.agent_id) : null;
    return agent ? { key: agent.id, name: agent.name, owner: person?.name ?? "?" } : { key: person?.email ?? p.person_id, name: person?.name ?? "?", owner: null };
  };

  /** What an agent needs to write or change this skill: paste it in the conversation, then add the request. */
  const agentText = (scope: string, proj: Folder | null) =>
    [
      proj ? tr`Projet Dada Page : ${proj.name} (project_id ${proj.id}).` : tr("Équipe Dada Page : instructions de l'équipe."),
      tr`Lis les instructions avec l'outil read_skills${proj ? ` (project "${proj.name}")` : ""}, puis propose ${proj ? tr("celles de ce projet") : tr("celles de l'équipe")} avec propose_skill (scope "${scope === TEAM_SCOPE ? "team" : proj!.name}").`,
      proj ? tr("Elles disent aux agents comment travailler ici : couleurs, présentation, ton de voix. Des règles courtes, propres à ce projet.") : tr("Elles disent aux agents comment l'équipe travaille. Des règles courtes, propres à l'équipe."),
      "",
      tr("Ma demande : "),
    ].join("\n");

  /** The reader: one skill, its history and edit buttons, and its open proposal on one line. */
  const reader = async (a: Actor, req: Request, scope: string, proj: Folder | null, label: string) => {
    const s = await readSkill(a, scope);
    const open = openFor(a, scope);
    const lead = isLead(a, proj);
    const p = open[0];
    const notice = p
      ? (() => {
          const w = proposerOf(p);
          const more = open.length > 1 ? tr` (et ${open.length - 1} autre${open.length > 2 ? "s" : ""})` : "";
          return tr`<div class="notice">${avatar(w, 18)}<span class="tx"><b>${esc(w.owner ? tr`${w.name} · pour ${w.owner}` : w.name)}</b> propose ${s ? tr("un changement") : tr("les premières instructions")}${more} · ${esc(ago(p.created_at))}</span><a class="bt" href="/id/proposals/${esc(p.id)}${q(req)}">Voir la proposition</a></div>`;
        })()
      : "";
    const copyId = `agent-${scope}`;
    const copy = `<textarea hidden id="${esc(copyId)}">${esc(agentText(scope, proj))}</textarea>`;
    if (!s) {
      const team = scope !== TEAM_SCOPE ? await readSkill(a, TEAM_SCOPE) : null;
      return tr`<div class="skr">${notice}<div class="skempty"><div class="ill">${ICON.doc}</div>
<h2>Pas encore d'instructions ${proj ? tr("pour ce projet") : tr("pour l'équipe")}</h2>
<p>${proj ? tr("Les instructions disent aux agents comment travailler ici : couleurs, présentation, ton de voix.") : tr("Les instructions disent aux agents comment l'équipe travaille, dans tous les projets.")}</p>
<div class="skrow">${lead ? tr`<a class="bt p" href="/id/skills/${esc(scope)}/edit${q(req)}">Écrire les instructions</a>` : ""}${copy}<button type="button" class="bt" data-copy="${esc(copyId)}" title="Copie le contexte pour le coller dans la conversation avec ton agent, puis écris ta demande.">${ICON.copy}Copier la demande pour un agent</button></div>
${proj && team ? tr`<div class="team">Les instructions de l'équipe s'appliquent déjà : <a href="${esc(link(req, proj, "team"))}">${esc(parseSkill(team.content).body.match(/^#\s+(.+)$/m)?.[1] ?? tr("Façon de travailler"))}</a></div>` : ""}
${!lead ? tr`<p class="team">Seuls les responsables écrivent les instructions. Un agent peut les proposer.</p>` : ""}</div></div>`;
    }
    const doc = parseSkill(s.content);
    const title = doc.body.match(/^#\s+(.+)$/m)?.[1] ?? label;
    return tr`<div class="skr"><div class="hd"><div><h2>${esc(title)}</h2>${doc.description ? `<p class="when">${esc(doc.description)}</p>` : ""}</div><div class="acts"><a class="bt g" href="/id/versions/skill/${esc(scope)}${q(req)}">${ICON.history}Historique</a>${copy}<button type="button" class="bt g" data-copy="${esc(copyId)}" title="Copie le contexte pour demander un changement à ton agent.">${ICON.copy}Copier pour l'agent</button>${lead ? `<a class="bt" href="/id/skills/${esc(scope)}/edit${q(req)}">${ICON.edit}${tr("Modifier")}</a>` : ""}</div></div>
<p class="meta">Version ${s.version}${s.updated_at ? tr` · modifiée ${esc(ago(s.updated_at))} par ${esc(s.updated_by ?? "")}` : ""}</p>
${notice}<div class="md">${skillHtml(doc.body)}</div></div>`;
  };
  const link = (req: Request, proj: Folder | null, s: "team" | "project") =>
    proj ? `/id/projects/${proj.id}/skills${s === "team" ? "?s=team" : ""}${embedded(req) ? `${s === "team" ? "&" : "?"}embed=1` : ""}` : `/id/settings/skills${q(req)}`;

  const layout = async (a: Actor, req: Request, proj: Folder | null, sel: "team" | "project") => {
    const teamOpen = openFor(a, TEAM_SCOPE).length;
    const projOpen = proj ? openFor(a, proj.id).length : 0;
    const count = (n: number) => (n ? `<span class="c">${n}</span>` : "");
    const items = proj
      ? tr`<div class="grp">Ce projet</div><a class="it${sel === "project" ? " on" : ""}" href="${esc(link(req, proj, "project"))}">${ICON.doc}${esc(proj.name)}${count(projOpen)}</a>
<div class="grp" style="margin-top:14px">Équipe</div><a class="it${sel === "team" ? " on" : ""}" href="${esc(link(req, proj, "team"))}">${ICON.team}Façon de travailler${count(teamOpen)}</a>`
      : tr`<div class="grp">Équipe</div><a class="it on" href="${esc(link(req, null, "team"))}">${ICON.team}Façon de travailler${count(teamOpen)}</a>`;
    const help = proj
      ? tr("Les agents lisent ces instructions avant de travailler ici. En cas de conflit, le projet l'emporte.")
      : tr("Les agents lisent ces instructions avant tout travail. Chaque projet peut avoir les siennes, dans son onglet « Instructions du projet ».");
    const scope = sel === "team" || !proj ? TEAM_SCOPE : proj.id;
    return `${CSS}<div class="skw"><div>${items}<p class="help">${esc(help)}</p></div>${await reader(a, req, scope, sel === "team" ? null : proj, sel === "team" ? tr("Façon de travailler") : (proj?.name ?? ""))}</div>`;
  };

  /** The team's skill, from the settings. */
  app.get("/id/settings/skills", html(async (a, req) => {
    return page({
      title: tr("Instructions de l'équipe"),
      user: a.user,
      wide: true,
      embed: embedded(req),
      body: tr`<h1>Instructions de l'équipe</h1><p class="lead">Ce que les agents savent de ta façon de travailler. Ils le lisent avant chaque tâche et proposent des changements ; un responsable confirme.</p>${await layout(a, req, null, "team")}`,
    });
  }));

  /** A lead writes or edits a skill. */
  app.get("/id/skills/:scope/edit", html(async (a, req) => {
    const scope = String(req.params.scope);
    const proj = scopeProject(a, scope);
    if (!isLead(a, proj)) throw new WorkError(403, tr("Seuls les responsables modifient les instructions. Un agent peut proposer un changement."));
    const s = await readSkill(a, scope);
    const back = proj ? `/id/projects/${proj.id}/skills${q(req)}` : `/id/settings/skills${q(req)}`;
    return page({
      title: tr("Modifier les instructions"),
      user: a.user,
      wide: true,
      up: back,
      embed: embedded(req),
      body: tr`${CSS}<h1>${s ? tr("Modifier") : tr("Écrire")} les instructions ${proj ? tr`de ${esc(proj.name)}` : tr("de l'équipe")}</h1>
<p class="lead">Des règles courtes, propres ${proj ? tr("à ce projet") : tr("à l'équipe")}. Le haut du texte (name, description) dit aux agents quand le lire. L'ancienne version reste dans l'historique.</p>
<form class="skedit" method="post" action="/id/skills/${esc(scope)}${q(req)}"><textarea name="content" spellcheck="false" required>${esc(s?.content ?? starterSkill(proj ? "project" : "team", proj?.name))}</textarea>
<div class="skrow"><button class="btn primary inline">Enregistrer</button><a class="btn quiet inline" href="${esc(back)}">Annuler</a><span class="n">Au format standard SKILL.md</span></div></form>`,
    });
  }));
  app.post("/id/skills/:scope", form, sameOrigin, html(async (a, req, res) => {
    const scope = String(req.params.scope);
    const proj = scopeProject(a, scope);
    await save(a, scope, String(req.body.content ?? ""));
    res.redirect(proj ? `/id/projects/${proj.id}/skills${q(req)}` : `/id/settings/skills${q(req)}`);
  }));

  // The project tab is mounted by work-routes (it owns the project header): it calls this.
  skillsTab = async (a, req, proj) => layout(a, req, proj, req.query.s === "team" ? "team" : "project");
}

/** Renders a project's Skills tab body; set once mountSkills ran. */
export let skillsTab: (a: Actor, req: Request, proj: Folder) => Promise<string> = async () => "";

/** Rules that skills add to proposals: who confirms, and publishing at once on confirm. */
export function skillRules(deps: { store: Store; library: Library; versions: VersionStore; work: Work; notifier?: Notifier }) {
  const { store, library, versions, work, notifier } = deps;
  const projectOf = (p: { ref: string }) => (p.ref === TEAM_SCOPE ? null : library.folder(p.ref));
  return {
    /** The project a skill proposal belongs to (null for the team's), checking the scope exists. */
    projectFor(a: Actor, scope: string): Folder | null {
      if (scope === TEAM_SCOPE) return null;
      const f = library.folder(scope);
      if (!f || f.workspace_id !== a.workspaceId || f.parent_id || !library.canSeeFolder({ userId: a.user.id, workspaceId: a.workspaceId, role: a.role }, f.id))
        throw new WorkError(404, `No project "${scope}" for instructions. Use "team" or a project id.`);
      return f;
    },
    /** Why this person cannot confirm a skill proposal, or null. Skills always need a lead. */
    whyNot(a: Actor, p: Proposal): string | null {
      if (a.agent) return "Only a person can confirm a proposal.";
      const proj = projectOf(p);
      if (a.role === "owner" || a.role === "admin" || (proj && library.roleAt({ userId: a.user.id, workspaceId: a.workspaceId, role: a.role }, proj.id) === "lead")) return null;
      return proj ? "Only the project's leads can confirm here." : "Only the team's admins can confirm the team's instructions.";
    },
    confirmers(workspaceId: string, p: Proposal): string[] {
      const proj = projectOf(p);
      return store
        .members(workspaceId)
        .filter(
          (m) =>
            m.status === "active" &&
            (m.role === "owner" || m.role === "admin" || (proj ? library.roleAt({ userId: m.id, workspaceId, role: m.role }, proj.id) === "lead" : false)),
        )
        .map((m) => m.id);
    },
    /** Confirmed: the skill changes now (main gets the proposal, signed by who proposed and who confirmed). */
    async publish(a: Actor, p: Proposal): Promise<Proposal> {
      const content = await versions.readAt(p.workspace_id, p.kind, p.ref, p.file, p.branch);
      if (content === null) throw new WorkError(409, "The proposal's content is missing.");
      const person = store.userById(p.person_id)!;
      const agent = p.agent_id ? store.agentById(p.agent_id) : null;
      const v = await versions.record({
        workspaceId: p.workspace_id,
        kind: p.kind,
        ref: p.ref,
        file: p.file,
        title: p.title,
        content,
        person,
        agent,
        extraTrailers: [`Proposal: ${p.id}`, `Confirmed-by: ${a.user.name} <${a.user.email}>`],
      });
      await versions.dropBranch(p.workspace_id, p.branch);
      const done = work.markPushed(p.id, v?.sha ?? null);
      notifier?.skillPublished(done, whoOf(a));
      return done;
    },
  };
}
