/* Dada Page media library in the browser. Plain script, no build step.
 * Data comes from core (/id/api/mediatheque, see core/src/mediatheque-routes.ts); bytes go up through
 * /id/api/media/uploads in parts. A project opens on cards (one per tag, grouped by list), the
 * person narrows down with filters, then opens one media in the viewer. */
(() => {
"use strict";
const BOOT = JSON.parse(document.getElementById("boot").textContent);
const $ = (id) => document.getElementById(id);
const API = "/id/api/mediatheque";

/* ---------- icons (same line as the other Dada apps) ---------- */
const P = {
  back: '<path d="M 14.625 9 H 3.375"/><path d="M 7.875 4.5 L 4.25 8.125 A 1.25 1.25 0 0 0 4.25 9.875 L 7.875 13.5"/>',
  left: '<path d="M 11 4 L 6 9 L 11 14"/>',
  down: '<path d="M 5 7 L 9 11 L 13 7"/>',
  up: '<path d="M 5 11 L 9 7 L 13 11"/>',
  right: '<path d="M 7 4 L 12 9 L 7 14"/>',
  plus: '<path d="M 9 4.375 V 13.625 M 4.375 9 H 13.625"/>',
  x: '<path d="M 4.75 4.75 L 13.25 13.25 M 13.25 4.75 L 4.75 13.25"/>',
  moon: '<path d="M 9 2.125 A 6.875 6.875 0 1 0 15.875 9 A 5.25 5.25 0 0 1 9 2.125 Z"/>',
  go: '<path d="M 6.5 11.5 L 12 6 M 7.25 5.75 H 12.25 V 10.75"/>',
  download: '<path d="M 9 3 V 11 M 5.75 7.75 L 9 11 L 12.25 7.75 M 3.5 14.5 H 14.5"/>',
  info: '<rect x="2.5" y="3.5" width="13" height="11" rx="2"/><path d="M 10.5 3.5 V 14.5"/>',
  search: '<circle cx="8" cy="8" r="4.75"/><path d="M 11.5 11.5 L 15 15"/>',
  filter: '<path d="M 3 5 H 15"/><path d="M 5.5 9 H 12.5"/><path d="M 7.5 13 H 10.5"/>',
  expand: '<path d="M 10.5 3.5 H 14.5 V 7.5 M 14.5 3.5 L 10 8 M 7.5 14.5 H 3.5 V 10.5 M 3.5 14.5 L 8 10"/>',
  sliders: '<path d="M 3 6 H 9.5 M 13.5 6 H 15 M 3 12 H 4.5 M 8.5 12 H 15"/><circle cx="11.5" cy="6" r="2"/><circle cx="6.5" cy="12" r="2"/>',
  sort: '<path d="M 5.5 3.5 V 14.5"/><path d="M 3 12 L 5.5 14.5 L 8 12"/><path d="M 12.5 14.5 V 3.5"/><path d="M 10 6 L 12.5 3.5 L 15 6"/>',
  group: '<rect x="2.75" y="3" width="12.5" height="4.5" rx="1.25"/><rect x="2.75" y="10.5" width="12.5" height="4.5" rx="1.25"/>',
  tag: '<path d="M 2.75 6.25 L 6.25 2.75 H 14.25 A 1 1 0 0 1 15.25 3.75 V 11.75 L 11.75 15.25 A 1 1 0 0 1 10.35 15.25 L 2.75 7.65 A 1 1 0 0 1 2.75 6.25 Z" transform="translate(18 0) scale(-1 1)"/><circle cx="6.5" cy="6.5" r="1.1" fill="currentColor" stroke="none"/>',
  status: '<circle cx="9" cy="9" r="6.25"/><path d="M 9 2.75 A 6.25 6.25 0 0 1 9 15.25 Z" fill="currentColor" stroke="none"/>',
  folder: '<path d="M 2.75 5 A 1.5 1.5 0 0 1 4.25 3.5 H 7 L 8.5 5 H 13.75 A 1.5 1.5 0 0 1 15.25 6.5 V 13 A 1.5 1.5 0 0 1 13.75 14.5 H 4.25 A 1.5 1.5 0 0 1 2.75 13 Z"/>',
  trash: '<path d="M 3.5 5 H 14.5"/><path d="M 7 5 V 3.5 H 11 V 5"/><path d="M 5 5 L 5.75 14.5 A 1 1 0 0 0 6.75 15.5 H 11.25 A 1 1 0 0 0 12.25 14.5 L 13 5"/>',
  check: '<path d="M 4.5 9.5 L 7.5 12.5 L 13.5 5.5"/>',
  play: '<path d="M 6 4 L 14 9 L 6 14 Z" fill="currentColor"/>',
  sound: '<path d="M 3 7 H 6 L 10 3.5 V 14.5 L 6 11 H 3 Z"/><path d="M 12.5 6.5 A 3.5 3.5 0 0 1 12.5 11.5"/>',
  image: '<rect x="2.75" y="3.25" width="12.5" height="11.5" rx="2"/><circle cx="6.75" cy="7.25" r="1.25"/><path d="M 2.75 12.5 L 6.5 9.5 L 9.5 12 L 12 10 L 15.25 12.75"/>',
  file: '<path d="M 5 2.5 H 10.5 L 13.5 5.5 V 14 A 1.5 1.5 0 0 1 12 15.5 H 5 A 1.5 1.5 0 0 1 3.5 14 V 4 A 1.5 1.5 0 0 1 5 2.5 Z"/><path d="M 10.5 2.5 V 5.5 H 13.5"/>',
};
const svg = (n) => `<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round">${P[n] || ""}</svg>`;
const ic = (n) => `<i data-i="${n}">${svg(n)}</i>`;
const paintIcons = (root = document) => root.querySelectorAll("i[data-i]").forEach((i) => { if (!i.innerHTML.trim()) i.innerHTML = svg(i.dataset.i); });

/* ---------- small helpers ---------- */
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const COLORS = new Set(["gray", "brown", "orange", "yellow", "green", "blue", "purple", "pink", "red"]);
const col = (c) => (COLORS.has(c) ? c : "gray");
const pill = (t, extra = "") => `<span class="pill c-${col(t.color)} ${extra}" data-tag="${esc(t.id)}">${esc(t.name)}</span>`;
const dec = (n, max) => n.toLocaleString(LOCALE, { minimumFractionDigits: max ? 0 : 1, maximumFractionDigits: 1 });
const bytes = (n) => (n >= 1e12 ? tr`${dec(n / 1e12, true)} To` : n >= 1e9 ? tr`${dec(n / 1e9)} Go` : n >= 1e6 ? tr`${Math.round(n / 1e6)} Mo` : tr`${Math.max(1, Math.round(n / 1e3))} ko`);
const dur = (s) => { s = Math.round(s || 0); const m = Math.floor(s / 60); return `${m}:${String(s % 60).padStart(2, "0")}`; };
const day = (iso) => (iso ? new Date(iso).toLocaleDateString(LOCALE, { day: "numeric", month: "short", year: new Date(iso).getFullYear() === new Date().getFullYear() ? undefined : "numeric" }) : "");
const KIND = { image: "Photos", video: tr("Vidéos"), audio: tr("Sons"), pdf: "PDF", other: tr("Autres") };
const KIND1 = { image: "photo", video: tr("vidéo"), audio: "son", pdf: "PDF", other: "fichier" };
const SORTS = { new: tr("Récents"), old: tr("Anciens"), taken: tr("Date de prise de vue"), name: tr("Nom") };

async function call(path, opts = {}) {
  const res = await fetch(path, { credentials: "same-origin", headers: opts.body ? { "content-type": "application/json" } : {}, ...opts, body: opts.body ? JSON.stringify(opts.body) : undefined });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(out.error || tr`Erreur ${res.status}`);
  return out;
}
let toastT;
function toast(text) { const t = $("toast"); t.textContent = text; t.classList.add("on"); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove("on"), 2600); }

/* ---------- theme ---------- */
// Inside the app's frame, the app sets our colour scheme; alone, the person picks it.
const EMBED = !!BOOT.embed;
const EMB = EMBED ? "&embed=1" : "";
if (EMBED) document.documentElement.classList.add("embed");
const savedTheme = EMBED ? null : localStorage.getItem("dada-theme");
if (savedTheme) document.documentElement.dataset.theme = savedTheme;
$("themeBtn").onclick = () => {
  const dark = document.documentElement.dataset.theme ? document.documentElement.dataset.theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
  const next = dark ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  localStorage.setItem("dada-theme", next);
};

/* ---------- state, kept in the address ---------- */
const url = new URL(location.href);
const S = { folder: BOOT.folder, size: Number(localStorage.getItem("dada-mtq-size")) || 170 };
function readUrl() {
  const p = new URL(location.href).searchParams;
  S.view = p.get("view") === "cards" ? "cards" : "all";
  S.q = p.get("q") || "";
  S.kind = p.get("kind") || "";
  // "upload" = sent to the library, "page" = found in the project's pages.
  S.source = ["upload", "page"].includes(p.get("source")) ? p.get("source") : "";
  S.status = p.get("status") || "";
  S.tags = (p.get("tags") || "").split(",").filter(Boolean);
  S.untagged = p.get("untagged") === "1";
  S.by = p.get("by") || "";
  S.sort = p.get("sort") || "new";
}
readUrl();
let LISTS = { lists: [], tags: [], status_list: "" };
const tagById = (id) => LISTS.tags.find((t) => t.id === id);
const listName = (id) => LISTS.lists.find((l) => l.id === id)?.name || (id === "status" ? tr("Statut") : id === "folder" ? tr("Dossier") : "");
const statusTags = () => LISTS.tags.filter((t) => t.list_id === LISTS.status_list);
const tagLists = () => LISTS.lists.filter((l) => l.kind === "tag" && l.id !== LISTS.status_list);

function syncUrl(push = false) {
  const open = cur && !$("viewer").hidden;
  const u = new URL(open && FULL ? `/id/mediatheque/m/${encodeURIComponent(cur.id)}` : "/id/mediatheque", location.origin);
  if (open && !FULL) u.searchParams.set("peek", cur.id);
  if (S.folder) u.searchParams.set("folder", S.folder);
  if (S.view !== "all") u.searchParams.set("view", S.view);
  if (S.q) u.searchParams.set("q", S.q);
  if (S.kind) u.searchParams.set("kind", S.kind);
  if (S.source) u.searchParams.set("source", S.source);
  if (S.status) u.searchParams.set("status", S.status);
  if (S.tags.length) u.searchParams.set("tags", S.tags.join(","));
  if (S.untagged) u.searchParams.set("untagged", "1");
  if (S.by) u.searchParams.set("by", S.by);
  if (S.sort !== "new") u.searchParams.set("sort", S.sort);
  if (EMBED) u.searchParams.set("embed", "1");
  history[push ? "pushState" : "replaceState"]({}, "", u);
  tellFrame();
}
const SOURCE = { upload: tr("Envoyés"), page: tr("Dans les pages") };
const filtered = () => !!(S.q || S.kind || S.source || S.status || S.tags.length || S.untagged);
function query(extra = {}) {
  const p = new URLSearchParams();
  if (S.folder) p.set("folder", S.folder);
  if (S.q) p.set("q", S.q);
  if (S.kind) p.set("kind", S.kind);
  if (S.source) p.set("source", S.source);
  if (S.status) p.set("status", S.status);
  if (S.tags.length) p.set("tags", S.tags.join(","));
  if (S.untagged) p.set("untagged", "1");
  p.set("sort", S.sort);
  for (const [k, v] of Object.entries(extra)) p.set(k, String(v));
  return p.toString();
}

/* Tell the app's frame where we are, like the other core pages do. */
function tellFrame() {
  if (!EMBED || parent === window) return;
  try { parent.postMessage({ type: "dada-core-nav", path: location.pathname + location.search, title: document.title, up: null }, location.origin); } catch { /* another origin */ }
}

/* ---------- header ---------- */
const here = BOOT.path.length ? BOOT.path[BOOT.path.length - 1] : null;
$("back").href = BOOT.back;
$("crumb").innerHTML = tr("<b>Médias</b>");
// In the frame the app already names the page. The project is a filter; a sub-folder shows as a chip (see drawChips).
if (EMBED) $("back").hidden = $("themeBtn").hidden = $("crumb").hidden = true;
$("projLbl").textContent = BOOT.path[0]?.name || tr("Tous les projets");
$("projBtn").classList.toggle("active", !!here);
$("q").value = S.q;
// The search is a magnifying glass that opens on click, and stays open while it holds words.
const drawSearch = () => $("search").classList.toggle("open", !!$("q").value || document.activeElement === $("q"));
$("q").onfocus = $("q").onblur = drawSearch;
drawSearch();
document.addEventListener("keydown", (e) => {
  if (e.key !== "/" || e.metaKey || e.ctrlKey || !$("viewer").hidden || !$("up").hidden || e.target.matches("input,textarea,select,[contenteditable]")) return;
  e.preventDefault();
  $("q").focus();
});
let qT;
$("q").oninput = () => { clearTimeout(qT); qT = setTimeout(() => { S.q = $("q").value.trim(); if (S.q && S.view === "cards") S.view = "all"; render(); }, 250); };
if (!BOOT.can_edit) $("addBtn").hidden = true;
document.querySelectorAll(".tab").forEach((b) => (b.onclick = () => { S.view = b.dataset.view; if (S.view === "cards") { clearFilters(); S.by = ""; } render(true); }));
function clearFilters() { Object.assign(S, { q: "", kind: "", source: "", status: "", tags: [], untagged: false }); $("q").value = ""; drawSearch(); }
document.documentElement.style.setProperty("--tile", `${S.size}px`);
function setSize(px) { S.size = px; document.documentElement.style.setProperty("--tile", `${px}px`); localStorage.setItem("dada-mtq-size", String(px)); }

/* ---------- popover menus ---------- */
const pop = $("pop");
let popFor = null;
function openPop(anchor, html, bind) {
  if (popFor === anchor && pop.classList.contains("on")) return closePop();
  closePop();
  pop.innerHTML = html;
  paintIcons(pop);
  pop.classList.add("on");
  const r = anchor.getBoundingClientRect();
  const w = pop.offsetWidth;
  const h = pop.offsetHeight;
  // A button on the right half opens its menu along its right edge.
  const left = r.left > innerWidth / 2 ? r.right - w : r.left;
  pop.style.left = `${Math.max(8, Math.min(left, innerWidth - w - 8))}px`;
  pop.style.top = `${r.bottom + h + 8 > innerHeight ? Math.max(8, r.top - h - 4) : r.bottom + 4}px`;
  popFor = anchor;
  anchor.classList.add("open");
  bind?.(pop);
  pop.querySelector("input")?.focus();
}
function closePop() { pop.classList.remove("on"); popFor?.classList.remove("open"); popFor = null; }
document.addEventListener("mousedown", (e) => { if (pop.classList.contains("on") && !pop.contains(e.target) && e.target !== popFor && !popFor?.contains(e.target)) closePop(); });
// A click in the app around the frame closes the menu too.
window.addEventListener("blur", () => { if (EMBED) closePop(); });

const mi = (attrs, label, { icon, on, k } = {}) => `<button class="mi" ${attrs}>${on !== undefined ? `<span class="tick">${on ? ic("check") : ""}</span>` : icon ? ic(icon) : ""}<span>${label}</span>${k !== undefined ? `<span class="k">${esc(k)}</span>` : ""}</button>`;

/* Every filter in one menu. It stays open, so several can be picked in a row. */
const opt = (attrs, html, on) => `<button class="opt-b${on ? " on" : ""}" ${attrs} aria-pressed="${!!on}">${html}</button>`;
const hasFolders = () => BOOT.path.length > 1 || (here && BOOT.folders.some((f) => f.parent_id === here.id));
function filterHtml() {
  const sec = (name, body) => (body ? `<div class="mh">${esc(name)}</div><div class="opts">${body}</div>` : "");
  return tr`<div class="ph2"><b>Filtrer</b>${filtered() ? tr('<button class="lnk" data-clear="1">Tout effacer</button>') : ""}</div>`
    + (hasFolders() ? sec(tr("Dossier"), opt('data-folder="1"', `${ic("folder")}${esc(BOOT.path.length > 1 ? here.name : tr("Tout le projet"))}${ic("down")}`, BOOT.path.length > 1)) : "")
    + sec("Type", Object.entries(KIND).map(([k, v]) => opt(`data-k="${k}"`, v, S.kind === k)).join(""))
    + sec(tr("Provenance"), Object.entries(SOURCE).map(([k, v]) => opt(`data-src="${k}"`, v, S.source === k)).join(""))
    + sec(tr("Statut"), statusTags().map((t) => opt(`data-st="${esc(t.id)}"`, esc(t.name), S.status === t.id)).join(""))
    + tagLists().map((l) => sec(l.name, LISTS.tags.filter((t) => t.list_id === l.id).slice(0, 60).map((t) => opt(`data-t="${esc(t.id)}"`, esc(t.name), S.tags.includes(t.id))).join(""))).join("")
    + sec(tr("Rangement"), opt('data-un="1"', tr("À trier, sans étiquette"), S.untagged));
}
function bindFilter(p) {
  const on = (sel, fn) => p.querySelectorAll(sel).forEach((b) => (b.onclick = () => {
    fn(b.dataset);
    if (S.view === "cards" && filtered()) S.view = "all";
    render(false, true);
    const top = p.scrollTop;
    p.innerHTML = filterHtml();
    p.scrollTop = top;
    bindFilter(p);
  }));
  const flip = (key, v) => { S[key] = S[key] === v ? "" : v; };
  on("[data-clear]", clearFilters);
  on("[data-k]", (d) => flip("kind", d.k));
  on("[data-src]", (d) => flip("source", d.src));
  on("[data-st]", (d) => flip("status", d.st));
  on("[data-t]", (d) => { S.tags = S.tags.includes(d.t) ? S.tags.filter((x) => x !== d.t) : [...S.tags, d.t]; });
  on("[data-un]", () => { S.untagged = !S.untagged; });
  p.querySelectorAll("[data-folder]").forEach((b) => (b.onclick = () => { closePop(); folderPicker($("filterBtn"), goFolder, tr("Voir le dossier")); }));
}
const projMenu = () => mi('data-p=""', tr("Tous les projets"), { on: !here }) + '<div class="sep"></div>'
  + [...BOOT.projects].sort((a, b) => a.name.localeCompare(b.name, "fr")).map((p) => mi(`data-p="${esc(p.id)}"`, esc(p.name), { on: BOOT.path[0]?.id === p.id })).join("");
$("projBtn").onclick = (e) => openPop(e.currentTarget, projMenu(), (p) => p.querySelectorAll("[data-p]").forEach((b) => (b.onclick = () => { closePop(); goFolder(b.dataset.p); })));
$("filterBtn").onclick = (e) => openPop(e.currentTarget, filterHtml(), bindFilter);
/** Another project or folder ("" = all projects). The other filters stay, but tags belong to one project. */
function goFolder(id) {
  const u = new URL(location.href);
  if (id) u.searchParams.set("folder", id);
  else u.searchParams.delete("folder");
  for (const k of ["view", "tags", "by", "peek"]) u.searchParams.delete(k);
  location.href = u.pathname + u.search;
}

/* How the media are shown: in rows or not, in which order, how big. */
function showHtml() {
  const by = [["", tr("Rien")], ...tagLists().map((l) => [l.id, l.name]), ["status", tr("Statut")], ["folder", tr("Dossier")]];
  return tr`<div class="mh">Regrouper par</div><div class="opts">${by.map(([id, n]) => opt(`data-g="${esc(id)}"`, esc(n), S.by === id)).join("")}</div>
    <div class="mh">Trier par</div><div class="opts">${Object.entries(SORTS).map(([k, v]) => opt(`data-s="${k}"`, v, S.sort === k)).join("")}</div>
    <div class="mh">Taille des vignettes</div><div class="size"><input type="range" id="size" min="110" max="320" step="10" aria-label="Taille des vignettes"></div>`;
}
function bindShow(p) {
  const on = (sel, fn) => p.querySelectorAll(sel).forEach((b) => (b.onclick = () => { fn(b.dataset); if (S.view === "cards") S.view = "all"; render(false, true); p.innerHTML = showHtml(); bindShow(p); }));
  on("[data-g]", (d) => { S.by = d.g; });
  on("[data-s]", (d) => { S.sort = d.s; });
  const size = p.querySelector("#size");
  size.value = String(S.size);
  size.oninput = () => setSize(Number(size.value));
}
$("showBtn").onclick = (e) => openPop(e.currentTarget, showHtml(), bindShow);

/* Tag picker: search, pick an existing tag, or create one in a list. */
function tagPicker(anchor, { title = tr("Étiqueter"), chosen = [], onPick }) {
  const draw = (q) => {
    const n = q.trim().toLowerCase();
    const rows = [];
    for (const l of tagLists()) {
      const ts = LISTS.tags.filter((t) => t.list_id === l.id && (!n || t.name.toLowerCase().includes(n)));
      if (!ts.length) continue;
      rows.push(`<div class="mh">${esc(l.name)}</div>`);
      for (const t of ts.slice(0, 40)) rows.push(mi(`data-t="${esc(t.id)}"`, pill(t), { on: chosen.includes(t.id) }));
    }
    if (q.trim() && BOOT.can_edit) {
      rows.push('<div class="sep"></div>');
      for (const l of tagLists().slice(0, 6)) rows.push(mi(`data-new="${esc(l.name)}"`, tr`Créer « ${esc(q.trim())} » dans ${esc(l.name)}`, { icon: "plus" }));
      if (!tagLists().length) rows.push(mi(`data-new="${tr("Étiquettes")}"`, tr`Créer « ${esc(q.trim())} »`, { icon: "plus" }));
    }
    if (!rows.length) rows.push(tr('<div class="mh">Pas encore d\'étiquettes. Tapez un nom pour en créer une.</div>'));
    return rows.join("");
  };
  openPop(anchor, tr`<div class="mh">${esc(title)}</div><input class="txt" id="tagQ" placeholder="Chercher ou créer"><div id="tagRows">${draw("")}</div>`, (p) => {
    const q = p.querySelector("#tagQ");
    const bindRows = () => {
      paintIcons(p);
      p.querySelectorAll("[data-t]").forEach((b) => (b.onclick = () => { closePop(); onPick(b.dataset.t); }));
      p.querySelectorAll("[data-new]").forEach((b) => (b.onclick = () => { closePop(); onPick({ list: b.dataset.new, name: q.value.trim() }); }));
    };
    q.oninput = () => { p.querySelector("#tagRows").innerHTML = draw(q.value); bindRows(); };
    q.onkeydown = (e) => { if (e.key === "Enter") p.querySelector("[data-t],[data-new]")?.click(); if (e.key === "Escape") closePop(); };
    bindRows();
  });
}
function statusPicker(anchor, current, onPick) {
  openPop(anchor, tr`<div class="mh">Statut</div>${statusTags().map((t) => mi(`data-s="${esc(t.id)}"`, pill(t), { on: current === t.id })).join("")}<div class="sep"></div>${mi('data-s=""', tr("Sans statut"), { on: !current })}`, (p) =>
    p.querySelectorAll("[data-s]").forEach((b) => (b.onclick = () => { closePop(); onPick(b.dataset.s || null); })));
}
function folderPicker(anchor, onPick, title = tr("Déplacer vers")) {
  const byParent = new Map();
  for (const f of BOOT.folders) byParent.set(f.parent_id || "", [...(byParent.get(f.parent_id || "") || []), f]);
  const root = here ? BOOT.path[0].id : "";
  const out = [];
  const walk = (pid, depth) => { for (const f of (byParent.get(pid) || []).sort((a, b) => a.name.localeCompare(b.name, "fr"))) { out.push(mi(`data-f="${esc(f.id)}" style="padding-left:${8 + depth * 14}px"`, esc(f.name), { icon: "folder" })); walk(f.id, depth + 1); } };
  if (root) { const r = BOOT.folders.find((f) => f.id === root); if (r) out.push(mi(`data-f="${esc(r.id)}"`, esc(r.name), { icon: "folder" })); walk(root, 1); } else walk("", 0);
  openPop(anchor, `<div class="mh">${title}</div>${out.join("")}`, (p) => p.querySelectorAll("[data-f]").forEach((b) => (b.onclick = () => { closePop(); onPick(b.dataset.f); })));
}

/* ---------- filter chips ---------- */
function drawChips() {
  const c = [];
  if (BOOT.path.length > 1) c.push(tr`<span class="chip">Dossier : ${esc(here.name)}<button data-x="folder" aria-label="Revenir à tout le projet">${ic("x")}</button></span>`);
  if (S.kind) c.push(`<span class="chip">${KIND[S.kind]}<button data-x="kind">${ic("x")}</button></span>`);
  if (S.source) c.push(`<span class="chip">${SOURCE[S.source]}<button data-x="source">${ic("x")}</button></span>`);
  if (S.status) { const t = tagById(S.status); c.push(`<span class="chip">Statut : ${esc(t?.name || "?")}<button data-x="status">${ic("x")}</button></span>`); }
  for (const id of S.tags) { const t = tagById(id); c.push(`<span class="chip">${t ? `${esc(listName(t.list_id))} : ${esc(t.name)}` : tr("Étiquette")}<button data-x="tag" data-id="${esc(id)}">${ic("x")}</button></span>`); }
  if (S.untagged) c.push(tr`<span class="chip">À trier<button data-x="untagged">${ic("x")}</button></span>`);
  if (S.q) c.push(tr`<span class="chip">« ${esc(S.q)} »<button data-x="q">${ic("x")}</button></span>`);
  const n = (S.kind ? 1 : 0) + (S.source ? 1 : 0) + (S.status ? 1 : 0) + S.tags.length + (S.untagged ? 1 : 0);
  $("filterN").textContent = n || "";
  $("filterN").hidden = !n;
  $("filterBtn").classList.toggle("active", n > 0);
  if (filtered()) c.push(tr('<button class="lnk" data-x="all">Tout effacer</button><span class="found" id="found"></span>'));
  $("chips").innerHTML = c.join("");
  $("chips").querySelectorAll("[data-x]").forEach((b) => (b.onclick = () => {
    const x = b.dataset.x;
    if (x === "folder") return goFolder(BOOT.path[0].id);
    if (x === "all") clearFilters();
    if (x === "kind") S.kind = "";
    if (x === "source") S.source = "";
    if (x === "status") S.status = "";
    if (x === "untagged") S.untagged = false;
    if (x === "q") { S.q = ""; $("q").value = ""; drawSearch(); }
    if (x === "tag") S.tags = S.tags.filter((t) => t !== b.dataset.id);
    render();
  }));
}

/* ---------- tiles ---------- */
const thumbOf = (m) => m.thumb_url || (m.kind === "image" ? m.preview_url : null);
function tile(m) {
  const t = thumbOf(m);
  const inner = t
    ? `<img loading="lazy" decoding="async" src="${esc(t)}" alt="">`
    : `<div class="ph">${m.preview_state === "pending" || m.preview_state === "working" ? tr("Aperçu en cours…") : ic(m.kind === "audio" ? "sound" : m.kind === "image" ? "image" : "file")}</div>`;
  const badge = m.kind === "video" ? `<span class="badge">${ic("play")}${m.duration ? dur(m.duration) : ""}</span>` : m.kind === "audio" ? `<span class="badge">${ic("sound")}${m.duration ? dur(m.duration) : ""}</span>` : "";
  return tr`<div class="tile${SEL.has(m.id) ? " sel" : ""}" tabindex="0" data-id="${esc(m.id)}" title="${esc(m.name)}">${inner}<span class="ck" role="checkbox" aria-label="Sélectionner">${ic("check")}</span><span class="nm">${esc(m.name)}</span>${m.status ? `<span class="st">${esc(m.status.name)}</span>` : ""}${badge}${m.dup_of ? tr('<span class="dup">Doublon</span>') : ""}</div>`;
}

/* ---------- views ---------- */
let ITEMS = [];      // what the viewer can step through, in order
let TOTAL = 0;
let loading = false;
let renderSeq = 0;

async function render(push = false, keepMenu = false) {
  syncUrl(push);
  if (!keepMenu) closePop();
  const seq = ++renderSeq;
  document.querySelectorAll(".tab").forEach((b) => b.classList.toggle("on", b.dataset.view === S.view));
  drawChips();
  $("more").textContent = "";
  if (S.view === "cards" && !filtered()) return renderCards(seq);
  if (S.by) return renderGroups(seq);
  return renderGrid(seq);
}

function emptyBox() {
  if (filtered()) return tr`<div class="empty"><h2>Rien ne correspond</h2><p>Retirez un filtre pour voir plus de médias.</p></div>`;
  return tr`<div class="empty"><h2>Pas encore de médias${here ? tr` dans ${esc(here.name)}` : ""}</h2><p>Photos, vidéos, sons, références : déposez-les ici, ou demandez à votre agent de les ranger.</p><p class="muted">Les aperçus sont gardés ici. L'original peut rester sur votre disque.</p>${BOOT.can_edit ? tr`<button class="b primary" data-act="add">${ic("plus")}<span>Ajouter des médias</span></button>` : ""}</div>`;
}

async function renderCards(seq) {
  const o = await call(`${API}/overview?${S.folder ? `folder=${encodeURIComponent(S.folder)}` : ""}`).catch((e) => ({ error: e.message }));
  if (seq !== renderSeq) return;
  if (o.error) { $("view").innerHTML = `<div class="empty"><p>${esc(o.error)}</p></div>`; return; }
  if (!o.total) { $("view").innerHTML = emptyBox(); bindEmpty(); return; }
  const card = (t, listId, attrs = `data-tag="${esc(t.id)}" data-list="${esc(listId)}"`) => {
    const th = t.thumbs || [];
    const mosaic = th.length ? `<div class="mosaic${th.length < 3 ? " one" : ""}">${(th.length < 3 ? th.slice(0, 1) : th).map((u) => `<img loading="lazy" src="${esc(u)}" alt="">`).join("")}</div>` : `<div class="mosaic one"><div></div></div>`;
    return `<button class="card" ${attrs}>${mosaic}<div class="cl"><span>${esc(t.name)}</span><span class="n">${t.count}</span></div></button>`;
  };
  const secs = o.lists.map((l) => tr`<section class="sec"><div class="sh"><h2>${esc(l.name)}</h2><span class="n">${l.tags.length}</span><button class="lnk" data-by="${esc(l.id)}">Regrouper par ${esc(l.name.toLowerCase())}</button></div><div class="cards">${l.tags.map((t) => card(t, l.id)).join("")}</div></section>`);
  // The whole library: one album per project. Opening it only sets the project filter.
  if (o.projects?.length) secs.unshift(tr`<section class="sec"><div class="sh"><h2>Projets</h2><span class="n">${o.projects.length}</span></div><div class="cards">${o.projects.map((p) => card(p, "", `data-proj="${esc(p.id)}"`)).join("")}</div></section>`);
  // Where the media come from: sent by hand, or found in the pages, decks, docs and canvases.
  if (o.sources && o.sources.page) secs.push(tr`<section class="sec"><div class="sh"><h2>Provenance</h2></div><div class="statuses">${["upload", "page"].filter((k) => o.sources[k]).map((k) => `<button class="stat" data-source="${k}">${SOURCE[k]}<span>${o.sources[k]}</span></button>`).join("")}</div></section>`);
  const st = o.statuses.filter((s) => s.count);
  secs.push(tr`<section class="sec"><div class="sh"><h2>Statut</h2></div><div class="statuses">${st.map((s) => `<button class="stat" data-status="${esc(s.id)}">${esc(s.name)}<span>${s.count}</span></button>`).join("")}${o.untagged ? tr`<button class="stat" data-untagged="1">À trier, sans étiquette<span>${o.untagged}</span></button>` : ""}</div></section>`);
  const kinds = Object.entries(o.kinds).filter(([, n]) => n);
  if (kinds.length > 1) secs.push(`<section class="sec"><div class="sh"><h2>Type</h2></div><div class="statuses">${kinds.map(([k, n]) => `<button class="stat" data-kind="${k}">${KIND[k] || k}<span>${n}</span></button>`).join("")}</div></section>`);
  ITEMS = o.recent;
  // Room left, for a hosted organisation: a quiet line that turns coral past 80 %.
  if (o.storage && o.storage.limit) {
    const pct = Math.min(100, Math.round((o.storage.used / o.storage.limit) * 100));
    secs.unshift(tr`<section class="sec quota${pct >= 80 ? " high" : ""}"><div class="qbar"><span style="width:${Math.max(1, pct)}%"></span></div><p>${esc(bytes(o.storage.used))} sur ${esc(bytes(o.storage.limit))}${pct >= 80 && o.storage.more ? tr` · <a href="${esc(o.storage.more)}" target="_top">Ajouter de la place</a>` : ""}</p></section>`);
  }
  secs.push(tr`<section class="sec"><div class="sh"><h2>Ajoutés récemment</h2><button class="lnk" data-all="1">Tout voir</button></div><div class="grid">${o.recent.map(tile).join("")}</div></section>`);
  $("view").innerHTML = secs.join("");
  paintIcons($("view"));
  const v = $("view");
  v.querySelectorAll("[data-tag]").forEach((b) => b.classList.contains("card") && (b.onclick = () => { S.tags = [b.dataset.tag]; S.view = "all"; render(true); }));
  v.querySelectorAll("[data-proj]").forEach((b) => (b.onclick = () => goFolder(b.dataset.proj)));
  v.querySelectorAll("[data-by]").forEach((b) => (b.onclick = () => { S.by = b.dataset.by; S.view = "all"; render(true); }));
  v.querySelectorAll("[data-status]").forEach((b) => (b.onclick = () => { S.status = b.dataset.status; S.view = "all"; render(true); }));
  v.querySelectorAll("[data-untagged]").forEach((b) => (b.onclick = () => { S.untagged = true; S.view = "all"; render(true); }));
  v.querySelectorAll("[data-source]").forEach((b) => (b.onclick = () => { S.source = b.dataset.source; S.view = "all"; render(true); }));
  v.querySelectorAll("[data-kind]").forEach((b) => (b.onclick = () => { S.kind = b.dataset.kind; S.view = "all"; render(true); }));
  v.querySelectorAll("[data-all]").forEach((b) => (b.onclick = () => { S.view = "all"; render(true); }));
  bindTiles(v);
  if (o.recent.some((m) => m.preview_state === "pending" || m.preview_state === "working")) later();
}

const PAGE = 120;
async function renderGrid(seq) {
  const out = await call(`${API}/items?${query({ offset: 0, limit: PAGE })}`).catch((e) => ({ error: e.message }));
  if (seq !== renderSeq) return;
  if (out.error) { $("view").innerHTML = `<div class="empty"><p>${esc(out.error)}</p></div>`; return; }
  ITEMS = out.items;
  TOTAL = out.total;
  if ($("found")) $("found").textContent = tr`${out.total.toLocaleString(LOCALE)} média${out.total > 1 ? "s" : ""}`;
  if (!out.items.length) { $("view").innerHTML = emptyBox(); bindEmpty(); return; }
  $("view").innerHTML = `<div class="grid" id="grid">${out.items.map(tile).join("")}</div>`;
  paintIcons($("view"));
  bindTiles($("view"));
  moreHint();
  if (out.items.some((m) => m.preview_state === "pending" || m.preview_state === "working")) later();
}
async function loadMore() {
  if (loading || S.by || S.view === "cards" || ITEMS.length >= TOTAL) return;
  loading = true;
  const seq = renderSeq;
  try {
    const out = await call(`${API}/items?${query({ offset: ITEMS.length, limit: PAGE })}`);
    if (seq !== renderSeq) return;
    ITEMS.push(...out.items);
    const g = $("grid");
    g.insertAdjacentHTML("beforeend", out.items.map(tile).join(""));
    paintIcons(g);
    bindTiles(g);
    moreHint();
  } finally { loading = false; }
}
function moreHint() { $("more").textContent = ITEMS.length < TOTAL ? tr("Chargement…") : ""; }
$("main").addEventListener("scroll", () => { const m = $("main"); if (m.scrollTop + m.clientHeight > m.scrollHeight - 600) loadMore(); }, { passive: true });

async function renderGroups(seq) {
  const out = await call(`${API}/groups?${query({ list: S.by, per: 24 })}`).catch((e) => ({ error: e.message }));
  if (seq !== renderSeq) return;
  if (out.error) { $("view").innerHTML = `<div class="empty"><p>${esc(out.error)}</p></div>`; return; }
  ITEMS = out.groups.flatMap((g) => g.items);
  if (!out.groups.length) { $("view").innerHTML = emptyBox(); bindEmpty(); return; }
  $("view").innerHTML = out.groups.map((g, i) => `<section class="gsec"><div class="sh"><h2>${g.tag ? (S.by === "folder" ? esc(g.tag.name) : pill(g.tag)) : tr("Sans ") + esc((out.list?.name || "").toLowerCase())}</h2><span class="n">${g.count}</span>${g.tag ? `<button class="lnk" data-g="${i}">${g.count > g.items.length ? tr("Tout voir") : tr("Filtrer")}</button>` : ""}</div><div class="grid">${g.items.map(tile).join("")}</div></section>`).join("");
  paintIcons($("view"));
  bindTiles($("view"));
  $("view").querySelectorAll("[data-g]").forEach((b) => (b.onclick = () => {
    const g = out.groups[Number(b.dataset.g)];
    S.by = "";
    if (out.list.id === "status") S.status = g.tag.id;
    else if (out.list.id === "folder") { location.href = `/id/mediatheque?folder=${encodeURIComponent(g.tag.id)}&view=all${EMB}`; return; }
    else if (!S.tags.includes(g.tag.id)) S.tags.push(g.tag.id);
    render(true);
  }));
}
function bindEmpty() { paintIcons($("view")); $("view").querySelectorAll('[data-act="add"]').forEach((b) => (b.onclick = openUpload)); }

/* Previews made on the server: look again a little later. */
let laterT;
function later() { clearTimeout(laterT); laterT = setTimeout(() => { if ($("viewer").hidden && !SEL.size && !pop.classList.contains("on")) render(); else later(); }, 4000); }

/* ---------- selection ---------- */
const SEL = new Set();
let lastClicked = null;
function bindTiles(root) {
  root.querySelectorAll(".tile").forEach((el) => {
    if (el.dataset.b) return;
    el.dataset.b = "1";
    el.onclick = (e) => {
      const id = el.dataset.id;
      if (e.target.closest(".ck") || e.metaKey || e.ctrlKey || e.shiftKey || SEL.size) {
        if (e.shiftKey && lastClicked) {
          const ids = [...document.querySelectorAll(".tile")].map((t) => t.dataset.id);
          const [a, b] = [ids.indexOf(lastClicked), ids.indexOf(id)].sort((x, y) => x - y);
          for (const x of ids.slice(a, b + 1)) SEL.add(x);
        } else if (SEL.has(id)) SEL.delete(id);
        else SEL.add(id);
        lastClicked = id;
        drawSel();
        return;
      }
      openViewer(id);
    };
    el.onkeydown = (e) => { if (e.key === "Enter") openViewer(el.dataset.id); if (e.key === " ") { e.preventDefault(); el.querySelector(".ck").click(); } };
  });
}
function drawSel() {
  document.querySelectorAll(".tile").forEach((t) => t.classList.toggle("sel", SEL.has(t.dataset.id)));
  document.body.classList.toggle("sel-on", SEL.size > 0);
  $("selbar").classList.toggle("on", SEL.size > 0);
  $("selCount").textContent = tr`${SEL.size} sélectionné${SEL.size > 1 ? "s" : ""}`;
  for (const id of ["selTag", "selStatus", "selMove", "selDel"]) $(id).hidden = !BOOT.can_edit;
}
async function batch(body, done) {
  try {
    const out = await call(`${API}/batch`, { method: "POST", body: { ids: [...SEL], ...body } });
    if (out.errors?.length) toast(tr`${out.errors.length} média${out.errors.length > 1 ? "s" : ""} non modifié${out.errors.length > 1 ? "s" : ""} : ${out.errors[0].error}`);
    else toast(done);
    SEL.clear();
    drawSel();
    await loadLists();
    render();
  } catch (e) { toast(e.message); }
}
$("selClear").onclick = () => { SEL.clear(); drawSel(); };
$("selTag").onclick = (e) => tagPicker(e.currentTarget, { onPick: (t) => batch({ add_tags: [t] }, tr("Étiquette ajoutée")) });
$("selStatus").onclick = (e) => statusPicker(e.currentTarget, null, (s) => batch({ status: s }, tr("Statut changé")));
$("selMove").onclick = (e) => folderPicker(e.currentTarget, (f) => batch({ folder_id: f }, tr("Médias déplacés")));
$("selDel").onclick = (e) => openPop(e.currentTarget, tr`<div class="mh">Supprimer ${SEL.size} média${SEL.size > 1 ? "s" : ""} ? Les aperçus et les originaux gardés ici sont effacés. Les originaux sur un disque ne sont pas touchés.</div>${mi('data-ok="1"', tr("Supprimer"), { icon: "trash" })}`, (p) => (p.querySelector("[data-ok]").onclick = () => { closePop(); batch({ delete: true }, tr("Médias supprimés")); }));
document.addEventListener("keydown", (e) => {
  if (!$("viewer").hidden || !$("up").hidden || e.target.matches("input,textarea,[contenteditable]")) return;
  if (e.key === "Escape") { if (pop.classList.contains("on")) closePop(); else if (SEL.size) { SEL.clear(); drawSel(); } }
  if ((e.metaKey || e.ctrlKey) && e.key === "a" && S.view !== "cards") { e.preventDefault(); ITEMS.forEach((m) => SEL.add(m.id)); drawSel(); }
});

/* ---------- viewer ---------- */
// A click on a media shows it over the library (a quick look, ?peek=<id>). « Ouvrir la page » gives it
// the whole page, with its own address (/id/mediatheque/m/<id>).
let cur = null;
let FULL = false;
// Without its panel, the picture takes all the room. The choice is kept for the next ones.
let BARE = localStorage.getItem("dada-mtq-bare") === "1";
// The technical sheet: folded until someone opens it, then open for every media.
let SHEET = localStorage.getItem("dada-mtq-sheet") === "1";
function mediaUrl(id, full = FULL) {
  const u = new URL(full ? `/id/mediatheque/m/${encodeURIComponent(id)}` : "/id/mediatheque", location.origin);
  u.search = location.search;
  u.searchParams.delete("peek");
  if (!full && id) u.searchParams.set("peek", id);
  return u.pathname + u.search;
}
function drawMode() {
  const open = !$("viewer").hidden;
  $("viewer").classList.toggle("peek", !FULL);
  $("vScrim").hidden = !open || FULL;
  $("vPage").hidden = FULL;
  $("vCloseLbl").textContent = FULL ? tr("Médias") : "";
  $("vCloseLbl").hidden = !FULL;
  $("vClose").setAttribute("aria-label", FULL ? tr("Retour à Médias") : tr("Fermer"));
  $("viewer").classList.toggle("bare", BARE);
  $("vInfo").classList.toggle("on", !BARE);
  $("vClose").querySelector("i").innerHTML = svg(FULL ? "back" : "x");
}
function openViewer(id, push = true, full = FULL) {
  FULL = full;
  const i = ITEMS.findIndex((m) => m.id === id);
  cur = i >= 0 ? ITEMS[i] : null;
  $("viewer").hidden = false;
  drawMode();
  document.body.style.overflow = "hidden";
  if (push) history.pushState({ media: id }, "", mediaUrl(id));
  tellFrame();
  if (cur) drawViewer();
  call(`${API}/items/${encodeURIComponent(id)}`).then((m) => { if (cur && cur.id !== m.id) return; cur = m; const k = ITEMS.findIndex((x) => x.id === m.id); if (k >= 0) ITEMS[k] = m; else ITEMS = [m]; drawViewer(); }).catch((e) => toast(e.message));
}
function closeViewer(push = true) {
  $("viewer").hidden = true;
  $("vMedia").innerHTML = "";
  cur = null;
  document.body.style.overflow = "";
  if (push) history.pushState({}, "", mediaUrl("", false));
  FULL = false;
  drawMode();
  tellFrame();
}
window.addEventListener("popstate", () => {
  const m = location.pathname.match(/\/id\/mediatheque\/m\/([^/]+)/);
  const peek = new URL(location.href).searchParams.get("peek");
  if (m) openViewer(decodeURIComponent(m[1]), false, true);
  else if (peek) openViewer(peek, false, false);
  else if (!$("viewer").hidden) closeViewer(false);
  // Back or forward to another view: show what the address says.
  if (!m && !peek) { readUrl(); $("q").value = S.q; drawSearch(); render(); }
});
const step = (d) => { const i = ITEMS.findIndex((m) => m.id === cur?.id); const n = ITEMS[i + d]; if (n) { history.replaceState({ media: n.id }, "", mediaUrl(n.id)); openViewer(n.id, false); } };
$("vPrev").onclick = () => step(-1);
$("vNext").onclick = () => step(1);
$("vClose").onclick = $("vScrim").onclick = () => closeViewer();
$("vInfo").onclick = () => { BARE = !BARE; localStorage.setItem("dada-mtq-bare", BARE ? "1" : "0"); drawMode(); };
$("vPage").onclick = (e) => {
  // Cmd or Ctrl + click: the browser opens the link in a new tab. The frame must not catch it.
  e.stopPropagation();
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return;
  e.preventDefault();
  openViewer(cur.id, true, true);
};
document.addEventListener("keydown", (e) => {
  if ($("viewer").hidden || e.target.matches("input,textarea,[contenteditable]")) return;
  if (e.key === "Escape") { if (pop.classList.contains("on")) closePop(); else closeViewer(); }
  if (e.key === "ArrowLeft") step(-1);
  if (e.key === "ArrowRight") step(1);
});

function drawViewer() {
  const m = cur;
  const i = ITEMS.findIndex((x) => x.id === m.id);
  const own = `/id/mediatheque/m/${encodeURIComponent(m.id)}`;
  $("vPage").href = EMBED ? `/review/projets?p=${encodeURIComponent(own)}` : own;
  $("vName").textContent = m.name;
  $("vPos").textContent = ITEMS.length > 1 && i >= 0 ? `${i + 1} / ${ITEMS.length}` : "";
  $("vPrev").disabled = i <= 0;
  $("vNext").disabled = i < 0 || i >= ITEMS.length - 1;
  const o = $("vOriginal");
  const origHref = m.original.download_url || (m.original.where === "link" ? m.original.url : null);
  o.hidden = !origHref;
  // Kept here: a download. Kept elsewhere: its link, in a new tab.
  const link = m.original.where === "link" && !m.original.download_url;
  o.toggleAttribute("download", !link);
  o.target = link ? "_blank" : "";
  o.rel = "noopener";
  o.dataset.tip = link ? tr("Ouvrir l'original") : tr("Télécharger l'original");
  o.setAttribute("aria-label", o.dataset.tip);
  if (origHref) o.href = origHref;
  const media = $("vMedia");
  const src = m.preview_url;
  const was = media.dataset.id;
  if (was !== m.id || media.dataset.src !== (src || "")) {
    media.dataset.id = m.id;
    media.dataset.src = src || "";
    if (!src) media.innerHTML = `<div class="wait">${m.preview_state === "pending" || m.preview_state === "working" ? tr("L'aperçu est en cours de fabrication…") : m.preview_state === "failed" ? tr("L'aperçu n'a pas pu être fait.") : tr("Pas d'aperçu pour ce type de fichier.")}${thumbOf(m) ? `<br><img src="${esc(thumbOf(m))}" alt="" style="margin-top:12px;max-height:50vh">` : ""}</div>`;
    else if (m.kind === "video") media.innerHTML = `<video src="${esc(src)}" controls playsinline preload="metadata" ${thumbOf(m) ? `poster="${esc(thumbOf(m))}"` : ""}></video>`;
    else if (m.kind === "audio") media.innerHTML = `<audio src="${esc(src)}" controls preload="metadata"></audio>`;
    else media.innerHTML = `<img src="${esc(src)}" alt="${esc(m.name)}">`;
  }
  const strip = $("vStrip");
  if (strip.dataset.n !== String(ITEMS.length) || strip.dataset.first !== ITEMS[0]?.id) {
    strip.dataset.n = String(ITEMS.length);
    strip.dataset.first = ITEMS[0]?.id || "";
    strip.innerHTML = ITEMS.slice(0, 400).map((x) => `<button data-id="${esc(x.id)}" title="${esc(x.name)}">${thumbOf(x) ? `<img loading="lazy" src="${esc(thumbOf(x))}" alt="">` : ""}</button>`).join("");
    strip.querySelectorAll("button").forEach((b) => (b.onclick = () => { history.replaceState({}, "", mediaUrl(b.dataset.id)); openViewer(b.dataset.id, false); }));
  }
  strip.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.id === m.id));
  strip.querySelector("button.on")?.scrollIntoView({ block: "nearest", inline: "center" });
  drawSide();
  if (m.preview_state === "pending" || m.preview_state === "working") setTimeout(() => { if (cur?.id === m.id) openViewer(m.id, false); }, 3000);
}

/* The technical sheet: how it was made (anyone who can edit fills it, agents too), then what the file says. */
const MADE = [["technique", "Technique", tr("Photo, image générée, rendu 3D…")], ["model", tr("Modèle"), tr("Ajouter")], ["prompt", tr("Consigne"), tr("Ajouter")], ["by", tr("Fait par"), tr("Personne, studio ou agent")]];
// Core says "Agent" when it does not know which one.
const withAgent = (m) => (m.created_by_agent === "Agent" ? tr("avec un agent") : tr`avec ${esc(m.created_by_agent)}`);
const FILE = [["camera", tr("Appareil")], ["lens", tr("Objectif")], ["exposure", tr("Réglages")], ["video", tr("Vidéo")], ["audio", tr("Son")], ["color", tr("Couleur")], ["software", tr("Logiciel")]];
function sheetHtml(m, row, at, prev) {
  const made = m.made_with || {};
  const info = m.file_info || {};
  const ed = BOOT.can_edit;
  // Text you type in place, like the name above.
  const line = (attrs, label, value, hint) => ed
    ? row(label, `<span class="val edit" contenteditable="plaintext-only" spellcheck="false" role="textbox" aria-label="${esc(label)}" data-hint="${esc(hint)}" ${attrs}>${esc(value || "")}</span>`)
    : value ? row(label, `<span class="val pre">${esc(value)}</span>`) : "";
  return MADE.map(([k, label, hint]) => line(`data-made="${k}"`, label, made[k], hint)).join("")
    + (made.context || []).map((c) => line(`data-ctx="${esc(c.name)}"`, esc(c.name), c.value, tr("Vide : la ligne s'en va"))).join("")
    + (ed ? row("", tr('<button class="val add" id="sCtx">Ajouter une ligne</button>')) : "")
    + '<span class="rule"></span>'
    + (m.created_by_name ? row(tr("Ajouté par"), at(esc(m.created_by_name) + (m.created_by_agent ? ` ${withAgent(m)}` : ""))) : "")
    + FILE.filter(([k]) => info[k]).map(([k, label]) => row(label, at(esc(info[k])))).join("")
    + row(tr("Aperçu"), prev);
}
function bindSheet(m, patch) {
  const side = $("vSide");
  side.querySelectorAll(".edit").forEach((el) => {
    const before = el.textContent;
    el.onkeydown = (e) => {
      if (e.key === "Enter" && !(e.shiftKey && el.dataset.made === "prompt")) { e.preventDefault(); el.blur(); }
      if (e.key === "Escape") { el.textContent = before; el.blur(); }
    };
    el.onblur = () => {
      const v = el.innerText.trim();
      if (!v) el.textContent = "";
      if (v === before.trim()) return;
      patch({ made_with: el.dataset.made ? { [el.dataset.made]: v } : { context: [{ name: el.dataset.ctx, value: v }] } });
    };
  });
  const more = $("sCtx");
  if (more) more.onclick = (e) => openPop(e.currentTarget, tr('<div class="mh">Une ligne de contexte</div><input class="txt" data-n placeholder="Nom, par exemple « Référence »" maxlength="80"><input class="txt" data-v placeholder="Valeur"><button class="b primary" data-ok>Ajouter</button>'), (p) => {
    const n = p.querySelector("[data-n]");
    const v = p.querySelector("[data-v]");
    const ok = () => { if (!n.value.trim()) return n.focus(); if (!v.value.trim()) return v.focus(); closePop(); patch({ made_with: { context: [{ name: n.value, value: v.value }] } }); };
    p.querySelector("[data-ok]").onclick = ok;
    n.onkeydown = v.onkeydown = (ev) => { if (ev.key === "Enter") ok(); if (ev.key === "Escape") closePop(); };
  });
}

function drawSide() {
  const m = cur;
  // Someone is typing here: the picture's news can wait.
  const typing = $("vSide").contains(document.activeElement) && document.activeElement.isContentEditable;
  if (typing && $("vSide").dataset.id === m.id) return;
  $("vSide").dataset.id = m.id;
  const ed = BOOT.can_edit;
  const fmt = [m.width && m.height ? `${m.width} × ${m.height}` : "", m.duration ? dur(m.duration) : "", bytes(m.bytes), (m.mime.split("/")[1] || "").toUpperCase()].filter(Boolean).join(" · ");
  const byList = new Map();
  for (const t of m.tags) byList.set(t.list, [...(byList.get(t.list) || []), t]);
  // A value: a button when the person can change it, plain words when not.
  const val = (html, attrs = "") => (ed && attrs ? `<button class="val" ${attrs}>${html}</button>` : `<span class="val">${html}</span>`);
  const add = (id, label) => (ed ? `<button class="val add" id="${id}">${label}</button>` : tr('<span class="val add">Aucun</span>'));
  const row = (k, v) => `<span class="k">${k}</span><span class="v">${v}</span>`;
  const tagRows = [...byList.entries()].map(([l, ts]) => row(esc(l), ts.map((t) => val(esc(t.name), `data-tag="${esc(t.id)}"`)).join(""))).join("");
  const o = m.original;
  // Just where each file is: no explanations (owner, 18 Dec). The path stays, it is the address.
  const at = (label, path = "") => `<span class="val">${label}${path ? `<small>${esc(path)}</small>` : ""}</span>`;
  const prev = m.preview_url ? at(tr("Sur Dada"))
    : m.preview_state === "failed" ? tr`<span class="val" title="${esc(m.preview_error || "")}">Échec</span>`
    : m.preview_state === "none" ? at(tr("Aucun"))
    : at(tr("En cours"));
  const orig =
    o.where === "here" && o.download_url ? at(tr("Sur Dada"))
    : o.where === "disk" ? at(esc(o.label || tr("Disque local")), o.path || "")
    : o.where === "link" ? (o.url && /^https:\/\//.test(o.url) ? `<a class="val" href="${esc(o.url)}" target="_blank" rel="noopener">${esc(o.label || tr("Lien"))}${o.path ? `<small>${esc(o.path)}</small>` : ""}</a>` : at(esc(o.label || tr("Lien")), o.path || ""))
    : o.where === "place" ? at(esc(o.label || tr("Stockage du projet")), o.path || "")
    : o.where === "page" ? at(tr`Dans la page${o.label ? tr` « ${esc(o.label)} »` : ""}`)
    : at(tr("Pas gardé"));
  const KIND_USE = { page: "Web", deck: "Deck", write: "Doc", board: "Canvas", workflow: "Workflow", sheet: "Sheet" };
  // A place to open: a real link, so a new tab works too. The small arrow says it leads somewhere else.
  const go = (href, label, small = "") => (href ? `<a class="val go" href="${esc(href)}" target="_top"><span>${esc(label)}${small ? `<small>${small}</small>` : ""}</span>${ic("go")}</a>` : `<span class="val">${esc(label)}</span>`);
  const uses = (m.used_in || []).map((u) => go(u.link, u.title, KIND_USE[u.kind === "board" && /^wfl_/.test(u.ref) ? "workflow" : u.kind] || "")).join("");
  // Its project, then its folder inside the project.
  const way = [];
  for (let f = BOOT.folders.find((x) => x.id === m.folder_id); f && way.length < 40; f = BOOT.folders.find((x) => x.id === f.parent_id)) way.unshift(f);
  const folderHref = (id) => `/review?folder=${encodeURIComponent(id)}`;
  const places = !m.folder_path.length ? row(tr("Projet"), tr('<span class="val">À ranger</span>'))
    : row(tr("Projet"), go(way[0] ? folderHref(way[0].id) : "", m.folder_path[0]))
      + (m.folder_path.length > 1 ? row(tr("Dossier"), go(folderHref(m.folder_id), m.folder_path.slice(1).join(" / "))) : "");
  const found = m.source === "page";
  // The camera's own date wins: the other one is often the day the file was copied.
  const taken = m.file_info?.shot || m.taken_at;
  $("vSide").innerHTML = `
    <h2 id="sName" ${ed ? 'contenteditable="plaintext-only" spellcheck="false"' : ""}>${esc(m.name)}</h2>
    <div class="meta">${[found ? tr("Trouvé dans les pages") : m.created_by_name ? tr`Ajouté par ${esc(m.created_by_name)}${m.created_by_agent ? ` ${withAgent(m)}` : ""}` : "", day(m.created_at), m.dup_of ? "doublon" : ""].filter(Boolean).join(" · ")}</div>
    <div class="props">
      ${row(tr("Statut"), m.status ? val(esc(m.status.name), 'id="sStatus"') : add("sStatus", tr("Choisir")))}
      ${tagRows}
      ${row(tr("Étiquettes"), add("sTag", tr("Ajouter")))}
      <span class="rule"></span>
      ${places}
      ${uses ? row(tr("Utilisé dans"), uses) : ""}
      <span class="rule"></span>
      ${taken ? row(tr("Pris le"), at(esc(new Date(taken).toLocaleString(LOCALE, { dateStyle: "medium", timeStyle: "short" })))) : ""}
      ${row("Format", at(esc(fmt)))}
      ${m.preview_url || SHEET ? "" : row(tr("Aperçu"), prev)}
      ${row("Original", orig)}
      <span class="rule"></span>
      <button class="fold" id="sSheet" aria-expanded="${SHEET}">Fiche technique${ic("down")}</button>
      ${SHEET ? sheetHtml(m, row, at, prev) : ""}
      ${ed ? `<span class="rule"></span>${row("Actions", tr`<button class="val" id="sMove">Déplacer</button><button class="val" id="sDel">${found ? tr("Retirer de la médiathèque") : tr("Supprimer")}</button>`)}` : ""}
    </div>`;
  paintIcons($("vSide"));
  // The app around the frame catches clicks on links; these ones are the browser's (same tab, or Cmd + click).
  $("vSide").querySelectorAll("a[href]").forEach((a) => a.addEventListener("click", (e) => e.stopPropagation()));
  const patch = async (body) => { try { const now = await call(`${API}/items/${encodeURIComponent(m.id)}`, { method: "PATCH", body }); const k = ITEMS.findIndex((x) => x.id === now.id); if (k >= 0) ITEMS[k] = now; await loadLists(); if (cur?.id === now.id) { cur = now; drawSide(); } } catch (e) { toast(e.message); } };
  $("sSheet").onclick = () => { SHEET = !SHEET; localStorage.setItem("dada-mtq-sheet", SHEET ? "1" : "0"); drawSide(); };
  if (!ed) return;
  bindSheet(m, patch);
  const name = $("sName");
  name.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); name.blur(); } if (e.key === "Escape") { name.textContent = m.name; name.blur(); } };
  name.onblur = () => { const n = name.textContent.trim(); if (n && n !== m.name) patch({ name: n }); else name.textContent = m.name; };
  $("sStatus").onclick = (e) => statusPicker(e.currentTarget, m.status?.id, (s) => patch({ status: s }));
  $("sTag").onclick = (e) => tagPicker(e.currentTarget, { chosen: m.tags.map((t) => t.id), onPick: (t) => (typeof t === "string" && m.tags.some((x) => x.id === t) ? patch({ remove_tags: [t] }) : patch({ add_tags: [t] })) });
  $("sMove").onclick = (e) => folderPicker(e.currentTarget, (f) => patch({ folder_id: f }));
  $("vSide").querySelectorAll(".props [data-tag]").forEach((p) => (p.onclick = (e) => {
    const id = p.dataset.tag;
    openPop(e.currentTarget, mi('data-rm="1"', tr("Retirer cette étiquette"), { icon: "x" }) + mi('data-only="1"', tr("Voir tous les médias avec"), { icon: "filter" }), (pp) => {
      pp.querySelector("[data-rm]").onclick = () => { closePop(); patch({ remove_tags: [id] }); };
      pp.querySelector("[data-only]").onclick = () => { closePop(); closeViewer(); S.view = "all"; S.tags = [id]; S.by = ""; render(true); };
    });
  }));
  $("sDel").onclick = (e) => openPop(e.currentTarget, found
    ? tr`<div class="mh">Retirer « ${esc(m.name)} » de la médiathèque ? Les pages ne changent pas.</div>${mi('data-ok="1"', tr("Retirer"), { icon: "x" })}`
    : tr`<div class="mh">Supprimer « ${esc(m.name)} » ? Les fichiers gardés ici sont effacés.</div>${mi('data-ok="1"', tr("Supprimer"), { icon: "trash" })}`, (p) => (p.querySelector("[data-ok]").onclick = async () => {
    closePop();
    try {
      await call(`${API}/items/${encodeURIComponent(m.id)}`, { method: "DELETE" });
      const k = ITEMS.findIndex((x) => x.id === m.id);
      ITEMS.splice(k, 1);
      toast(found ? tr("Retiré de la médiathèque") : tr("Média supprimé"));
      if (ITEMS[k] || ITEMS[k - 1]) { const n = ITEMS[k] || ITEMS[k - 1]; history.replaceState({}, "", mediaUrl(n.id)); openViewer(n.id, false); }
      else closeViewer();
      render();
    } catch (err) { toast(err.message); }
  }));
}

/* ---------- upload ----------
 * A compact window to choose (files grouped by folder, a thumbnail each, formats we cannot take set
 * apart), then a small panel in the corner while the files go up, so the person keeps working. */
let FILES = [];
let uploading = false;
let stopAsked = false;
let RUN = null; // the current sending: { folder, folderName, disk, label, start, ok, failed }
const closedGroups = new Set(["\u0000skip"]);
const keepMb = () => Math.round(BOOT.keep_original_bytes / 1048576);
function folderOptions() {
  const byParent = new Map();
  for (const f of BOOT.folders) byParent.set(f.parent_id || "", [...(byParent.get(f.parent_id || "") || []), f]);
  const opts = [];
  const walk = (pid, depth) => { for (const f of (byParent.get(pid) || []).sort((a, b) => a.name.localeCompare(b.name, "fr"))) { opts.push(`<option value="${esc(f.id)}">${"\u00a0\u00a0\u00a0".repeat(depth)}${esc(f.name)}</option>`); walk(f.id, depth + 1); } };
  if (here) { const r = BOOT.path[0]; opts.push(`<option value="${esc(r.id)}">${esc(r.name)}</option>`); walk(r.id, 1); }
  else { opts.push(tr('<option value="">À ranger (sans dossier)</option>')); walk("", 0); }
  return opts.join("");
}
function openUpload() {
  if (!BOOT.can_edit) return;
  if (uploading) return toast(tr("Un envoi est en cours. Déposez vos fichiers : ils le rejoignent."));
  const sel = $("upFolder");
  sel.innerHTML = folderOptions();
  if (S.folder) sel.value = S.folder;
  const root = here ? BOOT.path[0].name : "";
  $("upTitle").innerHTML = root ? tr`Ajouter à <em>${esc(root)}</em>` : tr("Ajouter des médias");
  drawKeep();
  $("up").hidden = false;
  drawQueue();
}
function drawKeep() {
  const disk = document.querySelector('input[name="keep"]:checked').value === "disk";
  $("keepHelp").textContent = disk ? tr("seuls les aperçus vont sur Dada") : tr`jusqu'à ${keepMb()} Mo par fichier`;
  $("diskName").hidden = !disk;
}
function resetUpload() { for (const f of FILES) if (f.url) URL.revokeObjectURL(f.url); FILES = []; }
const closeUpload = () => { $("up").hidden = true; if (!uploading) resetUpload(); };
$("addBtn").onclick = openUpload;
$("upClose").onclick = $("upCancel").onclick = closeUpload;
$("up").addEventListener("mousedown", (e) => { if (e.target === $("up")) closeUpload(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("up").hidden) closeUpload(); });
$("pickFiles").onclick = () => $("fileIn").click();
$("pickFolder").onclick = () => $("dirIn").click();
$("fileIn").onchange = (e) => { addFiles([...e.target.files]); e.target.value = ""; };
$("dirIn").onchange = (e) => { addFiles([...e.target.files]); e.target.value = ""; };
document.querySelectorAll('input[name="keep"]').forEach((r) => (r.onchange = drawKeep));
const MEDIA_RE = /^(image|video|audio)\/|^application\/pdf$/;
const EXT_RE = /\.(jpe?g|png|gif|webp|heic|heif|tiff?|avif|bmp|raw|cr2|cr3|nef|arw|dng|mp4|mov|m4v|mkv|webm|avi|mxf|mp3|wav|aiff?|m4a|aac|flac|ogg|pdf)$/i;
// What the server takes today (core/src/media.ts). The rest is listed apart and not sent.
const SENDABLE_RE = /\.(jpe?g|png|gif|webp|heic|heif|hif|tiff?|avif|bmp|svg|mp4|m4v|mov|webm|mp3|m4a|aac|wav|ogg|oga|opus|flac|pdf)$/i;
// Pictures every browser shows; Safari also shows HEIC, the others fall back to an icon.
const SHOWABLE_RE = /\.(jpe?g|png|gif|webp|avif|bmp|svg|heic|heif)$/i;
const extOf = (name) => (name.match(/\.([^.]+)$/)?.[1] || "").toUpperCase();
function addFiles(list) {
  const ok = list.filter((f) => !f.name.startsWith(".") && (MEDIA_RE.test(f.type) || EXT_RE.test(f.name)));
  const skipped = list.length - ok.length;
  const seen = new Set(FILES.map((f) => `${f.path}|${f.file.size}`));
  for (const f of ok) {
    const path = f.webkitRelativePath || f.name;
    if (seen.has(`${path}|${f.size}`)) continue;
    const item = { file: f, path, state: "wait", done: 0, error: "", url: "" };
    if (!SENDABLE_RE.test(f.name)) { item.state = "skip"; item.error = tr`Format ${extOf(f.name) || "inconnu"} pas encore pris en charge`; }
    FILES.push(item);
  }
  if (skipped) toast(tr`${skipped} fichier${skipped > 1 ? "s" : ""} ignoré${skipped > 1 ? "s" : ""} : ni image, ni vidéo, ni son, ni PDF`);
  if (uploading) { drawTray(); if (!RUN.loop) sendAll(); } else drawQueue();
}
/** The folder a file sits in, without the folder common to all (the one the person picked), and its name. */
function commonRoot() {
  const dirs = FILES.map((f) => f.path.split("/").slice(0, -1));
  if (!dirs.length || dirs.some((d) => !d.length)) return 0;
  let n = 0;
  while (dirs.every((d) => d.length > n + 0 && d[n] === dirs[0][n])) n++;
  // Keep at least one level when every file is in the same folder.
  return dirs.every((d) => d.length === n) ? n - 1 : n;
}
function splitPath(p, root = commonRoot()) { const parts = p.split("/"); return [parts.slice(root, -1).join(" / "), parts[parts.length - 1]]; }
function kindTile(f) {
  const n = f.file.name;
  if (/\.pdf$/i.test(n) || f.file.type === "application/pdf") return '<span class="up-th pdf">PDF</span>';
  if (SHOWABLE_RE.test(n)) {
    if (!f.url) f.url = URL.createObjectURL(f.file);
    return `<span class="up-th"><img src="${esc(f.url)}" alt="" loading="lazy" decoding="async" data-fallback="1"></span>`;
  }
  const v = /^video\//.test(f.file.type) || /\.(mp4|m4v|mov|webm|mkv|avi|mxf)$/i.test(n);
  const a = /^audio\//.test(f.file.type) || /\.(mp3|wav|aiff?|m4a|aac|flac|ogg|oga|opus)$/i.test(n);
  return `<span class="up-th">${ic(v ? "play" : a ? "sound" : "image")}</span>`;
}
function rowHtml(f, name) {
  const i = FILES.indexOf(f);
  return `<div class="up-row ${f.state}" data-i="${i}">${kindTile(f)}<span class="nm" title="${esc(f.path)}">${esc(name)}</span>${f.error ? `<span class="er" title="${esc(f.error)}">${esc(f.error)}</span>` : ""}<span class="sz">${bytes(f.file.size)}</span><button class="rm" data-rm="${i}" aria-label="${tr("Retirer de l'envoi")}">${ic("x")}</button></div>`;
}
function drawQueue() {
  const groups = new Map();
  const root = commonRoot();
  for (const f of FILES) {
    const [g, name] = splitPath(f.path, root);
    const key = f.state === "skip" ? "\u0000skip" : g;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ f, name: f.state === "skip" ? f.path : name });
  }
  const keys = [...groups.keys()].sort((a, b) => (a === "\u0000skip") - (b === "\u0000skip") || a.localeCompare(b, "fr", { numeric: true }));
  const html = [];
  for (const key of keys) {
    const rows = groups.get(key);
    const open = !closedGroups.has(key);
    const size = rows.reduce((s, r) => s + r.f.file.size, 0);
    const n = rows.length;
    if (key === "\u0000skip") {
      const exts = [...new Set(rows.map((r) => extOf(r.f.file.name)))].join(", ");
      html.push(tr`<button class="up-grp" data-g="${esc(key)}">${ic(open ? "down" : "right")} Pas encore pris en charge <span class="n">${n} fichier${n > 1 ? "s" : ""} (${esc(exts)}), ils ne seront pas envoyés</span></button>`);
    } else if (key || keys.length > 1) {
      const photos = rows.every((r) => SHOWABLE_RE.test(r.f.file.name));
      html.push(`<button class="up-grp" data-g="${esc(key)}">${ic(open ? "down" : "right")}${ic("folder")} ${esc(key || tr("Fichiers"))} <span class="n">${n} ${photos ? `photo${n > 1 ? "s" : ""}` : `fichier${n > 1 ? "s" : ""}`} · ${bytes(size)}</span></button>`);
    }
    if (!open) continue;
    for (const r of rows.slice(0, 200)) html.push(rowHtml(r.f, r.name));
    if (rows.length > 200) html.push(tr`<div class="up-more">et ${rows.length - 200} autres</div>`);
  }
  const q = $("queue");
  const top = q.scrollTop;
  q.innerHTML = html.join("");
  q.scrollTop = top;
  q.querySelectorAll("img[data-fallback]").forEach((img) => (img.onerror = () => { img.parentElement.innerHTML = ic("image"); }));
  const sendable = FILES.filter((f) => f.state !== "skip");
  const skip = FILES.length - sendable.length;
  const total = sendable.reduce((s, f) => s + f.file.size, 0);
  const n = sendable.length;
  $("upSum").innerHTML = FILES.length ? `<b>${n} fichier${n > 1 ? "s" : ""}</b> · ${bytes(total)}${skip ? tr` <span class="w">· ${skip} non pris en charge</span>` : ""}` : "";
  $("drop").classList.toggle("slim", FILES.length > 0);
  $("upGo").disabled = !n;
  $("upGo").textContent = n ? tr`Envoyer ${n} fichier${n > 1 ? "s" : ""}` : tr("Envoyer");
  $("upCancel").textContent = FILES.length ? tr("Annuler") : tr("Fermer");
}
$("queue").addEventListener("click", (e) => {
  const rm = e.target.closest("[data-rm]");
  if (rm) { const f = FILES[Number(rm.dataset.rm)]; if (f?.url) URL.revokeObjectURL(f.url); FILES.splice(Number(rm.dataset.rm), 1); drawQueue(); return; }
  const g = e.target.closest("[data-g]");
  if (g) { const k = g.dataset.g; closedGroups.has(k) ? closedGroups.delete(k) : closedGroups.add(k); drawQueue(); }
});

/* ---------- sending, in the corner ---------- */
$("upGo").onclick = () => {
  const sel = $("upFolder");
  const disk = document.querySelector('input[name="keep"]:checked').value === "disk";
  RUN = {
    folder: sel.value || null,
    folderName: (sel.selectedOptions[0]?.textContent || "").trim() || tr("la médiathèque"),
    disk,
    label: $("diskName").value.trim() || tr("Disque local"),
    start: Date.now(),
    ok: 0,
    min: false,
    loop: false,
  };
  for (const f of FILES) if (f.state === "err") { f.state = "wait"; f.error = ""; f.done = 0; }
  $("up").hidden = true;
  sendAll();
};
async function sendAll() {
  uploading = true;
  stopAsked = false;
  RUN.loop = true;
  $("tray").hidden = false;
  drawTray();
  let sinceRefresh = 0;
  // FILES can grow while we send (files dropped meanwhile): take the next waiting one each time.
  for (let f = next(); f && !stopAsked; f = next()) {
    f.state = "working";
    drawTray();
    try {
      await sendOne(f, RUN.folder, RUN.disk ? { kind: "disk", label: RUN.label, path: f.path } : null);
      f.state = "done";
      RUN.ok++;
      if (++sinceRefresh >= 10) { sinceRefresh = 0; loadLists().then(render).catch(() => {}); }
    } catch (e) {
      f.state = "err";
      f.error = frenchError(e.message);
    }
    drawTray();
  }
  for (const f of FILES) if (f.state === "working") f.state = "wait";
  uploading = false;
  RUN.loop = false;
  drawTray();
  if (RUN.ok) { await loadLists(); render(); }
  function next() { return FILES.find((f) => f.state === "wait"); }
}
let trayTick = 0;
function drawTray() {
  // Many small files: redraw at most every 150 ms.
  const now = Date.now();
  if (uploading && now - trayTick < 150 && FILES.some((f) => f.state === "working")) { clearTimeout(drawTray.t); drawTray.t = setTimeout(drawTray, 160); return; }
  trayTick = now;
  const t = $("tray");
  const sendable = FILES.filter((f) => f.state !== "skip");
  const done = sendable.filter((f) => f.state === "done").length;
  const failed = sendable.filter((f) => f.state === "err");
  const skip = FILES.length - sendable.length;
  const total = sendable.reduce((s, f) => s + f.file.size, 0);
  const sent = sendable.reduce((s, f) => s + (f.state === "done" ? f.file.size : f.done), 0);
  const name = esc(RUN.folderName);
  t.classList.toggle("min", RUN.min);
  if (uploading) {
    const pos = Math.min(done + failed.length + 1, sendable.length);
    const secs = (now - RUN.start) / 1000;
    const left = secs > 4 && sent > 0 ? ((total - sent) / (sent / secs)) : null;
    const eta = left == null ? "" : left < 60 ? tr("moins d'une minute") : `environ ${Math.round(left / 60)} min`;
    const work = FILES.find((f) => f.state === "working");
    const recent = sendable.filter((f) => f.state === "done" || f.state === "err").slice(-2).reverse();
    const row = (f, st) => `<div class="t-row">${kindTile(f)}<span class="nm" title="${esc(f.path)}">${esc(splitPath(f.path)[1])}</span>${st}</div>`;
    t.innerHTML = tr`<div class="t-hd"><b>Envoi vers ${name} · ${pos} sur ${sendable.length}</b><button class="b icon" data-t="min" aria-label="${RUN.min ? tr("Déplier") : tr("Replier")}">${ic(RUN.min ? "up" : "down")}</button><button class="b icon" data-t="stop" aria-label="Arrêter l'envoi">${ic("x")}</button></div>
      <div class="gbar"><span style="width:${total ? Math.round((sent / total) * 100) : 0}%"></span></div>
      <div class="meta"><span>${bytes(sent)} sur ${bytes(total)}</span><span>${stopAsked ? tr("arrêt après ce fichier") : eta}</span></div>
      ${work ? row(work, `<span class="pct">${Math.round((work.done / Math.max(1, work.file.size)) * 100)} %</span><span class="st"><span class="spin"></span></span>`) : ""}
      ${recent.map((f) => row(f, f.state === "done" ? `<span class="st done">${ic("check")}</span>` : `<span class="st err" title="${esc(f.error)}">${ic("x")}</span>`)).join("")}
      <div class="note">Vous pouvez continuer à travailler. Gardez juste cet onglet ouvert.</div>`;
  } else {
    const n = RUN.ok;
    const lines = [];
    if (n) lines.push(tr`<p>Les aperçus se font sur le serveur, ils apparaissent en quelques minutes.</p>`);
    if (failed.length) lines.push(tr`<p class="er">${failed.length} fichier${failed.length > 1 ? "s" : ""} en erreur : ${esc(failed[0].error)}${failed.length > 1 ? "…" : ""}</p>`);
    if (skip) { const exts = [...new Set(FILES.filter((f) => f.state === "skip").map((f) => extOf(f.file.name)))].join(", "); lines.push(tr`<p>${skip} fichier${skip > 1 ? "s" : ""} ${esc(exts)} non envoyé${skip > 1 ? "s" : ""} : format pas encore pris en charge.</p>`); }
    if (stopAsked && FILES.some((f) => f.state === "wait")) lines.push(tr`<p>Envoi arrêté. ${FILES.filter((f) => f.state === "wait").length} fichiers restent à envoyer.</p>`);
    const title = n ? tr`${n} fichier${n > 1 ? "s" : ""} ajouté${n > 1 ? "s" : ""} à ${name}` : tr("Aucun fichier envoyé");
    const retry = failed.length || (stopAsked && FILES.some((f) => f.state === "wait"));
    t.innerHTML = tr`<div class="t-hd">${n ? `<span class="ok">${ic("check")}</span>` : ""}<b>${title}</b><button class="b icon" data-t="close" aria-label="Fermer">${ic("x")}</button></div>
      ${lines.length ? `<div class="note">${lines.join("")}</div>` : ""}
      <div class="acts">${n ? tr`<button class="b primary" data-t="see">Voir les ${n} nouveau${n > 1 ? "x" : ""}</button>` : ""}${retry ? tr`<button class="b" data-t="retry">Réessayer</button>` : ""}<button class="b" data-t="close">Fermer</button></div>`;
  }
  t.querySelectorAll("img[data-fallback]").forEach((img) => (img.onerror = () => { img.parentElement.innerHTML = ic("image"); }));
}
$("tray").addEventListener("click", (e) => {
  const b = e.target.closest("[data-t]");
  if (!b) return;
  const what = b.dataset.t;
  if (what === "min") { RUN.min = !RUN.min; drawTray(); }
  else if (what === "stop") { stopAsked = true; drawTray(); }
  else if (what === "close") { $("tray").hidden = true; RUN = null; resetUpload(); }
  else if (what === "retry") { for (const f of FILES) if (f.state === "err") { f.state = "wait"; f.error = ""; f.done = 0; } RUN.start = Date.now(); sendAll(); }
  else if (what === "see") {
    const folder = RUN.folder;
    $("tray").hidden = true;
    RUN = null;
    resetUpload();
    if (folder && folder !== S.folder) { location.href = `/id/mediatheque?folder=${encodeURIComponent(folder)}&view=all${EMB}`; return; }
    Object.assign(S, { view: "all", sort: "new", q: "", kind: "", source: "", status: "", tags: [], untagged: false, by: "" });
    render(true);
  }
});
window.addEventListener("beforeunload", (e) => { if (uploading) { e.preventDefault(); e.returnValue = ""; } });
/** Server messages are in English, for agents. The person reads French. */
function frenchError(msg) {
  if (!msg) return tr("Envoi interrompu");
  if (/^Images \(/.test(msg)) return tr("Format pas pris en charge");
  if (/too (big|large)|larger than|over \d/i.test(msg)) return tr("Fichier trop lourd");
  if (/space|quota|storage/i.test(msg)) return tr("Plus de place sur Dada");
  return msg;
}
async function sendOne(f, folderId, origin) {
  const up = await call("/id/api/media/uploads", { method: "POST", body: { name: f.file.name, size: f.file.size, mime: f.file.type || undefined } });
  const part = up.part_bytes || BOOT.part_bytes;
  const target = new URL(up.upload_url, location.origin);
  let offset = 0;
  while (offset < f.file.size || (f.file.size === 0 && offset === 0)) {
    const chunk = f.file.slice(offset, offset + part);
    target.searchParams.set("offset", String(offset));
    let res;
    for (let tries = 0; tries < 3; tries++) {
      res = await fetch(target.pathname + target.search, { method: "PUT", body: chunk, headers: { "content-type": "application/octet-stream" } }).catch(() => null);
      if (res && res.ok) break;
      await new Promise((r) => setTimeout(r, 800 * (tries + 1)));
    }
    if (!res || !res.ok) throw new Error((await res?.json().catch(() => null))?.error || tr("Envoi interrompu"));
    const out = await res.json();
    offset = out.next_offset ?? f.file.size;
    f.done = offset;
    drawTray();
    if (out.state === "complete") break;
  }
  const body = { file_id: up.id, folder_id: folderId, name: f.file.name };
  if (origin) { body.origin = origin; body.keep_original = false; }
  if (f.file.lastModified) body.taken_at = new Date(f.file.lastModified).toISOString();
  await call(`${API}/items`, { method: "POST", body });
}

/* Drop files anywhere on the page. */
let dragDepth = 0;
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes("Files");
document.addEventListener("dragenter", (e) => { if (!hasFiles(e) || !BOOT.can_edit) return; dragDepth++; $("dropTo").textContent = here ? here.name : tr("la médiathèque"); if ($("up").hidden) $("dropveil").classList.add("on"); else $("drop").classList.add("over"); });
document.addEventListener("dragleave", () => { if (--dragDepth <= 0) { dragDepth = 0; $("dropveil").classList.remove("on"); $("drop").classList.remove("over"); } });
document.addEventListener("dragover", (e) => { if (hasFiles(e)) e.preventDefault(); });
document.addEventListener("drop", async (e) => {
  if (!hasFiles(e) || !BOOT.can_edit) return;
  e.preventDefault();
  dragDepth = 0;
  $("dropveil").classList.remove("on");
  $("drop").classList.remove("over");
  const files = await droppedFiles(e.dataTransfer);
  if ($("up").hidden && !uploading) openUpload();
  addFiles(files);
});
/* Folders dropped from the desktop: walk them, keeping the path of each file. */
async function droppedFiles(dt) {
  const entries = [...dt.items].map((i) => i.webkitGetAsEntry?.()).filter(Boolean);
  if (!entries.length) return [...dt.files];
  const out = [];
  const walk = async (entry, path) => {
    if (entry.isFile) {
      const file = await new Promise((res, rej) => entry.file(res, rej));
      Object.defineProperty(file, "webkitRelativePath", { value: path + file.name });
      out.push(file);
    } else if (entry.isDirectory) {
      const reader = entry.createReader();
      for (;;) {
        const batch = await new Promise((res, rej) => reader.readEntries(res, rej));
        if (!batch.length) break;
        for (const c of batch) await walk(c, `${path}${entry.name}/`);
      }
    }
  };
  for (const e of entries) await walk(e, "");
  return out;
}

/* ---------- start ---------- */
async function loadLists() {
  try { LISTS = await call(`${API}/lists${S.folder ? `?folder=${encodeURIComponent(S.folder)}` : ""}`); } catch { /* reading still works */ }
}
paintIcons();
drawSel();
const START = { id: BOOT.open || new URL(location.href).searchParams.get("peek"), full: !!BOOT.open };
loadLists().then(async () => {
  await render(); // writes the address of the list
  if (!START.id) return;
  openViewer(START.id, false, START.full);
  history.replaceState({ media: START.id }, "", mediaUrl(START.id));
  tellFrame();
});
})();
