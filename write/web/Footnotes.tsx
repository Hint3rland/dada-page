import type { BlockNoteEditor } from "@blocknote/core";
import type { EditorView } from "prosemirror-view";
import { useEffect, useRef, useState } from "react";
import { tr } from "./lang.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Editor = BlockNoteEditor<any, any, any>;

interface Note {
  pos: number;
  text: string;
}

/** The footnotes of the page, in reading order. */
function readNotes(editor: Editor): Note[] {
  const view = editor.prosemirrorView as EditorView | undefined;
  const out: Note[] = [];
  view?.state.doc.descendants((node, pos) => {
    if (node.type.name === "footnote") out.push({ pos, text: String(node.attrs.text ?? "") });
    return true;
  });
  return out;
}

function setNote(editor: Editor, pos: number, text: string | null) {
  const view = editor.prosemirrorView as EditorView;
  const node = view.state.doc.nodeAt(pos);
  if (!node || node.type.name !== "footnote") return;
  const tr = text === null ? view.state.tr.delete(pos, pos + node.nodeSize) : view.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, text });
  view.dispatch(tr);
}

/** Inserts an empty footnote at the caret and opens it. */
export function insertFootnote(editor: Editor) {
  editor.focus();
  editor.insertInlineContent([{ type: "footnote", props: { text: "" } } as never]);
  const view = editor.prosemirrorView as EditorView;
  const pos = view.state.selection.from - 1;
  setTimeout(() => dispatchEvent(new CustomEvent("dw-footnote-open", { detail: { pos } })), 30);
}

/**
 * Footnotes: the list under the page, and the small card to write a note
 * (opens on a click on its number, or right after inserting one).
 */
export function Footnotes({ editor, wrapRef, readOnly }: { editor: Editor; wrapRef: React.RefObject<HTMLDivElement | null>; readOnly: boolean }) {
  const [notes, setNotes] = useState<Note[]>([]);
  const [open, setOpen] = useState<{ pos: number; top: number; left: number } | null>(null);
  const [draft, setDraft] = useState("");
  const area = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const update = () => setNotes(readNotes(editor));
    update();
    const off = editor.onChange(update);
    const t = setTimeout(update, 400);
    return () => { off?.(); clearTimeout(t); };
  }, [editor]);

  const openAt = (pos: number) => {
    const view = editor.prosemirrorView as EditorView;
    const dom = view.nodeDOM(pos) as HTMLElement | null;
    const wrap = wrapRef.current;
    if (!dom || !wrap) return;
    const r = dom.getBoundingClientRect();
    const w = wrap.getBoundingClientRect();
    setDraft(String(view.state.doc.nodeAt(pos)?.attrs.text ?? ""));
    setOpen({ pos, top: r.bottom - w.top + 6, left: Math.max(0, Math.min(r.left - w.left - 12, w.width - 320)) });
    dom.scrollIntoView({ block: "nearest", behavior: "smooth" });
  };

  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const onClick = (e: MouseEvent) => {
      const sup = (e.target as Element).closest?.("sup.dw-fn");
      if (!sup || !editor.domElement?.contains(sup)) return;
      const view = editor.prosemirrorView as EditorView;
      const hit = readNotes(editor).find((n) => { const d = view.nodeDOM(n.pos); return d === sup || (d as Element | null)?.contains(sup); });
      if (hit) { e.preventDefault(); openAt(hit.pos); }
    };
    const onOpen = (e: Event) => openAt((e as CustomEvent<{ pos: number }>).detail.pos);
    const onKey = (e: KeyboardEvent) => {
      if (!readOnly && (e.metaKey || e.ctrlKey) && e.altKey && e.code === "KeyF") { e.preventDefault(); insertFootnote(editor); }
    };
    wrap.addEventListener("keydown", onKey);
    wrap.addEventListener("click", onClick);
    addEventListener("dw-footnote-open", onOpen);
    return () => { wrap.removeEventListener("keydown", onKey); wrap.removeEventListener("click", onClick); removeEventListener("dw-footnote-open", onOpen); };
  }, [editor, wrapRef, readOnly]);

  useEffect(() => { if (open && !readOnly) setTimeout(() => area.current?.focus(), 20); }, [open, readOnly]);
  useEffect(() => {
    if (!open || !readOnly) return;
    const close = (e: MouseEvent) => { if (!(e.target as Element).closest?.(".dw-fn-card, sup.dw-fn")) setOpen(null); };
    addEventListener("mousedown", close);
    return () => removeEventListener("mousedown", close);
  }, [open, readOnly]);

  const save = () => {
    if (open && !readOnly) setNote(editor, open.pos, draft.trim());
    setOpen(null);
  };
  const number = open ? notes.findIndex((n) => n.pos === open.pos) + 1 : 0;

  return (
    <>
      {open && (
        <div className="dw-fn-card" style={{ top: open.top, left: open.left }} onMouseDown={(e) => e.stopPropagation()}>
          <div className="dw-fn-card__head">Note {number || ""}</div>
          {readOnly ? (
            <p className="dw-fn-card__text">{draft || tr("Note vide")}</p>
          ) : (
            <textarea
              ref={area}
              value={draft}
              placeholder={tr("Écrire la note…")}
              rows={3}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); save(); editor.focus(); }
                if (e.key === "Escape") { setOpen(null); editor.focus(); }
              }}
              onBlur={save}
            />
          )}
          {!readOnly && (
            <div className="dw-fn-card__foot">
              <button type="button" className="dw-fn-del" onMouseDown={(e) => e.preventDefault()} onClick={() => { setNote(editor, open.pos, null); setOpen(null); }}>
                {tr("Supprimer la note")}
              </button>
              <span className="dw-fn-hint">{tr("Entrée pour valider")}</span>
            </div>
          )}
        </div>
      )}
      {notes.length > 0 && (
        <section className="dw-notes" aria-label={tr("Notes de bas de page")}>
          <h4>Notes</h4>
          <ol>
            {notes.map((n, i) => (
              <li key={n.pos}>
                <button type="button" onClick={() => openAt(n.pos)}>
                  <span className="dw-notes__n">{i + 1}</span>
                  <span className={n.text ? "" : "is-empty"}>{n.text || tr("Note vide")}</span>
                </button>
              </li>
            ))}
          </ol>
        </section>
      )}
    </>
  );
}
