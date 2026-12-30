/* Dada Page: the "Share" panel of a page of any kind. Served at /id/share.js, with tr() in front.
 * window.dadaShare.open({kind, ref, anchor}) opens it under the button; false when the page is not in the
 * library (nothing to share yet). A Web page or a Deck also gives:
 *   address  {url, close()}: its own public address in the page library, when that one is open. close() shuts it.
 *   changed  called after each change, for a screen that says who can open the page.
 *   more     called for "Plus d'options", what only that screen has.
 * The icons come from Pond's icon set, MIT License, Copyright (c) 2026 Raphael Salaja, https://github.com/raphaelsalaja/pond. */
/** The colours of the avatars in the top bar (here.ts). */
const COLORS = ["#2f6fe0", "#0f9d76", "#b4579b", "#d08a12", "#7a5af5", "#c2412d", "#1d8fb0", "#5f7d1f"];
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
.dsh .tx .plain{font-weight:400}
.dsh .tx small{display:block;font-size:12px;color:var(--ink2)}
.dsh .item .tx small{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh .item>.val{color:var(--ink2);font-size:13px;white-space:nowrap}
.dsh .item.thin{min-height:34px}
.dsh .item>.sq.round{border-radius:50%}.dsh .sq.round svg{width:15px;height:15px}
.dsh .sq{flex:none;display:grid;place-items:center;width:28px;height:28px;border-radius:7px;background:var(--soft);color:var(--ink2)}
.dsh .sq.on{background:var(--d-accent-soft,#fbece8);color:var(--d-accent,#d9634c)}
.dsh .thin>svg{width:16px;height:16px;margin:0 6px;color:var(--ink2)}
.dsh .av{flex:none;width:28px;height:28px;border-radius:50%;display:grid;place-items:center;color:#fff;font-size:11px;font-weight:600;line-height:1}
.dsh .faces{display:flex;flex:none}
.dsh .faces .av{width:24px;height:24px;font-size:9.5px;box-shadow:0 0 0 2px var(--bg)}
.dsh .faces .av+.av{margin-left:-2px}
.dsh .faces .n{background:var(--soft);color:var(--ink2)}
.dsh .head{display:flex;align-items:center;gap:2px;height:32px;padding-right:8px;font-weight:500}
.dsh .head button{display:grid;place-items:center;width:28px;height:28px;border-radius:6px;color:var(--ink2)}
.dsh .head button:hover{background:var(--hover)}
.dsh .in{padding:2px 8px 4px 46px}
.dsh .enter{display:inline-flex;align-items:center;gap:4px;height:28px;padding:0 6px 0 8px;border-radius:6px;color:var(--ink2);font-size:12px}
.dsh .enter:hover{background:var(--hover);color:var(--ink)}
.dsh .enter svg{width:14px;height:14px}
.dsh .guests{padding:4px 0}
.dsh .guests .field,.dsh .head+.field{margin:0 8px 4px}
.dsh .guests>.hint{padding:2px 14px 6px}
.dsh .item>.quiet{margin-right:-4px}
.dsh .wait .av{background:none;color:var(--ink3);font-size:10px;box-shadow:none;border:1px dashed var(--ink3)}
.dsh .wait .tx b{font-weight:400;color:var(--ink2)}.dsh .wait .tx small{color:var(--ink3)}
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
.dsh .apart{position:relative;margin-top:13px}.dsh .apart::before{content:"";position:absolute;inset:-7px 2px auto;height:1px;background:var(--line)}
.dsh .opt:disabled{opacity:.45;cursor:default}
.dsh .opt>svg{color:var(--ink2)}.dsh .opt>.tick{width:16px;height:16px;color:var(--ink)}
.dsh .day{position:absolute;width:1px;height:1px;opacity:0;pointer-events:none}
${COLORS.map((c, i) => `.dsh .c${i}{background:${c}}`).join("")}
@media (max-width:480px){.dsh .field input{font-size:16px}}
@media (prefers-reduced-motion:reduce){.dsh,.dsh *{animation:none;transition:none}}`;
const DRAWINGS = {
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
  user: "<path d='M 6 5.75 A 3 3 0 1 0 12 5.75 A 3 3 0 1 0 6 5.75 Z'/><path d='M 3.875 15.625 A 5.125 4.5 0 0 1 14.125 15.625 Z'/>",
  enter: "<path d='M 14.125 4.375 V 7.75 A 2.25 2.25 0 0 1 11.875 10 H 4.25'/><path d='M 7.375 6.625 L 4 10 L 7.375 13.375'/>",
  mail: "<rect x='2.375' y='3.875' width='13.25' height='10.25' rx='2'/><path d='M 2.75 5.25 L 8.1 9.4 A 1.5 1.5 0 0 0 9.9 9.4 L 15.25 5.25'/>",
  eye: "<path d='M 1.875 9 C 3.375 5.75 6 4.125 9 4.125 C 12 4.125 14.625 5.75 16.125 9 C 14.625 12.25 12 13.875 9 13.875 C 6 13.875 3.375 12.25 1.875 9 Z'/><path d='M 6.75 9 A 2.25 2.25 0 1 0 11.25 9 A 2.25 2.25 0 1 0 6.75 9 Z'/>",
};
const icon = (name, cls) => `<svg viewBox="0 0 18 18" aria-hidden="true"${cls ? ` class="${cls}"` : ""}>${DRAWINGS[name]}</svg>`;
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const initials = (name) => String(name).split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("");
const colorOf = (id) => {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return h % COLORS.length;
};
const face = (m) => `<span class="av c${colorOf(m.id)}" aria-hidden="true">${esc(initials(m.name))}</span>`;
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
async function open({ kind, ref, anchor, address, changed, more }) {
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
  // Not a <style>: the screen of a Web page refuses the ones written in a page.
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(CSS);
  root.adoptedStyleSheets = [sheet];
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
  // A Web page and a Deck are read only for the people invited to them.
  const readOnly = kind === "page" || kind === "deck";
  const LOCKS = () => [
    { id: "off", icon: "lock", name: share.project ? tr("Personnes du projet seulement") : tr("L'équipe seulement"), sub: tr("Aucun lien pour l'extérieur") },
    { id: "email", icon: "mail", name: tr("Certaines adresses e-mail"), sub: share.can_mail ? (readOnly ? tr("Chacun avec son code, en lecture seule") : tr("Chacun avec son code et ses droits")) : tr("Ce serveur n'envoie pas d'e-mails"), off: !share.can_mail },
    { id: "password", icon: "key", name: tr("Avec un mot de passe"), sub: tr("Sans compte, en lecture seule") },
    { id: "public", icon: "globe", name: tr("Toute personne qui a le lien"), sub: tr("Sans compte, en lecture seule") },
  ];
  const lockNow = () => (share.link?.active ? share.link.lock : address ? "public" : "off");

  /** One line to write addresses in: Enter invites. */
  const field = (name, text, more = "") =>
    `<form class="field" data-form="${name}"><input type="text" inputmode="email" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="send" name="${name}" placeholder="${text}" aria-label="${text}">${more}<button class="enter" hidden aria-label="${tr("Inviter")}">${tr("Entrée")}${icon("enter")}</button></form>`;
  /** Someone who has not come yet. */
  const waiting = (email, end, sub) =>
    `<div class="item wait"><span class="av" aria-hidden="true">${email.startsWith("@") ? "@" : esc(initials(email))}</span><span class="tx"><b>${esc(email)}</b><small>${sub}</small></span>${end}</div>`;
  /** What someone may do here, and the menu that changes it. */
  const pickOne = (name, label, who = "") => `<button type="button" class="quiet" data-menu="${name}"${who && ` data-who="${esc(who)}"`} aria-haspopup="menu">${esc(label)}${icon("down")}</button>`;
  const LEVELS = [
    { id: "edit", name: tr("Modifier"), sub: tr("Change le contenu") },
    { id: "suggest", name: tr("Suggérer"), sub: tr("Propose, l'équipe accepte ou refuse") },
    { id: "comment", name: tr("Commenter"), sub: tr("Lit et laisse des commentaires") },
    { id: "view", name: tr("Lire"), sub: tr("Lit, rien d'autre") },
  ].filter((x) => (x.id === "edit" && !readOnly) || x.id === "view" || kind === "write" || (kind === "sheet" && x.id === "comment"));
  const levelOf = (entry) => share.link.levels[entry] ?? "view";
  const levelName = (id) => LEVELS.find((x) => x.id === id).name;
  /** The level given to the next address. */
  let level = "view";
  const guests = () => (share.link?.active && share.link.guests) || [];
  const guestFace = (email) => face({ id: email, name: email });
  const peopleRow = () => {
    const all = [...(people?.members ?? []).map(face), ...guests().map(guestFace)];
    const n = all.length;
    const from = people ? tr`Projet ${esc(share.project.name)}` : tr`Toute l'équipe ${esc(share.team)}`;
    const extra = guests().length;
    const sub = !extra ? from : extra === 1 ? tr`${from} et 1 invité` : tr`${from} et ${extra} invités`;
    const inside = `<span class="sq">${icon("user")}</span><span class="tx"><b>${!people ? tr("Qui a accès") : n === 1 ? tr("1 personne a accès") : tr`${n} personnes ont accès`}</b><small>${sub}</small></span><span class="faces">${all.slice(0, 4).join("")}${n > 4 ? `<span class="av n">+${n - 4}</span>` : ""}</span>`;
    return people || extra ? `<button type="button" class="item" data-people>${inside}${icon("chev", "go")}</button>` : `<div class="item">${inside}</div>`;
  };
  /** Who opened it from outside the team (page-views.ts). */
  const viewsRow = () => {
    const v = share.views;
    if (!v) return "";
    const last = v.openings[0];
    const inside = `<span class="sq">${icon("eye")}</span><span class="tx"><b>${!v.count ? tr("Pas encore ouvert") : v.count === 1 ? tr("1 ouverture") : tr`${v.count} ouvertures`}</b><small>${last ? tr`La dernière : ${esc(last.name)}, ${whenWords(last.at, LOCALE)}` : tr("Tu verras ici qui l'ouvre, et quand")}</small></span>`;
    return v.count ? `<button type="button" class="item" data-views>${inside}${icon("chev", "go")}</button>` : `<div class="item">${inside}</div>`;
  };
  const viewsView = () => {
    const rest = share.views.count - share.views.openings.length;
    return `<section><div class="head"><button type="button" data-back aria-label="${tr("Retour")}">${icon("left")}</button>${tr("Ouvertures")}</div>
${share.views.openings.map((o) => `<div class="item">${o.id ? face(o) : `<span class="sq round">${icon(o.via === "password" ? "key" : "link")}</span>`}<span class="tx"><b>${esc(o.name)}</b></span><span class="val">${whenWords(o.at, LOCALE)}</span></div>`).join("")}
${rest > 0 ? `<p class="hint">${tr`Et ${rest} plus anciennes.`}</p>` : ""}<p class="hint">${tr("L'équipe n'est pas comptée. Gardé 12 mois.")}</p></section>`;
  };
  const linkHtml = () => {
    if (!share.can_link) return "";
    const l = share.link ?? {};
    const lock = LOCKS().find((x) => x.id === lockNow());
    let html = `<button type="button" class="item" data-menu="lock" aria-haspopup="menu"><span class="sq${isLive() || address ? " on" : ""}">${icon(lock.icon)}</span><span class="tx"><b>${lock.name}</b><small>${lock.sub}</small></span>${icon("down", "go")}</button>`;
    if (lock.id === "email")
      html += `<div class="guests">${field("entry", tr("Inviter par e-mail"), readOnly ? "" : pickOne("level", levelName(level)))}${noteAt("link")}${l.allowed
        .filter((a) => !l.guests.includes(a))
        .map((a) => waiting(a, pickOne("level", levelName(levelOf(a)), a), a.startsWith("@") ? tr("Tout le domaine") : tr("En attente")))
        .join("")}</div>`;
    if (lock.id === "password")
      html += `<div class="in"><form class="field" data-password><input name="password" autocomplete="off" spellcheck="false" maxlength="128" aria-label="${tr("Mot de passe")}" value="${esc(l.password)}"><button type="button" class="quiet" data-copy-password>${tr("Copier")}</button></form></div>`;
    if (lock.id !== "email" && noteAt("link")) html += `<div class="in">${noteAt("link")}</div>`;
    // Both are open: said, with a way to close the one this window does not make.
    if (address && l.active)
      html += `<div class="item"><span class="sq on">${icon("globe")}</span><span class="tx"><b>${tr("Aussi ouverte par son adresse publique")}</b><small>${tr("Toute personne qui l'a peut la lire")}</small></span><button type="button" class="quiet" data-address>${tr("Fermer")}</button></div>`;
    if (l.active) {
      const end = l.expires_at && new Date(l.expires_at);
      const said = !end ? tr("Aucune") : l.ended ? tr("Expiré") : end.toLocaleDateString(LOCALE, { day: "numeric", month: "long", ...(end.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }) });
      html += `<button type="button" class="item thin" data-menu="end" aria-haspopup="menu">${icon("clock")}<span class="tx">${tr("Date de fin")}</span><span class="val">${said}</span>${icon("down", "go")}</button><input type="date" class="day" data-day tabindex="-1" aria-hidden="true" min="${dayOf(new Date())}">
<label class="item thin">${icon("dl")}<span class="tx">${tr("Téléchargement autorisé")}</span><span class="sw"><input type="checkbox" role="switch" data-download${l.allow_download ? " checked" : ""}><i></i></span></label>`;
    }
    return `<section>${html}</section>`;
  };
  const peopleView = () => {
    const label = (id) => people.roles.find((r) => r.id === id)?.label ?? id ?? "";
    const mayInvite = people?.your_rights.includes("members");
    const row = (picture, name, sub, end) => `<div class="item">${picture}<span class="tx"><b>${esc(name)}</b>${sub ? `<small>${esc(sub)}</small>` : ""}</span>${end}</div>`;
    return `<section><div class="head"><button type="button" data-back aria-label="${tr("Retour")}">${icon("left")}</button>${tr("Qui a accès")}</div>
${mayInvite ? `${field("email", tr("Inviter dans tout le projet"), pickOne("role", role.label))}${noteAt("invite")}${people.invites.map((i) => waiting(i.email, `<span class="val">${esc(label(i.role))}</span>`, tr("En attente"))).join("")}` : ""}
${(people?.members ?? []).map((m) => row(face(m), m.name, m.email, mayInvite && !m.fixed ? pickOne("member", m.role_label, m.id) : `<span class="val">${esc(m.role_label)}</span>`)).join("")}${guests().map((g) => row(guestFace(g), g, tr("Cette page seulement"), share.link.allowed.includes(g) ? pickOne("level", levelName(levelOf(g)), g) : `<span class="val">${levelName("view")}</span>`)).join("")}</section>`;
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
        : view === "views"
          ? viewsView()
          : `<section>${peopleRow()}${viewsRow()}</section>${linkHtml()}${more ? `<section><button type="button" class="item thin" data-more><span class="tx">${tr("Plus d'options")}</span>${icon("chev", "go")}</button></section>` : ""}<section class="foot">${isLive() ? `<a class="quiet" href="${esc(share.link.url)}?view=1" target="_blank" rel="noopener">${icon("ext")}${tr("Aperçu")}</a>` : ""}<button class="main" type="button" data-copy>${icon("link")}<span>${isLive() || address ? tr("Copier le lien") : tr("Copier le lien de l'équipe")}</span></button></section>`;
    box.scrollTop = top;
    typed.forEach((value, i) => {
      const field = $(`[name=${FIELDS[i]}]`);
      if (value && field) field.value = value;
    });
    typing();
  };
  /** "Enter" shows once an address is being typed; it is a button too, for a finger or a mouse. */
  const typing = () => {
    for (const f of box.querySelectorAll("[data-form]")) f.querySelector(".enter").hidden = !f.querySelector("input").value.trim();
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
    level: ({ dataset: { who } }) => ({
      list: [
        ...(who?.startsWith("@") ? LEVELS.slice(-1) : LEVELS).map((x) => ({ ...x, on: x.id === (who ? levelOf(who) : level) })),
        ...(who ? [{ id: "remove", name: tr("Retirer"), apart: true }] : []),
      ],
      pick: (id) => {
        const back = view === "people" ? "[data-back]" : "[name=entry]";
        if (id === "remove") return void save({ allowed: share.link.allowed.filter((x) => x !== who) }, back);
        if (who) return void save({ levels: { [who]: id } }, back);
        level = id;
        $("[data-menu=level]").firstChild.data = levelName(level);
        $("[name=entry]").focus();
      },
    }),
    member: ({ dataset: { who } }) => ({
      list: people.roles.map((r) => ({ id: r.id, name: r.label, sub: r.description, on: r.id === people.members.find((m) => m.id === who).role })),
      pick: async (id) => {
        note = null;
        try {
          await call(peopleUrl, "POST", { user: who, role: id });
        } catch (e) {
          note = { at: "invite", text: e.message, bad: true };
        }
        await loadPeople();
        paint();
      },
    }),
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
    const { list, pick, small } = MENUS[from.dataset.menu](from);
    const el = document.createElement("div");
    el.className = `menu${small ? " small" : ""}`;
    el.setAttribute("role", "menu");
    el.innerHTML = list.map((o) => `<button type="button" class="opt${o.apart ? " apart" : ""}" ${o.apart ? `role="menuitem"` : `role="menuitemradio" aria-checked="${o.on}"`} data-pick="${esc(o.id)}"${o.off ? " disabled" : ""}>${o.icon ? icon(o.icon) : ""}<span class="tx"><b${o.sub ? "" : ` class="plain"`}>${esc(o.name)}</b>${o.sub ? `<small>${esc(o.sub)}</small>` : ""}</span>${o.on ? icon("check", "tick") : ""}</button>`).join("");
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
        // Who may open it was chosen here: its own public address closes first, so nothing stays open behind.
        if (address && "active" in change) {
          await address.close();
          address = null;
        }
        share = await call(api, "PUT", change);
        changed?.();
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
    if (added.length) void save({ allowed: [...share.link.allowed, ...added], levels: Object.fromEntries(added.filter((x) => !x.startsWith("@")).map((x) => [x.toLowerCase(), level])) }, "[name=entry]");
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
    if ("people" in b.dataset || "views" in b.dataset || "back" in b.dataset) {
      const from = view;
      view = "people" in b.dataset ? "people" : "views" in b.dataset ? "views" : "main";
      paint();
      $(view !== "main" ? "[data-back]" : from === "views" ? "[data-views]" : "[data-people]").focus({ focusVisible: false });
    }
    if ("copy" in b.dataset) void copy(isLive() ? share.link.url : (address?.url ?? share.app_url), b.querySelector("span"));
    if ("address" in b.dataset) void save({ active: true });
    if ("more" in b.dataset) {
      box.close();
      more();
    }
    if ("copyPassword" in b.dataset) void copy($("[name=password]").value, b);
  });
  box.addEventListener("input", (e) => {
    if (note?.at === "link" && (e.target.name === "entry" || e.target.name === "password")) {
      note = null;
      $(".hint.bad")?.remove();
    }
    if (e.target.name === "email" && note?.at === "invite") {
      note = null;
      $(".hint")?.remove();
    }
    typing();
  });
  box.addEventListener("change", (e) => {
    const t = e.target;
    if ("download" in t.dataset) void save({ allow_download: t.checked }, "[data-download]");
    if ("day" in t.dataset && t.value) void save({ expires_at: endOf(t.value) }, "[data-menu=end]");
    if (t.name === "password") void save({ password: t.value });
  });
  box.addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = e.target;
    if (f.dataset.form === "entry") allow();
    if ("password" in f.dataset) f.elements.password.blur();
    if (f.dataset.form !== "email" || !f.elements.email.value.trim()) return;
    f.querySelector(".enter").disabled = true;
    try {
      const { results } = await call(peopleUrl, "POST", { email: f.elements.email.value, role: role.id });
      const bad = results.find((r) => r.kind === "error");
      const unsent = results.find((r) => r.kind === "invited" && !r.mailed && r.link);
      note = bad
        ? { at: "invite", text: bad.error, bad: true }
        : unsent && { at: "invite", text: tr`L'e-mail n'est pas parti. Envoie ce lien à ${unsent.email} : ${unsent.link}` };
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
  (matchMedia("(pointer:fine)").matches ? ($("[name=entry]") ?? box) : box).focus();
  return true;
}
window.dadaShare = { open };
