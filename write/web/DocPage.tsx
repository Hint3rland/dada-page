import { fr } from "@blocknote/core/locales";
import { withCollaboration } from "@blocknote/core/yjs";
import { BlockNoteView } from "@blocknote/mantine";
import { FloatingComposerController, FloatingThreadController, SuggestionMenuController, getDefaultReactSlashMenuItems, useCreateBlockNote, usePrefersColorScheme, type DefaultReactSuggestionItem } from "@blocknote/react";
import { filterSuggestionItems } from "@blocknote/core/extensions";
import { CommentsExtension, DefaultThreadStoreAuth } from "@blocknote/core/comments";
import { YjsThreadStore } from "@blocknote/core/yjs";
import { BottomBar, Dropdown, makeComposer, Outline, SelectionBubble, type Mode } from "./Toolbar.js";
import { Footnotes, insertFootnote } from "./Footnotes.js";
import { BlockMenu } from "./BlockMenu.js";
import { HistoryPanel } from "./History.js";
import { FontPicker, fontVars, loadFont, useThemeSheet, type DocFonts } from "./Fonts.js";
import { agentNames, notifyPeople, searchTaggable, taggedIn } from "./people.js";
import { SuggestionCard, resolve as resolveSuggestion, useSuggestMode, useSuggestionCount } from "./Suggestions.js";
import { SuggestionsExtension } from "../shared/suggestions.js";
import { Icon } from "./icons.js";
import { HocuspocusProvider } from "@hocuspocus/provider";
import { useEffect, useMemo, useRef, useState } from "react";
import * as Y from "yjs";
import { url } from "./base.js";
import { ImageError, isImageFile, uploadAny, uploadImage } from "./images.js";
import { initials, navigate, type DocSummary } from "./App.js";
import { me } from "./identity.js";
import { whoIsHere, type Person } from "./presence.js";
import { TopMenu } from "./TopMenu.js";
import { currentPageId, type PageInfo } from "./pages.js";
import { backlinks, goUrl, libraryAvailable, registerDocument, saveLinks, searchTargets, type LibraryEntry } from "./library.js";
import { KIND_LABELS, kindIcon, schema } from "../shared/schema.js";

/** Formats a Doc exports to (Dada Page core, /id/export/<doc id>/<format>). */
const EXPORTS = [
  { format: "docx", label: "Word (.docx)" },
  { format: "pdf", label: "PDF" },
  { format: "md", label: "Markdown (.md)" },
] as const;

/** Must match fragmentName() in server/doc-ops.ts. */
// "Télécharger" reads as "download" to most people: say "Importer", and that a drop works too.
const FILE_PANEL = {
  ...fr.file_panel,
  upload: {
    title: "Importer",
    file_placeholder: {
      image: "Choisir une image (ou la glisser ici)",
      video: "Choisir une vidéo (ou la glisser ici)",
      audio: "Choisir un son (ou le glisser ici)",
      file: "Choisir un fichier (ou le glisser ici)",
    },
    upload_error: "L'envoi n'a pas marché. Réessayez.",
  },
  embed: { ...fr.file_panel.embed, title: "Lien", url_placeholder: "Coller l'adresse (https://…)" },
};

// Levels 4 to 6 exist for documents written elsewhere; the menu offers the three a page needs.
const HIDDEN_SLASH = new Set(["heading_4", "heading_5", "heading_6"]);

const FILE_BLOCKS = {
  add_button_text: {
    image: "Ajouter une image : cliquer ou glisser un fichier ici",
    video: "Ajouter une vidéo : cliquer ou glisser un fichier ici",
    audio: "Ajouter un son : cliquer ou glisser un fichier ici",
    file: "Ajouter un fichier : cliquer ou glisser ici",
  },
};

// BlockNote's French mixes words ("Liste repliable", "Basculer", "Diviseur"): use the toolbar's words.
const PLACEHOLDERS = {
  ...fr.placeholders,
  default: "Écrire, ou « / » pour insérer un bloc",
  heading: "Titre",
  toggleListItem: "Titre de la liste dépliable",
  bulletListItem: "Liste",
  numberedListItem: "Liste",
  checkListItem: "À faire",
  new_comment: "Écrire un commentaire…",
  edit_comment: "Modifier le commentaire…",
  comment_reply: "Répondre…",
};
const SLASH_MENU = {
  ...fr.slash_menu,
  heading: { ...fr.slash_menu.heading, subtext: "Grand titre de partie" },
  heading_2: { ...fr.slash_menu.heading_2, subtext: "Titre de section" },
  heading_3: { ...fr.slash_menu.heading_3, subtext: "Petit titre" },
  toggle_heading: { ...fr.slash_menu.toggle_heading, title: "Titre dépliable 1" },
  toggle_heading_2: { ...fr.slash_menu.toggle_heading_2, title: "Titre dépliable 2" },
  toggle_heading_3: { ...fr.slash_menu.toggle_heading_3, title: "Titre dépliable 3" },
  numbered_list: { ...fr.slash_menu.numbered_list, title: "Liste numérotée", subtext: "1, 2, 3…" },
  bullet_list: { ...fr.slash_menu.bullet_list, subtext: "Une liste simple" },
  check_list: { ...fr.slash_menu.check_list, title: "Cases à cocher", subtext: "Une liste de choses à faire" },
  toggle_list: { ...fr.slash_menu.toggle_list, title: "Liste dépliable", subtext: "Du contenu qu'on ouvre et ferme" },
  paragraph: { ...fr.slash_menu.paragraph, title: "Texte", subtext: "Un paragraphe" },
  table: { ...fr.slash_menu.table, subtext: "Lignes et colonnes" },
  image: { ...fr.slash_menu.image, group: "Médias", subtext: "Importer, glisser ou coller une image" },
  video: { ...fr.slash_menu.video, group: "Médias", subtext: "Importer ou glisser une vidéo" },
  audio: { ...fr.slash_menu.audio, group: "Médias", title: "Son", subtext: "Importer ou glisser un son" },
  file: { ...fr.slash_menu.file, group: "Médias", subtext: "Importer ou glisser un fichier (PDF…)" },
  emoji: { ...fr.slash_menu.emoji, subtext: "Insérer un emoji" },
  code_block: { ...fr.slash_menu.code_block, subtext: "Du code, en police à chasse fixe" },
  divider: { ...fr.slash_menu.divider, title: "Séparateur", subtext: "Une ligne entre deux parties" },
};

const FIRST_PAGE = "main";
const fragmentName = (pageId: string) => (pageId === FIRST_PAGE ? "document-store" : `page-${pageId}`);

function readPages(doc: Y.Doc): PageInfo[] {
  const pages = doc.getArray<PageInfo>("pages").toArray()
    // Two people can create the first entry at the same time: keep one per id.
    .filter((p, i, all) => all.findIndex((q) => q.id === p.id) === i);
  return pages.length ? pages : [{ id: FIRST_PAGE, title: "Page 1" }];
}

/** The pages array, created with the first page when the document has none yet. */
function pagesArray(doc: Y.Doc): Y.Array<PageInfo> {
  const arr = doc.getArray<PageInfo>("pages");
  if (arr.length === 0) arr.insert(0, [{ id: FIRST_PAGE, title: "Page 1" }]);
  return arr;
}

interface Activity {
  who: string;
  action: string;
  blockIds: string[];
  pageId?: string;
  at: number;
}

export function DocPage({
  id,
  docs,
  onCreateDoc,
  onTitleChange,
}: {
  id: string;
  docs: DocSummary[];
  onCreateDoc: () => void;
  onTitleChange: () => void;
}) {
  const { doc, provider } = useMemo(() => {
    const doc = new Y.Doc();
    const wsUrl = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}${url("/collab")}`;
    const provider = new HocuspocusProvider({ url: wsUrl, name: id, document: doc });
    return { doc, provider };
  }, [id]);
  useEffect(() => () => provider.destroy(), [provider]);

  const [pageId, setPageId] = useState(currentPageId());
  const [pages, setPages] = useState<PageInfo[]>(() => readPages(doc));
  const focusEditor = useRef<() => void>(() => {});

  // The list of pages, kept in the shared document.
  useEffect(() => {
    const arr = doc.getArray<PageInfo>("pages");
    const update = () => setPages(readPages(doc));
    update();
    arr.observe(update);
    return () => arr.unobserve(update);
  }, [doc]);

  // If the page shown was deleted, fall back to the first one.
  useEffect(() => {
    if (synced && !pages.some((p) => p.id === pageId)) goTo(pages[0]!.id);
  });

  function goTo(id: string) {
    const url = new URL(location.href);
    if (id === FIRST_PAGE) url.searchParams.delete("p");
    else url.searchParams.set("p", id);
    history.replaceState(null, "", url);
    setPageId(id);
  }

  const pageActions: PageActions = {
    go: goTo,
    add: () => {
      const page = { id: crypto.randomUUID().slice(0, 8), title: `Page ${pages.length + 1}` };
      pagesArray(doc).push([page]);
      goTo(page.id);
      return page.id;
    },
    rename: (pid, next) => {
      const arr = pagesArray(doc);
      const i = arr.toArray().findIndex((p) => p.id === pid);
      if (i >= 0 && next.trim() && next.trim() !== arr.get(i).title) {
        doc.transact(() => {
          arr.delete(i, 1);
          arr.insert(i, [{ id: pid, title: next.trim() }]);
        });
      }
    },
    remove: (pid) => {
      const arr = pagesArray(doc);
      const i = arr.toArray().findIndex((p) => p.id === pid);
      if (i < 0 || arr.length < 2) return;
      if (!confirm(`Supprimer la page « ${arr.get(i).title} » et tout son contenu ?`)) return;
      doc.transact(() => {
        arr.delete(i, 1);
        const f = doc.getXmlFragment(fragmentName(pid));
        f.delete(0, f.length);
      });
      if (pid === pageId) goTo(arr.get(0).id);
    },
  };

  // Tabs: folded into a small button (default) or pinned as a column beside the text.
  const [tabsPinned, setTabsPinned] = useState(() => localStorage.getItem("dada-write-tabs") === "pinned");
  const pinTabs = (value: boolean) => {
    setTabsPinned(value);
    localStorage.setItem("dada-write-tabs", value ? "pinned" : "folded");
  };

  const [title, setTitle] = useState("");
  const [synced, setSynced] = useState(false);
  const [people, setPeople] = useState<Person[]>([]);
  const firstSeen = useRef(new Map<number, number>());
  const [activity, setActivity] = useState<Activity | null>(null);
  const [panel, setPanel] = useState<"agent" | null>(null);
  const [copied, setCopied] = useState(false);
  const [mode, setMode] = useState<Mode>("edit");
  const [fonts, setFonts] = useState<DocFonts>({});
  const [folderId, setFolderId] = useState<string | undefined>();
  const [fontsOpen, setFontsOpen] = useState(false);
  useEffect(() => (loadFont(fonts.titles), loadFont(fonts.body)), [fonts.titles, fonts.body]);
  useThemeSheet(folderId);
  const [meta, setMeta] = useState<{ createdAt?: string; createdBy?: string }>({});

  // Title, kept in the shared document so everyone sees the same one.
  useEffect(() => {
    const meta = doc.getMap("meta");
    const update = () => {
      setTitle((meta.get("title") as string) ?? "");
      setFonts({
        titles: (meta.get("font_titles") as string | undefined) || undefined,
        // Documents from before font choice: "serif" meant Source Serif for the text.
        body: (meta.get("font_body") as string | undefined) || (meta.get("font") === "serif" ? "Source Serif 4" : undefined),
      });
      setFolderId((meta.get("folder_id") as string | undefined) || undefined);
      setMeta({ createdAt: meta.get("created_at") as string | undefined, createdBy: meta.get("created_by") as string | undefined });
    };
    update();
    meta.observe(update);
    return () => meta.unobserve(update);
  }, [doc]);

  useEffect(() => {
    const onSynced = () => setSynced(true);
    provider.on("synced", onSynced);
    if (provider.isSynced) setSynced(true);
    return () => {
      provider.off("synced", onSynced);
    };
  }, [provider]);

  // The server says what this person's role in the project allows: write here, only read, or nothing any more.
  const [reading, setReading] = useState(false);
  const [refused, setRefused] = useState(false);
  useEffect(() => {
    const onAllowed = ({ scope }: { scope: string }) => (setRefused(false), setReading(scope === "readonly"));
    const onRefused = () => setRefused(true);
    provider.on("authenticated", onAllowed);
    provider.on("authenticationFailed", onRefused);
    if (provider.authorizedScope) setReading(provider.authorizedScope === "readonly");
    return () => {
      provider.off("authenticated", onAllowed);
      provider.off("authenticationFailed", onRefused);
    };
  }, [provider]);

  // Who started the document and when, shown under the title.
  useEffect(() => {
    if (!synced || reading) return;
    const m = doc.getMap("meta");
    doc.transact(() => {
      if (!m.get("created_at")) m.set("created_at", new Date().toISOString());
      if (!m.get("created_by")) m.set("created_by", me().name);
    });
  }, [doc, synced, reading]);

  // ⌘/ : keyboard shortcuts.
  const [keysOpen, setKeysOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  useEffect(() => {
    const open = () => setKeysOpen(true);
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "/") (e.preventDefault(), setKeysOpen((v) => !v));
      if (e.key === "Escape") (setKeysOpen(false), setPanel(null));
    };
    addEventListener("dw-shortcuts", open);
    addEventListener("keydown", onKey);
    return () => (removeEventListener("dw-shortcuts", open), removeEventListener("keydown", onKey));
  }, []);

  // The library: register this document, keep its links up to date, show what links here.
  const [itemId, setItemId] = useState<string | null>(null);
  const [incoming, setIncoming] = useState<LibraryEntry[] | null>(null);
  useEffect(() => {
    if (!synced || reading) return;
    let lastSent = "";
    let timer: ReturnType<typeof setTimeout> | undefined;
    let item: string | null = null;
    let stopped = false;
    const sync = async () => {
      const t = (doc.getMap("meta").get("title") as string) ?? "";
      const targets = collectMentions(doc);
      const key = JSON.stringify([t, targets]);
      if (key === lastSent) return;
      const meta = doc.getMap("meta");
      const folderId = meta.get("folder_id") as string | undefined;
      item = await registerDocument(id, t, folderId);
      if (!item || stopped) return;
      // Filed once; after that the library decides where it lives.
      if (folderId) meta.delete("folder_id");
      setItemId(item);
      await saveLinks(item, targets.filter((x) => !x.startsWith("write:")));
      lastSent = key;
    };
    const onUpdate = () => {
      clearTimeout(timer);
      timer = setTimeout(sync, 1500);
    };
    sync();
    doc.on("update", onUpdate);
    return () => {
      stopped = true;
      clearTimeout(timer);
      doc.off("update", onUpdate);
    };
  }, [doc, id, synced, reading]);
  useEffect(() => {
    if (!itemId) return;
    let alive = true;
    const load = () => backlinks(itemId).then((l) => alive && setIncoming(l));
    load();
    const t = setInterval(load, 15000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [itemId]);

  // Who is here: people and agents, from the shared presence.
  useEffect(() => {
    const awareness = provider.awareness!;
    const update = () => setPeople(whoIsHere(awareness.getStates(), awareness.clientID, isAgentName, firstSeen.current));
    update();
    awareness.on("change", update);
    return () => awareness.off("change", update);
  }, [provider]);

  const activityFace = activity ? people.find((p) => p.agent && p.name === activity.who)?.face : undefined;

  // In the bar: the people (the others first, then me), then the agents, in two small groups, the same as on every page.
  const others = [...people.filter((p) => !p.me), ...people.filter((p) => p.me)];

  // What the agent just did: a line at the bottom and a glow on the new blocks.
  useEffect(() => {
    const map = doc.getMap("activity");
    let timer: ReturnType<typeof setTimeout> | undefined;
    const update = (event?: Y.YMapEvent<unknown>) => {
      const last = map.get("last") as Activity | undefined;
      if (!last || Date.now() - last.at > 15000) return;
      if (!event) return; // only react to live changes, not to the stored one
      setActivity(last);
      clearTimeout(timer);
      timer = setTimeout(() => setActivity(null), 6000);
    };
    map.observe(update);
    return () => {
      map.unobserve(update);
      clearTimeout(timer);
    };
  }, [doc]);

  const activityPage = activity ? (activity.pageId ?? FIRST_PAGE) : FIRST_PAGE;
  const activityElsewhere = activity && activityPage !== pageId ? pages.find((p) => p.id === activityPage) : undefined;
  // Live edits (chosen 13 Dec): the changed text sweeps in once, and a thin rail stays a few seconds in the gutter.
  const sel = (suffix = "") => (activity?.blockIds ?? []).map((b) => `.bn-editor .bn-block-outer[data-id="${CSS.escape(b)}"]${suffix}`).join(",");
  const glowCss = !activity?.blockIds.length || activityElsewhere
    ? ""
    : `${sel()}{animation:dw-live-reveal 900ms cubic-bezier(.2,.7,.2,1);}${sel("::before")}{content:"";position:absolute;left:-16px;top:5px;bottom:5px;width:2px;border-radius:2px;background:var(--d-ink-3);animation:dw-live-rail 3.2s ease-out forwards;}${sel("::after")}{content:"${(activity?.who ?? "").replace(/["\\\n]/g, "")}";position:absolute;right:calc(100% + 24px);top:4px;font:600 10.5px/1.5 var(--d-font);color:var(--d-bg);background:var(--d-ink-2);padding:0 6px;border-radius:4px;white-space:nowrap;pointer-events:none;z-index:2;animation:dw-live-rail 3.2s ease-out forwards;}`;

  const titleRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = titleRef.current;
    if (el) {
      el.style.height = "auto";
      el.style.height = `${el.scrollHeight}px`;
    }
  }, [title]);

  const changeTitle = (value: string) => {
    doc.getMap("meta").set("title", value);
  };

  const share = async () => {
    await navigator.clipboard?.writeText(location.href).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const agentUrl = `${location.origin}${url("/mcp")}`;

  return (
    <div className={`doc live-b ${reading || refused ? "is-reading" : ""}`}>
      <style>{glowCss}</style>
      <header className="topbar">
        <div className="crumbs">
          {libraryAvailable() ? (
            // Back to the folder that holds this document, like every other brick.
            <a className="icon-btn" data-dada-nav-extra="" href={`/id/library/back?kind=write&ref=${encodeURIComponent(id)}`} title="Retour" aria-label="Retour au dossier">
              <Icon name="back" />
            </a>
          ) : (
            <a className="icon-btn" data-dada-nav-extra="" href={url("/")} title="Accueil" aria-label="Accueil" onClick={(e) => (e.preventDefault(), navigate("/"))}>
              <Icon name="home" />
            </a>
          )}
          <span className="crumb-icon" data-dada-nav-title="">
            <Icon name="doc" />
          </span>
          <span className="crumb-title" data-dada-nav-title="">{title || "Sans titre"}</span>
          {/* The tabs of the set this document belongs to (core's /id/nav.js draws them here). */}
          <div data-dada-nav-slot="" />
          <TopMenu
            className="docs-menu"
            label="Menu du document"
            button={(open, toggle) => (
              <button className={`icon-btn ${open ? "on" : ""}`} onClick={toggle} title="Menu du document" aria-label="Menu du document" aria-expanded={open} type="button">
                <Icon name="dots" />
              </button>
            )}
          >
            {(close) => (
              <>
                <div className="dw-menu__head">Tous les documents</div>
                <div className="menu-docs">
                  {docs.map((d) => (
                    <a key={d.id} href={url(`/d/${d.id}`)} className="menu-item" onClick={(e) => (e.preventDefault(), close(), navigate(`/d/${d.id}`))}>
                      <Icon name="doc" />
                      <span className="doc-title">{d.title || "Sans titre"}</span>
                      {d.id === id && <span className="check">✓</span>}
                    </a>
                  ))}
                </div>
                <button className="menu-item" onClick={() => (close(), onCreateDoc())}>
                  <Icon name="plus" />
                  <span>Nouveau document</span>
                </button>
                <div className="menu-sep" />
                <button className="menu-item" onClick={() => (close(), setPanel("agent"))}>
                  <Icon name="link" />
                  <span>Inviter un agent</span>
                </button>
                <button className="menu-item" onClick={() => (close(), setHistoryOpen(true))}>
                  <Icon name="history" />
                  <span>Historique des versions</span>
                </button>
                {libraryAvailable() && (
                  <>
                    <div className="menu-sep" />
                    <div className="dw-menu__head">Exporter</div>
                    {EXPORTS.map((f) => (
                      <a
                        key={f.format}
                        className="menu-item"
                        href={`/id/export/${encodeURIComponent(id)}/${f.format}`}
                        {...(f.format === "pdf" ? { target: "_blank", rel: "noopener" } : { download: "" })}
                        onClick={() => close()}
                      >
                        <Icon name="download" />
                        <span>{f.label}</span>
                      </a>
                    ))}
                  </>
                )}
                <button className="menu-item" onClick={() => (close(), dispatchEvent(new CustomEvent("dw-shortcuts")))}>
                  <Icon name="text" />
                  <span>Raccourcis clavier</span>
                  <kbd>⌘/</kbd>
                </button>
              </>
            )}
          </TopMenu>
          <button className={`status ${synced ? "ok" : ""}`} data-dada-nav-extra={synced && !reading && !refused ? "" : undefined} onClick={() => setHistoryOpen(true)} data-tip="Voir l'historique des versions">
            {refused ? "Accès retiré" : reading ? "Lecture seule" : synced ? "Enregistré" : "Connexion…"}
          </button>
        </div>
        <div className="actions">
          {activity && (
            <span className="live-chip" key={activity.at}>
              <span className="live-chip__av">{initials(activity.who)}{activityFace && <img alt="" src={activityFace} />}</span>
              <span className="live-chip__text">
                {activity.who} {activity.action}
              </span>
              {activityElsewhere && (
                <button className="live-chip__go" onClick={() => goTo(activityElsewhere.id)}>
                  Voir
                </button>
              )}
            </span>
          )}
          <TopMenu
            className="who-menu"
            label="Qui est là"
            button={(open, toggle) => (
              <button className="presence" onClick={toggle} aria-label="Qui est là" aria-expanded={open} type="button">
                {[others.filter((p) => !p.agent), others.filter((p) => p.agent)].map((group, i) => group.length > 0 && (
                  <span className="presence__group" key={i}>
                    {(group.length > 4 ? group.slice(0, 3) : group).map((p) => (
                      <span key={p.key} className={`avatar ${p.agent ? "agent" : ""}`} style={{ background: p.agent ? undefined : p.color }}>
                        {initials(p.name)}{p.face && <img alt="" src={p.face} />}
                      </span>
                    ))}
                    {group.length > 4 && <span className="avatar more">+{group.length - 3}</span>}
                  </span>
                ))}
              </button>
            )}
          >
            {() => (
              <>
                <div className="who-head">Dans le document · {people.length}</div>
                {people.map((p) => (
                  <div key={p.key} className="who-row">
                    <span className={`avatar ${p.agent ? "agent" : ""}`} style={{ background: p.agent ? undefined : p.color }}>
                      {initials(p.name)}{p.face && <img alt="" src={p.face} />}
                    </span>
                    <span className="who-name">
                      {p.name}
                      {p.me && <span className="who-me"> (toi)</span>}
                    </span>
                    <span className={`who-kind ${p.agent ? "is-agent" : ""}`}>{p.agent ? "Agent" : "Personne"}</span>
                    <span className="who-since">{p.me ? "" : sinceLabel(p.since)}</span>
                  </div>
                ))}
              </>
            )}
          </TopMenu>
          <button className="ghost" data-dada-nav-extra="" title="Inviter un agent" onClick={() => setPanel(panel ? null : "agent")}>
            <Icon name="link" /> Inviter un agent
          </button>
          <button className="ghost share" title="Partager" onClick={share}>
            <Icon name="share" /> {copied ? "Lien copié" : "Partager"}
          </button>
        </div>
      </header>

      {panel === "agent" && (
        <>
        {/* A click beside the panel closes it, like the menus. */}
        <div className="menu-backdrop" onClick={() => setPanel(null)} />
        <div className="panel" role="dialog" aria-label="Inviter un agent">
          <div className="panel-title">Faire écrire ton agent dans ce document</div>
          <ol>
            <li>
              Ajoute Dada Write comme connecteur, avec cette adresse :
              <span className="panel-copy">
                <code>{agentUrl}</code>
                <button type="button" className="link" onClick={(e) => { void navigator.clipboard?.writeText(agentUrl); e.currentTarget.textContent = "Copié"; }}>
                  Copier
                </button>
              </span>
            </li>
            <li>Dans la conversation, demande par exemple : « Relis le document {title ? `“${title}”` : ""} et propose une conclusion ».</li>
            <li>Ses modifications apparaissent ici en direct, avec son nom.</li>
          </ol>
          <button className="link" onClick={() => setPanel(null)}>
            Fermer
          </button>
        </div>
        </>
      )}

      <div className={`doc-body ${tabsPinned ? "tabs-pinned" : ""}`} style={fontVars(fonts)}>
        <Tabs pages={pages} current={pageId} actions={pageActions} pinned={tabsPinned} onPin={pinTabs} />
      <div className="page">
        <textarea
          ref={titleRef}
          className="title"
          rows={1}
          placeholder="Sans titre"
          value={title}
          readOnly={reading || refused}
          onChange={(e) => changeTitle(e.target.value)}
          onBlur={onTitleChange}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              focusEditor.current();
            }
          }}
        />
        <div className="meta-pills">
          <span className="pill">
            <Icon name="clock" />
            {new Date(meta.createdAt ?? Date.now()).toLocaleDateString("fr-FR", { day: "numeric", month: "short", year: "numeric" })}
          </span>
          {meta.createdBy && <span className="pill">{meta.createdBy}</span>}
        </div>
        <PageEditor key={pageId} doc={doc} docId={id} provider={provider} pageId={pageId} title={title} focusRef={focusEditor} mode={mode} reading={reading || refused} onMode={setMode} onFonts={() => setFontsOpen(true)} fontLabel={fonts.body ?? "Thème"} />
        {incoming && (
          <section className="backlinks">
            <div className="backlinks-title">Liens vers cette page</div>
            {incoming.length === 0 ? (
              <div className="backlinks-empty">Aucun pour l'instant. Tapez @ dans un autre document pour lier celui-ci.</div>
            ) : (
              incoming.map((l) => (
                <a key={l.id} className="backlink" href={goUrl(l.id)}>
                  <span className="mention-menu-icon">{kindIcon(l.kind)}</span>
                  <span>{l.title}</span>
                  <span className="muted">{[KIND_LABELS[l.kind], (l.path ?? []).join(" / ")].filter(Boolean).join(" · ")}</span>
                </a>
              ))
            )}
          </section>
        )}
      </div>
      </div>

      {keysOpen && <Shortcuts onClose={() => setKeysOpen(false)} />}
      {fontsOpen && (
        <FontPicker
          fonts={fonts}
          onClose={() => setFontsOpen(false)}
          onChange={(f) => {
            const m = doc.getMap("meta");
            doc.transact(() => {
              f.titles ? m.set("font_titles", f.titles) : m.delete("font_titles");
              f.body ? m.set("font_body", f.body) : m.delete("font_body");
              m.delete("font");
            });
          }}
        />
      )}
      {historyOpen && <HistoryPanel docId={id} onClose={() => setHistoryOpen(false)} />}
    </div>
  );
}

const MOD = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl+";
const SHORTCUTS: [string, [string, string][]][] = [
  ["Général", [["Annuler", `${MOD}Z`], ["Rétablir", `${MOD}⇧Z`], ["Raccourcis clavier", `${MOD}/`], ["Passer du titre au texte", "Entrée"]]],
  ["Texte", [["Gras", `${MOD}B`], ["Italique", `${MOD}I`], ["Souligné", `${MOD}U`], ["Barré", `${MOD}⇧S`], ["Code", `${MOD}E`], ["Lien", `${MOD}K`]]],
  ["Blocs", [["Texte", `${MOD}⌥0`], ["Titre 1, 2, 3", `${MOD}⌥1 · 2 · 3`], ["Liste à puces", "- espace"], ["Liste numérotée", "1. espace"], ["Case à cocher", "[] espace"], ["Citation", "> espace"], ["Bloc de code", "``` espace"], ["Séparateur", "---"]]],
  ["Insertion", [["Insérer un bloc", "/"], ["Lier une page, un dossier, un document", "@"], ["Note de bas de page", `${MOD}⌥F`], ["Monter ou descendre un bloc", `${MOD}⇧↑ ↓`], ["Augmenter le retrait", "Tab"], ["Diminuer le retrait", "⇧Tab"]]],
];

function Shortcuts({ onClose }: { onClose: () => void }) {
  return (
    <div className="modal" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog keys" role="dialog" aria-label="Raccourcis clavier">
        <div className="dialog-head">
          <h2>Raccourcis clavier</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Fermer">
            <Icon name="x" />
          </button>
        </div>
        <div className="keys-grid">
          {SHORTCUTS.map(([group, rows]) => (
            <section key={group}>
              <h3>{group}</h3>
              {rows.map(([label, keys]) => (
                <div className="keys-row" key={label}>
                  <span>{label}</span>
                  <kbd>{keys}</kbd>
                </div>
              ))}
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}

/** Every library id this document mentions, on all its pages. */
function collectMentions(doc: Y.Doc): string[] {
  const ids = new Set<string>();
  const walk = (node: Y.XmlElement | Y.XmlFragment) => {
    for (const child of node.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      if (child.nodeName === "mention") {
        const id = child.getAttribute("id");
        if (id) ids.add(id);
      } else walk(child);
    }
  };
  for (const p of readPages(doc)) walk(doc.getXmlFragment(fragmentName(p.id)));
  return [...ids].sort();
}

interface PageActions {
  go(id: string): void;
  /** Adds a page, shows it, and returns its id. */
  add(): string;
  rename(id: string, title: string): void;
  remove(id: string): void;
}

function Chevron() {
  return (
    <svg className="chev" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 4.5 6 7.5 9 4.5" />
    </svg>
  );
}

function LinesIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
      <path d="M3 5h12M3 9h9M3 13h12" />
    </svg>
  );
}

/**
 * The document's tabs. Folded: a small button "≡ 2 Page 1 ⌄" that opens a menu.
 * Pinned: a column beside the text that stays in view while scrolling.
 */
function Tabs({
  pages,
  current,
  actions,
  pinned,
  onPin,
}: {
  pages: PageInfo[];
  current: string;
  actions: PageActions;
  pinned: boolean;
  onPin: (value: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  // The page whose name is being typed, in place (a new page starts like this).
  const [editing, setEditing] = useState<string | null>(null);
  const addPage = () => setEditing(actions.add());
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !editing && setOpen(false);
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [editing]);
  const currentTitle = pages.find((p) => p.id === current)?.title ?? "";

  const list = (onPick?: () => void) => (
    <>
      {pages.map((p) => (
        <div
          key={p.id}
          className={`tab-item ${p.id === current ? "current" : ""}`}
          onClick={() => editing !== p.id && (actions.go(p.id), onPick?.())}
          onDoubleClick={() => setEditing(p.id)}
        >
          <span className="tab-mark">{p.id === current ? "›" : ""}</span>
          {editing === p.id ? (
            <input
              className="tab-rename"
              aria-label="Nom de la page"
              defaultValue={p.title}
              autoFocus
              onFocus={(e) => e.currentTarget.select()}
              onClick={(e) => e.stopPropagation()}
              onBlur={(e) => (actions.rename(p.id, e.currentTarget.value), setEditing(null))}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Enter") e.currentTarget.blur();
                if (e.key === "Escape") (e.currentTarget.value = p.title, e.currentTarget.blur());
              }}
            />
          ) : (
            <span className="doc-title">{p.title}</span>
          )}
          <span className="page-tools">
            <button title="Renommer" aria-label="Renommer" onClick={(e) => (e.stopPropagation(), setEditing(p.id))}>
              ✎
            </button>
            {pages.length > 1 && (
              <button title="Supprimer" aria-label="Supprimer" onClick={(e) => (e.stopPropagation(), actions.remove(p.id))}>
                ×
              </button>
            )}
          </span>
        </div>
      ))}
    </>
  );

  if (pinned) {
    return (
      <nav className="tabs-column">
        <button className="tabs-head" onClick={() => onPin(false)} title="Replier les pages">
          <LinesIcon /> Pages <Chevron />
        </button>
        {list()}
        <button className="tab-item add" onClick={addPage}>
          <span className="tab-mark">＋</span> Nouvelle page
        </button>
      </nav>
    );
  }

  return (
    <div className="tabs-folded">
      <button className={`tabs-pill ${open ? "on" : ""}`} onClick={() => setOpen(!open)}>
        <LinesIcon />
        <span className="count">{pages.length}</span>
        <span className="pill-title">{currentTitle}</span>
        <Chevron />
      </button>
      {open && (
        <>
          <div className="menu-backdrop" onClick={() => setOpen(false)} />
          <div className="menu tabs-menu">
            {list(() => setOpen(false))}
            <button className="tab-item add muted-item" onClick={addPage}>
              <span className="tab-mark" /> Nouvelle page
            </button>
            <div className="menu-sep" />
            <label className="menu-item toggle-row">
              Afficher sur la page
              <input type="checkbox" className="switch" checked={pinned} onChange={(e) => (onPin(e.target.checked), setOpen(false))} />
            </label>
          </div>
        </>
      )}
    </div>
  );
}

/** A small round avatar with initials, as an image for the comments. */
function avatarUrl(name: string, color = "#8a857b") {
  // Agents: initial in a rounded square, dark (no star); people: a round avatar.
  const agent = isAgentName(name);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48"><rect width="48" height="48" rx="${agent ? 13 : 24}" fill="${agent ? "#1f1e1c" : color}"/><text x="24" y="31" font-family="Inter,Arial" font-size="20" font-weight="600" fill="white" text-anchor="middle">${initials(name) || "?"}</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

/** One page's editor, bound to that page's part of the shared document. */
function PageEditor({
  doc,
  provider,
  pageId,
  title,
  focusRef,
  mode,
  reading,
  docId,
  onMode,
  onFonts,
  fontLabel,
}: {
  doc: Y.Doc;
  provider: HocuspocusProvider;
  pageId: string;
  title: string;
  focusRef: React.RefObject<() => void>;
  mode: Mode;
  /** This person may only read: no tools, no typing. */
  reading: boolean;
  docId: string;
  onMode: (m: Mode) => void;
  onFonts: () => void;
  fontLabel: string;
}) {
  const self = me();
  const dark = usePrefersColorScheme() === "dark";
  // A line at the bottom while a picture is sent, or why it failed.
  const [uploadNote, setUploadNote] = useState<{ text: string; busy: boolean } | null>(null);
  const uploadsRef = useRef(0);
  const sendFile = async (file: File): Promise<string | Record<string, unknown>> => {
    const image = isImageFile(file);
    uploadsRef.current += 1;
    setUploadNote({ text: image ? "Envoi de l'image…" : `Envoi de ${file.name}…`, busy: true });
    try {
      if (!image) return await uploadAny(docId, file);
      const address = await uploadImage(docId, file);
      // A HEIC or TIFF dropped in Chrome lands as a plain file block: show it as an image.
      return { type: "image", props: { url: address, name: file.name } };
    } catch (error) {
      setUploadNote({ text: `« ${file.name} » : ${error instanceof ImageError ? error.message : "l'envoi n'a pas marché. Réessayez."}`, busy: false });
      setTimeout(() => setUploadNote((n) => (n && !n.busy ? null : n)), 5000);
      uploadsRef.current -= 1;
      throw error;
    } finally {
      if (uploadsRef.current > 0) {
        uploadsRef.current -= 1;
        if (uploadsRef.current === 0) setUploadNote((n) => (n?.busy ? null : n));
      }
    }
  };
  const sendFileRef = useRef(sendFile);
  sendFileRef.current = sendFile;
  const threadStore = useMemo(
    () => new YjsThreadStore(self.name, doc.getMap("threads"), new DefaultThreadStoreAuth(self.name, "editor")),
    [doc, self.name],
  );
  const editor = useCreateBlockNote(
    withCollaboration({
      schema,
      dictionary: { ...fr, placeholders: PLACEHOLDERS, slash_menu: SLASH_MENU, comments: { ...fr.comments, save_button_text: "Envoyer" }, file_panel: FILE_PANEL, file_blocks: FILE_BLOCKS },
      // Tables like Claude's documents: header row and column, merged cells, cell colours.
      tables: { splitCells: true, cellBackgroundColor: true, cellTextColor: true, headers: true },
      // Pictures and files: the "Téléverser" tab, a drop or a paste (see images.ts).
      uploadFile: (file: File) => sendFileRef.current(file),
      extensions: [
        CommentsExtension({
          threadStore,
          submitOnEnter: false,
          resolveUsers: async (ids: string[]) =>
            ids.map((id) => ({ id, username: id, avatarUrl: avatarUrl(id, isAgentName(id) ? "#d9634c" : id === self.name ? self.color : undefined) })),
        }),
        SuggestionsExtension(),
      ],
      collaboration: {
        provider: { awareness: provider.awareness ?? undefined },
        fragment: doc.getXmlFragment(fragmentName(pageId)),
        user: { name: self.name, color: self.color, ...(self.id ? { id: self.id } : {}) },
        showCursorLabels: "always",
      },
    }),
    [doc, pageId],
  );
  focusRef.current = () => editor.focus();

  // "@" in a comment: tagging an agent asks it to answer; tagging a person notifies them.
  const presentRef = useRef<string[]>([]);
  useEffect(() => {
    const aw = provider.awareness;
    if (!aw) return;
    const read = () => { presentRef.current = [...aw.getStates().values()].map((st) => (st.user as { name?: string } | undefined)?.name).filter((n): n is string => !!n && n !== self.name); };
    read();
    aw.on("change", read);
    return () => aw.off("change", read);
  }, [provider, self.name]);
  const Composer = useMemo(() => makeComposer(() => presentRef.current), []);
  useEffect(() => {
    const seen = new Set<string>();
    for (const t of threadStore.getThreads().values()) for (const c of t.comments) seen.add(c.id);
    return threadStore.subscribe(async (threads) => {
      for (const [tid, t] of threads) {
        for (const c of t.comments) {
          if (seen.has(c.id)) continue;
          seen.add(c.id);
          if (c.userId !== self.name) continue;
          const text = commentText(c.body);
          const agents = await agentNames();
          const askedAgent = taggedIn(text, agents).length > 0 || /@(agent|ia|claude|chatgpt)\b/i.test(text);
          if (askedAgent) doc.getMap("agent_requests").set(tid, { at: Date.now(), from: self.name, pageId, done: false });
          const people = (await searchTaggable("", presentRef.current)).filter((p) => p.kind === "person").map((p) => p.name);
          const tagged = taggedIn(text, people);
          if (tagged.length) void notifyPeople(tagged, text, title);
        }
      }
    });
  }, [threadStore, doc, pageId, self.name, title]);

  // Suggestion mode: changes stay to be accepted, like track changes.
  useSuggestMode(editor, mode === "suggest", doc, self);
  const suggestionCount = useSuggestionCount(editor);

  // Comment mode: the text can't be changed; selecting text opens a comment.
  const wrapRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = wrapRef.current;
    if (!el || mode !== "comment") return;
    const block = (e: Event) => {
      if (!editor.domElement?.contains(e.target as Node)) return;
      if (e instanceof KeyboardEvent && (e.metaKey || e.ctrlKey || e.key.startsWith("Arrow") || e.key === "Shift" || e.key === "Escape" || e.key === "Tab")) return;
      e.preventDefault();
      e.stopPropagation();
    };
    const types = ["beforeinput", "keydown", "paste", "drop", "cut"];
    types.forEach((t) => el.addEventListener(t, block, true));
    return () => types.forEach((t) => el.removeEventListener(t, block, true));
  }, [mode, editor]);

  // Dropping files: on an empty image box it fills that box; in the margins of the
  // page it lands next to the nearest block. Inside the text, BlockNote does it.
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    if (mode === "comment" || reading) return;
    const hasFiles = (e: DragEvent) => !!e.dataTransfer && Array.from(e.dataTransfer.types).includes("Files");
    let leaveTimer: ReturnType<typeof setTimeout> | undefined;
    const over = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault(); // or the browser opens the file in place of the document
      clearTimeout(leaveTimer);
      setDragging(true);
      leaveTimer = setTimeout(() => setDragging(false), 150);
    };
    /** Sends a file into a box. If it fails, a box made for this drop goes away (the note says why). */
    const fill = async (blockId: string, file: File, made = true) => {
      try {
        const out = await sendFileRef.current(file);
        if (!editor.getBlock(blockId)) return;
        editor.updateBlock(blockId, typeof out === "string" ? { props: { url: out, name: file.name } } : out);
      } catch {
        if (made && editor.getBlock(blockId)) editor.removeBlocks([blockId]);
      }
    };
    const drop = (e: DragEvent) => {
      setDragging(false);
      if (!hasFiles(e)) return;
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (!files.length) return;
      const target = e.target as HTMLElement | null;
      const box = target?.closest<HTMLElement>(".bn-block-content[data-content-type]");
      const holder = box?.closest<HTMLElement>("[data-id]");
      const empty = box && holder && ["image", "video", "audio", "file"].includes(box.dataset.contentType ?? "") && !(editor.getBlock(holder.dataset.id!)?.props as { url?: string } | undefined)?.url;
      if (empty) {
        e.preventDefault();
        e.stopPropagation();
        const [first, ...rest] = files;
        void fill(holder!.dataset.id!, first!, false);
        let after = holder!.dataset.id!;
        for (const f of rest) {
          const [b] = editor.insertBlocks([{ type: isImageFile(f) ? "image" : "file", props: { name: f.name } }], after, "after");
          after = b!.id;
          void fill(b!.id, f);
        }
        return;
      }
      if (editor.domElement?.contains(target)) return; // in the text: BlockNote places it
      e.preventDefault();
      // Outside the text: next to the block nearest to the drop.
      const blocks = Array.from(editor.domElement?.querySelectorAll<HTMLElement>(".bn-block-outer[data-id]") ?? []);
      let anchor = editor.document[editor.document.length - 1]!.id;
      let placement: "before" | "after" = "after";
      for (const el of blocks) {
        const r = el.getBoundingClientRect();
        if (e.clientY < r.top) {
          anchor = el.dataset.id!;
          placement = "before";
          break;
        }
        if (e.clientY <= r.bottom) {
          anchor = el.dataset.id!;
          placement = e.clientY < (r.top + r.bottom) / 2 ? "before" : "after";
          break;
        }
      }
      for (const f of files) {
        const [b] = editor.insertBlocks([{ type: isImageFile(f) ? "image" : "file", props: { name: f.name } }], anchor, placement);
        anchor = b!.id;
        placement = "after";
        void fill(b!.id, f);
      }
    };
    window.addEventListener("dragover", over);
    window.addEventListener("drop", drop, true);
    return () => {
      clearTimeout(leaveTimer);
      window.removeEventListener("dragover", over);
      window.removeEventListener("drop", drop, true);
    };
  }, [editor, mode, reading]);

  // "@": link a project, a folder, a page or a document.
  const getMentionItems = async (query: string): Promise<DefaultReactSuggestionItem[]> => {
    const targets = await searchTargets(query);
    return targets.map((t) => ({
      title: t.title,
      subtext: [KIND_LABELS[t.kind] ?? "", t.path].filter(Boolean).join(" · "),
      icon: <span className={`mention-menu-icon mention-${t.kind}`}>{kindIcon(t.kind)}</span>,
      onItemClick: () => {
        editor.insertInlineContent([{ type: "mention", props: { id: t.id, kind: t.kind, title: t.title, href: t.href } }, " "]);
      },
    }));
  };

  // "/": BlockNote's blocks, plus what the bottom bar's "+" offers (date, footnote, link to a page).
  const getSlashItems = async (query: string): Promise<DefaultReactSuggestionItem[]> => {
    const base = getDefaultReactSlashMenuItems(editor).filter((i) => !HIDDEN_SLASH.has((i as { key?: string }).key ?? ""));
    const extra: DefaultReactSuggestionItem[] = [
      {
        title: "Date du jour",
        subtext: "Écrit la date d'aujourd'hui",
        aliases: ["date", "aujourd'hui", "jour"],
        group: "Insérer",
        icon: <Icon name="clock" size={18} />,
        onItemClick: () => editor.insertInlineContent(new Date().toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric" }) + " "),
      },
      {
        title: "Note de bas de page",
        subtext: "Une précision en bas de la page",
        aliases: ["note", "footnote", "bas de page"],
        group: "Insérer",
        icon: <Icon name="footnote" size={18} />,
        onItemClick: () => insertFootnote(editor),
      },
      {
        title: "Lien vers une page",
        subtext: "Un document, un projet ou un dossier (ou tapez @)",
        aliases: ["lien", "mention", "page", "@"],
        group: "Insérer",
        icon: <Icon name="link" size={18} />,
        onItemClick: () => {
          const ext = editor.getExtension("suggestionMenu") as { openSuggestionMenu?: (c: string) => void } | undefined;
          setTimeout(() => (ext?.openSuggestionMenu ? ext.openSuggestionMenu("@") : editor.insertInlineContent("@")), 0);
        },
      },
    ];
    // Items of one group must sit together: put ours just before the last group (Others).
    const last = base.findIndex((i) => i.group === base[base.length - 1]!.group);
    return filterSuggestionItems([...base.slice(0, last), ...extra, ...base.slice(last)], query);
  };

  return (
    <div ref={wrapRef} className={`editor-wrap mode-${mode}${dragging ? " is-dropping" : ""}`}>
      <BlockNoteView editor={editor} editable={!reading} theme={dark ? "dark" : "light"} formattingToolbar={false} comments={false} slashMenu={false} sideMenu={false}>
        {!reading && <BlockMenu />}
        {!reading && <SuggestionMenuController triggerCharacter="/" getItems={getSlashItems} />}
        {!reading && <SelectionBubble mode={mode} />}
        <FloatingComposerController floatingComposer={Composer} />
        <FloatingThreadController />
        <SuggestionMenuController triggerCharacter="@" getItems={getMentionItems} />
      </BlockNoteView>
      {uploadNote && (
        <div className="toast" role="status">
          {uploadNote.busy && <span className="toast-dot" />}
          {uploadNote.text}
        </div>
      )}
      <Outline editor={editor} title={title} />
      <Footnotes editor={editor} wrapRef={wrapRef} readOnly={reading || mode === "comment"} />
      {!reading && <SuggestionCard editor={editor} doc={doc} wrapRef={wrapRef} avatar={(n) => avatarUrl(n, isAgentName(n) ? "#d9634c" : n === self.name ? self.color : undefined)} />}
      {!reading && <BottomBar
        editor={editor}
        mode={mode}
        onMode={onMode}
        fontLabel={fontLabel}
        onFonts={onFonts}
        extra={
          suggestionCount > 0 && (
            <>
              <Dropdown
                icon="suggest"
                label={String(suggestionCount)}
                title="Suggestions"
                header={`${suggestionCount} suggestion${suggestionCount > 1 ? "s" : ""} sur cette page`}
                choices={[
                  { id: "accept", label: "Tout accepter", icon: "check" },
                  { id: "reject", label: "Tout refuser", icon: "x" },
                ]}
                onPick={(id) => resolveSuggestion(editor, doc, id === "accept")}
              />
              <span className="dw-sep" />
            </>
          )
        }
      />}
    </div>
  );
}

type CommentBody = { content?: { text?: string }[] | string; children?: CommentBody }[];
function commentText(body: unknown): string {
  const walk = (list: CommentBody): string =>
    (list ?? []).map((b) => [Array.isArray(b.content) ? b.content.map((c) => c.text ?? "").join("") : typeof b.content === "string" ? b.content : "", walk(b.children ?? [])].filter(Boolean).join("\n")).join("\n");
  return walk(body as CommentBody);
}

function sinceLabel(t: number) {
  const m = Math.round((Date.now() - t) / 60000);
  return m < 1 ? "à l'instant" : m < 60 ? `depuis ${m} min` : `depuis ${Math.round(m / 60)} h`;
}

function isAgentName(name: string) {
  return /^(claude|chatgpt|agent)$/i.test(name);
}
