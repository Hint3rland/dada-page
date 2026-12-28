/* Dada Page: the "Exporter" menu. Any button with data-export="<library item or folder id>"
 * opens a small list of formats (Word, Excel, PowerPoint, PDF, Markdown…). Served at /id/export-menu.js.
 * In the app's pages column, the page can also be renamed or deleted: the app around it does it. */
(() => {
  const css = `.dx-pop{position:fixed;z-index:1000;min-width:260px;max-width:320px;padding:6px;background:var(--d-bg,#fff);color:var(--d-ink,#1F1E1C);border-radius:10px;box-shadow:0 0 0 1px rgba(15,15,15,.08),0 8px 24px -6px rgba(15,15,15,.25);font:400 14px/1.3 var(--d-font,Inter,ui-sans-serif,-apple-system,"Segoe UI",sans-serif)}
.dx-pop .dx-h{padding:6px 10px 4px;font-size:12px;color:var(--d-ink-3,#8C8B87)}
.dx-pop a{display:flex;flex-direction:column;gap:1px;padding:7px 10px;border-radius:6px;color:inherit;text-decoration:none}
.dx-pop button{display:block;width:100%;padding:7px 10px;border:0;border-radius:6px;background:none;color:inherit;font:inherit;text-align:left;cursor:pointer}
.dx-pop .dx-del{color:var(--d-accent,#d9634c)}
.dx-pop :is(a,button):hover,.dx-pop :is(a,button):focus{background:rgba(55,53,47,.07);outline:none}
.dx-pop a small{font-size:12px;color:var(--d-ink-3,#8C8B87)}
.dx-pop .dx-sep{height:1px;margin:4px 6px;background:rgba(55,53,47,.1)}`;
  let pop = null;
  const close = () => {
    pop?.remove();
    pop = null;
  };
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  async function open(btn) {
    return show(btn.dataset.export, btn.getBoundingClientRect(), btn.dataset.exportProject);
  }
  const inApp = () => document.documentElement.hasAttribute("data-dada-column");
  const ask = (what) => {
    close();
    window.parent.postMessage({ type: "dada-page-menu", what }, location.origin);
  };
  /** id: a library item, a folder, or a brick's own id; r: where to show it (a button's box). */
  async function show(id, r, projectId) {
    close();
    if (!id) return;
    if (!document.getElementById("dx-css")) document.head.insertAdjacentHTML("beforeend", `<style id="dx-css">${css}</style>`);
    pop = document.createElement("div");
    pop.className = "dx-pop";
    pop.setAttribute("role", "menu");
    pop.innerHTML = `<div class="dx-h">Exporter…</div>`;
    document.body.appendChild(pop);
    pop.style.top = `${r.bottom + 6}px`;
    pop.style.left = `${Math.max(8, Math.min(innerWidth - 330, r.right - 280))}px`;
    try {
      const res = await fetch(`/id/api/export/${encodeURIComponent(id)}`, { credentials: "same-origin" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || res.status);
      if (!pop) return;
      const links = data.formats
        .map((f) => `<a role="menuitem" href="${esc(f.url)}" ${f.format === "pdf" ? 'target="_blank" rel="noopener"' : "download"}><span>${esc(f.label)}</span><small>${esc(f.hint || "")}</small></a>`)
        .join("");
      const project = projectId
        ? `<div class="dx-sep"></div><a role="menuitem" href="/id/export/${encodeURIComponent(projectId)}/zip" download><span>Tout le projet (.zip)</span><small>chaque élément dans son format</small></a>`
        : "";
      const rename = inApp() ? `<button role="menuitem" type="button" data-what="rename">Renommer</button><div class="dx-sep"></div>` : "";
      const remove = inApp() ? `<div class="dx-sep"></div><button role="menuitem" type="button" class="dx-del" data-what="delete">Supprimer</button>` : "";
      pop.innerHTML = `${rename}<div class="dx-h">Exporter « ${esc(data.title)} »</div>${links}${project}${remove}`;
      pop.querySelectorAll("[data-what]").forEach((b) => b.addEventListener("click", () => ask(b.dataset.what)));
      pop.querySelectorAll("a").forEach((a) => a.addEventListener("click", () => setTimeout(close, 50)));
    } catch (e) {
      if (pop) pop.innerHTML = `<div class="dx-h">L'export n'est pas disponible : ${esc(e.message)}</div>`;
    }
  }
  document.addEventListener("click", (ev) => {
    const btn = ev.target.closest?.("[data-export]");
    if (btn) {
      ev.preventDefault();
      ev.stopPropagation();
      return pop ? close() : open(btn);
    }
    if (pop && !pop.contains(ev.target)) close();
  }, true);
  document.addEventListener("keydown", (ev) => ev.key === "Escape" && close());
  // For pages that open it themselves (the deck editor, when its "Exporter" button is pressed).
  window.dadaExportMenu = { open: (id, rect, projectId) => show(id, rect, projectId), close };
})();
