import type { Role, User } from "./db.ts";
import type { Entry, Folder, Item, Library, Viewer } from "./library.ts";
import { esc } from "./views.ts";

/** The library pages: a Notion-like sidebar tree of projects and folders, and a calm main column. */

export type LibraryView =
  | { kind: "home"; error?: string }
  | { kind: "folder"; folder: Folder; error?: string }
  | { kind: "item"; item: Item; error?: string }
  | { kind: "missing" };

interface Ctx {
  user: User;
  teamName: string;
  role: Role;
  folders: Folder[];
  items: Item[];
  members: { id: string; name: string; email: string }[];
  library: Library;
  viewer: Viewer;
  view: LibraryView;
}

const KIND: Record<string, { label: string; icon: string; cls: string }> = {
  page: { label: "Web", icon: "◩", cls: "c" },
  deck: { label: "Deck", icon: "▭", cls: "d" },
  write: { label: "Doc", icon: "≡", cls: "w" },
  sheet: { label: "Sheet", icon: "▦", cls: "s" },
  board: { label: "Canvas", icon: "▧", cls: "c" },
};
/** A kind this page does not know yet still shows, as a plain page. */
const kindOf = (kind: string) => KIND[kind] ?? { label: kind, icon: "◩", cls: "c" };
const PROJECT_COLORS = ["#1f1e1c", "#2e6fd8", "#2f8a5b", "#d4493c", "#b07d12", "#7a4fc9"];

export function libraryPage(ctx: Ctx): string {
  const { view } = ctx;
  let title = "Projets";
  let crumbs = `<b>Projets</b>`;
  let body = "";
  let current: string | null = null;
  if (view.kind === "home") {
    body = homeBody(ctx);
  } else if (view.kind === "folder") {
    current = view.folder.id;
    title = view.folder.name;
    crumbs = breadcrumb(ctx, view.folder.parent_id, view.folder.name);
    body = folderBody(ctx, view.folder);
  } else if (view.kind === "item") {
    current = view.item.id;
    title = view.item.title;
    crumbs = breadcrumb(ctx, view.item.folder_id, view.item.title);
    body = itemBody(ctx, view.item);
  } else {
    title = "Introuvable";
    body = `<h1>Introuvable</h1><p class="lead">Cet élément n'existe pas, ou vous n'y avez pas accès.</p>`;
  }
  const error = "error" in view && view.error ? `<div class="error">${esc(view.error)}</div>` : "";
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · Dada Page</title><style>${STYLE}</style></head><body>
<aside class="side">
  <a class="brand" href="/id"><span class="logo">D</span>${esc(ctx.teamName)}</a>
  <a class="row" href="/">▦&nbsp; Bibliothèque</a>
  <a class="row${view.kind === "home" ? " on" : ""}" href="/id/library">◫&nbsp; Tous les projets</a>
  <div class="sec"><span>Projets</span><button class="plus" type="button" data-open="new-project" title="Nouveau projet">＋</button></div>
  <form id="new-project" class="mini" method="post" action="/id/library/new-folder" hidden><input name="name" placeholder="Nom du projet" required maxlength="200"><input type="hidden" name="back" value="/id/library"></form>
  ${sidebarTree(ctx, current)}
  ${outsideList(ctx, current)}
  <div class="grow"></div>
  <a class="row" href="/id/team">◔&nbsp; Équipe</a>
</aside>
<main><div class="top">${crumbs}</div><div class="wrap">${error}${body}</div></main>
<script>${SCRIPT}</script></body></html>`;
}

// ---------- sidebar ----------

function sidebarTree(ctx: Ctx, current: string | null): string {
  const openIds = new Set<string>();
  if (current) {
    const item = ctx.items.find((i) => i.id === current);
    for (const f of ctx.library.pathOf(item ? item.folder_id : current)) openIds.add(f.id);
  }
  const projects = ctx.folders.filter((f) => !f.parent_id);
  if (!projects.length) return `<p class="hint">Aucun projet pour l'instant.</p>`;
  return projects.map((p, n) => folderNode(ctx, p, 0, openIds, current, n)).join("");
}

function folderNode(ctx: Ctx, f: Folder, depth: number, openIds: Set<string>, current: string | null, n = 0): string {
  const subs = ctx.folders.filter((x) => x.parent_id === f.id);
  const items = ctx.items.filter((i) => i.folder_id === f.id);
  const pad = 22 + depth * 16;
  const icon = depth === 0 ? projectIcon(f, n) : `<span class="fold">▤</span>`;
  const lock = f.restricted ? `<span class="lock" title="Accès restreint">🔒</span>` : "";
  const label = `<a class="row tree${current === f.id ? " on" : ""}" style="padding-left:${pad}px" href="/id/library/f/${f.id}">${icon}<span class="name">${esc(f.name)}</span>${lock}</a>`;
  if (!subs.length && !items.length) return `<div class="leaf">${label}</div>`;
  const inner =
    subs.map((s) => folderNode(ctx, s, depth + 1, openIds, current)).join("") +
    items.map((i) => itemRow(i, depth + 1, current)).join("");
  return `<details${openIds.has(f.id) || current === f.id ? " open" : ""}><summary style="--pad:${pad}px">${label}</summary>${inner}</details>`;
}

function itemRow(i: Item, depth: number, current: string | null): string {
  const k = kindOf(i.kind);
  return `<a class="row tree${current === i.id ? " on" : ""}" style="padding-left:${22 + depth * 16}px" href="/id/library/i/${i.id}"><span class="ic ${k.cls}">${k.icon}</span><span class="name">${esc(i.title)}</span></a>`;
}

function outsideList(ctx: Ctx, current: string | null): string {
  const loose = ctx.items.filter((i) => !i.folder_id).slice(0, 12);
  if (!loose.length) return "";
  return `<div class="sec"><span>Hors projet</span></div>${loose.map((i) => itemRow(i, 0, current)).join("")}`;
}

/**
 * The app stores its own project icons as "dp:<icon>:<colour>" (drawn by the app). Here only an emoji is
 * drawn; an app icon shows as the project's initial on its colour.
 */
const APP_COLORS: Record<string, string> = {
  coral: "#d9634c", red: "#d4493c", orange: "#d97a2b", yellow: "#b07d12", green: "#2f8a5b", teal: "#1f8a8a",
  blue: "#2e6fd8", purple: "#7a4fc9", pink: "#c94f8a", brown: "#8a5a3c", gray: "#6f6e69", grey: "#6f6e69", ink: "#1f1e1c",
};
const appIcon = (icon: string | null) => (icon?.startsWith("dp:") ? { color: APP_COLORS[icon.split(":")[2] ?? ""] ?? null } : null);
const emojiOf = (icon: string | null) => (icon && !icon.startsWith("dp:") ? icon : null);

function projectIcon(f: Folder, n: number): string {
  const emoji = emojiOf(f.icon);
  if (emoji) return `<span class="ic emoji">${esc(emoji)}</span>`;
  const color = appIcon(f.icon)?.color ?? PROJECT_COLORS[n % PROJECT_COLORS.length];
  return `<span class="ic p" style="background:${color}">${esc(f.name.slice(0, 1).toUpperCase())}</span>`;
}

function breadcrumb(ctx: Ctx, parentId: string | null, last: string): string {
  const parts = ctx.library.pathOf(parentId).map((f) => `<a href="/id/library/f/${f.id}">${esc(f.name)}</a>`);
  return [`<a href="/id/library">Projets</a>`, ...parts, `<b>${esc(last)}</b>`].join(`<span class="sep">/</span>`);
}

// ---------- pages ----------

function homeBody(ctx: Ctx): string {
  const projects = ctx.folders.filter((f) => !f.parent_id);
  const cards = projects
    .map(
      (p, n) =>
        `<a class="card" href="/id/library/f/${p.id}">${projectIcon(p, n)}<div><b>${esc(p.name)}</b><small>${count(ctx.library.countBelow(ctx.viewer, p.id), "élément")}${p.restricted ? " · accès restreint 🔒" : ""}</small></div></a>`,
    )
    .join("");
  const loose = ctx.items.filter((i) => !i.folder_id);
  return `<h1>Projets</h1>
<div class="pills"><span class="pill">${count(projects.length, "projet")}</span><span class="pill">${count(ctx.items.length, "élément")}</span></div>
<p class="desc">Un projet est un dossier. Il peut contenir des sous-dossiers, et des pages, decks, documents et tableaux. Claude et ChatGPT peuvent y ranger ce qu'ils publient.</p>
<form class="inline" method="post" action="/id/library/new-folder"><input name="name" placeholder="Nom du nouveau projet" required maxlength="200"><input type="hidden" name="back" value="/id/library"><button>＋ Nouveau projet</button></form>
${cards ? `<div class="cards">${cards}</div>` : ""}
${loose.length ? `<div class="lbl">Hors projet</div>${itemsTable(ctx, loose, "/id/library")}` : ""}`;
}

function folderBody(ctx: Ctx, f: Folder): string {
  const isProject = !f.parent_id;
  const subs = ctx.folders.filter((x) => x.parent_id === f.id);
  const items = ctx.items.filter((i) => i.folder_id === f.id);
  const back = `/id/library/f/${f.id}`;
  const access = f.restricted
    ? `🔒 ${count(ctx.library.accessOf(f.id).length, "personne")}`
    : ctx.library.pathOf(f.parent_id).some((p) => p.restricted)
      ? "🔒 Comme le dossier parent"
      : `👥 Toute l'équipe`;
  const backlinks = ctx.library.backlinks(ctx.viewer, f.id);
  const linked = ctx.library.outlinks(ctx.viewer, f.id);
  const cards = subs
    .map((s) => {
      const nSub = ctx.folders.filter((x) => x.parent_id === s.id).length;
      const nItems = ctx.items.filter((i) => i.folder_id === s.id).length;
      const bits = [nSub ? count(nSub, "dossier") : "", nItems ? count(nItems, "élément") : "", s.restricted ? "restreint 🔒" : ""].filter(Boolean);
      return `<a class="card" href="/id/library/f/${s.id}"><span class="fold big">▤</span><div><b>${esc(s.name)}</b><small>${esc(bits.join(" · ") || "Vide")}</small></div></a>`;
    })
    .join("");
  return `${emojiOf(f.icon) ? `<div class="emoji-big">${esc(emojiOf(f.icon)!)}</div>` : ""}<h1>${esc(f.name)}</h1>
<div class="pills"><span class="pill">${isProject ? "Projet" : "Dossier"}</span><span class="pill">${count(ctx.library.countBelow(ctx.viewer, f.id), "élément")}</span><span class="pill">${access}</span>${linked
    .map((l) => `<a class="pill" href="/id/library/go/${l.id}">🔗 ${esc(l.title)}</a>`)
    .join("")}</div>
${f.description ? `<p class="desc">${esc(f.description)}</p>` : ""}
${cards ? `<div class="cards">${cards}</div>` : ""}
<div class="lbl">Dans ce ${isProject ? "projet" : "dossier"}</div>
${items.length ? itemsTable(ctx, items, back) : `<p class="hint">Rien ici pour l'instant. Demandez à Claude de publier dans « ${esc(ctx.library.pathOf(f.id).map((p) => p.name).join("/"))} ».</p>`}
${backlinksBlock(backlinks)}
<details class="settings"><summary>Réglages du ${isProject ? "projet" : "dossier"}</summary>
  <form method="post" action="/id/library/new-folder" class="inline"><input type="hidden" name="parent_id" value="${f.id}"><input type="hidden" name="back" value="${back}"><input name="name" placeholder="Nom du sous-dossier" required maxlength="200"><button>＋ Sous-dossier</button></form>
  <form method="post" action="/id/library/f/${f.id}/edit"><input type="hidden" name="id" value="${f.id}"><input type="hidden" name="back" value="${back}">
    <div class="grid"><label>Nom<input name="name" value="${esc(f.name)}" required maxlength="200"></label>${appIcon(f.icon) ? `<label>Icône<small style="display:block;padding:9px 0">Choisie dans l'app</small></label>` : `<label>Icône<input name="icon" value="${esc(f.icon ?? "")}" maxlength="4" placeholder="🌙"></label>`}</div>
    <label>Description<input name="description" value="${esc(f.description ?? "")}" maxlength="500"></label><button>Enregistrer</button></form>
  <form method="post" action="/id/library/move-folder" class="inline"><input type="hidden" name="id" value="${f.id}"><input type="hidden" name="back" value="${back}">
    <select name="parent_id">${folderOptions(ctx, f.parent_id, f.id, "Aucun (en faire un projet)")}</select><button>Déplacer</button></form>
  ${accessForm(ctx, f, back)}
  <form method="post" action="/id/library/delete-folder" class="inline"><input type="hidden" name="id" value="${f.id}"><input type="hidden" name="back" value="${back}"><button class="danger">Supprimer ce dossier vide</button></form>
</details>`;
}

function itemBody(ctx: Ctx, i: Item): string {
  const k = kindOf(i.kind);
  const back = `/id/library/i/${i.id}`;
  const path = ctx.library.pathOf(i.folder_id).map((p) => p.name).join(" / ");
  const out = ctx.library.outlinks(ctx.viewer, i.id);
  return `<h1>${esc(i.title)}</h1>
<div class="pills"><span class="pill"><span class="ic ${k.cls} sm">${k.icon}</span> ${k.label}</span><span class="pill">${esc(ctx.members.find((m) => m.id === i.created_by)?.name ?? "")} · ${esc(day(i.updated_at))}</span><span class="pill">📁 ${esc(path || "Hors projet")}</span></div>
${i.url ? `<p><a class="btn" href="${esc(i.url)}">Ouvrir</a></p>` : ""}
<form method="post" action="/id/library/move-item" class="inline"><input type="hidden" name="id" value="${i.id}"><input type="hidden" name="back" value="${back}">
  <select name="folder_id">${folderOptions(ctx, i.folder_id, null, "Hors projet")}</select><button>Ranger ici</button></form>
${out.length ? `<div class="lbl">Cette page cite</div>${entryRows(out)}` : ""}
${backlinksBlock(ctx.library.backlinks(ctx.viewer, i.id))}`;
}

function itemsTable(ctx: Ctx, items: Item[], back: string): string {
  return `<table>${items
    .map((i) => {
      const k = kindOf(i.kind);
      const who = ctx.members.find((m) => m.id === i.created_by)?.name ?? "";
      return `<tr><td><a class="item" href="/id/library/i/${i.id}"><span class="ic ${k.cls}">${k.icon}</span>${esc(i.title)}</a></td><td>${k.label}</td><td>${esc(who)} · ${esc(day(i.updated_at))}</td>
<td><form method="post" action="/id/library/move-item" class="move"><input type="hidden" name="id" value="${i.id}"><input type="hidden" name="back" value="${back}"><select name="folder_id" data-autosubmit title="Ranger dans…">${folderOptions(ctx, i.folder_id, null, "Hors projet")}</select></form></td></tr>`;
    })
    .join("")}</table>`;
}

function backlinksBlock(links: Entry[]): string {
  if (!links.length) return "";
  return `<div class="back"><div class="lbl">Liens vers cette page · ${links.length}</div>${entryRows(links)}</div>`;
}

function entryRows(entries: Entry[]): string {
  return entries
    .map((e) => {
      const k = e.kind === "project" || e.kind === "folder" ? undefined : kindOf(e.kind);
      const icon = k ? `<span class="ic ${k.cls}">${k.icon}</span>` : `<span class="fold">▤</span>`;
      return `<a class="row" href="/id/library/go/${e.id}">${icon}${esc(e.title)}<small>${esc(e.path.join(" / "))}</small></a>`;
    })
    .join("");
}

function accessForm(ctx: Ctx, f: Folder, back: string): string {
  const manager = ctx.role === "owner" || ctx.role === "admin" || f.created_by === ctx.user.id;
  if (!manager) return "";
  const allowed = new Set(ctx.library.accessOf(f.id));
  const people = ctx.members
    .map((m) => `<label class="check"><input type="checkbox" name="members" value="${m.id}"${allowed.has(m.id) || m.id === ctx.user.id ? " checked" : ""}> ${esc(m.name)} <small>${esc(m.email)}</small></label>`)
    .join("");
  return `<form method="post" action="/id/library/access"><input type="hidden" name="id" value="${f.id}"><input type="hidden" name="back" value="${back}">
<div class="lbl">Qui voit ce ${f.parent_id ? "dossier" : "projet"}</div>
<label class="check"><input type="radio" name="restricted" value="0"${f.restricted ? "" : " checked"}> Toute l'équipe</label>
<label class="check"><input type="radio" name="restricted" value="1"${f.restricted ? " checked" : ""}> Seulement ces personnes (les admins voient tout) :</label>
<div class="people">${people}</div><button>Enregistrer l'accès</button></form>`;
}

function folderOptions(ctx: Ctx, selected: string | null, exclude: string | null, noneLabel: string): string {
  const out = [`<option value="">${esc(noneLabel)}</option>`];
  const walk = (parent: string | null, depth: number) => {
    for (const f of ctx.folders.filter((x) => x.parent_id === parent)) {
      if (f.id === exclude) continue;
      out.push(`<option value="${f.id}"${f.id === selected ? " selected" : ""}>${"&nbsp;&nbsp;&nbsp;".repeat(depth)}${esc(f.name)}</option>`);
      walk(f.id, depth + 1);
    }
  };
  walk(null, 0);
  return out.join("");
}

function count(n: number, word: string): string {
  return `${n} ${word}${n > 1 ? "s" : ""}`;
}

function day(iso: string): string {
  return new Date(iso).toLocaleDateString("fr-FR", { day: "numeric", month: "short" });
}

const SCRIPT = `
document.addEventListener('change',e=>{if(e.target.matches('[data-autosubmit]'))e.target.form.submit()});
document.addEventListener('click',e=>{const b=e.target.closest('[data-open]');if(!b)return;const f=document.getElementById(b.dataset.open);f.hidden=!f.hidden;if(!f.hidden)f.querySelector('input').focus()});
`;

// Values from design/tokens.css (the shared Dada design system).
const STYLE = `
:root{--d-bg:#fff;--d-bg-side:#f7f7f5;--d-bg-soft:#f1f1ef;--d-hover:rgba(55,53,47,.06);--d-press:rgba(55,53,47,.11);--d-ink:#1f1e1c;--d-ink-2:#73726e;--d-ink-3:#a6a5a1;--d-line:#ebeae6;--d-line-strong:#dcdbd7;--d-accent:#e8473a;
--d-canvas:#d4493c;--d-canvas-soft:#fbeceb;--d-deck:#2e6fd8;--d-deck-soft:#e8f0fc;--d-write:#b07d12;--d-write-soft:#fbf3df;--d-sheet:#2f8a5b;--d-sheet-soft:#e6f4ec;
--d-font:Inter,ui-sans-serif,-apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif;--d-display:"Instrument Serif","Iowan Old Style",ui-serif,Georgia,serif}
*{box-sizing:border-box}
body{margin:0;font:14px/1.5 var(--d-font);color:var(--d-ink);background:var(--d-bg);display:flex;min-height:100vh}
a{color:inherit;text-decoration:none}
.side{width:260px;flex:none;background:var(--d-bg-side);border-right:1px solid var(--d-line);padding:12px 8px;display:flex;flex-direction:column;gap:1px;position:sticky;top:0;height:100vh;overflow:auto}
.brand{display:flex;align-items:center;gap:8px;font-weight:600;font-size:15px;padding:4px 8px 12px}
.logo{width:22px;height:22px;border-radius:5px;background:var(--d-accent);color:#fff;font:400 15px var(--d-display);display:grid;place-items:center}
.row{display:flex;align-items:center;gap:6px;padding:5px 8px;border-radius:4px;color:var(--d-ink-2);white-space:nowrap;min-width:0}
.row:hover{background:var(--d-hover)}
.row.on{background:var(--d-press);color:var(--d-ink);font-weight:500}
.row .name{overflow:hidden;text-overflow:ellipsis}
.row small{margin-left:auto;color:var(--d-ink-3);font-size:12px;padding-left:12px}
.sec{font-size:12px;color:var(--d-ink-3);padding:14px 8px 4px;display:flex;justify-content:space-between;align-items:center}
.plus{border:0;background:none;color:var(--d-ink-3);cursor:pointer;font-size:14px;padding:0 4px}
.plus:hover{color:var(--d-ink)}
details>summary{list-style:none;position:relative;cursor:pointer}
details>summary::-webkit-details-marker{display:none}
details>summary::before{content:"▸";position:absolute;left:calc(var(--pad) - 14px);top:6px;font-size:10px;color:var(--d-ink-3);z-index:1;pointer-events:none}
details[open]>summary::before{content:"▾"}
.lock{font-size:10px;margin-left:auto}
.ic{width:18px;height:18px;border-radius:4px;display:inline-grid;place-items:center;font-size:11px;flex:none}
.ic.sm{width:15px;height:15px;font-size:9px;vertical-align:-2px}
.ic.p{color:#fff;font-weight:600}.ic.emoji{font-size:14px}
.c{background:var(--d-canvas-soft);color:var(--d-canvas)}.d{background:var(--d-deck-soft);color:var(--d-deck)}.w{background:var(--d-write-soft);color:var(--d-write)}.s{background:var(--d-sheet-soft);color:var(--d-sheet)}
.fold{color:var(--d-ink-2);width:18px;text-align:center;flex:none}.fold.big{font-size:18px}
.hint{color:var(--d-ink-3);padding:4px 8px;margin:0}
.grow{flex:1}
.mini{padding:2px 8px 6px}.mini input{width:100%;padding:5px 8px;border:1px solid var(--d-line-strong);border-radius:4px;font:inherit}
main{flex:1;min-width:0}
.top{height:44px;display:flex;align-items:center;padding:0 16px;gap:6px;color:var(--d-ink-2)}
.top b{color:var(--d-ink);font-weight:500}.top a:hover{color:var(--d-ink)}.sep{color:var(--d-ink-3)}
.wrap{max-width:1000px;margin:0 auto;padding:40px 48px 80px}
h1{font:400 48px/1.1 var(--d-display);letter-spacing:0;margin:6px 0 14px}
.emoji-big{font-size:40px}
.pills{display:flex;gap:8px;flex-wrap:wrap}
.pill{background:var(--d-bg-soft);color:var(--d-ink-2);padding:4px 10px;border-radius:5px;font-size:13px}
a.pill:hover{color:var(--d-ink)}
.desc{color:var(--d-ink-2);font-size:15px;margin-top:16px;max-width:640px;line-height:1.6}
.cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:12px;margin:28px 0 8px}
.card{border:1px solid var(--d-line);border-radius:6px;padding:14px 16px;display:flex;gap:10px;align-items:center}
.card:hover{border-color:var(--d-line-strong);background:var(--d-hover)}
.card small{display:block;color:var(--d-ink-3);font-size:12px;margin-top:2px}
.lbl{font-size:12px;color:var(--d-ink-3);margin:28px 0 8px}
table{width:100%;border-collapse:collapse}td{padding:8px 6px;border-top:1px solid var(--d-line);color:var(--d-ink-2)}
.item{display:flex;gap:8px;align-items:center;color:var(--d-ink)}
.move select{border:0;background:none;color:var(--d-ink-3);font:inherit;max-width:180px;cursor:pointer}
.move select:hover{color:var(--d-ink)}
.back{margin-top:36px;border-top:1px solid var(--d-line);padding-top:4px}
.back .row{padding-left:0}
form{margin:0}
form.inline{display:flex;gap:8px;margin:20px 0}
input,select{padding:7px 10px;border:1px solid var(--d-line-strong);border-radius:5px;font:inherit;background:#fff;color:var(--d-ink)}
form.inline input{flex:1;max-width:360px}
button,.btn{display:inline-block;background:var(--d-ink);color:#fff;border:0;padding:7px 12px;border-radius:5px;font:inherit;font-weight:500;cursor:pointer}
button.danger{background:none;color:#b3261e;border:1px solid #f0c8c4}
.settings{margin-top:40px;border-top:1px solid var(--d-line);padding-top:12px}
.settings>summary{color:var(--d-ink-2);padding:6px 0}
.settings>summary::before{content:none}
.settings label{display:block;font-size:12px;color:var(--d-ink-2);margin:10px 0 4px}
.settings label input{display:block;width:100%;margin-top:4px}
.settings form{margin:18px 0}
.grid{display:grid;grid-template-columns:1fr 120px;gap:12px}
label.check{display:flex;gap:8px;align-items:center;font-size:14px;color:var(--d-ink)}
label.check input{width:auto;margin:0}
label.check small{color:var(--d-ink-3)}
.people{padding-left:24px;margin:6px 0 12px}
.error{background:#fff1f0;color:#b3261e;border-radius:6px;padding:10px 12px;margin:0 0 16px}
h1,.card b{overflow-wrap:break-word}
td:nth-child(2){white-space:nowrap}
@media (max-width:760px){.side{display:none}.wrap{padding:24px 16px 64px}h1{font-size:36px}td:nth-child(n+3){display:none}.cards{grid-template-columns:1fr}form.inline{flex-wrap:wrap}}
`;
