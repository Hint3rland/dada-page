/**
 * « Annoter pour l'agent » when a Dada page is shown inside another site (/id/embed-annotate.js).
 *
 * A site listed in DADA_EMBED_ORIGINS (for example a client portal with its own chat and agent) shows a Dada
 * page in a frame. nav.js loads this script when the page's parent is such a site. The site then talks to the
 * page by messages, and only that site:
 *
 *   site → page  { type: "dada-embed", op: "hello" }                 the page answers "ready"
 *   site → page  { type: "dada-embed", op: "annotate", on: true }     annotation mode on (false: off)
 *   page → site  { type: "dada-embed", op: "ready", page }            page = { title, url }
 *   page → site  { type: "dada-embed", op: "annotations", page, items }   when the person presses Envoyer
 *   page → site  { type: "dada-embed", op: "annotate-off" }          the person closed the mode in the page
 *
 * Each item: { kind: "text" | "zone", comment, quote?, context?, near?, rect: { x, y, w, h } } in page pixels.
 * In annotation mode the person selects a text (Texte) or draws a box (Zone), writes a note, and adds more;
 * a bar at the bottom says how many and sends them all at once. Nothing is saved in Dada: the notes go to the
 * site's chat, for its agent. (Comments that stay on the page are Dada's own comments, unchanged.)
 */
export function embedAnnotateScript(origins: readonly string[]): string {
  return EMBED_ANNOTATE_SCRIPT.replace('"__ORIGINS__"', JSON.stringify(origins));
}

const EMBED_ANNOTATE_SCRIPT = String.raw`(() => {
  if (window.dadaEmbed || window.parent === window) return;
  const ORIGINS = "__ORIGINS__";
  if (!Array.isArray(ORIGINS) || ORIGINS.length === 0) return;
  try { if (window.parent.location.origin === location.origin) return; } catch {}

  // The site around the page: from the browser when it says, else from the first allowed "hello".
  let site = null;
  const ancestor = location.ancestorOrigins && location.ancestorOrigins[0];
  if (ancestor && ORIGINS.includes(ancestor)) site = ancestor;
  else { try { const r = document.referrer && new URL(document.referrer).origin; if (r && ORIGINS.includes(r)) site = r; } catch {} }

  const page = () => ({ title: document.title, url: location.href });
  const post = (msg) => { if (site) window.parent.postMessage({ type: "dada-embed", ...msg }, site); };

  let on = false, tool = "text", items = [], host = null, root = null, layer = null, pop = null, drag = null;

  const css = ${"`"}
:host { all: initial; }
* { box-sizing: border-box; }
.ui { font: 13px/1.3 "Inter Variable", Inter, ui-sans-serif, -apple-system, "Segoe UI", Helvetica, Arial, sans-serif; -webkit-font-smoothing: antialiased; }
.bar { position: fixed; left: 50%; bottom: 20px; transform: translateX(-50%); z-index: 2147483600; display: flex; align-items: center; gap: 4px;
  height: 44px; padding: 0 6px 0 14px; border-radius: 14px; background: #232323; color: #f2f2f0; box-shadow: 0 10px 30px rgba(0,0,0,.3), 0 0 0 1px rgba(255,255,255,.08); }
.bar .n { margin-right: 6px; white-space: nowrap; }
.bar button { height: 32px; padding: 0 10px; border: 0; border-radius: 9px; background: none; color: inherit; font: inherit; cursor: pointer; white-space: nowrap; }
.bar button:hover { background: rgba(255,255,255,.08); }
.bar button[aria-pressed="true"] { background: rgba(255,255,255,.14); }
.bar .send { background: #3d6fe0; color: #fff; font-weight: 500; margin-left: 4px; }
.bar .send:hover { background: #4a7cf0; }
.bar .send[disabled] { opacity: .45; cursor: default; }
.sep { width: 1px; height: 20px; background: rgba(255,255,255,.12); margin: 0 4px; }
.layer { position: fixed; inset: 0; z-index: 2147483500; cursor: crosshair; }
.box { position: absolute; z-index: 2147483400; border: 2px solid #3d6fe0; border-radius: 4px; background: rgba(61,111,224,.10); pointer-events: none; }
.box.draft { border-style: dashed; }
.box b { position: absolute; top: -11px; left: -11px; width: 22px; height: 22px; border-radius: 11px; background: #3d6fe0; color: #fff;
  font: 600 11px/22px Inter, ui-sans-serif, sans-serif; text-align: center; }
.pop { position: fixed; z-index: 2147483650; display: flex; align-items: center; gap: 6px; width: 340px; max-width: calc(100vw - 16px);
  padding: 6px 6px 6px 14px; border-radius: 22px; background: #2b2b2b; box-shadow: 0 10px 30px rgba(0,0,0,.3), 0 0 0 1px rgba(255,255,255,.08); }
.pop input { flex: 1; min-width: 0; height: 32px; border: 0; outline: 0; background: none; color: #f2f2f0; font: inherit; font-size: 14px; }
.pop input::placeholder { color: #8f8e8b; }
.pop button { width: 32px; height: 32px; border: 0; border-radius: 16px; background: #3d6fe0; color: #fff; font: inherit; font-size: 16px; cursor: pointer; }
${"`"};

  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  const pageRect = (r) => ({ x: Math.round(r.left + scrollX), y: Math.round(r.top + scrollY), w: Math.round(r.width), h: Math.round(r.height) });

  // The words around a place: the nearest heading above it, and the text of the block it sits in.
  const nearOf = (node) => {
    let n = node && node.nodeType === 1 ? node : node && node.parentElement;
    if (!n) return "";
    if (n.tagName === "IFRAME") return "(dans la page affichée)";
    const block = n.closest("p,li,h1,h2,h3,h4,h5,h6,td,th,figcaption,blockquote,section,article,div") || n;
    let heading = "";
    for (let h = block; h && !heading; h = h.previousElementSibling || h.parentElement) {
      if (/^H[1-6]$/.test(h.tagName)) heading = h.textContent.trim();
      else { const inner = h.querySelector && h.querySelector("h1,h2,h3"); if (inner && h !== block) heading = inner.textContent.trim(); }
    }
    const text = (block.innerText || block.textContent || "").replace(/\s+/g, " ").trim().slice(0, 240);
    return heading && !text.startsWith(heading) ? heading.slice(0, 120) + " · " + text : text;
  };

  const draw = () => {
    if (!root) return;
    root.querySelectorAll(".box").forEach((b) => b.remove());
    items.forEach((it, i) => {
      const b = el("div", "box");
      b.style.cssText = "position:fixed;left:" + (it.rect.x - scrollX) + "px;top:" + (it.rect.y - scrollY) + "px;width:" + it.rect.w + "px;height:" + it.rect.h + "px";
      b.appendChild(el("b", "", String(i + 1)));
      root.appendChild(b);
    });
    const n = root.querySelector(".n"); if (n) n.textContent = "Annotation · " + items.length;
    const send = root.querySelector(".send"); if (send) send.disabled = items.length === 0;
  };

  const closePop = () => { if (pop) { pop.remove(); pop = null; } root && root.querySelectorAll(".box.draft").forEach((b) => b.remove()); };

  // Ask for the note, then keep the annotation.
  const ask = (base) => {
    closePop();
    const r = base.rect;
    const d = el("div", "box draft");
    d.style.cssText = "position:fixed;left:" + (r.x - scrollX) + "px;top:" + (r.y - scrollY) + "px;width:" + r.w + "px;height:" + r.h + "px";
    root.appendChild(d);
    pop = el("div", "pop ui");
    const input = el("input"); input.placeholder = "Ce que l'agent doit faire ici…"; input.setAttribute("aria-label", "Note pour l'agent");
    const ok = el("button", "", "↑"); ok.setAttribute("aria-label", "Ajouter l'annotation");
    pop.append(input, ok);
    const top = Math.min(innerHeight - 60, r.y - scrollY + r.h + 8);
    pop.style.left = Math.max(8, Math.min(innerWidth - 348, r.x - scrollX)) + "px";
    pop.style.top = Math.max(8, top) + "px";
    root.appendChild(pop);
    const keep = () => { items.push({ ...base, comment: input.value.trim() }); closePop(); draw(); };
    ok.addEventListener("click", keep);
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); keep(); } if (e.key === "Escape") closePop(); });
    setTimeout(() => input.focus(), 0);
  };

  const onMouseUp = (e) => {
    if (!on || tool !== "text" || (host && e.composedPath().includes(host))) return;
    const sel = getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return;
    const quote = sel.toString().replace(/\s+/g, " ").trim();
    if (!quote) return;
    const range = sel.getRangeAt(0);
    ask({ kind: "text", quote: quote.slice(0, 1000), context: nearOf(range.commonAncestorContainer), rect: pageRect(range.getBoundingClientRect()) });
  };

  const setTool = (t) => {
    tool = t;
    root.querySelectorAll("[data-tool]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.tool === t)));
    layer.style.display = t === "zone" ? "block" : "none";
  };

  const start = () => {
    if (on) return;
    on = true;
    host = document.createElement("dada-embed-annotate");
    root = host.attachShadow({ mode: "open" });
    const style = document.createElement("style"); style.textContent = css; root.appendChild(style);
    layer = el("div", "layer");
    layer.addEventListener("pointerdown", (e) => {
      closePop();
      drag = { x: e.clientX, y: e.clientY, box: el("div", "box draft") };
      root.appendChild(drag.box);
      layer.setPointerCapture(e.pointerId);
    });
    layer.addEventListener("pointermove", (e) => {
      if (!drag) return;
      const x = Math.min(drag.x, e.clientX), y = Math.min(drag.y, e.clientY);
      drag.box.style.cssText = "position:fixed;left:" + x + "px;top:" + y + "px;width:" + Math.abs(e.clientX - drag.x) + "px;height:" + Math.abs(e.clientY - drag.y) + "px";
    });
    layer.addEventListener("pointerup", (e) => {
      if (!drag) return;
      const r = { left: Math.min(drag.x, e.clientX), top: Math.min(drag.y, e.clientY), width: Math.abs(e.clientX - drag.x), height: Math.abs(e.clientY - drag.y) };
      drag.box.remove(); drag = null;
      if (r.width < 8 || r.height < 8) return;
      layer.style.display = "none";
      const under = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      layer.style.display = "block";
      ask({ kind: "zone", near: nearOf(under), rect: pageRect(r) });
    });
    root.appendChild(layer);
    const bar = el("div", "bar ui");
    bar.appendChild(el("span", "n", "Annotation · 0"));
    const t1 = el("button", "", "Texte"); t1.dataset.tool = "text";
    const t2 = el("button", "", "Zone"); t2.dataset.tool = "zone";
    t1.addEventListener("click", () => setTool("text")); t2.addEventListener("click", () => setTool("zone"));
    const clear = el("button", "", "Effacer"); clear.addEventListener("click", () => { items = []; closePop(); draw(); });
    const send = el("button", "send", "Envoyer");
    send.addEventListener("click", () => { if (!items.length) return; post({ op: "annotations", page: page(), items }); items = []; stop(true); });
    const close = el("button", "", "✕"); close.setAttribute("aria-label", "Fermer"); close.addEventListener("click", () => stop(true));
    bar.append(t1, t2, el("span", "sep"), clear, send, close);
    root.appendChild(bar);
    document.documentElement.appendChild(host);
    setTool(document.querySelector("iframe") && !document.querySelector("[contenteditable], article, main p") ? "zone" : "text");
    draw();
  };

  const stop = (tell) => {
    if (!on) return;
    on = false; closePop();
    host && host.remove(); host = root = layer = null;
    if (tell) post({ op: "annotate-off" });
  };

  addEventListener("mouseup", onMouseUp, true);
  addEventListener("scroll", () => { if (on) draw(); }, true);
  addEventListener("keydown", (e) => { if (on && e.key === "Escape" && !pop) stop(true); });
  addEventListener("message", (e) => {
    if (e.source !== window.parent || !ORIGINS.includes(e.origin)) return;
    const d = e.data;
    if (!d || d.type !== "dada-embed") return;
    if (!site) site = e.origin;
    if (e.origin !== site) return;
    if (d.op === "hello") post({ op: "ready", page: page() });
    if (d.op === "annotate") { if (d.on) start(); else stop(false); }
  });
  window.dadaEmbed = { start, stop };
  post({ op: "ready", page: page() });
})();
`;
