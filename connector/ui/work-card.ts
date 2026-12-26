import { App, applyDocumentTheme, applyHostFonts, applyHostStyleVariables, type McpUiHostContext } from "@modelcontextprotocol/ext-apps";
import { iconSvg, type IconName } from "../src/icons.js";
import type { CanvasCard, SheetCard } from "../src/cards.js";
import { say, setLang } from "./lang.js";
import "./work-card.css";

/**
 * The work card: a sheet's first rows, a canvas's map, a document's first lines, a project's tasks,
 * with a button to open it in Dada Page. Kept aside: no tool shows it today (see src/cards.ts).
 */
interface Task {
  task_id: string;
  title: string;
  status: string;
  status_label?: string;
  holder?: string | null;
  for?: string | null;
  for_you?: boolean;
  link?: string;
}

const $ = (id: string) => document.getElementById(id)!;
const badgeEl = $("badge");
const eyebrowEl = $("eyebrow");
const titleEl = $("title");
const metaEl = $("meta");
const bodyEl = $("body");
const openBtn = $("open") as HTMLButtonElement;

let link = "";
let docInput: { title?: string; markdown?: string } = {};

const app = new App({ name: "Dada Page work card", version: "0.1.0" });

const applyHost = (ctx: McpUiHostContext) => {
  setLang(ctx, { open: ["Open", "Ouvrir"] });
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  if (ctx.styles?.css?.fonts) applyHostFonts(ctx.styles.css.fonts);
};
app.onhostcontextchanged = applyHost;

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function head(icon: IconName, eyebrow: string, title: string, meta = "") {
  badgeEl.innerHTML = iconSvg(icon);
  eyebrowEl.textContent = eyebrow;
  titleEl.textContent = title || say("Untitled", "Sans titre");
  metaEl.textContent = meta;
}

function setLink(url?: string | null) {
  if (!url) return;
  link = url;
  openBtn.disabled = false;
}

// A document's text arrives with the tool input: show it at once.
app.ontoolinput = (params) => {
  const args = (params.arguments ?? {}) as { title?: string; markdown?: string };
  if (typeof args.markdown === "string" || (typeof args.title === "string" && !("columns" in args) && !("first_page" in args))) {
    docInput = args;
  }
};

app.ontoolresult = (result) => {
  if (result.isError) {
    head("logo", "Dada Page", say("Not done", "Pas fait"), result.content?.map((c: any) => c.text).join(" ") ?? "");
    return;
  }
  const card = result._meta?.["dada/card"] as SheetCard | CanvasCard | undefined;
  const data = (result.structuredContent ?? {}) as Record<string, any>;
  if (card?.kind === "sheet") return showSheet(card);
  if (card?.kind === "canvas") return showCanvas(card);
  if (data.document_id) return showDoc(data);
  if (Array.isArray(data.tasks)) return showBoard(data.project, data.tasks as Task[]);
  if (Array.isArray(data.projects)) return showProjects(data.projects);
  if (data.task) return showTask(data.task as Task, data.existed);
  if (data.sheet_id) {
    head("sheet", "Sheet", "Sheet");
    return setLink(data.link);
  }
  if (data.canvas_id) {
    head("canvas", "Canvas", "Canvas");
    return setLink(data.link);
  }
  head("logo", "Dada Page", data.message ?? say("Done", "C'est fait"));
};

function showSheet(c: SheetCard) {
  head("sheet", "Sheet", c.title, `${c.total} ${say("row", "ligne")}${c.total > 1 ? "s" : ""}`);
  setLink(c.link);
  if (!c.columns.length) return;
  const rows = c.rows
    .map((r) => `<tr>${r.cells.map((v, i) => `<td>${r.colors[i] ? `<span class="chip c-${esc(r.colors[i]).replace(/[^a-z]/g, "")}">${esc(v)}</span>` : esc(v)}</td>`).join("")}</tr>`)
    .join("");
  const more = c.total > c.rows.length ? `<div class="more">${say(`… and ${c.total - c.rows.length} more in Dada Page`, `… et ${c.total - c.rows.length} de plus dans Dada Page`)}</div>` : "";
  bodyEl.innerHTML = `<table><thead><tr>${c.columns.map((col) => `<th>${esc(col.name)}</th>`).join("")}</tr></thead><tbody>${rows || `<tr><td colspan="${c.columns.length}">${say("No row yet.", "Pas encore de ligne.")}</td></tr>`}</tbody></table>${more}`;
  bodyEl.hidden = false;
}

const STICKY: Record<string, string> = { yellow: "#fde68a", pink: "#fbcfe8", blue: "#bfdbfe", green: "#bbf7d0" };

function showCanvas(c: CanvasCard) {
  const count = c.nodes.filter((n) => n.type !== "arrow").length;
  head("canvas", "Canvas", c.title, `${c.page || "Page 1"} · ${count} ${say("item", "élément")}${count > 1 ? "s" : ""}${c.pages > 1 ? ` · ${c.pages} pages` : ""}`);
  setLink(c.link);
  const boxes = c.nodes.filter((n) => n.type !== "arrow");
  if (!boxes.length) {
    bodyEl.innerHTML = `<div class="more">${say("The canvas is empty for now.", "Le tableau est vide pour l'instant.")}</div>`;
    bodyEl.hidden = false;
    return;
  }
  const x0 = Math.min(...boxes.map((n) => n.x)), y0 = Math.min(...boxes.map((n) => n.y));
  const x1 = Math.max(...boxes.map((n) => n.x + n.w)), y1 = Math.max(...boxes.map((n) => n.y + n.h));
  const pad = Math.max(40, (x1 - x0) * 0.04);
  const vb = `${x0 - pad} ${y0 - pad} ${x1 - x0 + 2 * pad} ${y1 - y0 + 2 * pad}`;
  const font = Math.max(14, (x1 - x0) / 60);
  const byId = new Map(c.nodes.map((n) => [n.id, n]));
  const centre = (id?: string) => {
    const n = id ? byId.get(id) : undefined;
    return n ? [n.x + n.w / 2, n.y + n.h / 2] : null;
  };
  // Sections first (under), then the rest, then arrows on top.
  const order = (t: string) => (t === "section" ? 0 : t === "arrow" ? 2 : 1);
  const shapes = [...c.nodes].sort((a, b) => order(a.type) - order(b.type)).map((n) => {
    const label = n.text ? `<text x="${n.x + font * 0.6}" y="${n.y + font * 1.4}" font-size="${font}" fill="currentColor" opacity=".75">${esc(n.text)}</text>` : "";
    switch (n.type) {
      case "section":
        return `<rect x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}" rx="${font}" fill="currentColor" fill-opacity=".04" stroke="currentColor" stroke-opacity=".18"/>${label}`;
      case "sticky":
        return `<rect x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}" rx="6" fill="${STICKY[n.color ?? "yellow"] ?? STICKY.yellow}"/>`;
      case "frame":
      case "card":
      case "page":
        return `<rect x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}" rx="10" fill="var(--bg)" stroke="currentColor" stroke-opacity=".25"/>${label}`;
      case "image":
        return `<rect x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}" rx="6" fill="currentColor" fill-opacity=".15"/>`;
      case "text":
        return `<rect x="${n.x}" y="${n.y + n.h * 0.3}" width="${n.w * 0.8}" height="${Math.max(8, n.h * 0.18)}" rx="4" fill="currentColor" fill-opacity=".3"/>`;
      case "arrow": {
        const a = centre(n.from), b = centre(n.to);
        return a && b ? `<line x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" stroke="#8b5cf6" stroke-width="${font / 4}" stroke-linecap="round"/>` : "";
      }
      default:
        return `<rect x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}" rx="${font / 2}" fill="none" stroke="currentColor" stroke-opacity=".4"/>`;
    }
  });
  bodyEl.innerHTML = `<svg class="map" viewBox="${vb}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="${say("Preview of the canvas", "Aperçu du tableau")}">${shapes.join("")}</svg>`;
  bodyEl.hidden = false;
}

/** A small Markdown reader for the first lines of a document: titles, lists, bold, italic, links. */
function markdown(md: string): string {
  const inline = (s: string) =>
    esc(s)
      .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
      .replace(/(^|[^*])\*(?!\s)(.+?)\*/g, "$1<i>$2</i>")
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  const out: string[] = [];
  let list: "ul" | "ol" | null = null;
  const close = () => {
    if (list) out.push(`</${list}>`);
    list = null;
  };
  for (const line of md.split("\n").slice(0, 60)) {
    const h = /^(#{1,3})\s+(.*)/.exec(line);
    const ul = /^\s*[-*]\s+(.*)/.exec(line);
    const ol = /^\s*\d+[.)]\s+(.*)/.exec(line);
    if (h) {
      close();
      out.push(`<h${h[1]!.length}>${inline(h[2]!)}</h${h[1]!.length}>`);
    } else if (ul || ol) {
      const want = ul ? "ul" : "ol";
      if (list !== want) {
        close();
        out.push(`<${want}>`);
        list = want;
      }
      out.push(`<li>${inline((ul ?? ol)![1]!)}</li>`);
    } else if (line.trim()) {
      close();
      out.push(`<p>${inline(line)}</p>`);
    } else close();
  }
  close();
  return out.join("");
}

function showDoc(data: Record<string, any>) {
  const title = docInput.title ?? data.title ?? "Document";
  head("doc", "Doc", title, say("Document created", "Document créé"));
  setLink(data.link);
  const md = docInput.markdown ?? data.markdown ?? "";
  if (md.trim()) {
    bodyEl.innerHTML = `<div class="doc">${markdown(md)}</div>`;
    bodyEl.hidden = false;
  }
}

const columns = (): [string, string][] => [
  ["todo", say("To do", "À faire")],
  ["doing", say("In progress", "En cours")],
  ["review", say("To check", "À relire")],
  ["done", say("Done", "Fait")],
];

function who(t: Task): string {
  const bits = [];
  if (t.for_you) bits.push(say("for you", "pour toi"));
  else if (t.for) bits.push(`${say("for", "pour")} ${t.for}`);
  if (t.holder) bits.push(`${say("taken by", "pris par")} ${t.holder}`);
  return bits.join(" · ");
}

function showBoard(project: { name?: string; link?: string } | undefined, tasks: Task[]) {
  const open = tasks.filter((t) => t.status !== "done").length;
  head("task", say("Tasks", "Tâches"), project?.name ?? say("Project", "Projet"), say(`${open} open · ${tasks.length} in all`, `${open} ouverte${open > 1 ? "s" : ""} · ${tasks.length} en tout`));
  setLink(project?.link ?? tasks[0]?.link);
  const cols = columns().map(([status, label]) => {
    const mine = tasks.filter((t) => t.status === status);
    const cards = mine
      .slice(0, 12)
      .map((t) => `<div class="task${t.for_you ? " mine" : ""}" data-link="${esc(t.link)}">${esc(t.title)}${who(t) ? `<small>${esc(who(t))}</small>` : ""}</div>`)
      .join("");
    const more = mine.length > 12 ? `<div class="more">+ ${mine.length - 12}</div>` : "";
    return `<div class="col"><h2>${label} · ${mine.length}</h2>${cards}${more}</div>`;
  });
  bodyEl.innerHTML = `<div class="board">${cols.join("")}</div>`;
  bodyEl.hidden = false;
}

function showProjects(projects: { name: string; open_tasks: number; open_proposals: number; link?: string }[]) {
  head("task", say("Tasks", "Tâches"), say("Projects", "Projets"), `${projects.length} ${say("project", "projet")}${projects.length > 1 ? "s" : ""}`);
  bodyEl.innerHTML = projects
    .map((p) => `<div class="task" data-link="${esc(p.link)}">${esc(p.name)}<small>${say(`${p.open_tasks} open task(s) · ${p.open_proposals} proposal(s)`, `${p.open_tasks} tâche(s) ouverte(s) · ${p.open_proposals} proposition(s)`)}</small></div>`)
    .join("");
  bodyEl.style.padding = "10px";
  bodyEl.hidden = false;
}

function showTask(t: Task, existed?: boolean) {
  head("task", existed ? say("Task (already there)", "Tâche (existait déjà)") : say("Task", "Tâche"), t.title, who(t));
  setLink(t.link);
  bodyEl.innerHTML = `<div class="one"><span class="pill">${esc(t.status_label ?? t.status)}</span>${esc(t.title)}</div>`;
  bodyEl.hidden = false;
}

// A task on the board opens itself.
bodyEl.addEventListener("click", (e) => {
  const el = (e.target as HTMLElement).closest("[data-link]") as HTMLElement | null;
  const url = el?.dataset.link;
  if (url) app.openLink({ url });
});

openBtn.addEventListener("click", () => {
  if (link) app.openLink({ url: link });
});

app.connect().then(() => {
  const ctx = app.getHostContext();
  if (ctx) applyHost(ctx);
});
