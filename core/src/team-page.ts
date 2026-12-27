import type { DatabaseSync } from "node:sqlite";
import type { Config } from "./config.ts";
import type { Role, Store, User } from "./db.ts";
import type { Library } from "./library.ts";
import { locale, tr } from "./lang/index.ts";
import { peopleStyle } from "./people-style.ts";
import { avatar } from "./viewer.ts";
import { copyField, errorBox, esc, page, roleLabel } from "./views.ts";

export interface PageGuest {
  email: string;
  title: string;
  opened: boolean;
}

/** People invited to one page only (share-links.ts), without an account. In one project, or everywhere. */
export function pageGuests(db: DatabaseSync, workspaceId: string, projectId?: string): PageGuest[] {
  const rows = db
    .prepare(
      `SELECT g.email, g.opened_at, i.title, i.folder_id FROM share_guests g JOIN share_links l ON l.id = g.link_id
       JOIN lib_items i ON i.workspace_id = l.workspace_id AND i.kind = l.kind AND i.ref = l.ref
       WHERE l.workspace_id = ? AND l.active = 1 ORDER BY g.invited_at`,
    )
    .all(workspaceId) as { email: string; opened_at: string | null; title: string; folder_id: string | null }[];
  return rows.filter((r) => !projectId || r.folder_id === projectId).map((r) => ({ email: r.email, title: r.title, opened: Boolean(r.opened_at) }));
}

/** Réglages > Équipe: who is in the team (and counts in the subscription), who is only a guest, who has not come yet. */
export function teamPage(
  store: Store,
  library: Library,
  config: Config,
  user: User,
  workspaceId: string,
  role: Role,
  opts: { error?: string; inviteLink?: string; invitedEmail?: string; mailed?: boolean },
) {
  const manage = role === "owner" || role === "admin";
  // On a self-host nobody is billed: no word about prices there.
  const billed = store.workspace(workspaceId)?.plan !== "selfhost";
  const domain = store.workspace(workspaceId)?.allowed_domain;
  const order: Role[] = ["owner", "admin", "member", "guest"];
  const everyone = store.members(workspaceId);
  const off = manage ? everyone.filter((m) => m.status === "disabled") : [];
  const all = everyone
    .filter((m) => m.status === "active")
    .sort((x, y) => order.indexOf(x.role) - order.indexOf(y.role) || x.name.localeCompare(y.name, "fr"));
  const members = all.filter((m) => m.role !== "guest");
  const guests = all.filter((m) => m.role === "guest");
  const projectsOf = (id: string) =>
    library.access
      .projectsOfUser(id)
      .map((m) => ({ f: library.folder(m.project_id), label: library.access.roleDef(workspaceId, m.project_id, m.role)?.label ?? m.role }))
      .filter((x) => x.f && x.f.workspace_id === workspaceId)
      .map((x) => `${x.f!.name} (${x.label.toLowerCase()})`)
      .join(", ");
  const pick = (id: string, name: string, now: string, options: [string, string][], last: [string, string]) =>
    `<form method="post" action="/id/team/member"><input type="hidden" name="user" value="${esc(id)}"><select name="action" class="sh-rsel" onchange="if(this.value==='disable')this.form.submit()" aria-label="${esc(tr`Rôle de ${name}`)}">${options
      .map(([v, l]) => `<option value="${v}"${v === now ? " selected" : ""}>${esc(l)}</option>`)
      .join("")}<option disabled>──────────</option><option value="${last[0]}">${esc(last[1])}</option></select></form>`;
  const line = (m: (typeof all)[number], small: string, right: string) =>
    `<li>${avatar({ key: m.email, name: m.name || m.email, owner: null }, 28)}<div class="sh-who"><b>${esc(m.name || m.email)}${m.id === user.id ? tr` <span class="sh-you">(toi)</span>` : ""}</b><small>${esc(small)}</small></div>${right}</li>`;
  const memberRows = members
    .map((m) =>
      line(
        m,
        m.role === "owner" && billed ? tr`${m.email} · gère l'abonnement` : m.email,
        manage && m.role !== "owner" && m.id !== user.id
          ? pick(m.id, m.name, m.role, [["admin", tr("Admin")], ["member", tr("Membre")], ["guest", billed ? tr("Invité (gratuit)") : tr("Invité")]], ["disable", tr("Retirer de l'équipe")])
          : `<span class="sh-rtxt">${esc(roleLabel[m.role])}</span>`,
      ),
    )
    .join("");
  const guestRows = guests
    .map((m) => line(m, [m.email, projectsOf(m.id)].filter(Boolean).join(" · "), manage ? pick(m.id, m.name, "guest", [["guest", tr("Invité")], ["member", tr("Passer membre")]], ["disable", tr("Retirer")]) : `<span class="sh-rtxt">${esc(roleLabel.guest)}</span>`))
    .join("");
  const ghost = `<span class="sh-ghost" style="width:28px;height:28px">@</span>`;
  const onlyPage = manage ? pageGuests(store.db, workspaceId) : [];
  const openedRows = onlyPage
    .filter((g) => g.opened)
    .map((g) => tr`<li>${ghost}<div class="sh-who"><b>${esc(g.email)}</b><small>Voit seulement « ${esc(g.title)} », sans compte</small></div><span class="sh-rtxt">Lecture</span></li>`)
    .join("");
  const projects = manage ? ((store.db.prepare("SELECT DISTINCT project_id FROM invites WHERE workspace_id = ? AND project_id IS NOT NULL").all(workspaceId) as { project_id: string }[]).map((r) => r.project_id)) : [];
  const waiting = [
    ...(manage ? store.pendingInvites(workspaceId) : []).map((i) => ({ i, where: tr("Dans l'équipe"), label: roleLabel[i.role]! })),
    ...projects.flatMap((id) => store.projectInvites(id)).map((i) => ({ i, where: library.folder(i.project_id!)?.name ?? "", label: roleLabel.guest! })),
  ];
  const waitingRows =
    waiting
      .map(({ i, where, label }) => {
        const until = new Date(i.expires_at).toLocaleDateString(locale(), { day: "numeric", month: "long" });
        return tr`<li class="sh-pending">${ghost}<div class="sh-who"><b>${esc(i.email)}</b><small>${esc(where)} · valable jusqu'au ${esc(until)}</small></div><span class="sh-rtxt">${esc(label)}</span><form method="post" action="/id/team/revoke-invite"><input type="hidden" name="id" value="${esc(i.id)}"><button class="sh-x" title="Annuler l'invitation" aria-label="Annuler l'invitation">×</button></form></li>`;
      })
      .join("") +
    onlyPage
      .filter((g) => !g.opened)
      .map((g) => tr`<li class="sh-pending">${ghost}<div class="sh-who"><b>${esc(g.email)}</b><small>Seulement « ${esc(g.title)} »</small></div><span class="sh-rtxt">Lecture</span></li>`)
      .join("");
  const guestCount = guests.length + onlyPage.filter((g) => g.opened).length;
  const waitingCount = waiting.length + onlyPage.filter((g) => !g.opened).length;
  const offRows = off
    .map((m) => line(m, m.email, `<form method="post" action="/id/team/member"><input type="hidden" name="user" value="${esc(m.id)}"><button class="btn sm" name="action" value="enable">${tr("Réactiver")}</button></form>`))
    .join("");
  const link = opts.inviteLink
    ? tr`<div class="note"><b>${opts.mailed ? tr`Invitation envoyée par e-mail à ${esc(opts.invitedEmail)}.` : tr`Invitation créée pour ${esc(opts.invitedEmail)}.`}</b> ${opts.mailed ? tr("Tu peux aussi lui passer ce lien") : tr("Envoie-lui ce lien")} (valable 14 jours) :${copyField("invite", opts.inviteLink)}</div>`
    : "";
  const tip = [
    billed ? tr("Pour un client ou un prestataire, invite-le plutôt dans son projet : c'est gratuit.") : tr("Pour un client ou un prestataire, invite-le plutôt dans son projet : il ne verra que lui."),
    domain ? tr`Toute personne avec une adresse @${esc(domain)} peut aussi entrer.` : "",
  ].filter(Boolean);
  const invite = manage
    ? tr`<form method="post" action="/id/team/invite" class="sh-invite"><div class="sh-field"><input type="text" name="email" required placeholder="Ajouter un membre par e-mail" autocomplete="off" aria-label="E-mail"><select name="role" class="sh-rsel" aria-label="Rôle"><option value="member">Membre</option><option value="admin">Admin</option></select></div><button class="btn primary">Inviter</button></form>
<p class="sh-tip">${tip.join(" ")}</p>${link}`
    : "";
  // What the members cost, from the hosted site (owners and admins; nothing on a self-host).
  const bill = `<script>fetch("/id/api/plan",{credentials:"same-origin"}).then((r)=>r.ok?r.json():null).then((p)=>{const e=document.querySelector("[data-bill]");if(!p||!p.paid||p.seat_amount==null||!e)return;const m=p.seat_amount/(p.period==="6m"?6:1),n=+e.dataset.bill;const f=(c)=>(c/100).toLocaleString("${locale()}",{minimumFractionDigits:c%100?2:0,maximumFractionDigits:2})+" "+(p.currency==="usd"?"$":p.currency.toUpperCase());const a=document.createElement("a");a.href="/review/settings/billing";a.textContent=n+" × "+f(m)+" = "+f(n*m)+" ${tr("par mois")}";e.append(a)}).catch(()=>{})</script>`;
  return page({
    title: tr("Équipe"),
    user,
    body: tr`<h1>Équipe</h1>${peopleStyle()}<div class="share">${errorBox(opts.error)}${invite}
<h3>Membres · ${members.length}<span class="sh-h" data-bill="${members.length}"></span></h3><ul>${memberRows}</ul>
${guestCount ? tr`<h3>Invités · ${guestCount}${billed ? tr`<span class="sh-h">Gratuit</span>` : ""}</h3><ul>${guestRows}${openedRows}</ul>` : ""}
${waitingCount ? tr`<h3>En attente · ${waitingCount}</h3><ul>${waitingRows}</ul>` : ""}
${off.length ? tr`<h3>Désactivés · ${off.length}</h3><ul>${offRows}</ul>` : ""}
<p class="sh-tip sh-foot"><a class="link" href="/id/roles">Rôles de l'équipe</a> · <a class="link" href="/review/settings/agents">Agents</a></p></div>${billed ? bill : ""}`,
  });
}
