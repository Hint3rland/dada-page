/**
 * The floating tab bar of a set (/id/nav.js). Every brick loads it the same way, so the bar looks and
 * behaves the same on a Web page, a Doc, a Deck, a Sheet or a Canvas:
 *
 *   <script src="/id/nav.js" data-ref="<the id the brick knows>" data-kind="write" defer></script>
 *
 * or, in a single-page app, `window.dadaNav.show({ ref, kind })` and `window.dadaNav.hide()`.
 * It asks core which set holds the page (/id/api/library/set-for) and draws nothing when none does.
 * A brick that has a top bar puts an empty `<div data-dada-nav-slot></div>` in it: the tabs are drawn there, on the
 * bar's one line, and the elements marked `data-dada-nav-title` (the page's own title) are hidden, since the current
 * tab already names the page. A page without a slot gets a thin strip across its top instead: its body gets a band
 * for it (padding-top), <html> carries the class `has-dada-nav` and the variable --dada-nav-h (the band's height),
 * which a brick whose root is 100vh tall takes off. A page alone (no set yet) keeps its title and gets only « + ».
 * In the app's pages column (a frame marked data-dada-column) the app draws all this itself; the brick keeps its tools. A click opens the other page in the same tab, at its newest version.
 */
/** /id/nav.css, linked in the <head> of every brick: one tab to the next cross-fades instead of flashing white. */
export const NAV_CSS = `@view-transition { navigation: auto; }
::view-transition-group(root) { animation-duration: .18s; }
/* A brick in the app's pages column: the app shows « back / name » and the tabs on this same line, so the brick
   keeps only its tools, on the right (see « dada-column » in nav.js). data-dada-nav-extra marks what the app or a
   menu of the brick already offers. */
html[data-dada-column] :is([data-dada-nav-title], [data-dada-nav-slot], [data-dada-nav-extra]) { display: none !important; }
html[data-dada-column] header:has(> [data-dada-nav-slot], > * > [data-dada-nav-slot]) { border-bottom: 1px solid var(--d-line); box-sizing: border-box; height: 44px; justify-content: flex-end; }
html[data-dada-column] header > :has(> [data-dada-nav-slot]) { flex: 0 0 auto; order: 1; }
html[data-dada-column] header > :has(> [data-dada-nav-slot]) > .status { order: -1; }
`;

/** The script, with the sites that may drive the tab bar from around a frame (DADA_EMBED_ORIGINS, see config.ts). */
export function navScript(embedOrigins: readonly string[]): string {
  return NAV_SCRIPT.replace("__DADA_EMBED_ORIGINS__", JSON.stringify(embedOrigins));
}

export const NAV_SCRIPT = String.raw`(() => {
  // Inside one of Dada's own frames, the page around it draws the bar. Inside another site (a portal that
  // shows Dada pages, DADA_EMBED), this page is the outermost Dada page: it draws the bar itself.
  const inDadaFrame = (() => {
    if (window.parent === window) return false;
    try { return window.parent.location.origin === location.origin; } catch { return false; }
  })();
  const column = inDadaFrame && window.frameElement && window.frameElement.hasAttribute("data-dada-column");
  // A Doc on screen says so, for the openings of guests (page-views.ts). The other bricks do with here.js. Not a preview.
  if (location.pathname.includes("/id/write/") && !window.dadaOpened && (!inDadaFrame || column)) {
    window.dadaOpened = true;
    let said = "";
    const say = () => {
      const m = location.pathname.match(/\/id\/write\/d\/([^/?#]+)/);
      if (!m || m[1] === said || document.visibilityState !== "visible" || (column && !window.frameElement.getClientRects().length)) return;
      said = m[1];
      fetch("/id/api/opened", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ ref: decodeURIComponent(m[1]) }) }).catch(() => {});
    };
    say();
    setInterval(say, 1000);
  }
  // In the app's pages column, the app draws the path and the tabs over the left of this brick's own bar: say how
  // much room the tools on the right take ({type: "dada-column", tools: px}), and again each time it changes.
  if (column) {
    document.documentElement.setAttribute("data-dada-column", "");
    // Light or dark like the app around it: the two halves of the line must match.
    const appRoot = window.parent.document.documentElement;
    const asApp = () => {
      const top = window.parent.document.querySelector(".dada-doc > .dada-top");
      const m = String(window.parent.getComputedStyle(top || window.parent.document.body).backgroundColor).match(/\d+(\.\d+)?/g) || [];
      const dark = m.length >= 3 && 0.299 * m[0] + 0.587 * m[1] + 0.114 * m[2] < 128;
      document.documentElement.dataset.theme = dark ? "dark" : "light";
    };
    asApp();
    const themeWatch = new MutationObserver(() => setTimeout(asApp, 30));
    themeWatch.observe(appRoot, { attributes: true, attributeFilter: ["class", "data-theme", "style"] });
    addEventListener("pagehide", () => themeWatch.disconnect());
    try { matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => setTimeout(asApp, 60)); } catch {}
    let last = -1;
    const measure = () => {
      const slot = document.querySelector("[data-dada-nav-slot]");
      const bar = slot && slot.closest("header");
      if (!bar) return;
      let left = bar.getBoundingClientRect().right;
      for (const el of bar.querySelectorAll("a, button, .sync, .here-slot")) {
        const r = el.getBoundingClientRect();
        if (r.width && r.left < left) left = r.left;
      }
      const tools = Math.round(document.documentElement.clientWidth - left) + 6;
      if (tools !== last) { last = tools; window.parent.postMessage({ type: "dada-column", tools }, location.origin); }
    };
    // A bar drawn later (the Doc's) or whose tools come and go is measured again before the screen is painted.
    const watch = () => {
      measure();
      new MutationObserver(() => requestAnimationFrame(measure)).observe(document.body, { childList: true, subtree: true });
      addEventListener("resize", measure);
      // The faces of who is here come and go inside their own shadow tree.
      const faces = document.querySelector(".here-slot");
      if (faces) new ResizeObserver(measure).observe(faces);
      if (document.fonts) document.fonts.ready.then(measure);
    };
    if (document.body) watch(); else document.addEventListener("DOMContentLoaded", watch);
    return;
  }
  if (window.dadaNav || inDadaFrame) return;
  // The sites allowed to show this page in a frame (DADA_EMBED_ORIGINS). Core writes the list in when it serves the script.
  const EMBED = __DADA_EMBED_ORIGINS__;
  // Shown inside another site: that site may ask for annotations for its agent (/id/embed-annotate.js).
  if (window.parent !== window && !window.dadaEmbed) {
    const s = document.createElement("script");
    s.src = "/id/embed-annotate.js";
    s.defer = true;
    document.head.appendChild(s);
  }
  const me = document.currentScript;
  const HEIGHT = 40;
  let fitter = null, refit = null;
  let host = null, sheet = null, asked = 0, lastKey = "", lastSet = null, hidden = [];

  const css = ${"`"}
:host { all: initial; }
.bar { position: fixed; top: 0; left: 0; right: 0; z-index: 2147483000;
  display: flex; align-items: stretch; height: ${"${HEIGHT}"}px; box-sizing: border-box; padding: 0 12px;
  background: var(--bg); color: var(--tx); box-shadow: inset 0 -1px 0 var(--line);
  font: 13px/1 "Inter Variable", Inter, ui-sans-serif, -apple-system, "Segoe UI", Helvetica, Arial, sans-serif;
  -webkit-font-smoothing: antialiased; }
.bar { --bg: #fff; --tx: #37352f; --mut: #73726e; --line: #e9e9e7; --hov: rgba(55,53,47,.06); --accent: #2f6fe0; }
.bar.dark { --bg: #191919; --tx: #e6e6e4; --mut: #9b9a97; --line: #2f2f2f; --hov: rgba(255,255,255,.06); --accent: #5b8def; }
.bar.docked { --tx: var(--dn-tx, #37352f); --mut: color-mix(in srgb, var(--dn-tx, #37352f) 62%, transparent);
  --line: color-mix(in srgb, var(--dn-tx, #37352f) 22%, transparent); --hov: color-mix(in srgb, var(--dn-tx, #37352f) 7%, transparent); }
.bar.docked { position: static; height: 100%; padding: 0; background: transparent; box-shadow: none; font-size: 14px; min-width: 0; max-width: 100%; }
.set { display: flex; align-items: center; gap: 6px; margin: auto 0; height: 28px; padding: 0 8px 0 6px; border-radius: 6px;
  color: var(--mut); font-weight: 500; text-decoration: none; white-space: nowrap; max-width: 200px; flex: none; }
.set:hover { background: var(--hov); color: var(--tx); }
.set span { overflow: hidden; text-overflow: ellipsis; }
.set svg { flex: none; width: 15px; height: 15px; }
.sep { display: none; }
/* Tabs drawn like a browser's (17 Dec: underlined links did not read as tabs): an icon of the page's kind and
   its name, thin lines between the tabs. The open one is a filled block; under the pointer, a tab gets a lighter one and
   its ×. A gap keeps two blocks from touching (22 Dec). */
.tabs { display: flex; align-items: center; align-self: center; gap: 6px; height: 32px; margin-left: 4px; overflow-x: auto; scrollbar-width: none; min-width: 0; }
.tabs::-webkit-scrollbar { display: none; }
.tab { display: flex; flex: none; align-items: center; gap: 7px; height: 30px; padding: 0 12px; border-radius: 8px; color: var(--mut); text-decoration: none;
  white-space: nowrap; font-size: 13px; font-weight: 500; position: relative; transition: background-color .12s, color .12s; }
.tab svg { flex: none; width: 14px; height: 14px; opacity: .85; }
.tab + .tab::before { content: ""; position: absolute; left: -4px; top: 8px; bottom: 8px; width: 1px; background: var(--line); }
.tab:hover { color: var(--tx); background: color-mix(in srgb, var(--tx) 5%, transparent); }
.tab[aria-current="page"], .tab[aria-current="page"]:hover { color: var(--tx); background: var(--on); }
.tab:hover::before, .tab:hover + .tab::before, .tab[aria-current="page"]::before, .tab[aria-current="page"] + .tab::before { opacity: 0; }
.bar { --on: rgba(55,53,47,.08); }
.bar.dark { --on: rgba(255,255,255,.1); }
.bar.docked { --on: color-mix(in srgb, var(--dn-tx, #37352f) 10%, transparent); }
a:focus-visible, button:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; border-radius: 6px; }
.add:focus:not(:focus-visible) { outline: 0; }
/* « Détacher » (×) on a tab, and « + » after the tabs, for people who may change the set. */
/* The open tab always shows it. On the others its place is kept when hidden, so a tab never changes size under the pointer (18 Dec). */
.unlink { display: flex; visibility: hidden; align-items: center; justify-content: center; width: 18px; height: 18px; margin: 0 -6px 0 -2px; border-radius: 4px; color: var(--mut); cursor: pointer; }
.unlink svg { width: 13px; height: 13px; opacity: 1; }
.tab:hover .unlink, .tab:focus-visible .unlink, .tab[aria-current="page"] .unlink { visibility: visible; }
.unlink:hover { background: var(--hov); color: var(--tx); }
/* Drag a tab to put it elsewhere (23 Dec): the dragged tab fades, a line shows where it will land. */
.tab.dragging { opacity: .4; }
.tab.drop-l { box-shadow: inset 2px 0 0 var(--accent); }
.tab.drop-r { box-shadow: inset -2px 0 0 var(--accent); }
.add { flex: none; align-self: center; display: flex; align-items: center; justify-content: center; width: 28px; height: 28px; margin-left: 2px;
  border: 0; border-radius: 7px; background: none; color: var(--tx); cursor: pointer; }
.add:hover, .add[aria-expanded="true"] { background: var(--hov); color: var(--tx); }
.add svg { width: 15px; height: 15px; }
.pop { position: fixed; z-index: 2147483001; width: 380px; max-width: calc(100vw - 16px); box-sizing: border-box; padding: 10px;
  border-radius: 14px; background: var(--pbg); color: var(--ptx); box-shadow: 0 12px 40px rgba(15,15,15,.18), 0 0 0 1px var(--pline);
  font: 13px/1.3 "Inter Variable", Inter, ui-sans-serif, -apple-system, "Segoe UI", Helvetica, Arial, sans-serif; -webkit-font-smoothing: antialiased; }
.pop { --pbg: #fff; --ptx: #37352f; --pmut: #73726e; --pline: rgba(15,15,15,.08); --pfield: rgba(55,53,47,.06); --ptile: rgba(55,53,47,.045); --phov: rgba(55,53,47,.08); }
.pop.dark { --pbg: #252525; --ptx: #e6e6e4; --pmut: #9b9a97; --pline: rgba(255,255,255,.09); --pfield: rgba(255,255,255,.07); --ptile: rgba(255,255,255,.05); --phov: rgba(255,255,255,.09); }
.find { display: flex; align-items: center; gap: 9px; height: 40px; padding: 0 14px; border-radius: 20px; background: var(--pfield); color: var(--pmut); }
.find svg { flex: none; width: 16px; height: 16px; }
.find input { flex: 1; min-width: 0; border: 0; outline: 0; background: none; color: var(--ptx); font: inherit; font-size: 14px; }
.h { margin: 14px 4px 6px; color: var(--pmut); font-size: 12px; font-weight: 500; }
.list { display: flex; flex-direction: column; max-height: 220px; overflow-y: auto; }
.row { display: flex; align-items: center; gap: 9px; height: 34px; padding: 0 8px; border: 0; border-radius: 8px; background: none; color: var(--ptx);
  font: inherit; text-align: left; cursor: pointer; }
.row:hover, .row:focus-visible { background: var(--phov); outline: 0; }
.row svg { flex: none; width: 15px; height: 15px; color: var(--pmut); }
.row b { font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.row small { margin-left: auto; padding-left: 8px; color: var(--pmut); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 40%; }
.none { padding: 6px 8px; color: var(--pmut); }
.tiles { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px; }
.tile { display: flex; flex-direction: column; align-items: flex-start; gap: 12px; padding: 14px 14px 12px; border: 0; border-radius: 12px; background: var(--ptile);
  color: var(--ptx); font: inherit; font-size: 13.5px; font-weight: 500; cursor: pointer; text-align: left; }
.tile:hover, .tile:focus-visible { background: var(--phov); outline: 0; }
.tile svg { width: 18px; height: 18px; }
.tile[disabled] { opacity: .5; cursor: progress; }
.err { margin: 8px 4px 0; color: #d44c47; }
/* In a brick's bar the « ← » next to the tabs already goes back to the folder: no folder name there (17 Dec). */
.bar.docked .set { display: none; }
.bar.docked .tabs { margin-left: 0; }
/* The tabs take the room up to Partager, then scroll sideways (trackpad, or the mouse wheel); the names fade out before
   the edge and an arrow there says there is more; it also moves the tabs. */
.strip { display: flex; align-items: center; flex: 0 1 auto; min-width: 0; position: relative; }
.tabs { --f0: 24px; --f1: 60px; flex: 0 1 auto; position: relative; }
/* The small black tips. Fixed: the bar cuts what sticks out of it. */
.tip { position: fixed; z-index: 2147483002; padding: 5px 9px; border-radius: 7px; background: var(--tx, #1f1e1c); color: #fff; font: 500 12px/1.3 "Inter Variable", Inter, ui-sans-serif, -apple-system, "Segoe UI", sans-serif; white-space: nowrap; pointer-events: none; opacity: 0; transition: opacity .12s; }
.tip.on { opacity: 1; transition-delay: .2s; }
.bar.dark .tip { color: #191919; }
.go { position: absolute; top: 50%; width: 24px; height: 24px; margin-top: -12px; display: none; align-items: center; justify-content: center; padding: 0; border: 0; border-radius: 6px; background: none; color: var(--tx); cursor: pointer; }
.go:hover { background: var(--hov); }
.go svg { width: 14px; height: 14px; }
.go.l { left: 2px; }
.go.r { right: 0; }
.tabs.more-l ~ .go.l, .tabs.more-r ~ .go.r { display: flex; }
/* A phone: a finger swipes the tabs, the room goes to the open one. */
@media (max-width: 760px) { .tabs { --f0: 0px; --f1: 16px; } .tabs ~ .go { display: none !important; } }
.bar.docked { width: 100%; }
.tabs.more-r { -webkit-mask-image: linear-gradient(to right, #000 calc(100% - var(--f1)), transparent calc(100% - var(--f0))); mask-image: linear-gradient(to right, #000 calc(100% - var(--f1)), transparent calc(100% - var(--f0))); }
.tabs.more-l { -webkit-mask-image: linear-gradient(to right, transparent var(--f0), #000 var(--f1)); mask-image: linear-gradient(to right, transparent var(--f0), #000 var(--f1)); }
.tabs.more-l.more-r { -webkit-mask-image: linear-gradient(to right, transparent var(--f0), #000 var(--f1), #000 calc(100% - var(--f1)), transparent calc(100% - var(--f0))); mask-image: linear-gradient(to right, transparent var(--f0), #000 var(--f1), #000 calc(100% - var(--f1)), transparent calc(100% - var(--f0))); }
@media (max-width: 760px) { .set, .sep { display: none; } }
@media print { .bar { display: none; } }
${"`"};

  const isDark = () => {
    const root = document.documentElement;
    if (root.classList.contains("dark") || root.dataset.theme === "dark") return true;
    if (root.classList.contains("light") || root.dataset.theme === "light") return false;
    try {
      const saved = localStorage.getItem("artifact-review-theme");
      if (saved === "moon") return true;
      if (saved === "sun") return false;
    } catch {}
    return matchMedia("(prefers-color-scheme: dark)").matches;
  };

  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

  // The colour behind an element: the first ancestor with a background that is not transparent.
  const backgroundOf = (el) => {
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
      const c = getComputedStyle(n).backgroundColor;
      if (c && c !== "transparent" && !/rgba\([^)]*,\s*0\)$/.test(c)) return c;
    }
    return isDark() ? "#191919" : "#fff";
  };
  const darkColor = (c) => { const m = String(c).match(/\d+(\.\d+)?/g); return !!m && m.length >= 3 && (0.299 * m[0] + 0.587 * m[1] + 0.114 * m[2]) < 128; };
  // The icon of a page's kind, the same shapes as the library's.
  const PATHS = {
    page: '<circle cx="9" cy="9" r="6.5"/><path d="M2.5 9h13M9 2.5c2 2 2.8 4.2 2.8 6.5S11 13.5 9 15.5M9 2.5C7 4.5 6.2 6.7 6.2 9S7 13.5 9 15.5"/>',
    deck: '<rect x="2.5" y="3.5" width="13" height="9" rx="1.5"/><path d="M9 12.5v2.5M6 15h6"/>',
    write: '<path d="M4.5 2.5h6l3 3v10h-9z"/><path d="M7 8.5h4M7 11h4"/>',
    sheet: '<rect x="2.5" y="3.5" width="13" height="11" rx="1.5"/><path d="M2.5 7.5h13M2.5 11h13M7 7.5v7"/>',
    board: '<rect x="2.5" y="2.5" width="13" height="13" rx="2"/><path d="M6 6h3v3M12 12H9V9"/>',
    workflow: '<rect x="2.4" y="2.9" width="4.2" height="4.2" rx="1.3"/><rect x="2.4" y="10.9" width="4.2" height="4.2" rx="1.3"/><rect x="11.4" y="6.9" width="4.2" height="4.2" rx="1.3"/><path d="M6.6 5H8a1.4 1.4 0 0 1 1.4 1.4v1.2A1.4 1.4 0 0 0 10.8 9h.6M6.6 13H8a1.4 1.4 0 0 0 1.4-1.4v-1.2A1.4 1.4 0 0 1 10.8 9"/>',
  };
  // A workflow is filed as a canvas: its address tells them apart.
  const tabIcon = (t) => icon(/\/id\/canvas\/wfl_/.test(t.url) ? "workflow" : t.kind);
  const icon = (kind) => '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round">' + (PATHS[kind] || PATHS.page) + "</svg>";
  const SVG = (d) => '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round">' + d + "</svg>";
  const PLUS = SVG('<path d="M9 3.5v11M3.5 9h11"/>');
  const LEFT = SVG('<path d="M11 4.5L6.5 9l4.5 4.5"/>'), RIGHT = SVG('<path d="M7 4.5L11.5 9 7 13.5"/>');
  // « Détacher » a tab, drawn like a browser's close (20 Dec: the broken-link icon did not read).
  const CLOSE = SVG('<path d="M5 5l8 8M13 5l-8 8"/>');
  const SEARCH = SVG('<circle cx="8" cy="8" r="5"/><path d="m15 15-3.4-3.4"/>');

  const send = (method, url, body) => fetch(url, {
    method, credentials: "same-origin",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify(body === undefined ? {} : body),
  }).then(async (r) => { const b = await r.json().catch(() => null); if (!r.ok) throw new Error((b && b.error) || "Ça n'a pas marché."); return b; });
  const setPath = () => "/id/api/library/folders/" + encodeURIComponent(lastSet.folder.id) + "/set";
  const openTab = (set, itemId) => { const tab = set && set.tabs.find((t) => t.item_id === itemId); if (tab) location.assign(inApp(tab.url).href); };
  const refresh = () => { const k = lastKey; lastKey = ""; if (k) show(Object.fromEntries(new URLSearchParams(k))); };

  // Add a tab to the set: a page of the project ({item_id}) or a new one in the set's folder ({new: "write" | "sheet"
  // | "board" | "workflow", title?}). Used by « + » and by the site around the page (an agent). Resolves with the new set.
  const addTab = (spec) => {
    if (!lastSet) return Promise.reject(new Error("Cette page n'est dans aucun ensemble."));
    if (!lastSet.can_edit) return Promise.reject(new Error("Tu ne peux pas changer cet ensemble."));
    // A page alone becomes the set's first tab before the one added.
    const first = () => (lastSet.starting ? send("POST", setPath() + "/tabs", { item_id: lastSet.current }) : Promise.resolve());
    if (spec && spec.item_id) return first().then(() => send("POST", setPath() + "/tabs", { item_id: String(spec.item_id), move: spec.move === true })).then((b) => b.set);
    const kind = spec && spec.new;
    if (!["write", "sheet", "board", "workflow"].includes(kind)) return Promise.reject(new Error("Donne item_id, ou new: write, sheet, board ou workflow."));
    const folder = lastSet.folder.id;
    const title = (spec.title && String(spec.title).trim().slice(0, 200)) || (kind === "write" ? "Sans titre" : kind === "sheet" ? "Nouveau sheet" : kind === "workflow" ? "Nouveau workflow" : "Nouveau canvas");
    return first().then(() => kind === "write"
      ? send("POST", "/id/write/api/docs", { title, folder_id: folder }).then((b) => send("POST", setPath() + "/tabs", { kind: "write", ref: b.id, title, url: "/id/write/d/" + b.id }))
      : send("POST", kind === "sheet" ? "/id/api/sheet" : "/id/api/canvas", { title, folder_id: folder, kind }).then((b) => send("POST", setPath() + "/tabs", { item_id: b.item_id })))
      .then((b) => b.set);
  };

  // Close a tab: the page leaves the set but stays in its folder. Closing the open page's own tab moves to the
  // next tab (or the one before), as a browser does, so the set stays on screen (20 Dec).
  const closeTab = (itemId) => {
    const before = lastSet ? lastSet.tabs.map((t) => t.item_id) : [];
    const at = before.indexOf(itemId);
    const wasOpen = lastSet && lastSet.current === itemId;
    return send("DELETE", setPath() + "/tabs/" + encodeURIComponent(itemId)).then((b) => {
      const set = b && b.set;
      const left = set ? set.tabs : [];
      if (wasOpen && left.length) {
        const next = left[Math.min(Math.max(at, 0), left.length - 1)];
        if (next) { location.assign(next.url); return set; }
      }
      refresh();
      return set;
    });
  };

  // Put the tabs in a new order. The bar shows it at once; the server keeps the labels.
  const reorder = (ids) => {
    if (!lastSet) return Promise.reject(new Error("Cette page n'est dans aucun ensemble."));
    if (!lastSet.can_edit) return Promise.reject(new Error("Tu ne peux pas changer cet ensemble."));
    const byId = new Map(lastSet.tabs.map((t) => [t.item_id, t]));
    const tabs = ids.filter((id) => byId.has(id)).map((id) => byId.get(id));
    for (const t of lastSet.tabs) if (!tabs.includes(t)) tabs.push(t);
    draw({ ...lastSet, tabs });
    return send("PUT", setPath() + "/order", { item_ids: tabs.map((t) => t.item_id) }).then((b) => b.set).catch((e) => { refresh(); throw e; });
  };

  let pop = null;
  const closePop = () => {
    if (!pop) return;
    pop.remove(); pop = null;
    const add = host && host.shadowRoot.querySelector(".add");
    if (add) add.setAttribute("aria-expanded", "false");
    document.removeEventListener("pointerdown", outside, true);
  };
  const outside = (e) => { if (pop && !e.composedPath().includes(pop) && !e.composedPath().some((n) => n.classList && n.classList.contains && n.classList.contains("add"))) closePop(); };

  // « + »: look for a page of the project to add as a tab, or make a new one in the set's folder.
  const openPop = (button) => {
    if (pop) return closePop();
    const r = button.getBoundingClientRect();
    pop = document.createElement("div");
    pop.className = "pop" + (darkColor(backgroundOf(button.getRootNode().host || button)) ? " dark" : "");
    pop.setAttribute("role", "dialog");
    pop.setAttribute("aria-label", "Ajouter un onglet");
    pop.innerHTML =
      '<label class="find">' + SEARCH + '<input placeholder="Chercher une page, ou nommer la nouvelle" aria-label="Chercher une page"></label>' +
      '<div class="h">Pages du projet</div><div class="list"></div>' +
      '<div class="h">Nouveau</div><div class="tiles">' +
      '<button class="tile" type="button" data-new="write">' + icon("write") + "Doc</button>" +
      '<button class="tile" type="button" data-new="sheet">' + icon("sheet") + "Sheet</button>" +
      '<button class="tile" type="button" data-new="board">' + icon("board") + "Canvas</button>" +
      '<button class="tile" type="button" data-new="workflow">' + icon("workflow") + "Workflow</button></div>" +
      '<div class="err" hidden></div>';
    host.shadowRoot.appendChild(pop);
    const left = Math.max(8, Math.min(r.left - 8, innerWidth - pop.offsetWidth - 8));
    pop.style.setProperty("left", left + "px");
    pop.style.setProperty("top", r.bottom + 6 + "px");
    button.setAttribute("aria-expanded", "true");
    document.addEventListener("pointerdown", outside, true);
    const input = pop.querySelector("input"), list = pop.querySelector(".list"), err = pop.querySelector(".err");
    const fail = (e) => { err.hidden = false; err.textContent = e.message; pop.querySelectorAll("[disabled]").forEach((b) => b.removeAttribute("disabled")); };
    let asking = 0;
    const load = () => {
      const mine = ++asking;
      fetch(setPath() + "/candidates?q=" + encodeURIComponent(input.value), { credentials: "same-origin", headers: { accept: "application/json" } })
        .then((r) => r.json()).then((b) => {
          if (mine !== asking || !pop) return;
          const pages = ((b && b.pages) || []).filter((p) => !lastSet || p.item_id !== lastSet.current);
          const link = /^(https?:\/\/|\/)/.test(input.value.trim());
          // A pasted link: the page it points to. From another project (or no folder), it will be moved here.
          const note = (p) => p.in_set ? "déjà un onglet" : p.move ? (p.folder ? "sera déplacée depuis « " + p.folder + " »" : "sera rangée dans ce dossier") : p.folder;
          list.innerHTML = pages.length ? pages.map((p) => '<button class="row" type="button" data-pick="' + esc(p.item_id) + '"' + (p.move ? ' data-move="1"' : "") + (p.in_set ? " disabled" : "") + ">" + icon(p.kind) + "<b>" + esc(p.title) + "</b>" + (note(p) ? "<small>" + esc(note(p)) + "</small>" : "") + "</button>").join("")
            : '<div class="none">' + (link ? "Ce lien ne mène à aucune page que tu peux voir." : input.value ? "Aucune page de ce nom. Crée-la en dessous." : "Toutes les pages du projet sont déjà là.") + "</div>";
        }).catch(() => undefined);
    };
    input.addEventListener("input", load);
    pop.addEventListener("keydown", (e) => { if (e.key === "Escape") { closePop(); button.focus(); } });
    pop.addEventListener("click", (e) => {
      const pick = e.target.closest("[data-pick]"), make = e.target.closest("[data-new]");
      // A page alone becomes the set's first tab before the one added.
      if (pick) {
        pick.setAttribute("disabled", "");
        addTab({ item_id: pick.dataset.pick, move: pick.dataset.move === "1" }).then((set) => openTab(set, pick.dataset.pick)).catch(fail);
      } else if (make) {
        pop.querySelectorAll("[data-new]").forEach((b) => b.setAttribute("disabled", ""));
        addTab({ new: make.dataset.new, title: input.value.trim() }).then((set) => { const t = set && set.tabs[set.tabs.length - 1]; if (t) location.assign(t.url); }).catch(fail);
      }
    });
    load();
    input.focus();
  };

  function onClick(e) {
    const unlink = e.target.closest("[data-unlink]");
    if (unlink) {
      e.preventDefault(); e.stopPropagation();
      closeTab(unlink.dataset.unlink).catch(() => undefined);
      return;
    }
    const add = e.target.closest(".add");
    if (add) return openPop(add);
    // Between two pages of the same single-page app (the Web pages, in /review), only the content changes:
    // the address moves and the app follows it (popstate), without reloading the page or the bar.
    const tab = e.target.closest("a.tab");
    if (!tab || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const to = inApp(tab.getAttribute("href"));
    if (to.origin !== location.origin || to.pathname !== "/review" || location.pathname !== "/review") return;
    e.preventDefault();
    const picked = lastSet && lastSet.tabs.find((t) => t.url === tab.getAttribute("href"));
    if (picked) goTo(picked);
  }

  // Inside the app (/review), a Doc, Sheet or Canvas opens in its pages column: /review?doc=<kind>:<ref>.
  const inApp = (href) => {
    const to = new URL(href, location.href);
    if (to.origin !== location.origin || location.pathname !== "/review") return to;
    const m = to.pathname.match(/^\/id\/(write\/d|sheet|canvas)\/([^/?#]+)\/?$/);
    if (!m || m[2] === "new") return to;
    const kind = m[1] === "write/d" ? "write" : m[1] === "sheet" ? "sheet" : "board";
    const next = new URL("/review", location.href);
    const folder = new URLSearchParams(location.search).get("folder");
    next.searchParams.set("doc", kind + ":" + decodeURIComponent(m[2]));
    if (folder) next.searchParams.set("folder", folder);
    return next;
  };

  // Open one tab of the set: in place between two pages of the app, else a normal page load.
  const goTo = (tab) => {
    if (!lastSet || tab.item_id === lastSet.current) return;
    const to = inApp(tab.url);
    if (to.origin !== location.origin || to.pathname !== "/review" || location.pathname !== "/review") return location.assign(to.href);
    if (host) for (const a of host.shadowRoot.querySelectorAll("a.tab")) {
      if (a.getAttribute("href") === tab.url) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
    }
    lastSet = { ...lastSet, current: tab.item_id };
    if (refit) refit();
    history.pushState(null, "", to.pathname + to.search + to.hash);
    dispatchEvent(new PopStateEvent("popstate"));
    tell("changed");
  };

  // ---- Driven by the site around the page (DADA_EMBED) ----
  // A portal that shows this page in a frame, and its agent, can read and change the tabs with postMessage:
  //   frame.contentWindow.postMessage({ type: "dada-tabs", action: "list" | "open" | "add" | "remove" | "move", id, ... }, dadaOrigin)
  //   open:   {item_id} or {index} (from 0) or {label}
  //   add:    {item_id} (a page of the project) or {new: "write" | "sheet" | "board" | "workflow", title?}; open: false to stay here
  //   remove: {item_id} (the page stays in its folder)
  //   move:   {item_id | index | label, to} puts that tab at place « to » (from 0)
  // Each request gets one answer {type: "dada-tabs", reply_to: id, ok, set?, error?}. The page also sends
  // {type: "dada-tabs", event: "changed", set} when the tabs or the open tab change (and on each page load).
  // Only the sites in DADA_EMBED_ORIGINS are heard, and every change uses the rights of the person signed in.
  const framedBy = window.parent !== window && EMBED.length ? EMBED : [];
  const shape = (set) => set ? {
    folder: { id: set.folder.id, title: set.folder.title },
    current: set.current || null,
    can_edit: !!set.can_edit,
    tabs: (set.starting ? [] : set.tabs).map((t, i) => ({ index: i, item_id: t.item_id, label: t.label, kind: t.kind || "page", url: new URL(t.url, location.href).href })),
  } : null;
  const post = (msg) => { for (const o of framedBy) { try { window.parent.postMessage(msg, o); } catch {} } };
  function tell(event) { if (framedBy.length) post({ type: "dada-tabs", event, set: shape(lastSet) }); }
  if (framedBy.length) addEventListener("message", (e) => {
    const m = e.data;
    if (e.source !== window.parent || !framedBy.includes(e.origin) || !m || m.type !== "dada-tabs" || !m.action) return;
    const answer = (body) => { try { e.source.postMessage({ type: "dada-tabs", reply_to: m.id === undefined ? null : m.id, ...body }, e.origin); } catch {} };
    const fail = (err) => answer({ ok: false, error: (err && err.message) || String(err) });
    const find = () => {
      const tabs = lastSet && !lastSet.starting ? lastSet.tabs : [];
      if (m.item_id !== undefined) return tabs.find((t) => t.item_id === String(m.item_id));
      if (typeof m.index === "number") return tabs[m.index];
      if (m.label !== undefined) { const l = String(m.label).toLowerCase(); return tabs.find((t) => t.label.toLowerCase() === l) || tabs.find((t) => t.label.toLowerCase().includes(l)); }
      return undefined;
    };
    if (m.action === "list") return answer({ ok: true, set: shape(lastSet) });
    if (m.action === "open") {
      const tab = find();
      if (!tab) return fail(new Error("Aucun onglet ne correspond."));
      answer({ ok: true, set: shape({ ...lastSet, current: tab.item_id }) });
      return goTo(tab);
    }
    if (m.action === "add") return addTab(m).then((set) => {
      const added = m.item_id ? set.tabs.find((t) => t.item_id === String(m.item_id)) : set.tabs[set.tabs.length - 1];
      answer({ ok: true, set: shape({ ...set, can_edit: lastSet.can_edit }) });
      if (added && m.open !== false) location.assign(added.url); else refresh();
    }).catch(fail);
    if (m.action === "remove") {
      const tab = find();
      if (!tab) return fail(new Error("Aucun onglet ne correspond."));
      if (!lastSet.can_edit) return fail(new Error("Tu ne peux pas changer cet ensemble."));
      const canEdit = lastSet.can_edit;
      return closeTab(tab.item_id).then((set) => answer({ ok: true, set: shape(set ? { ...set, can_edit: canEdit } : null) })).catch(fail);
    }
    if (m.action === "move") {
      const tab = find();
      const to = Number(m.to);
      if (!tab) return fail(new Error("Aucun onglet ne correspond."));
      if (!Number.isInteger(to)) return fail(new Error("Donne to : la nouvelle place de l'onglet, à partir de 0."));
      const ids = lastSet.tabs.map((t) => t.item_id).filter((id) => id !== tab.item_id);
      ids.splice(Math.max(0, Math.min(to, ids.length)), 0, tab.item_id);
      const canEdit = lastSet.can_edit;
      return reorder(ids).then((set) => answer({ ok: true, set: shape(set ? { ...set, can_edit: canEdit } : null) })).catch(fail);
    }
    fail(new Error("Action inconnue : list, open, add, remove ou move."));
  });

  const slotOf = () => document.querySelector("[data-dada-nav-slot]");
  const unband = () => {
    document.documentElement.classList.remove("has-dada-nav");
    document.documentElement.style.removeProperty("--dada-nav-h");
    if (document.body) { document.body.style.removeProperty("padding-top"); document.body.style.removeProperty("box-sizing"); }
  };
  const unhideTitles = () => { for (const el of hidden) el.style.removeProperty("display"); hidden = []; };

  // Live news of the set: the tabs changed (someone added or detached one), or the person's agent opens a tab.
  let news = null, newsFolder = null;
  // A page alone whose brick has no top bar yet (see show).
  let waiting = null;
  const listen = (folderId) => {
    if (folderId === newsFolder) return;
    if (news) news.close();
    news = null; newsFolder = folderId;
    if (!folderId || typeof EventSource !== "function") return;
    news = new EventSource("/id/api/library/folders/" + encodeURIComponent(folderId) + "/set/events", { withCredentials: true });
    news.addEventListener("changed", () => refresh());
    news.addEventListener("open", (e) => {
      let d = null; try { d = JSON.parse(e.data); } catch {}
      if (!d || !lastSet) return;
      const tab = lastSet.tabs.find((t) => t.item_id === d.item_id);
      if (tab) goTo(tab); else if (d.url) location.assign(d.url);
    });
  };

  const hide = () => {
    listen(null);
    closePop();
    asked++;
    lastKey = "";
    lastSet = null;
    waiting = null;
    if (host) host.remove();
    host = null;
    unhideTitles();
    unband();
  };

  const draw = (set) => {
    closePop();
    waiting = null;
    const changed = !lastSet || lastSet.current !== set.current || JSON.stringify(lastSet.tabs) !== JSON.stringify(set.tabs);
    lastSet = set;
    if (changed) setTimeout(() => tell("changed"), 0);
    listen(set.starting ? null : set.folder.id);
    const slot = slotOf();
    // A slot marked "tabs" is a line of its own under the brick's title: only the tabs and « + » go there,
    // and the brick keeps its title and the folder's name (older versions of the app's shell).
    const tabsOnly = !!slot && slot.getAttribute("data-dada-nav-slot") === "tabs";
    // A page alone: its title stays, with « + » after it. One tab repeating the title said it twice (22 Dec).
    const alone = !!slot && !tabsOnly && !!set.starting;
    if (!host) {
      host = document.createElement("dada-nav");
      host.attachShadow({ mode: "open" });
    }
    if (slot) {
      // Docked in the brick's own top bar: the slot stretches to the bar's height, the tabs' line sits on its border.
      for (const [k, v] of [["display", "flex"], ["align-self", "stretch"], ["min-width", "0"], ["flex", alone ? "0 0 auto" : "1000 1 0px"], ["overflow", "hidden"]]) slot.style.setProperty(k, v);
      host.style.setProperty("display", "flex");
      host.style.setProperty("min-width", "0");
      host.style.setProperty("flex", "1 1 auto");
      if (host.parentNode !== slot) slot.appendChild(host);
      // Docked, the tabs take the colour of the bar's own text, whatever theme the brick shows.
      host.style.setProperty("--dn-tx", getComputedStyle(slot.parentElement || slot).color);
      host.style.setProperty("--dn-bg", backgroundOf(slot));
      unhideTitles();
      if (!tabsOnly && !alone) for (const el of document.querySelectorAll("[data-dada-nav-title]")) {
        if (el.style.display !== "none") { el.style.setProperty("display", "none"); hidden.push(el); }
      }
      unband();
    } else {
      host.style.removeProperty("display");
      if (host.parentNode !== document.body) document.body.appendChild(host);
      unhideTitles();
    }
    const folderLink = "/review?folder=" + encodeURIComponent(set.folder.id);
    const tabs = (alone ? [] : set.tabs).map((t) =>
      '<a class="tab" href="' + esc(t.url) + '" data-item="' + esc(t.item_id) + '"' + (set.can_edit && !set.starting ? ' draggable="true"' : ' draggable="false"') + (t.item_id === set.current ? ' aria-current="page"' : "") + '>' +
      tabIcon(t) + "<span>" + esc(t.label) + "</span>" +
      (set.can_edit && !set.starting ? '<span class="unlink" role="button" tabindex="-1" data-unlink="' + esc(t.item_id) + '" data-tip="Détacher l\'onglet (la page reste dans le dossier)" aria-label="Détacher ' + esc(t.label) + '">' + CLOSE + "</span>" : "") +
      "</a>").join("");
    // Drawn again, the strip stays where the person left it.
    const old = host.shadowRoot.querySelector(".tabs"), scrolled = old ? old.scrollLeft : 0;
    // A constructed style sheet: allowed by pages whose CSP refuses inline <style> (the app's shell).
    if (!sheet && "adoptedStyleSheets" in Document.prototype) {
      try { sheet = new CSSStyleSheet(); sheet.replaceSync(css); } catch { sheet = null; }
    }
    if (sheet) host.shadowRoot.adoptedStyleSheets = [sheet];
    host.shadowRoot.innerHTML = (sheet ? "" : "<style>" + css + "</style>") +
      '<nav class="bar' + (slot ? " docked" : "") + (tabsOnly ? " tabs-only" : "") + ((slot ? darkColor(backgroundOf(slot)) : isDark()) ? " dark" : "") + '" aria-label="' + esc(set.folder.title) + '">' +
      '<a class="set" href="' + folderLink + '" title="' + esc((set.project ? set.project.title + " · " : "") + set.folder.title) + '">' +
      '<svg width="15" height="15" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 5.5a1.5 1.5 0 0 1 1.5-1.5h3l1.5 1.5H14a1.5 1.5 0 0 1 1.5 1.5v6a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 13Z"/></svg>' +
      "<span>" + esc(set.folder.title) + '</span></a><span class="sep" aria-hidden="true">/</span>' +
      '<div class="strip"><div class="tabs">' + tabs + '</div><button class="go l" type="button" tabindex="-1" aria-hidden="true">' + LEFT + '</button><button class="go r" type="button" tabindex="-1" aria-hidden="true">' + RIGHT + "</button></div>" +
      (set.can_edit ? '<button class="add" type="button" aria-haspopup="dialog" aria-expanded="false" data-tip="' + (set.starting ? "Regrouper avec d\'autres pages, en onglets" : "Ajouter un onglet") + '" aria-label="Ajouter un onglet">' + PLUS + "</button>" : "") +
      '<span class="tip" aria-hidden="true"></span></nav>';
    if (!host.dataset.wired) {
      host.dataset.wired = "1";
      host.shadowRoot.addEventListener("click", onClick);
      // Drag and drop to reorder the tabs, for people who may change the set.
      let dragged = null;
      const clearDrop = () => { for (const t of host.shadowRoot.querySelectorAll(".drop-l, .drop-r")) t.classList.remove("drop-l", "drop-r"); };
      const side = (tab, e) => { const r = tab.getBoundingClientRect(); return e.clientX < r.left + r.width / 2 ? "l" : "r"; };
      host.shadowRoot.addEventListener("dragstart", (e) => {
        const tab = e.target.closest && e.target.closest("a.tab");
        if (!tab || !lastSet || !lastSet.can_edit || lastSet.starting) { if (tab) e.preventDefault(); return; }
        dragged = tab;
        tab.classList.add("dragging");
        e.dataTransfer.effectAllowed = "move";
        try { e.dataTransfer.setData("text/plain", tab.dataset.item || ""); } catch {}
      });
      host.shadowRoot.addEventListener("dragover", (e) => {
        const tab = dragged && e.target.closest && e.target.closest("a.tab");
        if (!tab) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        clearDrop();
        if (tab !== dragged) tab.classList.add("drop-" + side(tab, e));
      });
      host.shadowRoot.addEventListener("drop", (e) => {
        const tab = dragged && e.target.closest && e.target.closest("a.tab");
        if (!tab) return;
        e.preventDefault();
        const from = dragged.dataset.item, onto = tab.dataset.item, after = side(tab, e) === "r";
        clearDrop();
        if (!from || !onto || from === onto) return;
        const ids = lastSet.tabs.map((t) => t.item_id).filter((id) => id !== from);
        ids.splice(ids.indexOf(onto) + (after ? 1 : 0), 0, from);
        reorder(ids).catch(() => undefined);
      });
      host.shadowRoot.addEventListener("dragend", () => { if (dragged) dragged.classList.remove("dragging"); dragged = null; clearDrop(); });
      host.shadowRoot.addEventListener("pointerover", (e) => {
        const tip = host.shadowRoot.querySelector(".tip"), on = e.target.closest && e.target.closest("[data-tip]");
        if (!tip) return;
        tip.classList.toggle("on", !!on && !pop);
        if (!on) return;
        tip.textContent = on.dataset.tip;
        const r = on.getBoundingClientRect();
        tip.style.setProperty("left", Math.max(8, Math.min(r.left + r.width / 2 - tip.offsetWidth / 2, innerWidth - tip.offsetWidth - 8)) + "px");
        tip.style.setProperty("top", r.bottom + 10 + "px");
      });
      const noTip = () => { const tip = host && host.shadowRoot.querySelector(".tip"); if (tip) tip.classList.remove("on"); };
      host.addEventListener("pointerleave", noTip);
      host.shadowRoot.addEventListener("pointerdown", noTip);
      // Under the mouse, the other tab's page starts loading already, so the click opens it sooner.
      host.shadowRoot.addEventListener("pointerover", (e) => {
        const a = e.target.closest && e.target.closest("a.tab");
        if (!a || a.getAttribute("aria-current") === "page" || a.dataset.warm) return;
        a.dataset.warm = "1";
        const to = new URL(a.getAttribute("href"), location.href);
        if (to.origin !== location.origin || (to.pathname === "/review" && location.pathname === "/review")) return;
        const link = document.createElement("link");
        link.rel = "prefetch"; link.href = to.href;
        document.head.appendChild(link);
      });
    }
    // (No view-transition-name on the bar: it would make it a stacking context, and the « + » panel would slide
    // under the brick. The whole page cross-fades instead, see /id/nav.css.)
    const strip = host.shadowRoot.querySelector(".tabs");
    const bar = host.shadowRoot.querySelector(".bar");
    const edges = () => {
      strip.classList.toggle("more-l", strip.scrollLeft > 2);
      strip.classList.toggle("more-r", strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 2);
    };
    strip.addEventListener("scroll", edges, { passive: true });
    // A mouse wheel scrolls the tabs sideways too.
    strip.addEventListener("wheel", (e) => {
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && strip.scrollWidth > strip.clientWidth) { strip.scrollLeft += e.deltaY; e.preventDefault(); }
    }, { passive: false });
    // The open tab is always in view, clear of the fades; the strip moves only when it must, so it does not jump
    // from one page to the next.
    const reveal = () => {
      const current = strip.querySelector('[aria-current="page"]');
      if (!current) return edges();
      const clear = Math.max(0, Math.min(60, (strip.clientWidth - current.offsetWidth) / 2));
      const left = current.offsetLeft - clear, right = current.offsetLeft + current.offsetWidth + clear;
      if (left < strip.scrollLeft) strip.scrollLeft = Math.max(0, left);
      else if (right > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = right - strip.clientWidth;
      edges();
    };
    for (const [side, way] of [[".go.l", -1], [".go.r", 1]]) host.shadowRoot.querySelector(side).addEventListener("click", () => {
      strip.scrollBy({ left: way * strip.clientWidth * 0.6, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    });
    strip.scrollLeft = scrolled;
    if (fitter) fitter.disconnect();
    fitter = new ResizeObserver(reveal);
    fitter.observe(bar);
    refit = reveal;
    reveal();
    if (!slot) {
      // A strip across the top of the page: the brick starts below it.
      document.documentElement.classList.add("has-dada-nav");
      document.documentElement.style.setProperty("--dada-nav-h", HEIGHT + "px");
      document.body.style.setProperty("box-sizing", "border-box");
      document.body.style.setProperty("padding-top", HEIGHT + "px");
    }
  };

  const show = (page) => {
    const q = new URLSearchParams();
    if (page && page.item) q.set("item", page.item);
    if (page && page.ref) q.set("ref", page.ref);
    if (page && page.kind) q.set("kind", page.kind);
    const key = q.toString();
    if (!key) return hide();
    if (key === lastKey && host) return;
    const mine = ++asked;
    lastKey = key;
    fetch("/id/api/library/set-for?" + key, { credentials: "same-origin", headers: { accept: "application/json" } })
      .then((r) => (r.ok ? r.json() : null))
      .then((body) => {
        if (mine !== asked) return;
        const set = body && body.set;
        // A page alone (set.starting) gets its one tab and « + » only where the brick has a top bar to hold them.
        if (!set || (set.starting ? !slotOf() : set.tabs.length < 2)) {
          const k = lastKey; hide(); lastKey = k;
          // The brick may still be drawing its top bar (a Doc does): « + » comes as soon as the bar is there.
          if (set && set.starting) waiting = set;
          return;
        }
        draw(set);
      })
      .catch(() => undefined);
  };

  // Follow the app's light or dark theme.
  const followTheme = () => {
    const bar = host && host.shadowRoot.querySelector(".bar");
    if (bar) bar.classList.toggle("dark", host.parentNode && host.parentNode !== document.body ? darkColor(backgroundOf(host.parentNode)) : isDark());
    if (bar && host.parentNode && host.parentNode !== document.body) setTimeout(() => {
      if (!host || !host.parentNode || host.parentNode === document.body) return;
      host.style.setProperty("--dn-tx", getComputedStyle(host.parentNode.parentElement || host.parentNode).color);
      host.style.setProperty("--dn-bg", backgroundOf(host.parentNode));
    }, 50);
  };
  new MutationObserver(followTheme).observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-theme"] });
  // Pages that follow the system through CSS alone change no class: listen to the system too.
  try { matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => setTimeout(followTheme, 30)); } catch {}
  // Hidden while something is shown full screen (a deck being presented).
  document.addEventListener("fullscreenchange", () => { if (host) host.style.display = document.fullscreenElement ? "none" : ""; });

  // Which page is open, read from the address when the brick does not say it.
  const fromAddress = () => {
    const path = location.pathname;
    let m;
    if ((m = path.match(/\/id\/write\/d\/([^/?#]+)/))) return { ref: decodeURIComponent(m[1]), kind: "write" };
    if ((m = path.match(/^\/id\/sheet\/([^/?#]+)/))) return { ref: decodeURIComponent(m[1]), kind: "sheet" };
    if ((m = path.match(/^\/id\/canvas\/([^/?#]+)/))) return { ref: decodeURIComponent(m[1]), kind: "board" };
    if ((m = path.match(/^\/id\/deck\/([^/?#]+)/)) && m[1] !== "new") return { ref: decodeURIComponent(m[1]) };
    if (path === "/review" || path.startsWith("/review/")) {
      // A Doc, Sheet or Canvas shown in the app's pages column: /review?doc=<kind>:<ref>.
      const doc = new URLSearchParams(location.search).get("doc");
      if (doc && doc.includes(":")) return { ref: doc.slice(doc.indexOf(":") + 1), kind: doc.slice(0, doc.indexOf(":")) };
      const artifact = new URLSearchParams(location.search).get("artifact");
      return artifact ? { ref: artifact } : null;
    }
    return null;
  };
  let manual = false;
  const follow = () => { if (!manual) { const page = fromAddress(); if (page) show(page); else if (host || lastKey) hide(); } };

  window.dadaNav = { show: (page) => { manual = true; show(page); }, hide: () => { manual = true; hide(); }, auto: () => { manual = false; lastKey = ""; follow(); } };
  const start = () => {
    let href = location.href;
    // Single-page apps change the address without reloading, and draw their top bar (and its slot) after it,
    // or draw it again.
    setInterval(() => {
      if (location.href !== href) { href = location.href; follow(); }
      else if (lastSet && host && (slotOf() ? host.parentNode !== slotOf() : !host.isConnected)) draw(lastSet);
    }, 400);
    addEventListener("popstate", follow);
    // The app draws its top bar again when the page changes: move the tabs into the new slot at once, before
    // the screen is painted, so the bar never blinks out (18 Dec; the 400 ms check above was visible).
    new MutationObserver(() => {
      if (waiting && slotOf()) return draw(waiting);
      if (!lastSet || !host) return;
      const slot = slotOf();
      if (slot ? host.parentNode !== slot : !host.isConnected) draw(lastSet);
    }).observe(document.body, { childList: true, subtree: true });
    const ref = me && me.dataset.ref, item = me && me.dataset.item;
    if (ref || item) { manual = true; show({ ref, item, kind: me.dataset.kind }); return; }
    follow();
  };
  if (document.body) start(); else document.addEventListener("DOMContentLoaded", start);
})();`;
