/* Dada Workflow: AI steps linked from left to right, in the browser. Plain script, no build step.
 * For the server it is a canvas: same addresses, same changes, asked for every 1.5 s. What a step holds is in
 * core/src/workflow.ts. The server alone says which steps are to redo. */
(() => {
"use strict";
const BOOT = JSON.parse(document.getElementById("boot").textContent);
const API = `/id/api/canvas/${encodeURIComponent(BOOT.id)}`, LIVE = `/id/api/live/pages/${encodeURIComponent(BOOT.id)}`;
const EDIT = BOOT.can === "edit";
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const uid = (p) => `${p}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
/** Small window: the steps are a list, in the order they run. */
const list = () => innerWidth <= 900;

/* ---------- icons (most from Pond, MIT) ---------- */
const ICON = {
  workflow: '<rect x="2.4" y="2.9" width="4.2" height="4.2" rx="1.3"/><rect x="2.4" y="10.9" width="4.2" height="4.2" rx="1.3"/><rect x="11.4" y="6.9" width="4.2" height="4.2" rx="1.3"/><path d="M6.6 5H8a1.4 1.4 0 0 1 1.4 1.4v1.2A1.4 1.4 0 0 0 10.8 9h.6M6.6 13H8a1.4 1.4 0 0 0 1.4-1.4v-1.2A1.4 1.4 0 0 1 10.8 9"/>',
  back: '<path d="M14.6 9H3.4M7.9 4.5 4.25 8.1a1.25 1.25 0 0 0 0 1.8L7.9 13.5"/>',
  share: '<path d="M9 10.75V2.4M5.5 5.9 8.1 3.25a1.25 1.25 0 0 1 1.8 0L12.5 5.9M2.4 11.25v2.1a2.25 2.25 0 0 0 2.25 2.25h8.75a2.25 2.25 0 0 0 2.25-2.25v-2.1"/>',
  dots: '<g fill="currentColor" stroke="none"><circle cx="4.25" cy="9" r="1.25"/><circle cx="9" cy="9" r="1.25"/><circle cx="13.75" cy="9" r="1.25"/></g>',
  clock: '<circle cx="9" cy="9" r="6.9"/><path d="M9 5.25v3.4c0 .25.15.5.4.6l2.1 1.25"/>',
  plus: '<path d="M9 4.4v9.2M4.4 9h9.2"/>',
  minus: '<path d="M4.4 9h9.2"/>',
  x: '<path d="M4.75 4.75l8.5 8.5M13.25 4.75l-8.5 8.5"/>',
  talk: '<path d="M3 3.5h12v8.5H9l-3.5 3v-3H3z"/>',
  ai: '<path d="M9 2.5 10.6 7.4 15.5 9l-4.9 1.6L9 15.5l-1.6-4.9L2.5 9l4.9-1.6z"/>',
  text: '<path d="M4 4.5h10M9 4.5v9.5"/>',
  image: '<rect x="2.4" y="3.4" width="13.2" height="11.2" rx="2.2"/><path d="M2.4 11.2 5.6 8.5a1.25 1.25 0 0 1 1.7.1l5.4 6"/><circle cx="12" cy="7" r=".9"/>',
  video: '<rect x="2.4" y="3.9" width="13.2" height="10.2" rx="2.2"/><path d="M7.6 6.9 11 9l-3.4 2.1z"/>',
  audio: '<path d="M3.4 7.5v3M6.2 5.5v7M9 3.5v11M11.8 6v6M14.6 7.5v3"/>',
  "3d": '<path d="M9 2.4 15 5.7v6.6L9 15.6l-6-3.3V5.7zM3 5.7 9 9l6-3.3M9 9v6.6"/>',
};
const ic = (n) => `<i data-i="${n}"><svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[n]}</svg></i>`;
document.querySelectorAll("i[data-i]").forEach((i) => { i.innerHTML = ic(i.dataset.i).replace(/^<i[^>]*>|<\/i>$/g, ""); });
const GIVES = { text: tr("Texte"), image: "Image", video: tr("Vidéo"), audio: tr("Son"), "3d": tr("Objet 3D") };
const OPEN = { image: tr("Ouvrir l'image"), video: tr("Ouvrir la vidéo"), audio: tr("Écouter le son"), "3d": tr("Ouvrir l'objet 3D"), text: tr("Ouvrir le fichier") };
function ago(iso) {
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (s < 50) return tr("à l'instant");
  if (s < 3600) return tr`il y a ${Math.round(s / 60)} min`;
  if (s < 86400) return tr`il y a ${Math.round(s / 3600)} h`;
  return new Date(iso).toLocaleDateString(LOCALE, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

/* ---------- what the workflow holds ---------- */
const NODES = new Map();
let seq = 0, title = BOOT.title, order = [], redo = new Set(), sel = null;
const get = (id) => NODES.get(id);
const all = (type) => [...NODES.values()].filter((n) => n.type === type);
const PAGE = "p1"; // a workflow has one page
const name = (s) => s?.title || tr("Étape sans titre");
/** Links and comments, by step. Made once per change: a workflow may hold hundreds of steps. */
let index = null;
function by(field, id) {
  if (!index) {
    index = { from: new Map(), to: new Map(), step_id: new Map() };
    for (const n of NODES.values()) for (const f of n.type === "arrow" ? ["from", "to"] : n.type === "pin" ? ["step_id"] : []) { const row = index[f].get(n[f]); if (row) row.push(n); else index[f].set(n[f], [n]); }
  }
  return index[field].get(id) || [];
}
const into = (id) => by("to", id), pinsOf = (id) => by("step_id", id);
/** The steps in the order they run. One just added, which the server has not placed yet, comes last. */
function steps() {
  const at = new Map(order.map((id, i) => [id, i]));
  return all("step").sort((a, b) => (at.get(a.id) ?? 1e6) - (at.get(b.id) ?? 1e6));
}
/** Every step fed by this one, near or far. */
function after(id) {
  const found = new Set(), next = [id];
  while (next.length) { const from = next.pop(); for (const a of by("from", from)) if (!found.has(a.to)) { found.add(a.to); next.push(a.to); } }
  return found;
}
const canLink = (from, to, fed = after(to)) => from !== to && !!get(to)?.ai && !fed.has(from) && !into(to).some((a) => a.from === from && !a.port);

/* ---------- server ---------- */
let uploads = 0; // files on their way
/** `keepalive`: the request goes on if the page closes. The browser allows that up to 64 kB. */
async function call(method, path, body, type, keepalive = method !== "GET" && !type) {
  if (type) uploads++;
  const res = await fetch(path.startsWith("/id/") ? path : `${API}${path}`, {
    method, credentials: "same-origin",
    headers: body === undefined ? {} : { "content-type": type || "application/json" },
    body: body === undefined ? undefined : type ? body : JSON.stringify(body),
    keepalive,
  }).finally(() => { if (type) uploads--; });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) { location.href = `/id/login?next=${encodeURIComponent(location.pathname)}`; throw Object.assign(new Error("signed out"), { status: 401 }); }
  if (!res.ok) throw Object.assign(new Error(data.error || tr`Erreur ${res.status}`), { status: res.status });
  return data;
}
let stale = true, asking = false, sending = false, offline = false;
const pause = (ms) => new Promise((f) => setTimeout(f, ms));
/** Changes the server has not confirmed, oldest first. The screen already shows them. */
let box = [];
const LATER = tr("Pas de connexion. Tes changements partiront dès son retour.");
function send(ops) { box.push(ops); empty(); }
/** Sends them one after the other. When the connection fails they stay, and leave again: each one says what a thing becomes, so twice is safe. */
async function empty() {
  if (sending) return;
  sending = true;
  while (box.length) {
    const ops = box[0], wrong = await call("POST", "/ops", { ops }, undefined, false).then(() => null, (e) => e);
    const cut = !!wrong && (!wrong.status || (wrong.status >= 502 && wrong.status <= 504)), why = cut ? LATER : wrong && tr`Pas enregistré : ${wrong.message}`;
    if (wrong) { $("sync").className = "sync err"; $("sync").dataset.tip = why; if (!cut || !offline) toast(why); } else $("sync").className = "sync";
    offline = cut;
    if (cut) { await pause(2000); continue; }
    if (box[0] === ops) box.shift(); // else gone already, as the page was closing
    if (wrong) { UNDO.length = 0; stale = true; }
  }
  sending = false; pull().catch(() => {});
}
/** A version is made of what the server has: first, all changes must be there. False, and said, when the connection is down. */
async function allSent() {
  while (box.length && !offline) await pause(50);
  if (box.length) toast(tr("Tes derniers changements ne sont pas encore partis. Réessaie dans un instant."));
  return !box.length;
}
/** The page closes: all that is not confirmed leaves in one message that goes on. Sent apart, they could arrive in any order. */
function fitting() {
  const ops = []; let n = 0;
  for (const b of box) { if (ops.length + b.length > 500 || new Blob([JSON.stringify([...ops, ...b])]).size >= 60000) break; ops.push(...b); n++; }
  return { ops, all: n === box.length };
}
function sendLast() { const { ops } = fitting(); box = []; offline = false; if (ops.length) call("POST", "/ops", { ops }).catch(() => {}); }
/** Asks what changed since the last time. `seq` moves only here, so a change someone made meanwhile is never skipped. */
async function pull() {
  if (box.length || asking || drag) return;
  asking = true;
  try {
    const whole = stale, out = await call("GET", whole ? "" : `/changes?since=${seq}`);
    if (box.length || drag) return;
    if (whole) { NODES.clear(); stale = false; $("sync").className = "sync"; }
    for (const n of out.nodes) if (n.deleted) NODES.delete(n.id); else NODES.set(n.id, n);
    index = null;
    // The server does not say when the time of an agent's zone is over.
    const over = all("claim").filter((c) => Date.parse(c.expires_at) < Date.now()); for (const c of over) NODES.delete(c.id);
    if (out.steps) { order = out.steps.order; redo = new Set(out.steps.redo); }
    seq = out.canvas.seq;
    const lost = unpick(); if (lost) toast(tr("Cette étape vient d'être retirée."));
    if (whole || lost || over.length || out.nodes.length || title !== out.canvas.title) { title = out.canvas.title; paint(); }
  } finally { asking = false; }
}
setInterval(() => { if (!document.hidden) pull().catch(() => {}); }, 1500);

/* ---------- changes, and the way back ---------- */
const UNDO = [];
const clean = ({ seq: _s, updated_by: _b, updated_at: _a, ...n }) => n;
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
/** Takes back what was said, and leaves what others answered. */
function unsay(id, said) {
  const there = get(id)?.thread || [], left = there.filter((m) => !said.some((x) => x.at === m.at && x.text === m.text));
  return left.length === there.length ? [] : left.length ? [{ op: "patch", id, set: { thread: left } }] : [{ op: "del", id }];
}
/** What undoes a change. Worked out when it is asked: what someone else changed since stays. */
function wayBack(op) {
  if (op.op === "put") return () => (op.node.type === "pin" ? unsay(op.node.id, op.node.thread) : get(op.node.id) ? [{ op: "del", id: op.node.id }] : []);
  const n = get(op.id) && { ...get(op.id) };
  if (!n) return () => [];
  if (op.op === "del") {
    const tied = n.type === "step" ? [...by("from", n.id), ...into(n.id), ...pinsOf(n.id)] : [], back = [n, ...tied].map((x) => ({ op: "put", node: clean(x) }));
    return () => back.filter(({ node: x }) => x.type !== "arrow" || [x.from, x.to].every((id) => id === n.id || get(id)));
  }
  if (op.set.thread) return () => unsay(op.id, op.set.thread.slice((n.thread || []).length));
  return () => {
    const now = get(op.id), set = {};
    if (!now) return [];
    for (const [k, mine] of Object.entries(op.set)) {
      if (k !== "settings") { if (same(now[k], mine)) set[k] = n[k] ?? null; continue; }
      // Setting by setting: two people may each change one.
      const was = n.settings || {}, next = { ...now.settings };
      const undone = [...new Set([...Object.keys(was), ...Object.keys(mine)])].filter((s) => !same(was[s], mine[s]) && same(next[s], mine[s]));
      for (const s of undone) if (s in was) next[s] = was[s]; else delete next[s];
      if (undone.length) set.settings = Object.keys(next).length ? next : null;
    }
    return Object.keys(set).length ? [{ op: "patch", id: op.id, set }] : [];
  };
}
/** Closes the panel of a step that is gone. Says if there was one. */
function unpick() { if (!sel || get(sel)) return false; sel = null; room?.select(null); return true; }
function run(ops) {
  for (const o of ops) {
    if (o.op === "put") NODES.set(o.node.id, { ...o.node });
    else if (o.op === "patch") NODES.set(o.id, Object.fromEntries(Object.entries({ ...get(o.id), ...o.set }).filter(([, v]) => v !== null)));
    else { for (const n of [...NODES.values()]) if (n.from === o.id || n.to === o.id || n.step_id === o.id) NODES.delete(n.id); NODES.delete(o.id); }
  }
  index = null; unpick();
  paint(); send(ops);
}
function change(ops, said) {
  if (!EDIT || !ops.length) return;
  UNDO.push(ops.map(wayBack)); if (UNDO.length > 100) UNDO.shift();
  run(ops);
  if (said) toast(offline ? LATER : said, true); else hideToast();
}
function undo() {
  const back = UNDO.pop(), ops = back?.flatMap((f) => f());
  if (ops?.length) { hideToast(); run(ops); } else toast(back ? tr("Quelqu'un a changé cela depuis. Rien n'est annulé.") : tr("Rien à annuler"));
}
const edit = (s, set) => change([{ op: "patch", id: s.id, set }], tr`« ${name(s)} » modifié.`);
function link(from, to) { change([{ op: "put", node: { id: uid("a"), type: "arrow", page: PAGE, from, to } }], tr`« ${name(get(to))} » reçoit maintenant « ${name(get(from))} ».`); }
function removeStep(s) { change([{ op: "del", id: s.id }], tr`« ${name(s)} » retirée.`); }
/** A free place: what people give on the left, what an AI makes on the right, under what is there. */
function freePlace(ai) {
  const there = all("step");
  if (!there.length) return { x: 0, y: 0 };
  const xs = there.map((s) => s.x), x = ai ? (get(sel)?.x ?? Math.max(...xs)) + 440 : Math.min(...xs);
  const column = there.filter((s) => Math.abs(s.x - x) < 380);
  return { x, y: column.length ? Math.max(...column.map((s) => s.y + (DOM.get(s.id)?.el.offsetHeight || 320))) + 40 : Math.min(...there.map((s) => s.y)) };
}
function addStep(fields) {
  const s = { id: uid("s"), type: "step", page: PAGE, ...freePlace(fields.ai), ...fields };
  change([{ op: "put", node: s }], tr("Étape ajoutée."));
  pick(s.id);
}
async function upload(file, s) {
  if (!file || !EDIT) return;
  if (!/^image\//.test(file.type)) return toast(tr("Seules les images peuvent être envoyées ici. Pour le reste, colle une adresse."));
  toast(tr("Envoi de l'image…"));
  try {
    const { url } = await call("POST", "/files", file, file.type);
    if (s && get(s.id)) edit(s, { src: url }); else addStep({ title: file.name.replace(/\.[a-z0-9]+$/i, "").slice(0, 200), output: "image", ai: false, src: url });
  } catch (e) { toast(e.message); }
}

/* ---------- the steps ---------- */
const stage = $("stage"), world = $("world"), wires = $("links");
const DOM = new Map(); // id → {el, html}
const SAFE = /^(https:\/\/|\/id\/)/;
const pic = (src, alt) => `<img src="${esc(src)}" alt="${esc(alt)}" loading="lazy" draggable="false" referrerpolicy="no-referrer">`;
/** What a step gives, as HTML: its text, its picture, or a link to its file. */
function shown(s, text, onCard) {
  const v = (s.ai ? s.result : s) || {}, src = SAFE.test(v.src || "") ? v.src : "";
  const file = src && (s.output === "image" ? pic(src, name(s)) : `<a class="file"${onCard ? ' tabindex="-1"' : ""} href="${esc(src)}" target="_blank" rel="noopener noreferrer">${ic(s.output)}${esc(OPEN[s.output])}</a>`);
  return file + (v.text ? text(v.text) : "");
}
const last = (s) => s.ai && s.output === "image" && !by("from", s.id).length;
function card(s) {
  const talk = pinsOf(s.id).filter((p) => !p.resolved).reduce((n, p) => n + (p.thread?.length || 1), 0), gets = [...new Set(into(s.id).map((a) => name(get(a.from))))];
  // "node" is the kind of block in the tool a workflow was copied from: in the panel, not on the card.
  const set = Object.entries(s.settings || {}).filter(([k, v]) => k !== "node" && typeof v === "string" && v.length < 20).map(([, v]) => v).slice(0, 3);
  const none = s.ai ? tr("Pas encore de résultat") : s.output === "text" ? tr("Texte vide") : tr("Aucun fichier pour l'instant");
  return `<div class="head">${ic(s.ai ? "ai" : s.output)}<b>${esc(name(s))}</b>${redo.has(s.id) ? tr`<span class="tag">À refaire</span>` : ""}${talk ? `<span class="cnt" title="${esc(tr("Commentaires"))}">${ic("talk")}${talk}</span>` : ""}</div>
<div class="in">${s.ai ? `<span class="quiet">${esc([s.model || tr("Modèle à choisir"), ...set].join(" · "))}</span>` : ""}${gets.length ? tr`<span class="quiet recv">Reçoit : ${esc(gets.join(", "))}</span>` : ""}${shown(s, (t) => `<p>${esc(t)}</p>`, true) || `<span class="quiet">${esc(none)}</span>`}</div>${s.ai ? '<span class="port to"></span>' : ""}${EDIT ? '<span class="port from" data-from></span>' : '<span class="port from"></span>'}`;
}
/** What the mouse or the finger is on. Drawn again only once it lets go: a button replaced under it gets no click. */
let press = null, late = false, letGo;
const release = () => { clearTimeout(letGo); letGo = setTimeout(() => { press = null; if (late) { late = false; paint(); } }); };
for (const t of ["pointerdown", "mousedown"]) document.addEventListener(t, (ev) => { if (!ev.button) { clearTimeout(letGo); press = ev.target; } }, true);
document.addEventListener("click", () => { press = null; }, true);
// A right click, a drag or another window may keep the end of a press for itself.
for (const t of ["pointerup", "mouseup", "pointercancel", "contextmenu", "dragend"]) document.addEventListener(t, release, true);
addEventListener("blur", release);
function paint() {
  const here = steps(), keep = new Set(here.map((s) => s.id)), focus = document.activeElement?.closest?.(".step")?.dataset.id;
  for (const [id, d] of DOM) if (!keep.has(id)) { d.el.remove(); DOM.delete(id); }
  let prev = wires;
  for (const s of here) {
    let d = DOM.get(s.id);
    if (!d) { d = { el: document.createElement("article"), html: "" }; d.el.dataset.id = s.id; d.el.tabIndex = 0; d.el.setAttribute("role", "button"); DOM.set(s.id, d); }
    const html = card(s);
    if (d.html !== html) { if (d.el.contains(press)) late = true; else d.el.innerHTML = d.html = html; }
    d.el.className = `step${last(s) ? " wide" : ""}${s.id === sel ? " sel" : ""}`;
    d.el.setAttribute("aria-label", `${name(s)}${redo.has(s.id) ? tr(", à refaire") : ""}`);
    d.el.style.left = `${s.x}px`; d.el.style.top = `${s.y}px`;
    if (prev.nextSibling !== d.el) prev.after(d.el);
    prev = d.el;
  }
  if (focus && !document.activeElement?.closest?.(".step")) DOM.get(focus)?.el.focus({ preventScroll: true });
  world.querySelectorAll(".claim").forEach((c) => c.remove());
  for (const c of all("claim")) world.insertAdjacentHTML("beforeend", tr`<div class="claim" style="left:${+c.x}px;top:${+c.y}px;width:${+c.w}px;height:${+c.h}px"><div class="tag">${esc(c.by_name || tr("Un agent"))} travaille ici<i></i></div></div>`);
  $("empty").classList.toggle("on", !here.length);
  const n = here.filter((s) => redo.has(s.id)).length, state = $("state");
  state.hidden = !n; state.textContent = tr`${n} à refaire`;
  if (document.activeElement !== $("title")) $("title").value = title;
  document.title = `${title} · Workflow`;
  drawWires(); paintPanel();
}
world.addEventListener("error", (ev) => { if (ev.target.tagName === "IMG") ev.target.replaceWith(Object.assign(document.createElement("span"), { className: "quiet", textContent: tr("Image introuvable") })); }, true);
const end = (s, out) => [s.x + (out ? (last(s) ? 360 : 280) : 0), s.y + 22];
const curve = (a, b) => { const d = Math.max(50, Math.abs(b[0] - a[0]) * 0.45); return `M${a} C${a[0] + d},${a[1]} ${b[0] - d},${b[1]} ${b}`; };
function drawWires(tmp) {
  wires.innerHTML = all("arrow").map((a) => { const [s, t] = [get(a.from), get(a.to)]; return s && t ? `<path class="${sel && (a.from === sel || a.to === sel) ? "on" : ""}" d="${curve(end(s, true), end(t))}"/>` : ""; }).join("") + (tmp ? `<path class="tmp" d="${tmp}"/>` : "");
}

/* ---------- view ---------- */
let view = { x: 60, y: 60, z: 1 };
function look() {
  world.style.transform = `translate(${view.x}px,${view.y}px) scale(${view.z})`;
  let g = 16 * view.z; while (g < 10) g *= 2; while (g > 20) g /= 2;
  $("dots").style.backgroundSize = `${g}px ${g}px`; $("dots").style.backgroundPosition = `${view.x}px ${view.y}px`;
  $("pct").textContent = `${Math.round(view.z * 100)} %`;
  room?.redraw();
}
const toWorld = (cx, cy) => { const r = stage.getBoundingClientRect(); return { x: (cx - r.left - view.x) / view.z, y: (cy - r.top - view.y) / view.z }; };
function zoom(f, cx = stage.clientWidth / 2, cy = stage.clientHeight / 2) {
  const z = Math.min(2, Math.max(0.15, view.z * f)), k = z / view.z;
  view = { x: cx - (cx - view.x) * k, y: cy - (cy - view.y) * k, z }; look();
}
function fit() {
  const b = all("step").map((s) => { const e = DOM.get(s.id).el; return [s.x, s.y, s.x + e.offsetWidth, s.y + e.offsetHeight]; });
  if (list() || !b.length) return look();
  const min = (i) => Math.min(...b.map((v) => v[i])), max = (i) => Math.max(...b.map((v) => v[i]));
  const [x, y, w, h, W, H] = [min(0), min(1), max(2) - min(0), max(3) - min(1), stage.clientWidth, stage.clientHeight - 124];
  const z = Math.max(0.15, Math.min(1.1, (W - 80) / w, H / h));
  view = { x: (W - w * z) / 2 - x * z, y: 56 + (H - h * z) / 2 - y * z, z }; look();
}
/** Moves the view just enough to see the step. */
function reveal(id) {
  const el = DOM.get(id)?.el;
  if (!el) return;
  if (list()) return el.scrollIntoView({ block: "nearest" });
  const r = el.getBoundingClientRect(), b = stage.getBoundingClientRect();
  const shift = (from, to, min, max) => (from < min || to - from > max - min ? min - from : Math.min(0, max - to));
  view.x += shift(r.left, r.right, b.left + 24, b.right - 24); view.y += shift(r.top, r.bottom, b.top + 60, b.bottom - 76); look();
}
function pick(id) {
  const was = sel; sel = id; paint(); room?.select(id ? { page: PAGE, ids: [id] } : null);
  if (id) { if (was !== id) $("panel").scrollTop = 0; reveal(id); $("panel").focus({ preventScroll: true }); answers(); }
  else if (was) DOM.get(was)?.el.focus({ preventScroll: true });
}

/* ---------- pointer and keyboard ---------- */
let drag = null;
const under = (ev) => document.elementsFromPoint(ev.clientX, ev.clientY).map((e) => e.closest(".step")).find(Boolean)?.dataset.id;
stage.addEventListener("pointerdown", (ev) => {
  if (list() || ev.button || ev.target.closest("a")) return;
  const id = ev.target.closest(".step")?.dataset.id, s = get(id);
  drag = { kind: ev.target.closest("[data-from]") ? "wire" : s ? "step" : "pan", id, sx: ev.clientX, sy: ev.clientY, x: s ? s.x : view.x, y: s ? s.y : view.y, moved: false };
  if (drag.kind === "pan") stage.classList.add("panning");
  stage.setPointerCapture(ev.pointerId);
});
stage.addEventListener("pointermove", (ev) => {
  const w = toWorld(ev.clientX, ev.clientY);
  if (!drag) return;
  const dx = ev.clientX - drag.sx, dy = ev.clientY - drag.sy, s = get(drag.id);
  drag.moved ||= Math.abs(dx) + Math.abs(dy) > 4;
  if (!drag.moved) return;
  if (drag.kind === "pan") { view.x = drag.x + dx; view.y = drag.y + dy; look(); }
  else if (!EDIT || !s) return;
  else if (drag.kind === "step") { s.x = Math.round(drag.x + dx / view.z); s.y = Math.round(drag.y + dy / view.z); const el = DOM.get(s.id).el; el.style.left = `${s.x}px`; el.style.top = `${s.y}px`; drawWires(); }
  else { drawWires(curve(end(s, true), [w.x, w.y])); const t = under(ev); for (const [id, d] of DOM) d.el.classList.toggle("onto", id === t && canLink(drag.id, id)); }
});
function drop(ev) {
  const d = drag, s = get(d?.id); drag = null; stage.classList.remove("panning");
  if (!d) return;
  if (!d.moved) { if (ev.type === "pointerup") pick(s ? s.id : null); }
  else if (d.kind === "wire") {
    const t = ev.type === "pointerup" && under(ev); paint();
    if (t && canLink(d.id, t)) link(d.id, t); else toast(tr("Lâche le fil sur une étape d'IA pour la relier."));
  }
  else if (s && EDIT) { const to = { x: s.x, y: s.y }; s.x = d.x; s.y = d.y; change([{ op: "patch", id: s.id, set: to }]); }
}
stage.addEventListener("pointerup", drop); stage.addEventListener("pointercancel", drop);
stage.addEventListener("click", (ev) => { const c = ev.target.closest(".step"); if (list() && c && !ev.target.closest("a")) pick(c.dataset.id); });
stage.addEventListener("wheel", (ev) => {
  if (list()) return;
  ev.preventDefault(); const r = stage.getBoundingClientRect();
  if (ev.ctrlKey || ev.metaKey) zoom(Math.exp(-ev.deltaY * 0.004), ev.clientX - r.left, ev.clientY - r.top); else { view.x -= ev.deltaX; view.y -= ev.deltaY; look(); }
}, { passive: false });
stage.addEventListener("dragover", (ev) => ev.preventDefault());
stage.addEventListener("drop", (ev) => { ev.preventDefault(); const s = get(under(ev)); upload(ev.dataTransfer.files[0], s && !s.ai && s.output === "image" ? s : null); });
document.addEventListener("paste", (ev) => { const f = ev.clipboardData?.files[0]; if (f && !ev.target.closest("input,textarea")) { ev.preventDefault(); upload(f); } });
document.addEventListener("keydown", (ev) => {
  if (document.querySelector("dialog[open]")) return;
  if (ev.key === "Escape") { if ($("menu").classList.contains("open")) return closeMenu(true); if (ev.target.closest("#title")) return; if (sel) { ev.target.blur(); pick(null); } return; }
  if (ev.target.closest("input,textarea,select")) return;
  const cmd = ev.metaKey || ev.ctrlKey, s = get(ev.target.closest(".step")?.dataset.id);
  if (cmd && !ev.shiftKey && ev.key.toLowerCase() === "z") { ev.preventDefault(); undo(); }
  else if (s && ev.target.matches(".step") && (ev.key === "Enter" || ev.key === " ")) { ev.preventDefault(); pick(s.id); }
  // Only from the step itself, never from its panel: someone may think they are still typing there.
  else if ((ev.key === "Delete" || ev.key === "Backspace") && s && ev.target.matches(".step")) { ev.preventDefault(); removeStep(s); }
  else if (s && EDIT && !list() && ev.key.startsWith("Arrow")) { ev.preventDefault(); const way = { ArrowLeft: [-20, 0], ArrowRight: [20, 0], ArrowUp: [0, -20], ArrowDown: [0, 20] }[ev.key]; change([{ op: "patch", id: s.id, set: { x: Math.round(s.x + way[0]), y: Math.round(s.y + way[1]) } }]); }
  else if (ev.shiftKey && ev.code === "Digit1") fit();
});

/* ---------- the panel of the open step ---------- */
const panel = $("panel"); panel.tabIndex = -1;
const ro = EDIT ? "" : " readonly";
const PARTS = new Map(); // part → {el, html}
const asText = (v) => (typeof v === "string" ? v : JSON.stringify(v));
/** What is typed for a setting: a number, yes/no or a list stay so; what was a text stays a text. */
function typed(raw, old) {
  if (typeof old === "string" || (old === undefined && !/^(-?\d+(\.\d+)?|true|false)$/.test(raw.trim()))) return raw;
  try { return JSON.parse(raw); } catch { return raw; }
}
function partsOf(s) {
  const from = into(s.id), fed = after(s.id), linkable = steps().filter((x) => canLink(x.id, s.id, fed)), pins = pinsOf(s.id), open = pins.filter((p) => !p.resolved);
  const result = s.ai && shown(s, (t) => `<div class="say">${esc(t)}</div>`), mine = asked.filter((r) => r.context?.step_id === s.id).slice(0, 3).reverse();
  const say = (m) => `<div class="say"><b>${esc(m.agent || m.name)} <small>${esc(ago(m.at))}</small></b>${esc(m.text)}</div>`;
  const outputs = Object.keys(GIVES).filter((k) => s.ai || k !== "text");
  const gives = tr`<label class="f">Donne<select class="box" data-k="output"${EDIT ? "" : " disabled"}>${outputs.map((k) => `<option value="${k}"${k === s.output ? " selected" : ""}>${esc(GIVES[k])}</option>`).join("")}</select></label>`;
  return {
    head: `<div class="ph">${ic(s.ai ? "ai" : s.output)}<input data-k="title" value="${esc(s.title || "")}" placeholder="${esc(tr("Étape sans titre"))}" aria-label="${esc(tr("Nom de l'étape"))}" maxlength="200"${ro}><button class="b icon" data-do="close" aria-label="${esc(tr("Fermer"))}">${ic("x")}</button></div>`,
    what: s.ai || s.output === "text"
      ? `<section><label class="f">${s.ai ? tr("Consigne") : tr("Texte")}<textarea class="box" data-k="text"${ro}>${esc(s.text || "")}</textarea></label>${s.ai && from.length ? tr`<span class="quiet">Elle s'ajoute à ce que l'étape reçoit.</span>` : ""}</section>`
      : `<section>${shown(s, () => "")}${EDIT && s.output === "image" ? `<div class="row"><label class="b line pick">${s.src ? tr("Remplacer l'image") : tr("Choisir une image")}<input type="file" accept="image/png,image/jpeg,image/gif,image/webp" data-file></label></div>` : ""}<label class="f" style="margin-top:12px">${tr("Adresse du fichier")}<input class="box" data-k="src" value="${esc(s.src || "")}" placeholder="https://"${ro}></label>${gives}</section>`,
    model: !s.ai ? "" : tr`<section><label class="f">Modèle<input class="box" data-k="model" value="${esc(s.model || "")}" placeholder="${esc(tr("À choisir"))}"${ro}></label>${gives}<h3>Réglages</h3>${Object.entries(s.settings || {}).map(([k, v]) => tr`<div class="it set"><span title="${esc(k)}">${esc(k)}</span><input class="box" data-set="${esc(k)}" value="${esc(asText(v))}" aria-label="${esc(k)}"${ro}>${EDIT ? tr`<button class="b icon" data-do="unset" data-id="${esc(k)}" aria-label="Retirer le réglage ${esc(k)}">${ic("x")}</button>` : ""}</div>`).join("")}${EDIT ? tr`<div class="row"><input class="box" id="setName" placeholder="Nom" aria-label="Nom du réglage"><input class="box" id="setValue" placeholder="Valeur" aria-label="Valeur du réglage"><button class="b line" data-do="set">Ajouter</button></div>` : ""}</section>`,
    gets: !s.ai ? "" : tr`<section><h3>Reçoit</h3>${from.map((a) => { const f = get(a.from); return tr`<div class="it">${ic(f?.ai ? "ai" : f?.output || "text")}<b>${esc(name(f))}</b>${EDIT || a.port ? tr`<input class="box" data-port="${esc(a.id)}" value="${esc(a.port || "")}" placeholder="${esc(tr("entrée"))}" aria-label="Entrée qui reçoit ${esc(name(f))}"${ro}>` : ""}${EDIT ? tr`<button class="b icon" data-do="cut" data-id="${esc(a.id)}" aria-label="Ne plus recevoir ${esc(name(f))}">${ic("x")}</button>` : ""}</div>`; }).join("") || tr`<span class="quiet">Rien pour l'instant.</span>`}${EDIT && linkable.length ? tr`<select class="box" data-link aria-label="Relier une étape"><option value="">Relier une étape…</option>${linkable.map((x) => `<option value="${esc(x.id)}">${esc(name(x))}</option>`).join("")}</select>` : ""}</section>`,
    result: !result ? "" : tr`<section><h3>Dernier résultat</h3>${result}${redo.has(s.id) ? tr`<p class="quiet">À refaire : quelque chose a changé depuis.</p>` : ""}</section>`,
    talk: tr`<section><h3>Commentaires</h3>${open.map((p) => `${(p.thread || []).map(say).join("")}${EDIT ? tr`<button class="b flat" data-do="solve" data-id="${esc(p.id)}">Marquer comme réglé</button>` : ""}`).join("")}${mine.map((r) => (r.status === "open" ? tr`<p class="quiet">Ton agent verra cette demande à sa prochaine vérification : « ${esc(r.text.slice(0, 80))} »</p>` : say({ name: r.answered_by?.name || tr("Agent"), at: r.answered_at || r.created_at, text: r.answer }))).join("")}${pins.length > open.length ? tr`<details><summary class="quiet">Réglés</summary>${pins.filter((p) => p.resolved).flatMap((p) => p.thread || []).map(say).join("")}</details>` : ""}${EDIT ? tr`<input class="box" id="talk" placeholder="Écrire un commentaire" aria-label="Écrire un commentaire" maxlength="4000"><div class="row">${BOOT.alone ? "" : tr`<label class="chk"><input type="checkbox" id="toAgent" checked>Envoyer à l'agent</label>`}<span class="sp"></span><button class="b line" data-do="talk">Commenter</button></div>` : ""}</section>`,
    last: EDIT ? tr`<section><button class="b flat" data-do="copy">Dupliquer</button><button class="b" data-do="remove">Retirer cette étape</button></section>` : "",
  };
}
let chosen = null; // the list where something was just chosen
/** Draws only the parts that changed, and never the one someone is typing or choosing in. */
function paintPanel() {
  const s = get(sel);
  if (press && panel.contains(press) && s && panel.dataset.id === s.id) { late = true; return; }
  if (panel.hidden !== !s) { panel.hidden = !s; }
  if (!s) { panel.innerHTML = ""; PARTS.clear(); panel.dataset.id = ""; return; }
  if (panel.dataset.id !== s.id) { panel.innerHTML = ""; PARTS.clear(); panel.dataset.id = s.id; }
  for (const [k, html] of Object.entries(partsOf(s))) {
    let p = PARTS.get(k);
    if (!p) { p = { el: document.createElement("div"), html: null }; panel.append(p.el); PARTS.set(k, p); }
    const held = p.el.querySelector(":is(input:not([type=checkbox],[type=file]),textarea,select):focus");
    if (p.html === html || (held && held !== chosen)) continue;
    const kept = ["talk", "setName", "setValue"].map((id) => [id, p.el.querySelector(`#${id}`)?.value]).filter(([, v]) => v);
    p.el.innerHTML = p.html = html;
    for (const [id, v] of kept) if ($(id)) $(id).value = v;
    if (held) p.el.querySelector(held.dataset.k ? `[data-k="${held.dataset.k}"]` : "[data-link]")?.focus({ preventScroll: true });
  }
}
panel.addEventListener("focusout", () => setTimeout(paintPanel));
panel.addEventListener("change", (ev) => {
  const s = get(panel.dataset.id), t = ev.target, d = t.dataset;
  if (!s || !EDIT) return;
  if (d.k === "src" && t.value.trim() && !/^(https:\/\/|\/id\/)\S+$/.test(t.value.trim())) { t.value = s.src || ""; return toast(tr("L'adresse doit commencer par https://")); }
  chosen = t.matches("select") ? t : null;
  if (d.k === "title") edit(s, { title: t.value.trim() || null });
  else if (d.k) edit(s, { [d.k]: (d.k === "text" ? t.value : t.value.trim()) || null });
  else if (d.set) edit(s, { settings: { ...s.settings, [d.set]: typed(t.value, s.settings?.[d.set]) } });
  else if (d.port) change([{ op: "patch", id: d.port, set: { port: t.value.trim() || null } }], tr("Entrée modifiée."));
  else if ("link" in d) { if (t.value) link(t.value, s.id); }
  else if ("file" in d) upload(t.files[0], s);
  chosen = null;
});
panel.addEventListener("keydown", (ev) => {
  if (ev.key !== "Enter" || ev.isComposing || !ev.target.matches("input:not([type=checkbox],[type=file])")) return;
  ev.preventDefault();
  if (ev.target.id === "talk") comment(); else if (ev.target.id.startsWith("set")) addSetting(); else panel.focus({ preventScroll: true });
});
panel.addEventListener("click", (ev) => {
  const b = ev.target.closest("[data-do]"), s = get(sel), id = b?.dataset.id;
  if (!b || !s) return;
  ({
    close: () => pick(null),
    unset: () => { const { [id]: _gone, ...rest } = s.settings || {}; edit(s, { settings: rest }); },
    set: addSetting,
    cut: () => change([{ op: "del", id }], tr("Lien retiré.")),
    solve: () => change([{ op: "patch", id, set: { resolved: true } }], tr("Commentaire réglé.")),
    talk: comment,
    remove: () => removeStep(s),
    copy: () => {
      // The copy has nothing of its own yet: no result, no comment. It receives the same things.
      const { result: _r, ...rest } = clean(s), copy = { ...rest, id: uid("s"), title: tr`${name(s)} (copie)`.slice(0, 200), x: s.x, y: s.y + DOM.get(s.id).el.offsetHeight + 40 };
      change([{ op: "put", node: copy }, ...into(s.id).map((a) => ({ op: "put", node: { ...clean(a), id: uid("a"), to: copy.id } }))], tr("Étape dupliquée."));
      pick(copy.id);
    },
  })[b.dataset.do]();
});
function addSetting() {
  const s = get(sel), key = $("setName").value.trim();
  if (!key) return $("setName").focus();
  const value = $("setValue").value; $("setName").value = $("setValue").value = ""; document.activeElement?.blur();
  edit(s, { settings: { ...s.settings, [key]: typed(value) } });
}

/* ---------- comments, and requests to the agent ---------- */
let asked = [];
function comment() {
  const s = get(sel), text = $("talk").value.trim(), toAgent = $("toAgent")?.checked;
  if (!text) return $("talk").focus();
  const said = { name: BOOT.me.name, at: new Date().toISOString(), text }, p = pinsOf(s.id).find((x) => !x.resolved);
  $("talk").value = ""; $("talk").blur();
  change([p ? { op: "patch", id: p.id, set: { thread: [...(p.thread || []), said] } } : { op: "put", node: { id: uid("c"), type: "pin", page: PAGE, x: s.x, y: s.y, step_id: s.id, thread: [said] } }], toAgent ? undefined : tr("Commentaire ajouté."));
  if (toAgent) askAgent(text, s);
}
async function askAgent(text, s) {
  const body = { text, context: { canvas_id: BOOT.id, workflow: title, step_id: s.id, step: name(s), how: "Read the guide dada-workflow. Use read_canvas and edit_canvas (Dada Page connector), then answer_page_request." } };
  try {
    try { await call("POST", `${LIVE}/requests`, body); }
    catch (e) { if (e.status !== 403) throw e; await call("PUT", `${LIVE}/consent`, { capabilities: ["agent"] }); await call("POST", `${LIVE}/requests`, body); }
    toast(tr("Commentaire envoyé à ton agent.")); answers();
  } catch (e) { toast(tr`Commentaire ajouté, mais pas envoyé à l'agent : ${e.message}`); }
}
async function answers() {
  if (BOOT.alone) return;
  try { asked = (await call("GET", `${LIVE}/requests`)).requests; paintPanel(); } catch { /* no request yet */ }
}
setInterval(() => { if (sel && !document.hidden && asked.some((r) => r.status === "open" && r.context?.step_id === sel)) answers(); }, 5000);

/* ---------- bars, menus, toast ---------- */
let menuFrom = null, toastTimer;
function closeMenu(back) { $("menu").classList.remove("open"); menuFrom?.setAttribute("aria-expanded", "false"); if (back) menuFrom?.focus(); menuFrom = null; }
function openMenu(html, btn, act) {
  const m = $("menu"); closeMenu(); m.innerHTML = html; m.classList.add("open"); menuFrom = btn; btn.setAttribute("aria-expanded", "true");
  const r = btn.getBoundingClientRect(); m.style.maxHeight = `${Math.max(200, r.top - 14)}px`; m.style.left = `${Math.max(8, Math.min(r.left, innerWidth - m.offsetWidth - 8))}px`; m.style.top = `${Math.max(8, r.top - 6 - m.offsetHeight)}px`;
  m.scrollTop = 0; (m.querySelector("button") || m).focus();
  m.onclick = (ev) => { const a = ev.target.closest("[data-a]")?.dataset.a; if (a) { closeMenu(); act(a); } };
}
$("menu").tabIndex = -1;
$("menu").addEventListener("keydown", (ev) => {
  const step = { ArrowDown: 1, ArrowUp: -1 }[ev.key], all = [...$("menu").querySelectorAll("button")]; if (!step || !all.length) return;
  ev.preventDefault(); all.at((all.indexOf(document.activeElement) + step) % all.length).focus();
});
document.addEventListener("pointerdown", (ev) => { if (menuFrom && !ev.target.closest("#menu") && !menuFrom.contains(ev.target)) closeMenu(); });
function hideToast() { $("toast").classList.remove("show"); $("toastUndo").tabIndex = -1; }
function toast(text, back) {
  $("toastText").textContent = text; $("toastUndo").textContent = tr("Annuler|undo"); $("toastUndo").hidden = !back; $("toastUndo").tabIndex = 0;
  $("toast").classList.add("show"); clearTimeout(toastTimer); toastTimer = setTimeout(hideToast, back ? 7000 : 4000);
}
hideToast();
$("toastUndo").onclick = undo;
$("zIn").onclick = () => zoom(1.25); $("zOut").onclick = () => zoom(0.8); $("zFit").onclick = fit;
/** One press, one step to redo: the next one in the order they run. */
$("state").onclick = () => { const ids = steps().map((s) => s.id).filter((id) => redo.has(id)); pick(ids[(ids.indexOf(sel) + 1) % ids.length]); };
const KINDS = [["text", false, tr("Un texte")], ["image", false, tr("Une image")], ["text", true, tr("Un texte fait par l'IA")], ["image", true, tr("Une image faite par l'IA")], ["video", true, tr("Une vidéo faite par l'IA")]];
$("addBtn").onclick = (ev) => (menuFrom ? closeMenu() : openMenu(KINDS.map(([out, ai, label], i) => `<button role="menuitem" data-a="${i}">${ic(ai ? "ai" : out)}${esc(label)}</button>`).join(""), ev.currentTarget, (i) => addStep({ output: KINDS[i][0], ai: KINDS[i][1] })));
$("verBtn").onclick = async (ev) => {
  const btn = ev.currentTarget; let found;
  if (menuFrom) return closeMenu();
  try { found = (await call("GET", "/versions")).versions; } catch (e) { return toast(e.message); }
  const who = (v) => (v.by.agent ? tr`${v.by.agent} · pour ${v.by.name}` : v.by.name);
  const row = (v, html) => (EDIT ? `<button role="menuitem" class="ver" data-a="${v.n}">${html}</button>` : `<div class="ver">${html}</div>`);
  openMenu(`${found.slice(0, 12).map((v) => row(v, `<div>${esc(v.label)}<small>${esc(who(v))} · ${esc(ago(v.created_at))}</small></div>`)).join("") || tr`<div class="mh">Aucune version pour l'instant. Il s'en fait une toute seule chaque heure quand le workflow change.</div>`}${EDIT ? tr`<hr><button role="menuitem" data-a="save">Enregistrer une version maintenant</button>` : ""}`, btn, async (a) => {
    try {
      if (a === "save") { if (!await allSent()) return; await call("POST", "/versions", { label: tr("Version enregistrée") }); return toast(tr("Version enregistrée")); }
      const v = found.find((x) => x.n === Number(a));
      if (v) openMenu(tr`<div class="mh">${esc(v.label)} · ${esc(ago(v.created_at))}</div><button role="menuitem" data-a="yes">Revenir à cette version</button><div class="mh">L'état actuel est gardé comme version avant le retour.</div>`, btn, async () => {
        try { if (!await allSent()) return; await call("POST", `/versions/${v.n}/restore`, {}); UNDO.length = 0; while (asking) await pause(50); stale = true; await pull(); toast(tr`Retour à « ${v.label} ».`); } catch (e) { toast(e.message); }
      });
    } catch (e) { toast(e.message); }
  });
};
$("title").onchange = async () => {
  const to = $("title").value.trim();
  if (!to || to === title) { $("title").value = title; return; }
  try { title = (await call("PATCH", "", { title: to })).canvas.title; } catch (e) { toast(tr`Pas enregistré : ${e.message}`); }
  paint();
};
$("title").onkeydown = (ev) => { if (ev.key === "Escape") $("title").value = title; if (ev.key === "Enter" || ev.key === "Escape") $("title").blur(); };
$("shareBtn").onclick = async () => {
  if (await window.dadaShare?.open({ kind: "board", ref: BOOT.id, anchor: $("shareBtn") })) return;
  const url = `${location.origin}${location.pathname}`;
  navigator.clipboard?.writeText(url).then(() => toast(tr("Lien copié. Les membres qui voient ce projet peuvent l'ouvrir.")), () => toast(url));
};
if (BOOT.item_id && BOOT.can_take) { $("exportBtn").dataset.export = BOOT.item_id; if (BOOT.folder) $("exportBtn").dataset.exportProject = BOOT.folder.id; } else $("exportBtn").hidden = true;
$("back").href = BOOT.back || "/"; $("back").hidden = !!BOOT.alone;
$("folder").textContent = BOOT.folder?.name || "";
if (!EDIT) { $("title").readOnly = true; $("addBtn").hidden = true; }

/* ---------- start ---------- */
// What is being typed, and what waits for its turn, is sent before the page goes away.
const typing = () => { if (document.activeElement?.matches("#panel *,#title")) document.activeElement.blur(); };
addEventListener("pagehide", () => { typing(); stale = true; sendLast(); });
addEventListener("beforeunload", (ev) => { typing(); if (uploads || offline || !fitting().all) ev.preventDefault(); });
let wide = !list();
addEventListener("resize", () => { if (wide !== !list()) { wide = !wide; if (wide) fit(); } });
/* Who else is here (here.js). A spot is a point of the workflow, the same at any zoom; in the list there is none. */
var room = window.dadaHere ? window.dadaHere.join({
  ref: BOOT.id, kind: "board", slot: $("hereSlot"),
  anchor(cx, cy) {
    const r = stage.getBoundingClientRect();
    if (list() || cx < r.left || cy < r.top || cx > r.right || cy > r.bottom) return null;
    const w = toWorld(cx, cy); return { page: PAGE, x: Math.round(w.x), y: Math.round(w.y) };
  },
  place(c) {
    if (!c.p || list()) return null;
    const r = stage.getBoundingClientRect(), x = r.left + view.x + c.p.x * view.z, y = r.top + view.y + c.p.y * view.z;
    return x < r.left || y < r.top || x > r.right || y > r.bottom ? null : { x, y };
  },
  box(c, p) {
    // Frames are drawn above everything: none over the panel, which covers the list, nor over the bar.
    const el = p.kind === "agent" || (list() && !panel.hidden) ? null : DOM.get(c.s?.ids?.[0])?.el; if (!el) return null;
    const b = el.getBoundingClientRect(), r = stage.getBoundingClientRect();
    const x = Math.max(b.left - 4, r.left), y = Math.max(b.top - 4, r.top), w = Math.min(b.right + 4, r.right) - x, h = Math.min(b.bottom + 4, r.bottom) - y;
    return w > 0 && h > 0 ? { x, y, w, h } : null;
  },
  follow(c) { if (c.p && !list()) { view.x = stage.clientWidth / 2 - c.p.x * view.z; view.y = stage.clientHeight / 2 - c.p.y * view.z; look(); } },
}) : null;
pull().then(() => { fit(); let want = location.hash.slice(1); try { want = decodeURIComponent(want); } catch { /* not ours */ } if (get(want)?.type === "step") pick(want); }, (e) => toast(tr`Le workflow n'a pas pu s'ouvrir : ${e.message}`));
})();
