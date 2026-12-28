import { en, fr } from "@blocknote/core/locales";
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
import { initials, navigate } from "./App.js";
import { me } from "./identity.js";
import { whoIsHere, type Person } from "./presence.js";
import { TopMenu } from "./TopMenu.js";
import { currentPageId, type PageInfo } from "./pages.js";
import { NOT_ALLOWED } from "../shared/limits.js";
import { backlinks, goUrl, libraryAvailable, openShare, placeIn, registerDocument, saveLinks, searchTargets, type LibraryEntry, type Place } from "./library.js";
import { KIND_LABELS, kindIcon, schema } from "../shared/schema.js";
import { LANG, LOCALE, tr } from "./lang.js";

/** The editor's own menus, in the person's language. */
const menus = LANG === "fr" ? fr : en;

/** Formats a Doc exports to (Dada Page core, /id/export/<doc id>/<format>). */
const EXPORTS = [
  { format: "docx", label: "Word (.docx)" },
  { format: "pdf", label: "PDF" },
  { format: "md", label: "Markdown (.md)" },
] as const;

/** Must match fragmentName() in server/doc-ops.ts. */
// "Télécharger" reads as "download" to most people: say "Importer", and that a drop works too.
const FILE_PANEL = {
  ...menus.file_panel,
  upload: {
    title: tr("Importer"),
    file_placeholder: {
      image: tr("Choisir une image (ou la glisser ici)"),
      video: tr("Choisir une vidéo (ou la glisser ici)"),
      audio: tr("Choisir un son (ou le glisser ici)"),
      file: tr("Choisir un fichier (ou le glisser ici)"),
    },
    upload_error: tr("L'envoi n'a pas marché. Réessayez."),
  },
  embed: { ...menus.file_panel.embed, title: tr("Lien"), url_placeholder: tr("Coller l'adresse (https://…)") },
};

// Levels 4 to 6 exist for documents written elsewhere; the menu offers the three a page needs.
const HIDDEN_SLASH = new Set(["heading_4", "heading_5", "heading_6"]);

const FILE_BLOCKS = {
  add_button_text: {
    image: tr("Ajouter une image : cliquer ou glisser un fichier ici"),
    video: tr("Ajouter une vidéo : cliquer ou glisser un fichier ici"),
    audio: tr("Ajouter un son : cliquer ou glisser un fichier ici"),
    file: tr("Ajouter un fichier : cliquer ou glisser ici"),
  },
};

// BlockNote's French mixes words ("Liste repliable", "Basculer", "Diviseur"): use the toolbar's words.
const PLACEHOLDERS = {
  ...menus.placeholders,
  default: tr("Écrire, ou « / » pour insérer un bloc"),
  heading: tr("Titre|heading"),
  toggleListItem: tr("Titre de la liste dépliable"),
  bulletListItem: tr("Liste"),
  numberedListItem: tr("Liste"),
  checkListItem: tr("À faire"),
  new_comment: tr("Écrire un commentaire…"),
  edit_comment: tr("Modifier le commentaire…"),
  comment_reply: tr("Répondre…"),
};
const SLASH_MENU = {
  ...menus.slash_menu,
  heading: { ...menus.slash_menu.heading, subtext: tr("Grand titre de partie") },
  heading_2: { ...menus.slash_menu.heading_2, subtext: tr("Titre de section") },
  heading_3: { ...menus.slash_menu.heading_3, subtext: tr("Petit titre") },
  toggle_heading: { ...menus.slash_menu.toggle_heading, title: tr("Titre dépliable 1") },
  toggle_heading_2: { ...menus.slash_menu.toggle_heading_2, title: tr("Titre dépliable 2") },
  toggle_heading_3: { ...menus.slash_menu.toggle_heading_3, title: tr("Titre dépliable 3") },
  numbered_list: { ...menus.slash_menu.numbered_list, title: tr("Liste numérotée"), subtext: "1, 2, 3…" },
  bullet_list: { ...menus.slash_menu.bullet_list, subtext: tr("Une liste simple") },
  check_list: { ...menus.slash_menu.check_list, title: tr("Cases à cocher"), subtext: tr("Une liste de choses à faire") },
  toggle_list: { ...menus.slash_menu.toggle_list, title: tr("Liste dépliable"), subtext: tr("Du contenu qu'on ouvre et ferme") },
  paragraph: { ...menus.slash_menu.paragraph, title: tr("Texte"), subtext: tr("Un paragraphe") },
  table: { ...menus.slash_menu.table, subtext: tr("Lignes et colonnes") },
  image: { ...menus.slash_menu.image, group: tr("Médias"), subtext: tr("Importer, glisser ou coller une image") },
  video: { ...menus.slash_menu.video, group: tr("Médias"), subtext: tr("Importer ou glisser une vidéo") },
  audio: { ...menus.slash_menu.audio, group: tr("Médias"), title: tr("Son"), subtext: tr("Importer ou glisser un son") },
  file: { ...menus.slash_menu.file, group: tr("Médias"), subtext: tr("Importer ou glisser un fichier (PDF…)") },
  emoji: { ...menus.slash_menu.emoji, subtext: tr("Insérer un emoji") },
  code_block: { ...menus.slash_menu.code_block, subtext: tr("Du code, en police à chasse fixe") },
  divider: { ...menus.slash_menu.divider, title: tr("Séparateur"), subtext: tr("Une ligne entre deux parties") },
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

/** Shown beside the menu of the app: renaming and deleting the page are done by the app around it. */
const inColumn = () => document.documentElement.hasAttribute("data-dada-column");
const askApp = (what: "rename" | "delete") => window.parent.postMessage({ type: "dada-page-menu", what }, location.origin);

/** A document. When the server turns down a change (this person may not make it), it opens again as the server has it. */
export function DocPage({ id }: { id: string }) {
  const [turn, setTurn] = useState(0);
  const [note, setNote] = useState(false);
  useEffect(() => {
    if (!turn) return;
    setNote(true);
    const t = setTimeout(() => setNote(false), 4000);
    return () => clearTimeout(t);
  }, [turn]);
  return (
    <>
      <OpenDoc key={turn} id={id} onTurnedDown={() => setTurn((n) => n + 1)} />
      {note && <div className="toast" role="status">{tr("Tu n'as pas le droit de faire ce changement ici.")}</div>}
    </>
  );
}

function OpenDoc({ id, onTurnedDown }: { id: string; onTurnedDown: () => void }) {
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
      if (!confirm(tr`Supprimer la page « ${arr.get(i).title} » et tout son contenu ?`)) return;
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
  // What this person may do here. Not known yet: nothing is written.
  const [place, setPlace] = useState<Place | null>(null);
  useEffect(() => {
    let alive = true;
    placeIn(id).then((p) => alive && setPlace(p));
    return () => void (alive = false);
  }, [id]);
  const mayEdit = place?.edit === true;
  const modes = useMemo<Mode[]>(() => (place?.edit ? ["edit", "suggest", "comment"] : place?.suggest ? ["suggest", "comment"] : ["comment"]), [place]);
  const [picked, setMode] = useState<Mode>("edit");
  const mode = modes.includes(picked) ? picked : modes[0]!;
  const [fonts, setFonts] = useState<DocFonts>({});
  const [folderId, setFolderId] = useState<string | undefined>();
  const [fontsOpen, setFontsOpen] = useState(false);
  useEffect(() => (loadFont(fonts.titles), loadFont(fonts.body)), [fonts.titles, fonts.body]);
  useThemeSheet(place && !place.alone ? folderId : undefined);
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
    const onClosed = ({ event }: { event: { reason?: string } }) => event.reason === NOT_ALLOWED && onTurnedDown();
    provider.on("close", onClosed);
    provider.on("authenticated", onAllowed);
    provider.on("authenticationFailed", onRefused);
    if (provider.authorizedScope) setReading(provider.authorizedScope === "readonly");
    return () => {
      provider.off("close", onClosed);
      provider.off("authenticated", onAllowed);
      provider.off("authenticationFailed", onRefused);
    };
  }, [provider]);

  // Who started the document and when, shown under the title.
  useEffect(() => {
    if (!synced || reading || !mayEdit) return;
    const m = doc.getMap("meta");
    doc.transact(() => {
      if (!m.get("created_at")) m.set("created_at", new Date().toISOString());
      if (!m.get("created_by")) m.set("created_by", me().name);
    });
  }, [doc, synced, reading, mayEdit]);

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
    if (!synced || reading || !mayEdit) return;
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
      item = await registerDocument(id, t, place?.alone ? undefined : folderId);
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
  }, [doc, id, synced, reading, mayEdit, place?.alone]);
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

  const share = async (anchor: Element) => {
    if (await openShare(id, anchor)) return;
    await navigator.clipboard?.writeText(location.href).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const agentUrl = `${location.origin}${url("/mcp")}`;

  return (
    <div className={`doc live-b ${reading || refused ? "is-reading" : ""} ${mayEdit ? "" : "is-fixed"}`}>
      <style>{glowCss}</style>
      <header className="topbar">
        <div className="crumbs">
          {place?.alone ? null : libraryAvailable() ? (
            // Back to the folder that holds this document, like every other brick.
            <a className="icon-btn" data-dada-nav-extra="" href={`/id/library/back?kind=write&ref=${encodeURIComponent(id)}`} title={tr("Retour")} aria-label={tr("Retour au dossier")}>
              <Icon name="back" />
            </a>
          ) : (
            <a className="icon-btn" data-dada-nav-extra="" href={url("/")} title={tr("Accueil")} aria-label={tr("Accueil")} onClick={(e) => (e.preventDefault(), navigate("/"))}>
              <Icon name="home" />
            </a>
          )}
          <span className="crumb-icon" data-dada-nav-title="">
            <Icon name="doc" />
          </span>
          <span className="crumb-title" data-dada-nav-title="">{title || tr("Sans titre")}</span>
          {/* The tabs of the set this document belongs to (core's /id/nav.js draws them here). */}
          <div data-dada-nav-slot="" />
          <button className={`status ${synced ? "ok" : ""}`} data-dada-nav-extra={synced && !reading && !refused ? "" : undefined} onClick={() => setHistoryOpen(true)} data-tip={tr("Voir l'historique des versions")}>
            {refused ? tr("Accès retiré") : reading ? tr("Lecture seule") : synced ? tr("Enregistré") : tr("Connexion…")}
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
                  {tr("Voir")}
                </button>
              )}
            </span>
          )}
          <TopMenu
            className="who-menu"
            label={tr("Qui est là")}
            button={(open, toggle) => (
              <button className="presence" onClick={toggle} aria-label={tr("Qui est là")} aria-expanded={open} type="button">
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
                <div className="who-head">{tr("Dans le document · ")}{people.length}</div>
                {people.map((p) => (
                  <div key={p.key} className="who-row">
                    <span className={`avatar ${p.agent ? "agent" : ""}`} style={{ background: p.agent ? undefined : p.color }}>
                      {initials(p.name)}{p.face && <img alt="" src={p.face} />}
                    </span>
                    <span className="who-name">
                      {p.name}
                      {p.me && <span className="who-me">{tr(" (toi)")}</span>}
                    </span>
                    <span className={`who-kind ${p.agent ? "is-agent" : ""}`}>{p.agent ? tr("Agent") : tr("Personne")}</span>
                    <span className="who-since">{p.me ? "" : sinceLabel(p.since)}</span>
                  </div>
                ))}
              </>
            )}
          </TopMenu>
          <button className="ghost share" title={tr("Partager")} onClick={(e) => void share(e.currentTarget)}>
            <Icon name="share" /> {copied ? tr("Lien copié") : tr("Partager")}
          </button>
          {/* Always the last button on the right: everything that can be done with this document. */}
          <TopMenu
            className="docs-menu"
            label={tr("Menu du document")}
            button={(open, toggle) => (
              <button className={`icon-btn ${open ? "on" : ""}`} onClick={toggle} title={tr("Menu du document")} aria-label={tr("Menu du document")} aria-expanded={open} type="button">
                <Icon name="dots" />
              </button>
            )}
          >
            {(close) => (
              <>
                {inColumn() && (
                  <button className="menu-item" onClick={() => (close(), askApp("rename"))}>
                    <Icon name="pen" />
                    <span>{tr("Renommer")}</span>
                  </button>
                )}
                {!place?.alone && (
                  <button className="menu-item" onClick={() => (close(), setPanel("agent"))}>
                    <Icon name="link" />
                    <span>{tr("Inviter un agent")}</span>
                  </button>
                )}
                <button className="menu-item" onClick={() => (close(), setHistoryOpen(true))}>
                  <Icon name="history" />
                  <span>{tr("Historique des versions")}</span>
                </button>
                {libraryAvailable() && place?.download && (
                  <>
                    <div className="menu-sep" />
                    <div className="dw-menu__head">{tr("Exporter")}</div>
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
                    <div className="menu-sep" />
                  </>
                )}
                <button className="menu-item" onClick={() => (close(), dispatchEvent(new CustomEvent("dw-shortcuts")))}>
                  <Icon name="text" />
                  <span>{tr("Raccourcis clavier")}</span>
                  <kbd>⌘/</kbd>
                </button>
                {inColumn() && (
                  <>
                    <div className="menu-sep" />
                    <button className="menu-item is-danger" onClick={() => (close(), askApp("delete"))}>
                      <Icon name="trash" />
                      <span>{tr("Supprimer")}</span>
                    </button>
                  </>
                )}
              </>
            )}
          </TopMenu>
        </div>
      </header>

      {panel === "agent" && (
        <>
        {/* A click beside the panel closes it, like the menus. */}
        <div className="menu-backdrop" onClick={() => setPanel(null)} />
        <div className="panel" role="dialog" aria-label={tr("Inviter un agent")}>
          <div className="panel-title">{tr("Faire écrire ton agent dans ce document")}</div>
          <ol>
            <li>
              {tr("Ajoute Dada Write comme connecteur, avec cette adresse :")}
              <span className="panel-copy">
                <code>{agentUrl}</code>
                <button type="button" className="link" onClick={(e) => { void navigator.clipboard?.writeText(agentUrl); e.currentTarget.textContent = tr("Copié"); }}>
                  {tr("Copier")}
                </button>
              </span>
            </li>
            <li>{tr("Dans la conversation, demande par exemple : « Relis le document ")}{title ? `“${title}”` : ""}{tr(" et propose une conclusion ».")}</li>
            <li>{tr("Ses modifications apparaissent ici en direct, avec son nom.")}</li>
          </ol>
          <button className="link" onClick={() => setPanel(null)}>
            {tr("Fermer")}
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
          placeholder={tr("Sans titre")}
          value={title}
          readOnly={reading || refused || !mayEdit}
          onChange={(e) => changeTitle(e.target.value)}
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
            {new Date(meta.createdAt ?? Date.now()).toLocaleDateString(LOCALE, { day: "numeric", month: "short", year: "numeric" })}
          </span>
          {meta.createdBy && <span className="pill">{meta.createdBy}</span>}
        </div>
        {place && <PageEditor key={pageId} doc={doc} docId={id} provider={provider} pageId={pageId} title={title} focusRef={focusEditor} mode={mode} modes={modes} alone={place.alone} reading={reading || refused} onMode={setMode} onFonts={() => setFontsOpen(true)} fontLabel={fonts.body ?? tr("Thème")} />}
        {incoming && (
          <section className="backlinks">
            <div className="backlinks-title">{tr("Liens vers cette page")}</div>
            {incoming.length === 0 ? (
              <div className="backlinks-empty">{tr("Aucun pour l'instant. Tapez @ dans un autre document pour lier celui-ci.")}</div>
            ) : (
              incoming.map((l) => (
                <a key={l.id} className="backlink" href={goUrl(l.id)}>
                  <span className="mention-menu-icon">{kindIcon(l.kind)}</span>
                  <span>{l.title}</span>
                  <span className="muted">{[tr(KIND_LABELS[l.kind] ?? ""), (l.path ?? []).join(" / ")].filter(Boolean).join(" · ")}</span>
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
      {historyOpen && <HistoryPanel docId={id} mayRestore={mayEdit} onClose={() => setHistoryOpen(false)} />}
    </div>
  );
}

const MOD = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl+";
const SHORTCUTS: [string, [string, string][]][] = [
  [tr("Général"), [[tr("Annuler|undo"), `${MOD}Z`], [tr("Rétablir"), `${MOD}⇧Z`], [tr("Raccourcis clavier"), `${MOD}/`], [tr("Passer du titre au texte"), tr("Entrée")]]],
  [tr("Texte"), [[tr("Gras"), `${MOD}B`], [tr("Italique"), `${MOD}I`], [tr("Souligné"), `${MOD}U`], [tr("Barré"), `${MOD}⇧S`], [tr("Code"), `${MOD}E`], [tr("Lien"), `${MOD}K`]]],
  [tr("Blocs"), [[tr("Texte"), `${MOD}⌥0`], [tr("Titre 1, 2, 3"), `${MOD}⌥1 · 2 · 3`], [tr("Liste à puces"), tr("- espace")], [tr("Liste numérotée"), tr("1. espace")], [tr("Case à cocher"), tr("[] espace")], [tr("Citation"), tr("> espace")], [tr("Bloc de code"), "``` espace"], [tr("Séparateur"), "---"]]],
  [tr("Insertion"), [[tr("Insérer un bloc"), "/"], [tr("Lier une page, un dossier, un document"), "@"], [tr("Note de bas de page"), `${MOD}⌥F`], [tr("Monter ou descendre un bloc"), `${MOD}⇧↑ ↓`], [tr("Augmenter le retrait"), tr("Tab")], [tr("Diminuer le retrait"), "⇧Tab"]]],
];

function Shortcuts({ onClose }: { onClose: () => void }) {
  return (
    <div className="modal" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog keys" role="dialog" aria-label={tr("Raccourcis clavier")}>
        <div className="dialog-head">
          <h2>{tr("Raccourcis clavier")}</h2>
          <button className="icon-btn" onClick={onClose} aria-label={tr("Fermer")}>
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
              aria-label={tr("Nom de la page")}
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
            <button title={tr("Renommer")} aria-label={tr("Renommer")} onClick={(e) => (e.stopPropagation(), setEditing(p.id))}>
              ✎
            </button>
            {pages.length > 1 && (
              <button title={tr("Supprimer")} aria-label={tr("Supprimer")} onClick={(e) => (e.stopPropagation(), actions.remove(p.id))}>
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
        <button className="tabs-head" onClick={() => onPin(false)} title={tr("Replier les pages")}>
          <LinesIcon /> Pages <Chevron />
        </button>
        {list()}
        <button className="tab-item add" onClick={addPage}>
          <span className="tab-mark">＋</span>{tr(" Nouvelle page")}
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
              <span className="tab-mark" />{tr(" Nouvelle page")}
            </button>
            <div className="menu-sep" />
            <label className="menu-item toggle-row">
              {tr("Afficher sur la page")}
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
  modes,
  alone,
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
  modes: readonly Mode[];
  /** Invited to this page only. */
  alone: boolean;
  /** This person may only read: no tools, no typing. */
  reading: boolean;
  docId: string;
  onMode: (m: Mode) => void;
  onFonts: () => void;
  fontLabel: string;
}) {
  const self = me();
  const mayEdit = modes.includes("edit");
  const dark = usePrefersColorScheme() === "dark";
  // A line at the bottom while a picture is sent, or why it failed.
  const [uploadNote, setUploadNote] = useState<{ text: string; busy: boolean } | null>(null);
  const uploadsRef = useRef(0);
  const sendFile = async (file: File): Promise<string | Record<string, unknown>> => {
    const image = isImageFile(file);
    uploadsRef.current += 1;
    setUploadNote({ text: image ? tr("Envoi de l'image…") : tr`Envoi de ${file.name}…`, busy: true });
    try {
      if (!image) return await uploadAny(docId, file);
      const address = await uploadImage(docId, file);
      // A HEIC or TIFF dropped in Chrome lands as a plain file block: show it as an image.
      return { type: "image", props: { url: address, name: file.name } };
    } catch (error) {
      setUploadNote({ text: tr`« ${file.name} » : ${error instanceof ImageError ? error.message : tr("l'envoi n'a pas marché. Réessayez.")}`, busy: false });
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
      dictionary: { ...menus, placeholders: PLACEHOLDERS, slash_menu: SLASH_MENU, comments: { ...menus.comments, save_button_text: tr("Envoyer") }, file_panel: FILE_PANEL, file_blocks: FILE_BLOCKS },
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
          // Invited to this page only: no agent of the team works for them.
          const askedAgent = !alone && (taggedIn(text, agents).length > 0 || /@(agent|ia|claude|chatgpt)\b/i.test(text));
          if (askedAgent) doc.getMap("agent_requests").set(tid, { at: Date.now(), from: self.name, pageId, done: false });
          const people = (await searchTaggable("", presentRef.current)).filter((p) => p.kind === "person").map((p) => p.name);
          const tagged = taggedIn(text, people);
          if (tagged.length) void notifyPeople(tagged, text, title);
        }
      }
    });
  }, [threadStore, doc, pageId, self.name, title, alone]);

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
    if (mode === "comment" || reading || !mayEdit) return;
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
  }, [editor, mode, reading, mayEdit]);

  // "@": link a project, a folder, a page or a document.
  const getMentionItems = async (query: string): Promise<DefaultReactSuggestionItem[]> => {
    const targets = await searchTargets(query);
    return targets.map((t) => ({
      title: t.title,
      subtext: [tr(KIND_LABELS[t.kind] ?? ""), t.path].filter(Boolean).join(" · "),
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
        title: tr("Date du jour"),
        subtext: tr("Écrit la date d'aujourd'hui"),
        aliases: ["date", tr("aujourd'hui"), "jour"],
        group: tr("Insérer"),
        icon: <Icon name="clock" size={18} />,
        onItemClick: () => editor.insertInlineContent(new Date().toLocaleDateString(LOCALE, { day: "numeric", month: "long", year: "numeric" }) + " "),
      },
      {
        title: tr("Note de bas de page"),
        subtext: tr("Une précision en bas de la page"),
        aliases: ["note", "footnote", tr("bas de page")],
        group: tr("Insérer"),
        icon: <Icon name="footnote" size={18} />,
        onItemClick: () => insertFootnote(editor),
      },
      {
        title: tr("Lien vers une page"),
        subtext: tr("Un document, un projet ou un dossier (ou tapez @)"),
        aliases: ["lien", "mention", "page", "@"],
        group: tr("Insérer"),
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
        {!reading && mayEdit && <BlockMenu />}
        {!reading && mayEdit && <SuggestionMenuController triggerCharacter="/" getItems={getSlashItems} />}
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
      <Footnotes editor={editor} wrapRef={wrapRef} readOnly={reading || !mayEdit || mode === "comment"} />
      {!reading && <SuggestionCard editor={editor} doc={doc} me={self.name} mayAccept={mayEdit} wrapRef={wrapRef} avatar={(n) => avatarUrl(n, isAgentName(n) ? "#d9634c" : n === self.name ? self.color : undefined)} />}
      {!reading && <BottomBar
        editor={editor}
        mode={mode}
        modes={modes}
        onMode={onMode}
        fontLabel={fontLabel}
        onFonts={onFonts}
        extra={
          mayEdit && suggestionCount > 0 && (
            <>
              <Dropdown
                icon="suggest"
                label={String(suggestionCount)}
                title={tr("Suggestions")}
                header={tr`${suggestionCount} suggestion${suggestionCount > 1 ? "s" : ""} sur cette page`}
                choices={[
                  { id: "accept", label: tr("Tout accepter"), icon: "check" },
                  { id: "reject", label: tr("Tout refuser"), icon: "x" },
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
  return m < 1 ? tr("à l'instant") : m < 60 ? tr`depuis ${m} min` : tr`depuis ${Math.round(m / 60)} h`;
}

function isAgentName(name: string) {
  return /^(claude|chatgpt|agent)$/i.test(name);
}
