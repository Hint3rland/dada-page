import { useEffect, useMemo, useState } from "react";
import { url } from "./base.js";
import { initials } from "./App.js";
import { me } from "./identity.js";
import { Icon } from "./icons.js";
import { LOCALE, tr } from "./lang.js";

/**
 * The history of a document, like Google Docs: the list of versions on the right,
 * the chosen version on the left, and "Restaurer cette version".
 */
interface Version {
  id: string;
  at: string;
  title: string;
  authors: { name: string; agent: boolean }[];
  reason: "start" | "edit" | "restore" | "before-restore";
  restored?: string;
}
interface Preview {
  title: string;
  pages: { id: string; title: string; html: string }[];
}

const time = (iso: string) => new Date(iso).toLocaleTimeString(LOCALE, { hour: "2-digit", minute: "2-digit" }).replace(":", "h");
function day(iso: string) {
  const d = new Date(iso);
  const today = new Date();
  const yest = new Date(Date.now() - 86_400_000);
  if (d.toDateString() === today.toDateString()) return tr("Aujourd'hui");
  if (d.toDateString() === yest.toDateString()) return tr("Hier");
  return d.toLocaleDateString(LOCALE, { weekday: "long", day: "numeric", month: "long" });
}
const fullDate = (iso: string) =>
  `${new Date(iso).toLocaleDateString(LOCALE, { day: "numeric", month: "long" })}, ${time(iso)}`;

function label(v: Version, all: Version[]) {
  if (v.reason === "start") return tr("Version de départ");
  if (v.reason === "before-restore") return tr("Avant une restauration");
  if (v.reason === "restore") {
    const from = all.find((x) => x.id === v.restored);
    return from ? tr`Retour à la version du ${fullDate(from.at)}` : tr("Version restaurée");
  }
  return null;
}

export function HistoryPanel({ docId, mayRestore, onClose }: { docId: string; mayRestore: boolean; onClose: () => void }) {
  const [versions, setVersions] = useState<Version[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [page, setPage] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const load = async () => {
    const r = await fetch(url(`/api/docs/${docId}/history`));
    const list: Version[] = r.ok ? (await r.json()).versions : [];
    setVersions(list);
    setSelected((s) => s ?? list[0]?.id ?? null);
  };
  useEffect(() => void load(), [docId]);

  useEffect(() => {
    if (!selected) return;
    let alive = true;
    setPreview(null);
    fetch(url(`/api/docs/${docId}/history/${selected}`))
      .then((r) => (r.ok ? r.json() : null))
      .then((p) => alive && (setPreview(p), setPage(0)));
    return () => void (alive = false);
  }, [docId, selected]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [onClose]);

  const groups = useMemo(() => {
    const out: [string, Version[]][] = [];
    for (const v of versions ?? []) {
      const d = day(v.at);
      if (out.at(-1)?.[0] === d) out.at(-1)![1].push(v);
      else out.push([d, [v]]);
    }
    return out;
  }, [versions]);

  const current = versions?.find((v) => v.id === selected);
  const isLatest = !!versions?.length && versions[0]!.id === selected;

  const restore = async () => {
    if (!selected) return;
    setBusy(true);
    setError("");
    const r = await fetch(url(`/api/docs/${docId}/history/${selected}/restore`), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: me().name }),
    });
    setBusy(false);
    if (!r.ok) return setError(tr("La restauration n'a pas marché. Réessaie dans un instant."));
    onClose();
  };

  const shown = preview?.pages[page];
  return (
    <div className="dw-hist" role="dialog" aria-label={tr("Historique des versions")}>
      <div className="dw-hist__main">
        <div className="dw-hist__bar">
          <button className="icon-btn" onClick={onClose} aria-label={tr("Revenir au document")} data-tip={tr("Revenir au document")}>
            <Icon name="x" />
          </button>
          <span className="dw-hist__when">{current ? fullDate(current.at) : tr("Historique")}</span>
          {preview && preview.pages.length > 1 && (
            <div className="dw-hist__tabs">
              {preview.pages.map((p, i) => (
                <button key={p.id} className={i === page ? "on" : ""} onClick={() => setPage(i)}>
                  {p.title}
                </button>
              ))}
            </div>
          )}
          <span className="dw-hist__spacer" />
          {error && <span className="dw-hist__error">{error}</span>}
          {mayRestore && current && !isLatest && (
            <button className="primary" disabled={busy} onClick={restore}>
              {busy ? tr("Restauration…") : tr("Restaurer cette version")}
            </button>
          )}
          {isLatest && <span className="dw-hist__latest">{tr("Dernière version enregistrée")}</span>}
        </div>
        <div className="dw-hist__scroll">
          {preview ? (
            <article className="dw-hist__page">
              <h1 className="dw-hist__title">{preview.title || tr("Sans titre")}</h1>
              <div className="bn-container">
                <div className="bn-default-styles dw-hist__body" dangerouslySetInnerHTML={{ __html: shown?.html ?? "" }} />
              </div>
            </article>
          ) : (
            <div className="dw-hist__empty">{versions && !versions.length ? "" : tr("Chargement…")}</div>
          )}
        </div>
      </div>
      <aside className="dw-hist__side">
        <div className="dw-hist__head">{tr("Historique des versions")}</div>
        {versions && !versions.length && (
          <p className="dw-hist__none">{tr("Pas encore de version. Une version est enregistrée toutes les 10 minutes pendant qu'on écrit, et quand tout le monde quitte le document.")}</p>
        )}
        {groups.map(([d, list]) => (
          <section key={d}>
            <div className="dw-hist__day">{d}</div>
            {list.map((v) => {
              const tag = label(v, versions!);
              return (
                <button key={v.id} className={`dw-hist__item ${v.id === selected ? "on" : ""}`} onClick={() => setSelected(v.id)}>
                  <span className="dw-hist__time">{time(v.at)}</span>
                  {tag && <span className="dw-hist__tag">{tag}</span>}
                  {v.authors.length > 0 && (
                    <span className="dw-hist__authors">
                      {v.authors.map((a) => (
                        <span key={a.name} className="dw-hist__author">
                          <span className={`dw-hist__av ${a.agent ? "is-agent" : ""}`}>{initials(a.name)}</span>
                          {a.name}
                        </span>
                      ))}
                    </span>
                  )}
                </button>
              );
            })}
          </section>
        ))}
      </aside>
    </div>
  );
}
