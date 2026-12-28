import { randomBytes } from "node:crypto";
import { Readable } from "node:stream";
import express, { type Express, type Request, type Response } from "express";
import type { CloudJobs } from "./cloud-jobs.ts";
import { ConnectionError, type Connection, type Connections, type ProjectCloud, type Source } from "./connections.ts";
import type { Store } from "./db.ts";
import type { Drive } from "./drive.ts";
import { safeName, type Exporter } from "./export.ts";
import type { Folder, Item, Library, Viewer } from "./library.ts";
import { KEEP_CHOICES, type InstallBackup } from "./install-backup.ts";
import { attachment } from "./media.ts";
import type { Mediatheque } from "./mediatheque.ts";
import { esc, page } from "./views.ts";
import type { Actor } from "./work-routes.ts";
import { decimal, lang, tr, trScript } from "./lang/index.ts";

/**
 * Réglages > Outils reliés, a project's Drive (Réglages du projet > Stockage), and the API behind them.
 *
 *   GET  /id/connections                               the page (inside the app: ?embed=1)
 *   POST /id/connections/google-drive/start            off to Google; back on …/callback
 *   POST /id/connections/:id/remove                    cut a connection (Google is told to forget it)
 *   POST /id/connections/obsidian                      a new key for the Obsidian plugin (shown once)
 *   GET  /id/api/connections                           my connections (JSON)
 *   GET  /id/api/connections/:id/picker                what the Google Picker needs (the owner only)
 *   POST /id/api/connections/:id/sources {ids}         index picked Drive files
 *   DELETE /id/api/connections/:id/sources/:ext        stop finding one
 *   GET  /id/api/sources/search?q=                     find in my Drive files and notes
 *   GET  /id/api/sources/:id                           one, with its text
 *   GET  /id/api/mediatheque/items/:id/original        an original kept on a Drive
 *   POST /id/projects/:id/cloud                        a project's Drive: use, change, stop, back up now, send originals
 *   Obsidian plugin, with its key (Authorization: Bearer dpo_…):
 *   GET  /id/api/obsidian/me                           who the key is
 *   POST /id/api/obsidian/notes                        notes to find from Dada (and notes gone)
 *   GET  /id/api/obsidian/export?since=                Docs, Sheets, Decks and Canvases as Markdown
 */

export interface ConnectionRouteDeps {
  store: Store;
  library: Library;
  connections: Connections;
  /** Null when no Google client is set on this install. */
  drive: Drive | null;
  jobs: CloudJobs | null;
  /** The whole install's nightly backup, sent to a Drive an admin chose. */
  installBackup?: InstallBackup | null;
  /** update.sh runs from cron on this server: it can make the nightly archive. */
  updaterOnline?: () => boolean;
  mediatheque: Mediatheque;
  exporter: Exporter;
  actor: (req: Request) => Promise<Actor | null>;
  form: express.RequestHandler;
  sameOrigin: express.RequestHandler;
  publicUrl: string;
  /**
   * Hosted organisations: Google only sends people back to addresses it was told in advance, one by one.
   * They all come back to the account site, which passes them on to the organisation named in "state".
   */
  driveCallback?: { url: string; cell: string } | null;
  /** Dadaland's card (dadaland-routes.ts), shown first. */
  dadalandCard?: (a: Actor, req: Request) => Promise<string>;
}

const viewerOf = (a: Actor): Viewer => ({ userId: a.user.id, workspaceId: a.workspaceId, role: a.role });
/** Inside the app: asked with ?embed=1, or shown in a frame (Réglages > Outils reliés). */
const embedded = (req: Request) => req.query.embed === "1" || req.body?.embed === "1" || req.get("sec-fetch-dest") === "iframe";
const q = (req: Request) => (embedded(req) ? "?embed=1" : "");
const ago = (iso: string, now = Date.now()) => {
  const m = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
  if (m < 1) return tr("à l'instant");
  if (m < 60) return tr`il y a ${m} min`;
  const h = Math.round(m / 60);
  if (h < 48) return tr`il y a ${h} h`;
  return tr`il y a ${Math.round(h / 24)} jours`;
};
const weight = (n: number) => (n >= 1e9 ? tr`${decimal((n / 1e9).toFixed(1))} Go` : tr`${Math.max(1, Math.round(n / 1e6))} Mo`);
const driveFolderUrl = (id: string) => `https://drive.google.com/drive/folders/${encodeURIComponent(id)}`;

const DRIVE_ICON = `<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="#0066da" d="m3.4 19.3.9 1.6c.2.3.5.6.8.8l3.2-5.6H2c0 .4.1.7.3 1z"/><path fill="#00ac47" d="M12 8.4 8.8 2.8c-.3.2-.6.5-.8.8L2.3 13.5c-.2.3-.3.7-.3 1.1h6.3z"/><path fill="#ea4335" d="M18.9 21.7c.3-.2.6-.5.8-.8l.4-.6 1.8-3.1c.2-.3.3-.7.3-1h-6.3l1.3 2.7z"/><path fill="#00832d" d="M12 8.4 15.2 2.8c-.3-.2-.7-.3-1-.3H9.8c-.4 0-.7.1-1 .3z"/><path fill="#2684fc" d="M15.7 16.1H8.3l-3.2 5.6c.3.2.7.3 1 .3h11.8c.4 0 .7-.1 1-.3z"/><path fill="#ffba00" d="m18.9 8.9-2.9-5.1c-.2-.3-.5-.6-.8-.8L12 8.4l3.7 6.2H22c0-.4-.1-.7-.3-1.1z"/></svg>`;
const OBSIDIAN_ICON = `<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="#7c3aed" d="M16.9 21.6c-1.3.4-2.6-.6-3.8-.9-1.2-.3-3.1.2-4.2-.6-1.4-1-2.1-3.3-2.9-4.7-.4-.8-1.5-1.6-1.3-2.4.3-1.2 2.3-3.5 3-4.7.7-1.3.9-3.4 2.1-4.3 1-.7 3.1-1.6 4.2-1 1.3.8 2.6 3.3 3.3 4.6.6 1.2 2.4 2.9 2.4 4.2 0 1.6-1.7 4.6-2.1 6.1-.3 1.2.6 3.3-.7 3.7z"/><path fill="#c4b5fd" d="M9.4 5.6c.7-1 2.5-2 3.6-1.3 1 .7 2.1 2.6 2.6 3.7.5 1 1.8 2.6 1.6 3.6-.1.7-1.6 1.1-2.2 1.4-.8.4-2.1.9-2.7 1.6-.6.7-.5 2.1-1.1 2.7-.4.4-1.2-.3-1.4-.8-.6-1.1-1.4-3.1-1.2-4.3.2-1.5.1-5.2.8-6.6z" opacity=".55"/></svg>`;


const CSS = `<style>
.cx-desc{color:var(--d-ink-2,#555);margin:0 0 22px;font-size:14px;max-width:640px}
.cx-card{border:1px solid var(--d-line,#e6e3df);border-radius:12px;padding:16px 18px;margin:0 0 14px;max-width:720px}
.cx-head{display:flex;gap:12px;align-items:flex-start}.cx-head .t{flex:1;min-width:0}.cx-head h2{font:600 15px/1.35 var(--d-font);margin:1px 0 2px}
.cx-head p{margin:0;color:var(--d-ink-2,#555);font-size:13px;line-height:1.45}.cx-ic{flex:none;width:34px;height:34px;border-radius:9px;display:grid;place-items:center;background:var(--d-bg-2,#f6f4f1)}
.cx-acc{display:flex;gap:10px;align-items:center;border-top:1px solid var(--d-line,#e6e3df);margin-top:14px;padding-top:12px;flex-wrap:wrap}
.cx-who{flex:1;min-width:200px;font-size:14px;line-height:1.4;position:static}.cx-who b{display:block;font-weight:600}.cx-sub{display:block;color:var(--d-ink-3,#888);font-size:12px;margin-top:2px}
.cx-acc form{margin:0}.cx-dot{display:inline-block;width:7px;height:7px;border-radius:50%;background:#2f9e5b;margin-right:6px;vertical-align:1px}.cx-dot.bad{background:var(--d-accent,#d9634c)}
.cx-list{margin:10px 0 0;padding:0;list-style:none;font-size:13px}.cx-list li{display:flex;gap:8px;align-items:center;padding:5px 0;border-bottom:1px solid var(--d-line,#eee)}
.cx-list li:last-child{border-bottom:0}.cx-list a{color:inherit;text-decoration:none;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.cx-list a:hover{text-decoration:underline}
.cx-list small{color:var(--d-ink-3,#888)}.cx-list form{margin:0}
.cx-x{border:0;background:none;color:var(--d-ink-3,#888);cursor:pointer;font-size:15px;line-height:1;padding:2px 6px;border-radius:6px}.cx-x:hover{background:var(--d-bg-2,#f3f1ee);color:var(--d-ink,#222)}
.cx-sum{display:flex;align-items:center;gap:10px;font-size:13px;color:var(--d-ink-2,#555);padding:8px 0 2px}
.cx-link{border:0;background:none;padding:0;font:inherit;color:var(--d-accent,#d9634c);cursor:pointer}.cx-link:hover{text-decoration:underline}
.cx-dlg{border:1px solid var(--d-line,#e5e2dd);border-radius:12px;padding:0;width:min(560px,calc(100vw - 32px));max-height:min(70vh,640px);background:var(--d-bg,#fff);color:var(--d-ink,#222);box-shadow:0 12px 40px rgba(0,0,0,.18)}
.cx-dlg[open]{display:flex;flex-direction:column}.cx-dlg::backdrop{background:rgba(0,0,0,.3)}
.cx-dlg-head{display:flex;align-items:baseline;gap:10px;padding:14px 16px 10px;border-bottom:1px solid var(--d-line,#eee)}.cx-dlg-head .cx-sub{flex:1}
.cx-dlg .cx-list{margin:0;padding:4px 16px;overflow:auto;flex:1}.cx-dlg>.cx-note{margin:10px 16px 0}
.cx-dlg-foot{display:flex;align-items:center;gap:8px;padding:12px 16px;border-top:1px solid var(--d-line,#eee);margin-top:10px}.cx-dlg-foot form{margin:0}
.cx-note{font-size:12px;color:var(--d-ink-3,#888);margin:10px 0 0;line-height:1.5}
.cx-off{font-size:13px;color:var(--d-ink-2,#555);background:var(--d-bg-2,#f6f4f1);border-radius:8px;padding:10px 12px;margin-top:12px}
.cx-key{display:flex;gap:6px;margin:10px 0}.cx-key input{flex:1;font-family:ui-monospace,monospace;font-size:13px}
.cx-steps{margin:8px 0 0;padding-left:20px;font-size:13px;line-height:1.6;color:var(--d-ink-2,#555)}
.cx-new{display:flex;gap:8px;margin-top:12px;align-items:center}.cx-new input{max-width:240px;height:34px;margin:0;padding-top:0;padding-bottom:0;font-size:13px}
.cx-ok{font-size:13px;background:#eaf6ee;color:#1f6b3d;border-radius:8px;padding:9px 12px;margin:0 0 14px;max-width:720px}
.cx-err{font-size:13px;background:var(--d-accent-soft,#fbece8);color:var(--d-accent,#b4442f);border-radius:8px;padding:9px 12px;margin:0 0 14px;max-width:720px}
.cl-box{border:1px solid var(--d-line,#e6e3df);border-radius:12px;padding:14px 16px;margin:0 0 22px}
.cl-box h2{font:600 14px/1.35 var(--d-font);margin:0}.cl-top{display:flex;gap:10px;align-items:center}.cl-top .t{flex:1;min-width:0}.cl-top p{margin:2px 0 0;font-size:13px;color:var(--d-ink-2,#555)}
.cl-rows{margin-top:10px;font-size:13px}.cl-row{display:flex;gap:10px;align-items:center;padding:7px 0;border-top:1px solid var(--d-line,#eee);flex-wrap:wrap}
.cl-row b{font-weight:500;width:110px;flex:none}.cl-row span{flex:1;min-width:160px;color:var(--d-ink-2,#555)}.cl-row form{margin:0}
.cl-row .bad{color:var(--d-accent,#b4442f)}.cl-form{display:flex;flex-wrap:wrap;gap:10px 16px;align-items:center;margin-top:10px;font-size:13px}
.ib-form .cl-row{margin:0}.ib-form .cl-row b{color:var(--d-ink,inherit)}.ib-form .cl-row span{display:flex;gap:8px;align-items:center}.ib-form input{margin:0;flex:none;width:15px;height:15px;accent-color:var(--d-ink)}.ib-form select{margin:0;height:32px;font-size:13px;padding-top:0;padding-bottom:0;max-width:260px}.ib-save{padding:4px 0 12px 120px}
.ib-save{display:flex;align-items:center;gap:12px}.ib-msg{font-size:13px;color:var(--d-ink-2,#555)}.ib-msg.yes::before{content:"";display:inline-block;width:7px;height:7px;border-radius:50%;background:#2f9e5b;margin-right:6px;vertical-align:1px}.ib-msg.no{color:var(--d-accent,#b4442f)}
.ib-key{display:flex;align-items:center;height:34px;border:1px solid var(--d-line,#e6e3df);border-radius:var(--d-radius,6px);padding:0 3px 0 10px;max-width:440px}
.ib-key input{flex:1;min-width:0;border:0;background:none;outline:0;padding:0;margin:0;font:12px/1 var(--d-mono,monospace);color:var(--d-ink,#222);text-overflow:ellipsis}
.ib-key button{flex:none;width:28px;height:28px;display:grid;place-items:center;border:0;background:none;border-radius:var(--d-radius-sm,4px);color:var(--d-ink-2,#555);padding:0}.ib-key button:hover{background:var(--d-hover);color:var(--d-ink,#222)}
.ib-key [data-eye] .off,.ib-key.on [data-eye] .see{display:none}.ib-key.on [data-eye] .off{display:block}
.ib-last{margin-top:0}.ib-last .ib-key{margin:0}.ib-help{font-weight:400;margin:6px 0 0;font-size:12px;line-height:1.5;color:var(--d-ink-3,#888)}.ib-help summary{cursor:pointer}.ib-help code{overflow-wrap:anywhere}.cl-row.ib-top{align-items:flex-start}.cl-row.ib-top>b{line-height:34px}
@media (max-width:560px){.cl-row b{width:100%}.ib-save{padding-left:0}}
.cl-form label{display:flex;gap:6px;align-items:center}.cl-form select{max-width:260px}
</style>`;

export function mountConnections(app: Express, d: ConnectionRouteDeps): { cloudBlock: (a: Actor, project: Folder, req: Request) => string } {
  const { connections, drive } = d;
  const json = express.json({ limit: "25mb" });
  /** Google sign-ins waiting for their callback: state → who and where to go back. */
  const pending = new Map<string, { userId: string; workspaceId: string; verifier: string; back: string; at: number }>();
  const redirectUri = d.driveCallback?.url ?? `${d.publicUrl}/id/connections/google-drive/callback`;

  const need = async (req: Request, res: Response): Promise<Actor | null> => {
    const a = await d.actor(req);
    if (!a) {
      if (req.path.startsWith("/id/api/")) res.status(401).json({ error: tr("Connectez-vous d'abord.") });
      else res.redirect(`/id/login?next=${encodeURIComponent(req.originalUrl)}`);
      return null;
    }
    return a;
  };
  const fail = (res: Response, error: unknown) => {
    const status = error instanceof ConnectionError ? error.status : (error as { status?: number }).status ?? 500;
    const message = error instanceof Error ? error.message : String(error);
    if (status >= 500) console.error("[connections]", error);
    res.status(status).json({ error: message });
  };
  /** Only the person who made a connection uses it directly, never their agents. */
  const own = (a: Actor, id: string, provider?: Connection["provider"]): Connection => {
    const c = connections.get(id);
    if (!c || c.workspace_id !== a.workspaceId || c.user_id !== a.user.id || (provider && c.provider !== provider)) throw new ConnectionError(404, "Connexion inconnue.");
    return c;
  };
  const humanOnly = (a: Actor) => {
    if (a.agent) throw new ConnectionError(403, tr("Seule la personne peut relier ou couper une connexion, pas son agent."));
  };

  // ---------- the page ----------

  const projectsUsing = (c: Connection) =>
    connections
      .clouds()
      .filter((x) => x.connection_id === c.id)
      .map((x) => d.library.folder(x.project_id)?.name)
      .filter(Boolean) as string[];

  /**
   * The chosen files: one summary line ("12 fichiers retrouvables · Modifier") and a popup with the whole list.
   * A long list on the page itself is hard to read, so it lives in the popup.
   */
  const sourceList = (c: Connection, req: Request) => {
    const list = connections.sourcesOf(c.id);
    const drive_ = c.provider === "google-drive";
    if (!list.length && !drive_) return "";
    const n = list.length;
    const what = drive_ ? tr("fichier") : "note";
    const summary = n ? tr`${n} ${what}${n > 1 ? "s" : ""} retrouvable${n > 1 ? "s" : ""}` : tr`Aucun ${what} retrouvable`;
    const pick = drive_ && c.status === "active" && drive?.pickerReady ? tr`<button type="button" class="btn sm" data-pick="${esc(c.id)}">Ajouter des fichiers</button>` : "";
    const rows = list
      .map(
        (s) =>
          `<li><a href="${esc(s.url ?? "#")}" target="_blank" rel="noopener">${esc(s.path ? `${s.path}` : s.title)}</a><small>${s.modified_at ? esc(ago(s.modified_at)) : ""}</small>${
            drive_
              ? tr`<form method="post" action="/id/connections/${esc(c.id)}/sources/remove${q(req)}"><input type="hidden" name="ext" value="${esc(s.external_id)}"><button class="cx-x" title="Ne plus retrouver ce fichier" aria-label="Ne plus retrouver ${esc(s.title)}">×</button></form>`
              : ""
          }</li>`,
      )
      .join("");
    const all =
      drive_ && n
        ? tr`<form method="post" action="/id/connections/${esc(c.id)}/sources/remove${q(req)}" onsubmit="return confirm('Ne plus retrouver aucun de ces fichiers ? Rien n\\'est effacé sur le Drive.')"><input type="hidden" name="all" value="1"><button class="btn sm quiet">Tout retirer</button></form>`
        : "";
    const tip = pick ? tr`<p class="cx-note">Un dossier entier ne peut pas être choisi : ouvrez-le d'un double-clic, puis choisissez ses fichiers. Cmd+A (Ctrl+A sur PC) les prend tous d'un coup.</p>` : "";
    return tr`<div class="cx-sum"><span>${summary}</span>${n || pick ? tr`<button type="button" class="cx-link" data-open="cx-src-${esc(c.id)}">Modifier</button>` : ""}</div>
<dialog class="cx-dlg" id="cx-src-${esc(c.id)}"><div class="cx-dlg-head"><b>${drive_ ? tr("Fichiers retrouvables") : tr("Notes retrouvables")}</b><span class="cx-sub">${esc(c.account)} · ${summary}</span><button type="button" class="cx-x" data-close aria-label="Fermer">×</button></div>
${n ? `<ul class="cx-list">${rows}</ul>` : tr`<p class="cx-note">Choisissez des fichiers de votre Drive : Dada lit leur texte pour que vous et vos agents les retrouviez. Ils restent sur le Drive.</p>`}
${tip}<div class="cx-dlg-foot">${all}<span style="flex:1"></span>${pick}</div></dialog>`;
  };

  const DIALOG_JS = `<script>(()=>{document.querySelectorAll("[data-open]").forEach(b=>b.addEventListener("click",()=>document.getElementById(b.dataset.open)?.showModal()));
document.querySelectorAll(".cx-dlg").forEach(d=>{d.addEventListener("click",e=>{if(e.target===d||e.target.closest("[data-close]"))d.close()});});})();</script>`;

  const icon = (cls: string, paths: string) => `<svg class="${cls}" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
  const EYE = icon("see", `<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>`);
  const EYE_OFF = icon("off", `<path d="M4 4l16 16M9.9 5.8A9 9 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a16 16 0 0 1-2.9 3.6M6.4 7.3A15.6 15.6 0 0 0 2.5 12S6 18.5 12 18.5a9 9 0 0 0 4.5-1.2M10 10a2.8 2.8 0 0 0 4 4"/>`);
  const COPY = icon("cp", `<rect x="8.5" y="8.5" width="11.5" height="11.5" rx="2"/><path d="M15.5 8.5V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7.5a2 2 0 0 0 2 2h2.5"/>`);
  /**
   * The backup card without a page reload: saving says so next to the button, and the recovery key
   * stays masked in its own row. The key is only asked from the server on a click.
   */
  const BACKUP_JS = `<script>(()=>{const say=(t,c)=>{const m=document.getElementById("ib-msg");if(m){m.textContent=t;m.className="ib-msg "+(c||"")}};
document.addEventListener("submit",async e=>{const f=e.target;if(!f.classList.contains("ib-form"))return;e.preventDefault();const b=f.querySelector("button");b.disabled=true;say("Enregistrement…");
try{const r=await fetch(f.action,{method:"POST",credentials:"same-origin",headers:{accept:"application/json"},body:new URLSearchParams(new FormData(f))});const o=await r.json();if(!r.ok)throw new Error(o.error||r.status);
const next=document.createElement("div");next.innerHTML=o.live;document.getElementById("ib-live").replaceWith(next.firstElementChild);say("Enregistré","yes")}catch(err){say("Pas enregistré. "+(err instanceof TypeError?"Vérifiez la connexion, puis réessayez.":err.message),"no")}b.disabled=false});
document.addEventListener("change",e=>{if(e.target.closest(".ib-form"))say("Pas encore enregistré")});
let kept=null;const key=()=>kept||(kept=fetch("/id/connections/install-backup/key",{method:"POST",credentials:"same-origin"}).then(async r=>{const o=await r.json();if(!r.ok)throw new Error(o.error||r.status);document.getElementById("ib-first")?.remove();return o.key}).catch(e=>{kept=null;throw e}));
const mask="•".repeat(32);
document.addEventListener("click",async e=>{const b=e.target.closest(".ib-key button");if(!b)return;const box=b.parentElement,i=box.querySelector("input"),n=document.getElementById("ib-key-msg");
try{if(b.hasAttribute("data-eye")){const on=!box.classList.contains("on");i.value=on?await key():mask;box.classList.toggle("on",on);b.title=on?"Masquer la clé":"Afficher la clé";b.setAttribute("aria-label",b.title)}
else{if(window.ClipboardItem&&navigator.clipboard?.write)await navigator.clipboard.write([new ClipboardItem({"text/plain":key().then(k=>new Blob([k],{type:"text/plain"}))})]);else await navigator.clipboard.writeText(await key());n.textContent="Copiée. Rangez-la dans votre gestionnaire de mots de passe."}}
catch(err){n.textContent="La clé n'a pas pu être lue ou copiée. Affichez-la avec l'œil, puis copiez-la à la main."}});})();</script>`;

  const ib = d.installBackup ?? null;
  const isAdmin = (a: Actor) => !a.agent && (a.role === "owner" || a.role === "admin");

  /**
   * Réglages > Outils reliés, for admins: the whole install's nightly backup on their Drive.
   * Link the Drive, tick the box, done. Only when backup.sh's folder is visible to core.
   */
  const installCard = async (a: Actor, req: Request, mineDrive: Connection[], only?: "live") => {
    if (!ib?.dir || !drive || !isAdmin(a)) return "";
    const s = ib.state();
    const active = mineDrive.filter((c) => c.status === "active");
    const chosen = s.connection_id ? connections.get(s.connection_id) : null;
    const other = chosen && chosen.user_id !== a.user.id ? d.store.userById(chosen.user_id) : null;
    const cron = !!d.updaterOnline?.();
    const newest = await ib.newest();
    const server = ib.server();
    let status: string;
    if (ib.progress) status = tr`<i class="cx-dot"></i>Envoi en cours : ${Math.floor((ib.progress.sent / ib.progress.size) * 100)} % de ${esc(weight(ib.progress.size))}`;
    else if (s.enabled && s.error) status = `<i class="cx-dot bad"></i>${esc(s.error)}`;
    else if (s.enabled && !newest && !s.last_at && ib.managed) status = tr`<i class="cx-dot"></i>Activée. La première partira cette nuit.`;
    else if (s.enabled && s.asked) status = tr`<i class="cx-dot"></i>Envoi en cours ou au prochain passage (quelques minutes)…`;
    else if (s.enabled && s.last_at) status = tr`<i class="cx-dot"></i>Dernière envoyée ${esc(ago(s.last_at))}${ib.checked(s.last_name) ? tr(" et vérifiée") : ""}${s.last_url ? tr` · <a href="${esc(s.last_url)}" target="_blank" rel="noopener">Voir sur le Drive</a>` : ""}`;
    else if (s.enabled && !newest) status = cron ? tr`<i class="cx-dot"></i>Activée. Le serveur prépare la première sauvegarde.` : tr("Activée, mais le serveur n'a pas encore fait de sauvegarde.");
    else if (s.enabled) status = tr`<i class="cx-dot"></i>Activée. La première partira dans quelques minutes.`;
    else status = tr("Pas encore activée.");
    const who = other && chosen ? tr`<p class="cx-note">Réglée par ${esc(other.name || other.email)} sur ${esc(chosen.account)}. En enregistrant, vous la passez sur votre Drive.</p>` : "";
    // The server's side: the last archive failed, or nothing makes one at night.
    const day = 36 * 3600_000;
    const lost = server?.state === "failed" && (!newest || Date.parse(server.at) > newest.mtime);
    const serverNote = ib.managed
      ? s.enabled && lost
        ? tr`<div class="cl-row"><b>À savoir</b><span>La dernière sauvegarde n'a pas pu être faite. Un nouvel essai aura lieu la nuit prochaine, vous n'avez rien à faire.</span></div>`
        : ""
      :
      server && lost
        ? tr`<div class="cl-row"><b>À corriger</b><span class="bad">${esc(server.message)}</span></div>`
        : s.enabled && !cron && (!newest || Date.now() - newest.mtime > day) && (!s.last_at || Date.now() - Date.parse(s.last_at) > day)
          ? tr`<div class="cl-row"><b>À faire</b><span>Rien ne lance la sauvegarde chaque nuit. À faire une seule fois sur le serveur, dans <code>deploy/selfhost</code> : <code>./update.sh --install-cron</code></span></div>`
          : "";
    const mine = active.find((c) => c.id === s.connection_id) ?? active[0];
    const place = s.target_id && s.connection_id === mine?.id ? tr`« ${esc(s.target_name ?? "")} », dossier choisi` : tr("« Dada Page », dans Mon Drive");
    const pickFolder = mine && drive.pickerReady ? tr`<button type="button" class="btn sm" data-pick-folder="${esc(mine.id)}">Choisir un dossier</button>` : "";
    const resetFolder = s.target_id && mine ? tr`<form method="post" action="/id/connections/install-backup/folder${q(req)}"><input type="hidden" name="connection_id" value="${esc(mine.id)}"><button class="btn sm quiet">Revenir à Mon Drive</button></form>` : "";
    const live = tr`<div class="cl-rows" id="ib-live"><div class="cl-row"><b>État</b><span>${status}</span>${s.enabled && !ib.progress && (!ib.managed || newest) ? tr`<form method="post" action="/id/connections/install-backup/now${q(req)}"><button class="btn sm">Sauvegarder maintenant</button></form>` : ""}</div>${serverNote}
<div class="cl-row"><b>Dossier</b><span>${place}</span>${pickFolder}${resetFolder}</div></div>`;
    if (only) return live;
    const body = active.length
      ? tr`<form class="cl-rows ib-form" method="post" action="/id/connections/install-backup${q(req)}">
<label class="cl-row"><b>Chaque nuit</b><span><input type="checkbox" name="enabled" value="1"${s.enabled ? " checked" : ""}> Envoyer la sauvegarde complète</span></label>
<label class="cl-row"><b>Compte</b><span><select name="connection_id">${active.map((c) => `<option value="${esc(c.id)}"${c.id === s.connection_id ? " selected" : ""}>${esc(c.account)}</option>`).join("")}</select></span></label>
<label class="cl-row"><b>À garder</b><span><select name="keep">${KEEP_CHOICES.map((n) => tr`<option value="${n}"${n === s.keep ? " selected" : ""}>Les ${n} dernières copies</option>`).join("")}</select></span></label>
${ib.managed ? "" : tr`<label class="cl-row"><b>Serveur</b><span><input type="checkbox" name="free_local" value="1"${s.free_local || !s.connection_id ? " checked" : ""}> Libérer la place une fois la copie vérifiée</span></label>`}
<div class="ib-save"><button class="btn sm primary">Enregistrer</button><span id="ib-msg" class="ib-msg${req.query.saved === "1" ? " yes" : ""}" role="status">${req.query.saved === "1" ? tr("Enregistré") : ""}</span></div></form>
${live}
<div class="cl-rows ib-last"><div class="cl-row ib-top"><b>Clé de secours</b><span>${s.enabled && !s.key_seen && (s.free_local || ib.managed) ? tr`<span class="bad" id="ib-first">À ranger maintenant${ib.managed ? "." : tr(" : rien n'est effacé du serveur avant.")}</span>` : ""}<div class="ib-key"><input readonly value="${"•".repeat(32)}" aria-label="Clé de secours"><button type="button" data-eye title="Afficher la clé" aria-label="Afficher la clé">${EYE}${EYE_OFF}</button><button type="button" title="Copier la clé" aria-label="Copier la clé">${COPY}</button></div>
<div class="ib-help"><div id="ib-key-msg" role="status">Rangez-la dans votre gestionnaire de mots de passe. Elle sert à rouvrir une sauvegarde, et personne ne peut la retrouver à votre place.</div><details><summary>Rouvrir une sauvegarde</summary>Téléchargez le fichier depuis le Drive. ${ib.managed ? tr`Sur votre ordinateur (Mac ou Linux), lancez <a href="https://github.com/Hint3rland/dada-page/blob/main/deploy/selfhost/decrypt-backup.sh" target="_blank" rel="noopener">decrypt-backup.sh</a> suivi du nom du fichier,` : tr`Sur votre serveur, lancez <code>deploy/selfhost/decrypt-backup.sh fichier.dadaenc</code>,`} puis collez la clé quand il la demande.</details></div></span></div></div>${who}`
      : tr`<p class="cx-note">Reliez d'abord Google Drive ci-dessus, puis revenez cocher la sauvegarde.</p>`;
    return tr`<section class="cx-card"><div class="cx-head"><span class="cx-ic">${DRIVE_ICON}</span><div class="t"><h2>Sauvegarde complète de ce Dada Page</h2><p>Tout ce qu'il faut pour le remonter ailleurs : comptes, équipes, réglages, pages, versions et médias. Chiffrée, puis vérifiée une fois sur votre Drive. On garde aussi la première de chaque mois, sur un an.</p></div></div>${body}</section>`;
  };

  const connectionsPage = async (a: Actor, req: Request, extra = "") => {
    const mineDrive = connections.mine(a.workspaceId, a.user.id, "google-drive");
    const mineObs = connections.mine(a.workspaceId, a.user.id, "obsidian");
    const linked = req.query.linked === "1" ? tr`<div class="cx-ok">Google Drive est relié. Choisissez maintenant dans un projet (Réglages du projet > Stockage) ce qui va sur ce Drive.</div>` : "";
    const err = typeof req.query.error === "string" ? `<div class="cx-err">${esc(req.query.error)}</div>` : "";

    const driveAccounts = mineDrive
      .map((c) => {
        const used = projectsUsing(c);
        const state = c.status === "active" ? tr`<span class="cx-dot"></span>Relié` : `<span class="cx-dot bad"></span>${esc(c.error ?? tr("Accès perdu"))}`;
        return tr`<div class="cx-acc"><div class="cx-who"><b>${esc(c.account)}</b><span class="cx-sub">${state}${used.length ? tr` · Projets : ${used.map(esc).join(", ")}` : ""}</span></div>
${c.status !== "active" ? tr`<form method="post" action="/id/connections/google-drive/start" target="_top"><input type="hidden" name="back" value="${embedded(req) ? "app" : "core"}"><button class="btn sm primary">Relier à nouveau</button></form>` : ""}
<form method="post" action="/id/connections/${esc(c.id)}/remove${q(req)}" onsubmit="return confirm('Couper ce Drive ? Les originaux et sauvegardes déjà envoyés restent sur le Drive. Les projets qui l\\'utilisent garderont leurs nouveaux fichiers ici.')"><button class="btn sm quiet">Déconnecter</button></form></div>${sourceList(c, req)}`;
      })
      .join("");
    const driveBody = drive
      ? tr`${driveAccounts}<div class="cx-acc" style="${mineDrive.length ? "" : "border-top:0;margin-top:10px;padding-top:0"}"><form method="post" action="/id/connections/google-drive/start" target="_top"><input type="hidden" name="back" value="${embedded(req) ? "app" : "core"}"><button class="btn sm${mineDrive.length ? "" : " primary"}">${mineDrive.length ? tr("Relier un autre compte") : "Relier Google Drive"}</button></form></div>
<p class="cx-note">Dada ne voit que les fichiers qu'il crée lui-même (dossier « Dada Page » de votre Drive) et ceux que vous choisissez. Rien d'autre de votre Drive.</p>`
      : tr`<div class="cx-off">Pas encore disponible ici. La personne qui gère cette installation doit ajouter un accès Google (DADA_DRIVE_CLIENT_ID et DADA_DRIVE_CLIENT_SECRET, voir la documentation).</div>`;

    const obsKeys = mineObs
      .map((c) => {
        const n = connections.counts(c.id);
        return tr`<div class="cx-acc"><div class="cx-who"><b>${esc(c.account)}</b><span class="cx-sub">${c.last_used_at ? tr`Synchronisé ${esc(ago(c.last_used_at))}` : tr("Pas encore utilisée")}${n ? tr` · ${n} note${n > 1 ? "s" : ""} retrouvable${n > 1 ? "s" : ""}` : ""}</span></div>
<form method="post" action="/id/connections/${esc(c.id)}/remove${q(req)}" onsubmit="return confirm('Couper cette clé ? Le plugin ne pourra plus synchroniser, et ses notes ne seront plus retrouvables ici.')"><button class="btn sm quiet">Couper</button></form></div>`;
      })
      .join("");
    const obsBody = tr`${obsKeys}<form class="cx-new" method="post" action="/id/connections/obsidian${q(req)}"><input class="in" name="name" maxlength="80" placeholder="Nom du coffre" required><button class="btn sm${mineObs.length ? "" : " primary"}">Créer une clé</button></form>
<ol class="cx-steps"><li>Installez le plugin « Dada Page » dans Obsidian (<a href="https://github.com/Hint3rland/dada-page/tree/main/obsidian#install" target="_blank" rel="noopener">comment l'installer</a>).</li><li>Dans ses réglages, collez l'adresse <code>${esc(d.publicUrl)}</code> et la clé créée ici.</li><li>Choisissez les dossiers du coffre à retrouver dans Dada. Une copie Markdown de vos Docs et Sheets arrive dans le dossier « Dada Page » du coffre.</li></ol>`;

    const pickerJs = drive?.pickerReady
      ? `<script>(()=>{
// Google sizes its window for the whole frame, without its border: the right side was cut. Leave a margin.
const size=()=>[Math.min(1051,innerWidth-16),Math.min(650,innerHeight-32)];
let ready=null;const load=()=>ready||(ready=new Promise((ok,ko)=>{const s=document.createElement("script");s.src="https://apis.google.com/js/api.js";s.onload=()=>gapi.load("picker",{callback:ok,onerror:ko});s.onerror=ko;document.head.appendChild(s);}));
document.querySelectorAll("[data-pick]").forEach(b=>b.addEventListener("click",async()=>{const id=b.dataset.pick;b.closest("dialog")?.close();b.disabled=true;try{const r=await fetch("/id/api/connections/"+id+"/picker",{credentials:"same-origin"});const p=await r.json();if(!r.ok)throw new Error(p.error||r.status);await load();
const view=new google.picker.DocsView(google.picker.ViewId.DOCS).setIncludeFolders(true).setSelectFolderEnabled(false).setMode(google.picker.DocsViewMode.LIST);
const picker=new google.picker.PickerBuilder().addView(view).enableFeature(google.picker.Feature.MULTISELECT_ENABLED).setOAuthToken(p.token).setDeveloperKey(p.apiKey).setAppId(p.appId).setOrigin(location.origin).setLocale("${lang()}").setSize(...size()).setTitle("Ouvrez un dossier, puis choisissez ses fichiers")
.setCallback(async e=>{if(e.action!==google.picker.Action.PICKED){b.disabled=false;return}const ids=e.docs.map(x=>x.id);b.textContent="Lecture…";const s=await fetch("/id/api/connections/"+id+"/sources",{method:"POST",credentials:"same-origin",headers:{"content-type":"application/json"},body:JSON.stringify({ids})});const o=await s.json().catch(()=>({}));
if(o.errors&&o.errors.length)alert(o.errors.join("\\n"));location.reload();}).build();picker.setVisible(true);}catch(err){alert("Le sélecteur Google n'a pas pu s'ouvrir : "+err.message);b.disabled=false}}));
document.addEventListener("click",async e0=>{const b=e0.target.closest("[data-pick-folder]");if(!b)return;const id=b.dataset.pickFolder;b.disabled=true;try{const r=await fetch("/id/api/connections/"+id+"/picker",{credentials:"same-origin"});const p=await r.json();if(!r.ok)throw new Error(p.error||r.status);await load();
const view=shared=>new google.picker.DocsView(google.picker.ViewId.FOLDERS).setIncludeFolders(true).setSelectFolderEnabled(true).setMimeTypes("application/vnd.google-apps.folder").setEnableDrives(shared);
new google.picker.PickerBuilder().addView(view(false)).addView(view(true)).enableFeature(google.picker.Feature.SUPPORT_DRIVES).setOAuthToken(p.token).setDeveloperKey(p.apiKey).setAppId(p.appId).setOrigin(location.origin).setLocale("${lang()}").setSize(...size()).setTitle("Dossier des sauvegardes")
.setCallback(async e=>{if(e.action===google.picker.Action.CANCEL){b.disabled=false;return}if(e.action!==google.picker.Action.PICKED)return;const s=await fetch("/id/connections/install-backup/folder",{method:"POST",credentials:"same-origin",headers:{"content-type":"application/json"},body:JSON.stringify({connection_id:id,folder_id:e.docs[0].id})});if(!s.ok){const o=await s.json().catch(()=>({}));alert(o.error||"Ce dossier n'a pas pu être choisi.")}location.reload();}).build().setVisible(true);}catch(err){alert("Le sélecteur Google n'a pas pu s'ouvrir : "+err.message);b.disabled=false}});})();</script>`
      : "";

    return page({
      title: tr("Outils reliés"),
      user: a.user,
      full: true,
      embed: embedded(req),
      body: tr`${CSS}${embedded(req) ? "" : tr`<h1>Outils reliés</h1>`}<p class="cx-desc">Reliez vos outils une fois. Dada s'en sert pour ranger les fichiers lourds, sauvegarder les projets et retrouver vos fichiers sans les déplacer.</p>${linked}${err}${extra}
${d.dadalandCard ? await d.dadalandCard(a, req) : ""}
<section class="cx-card"><div class="cx-head"><span class="cx-ic">${DRIVE_ICON}</span><div class="t"><h2>Google Drive</h2><p>Originaux lourds des médias, copie de chaque projet la nuit, et fichiers choisis retrouvables dans Dada et par vos agents.</p></div></div>${driveBody}</section>
${await installCard(a, req, mineDrive)}
<section class="cx-card"><div class="cx-head"><span class="cx-ic">${OBSIDIAN_ICON}</span><div class="t"><h2>Obsidian</h2><p>Vos notes retrouvables dans Dada et par vos agents, et une copie Markdown de vos Docs dans votre coffre. Marche où que soit le coffre : ordinateur, serveur, Obsidian Sync ou stockage privé.</p></div></div>${obsBody}</section>${DIALOG_JS}${trScript(BACKUP_JS)}${trScript(pickerJs)}`,
    });
  };

  app.get("/id/connections", async (req, res) => {
    const a = await need(req, res);
    if (!a) return;
    res.send(await connectionsPage(a, req));
  });

  // ---------- the whole install's backup (admins) ----------

  const back = (req: Request, extra: string) => (embedded(req) ? `/id/connections?embed=1${extra ? `&${extra.slice(1)}` : ""}` : `/id/connections${extra}`);

  const wantsJson = (req: Request) => (req.get("accept") ?? "").includes("application/json");

  app.post("/id/connections/install-backup", d.form, d.sameOrigin, async (req, res) => {
    const a = await need(req, res);
    if (!a) return;
    if (!ib?.dir || !isAdmin(a)) return res.status(403).send(tr("Réservé aux responsables de cette installation."));
    try {
      const id = String(req.body?.connection_id ?? "");
      own(a, id, "google-drive");
      ib.set({ connection_id: id, enabled: req.body?.enabled === "1", keep: Number(req.body?.keep), free_local: req.body?.free_local === "1", by: a.user.id });
      if (wantsJson(req)) res.json({ ok: true, live: await installCard(a, req, connections.mine(a.workspaceId, a.user.id, "google-drive"), "live") });
      else res.redirect(303, back(req, "?saved=1"));
    } catch (error) {
      if (wantsJson(req)) return fail(res, error);
      res.redirect(303, back(req, `?error=${encodeURIComponent(error instanceof Error ? error.message : String(error))}`));
    }
  });

  app.post("/id/connections/install-backup/now", d.form, d.sameOrigin, async (req, res) => {
    const a = await need(req, res);
    if (!a) return;
    if (!ib?.dir || !isAdmin(a)) return res.status(403).send(tr("Réservé aux responsables de cette installation."));
    // A fresh archive when the server can make one, else the newest it has.
    if (d.updaterOnline?.()) ib.requestArchive();
    else {
      ib.ask();
      d.jobs?.soon();
    }
    res.redirect(303, back(req, ""));
  });

  // The folder for the copies: picked with Google's own window (JSON), or back to My Drive (the form).
  app.post("/id/connections/install-backup/folder", d.form, json, d.sameOrigin, async (req, res) => {
    const a = await need(req, res);
    if (!a) return;
    if (!ib?.dir || !drive || !isAdmin(a)) return res.status(403).json({ error: tr("Réservé aux responsables de cette installation.") });
    try {
      const c = own(a, String(req.body?.connection_id ?? ""), "google-drive");
      const picked = req.body?.folder_id ? await drive.pickedFolder(c.id, String(req.body.folder_id)) : null;
      ib.setTarget(c.id, picked && { id: picked.id, name: picked.name }, a.user.id);
      if (picked) res.json({ ok: true, name: picked.name });
      else res.redirect(303, back(req, ""));
    } catch (error) {
      fail(res, error);
    }
  });

  app.post("/id/connections/install-backup/key", d.form, d.sameOrigin, async (req, res) => {
    const a = await need(req, res);
    if (!a) return;
    if (!ib?.dir || !isAdmin(a)) return res.status(403).json({ error: tr("Réservé aux responsables de cette installation.") });
    res.set("cache-control", "no-store");
    const key = ib.recoveryKey().toString("hex");
    ib.keySeen();
    res.json({ key });
  });

  // ---------- Google Drive: link and cut ----------

  const backTo = (back: string, extra: string) => (back === "app" ? `/review/settings/connections${extra}` : `/id/connections${extra}`);

  app.post("/id/connections/google-drive/start", d.form, d.sameOrigin, async (req, res) => {
    const a = await need(req, res);
    if (!a) return;
    if (!drive) return res.redirect("/id/connections");
    const now = Date.now();
    for (const [k, v] of pending) if (now - v.at > 15 * 60_000) pending.delete(k);
    const state = `${d.driveCallback ? `${d.driveCallback.cell}.` : ""}${randomBytes(18).toString("base64url")}`;
    const start = drive.start(redirectUri, state, a.user.email);
    pending.set(state, { userId: a.user.id, workspaceId: a.workspaceId, verifier: start.verifier, back: req.body?.back === "app" ? "app" : "core", at: now });
    res.redirect(start.url);
  });

  app.get("/id/connections/google-drive/callback", async (req, res) => {
    const state = String(req.query.state ?? "");
    const p = pending.get(state);
    pending.delete(state);
    const a = await d.actor(req);
    if (!p || !a || a.user.id !== p.userId) return res.redirect(`/id/connections?error=${encodeURIComponent(tr("Ce lien a expiré. Recommencez depuis Réglages > Outils reliés."))}`);
    if (req.query.error || !req.query.code) return res.redirect(backTo(p.back, `?error=${encodeURIComponent(tr("Google Drive n'a pas été relié."))}`));
    try {
      const t = await drive!.finish(String(req.query.code), p.verifier, redirectUri);
      const c = connections.saveGoogle(p.workspaceId, p.userId, t.email, t);
      await drive!.root(c.id).catch(() => undefined);
      res.redirect(backTo(p.back, "?linked=1"));
    } catch (error) {
      res.redirect(backTo(p.back, `?error=${encodeURIComponent(error instanceof Error ? error.message : tr("Google Drive n'a pas été relié."))}`));
    }
  });

  app.post("/id/connections/:id/remove", d.form, d.sameOrigin, async (req, res) => {
    const a = await need(req, res);
    if (!a) return;
    try {
      humanOnly(a);
      const c = own(a, String(req.params.id));
      if (c.provider === "google-drive") await drive?.revoke(c.id);
      connections.remove(c.id);
    } catch {
      /* already gone */
    }
    res.redirect(`/id/connections${q(req)}`);
  });

  app.post("/id/connections/:id/sources/remove", d.form, d.sameOrigin, async (req, res) => {
    const a = await need(req, res);
    if (!a) return;
    try {
      const c = own(a, String(req.params.id));
      if (req.body?.all === "1") connections.removeSources(c.id);
      else connections.removeSource(c.id, String(req.body?.ext ?? ""));
    } catch {
      /* nothing to do */
    }
    res.redirect(`/id/connections${q(req)}`);
  });

  // ---------- Obsidian keys ----------

  app.post("/id/connections/obsidian", d.form, d.sameOrigin, async (req, res) => {
    const a = await need(req, res);
    if (!a) return;
    if (a.agent) return res.status(403).send(tr("Seule la personne peut créer une clé."));
    const { key, connection } = connections.createObsidianKey(a.workspaceId, a.user.id, String(req.body?.name ?? "Obsidian"));
    const shown = tr`<div class="cx-card" style="border-color:var(--d-accent,#d9634c)"><b>Clé pour « ${esc(connection.account)} »</b><p class="cx-note" style="margin-top:4px">Copiez-la maintenant dans le plugin Dada Page d'Obsidian : elle ne sera plus affichée.</p>
<div class="cx-key"><input id="obs-key" class="in" readonly value="${esc(key)}"><button type="button" class="btn sm primary" data-copy="obs-key">Copier</button></div>
<div class="cx-key"><input id="obs-url" class="in" readonly value="${esc(d.publicUrl)}"><button type="button" class="btn sm" data-copy="obs-url">Copier l'adresse</button></div></div>`;
    res.set("Cache-Control", "no-store").send(await connectionsPage(a, req, shown));
  });

  // ---------- API: my connections, the Picker, indexed files ----------

  const api =
    (fn: (a: Actor, req: Request, res: Response) => Promise<unknown> | unknown) =>
    async (req: Request, res: Response) => {
      const a = await need(req, res);
      if (!a) return;
      try {
        const out = await fn(a, req, res);
        if (!res.headersSent) res.json(out);
      } catch (error) {
        fail(res, error);
      }
    };

  app.get(
    "/id/api/connections",
    api((a) => ({
      connections: connections.mine(a.workspaceId, a.user.id).map((c) => ({
        id: c.id,
        provider: c.provider,
        account: c.account,
        status: c.status,
        error: c.error,
        projects: projectsUsing(c),
        indexed: connections.counts(c.id),
        last_used_at: c.last_used_at,
      })),
      drive_available: !!drive,
    })),
  );

  app.get(
    "/id/api/connections/:id/picker",
    api(async (a, _req, res) => {
      humanOnly(a);
      const c = own(a, String(_req.params.id), "google-drive");
      const p = drive?.picker();
      if (!p) throw new ConnectionError(404, tr("Le sélecteur Google n'est pas réglé sur cette installation."));
      res.set("Cache-Control", "no-store");
      return { token: await drive!.token(c.id), apiKey: p.apiKey, appId: p.appId };
    }),
  );

  app.post(
    "/id/api/connections/:id/sources",
    json,
    api(async (a, req) => {
      const c = own(a, String(req.params.id), "google-drive");
      if (!d.jobs) throw new ConnectionError(404, tr("Google Drive n'est pas réglé ici."));
      const ids = Array.isArray(req.body?.ids) ? (req.body.ids as unknown[]).map(String).filter((x) => /^[\w-]{10,200}$/.test(x)) : [];
      if (!ids.length) throw new ConnectionError(400, tr("Aucun fichier choisi."));
      return d.jobs.indexDrive(c.id, ids);
    }),
  );

  app.delete(
    "/id/api/connections/:id/sources/:ext",
    api((a, req) => {
      const c = own(a, String(req.params.id));
      return { removed: connections.removeSource(c.id, String(req.params.ext)) };
    }),
  );

  const sourceOut = (s: Source) => ({
    id: s.id,
    title: s.title,
    from: s.kind === "drive" ? "Google Drive" : "Obsidian",
    path: s.path,
    url: s.url,
    tags: s.tags,
    modified_at: s.modified_at,
  });

  app.get(
    "/id/api/sources/search",
    api((a, req) => ({
      results: connections.search(a.workspaceId, a.user.id, String(req.query.q ?? ""), Math.min(50, Number(req.query.limit) || 20)).map((r) => ({ ...sourceOut(r.source), snippet: r.snippet })),
    })),
  );

  app.get(
    "/id/api/sources/:id",
    api((a, req) => {
      const s = connections.readable(a.workspaceId, a.user.id, String(req.params.id));
      if (!s) throw new ConnectionError(404, tr("Fichier introuvable, ou pas à vous."));
      return { ...sourceOut(s), text: s.text };
    }),
  );

  // ---------- an original kept on a Drive ----------

  app.get("/id/api/mediatheque/items/:id/original", async (req, res) => {
    const a = await need(req, res);
    if (!a) return;
    try {
      const ext = d.mediatheque.externalOriginal(viewerOf(a), String(req.params.id));
      if (!ext || !drive) throw new ConnectionError(404, tr("Cet original n'est pas sur un Drive relié."));
      const r = await drive.download(ext.connection_id, ext.file_id, req.get("range") ?? undefined);
      if (!r.ok || !r.body) throw new ConnectionError(r.status === 404 ? 404 : 502, r.status === 404 ? tr("L'original n'est plus sur le Drive (supprimé ou déplacé hors de Dada).") : tr("Le Drive ne répond pas. Réessayez."));
      res.status(r.status);
      for (const h of ["content-length", "content-range", "accept-ranges"]) {
        const v = r.headers.get(h);
        if (v) res.set(h, v);
      }
      res.set("Content-Type", ext.mime || "application/octet-stream");
      res.set("Content-Disposition", attachment(ext.name));
      res.set("Cache-Control", "private, no-store").set("X-Content-Type-Options", "nosniff");
      Readable.fromWeb(r.body as never).pipe(res);
    } catch (error) {
      fail(res, error);
    }
  });

  // ---------- a project's Drive ----------

  const projectOf = (a: Actor, id: string): Folder => {
    const f = d.library.folder(id);
    if (!f || f.workspace_id !== a.workspaceId || f.parent_id || !d.library.canSeeFolder(viewerOf(a), f.id)) throw new ConnectionError(404, "Projet introuvable.");
    return f;
  };
  const mayEdit = (a: Actor, p: Folder) => d.library.capsAt(viewerOf(a), p.id).has("edit");
  /** The project and every folder inside it. */
  const foldersIn = (a: Actor, p: Folder): string[] =>
    d.library
      .tree(viewerOf(a))
      .folders.filter((f) => f.id === p.id || d.library.pathOf(f.id)[0]?.id === p.id)
      .map((f) => f.id);

  const cloudBlock = (a: Actor, p: Folder, req: Request): string => {
    if (!drive) return "";
    const c = connections.cloudOf(a.workspaceId, p.id);
    const edit = mayEdit(a, p);
    const mine = connections.mine(a.workspaceId, a.user.id, "google-drive").filter((x) => x.status === "active");
    const head = (sub: string) =>
      `<div class="cl-top"><span class="cx-ic">${DRIVE_ICON}</span><div class="t"><h2>Google Drive</h2><p>${sub}</p></div></div>`;
    const action = `/id/projects/${esc(p.id)}/cloud${q(req)}`;
    if (!c) {
      if (!edit) return "";
      if (!mine.length)
        return `${CSS}<div class="cl-box">${head(tr`Envoyez les originaux lourds des médias et une copie du projet chaque nuit sur un Google Drive. <a href="/review/settings/connections" target="_top">Reliez d'abord votre Drive dans Réglages > Outils reliés</a>.`)}</div>`;
      return tr`${CSS}<div class="cl-box">${head(tr("Les originaux lourds des médias et une copie du projet chaque nuit, sur votre Google Drive."))}
<form class="cl-form" method="post" action="${action}"><input type="hidden" name="do" value="use">${
        mine.length > 1 ? tr`<label>Compte <select name="connection_id">${mine.map((m) => `<option value="${esc(m.id)}">${esc(m.account)}</option>`).join("")}</select></label>` : `<input type="hidden" name="connection_id" value="${esc(mine[0]!.id)}"><span>${esc(mine[0]!.account)}</span>`
      }
<label><input type="checkbox" name="originals" value="1" checked> Originaux des médias</label><label><input type="checkbox" name="backup" value="1" checked> Copie chaque nuit</label>
<button class="btn sm primary">Utiliser ce Drive</button></form></div>`;
    }
    const cx = connections.get(c.connection_id);
    const owner = cx?.user_id === a.user.id;
    const where = `Dada Page/${safeName(p.name, "Projet")}`;
    const folderLink = c.folder_id && owner ? `<a href="${esc(driveFolderUrl(c.folder_id))}" target="_blank" rel="noopener">${esc(where)}</a>` : esc(where);
    const counts = d.mediatheque.offloadCounts(a.workspaceId, foldersIn(a, p));
    const brokenNote = cx?.status !== "active" ? ` <span class="bad">· ${esc(cx?.error ?? tr("Accès perdu"))} ${owner ? tr`<a href="/review/settings/connections" target="_top">Relier à nouveau</a>` : ""}</span>` : "";
    const originals = c.originals
      ? tr`${counts.sent} sur le Drive${counts.waiting ? tr` · ${counts.waiting} en cours d'envoi` : ""}${counts.failed ? tr` · <span class="bad">${counts.failed} en échec</span>` : ""}${counts.here ? tr` · ${counts.here} encore ici` : ""}`
      : tr("Restent ici");
    const sendExisting =
      c.originals && edit && (counts.here || counts.failed)
        ? tr`<form method="post" action="${action}"><input type="hidden" name="do" value="send"><button class="btn sm">Envoyer aussi ${counts.here + counts.failed} ${counts.here + counts.failed > 1 ? tr("originaux") : tr("original")}</button></form>`
        : "";
    const backup = !c.backup
      ? tr("Pas de copie automatique")
      : c.backup_asked
        ? tr("Copie en cours…")
        : c.backup_error
          ? tr`<span class="bad">Dernier essai raté : ${esc(c.backup_error)}</span>${c.last_backup_at ? tr` · dernière réussie ${esc(ago(c.last_backup_at))}` : ""}`
          : c.last_backup_at
            ? tr`Dernière ${esc(ago(c.last_backup_at))}${c.last_backup_url && owner ? ` · <a href="${esc(c.last_backup_url)}" target="_blank" rel="noopener">${esc(c.last_backup_name ?? "ouvrir")}</a>` : ""} · les 7 dernières sont gardées`
            : tr("Première copie dans quelques minutes");
    const backupNow = c.backup && edit && !c.backup_asked ? tr`<form method="post" action="${action}"><input type="hidden" name="do" value="backup"><button class="btn sm">Sauvegarder maintenant</button></form>` : "";
    const settings = edit
      ? tr`<form class="cl-form" method="post" action="${action}"><input type="hidden" name="do" value="use"><input type="hidden" name="connection_id" value="${esc(c.connection_id)}">
<label><input type="checkbox" name="originals" value="1"${c.originals ? " checked" : ""}> Originaux des médias</label><label><input type="checkbox" name="backup" value="1"${c.backup ? " checked" : ""}> Copie chaque nuit</label>
<button class="btn sm">Enregistrer</button></form>
<form method="post" action="${action}" style="margin-top:8px" onsubmit="return confirm('Ne plus utiliser ce Drive pour le projet ? Ce qui y est déjà reste sur le Drive.')"><input type="hidden" name="do" value="stop"><button class="btn sm quiet">Ne plus utiliser ce Drive</button></form>`
      : "";
    return tr`${CSS}<div class="cl-box">${head(tr`Drive de ${esc(cx?.account ?? tr("quelqu'un"))} · ${folderLink}${brokenNote}`)}
<div class="cl-rows"><div class="cl-row"><b>Originaux</b><span>${originals}</span>${sendExisting}</div><div class="cl-row"><b>Sauvegarde</b><span>${backup}</span>${backupNow}</div></div>${settings}</div>`;
  };

  app.post("/id/projects/:id/cloud", d.form, d.sameOrigin, async (req, res) => {
    const a = await need(req, res);
    if (!a) return;
    const back = `/id/projects/${encodeURIComponent(String(req.params.id))}/storage${q(req)}`;
    try {
      const p = projectOf(a, String(req.params.id));
      if (!mayEdit(a, p)) throw new ConnectionError(403, tr("Il faut pouvoir modifier le projet pour changer son Drive."));
      const c = connections.cloudOf(a.workspaceId, p.id);
      switch (String(req.body?.do ?? "")) {
        case "use": {
          const id = String(req.body?.connection_id ?? "");
          // Another person's Drive can be kept as it is, never chosen for them.
          if (!(c && c.connection_id === id)) {
            humanOnly(a);
            own(a, id, "google-drive");
          }
          const saved = connections.setCloud(a.workspaceId, p.id, c && c.connection_id === id ? c.updated_by : a.user.id, {
            connection_id: id,
            originals: req.body?.originals === "1",
            backup: req.body?.backup === "1",
          });
          if (!c && saved.backup) connections.askBackup(a.workspaceId, p.id);
          break;
        }
        case "stop":
          if (c) connections.removeCloud(a.workspaceId, p.id);
          break;
        case "backup":
          if (c?.backup) connections.askBackup(a.workspaceId, p.id);
          break;
        case "send":
          if (c?.originals) d.mediatheque.queueOffload(a.workspaceId, foldersIn(a, p), c.connection_id);
          break;
      }
      if (d.jobs) setTimeout(() => void d.jobs!.tick(), 200).unref?.();
      res.redirect(back);
    } catch (error) {
      res.status(error instanceof ConnectionError ? error.status : 500).send(page({ title: tr("Stockage"), user: a.user, embed: embedded(req), body: tr`<div class="cx-err">${esc(error instanceof Error ? error.message : String(error))}</div><p><a href="${esc(back)}">Retour</a></p>` }));
    }
  });

  // ---------- the Obsidian plugin ----------

  const keyActor = (req: Request): { actor: Actor; connection: Connection } | null => {
    const auth = req.get("authorization") ?? "";
    const c = auth.startsWith("Bearer dpo_") ? connections.byObsidianKey(auth.slice(7).trim()) : null;
    if (!c) return null;
    const user = d.store.userById(c.user_id);
    const m = user ? d.store.membership(c.workspace_id, user.id) : null;
    if (!user || !m || m.status !== "active") return null;
    connections.touch(c.id);
    return { actor: { user, workspaceId: c.workspace_id, role: m.role, agent: null }, connection: c };
  };
  const plugin =
    (fn: (k: { actor: Actor; connection: Connection }, req: Request) => Promise<unknown> | unknown) =>
    async (req: Request, res: Response) => {
      // The plugin runs in Obsidian (app://obsidian.md): it calls with its key, never with cookies.
      res.set("Access-Control-Allow-Origin", "*");
      const k = keyActor(req);
      if (!k) return void res.status(401).json({ error: tr("Clé inconnue ou coupée. Créez-en une dans Dada Page > Réglages > Outils reliés.") });
      try {
        res.json(await fn(k, req));
      } catch (error) {
        fail(res, error);
      }
    };
  app.options("/id/api/obsidian/:what", (_req, res) => {
    res.set({ "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, content-type", "Access-Control-Allow-Methods": "GET, POST" }).status(204).end();
  });

  app.get(
    "/id/api/obsidian/me",
    plugin((k) => ({
      name: k.connection.account,
      person: k.actor.user.name || k.actor.user.email,
      team: d.store.workspace(k.actor.workspaceId)?.name ?? "",
      notes: connections.counts(k.connection.id),
    })),
  );

  app.post(
    "/id/api/obsidian/notes",
    json,
    plugin((k, req) => {
      const vault = String(req.body?.vault ?? "").slice(0, 120) || "Obsidian";
      const notes = Array.isArray(req.body?.notes) ? (req.body.notes as unknown[]).slice(0, 500) : [];
      const gone = Array.isArray(req.body?.deleted) ? (req.body.deleted as unknown[]).slice(0, 2000).map(String) : [];
      let saved = 0;
      for (const raw of notes) {
        const n = raw as { path?: unknown; content?: unknown; mtime?: unknown };
        const path = typeof n.path === "string" ? n.path.replace(/^\/+/, "").slice(0, 500) : "";
        if (!path || !/\.md$/i.test(path) || typeof n.content !== "string") continue;
        const parsed = parseNote(path, n.content);
        connections.saveSource({
          connection_id: k.connection.id,
          kind: "obsidian",
          external_id: `${vault}/${path}`,
          title: parsed.title,
          path,
          mime: "text/markdown",
          url: `obsidian://open?vault=${encodeURIComponent(vault)}&file=${encodeURIComponent(path.replace(/\.md$/i, ""))}`,
          text: n.content,
          tags: parsed.tags,
          modified_at: typeof n.mtime === "number" ? new Date(n.mtime).toISOString() : typeof n.mtime === "string" ? n.mtime : null,
        });
        saved++;
      }
      let removed = 0;
      for (const p of gone) if (connections.removeSource(k.connection.id, `${vault}/${p}`)) removed++;
      return { saved, removed, total: connections.counts(k.connection.id) };
    }),
  );

  app.get(
    "/id/api/obsidian/export",
    plugin(async (k, req) => {
      const since = typeof req.query.since === "string" && !Number.isNaN(Date.parse(req.query.since)) ? req.query.since : "";
      const only = typeof req.query.project === "string" ? req.query.project : "";
      const v = viewerOf(k.actor);
      const tree = d.library.tree(v);
      const folders = new Map(tree.folders.map((f) => [f.id, f]));
      const pathOf = (i: Item) => {
        const parts = i.folder_id ? d.library.pathOf(i.folder_id, folders).map((f) => safeName(f.name, "Dossier")) : ["À ranger"];
        return parts;
      };
      const wanted = tree.items
        .filter((i) => ["write", "sheet", "deck", "board"].includes(i.kind) && i.updated_at > since)
        .filter((i) => !only || (i.folder_id && (d.library.pathOf(i.folder_id, folders)[0]?.id === only || d.library.pathOf(i.folder_id, folders)[0]?.name === only)))
        .sort((x, y) => x.updated_at.localeCompare(y.updated_at))
        .slice(0, 100);
      const items: { id: string; path: string; content: string; updated_at: string; url: string }[] = [];
      const errors: string[] = [];
      for (const i of wanted) {
        try {
          const [f] = await d.exporter.exportItem(k.actor, i, "md");
          if (!f) continue;
          const url = `${d.publicUrl}/id/library/go/${i.id}`;
          const body = typeof f.body === "string" ? f.body : f.body.toString("utf8");
          const front = `---\ndada: ${url}\nmis_a_jour: ${i.updated_at}\n---\n\n`;
          items.push({ id: i.id, path: [...pathOf(i), `${safeName(i.title)}.md`].join("/"), content: front + body, updated_at: i.updated_at, url });
        } catch (error) {
          errors.push(`${i.title}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      const last = wanted.at(-1)?.updated_at ?? since;
      return { items, errors, next_since: last || null, more: wanted.length === 100 };
    }),
  );

  return { cloudBlock };
}

/** A note's title (its file name) and tags (front matter "tags" and #tags in the text). */
export function parseNote(path: string, content: string): { title: string; tags: string[] } {
  const title = (path.split("/").pop() ?? path).replace(/\.md$/i, "");
  const tags = new Set<string>();
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content);
  if (fm) {
    const block = fm[1]!;
    const inline = /^tags:[ \t]*\[([^\]]*)\]/m.exec(block) ?? /^tags:[ \t]*([^\n[]+)$/m.exec(block);
    if (inline) for (const t of inline[1]!.split(/[,\s]+/)) if (t.trim()) tags.add(t.trim().replace(/^#/, "").replace(/^["']|["']$/g, ""));
    const list = /^tags:\s*\n((?:\s*-\s*.+\n?)+)/m.exec(block);
    if (list) for (const line of list[1]!.split("\n")) {
      const t = line.replace(/^\s*-\s*/, "").trim().replace(/^#/, "").replace(/^["']|["']$/g, "");
      if (t) tags.add(t);
    }
  }
  const body = fm ? content.slice(fm[0].length) : content;
  // #tag outside code; a heading "# Titre" has a space after the #.
  for (const m of body.replace(/```[\s\S]*?```/g, "").replace(/`[^`]*`/g, "").matchAll(/(?:^|\s)#([\p{L}\p{N}_/-]*[\p{L}_/-][\p{L}\p{N}_/-]*)/gu)) tags.add(m[1]!);
  return { title, tags: [...tags].slice(0, 50) };
}

export type { ProjectCloud };
