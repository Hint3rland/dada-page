import { useEffect, useRef, useState } from "react";
import { url } from "./base.js";
import { Icon } from "./icons.js";
import { tr } from "./lang.js";

/**
 * Fonts of a document: one for the title and headings, one for the text.
 * Any Google Font, served by our own server (server/fonts.ts). Without a
 * choice, the document follows the project's theme, then Dada's defaults.
 */
export interface DocFonts {
  titles?: string;
  body?: string;
}

/** Fonts the editor already ships: no need to fetch them. */
const BUNDLED: Record<string, string> = {
  "Instrument Serif": '"Instrument Serif"',
  Inter: '"Inter Variable", Inter',
  "Source Serif 4": '"Source Serif 4 Variable", "Source Serif 4"',
};

const loaded = new Set<string>();
/** Adds the @font-face rules of a Google Font to the page, once. */
export function loadFont(family: string | undefined) {
  if (!family || BUNDLED[family] || loaded.has(family)) return;
  loaded.add(family);
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = url(`/api/fonts/css?family=${encodeURIComponent(family)}`);
  document.head.appendChild(link);
}

export function fontStack(family: string, fallback: "serif" | "sans-serif") {
  return `${BUNDLED[family] ?? `"${family.replace(/["\\]/g, "")}"`}, ${fallback}`;
}

/** The CSS variables a document's fonts set on its page. */
export function fontVars(f: DocFonts): React.CSSProperties {
  return {
    ...(f.titles ? { "--doc-titles": fontStack(f.titles, "serif") } : {}),
    ...(f.body ? { "--doc-body": fontStack(f.body, "sans-serif") } : {}),
  } as React.CSSProperties;
}

/**
 * The team's theme (fonts, colours) for this document's project, from core.
 * When nobody chose a theme, core sends its built-in one ("default"): the
 * document then keeps Dada's own look (style B) and we add nothing.
 */
export function useThemeSheet(folderId: string | undefined) {
  useEffect(() => {
    let style: HTMLStyleElement | undefined;
    let alive = true;
    fetch(`/id/api/themes/resolve?format=css${folderId ? `&folder=${encodeURIComponent(folderId)}` : ""}`, { credentials: "same-origin" })
      .then(async (r) => {
        if (!alive || !r.ok || !(r.headers.get("content-type") ?? "").includes("css")) return;
        let from = "";
        try {
          from = JSON.parse(r.headers.get("x-dada-theme") ?? "{}").applied_from ?? "";
        } catch {}
        if (from === "default") return;
        const css = await r.text();
        if (!alive) return;
        style = document.createElement("style");
        style.dataset.dwTheme = "";
        style.textContent = css;
        document.head.appendChild(style);
      })
      .catch(() => {});
    return () => {
      alive = false;
      style?.remove();
    };
  }, [folderId]);
}

interface Found {
  family: string;
  category: string;
}

const SAMPLE = { titles: tr("Note d'intention"), body: tr("Le projet installe une œuvre lumineuse dans la cour.") };

export function FontPicker({ fonts, onChange, onClose }: { fonts: DocFonts; onChange: (f: DocFonts) => void; onClose: () => void }) {
  const [tab, setTab] = useState<"titles" | "body">("titles");
  const [q, setQ] = useState("");
  const [suggested, setSuggested] = useState<{ titles: string[]; body: string[] }>({ titles: [], body: [] });
  const [results, setResults] = useState<Found[]>([]);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    fetch(url("/api/fonts/search?q="))
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d && setSuggested(d.suggested));
  }, []);
  useEffect(() => {
    const t = setTimeout(() => {
      if (!q.trim()) return setResults([]);
      fetch(url(`/api/fonts/search?q=${encodeURIComponent(q)}`))
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => d && setResults(d.results));
    }, 150);
    return () => clearTimeout(t);
  }, [q]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [onClose]);

  const list = q.trim() ? results.map((r) => r.family) : suggested[tab];
  useEffect(() => list.forEach(loadFont), [list]);

  const current = fonts[tab];
  const pick = (family: string | undefined) => onChange({ ...fonts, [tab]: family });
  const fallback = tab === "titles" ? "serif" : "sans-serif";

  return (
    <>
      <div className="menu-backdrop" onClick={onClose} />
      <div className="dw-fonts" role="dialog" aria-label={tr("Polices du document")}>
        <div className="dw-fonts__head">
          <span>{tr("Polices du document")}</span>
          <button className="icon-btn" onClick={onClose} aria-label={tr("Fermer")}>
            <Icon name="x" />
          </button>
        </div>
        <div className="dw-fonts__tabs" role="tablist">
          {(["titles", "body"] as const).map((t) => (
            <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? "on" : ""} onClick={() => setTab(t)}>
              <span>{t === "titles" ? tr("Titres") : tr("Texte")}</span>
              <small>{fonts[t] ?? tr("Thème")}</small>
            </button>
          ))}
        </div>
        <div className="dw-fonts__search">
          <Icon name="search" />
          <input ref={input} autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Chercher parmi 1 900 polices Google" />
        </div>
        <div className="dw-fonts__list">
          {!q.trim() && (
            <>
              <button className={`dw-fonts__row ${!current ? "on" : ""}`} onClick={() => pick(undefined)}>
                <span className="dw-fonts__name">{tr("Police du thème")}</span>
                <span className="dw-fonts__sample" style={{ fontFamily: tab === "titles" ? "var(--theme-font-titles, var(--d-display))" : "var(--theme-font-body, var(--d-font))" }}>
                  {SAMPLE[tab]}
                </span>
              </button>
              <div className="dw-fonts__label">{tr("Suggestions")}</div>
            </>
          )}
          {q.trim() && !results.length && <div className="dw-fonts__empty">{tr("Aucune police ne porte ce nom.")}</div>}
          {list.map((family) => (
            <button key={family} className={`dw-fonts__row ${current === family ? "on" : ""}`} onClick={() => pick(family)}>
              <span className="dw-fonts__name">{family}</span>
              <span className="dw-fonts__sample" style={{ fontFamily: fontStack(family, fallback) }}>
                {SAMPLE[tab]}
              </span>
            </button>
          ))}
        </div>
        <div className="dw-fonts__foot">{tr("Les polices sont copiées sur ton serveur : les lecteurs ne chargent rien depuis Google.")}</div>
      </div>
    </>
  );
}
