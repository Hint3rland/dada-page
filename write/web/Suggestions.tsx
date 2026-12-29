import type { BlockNoteEditor } from "@blocknote/core";
import {
  applySuggestion,
  applySuggestions,
  disableSuggestChanges,
  enableSuggestChanges,
  isSuggestChangesEnabled,
  revertSuggestion,
  revertSuggestions,
  withSuggestChanges,
} from "@handlewithcare/prosemirror-suggest-changes";
import type { EditorView } from "prosemirror-view";
import { useEffect, useRef, useState } from "react";
import type * as Y from "yjs";
import type { SuggestionMeta } from "../shared/suggestions.js";
import { Icon } from "./icons.js";
import { LOCALE, tr } from "./lang.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Editor = BlockNoteEditor<any, any, any>;
const KINDS = new Set(["insertion", "deletion", "modification"]);

export interface LocalSuggestion {
  id: string;
  inserted: string;
  deleted: string;
  modified: boolean;
}

/** The suggestions of this page, by id, read from the editor. */
export function readSuggestions(editor: Editor): Map<string, LocalSuggestion> {
  const out = new Map<string, LocalSuggestion>();
  const view = editor.prosemirrorView as EditorView | undefined;
  if (!view) return out;
  view.state.doc.descendants((node) => {
    for (const m of node.marks) {
      if (!KINDS.has(m.type.name)) continue;
      const id = String(m.attrs.id);
      const s = out.get(id) ?? { id, inserted: "", deleted: "", modified: false };
      const text = node.isText ? (node.text ?? "").replace(/\u200B/g, "") : "";
      if (m.type.name === "insertion") s.inserted += text;
      else if (m.type.name === "deletion") s.deleted += text;
      else s.modified = true;
      out.set(id, s);
    }
    return true;
  });
  return out;
}

const parseId = (id: string) => (/^\d+$/.test(id) ? Number(id) : id);

/** Accept or reject one suggestion (or all), and forget who made it. */
export function resolve(editor: Editor, doc: Y.Doc, accept: boolean, id?: string) {
  const view = editor.prosemirrorView as EditorView;
  const cmd = id === undefined ? (accept ? applySuggestions : revertSuggestions) : (accept ? applySuggestion(parseId(id)) : revertSuggestion(parseId(id)));
  cmd(view.state, view.dispatch);
  const still = readSuggestions(editor);
  const meta = doc.getMap<SuggestionMeta>("suggestions");
  doc.transact(() => { for (const k of [...meta.keys()]) if (!still.has(k)) meta.delete(k); });
  editor.focus();
}

/**
 * Suggestion mode: while on, typing marks text as suggested instead of
 * changing it. Wraps the editor's dispatch once, turns the mode on and off,
 * and writes who made each new suggestion in the shared "suggestions" map.
 */
export function useSuggestMode(editor: Editor, on: boolean, doc: Y.Doc, me: { name: string }) {
  const meRef = useRef(me);
  meRef.current = me;
  useEffect(() => {
    let view: EditorView | undefined;
    let tries = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const wrap = () => {
      view = editor.prosemirrorView as EditorView | undefined;
      if (!view) {
        if (tries++ < 50) timer = setTimeout(wrap, 50);
        return;
      }
      const v = view as EditorView & { __dwSuggest?: boolean };
      if (v.__dwSuggest) return;
      v.__dwSuggest = true;
      const original = (v.props.dispatchTransaction ?? ((tr) => v.updateState(v.state.apply(tr)))) as EditorView["dispatch"];
      const tracked = withSuggestChanges(original);
      v.setProps({
        dispatchTransaction(this: EditorView, tr) {
          tracked.call(v, tr);
          if (!tr.docChanged || !isSuggestChangesEnabled(v.state) || tr.getMeta("y-sync$")) return;
          // Claim the suggestions this person just made.
          const meta = doc.getMap<SuggestionMeta>("suggestions");
          const fresh = [...readSuggestions(editor).keys()].filter((k) => !meta.has(k));
          if (fresh.length) doc.transact(() => fresh.forEach((k) => meta.set(k, { by: meRef.current.name, name: meRef.current.name, at: new Date().toISOString() })));
        },
      });
    };
    wrap();
    return () => clearTimeout(timer);
  }, [editor, doc]);

  useEffect(() => {
    const t = setTimeout(() => {
      const view = editor.prosemirrorView as EditorView | undefined;
      if (!view) return;
      const enabled = isSuggestChangesEnabled(view.state);
      if (on && !enabled) enableSuggestChanges(view.state, view.dispatch);
      if (!on && enabled) disableSuggestChanges(view.state, view.dispatch);
    }, 60);
    return () => clearTimeout(t);
  }, [editor, on]);
}

/** How many suggestions the page has, kept up to date. */
export function useSuggestionCount(editor: Editor) {
  const [count, setCount] = useState(0);
  useEffect(() => {
    const update = () => setCount(readSuggestions(editor).size);
    update();
    const off = editor.onChange(update);
    const t = setTimeout(update, 400);
    return () => { off?.(); clearTimeout(t); };
  }, [editor]);
  return count;
}

function ago(at?: string) {
  if (!at) return "";
  const s = (Date.now() - new Date(at).getTime()) / 1000;
  if (s < 60) return tr("à l'instant");
  if (s < 3600) return tr`il y a ${Math.round(s / 60)} min`;
  if (s < 86400) return tr`il y a ${Math.round(s / 3600)} h`;
  return new Date(at).toLocaleDateString(LOCALE, { day: "numeric", month: "short" });
}

const clip = (t: string, n = 60) => (t.length > n ? t.slice(0, n - 1) + "…" : t).replace(/\n/g, " ¶ ");

/**
 * The small card that shows on a suggestion: who made it, what it changes,
 * and Accept / Reject. Opens on hover or when the caret is inside one.
 */
export function SuggestionCard({ editor, doc, me, mayAccept, wrapRef, avatar }: { editor: Editor; doc: Y.Doc; me: string; /** Else they may only take back their own. */ mayAccept: boolean; wrapRef: React.RefObject<HTMLDivElement | null>; avatar: (name: string) => string }) {
  const [card, setCard] = useState<{ id: string; top: number; left: number } | null>(null);
  const over = useRef(false);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const place = (el: Element) => {
      const id = el.getAttribute("data-id");
      if (!id) return;
      const r = el.getBoundingClientRect();
      const w = wrap.getBoundingClientRect();
      clearTimeout(hideTimer.current);
      setCard({ id: JSON.parse(id).toString(), top: r.bottom - w.top + 6, left: Math.max(0, Math.min(r.left - w.left, w.width - 300)) });
    };
    const hideSoon = () => {
      clearTimeout(hideTimer.current);
      hideTimer.current = setTimeout(() => { if (!over.current) setCard(null); }, 250);
    };
    const onOver = (e: MouseEvent) => {
      const el = (e.target as Element).closest?.("ins.dw-ins, del.dw-del, .dw-mod");
      if (el && editor.domElement?.contains(el)) place(el);
      else if (!(e.target as Element).closest?.(".dw-sugg-card")) hideSoon();
    };
    const onSel = () => {
      const view = editor.prosemirrorView as EditorView | undefined;
      if (!view || !view.state.selection.empty) return;
      const { node } = view.domAtPos(view.state.selection.from);
      const el = (node instanceof Element ? node : node.parentElement)?.closest("ins.dw-ins, del.dw-del, .dw-mod");
      if (el) place(el);
    };
    wrap.addEventListener("mouseover", onOver);
    const off = editor.onSelectionChange(onSel);
    return () => { wrap.removeEventListener("mouseover", onOver); off?.(); };
  }, [editor, wrapRef]);

  if (!card) return null;
  const s = readSuggestions(editor).get(card.id);
  if (!s) return null;
  const m = doc.getMap<SuggestionMeta>("suggestions").get(card.id);
  const who = m?.name ?? m?.by ?? tr("Quelqu'un");
  const what = s.inserted && s.deleted ? tr("Remplacer") : s.inserted ? tr("Ajouter") : s.deleted ? tr("Supprimer") : tr("Mise en forme");
  const done = (accept: boolean) => { resolve(editor, doc, accept, card.id); setCard(null); over.current = false; };
  return (
    <div
      className="dw-sugg-card"
      style={{ top: card.top, left: card.left }}
      onMouseEnter={() => { over.current = true; clearTimeout(hideTimer.current); }}
      onMouseLeave={() => { over.current = false; setCard(null); }}
      onMouseDown={(e) => e.preventDefault()}
    >
      <div className="dw-sugg-card__head">
        <img src={avatar(who)} alt="" />
        <span className="dw-sugg-card__who">{who}</span>
        <span className="dw-sugg-card__at">{ago(m?.at)}</span>
      </div>
      <div className="dw-sugg-card__what">
        <b>{what}</b>
        {s.deleted && <del>{clip(s.deleted)}</del>}
        {s.inserted && s.deleted && <span className="dw-sugg-card__arrow">→</span>}
        {s.inserted && <ins>{clip(s.inserted)}</ins>}
      </div>
      {(mayAccept || who === me) && (
        <div className="dw-sugg-card__actions">
          {mayAccept && (
            <button type="button" className="dw-sugg-btn is-accept" onClick={() => done(true)}>
              <Icon name="check" size={15} />{tr(" Accepter")}
            </button>
          )}
          <button type="button" className="dw-sugg-btn" onClick={() => done(false)}>
            <Icon name="x" size={15} />{mayAccept ? tr(" Refuser") : tr(" Retirer")}
          </button>
        </div>
      )}
    </div>
  );
}
