/* Dada Sheet in the browser. Plain script, no build step.
 * State comes from core (/id/api/sheet/:id); every change goes out as ops, others' changes arrive by
 * asking "what changed since N" every 1.5 s. See core/src/sheet.ts for the model. */
(() => {
"use strict";
const BOOT = JSON.parse(document.getElementById("boot").textContent);
const API = `/id/api/sheet/${encodeURIComponent(BOOT.id)}`;
const $ = (id) => document.getElementById(id);

/* ---------- icons (Pond, MIT, and a few of ours in the same line) ---------- */
const P = {
  back: '<path d="M 14.625 9 H 3.375"/><path d="M 7.875 4.5 L 4.25 8.125 A 1.25 1.25 0 0 0 4.25 9.875 L 7.875 13.5"/>',
  sheet: '<path d="M 4.625 3.375 L 13.375 3.375 A 2.25 2.25 0 0 1 15.625 5.625 L 15.625 12.375 A 2.25 2.25 0 0 1 13.375 14.625 L 4.625 14.625 A 2.25 2.25 0 0 1 2.375 12.375 L 2.375 5.625 A 2.25 2.25 0 0 1 4.625 3.375 Z"/><path d="M 2.375 6.875 H 15.625"/><path d="M 6.625 6.875 V 14.625"/><path d="M 2.375 10.75 H 15.625"/>',
  download: '<path d="M 9 2.75 V 11.25"/><path d="M 5.5 7.75 L 9 11.25 L 12.5 7.75"/><path d="M 3 14.75 H 15"/>',
  list: '<path d="M 2.375 4.5 A 1 1 0 1 0 4.375 4.5 A 1 1 0 1 0 2.375 4.5 Z" fill="currentColor" stroke="none"/><path d="M 6.625 4.5 H 15.625"/><path d="M 2.375 9 A 1 1 0 1 0 4.375 9 A 1 1 0 1 0 2.375 9 Z" fill="currentColor" stroke="none"/><path d="M 6.625 9 H 15.625"/><path d="M 2.375 13.5 A 1 1 0 1 0 4.375 13.5 A 1 1 0 1 0 2.375 13.5 Z" fill="currentColor" stroke="none"/><path d="M 6.625 13.5 H 15.625"/>',
  dots: '<g fill="currentColor" stroke="none"><path d="M 3 9 A 1.25 1.25 0 1 0 5.5 9 A 1.25 1.25 0 1 0 3 9 Z"/><path d="M 7.75 9 A 1.25 1.25 0 1 0 10.25 9 A 1.25 1.25 0 1 0 7.75 9 Z"/><path d="M 12.5 9 A 1.25 1.25 0 1 0 15 9 A 1.25 1.25 0 1 0 12.5 9 Z"/></g>',
  clock: '<path d="M 2.125 9 A 6.875 6.875 0 1 0 15.875 9 A 6.875 6.875 0 1 0 2.125 9 Z"/><path d="M 9 5.25 L 9 8.625 A 0.75 0.75 0 0 0 9.375 9.25 L 11.5 10.5"/>',
  cmt: '<path d="M 4.625 3 L 13.375 3 A 2.25 2.25 0 0 1 15.625 5.25 L 15.625 10.75 A 2.25 2.25 0 0 1 13.375 13 L 9 13 A 0.625 0.625 0 0 0 8.625 13.125 L 6.5 14.75 A 0.625 0.625 0 0 1 5.5 14.375 L 5.5 13 L 4 13 A 1.5 1.5 0 0 1 2.375 11.5 L 2.375 5.25 A 2.25 2.25 0 0 1 4.625 3 Z"/>',
  share: '<path d="M 9 10.75 V 2.375"/><path d="M 5.5 5.875 L 8.125 3.25 A 1.25 1.25 0 0 1 9.875 3.25 L 12.5 5.875"/><path d="M 2.375 11.25 L 2.375 13.375 A 2.25 2.25 0 0 0 4.625 15.625 L 13.375 15.625 A 2.25 2.25 0 0 0 15.625 13.375 L 15.625 11.25"/>',
  plus: '<path d="M 9 4.375 V 13.625 M 4.375 9 H 13.625"/>',
  x: '<path d="M 4.75 4.75 L 13.25 13.25 M 13.25 4.75 L 4.75 13.25"/>',
  moon: '<path d="M 9 2.125 A 6.875 6.875 0 1 0 15.875 9 A 5.25 5.25 0 0 1 9 2.125 Z"/>',
  filter: '<path d="M 3 5 H 15"/><path d="M 5.5 9 H 12.5"/><path d="M 7.5 13 H 10.5"/>',
  sort: '<path d="M 5.5 3.5 V 14.5"/><path d="M 3 12 L 5.5 14.5 L 8 12"/><path d="M 12.5 14.5 V 3.5"/><path d="M 10 6 L 12.5 3.5 L 15 6"/>',
  group: '<rect x="2.75" y="3" width="12.5" height="4.5" rx="1.25"/><rect x="2.75" y="10.5" width="12.5" height="4.5" rx="1.25"/>',
  tag: '<path d="M 2.75 6.25 L 6.25 2.75 H 14.25 A 1 1 0 0 1 15.25 3.75 V 11.75 L 11.75 15.25 A 1 1 0 0 1 10.35 15.25 L 2.75 7.65 A 1 1 0 0 1 2.75 6.25 Z" transform="translate(18 0) scale(-1 1)"/><circle cx="6.5" cy="6.5" r="1.1" fill="currentColor" stroke="none"/>',
  at: '<circle cx="9" cy="9" r="2.6"/><path d="M 11.6 9 V 10.2 A 1.9 1.9 0 0 0 15.4 10.2 V 9 A 6.4 6.4 0 1 0 12.4 14.4"/>',
  row: '<rect x="2.75" y="3" width="12.5" height="12" rx="2"/><path d="M 2.75 9 H 15.25"/><path d="M 9 11 V 14 M 7.5 12.5 H 10.5"/>',
  col: '<rect x="3" y="2.75" width="12" height="12.5" rx="2"/><path d="M 9 2.75 V 15.25"/><path d="M 12 7.5 V 10.5 M 10.5 9 H 13.5"/>',
  upload: '<path d="M 9 11.5 V 3"/><path d="M 5.75 6.25 L 9 3 L 12.25 6.25"/><path d="M 3 11.5 V 13.5 A 1.5 1.5 0 0 0 4.5 15 H 13.5 A 1.5 1.5 0 0 0 15 13.5 V 11.5"/>',
  text: '<path d="M 4 4.5 H 14"/><path d="M 9 4.5 V 14"/>',
  number: '<path d="M 7 3 L 5.5 15"/><path d="M 12.5 3 L 11 15"/><path d="M 3.5 7 H 15"/><path d="M 3 11 H 14.5"/>',
  status: '<circle cx="9" cy="9" r="6.25"/><path d="M 9 2.75 A 6.25 6.25 0 0 1 9 15.25 Z" fill="currentColor" stroke="none"/>',
  tags: '<path d="M 2.75 6.25 L 6.25 2.75 H 14.25 A 1 1 0 0 1 15.25 3.75 V 11.75 L 11.75 15.25 A 1 1 0 0 1 10.35 15.25 L 2.75 7.65 A 1 1 0 0 1 2.75 6.25 Z" transform="translate(18 0) scale(-1 1)"/><circle cx="6.5" cy="6.5" r="1.1" fill="currentColor" stroke="none"/>',
  people: '<circle cx="9" cy="6" r="2.75"/><path d="M 3.5 15 C 4.2 12.2 6.3 10.75 9 10.75 S 13.8 12.2 14.5 15"/>',
  date: '<rect x="2.75" y="3.75" width="12.5" height="11.5" rx="2"/><path d="M 2.75 7.5 H 15.25"/><path d="M 6 2.25 V 5"/><path d="M 12 2.25 V 5"/>',
  link: '<path d="M 7.75 10.25 A 2.75 2.75 0 0 0 11.6 10.25 L 13.9 8 A 2.75 2.75 0 0 0 10 4.1 L 9.25 4.85"/><path d="M 10.25 7.75 A 2.75 2.75 0 0 0 6.4 7.75 L 4.1 10 A 2.75 2.75 0 0 0 8 13.9 L 8.75 13.15"/>',
  check: '<rect x="2.75" y="2.75" width="12.5" height="12.5" rx="2.5"/><path d="M 6 9.25 L 8 11.25 L 12 6.75"/>',
  table: '<rect x="2.75" y="3" width="12.5" height="12" rx="2"/><path d="M 2.75 7 H 15.25 M 2.75 11 H 15.25 M 7 7 V 15"/>',
  kanban: '<rect x="2.75" y="3" width="3.5" height="12" rx="1"/><rect x="7.25" y="3" width="3.5" height="8" rx="1"/><rect x="11.75" y="3" width="3.5" height="10" rx="1"/>',
  timeline: '<path d="M 3 5 H 10"/><path d="M 6 9 H 14.5"/><path d="M 4.5 13 H 10.5"/>',
  doc: '<path d="M 5.625 2.375 L 12.375 2.375 A 2.25 2.25 0 0 1 14.625 4.625 L 14.625 13.375 A 2.25 2.25 0 0 1 12.375 15.625 L 5.625 15.625 A 2.25 2.25 0 0 1 3.375 13.375 L 3.375 4.625 A 2.25 2.25 0 0 1 5.625 2.375 Z"/><path d="M 6.375 6.25 H 11.625"/><path d="M 6.375 9 H 11.625"/><path d="M 6.375 11.75 H 9.625"/>',
  deck: '<path d="M 4.625 2.375 L 13.375 2.375 A 2.25 2.25 0 0 1 15.625 4.625 L 15.625 9.625 A 2.25 2.25 0 0 1 13.375 11.875 L 4.625 11.875 A 2.25 2.25 0 0 1 2.375 9.625 L 2.375 4.625 A 2.25 2.25 0 0 1 4.625 2.375 Z"/><path d="M 9 11.875 V 15.625"/><path d="M 6.25 15.625 H 11.75"/>',
  web: '<circle cx="9" cy="9" r="6.25"/><path d="M 2.75 9 H 15.25"/><path d="M 9 2.75 C 11.3 5 11.3 13 9 15.25 C 6.7 13 6.7 5 9 2.75 Z"/>',
  board: '<path d="M 4.625 2.375 L 13.375 2.375 A 2.25 2.25 0 0 1 15.625 4.625 L 15.625 13.375 A 2.25 2.25 0 0 1 13.375 15.625 L 4.625 15.625 A 2.25 2.25 0 0 1 2.375 13.375 L 2.375 4.625 A 2.25 2.25 0 0 1 4.625 2.375 Z"/><path d="M 6 6 L 10.75 6 A 1.25 1.25 0 0 1 12 7.25 L 12 12"/>',
  workflow: '<rect x="2.4" y="2.9" width="4.2" height="4.2" rx="1.3"/><rect x="2.4" y="10.9" width="4.2" height="4.2" rx="1.3"/><rect x="11.4" y="6.9" width="4.2" height="4.2" rx="1.3"/><path d="M6.6 5H8a1.4 1.4 0 0 1 1.4 1.4v1.2A1.4 1.4 0 0 0 10.8 9h.6M6.6 13H8a1.4 1.4 0 0 0 1.4-1.4v-1.2A1.4 1.4 0 0 1 10.8 9"/>',
  eyeoff: '<path d="M 3 3 L 15 15"/><path d="M 7.4 7.5 A 2.2 2.2 0 0 0 10.5 10.6"/><path d="M 5.2 5.4 C 3.9 6.3 3 7.6 2.5 9 C 3.6 11.9 6 13.75 9 13.75 C 10.3 13.75 11.5 13.4 12.5 12.8"/><path d="M 8 4.3 C 8.3 4.27 8.65 4.25 9 4.25 C 12 4.25 14.4 6.1 15.5 9 C 15.2 9.8 14.8 10.5 14.3 11.1"/>',
  trash: '<path d="M 3.5 5 H 14.5"/><path d="M 7 5 V 3.5 H 11 V 5"/><path d="M 5 5 L 5.75 14.5 A 1 1 0 0 0 6.75 15.5 H 11.25 A 1 1 0 0 0 12.25 14.5 L 13 5"/>',
  pen: '<path d="M 4.125 14.5 L 6.75 13.625 A 0.625 0.625 0 0 0 7 13.5 L 14.125 6.375 A 1.25 1.25 0 0 0 14.125 4.625 L 13.375 3.875 A 1.25 1.25 0 0 0 11.625 3.875 L 4.5 11 A 0.625 0.625 0 0 0 4.375 11.25 L 3.5 13.875 A 0.5 0.5 0 0 0 4.125 14.5 Z"/>',
  below: '<path d="M 3 4 H 15"/><path d="M 9 7.5 V 14.5"/><path d="M 5.5 11 H 12.5"/>',
};
const svg = (n) => `<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round">${P[n] || ""}</svg>`;
const ic = (n, cls = "") => `<i data-i="${n}" class="${cls}">${svg(n)}</i>`;
function paintIcons(root = document) { root.querySelectorAll("i[data-i]").forEach((i) => { if (!i.innerHTML.trim()) i.innerHTML = svg(i.dataset.i); }); }

/* ---------- helpers ---------- */
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const norm = (s) => String(s ?? "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
const initials = (name) => String(name || "?").split(/[\s·@.]+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("") || "?";
const HUES = ["#0f766e", "#c2410c", "#7357d6", "#2e6fd8", "#b07d12", "#be185d", "#2f8a5b", "#475569"];
const hue = (s) => HUES[[...String(s)].reduce((a, c) => a + c.charCodeAt(0), 0) % HUES.length];
const COLORS = ["gray", "brown", "orange", "yellow", "green", "blue", "purple", "pink", "red"];
const COLOR_FR = { gray: tr("Gris"), brown: tr("Brun"), orange: "Orange", yellow: tr("Jaune"), green: tr("Vert"), blue: tr("Bleu"), purple: tr("Violet"), pink: tr("Rose"), red: tr("Rouge") };
const KIND_FR = { text: tr("Texte"), number: tr("Nombre"), status: tr("Statut"), tags: tr("Étiquettes"), people: tr("Personnes"), date: tr("Date"), link: tr("Lien Dada"), check: tr("Case à cocher") };
const KIND_HELP = { text: tr("Un nom, une note"), number: tr("Un montant, une durée"), status: tr("À faire, En cours, Fait…"), tags: tr("Une liste d'équipe"), people: tr("Équipe, agents, contacts"), date: tr("Un jour"), link: tr("Un Doc, un Deck, une page…"), check: tr("Oui ou non") };
const LAYOUT_FR = { table: tr("Tableau"), kanban: "Kanban", timeline: tr("Frise") };
const BRICK = { write: ["doc", "Doc"], deck: ["deck", "Deck"], page: ["web", "Web"], board: ["board", "Canvas"], workflow: ["workflow", "Workflow"], sheet: ["sheet", "Sheet"] };
const MOIS = Array.from({ length: 12 }, (_, i) => new Date(2024, i, 1).toLocaleDateString(LOCALE, { month: "short" }));
const fmtDate = (d) => { if (!d) return ""; const x = new Date(`${d}T00:00:00`); return `${x.getDate()} ${MOIS[x.getMonth()]}${x.getFullYear() !== new Date().getFullYear() ? ` ${x.getFullYear()}` : ""}`; };
const iso = (x) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`;
const addDays = (d, n) => { const x = new Date(`${d}T00:00:00`); x.setDate(x.getDate() + n); return iso(x); };
const dayDiff = (a, b) => Math.round((new Date(`${b}T00:00:00`) - new Date(`${a}T00:00:00`)) / 864e5);
const TODAY = iso(new Date());
function ago(t) {
  const s = (Date.now() - Date.parse(t)) / 1000;
  if (s < 50) return tr("à l'instant");
  if (s < 3600) return tr`il y a ${Math.round(s / 60)} min`;
  if (s < 86400) return tr`il y a ${Math.round(s / 3600)} h`;
  return new Date(t).toLocaleDateString(LOCALE, { day: "numeric", month: "short" });
}
let uidN = 0;
const uid = (p) => `${p}${Date.now().toString(36)}${(uidN++).toString(36)}${Math.random().toString(36).slice(2, 5)}`;
const colName = (i) => { let s = ""; i += 1; while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };

/* ---------- state ---------- */
const ITEMS = new Map();
const LISTS = new Map();
const TAGS = new Map();
let PEOPLE = [];
const LINKS = {};
let seq = 0, tagsSeq = 0, title = BOOT.title, curView = null, sel = null, editing = null, lastBy = null;
const glowRows = new Set();

const byOrder = (a, b) => (Number(a.order) || 0) - (Number(b.order) || 0) || String(a.id).localeCompare(String(b.id));
const allCols = () => [...ITEMS.values()].filter((x) => x.type === "column").sort(byOrder);
const allRows = () => [...ITEMS.values()].filter((x) => x.type === "row").sort(byOrder);
const views = () => [...ITEMS.values()].filter((x) => x.type === "view").sort(byOrder);
const comments = () => [...ITEMS.values()].filter((x) => x.type === "comment");
const view = () => ITEMS.get(curView) || views()[0] || { id: "_", layout: "table", name: tr("Tableau") };
const cols = () => { const h = new Set(view().hidden || []); return allCols().filter((c) => !h.has(c.id)); };
const firstText = () => allCols().find((c) => c.kind === "text") || allCols()[0];
const cellOf = (row, col) => (row.cells || {})[col.id];
const person = (ref) => PEOPLE.find((p) => p.ref === ref);
const tagsOfList = (lid) => [...TAGS.values()].filter((t) => t.list_id === lid).sort((a, b) => (a.order || 0) - (b.order || 0));
const isChip = (c) => c && ["status", "tags", "people"].includes(c.kind);
const rowName = (r) => { const f = firstText(); const v = f ? cellOf(r, f) : ""; return typeof v === "string" ? v : ""; };

/* ---------- server ---------- */
const syncDot = $("sync");
let inflight = 0;
async function call(method, path, body, base = API) {
  const res = await fetch(`${base}${path}`, { method, headers: body !== undefined ? { "content-type": "application/json" } : {}, body: body !== undefined ? JSON.stringify(body) : undefined, credentials: "same-origin" });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) { location.href = `/id/login?next=${encodeURIComponent(location.pathname)}`; throw new Error("signed out"); }
  if (!res.ok) throw Object.assign(new Error(data.error || tr`Erreur ${res.status}`), { status: res.status });
  return data;
}
function absorbItems(items, fromPoll) {
  for (const n of items) {
    if (n.seq > seq) seq = n.seq;
    if (n.deleted) ITEMS.delete(n.id);
    else {
      ITEMS.set(n.id, n);
      if (fromPoll && n.type === "row" && n.updated_by && n.updated_by.id !== BOOT.me.id) glowRows.add(n.id);
      if (fromPoll && n.type === "row" && n.updated_by?.agent) glowRows.add(n.id);
    }
    if (n.updated_by && (!lastBy || n.updated_at >= lastBy.at)) lastBy = { name: n.updated_by.agent || n.updated_by.name, at: n.updated_at };
  }
}
function absorbTags(out) {
  for (const l of out.lists || []) l.deleted ? LISTS.delete(l.id) : LISTS.set(l.id, l);
  for (const t of out.tags || []) t.deleted ? TAGS.delete(t.id) : TAGS.set(t.id, t);
  if (out.people) PEOPLE = out.people;
  if (out.links) Object.assign(LINKS, out.links);
  if (out.tags_seq) tagsSeq = Math.max(tagsSeq, out.tags_seq);
}
function localApply(op) {
  if (op.op === "put") ITEMS.set(op.item.id, { ...op.item });
  else if (op.op === "patch") { const x = ITEMS.get(op.id); if (x) { const n = { ...x }; for (const [k, v] of Object.entries(op.set)) v === null ? delete n[k] : (n[k] = v); ITEMS.set(op.id, n); } }
  else if (op.op === "cell") { const r = ITEMS.get(op.row); if (r) { const cells = { ...(r.cells || {}) }; const v = op.value; v === null || v === undefined || v === "" || (Array.isArray(v) && !v.length) ? delete cells[op.col] : (cells[op.col] = v); ITEMS.set(r.id, { ...r, cells }); } }
  else if (op.op === "del") ITEMS.delete(op.id);
}
/* What this person may do here. The server checks it again. */
const mayEdit = BOOT.can === "edit";
const isTalk = (op) => (op.op === "put" ? op.item.type === "comment" : op.op === "patch" && ITEMS.get(op.id)?.type === "comment");
const hide = (...ids) => ids.forEach((id) => { $(id).hidden = true; $(id).style.display = "none"; });
if (!mayEdit) { document.body.classList.add("fixed"); hide("insChip", "insRow", "insCol", "importBtn", "addView"); $("title").removeAttribute("contenteditable"); }
if (BOOT.can === "view") hide("cmtCell");
if (BOOT.alone) hide("back", "folder", "listsBtn", "askBtn");
/** Shows a change at once, then sends it. On error, reload what the server has. */
async function send(ops, undo) {
  if (!ops.length) return;
  if (!mayEdit && !(BOOT.can === "comment" && ops.every(isTalk))) { toast(BOOT.can === "comment" ? tr("Tu peux commenter ce Sheet, pas le modifier.") : tr("Tu peux lire ce Sheet, pas le modifier.")); render(); return; }
  ops.forEach(localApply);
  render();
  inflight++;
  try {
    const out = await call("POST", "/ops", { ops });
    absorbItems(out.items);
    if (out.sheet) seq = Math.max(seq, out.sheet.seq);
    lastBy = { name: BOOT.me.name, at: new Date().toISOString() };
    syncDot.className = "sync"; delete syncDot.dataset.tip;
    paintWhen();
    if (undo) toast(undo.text, undo.ops);
  } catch (e) {
    syncDot.className = "sync err"; syncDot.dataset.tip = tr`Pas enregistré : ${e.message}`;
    toast(tr`Pas enregistré : ${e.message}`);
    await reload();
  } finally { inflight--; }
}
async function reload() {
  const out = await call("GET", "");
  ITEMS.clear(); LISTS.clear(); TAGS.clear(); seq = 0;
  absorbItems(out.items); absorbTags(out);
  seq = out.sheet.seq; title = out.sheet.title;
  if (!ITEMS.has(curView)) curView = (views().find((v) => v.id === location.hash.slice(3)) || views()[0])?.id ?? null;
  paintTitle(); render();
}
let polling = false;
async function poll() {
  if (polling || inflight || drag || document.hidden) return;
  polling = true;
  try {
    const out = await call("GET", `/changes?since=${seq}&tags_since=${tagsSeq}`);
    if (out.sheet.title !== title && document.activeElement !== $("title")) { title = out.sheet.title; paintTitle(); }
    const items = out.items.filter((n) => !(editing && n.id === editing.row));
    const changed = items.length || (out.lists || []).length || (out.tags || []).length;
    absorbItems(items, true); absorbTags(out);
    seq = Math.max(seq, out.sheet.seq);
    if (changed) { if (!ITEMS.has(curView)) curView = views()[0]?.id ?? null; render(); if (bubbleFor) openBubble(bubbleFor.row, bubbleFor.col, true); if ($("panel").classList.contains("open")) renderPanel(); }
  } catch { /* next time */ } finally { polling = false; }
}
setInterval(poll, 1500);

/* ---------- toast ---------- */
let toastT;
function toast(text, undoOps) {
  $("toastText").textContent = text;
  $("toastUndo").textContent = tr("Annuler|undo");
  $("toastUndo").style.display = undoOps ? "" : "none";
  $("toastUndo").onclick = () => { $("toast").classList.remove("on"); send(undoOps); };
  $("toast").classList.add("on");
  clearTimeout(toastT); toastT = setTimeout(() => $("toast").classList.remove("on"), undoOps ? 5000 : 2200);
}

/* ---------- header ---------- */
function paintTitle() {
  if (document.activeElement !== $("title")) $("title").textContent = title;
  $("crumbTitle").textContent = title || tr("Sans titre");
  document.title = `${title || tr("Sans titre")} · Sheet`;
}
function paintWhen() { $("when").textContent = lastBy ? tr`Modifié ${ago(lastBy.at)} par ${lastBy.name}` : ""; }
setInterval(paintWhen, 30000);
$("title").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); $("title").blur(); } if (e.key === "Escape") { $("title").textContent = title; $("title").blur(); } e.stopPropagation(); });
$("title").addEventListener("blur", async () => {
  const t = $("title").textContent.replace(/\s+/g, " ").trim();
  if (!t || t === title) { paintTitle(); return; }
  title = t; paintTitle();
  try { await call("PATCH", "", { title: t }); } catch (e) { toast(e.message); }
});
$("back").href = BOOT.back;
$("folder").textContent = BOOT.folder ? BOOT.folder.name : "";
$("shareBtn").onclick = async () => {
  if (await window.dadaShare?.open({ kind: "sheet", ref: BOOT.id, anchor: $("shareBtn") })) return;
  const url = BOOT.item_id ? `${location.origin}/id/library/go/${BOOT.item_id}` : location.href;
  try { await navigator.clipboard.writeText(url); toast(tr("Lien copié : l'équipe l'ouvre avec ses accès")); } catch { toast(url); }
};
const savedTheme = localStorage.getItem("dada-theme");
if (savedTheme) document.documentElement.dataset.theme = savedTheme;
$("themeBtn").onclick = () => {
  const r = document.documentElement;
  const dark = r.dataset.theme === "dark" || (!r.dataset.theme && matchMedia("(prefers-color-scheme: dark)").matches);
  r.dataset.theme = dark ? "light" : "dark";
  localStorage.setItem("dada-theme", r.dataset.theme);
};

/* ---------- chips ---------- */
function avatar(p, size) {
  const s = size ? `width:${size}px;height:${size}px;font-size:${Math.round(size * 0.42)}px;` : "";
  if (!p) return `<span class="av contact" style="${s}">?</span>`;
  const ini = (size || 0) >= 30 ? initials(p.name) : initials(p.name).slice(0, 1);
  if (p.kind === "agent") return `<span class="av agent" style="${s}">${esc(ini)}</span>`;
  if (p.kind === "contact") return `<span class="av contact" style="${s}">${esc(ini)}</span>`;
  return `<span class="av" style="${s}background:${hue(p.ref)}">${esc(ini)}</span>`;
}
function chip(col, v) {
  if (col.kind === "people") { const p = person(v); return `<span class="chip person" data-person="${esc(v)}">${avatar(p)}${esc(p ? p.name.split(" ")[0] : tr("Inconnu"))}</span>`; }
  if (col.kind === "link") { const l = LINKS[v]; const b = BRICK[l?.kind] || BRICK.page; return `<a class="chip link" href="${esc(l?.url || `/id/library/go/${v}`)}" target="_top" title="${esc(l?.title || "")}">${ic(b[0], `k-${l?.kind || "page"}`)}${esc(l?.title || tr("Élément"))}</a>`; }
  const t = TAGS.get(v);
  if (!t) return "";
  return `<span class="chip c-${esc(t.color)}${col.kind === "status" ? " status" : ""}">${esc(t.name)}</span>`;
}
function cellHTML(col, row) {
  const v = cellOf(row, col);
  if (v === undefined || v === null || v === "") return col.kind === "check" ? `<span class="check"></span>` : "";
  switch (col.kind) {
    case "text": return esc(v);
    case "number": return esc(Number(v).toLocaleString(LOCALE, { maximumFractionDigits: 6 }));
    case "date": return `<span class="chip date">${esc(fmtDate(v))}</span>`;
    case "check": return `<span class="check${v ? " on" : ""}">${v ? '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m4 8 2.5 2.5L12 5"/></svg>' : ""}</span>`;
    default: return `<span class="cells">${(Array.isArray(v) ? v : [v]).map((x) => chip(col, x)).join("")}</span>`;
  }
}
function valueLabel(col, v) {
  if (col.kind === "people") return person(v)?.name ?? "?";
  if (col.kind === "link") return LINKS[v]?.title ?? "?";
  if (col.kind === "check") return v ? tr("Coché") : tr("Pas coché");
  return TAGS.get(v)?.name ?? "?";
}

/* ---------- rows as a view sees them ---------- */
function sortValue(col, row) {
  const v = cellOf(row, col);
  if (v === undefined || v === null) return null;
  if (col.kind === "number") return Number(v);
  if (col.kind === "check") return v ? 1 : 0;
  if (col.kind === "status" || col.kind === "tags") { const t = TAGS.get(v[0]); return t ? (col.kind === "status" ? t.order : norm(t.name)) : null; }
  if (col.kind === "people") return norm(person(v[0])?.name);
  if (col.kind === "link") return norm(LINKS[v[0]]?.title);
  return norm(v);
}
function visibleRows() {
  const v = view();
  let rows = allRows();
  if (v.filter) {
    const col = ITEMS.get(v.filter.col);
    if (col) rows = rows.filter((r) => { const x = cellOf(r, col); return col.kind === "check" ? !!x === !!v.filter.value : Array.isArray(x) && x.includes(v.filter.value); });
  }
  const sc = v.sort && ITEMS.get(v.sort);
  if (sc) {
    rows = rows.slice().sort((a, b) => {
      const x = sortValue(sc, a), y = sortValue(sc, b);
      if (x === y) return 0; if (x === null) return 1; if (y === null) return -1;
      return (x < y ? -1 : 1) * (v.desc ? -1 : 1);
    });
  }
  return rows;
}
/** Groups for a chip column: one per value of its list (or person in use), then "Sans valeur". */
function groupsFor(colId, rows, keepEmpty) {
  const col = ITEMS.get(colId);
  if (!col) return [{ key: null, col: null, rows }];
  let keys;
  if (col.kind === "people") keys = [...new Set(rows.flatMap((r) => cellOf(r, col) || []))].sort((a, b) => norm(person(a)?.name).localeCompare(norm(person(b)?.name)));
  else if (col.kind === "check") keys = [true, false];
  else keys = tagsOfList(col.list).map((t) => t.id);
  const out = keys.map((k) => ({ key: k, col, rows: rows.filter((r) => { const x = cellOf(r, col); return col.kind === "check" ? !!x === k : Array.isArray(x) && x.includes(k); }) }));
  if (col.kind !== "check") {
    const none = rows.filter((r) => !(cellOf(r, col) || []).length);
    if (none.length || keepEmpty) out.push({ key: null, col, rows: none });
  }
  return keepEmpty ? out : out.filter((g) => g.rows.length);
}
const groupHead = (g) => (g.key === null ? tr('<span class="muted">Sans valeur</span>') : g.col.kind === "check" ? `<span class="chip soft">${g.key ? tr("Coché") : tr("Pas coché")}</span>` : chip(g.col, g.key));

/* ---------- table ---------- */
function renderTable() {
  const cs = cols(), rs = visibleRows(), v = view();
  let h = '<table class="grid"><thead><tr><th class="n"></th>';
  cs.forEach((c, i) => {
    const arr = v.sort === c.id ? `<span class="arr">${v.desc ? "↓" : "↑"}</span>` : "";
    h += `<th data-col="${esc(c.id)}" style="${c.width ? `width:${c.width}px;min-width:${c.width}px;max-width:${c.width}px` : i === 0 ? "min-width:220px" : "min-width:120px"}"><div class="h">${ic(c.kind)}<span>${esc(c.name)}</span>${arr}</div><span class="rz" data-rz="${esc(c.id)}"></span></th>`;
  });
  h += tr('<th class="addcol" id="addCol" title="Ajouter une colonne">+</th></tr></thead><tbody>');
  const open = new Set(comments().filter((m) => !m.resolved).map((m) => `${m.row}|${m.col || ""}`));
  const rowHTML = (r, i) => {
    let s = tr`<tr data-row="${esc(r.id)}" class="${glowRows.has(r.id) ? "glow" : ""}"><td class="n" data-rowmenu="${esc(r.id)}" title="Options de la ligne">${i + 1}</td>`;
    cs.forEach((c, ci) => {
      const isSel = sel && sel.r === r.id && sel.c === c.id;
      const dot = open.has(`${r.id}|${c.id}`) || (ci === 0 && open.has(`${r.id}|`)) ? tr('<span class="dot" title="Commentaire"></span>') : "";
      s += `<td class="c${ci === 0 ? " first" : ""}${c.kind === "number" ? " num" : ""}${isSel ? " sel" : ""}" data-c="${esc(c.id)}">${cellHTML(c, r)}${dot}</td>`;
    });
    return `${s}<td></td></tr>`;
  };
  let i = 0;
  if (v.group && ITEMS.get(v.group)) {
    for (const g of groupsFor(v.group, rs)) {
      h += `<tr class="group"><td class="n"></td><td colspan="${cs.length + 1}">${groupHead(g)}<span class="cnt">${g.rows.length}</span></td></tr>`;
      g.rows.forEach((r) => (h += rowHTML(r, i++)));
    }
  } else rs.forEach((r) => (h += rowHTML(r, i++)));
  h += tr`<tr class="addrow"><td class="n">+</td><td colspan="${cs.length + 1}" id="addRow">Nouvelle ligne</td></tr></tbody></table>`;
  $("view").innerHTML = h;
  paintCellbar();
}
function paintCellbar() {
  const row = sel && ITEMS.get(sel.r), col = sel && ITEMS.get(sel.c);
  if (!row || !col) { $("cref").textContent = ""; $("cval").innerHTML = !mayEdit ? "" : tr('<span class="muted">Cliquez une cellule. Tapez @ pour une personne, une étiquette, une date ou un lien vers un Doc, un Deck, une page.</span>'); return; }
  const ri = visibleRows().indexOf(row), ci = cols().indexOf(col);
  $("cref").textContent = `${ci >= 0 ? colName(ci) : ""}${ri + 1}`;
  const html = cellHTML(col, row);
  $("cval").innerHTML = html && col.kind !== "check" ? html : col.kind === "check" ? html : `<span class="muted">Vide · ${isChip(col) || col.kind === "link" || col.kind === "date" ? tr("Entrée ou @ pour choisir") : tr("tapez pour écrire")}</span>`;
}

/* ---------- kanban ---------- */
function renderKanban() {
  const v = view(), gc = ITEMS.get(v.group);
  if (!gc || !(isChip(gc) || gc.kind === "check")) { $("view").innerHTML = emptyView(tr("Choisissez les colonnes du Kanban"), tr("Une colonne par valeur d'un Statut, d'une Étiquette ou d'une Personne. Bouton « Colonnes » en haut à droite.")); return; }
  const ft = firstText();
  let h = '<div class="kanban">';
  for (const G of groupsFor(gc.id, visibleRows(), true)) {
    h += `<div class="col" data-key="${G.key === null ? "" : esc(String(G.key))}"><h3>${groupHead(G)}<span class="cnt">${G.rows.length}</span></h3>`;
    for (const r of G.rows) {
      const parts = { chips: [], people: "", date: "" };
      for (const c of allCols()) {
        if (c.id === gc.id || c === ft) continue;
        const x = cellOf(r, c);
        if (x === undefined || x === null || x === "") continue;
        if (c.kind === "people") parts.people = (x || []).map((ref) => avatar(person(ref))).join("");
        else if ((c.kind === "status" || c.kind === "tags") && parts.chips.length < 4) parts.chips.push(...x.slice(0, 3).map((id) => chip(c, id)));
        else if (c.kind === "date" && !parts.date) parts.date = fmtDate(x);
      }
      const end = v.end && cellOf(r, ITEMS.get(v.end) || {});
      h += `<div class="card${glowRows.has(r.id) ? " glow" : ""}" draggable="true" data-row="${esc(r.id)}"><div class="t">${esc(rowName(r))}</div><div class="r">${parts.chips.join("")}</div><div class="r"><span class="ppl">${parts.people}</span>${parts.date ? `<span class="dt">${esc(parts.date)}${end && end !== parts.date ? "" : ""}</span>` : ""}</div></div>`;
    }
    h += `<button class="add" data-add="${G.key === null ? "" : esc(String(G.key))}">${tr("+ Nouvelle carte")}</button></div>`;
  }
  $("view").innerHTML = `${h}</div>`;
  document.querySelectorAll(".card").forEach((c) => {
    c.addEventListener("dragstart", (e) => { c.classList.add("drag"); e.dataTransfer.setData("text/plain", c.dataset.row); });
    c.addEventListener("dragend", () => c.classList.remove("drag"));
  });
  document.querySelectorAll(".col").forEach((col) => {
    col.addEventListener("dragover", (e) => { e.preventDefault(); col.classList.add("over"); });
    col.addEventListener("dragleave", () => col.classList.remove("over"));
    col.addEventListener("drop", (e) => {
      e.preventDefault(); col.classList.remove("over");
      const r = ITEMS.get(e.dataTransfer.getData("text/plain")); if (!r) return;
      moveCard(r, gc, col.dataset.key, e.dataTransfer.getData("text/from"));
    });
  });
}
function moveCard(r, gc, key, _from) {
  const before = cellOf(r, gc);
  let next;
  if (gc.kind === "check") next = key === "true";
  else if (!key) next = null;
  else if (gc.kind === "people") next = [...new Set([...(before || []).filter((x) => x !== kanbanFrom(r, gc)), key])];
  else if (gc.kind === "tags") next = [...new Set([...(before || []).filter((x) => x !== kanbanFrom(r, gc)), key])];
  else next = [key];
  if (JSON.stringify(before ?? null) === JSON.stringify(next ?? null)) return;
  send([{ op: "cell", row: r.id, col: gc.id, value: next }], { text: tr`« ${rowName(r) || tr("Carte")} » déplacée`, ops: [{ op: "cell", row: r.id, col: gc.id, value: before ?? null }] });
}
/** For multi-value columns, the value of the lane the card was dragged out of. */
let dragFromKey = null;
const kanbanFrom = () => dragFromKey;
document.addEventListener("dragstart", (e) => { const col = e.target.closest?.(".col"); dragFromKey = col ? col.dataset.key || null : null; });

/* ---------- timeline ---------- */
const DW = 30;
let drag = null;
function renderTimeline() {
  const v = view(), sc = ITEMS.get(v.start), ec = ITEMS.get(v.end) || sc;
  if (!sc || sc.kind !== "date") { $("view").innerHTML = emptyView(tr("Choisissez les dates de la Frise"), tr("La Frise a besoin d'une colonne Date de début (et de fin). Bouton « Lignes » en haut à droite, ou ajoutez une colonne Date.")); return; }
  const rs = visibleRows().filter((r) => cellOf(r, sc));
  const undated = visibleRows().length - rs.length;
  const starts = rs.map((r) => cellOf(r, sc)), ends = rs.map((r) => cellOf(r, ec) || cellOf(r, sc));
  let t0 = starts.length ? starts.reduce((a, b) => (a < b ? a : b)) : TODAY;
  let t1 = ends.length ? ends.reduce((a, b) => (a > b ? a : b)) : addDays(TODAY, 28);
  if (TODAY < t0 && dayDiff(TODAY, t0) < 14) t0 = TODAY;
  t0 = addDays(t0, -((new Date(`${t0}T00:00:00`).getDay() + 6) % 7)); // start on a Monday
  const nDays = Math.max(35, dayDiff(t0, t1) + 15);
  let days = "", weeks = "";
  for (let i = 0; i < nDays; i++) {
    const d = addDays(t0, i), x = new Date(`${d}T00:00:00`), we = x.getDay() === 0 || x.getDay() === 6;
    days += `<div class="${we ? "we" : ""}${d === TODAY ? " today" : ""}" style="width:${DW}px">${d === TODAY ? `<b>${x.getDate()}</b>` : x.getDate()}</div>`;
    if (x.getDay() === 1) weeks += tr`<div style="width:${DW * 7}px">Semaine du ${esc(fmtDate(d))}</div>`;
  }
  let bg = "";
  for (let i = 0; i < nDays; i++) { const x = new Date(`${addDays(t0, i)}T00:00:00`); if (x.getDay() === 0 || x.getDay() === 6) bg += `<div class="we" style="left:${i * DW}px;width:${DW}px"></div>`; }
  const todayX = dayDiff(t0, TODAY);
  if (todayX >= 0 && todayX < nDays) bg += `<div class="now" style="left:${todayX * DW + DW / 2}px"></div>`;
  const W = nDays * DW;
  const gc = ITEMS.get(v.group);
  const colorCol = allCols().find((c) => c.kind === "status") || allCols().find((c) => c.kind === "tags");
  const bar = (r) => {
    const s = cellOf(r, sc), e = cellOf(r, ec) || s, x = dayDiff(t0, s) * DW + 2, w = Math.max(1, dayDiff(s, e < s ? s : e) + 1) * DW - 4;
    const tagId = colorCol && (cellOf(r, colorCol) || [])[0], color = TAGS.get(tagId)?.color || "gray";
    const done = colorCol?.kind === "status" && TAGS.get(tagId)?.color === "green";
    const label = `${done ? "✓ " : ""}${esc(rowName(r) || tr("Sans nom"))}`, short = w < (rowName(r).length || 8) * 7 + 20;
    return `<div class="tbar c-${esc(color)}" data-row="${esc(r.id)}" style="left:${x}px;width:${w}px" title="${esc(rowName(r))} · ${esc(fmtDate(s))} → ${esc(fmtDate(e))}">${short ? "" : label}<span class="grip"></span></div>${short ? `<span class="tlabel" style="left:${x + w + 6}px">${label}</span>` : ""}`;
  };
  let h = `<div class="tl"><div class="lh">${esc(gc ? `${gc.name} · ` : "")}${esc(firstText()?.name || "")}</div><div class="rh"><div class="weeks">${weeks}</div><div class="days">${days}</div></div>`;
  const line = (r) => `<div class="ln" data-open="${esc(r.id)}"><span class="tx">${esc(rowName(r) || tr("Sans nom"))}</span></div><div class="lane" style="width:${W}px">${bg}${bar(r)}</div>`;
  if (gc && (isChip(gc) || gc.kind === "check")) {
    for (const G of groupsFor(gc.id, rs)) {
      h += `<div class="ln g">${groupHead(G)}<span class="muted">${G.rows.length}</span></div><div class="lane g" style="width:${W}px"></div>`;
      G.rows.forEach((r) => (h += line(r)));
    }
  } else rs.forEach((r) => (h += line(r)));
  h += "</div>";
  if (undated) h += tr`<div class="tl-empty">${undated} ligne${undated > 1 ? "s" : ""} sans date de début ne ${undated > 1 ? tr("sont") : tr("est")} pas sur la frise.</div>`;
  $("view").innerHTML = h;
  document.querySelectorAll(".tbar").forEach((b) => b.addEventListener("pointerdown", (e) => dragBar(e, sc, ec)));
}
function dragBar(e, sc, ec) {
  const b = e.currentTarget, r = ITEMS.get(b.dataset.row); if (!r) return;
  const resize = e.target.classList.contains("grip");
  const x0 = e.clientX, s0 = cellOf(r, sc), e0 = cellOf(r, ec) || s0, L0 = parseFloat(b.style.left), W0 = parseFloat(b.style.width);
  drag = { d: 0 };
  b.setPointerCapture(e.pointerId); b.style.cursor = "grabbing";
  const mv = (ev) => { const d = Math.round((ev.clientX - x0) / DW); if (resize) b.style.width = `${Math.max(DW - 4, W0 + d * DW)}px`; else b.style.left = `${L0 + d * DW}px`; drag.d = d; };
  const up = () => {
    b.removeEventListener("pointermove", mv); b.removeEventListener("pointerup", up);
    const d = drag.d; drag = null;
    if (!d) { render(); return; }
    const ops = [], undo = [];
    if (resize) { let ne = addDays(e0, d); if (ne < s0) ne = s0; ops.push({ op: "cell", row: r.id, col: ec.id, value: ne }); undo.push({ op: "cell", row: r.id, col: ec.id, value: cellOf(r, ec) ?? null }); }
    else {
      ops.push({ op: "cell", row: r.id, col: sc.id, value: addDays(s0, d) }); undo.push({ op: "cell", row: r.id, col: sc.id, value: s0 });
      if (ec !== sc) { ops.push({ op: "cell", row: r.id, col: ec.id, value: addDays(e0, d) }); undo.push({ op: "cell", row: r.id, col: ec.id, value: cellOf(r, ec) ?? null }); }
    }
    send(ops, { text: tr`« ${rowName(r) || tr("Ligne")} » : ${fmtDate(ops[0].value)}${!resize && ec !== sc ? ` → ${fmtDate(addDays(e0, d))}` : ""}`, ops: undo });
  };
  b.addEventListener("pointermove", mv); b.addEventListener("pointerup", up);
}
const emptyView = (t, s) => `<div class="empty-view"><b>${esc(t)}</b>${esc(s)}</div>`;

/* ---------- render ---------- */
function renderTabs() {
  $("tabs").innerHTML = views().map((v) => tr`<button class="tab${v.id === view().id ? " on" : ""}" data-view="${esc(v.id)}" title="Double-clic pour renommer">${ic(v.layout)}<span>${esc(v.name)}</span></button>`).join("");
}
function render() {
  if (!views().length && ITEMS.size) curView = null;
  renderTabs();
  const v = view();
  $("cellbar").style.display = v.layout === "table" ? "" : "none";
  const g = ITEMS.get(v.group);
  $("groupPre").textContent = v.layout === "kanban" ? tr("Colonnes") : v.layout === "timeline" ? tr("Lignes") : tr("Grouper");
  $("groupLbl").textContent = v.layout === "timeline" && !g ? "Dates" : g ? g.name : tr("Aucun");
  const fc = v.filter && ITEMS.get(v.filter.col);
  $("filterLbl").innerHTML = fc ? tr`Filtre <span class="val">${esc(valueLabel(fc, v.filter.value))}</span>` : tr("Filtre");
  $("filterBtn").classList.toggle("on", !!fc);
  const sc = v.sort && ITEMS.get(v.sort);
  $("sortLbl").innerHTML = sc ? tr`Trier <span class="val">${esc(sc.name)} ${v.desc ? "↓" : "↑"}</span>` : tr("Trier");
  $("sortBtn").classList.toggle("on", !!sc);
  $("sortBtn").style.display = v.layout === "timeline" ? "none" : "";
  ({ table: renderTable, kanban: renderKanban, timeline: renderTimeline })[v.layout || "table"]();
  room?.redraw();
  const open = comments().filter((m) => !m.resolved).length;
  $("cmtCount").textContent = open ? String(open) : "";
  paintWhen();
  if (glowRows.size) setTimeout(() => glowRows.clear(), 2600);
}

/* ---------- popovers ---------- */
const pop = $("pop");
let popAnchor = null;
function openPop(anchor, html, w = 280) {
  pop.innerHTML = html; pop.style.width = `${w}px`; pop.classList.add("open"); popAnchor = anchor;
  const a = anchor.getBoundingClientRect();
  let x = a.left, y = a.bottom + 4;
  if (x + w > innerWidth - 8) x = Math.max(8, innerWidth - w - 8);
  pop.style.left = `${x}px`; pop.style.top = `${y}px`;
  requestAnimationFrame(() => { const ph = pop.offsetHeight; if (y + ph > innerHeight - 8) pop.style.top = `${Math.max(8, a.top - ph - 4)}px`; });
  const i = pop.querySelector("input:not([type=date]),textarea"); if (i) i.focus();
  return pop;
}
function closePop() { pop.classList.remove("open"); pop.innerHTML = ""; popAnchor = null; }

function chipPicker(td, row, col) {
  const single = col.kind === "status";
  const draw = (q = "") => {
    const cur = cellOf(row, col) || [], qq = norm(q);
    let h = `<div class="in">${cur.map((id) => `${chip(col, id)}`).join("")}<input placeholder="${cur.length ? "" : tr("Chercher ou créer…")}" value="${esc(q)}"></div>`;
    let firstNew = null;
    if (col.kind === "people") {
      const groups = [[tr("Équipe"), "member"], ["Agents", "agent"], [tr("Contacts extérieurs"), "contact"]];
      for (const [name, kind] of groups) {
        const its = PEOPLE.filter((p) => p.kind === kind && (!qq || norm(p.name).includes(qq) || norm(p.email).includes(qq)));
        if (!its.length) continue;
        h += `<div class="lbl">${name}</div>`;
        its.forEach((p) => (h += `<button class="opt" data-v="${esc(p.ref)}">${avatar(p)}<span>${esc(p.name)}</span><span class="sub">${esc(p.role || p.email || "")}</span>${cur.includes(p.ref) ? '<span class="tick">✓</span>' : ""}</button>`));
      }
      if (q && !PEOPLE.some((p) => norm(p.name) === qq)) firstNew = tr`<hr><button class="opt" data-new="${esc(q)}">${ic("plus")}<span>Ajouter le contact <b>${esc(q)}</b></span></button><div class="note">Une personne hors de l'équipe, gardée dans la liste « Contacts » pour tous les Sheets.</div>`;
    } else {
      const L = LISTS.get(col.list);
      const its = tagsOfList(col.list).filter((t) => !qq || norm(t.name).includes(qq));
      h += `<div class="lbl"><span>${esc(L?.name || tr("Liste"))}</span><span>${L?.folder_id ? tr("Projet") : tr("Équipe")}</span></div>`;
      its.forEach((t) => (h += `<button class="opt" data-v="${esc(t.id)}"><span class="chip c-${esc(t.color)}${single ? " status" : ""}">${esc(t.name)}</span>${cur.includes(t.id) ? '<span class="tick">✓</span>' : ""}</button>`));
      if (q && !tagsOfList(col.list).some((t) => norm(t.name) === qq)) firstNew = tr`<hr><button class="opt" data-new="${esc(q)}">${ic("plus")}<span>Créer <span class="chip c-${COLORS[(tagsOfList(col.list).length + 4) % COLORS.length]}">${esc(q)}</span></span></button><div class="note">Ajoutée à la liste « ${esc(L?.name || "")} », réutilisable dans tous les Sheets.</div>`;
    }
    if (firstNew) h += firstNew;
    if (cur.length) h += tr`<hr><button class="opt" data-clear="1">${ic("x")}<span>Vider la cellule</span></button>`;
    pop.innerHTML = h;
    const i = pop.querySelector("input"); i.focus(); i.setSelectionRange(q.length, q.length);
    i.oninput = () => draw(i.value);
    i.onkeydown = (e) => {
      e.stopPropagation();
      const opts = [...pop.querySelectorAll(".opt")]; let k = opts.findIndex((o) => o.classList.contains("hi"));
      if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); opts[k]?.classList.remove("hi"); k = (k + (e.key === "ArrowDown" ? 1 : -1) + opts.length) % opts.length; opts[k]?.classList.add("hi"); opts[k]?.scrollIntoView({ block: "nearest" }); }
      if (e.key === "Enter") { e.preventDefault(); (opts[k] || pop.querySelector(".opt[data-v]") || pop.querySelector(".opt[data-new]"))?.click(); }
      if (e.key === "Escape") closePop();
      if (e.key === "Backspace" && !i.value && cur.length) { pick(cur[cur.length - 1]); }
    };
    pop.querySelectorAll(".opt").forEach((b) => (b.onclick = async () => {
      if (b.dataset.clear) { const before = cellOf(row, col); closePop(); return send([{ op: "cell", row: row.id, col: col.id, value: null }], { text: tr("Cellule vidée"), ops: [{ op: "cell", row: row.id, col: col.id, value: before ?? null }] }); }
      if (b.dataset.new) {
        try {
          let id;
          if (col.kind === "people") {
            const contacts = [...LISTS.values()].find((l) => l.kind === "contacts");
            const name = b.dataset.new, isMail = name.includes("@");
            const { tag } = await call("POST", `/tags/lists/${encodeURIComponent(contacts.id)}/tags`, isMail ? { name: name.split("@")[0], fields: { email: name } } : { name }, "/id/api");
            TAGS.set(tag.id, tag); id = `t:${tag.id}`;
            PEOPLE.push({ ref: id, name: tag.name, kind: "contact", role: "", email: tag.fields.email });
            toast(tr`« ${tag.name} » ajouté aux Contacts`);
          } else {
            const { tag } = await call("POST", `/tags/lists/${encodeURIComponent(col.list)}/tags`, { name: b.dataset.new }, "/id/api");
            TAGS.set(tag.id, tag); id = tag.id;
            toast(tr`« ${tag.name} » ajouté à la liste ${LISTS.get(col.list)?.name || ""}`);
          }
          pick(id, true);
        } catch (e) { toast(e.message); }
        return;
      }
      pick(b.dataset.v);
    }));
  };
  const pick = (id, forceAdd) => {
    const cur = cellOf(row, col) || [];
    const next = single ? (cur[0] === id && !forceAdd ? [] : [id]) : cur.includes(id) && !forceAdd ? cur.filter((x) => x !== id) : [...new Set([...cur, id])];
    send([{ op: "cell", row: row.id, col: col.id, value: next }]);
    row = ITEMS.get(row.id);
    if (single) closePop(); else draw("");
  };
  openPop(td, "", 300); draw("");
}
function datePicker(td, row, col) {
  const v = cellOf(row, col) || "";
  openPop(td, tr`<div class="lbl">${esc(col.name)}</div><div class="row2"><input type="date" value="${esc(v)}"></div><div class="row2"><button class="b" data-d="${TODAY}">Aujourd'hui</button><button class="b" data-d="${addDays(TODAY, 1)}">Demain</button><button class="b" data-d="${addDays(TODAY, 7)}">+ 7 jours</button></div>${v ? tr`<hr><button class="opt" data-clear="1">${ic("x")}<span>Effacer la date</span></button>` : ""}`, 260);
  const i = pop.querySelector("input[type=date]");
  const set = (d) => { closePop(); send([{ op: "cell", row: row.id, col: col.id, value: d || null }]); };
  i.onchange = () => set(i.value);
  i.onkeydown = (e) => { e.stopPropagation(); if (e.key === "Enter") set(i.value); if (e.key === "Escape") closePop(); };
  pop.querySelectorAll("[data-d]").forEach((b) => (b.onclick = () => set(b.dataset.d)));
  const c = pop.querySelector("[data-clear]"); if (c) c.onclick = () => set(null);
  setTimeout(() => i.focus(), 0);
}
let libCache = null;
async function library() {
  if (libCache) return libCache;
  const t = await call("GET", "/tree", undefined, "/id/api/library");
  libCache = (t.items || []).filter((x) => x.ref !== BOOT.id).map((x) => (x.kind === "board" && /^wfl_/.test(x.ref) ? { ...x, kind: "workflow" } : x));
  setTimeout(() => (libCache = null), 60000);
  return libCache;
}
async function linkPicker(td, row, col) {
  openPop(td, tr('<div class="in"><input placeholder="Chercher un Doc, un Deck, une page…"></div><div id="lres" class="note">Chargement…</div>'), 320);
  let items = [];
  try { items = await library(); } catch (e) { pop.querySelector("#lres").textContent = e.message; return; }
  const draw = (q = "") => {
    const cur = cellOf(row, col) || [], qq = norm(q);
    const hits = items.filter((x) => !qq || norm(x.title).includes(qq)).slice(0, 40);
    const box = pop.querySelector("#lres"); if (!box) return;
    box.className = "";
    box.innerHTML = (hits.length ? tr`<div class="lbl">Bibliothèque</div>` : tr('<div class="note">Rien trouvé.</div>')) + hits.map((x) => { const b = BRICK[x.kind] || BRICK.page; return `<button class="opt" data-v="${esc(x.id)}">${ic(b[0], `k-${x.kind}`)}<span>${esc(x.title || tr("Sans titre"))}</span><span class="sub">${esc((x.path || []).join(" / ") || b[1])}</span>${cur.includes(x.id) ? '<span class="tick">✓</span>' : ""}</button>`; }).join("");
    box.querySelectorAll(".opt").forEach((b) => (b.onclick = () => {
      const x = items.find((i) => i.id === b.dataset.v);
      if (x) LINKS[x.id] = { title: x.title, kind: x.kind, url: `/id/library/go/${x.id}` };
      const cur2 = cellOf(ITEMS.get(row.id), col) || [];
      const next = cur2.includes(b.dataset.v) ? cur2.filter((v) => v !== b.dataset.v) : [...cur2, b.dataset.v];
      send([{ op: "cell", row: row.id, col: col.id, value: next }]);
      closePop();
    }));
  };
  const i = pop.querySelector("input");
  i.oninput = () => draw(i.value);
  i.onkeydown = (e) => { e.stopPropagation(); if (e.key === "Escape") closePop(); if (e.key === "Enter") pop.querySelector("#lres .opt")?.click(); };
  draw("");
}
function openEditor(td, row, col) {
  if (!mayEdit) return;
  if (col.kind === "status" || col.kind === "tags" || col.kind === "people") return chipPicker(td, row, col);
  if (col.kind === "date") return datePicker(td, row, col);
  if (col.kind === "link") return linkPicker(td, row, col);
  if (col.kind === "check") return send([{ op: "cell", row: row.id, col: col.id, value: !cellOf(row, col) }]);
  return editText(td, row, col);
}
function editText(td, row, col, seed) {
  const v = cellOf(row, col);
  editing = { row: row.id, col: col.id };
  td.innerHTML = `<input class="edit" ${col.kind === "number" ? 'inputmode="decimal"' : ""} value="${esc(seed !== undefined ? seed : v ?? "")}">`;
  const i = td.querySelector("input"); i.focus();
  if (seed === undefined) i.select(); else i.setSelectionRange(i.value.length, i.value.length);
  let done = false;
  const finish = (save, move) => {
    if (done) return; done = true; editing = null;
    const raw = i.value;
    if (save && String(raw) !== String(v ?? "")) {
      let value = raw.trim() === "" ? null : raw;
      if (col.kind === "number" && value !== null) { const n = Number(String(value).replace(/\s/g, "").replace(",", ".")); if (!Number.isFinite(n)) { toast(tr("Un nombre est attendu")); render(); return; } value = n; }
      send([{ op: "cell", row: row.id, col: col.id, value }]);
    } else render();
    if (move) moveSel(move[0], move[1]);
  };
  i.onblur = () => finish(true);
  i.onkeydown = (e) => {
    e.stopPropagation();
    if (e.key === "Enter") { e.preventDefault(); finish(true, [1, 0]); }
    if (e.key === "Tab") { e.preventDefault(); finish(true, [0, e.shiftKey ? -1 : 1]); }
    if (e.key === "Escape") finish(false);
    if (e.key === "@" && col.kind === "text") { /* text stays text: chips live in chip columns */ }
  };
}

/* ---------- table interactions ---------- */
function selectCell(rowId, colId, open) {
  sel = { r: rowId, c: colId };
  document.querySelectorAll("td.sel").forEach((x) => x.classList.remove("sel"));
  const td = document.querySelector(`tr[data-row="${CSS.escape(rowId)}"] td[data-c="${CSS.escape(colId)}"]`);
  if (td) { td.classList.add("sel"); td.scrollIntoView({ block: "nearest", inline: "nearest" }); }
  paintCellbar();
  room?.select({ row: rowId, col: colId });
  if (open && td) openEditor(td, ITEMS.get(rowId), ITEMS.get(colId));
}
function moveSel(dr, dc) {
  if (view().layout !== "table") return;
  const rs = [...document.querySelectorAll("tr[data-row]")].map((t) => t.dataset.row), cs = cols().map((c) => c.id);
  if (!sel) { if (rs.length && cs.length) selectCell(rs[0], cs[0]); return; }
  const r = Math.max(0, Math.min(rs.length - 1, rs.indexOf(sel.r) + dr)), c = Math.max(0, Math.min(cs.length - 1, cs.indexOf(sel.c) + dc));
  if (rs[r] && cs[c]) selectCell(rs[r], cs[c]);
}
function addRow(cells = {}, after) {
  const rs = allRows();
  let order = (rs.length ? Math.max(...rs.map((r) => Number(r.order) || 0)) : 0) + 1;
  if (after) { const a = ITEMS.get(after), nx = rs.filter((r) => Number(r.order) > Number(a.order))[0]; order = nx ? (Number(a.order) + Number(nx.order)) / 2 : Number(a.order) + 1; }
  const v = view();
  if (v.filter && ITEMS.get(v.filter.col)) { const fc = ITEMS.get(v.filter.col); cells[fc.id] = fc.kind === "check" ? v.filter.value : [v.filter.value]; }
  const item = { id: uid("r"), type: "row", order, cells };
  send([{ op: "put", item }]);
  return item;
}
$("view").addEventListener("click", (e) => {
  if (e.target.closest("a.chip")) return;
  if (e.target.closest("#addRow")) { const r = addRow(); const f = cols()[0]; setTimeout(() => { selectCell(r.id, f.id); const td = document.querySelector(`tr[data-row="${CSS.escape(r.id)}"] td[data-c="${CSS.escape(f.id)}"]`); if (td && (f.kind === "text" || f.kind === "number")) editText(td, ITEMS.get(r.id), f); }, 0); return; }
  if (e.target.closest("#addCol")) return newColumnMenu(e.target.closest("#addCol"));
  const th = e.target.closest("th[data-col]"); if (th && !e.target.closest(".rz")) return columnMenu(th, ITEMS.get(th.dataset.col));
  const rm = e.target.closest("[data-rowmenu]"); if (rm) return rowMenu(rm, ITEMS.get(rm.dataset.rowmenu));
  const add = e.target.closest("[data-add]");
  if (add) { const gc = ITEMS.get(view().group), k = add.dataset.add; const cells = {}; const ft = firstText(); if (ft) cells[ft.id] = tr("Nouvelle carte"); if (gc && k) cells[gc.id] = gc.kind === "check" ? k === "true" : [k]; addRow(cells); return; }
  const card = e.target.closest(".card"); if (card) return openRow(card, ITEMS.get(card.dataset.row));
  const ln = e.target.closest("[data-open]"); if (ln) return openRow(ln, ITEMS.get(ln.dataset.open));
  const td = e.target.closest("td.c"); if (!td) return;
  const row = ITEMS.get(td.parentElement.dataset.row), col = ITEMS.get(td.dataset.c);
  if (!row || !col) return;
  const already = sel && sel.r === row.id && sel.c === col.id;
  selectCell(row.id, col.id);
  if (col.kind === "check" || (col.kind !== "text" && col.kind !== "number") || already) openEditor(td, row, col);
});
$("view").addEventListener("dblclick", (e) => { const td = e.target.closest("td.c"); if (!td) return; const row = ITEMS.get(td.parentElement.dataset.row), col = ITEMS.get(td.dataset.c); if (col && (col.kind === "text" || col.kind === "number")) editText(td, row, col); });
// column width: drag the edge of a header
$("view").addEventListener("pointerdown", (e) => {
  const rz = e.target.closest("[data-rz]"); if (!rz) return;
  e.preventDefault();
  const th = rz.parentElement, col = ITEMS.get(rz.dataset.rz), x0 = e.clientX, w0 = th.getBoundingClientRect().width;
  const mv = (ev) => { const w = Math.max(60, Math.min(800, w0 + ev.clientX - x0)); th.style.width = th.style.minWidth = th.style.maxWidth = `${w}px`; };
  const up = (ev) => { removeEventListener("pointermove", mv); removeEventListener("pointerup", up); const w = Math.round(Math.max(60, Math.min(800, w0 + ev.clientX - x0))); if (Math.abs(w - w0) > 2) send([{ op: "patch", id: col.id, set: { width: w } }]); };
  addEventListener("pointermove", mv); addEventListener("pointerup", up);
});
document.addEventListener("keydown", (e) => {
  if (e.target.closest?.("input,textarea,[contenteditable]")) return;
  if (pop.classList.contains("open") || $("bubble").classList.contains("open")) { if (e.key === "Escape") { closePop(); closeBubble(); } return; }
  if (view().layout !== "table") return;
  const k = e.key;
  if (k === "ArrowDown") { e.preventDefault(); moveSel(1, 0); }
  else if (k === "ArrowUp") { e.preventDefault(); moveSel(-1, 0); }
  else if (k === "ArrowRight" || (k === "Tab" && !e.shiftKey)) { e.preventDefault(); moveSel(0, 1); }
  else if (k === "ArrowLeft" || (k === "Tab" && e.shiftKey)) { e.preventDefault(); moveSel(0, -1); }
  else if (!sel) return;
  else if (k === "Enter" || k === "@" || k === "F2") { e.preventDefault(); selectCell(sel.r, sel.c, true); }
  else if (k === "Backspace" || k === "Delete") { const row = ITEMS.get(sel.r), col = ITEMS.get(sel.c); if (row && col && cellOf(row, col) !== undefined) send([{ op: "cell", row: row.id, col: col.id, value: null }], { text: tr("Cellule vidée"), ops: [{ op: "cell", row: row.id, col: col.id, value: cellOf(row, col) }] }); }
  else if ((k === "c" || k === "C") && !e.metaKey && !e.ctrlKey) { e.preventDefault(); openBubble(sel.r, sel.c); }
  else if (k.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
    const col = ITEMS.get(sel.c), td = document.querySelector("td.sel");
    if (td && col && (col.kind === "text" || col.kind === "number")) { e.preventDefault(); editText(td, ITEMS.get(sel.r), col, k); }
  }
});

/* ---------- menus: row, column, new column ---------- */
function rowMenu(anchor, row) {
  openPop(anchor, tr`<div class="lbl">${esc(rowName(row) || tr("Ligne"))}</div>
    <button class="opt" data-a="cmt">${ic("cmt")}<span>Commenter</span><span class="sub">C</span></button>
    ${mayEdit ? tr`<button class="opt" data-a="below">${ic("below")}<span>Insérer une ligne dessous</span></button>` : ""}
    ${BOOT.alone ? "" : tr`<button class="opt" data-a="ask">${ic("people")}<span>Demander à l'agent sur cette ligne</span></button>`}
    ${mayEdit ? tr`<hr><button class="opt danger" data-a="del">${ic("trash")}<span>Supprimer la ligne</span></button>` : ""}`, 260);
  pop.querySelectorAll(".opt").forEach((b) => (b.onclick = () => {
    closePop();
    const a = b.dataset.a;
    if (a === "cmt") openBubble(row.id, cols()[0]?.id);
    if (a === "below") addRow({}, row.id);
    if (a === "ask") openAsk(tr`Sur la ligne « ${rowName(row) || row.id} » : `, { row: row.id });
    if (a === "del") send([{ op: "del", id: row.id }], { text: tr("Ligne supprimée"), ops: [{ op: "put", item: stripItem(row) }] });
  }));
}
const stripItem = (x) => { const o = { ...x }; delete o.seq; delete o.updated_by; delete o.updated_at; return o; };
function openRow(anchor, row) {
  // A card or a timeline line: show the row's cells in a small sheet you can edit.
  if (!row) return;
  let h = tr`<div class="lbl">Ligne</div>`;
  for (const c of allCols()) h += `<button class="opt" data-col="${esc(c.id)}">${ic(c.kind)}<span style="min-width:90px;color:var(--d-ink-2)">${esc(c.name)}</span><span class="cells" style="margin-left:auto">${cellHTML(c, row) || tr('<span class="muted">Vide</span>')}</span></button>`;
  h += tr`<hr><button class="opt" data-a="cmt">${ic("cmt")}<span>Commenter</span></button><button class="opt danger" data-a="del">${ic("trash")}<span>Supprimer</span></button>`;
  openPop(anchor, h, 340);
  pop.querySelectorAll(".opt").forEach((b) => (b.onclick = () => {
    if (b.dataset.a === "cmt") { closePop(); return openBubble(row.id, firstText()?.id); }
    if (b.dataset.a === "del") { closePop(); return send([{ op: "del", id: row.id }], { text: tr("Ligne supprimée"), ops: [{ op: "put", item: stripItem(row) }] }); }
    const col = ITEMS.get(b.dataset.col);
    if (col.kind === "text" || col.kind === "number") {
      const cur = cellOf(row, col) ?? "";
      b.outerHTML = `<div class="row2"><input class="field" value="${esc(cur)}" placeholder="${esc(col.name)}"></div>`;
      const i = pop.querySelector(".field"); i.focus(); i.select();
      const save = () => { const v = i.value.trim(); if (v !== String(cur)) send([{ op: "cell", row: row.id, col: col.id, value: v === "" ? null : col.kind === "number" ? Number(v.replace(",", ".")) : v }]); };
      i.onkeydown = (e) => { e.stopPropagation(); if (e.key === "Enter") { save(); closePop(); } if (e.key === "Escape") closePop(); };
      i.onblur = save;
    } else { closePop(); openEditor(anchor, row, col); }
  }));
}
function columnMenu(th, col) {
  const v = view();
  const L = col.list && LISTS.get(col.list);
  let h = tr`<div class="row2"><input class="field" value="${esc(col.name)}" aria-label="Nom de la colonne"></div>
    <div class="lbl"><span>${esc(KIND_FR[col.kind])}${L ? tr` · liste « ${esc(L.name)} »` : ""}</span></div>
    <button class="opt" data-a="asc">${ic("sort")}<span>Trier de A à Z</span>${v.sort === col.id && !v.desc ? '<span class="tick">✓</span>' : ""}</button>
    <button class="opt" data-a="desc">${ic("sort")}<span>Trier de Z à A</span>${v.sort === col.id && v.desc ? '<span class="tick">✓</span>' : ""}</button>`;
  if (isChip(col) || col.kind === "check") h += tr`<button class="opt" data-a="group">${ic("group")}<span>Grouper par cette colonne</span>${v.group === col.id ? '<span class="tick">✓</span>' : ""}</button>`;
  if (L) h += tr`<button class="opt" data-a="list">${ic("tag")}<span>Voir la liste « ${esc(L.name)} »</span></button>`;
  h += tr`<button class="opt" data-a="hide">${ic("eyeoff")}<span>Masquer dans cette vue</span></button>`;
  if (allCols().length > 1) h += tr`<hr><button class="opt danger" data-a="del">${ic("trash")}<span>Supprimer la colonne</span></button>`;
  const hidden = allCols().filter((c) => (v.hidden || []).includes(c.id));
  if (hidden.length) h += tr`<hr><div class="lbl">Masquées ici</div>${hidden.map((c) => tr`<button class="opt" data-show="${esc(c.id)}">${ic(c.kind)}<span>${esc(c.name)}</span><span class="sub">Afficher</span></button>`).join("")}`;
  openPop(th, h, 270);
  const name = pop.querySelector(".field");
  const rename = () => { const n = name.value.trim(); if (n && n !== col.name) send([{ op: "patch", id: col.id, set: { name: n } }]); };
  name.onkeydown = (e) => { e.stopPropagation(); if (e.key === "Enter") { rename(); closePop(); } if (e.key === "Escape") closePop(); };
  name.onblur = rename;
  pop.querySelectorAll(".opt").forEach((b) => (b.onclick = () => {
    const a = b.dataset.a; closePop();
    if (b.dataset.show) return send([{ op: "patch", id: v.id, set: { hidden: (v.hidden || []).filter((x) => x !== b.dataset.show) } }]);
    if (a === "asc" || a === "desc") return setView(v.sort === col.id && !!v.desc === (a === "desc") ? { sort: null, desc: null } : { sort: col.id, desc: a === "desc" });
    if (a === "group") return setView({ group: v.group === col.id ? null : col.id });
    if (a === "list") return openPanel("lists", col.list);
    if (a === "hide") return setView({ hidden: [...new Set([...(v.hidden || []), col.id])] });
    if (a === "del") return send([{ op: "del", id: col.id }], { text: tr`Colonne « ${col.name} » supprimée`, ops: [{ op: "put", item: stripItem(col) }] });
  }));
}
function setView(set) { const v = view(); if (!ITEMS.has(v.id)) return; send([{ op: "patch", id: v.id, set }]); }
function newColumnMenu(anchor) {
  const kinds = ["text", "status", "people", "tags", "date", "link", "number", "check"];
  openPop(anchor, tr`<div class="row2"><input class="field" placeholder="Nom de la colonne"></div><div class="lbl">Type</div>${kinds.map((k) => `<button class="opt" data-k="${k}">${ic(k)}<span>${KIND_FR[k]}</span><span class="sub">${KIND_HELP[k]}</span></button>`).join("")}`, 300);
  const name = pop.querySelector(".field");
  name.onkeydown = (e) => { e.stopPropagation(); if (e.key === "Escape") closePop(); if (e.key === "Enter") pop.querySelector('[data-k="text"]').click(); };
  pop.querySelectorAll("[data-k]").forEach((b) => (b.onclick = () => {
    const kind = b.dataset.k, n = name.value.trim() || KIND_FR[kind];
    if (kind === "tags") return pickList(anchor, n);
    const item = { id: uid("c"), type: "column", name: n, kind, order: Math.max(0, ...allCols().map((c) => Number(c.order) || 0)) + 1 };
    if (kind === "status") item.list = [...LISTS.values()].find((l) => l.kind === "status" && !l.folder_id)?.id || [...LISTS.values()].find((l) => l.kind === "status")?.id;
    closePop(); send([{ op: "put", item }]);
  }));
}
function pickList(anchor, colName) {
  const lists = [...LISTS.values()].filter((l) => l.kind === "tag");
  openPop(anchor, tr`<div class="lbl">Les étiquettes de « ${esc(colName)} » viennent d'une liste d'équipe</div>
    ${lists.map((l) => `<button class="opt" data-l="${esc(l.id)}">${ic("tag")}<span>${esc(l.name)}</span><span class="sub">${tagsOfList(l.id).length} · ${l.folder_id ? tr("projet") : tr("équipe")}</span></button>`).join("")}
    <hr><button class="opt" data-new="team">${ic("plus")}<span>Nouvelle liste « ${esc(colName)} »</span><span class="sub">équipe</span></button>
    ${BOOT.folder ? tr`<button class="opt" data-new="project">${ic("plus")}<span>Nouvelle liste « ${esc(colName)} »</span><span class="sub">projet ${esc(BOOT.folder.name)}</span></button>` : ""}`, 320);
  pop.querySelectorAll(".opt").forEach((b) => (b.onclick = async () => {
    let listId = b.dataset.l;
    try {
      if (b.dataset.new) { const { list } = await call("POST", "/tags/lists", { name: colName, ...(b.dataset.new === "project" ? { folder_id: BOOT.folder.id } : {}) }, "/id/api"); LISTS.set(list.id, list); listId = list.id; }
      closePop();
      send([{ op: "put", item: { id: uid("c"), type: "column", name: colName, kind: "tags", list: listId, order: Math.max(0, ...allCols().map((c) => Number(c.order) || 0)) + 1 } }]);
    } catch (e) { toast(e.message); }
  }));
}

/* ---------- toolbar: views, filter, sort, group ---------- */
$("tabs").addEventListener("click", (e) => { const t = e.target.closest("[data-view]"); if (!t || t.querySelector("input")) return; curView = t.dataset.view; history.replaceState(null, "", `#v=${curView}`); closePop(); sel = null; render(); });
$("tabs").addEventListener("dblclick", (e) => {
  const t = e.target.closest("[data-view]"); if (!t) return;
  const v = ITEMS.get(t.dataset.view);
  t.innerHTML = `${ic(v.layout)}<input value="${esc(v.name)}">`;
  const i = t.querySelector("input"); i.focus(); i.select();
  let done = false;
  const fin = (save) => { if (done) return; done = true; const n = i.value.trim(); if (save && n && n !== v.name) send([{ op: "patch", id: v.id, set: { name: n } }]); else render(); };
  i.onkeydown = (e) => { e.stopPropagation(); if (e.key === "Enter") fin(true); if (e.key === "Escape") fin(false); };
  i.onblur = () => fin(true);
});
$("tabs").addEventListener("contextmenu", (e) => {
  const t = e.target.closest("[data-view]"); if (!t) return; e.preventDefault();
  const v = ITEMS.get(t.dataset.view);
  openPop(t, tr`<button class="opt" data-a="ren">${ic("pen")}<span>Renommer</span></button>${views().length > 1 ? tr`<button class="opt danger" data-a="del">${ic("trash")}<span>Supprimer la vue</span></button>` : ""}`, 220);
  pop.querySelectorAll(".opt").forEach((b) => (b.onclick = () => { closePop(); if (b.dataset.a === "ren") t.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })); if (b.dataset.a === "del") { if (curView === v.id) curView = views().find((x) => x.id !== v.id)?.id; send([{ op: "del", id: v.id }], { text: tr`Vue « ${v.name} » supprimée`, ops: [{ op: "put", item: stripItem(v) }] }); } }));
});
$("addView").onclick = (e) => {
  openPop(e.currentTarget, tr`<div class="lbl">Nouvelle vue sur les mêmes lignes</div>${["table", "kanban", "timeline"].map((l) => `<button class="opt" data-l="${l}">${ic(l)}<span>${LAYOUT_FR[l]}</span></button>`).join("")}<div class="note">Clic droit sur un onglet pour le renommer ou le supprimer.</div>`, 240);
  pop.querySelectorAll("[data-l]").forEach((b) => (b.onclick = () => {
    const l = b.dataset.l, chipCol = allCols().find((c) => c.kind === "status") || allCols().find(isChip), dates = allCols().filter((c) => c.kind === "date");
    const item = { id: uid("v"), type: "view", name: LAYOUT_FR[l], layout: l, order: Math.max(0, ...views().map((v) => Number(v.order) || 0)) + 1 };
    if (l === "kanban" && chipCol) item.group = chipCol.id;
    if (l === "timeline") { if (dates[0]) { item.start = dates[0].id; item.end = (dates[1] || dates[0]).id; } const pc = allCols().find((c) => c.kind === "people"); if (pc) item.group = pc.id; }
    closePop(); curView = item.id; send([{ op: "put", item }]);
  }));
};
$("filterBtn").onclick = (e) => {
  const v = view();
  let h = tr('<div class="in"><input placeholder="Filtrer par une puce…"></div>');
  if (v.filter) h += tr`<button class="opt" data-clear="1">${ic("x")}<span>Tout montrer</span></button><hr>`;
  for (const c of allCols()) {
    if (c.kind === "check") { h += tr`<div class="lbl">${esc(c.name)}</div><button class="opt" data-c="${esc(c.id)}" data-v="1" data-n="${esc(norm(c.name))} coche"><span class="chip soft">Coché</span></button><button class="opt" data-c="${esc(c.id)}" data-v="0" data-n="${esc(norm(c.name))} vide"><span class="chip soft">Pas coché</span></button>`; continue; }
    if (!isChip(c)) continue;
    const vals = c.kind === "people" ? [...new Set(allRows().flatMap((r) => cellOf(r, c) || []))] : tagsOfList(c.list).map((t) => t.id);
    if (!vals.length) continue;
    h += `<div class="lbl">${esc(c.name)}</div>${vals.map((id) => `<button class="opt" data-c="${esc(c.id)}" data-v="${esc(id)}" data-n="${esc(norm(valueLabel(c, id)))}">${chip(c, id)}${v.filter && v.filter.value === id ? '<span class="tick">✓</span>' : ""}</button>`).join("")}`;
  }
  openPop(e.currentTarget, h, 280);
  const i = pop.querySelector("input");
  i.oninput = () => pop.querySelectorAll(".opt[data-n]").forEach((b) => (b.style.display = b.dataset.n.includes(norm(i.value)) ? "" : "none"));
  i.onkeydown = (ev) => ev.stopPropagation();
  pop.querySelectorAll(".opt").forEach((b) => (b.onclick = () => {
    closePop();
    if (b.dataset.clear) return setView({ filter: null });
    const c = ITEMS.get(b.dataset.c);
    setView({ filter: { col: c.id, value: c.kind === "check" ? b.dataset.v === "1" : b.dataset.v } });
  }));
};
$("sortBtn").onclick = (e) => {
  const v = view();
  let h = tr`<div class="lbl">Trier les lignes par</div>`;
  if (v.sort) h += tr`<button class="opt" data-clear="1">${ic("x")}<span>Ordre d'origine</span></button>`;
  h += allCols().map((c) => `<button class="opt" data-c="${esc(c.id)}">${ic(c.kind)}<span>${esc(c.name)}</span>${v.sort === c.id ? `<span class="tick">${v.desc ? "↓" : "↑"}</span>` : ""}</button>`).join("");
  openPop(e.currentTarget, h, 240);
  pop.querySelectorAll(".opt").forEach((b) => (b.onclick = () => { closePop(); if (b.dataset.clear) return setView({ sort: null, desc: null }); setView(v.sort === b.dataset.c ? { desc: !v.desc } : { sort: b.dataset.c, desc: null }); }));
};
$("groupBtn").onclick = (e) => {
  const v = view();
  const chipCols = allCols().filter((c) => isChip(c) || c.kind === "check");
  let h = `<div class="lbl">${v.layout === "kanban" ? tr("Une colonne par valeur de") : v.layout === "timeline" ? tr("Une ligne par valeur de") : tr("Grouper les lignes par")}</div>`;
  if (v.layout !== "kanban") h += tr`<button class="opt" data-g="">${ic("x")}<span>Aucun</span>${!v.group ? '<span class="tick">✓</span>' : ""}</button>`;
  h += chipCols.map((c) => `<button class="opt" data-g="${esc(c.id)}">${ic(c.kind)}<span>${esc(c.name)}</span>${v.group === c.id ? '<span class="tick">✓</span>' : ""}</button>`).join("");
  if (v.layout === "timeline") {
    const dates = allCols().filter((c) => c.kind === "date");
    h += tr`<hr><div class="lbl">Début</div>${dates.map((c) => `<button class="opt" data-s="${esc(c.id)}">${ic("date")}<span>${esc(c.name)}</span>${v.start === c.id ? '<span class="tick">✓</span>' : ""}</button>`).join("")}`;
    h += tr`<div class="lbl">Fin</div>${dates.map((c) => `<button class="opt" data-e="${esc(c.id)}">${ic("date")}<span>${esc(c.name)}</span>${v.end === c.id ? '<span class="tick">✓</span>' : ""}</button>`).join("")}`;
    if (!dates.length) h += tr('<div class="note">Ajoutez une colonne Date pour la Frise.</div>');
  }
  if (!chipCols.length) h += tr('<div class="note">Ajoutez une colonne Statut, Étiquettes ou Personnes.</div>');
  openPop(e.currentTarget, h, 260);
  pop.querySelectorAll(".opt").forEach((b) => (b.onclick = () => {
    closePop();
    if (b.dataset.s) return setView({ start: b.dataset.s, ...(v.end ? {} : { end: b.dataset.s }) });
    if (b.dataset.e) return setView({ end: b.dataset.e });
    setView({ group: b.dataset.g || null });
  }));
};

/* ---------- floating bar ---------- */
$("insRow").onclick = () => { if (view().layout !== "table") { curView = views().find((v) => v.layout === "table")?.id || curView; } $("addRow") ? $("addRow").click() : addRow(); };
$("insCol").onclick = (e) => { if (view().layout !== "table") { curView = views().find((v) => v.layout === "table")?.id || curView; render(); } newColumnMenu(document.getElementById("addCol") || e.currentTarget); };
$("insChip").onclick = () => {
  if (view().layout !== "table") { curView = views().find((v) => v.layout === "table")?.id || curView; render(); }
  let c = sel && ITEMS.get(sel.c);
  if (!c || (!isChip(c) && c.kind !== "link" && c.kind !== "date")) c = cols().find(isChip) || cols().find((x) => x.kind === "link" || x.kind === "date");
  const r = sel ? ITEMS.get(sel.r) : visibleRows()[0];
  if (!c || !r) return toast(tr("Ajoutez d'abord une ligne et une colonne de puces"));
  selectCell(r.id, c.id, true);
};
$("cmtCell").onclick = () => { if (!sel) return toast(tr("Cliquez d'abord une cellule")); openBubble(sel.r, sel.c); };
$("importBtn").onclick = () => $("csvIn").click();
$("csvIn").onchange = async () => {
  const f = $("csvIn").files[0]; $("csvIn").value = ""; if (!f) return;
  try {
    const rows = parseCsv(await f.text());
    if (rows.length < 2) return toast(tr("Le fichier est vide"));
    const head = rows[0].map((h, i) => h.trim() || `Colonne ${i + 1}`);
    const known = new Map(allCols().map((c) => [norm(c.name), c]));
    const changes = head.filter((h) => !known.has(norm(h))).map((h) => ({ action: "add_column", name: h, kind: "text" }));
    for (const r of rows.slice(1, 5001)) { if (!r.some((x) => x.trim())) continue; const values = {}; head.forEach((h, i) => { if (r[i]?.trim()) values[h] = r[i].trim(); }); changes.push({ action: "add_row", values }); }
    toast(tr`Import de ${changes.filter((c) => c.action === "add_row").length} lignes…`);
    const out = await call("POST", "/edit", { changes });
    absorbItems(out.items); render();
    toast(tr`${changes.filter((c) => c.action === "add_row").length} lignes importées${out.warnings?.length ? ` (${out.warnings.length} remarques)` : ""}`);
    await reload();
  } catch (e) { toast(`Import impossible : ${e.message}`); }
};
function parseCsv(text) {
  const sep = (text.split("\n")[0].match(/;/g) || []).length > (text.split("\n")[0].match(/,/g) || []).length ? ";" : ",";
  const out = []; let row = [], cur = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; }
    else if (ch === '"') q = true;
    else if (ch === sep) { row.push(cur); cur = ""; }
    else if (ch === "\n" || ch === "\r") { if (ch === "\r" && text[i + 1] === "\n") i++; row.push(cur); out.push(row); row = []; cur = ""; }
    else cur += ch;
  }
  if (cur || row.length) { row.push(cur); out.push(row); }
  return out;
}

/* ---------- comments on a cell ---------- */
const bubble = $("bubble");
let bubbleFor = null;
function closeBubble() { bubble.classList.remove("open"); bubbleFor = null; }
function openBubble(rowId, colId, refresh) {
  const row = ITEMS.get(rowId); if (!row) return closeBubble();
  bubbleFor = { row: rowId, col: colId };
  const m = comments().find((x) => x.row === rowId && (x.col || null) === (colId || null) && !x.resolved);
  const draft = refresh ? bubble.querySelector("textarea")?.value ?? "" : "";
  const col = ITEMS.get(colId);
  let h = `<div class="lbl" style="font-size:11.5px;color:var(--d-ink-3);margin-bottom:6px">${esc(rowName(row) || tr("Ligne"))}${col ? ` · ${esc(col.name)}` : ""}</div>`;
  for (const t of m?.thread || []) h += `<div class="msg">${t.agent ? `<span class="av agent">${esc(initials(t.agent))}</span>` : `<span class="av" style="background:${hue(t.name)}">${esc(initials(t.name))}</span>`}<div><span class="who">${esc(t.agent || t.name)}</span><small>${esc(ago(t.at))}</small><p>${esc(t.text)}</p></div></div>`;
  h += tr`<textarea placeholder="${m ? tr("Répondre…") : tr("Écrire un commentaire…")}"></textarea><div class="row"><label${BOOT.alone ? ' style="display:none"' : ""}><input type="checkbox" id="toAgent"> Envoyer à l'agent</label><span class="sp"></span>${m ? tr('<button class="b" id="resolve">Résoudre</button>') : ""}<button class="b primary" id="cmtSend">Envoyer</button></div>`;
  bubble.innerHTML = h; bubble.classList.add("open");
  const td = document.querySelector(`tr[data-row="${CSS.escape(rowId)}"] td[data-c="${CSS.escape(colId || "")}"]`) || document.querySelector(`tr[data-row="${CSS.escape(rowId)}"]`);
  const a = (td || $("view")).getBoundingClientRect();
  bubble.style.left = `${Math.min(Math.max(8, a.right + 8), innerWidth - 330)}px`;
  bubble.style.top = `${Math.min(Math.max(52, a.top), innerHeight - bubble.offsetHeight - 12)}px`;
  if (a.right + 340 > innerWidth) bubble.style.left = `${Math.max(8, Math.min(a.left, innerWidth - 330))}px`, bubble.style.top = `${Math.min(a.bottom + 6, innerHeight - bubble.offsetHeight - 12)}px`;
  const ta = bubble.querySelector("textarea"); ta.value = draft; if (!refresh) ta.focus();
  ta.onkeydown = (e) => { e.stopPropagation(); if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) $("cmtSend").click(); if (e.key === "Escape") closeBubble(); };
  $("cmtSend").onclick = async () => {
    const text = ta.value.trim(); if (!text) return;
    const msg = { name: BOOT.me.name, agent: null, text, at: new Date().toISOString() };
    const toAgent = $("toAgent").checked;
    if (m) await send([{ op: "patch", id: m.id, set: { thread: [...(m.thread || []), msg] } }]);
    else await send([{ op: "put", item: { id: uid("m"), type: "comment", row: rowId, ...(colId ? { col: colId } : {}), thread: [msg] } }]);
    if (toAgent) await askAgent(text, { row: rowId, column: col?.name, row_name: rowName(row) });
    ta.value = ""; openBubble(rowId, colId, true);
  };
  const rs = $("resolve"); if (rs) rs.onclick = () => { send([{ op: "patch", id: m.id, set: { resolved: true } }], { text: tr("Commentaire résolu"), ops: [{ op: "patch", id: m.id, set: { resolved: null } }] }); closeBubble(); };
}

/* ---------- side panel: lists, versions, comments ---------- */
let panelMode = null, panelFocus = null;
function openPanel(mode, focus) {
  panelMode = mode; panelFocus = focus || null;
  $("panel").classList.add("open");
  ["listsBtn", "verBtn", "cmtBtn"].forEach((b) => $(b).classList.toggle("on", (b === "listsBtn" && mode === "lists") || (b === "verBtn" && mode === "versions") || (b === "cmtBtn" && mode === "comments")));
  renderPanel();
}
function closePanel() { $("panel").classList.remove("open"); panelMode = null; ["listsBtn", "verBtn", "cmtBtn"].forEach((b) => $(b).classList.remove("on")); }
$("panelClose").onclick = closePanel;
$("listsBtn").onclick = () => (panelMode === "lists" ? closePanel() : openPanel("lists"));
if (BOOT.item_id && BOOT.can_take) { $("exportBtn").dataset.export = BOOT.item_id; if (BOOT.folder) $("exportBtn").dataset.exportProject = BOOT.folder.id; } else hide("exportBtn");
$("verBtn").onclick = () => (panelMode === "versions" ? closePanel() : openPanel("versions"));
$("cmtBtn").onclick = () => (panelMode === "comments" ? closePanel() : openPanel("comments"));
async function renderPanel() {
  const body = $("panelBody");
  if (panelMode === "lists") {
    $("panelTitle").textContent = tr("Listes de l'équipe");
    let h = tr('<p class="note">Les étiquettes que l\'équipe crée une fois et retrouve dans tous ses Sheets. Renommer une étiquette la renomme partout. Cliquez une étiquette pour la modifier ou voir où elle sert.</p>');
    const order = { status: 0, tag: 1, contacts: 2 };
    const ppl = PEOPLE.filter((p) => p.kind !== "contact");
    h += tr`<div class="lst"><div class="lt">${ic("people")}Équipe et agents<span class="sc">toute faite</span></div><div class="tags">${ppl.map((p) => `<span class="chip person" data-person="${esc(p.ref)}">${avatar(p)}${esc(p.name.split(" ")[0])}</span>`).join("")}</div></div>`;
    for (const L of [...LISTS.values()].sort((a, b) => order[a.kind] - order[b.kind] || a.name.localeCompare(b.name))) {
      const tags = tagsOfList(L.id);
      h += `<div class="lst${panelFocus === L.id ? " focus" : ""}" data-list="${esc(L.id)}"><div class="lt">${ic(L.kind === "status" ? "status" : L.kind === "contacts" ? "people" : "tag")}<span>${esc(L.name)}</span><span class="sc">${L.folder_id ? tr("projet") : tr("équipe")}</span></div><div class="tags">`;
      h += tags.map((t) => (L.kind === "contacts" ? `<span class="chip person" data-person="t:${esc(t.id)}" data-tag="${esc(t.id)}">${avatar({ kind: "contact", name: t.name })}${esc(t.name)}</span>` : `<span class="chip c-${esc(t.color)}${L.kind === "status" ? " status" : ""}" data-tag="${esc(t.id)}">${esc(t.name)}</span>`)).join("");
      h += `<button class="addtag" data-add="${esc(L.id)}">+ ${L.kind === "contacts" ? "Contact" : tr("Étiquette")}</button></div></div>`;
    }
    h += tr`<button class="b wide" id="newList">${ic("plus")}<span>Nouvelle liste</span></button><p class="note" style="margin-top:8px;text-align:center">Par exemple : Clients, Lieux, Costumes, Véhicules.</p>`;
    body.innerHTML = h;
    body.querySelectorAll("[data-add]").forEach((b) => (b.onclick = () => tagForm(b, LISTS.get(b.dataset.add))));
    body.querySelectorAll("[data-tag]").forEach((b) => (b.onclick = () => tagForm(b, LISTS.get(TAGS.get(b.dataset.tag)?.list_id), TAGS.get(b.dataset.tag))));
    $("newList").onclick = (e) => newListForm(e.currentTarget);
    if (panelFocus) body.querySelector(`[data-list="${CSS.escape(panelFocus)}"]`)?.scrollIntoView({ block: "center" });
  } else if (panelMode === "versions") {
    $("panelTitle").textContent = "Versions";
    body.innerHTML = tr('<p class="note">Une version est gardée quand vous la demandez, quand un agent a fini, et toutes les heures pendant le travail. Revenir à une version garde l\'état actuel comme version.</p><button class="b wide" id="saveVer">Enregistrer une version maintenant</button><div id="verList" class="note">Chargement…</div>');
    $("saveVer").onclick = async () => { try { await call("POST", "/versions", { label: "" }); toast(tr("Version enregistrée")); renderPanel(); } catch (e) { toast(e.message); } };
    try {
      const { versions } = await call("GET", "/versions");
      const box = $("verList"); if (!box) return;
      box.className = "";
      box.innerHTML = versions.length ? versions.map((v) => tr`<div class="ver"><div class="vt"><b>${esc(v.label)}</b><small>${esc(v.by.agent ? tr`${v.by.agent} pour ${v.by.name}` : v.by.name)} · ${esc(ago(v.created_at))} · ${v.rows} ligne${v.rows > 1 ? "s" : ""}</small></div><button class="b" data-n="${v.n}">Revenir</button></div>`).join("") : tr('<p class="note">Pas encore de version.</p>');
      box.querySelectorAll("[data-n]").forEach((b) => (b.onclick = async () => {
        if (b.dataset.sure !== "1") { b.dataset.sure = "1"; b.textContent = tr("Confirmer"); b.classList.add("primary"); return; }
        try { await call("POST", `/versions/${b.dataset.n}/restore`, {}); await reload(); toast(tr`Retour à la version ${b.dataset.n}`); renderPanel(); } catch (e) { toast(e.message); }
      }));
    } catch (e) { const box = $("verList"); if (box) box.textContent = e.message; }
  } else if (panelMode === "comments") {
    $("panelTitle").textContent = tr("Commentaires");
    const open = comments().filter((m) => !m.resolved && ITEMS.has(m.row));
    body.innerHTML = open.length ? open.map((m) => { const last = m.thread?.[m.thread.length - 1]; return `<div class="cm" data-row="${esc(m.row)}" data-col="${esc(m.col || "")}"><b>${esc(rowName(ITEMS.get(m.row)) || tr("Ligne"))}</b>${m.col && ITEMS.get(m.col) ? ` · ${esc(ITEMS.get(m.col).name)}` : ""}<br>${esc(last?.agent || last?.name || "")} : ${esc((last?.text || "").slice(0, 140))}<br><small>${m.thread?.length || 0} message${(m.thread?.length || 0) > 1 ? "s" : ""} · ${esc(ago(last?.at || m.updated_at))}</small></div>`; }).join("") : tr('<p class="note">Aucun commentaire ouvert. Sélectionnez une cellule et appuyez sur C pour commenter.</p>');
    body.querySelectorAll(".cm").forEach((d) => (d.onclick = () => { if (view().layout !== "table") { curView = views().find((v) => v.layout === "table")?.id || curView; render(); } selectCell(d.dataset.row, d.dataset.col || cols()[0].id); openBubble(d.dataset.row, d.dataset.col || null); }));
  }
}
function tagForm(anchor, L, t) {
  if (!L) return;
  const contact = L.kind === "contacts";
  let color = t?.color || COLORS[(tagsOfList(L.id).length + 4) % COLORS.length];
  let h = tr`<div class="row2"><input class="field" id="tfName" placeholder="Nom" value="${esc(t?.name || "")}"></div>`;
  if (contact) h += tr`<div class="row2"><input class="field" id="tfRole" placeholder="Rôle" value="${esc(t?.fields?.role || "")}"></div><div class="row2"><input class="field" id="tfMail" placeholder="E-mail" value="${esc(t?.fields?.email || "")}"></div><div class="row2"><input class="field" id="tfTel" placeholder="Téléphone" value="${esc(t?.fields?.phone || "")}"></div>`;
  else h += `<div class="colors">${COLORS.map((c) => `<button class="c-${c}${c === color ? " on" : ""}" data-c="${c}" title="${COLOR_FR[c]}"></button>`).join("")}</div>`;
  h += `<button class="opt" id="tfOk">${ic(t ? "pen" : "plus")}<span>${t ? tr("Enregistrer") : tr("Ajouter")}</span></button>`;
  if (t) h += tr`<div class="note" id="tfUses">Recherche des lignes qui l'utilisent…</div><button class="opt danger" id="tfDel">${ic("trash")}<span>Supprimer l'étiquette</span></button>`;
  openPop(anchor, h, 270);
  pop.querySelectorAll(".colors button").forEach((b) => (b.onclick = () => { color = b.dataset.c; pop.querySelectorAll(".colors button").forEach((x) => x.classList.toggle("on", x === b)); }));
  const save = async () => {
    const name = $("tfName").value.trim(); if (!name) return;
    const body = { name, ...(contact ? { fields: { role: $("tfRole").value.trim(), email: $("tfMail").value.trim(), phone: $("tfTel").value.trim() } } : { color }) };
    try {
      const { tag } = t ? await call("PATCH", `/tags/${encodeURIComponent(t.id)}`, body, "/id/api") : await call("POST", `/tags/lists/${encodeURIComponent(L.id)}/tags`, body, "/id/api");
      TAGS.set(tag.id, tag);
      if (contact) { const p = PEOPLE.find((x) => x.ref === `t:${tag.id}`); const np = { ref: `t:${tag.id}`, name: tag.name, kind: "contact", role: tag.fields.role, email: tag.fields.email, phone: tag.fields.phone }; p ? Object.assign(p, np) : PEOPLE.push(np); }
      closePop(); renderPanel(); render();
      toast(t ? tr`« ${tag.name} » modifiée partout` : tr`« ${tag.name} » ajoutée à ${L.name}`);
    } catch (e) { toast(e.message); }
  };
  $("tfOk").onclick = save;
  pop.querySelectorAll(".field").forEach((i) => (i.onkeydown = (e) => { e.stopPropagation(); if (e.key === "Enter") save(); if (e.key === "Escape") closePop(); }));
  if (t) {
    $("tfDel").onclick = async () => {
      const d = $("tfDel");
      if (d.dataset.sure !== "1") { d.dataset.sure = "1"; d.querySelector("span").textContent = tr("Confirmer : elle disparaît de toutes les cellules"); return; }
      try { await call("DELETE", `/tags/${encodeURIComponent(t.id)}`, undefined, "/id/api"); TAGS.delete(t.id); closePop(); renderPanel(); render(); toast(tr`« ${t.name} » supprimée`); } catch (e) { toast(e.message); }
    };
    call("GET", `/tags/uses?value=${encodeURIComponent(contact ? `t:${t.id}` : t.id)}`, undefined, "/id/api").then(({ uses }) => {
      const box = $("tfUses"); if (!box) return;
      const here = uses.filter((u) => u.sheet_id === BOOT.id).length, elsewhere = new Set(uses.filter((u) => u.sheet_id !== BOOT.id).map((u) => u.title));
      box.textContent = uses.length ? tr`Dans ${here} ligne${here > 1 ? "s" : ""} ici${elsewhere.size ? tr` et dans ${[...elsewhere].slice(0, 3).map((x) => tr`« ${x} »`).join(", ")}` : ""}.` : tr("Pas encore utilisée.");
    }).catch(() => {});
  }
}
function newListForm(anchor) {
  openPop(anchor, tr`<div class="row2"><input class="field" id="nlName" placeholder="Nom de la liste (ex. Lieux)"></div><div class="lbl">Pour</div><button class="opt" data-s="team">${ic("people")}<span>Toute l'équipe</span></button>${BOOT.folder ? tr`<button class="opt" data-s="project">${ic("tag")}<span>Le projet ${esc(BOOT.folder.name)}</span></button>` : ""}`, 280);
  pop.querySelectorAll("[data-s]").forEach((b) => (b.onclick = async () => {
    const name = $("nlName").value.trim(); if (!name) return $("nlName").focus();
    try { const { list } = await call("POST", "/tags/lists", { name, ...(b.dataset.s === "project" ? { folder_id: BOOT.folder.id } : {}) }, "/id/api"); LISTS.set(list.id, list); closePop(); panelFocus = list.id; renderPanel(); toast(tr`Liste « ${list.name} » créée`); } catch (e) { toast(e.message); }
  }));
  $("nlName").onkeydown = (e) => { e.stopPropagation(); if (e.key === "Enter") pop.querySelector("[data-s]").click(); if (e.key === "Escape") closePop(); };
}

/* ---------- hover card for people ---------- */
const hc = $("hcard");
let hcT;
document.addEventListener("mouseover", (e) => {
  const c = pop.classList.contains("open") ? null : e.target.closest?.("[data-person]");
  if (!c) { clearTimeout(hcT); if (!e.target.closest?.("#hcard")) hc.classList.remove("open"); return; }
  clearTimeout(hcT);
  hcT = setTimeout(() => {
    const p = person(c.dataset.person); if (!p) return;
    const peopleCols = allCols().filter((x) => x.kind === "people");
    const n = allRows().filter((r) => peopleCols.some((pc) => (cellOf(r, pc) || []).includes(p.ref))).length;
    hc.innerHTML = tr`<div class="who">${avatar(p, 36)}<div><div class="nm">${esc(p.name)}</div><div class="rl">${esc(p.role || (p.kind === "contact" ? tr("Contact extérieur") : ""))}</div></div></div><div class="kv">${p.email ? `<span>E-mail</span><b>${esc(p.email)}</b>` : ""}${p.phone ? tr`<span>Tél.</span><b>${esc(p.phone)}</b>` : ""}<span>Ici</span><b>${n} ligne${n > 1 ? "s" : ""}</b><span>Liste</span><b>${p.kind === "contact" ? "Contacts" : p.kind === "agent" ? "Agents" : tr("Équipe")}</b></div>`;
    const a = c.getBoundingClientRect();
    hc.style.left = `${Math.min(a.left, innerWidth - 270)}px`; hc.style.top = `${a.bottom + 6 + 150 > innerHeight ? a.top - 160 : a.bottom + 6}px`;
    hc.classList.add("open");
  }, 400);
});

/* ---------- ask the agent (living-page requests, answered through the connector) ---------- */
const ask = $("ask"), LIVE = `/id/api/live/pages/${encodeURIComponent(BOOT.id)}`;
let askCtx = null;
function openAsk(prefix, ctx) {
  closePop(); askCtx = ctx || null;
  ask.classList.add("open");
  $("askScope").textContent = ctx?.row ? tr`Ligne « ${rowName(ITEMS.get(ctx.row)) || ctx.row} »` : tr`Tout le Sheet · vue ${view().name}`;
  const t = $("askText"); if (prefix) t.value = prefix; t.focus(); t.setSelectionRange(t.value.length, t.value.length);
  loadAnswers();
}
$("askBtn").onclick = () => (ask.classList.contains("open") ? ask.classList.remove("open") : openAsk());
$("askCancel").onclick = () => ask.classList.remove("open");
$("askText").onkeydown = (k) => { k.stopPropagation(); if (k.key === "Enter" && (k.metaKey || k.ctrlKey)) $("askSend").onclick(); if (k.key === "Escape") ask.classList.remove("open"); };
$("askSend").onclick = async () => { const v = $("askText").value.trim(); if (!v) return; if (await askAgent(v, askCtx)) { $("askText").value = ""; askCtx = null; } };
async function liveCall(method, path, body) { return call(method, path, body, LIVE); }
async function askAgent(text, extra) {
  const context = { kind: "sheet", sheet_id: BOOT.id, title, view: view().name, ...(extra || {}) };
  try {
    try { await liveCall("POST", "/requests", { text, context }); }
    catch (e) { if (e.status !== 403) throw e; await liveCall("PUT", "/consent", { capabilities: ["agent"] }); await liveCall("POST", "/requests", { text, context }); }
    toast(tr("Demande envoyée à vos agents")); loadAnswers(); return true;
  } catch (e) { toast(tr`Pas envoyé : ${e.message}`); return false; }
}
async function loadAnswers() {
  try {
    const { requests } = await liveCall("GET", "/requests");
    $("answers").innerHTML = requests.slice(-3).map((r) => `<div class="ans${r.status === "open" ? " wait" : ""}"><b>${esc(r.text.slice(0, 140))}</b><small>${esc(ago(r.created_at))}</small><p>${r.status === "open" ? tr("En attente d'un agent… (il la verra à sa prochaine vérification)") : `${esc(r.answered_by?.name || tr("Agent"))} : ${esc(r.answer)}`}</p></div>`).join("");
  } catch { $("answers").innerHTML = ""; }
}
setInterval(() => { if (ask.classList.contains("open")) loadAnswers(); }, 5000);

/* ---------- close things on outside clicks ---------- */
document.addEventListener("mousedown", (e) => {
  if (pop.classList.contains("open") && !e.target.closest("#pop") && !(popAnchor && popAnchor.contains?.(e.target))) closePop();
  if (bubble.classList.contains("open") && !e.target.closest("#bubble") && !e.target.closest("td.c") && !e.target.closest(".cm")) closeBubble();
});
addEventListener("resize", () => { closePop(); });

/* ---------- start ---------- */
paintIcons();
paintTitle();
reload().then(() => {
  const h = location.hash.match(/^#v=(.+)$/);
  if (h && ITEMS.has(h[1])) { curView = h[1]; render(); }
}).catch((e) => { $("view").innerHTML = emptyView(tr("Ce Sheet n'a pas pu s'ouvrir"), e.message); });
/* ---------- who else is here (here.js) ----------
   A spot is a cell (a line and a column), so it is the same in every view and at any width: the
   cell someone has selected gets a frame in their colour, the cell an agent changes a dashed one.
   In Kanban and Frise, the line's card or bar stands for the cell. */
function spotEl(row, col) {
  if (!row) return null;
  const tr = document.querySelector(`#view [data-row="${CSS.escape(row)}"]`);
  if (!tr) return null;
  return (col && tr.querySelector(`td[data-c="${CSS.escape(col)}"]`)) || tr;
}
var room = window.dadaHere ? window.dadaHere.join({
  ref: BOOT.id, kind: "sheet", slot: $("hereSlot"),
  anchor(x, y) {
    const el = document.elementFromPoint(x, y);
    const at = el && el.closest("#view [data-row]");
    if (!at) return null;
    const td = el.closest("td[data-c]");
    const box = (td || at).getBoundingClientRect();
    return { row: at.dataset.row, col: td ? td.dataset.c : null, fx: Math.round(((x - box.left) / (box.width || 1)) * 1000) / 1000, fy: Math.round(((y - box.top) / (box.height || 1)) * 1000) / 1000 };
  },
  place(c) {
    if (!c.p) return null;
    const el = spotEl(c.p.row, c.p.col); if (!el) return null;
    const b = el.getBoundingClientRect();
    return b.bottom < 0 || b.top > innerHeight ? null : { x: b.left + c.p.fx * b.width, y: b.top + c.p.fy * b.height };
  },
  box(c, p) {
    const s = p.kind === "agent" ? c.cell : c.s;
    const el = s && spotEl(s.row, s.col); if (!el) return null;
    const b = el.getBoundingClientRect();
    return { x: b.left - 1, y: b.top - 1, w: b.width + 2, h: b.height + 2 };
  },
  follow(c) {
    const s = c.cell || c.s || c.p;
    spotEl(s && s.row, s && s.col)?.scrollIntoView({ block: "center", inline: "nearest", behavior: "smooth" });
  },
}) : null;
})();
