import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import express, { type Express, type Request, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import type { Store } from "./db.ts";
import { emailHash, readTransferTicket, type HubSide, type OrgLink, type TransferTicket } from "./hub.ts";
import type { Library } from "./library.ts";
import { BUNDLE_EXT, newTransferToken, packBundle, TransferError, Transfers, unpackBundle, type ImportResult } from "./transfer.ts";
import { esc, errorBox, page } from "./views.ts";
import type { Actor } from "./work-routes.ts";
import { locale, tr } from "./lang/index.ts";

/**
 * HTTP for sending a project or folder to another organisation (see transfer.ts).
 *
 * Sending side
 *   GET  /id/transfer/send/:folder        the page: which organisation, copy or move, or a .dada file
 *   POST /id/api/transfers                {folder, to, mode} → asks the hub for a ticket → {receive_url, ticket}
 *   GET  /id/transfer/file/:folder        the project as a .dada file
 *   GET  /id/transfers/:id/bundle         for the receiving organisation only (Bearer <the transfer's secret>)
 *   POST /id/transfers/:id/done           the receiving organisation says it is there; a move retires the original
 *
 * Receiving side
 *   GET  /id/transfer/receive?ticket=…    from the hub: kept, then the page to accept it
 *   GET  /id/transfer/in/:id              the page: where it goes, and « Recevoir »
 *   POST /id/transfer/in/:id              fetches the project from the sender and makes it here
 *   POST /id/api/transfers/receive        the same for an agent: {ticket, folder?}
 *   GET  /id/transfer/import              a .dada file from the computer
 *   POST /id/api/transfers/import         the file itself (application/octet-stream), ?folder=
 *
 *   GET  /id/transfers                    what was sent and received, and the two switches (owners and admins)
 *
 * Who: sending needs the project's settings (owners, admins, the project's leads). Receiving needs to be
 * able to start a project (not a guest) or to edit the chosen folder. Both organisations can turn it off.
 * An agent copies on its own; a move asked by an agent waits for the person on the receiving side.
 */

const SCHEMA = `
CREATE TABLE IF NOT EXISTS transfers_out (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  folder_id TEXT NOT NULL,
  name TEXT NOT NULL,
  mode TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  status TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  bytes INTEGER NOT NULL DEFAULT 0,
  to_name TEXT,
  result_url TEXT,
  by_user TEXT NOT NULL,
  by_agent TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  done_at TEXT
);
CREATE TABLE IF NOT EXISTS transfers_in (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  email TEXT NOT NULL,
  ticket TEXT NOT NULL,
  name TEXT NOT NULL,
  mode TEXT NOT NULL,
  from_name TEXT NOT NULL,
  from_url TEXT NOT NULL,
  transfer_id TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL,
  by_agent TEXT,
  result TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  done_at TEXT
);
`;

/** How long a project waits to be fetched: long enough for the person to come back and accept a move. */
const KEEP_DAYS = 7;
export const SETTING_SEND = "transfers.send";
export const SETTING_RECEIVE = "transfers.receive";

interface OutRow {
  id: string;
  workspace_id: string;
  folder_id: string;
  name: string;
  mode: "copy" | "move";
  token_hash: string;
  status: "ready" | "fetched" | "done" | "expired";
  count: number;
  bytes: number;
  to_name: string | null;
  result_url: string | null;
  by_user: string;
  by_agent: string | null;
  created_at: string;
  expires_at: string;
  done_at: string | null;
}

interface InRow {
  id: string;
  workspace_id: string;
  email: string;
  ticket: string;
  name: string;
  mode: "copy" | "move";
  from_name: string;
  from_url: string;
  transfer_id: string;
  status: "waiting" | "done" | "failed";
  by_agent: string | null;
  result: string | null;
  created_at: string;
  expires_at: string;
  done_at: string | null;
}

export interface TransferRouteDeps {
  db: DatabaseSync;
  store: Store;
  library: Library;
  transfers: Transfers;
  actor: (req: Request) => Promise<Actor | null>;
  form: express.RequestHandler;
  sameOrigin: express.RequestHandler;
  publicUrl: string;
  dataDir: string;
  /** This organisation's hub, when it has one (hosted, or a self-host its owner linked). */
  hub: () => HubSide | null;
  orgName: () => string;
  fetch?: typeof fetch;
}

const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const days = (n: number) => new Date(Date.now() + n * 86400_000).toISOString();
const isAdmin = (a: Actor) => a.role === "owner" || a.role === "admin";
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n > 1 ? many : one}`;

function disposition(name: string): string {
  const ascii = name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

const STYLE = `<style>
.tr{max-width:560px}.tr h1{margin:0 0 4px}.tr .sub{color:var(--d-ink-2);margin:0 0 20px}
.tr .opt{display:flex;gap:10px;align-items:flex-start;padding:12px 14px;border:1px solid var(--d-line);border-radius:8px;margin:0 0 8px;cursor:pointer}
.tr .opt:has(input:checked){border-color:var(--d-ink)}.tr .opt b{font-weight:500;display:block}.tr .opt span{color:var(--d-ink-2);font-size:13px}
.tr .opt input{margin-top:3px}.tr h2{font-family:var(--d-font);font-size:13px;font-weight:500;color:var(--d-ink-2);margin:20px 0 8px;text-transform:none}
.tr .acts .btn{width:auto}.tr .acts{display:flex;gap:8px;align-items:center;margin-top:20px;flex-wrap:wrap}.tr .note{color:var(--d-ink-2);font-size:13px;margin:12px 0 0}
.tr .done{padding:12px 14px;border-radius:8px;background:var(--d-hover);margin:0 0 12px}.tr ul.notes{color:var(--d-ink-2);font-size:13px;padding-left:18px}
.tr select{width:100%;padding:8px 28px 8px 10px;border-radius:8px;font:inherit;background-color:transparent}
.tr .busy{display:none;color:var(--d-ink-2);font-size:13px}.tr form.wait .busy{display:inline}.tr form.wait button{opacity:.5;pointer-events:none}
.tr table{width:100%;border-collapse:collapse;font-size:13px}.tr td,.tr th{text-align:left;padding:6px 4px;border-bottom:1px solid var(--d-line);font-weight:400}.tr th{color:var(--d-ink-2)}
</style>`;

const WAIT_JS = `<script>document.querySelectorAll("form[data-wait]").forEach(f=>f.addEventListener("submit",()=>f.classList.add("wait")));</script>`;

export function mountTransfers(app: Express, deps: TransferRouteDeps): void {
  const { db, store, library, transfers } = deps;
  db.exec(SCHEMA);
  const fetcher = deps.fetch ?? fetch;
  const dir = join(deps.dataDir === ":memory:" ? (process.env.TMPDIR ?? "/tmp") : deps.dataDir, "transfers");
  mkdirSync(dir, { recursive: true });
  const fileOf = (id: string) => join(dir, `${id}.${BUNDLE_EXT}`);
  const allowed = (key: string) => store.getSetting(key) !== "off";
  const viewer = (a: Actor) => ({ userId: a.user.id, workspaceId: a.workspaceId, role: a.role });

  // Old bundles go after a week, fetched or not.
  const sweep = () => {
    const now = new Date().toISOString();
    for (const r of db.prepare("SELECT id FROM transfers_out WHERE expires_at < ? AND status != 'expired'").all(now) as { id: string }[]) {
      rmSync(fileOf(r.id), { force: true });
      db.prepare("UPDATE transfers_out SET status = 'expired' WHERE id = ?").run(r.id);
    }
  };
  sweep();
  setInterval(sweep, 3600_000).unref?.();

  const fail = (res: Response, error: unknown, json: boolean) => {
    const status = error instanceof TransferError ? error.status : (error as { status?: number })?.status && Number((error as { status: number }).status) < 500 ? Number((error as { status: number }).status) : 500;
    const message = error instanceof Error ? error.message : String(error);
    if (status >= 500) console.error("transfer:", error);
    if (json) return res.status(status).json({ error: message });
    res.status(status).send(page({ title: tr("Envoyer"), body: `<div class="tr">${errorBox(message)}</div>` }));
  };

  // ---------- the person's other organisations, from the hub ----------
  const orgsOf = async (a: Actor): Promise<OrgLink[] | null> => {
    const hub = deps.hub();
    if (!hub) return null;
    try {
      const r = await fetcher(`${hub.url}/id/cells/orgs?email_hash=${emailHash(a.user.email)}`, { headers: { authorization: `Bearer ${hub.cellToken}` }, signal: AbortSignal.timeout(8000) });
      if (!r.ok) return null;
      return ((await r.json()) as { orgs: OrgLink[] }).orgs.filter((o) => !o.current && o.cell);
    } catch {
      return null;
    }
  };

  /** Builds the bundle, keeps it a week, and asks the hub for the receiving organisation's ticket. */
  const send = async (a: Actor, input: { folder: string; to: string; mode: string }) => {
    if (!allowed(SETTING_SEND)) throw new TransferError(403, tr("Cette organisation ne permet pas d'envoyer des projets ailleurs (Réglages > Envois)."));
    const hub = deps.hub();
    if (!hub) throw new TransferError(409, tr("Cette Dada Page n'est pas reliée à un compte Dada Page : téléchargez le projet en fichier .dada, puis importez-le de l'autre côté."));
    const folder = library.findFolder(viewer(a), input.folder);
    if (!folder) throw new TransferError(404, tr("Projet ou dossier introuvable."));
    const mode = input.mode === "move" ? "move" : "copy";
    const orgs = (await orgsOf(a)) ?? [];
    const key = input.to.trim().toLowerCase();
    const to = orgs.find((o) => o.cell === input.to || o.name.toLowerCase() === key || hostOf(o.url).startsWith(`${key}.`) || hostOf(o.url) === key);
    if (!to?.cell) {
      const list = orgs.map((o) => o.name).join(", ");
      throw new TransferError(404, list ? tr`Organisation inconnue. Les vôtres : ${list}.` : tr("Vous n'avez pas d'autre organisation reliée à ce compte."));
    }
    const bundle = await transfers.build(a, folder.id, { org: deps.orgName() });
    const zip = packBundle(bundle);
    const id = `tro_${randomBytes(10).toString("hex")}`;
    const token = newTransferToken();
    writeFileSync(fileOf(id), zip);
    const count = bundle.manifest.items.length;
    db.prepare(
      "INSERT INTO transfers_out (id, workspace_id, folder_id, name, mode, token_hash, status, count, bytes, to_name, by_user, by_agent, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, 'ready', ?, ?, ?, ?, ?, ?, ?)",
    ).run(id, a.workspaceId, folder.id, folder.name, mode, hash(token), count, zip.length, to.name, a.user.id, a.agent?.name ?? null, new Date().toISOString(), days(KEEP_DAYS));
    const r = await fetcher(`${hub.url}/id/cells/transfer`, {
      method: "POST",
      headers: { authorization: `Bearer ${hub.cellToken}`, "content-type": "application/json" },
      body: JSON.stringify({ email: a.user.email, to: to.cell, transfer: { id, token, name: folder.name, mode, count, agent: a.agent?.name ?? null } }),
      signal: AbortSignal.timeout(10_000),
    }).catch(() => null);
    const out = r ? ((await r.json().catch(() => ({}))) as { receive_url?: string; ticket?: string; error?: string }) : {};
    if (!r?.ok || !out.receive_url || !out.ticket) {
      rmSync(fileOf(id), { force: true });
      db.prepare("DELETE FROM transfers_out WHERE id = ?").run(id);
      throw new TransferError(502, out.error === "not_member" ? tr`Vous n'êtes pas membre de « ${to.name} ».` : tr("Le compte Dada Page n'a pas répondu. Réessayez dans un instant."));
    }
    return {
      transfer_id: id,
      receive_url: out.receive_url,
      ticket: out.ticket,
      to: { name: to.name },
      mode,
      name: folder.name,
      count,
      skipped: bundle.manifest.skipped.length,
      // What stays behind, to tell the person now (the arrival says it again).
      left: [...bundle.manifest.skipped.map((x) => tr`« ${x.title} » n'a pas pu être lu : ${x.reason}.`), ...(bundle.manifest.left ?? [])],
    };
  };

  // ======================= sending =======================

  app.get("/id/transfer/send/:folder", async (req, res) => {
    const a = await deps.actor(req);
    if (!a) return res.redirect(`/id/login?next=${encodeURIComponent(req.originalUrl)}`);
    const embed = req.query.embed === "1";
    const folder = library.findFolder(viewer(a), String(req.params.folder));
    if (!folder) return fail(res, new TransferError(404, tr("Projet ou dossier introuvable.")), false);
    const what = folder.parent_id ? tr("dossier") : tr("projet");
    let body: string;
    if (!transfers.canSend(a, folder)) {
      body = errorBox(tr`Seuls les propriétaires, les admins et les responsables du ${what} peuvent l'envoyer vers une autre organisation.`);
    } else if (!allowed(SETTING_SEND)) {
      body = errorBox(tr("Cette organisation ne permet pas d'envoyer des projets ailleurs.")) + (isAdmin(a) ? tr`<p class="note"><a href="/id/transfers">Changer ce réglage</a></p>` : "");
    } else {
      const orgs = await orgsOf(a);
      const file = tr`<a class="btn ghost" href="/id/transfer/file/${esc(folder.id)}" download>Télécharger en fichier .dada</a>`;
      if (!orgs || !orgs.length) {
        body = tr`<p class="lead">${
          orgs === null
            ? tr("Cette Dada Page n'est pas reliée à un compte Dada Page.")
            : tr("Vous n'avez pas d'autre organisation sur votre compte Dada Page.")
        } Téléchargez le ${what} en fichier .dada, puis importez-le dans l'autre organisation (Envois &gt; Importer).</p><div class="acts">${file}</div>${planHtml(a, folder.id)}`;
      } else {
        const radios = orgs
          .map((o, i) => `<label class="opt"><input type="radio" name="to" value="${esc(o.cell)}"${i === 0 ? " checked" : ""}><div><b>${esc(o.name)}</b><span>${esc(hostOf(o.url))}</span></div></label>`)
          .join("");
        body = tr`<form method="post" action="/id/transfer/send/${esc(folder.id)}" target="_top" data-wait>
<h2>Vers</h2>${radios}
<h2>Comment</h2>
<label class="opt"><input type="radio" name="mode" value="copy" checked><div><b>Copier</b><span>Une copie part. L'original reste ici, inchangé.</span></div></label>
<label class="opt"><input type="radio" name="mode" value="move"><div><b>Déplacer</b><span>Le ${what} part. Ici, il est rangé dans les archives : rien n'est effacé.</span></div></label>
<div class="acts"><button class="btn primary" type="submit">Envoyer</button>${file}<span class="busy">Préparation du ${what}…</span></div>
${planHtml(a, folder.id)}
</form>${WAIT_JS}`;
      }
    }
    res.set("Cache-Control", "no-store").send(page({ title: tr("Envoyer vers une organisation"), user: a.user, embed, body: tr`${STYLE}<div class="tr"><h1>Envoyer vers une organisation</h1><p class="sub">${esc(folder.name)}</p>${body}</div>` }));
  });

  // What will travel and what will not, said before anything is sent.
  app.get("/id/api/transfers/plan", async (req, res) => {
    const a = await deps.actor(req);
    if (!a) return res.status(401).json({ error: "Sign in first." });
    try {
      const folder = library.findFolder(viewer(a), String(req.query.folder ?? ""));
      if (!folder) throw new TransferError(404, tr("Projet ou dossier introuvable."));
      res.json(transfers.plan(a, folder.id));
    } catch (error) {
      fail(res, error, true);
    }
  });

  app.post("/id/transfer/send/:folder", deps.form, deps.sameOrigin, async (req, res) => {
    const a = await deps.actor(req);
    if (!a) return res.redirect("/id/login");
    try {
      const r = await send(a, { folder: String(req.params.folder), to: String(req.body?.to ?? ""), mode: String(req.body?.mode ?? "copy") });
      res.redirect(303, r.receive_url);
    } catch (error) {
      fail(res, error, false);
    }
  });

  app.post("/id/api/transfers", express.json({ limit: "16kb" }), async (req, res) => {
    const a = await deps.actor(req);
    if (!a) return res.status(401).json({ error: "Sign in first." });
    try {
      const b = (req.body ?? {}) as { folder?: unknown; to?: unknown; mode?: unknown };
      if (typeof b.folder !== "string" || typeof b.to !== "string") return res.status(400).json({ error: "Give folder (project path or id) and to (organisation)." });
      res.json(await send(a, { folder: b.folder, to: b.to, mode: String(b.mode ?? "copy") }));
    } catch (error) {
      fail(res, error, true);
    }
  });

  // The person's organisations, for agents choosing where to send.
  app.get("/id/api/transfers/orgs", async (req, res) => {
    const a = await deps.actor(req);
    if (!a) return res.status(401).json({ error: "Sign in first." });
    const orgs = await orgsOf(a);
    res.json({ linked: orgs !== null, orgs: (orgs ?? []).map((o) => ({ name: o.name, id: o.cell, host: hostOf(o.url) })), send: allowed(SETTING_SEND), receive: allowed(SETTING_RECEIVE) });
  });

  app.get("/id/transfer/file/:folder", async (req, res) => {
    const a = await deps.actor(req);
    if (!a) return res.redirect(`/id/login?next=${encodeURIComponent(req.originalUrl)}`);
    try {
      if (!allowed(SETTING_SEND)) throw new TransferError(403, tr("Cette organisation ne permet pas d'envoyer des projets ailleurs."));
      const folder = library.findFolder(viewer(a), String(req.params.folder));
      if (!folder) throw new TransferError(404, tr("Projet ou dossier introuvable."));
      const bundle = await transfers.build(a, folder.id, { org: deps.orgName() });
      const date = new Date().toISOString().slice(0, 10);
      res
        .set("Content-Type", "application/zip")
        .set("Content-Disposition", disposition(`${folder.name.replace(/[\\/:*?"<>|]+/g, " ").trim() || tr("Projet")} - ${date}.${BUNDLE_EXT}`))
        .set("Cache-Control", "no-store")
        .send(Buffer.from(packBundle(bundle)));
    } catch (error) {
      fail(res, error, false);
    }
  });

  /** The transfer named by the URL, if the secret matches. */
  const byToken = (req: Request): OutRow | null => {
    const auth = req.get("authorization") ?? "";
    const row = db.prepare("SELECT * FROM transfers_out WHERE id = ?").get(String(req.params.id)) as OutRow | undefined;
    if (!row || !auth.startsWith("Bearer ") || hash(auth.slice(7).trim()) !== row.token_hash) return null;
    if (row.status === "expired" || row.expires_at < new Date().toISOString()) return null;
    return row;
  };

  // Org-to-org calls carry a token; still cap them per address.
  const peerLimit = rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: "draft-8", legacyHeaders: false, validate: { trustProxy: false } });
  app.get("/id/transfers/:id/bundle", peerLimit, (req, res) => {
    const row = byToken(req);
    if (!row) return res.status(404).json({ error: "not found" });
    try {
      statSync(fileOf(row.id));
    } catch {
      return res.status(404).json({ error: "not found" });
    }
    if (row.status === "ready") db.prepare("UPDATE transfers_out SET status = 'fetched' WHERE id = ?").run(row.id);
    res.set("Content-Type", "application/zip").set("Cache-Control", "no-store").send(readFileSync(fileOf(row.id)));
  });

  app.post("/id/transfers/:id/done", peerLimit, express.json({ limit: "16kb" }), (req, res) => {
    const row = byToken(req);
    if (!row) return res.status(404).json({ error: "not found" });
    if (row.status === "done") return res.json({ ok: true, already: true });
    const url = typeof req.body?.url === "string" && /^https?:\/\//.test(req.body.url) ? String(req.body.url) : null;
    const toName = row.to_name ?? tr("une autre organisation");
    let retired = false;
    if (row.mode === "move") {
      const member = store.membership(row.workspace_id, row.by_user);
      const user = store.userById(row.by_user);
      if (member && user) {
        const date = new Date().toLocaleDateString(locale(), { timeZone: "Europe/Paris" });
        transfers.retireOriginal({ user, workspaceId: row.workspace_id, role: member.role, agent: null }, row.folder_id, tr`Déplacé vers ${toName} le ${date}${url ? ` : ${url}` : ""}.`);
        retired = true;
      }
    }
    db.prepare("UPDATE transfers_out SET status = 'done', result_url = ?, done_at = ? WHERE id = ?").run(url, new Date().toISOString(), row.id);
    rmSync(fileOf(row.id), { force: true });
    res.json({ ok: true, retired });
  });

  // ======================= receiving =======================

  const keepTicket = async (a: Actor, raw: string): Promise<InRow> => {
    if (!allowed(SETTING_RECEIVE)) throw new TransferError(403, tr("Cette organisation ne reçoit pas de projets d'autres organisations (Réglages > Envois)."));
    const hub = deps.hub();
    const t: TransferTicket | null = hub ? await readTransferTicket(hub.cellToken, hub.cellId, raw) : null;
    if (!t) throw new TransferError(400, tr("Ce lien d'envoi n'est plus valable (15 minutes). Renvoyez le projet depuis l'organisation de départ."));
    if (t.email.toLowerCase() !== a.user.email.toLowerCase()) throw new TransferError(403, tr`Ce projet a été envoyé par ${t.email}. Connectez-vous avec ce compte pour le recevoir.`);
    const existing = db.prepare("SELECT * FROM transfers_in WHERE transfer_id = ?").get(t.transfer_id) as InRow | undefined;
    if (existing) return existing;
    const id = `tri_${randomBytes(10).toString("hex")}`;
    db.prepare(
      "INSERT INTO transfers_in (id, workspace_id, email, ticket, name, mode, from_name, from_url, transfer_id, status, by_agent, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'waiting', ?, ?, ?)",
    ).run(id, a.workspaceId, a.user.email, t.token, t.name, t.mode, t.from.name, t.from.url, t.transfer_id, t.agent, new Date().toISOString(), days(KEEP_DAYS));
    return db.prepare("SELECT * FROM transfers_in WHERE id = ?").get(id) as unknown as InRow;
  };

  /** Fetches the project from the sender, makes it here, and tells the sender. */
  const receive = async (a: Actor, row: InRow, parentId: string | null): Promise<ImportResult> => {
    if (row.status === "done" && row.result) return JSON.parse(row.result) as ImportResult;
    if (row.expires_at < new Date().toISOString()) throw new TransferError(410, tr("Cet envoi a expiré (7 jours). Renvoyez le projet depuis l'organisation de départ."));
    if (!transfers.canReceive(a, parentId)) throw new TransferError(403, tr("Votre rôle ne permet pas d'ajouter un projet ici."));
    const auth = { authorization: `Bearer ${row.ticket}` };
    const r = await fetcher(`${row.from_url}/id/transfers/${encodeURIComponent(row.transfer_id)}/bundle`, { headers: auth, signal: AbortSignal.timeout(10 * 60_000) }).catch(() => null);
    if (!r?.ok) throw new TransferError(502, tr`« ${row.from_name} » n'a pas donné le projet. Il a peut-être déjà été reçu, ou a expiré.`);
    const bundle = unpackBundle(new Uint8Array(await r.arrayBuffer()));
    const result = await transfers.import(a, bundle, { parentId });
    db.prepare("UPDATE transfers_in SET status = 'done', result = ?, done_at = ? WHERE id = ?").run(JSON.stringify(result), new Date().toISOString(), row.id);
    // Best effort: the project is here whatever the sender answers. A move archives the original there.
    const done = await fetcher(`${row.from_url}/id/transfers/${encodeURIComponent(row.transfer_id)}/done`, {
      method: "POST",
      headers: { ...auth, "content-type": "application/json" },
      body: JSON.stringify({ url: result.url, counts: result.counts }),
      signal: AbortSignal.timeout(15_000),
    }).catch(() => null);
    if (row.mode === "move" && !done?.ok) result.notes.push(tr`L'original n'a pas pu être archivé dans « ${row.from_name} » : faites-le à la main.`);
    return result;
  };

  const planHtml = (a: Actor, folderId: string): string => {
    try {
      const p = transfers.plan(a, folderId);
      const li = (lines: string[]) => lines.map((l) => `<li>${esc(l)}</li>`).join("");
      return tr`<h2>Ce qui part</h2><ul class="notes">${li(p.travels)}</ul><h2>Ce qui reste ici</h2><ul class="notes">${li(p.stays)}</ul>`;
    } catch {
      return "";
    }
  };

  const resultHtml = (r: ImportResult, row: { from_name: string; mode: string }) => {
    const parts = [
      r.counts.folders! > 1 ? plural(r.counts.folders! - 1, tr("sous-dossier")) : "",
      r.counts.page ? plural(r.counts.page, tr("page Web"), tr("pages Web")) : "",
      r.counts.deck ? plural(r.counts.deck, "deck") : "",
      r.counts.write ? plural(r.counts.write, "doc") : "",
      r.counts.sheet ? plural(r.counts.sheet, "sheet") : "",
      r.counts.board ? plural(r.counts.board, "canvas", "canvas") : "",
      r.counts.media ? plural(r.counts.media, tr("image des pages"), tr("images des pages")) : "",
      r.counts.library ? plural(r.counts.library, tr("média de la médiathèque"), tr("médias de la médiathèque")) : "",
      r.counts.tasks ? plural(r.counts.tasks, tr("tâche")) : "",
    ].filter(Boolean);
    return tr`<div class="done"><b>« ${esc(r.name)} » est arrivé${row.from_name ? tr` de ${esc(row.from_name)}` : ""}.</b><br>${esc(parts.join(", ") || tr("Dossier vide"))}.${row.mode === "move" ? tr(" L'original est rangé dans les archives de l'organisation de départ.") : ""}</div>
${r.notes.length ? tr`<h2>À savoir</h2><ul class="notes">${r.notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>` : ""}
<div class="acts"><a class="btn primary" href="${esc(r.url)}">Ouvrir</a></div>`;
  };

  /** Projects where the person may add a folder, for « Où ». */
  const targets = (a: Actor) =>
    library
      .tree(viewer(a))
      .folders.filter((f) => !f.parent_id && !f.archived_at && library.allowed(viewer(a), f.id, "edit"))
      .sort((x, y) => x.name.localeCompare(y.name, "fr"));

  app.get("/id/transfer/receive", async (req, res) => {
    const a = await deps.actor(req);
    if (!a) return res.redirect(`/id/login?next=${encodeURIComponent(req.originalUrl)}`);
    try {
      const row = await keepTicket(a, String(req.query.ticket ?? ""));
      res.redirect(303, `/id/transfer/in/${row.id}`);
    } catch (error) {
      fail(res, error, false);
    }
  });

  app.get("/id/transfer/in/:id", async (req, res) => {
    const a = await deps.actor(req);
    if (!a) return res.redirect(`/id/login?next=${encodeURIComponent(req.originalUrl)}`);
    const row = db.prepare("SELECT * FROM transfers_in WHERE id = ? AND workspace_id = ?").get(String(req.params.id), a.workspaceId) as InRow | undefined;
    if (!row || row.email.toLowerCase() !== a.user.email.toLowerCase()) return fail(res, new TransferError(404, tr("Envoi introuvable.")), false);
    let body: string;
    if (row.status === "done" && row.result) body = resultHtml(JSON.parse(row.result) as ImportResult, row);
    else {
      const options = targets(a)
        .map((f) => tr`<option value="${esc(f.id)}">Dans « ${esc(f.name)} »</option>`)
        .join("");
      const verb = row.mode === "move" ? tr("Déplacer") : tr("Copier");
      body = tr`<p class="lead">${esc(row.by_agent ? tr`${row.by_agent} propose de` : tr("Vous allez"))} ${row.mode === "move" ? tr("déplacer") : tr("copier")} « ${esc(row.name)} » depuis <b>${esc(row.from_name || hostOf(row.from_url))}</b> vers cette organisation.${
        row.mode === "move" ? tr(" Une fois reçu, l'original sera rangé dans les archives de l'organisation de départ.") : ""
      }</p>
<form method="post" action="/id/transfer/in/${esc(row.id)}" data-wait>
<h2>Où</h2><select name="folder"${a.role === "guest" ? "" : ""}>${a.role === "guest" ? "" : tr`<option value="">Nouveau projet</option>`}${options}</select>
<div class="acts"><button class="btn primary" type="submit">${verb} ici</button><a class="btn ghost" href="/">Plus tard</a><span class="busy">Réception… cela peut prendre une minute.</span></div>
<p class="note">Valable jusqu'au ${esc(new Date(row.expires_at).toLocaleDateString(locale(), { timeZone: "Europe/Paris" }))}.</p>
</form>${WAIT_JS}`;
    }
    res.set("Cache-Control", "no-store").send(page({ title: tr("Recevoir un projet"), user: a.user, body: tr`${STYLE}<div class="tr"><h1>Recevoir un projet</h1><p class="sub">${esc(row.name)}</p>${body}</div>` }));
  });

  app.post("/id/transfer/in/:id", deps.form, deps.sameOrigin, async (req, res) => {
    const a = await deps.actor(req);
    if (!a) return res.redirect("/id/login");
    const row = db.prepare("SELECT * FROM transfers_in WHERE id = ? AND workspace_id = ?").get(String(req.params.id), a.workspaceId) as InRow | undefined;
    if (!row || row.email.toLowerCase() !== a.user.email.toLowerCase()) return fail(res, new TransferError(404, tr("Envoi introuvable.")), false);
    try {
      await receive(a, row, typeof req.body?.folder === "string" && req.body.folder ? req.body.folder : null);
      res.redirect(303, `/id/transfer/in/${row.id}`);
    } catch (error) {
      db.prepare("UPDATE transfers_in SET status = CASE WHEN status = 'done' THEN status ELSE 'waiting' END WHERE id = ?").run(row.id);
      fail(res, error, false);
    }
  });

  app.post("/id/api/transfers/receive", express.json({ limit: "16kb" }), async (req, res) => {
    const a = await deps.actor(req);
    if (!a) return res.status(401).json({ error: "Sign in first." });
    try {
      const raw = String(req.body?.ticket ?? "").trim();
      const ticket = raw.includes("ticket=") ? (new URL(raw, deps.publicUrl).searchParams.get("ticket") ?? "") : raw;
      const row = await keepTicket(a, ticket);
      const confirmUrl = `${deps.publicUrl}/id/transfer/in/${row.id}`;
      // A move asked by an agent: the person accepts it here (the original leaves the other organisation).
      if (row.mode === "move" && a.agent && row.status !== "done") {
        return res.json({ status: "waiting_for_person", confirm_url: confirmUrl, message: `Moving « ${row.name} » needs the person: give them this link to accept it. It stays valid ${KEEP_DAYS} days.` });
      }
      let parentId: string | null = null;
      if (typeof req.body?.folder === "string" && req.body.folder.trim()) {
        const f = library.findFolder(viewer(a), req.body.folder.trim());
        if (!f) return res.status(404).json({ error: "Folder not found here. Use list_folders, or leave folder out for a new project." });
        parentId = f.id;
      }
      const result = await receive(a, row, parentId);
      res.json({ status: "done", ...result });
    } catch (error) {
      fail(res, error, true);
    }
  });

  app.get("/id/transfer/import", async (req, res) => {
    const a = await deps.actor(req);
    if (!a) return res.redirect(`/id/login?next=${encodeURIComponent(req.originalUrl)}`);
    const embed = req.query.embed === "1";
    const options = targets(a)
      .map((f) => tr`<option value="${esc(f.id)}">Dans « ${esc(f.name)} »</option>`)
      .join("");
    const body = allowed(SETTING_RECEIVE)
      ? tr`<p class="lead">Un projet téléchargé depuis une autre Dada Page (fichier .dada).</p>
<form id="imp"><h2>Fichier</h2><input type="file" name="file" accept=".${BUNDLE_EXT},application/zip" required>
<h2>Où</h2><select name="folder">${a.role === "guest" ? "" : tr`<option value="">Nouveau projet</option>`}${options}</select>
<div class="acts"><button class="btn primary" type="submit">Importer</button><span class="busy">Import… cela peut prendre une minute.</span></div></form>
<div id="out"></div>
<script>
const f=document.getElementById("imp"),out=document.getElementById("out");
f.addEventListener("submit",async e=>{e.preventDefault();const file=f.file.files[0];if(!file)return;f.classList.add("wait");out.textContent="";
try{const r=await fetch("/id/api/transfers/import?folder="+encodeURIComponent(f.folder.value),{method:"POST",headers:{"content-type":"application/octet-stream"},body:file});
const j=await r.json();if(!r.ok)throw new Error(j.error||(${JSON.stringify(tr("Erreur"))}+" "+r.status));top.location.href=j.url;}catch(err){const d=document.createElement("div");d.className="error";d.textContent=err.message;out.append(d);f.classList.remove("wait");}});
</script>`
      : errorBox(tr("Cette organisation ne reçoit pas de projets d'autres organisations."));
    res.set("Cache-Control", "no-store").send(page({ title: tr("Importer un projet"), user: a.user, embed, body: tr`${STYLE}<div class="tr"><h1>Importer un projet</h1>${body}</div>` }));
  });

  app.post("/id/api/transfers/import", express.raw({ type: "application/octet-stream", limit: "1gb" }), async (req, res) => {
    const a = await deps.actor(req);
    if (!a) return res.status(401).json({ error: "Sign in first." });
    try {
      if (!allowed(SETTING_RECEIVE)) throw new TransferError(403, tr("Cette organisation ne reçoit pas de projets d'autres organisations."));
      if (!Buffer.isBuffer(req.body) || !req.body.length) throw new TransferError(400, tr("Envoyez le fichier .dada."));
      const folder = typeof req.query.folder === "string" && req.query.folder ? library.findFolder(viewer(a), req.query.folder) : null;
      if (req.query.folder && !folder) throw new TransferError(404, tr("Dossier d'arrivée introuvable."));
      const result = await transfers.import(a, unpackBundle(new Uint8Array(req.body)), { parentId: folder?.id ?? null });
      res.json(result);
    } catch (error) {
      fail(res, error, true);
    }
  });

  // ======================= the page « Envois » =======================

  app.get("/id/transfers", async (req, res) => {
    const a = await deps.actor(req);
    if (!a) return res.redirect(`/id/login?next=${encodeURIComponent(req.originalUrl)}`);
    const embed = req.query.embed === "1";
    const outs = db.prepare("SELECT * FROM transfers_out WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 30").all(a.workspaceId) as unknown as OutRow[];
    const ins = db.prepare("SELECT * FROM transfers_in WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 30").all(a.workspaceId) as unknown as InRow[];
    const date = (s: string) => new Date(s).toLocaleDateString(locale(), { timeZone: "Europe/Paris", day: "numeric", month: "short" });
    const state: Record<string, string> = { ready: tr("En attente"), fetched: tr("En cours"), done: tr("Reçu"), expired: tr("Expiré"), waiting: tr("À accepter"), failed: tr("Échec") };
    const switches = isAdmin(a)
      ? tr`<h2>Réglages</h2><form method="post" action="/id/transfers/settings">
<label class="opt"><input type="checkbox" name="send" value="on"${allowed(SETTING_SEND) ? " checked" : ""}><div><b>Envoyer vers d'autres organisations</b><span>Les responsables d'un projet peuvent le copier ou le déplacer ailleurs, eux ou leur agent.</span></div></label>
<label class="opt"><input type="checkbox" name="receive" value="on"${allowed(SETTING_RECEIVE) ? " checked" : ""}><div><b>Recevoir des projets</b><span>Les membres peuvent accepter un projet venu d'une autre organisation, ou importer un fichier .dada.</span></div></label>
<div class="acts"><button class="btn" type="submit">Enregistrer</button></div></form>`
      : "";
    const rowsOut = outs.map((r) => tr`<tr><td>${esc(r.name)}</td><td>${r.mode === "move" ? tr("Déplacé") : tr("Copié")} vers ${esc(r.to_name ?? "")}</td><td>${esc(state[r.status] ?? r.status)}</td><td>${esc(date(r.created_at))}</td></tr>`).join("");
    const rowsIn = ins
      .filter((r) => r.email.toLowerCase() === a.user.email.toLowerCase() || isAdmin(a))
      .map((r) => tr`<tr><td><a href="/id/transfer/in/${esc(r.id)}">${esc(r.name)}</a></td><td>de ${esc(r.from_name)}</td><td>${esc(state[r.status] ?? r.status)}</td><td>${esc(date(r.created_at))}</td></tr>`)
      .join("");
    const body = tr`${STYLE}<div class="tr"><h1>Envois entre organisations</h1><p class="sub">Copier ou déplacer un projet d'une organisation à l'autre : menu « … » d'un projet, puis « Envoyer vers une organisation ».</p>
<div class="acts"><a class="btn" href="/id/transfer/import">Importer un fichier .dada</a></div>
${rowsIn ? tr`<h2>Reçus</h2><table>${rowsIn}</table>` : ""}${rowsOut ? tr`<h2>Envoyés</h2><table>${rowsOut}</table>` : ""}${switches}</div>`;
    res.set("Cache-Control", "no-store").send(page({ title: tr("Envois"), user: a.user, embed, body }));
  });

  app.post("/id/transfers/settings", deps.form, deps.sameOrigin, async (req, res) => {
    const a = await deps.actor(req);
    if (!a || !isAdmin(a)) return res.status(403).send(page({ title: tr("Envois"), body: errorBox(tr("Réservé aux propriétaires et aux admins.")) }));
    store.setSetting(SETTING_SEND, req.body?.send === "on" ? "on" : "off");
    store.setSetting(SETTING_RECEIVE, req.body?.receive === "on" ? "on" : "off");
    res.redirect(303, "/id/transfers");
  });
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}
