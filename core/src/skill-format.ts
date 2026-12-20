import { esc } from "./views.ts";

/** The SKILL.md format (Agent Skills standard): front matter, then short Markdown rules. */
export interface SkillDoc {
  name: string;
  description: string;
  body: string;
}
/** Reads the front matter (name, description) and the body of a SKILL.md. */
export function parseSkill(text: string): SkillDoc {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) return { name: "", description: "", body: text.trim() };
  const field = (key: string) => {
    const line = new RegExp(`^${key}:\\s*(.*)$`, "m").exec(m[1]!)?.[1] ?? "";
    return line.trim().replace(/^["']|["']$/g, "");
  };
  return { name: field("name"), description: field("description"), body: m[2]!.trim() };
}

/** A link target we show: a path on this server or an http(s) address. Nothing else (no javascript:, no //host). */
function safeHref(url: string): string | null {
  const u = url.replace(/&amp;/g, "&").trim();
  if (/^\/(?!\/)/.test(u) || /^https?:\/\/[^\s]+$/i.test(u)) return u;
  return null;
}

/** Very small Markdown: headings, bullet and numbered lists, paragraphs, **bold**, `code`, [links](/path). Escapes everything else. */
export function skillHtml(body: string): string {
  const inline = (s: string) =>
    esc(s)
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (all, text: string, url: string) => {
        const href = safeHref(url);
        if (!href) return text;
        const external = /^https?:/i.test(href);
        return `<a href="${esc(href)}"${external ? ' target="_blank" rel="noopener"' : ""}>${text}</a>`;
      })
      .replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>");
  const out: string[] = [];
  let list: string[] = [];
  let tag: "ul" | "ol" = "ul";
  const flush = () => {
    if (list.length) out.push(`<${tag}>${list.map((l) => `<li>${inline(l)}</li>`).join("")}</${tag}>`);
    list = [];
  };
  for (const raw of body.split("\n")) {
    const line = raw.trimEnd();
    const li = /^\s*([-*]|\d{1,3}[.)])\s+(.*)$/.exec(line);
    if (li) {
      const kind = /^\d/.test(li[1]!) ? "ol" : "ul";
      if (kind !== tag) flush();
      tag = kind;
      if (li[2]!.trim()) list.push(li[2]!);
      continue;
    }
    flush();
    const h = /^(#{1,4})\s+(.*)$/.exec(line);
    if (h) out.push(h[1]!.length === 1 ? "" : `<h4>${inline(h[2]!)}</h4>`);
    else if (line.trim()) out.push(`<p>${inline(line)}</p>`);
  }
  flush();
  return out.join("");
}
