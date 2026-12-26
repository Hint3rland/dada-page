import { randomBytes } from "node:crypto";
import express from "express";
import type { Request, Response } from "express";
import type Provider from "oidc-provider";
import type { Agent, AgentKey, Role, Store, User, Workspace } from "./db.ts";
import { copyField, esc, page } from "./views.ts";
import { agentFaceUrl, avatar } from "./viewer.ts";
import { locale, tr } from "./lang/index.ts";

/**
 * Agents: every Claude, ChatGPT or personal agent a person connects gets its own id (agt_…),
 * a name and a responsible person. Each can be renamed or cut on its own, without touching the others.
 */
export interface AgentDeps {
  store: Store;
  provider: Provider;
  form: express.RequestHandler;
  sameOrigin: express.RequestHandler;
  requireUser: (req: Request, res: Response) => User | null;
  currentWorkspace: (req: Request, user: User) => { workspace: Workspace; role: Role } | null;
  /** The connector's address, shown with a new key. */
  connectorUrl: string;
}

/** A key just made, kept a few minutes so the agent's own page can show it once after a redirect. */
const freshKeys = new Map<string, { agentId: string; key: string; until: number }>();
let connectorAddress = "";
export function takeFreshKey(token: string, agentId: string): string | null {
  const hit = freshKeys.get(token);
  freshKeys.delete(token);
  return hit && hit.agentId === agentId && hit.until > Date.now() ? hit.key : null;
}

/** The permanent-key part of one agent's page (its person only). */
export function agentKeySection(store: Store, agent: Agent, embed: boolean, fresh: string | null): string {
  if (agent.status !== "active") return "";
  const keys = store.agentKeysOf(agent.id);
  const hidden = `<input type="hidden" name="from" value="agent">${embed ? `<input type="hidden" name="embed" value="1">` : ""}`;
  const list = keys
    .map(
      (k) =>
        tr`<form method="post" action="/id/agents/${esc(agent.id)}" class="keyrow">${hidden}<input type="hidden" name="key_id" value="${esc(k.id)}"><span>Clé …${esc(k.hint)} · ${k.last_used_at ? tr`utilisée ${esc(when(k.last_used_at))}` : tr("pas encore utilisée")}</span><button class="ghost" name="action" value="unkey">Supprimer</button></form>`,
    )
    .join("");
  return tr`<style>.agk{border:1px solid var(--d-line);border-radius:12px;padding:16px 18px;margin:18px 0}.agk h2{margin:0 0 4px;font-size:20px}.agk .keyrow{display:flex;gap:8px;align-items:center;font-size:13px;color:var(--d-ink-2);margin-top:6px}.newkey{border:1px solid var(--d-line);border-radius:12px;padding:18px 20px;margin:10px 0 0;background:var(--d-accent-soft)}</style>
<section class="agk"><h2>Clé permanente</h2><p class="lead" style="margin:0 0 8px">Avec une clé, ${esc(agent.name)} reste connecté à cette organisation seulement. C'est fait pour un robot ou un script. Ton propre agent peut se connecter une seule fois à toutes tes organisations par <b>mcp.dadapage.com</b>.</p>
${fresh ? newKeyBox({ agent, key: fresh, connectorUrl: connectorAddress }) : ""}${list}
<form method="post" action="/id/agents/${esc(agent.id)}" style="margin-top:10px">${hidden}<button class="btn" name="action" value="key">${keys.length ? tr("Nouvelle clé") : tr("Créer une clé permanente")}</button></form></section>`;
}

const kindLabel: Record<string, string> = { claude: "Claude", chatgpt: "ChatGPT", other: "Agent" };

/** How an agent is shown everywhere: "Claude · pour Camille". */
export function agentLabel(agent: Pick<Agent, "name">, ownerName: string): string {
  return `${agent.name} · pour ${ownerName || "?"}`;
}

/** Remove every sign-in record of this person through this client (grants, tokens, refresh tokens). */
export function revokeAgentAccess(store: Store, agent: Agent): void {
  const clients = new Set(store.clientsOf(agent));
  for (const row of store.db.prepare("SELECT model, id, payload FROM oidc_store").all() as { model: string; id: string; payload: string }[]) {
    try {
      const p = JSON.parse(row.payload) as { accountId?: string; clientId?: string };
      if (p.accountId === agent.owner_user_id && p.clientId && clients.has(p.clientId)) {
        store.db.prepare("DELETE FROM oidc_store WHERE model = ? AND id = ?").run(row.model, row.id);
      }
    } catch {
      /* ignore */
    }
  }
}

export function mountAgents(app: express.Express, deps: AgentDeps): void {
  const { store, form, sameOrigin, requireUser, currentWorkspace, connectorUrl } = deps;
  connectorAddress = connectorUrl;
  const embed = (req: Request) => req.query.embed === "1" || req.body?.embed === "1";
  const back = (req: Request, done: string) => `/id/agents?done=${encodeURIComponent(done)}${embed(req) ? "&embed=1" : ""}`;
  const showKey = (req: Request, res: Response, user: User, workspace: Workspace, role: Role, agent: Agent, key: string) =>
    res.send(agentsPage(store, user, workspace, role, "", embed(req), { agent, key, connectorUrl }));
  const canManage = (role: Role) => role === "owner" || role === "admin";

  app.get("/id/agents", (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    // The agents now live in the app's settings (Réglages > Agents). ?classic=1 keeps this older page for a core alone.
    if (req.query.classic !== "1") return res.redirect(`/review/settings/agents${req.query.done ? `?done=${encodeURIComponent(String(req.query.done))}` : ""}`);
    const { workspace, role } = currentWorkspace(req, user)!;
    res.send(agentsPage(store, user, workspace, role, String(req.query.done ?? ""), embed(req)));
  });

  /** Rename, cut or bring back an agent. Its person can; an admin can for any agent of the team. */
  app.post("/id/agents/:id", form, sameOrigin, (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    const { workspace, role } = currentWorkspace(req, user)!;
    const agent = store.agentById(req.params.id as string);
    if (!agent || agent.workspace_id !== workspace.id) return res.status(404).send(tr("Agent introuvable"));
    const mine = agent.owner_user_id === user.id;
    if (!mine && !canManage(role)) return res.status(403).send(tr("Seuls son responsable et les admins peuvent gérer cet agent."));
    const action = String(req.body.action ?? "");
    if (action === "rename") store.renameAgent(agent.id, String(req.body.name ?? ""));
    else if (action === "revoke") {
      store.setAgentStatus(agent.id, "revoked");
      store.revokeAgentKeys(agent.id);
      revokeAgentAccess(store, agent);
    } else if (action === "restore" && mine) {
      // Coming back means signing in again from Claude or ChatGPT; this only lifts the cut.
      store.setAgentStatus(agent.id, "active");
    } else if (action === "key" && mine && agent.status === "active") {
      // Shown once: only its hash is kept.
      const key = store.createAgentKey(agent).key;
      if (req.body.from !== "agent") return showKey(req, res, user, workspace, role, agent, key);
      const token = randomBytes(12).toString("base64url");
      for (const [k, v] of freshKeys) if (v.until < Date.now()) freshKeys.delete(k);
      freshKeys.set(token, { agentId: agent.id, key, until: Date.now() + 5 * 60_000 });
      return res.redirect(`/id/agents/${agent.id}?fresh=${token}${embed(req) ? "&embed=1" : ""}`);
    } else if (action === "unkey") store.revokeAgentKeys(agent.id, String(req.body.key_id ?? ""));
    if (req.body.from === "agent") return res.redirect(`/id/agents/${agent.id}${embed(req) ? "?embed=1" : ""}`);
    res.redirect(back(req, action));
  });

  /** A new agent that only uses a key (Hermes, a personal bot, Codex without sign-in). */
  app.post("/id/agents-new", form, sameOrigin, (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    const { workspace, role } = currentWorkspace(req, user)!;
    const name = String(req.body.name ?? "").trim().slice(0, 60) || tr("Agent");
    const agent = store.ensureAgent(workspace.id, user.id, `key-only:${randomBytes(8).toString("hex")}`, name, name, "new");
    showKey(req, res, user, workspace, role, agent, store.createAgentKey(agent).key);
  });

  /** For the web app and the connector: the team's agents, for @mentions, author pills and Réglages > Agents. */
  app.get("/id/api/agents", (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    const { workspace, role } = currentWorkspace(req, user)!;
    const admin = canManage(role);
    res.json({
      admin,
      connector_url: connectorUrl,
      agents: store.agentsOf(workspace.id).map((a) => ({
        id: a.id,
        name: a.name,
        kind: a.kind,
        status: a.status,
        owner: { id: a.owner_user_id, name: a.owner_name },
        label: agentLabel(a, a.owner_name),
        avatar: agentFaceUrl(a.id),
        mine: a.owner_user_id === user.id,
        can_manage: a.owner_user_id === user.id || admin,
        last_seen_at: a.last_seen_at,
        created_at: a.created_at,
        // Key hints only (never the key), for the agent's person and the team's admins.
        keys:
          a.owner_user_id === user.id || admin
            ? store.agentKeysOf(a.id).map((k) => ({ id: k.id, hint: k.hint, created_at: k.created_at, last_used_at: k.last_used_at }))
            : [],
      })),
    });
  });

  /**
   * Réglages > Agents, without a page reload: rename, cut, bring back, make or delete a key.
   * Same rules as the form above: the agent's person can do all of it; an admin can rename or cut any agent.
   * A new key comes back once in the answer; only its hash is kept.
   */
  app.post("/id/api/agents/:id", express.json({ limit: "8kb" }), sameOrigin, (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    const { workspace, role } = currentWorkspace(req, user)!;
    const agent = store.agentById(req.params.id as string);
    if (!agent || agent.workspace_id !== workspace.id) return res.status(404).json({ error: "Agent introuvable." });
    const mine = agent.owner_user_id === user.id;
    if (!mine && !canManage(role)) return res.status(403).json({ error: tr("Seuls son responsable et les admins peuvent gérer cet agent.") });
    const action = String(req.body?.action ?? "");
    if (action === "rename") {
      const name = String(req.body?.name ?? "").trim();
      if (!name) return res.status(400).json({ error: tr("Donne-lui un nom.") });
      store.renameAgent(agent.id, name);
      return res.json({ ok: true });
    }
    if (action === "revoke") {
      store.setAgentStatus(agent.id, "revoked");
      store.revokeAgentKeys(agent.id);
      revokeAgentAccess(store, agent);
      return res.json({ ok: true });
    }
    if (action === "restore" && mine) {
      store.setAgentStatus(agent.id, "active");
      return res.json({ ok: true });
    }
    if (action === "key" && mine && agent.status === "active") {
      const made = store.createAgentKey(agent);
      return res.json({ ok: true, key: made.key, key_id: made.id, connector_url: connectorUrl });
    }
    if (action === "unkey" && (mine || canManage(role))) {
      store.revokeAgentKeys(agent.id, String(req.body?.key_id ?? "") || undefined);
      return res.json({ ok: true });
    }
    res.status(400).json({ error: "Action inconnue." });
  });

  /** A new agent that only uses a key (Hermes, a personal bot, Codex without sign-in); the key comes back once. */
  app.post("/id/api/agents", express.json({ limit: "8kb" }), sameOrigin, (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    const { workspace } = currentWorkspace(req, user)!;
    const name = String(req.body?.name ?? "").trim().slice(0, 60) || tr("Agent");
    const agent = store.ensureAgent(workspace.id, user.id, `key-only:${randomBytes(8).toString("hex")}`, name, name, "new");
    const made = store.createAgentKey(agent);
    res.json({ ok: true, agent: { id: agent.id, name: agent.name }, key: made.key, key_id: made.id, connector_url: connectorUrl });
  });
}

function when(iso: string | null): string {
  if (!iso) return tr("jamais");
  const d = new Date(iso);
  return d.toLocaleDateString(locale(), { day: "numeric", month: "short", year: "numeric" });
}

function keysLine(a: Agent, keys: AgentKey[], mine: boolean, emb: boolean): string {
  if (!mine || a.status === "revoked") return "";
  const hidden = emb ? `<input type="hidden" name="embed" value="1">` : "";
  const list = keys
    .map(
      (k) =>
        tr`<form method="post" action="/id/agents/${esc(a.id)}" class="keyrow">${hidden}<input type="hidden" name="key_id" value="${esc(k.id)}"><span>Clé …${esc(k.hint)} · ${k.last_used_at ? tr`utilisée ${esc(when(k.last_used_at))}` : tr("pas encore utilisée")}</span><button class="ghost" name="action" value="unkey">Supprimer</button></form>`,
    )
    .join("");
  return `<div class="keys">${list}<form method="post" action="/id/agents/${esc(a.id)}">${hidden}<button class="ghost" name="action" value="key">${keys.length ? tr("Nouvelle clé") : tr("Créer une clé permanente")}</button></form></div>`;
}

function agentRow(a: Agent & { owner_name: string }, canAct: boolean, showOwner: boolean, keys = "", emb = false): string {
  const cut = a.status === "revoked";
  const status = cut ? tr` <span class="tag red">Accès coupé</span>` : "";
  const owner = showOwner ? tr`<small>pour ${esc(a.owner_name)}</small>` : "";
  const actions = canAct
    ? tr`<form method="post" action="/id/agents/${esc(a.id)}" class="inline-form" style="gap:6px;align-items:center">${emb ? `<input type="hidden" name="embed" value="1">` : ""}
<input type="text" name="name" value="${esc(a.name)}" aria-label="Nom de l'agent" style="height:34px;font-size:14px;max-width:180px">
<button class="ghost" name="action" value="rename">Renommer</button>
${cut ? "" : tr`<button class="ghost" name="action" value="revoke">Couper l'accès</button>`}</form>`
    : "";
  return tr`<tr><td><span style="display:flex;gap:10px;align-items:flex-start">${avatar({ key: a.id, name: a.name, owner: "" }, 28)}<span><b style="font-weight:500">${esc(a.name)}</b>${status}${owner}<small><code>${esc(a.id)}</code> · ${esc(kindLabel[a.kind] ?? tr("Agent"))}</small></span></span></td>
<td><small>Vu ${esc(when(a.last_seen_at))}</small><small>Ajouté ${esc(when(a.created_at))}</small></td><td>${actions}${keys}</td></tr>`;
}

function newKeyBox(n: { agent: Agent; key: string; connectorUrl: string }): string {
  const toml = `[mcp_servers.dada-pages]
url = "${n.connectorUrl}"
http_headers = { "Authorization" = "Bearer ${n.key}" }`;
  return tr`<div class="newkey"><h2 style="margin-top:0">La clé de ${esc(n.agent.name)}</h2>
<p class="lead">Copie-la maintenant : elle ne s'affichera plus. Elle ne s'arrête que si tu la supprimes ou coupes l'agent.</p>
${copyField("agentkey", n.key)}
<p class="small" style="text-align:left;margin:14px 0 6px"><b>Codex</b> : dans <code>~/.codex/config.toml</code>, remplace le bloc <code>[mcp_servers.dada-pages]</code> par celui-ci (un seul bloc Dada), puis relance Codex.</p>
<textarea id="toml" class="in" readonly rows="4" style="font-family:ui-monospace,monospace;font-size:12.5px;width:100%;min-height:88px;line-height:1.5">${esc(toml)}</textarea>
<button type="button" class="btn" data-copy="toml" style="margin-top:6px">Copier pour Codex</button>
<p class="small" style="text-align:left;margin:14px 0 0"><b>Autre agent</b> (Hermes, bot perso) : adresse <code>${esc(n.connectorUrl)}</code>, en-tête <code>Authorization: Bearer</code> suivi de la clé.</p></div>`;
}

function agentsPage(store: Store, user: User, workspace: Workspace, role: Role, done: string, emb = false, fresh?: { agent: Agent; key: string; connectorUrl: string }): string {
  const all = store.agentsOf(workspace.id);
  const mine = all.filter((a) => a.owner_user_id === user.id);
  const others = all.filter((a) => a.owner_user_id !== user.id);
  const admin = role === "owner" || role === "admin";
  const note =
    done === "revoke"
      ? tr`<div class="note">Accès coupé. Les autres agents ne sont pas touchés. Pour le rebrancher, reconnecte le connecteur depuis l'agent.</div>`
      : done === "rename"
        ? tr`<div class="note">Nom enregistré.</div>`
        : done === "unkey"
          ? tr`<div class="note">Clé supprimée : l'agent qui l'utilisait n'a plus accès.</div>`
          : "";
  const table = (rows: string) => tr`<table><tr><th>Agent</th><th>Activité</th><th></th></tr>${rows}</table>`;
  const minePart = mine.length
    ? table(mine.map((a) => agentRow(a, true, false, keysLine(a, store.agentKeysOf(a.id), true, emb), emb)).join(""))
    : tr`<p class="lead">Aucun agent pour l'instant. <a class="link" href="/id/connect">Relie Claude ou ChatGPT</a> : il apparaîtra ici avec son propre identifiant.</p>`;
  const teamPart = others.length
    ? tr`<h2>Agents de l'équipe</h2><p class="lead">Chaque agent agit pour une personne et n'a jamais plus de droits qu'elle.${admin ? tr(" En tant qu'admin, tu peux couper l'accès de n'importe lequel.") : ""}</p>${table(
        others.map((a) => agentRow(a, admin, true, "", emb)).join(""),
      )}`
    : "";
  return page({
    title: "Agents",
    user,
    embed: emb,
    body: tr`<style>.keys{display:flex;flex-direction:column;gap:4px;margin-top:6px}.keyrow{display:flex;gap:8px;align-items:center;font-size:13px;color:var(--d-ink-2)}.newkey{border:1px solid var(--d-line);border-radius:12px;padding:18px 20px;margin:10px 0 24px;background:var(--d-accent-soft)}.addkey{display:flex;gap:8px;margin:12px 0 0}.addkey input{max-width:240px}</style>
<h1>Agents</h1><p class="lead">Chaque agent a son propre identifiant. Ce qu'il fait s'affiche « ${esc(tr("Claude · pour ") + (user.name || "toi"))} ».</p>${note}${fresh ? newKeyBox(fresh) : ""}
<h2>Mes agents</h2>${minePart}
<form method="post" action="/id/agents-new" class="addkey">${emb ? `<input type="hidden" name="embed" value="1">` : ""}<input type="text" name="name" placeholder="Nom (ex. Hermes)" maxlength="60" required><button class="ghost">Ajouter un agent avec une clé</button></form>
<p class="small" style="text-align:left">Une clé permanente évite de reconnecter l'agent : utile pour Codex, Hermes ou un bot perso.</p>${teamPart}`,
  });
}
