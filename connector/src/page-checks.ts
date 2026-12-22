/**
 * Presentation advice on a Web page, given to the agent with the result of publish_page:
 * - no hand-coded menu of tabs inside the page: pages that go together form a set (make_set),
 *   and Dada draws the same tab bar on each of them;
 * - the page follows the team's or the project's theme: its colours and fonts come from the
 *   --theme-* variables that Dada puts in the page, not from values written by hand.
 * It never holds the publication: a person who wants their own menu or their own look gets it.
 * The team's and the project's written rules are another matter (see checkRules).
 */

export interface PageIssue {
  rule: "tabs" | "theme";
  /** What was found and what to do, for the agent. */
  text: string;
}

// Only used to read the page, never to build HTML: keeps what lies outside comments.
const strip = (html: string) => {
  let out = "";
  let at = 0;
  for (;;) {
    const open = html.indexOf("<!--", at);
    if (open < 0) return out + html.slice(at);
    out += html.slice(at, open);
    const close = html.indexOf("-->", open + 4);
    if (close < 0) return out;
    at = close + 3;
  }
};

/** Opening tags of elements that hold a row of tabs: role="tablist", a nav, or a class named tab(s). */
const TAB_HOLDER = /<(nav|div|ul|header|section|menu)\b([^>]*)>/gi;

function tabsIn(html: string): string[] {
  const out: string[] = [];
  const src = strip(html).replace(/<(script|style)\b[\s\S]*?<\/\1\b[^>]*>/gi, " ");
  for (const m of src.matchAll(TAB_HOLDER)) {
    const tag = m[1]!.toLowerCase();
    const attrs = m[2] ?? "";
    const looksLikeTabs = /role\s*=\s*["']?tablist/i.test(attrs) || /class\s*=\s*["'][^"']*\b(tabs?|tab-?bar|onglets?)\b/i.test(attrs) || tag === "nav";
    if (!looksLikeTabs) continue;
    // The holder's inside, up to its own closing tag (good enough for a row of buttons or links).
    const rest = src.slice(m.index! + m[0].length);
    const end = rest.search(new RegExp(`</${tag}\\b`, "i"));
    const inner = end >= 0 ? rest.slice(0, end) : rest.slice(0, 4000);
    const items = [...inner.matchAll(/<(button|a)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi)]
      .map((x) => x[2]!.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim())
      .filter((t) => t && t.length <= 40);
    if (items.length >= 3) out.push(items.slice(0, 6).join(", "));
  }
  return out;
}

const GENERIC_FONTS = /^(inherit|initial|unset|serif|sans-serif|monospace|system-ui|ui-sans-serif|ui-serif|ui-monospace|cursive|fantasy|-apple-system|blinkmacsystemfont)$/i;

function ownStyle(html: string): { fonts: string[]; colors: number; usesTheme: boolean } {
  const src = strip(html).replace(/<style\b[^>]*id=["']dada-theme["'][\s\S]*?<\/style\b[^>]*>/i, " ");
  const css = [...src.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\b[^>]*>/gi)].map((m) => m[1]).join("\n") + "\n" + [...src.matchAll(/\bstyle\s*=\s*"([^"]*)"/gi)].map((m) => m[1]).join(";");
  const usesTheme = /var\(\s*--theme-/.test(src);
  const fonts = new Set<string>();
  for (const m of css.matchAll(/font-family\s*:\s*([^;}]+)/gi)) {
    const v = m[1]!.trim();
    if (/var\(/.test(v)) continue;
    const first = v.split(",")[0]!.trim().replace(/^["']|["']$/g, "");
    if (first && !GENERIC_FONTS.test(first)) fonts.add(first);
  }
  const colors = new Set<string>();
  for (const m of css.matchAll(/(?:^|[;{\s])(?:color|background|background-color|border-color|--[\w-]+)\s*:\s*([^;}]+)/gi)) {
    for (const c of m[1]!.matchAll(/#[0-9a-f]{3,8}\b|rgba?\([^)]*\)|hsla?\([^)]*\)/gi)) {
      const v = c[0].toLowerCase().replace(/\s+/g, "");
      if (/^#(fff|ffffff|000|000000)$/.test(v)) continue;
      colors.add(v);
    }
  }
  return { fonts: [...fonts], colors: colors.size, usesTheme };
}

/** What does not follow the presentation rules, in words an agent can act on. Empty when all is well. */
export function pageIssues(html: string): PageIssue[] {
  const issues: PageIssue[] = [];
  const tabs = tabsIn(html);
  if (tabs.length) {
    issues.push({
      rule: "tabs",
      text: `The page has its own menu of tabs (${tabs[0]}). If these are pages that go together, publish each one as its own page in the same folder, then call make_set on that folder: Dada shows the same tab bar on each page. If it moves inside this one page, or draws the menu of an app, leave it.`,
    });
  }
  const s = ownStyle(html);
  if (!s.usesTheme && (s.fonts.length || s.colors >= 3)) {
    const what = [s.fonts.length ? `fonts ${s.fonts.slice(0, 3).join(", ")}` : "", s.colors >= 3 ? `${s.colors} colours` : ""].filter(Boolean).join(" and ");
    issues.push({
      rule: "theme",
      text: `The page sets its own ${what} and does not use the theme. Use the --theme-* variables Dada adds to the page (var(--theme-bg), var(--theme-text), var(--theme-muted), var(--theme-accent), var(--theme-line), var(--theme-font-titles), var(--theme-font-body)); read_theme shows the values. For a look of their own, set these variables in the page's CSS and make it the project's theme with save_theme.`,
    });
  }
  return issues;
}

/** The advice to add to publish_page's result, or "" when there is nothing to say. */
export function pageAdvice(html: string): string {
  const issues = pageIssues(html);
  if (!issues.length) return "";
  return `\n\nAdvice on the look (nothing is held). If the person asked for it, keep it as it is. If not, change it in a new version:\n${issues.map((i) => `- ${i.text}`).join("\n")}`;
}
