/* Dada Page: the "Share" window of a Doc, a Sheet or a Canvas. Served at /id/share.js, with tr() in front.
 * window.dadaShare.open({kind, ref}) opens it; false when the page is not in the library (nothing to share yet). */
const CSS = `.dsh{--bg:var(--d-bg-raised,var(--d-bg,#fff));--ink:var(--d-ink,#1f1e1c);--ink2:var(--d-ink-2,#5f5e5b);--soft:color-mix(in srgb,var(--ink) 7%,var(--bg));--line:var(--d-line,rgba(55,53,47,.1));
box-sizing:border-box;width:480px;max-width:calc(100vw - 24px);max-height:84vh;margin:10vh auto auto;padding:14px 16px 16px;border:0;border-radius:12px;background:var(--bg);color:var(--ink);box-shadow:0 0 0 1px rgba(15,15,15,.08),0 12px 32px -8px rgba(15,15,15,.3);font:400 14px/1.4 var(--d-font,Inter,ui-sans-serif,system-ui,sans-serif);overflow:auto}
.dsh:focus{outline:none}
.dsh::backdrop{background:rgba(15,15,15,.4)}
.dsh *{box-sizing:border-box;font-family:inherit}
.dsh h2{flex:1;margin:0;font-size:15px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh h3{margin:20px 0 6px;font-size:12px;font-weight:500;color:var(--ink2)}
.dsh label,.dsh label span{margin:0;font-size:14px;font-weight:400;color:inherit}
.dsh .row{display:flex;align-items:center;gap:8px;min-height:36px}
.dsh .row>span:first-child{flex:1;min-width:0}
.dsh small{display:block;font-size:12px;color:var(--ink2)}
.dsh .link{display:grid;gap:8px}
.dsh .link p,.dsh .link .chips{margin:0}
.dsh p{margin:6px 0 0;font-size:12px;color:var(--ink2)}
.dsh p.bad{color:var(--d-danger,#b3372b)}
.dsh input:not([type=checkbox]),.dsh select{height:34px;min-width:0;padding:0 10px;border:0;border-radius:6px;background:var(--soft);color:var(--ink);font-size:14px}
.dsh select{max-width:100%;cursor:pointer}
.dsh .grow{flex:1}
.dsh input:focus-visible,.dsh select:focus-visible,.dsh button:focus-visible,.dsh a:focus-visible{outline:2px solid var(--d-accent,#d9634c);outline-offset:1px}
.dsh button,.dsh a.b{display:inline-flex;align-items:center;justify-content:center;height:34px;padding:0 12px;border:0;border-radius:6px;background:none;color:var(--ink);font-size:14px;font-weight:500;text-decoration:none;white-space:nowrap;cursor:pointer}
.dsh button:hover,.dsh a.b:hover{background:var(--d-hover,rgba(55,53,47,.07))}
.dsh button.main{background:var(--d-primary,#1f1e1c);color:var(--d-on-primary,#fff)}
.dsh button.main:hover{opacity:.88}
.dsh button:disabled{opacity:.5;cursor:default}
.dsh .x{width:30px;height:30px;padding:0;margin-right:-6px}
.dsh .people{max-height:168px;overflow:auto}
.dsh h2{padding-bottom:4px}
.dsh .av{flex:none;width:26px;height:26px;border-radius:50%;display:grid;place-items:center;background:var(--soft);color:var(--ink2);font-size:11px;font-weight:600}
.dsh .people .row>span:nth-child(2){flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh .people .row>span:first-child{flex:none}
.dsh .people .row>span:last-child{color:var(--ink2);font-size:13px}
.dsh .chips{display:flex;flex-wrap:wrap;gap:6px;margin:8px 0 0}
.dsh .chips span{display:inline-flex;align-items:center;max-width:100%;padding-left:9px;border-radius:6px;background:var(--soft);font-size:13px;overflow-wrap:anywhere}
.dsh .chips button{height:26px;padding:0 8px;font-weight:400;color:var(--ink2)}
.dsh .foot{display:flex;justify-content:flex-end;gap:6px;margin-top:16px;padding-top:12px;border-top:1px solid var(--line)}
.dsh input[type=checkbox]{width:16px;height:16px;margin:0 2px;accent-color:var(--d-accent,#d9634c);cursor:pointer}
@media (max-width:480px){.dsh{margin-top:12px}.dsh .wrap{flex-wrap:wrap}.dsh .wrap .grow{flex-basis:100%}}`;
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const initials = (name) => String(name).split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("");
const CROSS = '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="m4 4 8 8M12 4l-8 8"/></svg>';
async function call(url, method, body) {
  const r = await fetch(url, { method: method || "GET", credentials: "same-origin", headers: { accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) }, body: body && JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.error || tr("Dada Page ne répond pas. Réessaie dans un instant.")), { status: r.status });
  return data;
}

let box = null;
async function open({ kind, ref }) {
  if (box) return true;
  const api = `/id/api/share/${encodeURIComponent(kind)}/${encodeURIComponent(ref)}`;
  let share;
  let people = null;
  try {
    share = await call(api);
  } catch {
    return false;
  }
  const peopleUrl = share.project && `/id/api/projects/${encodeURIComponent(share.project.id)}/members`;
  const loadPeople = async () => {
    // Without it the link's settings still work.
    if (peopleUrl) people = await call(peopleUrl).catch(() => null);
  };
  await loadPeople();
  if (box) return true;
  if (!document.getElementById("dsh-css")) document.head.insertAdjacentHTML("beforeend", `<style id="dsh-css">${CSS}</style>`);
  const before = document.activeElement;
  box = document.createElement("dialog");
  box.className = "dsh";
  box.tabIndex = -1;
  box.setAttribute("aria-label", tr("Partager"));
  document.body.appendChild(box);
  // The page behind has its own shortcuts: typing here must not reach them.
  for (const type of ["keydown", "keyup", "keypress", "paste", "copy", "cut"]) box.addEventListener(type, (e) => e.stopPropagation());
  box.addEventListener("mousedown", (e) => e.target === box && outside(e) && box.close());
  box.addEventListener("close", () => {
    box.remove();
    box = null;
    before?.focus?.();
  });
  const outside = (e) => {
    const r = box.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  const $ = (sel) => box.querySelector(sel);
  /** Under the invite field, or under the link's settings. */
  let note = null;
  const noteAt = (at) => (note?.at === at ? `<p role="status" class="${note.bad ? "bad" : ""}">${esc(note.text)}</p>` : "");

  const inviteHtml = () => {
    if (!people?.your_rights.includes("members")) return "";
    const usual = people.roles.find((r) => r.id === "viewer") ?? people.roles[people.roles.length - 1];
    return `<form class="row wrap" data-invite><input class="grow" type="text" inputmode="email" autocomplete="off" name="email" placeholder="${tr("Inviter par e-mail")}" aria-label="${tr("Inviter par e-mail")}" required>
<select name="role" aria-label="${tr("Rôle")}">${people.roles.map((r) => `<option value="${esc(r.id)}"${r === usual ? " selected" : ""}>${esc(r.label)}</option>`).join("")}</select><button class="main">${tr("Inviter")}</button></form>
<p>${tr`L'invitation ouvre tout le projet « ${esc(share.project.name)} ».`}</p>${noteAt("invite")}`;
  };
  const peopleHtml = () => {
    if (!people) return `<h3>${tr("Qui a accès")}</h3><p>${tr`Les membres de ${esc(share.team)}.`}</p>`;
    const row = (name, detail, role) => `<div class="row"><span class="av" aria-hidden="true">${esc(initials(name))}</span><span title="${esc(detail)}">${esc(name)}</span><span>${esc(role)}</span></div>`;
    const label = (id) => people.roles.find((r) => r.id === id)?.label ?? id ?? "";
    return `<h3>${tr("Qui a accès")}</h3><div class="people">${people.members.map((m) => row(m.name, m.email, m.role_label)).join("")}${people.invites.map((i) => row(i.email, i.email, tr("Invitation envoyée"))).join("")}</div>`;
  };
  const linkHtml = () => {
    if (!share.can_link) return "";
    const l = share.link;
    const now = l?.active ? l.lock : "off";
    const choice = (id, text, off) => `<option value="${id}"${now === id ? " selected" : ""}${off ? " disabled" : ""}>${text}</option>`;
    const day = l?.expires_at ? new Date(l.expires_at) : null;
    const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    let more = "";
    if (now === "email")
      more += `<form class="row wrap" data-allow><input class="grow" type="text" inputmode="email" autocomplete="off" name="entry" placeholder="${tr("nom@exemple.com ou @exemple.com")}" aria-label="${tr("Adresse autorisée")}"><button>${tr("Ajouter")}</button></form>
${l.allowed.length ? `<div class="chips">${l.allowed.map((a) => `<span>${esc(a)}<button type="button" data-remove="${esc(a)}" aria-label="${tr`Retirer ${esc(a)}`}">${CROSS}</button></span>`).join("")}</div>` : ""}
<p>${l.allowed.length ? tr("Chaque personne reçoit un code par e-mail pour ouvrir la page.") : tr("Ajoute au moins une adresse : pour l'instant, personne ne peut ouvrir le lien.")}</p>`;
    if (now === "password")
      more += `<form class="row" data-password><input class="grow" name="password" autocomplete="off" spellcheck="false" maxlength="128" aria-label="${tr("Mot de passe")}" value="${esc(l.password)}"><button type="button" data-copy-password>${tr("Copier")}</button></form>
<p>${tr("Envoie-le à part du lien. Le changer ferme la page à ceux qui avaient l'ancien.")}</p>`;
    if (now !== "off")
      more += `<label class="row"><span>${tr("Date de fin")}</span><input type="date" data-end min="${iso(new Date())}" value="${day ? iso(day) : ""}"></label>
${l.ended ? `<p class="bad">${tr("Cette date est passée : le lien est fermé.")}</p>` : ""}
<label class="row"><span>${tr("Permettre de télécharger")}</span><input type="checkbox" data-download${l.allow_download ? " checked" : ""}></label>`;
    return `<h3>${tr("Lien en lecture seule, sans compte")}</h3><div class="link"><div class="row"><select class="grow" data-lock aria-label="${tr("Qui peut ouvrir le lien")}">
${choice("off", tr("Fermé"))}${choice("email", share.can_mail ? tr("Seulement certaines adresses e-mail") : tr("Certaines adresses (ce serveur n'envoie pas d'e-mails)"), !share.can_mail)}${choice("password", tr("Avec un mot de passe"))}${choice("public", tr("Toute personne qui a le lien"))}</select></div>${more}${noteAt("link")}</div>`;
  };
  const FIELDS = ["email", "entry", "password"];
  const paint = () => {
    if (!box) return;
    // After a refusal, what was typed stays there to be corrected.
    const typed = note?.bad ? FIELDS.map((name) => $(`[name=${name}]`)?.value) : [];
    const live = share.link?.active && !share.link.ended;
    const top = box.scrollTop;
    box.innerHTML = `<div class="row"><h2>${tr`Partager « ${esc(share.title)} »`}</h2><button class="x" type="button" data-close aria-label="${tr("Fermer")}">${CROSS}</button></div>
${inviteHtml()}${peopleHtml()}${linkHtml()}
<div class="foot">${live ? `<a class="b" href="${esc(share.link.url)}?view=1" target="_blank" rel="noopener">${tr("Voir comme un visiteur")}</a>` : ""}<button class="main" type="button" data-copy>${live ? tr("Copier le lien") : tr("Copier le lien de l'équipe")}</button></div>`;
    box.scrollTop = top;
    typed.forEach((value, i) => {
      const field = $(`[name=${FIELDS[i]}]`);
      if (value && field) field.value = value;
    });
  };
  const copy = async (text, btn) => {
    const was = btn.textContent;
    try {
      await navigator.clipboard.writeText(text);
      btn.textContent = tr("Copié");
    } catch {
      prompt(tr("Copie ce lien :"), text);
    }
    setTimeout(() => (btn.textContent = was), 1600);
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
      if (focus && box) $(focus)?.focus();
    });
    return queue;
  };

  box.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if ("close" in b.dataset) box.close();
    if ("copy" in b.dataset) void copy(share.link?.active && !share.link.ended ? share.link.url : share.app_url, b);
    if ("copyPassword" in b.dataset) void copy($("[name=password]").value, b);
    if (b.dataset.remove) void save({ allowed: share.link.allowed.filter((x) => x !== b.dataset.remove) }, "[name=entry]");
  });
  box.addEventListener("change", (e) => {
    const t = e.target;
    if ("lock" in t.dataset) void save(t.value === "off" ? { active: false } : { active: true, lock: t.value }, "[data-lock]");
    if ("download" in t.dataset) void save({ allow_download: t.checked }, "[data-download]");
    // Until the end of that day, where the person is.
    if ("end" in t.dataset) void save({ expires_at: t.value ? new Date(`${t.value}T23:59:59`).toISOString() : null }, "[data-end]");
    if (t.name === "password") void save({ password: t.value });
  });
  box.addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = e.target;
    if ("allow" in f.dataset) {
      const added = f.elements.entry.value.split(/[\s,;]+/).filter(Boolean);
      if (added.length) void save({ allowed: [...share.link.allowed, ...added] }, "[name=entry]");
    }
    if ("password" in f.dataset) f.elements.password.blur();
    if ("invite" in f.dataset) {
      f.querySelector("button").disabled = true;
      try {
        const { results } = await call(peopleUrl, "POST", { email: f.elements.email.value, role: f.elements.role.value });
        const bad = results.find((r) => r.kind === "error");
        const unsent = results.find((r) => r.kind === "invited" && !r.mailed && r.link);
        note = bad
          ? { at: "invite", text: bad.error, bad: true }
          : { at: "invite", text: unsent ? tr`L'e-mail n'est pas parti. Envoie ce lien à ${unsent.email} : ${unsent.link}` : tr("C'est fait.") };
        await loadPeople();
      } catch (error) {
        note = { at: "invite", text: error.message, bad: true };
      }
      paint();
      $("[name=email]")?.focus();
    }
  });
  paint();
  box.showModal();
  box.focus();
  return true;
}
window.dadaShare = { open };
