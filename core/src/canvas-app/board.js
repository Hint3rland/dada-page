/* Dada Canvas: the board in the browser. Plain script, no build step.
 * State comes from core (/id/api/canvas/:id); every change is sent as ops and others' changes
 * arrive by asking "what changed since N" every 1.5 s. See core/src/canvas.ts for the model. */
(() => {
"use strict";
const BOOT = JSON.parse(document.getElementById("boot").textContent);
const API = `/id/api/canvas/${encodeURIComponent(BOOT.id)}`;
const $ = (id) => document.getElementById(id);

/* ---------- icons (Pond, MIT) ---------- */
const POND = {
  side: '<path d="M 4.625 3.375 L 13.375 3.375 A 2.25 2.25 0 0 1 15.625 5.625 L 15.625 12.375 A 2.25 2.25 0 0 1 13.375 14.625 L 4.625 14.625 A 2.25 2.25 0 0 1 2.375 12.375 L 2.375 5.625 A 2.25 2.25 0 0 1 4.625 3.375 Z"/><path d="M 6.625 3.375 V 14.625"/>',
  plus: '<path d="M 9 4.375 V 13.625 M 4.375 9 H 13.625"/>',
  download: '<path d="M 9 2.75 V 11.25"/><path d="M 5.5 7.75 L 9 11.25 L 12.5 7.75"/><path d="M 3 14.75 H 15"/>',
  list: '<path d="M 2.375 4.5 A 1 1 0 1 0 4.375 4.5 A 1 1 0 1 0 2.375 4.5 Z" fill="currentColor" stroke="none"/><path d="M 6.625 4.5 H 15.625"/><path d="M 2.375 9 A 1 1 0 1 0 4.375 9 A 1 1 0 1 0 2.375 9 Z" fill="currentColor" stroke="none"/><path d="M 6.625 9 H 15.625"/><path d="M 2.375 13.5 A 1 1 0 1 0 4.375 13.5 A 1 1 0 1 0 2.375 13.5 Z" fill="currentColor" stroke="none"/><path d="M 6.625 13.5 H 15.625"/>',
  clock: '<path d="M 2.125 9 A 6.875 6.875 0 1 0 15.875 9 A 6.875 6.875 0 1 0 2.125 9 Z"/><path d="M 9 5.25 L 9 8.625 A 0.75 0.75 0 0 0 9.375 9.25 L 11.5 10.5"/>',
  cmt: '<path d="M 4.625 3 L 13.375 3 A 2.25 2.25 0 0 1 15.625 5.25 L 15.625 10.75 A 2.25 2.25 0 0 1 13.375 13 L 9 13 A 0.625 0.625 0 0 0 8.625 13.125 L 6.5 14.75 A 0.625 0.625 0 0 1 5.5 14.375 L 5.5 13 L 4 13 A 1.5 1.5 0 0 1 2.375 11.5 L 2.375 5.25 A 2.25 2.25 0 0 1 4.625 3 Z"/>',
  dots: '<g fill="currentColor" stroke="none"><path d="M 3 9 A 1.25 1.25 0 1 0 5.5 9 A 1.25 1.25 0 1 0 3 9 Z"/><path d="M 7.75 9 A 1.25 1.25 0 1 0 10.25 9 A 1.25 1.25 0 1 0 7.75 9 Z"/><path d="M 12.5 9 A 1.25 1.25 0 1 0 15 9 A 1.25 1.25 0 1 0 12.5 9 Z"/></g>',
  play: '<path d="M 7.375 4.375 L 13.25 7.875 A 1.25 1.25 0 0 1 13.25 10.125 L 7.375 13.625 A 1.25 1.25 0 0 1 5.5 12.5 L 5.5 5.5 A 1.25 1.25 0 0 1 7.375 4.375 Z"/>',
  share: '<path d="M 9 10.75 V 2.375"/><path d="M 5.5 5.875 L 8.125 3.25 A 1.25 1.25 0 0 1 9.875 3.25 L 12.5 5.875"/><path d="M 2.375 11.25 L 2.375 13.375 A 2.25 2.25 0 0 0 4.625 15.625 L 13.375 15.625 A 2.25 2.25 0 0 0 15.625 13.375 L 15.625 11.25"/>',
  back: '<path d="M 14.625 9 H 3.375"/><path d="M 7.875 4.5 L 4.25 8.125 A 1.25 1.25 0 0 0 4.25 9.875 L 7.875 13.5"/>',
  code: '<path d="M 6.5 4.75 L 3.25 8.125 A 1.25 1.25 0 0 0 3.25 9.875 L 6.5 13.25"/><path d="M 11.5 4.75 L 14.75 8.125 A 1.25 1.25 0 0 1 14.75 9.875 L 11.5 13.25"/><path d="M 9 3.375 V 14.625"/>',
  board: '<path d="M 4.625 2.375 L 13.375 2.375 A 2.25 2.25 0 0 1 15.625 4.625 L 15.625 13.375 A 2.25 2.25 0 0 1 13.375 15.625 L 4.625 15.625 A 2.25 2.25 0 0 1 2.375 13.375 L 2.375 4.625 A 2.25 2.25 0 0 1 4.625 2.375 Z"/><path d="M 6 6 L 10.75 6 A 1.25 1.25 0 0 1 12 7.25 L 12 12"/><path d="M 4.75 6 A 1.25 1.25 0 1 0 7.25 6 A 1.25 1.25 0 1 0 4.75 6 Z" fill="currentColor" stroke="none"/><path d="M 10.75 12 A 1.25 1.25 0 1 0 13.25 12 A 1.25 1.25 0 1 0 10.75 12 Z" fill="currentColor" stroke="none"/>',
  sheet: '<path d="M 4.625 3.375 L 13.375 3.375 A 2.25 2.25 0 0 1 15.625 5.625 L 15.625 12.375 A 2.25 2.25 0 0 1 13.375 14.625 L 4.625 14.625 A 2.25 2.25 0 0 1 2.375 12.375 L 2.375 5.625 A 2.25 2.25 0 0 1 4.625 3.375 Z"/><path d="M 2.375 6.875 H 15.625"/><path d="M 6.625 6.875 V 14.625"/><path d="M 2.375 10.75 H 15.625"/>',
  doc: '<path d="M 5.625 2.375 L 12.375 2.375 A 2.25 2.25 0 0 1 14.625 4.625 L 14.625 13.375 A 2.25 2.25 0 0 1 12.375 15.625 L 5.625 15.625 A 2.25 2.25 0 0 1 3.375 13.375 L 3.375 4.625 A 2.25 2.25 0 0 1 5.625 2.375 Z"/><path d="M 6.375 6.25 H 11.625"/><path d="M 6.375 9 H 11.625"/><path d="M 6.375 11.75 H 9.625"/>',
  deck: '<path d="M 4.625 2.375 L 13.375 2.375 A 2.25 2.25 0 0 1 15.625 4.625 L 15.625 9.625 A 2.25 2.25 0 0 1 13.375 11.875 L 4.625 11.875 A 2.25 2.25 0 0 1 2.375 9.625 L 2.375 4.625 A 2.25 2.25 0 0 1 4.625 2.375 Z"/><path d="M 9 11.875 V 15.625"/><path d="M 6.25 15.625 H 11.75"/>',
  pen: '<path d="M 4.125 14.5 L 6.75 13.625 A 0.625 0.625 0 0 0 7 13.5 L 14.125 6.375 A 1.25 1.25 0 0 0 14.125 4.625 L 13.375 3.875 A 1.25 1.25 0 0 0 11.625 3.875 L 4.5 11 A 0.625 0.625 0 0 0 4.375 11.25 L 3.5 13.875 A 0.5 0.5 0 0 0 4.125 14.5 Z"/><path d="M 10.25 5.375 L 12.625 7.75"/>',
  image: '<path d="M 4.625 3.375 L 13.375 3.375 A 2.25 2.25 0 0 1 15.625 5.625 L 15.625 12.375 A 2.25 2.25 0 0 1 13.375 14.625 L 4.625 14.625 A 2.25 2.25 0 0 1 2.375 12.375 L 2.375 5.625 A 2.25 2.25 0 0 1 4.625 3.375 Z"/><path d="M 2.375 11.25 L 5.625 8.5 A 1.25 1.25 0 0 1 7.375 8.625 L 12.75 14.625"/><path d="M 10.75 7 A 1.25 1.25 0 1 0 13.25 7 A 1.25 1.25 0 1 0 10.75 7 Z" fill="currentColor" stroke="none"/>',
  x: '<path d="M 4.75 4.75 L 13.25 13.25 M 13.25 4.75 L 4.75 13.25"/>',
  chev: '<path d="M 7 4.875 L 10.25 8.125 A 1.25 1.25 0 0 1 10.25 9.875 L 7 13.125"/>',
  check: '<path d="M 3.875 9.375 L 6.25 11.75 A 1.125 1.125 0 0 0 7.75 11.75 L 14.125 5.375"/>',
};
const svgI = (n) => `<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round">${POND[n] || ""}</svg>`;
const KIND = { page: ["code", "canvas", "Web"], deck: ["deck", "deck", "Deck"], write: ["doc", "write", "Doc"], board: ["board", "board", "Canvas"], sheet: ["sheet", "sheet", "Sheet"] };
const kindIcon = (k) => { const m = KIND[k] || KIND.page; return `<i data-i="${m[0]}" class="k ${m[1]}">${svgI(m[0])}</i>`; };
function paintIcons(root = document) { root.querySelectorAll("i[data-i]").forEach((i) => { if (!i.innerHTML.trim()) i.innerHTML = svgI(i.dataset.i); }); }
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const initials = (name) => String(name || "?").split(/[\s·@.]+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("") || "?";
const HUES = ["#0f766e", "#c2410c", "#7357d6", "#2e6fd8", "#b07d12", "#be185d", "#2f8a5b"];
const hue = (s) => HUES[[...String(s)].reduce((a, c) => a + c.charCodeAt(0), 0) % HUES.length];
function avatar(name, agent) { return agent ? `<span class="av agent" title="${esc(agent)}">${esc(initials(agent))}</span>` : `<span class="av p" style="background:${hue(name)}" title="${esc(name)}">${esc(initials(name))}</span>`; }
function ago(iso) {
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (s < 50) return tr("à l'instant");
  if (s < 3600) return tr`il y a ${Math.round(s / 60)} min`;
  if (s < 86400) return tr`il y a ${Math.round(s / 3600)} h`;
  return new Date(iso).toLocaleDateString(LOCALE, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}
const uid = (p) => `${p}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/* ---------- state ---------- */
const NODES = new Map(); // id → node (every page)
let seq = 0, title = BOOT.title, curPg = null;
const VIEWS = {};
let sel = new Set(), tool = "select", live = null;

const pages = () => [...NODES.values()].filter((n) => n.type === "page").sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || String(a.id).localeCompare(b.id));
const onPage = (pg = curPg) => [...NODES.values()].filter((n) => n.page === pg);
const EL = () => onPage().filter((n) => n.type !== "arrow" && n.type !== "pin");
const byId = (id) => NODES.get(id);

/* ---------- server ---------- */
const syncDot = $("sync");
let inflight = 0;
async function call(method, path, body, raw) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: raw ? { "content-type": raw } : body !== undefined ? { "content-type": "application/json" } : {},
    body: raw ? body : body !== undefined ? JSON.stringify(body) : undefined,
    credentials: "same-origin",
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) { location.href = `/id/login?next=${encodeURIComponent(location.pathname)}`; throw new Error("signed out"); }
  if (!res.ok) throw Object.assign(new Error(data.error || tr`Erreur ${res.status}`), { status: res.status });
  return data;
}
function absorb(nodes) {
  for (const n of nodes) {
    if (n.seq > seq) seq = n.seq;
    if (n.deleted) NODES.delete(n.id);
    else NODES.set(n.id, n);
  }
}
/** Sends changes; the screen already shows them. On error, reload the truth from the server. */
async function send(ops) {
  if (!ops.length) return;
  inflight++;
  try {
    const out = await call("POST", "/ops", { ops });
    absorb(out.nodes);
    if (out.canvas) seq = Math.max(seq, out.canvas.seq);
    markWhen();
    syncDot.className = "sync"; delete syncDot.dataset.tip;
  } catch (e) {
    syncDot.className = "sync err"; syncDot.dataset.tip = tr`Pas enregistré : ${e.message}`;
    toast(tr`Pas enregistré : ${e.message}`, false);
    await reload();
  } finally { inflight--; }
}
async function reload() {
  const out = await call("GET", "");
  NODES.clear(); seq = 0; absorb(out.nodes); title = out.canvas.title; seq = out.canvas.seq;
  if (!NODES.has(curPg)) curPg = pages()[0]?.id ?? null;
  renderAll();
}
let polling = false;
async function poll() {
  if (polling || inflight || drag || document.hidden) return;
  polling = true;
  try {
    const out = await call("GET", `/changes?since=${seq}`);
    if (out.canvas.title !== title) { title = out.canvas.title; paintTitle(); }
    const mine = out.nodes.filter((n) => !(drag && drag.ids && drag.ids.has(n.id)) && !(editing && editing === n.id));
    if (mine.length) {
      absorb(mine);
      if (!NODES.has(curPg)) curPg = pages()[0]?.id ?? null;
      renderAll();
      if (bubbleFor && NODES.has(bubbleFor)) openBubble(byId(bubbleFor), false, true);
    }
    seq = Math.max(seq, out.canvas.seq);
  } catch { /* try again next time */ } finally { polling = false; }
}
setInterval(poll, 1500);

/* ---------- undo ---------- */
const UNDO = [];
/** Records how to go back: the nodes as they were before (null = did not exist). */
function remember(before) { UNDO.push(before); if (UNDO.length > 100) UNDO.shift(); }
function snapshot(ids) { return ids.map((id) => { const n = byId(id); return n ? { id, node: clean(n) } : { id, node: null }; }); }
function clean(n) { const o = { ...n }; delete o.seq; delete o.updated_by; delete o.updated_at; return o; }
function undo() {
  const before = UNDO.pop();
  if (!before) return toast(tr("Rien à annuler"), false);
  const ops = [];
  // pages first, arrows last
  const order = (x) => (x.node?.type === "page" ? 0 : x.node?.type === "arrow" ? 2 : 1);
  for (const b of [...before].sort((a, c) => order(a) - order(c))) {
    if (b.node) { NODES.set(b.id, b.node); ops.push({ op: "put", node: b.node }); }
    else { NODES.delete(b.id); ops.push({ op: "del", id: b.id }); }
  }
  renderAll(); send(ops);
}
/** One change made here: show it now, remember the way back, send it. */
function change(ops, toastText) {
  if (BOOT.can !== "edit") { renderAll(); return toast(tr("Tu peux lire ce Canvas, pas le modifier."), false); }
  const ids = ops.map((o) => o.op === "put" ? o.node.id : o.id);
  // arrows tied to a removed node go with it; a removed page takes what lies on it
  for (const o of ops) if (o.op === "del") {
    const gone = new Set([o.id, ...onPage(o.id).map((n) => n.id)]);
    for (const n of NODES.values()) if (n.page === o.id || (n.type === "arrow" && (gone.has(n.from) || gone.has(n.to)))) ids.push(n.id);
  }
  remember(snapshot([...new Set(ids)]));
  for (const o of ops) {
    if (o.op === "put") NODES.set(o.node.id, { ...o.node, updated_by: { name: BOOT.me.name }, updated_at: new Date().toISOString() });
    else if (o.op === "patch") { const n = byId(o.id); if (n) NODES.set(o.id, { ...n, ...o.set }); }
    else if (o.op === "del") { NODES.delete(o.id); for (const n of [...NODES.values()]) if (n.page === o.id) NODES.delete(n.id); for (const n of [...NODES.values()]) if (n.type === "arrow" && (!NODES.has(n.from) || !NODES.has(n.to))) NODES.delete(n.id); }
  }
  renderAll(); send(ops);
  if (toastText) toast(toastText, true, undo);
}

/* ---------- view ---------- */
const stage = $("stage"), world = $("world"), links = $("links"), dots = $("dots");
let view = { x: 0, y: 0, z: 1 };
function applyView() {
  world.style.transform = `translate(${view.x}px,${view.y}px) scale(${view.z})`;
  let g = 16 * view.z; while (g < 10) g *= 2; while (g > 20) g /= 2;
  dots.style.backgroundSize = `${g}px ${g}px`; dots.style.backgroundPosition = `${view.x}px ${view.y}px`;
  dots.style.opacity = view.z < 0.3 ? 0.6 : 1;
  $("pct").textContent = `${Math.round(view.z * 100)} %`;
  if (curPg) VIEWS[curPg] = { ...view };
  room?.redraw();
}
function toWorld(cx, cy) { const r = stage.getBoundingClientRect(); return { x: (cx - r.left - view.x) / view.z, y: (cy - r.top - view.y) / view.z }; }
function zoomAt(f, cx, cy) {
  const r = stage.getBoundingClientRect(); cx = cx ?? r.left + r.width / 2; cy = cy ?? r.top + r.height / 2;
  const p = toWorld(cx, cy); view.z = Math.min(4, Math.max(0.05, view.z * f));
  view.x = cx - r.left - p.x * view.z; view.y = cy - r.top - p.y * view.z; applyView();
}
function bounds(list) {
  let a = 1e9, b = 1e9, c = -1e9, d = -1e9;
  list.forEach((e) => { const h = e.h || 120; a = Math.min(a, e.x); b = Math.min(b, e.y - (e.type === "section" || e.type === "frame" ? 50 : 0)); c = Math.max(c, e.x + (e.w || 200)); d = Math.max(d, e.y + h); });
  return { x: a, y: b, w: c - a, h: d - b };
}
function fit(box, anim) {
  const r = stage.getBoundingClientRect(), pad = 70;
  const list = EL().filter((e) => e.type !== "claim");
  if (!box && !list.length) { view = { x: r.width / 2, y: r.height / 2, z: 1 }; applyView(); return; }
  box = box || bounds(list);
  const z = Math.min((r.width - pad * 2) / Math.max(box.w, 1), (r.height - pad * 2 - 60) / Math.max(box.h, 1), 1.2);
  const nx = (r.width - box.w * z) / 2 - box.x * z, ny = (r.height - 60 - box.h * z) / 2 - box.y * z;
  if (anim) animateView({ x: nx, y: ny, z }); else { view = { x: nx, y: ny, z }; applyView(); }
}
function animateView(to) {
  const from = { ...view }, t0 = performance.now(), d = 420;
  (function step(t) { const k = Math.min(1, (t - t0) / d), e = 1 - Math.pow(1 - k, 3); view = { x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e, z: from.z + (to.z - from.z) * e }; applyView(); if (k < 1) requestAnimationFrame(step); })(t0);
}

/* ---------- render (keyed: frames keep their page loaded) ---------- */
const DOM = new Map(); // id → {el, sig}
const STATUS = { ok: '<span class="st ok">✓ Retenue</span>', no: tr('<span class="st no">Écartée</span>'), new: tr('<span class="st new">Nouveau</span>') };
function sigOf(e) { const o = { ...e }; for (const k of ["x", "y", "w", "h", "seq", "updated_at", "updated_by"]) delete o[k]; return JSON.stringify(o); }
function build(e) {
  const d = document.createElement("div"); d.className = "el"; d.dataset.id = e.id;
  if (e.type === "section") { d.classList.add("sec"); d.innerHTML = `<div class="lab" data-drag>${esc(e.text || "Section")}${e.sub ? `<small>${esc(e.sub)}</small>` : ""}</div>`; }
  else if (e.type === "text") { d.classList.add("txt"); if (e.size === "h" || e.size === "lead") d.classList.add(e.size); d.innerHTML = `<div class="tx">${esc(e.text || "")}</div>`; }
  else if (e.type === "sticky") { d.classList.add("sticky", ["yellow", "pink", "blue", "green"].includes(e.color) ? e.color : "yellow"); d.innerHTML = `<div class="tx">${esc(e.text || "")}</div>${e.by ? `<div class="by">${avatar(e.by, e.by_agent)}${esc(e.by_agent || e.by)}</div>` : ""}${Array.isArray(e.votes) && e.votes.length ? `<div class="votes">${e.votes.map((v) => avatar(v)).join("")}</div>` : ""}`; }
  else if (e.type === "shape") { d.classList.add("shape"); d.innerHTML = `<div class="tx">${esc(e.text || "")}</div>`; }
  else if (e.type === "card") { d.classList.add("card"); d.innerHTML = `${kindIcon(e.kind)}<div><a href="${esc(e.url || "#")}" target="_top" data-open>${esc(e.title || tr("Sans titre"))}</a><small>${esc(e.sub || (KIND[e.kind] || KIND.page)[2])}</small></div>`; }
  else if (e.type === "image") { d.classList.add("img"); d.innerHTML = `${/^(\/id\/canvas-files\/|https:\/\/)/.test(e.src || "") ? `<img src="${esc(e.src)}" alt="${esc(e.cap || "")}" draggable="false">` : ""}${e.cap ? `<div class="cap">${esc(e.cap)}</div>` : ""}`; }
  else if (e.type === "frame") {
    d.classList.add("frame"); if (e.device === "desktop") d.classList.add("desk"); if (e.status === "no") d.classList.add("refused");
    d.innerHTML = tr`<div class="fh" data-drag>${kindIcon(e.kind === "deck" ? "deck" : "page")}<span class="nm">${esc(e.name || "Page")}</span><span class="sz">${Math.round(e.w)} × ${Math.round(e.h)}</span>${STATUS[e.status] || ""}<span class="sp"></span><button class="more" aria-label="Options de la page">⋯</button></div><div class="screen">${e.ref ? `<iframe sandbox="allow-scripts allow-forms allow-popups" loading="lazy" title="${esc(e.name || "Page")}" src="/id/canvas-frame/${encodeURIComponent(e.ref)}"></iframe>` : tr`<div class="blank">Cadre vide<br><small>⋯ → Choisir une page</small></div>`}</div><div class="live-tag">Page utilisable · Échap pour sortir</div>`;
  }
  else if (e.type === "claim") { d.classList.add("claim"); d.innerHTML = tr`<div class="tag">${avatar(e.by_name, e.by_name)}${esc(e.by_name || tr("Un agent"))} travaille ici${e.note ? ` · ${esc(e.note)}` : ""}<i></i></div>`; }
  if (["section", "frame", "sticky", "shape", "image", "text"].includes(e.type)) d.insertAdjacentHTML("beforeend", '<div class="handle" data-resize></div>');
  paintIcons(d);
  return d;
}
function pos(d, e) { d.style.left = `${e.x}px`; d.style.top = `${e.y}px`; d.style.width = e.w ? `${e.w}px` : ""; d.style.height = e.h && e.type !== "text" ? `${e.h}px` : ""; }
function renderAll() {
  const list = EL().sort((a, b) => (a.type === "section" ? 0 : a.type === "claim" ? 2 : 1) - (b.type === "section" ? 0 : b.type === "claim" ? 2 : 1) || (a.z ?? 0) - (b.z ?? 0));
  const keep = new Set(list.map((e) => e.id));
  for (const [id, x] of DOM) if (!keep.has(id)) { x.el.remove(); DOM.delete(id); }
  let prev = links;
  for (const e of list) {
    const sig = sigOf(e);
    let x = DOM.get(e.id);
    if (!x || x.sig !== sig) {
      const el = build(e);
      if (x) { if (editing === e.id) { pos(x.el, e); prev = x.el; continue; } x.el.replaceWith(el); }
      x = { el, sig }; DOM.set(e.id, x);
      if (e.id === live) el.classList.add("live");
    }
    pos(x.el, e);
    // Moving the element being typed in would blur it: leave it where it is.
    if (prev.nextSibling !== x.el && !(editing === e.id && x.el.contains(document.activeElement))) prev.after(x.el);
    prev = x.el;
  }
  world.querySelectorAll(".pin").forEach((n) => n.remove());
  onPage().filter((n) => n.type === "pin").forEach((p, i) => {
    const b = document.createElement("button"); b.className = `pin${p.resolved ? " done" : ""}`; b.dataset.pin = p.id;
    b.style.left = `${p.x}px`; b.style.top = `${p.y}px`; b.textContent = String(i + 1); world.appendChild(b);
  });
  drawLinks(); outline(); renderPages(); markSel(); paintTitle(); markWhen();
  $("empty").classList.toggle("on", list.length === 0);
}
function center(e) { return { x: e.x + (e.w || 200) / 2, y: e.y + (e.h || 60) / 2 }; }
function anchor(a, b) {
  const aw = a.w || 200, bw = b.w || 200, ah = a.h || 60, bh = b.h || 60;
  const ca = center(a), cb = center(b), dx = cb.x - ca.x, dy = cb.y - ca.y;
  if (Math.abs(dx) * (ah + bh) > Math.abs(dy) * (aw + bw)) return dx > 0 ? [{ x: a.x + aw, y: ca.y }, { x: b.x, y: cb.y }, "h"] : [{ x: a.x, y: ca.y }, { x: b.x + bw, y: cb.y }, "h"];
  return dy > 0 ? [{ x: ca.x, y: a.y + ah }, { x: cb.x, y: b.y - (b.type === "frame" ? 44 : 0) }, "v"] : [{ x: ca.x, y: a.y }, { x: cb.x, y: b.y + bh }, "v"];
}
function drawLinks() {
  let s = '<defs><marker id="ah" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M1 1L9 5L1 9" fill="none" stroke="#8c8b87" stroke-width="1.8"/></marker><marker id="ahs" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M1 1L9 5L1 9" fill="none" stroke="#e8473a" stroke-width="1.8"/></marker></defs>';
  for (const l of onPage().filter((n) => n.type === "arrow")) {
    if (l.hidden) continue;
    const a = byId(l.from), b = byId(l.to); if (!a || !b) continue;
    const [p, q, dir] = anchor(a, b);
    const m = dir === "h" ? `C ${(p.x + q.x) / 2} ${p.y}, ${(p.x + q.x) / 2} ${q.y},` : `C ${p.x} ${(p.y + q.y) / 2}, ${q.x} ${(p.y + q.y) / 2},`;
    const on = sel.has(l.id);
    s += `<path data-arrow="${esc(l.id)}" class="${l.dash ? "dash " : ""}${on ? "sel" : ""}" d="M ${p.x} ${p.y} ${m} ${q.x} ${q.y}" marker-end="url(#${on ? "ahs" : "ah"})"/>`;
    if (l.label) s += `<text x="${(p.x + q.x) / 2 + 12}" y="${(p.y + q.y) / 2}" font-size="18">${esc(l.label)}</text>`;
  }
  links.innerHTML = s;
}

/* ---------- side panel: pages and layers ---------- */
const SECOPEN = {};
function layerOf(e) {
  const ic = (n) => `<span class="ic">${svgI(n)}</span>`;
  if (e.type === "frame") return { ic: `<span class="ic k canvas">${svgI(e.kind === "deck" ? "deck" : "code")}</span>`, nm: e.name || "Page", st: e.status === "ok" ? tr('<span class="st ok">retenue</span>') : e.status === "no" ? tr('<span class="st">écartée</span>') : e.status === "new" ? tr('<span class="st">nouveau</span>') : "" };
  if (e.type === "sticky") { const c = { yellow: "#f6d860", pink: "#f5b3c6", blue: "#a9cdf5", green: "#b4e0b0" }[e.color] || "#f6d860"; return { ic: `<span class="ic"><span class="sw" style="background:${c}"></span></span>`, nm: e.text || "Post-it" }; }
  if (e.type === "card") { const m = KIND[e.kind] || KIND.page; return { ic: `<span class="ic k ${m[1]}">${svgI(m[0])}</span>`, nm: e.title || tr("Lien") }; }
  if (e.type === "image") return { ic: ic("image"), nm: e.cap || "Image" };
  if (e.type === "shape") return { ic: '<span class="ic"><span class="sq"></span></span>', nm: (e.text || tr("Forme")).replace(/\n/g, " ") };
  if (e.type === "text") return { ic: '<span class="ic" style="font:600 12px var(--d-display);color:var(--d-ink-3)">T</span>', nm: e.text || tr("Texte") };
  if (e.type === "claim") return { ic: ic("pen"), nm: tr`${e.by_name || tr("Agent")} travaille ici` };
  return { ic: ic("dots"), nm: e.text || e.type };
}
function inside(o, s) { return o.x >= s.x && o.y >= s.y && o.x + (o.w || 0) <= s.x + s.w && o.y + (o.h || 60) <= s.y + s.h; }
function outline() {
  const list = EL(), secs = list.filter((e) => e.type === "section");
  const row = (e, kid) => { const L = layerOf(e); return `<button class="ly${kid ? " kid" : ""}${sel.has(e.id) ? " sel" : ""}" data-go="${esc(e.id)}">${L.ic}<span class="nm">${esc(L.nm)}</span>${L.st || ""}</button>`; };
  let h = ""; const used = new Set();
  for (const s of secs) {
    const kids = list.filter((e) => e !== s && e.type !== "section" && inside(e, s)); kids.forEach((k) => used.add(k.id));
    const op = SECOPEN[s.id] !== false;
    h += `<button class="ly lsec${op ? " open" : ""}${sel.has(s.id) ? " sel" : ""}" data-go="${esc(s.id)}"><span class="tw" data-tw="${esc(s.id)}">${svgI("chev")}</span><span class="nm">${esc(s.text || "Section")}</span><span class="st">${kids.length}</span></button>`;
    if (op) h += kids.map((k) => row(k, true)).join("");
  }
  const loose = list.filter((e) => e.type !== "section" && !used.has(e.id));
  if (loose.length) h += `${secs.length ? tr('<div class="sh4" style="margin-top:10px">Hors section</div>') : ""}${loose.map((e) => row(e, false)).join("")}`;
  $("outline").innerHTML = h;
  $("layCount").textContent = tr`${list.length} élément${list.length > 1 ? "s" : ""}`;
}
let editingPg = null;
function renderPages() {
  if (editingPg) return;
  const ps = pages();
  $("pageList").innerHTML = ps.map((p) => {
    const n = onPage(p.id).filter((e) => e.type === "frame").length;
    return `<button class="ly pg${p.id === curPg ? " cur" : ""}" data-pg="${esc(p.id)}"><span class="nm">${esc(p.name)}</span><span class="pgc">${n ? `${n} Web` : ""}</span>${ps.length > 1 ? tr`<span class="del" data-delpg="${esc(p.id)}" title="Supprimer la page">${svgI("x")}</span>` : ""}</button>`;
  }).join("");
  const cur = byId(curPg); $("curPage").textContent = cur ? cur.name : "";
}
function paintTitle() { if (document.activeElement !== $("title")) $("title").textContent = title; $("crumbTitle").textContent = title; document.title = `${title} · Canvas`; }
function markWhen() {
  let last = null;
  for (const n of NODES.values()) if (n.updated_at && (!last || n.updated_at > last.updated_at)) last = n;
  $("when").textContent = last?.updated_by ? tr`Modifié par ${last.updated_by.agent ? tr`${last.updated_by.agent} · pour ${last.updated_by.name}` : last.updated_by.name} ${ago(last.updated_at)}` : "";
}
function goPage(id) {
  if (!byId(id) || id === curPg) return;
  exitLive(); closeMenus(); sel = new Set(); curPg = id;
  history.replaceState(null, "", `#${encodeURIComponent(id)}`);
  renderAll();
  if (VIEWS[id]) { view = { ...VIEWS[id] }; applyView(); } else fit(null, false);
}
$("pageList").onclick = (ev) => {
  const d = ev.target.closest("[data-delpg]");
  if (d) { ev.stopPropagation(); const p = byId(d.dataset.delpg); const count = onPage(p.id).length; if (curPg === p.id) goPage(pages().find((x) => x.id !== p.id).id); change([{ op: "del", id: p.id }], tr`Page « ${p.name} » supprimée${count ? tr` avec ${count} élément${count > 1 ? "s" : ""}` : ""}`); return; }
  const b = ev.target.closest("[data-pg]"); if (b && !ev.target.isContentEditable) goPage(b.dataset.pg);
};
$("pageList").ondblclick = (ev) => {
  const b = ev.target.closest("[data-pg]"); if (!b) return;
  const nm = b.querySelector(".nm"), p = byId(b.dataset.pg);
  editingPg = p.id; nm.contentEditable = "true"; nm.focus(); document.getSelection().selectAllChildren(nm);
  nm.onkeydown = (e) => { if (e.key === "Enter" || e.key === "Escape") { e.preventDefault(); nm.blur(); } e.stopPropagation(); };
  nm.onblur = () => { editingPg = null; nm.contentEditable = "false"; const v = nm.innerText.trim(); if (v && v !== p.name) change([{ op: "patch", id: p.id, set: { name: v.slice(0, 200) } }]); else renderPages(); };
};
$("addPage").onclick = () => {
  const order = Math.max(0, ...pages().map((p) => p.order ?? 0)) + 1;
  const node = { id: uid("p"), type: "page", page: null, name: `Page ${pages().length + 1}`, order };
  change([{ op: "put", node }]); goPage(node.id);
  $("pageList").querySelector(`[data-pg="${node.id}"]`)?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
};
$("outline").onclick = (ev) => {
  const t = ev.target.closest("[data-tw]"); if (t) { SECOPEN[t.dataset.tw] = SECOPEN[t.dataset.tw] === false; outline(); return; }
  const b = ev.target.closest("[data-go]"); if (!b) return;
  const e = byId(b.dataset.go); sel = new Set([e.id]); markSel();
  const pad = e.type === "section" ? 60 : 120; fit({ x: e.x - pad, y: e.y - pad, w: (e.w || 300) + pad * 2, h: (e.h || 120) + pad * 2 }, true);
};
$("title").ondblclick = () => {
  const t = $("title"); t.contentEditable = "true"; t.focus(); document.getSelection().selectAllChildren(t);
  t.onkeydown = (e) => { if (e.key === "Enter" || e.key === "Escape") { e.preventDefault(); t.blur(); } e.stopPropagation(); };
  t.onblur = async () => { t.contentEditable = "false"; const v = t.innerText.trim(); if (!v || v === title) return paintTitle(); title = v; paintTitle(); try { await call("PATCH", "", { title: v }); } catch (e) { toast(e.message, false); } };
};

/* ---------- selection, tools ---------- */
function markSel() {
  for (const [id, x] of DOM) x.el.classList.toggle("sel", sel.has(id));
  drawLinks();
  document.querySelectorAll("#outline [data-go]").forEach((b) => b.classList.toggle("sel", sel.has(b.dataset.go)));
  room?.select(sel.size ? { page: curPg, ids: [...sel].slice(0, 20) } : null);
}
function setTool(t) {
  tool = t; document.querySelectorAll("[data-tool]").forEach((b) => b.classList.toggle("on", b.dataset.tool === t));
  stage.className = `stage tool-${t}`; arrowFrom = null;
  if (t === "image") { $("fileIn").click(); setTool("select"); }
  if (t === "frame") { openPicker(null); setTool("select"); }
}
document.querySelectorAll("[data-tool]").forEach((b) => (b.onclick = () => setTool(b.dataset.tool)));
function exitLive() { if (live) { DOM.get(live)?.el.classList.remove("live"); live = null; } }

/* ---------- pointer: pan, drag, resize, create ---------- */
let drag = null, spaceDown = false, arrowFrom = null, editing = null;
stage.addEventListener("pointerdown", (ev) => {
  if (ev.button === 2) return;
  $("hint").style.opacity = 0; closeMenus();
  const pin = ev.target.closest(".pin"); if (pin) { openBubble(byId(pin.dataset.pin)); return; }
  if (ev.target.closest("[data-open]")) return;
  const node = ev.target.closest(".el");
  const p = toWorld(ev.clientX, ev.clientY);
  if (ev.target.closest("[contenteditable=true]")) return;
  if (ev.target.closest(".more")) { openFrameMenu(byId(node.dataset.id), ev.target.closest(".more")); ev.stopPropagation(); return; }
  if (spaceDown || tool === "hand" || ev.button === 1) { startPan(ev); return; }
  if (["sticky", "text", "shape", "section"].includes(tool)) { ev.preventDefault(); create(tool, p); return; }
  if (tool === "comment") { addPin(p); return; }
  const arrowHit = ev.target.closest("[data-arrow]");
  if (tool === "arrow") {
    if (!node) return; const id = node.dataset.id;
    if (!arrowFrom) { arrowFrom = id; sel = new Set([id]); markSel(); toast(tr("Cliquez sur ce que la flèche doit relier"), false); return; }
    if (id !== arrowFrom) change([{ op: "put", node: { id: uid("a"), type: "arrow", page: curPg, from: arrowFrom, to: id } }], tr("Flèche ajoutée"));
    arrowFrom = null; setTool("select"); return;
  }
  if (arrowHit) { sel = new Set([arrowHit.dataset.arrow]); markSel(); return; }
  if (!node) { exitLive(); sel.clear(); markSel(); startPan(ev, true); return; }
  const e = byId(node.dataset.id); if (!e) return;
  if (e.type === "claim") return;
  if (e.type === "frame" && live === e.id) return;
  if (e.type === "section" && !ev.target.closest("[data-drag],[data-resize]") && !sel.has(e.id)) { exitLive(); sel.clear(); markSel(); startPan(ev, true); return; }
  if (!ev.shiftKey && !sel.has(e.id)) sel = new Set([e.id]); else if (ev.shiftKey) sel.has(e.id) ? sel.delete(e.id) : sel.add(e.id);
  markSel();
  if (ev.target.closest("[data-resize]")) {
    drag = { kind: "resize", sx: ev.clientX, sy: ev.clientY, e, w: e.w || 300, h: e.h || 100, ids: new Set([e.id]), before: snapshot([e.id]) };
  } else {
    const moving = new Set(sel);
    [...sel].forEach((id) => { const s = byId(id); if (s && s.type === "section") EL().forEach((o) => { if (o !== s && o.type !== "section" && inside(o, s)) moving.add(o.id); }); });
    const pinsIn = onPage().filter((pp) => pp.type === "pin" && [...moving].some((id) => { const o = byId(id); return o && pp.x >= o.x && pp.x <= o.x + (o.w || 0) && pp.y >= o.y && pp.y <= o.y + (o.h || 60); }));
    pinsIn.forEach((pp) => moving.add(pp.id));
    drag = { kind: "move", sx: ev.clientX, sy: ev.clientY, start: [...moving].map((id) => { const o = byId(id); return { id, x: o.x, y: o.y }; }), ids: moving, moved: false, before: snapshot([...moving]) };
  }
  stage.setPointerCapture(ev.pointerId); document.body.classList.add("dragging");
});
function startPan(ev, soft) { drag = { kind: "pan", sx: ev.clientX, sy: ev.clientY, vx: view.x, vy: view.y, soft }; stage.classList.add("panning"); stage.setPointerCapture(ev.pointerId); document.body.classList.add("dragging"); }
stage.addEventListener("pointermove", (ev) => {
  if (!drag) return; const dx = ev.clientX - drag.sx, dy = ev.clientY - drag.sy;
  if (drag.kind === "pan") { view.x = drag.vx + dx; view.y = drag.vy + dy; applyView(); return; }
  if (drag.kind === "move") {
    if (Math.abs(dx) + Math.abs(dy) > 2) drag.moved = true;
    for (const s of drag.start) { const o = byId(s.id); if (!o) continue; o.x = Math.round(s.x + dx / view.z); o.y = Math.round(s.y + dy / view.z); const x = DOM.get(o.id); if (x) pos(x.el, o); else if (o.type === "pin") { const n = world.querySelector(`[data-pin="${o.id}"]`); if (n) { n.style.left = `${o.x}px`; n.style.top = `${o.y}px`; } } }
    drawLinks(); return;
  }
  if (drag.kind === "resize") {
    const e = drag.e; drag.moved = true;
    e.w = Math.max(60, Math.round(drag.w + dx / view.z)); if (e.type !== "text") e.h = Math.max(40, Math.round(drag.h + dy / view.z));
    const x = DOM.get(e.id); if (x) { pos(x.el, e); const sz = x.el.querySelector(".sz"); if (sz) sz.textContent = `${e.w} × ${e.h}`; }
    drawLinks();
  }
});
stage.addEventListener("pointerup", () => {
  if (drag && (drag.kind === "move" || drag.kind === "resize") && drag.moved) {
    remember(drag.before);
    const ops = [...drag.ids].map((id) => { const o = byId(id); return o && { op: "patch", id, set: drag.kind === "resize" ? { w: o.w, h: o.h } : { x: o.x, y: o.y } }; }).filter(Boolean);
    drag = null; send(ops); outline();
  }
  drag = null; stage.classList.remove("panning"); document.body.classList.remove("dragging");
});
stage.addEventListener("dblclick", (ev) => {
  const hits = document.elementsFromPoint(ev.clientX, ev.clientY);
  const hit = hits.find((n) => n.closest && n.closest(".el:not(.sec)")) || hits.find((n) => n.closest && n.closest(".el"));
  const node = hit && hit.closest(".el"); if (!node) return; const e = byId(node.dataset.id); if (!e) return;
  if (e.type === "frame" && e.ref) { exitLive(); live = e.id; node.classList.add("live"); sel.clear(); markSel(); return; }
  if (e.type === "frame") { openPicker(e); return; }
  const tx = e.type === "section" ? node.querySelector(".lab") : node.querySelector(".tx");
  if (tx) editText(e, tx);
});
function editText(e, tx) {
  editing = e.id;
  if (e.type === "section") tx.textContent = e.text || "";
  tx.contentEditable = "true"; tx.focus();
  const r = document.createRange(); r.selectNodeContents(tx); const s = getSelection(); s.removeAllRanges(); s.addRange(r);
  tx.onblur = () => {
    tx.contentEditable = "false"; editing = null;
    const v = tx.innerText.replace(/\n$/, "").trim();
    if (v !== (e.text || "")) change([{ op: "patch", id: e.id, set: { text: v.slice(0, 20000) } }]);
    else { DOM.get(e.id) && (DOM.get(e.id).sig = ""); renderAll(); }
  };
  tx.onkeydown = (k) => { if (k.key === "Escape" || (k.key === "Enter" && (k.metaKey || k.ctrlKey || e.type === "section"))) { k.preventDefault(); tx.blur(); } k.stopPropagation(); };
}
stage.addEventListener("wheel", (ev) => {
  if (live && ev.target.closest(".frame.live")) return;
  ev.preventDefault();
  if (ev.ctrlKey || ev.metaKey) zoomAt(Math.exp(-ev.deltaY * 0.01), ev.clientX, ev.clientY); else { view.x -= ev.deltaX; view.y -= ev.deltaY; applyView(); }
}, { passive: false });

function create(t, p) {
  let e;
  if (t === "sticky") e = { type: "sticky", color: "yellow", x: p.x - 120, y: p.y - 100, w: 240, h: 200, text: "", by: BOOT.me.name };
  if (t === "text") e = { type: "text", x: p.x, y: p.y - 16, w: 500, text: "" };
  if (t === "shape") e = { type: "shape", x: p.x - 140, y: p.y - 80, w: 280, h: 160, text: "" };
  if (t === "section") e = { type: "section", x: p.x - 400, y: p.y - 300, w: 800, h: 600, text: tr("Nouvelle section") };
  e.id = uid(t[0]); e.page = curPg;
  change([{ op: "put", node: e }]);
  sel = new Set([e.id]); markSel(); setTool("select");
  DOM.get(e.id).el.classList.add("fresh");
  // Look the element up again when typing starts: a render in between may have rebuilt it.
  const startTyping = () => { const el = DOM.get(e.id)?.el; const tx = el && (t === "section" ? el.querySelector(".lab") : el.querySelector(".tx")); if (tx) editText(byId(e.id), tx); };
  startTyping();
  setTimeout(() => { const el = DOM.get(e.id)?.el; if (editing !== e.id || !el?.contains(document.activeElement)) startTyping(); }, 0);
}
function addPin(p) {
  const node = { id: uid("c"), type: "pin", page: curPg, x: Math.round(p.x), y: Math.round(p.y), thread: [] };
  NODES.set(node.id, node); renderAll(); setTool("select"); openBubble(node, true);
}

/* ---------- keyboard ---------- */
document.addEventListener("keydown", (ev) => {
  if (ev.target.closest("[contenteditable=true],textarea,input")) return;
  if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === "z") { ev.preventDefault(); undo(); return; }
  if (ev.key === " ") { spaceDown = true; stage.classList.add("pan"); ev.preventDefault(); return; }
  if (ev.key === "Escape") { exitLive(); closeMenus(); closePicker(); setTool("select"); sel.clear(); markSel(); return; }
  if ((ev.key === "Backspace" || ev.key === "Delete") && sel.size) {
    const ids = [...sel].filter((id) => byId(id)); sel.clear();
    change(ids.map((id) => ({ op: "del", id })), ids.length > 1 ? tr`${ids.length} éléments supprimés` : tr("Élément supprimé")); return;
  }
  if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === "d" && sel.size) { ev.preventDefault(); duplicate(); return; }
  if (ev.shiftKey && (ev.key === "!" || ev.code === "Digit1")) { fit(null, true); return; }
  if ((ev.metaKey || ev.ctrlKey) && (ev.key === "=" || ev.key === "+")) { ev.preventDefault(); zoomAt(1.25); return; }
  if ((ev.metaKey || ev.ctrlKey) && ev.key === "-") { ev.preventDefault(); zoomAt(0.8); return; }
  if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
  const k = { v: "select", h: "hand", n: "sticky", t: "text", r: "shape", a: "arrow", s: "section", p: "frame", c: "comment", i: "image" }[ev.key.toLowerCase()];
  if (k) { ev.preventDefault(); setTool(k); }
  if (ev.key === "\\") toggleSide();
});
document.addEventListener("keyup", (ev) => { if (ev.key === " ") { spaceDown = false; stage.classList.remove("pan"); } });
function duplicate() {
  const map = {}; const ops = [];
  for (const id of sel) { const o = byId(id); if (!o || o.type === "arrow" || o.type === "claim") continue; const n = clean(o); n.id = uid(o.type[0]); n.x += 40; n.y += 40; map[id] = n.id; ops.push({ op: "put", node: n }); }
  if (!ops.length) return;
  change(ops, tr("Dupliqué")); sel = new Set(Object.values(map)); markSel();
}

/* ---------- paste and drop images ---------- */
async function upload(file, at) {
  if (!file || !/^image\//.test(file.type)) return toast(tr("Seules les images peuvent être déposées ici."), false);
  try {
    toast(tr("Envoi de l'image…"), false);
    const { url } = await call("POST", "/files", file, file.type);
    const img = await new Promise((res) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => res(null); i.src = url; });
    const w0 = img ? img.naturalWidth : 600, h0 = img ? img.naturalHeight : 400, k = Math.min(1, 800 / Math.max(w0, 1));
    const p = at || toWorld(innerWidth / 2, innerHeight / 2);
    change([{ op: "put", node: { id: uid("i"), type: "image", page: curPg, x: Math.round(p.x - (w0 * k) / 2), y: Math.round(p.y - (h0 * k) / 2), w: Math.round(w0 * k), h: Math.round(h0 * k), src: url, cap: file.name.replace(/\.[a-z0-9]+$/i, "") } }], tr("Image ajoutée"));
  } catch (e) { toast(e.message, false); }
}
$("fileIn").onchange = (ev) => { const f = ev.target.files[0]; ev.target.value = ""; upload(f); };
stage.addEventListener("dragover", (ev) => { if ([...ev.dataTransfer.items].some((i) => i.kind === "file")) { ev.preventDefault(); $("drop").classList.add("on"); } });
stage.addEventListener("dragleave", () => $("drop").classList.remove("on"));
stage.addEventListener("drop", (ev) => { ev.preventDefault(); $("drop").classList.remove("on"); const f = ev.dataTransfer.files[0]; if (f) upload(f, toWorld(ev.clientX, ev.clientY)); });
document.addEventListener("paste", (ev) => { if (ev.target.closest("[contenteditable=true],textarea,input")) return; const f = [...(ev.clipboardData?.files || [])][0]; if (f) { ev.preventDefault(); upload(f); } });

/* ---------- zoom buttons, side panel ---------- */
$("zIn").onclick = () => zoomAt(1.25); $("zOut").onclick = () => zoomAt(0.8); $("zFit").onclick = () => fit(null, true);
function toggleSide() { const a = $("app"); a.classList.toggle("closed"); $("openSide").style.display = a.classList.contains("closed") ? "" : "none"; }
$("closeSide").onclick = toggleSide; $("openSide").onclick = toggleSide;
if (innerWidth < 700) toggleSide(); // on a phone the board gets the whole screen
$("back").href = BOOT.back || "/";
// What this person may do here (the server checks it again); invited to this page only, nothing leads elsewhere.
const hide = (els) => els.forEach((el) => { el.style.display = "none"; });
if (BOOT.can !== "edit") hide([...document.querySelectorAll(".tools .sepv"), ...document.querySelectorAll("[data-tool]")].filter((b) => !["select", "hand"].includes(b.dataset.tool)));
if (BOOT.alone) hide([$("back"), $("askBtn"), document.querySelector('[data-tool="frame"]')]);

/* ---------- menus ---------- */
const menu = $("menu");
function closeMenus() { document.querySelectorAll(".menu.open,.bubble.open").forEach((m) => m.classList.remove("open")); bubbleFor = null; for (const p of onPage().filter((n) => n.type === "pin" && !n.thread?.length && !n.seq)) { NODES.delete(p.id); world.querySelector(`[data-pin="${p.id}"]`)?.remove(); } }
function openMenu(html, btn, onClick) {
  closeMenus(); menu.innerHTML = html; paintIcons(menu);
  const r = btn.getBoundingClientRect(); menu.classList.add("open"); menu.style.left = `${Math.max(8, Math.min(r.left, innerWidth - menu.offsetWidth - 8))}px`;
  // From the bar at the bottom, the menu opens upwards.
  menu.style.top = r.bottom + 6 + menu.offsetHeight > innerHeight ? `${Math.max(8, r.top - 6 - menu.offsetHeight)}px` : `${r.bottom + 6}px`;
  menu.onclick = (ev) => { const a = ev.target.closest("[data-a]"); if (!a) return; closeMenus(); onClick(a.dataset.a, a); };
}
function openFrameMenu(e, btn) {
  openMenu(tr`<button data-a="big">Ouvrir en grand</button><button data-a="use">Utiliser la page ici<small>double-clic</small></button><button data-a="pick">Changer de page…</button>
  <hr><button data-a="phone">Taille téléphone<small>390 × 844</small></button><button data-a="desktop">Taille bureau<small>1280 × 800</small></button>
  <hr><button data-a="ok">✓ Marquer comme retenue</button><button data-a="no">Marquer comme écartée</button><button data-a="none">Sans statut</button>
  <hr>${e.ref ? tr('<button data-a="lib">Ouvrir dans la bibliothèque</button><button data-a="link">Copier le lien de la page</button>') : ""}${BOOT.alone ? "" : tr('<button data-a="agent">Demander à l\'agent sur cette page</button>')}`, btn, (a) => {
    if (a === "big" && e.ref) { const box = $("big").querySelector(".box"); box.classList.toggle("wide", e.device === "desktop" || e.w > 700); $("bigFrame").src = `/id/canvas-frame/${encodeURIComponent(e.ref)}`; $("big").classList.add("open"); }
    if (a === "use") { exitLive(); live = e.id; DOM.get(e.id)?.el.classList.add("live"); }
    if (a === "pick") openPicker(e);
    if (a === "phone") change([{ op: "patch", id: e.id, set: { w: 390, h: 844, device: "phone" } }]);
    if (a === "desktop") change([{ op: "patch", id: e.id, set: { w: 1280, h: 800, device: "desktop" } }]);
    if (a === "ok" || a === "no") change([{ op: "patch", id: e.id, set: { status: a } }], a === "ok" ? tr("Page marquée comme retenue") : tr("Page marquée comme écartée"));
    if (a === "none") change([{ op: "patch", id: e.id, set: { status: null } }]);
    if (a === "lib") window.open(`/review?artifact=${encodeURIComponent(e.ref)}`, "_blank");
    if (a === "link") copy(`${location.origin}/review?artifact=${encodeURIComponent(e.ref)}`, tr("Lien de la page copié"));
    if (a === "agent") openAsk(tr`À propos de « ${e.name} » : `);
  });
}
$("bigClose").onclick = () => { $("big").classList.remove("open"); $("bigFrame").src = "about:blank"; };
$("big").onclick = (ev) => { if (ev.target.id === "big") $("bigClose").onclick(); };
function copy(text, msg) { navigator.clipboard?.writeText(text).then(() => toast(msg, false), () => toast(text, false)); }
$("shareBtn").onclick = async () => (await window.dadaShare?.open({ kind: "board", ref: BOOT.id, anchor: $("shareBtn") })) || copy(`${location.origin}${location.pathname}`, tr("Lien du canvas copié. Les membres qui voient ce projet peuvent l'ouvrir."));

/* ---------- versions ---------- */
if (BOOT.item_id && BOOT.can_take) { $("exportBtn").dataset.export = BOOT.item_id; if (BOOT.folder) $("exportBtn").dataset.exportProject = BOOT.folder.id; } else hide([$("exportBtn")]);
$("verBtn").onclick = async (ev) => {
  ev.stopPropagation(); const btn = ev.currentTarget;
  let list = [];
  try { list = (await call("GET", "/versions")).versions; } catch (e) { return toast(e.message, false); }
  openMenu(tr`<div class="mh">Versions du canvas</div>${list.length ? list.slice(0, 12).map((v) => `<button class="ver" data-a="v${v.n}">${avatar(v.by.name, v.by.agent)}<div>${esc(v.label)}<small>${esc(v.by.agent ? tr`${v.by.agent} · pour ${v.by.name}` : v.by.name)} · ${esc(ago(v.created_at))}</small></div></button>`).join("") : tr('<div class="mh">Aucune version pour l\'instant. Une version se fait toute seule toutes les heures quand le canvas change, et quand un agent finit son travail.</div>')}<hr><button data-a="save">Enregistrer une version maintenant</button>`, btn, async (a) => {
    if (a === "save") { try { await call("POST", "/versions", { label: tr("Version enregistrée") }); toast(tr("Version enregistrée"), false); } catch (e) { toast(e.message, false); } return; }
    const n = Number(a.slice(1)); const v = list.find((x) => x.n === n);
    openMenu(tr`<div class="mh">${esc(v.label)} · ${esc(ago(v.created_at))} · ${v.nodes} éléments</div><button data-a="restore">Revenir à cette version</button><small class="mh">L'état actuel est gardé comme version avant le retour.</small>`, btn, async (b) => {
      if (b !== "restore") return;
      try { const out = await call("POST", `/versions/${n}/restore`, {}); NODES.clear(); absorb(out.nodes); seq = out.canvas.seq; if (!NODES.has(curPg)) curPg = pages()[0].id; renderAll(); toast(tr`Retour à « ${v.label} »`, false); } catch (e) { toast(e.message, false); }
    });
  });
};
let showIdx = -1;
$("playBtn").onclick = () => { const secs = EL().filter((e) => e.type === "section").sort((a, b) => a.y - b.y || a.x - b.x); if (!secs.length) return toast(tr("Ajoutez des sections (S) pour présenter le canvas section par section."), false); showIdx = (showIdx + 1) % secs.length; const s = secs[showIdx]; fit({ x: s.x, y: s.y - 60, w: s.w, h: s.h + 60 }, true); toast(tr`Section ${showIdx + 1} sur ${secs.length} · ${s.text || ""}`, false); };

/* ---------- pick a page from the library ---------- */
let pickFor = null, pickItems = [], pickIdx = 0;
async function openPicker(frame) {
  pickFor = frame; $("picker").classList.add("open"); $("pickQ").value = ""; $("pickQ").focus(); $("pickList").innerHTML = tr('<div class="none">Chargement…</div>');
  try {
    const r = await fetch("/id/api/library/tree", { credentials: "same-origin" }); const tree = await r.json();
    const folders = new Map((tree.folders || []).map((f) => [f.id, f.title]));
    pickItems = (tree.items || []).filter((i) => !(i.kind === "board" && i.ref === BOOT.id)).filter((i) => !frame || i.kind === "page" || i.kind === "deck").map((i) => ({ ...i, where: folders.get(i.folder_id) || "" }));
    pickIdx = 0; paintPicker();
  } catch { $("pickList").innerHTML = tr('<div class="none">La bibliothèque n\'a pas pu s\'ouvrir.</div>'); }
}
function paintPicker() {
  const q = $("pickQ").value.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
  const list = pickItems.filter((i) => (i.title + " " + i.where).toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").includes(q)).slice(0, 60);
  pickIdx = Math.min(pickIdx, Math.max(0, list.length - 1));
  $("pickList").innerHTML = list.length ? list.map((i, k) => `<button data-k="${k}" class="${k === pickIdx ? "on" : ""}">${kindIcon(i.kind)}<span>${esc(i.title || tr("Sans titre"))}</span><small>${esc((KIND[i.kind] || KIND.page)[2])}${i.where ? ` · ${esc(i.where)}` : ""}</small></button>`).join("") : tr('<div class="none">Rien dans la bibliothèque ne correspond.</div>');
  paintIcons($("pickList")); $("pickList")._list = list;
}
function closePicker() { $("picker").classList.remove("open"); pickFor = null; }
$("pickClose").onclick = closePicker;
$("picker").onclick = (ev) => { if (ev.target.id === "picker") closePicker(); };
$("pickQ").oninput = () => { pickIdx = 0; paintPicker(); };
$("pickQ").onkeydown = (ev) => {
  ev.stopPropagation(); const list = $("pickList")._list || [];
  if (ev.key === "ArrowDown") { pickIdx = Math.min(list.length - 1, pickIdx + 1); paintPicker(); ev.preventDefault(); }
  if (ev.key === "ArrowUp") { pickIdx = Math.max(0, pickIdx - 1); paintPicker(); ev.preventDefault(); }
  if (ev.key === "Enter" && list[pickIdx]) place(list[pickIdx]);
  if (ev.key === "Escape") closePicker();
};
$("pickList").onclick = (ev) => { const b = ev.target.closest("[data-k]"); if (b) place($("pickList")._list[Number(b.dataset.k)]); };
function place(item) {
  const frame = pickFor; closePicker();
  if (frame) { change([{ op: "patch", id: frame.id, set: { ref: item.ref, kind: item.kind, name: item.title } }], tr`« ${item.title} » posée`); return; }
  const isFrame = item.kind === "page" || item.kind === "deck", desk = item.kind === "deck";
  const w = isFrame ? (desk ? 1280 : 390) : 420, h = isFrame ? (desk ? 720 : 844) : 84;
  const at = freeSpot(w, h);
  const node = isFrame
    ? { id: uid("f"), type: "frame", page: curPg, x: at.x, y: at.y, w, h, ref: item.ref, kind: item.kind, name: item.title, device: desk ? "desktop" : "phone" }
    : { id: uid("k"), type: "card", page: curPg, x: at.x, y: at.y, w, h, kind: item.kind, title: item.title, url: `/id/library/go/${item.id}`, item_id: item.id };
  change([{ op: "put", node }], tr`« ${item.title} » posée sur le canvas`); sel = new Set([node.id]); markSel();
  const r = stage.getBoundingClientRect(); if (node.w * view.z > r.width * 0.9 || node.h * view.z > r.height * 0.9) fit({ x: node.x - 60, y: node.y - 80, w: node.w + 120, h: node.h + 140 }, true);
}

/** Where a new thing goes: on the selected section's free right side, else right of everything, else the middle of the screen. */
function freeSpot(w, h) {
  const list = EL().filter((e) => e.type !== "claim");
  const sec = list.find((e) => sel.has(e.id) && e.type === "section");
  const pool = sec ? list.filter((e) => e !== sec && inside(e, sec)) : list.filter((e) => e.type !== "section" || true);
  if (!list.length) { const r = stage.getBoundingClientRect(); const c = toWorld(r.left + r.width / 2, r.top + r.height / 2); return { x: Math.round(c.x - w / 2), y: Math.round(c.y - h / 2) }; }
  if (sec) { const right = pool.length ? Math.max(...pool.map((e) => e.x + (e.w || 200))) + 60 : sec.x + 60; return { x: Math.round(right), y: Math.round(sec.y + 80) }; }
  const b = bounds(pool);
  return { x: Math.round(b.x + b.w + 120), y: Math.round(b.y + 50) };
}

/* ---------- comments ---------- */
const bubble = $("bubble"); let bubbleFor = null;
$("cmtBtn").onclick = () => {
  const pins = onPage().filter((n) => n.type === "pin" && !n.resolved);
  if (!pins.length) { setTool("comment"); toast(tr("Cliquez sur le canvas pour commenter à cet endroit"), false); return; }
  const p = pins[0]; fit({ x: p.x - 500, y: p.y - 300, w: 1000, h: 700 }, true); setTimeout(() => openBubble(p), 450);
};
function openBubble(p, isNew, keep) {
  if (!keep) closeMenus();
  bubbleFor = p.id;
  const r = stage.getBoundingClientRect(), sx = r.left + view.x + p.x * view.z, sy = r.top + view.y + p.y * view.z;
  const draft = keep ? bubble.querySelector("#cmtIn")?.value ?? "" : "";
  bubble.innerHTML = tr`${p.thread?.length ? tr`<div class="tools2"><span class="sp"></span><button class="b" data-c="resolve" style="height:26px;font-size:12.5px">${p.resolved ? tr("Rouvrir") : tr("✓ Résoudre")}</button><button class="b icon" data-c="del" title="Supprimer le fil" style="height:26px;width:26px">${svgI("x")}</button></div>` : ""}<div class="msgs">${(p.thread || []).map((m) => `<div class="msg">${avatar(m.name, m.agent)}<div><b>${esc(m.agent ? `${m.agent}` : m.name)}</b><small>${esc(ago(m.at))}</small><p>${esc(m.text)}</p></div></div>`).join("")}</div>
   <input id="cmtIn" placeholder="${isNew ? tr("Écrire un commentaire…") : tr("Répondre…")}"><div class="send"><label${BOOT.alone ? ' style="display:none"' : ""}><input type="checkbox" id="toAgent"> Envoyer à l'agent</label><span class="sp"></span><button class="b primary" id="cmtSend" style="height:28px">Envoyer</button></div>`;
  bubble.style.left = `${Math.min(sx + 22, innerWidth - 340)}px`; bubble.style.top = `${Math.max(60, Math.min(sy - 20, innerHeight - 300))}px`; bubble.classList.add("open");
  const inp = bubble.querySelector("#cmtIn"); inp.value = draft; if (!keep) inp.focus();
  const sendIt = () => {
    const v = inp.value.trim(); if (!v) return;
    const thread = [...(p.thread || []), { name: BOOT.me.name, at: new Date().toISOString(), text: v.slice(0, 4000) }];
    const toAgent = bubble.querySelector("#toAgent").checked;
    if (p.seq) change([{ op: "patch", id: p.id, set: { thread } }]); else change([{ op: "put", node: { ...p, thread } }]);
    openBubble(byId(p.id));
    if (toAgent) askAgent(v, { pin: p.id, x: p.x, y: p.y });
  };
  bubble.querySelector("#cmtSend").onclick = sendIt;
  inp.onkeydown = (k) => { if (k.key === "Enter") sendIt(); if (k.key === "Escape") closeMenus(); k.stopPropagation(); };
  bubble.onclick = (ev) => {
    const c = ev.target.closest("[data-c]")?.dataset.c; if (!c) return;
    if (c === "resolve") { change([{ op: "patch", id: p.id, set: { resolved: !p.resolved } }]); closeMenus(); }
    if (c === "del") { closeMenus(); change([{ op: "del", id: p.id }], tr("Fil supprimé")); }
  };
}

/* ---------- ask the agent (living-page requests, answered through the connector) ---------- */
const ask = $("ask"); const LIVE = `/id/api/live/pages/${encodeURIComponent(BOOT.id)}`;
function scopeLabel() { const s = EL().find((e) => sel.has(e.id)); const pg = byId(curPg); return s ? `${layerOf(s).nm}` : pg ? tr`Page « ${pg.name} »` : ""; }
function openAsk(prefix) { closeMenus(); ask.classList.add("open"); $("askScope").textContent = scopeLabel(); const t = $("askText"); if (prefix) t.value = prefix; t.focus(); t.setSelectionRange(t.value.length, t.value.length); loadAnswers(); }
$("askBtn").onclick = () => (ask.classList.contains("open") ? ask.classList.remove("open") : openAsk());
$("askCancel").onclick = () => ask.classList.remove("open");
$("askText").onkeydown = (k) => { if (k.key === "Enter" && (k.metaKey || k.ctrlKey)) $("askSend").onclick(); if (k.key === "Escape") ask.classList.remove("open"); k.stopPropagation(); };
$("askSend").onclick = async () => { const v = $("askText").value.trim(); if (!v) return; if (await askAgent(v)) $("askText").value = ""; };
async function liveCall(method, path, body) {
  const res = await fetch(`${LIVE}${path}`, { method, credentials: "same-origin", headers: body ? { "content-type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({})); if (!res.ok) throw Object.assign(new Error(data.error || tr`Erreur ${res.status}`), { status: res.status }); return data;
}
async function askAgent(text, extra) {
  const pg = byId(curPg);
  const context = { canvas_id: BOOT.id, canvas: title, page_id: curPg, page: pg?.name, selection: [...sel], ...extra, how: "Use read_canvas, claim_area, edit_canvas and finish_area (Dada Page connector), then answer_page_request." };
  try {
    try { await liveCall("POST", "/requests", { text, context }); }
    catch (e) { if (e.status !== 403) throw e; await liveCall("PUT", "/consent", { capabilities: ["agent"] }); await liveCall("POST", "/requests", { text, context }); }
    toast(tr("Demande envoyée à vos agents"), false); loadAnswers(); return true;
  } catch (e) { toast(tr`Pas envoyée : ${e.message}`, false); return false; }
}
async function loadAnswers() {
  try {
    const { requests } = await liveCall("GET", "/requests");
    $("answers").innerHTML = requests.slice(-4).map((r) => `<div class="ans${r.status === "open" ? " wait" : ""}"><b>${esc(r.text.slice(0, 140))}</b><small>${esc(ago(r.created_at))}</small><p>${r.status === "open" ? tr("En attente d'un agent… (il la verra à sa prochaine vérification)") : `${esc(r.answered_by?.name || tr("Agent"))} : ${esc(r.answer)}`}</p></div>`).join("");
  } catch { /* no answers yet */ }
}
setInterval(() => { if (ask.classList.contains("open")) loadAnswers(); }, 5000);

/* ---------- toast ---------- */
let toastTimer;
function toast(text, undoable, fn) { const t = $("toast"); $("toastText").textContent = text; const u = $("toastUndo"); u.textContent = tr("Annuler|undo"); u.style.display = undoable && fn ? "" : "none"; u.onclick = () => { fn && fn(); t.classList.remove("show"); }; t.classList.add("show"); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove("show"), undoable ? 5000 : 2800); }

/* ---------- start ---------- */
paintIcons();
setTimeout(() => ($("hint").style.opacity = 0), 7000);
(async () => {
  try { await reload(); } catch (e) { toast(tr`Le canvas n'a pas pu s'ouvrir : ${e.message}`, false); return; }
  const want = decodeURIComponent(location.hash.slice(1));
  curPg = byId(want)?.type === "page" ? want : pages()[0]?.id;
  renderAll(); requestAnimationFrame(() => fit(null, false));
  $("folder").textContent = BOOT.folder ? BOOT.folder.name : BOOT.alone ? "" : tr("Hors projet");
})();
addEventListener("resize", () => applyView());
/* ---------- who else is here (here.js) ----------
   A spot is a point of the board (its own coordinates), so it is the same at any zoom. What someone
   has selected gets a frame in their colour. Agents show by their zone (claims, drawn above). */
var room = window.dadaHere ? window.dadaHere.join({
  ref: BOOT.id, kind: "board", slot: $("hereSlot"),
  anchor(cx, cy) {
    const r = stage.getBoundingClientRect();
    if (cx < r.left || cy < r.top || cx > r.right || cy > r.bottom || !curPg) return null;
    const w = toWorld(cx, cy);
    return { page: curPg, x: Math.round(w.x), y: Math.round(w.y) };
  },
  place(c) {
    if (!c.p || c.p.page !== curPg) return null;
    const r = stage.getBoundingClientRect();
    const x = r.left + view.x + c.p.x * view.z, y = r.top + view.y + c.p.y * view.z;
    return x < r.left - 20 || y < r.top - 20 || x > r.right || y > r.bottom ? null : { x, y };
  },
  box(c, p) {
    if (p.kind === "agent" || !c.s || c.s.page !== curPg) return null;
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
    for (const id of c.s.ids || []) {
      const d = DOM.get(id); if (!d) continue;
      const b = d.el.getBoundingClientRect();
      x1 = Math.min(x1, b.left); y1 = Math.min(y1, b.top); x2 = Math.max(x2, b.right); y2 = Math.max(y2, b.bottom);
    }
    return x1 === Infinity ? null : { x: x1 - 4, y: y1 - 4, w: x2 - x1 + 8, h: y2 - y1 + 8 };
  },
  follow(c) {
    const at = c.p || null;
    if (at && at.page !== curPg) goPage(at.page);
    if (at) animateView({ x: stage.clientWidth / 2 - at.x * view.z, y: stage.clientHeight / 2 - at.y * view.z, z: view.z });
  },
}) : null;
})();
