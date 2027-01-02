/* Dada Page: the "Share" window of a page of any kind. Served at /id/share.js, with tr() in front.
 * window.dadaShare.open({kind, ref, anchor}) opens it under the button; false when the page is not in the
 * library (nothing to share yet). A Web page or a Deck also gives:
 *   address  {url, close()}: its own public address in the page library, when that one is open. close() shuts it.
 *   changed  called after each change, for a screen that says who can open the page.
 *   more     called for "Liens techniques", what only that screen has.
 * It reads from the top: write to someone, who can open the page, then what the link lets others do.
 * The icons come from Pond's icon set, MIT License, Copyright (c) 2026 Raphael Salaja, https://github.com/raphaelsalaja/pond. */
/** The colours of the avatars in the top bar (here.ts). */
const COLORS = ["#2f6fe0", "#0f9d76", "#b4579b", "#d08a12", "#7a5af5", "#c2412d", "#1d8fb0", "#5f7d1f"];
const CSS = `.dsh{--bg:var(--d-bg-raised,var(--d-bg,#fff));--ink:var(--d-ink,#1f1e1c);--ink2:var(--d-ink-2,#73726e);--ink3:var(--d-ink-3,#a6a5a1);--line:var(--d-line,#ebeae6);--edge:color-mix(in srgb,var(--ink) 18%,var(--bg));--soft:color-mix(in srgb,var(--ink) 6%,var(--bg));--hover:var(--d-hover,rgba(55,53,47,.06));--bad:light-dark(#a3261c,#ff9b90);--good:light-dark(#0f7b5f,#5fcfae);--shadow:var(--d-shadow-menu,0 0 0 1px rgba(15,15,15,.05),0 3px 6px rgba(15,15,15,.08),0 9px 24px rgba(15,15,15,.14));
position:fixed;margin:0;inset:auto;width:420px;max-width:calc(100vw - 16px);max-height:calc(100dvh - 72px);padding:0;border:0;border-radius:14px;background:var(--bg);color:var(--ink);box-shadow:var(--shadow);font:400 15px/1.35 var(--d-font,Inter,ui-sans-serif,system-ui,sans-serif);overflow:auto;overscroll-behavior:contain;outline:0;animation:dsh .14s cubic-bezier(.2,.8,.2,1)}
@keyframes dsh{from{opacity:0;translate:0 -4px}}
.dsh::backdrop{background:transparent}
.dsh,.dsh *{box-sizing:border-box}
.dsh [hidden]{display:none!important}
.dsh p,.dsh h3{margin:0}
.dsh svg{flex:none;width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:1.25;stroke-linecap:round;stroke-linejoin:round}
.dsh button,.dsh a,.dsh summary{font:inherit;color:inherit;border:0;background:none;padding:0;cursor:pointer;text-decoration:none}
.dsh :focus-visible{outline:2px solid var(--ink2);outline-offset:1px}
.dsh .sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
.dsh section{padding:12px}
.dsh section+section{border-top:1px solid var(--line)}
.dsh h3{padding:2px 4px 4px;font-size:13px;font-weight:500;color:var(--ink2)}
.dsh .field{display:flex;align-items:center;gap:4px;min-height:46px;padding:0 2px 0 12px;border-radius:10px;box-shadow:inset 0 0 0 1px var(--edge)}
.dsh .field:focus-within,.dsh .msg:focus{outline:0;box-shadow:inset 0 0 0 1.5px var(--ink2)}
.dsh .field input{flex:1;min-width:0;height:44px;padding:0;border:0;border-radius:0;outline:0;background:none;box-shadow:none;color:var(--ink);font:inherit}
.dsh .field input::placeholder,.dsh .msg::placeholder{color:var(--ink2);opacity:1}
.dsh .msg{display:block;width:100%;min-height:72px;margin-top:8px;padding:11px 12px;border:0;border-radius:10px;background:none;box-shadow:inset 0 0 0 1px var(--edge);color:var(--ink);font:inherit;resize:vertical}
.dsh .send{display:flex;align-items:center;gap:12px;margin-top:8px}
.dsh .send small{flex:1;padding-left:4px;font-size:13px;color:var(--ink2)}
.dsh .main{display:inline-flex;align-items:center;justify-content:center;height:44px;padding:0 18px;border-radius:10px;background:var(--d-primary,#1f1e1c);color:var(--d-on-primary,#fff);font-weight:500;white-space:nowrap}
.dsh .main:hover{opacity:.88}.dsh .main:disabled{opacity:.5;cursor:default}
.dsh .outline{display:inline-flex;align-items:center;justify-content:center;gap:8px;height:44px;padding:0 14px;border-radius:10px;box-shadow:inset 0 0 0 1px var(--edge);font-weight:500;white-space:nowrap}
.dsh .outline:hover{background:var(--hover)}
.dsh .quiet{display:inline-flex;align-items:center;gap:4px;height:44px;padding:0 8px;border-radius:8px;color:var(--ink2);font-size:14px;white-space:nowrap}
.dsh .quiet svg,.dsh .item>.go{width:14px;height:14px}
.dsh button.quiet:hover,.dsh .quiet[aria-expanded=true]{background:var(--hover);color:var(--ink)}
.dsh .item{display:flex;align-items:center;gap:12px;width:100%;min-height:52px;padding:6px 4px;border-radius:8px;text-align:left}
.dsh button.item:hover,.dsh a.item:hover,.dsh .item[aria-expanded=true]{background:var(--hover)}
.dsh .item>.go{margin-right:4px;color:var(--ink2)}
.dsh .item>.tx,.dsh .opt>.tx{flex:1;min-width:0}
.dsh .tx b{display:block;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh .tx .plain{font-weight:400}
.dsh .tx small{display:block;font-size:13px;color:var(--ink2)}
.dsh .tx small.ok{color:var(--good)}.dsh .tx small.bad{color:var(--bad)}
.dsh .val{color:var(--ink2);font-size:14px;white-space:nowrap}
.dsh .item>.val:last-child{padding-right:8px}
.dsh .item.thin{min-height:44px}
.dsh .sq{flex:none;display:grid;place-items:center;width:32px;height:32px;border-radius:8px;background:var(--soft);color:var(--ink2)}
.dsh .sq.on{background:var(--d-accent-soft,#fbece8);color:var(--d-accent,#d9634c)}
.dsh .sq.round{border-radius:50%}
.dsh .av{flex:none;width:32px;height:32px;border-radius:50%;display:grid;place-items:center;color:#fff;font-size:12px;font-weight:600;line-height:1}
.dsh .av.wait{background:none;color:var(--ink2);border:1px dashed var(--ink3)}
.dsh .all{margin-left:36px}
.dsh .linkrow{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px}
.dsh .linkrow>.item{flex:1 1 230px;width:auto}
.dsh .linkrow .tx b{white-space:normal}
.dsh .under{margin:4px 0 4px 44px}
.dsh .hint{padding:8px 4px 0;font-size:14px;color:var(--ink2);overflow-wrap:anywhere}
.dsh .hint.bad{color:var(--bad)}
.dsh summary{display:flex;align-items:center;gap:6px;min-height:44px;padding:0 4px;border-radius:8px;color:var(--ink2);font-size:14px;list-style:none}
.dsh summary::-webkit-details-marker{display:none}
.dsh summary svg{width:14px;height:14px}.dsh details[open]>summary svg{rotate:90deg}
.dsh summary:hover{color:var(--ink)}
.dsh .head{display:flex;align-items:center;gap:4px;min-height:44px;font-weight:500}
.dsh .head button{display:grid;place-items:center;width:44px;height:44px;border-radius:8px;color:var(--ink2)}
.dsh .head button:hover{background:var(--hover)}
.dsh .sw{position:relative;width:36px;height:22px;flex:none;margin-right:6px}
.dsh .sw input{position:absolute;inset:0;width:100%;height:100%;margin:0;opacity:0;cursor:pointer}
.dsh .sw i{display:block;height:100%;border-radius:11px;background:var(--ink3);transition:background .15s;pointer-events:none}
.dsh .sw i::after{content:"";position:absolute;top:3px;left:3px;width:16px;height:16px;border-radius:50%;background:#fff;transition:translate .15s}
.dsh .sw :checked+i{background:var(--good)}
.dsh .sw :checked+i::after{translate:14px 0}
.dsh .sw :focus-visible+i{outline:2px solid var(--ink2);outline-offset:2px}
.dsh label.item{cursor:pointer}
.dsh .menu{position:fixed;z-index:2;width:300px;max-width:calc(100vw - 16px);max-height:calc(100dvh - 24px);overflow:auto;padding:6px;border-radius:12px;background:var(--bg);box-shadow:var(--shadow)}
.dsh .menu.small{width:220px}
.dsh .opt{display:flex;align-items:center;gap:10px;width:100%;min-height:44px;padding:6px 10px;border-radius:8px;text-align:left}
.dsh .opt:hover,.dsh .opt:focus-visible{background:var(--hover);outline:0}
.dsh .apart{position:relative;margin-top:13px}.dsh .apart::before{content:"";position:absolute;inset:-7px 2px auto;height:1px;background:var(--line)}
.dsh .opt+.apart.next{margin-top:0}.dsh .apart.next::before{content:none}
.dsh .opt:disabled{opacity:.45;cursor:default}
.dsh .opt>svg{color:var(--ink2)}.dsh .opt>.tick{width:16px;height:16px;color:var(--ink)}
.dsh .day{position:absolute;width:1px;height:1px;opacity:0;pointer-events:none}
${COLORS.map((c, i) => `.dsh .c${i}{background:${c}}`).join("")}
@media (max-width:480px){.dsh .field input,.dsh .msg{font-size:16px}.dsh .linkrow>.outline{flex:1 1 100%}.dsh .under{margin-left:0}}
@media (prefers-reduced-motion:reduce){.dsh,.dsh *{animation:none;transition:none}}`;
const DRAWINGS = {
  down: "<path d='M 4.875 7 L 8.125 10.25 A 1.25 1.25 0 0 0 9.875 10.25 L 13.125 7'/>",
  left: "<path d='M 11 4.875 L 7.75 8.125 A 1.25 1.25 0 0 0 7.75 9.875 L 11 13.125'/>",
  check: "<path d='M 3.875 9.375 L 6.25 11.75 A 1.125 1.125 0 0 0 7.75 11.75 L 14.125 5.375'/>",
  lock: "<path d='M 6 8 V 5.625 A 3 3 0 0 1 12 5.625 V 8'/><path d='M 5.25 8 L 12.75 8 A 1.875 1.875 0 0 1 14.625 9.875 L 14.625 13.5 A 1.875 1.875 0 0 1 12.75 15.375 L 5.25 15.375 A 1.875 1.875 0 0 1 3.375 13.5 L 3.375 9.875 A 1.875 1.875 0 0 1 5.25 8 Z'/><path d='M 9 11 V 12.75'/>",
  globe: "<path d='M 2.125 9 A 6.875 6.875 0 1 0 15.875 9 A 6.875 6.875 0 1 0 2.125 9 Z'/><path d='M 9 2.125 A 3.25 6.875 0 0 1 9 15.875 A 3.25 6.875 0 0 1 9 2.125'/><path d='M 2.125 9 H 15.875'/>",
  key: "<path d='M 2.375 12.25 A 3.375 3.375 0 1 0 9.125 12.25 A 3.375 3.375 0 1 0 2.375 12.25 Z'/><path d='M 8.125 9.875 L 14.75 3.25'/><path d='M 14 4 L 15.25 5.125'/><path d='M 12.125 5.875 L 13.125 7'/>",
  link: "<path d='M 7.5 5.5 H 6 A 3.5 3.5 0 0 0 6 12.5 H 7.5'/><path d='M 10.5 5.5 H 12 A 3.5 3.5 0 0 1 12 12.5 H 10.5'/><path d='M 6.5 9 H 11.5'/>",
  ext: "<path d='M 7.25 2.375 L 4.625 2.375 A 2.25 2.25 0 0 0 2.375 4.625 L 2.375 13.375 A 2.25 2.25 0 0 0 4.625 15.625 L 13.375 15.625 A 2.25 2.25 0 0 0 15.625 13.375 L 15.625 10.75'/><path d='M 8.375 9.625 L 15.625 2.375'/><path d='M 11.375 2.375 L 14.625 2.375 A 1 1 0 0 1 15.625 3.375 L 15.625 6.625'/>",
  chev: "<path d='M 7 4.875 L 10.25 8.125 A 1.25 1.25 0 0 1 10.25 9.875 L 7 13.125'/>",
  user: "<path d='M 6 5.75 A 3 3 0 1 0 12 5.75 A 3 3 0 1 0 6 5.75 Z'/><path d='M 3.875 15.625 A 5.125 4.5 0 0 1 14.125 15.625 Z'/>",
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
/** The addresses someone typed or pasted: "Nora <nora@client.test>, sam@client.test". */
const addresses = (text) => text.replace(/[^,;<>]*<([^<>]*)>/g, " $1 ").split(/[\s,;]+/).filter(Boolean);
/** The end of a day, where the person is. */
const endOf = (day) => new Date(`${day}T23:59:59`).toISOString();
const dayOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const inDays = (n) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return dayOf(d);
};
const ROWS = 5;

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
    // Without it the rest still works.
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
  box.innerHTML = `<div></div><p class="sr" role="status"></p>`;
  const [body, aloud] = box.children;
  // In its own shadow: each page has its styles, none of them reaches this window.
  const host = document.createElement("dada-share");
  const root = host.attachShadow({ mode: "open" });
  // Not a <style>: the screen of a Web page refuses the ones written in a page.
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(CSS);
  root.adoptedStyleSheets = [sheet];
  root.appendChild(box);
  document.body.appendChild(host);
  const $ = (sel) => box?.querySelector(sel);
  const byHand = matchMedia("(pointer:fine)").matches;

  // ---------- what it shows ----------
  let view = "main";
  let role = people?.roles.find((r) => r.id === "viewer") ?? people?.roles.at(-1);
  /** Said under what it is about: "to", "invite" (the whole project) or "link". */
  let note = null;
  const noteAt = (at) => (note?.at === at ? `<p class="hint${note.bad ? " bad" : ""}">${esc(note.text)}</p>` : "");
  /** What is being written, the level it gives, and who was just written to. */
  const draft = { to: "", message: "" };
  let level = "view";
  let sending = false;
  let fresh = [];
  let options = false;
  let every = false;

  const link = () => (share.link?.active ? share.link : null);
  const isLive = () => Boolean(link() && !link().ended);
  /** The newest first. */
  const guests = () => [...(link()?.people ?? [])].reverse();
  const lockNow = () => (address ? "public" : (link()?.lock ?? "email"));
  const LOCKS = () => [
    { id: "email", icon: "lock", name: tr("Seulement les personnes invitées"), sub: !guests().length ? (share.project ? tr("L'équipe du projet, pour l'instant") : tr("L'équipe, pour l'instant")) : tr("L'équipe et ces adresses") },
    { id: "password", icon: "key", name: tr("Toute personne qui a le mot de passe"), sub: tr("Sans compte, en lecture seule") },
    { id: "public", icon: "globe", name: tr("Toute personne qui a le lien"), sub: tr("Sans compte, en lecture seule") },
  ];
  const ALL_LEVELS = [
    { id: "view", name: tr("Peut lire"), sub: tr("Lit, rien d'autre") },
    { id: "comment", name: tr("Peut commenter"), sub: tr("Lit et laisse des commentaires") },
    { id: "suggest", name: tr("Peut suggérer"), sub: tr("Propose, l'équipe accepte ou refuse") },
    { id: "edit", name: tr("Peut modifier"), sub: tr("Change le contenu") },
  ];
  // Each kind of page has its own (share-links.ts). A Web page and a Deck are read only.
  const LEVELS = ALL_LEVELS.filter((x) => share.may.includes(x.id));
  const levelName = (id) => ALL_LEVELS.find((x) => x.id === id).name;
  /** What someone may do here, and the menu that changes it. */
  const pickOne = (name, label, who = "") => `<button type="button" class="quiet" data-menu="${name}"${who && ` data-who="${esc(who)}"`} aria-haspopup="menu">${esc(label)}${icon("down")}</button>`;
  const words = (name, text, value = "", end = "") => `<input type="text" inputmode="email" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="send" name="${name}" placeholder="${text}" aria-label="${text}" value="${esc(value)}">${end}`;

  const writeHtml = () => {
    if (!share.can_link) return "";
    if (!share.can_mail) return `<section><p class="hint">${tr("Ce serveur n'envoie pas d'e-mails. Choisis un mot de passe ci-dessous, puis envoie le lien toi-même.")}</p></section>`;
    return `<section><form data-form="to"><div class="field">${words("to", tr("Adresse e-mail"), draft.to, LEVELS.length > 1 ? pickOne("level", levelName(level)) : `<span class="quiet">${levelName("view")}</span>`)}</div>
<div data-rest${draft.to.trim() ? "" : " hidden"}><textarea class="msg" name="message" maxlength="1000" placeholder="${tr("Ajouter un message (facultatif)")}" aria-label="${tr("Message")}">${esc(draft.message)}</textarea>
<div class="send"><small>${tr("Un e-mail part avec le lien. Pas besoin de compte.")}</small><button class="main"${sending ? " disabled" : ""}>${sending ? tr("Envoi…") : tr("Envoyer")}</button></div></div></form>${noteAt("to")}</section>`;
  };
  const guestRow = (g) => {
    const domain = g.entry.startsWith("@");
    const seen = share.views?.openings.find((o) => o.email === g.entry)?.at ?? g.opened_at;
    const at = (iso) => whenWords(iso, LOCALE);
    // Their link may be open to anyone, without saying who they are: nothing is claimed about them.
    const unknown = link().lock === "public" && g.level === "view";
    const [said, tone] = domain
      ? [tr("Toute personne de ce domaine")]
      : g.refused
        ? [tr("Ouvertures non enregistrées")]
        : seen
          ? [tr`Ouvert ${at(seen)}`, "ok"]
          : !g.sent_at
            ? [tr("E-mail non parti"), "bad"]
            : fresh.includes(g.entry)
              ? [unknown ? tr("Envoyé à l'instant") : tr("Envoyé à l'instant, pas encore ouvert"), "ok"]
              : [unknown ? tr`Envoyé ${at(g.sent_at)}` : tr`Envoyé ${at(g.sent_at)}, pas encore ouvert`];
    const end = link().allowed.includes(g.entry) ? pickOne("guest", levelName(g.level), g.entry) : `<span class="val">${levelName("view")}</span>`;
    return `<div class="item">${seen || g.refused ? face({ id: g.entry, name: g.entry }) : `<span class="av wait" aria-hidden="true">${domain ? "@" : esc(initials(g.entry))}</span>`}<span class="tx"><b title="${esc(g.entry)}">${esc(g.entry)}</b><small${tone ? ` class="${tone}"` : ""}>${said}</small></span>${end}</div>`;
  };
  const teamRow = () => {
    const names = (people?.members ?? []).map((m) => m.name);
    const some = names.slice(0, 3).map(esc).join(", ");
    const rest = names.length - 3;
    const sub = !people ? esc(share.team) : rest > 1 ? tr`${some} et ${rest} autres` : rest === 1 ? tr`${some} et 1 autre` : some;
    const inside = `<span class="sq">${icon("user")}</span><span class="tx"><b>${people ? tr("L'équipe du projet") : tr("Toute l'équipe")}</b><small>${sub}</small></span>`;
    return people ? `<button type="button" class="item" data-people>${inside}${icon("chev", "go")}</button>` : `<div class="item">${inside}</div>`;
  };
  const whoHtml = () => {
    const all = guests();
    const shown = every || all.length <= ROWS ? all : all.slice(0, ROWS - 1);
    const hidden = all.length - shown.length;
    return `<section><h3>${tr("Qui peut l'ouvrir")}</h3>${shown.map(guestRow).join("")}${hidden ? `<button type="button" class="quiet all" data-every>${tr`Voir les ${hidden} autres`}</button>` : ""}${teamRow()}</section>`;
  };
  const optionsHtml = () => {
    const l = link();
    let html = "";
    if (l) {
      const end = l.expires_at && new Date(l.expires_at);
      const said = !end ? tr("Aucune") : end.toLocaleDateString(LOCALE, { day: "numeric", month: "long", ...(end.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }) });
      html += `<button type="button" class="item thin" data-menu="end" aria-haspopup="menu"><span class="tx">${tr("Date de fin")}</span><span class="val">${said}</span>${icon("down", "go")}</button><input type="date" class="day" data-day tabindex="-1" aria-hidden="true" min="${dayOf(new Date())}">
<label class="item thin"><span class="tx">${tr("Téléchargement autorisé")}</span><span class="sw"><input type="checkbox" role="switch" data-download${l.allow_download ? " checked" : ""}><i></i></span></label>`;
    }
    const v = share.views;
    if (v) html += v.count ? `<button type="button" class="item thin" data-views><span class="tx">${tr("Ouvertures")}</span><span class="val">${v.count}</span>${icon("chev", "go")}</button>` : `<div class="item thin"><span class="tx">${tr("Ouvertures")}</span><span class="val">${tr("Aucune")}</span></div>`;
    if (isLive()) html += `<a class="item thin" href="${esc(l.url)}?view=1" target="_blank" rel="noopener"><span class="tx">${tr("Voir comme un visiteur")}</span>${icon("ext", "go")}</a>`;
    if (more) html += `<button type="button" class="item thin" data-more><span class="tx">${tr("Liens techniques")}</span>${icon("chev", "go")}</button>`;
    return html && `<details${options ? " open" : ""}><summary>${icon("chev")}${tr("Plus d'options")}</summary>${html}</details>`;
  };
  const linkHtml = () => {
    const copyLink = `<button class="outline" type="button" data-copy>${icon("link")}<span>${tr("Copier le lien")}</span></button>`;
    if (!share.can_link) return `<section>${copyLink}</section>`;
    const lock = LOCKS().find((x) => x.id === lockNow());
    const l = link();
    const ended = l?.ended ? `<small class="bad">${tr`A pris fin le ${new Date(l.expires_at).toLocaleDateString(LOCALE, { day: "numeric", month: "long" })}. L'équipe l'ouvre encore.`}</small>` : `<small>${lock.sub}</small>`;
    const password = lock.id === "password" ? `<form class="field under" data-password><input name="password" autocomplete="off" spellcheck="false" maxlength="128" aria-label="${tr("Mot de passe")}" value="${esc(l.password)}"><button type="button" class="quiet" data-copy-password>${tr("Copier")}</button></form>` : "";
    return `<section><div class="linkrow"><button type="button" class="item" data-menu="lock" aria-haspopup="menu"><span class="sq${lock.id === "email" ? "" : " on"}">${icon(lock.icon)}</span><span class="tx"><b>${lock.name}</b>${ended}</span>${icon("down", "go")}</button>${copyLink}</div>${password}${noteAt("link")}${optionsHtml()}</section>`;
  };
  const headHtml = (title) => `<div class="head"><button type="button" data-back aria-label="${tr("Retour")}">${icon("left")}</button>${title}</div>`;
  /** Who opened it from outside the team (page-views.ts). */
  const viewsView = () => {
    const rest = share.views.count - share.views.openings.length;
    return `<section>${headHtml(tr("Ouvertures"))}
${share.views.openings.map((o) => `<div class="item">${o.id ? face(o) : `<span class="sq round">${icon(o.via === "password" ? "key" : "link")}</span>`}<span class="tx"><b>${esc(o.name)}</b></span><span class="val">${whenWords(o.at, LOCALE)}</span></div>`).join("")}
${rest > 0 ? `<p class="hint">${tr`Et ${rest} plus anciennes.`}</p>` : ""}<p class="hint">${tr("L'équipe n'est pas comptée. Gardé 12 mois.")}</p></section>`;
  };
  /** The people of the whole project, and inviting someone into it. */
  const peopleView = () => {
    const label = (id) => people.roles.find((r) => r.id === id)?.label ?? id ?? "";
    const mayInvite = people.your_rights.includes("members");
    const row = (picture, name, sub, end) => `<div class="item">${picture}<span class="tx"><b>${esc(name)}</b>${sub ? `<small>${esc(sub)}</small>` : ""}</span>${end}</div>`;
    const wait = (i) => row(`<span class="av wait" aria-hidden="true">${esc(initials(i.email))}</span>`, i.email, tr("En attente"), `<span class="val">${esc(label(i.role))}</span>`);
    return `<section>${headHtml(tr`Projet ${esc(share.project.name)}`)}
${mayInvite ? `<form data-form="email"><div class="field">${words("email", tr("Inviter dans tout le projet"), "", pickOne("role", role.label))}</div><div class="send" data-rest hidden><small>${tr("Cette personne verra toutes les pages du projet.")}</small><button class="main">${tr("Inviter")}</button></div></form>${noteAt("invite")}${people.invites.map(wait).join("")}` : ""}
${people.members.map((m) => row(face(m), m.name, m.email, mayInvite && !m.fixed ? pickOne("member", m.role_label, m.id) : `<span class="val">${esc(m.role_label)}</span>`)).join("")}</section>`;
  };
  const FIELDS = ["email", "password"];
  const paint = () => {
    if (!box) return;
    // After a refusal, what was typed stays there to be corrected.
    const typed = note?.bad ? FIELDS.map((name) => $(`[name=${name}]`)?.value) : [];
    const top = box.scrollTop;
    body.innerHTML = view === "people" ? peopleView() : view === "views" ? viewsView() : writeHtml() + whoHtml() + linkHtml();
    box.scrollTop = top;
    typed.forEach((value, i) => {
      const field = $(`[name=${FIELDS[i]}]`);
      if (value && field) field.value = value;
    });
    typing();
  };
  /** The message and the button come with the first letter of an address. */
  const typing = () => {
    for (const f of box.querySelectorAll("[data-form]")) f.querySelector("[data-rest]").hidden = !f.querySelector("input").value.trim();
  };
  const say = (text) => (aloud.textContent = text);
  const tell = (at, text, bad = true) => {
    note = { at, text, bad };
    say(text);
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
    level: () => ({
      list: LEVELS.map((x) => ({ ...x, on: x.id === level })),
      pick: (id) => {
        level = id;
        $("[data-menu=level]").firstChild.data = levelName(level);
        $("[name=to]").focus();
      },
    }),
    guest: ({ dataset: { who } }) => {
      const g = guests().find((x) => x.entry === who);
      const domain = who.startsWith("@");
      return {
        list: [
          ...(LEVELS.length > 1 && !domain ? LEVELS.map((x) => ({ ...x, on: x.id === g.level })) : []),
          ...(domain || !share.can_mail ? [] : [{ id: "again", name: tr("Renvoyer l'e-mail"), apart: true }]),
          { id: "out", name: tr("Retirer"), sub: { email: tr("Le lien ne marchera plus"), password: tr("Il faudra le mot de passe"), public: tr("Le lien reste ouvert à tous") }[lockNow()], apart: true, next: !domain && share.can_mail },
        ],
        pick: (id) => {
          if (id === "out") return void save({ remove: who }, "[name=to]");
          if (id === "again") return void send([who], g.level, "");
          void save({ levels: { [who]: id } }, `[data-who="${window.CSS.escape(who)}"]`);
        },
      };
    },
    member: ({ dataset: { who } }) => ({
      list: people.roles.map((r) => ({ id: r.id, name: r.label, sub: r.description, on: r.id === people.members.find((m) => m.id === who).role })),
      pick: async (id) => {
        note = null;
        try {
          await call(peopleUrl, "POST", { user: who, role: id });
        } catch (e) {
          tell("invite", e.message);
        }
        await loadPeople();
        paint();
        ($(`[data-menu=member][data-who="${window.CSS.escape(who)}"]`) ?? box).focus({ focusVisible: false });
      },
    }),
    role: () => ({ small: true, list: people.roles.map((r) => ({ id: r.id, name: r.label, on: r === role })), pick: (id) => ((role = people.roles.find((r) => r.id === id)), ($("[data-menu=role]").firstChild.data = role.label), $("[name=email]").focus()) }),
    lock: () => ({
      list: [...LOCKS().map((x) => ({ ...x, on: x.id === lockNow() })), ...(guests().length ? [{ id: "off", name: tr("Ne plus partager"), sub: tr("Seule l'équipe l'ouvre, les invitations s'arrêtent"), apart: true }] : [])],
      pick: (id) => {
        if (id === lockNow()) return;
        // Nobody is invited: there is no link to keep open.
        void save(id === "off" || (id === "email" && !guests().length) ? { active: false } : { active: true, lock: id }, "[data-menu=lock]");
      },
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
    el.innerHTML = list.map((o, i) => `<button type="button" class="opt${o.apart && i ? ` apart${o.next ? " next" : ""}` : ""}" ${o.apart ? `role="menuitem"` : `role="menuitemradio" aria-checked="${o.on}"`} data-pick="${esc(o.id)}">${o.icon ? icon(o.icon) : ""}<span class="tx"><b${o.sub ? "" : ` class="plain"`}>${esc(o.name)}</b>${o.sub ? `<small>${esc(o.sub)}</small>` : ""}</span>${o.on ? icon("check", "tick") : ""}</button>`).join("");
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
      say(tr("Copié"));
    } catch {
      prompt(tr("Copie ce texte :"), text);
    }
    setTimeout(() => (label.textContent = was), 1600);
  };
  /** What to send: the link that works for the most people it is open to. */
  const linkToCopy = () => {
    const l = isLive() ? link() : null;
    if (l && (l.lock === "public" || (!address && (l.lock === "password" || l.people.length)))) return l.url;
    return address?.url ?? share.app_url;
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
        tell("link", e.message);
      }
      paint();
      if (focus) ($(focus) ?? box)?.focus({ focusVisible: false });
    });
    return queue;
  };
  /** Writes to these people. `typed`: what is in the field leaves with it. */
  const send = (to, as, message, typed = false) => {
    queue = queue.then(async () => {
      note = null;
      sending = true;
      paint();
      try {
        const { unsent, ...now } = await call(`${api}/invite`, "POST", { to, level: as, message });
        share = now;
        fresh = to.map((x) => x.toLowerCase()).filter((x) => !unsent.includes(x));
        if (typed) draft.to = draft.message = "";
        if (unsent.length) tell("to", tr`L'e-mail n'est pas parti pour ${unsent.join(", ")}. Copie le lien et envoie-le toi-même.`);
        else if (to.every((x) => x.startsWith("@"))) tell("to", tr("Un domaine ne reçoit pas d'e-mail. Copie le lien et envoie-le toi-même."), false);
        else say(tr`Envoyé à ${to.join(", ")}.`);
        changed?.();
      } catch (e) {
        tell("to", e.message);
      }
      sending = false;
      paint();
      // On a phone the keyboard goes away, to show who was added.
      (byHand || note?.bad ? ($("[name=to]") ?? box) : box)?.focus({ focusVisible: false });
    });
    return queue;
  };

  /** To the first view, on the row that led away from it. */
  const back = () => {
    const from = view;
    view = "main";
    paint();
    ($(from === "views" ? "[data-views]" : "[data-people]") ?? box).focus({ focusVisible: false });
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
    // Escape closes the menu first, then goes back, then closes the window.
    if (!menu && view === "main") return;
    e.preventDefault();
    if (menu) return closeMenu(true);
    back();
  });
  box.addEventListener("keydown", (e) => {
    // Tab goes on from the button that opened the menu.
    if (menu && e.key === "Tab") closeMenu(true);
    if (menu && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      e.preventDefault();
      const all = [...menu.el.querySelectorAll(".opt:not(:disabled)")];
      all.at((all.indexOf(root.activeElement) + (e.key === "ArrowDown" ? 1 : -1)) % all.length)?.focus();
    }
  });
  // The window itself says "toggle" too, when it opens.
  box.addEventListener("toggle", (e) => e.target.matches("details") && (options = e.target.open), true);
  box.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if ("pick" in b.dataset) {
      const { pick } = menu;
      closeMenu(true);
      return void pick(b.dataset.pick);
    }
    if (b.dataset.menu) return openMenu(b);
    if ("back" in b.dataset) back();
    if ("people" in b.dataset || "views" in b.dataset) {
      view = "people" in b.dataset ? "people" : "views";
      paint();
      $("[data-back]").focus({ focusVisible: false });
    }
    if ("every" in b.dataset) {
      every = true;
      paint();
      box.focus();
    }
    if ("copy" in b.dataset) void copy(linkToCopy(), b.querySelector("span"));
    if ("more" in b.dataset) {
      box.close();
      more();
    }
    if ("copyPassword" in b.dataset) void copy($("[name=password]").value, b);
  });
  box.addEventListener("input", (e) => {
    const { name, value } = e.target;
    if (name in draft) draft[name] = value;
    if (note?.at === { to: "to", password: "link", email: "invite" }[name]) {
      note = null;
      $(".hint.bad")?.remove();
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
    if ("password" in f.dataset) f.elements.password.blur();
    if (f.dataset.form === "to") {
      const to = addresses(draft.to);
      if (to.length && !sending) void send(to, level, draft.message, true);
    }
    if (f.dataset.form !== "email" || !f.elements.email.value.trim()) return;
    f.querySelector(".main").disabled = true;
    note = null;
    try {
      const { results } = await call(peopleUrl, "POST", { email: f.elements.email.value, role: role.id });
      const bad = results.find((r) => r.kind === "error");
      const unsent = results.find((r) => r.kind === "invited" && !r.mailed && r.link);
      if (bad) tell("invite", bad.error);
      else if (unsent) tell("invite", tr`L'e-mail n'est pas parti. Envoie ce lien à ${unsent.email} : ${unsent.link}`, false);
      await loadPeople();
    } catch (error) {
      tell("invite", error.message);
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
  (byHand ? ($("[name=to]") ?? box) : box).focus();
  return true;
}
window.dadaShare = { open };
