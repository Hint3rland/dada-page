import type { Role, Store, User } from "./db.ts";
import type { Library } from "./library.ts";
import { locale, tr } from "./lang/index.ts";
import { peopleStyle } from "./people-style.ts";
import type { Level, ShareLinks } from "./share-links.ts";
import { avatar } from "./viewer.ts";
import { copyField, errorBox, esc, page, roleLabel } from "./views.ts";

/** Someone invited by their address to one page or a few, and nothing else of the team. */
export interface PageGuest {
  email: string;
  pages: { title: string; level: Level }[];
  /** They came at least once. */
  opened: boolean;
}

/** The people invited to a page only (share-links.ts), one line each: in one project, or in the whole team. Members are left out. */
export function pageGuests(store: Store, library: Library, links: ShareLinks, workspaceId: string, projectId?: string): PageGuest[] {
  const members = new Set(store.members(workspaceId).filter((m) => m.status === "active" && m.role !== "guest").map((m) => m.email));
  const people = new Map<string, PageGuest>();
  for (const i of links.invited(workspaceId)) {
    const item = library.itemByRef(workspaceId, i.kind, i.ref);
    if (!item || members.has(i.email) || library.isGone(i.ref, [i.kind])) continue;
    if (projectId && library.projectIdOf(item.folder_id) !== projectId) continue;
    const one = people.get(i.email) ?? { email: i.email, pages: [], opened: false };
    one.pages.push({ title: item.title, level: i.level });
    one.opened ||= i.opened;
    people.set(i.email, one);
  }
  return [...people.values()].sort((x, y) => Number(y.opened) - Number(x.opened));
}

/** The line of someone invited to a page only: what they see, and what they may do there. `waiting`: say that they have not come yet. `seen`: their last visit, in HTML (page-views-routes.ts). */
export function pageGuestRow(g: PageGuest, waiting = false, seen = ""): string {
  // The same words as the Share window.
  const words: Record<Level, string> = { edit: tr("Modifier"), suggest: tr("Suggérer"), comment: tr("Commenter"), view: tr("Lire") };
  const same = new Set(g.pages.map((p) => p.level)).size === 1;
  const pages = g.pages.map((p) => tr`« ${p.title} »` + (same ? "" : ` (${words[p.level].toLowerCase()})`)).join(", ");
  return `<li${g.opened ? "" : ` class="sh-pending"`}>${GHOST}<div class="sh-who"><b>${esc(g.email)}</b><small>${esc(tr`Seulement ${pages}`)}${!g.opened ? (waiting ? tr(" · en attente") : "") : seen && ` · ${seen}`}</small></div>${same ? `<span class="sh-rtxt">${esc(words[g.pages[0]!.level])}</span>` : ""}</li>`;
}

/** The round of someone who has no picture yet. */
export const GHOST = `<span class="sh-ghost" style="width:28px;height:28px">@</span>`;

/** Guests of the team: accounts in its projects, and people who opened a page they were invited to. All free. */
export function guestCount(store: Store, library: Library, links: ShareLinks, workspaceId: string): number {
  const guests = new Set(store.members(workspaceId).filter((m) => m.status === "active" && m.role === "guest").map((m) => m.email));
  for (const g of pageGuests(store, library, links, workspaceId)) if (g.opened) guests.add(g.email);
  return guests.size;
}

export interface TeamPageDeps {
  store: Store;
  library: Library;
  links: ShareLinks;
}

/** Réglages > Équipe: who is in the team (and counts in the subscription), who is only a guest, who has not come yet. */
export function teamPage(
  { store, library, links }: TeamPageDeps,
  user: User,
  workspaceId: string,
  role: Role,
  opts: { error?: string; done?: string; inviteLink?: string; invitedEmail?: string; mailed?: boolean; otherTeams?: string } = {},
): string {
  const manage = role === "owner" || role === "admin";
  const workspace = store.workspace(workspaceId);
  // On a self-host nobody is billed: no word about prices there.
  const billed = workspace?.plan !== "selfhost";
  const domain = workspace?.allowed_domain;
  const order: Role[] = ["owner", "admin", "member", "guest"];
  const everyone = store.members(workspaceId);
  const off = manage ? everyone.filter((m) => m.status === "disabled") : [];
  const active = everyone.filter((m) => m.status === "active").sort((x, y) => order.indexOf(x.role) - order.indexOf(y.role) || x.name.localeCompare(y.name, "fr"));
  type Person = (typeof active)[number];
  // A support account comes for a while and is never billed (support.ts).
  const support = new Set((store.db.prepare("SELECT user_id FROM support_grants WHERE user_id IS NOT NULL").all() as { user_id: string }[]).map((r) => r.user_id));
  const members = active.filter((m) => m.role !== "guest");
  const guests = active.filter((m) => m.role === "guest");
  const counted = members.filter((m) => !support.has(m.id)).length;
  const pageOnly = manage ? pageGuests(store, library, links, workspaceId) : [];
  const nameOf = (m: Person) => m.name || m.email;
  // Never the name of a project the person who looks may not see.
  const viewer = { userId: user.id, workspaceId, role };
  const projects = (m: Person) => library.access.projectsKept(workspaceId, m.id).filter((p) => !p.archived && library.canSeeFolder(viewer, p.id));

  const line = (m: Person, small: string, right: string) =>
    `<li>${avatar({ key: m.email, name: nameOf(m), owner: null }, 28)}<div class="sh-who"><b>${esc(nameOf(m))}${m.id === user.id ? tr` <span class="sh-you">(toi)</span>` : ""}</b><small>${esc(small)}</small></div>${right}</li>`;
  const fixed = (label: string) => `<span class="sh-rtxt">${esc(label)}</span>`;
  type Choice = { value: string; label: string; ask?: string; costs?: boolean };
  /** The menu on the right of a name. A choice with `ask` is confirmed first. */
  const menu = (m: Person, choices: Choice[], last: Choice) => {
    const option = (c: Choice) => `<option value="${c.value}"${c.value === m.role ? " selected" : ""}${c.ask ? ` data-ask="${esc(c.ask)}"` : ""}${c.costs ? " data-costs" : ""}>${esc(c.label)}</option>`;
    return `<form method="post" action="/id/team/member"><input type="hidden" name="user" value="${esc(m.id)}"><select name="action" class="sh-rsel" data-now="${m.role}" aria-label="${esc(tr`Rôle de ${nameOf(m)}`)}">${choices.map(option).join("")}<option disabled>──────────</option>${option(last)}</select><noscript><button class="btn sm">OK</button></noscript></form>`;
  };
  const memberMenu = (m: Person) => {
    const kept = projects(m).map((p) => p.name).join(", ");
    return menu(
      m,
      [
        { value: "admin", label: tr("Admin") },
        { value: "member", label: tr("Membre") },
        { value: "guest", label: billed ? tr("Invité (gratuit)") : tr("Invité"), ...(kept ? { ask: tr`Passer ${nameOf(m)} invité ? ${nameOf(m)} ne verra plus que : ${kept}.` } : {}) },
      ],
      { value: "disable", label: tr("Retirer de l'équipe"), ask: tr`Retirer ${nameOf(m)} de l'équipe ? Ses accès s'arrêtent tout de suite. Tu pourras réactiver son compte.` },
    );
  };
  const guestMenu = (m: Person) =>
    menu(
      m,
      [
        { value: "guest", label: tr("Invité") },
        {
          value: "member",
          label: tr("Passer membre"),
          ask: billed ? tr`Passer ${nameOf(m)} membre ? ${nameOf(m)} verra les projets ouverts à l'équipe et comptera dans l'abonnement.` : tr`Passer ${nameOf(m)} membre ? ${nameOf(m)} verra les projets ouverts à l'équipe.`,
          costs: billed,
        },
      ],
      { value: "disable", label: tr("Retirer"), ask: tr`Retirer ${nameOf(m)} de tous ses projets ? Ses accès s'arrêtent tout de suite.` },
    );

  const memberRows = members
    .map((m) => {
      if (support.has(m.id)) return line(m, tr("Accès temporaire"), fixed(tr("Support")));
      const small = m.role === "owner" && billed ? tr`${m.email} · gère l'abonnement` : m.email;
      return line(m, small, manage && m.role !== "owner" && m.id !== user.id ? memberMenu(m) : fixed(roleLabel[m.role] ?? m.role));
    })
    .join("");
  const guestRows = guests
    .map((m) => {
      const where = projects(m).map((p) => `${p.name} (${(library.access.roleDef(workspaceId, p.id, p.role)?.label ?? p.role).toLowerCase()})`);
      const pages = pageOnly.find((g) => g.email === m.email)?.pages.map((p) => tr`« ${p.title} »`) ?? [];
      return line(m, `${m.email} · ${[...where, ...pages].join(", ") || tr("aucun projet")}`, manage ? guestMenu(m) : fixed(roleLabel.guest!));
    })
    .join("");
  const outside = pageOnly.filter((g) => !guests.some((m) => m.email === g.email));
  const came = outside.filter((g) => g.opened);
  const invites = (manage ? store.openInvites(workspaceId) : []).filter((i) => !i.project_id || library.folder(i.project_id)?.name);
  const waitingRows =
    invites
      .map((i) => {
        const until = new Date(i.expires_at).toLocaleDateString(locale(), { day: "numeric", month: "long" });
        const where = i.project_id ? (library.folder(i.project_id)?.name ?? "") : tr("Dans l'équipe");
        return tr`<li class="sh-pending">${GHOST}<div class="sh-who"><b>${esc(i.email)}</b><small>${esc(where)} · valable jusqu'au ${esc(until)}</small></div><span class="sh-rtxt">${esc(roleLabel[i.role] ?? i.role)}</span><form method="post" action="/id/team/revoke-invite"><input type="hidden" name="id" value="${esc(i.id)}"><button class="sh-x" title="Annuler l'invitation" aria-label="Annuler l'invitation">×</button></form></li>`;
      })
      .join("") +
    outside
      .filter((g) => !g.opened)
      .map((g) => pageGuestRow(g))
      .join("");
  const waiting = invites.length + outside.length - came.length;
  const offRows = off
    .map((m) => line(m, m.email, `<form method="post" action="/id/team/member"><input type="hidden" name="user" value="${esc(m.id)}"><button class="btn sm" name="action" value="enable">${tr("Réactiver")}</button></form>`))
    .join("");

  const link = opts.inviteLink
    ? tr`<div class="note"><b>${opts.mailed ? tr`Invitation envoyée par e-mail à ${esc(opts.invitedEmail)}.` : tr`Invitation créée pour ${esc(opts.invitedEmail)}.`}</b> ${opts.mailed ? tr("Tu peux aussi lui passer ce lien") : tr("Envoie-lui ce lien")} (valable 14 jours) :${copyField("invite", opts.inviteLink)}</div>`
    : opts.done
      ? `<div class="note">${esc(opts.done)}</div>`
      : "";
  const tip = [
    billed ? tr("Pour un client ou un prestataire, invite-le plutôt dans son projet : c'est gratuit.") : tr("Pour un client ou un prestataire, invite-le plutôt dans son projet : il ne verra que lui."),
    domain ? tr`Toute personne avec une adresse @${esc(domain)} peut aussi entrer.` : "",
  ].filter(Boolean);
  const invite = manage
    ? tr`<form method="post" action="/id/team/invite" class="sh-invite"><div class="sh-field"><input type="text" name="email" required placeholder="Ajouter un membre par e-mail" autocomplete="off" aria-label="E-mail"><select name="role" class="sh-rsel" aria-label="Rôle"><option value="member">Membre</option><option value="admin">Admin</option></select></div><button class="btn primary">Inviter</button></form>
<p class="sh-tip">${tip.join(" ")}</p>${link}`
    : "";
  const menus = `<script>document.addEventListener("change",(e)=>{const s=e.target.closest("[data-now]");if(!s)return;const ask=s.selectedOptions[0].dataset.ask;if(ask&&!confirm(ask)){s.value=s.dataset.now;return}s.form.submit()})</script>`;
  // What the members cost, from the hosted site (owners and admins; nothing on a self-host).
  const bill = `<script>fetch("/id/api/plan",{credentials:"same-origin"}).then((r)=>r.ok?r.json():null).then((p)=>{const e=document.querySelector("[data-bill]");if(!p||!p.paid||p.seat_amount==null||!e)return;const m=p.seat_amount/(p.period==="6m"?6:1),n=+e.dataset.bill;const f=(c)=>(c/100).toLocaleString("${locale()}",{minimumFractionDigits:c%100?2:0,maximumFractionDigits:2})+" "+(p.currency==="usd"?"$":p.currency.toUpperCase());const a=document.createElement("a");a.href="/review/settings/billing";a.textContent=n+" × "+f(m)+" = "+f(n*m)+" ${tr("par mois")}";e.append(a);document.querySelectorAll("[data-costs]").forEach((o)=>o.dataset.ask+=" (+ "+f(m)+" ${tr("par mois")})")}).catch(()=>{})</script>`;
  return page({
    title: tr("Équipe"),
    user,
    body: tr`<h1>Équipe</h1>${peopleStyle()}<div class="share">${errorBox(opts.error)}${invite}
<h3>Membres · ${counted}<span class="sh-h" data-bill="${counted}"></span></h3><ul>${memberRows}</ul>
${guests.length + came.length ? tr`<h3>Invités · ${guests.length + came.length}${billed ? tr`<span class="sh-h">Gratuit</span>` : ""}</h3><ul>${guestRows}${came.map((g) => pageGuestRow(g)).join("")}</ul>` : ""}
${waiting ? tr`<h3>En attente · ${waiting}</h3><ul>${waitingRows}</ul>` : ""}
${off.length ? tr`<h3>Désactivés · ${off.length}</h3><ul>${offRows}</ul>` : ""}
<p class="sh-tip sh-foot"><a class="link" href="/id/roles">Rôles de l'équipe</a> · <a class="link" href="/review/settings/agents">Agents</a></p></div>${opts.otherTeams ?? ""}${manage ? menus : ""}${manage && billed ? bill : ""}`,
  });
}
