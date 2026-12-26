/**
 * Shared pieces of the two "viewer" pages (versions history, one proposal):
 * a big preview on the left, a side panel on the right, like the version
 * history of Google Docs or Figma. Built for pages many people and agents touch.
 */
import { createAvatar } from "@dicebear/core";
import { parseSkill, skillHtml } from "./skill-format.ts";
import * as botttsNeutral from "@dicebear/bottts-neutral";
import { esc } from "./views.ts";
import { lineDiff } from "./work-routes.ts";
import { locale, tr } from "./lang/index.ts";

/** Calm colours, one per person or agent, stable for a given key. */
const PALETTE = ["#2f6fdf", "#d9480f", "#2b8a3e", "#9c36b5", "#c2255c", "#0b7285", "#e67700", "#5f3dc4"];

export function colorOf(key: string): string {
  let h = 0;
  for (const c of key) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length]!;
}

function initials(name: string): string {
  return (
    name
      .split(/[\s·]+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0]!.toUpperCase())
      .join("") || "?"
  );
}

export interface Who {
  /** Stable key: the agent id, or the person's name. */
  key: string;
  /** "Claude" or "Léa". */
  name: string;
  /** The person an agent acts for. */
  owner: string | null;
}

/**
 * An agent's face: a small robot drawn from its id (DiceBear "Bottts Neutral",
 * by Pablo Stanley, free for personal and commercial use; code MIT), on the agent's colour.
 * The same id always gives the same face, so each agent is recognisable at a glance.
 */
export function agentFaceSvg(agentId: string): string {
  return createAvatar(botttsNeutral, { seed: agentId, backgroundColor: [colorOf(agentId).slice(1)] }).toString();
}
export const agentFaceUrl = (agentId: string) => `/id/avatars/${encodeURIComponent(agentId)}.svg`;

/** A round avatar: initials for a person; for an agent, its robot face in a rounded square. */
export function avatar(who: Who, size = 26): string {
  const color = colorOf(who.key);
  if (who.owner !== null && who.key.startsWith("agt_"))
    return `<img class="av agent face" src="${agentFaceUrl(who.key)}" width="${size}" height="${size}" style="width:${size}px;height:${size}px" alt="" title="${esc(tr`${who.name} · agent de ${who.owner}`)}">`;
  const style = `--c:${color};width:${size}px;height:${size}px;font-size:${Math.round(size * 0.4)}px`;
  return who.owner !== null
    ? `<span class="av agent" style="${style}" title="${esc(tr`${who.name} · agent de ${who.owner}`)}">${esc((who.name.trim()[0] ?? "A").toUpperCase())}</span>`
    : `<span class="av" style="${style}" title="${esc(who.name)}">${esc(initials(who.name))}</span>`;
}

export function whoLine(who: Who): string {
  return who.owner !== null ? tr`<b>${esc(who.name)}</b><span class="for"> pour ${esc(who.owner)}</span>` : `<b>${esc(who.name)}</b>`;
}

/** Day heading in French: Aujourd'hui, Hier, or "10 décembre". */
export function dayLabel(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((start(now) - start(d)) / 86_400_000);
  if (diff === 0) return tr("Aujourd'hui");
  if (diff === 1) return tr("Hier");
  return d.toLocaleDateString(locale(), { day: "numeric", month: "long", year: d.getFullYear() === now.getFullYear() ? undefined : "numeric" });
}

export function timeOf(iso: string): string {
  return new Date(iso).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" });
}

/** The words a reader sees, one line per block, for pages, decks and documents. */
export function readableText(kind: string, content: string): string[] {
  if (kind === "skill") {
    const s = parseSkill(content);
    return [s.description, ...s.body.split("\n").map((l) => l.replace(/^\s*(#{1,4}|[-*])\s+/, "").trim())].filter(Boolean);
  }
  if (kind === "deck" || kind === "sheet" || kind === "roles") {
    try {
      const out: string[] = [];
      const walk = (v: unknown, key = ""): void => {
        if (typeof v === "string") {
          if (!/^(id|layout|theme|type|src|kind|align|color|image)$/i.test(key) && v.trim()) out.push(v.trim());
        } else if (Array.isArray(v)) v.forEach((x) => walk(x, key));
        else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, k);
      };
      walk(JSON.parse(content));
      return out;
    } catch {
      return content.split("\n");
    }
  }
  if (kind === "page") {
    return content
      .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, " ")
      .replace(/<(br|\/p|\/div|\/h\d|\/li|\/tr|\/section|\/article|\/header|\/footer|\/blockquote|\/figcaption|\/td|\/th)\b[^>]*>/gi, "\n")
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/g, " ")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&#39;|&apos;/g, "'")
      .replace(/&quot;/g, '"')
      .split("\n")
      .map((l) => l.replace(/\s+/g, " ").trim())
      .filter(Boolean);
  }
  return content.split("\n").map((l) => l.trimEnd()).filter((l) => l.trim());
}

/** What changes, in words a person reads (not code): removed and added lines. */
export function changeList(kind: string, before: string, after: string, max = 14): string {
  // Pair each removed line with the line that replaces it, so a change reads "before, then after".
  const raw = lineDiff(readableText(kind, before).join("\n"), readableText(kind, after).join("\n"));
  const rows: { kind: string; text: string }[] = [];
  for (let i = 0; i < raw.length; ) {
    if (raw[i]!.kind !== "add" && raw[i]!.kind !== "del") { i++; continue; }
    let e = i;
    while (e < raw.length && (raw[e]!.kind === "add" || raw[e]!.kind === "del")) e++;
    const dels = raw.slice(i, e).filter((r) => r.kind === "del");
    const adds = raw.slice(i, e).filter((r) => r.kind === "add");
    for (let k = 0; k < Math.max(dels.length, adds.length); k++) {
      if (dels[k]) rows.push(dels[k]!);
      if (adds[k]) rows.push(adds[k]!);
    }
    i = e;
  }
  if (!rows.length) return tr`<p class="vw-muted">Le texte ne change pas (seule la mise en forme change).</p>`;
  const shown = rows.slice(0, max);
  return `<ul class="chg">${shown.map((r) => `<li class="${r.kind}">${esc(r.text)}</li>`).join("")}</ul>${rows.length > max ? tr`<p class="vw-muted">et ${rows.length - max} autres lignes.</p>` : ""}`;
}

/** A preview of one version: the page itself, or its text for decks and documents. */
export function previewOf(kind: string, content: string, label: string): string {
  if (kind === "skill") {
    const s = parseSkill(content);
    const title = s.body.match(/^#\s+(.+)$/m)?.[1] ?? "";
    return `<div class="paper text"><div class="doc">${title ? `<h2>${esc(title)}</h2>` : ""}${s.description ? `<p class="vw-muted">${esc(s.description)}</p>` : ""}${skillHtml(s.body) || `<p class="vw-muted">Vide.</p>`}</div></div>`;
  }
  // Scripts run (many pages draw their content with them), still with no access to Dada (no same-origin).
  if (kind === "page") return `<div class="paper"><iframe sandbox="allow-scripts" title="${esc(label)}" srcdoc="${esc(content)}"></iframe></div>`;
  const lines = readableText(kind, content);
  return `<div class="paper text"><div class="doc">${lines.length ? lines.map((l) => (/^#{1,3}\s/.test(l) ? `<h3>${esc(l.replace(/^#+\s*/, ""))}</h3>` : `<p>${esc(l)}</p>`)).join("") : `<p class="vw-muted">Vide.</p>`}</div></div>`;
}
