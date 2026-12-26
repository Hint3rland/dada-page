import { useCallback, useEffect, useState } from "react";
import { url, localPath } from "./base.js";
import { DocPage } from "./DocPage.js";
import { me, setMyName } from "./identity.js";
import { LOCALE, tr } from "./lang.js";

export interface DocSummary {
  id: string;
  title: string;
  updatedAt: string;
}

function currentDocId(): string | null {
  const m = localPath().match(/^\/d\/([a-z0-9-]+)/);
  return m ? m[1] : null;
}

export function navigate(path: string) {
  history.pushState(null, "", url(path));
  dispatchEvent(new PopStateEvent("popstate"));
}

export function App() {
  const [docId, setDocId] = useState(currentDocId());
  const [docs, setDocs] = useState<DocSummary[]>([]);
  const [name, setName] = useState(me().name);
  // On a document, the page belongs to the text. The list of documents is one click away: the folder, or this home.
  const showSidebar = !docId;

  const refresh = useCallback(async () => {
    const r = await fetch(url("/api/docs"));
    setDocs(await r.json());
  }, []);

  useEffect(() => {
    const onPop = () => setDocId(currentDocId());
    addEventListener("popstate", onPop);
    return () => removeEventListener("popstate", onPop);
  }, []);

  // Only the home shows the list, so only the home keeps it fresh.
  useEffect(() => {
    if (docId) return;
    refresh();
    const timer = setInterval(refresh, 5000);
    return () => clearInterval(timer);
  }, [docId, refresh]);

  const createDoc = async () => {
    const r = await fetch(url("/api/docs"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "" }),
    });
    if (!r.ok) return alert(tr("Ton rôle ne permet pas de créer un document ici."));
    const { id } = await r.json();
    navigate(`/d/${id}`);
  };

  const rename = () => {
    const next = prompt(tr("Votre nom, tel que les autres le voient :"), name);
    if (next?.trim()) {
      setMyName(next.trim());
      setName(next.trim());
    }
  };

  return (
    <div className={`shell ${showSidebar ? "" : "folded"}`}>
      {showSidebar && (
      <aside className="sidebar">
        <div className="brand-row">
          <a className="brand" href={url("/")} onClick={(e) => (e.preventDefault(), navigate("/"))}>
            <svg aria-hidden="true" className="brand-mark" viewBox="0 0 240 240"><rect width="240" height="240" rx="54" fill="#17132B" /><g transform="translate(-55 -56) scale(1.45)"><path fill="#D9634C" d="M88.895 66.523L102.353 62.664A60 60 0 0 1 135.429 178.016L121.972 181.874L117.415 165.983A30 30 0 0 0 102.663 114.539Z" /><path fill="#F4F3EF" d="M102.663 114.539A30 30 0 1 0 117.415 165.983Z" /></g></svg>
            <span>
              Dada <b>Write</b>
            </span>
          </a>
        </div>
        <button className="new-doc" onClick={createDoc}>
          <span>＋</span>{tr(" Nouveau document")}
        </button>
        <div className="sidebar-label">Documents</div>
        <nav className="doc-list">
          {docs.map((d) => (
            <a
              key={d.id}
              href={url(`/d/${d.id}`)}
              className={d.id === docId ? "active" : ""}
              onClick={(e) => (e.preventDefault(), navigate(`/d/${d.id}`))}
            >
              <span className="doc-icon">▤</span>
              <span className="doc-title">{d.title || tr("Sans titre")}</span>
            </a>
          ))}
        </nav>
        <button className="me" onClick={rename} disabled={!!me().id} title={me().id ? undefined : tr("Changer de nom")}>
          <span className="avatar" style={{ background: me().color }}>
            {initials(name)}
          </span>
          <span>{name}</span>
        </button>
      </aside>
      )}
      <main className="main">
        {docId ? (
          <DocPage key={docId} id={docId} />
        ) : (
          <Home docs={docs} onCreate={createDoc} />
        )}
      </main>
    </div>
  );
}

function Home({ docs, onCreate }: { docs: DocSummary[]; onCreate: () => void }) {
  return (
    <div className="home">
      <h1>{tr("Écrire ensemble, avec vos agents")}</h1>
      <p className="lede">
        {tr("Un document partagé où vous, votre équipe et Claude ou ChatGPT écrivez en même temps. Chaque modification apparaît en direct.")}
      </p>
      <div className="cards">
        <button className="card card-new" onClick={onCreate}>
          <span className="plus">＋</span>
          {tr("Nouveau document")}
        </button>
        {docs.map((d) => (
          <a key={d.id} className="card" href={url(`/d/${d.id}`)} onClick={(e) => (e.preventDefault(), navigate(`/d/${d.id}`))}>
            <span className="card-title">{d.title || tr("Sans titre")}</span>
            <span className="card-date">{tr("Modifié ")}{relative(d.updatedAt)}</span>
          </a>
        ))}
      </div>
    </div>
  );
}

export function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join("");
}

export function relative(iso: string): string {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return tr("à l'instant");
  if (s < 3600) return tr`il y a ${Math.floor(s / 60)} min`;
  if (s < 86400) return tr`il y a ${Math.floor(s / 3600)} h`;
  return new Date(iso).toLocaleDateString(LOCALE, { day: "numeric", month: "short" });
}
