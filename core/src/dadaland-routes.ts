import express, { type Express, type Request, type Response } from "express";
import { Dadaland, DadalandError, KIND_LABEL, PER_MONTH_CHOICES, PER_TASK_CHOICES, type DadalandRun } from "./dadaland.ts";
import type { Library } from "./library.ts";
import { esc, logoSvg, page } from "./views.ts";
import type { Actor } from "./work-routes.ts";
import { live, locale, tr } from "./lang/index.ts";

/**
 * Dadaland in Réglages > Outils reliés: the card (link with a key, credits, limits, unlink), the
 * spending history, and the API the connector calls for agents (/id/api/dadaland).
 */
export interface DadalandRouteDeps {
  dadaland: Dadaland;
  library: Library;
  actor: (req: Request) => Promise<Actor | null>;
  form: express.RequestHandler;
  sameOrigin: express.RequestHandler;
}

const embedded = (req: Request) => req.query.embed === "1" || req.body?.embed === "1" || req.get("sec-fetch-dest") === "iframe";
const q = (req: Request) => (embedded(req) ? "?embed=1" : "");
const fmt = (n: number) => String(Math.round(n)).replace(/\B(?=(\d{3})+$)/g, "\u00a0");
const thisMonth = (now = new Date()) => now.toISOString().slice(0, 7);
const monthLabel = (m: string) => {
  const [y, n] = m.split("-").map(Number) as [number, number];
  return new Date(y, n - 1, 1).toLocaleDateString(locale(), { month: "long", year: "numeric" });
};
const when = (iso: string) => {
  const d = new Date(iso);
  return `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};
const STATUS: Record<string, string> = live({ starting: "Lancée", running: "En cours", pending: "En attente", succeeded: "Faite", failed: "Échouée, remboursée", cancelled: "Arrêtée" });

export const DADALAND_CSS = `<style>
.cx-head>.btn,.cx-head>.dl-on{flex:none;align-self:center}.dl-on{font-size:13px;color:var(--d-ink-2,#555)}
.dl-rows{margin-top:12px;border-top:1px solid var(--d-line,#e6e3df)}.dl-row{display:flex;align-items:center;gap:10px;padding:9px 0;border-bottom:1px solid var(--d-line,#eee);font-size:13px;min-height:34px}.dl-row:last-child{border-bottom:0;padding-bottom:0}
.dl-row form{margin:0;display:flex;gap:6px;align-items:center}
.dl-l{flex:1;min-width:0;font-weight:500}.dl-l small{display:block;font-weight:400;color:var(--d-ink-3,#888);font-size:12px;margin-top:1px}.dl-l small.bad{color:var(--d-accent,#b4442f)}
.dl-v{display:flex;align-items:center;gap:8px;color:var(--d-ink,#222);font-variant-numeric:tabular-nums}.dl-bar{width:72px;height:4px;border-radius:2px;background:rgba(128,128,128,.2);overflow:hidden}.dl-bar i{display:block;height:100%;background:var(--d-accent,#d9634c)}
.dl-sel{width:auto;font-size:13px;padding:3px 6px;height:auto;margin:0}.dl-key input{width:200px;font-family:ui-monospace,monospace;font-size:12px;padding:4px 8px;height:auto;margin:0}.dl-key input.nm{font-family:inherit;width:150px}
.dl-hist{width:100%;border-collapse:collapse;font-size:13px;margin-top:8px}.dl-hist th{text-align:left;font-weight:500;color:var(--d-ink-3,#888);font-size:12px;padding:6px 8px 6px 0;border-bottom:1px solid var(--d-line,#e6e3df)}
.dl-hist td{padding:7px 8px 7px 0;border-bottom:1px solid var(--d-line,#eee);vertical-align:top}.dl-hist td.n{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}.dl-hist th.n{text-align:right}
.dl-hist td small{display:block;color:var(--d-ink-3,#888);font-size:12px}.dl-tools{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:0 0 14px}.dl-tools form{margin:0;display:flex;gap:6px}
.dl-note{font-size:12px;color:var(--d-ink-3,#888);margin:14px 0 0;line-height:1.5}
.dl-sums{display:flex;gap:28px;flex-wrap:wrap;font-size:13px;margin:4px 0 18px}.dl-sums b{display:block;font-weight:500;margin-bottom:4px}.dl-sums span{display:block;color:var(--d-ink-2,#555);line-height:1.6}
</style>`;

const ICON = `<span class="cx-ic" style="background:none">${logoSvg("width:34px;height:34px;display:block;border-radius:9px")}</span>`;

export function mountDadaland(app: Express, d: DadalandRouteDeps): { card: (a: Actor, req: Request) => Promise<string> } {
  const { dadaland } = d;
  const json = express.json({ limit: "2mb" });
  const isAdmin = (a: Actor) => !a.agent && (a.role === "owner" || a.role === "admin");
  const back = (req: Request, res: Response, error?: string) => {
    const sep = embedded(req) ? "?embed=1&" : "?";
    res.redirect(303, `/id/connections${error ? `${sep}error=${encodeURIComponent(error)}` : embedded(req) ? "?embed=1" : ""}`);
  };
  const need = async (req: Request, res: Response): Promise<Actor | null> => {
    const a = await d.actor(req);
    if (!a) {
      if (req.path.startsWith("/id/api/")) res.status(401).json({ error: tr("Connectez-vous d'abord.") });
      else res.redirect(`/id/login?next=${encodeURIComponent(req.originalUrl)}`);
      return null;
    }
    // The credits and the history belong to the team: guests, and the agents acting for them, have neither.
    if (a.role === "guest") {
      const error = tr("Dadaland est réservé aux membres de l'équipe.");
      if (req.path.startsWith("/id/api/")) res.status(403).json({ error, code: "GUEST" });
      else res.status(403).send(error);
      return null;
    }
    return a;
  };

  // ---------- the card ----------

  const card = async (a: Actor, req: Request): Promise<string> => {
    if (a.role === "guest") return "";
    const link = dadaland.link(a.workspaceId);
    const admin = isAdmin(a);
    const head = (right: string) =>
      tr`<div class="cx-head">${ICON}<div class="t"><h2>Dadaland</h2><p>Images, vidéo, voix et rendus 3D pour vos agents, payés en crédits.</p></div>${right}</div>`;
    if (!link) {
      const body = admin
        ? tr`<div class="dl-row"><div class="dl-l">Clé d'organisation<small>Dadaland › Gérer l'organisation › Clés d'API</small></div><form class="dl-key" method="post" action="/id/connections/dadaland${q(req)}"><input class="in nm" name="name" maxlength="80" placeholder="Nom de l'organisation"><input class="in" name="key" required autocomplete="off" placeholder="Clé"><button class="btn sm primary">Relier</button></form></div>`
        : tr`<div class="dl-row"><div class="dl-l">Pas encore relié<small>Une personne admin de l'organisation peut le relier ici.</small></div></div>`;
      return `${DADALAND_CSS}<section class="cx-card">${head("")}<div class="dl-rows">${body}</div></section>`;
    }
    const b = await dadaland.balance(a.workspaceId);
    const spent = dadaland.spentThisMonth(a.workspaceId);
    const broken = link.status !== "active";
    const state = `<span class="dl-on"><i class="cx-dot${broken ? " bad" : ""}"></i>${broken ? tr("Clé refusée") : tr("Relié")}</span>`;
    const low = b !== null && b.spendable_now < link.per_task;
    const credits = b
      ? tr`<div class="dl-row"><div class="dl-l">Crédits<small${low ? ' class="bad"' : ""}>${low ? tr("Presque épuisés : les agents s'arrêteront avant de dépasser.") : tr`${fmt(spent)} dépensés par l'équipe ce mois${b.subscription_credits ? tr` · dont ${fmt(b.subscription_credits)} de l'abonnement` : ""}`}</small></div><span class="dl-v">${fmt(b.credits)}</span><a class="btn sm${low ? " primary" : ""}" href="https://dadaland.ai" target="_blank" rel="noopener">Ajouter</a></div>`
      : tr`<div class="dl-row"><div class="dl-l">Crédits<small class="bad">Dadaland ne répond pas pour l'instant.</small></div></div>`;
    const sel = (name: string, choices: (number | null)[], current: number | null, unit: string) =>
      `<select class="in dl-sel" name="${name}"${admin ? ` onchange="this.form.requestSubmit()"` : " disabled"}>${choices
        .map((n) => `<option value="${n ?? "none"}"${n === current ? " selected" : ""}>${n === null ? tr("Sans limite") : `${fmt(n)} ${unit}`}</option>`)
        .join("")}</select>`;
    const limits = `<form method="post" action="/id/connections/dadaland/limits${q(req)}">`;
    return tr`${DADALAND_CSS}<section class="cx-card">${head(state)}<div class="dl-rows">
<div class="dl-row"><div class="dl-l">Organisation<small>${broken ? esc(link.error ?? tr("Clé refusée par Dadaland.")) : tr`Reliée par ${esc(link.linked_by)} le ${esc(when(link.linked_at).slice(0, 5))}`}</small></div><span class="dl-v">${esc(link.name)}</span></div>
${credits}
<div class="dl-row"><div class="dl-l">Par tâche<small>Au-delà, l'agent vous demande d'abord.</small></div>${limits}<input type="hidden" name="per_month" value="${link.per_month ?? "none"}">${sel("per_task", PER_TASK_CHOICES, link.per_task, tr("crédits"))}</form></div>
<div class="dl-row"><div class="dl-l">Par mois<small>Pour toute l'équipe.</small></div>${limits}<input type="hidden" name="per_task" value="${link.per_task}">${sel("per_month", [...PER_MONTH_CHOICES, null], link.per_month, tr("crédits"))}</form></div>
<div class="dl-row"><div class="dl-l">Historique<small>Chaque tâche : quand, quel projet, quel agent, combien.</small></div><a class="btn sm" href="/id/connections/dadaland/history${q(req)}">Voir</a></div>
${admin ? tr`<div class="dl-row"><div class="dl-l">Liaison<small>Les agents ne voient jamais la clé.</small></div><form method="post" action="/id/connections/dadaland/remove${q(req)}" onsubmit="return confirm('Couper Dadaland ? Les agents ne pourront plus lancer de tâche. L\\'historique reste ici.')"><button class="btn sm quiet">Couper</button></form></div>` : ""}
</div></section>`;
  };

  // ---------- link, limits, unlink (admins) ----------

  app.post("/id/connections/dadaland", d.form, d.sameOrigin, async (req, res) => {
    const a = await need(req, res);
    if (!a) return;
    if (!isAdmin(a)) return back(req, res, tr("Seule une personne admin peut relier Dadaland."));
    try {
      await dadaland.connect(a.workspaceId, a.user.name || a.user.email, String(req.body?.name ?? ""), String(req.body?.key ?? ""));
      back(req, res);
    } catch (error) {
      back(req, res, error instanceof DadalandError ? error.message : tr("Dadaland n'a pas pu vérifier la clé."));
    }
  });

  app.post("/id/connections/dadaland/limits", d.form, d.sameOrigin, async (req, res) => {
    const a = await need(req, res);
    if (!a) return;
    if (!isAdmin(a)) return back(req, res, tr("Seule une personne admin peut changer les limites."));
    const perMonth = String(req.body?.per_month ?? "none");
    try {
      dadaland.setLimits(a.workspaceId, Number(req.body?.per_task), perMonth === "none" ? null : Number(perMonth));
      back(req, res);
    } catch (error) {
      back(req, res, error instanceof Error ? error.message : tr("Limite refusée."));
    }
  });

  app.post("/id/connections/dadaland/remove", d.form, d.sameOrigin, async (req, res) => {
    const a = await need(req, res);
    if (!a) return;
    if (!isAdmin(a)) return back(req, res, tr("Seule une personne admin peut couper Dadaland."));
    dadaland.disconnect(a.workspaceId);
    back(req, res);
  });

  // ---------- the history ----------

  const csvCell = (v: unknown) => {
    const s = String(v ?? "");
    // A cell starting with = + - @ would run as a formula in a spreadsheet.
    const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
    return /[",;\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  const cost = (r: DadalandRun) => r.credits ?? (["failed", "cancelled"].includes(r.status) ? 0 : r.estimate);

  app.get("/id/connections/dadaland/history", async (req, res) => {
    const a = await need(req, res);
    if (!a) return;
    if (a.agent) return res.status(403).send(tr("Réservé aux personnes."));
    const month = typeof req.query.month === "string" && /^\d{4}-\d{2}$/.test(req.query.month) ? req.query.month : thisMonth();
    const rows = dadaland.history(a.workspaceId, { month });
    if (req.query.format === "csv") {
      const lines = [["date", tr("projet"), tr("qui"), "type", tr("quoi"), tr("statut"), "credits", tr("tache_dadaland")].join(",")];
      for (const r of rows) lines.push([r.created_at, r.project_name ?? "", `${r.who_kind === "agent" ? "agent" : tr("personne")}: ${r.who_name}`, KIND_LABEL[r.tool] ?? r.tool, r.what, r.status, cost(r), r.run_id ?? ""].map(csvCell).join(","));
      res.set("content-type", "text/csv; charset=utf-8").set("content-disposition", `attachment; filename="dadaland-${month}.csv"`).send(`\ufeff${lines.join("\n")}\n`);
      return;
    }
    const s = dadaland.summary(a.workspaceId, month);
    const [y, m] = month.split("-").map(Number) as [number, number];
    const shift = (n: number) => new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
    const nav = `<a class="btn sm quiet" href="?month=${shift(-1)}${embedded(req) ? "&embed=1" : ""}">‹</a><b style="font-weight:500;min-width:120px;text-align:center">${esc(monthLabel(month))}</b>${month < thisMonth() ? `<a class="btn sm quiet" href="?month=${shift(1)}${embedded(req) ? "&embed=1" : ""}">›</a>` : `<span class="btn sm quiet" style="visibility:hidden">›</span>`}`;
    const list = (pairs: [string, number][]) => pairs.slice(0, 6).map(([k, n]) => `<span>${esc(k)} · ${fmt(n)}</span>`).join("") || "<span>—</span>";
    const table = rows.length
      ? tr`<table class="dl-hist"><thead><tr><th>Quand</th><th>Projet</th><th>Qui</th><th>Quoi</th><th class="n">Crédits</th></tr></thead><tbody>${rows
          .map(
            (r) =>
              `<tr><td>${esc(when(r.created_at))}</td><td>${esc(r.project_name ?? tr("Hors projet"))}</td><td>${esc(r.who_name)}<small>${r.who_kind === "agent" ? tr("Agent") : tr("Personne")}</small></td><td>${esc(r.what)}<small>${esc(STATUS[r.status] ?? r.status)}</small></td><td class="n">${r.credits === null && !["failed", "cancelled"].includes(r.status) ? `~${fmt(r.estimate)}` : fmt(cost(r))}</td></tr>`,
          )
          .join("")}</tbody></table>`
      : tr`<p class="dl-note">Aucune tâche Dadaland lancée par Dada Page ce mois-ci.</p>`;
    res.set("Cache-Control", "no-store").send(
      page({
        title: "Dadaland · Historique",
        user: a.user,
        full: true,
        embed: embedded(req),
        up: `/id/connections${q(req)}`,
        body: tr`${DADALAND_CSS}<h1 style="font-size:20px">Dadaland · Historique</h1><div class="dl-tools">${nav}<span style="flex:1"></span><a class="btn sm" href="?month=${month}&format=csv">Télécharger (CSV)</a><a class="btn sm quiet" href="/id/connections${q(req)}">Retour</a></div>
<div class="dl-sums"><div><b>Total</b><span>${fmt(s.total)} crédits</span></div><div><b>Par projet</b>${list(s.byProject)}</div><div><b>Par type</b>${list(s.byKind)}</div></div>${table}
<p class="dl-note">Ici, les tâches lancées par Dada Page et ses agents. Ce que l'équipe lance directement dans Dadaland est dans Dadaland. Une tâche échouée est remboursée.</p>`,
      }),
    );
  });

  // ---------- API for agents (the connector) ----------

  app.get("/id/api/dadaland", async (req, res) => {
    const a = await need(req, res);
    if (!a) return;
    const link = dadaland.link(a.workspaceId);
    if (!link) return res.json({ linked: false });
    const b = await dadaland.balance(a.workspaceId);
    res.json({ linked: true, name: link.name, status: link.status, credits: b?.credits ?? null, spendable_now: b?.spendable_now ?? null, per_task: link.per_task, per_month: link.per_month, spent_this_month: dadaland.spentThisMonth(a.workspaceId) });
  });

  app.post("/id/api/dadaland/use", json, async (req, res) => {
    const a = await need(req, res);
    if (!a) return;
    const tool = String(req.body?.tool ?? "");
    const args = req.body?.arguments && typeof req.body.arguments === "object" && !Array.isArray(req.body.arguments) ? (req.body.arguments as Record<string, unknown>) : {};
    let project: { id: string; name: string } | null = null;
    if (req.body?.project) {
      const ref = String(req.body.project);
      const viewer = { userId: a.user.id, workspaceId: a.workspaceId, role: a.role };
      const f = d.library.folder(ref);
      if (!f || f.workspace_id !== a.workspaceId || !d.library.canSeeFolder(viewer, f.id)) return res.status(404).json({ error: `Projet inconnu : ${ref}.` });
      project = { id: f.id, name: f.name };
    }
    const who = a.agent ? { kind: "agent" as const, name: a.agent.name } : { kind: "person" as const, name: a.user.name || a.user.email };
    try {
      res.json(await dadaland.use(a.workspaceId, who, tool, args, project));
    } catch (error) {
      if (error instanceof DadalandError) return res.status(error.status).json({ error: error.message, code: error.code });
      console.error("[dadaland]", error);
      res.status(500).json({ error: tr("Erreur avec Dadaland.") });
    }
  });

  return { card };
}
