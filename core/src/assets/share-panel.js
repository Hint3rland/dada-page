/* Dada Page: the "Share" panel of a Doc, a Sheet or a Canvas. Served at /id/share.js, with tr() in front.
 * window.dadaShare.open({kind, ref, anchor}) opens it under the button; false when the page is not in the
 * library (nothing to share yet).
 * The icons come from Pond's icon set, MIT License, Copyright (c) 2026 Raphael Salaja, https://github.com/raphaelsalaja/pond. */
const CSS = `.dsh{--bg:var(--d-bg-raised,var(--d-bg,#fff));--ink:var(--d-ink,#1f1e1c);--ink2:var(--d-ink-2,#73726e);--ink3:var(--d-ink-3,#a6a5a1);--line:var(--d-line,#ebeae6);--soft:color-mix(in srgb,var(--ink) 6%,var(--bg));--hover:var(--d-hover,rgba(55,53,47,.06));--shadow:var(--d-shadow-menu,0 0 0 1px rgba(15,15,15,.05),0 3px 6px rgba(15,15,15,.08),0 9px 24px rgba(15,15,15,.14));
position:fixed;margin:0;inset:auto;width:400px;max-width:calc(100vw - 16px);max-height:calc(100dvh - 72px);padding:0;border:0;border-radius:12px;background:var(--bg);color:var(--ink);box-shadow:var(--shadow);font:400 14px/1.35 var(--d-font,Inter,ui-sans-serif,system-ui,sans-serif);overflow:auto;outline:0;animation:dsh .14s cubic-bezier(.2,.8,.2,1)}
@keyframes dsh{from{opacity:0;translate:0 -4px}}
.dsh::backdrop{background:transparent}
.dsh,.dsh *{box-sizing:border-box}
.dsh [hidden]{display:none!important}
.dsh p{margin:0}
.dsh svg{flex:none;width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:1.25;stroke-linecap:round;stroke-linejoin:round}
.dsh button,.dsh a{appearance:none;margin:0;padding:0;border:0;background:none;color:inherit;font:inherit;text-decoration:none;cursor:pointer}
.dsh :is(button,a):focus-visible{outline:2px solid var(--ink3);outline-offset:-1px}
.dsh section{padding:8px}
.dsh section+section{border-top:1px solid var(--line)}
.dsh .field{display:flex;flex-wrap:wrap;align-items:center;gap:4px;min-height:36px;padding:4px;border-radius:8px;background:var(--soft);box-shadow:inset 0 0 0 1px transparent;transition:box-shadow .12s}
.dsh .field:focus-within{background:var(--bg);box-shadow:inset 0 0 0 1px var(--ink3)}
.dsh .field input{flex:1;min-width:120px;height:28px;padding:0 6px;border:0;border-radius:0;outline:0;background:none;box-shadow:none;color:var(--ink);font:inherit}
.dsh .field input::placeholder{color:var(--ink3);opacity:1}
.dsh .quiet{display:inline-flex;align-items:center;gap:2px;height:28px;padding:0 4px 0 8px;border-radius:6px;color:var(--ink2);font-size:13px;white-space:nowrap}
.dsh .quiet svg,.dsh .item>.go{width:14px;height:14px;color:var(--ink3)}
.dsh .quiet:hover,.dsh .quiet[aria-expanded=true]{background:var(--hover);color:var(--ink)}
.dsh .main{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 10px;border-radius:6px;background:var(--d-primary,#1f1e1c);color:var(--d-on-primary,#fff);font-size:13px;font-weight:500;white-space:nowrap}
.dsh .main:hover{opacity:.88}.dsh .main:disabled{opacity:.45}
.dsh .main svg{width:16px;height:16px}
.dsh .item{display:flex;align-items:center;gap:10px;width:100%;min-height:44px;padding:4px 8px;border-radius:8px;text-align:left}
.dsh button.item:hover,.dsh .item[aria-expanded=true]{background:var(--hover)}
.dsh .item>.tx,.dsh .opt>.tx{flex:1;min-width:0}
.dsh .tx b{display:block;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh .tx small{display:block;font-size:12px;color:var(--ink2)}
.dsh .item .tx small{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh .item>.val{color:var(--ink2);font-size:13px;white-space:nowrap}
.dsh .item.thin{min-height:34px}
.dsh .sq{flex:none;display:grid;place-items:center;width:28px;height:28px;border-radius:7px;background:var(--soft);color:var(--ink2)}
.dsh .sq.on{background:var(--d-accent-soft,#fbece8);color:var(--d-accent,#d9634c)}
.dsh .thin>svg{width:16px;height:16px;margin:0 6px;color:var(--ink2)}
.dsh .av{flex:none;width:28px;height:28px;border-radius:50%;display:grid;place-items:center;color:#fff;font-size:11px;font-weight:600;line-height:1}
.dsh .av.wait{background:none;color:var(--ink3);box-shadow:inset 0 0 0 1px var(--ink3)}
.dsh .faces{display:flex;flex:none}
.dsh .faces .av{width:24px;height:24px;font-size:9.5px;box-shadow:0 0 0 2px var(--bg)}
.dsh .faces .av+.av{margin-left:-2px}
.dsh .field+.item,.dsh .hint+.item{margin-top:4px}
.dsh .faces .n{background:var(--soft);color:var(--ink2)}
.dsh .head{display:flex;align-items:center;gap:2px;height:32px;padding-right:8px;font-weight:500}
.dsh .head button{display:grid;place-items:center;width:28px;height:28px;border-radius:6px;color:var(--ink2)}
.dsh .head button:hover{background:var(--hover)}
.dsh .in{padding:2px 8px 4px 46px}
.dsh .chip{display:inline-flex;align-items:center;max-width:100%;height:26px;padding-left:8px;border-radius:6px;background:var(--bg);box-shadow:inset 0 0 0 1px var(--line);font-size:13px}
.dsh .chip span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh .chip button{display:grid;place-items:center;width:24px;height:26px;color:var(--ink3)}
.dsh .chip button:hover{color:var(--ink)}
.dsh .chip svg{width:12px;height:12px;stroke-width:1.6}
.dsh .hint{padding:6px 2px 2px;font-size:12px;color:var(--ink2)}
.dsh section>.hint{padding:6px 8px 2px}
.dsh .hint.bad{color:light-dark(#a3261c,#ff9b90)}
.dsh .sw{position:relative;width:30px;height:18px;flex:none}
.dsh .sw input{position:absolute;inset:0;width:100%;height:100%;margin:0;opacity:0;cursor:pointer}
.dsh .sw i{display:block;height:100%;border-radius:9px;background:var(--ink3);transition:background .15s;pointer-events:none}
.dsh .sw i::after{content:"";position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:#fff;transition:translate .15s}
.dsh .sw :checked+i{background:var(--d-accent,#d9634c)}
.dsh .sw :checked+i::after{translate:12px 0}
.dsh .sw :focus-visible+i{outline:2px solid var(--ink3);outline-offset:2px}
.dsh label.item{cursor:pointer}
.dsh .foot{display:flex;align-items:center;justify-content:space-between}
.dsh .foot .quiet{gap:6px;padding:0 8px}.dsh .foot .quiet svg{width:16px;height:16px;color:inherit}
.dsh .foot .main{height:32px;padding:0 12px;margin-left:auto}
.dsh .menu{position:fixed;z-index:2;width:300px;max-width:calc(100vw - 16px);max-height:calc(100dvh - 24px);overflow:auto;padding:6px;border-radius:10px;background:var(--bg);box-shadow:var(--shadow)}
.dsh .menu.small{width:200px}
.dsh .opt{display:flex;align-items:center;gap:10px;width:100%;min-height:32px;padding:6px 8px;border-radius:6px;text-align:left}
.dsh .opt:hover,.dsh .opt:focus-visible{background:var(--hover);outline:0}
.dsh .opt:disabled{opacity:.45;cursor:default}
.dsh .opt>svg{color:var(--ink2)}.dsh .opt>.tick{width:16px;height:16px;color:var(--ink)}
.dsh .day{position:absolute;width:1px;height:1px;opacity:0;pointer-events:none}
@media (max-width:480px){.dsh .field input{font-size:16px}}
@media (prefers-reduced-motion:reduce){.dsh,.dsh *{animation:none;transition:none}}`;
const DRAWINGS = {
  x: "<path d='M 4.75 4.75 L 13.25 13.25 M 13.25 4.75 L 4.75 13.25'/>",
  down: "<path d='M 4.875 7 L 8.125 10.25 A 1.25 1.25 0 0 0 9.875 10.25 L 13.125 7'/>",
  left: "<path d='M 11 4.875 L 7.75 8.125 A 1.25 1.25 0 0 0 7.75 9.875 L 11 13.125'/>",
  check: "<path d='M 3.875 9.375 L 6.25 11.75 A 1.125 1.125 0 0 0 7.75 11.75 L 14.125 5.375'/>",
  lock: "<path d='M 6 8 V 5.625 A 3 3 0 0 1 12 5.625 V 8'/><path d='M 5.25 8 L 12.75 8 A 1.875 1.875 0 0 1 14.625 9.875 L 14.625 13.5 A 1.875 1.875 0 0 1 12.75 15.375 L 5.25 15.375 A 1.875 1.875 0 0 1 3.375 13.5 L 3.375 9.875 A 1.875 1.875 0 0 1 5.25 8 Z'/><path d='M 9 11 V 12.75'/>",
  globe: "<path d='M 2.125 9 A 6.875 6.875 0 1 0 15.875 9 A 6.875 6.875 0 1 0 2.125 9 Z'/><path d='M 9 2.125 A 3.25 6.875 0 0 1 9 15.875 A 3.25 6.875 0 0 1 9 2.125'/><path d='M 2.125 9 H 15.875'/>",
  key: "<path d='M 2.375 12.25 A 3.375 3.375 0 1 0 9.125 12.25 A 3.375 3.375 0 1 0 2.375 12.25 Z'/><path d='M 8.125 9.875 L 14.75 3.25'/><path d='M 14 4 L 15.25 5.125'/><path d='M 12.125 5.875 L 13.125 7'/>",
  link: "<path d='M 7.5 5.5 H 6 A 3.5 3.5 0 0 0 6 12.5 H 7.5'/><path d='M 10.5 5.5 H 12 A 3.5 3.5 0 0 1 12 12.5 H 10.5'/><path d='M 6.5 9 H 11.5'/>",
  clock: "<path d='M 2.125 9 A 6.875 6.875 0 1 0 15.875 9 A 6.875 6.875 0 1 0 2.125 9 Z'/><path d='M 9 5.25 L 9 8.625 A 0.75 0.75 0 0 0 9.375 9.25 L 11.5 10.5'/>",
  dl: "<path d='M 9 2.375 V 10.75'/><path d='M 5.5 7.25 L 8.125 9.875 A 1.25 1.25 0 0 0 9.875 9.875 L 12.5 7.25'/><path d='M 2.375 11.25 L 2.375 13.375 A 2.25 2.25 0 0 0 4.625 15.625 L 13.375 15.625 A 2.25 2.25 0 0 0 15.625 13.375 L 15.625 11.25'/>",
  ext: "<path d='M 7.25 2.375 L 4.625 2.375 A 2.25 2.25 0 0 0 2.375 4.625 L 2.375 13.375 A 2.25 2.25 0 0 0 4.625 15.625 L 13.375 15.625 A 2.25 2.25 0 0 0 15.625 13.375 L 15.625 10.75'/><path d='M 8.375 9.625 L 15.625 2.375'/><path d='M 11.375 2.375 L 14.625 2.375 A 1 1 0 0 1 15.625 3.375 L 15.625 6.625'/>",
  chev: "<path d='M 7 4.875 L 10.25 8.125 A 1.25 1.25 0 0 1 10.25 9.875 L 7 13.125'/>",
  users: "<path d='M 6 5.75 A 3 3 0 1 0 12 5.75 A 3 3 0 1 0 6 5.75 Z'/><path d='M 8.75 15.625 L 3.875 15.625 A 5.125 4.5 0 0 1 8.5 11.125'/><path d='M 10.625 13.125 H 15.625 M 13.125 10.625 V 15.625'/>",
  mail: "<rect x='2.375' y='3.875' width='13.25' height='10.25' rx='2'/><path d='M 2.75 5.25 L 8.1 9.4 A 1.5 1.5 0 0 0 9.9 9.4 L 15.25 5.25'/>",
};
const icon = (name, cls) => `<svg viewBox="0 0 18 18" aria-hidden="true"${cls ? ` class="${cls}"` : ""}>${DRAWINGS[name]}</svg>`;
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const initials = (name) => String(name).split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("");
/** The same colour as this person's avatar in the top bar (here.ts). */
const COLORS = ["#2f6fe0", "#0f9d76", "#b4579b", "#d08a12", "#7a5af5", "#c2412d", "#1d8fb0", "#5f7d1f"];
const colorOf = (id) => {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return COLORS[h % COLORS.length];
};
const face = (m) => `<span class="av" style="background:${colorOf(m.id)}" aria-hidden="true">${esc(initials(m.name))}</span>`;
async function call(url, method, body) {
  const r = await fetch(url, { method: method || "GET", credentials: "same-origin", headers: { accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) }, body: body && JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.error || tr("Dada Page ne répond pas. Réessaie dans un instant.")), { status: r.status });
  return data;
}
/** The end of a day, where the person is. */
const endOf = (day) => new Date(`${day}T23:59:59`).toISOString();
const dayOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const inDays = (n) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return dayOf(d);
};

let box = null;
let opening = false;
async function open({ kind, ref, anchor }) {
  if (box || opening) return true;
  opening = true;
  const api = `/id/api/share/${encodeURIComponent(kind)}/${encodeURIComponent(ref)}`;
  let share;
  let people = null;
  let peopleUrl = null;
  const loadPeople = async () => {
    // Without it the link's settings still work.
    if (peopleUrl) people = await call(peopleUrl).catch(() => null);
  };
  try {
    share = await call(api);
    peopleUrl = share.project && `/id/api/projects/${encodeURIComponent(share.project.id)}/members`;
    await loadPeople();
  } catch {
    return false;
  } finally {
    opening = false;
  }
  const before = document.activeElement;
  box = document.createElement("dialog");
  box.className = "dsh";
  box.tabIndex = -1;
  box.setAttribute("aria-label", tr("Partager"));
  // In its own shadow: each page has its styles, none of them reaches this panel.
  const host = document.createElement("dada-share");
  const root = host.attachShadow({ mode: "open" });
  root.innerHTML = `<style>${CSS}</style>`;
  root.appendChild(box);
  document.body.appendChild(host);
  const $ = (sel) => box?.querySelector(sel);

  // ---------- what it shows ----------
  let view = "main";
  let role = people?.roles.find((r) => r.id === "viewer") ?? people?.roles.at(-1);
  /** Said under the field it is about: "invite" or "link". */
  let note = null;
  const noteAt = (at) => (note?.at === at ? `<p role="status" class="hint${note.bad ? " bad" : ""}">${esc(note.text)}</p>` : "");
  const isLive = () => Boolean(share.link?.active && !share.link.ended);
  const LOCKS = () => [
    { id: "off", icon: "lock", name: share.project ? tr("Personnes du projet seulement") : tr("L'équipe seulement"), sub: tr("Aucun lien pour l'extérieur") },
    { id: "email", icon: "mail", name: tr("Certaines adresses e-mail"), sub: share.can_mail ? tr("Chacun reçoit un code pour ouvrir") : tr("Ce serveur n'envoie pas d'e-mails"), off: !share.can_mail },
    { id: "password", icon: "key", name: tr("Avec un mot de passe"), sub: tr("Sans compte, en lecture seule") },
    { id: "public", icon: "globe", name: tr("Toute personne qui a le lien"), sub: tr("Sans compte, en lecture seule") },
  ];
  const lockNow = () => (share.link?.active ? share.link.lock : "off");

  const inviteHtml = () =>
    people?.your_rights.includes("members")
      ? `<form class="field" data-invite><input type="text" inputmode="email" autocomplete="off" name="email" placeholder="${tr("Inviter par e-mail")}" aria-label="${tr("Inviter par e-mail")}"><button type="button" class="quiet" data-menu="role" aria-haspopup="menu">${esc(role.label)}${icon("down")}</button><button class="main" hidden>${tr("Inviter")}</button></form>${noteAt("invite") || `<p class="hint" data-scope hidden>${tr`Cette personne verra tout le projet « ${esc(share.project.name)} ».`}</p>`}`
      : "";
  const peopleRow = () => {
    if (!people) return `<div class="item"><span class="sq">${icon("users")}</span><span class="tx"><b>${esc(share.team)}</b><small>${tr("Toute l'équipe a accès")}</small></span></div>`;
    const all = people.members;
    const n = all.length + people.invites.length;
    return `<button type="button" class="item" data-people><span class="sq">${icon("users")}</span><span class="tx"><b>${esc(share.project.name)}</b><small>${n === 1 ? tr("1 personne a accès") : tr`${n} personnes ont accès`}</small></span><span class="faces">${all.slice(0, 3).map(face).join("")}${n > 3 ? `<span class="av n">+${n - 3}</span>` : ""}</span>${icon("chev", "go")}</button>`;
  };
  const linkHtml = () => {
    if (!share.can_link) return "";
    const l = share.link;
    const lock = LOCKS().find((x) => x.id === lockNow());
    let html = `<button type="button" class="item" data-menu="lock" aria-haspopup="menu"><span class="sq${isLive() ? " on" : ""}">${icon(lock.icon)}</span><span class="tx"><b>${lock.name}</b><small>${lock.sub}</small></span>${icon("down", "go")}</button>`;
    if (lock.id === "email")
      html += `<div class="in"><form class="field" data-allow>${l.allowed.map((a) => `<span class="chip"><span>${esc(a)}</span><button type="button" data-remove="${esc(a)}" aria-label="${tr`Retirer ${esc(a)}`}">${icon("x")}</button></span>`).join("")}<input type="text" inputmode="email" autocomplete="off" name="entry" placeholder="${l.allowed.length ? tr("Ajouter…") : tr("nom@client.com ou @client.com")}" aria-label="${tr("Adresse autorisée")}"></form></div>`;
    if (lock.id === "password")
      html += `<div class="in"><form class="field" data-password><input name="password" autocomplete="off" spellcheck="false" maxlength="128" aria-label="${tr("Mot de passe")}" value="${esc(l.password)}"><button type="button" class="quiet" data-copy-password>${tr("Copier")}</button></form></div>`;
    if (noteAt("link")) html += `<div class="in">${noteAt("link")}</div>`;
    if (lock.id !== "off") {
      const end = l.expires_at && new Date(l.expires_at);
      const said = !end ? tr("Aucune") : l.ended ? tr("Expiré") : end.toLocaleDateString(LOCALE, { day: "numeric", month: "long", ...(end.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }) });
      html += `<button type="button" class="item thin" data-menu="end" aria-haspopup="menu">${icon("clock")}<span class="tx">${tr("Date de fin")}</span><span class="val">${said}</span>${icon("down", "go")}</button><input type="date" class="day" data-day tabindex="-1" aria-hidden="true" min="${dayOf(new Date())}">
<label class="item thin">${icon("dl")}<span class="tx">${tr("Téléchargement autorisé")}</span><span class="sw"><input type="checkbox" role="switch" data-download${l.allow_download ? " checked" : ""}><i></i></span></label>`;
    }
    return `<section>${html}</section>`;
  };
  const peopleView = () => {
    const label = (id) => people.roles.find((r) => r.id === id)?.label ?? id ?? "";
    return `<section><div class="head"><button type="button" data-back aria-label="${tr("Retour")}">${icon("left")}</button>${esc(share.project.name)}</div>
${people.members.map((m) => `<div class="item">${face(m)}<span class="tx"><b>${esc(m.name)}</b><small>${esc(m.email)}</small></span><span class="val">${esc(m.role_label)}</span></div>`).join("")}${people.invites.map((i) => `<div class="item"><span class="av wait" aria-hidden="true">${esc(initials(i.email))}</span><span class="tx"><b>${esc(i.email)}</b><small>${tr("Invitation envoyée")}</small></span><span class="val">${esc(label(i.role))}</span></div>`).join("")}</section>`;
  };
  const FIELDS = ["email", "entry", "password"];
  const paint = () => {
    if (!box) return;
    // After a refusal, what was typed stays there to be corrected.
    const typed = note?.bad ? FIELDS.map((name) => $(`[name=${name}]`)?.value) : [];
    const top = box.scrollTop;
    box.innerHTML =
      view === "people"
        ? peopleView()
        : `<section>${inviteHtml()}${peopleRow()}</section>${linkHtml()}<section class="foot">${isLive() ? `<a class="quiet" href="${esc(share.link.url)}?view=1" target="_blank" rel="noopener">${icon("ext")}${tr("Aperçu")}</a>` : ""}<button class="main" type="button" data-copy>${icon("link")}<span>${isLive() ? tr("Copier le lien") : tr("Copier le lien de l'équipe")}</span></button></section>`;
    box.scrollTop = top;
    typed.forEach((value, i) => {
      const field = $(`[name=${FIELDS[i]}]`);
      if (value && field) field.value = value;
    });
    typing();
  };
  /** "Invite" and what it opens show once an address is being typed. */
  const typing = () => {
    const some = Boolean($("[name=email]")?.value.trim());
    if ($("[data-invite] .main")) $("[data-invite] .main").hidden = !some;
    if ($("[data-scope]")) $("[data-scope]").hidden = !some;
  };
  const place = () => {
    const r = anchor?.getBoundingClientRect();
    const right = r ? Math.max(8, innerWidth - r.right) : (innerWidth - box.offsetWidth) / 2;
    box.style.top = `${r ? r.bottom + 8 : 64}px`;
    box.style.right = `${Math.min(right, Math.max(8, innerWidth - box.offsetWidth - 8))}px`;
    closeMenu();
  };

  // ---------- small menus ----------
  let menu = null;
  function closeMenu(back) {
    menu?.el.remove();
    menu?.from.setAttribute("aria-expanded", "false");
    if (back) menu?.from.focus();
    menu = null;
  }
  const MENUS = {
    role: () => ({ small: true, list: people.roles.map((r) => ({ id: r.id, name: r.label, on: r === role })), pick: (id) => ((role = people.roles.find((r) => r.id === id)), ($("[data-menu=role]").firstChild.data = role.label), $("[name=email]").focus()) }),
    lock: () => ({
      list: LOCKS().map((x) => ({ ...x, on: x.id === lockNow() })),
      pick: (id) => id !== lockNow() && save(id === "off" ? { active: false } : { active: true, lock: id }, id === "email" ? "[name=entry]" : "[data-menu=lock]"),
    }),
    end: () => ({
      small: true,
      list: [["", tr("Aucune")], ["1", tr("Dans un jour")], ["7", tr("Dans 7 jours")], ["30", tr("Dans 30 jours")], ["day", tr("Choisir une date…")]].map(([id, name]) => ({ id, name, on: id === "" && !share.link.expires_at })),
      pick: (id) => (id === "day" ? pickDay() : save({ expires_at: id ? endOf(inDays(Number(id))) : null }, "[data-menu=end]")),
    }),
  };
  const pickDay = () => {
    const input = $("[data-day]");
    // Over the row it belongs to, so the calendar opens there.
    const r = $("[data-menu=end]").getBoundingClientRect();
    Object.assign(input.style, { position: "fixed", left: `${r.right - 150}px`, top: `${r.bottom - 2}px` });
    try {
      input.showPicker();
    } catch {
      input.focus();
    }
  };
  const openMenu = (from) => {
    const again = menu?.from === from;
    closeMenu();
    if (again) return;
    const { list, pick, small } = MENUS[from.dataset.menu]();
    const el = document.createElement("div");
    el.className = `menu${small ? " small" : ""}`;
    el.setAttribute("role", "menu");
    el.innerHTML = list.map((o) => `<button type="button" class="opt" role="menuitemradio" aria-checked="${o.on}" data-pick="${esc(o.id)}"${o.off ? " disabled" : ""}>${o.icon ? icon(o.icon) : ""}<span class="tx"><b style="font-weight:${o.sub ? 500 : 400}">${esc(o.name)}</b>${o.sub ? `<small>${esc(o.sub)}</small>` : ""}</span>${o.on ? icon("check", "tick") : ""}</button>`).join("");
    box.appendChild(el);
    const r = from.getBoundingClientRect();
    el.style.left = `${Math.max(8, Math.min(r.right - el.offsetWidth, innerWidth - el.offsetWidth - 8))}px`;
    const below = r.bottom + 4;
    el.style.top = `${below + el.offsetHeight > innerHeight - 8 ? Math.max(8, r.top - el.offsetHeight - 4) : below}px`;
    from.setAttribute("aria-expanded", "true");
    menu = { el, from, pick };
    (el.querySelector("[aria-checked=true]") ?? el.querySelector(".opt")).focus({ focusVisible: false });
  };

  // ---------- changes ----------
  const copy = async (text, label) => {
    const was = label.textContent;
    try {
      await navigator.clipboard.writeText(text);
      label.textContent = tr("Copié");
    } catch {
      prompt(tr("Copie ce texte :"), text);
    }
    setTimeout(() => (label.textContent = was), 1600);
  };
  // One change at a time, in order: two quick ones never cross.
  let queue = Promise.resolve();
  const save = (change, focus) => {
    queue = queue.then(async () => {
      note = null;
      try {
        share = await call(api, "PUT", change);
      } catch (e) {
        note = { at: "link", text: e.message, bad: true };
      }
      paint();
      if (focus) $(focus)?.focus({ focusVisible: false });
    });
    return queue;
  };
  const allow = () => {
    const field = $("[name=entry]");
    const added = field?.value.split(/[\s,;]+/).filter(Boolean) ?? [];
    if (added.length) void save({ allowed: [...share.link.allowed, ...added] }, "[name=entry]");
  };

  // The page behind has its own shortcuts: typing here must not reach them.
  for (const type of ["keydown", "keyup", "keypress", "paste", "copy", "cut"]) box.addEventListener(type, (e) => e.stopPropagation());
  box.addEventListener("pointerdown", (e) => {
    if (menu && !menu.el.contains(e.target) && !menu.from.contains(e.target)) closeMenu();
    const r = box.getBoundingClientRect();
    const inside = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
    if (e.target === box && !inside) box.close();
  });
  box.addEventListener("cancel", (e) => {
    // Escape closes the menu first, then goes back, then closes the panel.
    if (!menu && view === "main") return;
    e.preventDefault();
    if (menu) return closeMenu(true);
    view = "main";
    paint();
  });
  box.addEventListener("keydown", (e) => {
    if (menu && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      e.preventDefault();
      const all = [...menu.el.querySelectorAll(".opt:not(:disabled)")];
      all.at((all.indexOf(root.activeElement) + (e.key === "ArrowDown" ? 1 : -1)) % all.length)?.focus();
    }
    // Backspace in an empty field takes the last address out.
    if (e.key === "Backspace" && e.target.name === "entry" && !e.target.value && share.link.allowed.length) void save({ allowed: share.link.allowed.slice(0, -1) }, "[name=entry]");
    if ((e.key === "," || e.key === ";") && e.target.name === "entry") {
      e.preventDefault();
      allow();
    }
  });
  box.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if ("pick" in b.dataset) {
      const { pick } = menu;
      closeMenu(true);
      return void pick(b.dataset.pick);
    }
    if (b.dataset.menu) return openMenu(b);
    if ("people" in b.dataset || "back" in b.dataset) {
      view = "people" in b.dataset ? "people" : "main";
      paint();
      $(view === "people" ? "[data-back]" : "[data-people]").focus({ focusVisible: false });
    }
    if ("copy" in b.dataset) void copy(isLive() ? share.link.url : share.app_url, b.querySelector("span"));
    if ("copyPassword" in b.dataset) void copy($("[name=password]").value, b);
    if (b.dataset.remove) void save({ allowed: share.link.allowed.filter((x) => x !== b.dataset.remove) }, "[name=entry]");
  });
  box.addEventListener("input", (e) => {
    if (note?.at === "link" && (e.target.name === "entry" || e.target.name === "password")) {
      note = null;
      $(".in .hint")?.parentElement.remove();
    }
    if (e.target.name !== "email") return;
    if (note?.at === "invite") {
      const { value } = e.target;
      note = null;
      paint();
      $("[name=email]").value = value;
      $("[name=email]").focus();
    }
    typing();
  });
  box.addEventListener("change", (e) => {
    const t = e.target;
    if ("download" in t.dataset) void save({ allow_download: t.checked }, "[data-download]");
    if ("day" in t.dataset && t.value) void save({ expires_at: endOf(t.value) }, "[data-menu=end]");
    if (t.name === "password") void save({ password: t.value });
    // An address typed and left there counts too.
    if (t.name === "entry") allow();
  });
  box.addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = e.target;
    // Enter fires "change" on some browsers only: adding twice changes nothing.
    if ("allow" in f.dataset) allow();
    if ("password" in f.dataset) f.elements.password.blur();
    if (!("invite" in f.dataset) || !f.elements.email.value.trim()) return;
    f.querySelector(".main").disabled = true;
    try {
      const { results } = await call(peopleUrl, "POST", { email: f.elements.email.value, role: role.id });
      const bad = results.find((r) => r.kind === "error");
      const unsent = results.find((r) => r.kind === "invited" && !r.mailed && r.link);
      note = bad
        ? { at: "invite", text: bad.error, bad: true }
        : { at: "invite", text: unsent ? tr`L'e-mail n'est pas parti. Envoie ce lien à ${unsent.email} : ${unsent.link}` : tr("Invitation envoyée") };
      await loadPeople();
    } catch (error) {
      note = { at: "invite", text: error.message, bad: true };
    }
    paint();
    $("[name=email]")?.focus();
  });
  addEventListener("resize", place);
  box.addEventListener("close", () => {
    removeEventListener("resize", place);
    host.remove();
    box = null;
    before?.focus?.({ focusVisible: false });
  });

  paint();
  box.showModal();
  place();
  // On a phone the keyboard would hide half of it.
  (matchMedia("(pointer:fine)").matches ? ($("[name=email]") ?? box) : box).focus();
  return true;
}
window.dadaShare = { open };
